/**
 * Mirrors exactly what the Create and Pay screens do, headlessly.
 *
 *   node scripts/test-ui-flows.js
 *
 * Same contract calls, same API endpoints, same EIP-712 payloads as
 * CreateInvoice.jsx and usePayInvoice.js — so a pass here means the real
 * screens work, not merely that the backend does.
 *
 * Covers the case most likely to break: one itemized invoice settled line by
 * line across all three rails, checking it stays PENDING until the last line
 * and only then flips to PAID.
 */
import 'dotenv/config';
import {
  createPublicClient, createWalletClient, defineChain, http,
  keccak256, toHex, parseUnits, formatUnits, formatEther, decodeEventLog,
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
const USD = (n) => parseUnits(String(n), 6);
const fmt = (v) => formatUnits(BigInt(v), 6);

const aevum = defineChain({
  id: addresses.chainId,
  name: 'Aevum',
  nativeCurrency: { name: 'tQDAY', symbol: 'tQDAY', decimals: 18 },
  rpcUrls: { default: { http: [addresses.rpcUrl] } },
});
const pub = createPublicClient({ chain: aevum, transport: http(addresses.rpcUrl) });

const key = process.env.RELAYER_KEY;
const creator = privateKeyToAccount(key.startsWith('0x') ? key : `0x${key}`);
const creatorWallet = createWalletClient({ account: creator, chain: aevum, transport: http(addresses.rpcUrl) });

const payerKey = keccak256(toHex(`invoxel-e2e-payer-v1:${creator.address.toLowerCase()}`));
const payer = privateKeyToAccount(payerKey);
const payerWallet = createWalletClient({ account: payer, chain: aevum, transport: http(addresses.rpcUrl) });

const DOMAIN = { name: 'tUSD8', version: '2', chainId: addresses.chainId, verifyingContract: TOKEN };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (s) => console.log(`\n── ${s}`);
const ok = (s) => console.log(`   ✓ ${s}`);

let failures = 0;
function check(label, cond, detail = '') {
  if (cond) ok(`${label}${detail ? ` — ${detail}` : ''}`);
  else { failures++; console.error(`   ✗ ${label}${detail ? ` — ${detail}` : ''}`); }
}

async function api(p, init) {
  const res = await fetch(`${API}/api${p}`, {
    ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${p} → ${res.status} ${body.error ?? ''} [${body.code ?? ''}]`);
  return body;
}

function split(sig) {
  const r = `0x${sig.slice(2, 66)}`;
  const s = `0x${sig.slice(66, 130)}`;
  let v = parseInt(sig.slice(130, 132), 16);
  if (v < 27) v += 27;
  return { v, r, s };
}

const freshNonce = () =>
  `0x${[...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;

function invoiceIdFrom(receipt) {
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== ROUTER.toLowerCase()) continue;
    try {
      const p = decodeEventLog({ abi: routerAbi, data: log.data, topics: log.topics });
      if (p.eventName === 'SingleInvoiceCreated' || p.eventName === 'MultiInvoiceCreated') return p.args.invoiceId;
    } catch { /* not ours */ }
  }
  throw new Error('no creation event in receipt');
}

/** The hook polls the API and falls back to the chain; mirror that here. */
async function waitForIndex(invoiceId, predicate, label, tries = 25) {
  for (let i = 0; i < tries; i++) {
    try {
      const inv = await api(`/invoices/${invoiceId}`);
      if (predicate(inv)) return inv;
    } catch { /* 404 until indexed */ }
    await sleep(2500);
  }
  throw new Error(`timed out waiting for: ${label}`);
}

// ── Rails, identical payloads to usePayInvoice.js ───────────────────────────

async function payGasless(invoiceId, items) {
  const q = await api(`/relay/quote?invoiceId=${invoiceId}&items=${items.join(',')}`);
  const validBefore = BigInt(Math.floor(Date.now() / 1000) + 3600);
  const nonce = freshNonce();
  const sig = await payer.signTypedData({
    domain: DOMAIN,
    types: {
      ReceiveWithAuthorization: [
        { name: 'from', type: 'address' }, { name: 'to', type: 'address' },
        { name: 'value', type: 'uint256' }, { name: 'validAfter', type: 'uint256' },
        { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' },
      ],
    },
    primaryType: 'ReceiveWithAuthorization',
    message: {
      from: payer.address, to: ROUTER, value: BigInt(q.value),
      validAfter: 0n, validBefore, nonce,
    },
  });
  const { v, r, s } = split(sig);
  return api('/relay/authorization', {
    method: 'POST',
    body: JSON.stringify({
      invoiceId, itemIndexes: items, value: q.value,
      validAfter: '0', validBefore: validBefore.toString(), nonce, v, r, s,
    }),
  });
}

async function payPermit(invoiceId, items) {
  const q = await api(`/relay/quote?invoiceId=${invoiceId}&items=${items.join(',')}`);
  const nonce = await pub.readContract({
    address: TOKEN, abi: tokenAbi, functionName: 'nonces', args: [payer.address],
  });
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
  const sig = await payer.signTypedData({
    domain: DOMAIN,
    types: {
      Permit: [
        { name: 'owner', type: 'address' }, { name: 'spender', type: 'address' },
        { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' },
        { name: 'deadline', type: 'uint256' },
      ],
    },
    primaryType: 'Permit',
    message: {
      owner: payer.address, spender: ROUTER, value: BigInt(q.value), nonce, deadline,
    },
  });
  const { v, r, s } = split(sig);
  return api('/relay/permit', {
    method: 'POST',
    body: JSON.stringify({
      invoiceId, itemIndexes: items, value: q.value, deadline: deadline.toString(), v, r, s,
    }),
  });
}

async function payDirect(invoiceId, items, isMulti) {
  const q = await api(`/relay/quote?invoiceId=${invoiceId}&items=${items.join(',')}`);
  const value = BigInt(q.value);

  const allowance = await pub.readContract({
    address: TOKEN, abi: tokenAbi, functionName: 'allowance', args: [payer.address, ROUTER],
  });
  if (allowance < value) {
    const h = await payerWallet.writeContract({
      address: TOKEN, abi: tokenAbi, functionName: 'approve', args: [ROUTER, value],
    });
    await pub.waitForTransactionReceipt({ hash: h });
  }

  // Exactly the branch the hook takes.
  const useBatch = isMulti && items.length > 1;
  const hash = await payerWallet.writeContract({
    address: ROUTER, abi: routerAbi,
    functionName: useBatch ? 'payItems' : 'payItem',
    args: useBatch ? [invoiceId, items.map((i) => BigInt(i))] : [invoiceId, BigInt(items[0])],
  });
  await pub.waitForTransactionReceipt({ hash });
  return { txHash: hash };
}

// ── Main ────────────────────────────────────────────────────────────────────

async function main() {
  console.log('INVOXEL — UI flow verification');
  console.log(`creator ${creator.address}`);
  console.log(`payer   ${payer.address}`);

  // This suite spends from the payer, so it tops up only what it is short and
  // only what the funding wallet can spare. Testnet tUSD8 is not unlimited, and
  // a hardcoded amount makes the suite fail for reasons that have nothing to do
  // with the code it is checking.
  const NEED = USD(0.2); // 0.12 itemized + 0.06 single + headroom
  const ERC20_BALANCE = [
    { type: 'function', name: 'balanceOf', stateMutability: 'view',
      inputs: [{ name: '', type: 'address' }], outputs: [{ name: '', type: 'uint256' }] },
    { type: 'function', name: 'transfer', stateMutability: 'nonpayable',
      inputs: [{ name: 'to', type: 'address' }, { name: 'v', type: 'uint256' }],
      outputs: [{ name: '', type: 'bool' }] },
  ];

  const payerBal = await pub.readContract({
    address: TOKEN, abi: ERC20_BALANCE, functionName: 'balanceOf', args: [payer.address],
  });
  const ownerBal = await pub.readContract({
    address: TOKEN, abi: ERC20_BALANCE, functionName: 'balanceOf', args: [creator.address],
  });

  const shortfall = payerBal < NEED ? NEED - payerBal : 0n;
  if (shortfall > 0n && ownerBal > shortfall) {
    say('Topping up the payer');
    const h = await creatorWallet.writeContract({
      address: TOKEN, abi: ERC20_BALANCE, functionName: 'transfer', args: [payer.address, shortfall],
    });
    await pub.waitForTransactionReceipt({ hash: h });
    ok(`sent ${fmt(shortfall)} tUSD8`);
  } else if (shortfall > 0n) {
    throw new Error(
      `The payer needs ${fmt(shortfall)} more tUSD8 and the funding wallet holds only ` +
        `${fmt(ownerBal)}. Top up ${creator.address} and re-run.`
    );
  } else {
    ok(`payer already holds ${fmt(payerBal)} tUSD8`);
  }
  const payerGas = await pub.getBalance({ address: payer.address });
  console.log(`payer holds ${fmt(await pub.readContract({ address: TOKEN, abi: tokenAbi, functionName: 'balanceOf', args: [payer.address] }))} tUSD8, ${formatEther(payerGas)} tQDAY`);

  // ═════ ITEMIZED ═════════════════════════════════════════════════════════
  say('Itemized invoice — 3 lines, one per rail (CreateInvoice → MULTI)');
  const descriptions = ['Discovery workshop', 'Interface design', 'Handoff & QA'];
  const amounts = [USD(0.03), USD(0.04), USD(0.05)];
  const multiTotal = amounts.reduce((a, b) => a + b, 0n);

  let rc = await pub.waitForTransactionReceipt({
    hash: await creatorWallet.writeContract({
      address: ROUTER, abi: routerAbi, functionName: 'createMultiInvoice',
      args: [payer.address, descriptions, amounts, 'Brand refresh', 'Net 14 — pay lines as they complete', 0n],
    }),
  });
  const multiId = invoiceIdFrom(rc);
  ok(`created ${multiId.slice(0, 14)}… total ${fmt(multiTotal)} tUSD8`);

  let inv = await waitForIndex(multiId, (i) => i.items?.length === 3, 'itemized invoice indexed');
  check('indexed with 3 line items', inv.items.length === 3);
  check('kind is MULTI', inv.kind === 'MULTI');
  check('memo indexed', inv.memo === 'Net 14 — pay lines as they complete');
  check('descriptions preserved', inv.items.map((i) => i.description).join('|') === descriptions.join('|'));
  check('total correct', inv.totalAmount === fmt(multiTotal), `${inv.totalAmount} tUSD8`);

  // Line 1 — gasless
  say('Line 1 via Gasless (EIP-3009)');
  let gasBefore = await pub.getBalance({ address: payer.address });
  let res = await payGasless(multiId, [0]);
  let gasAfter = await pub.getBalance({ address: payer.address });
  check('payer spent no tQDAY', gasBefore === gasAfter, formatEther(gasBefore));
  ok(`tx ${res.txHash.slice(0, 16)}…`);

  inv = await waitForIndex(multiId, (i) => i.items[0].paid, 'line 1 settled');
  check('invoice still PENDING after 1 of 3', inv.status === 'PENDING', `paid ${inv.paidAmount}, outstanding ${inv.outstanding}`);
  check('line 1 tagged AUTHORIZATION', inv.items[0].rail === 'AUTHORIZATION');

  // Line 2 — permit
  say('Line 2 via Permit (EIP-2612)');
  gasBefore = await pub.getBalance({ address: payer.address });
  res = await payPermit(multiId, [1]);
  gasAfter = await pub.getBalance({ address: payer.address });
  check('payer spent no tQDAY', gasBefore === gasAfter, formatEther(gasBefore));
  ok(`tx ${res.txHash.slice(0, 16)}…`);

  inv = await waitForIndex(multiId, (i) => i.items[1].paid, 'line 2 settled');
  check('invoice still PENDING after 2 of 3', inv.status === 'PENDING', `outstanding ${inv.outstanding}`);
  check('line 2 tagged PERMIT', inv.items[1].rail === 'PERMIT');

  // Line 3 — direct
  say('Line 3 via Direct (approve + pay)');
  if ((await pub.getBalance({ address: payer.address })) === 0n) {
    const h = await creatorWallet.sendTransaction({ to: payer.address, value: 10n ** 16n });
    await pub.waitForTransactionReceipt({ hash: h });
    ok('funded payer with 0.01 tQDAY for the direct rail');
  }
  res = await payDirect(multiId, [2], true);
  ok(`tx ${res.txHash.slice(0, 16)}…`);

  inv = await waitForIndex(multiId, (i) => i.status === 'PAID', 'invoice closed');
  check('invoice now PAID', inv.status === 'PAID');
  check('all 3 lines paid', inv.paidItems === 3);
  check('paid amount equals total', inv.paidAmount === fmt(multiTotal), inv.paidAmount);
  check('outstanding is zero', inv.outstanding === '0');
  check('line 3 tagged DIRECT', inv.items[2].rail === 'DIRECT');
  check('three distinct rails recorded',
    new Set(inv.items.map((i) => i.rail)).size === 3,
    inv.items.map((i) => i.rail).join(', '));

  // ═════ SINGLE ═══════════════════════════════════════════════════════════
  say('Single invoice — gasless (CreateInvoice → SINGLE)');
  const singleAmount = USD(0.06);
  rc = await pub.waitForTransactionReceipt({
    hash: await creatorWallet.writeContract({
      address: ROUTER, abi: routerAbi, functionName: 'createSingleInvoice',
      args: [payer.address, singleAmount, 'Monthly retainer', 'Due on receipt', 0n],
    }),
  });
  const singleId = invoiceIdFrom(rc);
  ok(`created ${singleId.slice(0, 14)}…`);

  inv = await waitForIndex(singleId, (i) => i.id, 'single invoice indexed');
  check('kind is SINGLE', inv.kind === 'SINGLE');
  check('one synthetic line item', inv.items.length === 1);
  check('line description is the title', inv.items[0].description === 'Monthly retainer');

  gasBefore = await pub.getBalance({ address: payer.address });
  res = await payGasless(singleId, [0]);
  gasAfter = await pub.getBalance({ address: payer.address });
  check('payer spent no tQDAY', gasBefore === gasAfter);

  inv = await waitForIndex(singleId, (i) => i.status === 'PAID', 'single invoice settled');
  check('single invoice PAID in one step', inv.status === 'PAID' && inv.paidItems === 1);

  // ═════ GUARDS the UI relies on ══════════════════════════════════════════
  say('Guards');

  try {
    await api(`/relay/quote?invoiceId=${singleId}&items=0`);
    check('settled line rejected on re-quote', false, 'expected a rejection');
  } catch (e) {
    check('settled line rejected on re-quote', e.message.includes('ITEM_ALREADY_PAID'));
  }

  try {
    await api(`/invoices/0x${'0'.repeat(64)}`);
    check('unknown invoice returns 404', false);
  } catch (e) {
    check('unknown invoice returns 404', e.message.includes('404'));
  }

  // A stranger's signature must not be able to settle someone else's invoice.
  rc = await pub.waitForTransactionReceipt({
    hash: await creatorWallet.writeContract({
      address: ROUTER, abi: routerAbi, functionName: 'createSingleInvoice',
      args: [payer.address, USD(0.01), 'Guard check', '', 0n],
    }),
  });
  const guardId = invoiceIdFrom(rc);
  await waitForIndex(guardId, (i) => i.id, 'guard invoice indexed');

  const stranger = privateKeyToAccount(keccak256(toHex('invoxel-stranger-v1')));
  const q = await api(`/relay/quote?invoiceId=${guardId}&items=0`);
  const vb = BigInt(Math.floor(Date.now() / 1000) + 3600);
  const n2 = freshNonce();
  const badSig = await stranger.signTypedData({
    domain: DOMAIN,
    types: {
      ReceiveWithAuthorization: [
        { name: 'from', type: 'address' }, { name: 'to', type: 'address' },
        { name: 'value', type: 'uint256' }, { name: 'validAfter', type: 'uint256' },
        { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' },
      ],
    },
    primaryType: 'ReceiveWithAuthorization',
    message: { from: stranger.address, to: ROUTER, value: BigInt(q.value), validAfter: 0n, validBefore: vb, nonce: n2 },
  });
  const bs = split(badSig);
  try {
    await api('/relay/authorization', {
      method: 'POST',
      body: JSON.stringify({
        invoiceId: guardId, itemIndexes: [0], value: q.value,
        validAfter: '0', validBefore: vb.toString(), nonce: n2, ...bs,
      }),
    });
    check("a stranger's signature cannot settle an invoice", false, 'IT WENT THROUGH');
  } catch {
    check("a stranger's signature cannot settle an invoice", true, 'rejected');
  }

  await creatorWallet.writeContract({
    address: ROUTER, abi: routerAbi, functionName: 'cancelInvoice', args: [guardId],
  });
  ok('guard invoice cancelled');

  console.log(
    failures === 0
      ? '\nAll UI flows verified against live Aevum.\n'
      : `\n${failures} check(s) FAILED.\n`
  );
  if (failures) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`\nFAILED: ${e.message}`);
  process.exitCode = 1;
});
