import { privateKeyToAccount } from 'viem/accounts';
import { createWalletClient, http, keccak256, toBytes } from 'viem';
import { config } from '../config.js';
import { publicClient, walletClient, relayerAccount } from '../chain/client.js';
import { decryptFromServer } from './burnerCrypto.js';
import { forbidden } from './errors.js';
import { mapRevert } from './revert.js';
import { createLogger } from './logger.js';

const log = createLogger('burner');

/**
 * Signs as a user's burner wallet for unattended automation.
 *
 * The key is decrypted into a viem account only for the duration of one call,
 * and never written anywhere. It is not cached — a cached key is a second place
 * an attacker can read it from, and the cost of a decrypt is trivial next to
 * sending a transaction.
 *
 * Two very different signing paths, and the distinction matters:
 *
 *   Creation   the burner is msg.sender, so it must broadcast its own
 *              transaction and hold tQDAY. Fund the burner before automating.
 *
 *   Payment    the burner only *signs* an EIP-712 authorisation; the relayer
 *              broadcasts it and pays the gas. The burner can therefore pay
 *              invoices with a zero tQDAY balance, which is exactly what an
 *              unattended agent needs — nothing to top up, nothing to go dry.
 */

/**
 * Creation event topics, hashed once. Re-deriving these per log entry in the
 * receipt would recompute keccak for no reason — and the receipt for a
 * createMultiInvoice can carry dozens of logs.
 */
const CREATE_TOPICS = new Set([
  keccak256(toBytes('SingleInvoiceCreated(bytes32,address,address,uint256,uint256,string)')),
  keccak256(toBytes('MultiInvoiceCreated(bytes32,address,address,uint256,uint256,uint256,string)')),
]);

/**
 * Wallet client bound to one burner account — a cheap throwaway object.
 *
 * The transport is rebuilt per call rather than borrowed from the relayer's
 * client: viem expects a transport *factory* here, and handing it an already
 * configured transport fails at construction with a confusing message.
 */
const clientFor = (account) =>
  createWalletClient({
    account,
    chain: walletClient.chain,
    transport: http(config.AEVUM_RPC_URL, { retryCount: 2, timeout: 20_000 }),
  });

function loadAccount(encryptedKeyServer) {
  if (!encryptedKeyServer) {
    throw forbidden(
      'Server-side automation is disabled for this wallet',
      'AUTOMATION_DISABLED'
    );
  }

  let raw;
  try {
    raw = decryptFromServer(encryptedKeyServer);
  } catch {
    // Distinguish "wrong key configured" from "blob corrupted" without leaking
    // which — the caller cannot act on the difference either way.
    throw forbidden('Burner signing key could not be decrypted', 'BURNER_KEY_UNREADABLE');
  }

  return privateKeyToAccount(raw.startsWith('0x') ? raw : `0x${raw}`);
}

/** Account usable for one call. Do not hold on to this. */
export function withBurnerAccount(encryptedKeyServer, fn) {
  const account = loadAccount(encryptedKeyServer);
  return fn(account);
}

export async function burnerBalances(address) {
  const [tQDAY, tUSD8] = await Promise.all([
    mapRevert(() => publicClient.getBalance({ address })),
    mapRevert(() =>
      publicClient.readContract({
        address: config.contracts.tusd8,
        abi: config.abi.tusd8,
        functionName: 'balanceOf',
        args: [address],
      })
    ),
  ]);
  return {
    tQDAY,
    tUSD8,
    // A burner with no gas cannot create invoices at all — surface that early
    // rather than letting the first automation call fail at the worst moment.
    canSendTransactions: tQDAY > 10n ** 15n,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Creation — the burner pays its own gas
// ─────────────────────────────────────────────────────────────────────────────

async function sendAsBurner(account, functionName, args, label) {
  const { request } = await mapRevert(() =>
    publicClient.simulateContract({
      account,
      address: config.contracts.invoiceRouter,
      abi: config.abi.invoiceRouter,
      functionName,
      args,
    })
  );

  // Simulation already validated it under this same account, so this send
  // will land unless the chain state moves under us.
  const hash = await clientFor(account).writeContract(request);

  log.info(`${label} submitted — ${hash}`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== 'success') {
    throw forbidden(`Burner transaction reverted (${hash})`, 'TX_REVERTED');
  }

  // Carried back so the caller can persist a row with the same timestamp the
  // indexer would later write — otherwise the two would disagree and the
  // indexer's version would lose, since it skips rows that already exist.
  const block = await publicClient.getBlock({
    blockNumber: receipt.blockNumber,
    includeTransactions: false,
  });
  receipt.blockTimestamp = block.timestamp;
  return receipt;
}

function invoiceIdFromReceipt(receipt) {
  for (const logEntry of receipt.logs) {
    if (logEntry.address.toLowerCase() !== config.contracts.invoiceRouter.toLowerCase()) continue;
    // Creation events carry the id as their first indexed topic.
    if (logEntry.topics.length >= 2 && CREATE_TOPICS.has(logEntry.topics[0])) {
      return logEntry.topics[1];
    }
  }
  throw new Error('Could not read invoice id from the receipt');
}

export async function createInvoiceAsBurner({
  encryptedKeyServer,
  recipient,
  amount,
  title,
  memo = '',
  dueAt = 0n,
}) {
  return withBurnerAccount(encryptedKeyServer, async (account) => {
    const receipt = await sendAsBurner(
      account,
      'createSingleInvoice',
      [recipient, BigInt(amount), title, memo, BigInt(dueAt)],
      `create "${title}"`
    );
    return {
      invoiceId: invoiceIdFromReceipt(receipt),
      txHash: receipt.transactionHash,
      blockNumber: Number(receipt.blockNumber),
      blockTimestamp: receipt.blockTimestamp,
    };
  });
}

export async function createItemizedInvoiceAsBurner({
  encryptedKeyServer,
  recipient,
  descriptions,
  amounts,
  title,
  memo = '',
  dueAt = 0n,
}) {
  return withBurnerAccount(encryptedKeyServer, async (account) => {
    const receipt = await sendAsBurner(
      account,
      'createMultiInvoice',
      [recipient, descriptions, amounts.map((a) => BigInt(a)), title, memo, BigInt(dueAt)],
      `create itemized "${title}"`
    );
    return {
      invoiceId: invoiceIdFromReceipt(receipt),
      txHash: receipt.transactionHash,
      blockNumber: Number(receipt.blockNumber),
      blockTimestamp: receipt.blockTimestamp,
    };
  });
}

export async function cancelInvoiceAsBurner({ encryptedKeyServer, invoiceId }) {
  return withBurnerAccount(encryptedKeyServer, async (account) => {
    const receipt = await sendAsBurner(
      account,
      'cancelInvoice',
      [invoiceId],
      `cancel ${invoiceId.slice(0, 10)}…`
    );
    return {
      txHash: receipt.transactionHash,
      blockNumber: Number(receipt.blockNumber),
      blockTimestamp: receipt.blockTimestamp,
    };
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Payment — gasless, submitted by the relayer
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Settle an invoice the burner is billed for, using EIP-3009.
 *
 * The burner signs the authorisation; the relayer broadcasts it and pays the
 * tQDAY. The burner's native balance is untouched, which is the property that
 * makes this genuinely unattended: an agent with a tUSD8 balance but no gas
 * never gets stranded.
 *
 * Authority is entirely in the signature. The relayer is a postman — it cannot
 * change the amount or the recipient, and tUSD8 reverts unless the signer is
 * the invoice recipient.
 */
export async function payInvoiceAsBurner({
  encryptedKeyServer,
  invoiceId,
  itemIndexes,
  value,
}) {
  if (!relayerAccount) {
    throw forbidden('Relayer is not configured — gasless payment unavailable', 'NO_RELAYER');
  }

  return withBurnerAccount(encryptedKeyServer, async (account) => {
    // Quote from the contract rather than trusting the caller's figure: a
    // stale or doctored value would produce an overpay, and this is exactly
    // the check an agent is most likely to get wrong.
    const quoted = await mapRevert(() =>
      publicClient.readContract({
        address: config.contracts.invoiceRouter,
        abi: config.abi.invoiceRouter,
        functionName: 'quoteItems',
        args: [invoiceId, itemIndexes.map((i) => BigInt(i))],
      })
    );

    if (BigInt(value) !== quoted) {
      throw forbidden(
        `Value ${value} does not match the amount due ${quoted}`,
        'VALUE_MISMATCH'
      );
    }

    const validBefore = BigInt(Math.floor(Date.now() / 1000) + 3600);
    // A random bytes32, built as a hex literal. Wrapping the byte array in
    // toHex() would UTF-8 encode the hex string itself and yield bytes64.
    const nonce =
      '0x' +
      [...crypto.getRandomValues(new Uint8Array(32))]
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');

    // This is a signature only — no transaction, no gas, no broadcast.
    const signature = await account.signTypedData({
      domain: {
        name: 'tUSD8',
        version: '2',
        chainId: config.CHAIN_ID,
        verifyingContract: config.contracts.tusd8,
      },
      types: {
        ReceiveWithAuthorization: [
          { name: 'from', type: 'address' },
          { name: 'to', type: 'address' },
          { name: 'value', type: 'uint256' },
          { name: 'validAfter', type: 'uint256' },
          { name: 'validBefore', type: 'uint256' },
          { name: 'nonce', type: 'bytes32' },
        ],
      },
      primaryType: 'ReceiveWithAuthorization',
      message: {
        from: account.address,
        to: config.contracts.invoiceRouter,
        value: quoted,
        validAfter: 0n,
        validBefore,
        nonce,
      },
    });

    // Some wallets return v as 0/1; ecrecover only accepts 27/28.
    const r = `0x${signature.slice(2, 66)}`;
    const s = `0x${signature.slice(66, 130)}`;
    let v = parseInt(signature.slice(130, 132), 16);
    if (v < 27) v += 27;

    const { request } = await mapRevert(() =>
      publicClient.simulateContract({
        account: relayerAccount,
        address: config.contracts.invoiceRouter,
        abi: config.abi.invoiceRouter,
        functionName: 'payWithAuthorization',
        args: [
          invoiceId,
          itemIndexes.map((i) => BigInt(i)),
          quoted,
          0n,
          validBefore,
          nonce,
          v,
          r,
          s,
        ],
      })
    );

    const hash = await walletClient.writeContract(request);
    log.info(`gasless pay ${invoiceId.slice(0, 10)}… — ${hash}`);

    const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
    if (receipt.status !== 'success') {
      throw forbidden(`Payment reverted (${hash})`, 'TX_REVERTED');
    }

    return {
      txHash: receipt.transactionHash,
      blockNumber: Number(receipt.blockNumber),
      blockTimestamp: receipt.blockTimestamp ?? BigInt(Math.floor(Date.now() / 1000)),
      value: quoted.toString(),
      rail: 'AUTHORIZATION',
    };
  });
}

export { loadAccount };
