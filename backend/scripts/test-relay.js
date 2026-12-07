/**
 * Full-stack check: chain → indexer → REST API → relayer → chain.
 *
 *   node scripts/test-relay.js
 *
 * Creates a real invoice on Aevum, has a gasless wallet sign for it, pushes
 * the signature through POST /api/relay/authorization, and confirms the
 * indexer picks the settlement back up. Nothing is mocked.
 */
import 'dotenv/config';
import {
  createPublicClient, createWalletClient, defineChain, http, keccak256, toHex, parseUnits, formatEther,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const C = path.join(__dirname, '..', 'src', 'contracts');
const addresses = JSON.parse(fs.readFileSync(path.join(C, 'addresses.json'), 'utf8'));
const routerAbi = JSON.parse(fs.readFileSync(path.join(C, 'InvoiceRouter.json'), 'utf8')).abi;
const tokenAbi = JSON.parse(fs.readFileSync(path.join(C, 'TUSD8.json'), 'utf8')).abi;

const API = process.env.API_URL || 'http://localhost:3001';
const ROUTER = addresses.InvoiceRouter;
const TOKEN = addresses.tUSD8;

const aevum = defineChain({
  id: addresses.chainId,
  name: 'Aevum',
  nativeCurrency: { name: 'tQDAY', symbol: 'tQDAY', decimals: 18 },
  rpcUrls: { default: { http: [addresses.rpcUrl] } },
});

const pub = createPublicClient({ chain: aevum, transport: http(addresses.rpcUrl) });

const key = process.env.RELAYER_KEY;
if (!key) throw new Error('RELAYER_KEY missing from backend/.env');
const creator = privateKeyToAccount(key.startsWith('0x') ? key : `0x${key}`);
const creatorWallet = createWalletClient({ account: creator, chain: aevum, transport: http(addresses.rpcUrl) });

/** Same deterministic payer the contract E2E uses, so it stays funded. */
const payerKey = keccak256(toHex(`invoxel-e2e-payer-v1:${creator.address.toLowerCase()}`));
const payer = privateKeyToAccount(payerKey);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (s) => console.log(`\n── ${s}`);

async function api(pathname, init) {
  const res = await fetch(`${API}${pathname}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${pathname} → ${res.status} ${body.error ?? ''} [${body.code ?? ''}]`);
  return body;
}

async function main() {
  console.log('INVOXEL full-stack relay test');
  console.log(`api      ${API}`);
  console.log(`router   ${ROUTER}`);
  console.log(`creator  ${creator.address}`);
  console.log(`payer    ${payer.address}`);

  const payerGasStart = await pub.getBalance({ address: payer.address });
  const payerToken = await pub.readContract({
    address: TOKEN, abi: tokenAbi, functionName: 'balanceOf', args: [payer.address],
  });
  console.log(`\npayer holds ${formatEther(payerGasStart)} tQDAY, ${Number(payerToken) / 1e6} tUSD8`);

  const amount = parseUnits('0.1', 6);
  if (payerToken < amount) {
    step('Topping the payer up with tUSD8');

    // Spend only what the creator actually holds. The tUSD8 on this testnet is
    // scarce, so a fixed top-up turned a low balance into a hard failure that
    // looked like a broken relayer. Funding is a precondition, not the thing
    // under test — report it and stop, as the other suites do.
    const creatorToken = await pub.readContract({
      address: TOKEN, abi: tokenAbi, functionName: 'balanceOf', args: [creator.address],
    });
    const want = amount * 3n;
    const give = creatorToken < want ? creatorToken : want;

    if (give < amount) {
      console.log(`\n⚠ skipped — the creator holds only ${Number(creatorToken) / 1e6} tUSD8,`);
      console.log(`  which cannot cover the ${Number(amount) / 1e6} tUSD8 this test moves.`);
      console.log(`  Top up ${creator.address} and re-run to exercise the relay.`);
      return;
    }

    const h = await creatorWallet.writeContract({
      address: TOKEN, abi: tokenAbi, functionName: 'transfer', args: [payer.address, give],
    });
    await pub.waitForTransactionReceipt({ hash: h });
    console.log(`   ${h}  (${Number(give) / 1e6} tUSD8)`);
  }

  // ── 1. Create on-chain ───────────────────────────────────────────────────
  step('1. Creating an invoice on Aevum');
  const createHash = await creatorWallet.writeContract({
    address: ROUTER, abi: routerAbi, functionName: 'createSingleInvoice',
    args: [payer.address, amount, 'Relay smoke test', 'settled through the REST relayer', 0n],
  });
  const createRc = await pub.waitForTransactionReceipt({ hash: createHash });

  let invoiceId;
  for (const l of createRc.logs) {
    if (l.address.toLowerCase() === ROUTER.toLowerCase() && l.topics.length >= 2) {
      invoiceId = l.topics[1];
      break;
    }
  }
  if (!invoiceId) throw new Error('could not read invoiceId from receipt');
  console.log(`   invoice ${invoiceId}`);
  console.log(`   tx      ${createHash}`);

  // ── 2. Indexer picks it up ───────────────────────────────────────────────
  step('2. Waiting for the indexer');
  let indexed = null;
  for (let i = 0; i < 20; i++) {
    try {
      indexed = await api(`/api/invoices/${invoiceId}`);
      break;
    } catch {
      await sleep(3000);
    }
  }
  if (!indexed) throw new Error('indexer did not pick up the invoice within 60s');
  console.log(`   indexed: ${indexed.title} — ${indexed.totalAmount} tUSD8, status ${indexed.status}`);
  if (indexed.memo !== 'settled through the REST relayer') {
    throw new Error(`memo not indexed correctly: ${JSON.stringify(indexed.memo)}`);
  }

  // ── 3. Quote from the API ────────────────────────────────────────────────
  step('3. Quoting the amount to sign');
  const quote = await api(`/api/relay/quote?invoiceId=${invoiceId}&items=0`);
  console.log(`   value ${quote.value} (${quote.valueFormatted} tUSD8)`);
  if (BigInt(quote.value) !== amount) throw new Error('quote disagrees with the invoice amount');

  // ── 4. Payer signs EIP-3009, spending nothing ────────────────────────────
  step('4. Payer signs an EIP-3009 authorization');
  const nonce = keccak256(toHex(`invoxel-relay-${Date.now()}-${Math.random()}`));
  const validBefore = BigInt(Math.floor(Date.now() / 1000) + 3600);

  const signature = await payer.signTypedData({
    domain: { name: 'tUSD8', version: '2', chainId: addresses.chainId, verifyingContract: TOKEN },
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
      from: payer.address, to: ROUTER, value: BigInt(quote.value),
      validAfter: 0n, validBefore, nonce,
    },
  });
  const r = `0x${signature.slice(2, 66)}`;
  const s = `0x${signature.slice(66, 130)}`;
  const v = parseInt(signature.slice(130, 132), 16);
  console.log('   signed (off-chain, no transaction, no gas)');

  // ── 5. Relay it ──────────────────────────────────────────────────────────
  step('5. POST /api/relay/authorization');
  const gasBefore = await pub.getBalance({ address: payer.address });
  const relayed = await api('/api/relay/authorization', {
    method: 'POST',
    body: JSON.stringify({
      invoiceId, itemIndexes: [0], value: quote.value,
      validAfter: '0', validBefore: validBefore.toString(), nonce, v, r, s,
    }),
  });
  const gasAfter = await pub.getBalance({ address: payer.address });

  console.log(`   rail      ${relayed.rail}`);
  console.log(`   tx        ${relayed.txHash}`);
  console.log(`   gas used  ${relayed.gasUsed} (paid by the relayer)`);
  console.log(`   payer gas ${formatEther(gasBefore)} → ${formatEther(gasAfter)}`);
  if (gasBefore !== gasAfter) throw new Error('payer spent gas — the point of this rail is that they do not');

  // ── 6. Indexer reflects settlement ───────────────────────────────────────
  step('6. Waiting for the indexer to reflect settlement');
  let settled = null;
  for (let i = 0; i < 20; i++) {
    const inv = await api(`/api/invoices/${invoiceId}`);
    if (inv.status === 'PAID') { settled = inv; break; }
    await sleep(3000);
  }
  if (!settled) throw new Error('invoice never reached PAID in the API');

  console.log(`   status ${settled.status}, paid ${settled.paidAmount} tUSD8, rail ${settled.items[0].rail}`);
  if (settled.items[0].rail !== 'AUTHORIZATION') {
    throw new Error(`expected rail AUTHORIZATION, got ${settled.items[0].rail}`);
  }

  // ── 7. Bad input is rejected cleanly ─────────────────────────────────────
  step('7. Re-quoting a settled item should fail cleanly');
  try {
    await api(`/api/relay/quote?invoiceId=${invoiceId}&items=0`);
    throw new Error('expected the quote to be rejected');
  } catch (e) {
    if (!e.message.includes('ITEM_ALREADY_PAID')) throw new Error(`wrong error: ${e.message}`);
    console.log('   rejected with ITEM_ALREADY_PAID (clean, not a viem dump)');
  }

  console.log('\nFull stack verified: chain → indexer → API → relayer → chain.\n');
}

main().catch((e) => {
  console.error(`\nFAILED: ${e.message}`);
  process.exitCode = 1;
});
