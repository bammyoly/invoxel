import { config } from '../config.js';
import { publicClient, relayerAccount, walletClient, withRetry } from '../chain/client.js';
import { createLogger } from '../lib/logger.js';
import { badRequest, forbidden } from '../lib/errors.js';
import { mapRevert } from '../lib/revert.js';

const log = createLogger('relayer');

/**
 * Submits signature-authorised invoice payments so the payer never needs tQDAY.
 *
 * Trust model: the relayer is a postman, not an approver. Authority lives
 * entirely in the payer's EIP-712 signature, which tUSD8 verifies itself and
 * which binds the exact amount and the exact recipient contract. The relayer
 * cannot redirect funds, change an amount, or pay an invoice nobody signed
 * for — the worst it can do is refuse to send, or waste its own gas.
 *
 * Every submission is simulated first. A revert then costs nothing instead of
 * burning relayer gas on a transaction that was never going to land.
 */

export function relayerStatus() {
  return {
    enabled: Boolean(walletClient),
    address: relayerAccount?.address ?? null,
  };
}

export async function relayerBalance() {
  if (!relayerAccount) return null;
  const wei = await withRetry('relayer balance', () =>
    publicClient.getBalance({ address: relayerAccount.address })
  );
  return wei;
}

function requireRelayer() {
  if (!walletClient || !relayerAccount) {
    throw forbidden('Relayer is not configured on this server', 'RELAYER_DISABLED');
  }
}

/** Reject obvious non-starters before spending an RPC round-trip on simulation. */
async function assertPayable(invoiceId, itemIndexes) {
  const inv = await mapRevert(() =>
    withRetry('getInvoice', () =>
      publicClient.readContract({
      address: config.contracts.invoiceRouter,
      abi: config.abi.invoiceRouter,
        functionName: 'getInvoice',
        args: [invoiceId],
      })
    )
  );

  const status = Number(inv[3]);
  if (status !== 0) {
    const label = ['PENDING', 'PAID', 'CANCELLED', 'EXPIRED'][status] ?? status;
    throw badRequest(`Invoice is ${label}, not payable`, 'NOT_PAYABLE');
  }

  const dueAt = BigInt(inv[7]);
  if (dueAt > 0n && BigInt(Math.floor(Date.now() / 1000)) > dueAt) {
    throw badRequest('Invoice is past its due date', 'EXPIRED');
  }

  const itemCount = Number(inv[8]);
  for (const i of itemIndexes) {
    if (i < 0 || i >= itemCount) {
      throw badRequest(`Item index ${i} is out of range (0..${itemCount - 1})`, 'BAD_ITEM');
    }
  }

  return inv;
}

/**
 * The exact value the payer must sign for, read from the chain rather than
 * trusted from the client. If the caller's quote disagrees we refuse, which
 * stops a stale or doctored client from producing a signature that overpays.
 */
export async function quoteItems(invoiceId, itemIndexes) {
  return mapRevert(() =>
    withRetry('quoteItems', () =>
      publicClient.readContract({
        address: config.contracts.invoiceRouter,
        abi: config.abi.invoiceRouter,
        functionName: 'quoteItems',
        args: [invoiceId, itemIndexes.map((i) => BigInt(i))],
      })
    )
  );
}

async function send(functionName, args, label) {
  // Simulate under the relayer's identity first — same msg.sender as the real
  // send, so a pass here means the send will land.
  const { request } = await mapRevert(() =>
    withRetry(`simulate ${label}`, () =>
      publicClient.simulateContract({
        account: relayerAccount,
        address: config.contracts.invoiceRouter,
        abi: config.abi.invoiceRouter,
        functionName,
        args,
      })
    )
  );

  const hash = await walletClient.writeContract(request);
  log.info(`${label} submitted — ${hash}`);

  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== 'success') {
    throw badRequest(`Relayed transaction reverted (${hash})`, 'TX_REVERTED');
  }

  log.info(`${label} confirmed in block ${receipt.blockNumber}`);
  return {
    txHash: hash,
    blockNumber: Number(receipt.blockNumber),
    gasUsed: receipt.gasUsed.toString(),
    explorer: `${config.contracts.explorer}/tx/${hash}`,
  };
}

/**
 * EIP-3009 — the payer spends zero gas and grants no lingering allowance.
 * tUSD8 requires `to == msg.sender`, so the authorization is only redeemable
 * by the InvoiceRouter: it cannot be front-run or replayed elsewhere.
 */
export async function relayAuthorization({
  invoiceId,
  itemIndexes,
  value,
  validAfter,
  validBefore,
  nonce,
  v,
  r,
  s,
}) {
  requireRelayer();
  await assertPayable(invoiceId, itemIndexes);

  const expected = await quoteItems(invoiceId, itemIndexes);
  if (BigInt(value) !== expected) {
    throw badRequest(
      `Signed value ${value} does not match the amount due ${expected}`,
      'VALUE_MISMATCH'
    );
  }

  return send(
    'payWithAuthorization',
    [
      invoiceId,
      itemIndexes.map((i) => BigInt(i)),
      BigInt(value),
      BigInt(validAfter),
      BigInt(validBefore),
      nonce,
      Number(v),
      r,
      s,
    ],
    `gasless pay ${invoiceId.slice(0, 10)}…`
  );
}

/** EIP-2612 — one transaction, no prior approval, also relayable. */
export async function relayPermit({ invoiceId, itemIndexes, value, deadline, v, r, s }) {
  requireRelayer();
  await assertPayable(invoiceId, itemIndexes);

  const expected = await quoteItems(invoiceId, itemIndexes);
  if (BigInt(value) < expected) {
    throw badRequest(
      `Permit value ${value} is below the amount due ${expected}`,
      'VALUE_TOO_LOW'
    );
  }

  return send(
    'payWithPermit',
    [
      invoiceId,
      itemIndexes.map((i) => BigInt(i)),
      BigInt(value),
      BigInt(deadline),
      Number(v),
      r,
      s,
    ],
    `permit pay ${invoiceId.slice(0, 10)}…`
  );
}
