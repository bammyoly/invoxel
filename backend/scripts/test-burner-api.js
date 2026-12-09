/**
 * Burner wallet + agent API verification.
 *
 *   node scripts/test-burner-api.js
 *
 * Exercises the whole automation story against the running backend and live
 * Aevum: wallet-ownership proof, burner creation, API key minting, the capped
 * agent surface, and — most importantly — that the caps actually hold when a
 * caller tries to exceed them.
 *
 * The cap tests are the point of this file. A spending limit that only works
 * for honest callers is decoration, so each one is checked by deliberately
 * trying to break it.
 */
import 'dotenv/config';
import {
  createPublicClient, createWalletClient, defineChain, http, formatUnits,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const addresses = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'src', 'contracts', 'addresses.json'), 'utf8')
);

const API = process.env.API_URL || 'http://localhost:3001';
const TOKEN = addresses.tUSD8;
const USD = (n) => BigInt(Math.round(n * 1e6));
const fmt = (v) => formatUnits(BigInt(v), 6);

const chain = defineChain({
  id: addresses.chainId,
  name: 'Aevum',
  nativeCurrency: { name: 'tQDAY', symbol: 'tQDAY', decimals: 18 },
  rpcUrls: { default: { http: [addresses.rpcUrl] } },
});
const pub = createPublicClient({ chain, transport: http(addresses.rpcUrl) });

// A fresh throwaway owner on every run.
//
// This suite used to delete and recreate the burner under the configured test
// wallet so its fixture would be deterministic — which also destroyed whatever
// burner and API keys a person had already created there. A burner can hold
// real funds and its key may exist in no backup anywhere, so a test must never
// be able to remove one. A per-run address cannot collide with a real user, so
// nothing needs clearing and nothing is ever at risk.
const owner = privateKeyToAccount(generatePrivateKey());
const ownerWallet = createWalletClient({ account: owner, chain, transport: http(addresses.rpcUrl) });

// The configured key pays for gas and tokens. It is no longer the subject of
// the suite, so its own burner and keys are never touched.
const funder = privateKeyToAccount(process.env.RELAYER_KEY.startsWith('0x')
  ? process.env.RELAYER_KEY
  : `0x${process.env.RELAYER_KEY}`);
const funderWallet = createWalletClient({ account: funder, chain, transport: http(addresses.rpcUrl) });

let failures = 0;
const say = (s) => console.log(`\n── ${s}`);
const ok = (s) => console.log(`   ✓ ${s}`);
function check(label, cond, detail = '') {
  if (cond) ok(`${label}${detail ? ` — ${detail}` : ''}`);
  else { failures++; console.error(`   ✗ ${label}${detail ? ` — ${detail}` : ''}`); }
}

/**
 * Did requireWalletProof() accept the signature?
 *
 * The route used to probe this does more than verify a proof, so its final
 * status also reflects whether a burner exists yet — 201 created, 403 already
 * has one, 400 NO_BURNER not created yet. All three mean the signature was
 * accepted and only 401 means it was not. A 5xx is a real failure and never
 * counts as proof of anything.
 */
const accepted = (r) => r.status !== 401 && r.status < 500;

/** Call the backend, returning { ok, status, body } instead of throwing. */
async function call(path, { method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(`${API}/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body: json };
}

/** Full wallet-ownership proof, exactly as the dashboard does it. */
async function proof(wallet) {
  const ch = await call('/auth/challenge', { method: 'POST', body: { wallet } });
  if (!ch.ok) throw new Error(`challenge failed: ${JSON.stringify(ch.body)}`);
  const signature = await owner.signMessage({ message: ch.body.message });
  return { 'X-Wallet-Nonce': ch.body.nonce, 'X-Wallet-Signature': signature };
}

async function main() {
  console.log('INVOXEL — burner wallet + agent API verification');
  console.log(`owner   ${owner.address}`);

  const ownerLower = owner.address.toLowerCase();

  // Gas and tokens for the throwaway owner, taken from the configured key.
  // Everything below spends as the owner, exactly as a real user's session
  // would — the only difference is that this owner is nobody's.
  if ((await pub.getBalance({ address: owner.address })) < 10n ** 16n) {
    const h = await funderWallet.sendTransaction({ to: owner.address, value: 5n * 10n ** 16n });
    await pub.waitForTransactionReceipt({ hash: h });
    ok('funded the throwaway owner with gas');
  }

  // Hand-encoded `transfer(address,uint256)`, so gifting does not need an ABI.
  const funderTusd8 = await pub.readContract({
    address: TOKEN,
    abi: [{ type: 'function', name: 'balanceOf', stateMutability: 'view',
            inputs: [{ name: '', type: 'address' }], outputs: [{ name: '', type: 'uint256' }] }],
    functionName: 'balanceOf',
    args: [funder.address],
  });
  const gift = funderTusd8 > USD(1) ? USD(1) : funderTusd8;
  if (gift > 0n) {
    const data = `0xa9059cbb${owner.address.slice(2).toLowerCase().padStart(64, '0')}${gift.toString(16).padStart(64, '0')}`;
    const h = await funderWallet.sendTransaction({ to: TOKEN, data });
    await pub.waitForTransactionReceipt({ hash: h });
    ok(`funded the throwaway owner with ${fmt(gift)} tUSD8`);
  } else {
    console.log('   ⚠ configured key holds no tUSD8 — payment sections will skip');
  }

  // ═════ 1. Wallet ownership proof ══════════════════════════════════════════
  say('1. Wallet ownership proof');

  const bare = await call(`/burner?wallet=${ownerLower}`);
  check('metadata readable without a proof (non-sensitive)', bare.ok);

  const noProof = await call('/burner/keys', {
    method: 'POST',
    body: { wallet: ownerLower, label: 'nope' },
  });
  check('key creation rejected without a proof', noProof.status === 401, `status ${noProof.status}`);

  // A proof signed by someone else must not work.
  const stranger = privateKeyToAccount(generatePrivateKey());
  const ch = await call('/auth/challenge', { method: 'POST', body: { wallet: ownerLower } });
  const badSig = await stranger.signMessage({ message: ch.body.message });
  const wrongSigner = await call('/burner/keys', {
    method: 'POST',
    body: { wallet: ownerLower, label: 'wrong signer' },
    headers: { 'X-Wallet-Nonce': ch.body.nonce, 'X-Wallet-Signature': badSig },
  });
  check("someone else's signature rejected", wrongSigner.status === 401, `status ${wrongSigner.status}`);

  // And a proof is one-shot.
  const reused = await call('/burner/keys', {
    method: 'POST',
    body: { wallet: ownerLower, label: 'replay' },
    headers: { 'X-Wallet-Nonce': ch.body.nonce, 'X-Wallet-Signature': badSig },
  });
  check('challenge is single-use', reused.status === 401, `status ${reused.status}`);

  // Address spelling must not matter. Clients normalise differently — some
  // send checksummed, some lowercase — and the challenge text has to be
  // identical for both or the signature verifies against the wrong message.
  const mixedCase = await call('/auth/challenge', {
    method: 'POST',
    body: { wallet: owner.address }, // checksummed
  });
  const mixedSig = await owner.signMessage({ message: mixedCase.body.message });
  const mixedRes = await call('/burner/keys', {
    method: 'POST',
    body: { wallet: ownerLower }, // lowercase — same account
    headers: { 'X-Wallet-Nonce': mixedCase.body.nonce, 'X-Wallet-Signature': mixedSig },
  });
  check(
    'proof survives an address spelling change',
    accepted(mixedRes),
    `status ${mixedRes.status}${mixedRes.body.code ? ` ${mixedRes.body.code}` : ''}`
  );

  // And the reverse direction.
  const revCh = await call('/auth/challenge', {
    method: 'POST',
    body: { wallet: ownerLower }, // lowercase
  });
  const revSig = await owner.signMessage({ message: revCh.body.message });
  const revRes = await call('/burner/keys', {
    method: 'POST',
    body: { wallet: owner.address }, // checksummed — same account
    headers: { 'X-Wallet-Nonce': revCh.body.nonce, 'X-Wallet-Signature': revSig },
  });
  check(
    'proof survives the spelling change in reverse',
    accepted(revRes),
    `status ${revRes.status}${revRes.body.code ? ` ${revRes.body.code}` : ''}`
  );

  // ═════ 2. Burner creation ═════════════════════════════════════════════════
  say('2. Burner wallet creation');

  // Generate the burner key here exactly as the browser does, so the server
  // receives the same payload shape.
  const burnerKey = generatePrivateKey();
  const burnerAccount = privateKeyToAccount(burnerKey);

  // The owner is a fresh address, so there is nothing here to clear. If there
  // ever is, this suite stops rather than removes it — a burner can hold real
  // funds and its key may exist in no backup, and no test is worth that.
  const existing = await call(`/burner?wallet=${ownerLower}`);
  if (existing.body.exists) {
    check('fresh owner has no pre-existing burner', false,
      'refusing to continue — this suite never deletes a burner');
    return;
  }
  check('fresh owner has no pre-existing burner', true, 'nothing to clear');

  const created = await call('/burner/create', {
    method: 'POST',
    body: {
      wallet: ownerLower,
      burnerAddress: burnerAccount.address,
      // Realistic-looking blob; the server never decrypts this one.
      encryptedKeyUser: 'v1.AAAA.AAAA.AAAA',
      rawPrivateKey: burnerKey,
    },
    headers: await proof(ownerLower),
  });
  check('burner registered', created.status === 201, `status ${created.status}`);
  check(
    'server holds its own encrypted copy',
    created.body.automationEnabled === true
  );
  check(
    'no key material in the response',
    !JSON.stringify(created.body).includes(burnerKey.slice(2))
  );

  const dup = await call('/burner/create', {
    method: 'POST',
    body: {
      wallet: ownerLower,
      burnerAddress: privateKeyToAccount(generatePrivateKey()).address,
      encryptedKeyUser: 'v1.AAAA.AAAA.AAAA',
      rawPrivateKey: generatePrivateKey(),
    },
    headers: await proof(ownerLower),
  });
  check('duplicate burner for one wallet rejected', dup.status === 403);

  // ═════ 3. API keys ════════════════════════════════════════════════════════
  say('3. API keys');

  const keyRes = await call('/burner/keys', {
    method: 'POST',
    body: { wallet: ownerLower, label: 'Claude', maxAmountUsd: 1, dailyLimitUsd: 2 },
    headers: await proof(ownerLower),
  });
  check('key created', keyRes.status === 201);
  const apiKey = keyRes.body.key;
  check('plaintext returned exactly once', typeof apiKey === 'string' && apiKey.startsWith('ivx_live_'));

  // The key list is private metadata. Labels, caps and spending counters
  // describe what one wallet is doing, and an address is not authorisation — so
  // reading the list costs a signature just like creating a key does. The app
  // avoids prompting for it by only fetching when the user opens the section.
  const openList = await call(`/burner/keys?wallet=${ownerLower}`);
  check('key list rejected without a proof', openList.status === 401, `status ${openList.status}`);

  const openActions = await call(`/burner/actions?wallet=${ownerLower}`);
  check('audit trail rejected without a proof', openActions.status === 401, `status ${openActions.status}`);

  const listed = await call(`/burner/keys?wallet=${ownerLower}`, {
    headers: await proof(ownerLower),
  });
  const keyCount = Array.isArray(listed.body) ? listed.body.length : 0;
  check('key list is readable', listed.ok && keyCount > 0, `${keyCount} key(s)`);
  check(
    'list does not include the plaintext',
    keyCount > 0 && !JSON.stringify(listed.body).includes(apiKey.slice(10)),
    `${keyCount} key(s), plaintext absent`
  );

  const malformed = await call('/burner/keys', {
    method: 'POST',
    body: { wallet: ownerLower, maxAmountUsd: 3, dailyLimitUsd: 1 },
    headers: await proof(ownerLower),
  });
  check('incoherent limits rejected (daily < per-invoice)', malformed.status === 400);

  // ═════ 4. Agent surface basics ════════════════════════════════════════════
  say('4. Agent surface — /api/public/*');

  const auth = { Authorization: `Bearer ${apiKey}` };

  const noAuth = await call('/public/me');
  check('rejected without a key', noAuth.status === 401);

  const badAuth = await call('/public/me', { headers: { Authorization: 'Bearer ivx_live_deadbeef' } });
  check('rejected with an unknown key', badAuth.status === 401);

  const me = await call('/public/me', { headers: auth });
  check('key accepted', me.ok && me.body.ok === true);
  check('caps reported', me.body.cappedAt?.perInvoice === 1 && me.body.cappedAt?.daily === 2);

  // Fund the burner. Creating an invoice moves no tokens — the burner is the
  // issuer — so only the payment test needs a balance, and we size that from
  // what is actually available rather than assuming a fixed pot.
  say('5. Funding the burner');
  const topUp = await ownerWallet.sendTransaction({ to: burnerAccount.address, value: 10n ** 16n });
  await pub.waitForTransactionReceipt({ hash: topUp });

  const ERC20_TRANSFER = [
    { type: 'function', name: 'transfer', stateMutability: 'nonpayable',
      inputs: [{ name: 'to', type: 'address' }, { name: 'v', type: 'uint256' }],
      outputs: [{ name: '', type: 'bool' }] },
    { type: 'function', name: 'balanceOf', stateMutability: 'view',
      inputs: [{ name: '', type: 'address' }], outputs: [{ name: '', type: 'uint256' }] },
  ];

  const ownerTusd8 = await pub.readContract({
    address: TOKEN, abi: ERC20_TRANSFER, functionName: 'balanceOf', args: [owner.address],
  });
  // 0.5 settles the incoming invoice; the rest is headroom.
  const NEED = USD(0.6);
  let canPay = ownerTusd8 >= NEED;

  if (canPay) {
    const tokenTx = await ownerWallet.writeContract({
      address: TOKEN, abi: ERC20_TRANSFER, functionName: 'transfer',
      args: [burnerAccount.address, NEED],
    });
    await pub.waitForTransactionReceipt({ hash: tokenTx });
    ok(`sent 0.01 tQDAY + ${fmt(NEED)} tUSD8`);
  } else {
    console.log(`   ⚠ owner holds only ${fmt(ownerTusd8)} tUSD8 — skipping the payment section`);
  }

  const bal = await call('/public/balance', { headers: auth });
  check('balance readable', bal.ok, `${bal.body.tUSD8} tUSD8, ${bal.body.tQDAY} tQDAY`);

  // ═════ 6. Caps — the part that has to hold ════════════════════════════════
  say('6. Caps enforced against a caller that is trying to exceed them');

  const recipient = owner.address;

  // Per-invoice cap is 1 tUSD8. Ask for 1.5.
  const over = await call('/public/invoices', {
    method: 'POST',
    headers: auth,
    body: { recipient, amount: '1.50', title: 'Too big' },
  });
  check('per-invoice cap enforced', over.status === 403 && over.body.code === 'OVER_PER_INVOICE_CAP',
    `${over.body.code}`);

  // Exactly at the cap must pass.
  const atCap = await call('/public/invoices', {
    method: 'POST',
    headers: auth,
    body: { recipient, amount: '1.00', title: 'Exactly at the cap' },
  });
  check('exactly at the per-invoice cap allowed', atCap.status === 201, `tx ${atCap.body.txHash?.slice(0, 12)}…`);

  // Itemized totals count as one invoice, not per line.
  const sneaky = await call('/public/invoices/itemized', {
    method: 'POST',
    headers: auth,
    body: {
      recipient, title: 'Line-item workaround',
      items: [
        { description: 'a', amount: '0.80' },
        { description: 'b', amount: '0.80' },
      ],
    },
  });
  check('itemized total counted as one invoice (no per-line bypass)', sneaky.status === 403,
    `${sneaky.body.code}`);

  // Daily limit is 2. One invoice of 1 is already used, so one more fits
  // and anything after that does not.
  const second = await call('/public/invoices', {
    method: 'POST',
    headers: auth,
    body: { recipient, amount: '1.00', title: 'Second of the day' },
  });
  check('within daily limit allowed', second.status === 201);

  const third = await call('/public/invoices', {
    method: 'POST',
    headers: auth,
    body: { recipient, amount: '1.00', title: 'Over the day' },
  });
  check('daily limit enforced', third.status === 403 && third.body.code === 'OVER_DAILY_LIMIT',
    `${third.body.code} — used 2 of 2`);

  const stillOver = await call('/public/invoices', {
    method: 'POST',
    headers: auth,
    body: { recipient, amount: '0.10', title: 'Even a small one' },
  });
  check('daily limit holds for small amounts too', stillOver.status === 403,
    `${stillOver.body.code}`);

  // ═════ 7. Audit trail ═════════════════════════════════════════════════════
  say('7. Audit trail records denials, not just successes');

  const actions = await call('/public/actions', { headers: auth });
  const denied = actions.body.actions.filter((a) => a.outcome === 'denied');
  const allowed = actions.body.actions.filter((a) => a.outcome === 'allowed');
  check('allowed actions recorded', allowed.length >= 2, `${allowed.length} allowed`);
  check('denials recorded too', denied.length >= 3, `${denied.length} denied`);
  check(
    'denial carries a machine-readable reason',
    denied.every((a) => typeof a.reason === 'string' && a.reason.length > 0)
  );

  // ═════ 8. Ownership of invoices ═══════════════════════════════════════════
  say('8. A key cannot act on invoices it does not own');

  const otherKeyRes = await call('/burner/keys', {
    method: 'POST',
    body: { wallet: ownerLower, label: 'other', maxAmountUsd: 5, dailyLimitUsd: 10 },
    headers: await proof(ownerLower),
  });
  // Two keys share one burner by design: each has its own limits, and revoking
  // one leaves the other working. The real ownership boundary is the burner.
  check('second key minted', otherKeyRes.status === 201);
  const secondMe = await call('/public/me', {
    headers: { Authorization: `Bearer ${otherKeyRes.body.key}` },
  });
  check(
    'keys carry independent limits',
    secondMe.ok && secondMe.body.cappedAt.perInvoice === 5 && secondMe.body.cappedAt.daily === 10
  );

  // An invoice belonging to a completely different burner — unknown to us.
  const foreignId = '0x' + 'ab'.repeat(32);
  const touch = await call(`/public/invoices/${foreignId}/pay`, {
    method: 'POST', headers: auth, body: {},
  });
  check('cannot pay an invoice that is not ours', touch.status === 404, `status ${touch.status}`);

  // ═════ 9. Payment from the burner (gasless) ═══════════════════════════════
  say('9. Paying an invoice as the burner — gasless');

  if (!canPay) {
    console.log('   ⚠ skipped — the owner could not fund the burner with tUSD8');
    console.log('     (top up the deployer wallet and re-run to exercise this section)');
  }

  let payKey = null;

  if (canPay) {
    // Give the burner a fresh allowance so it can pay the first invoice.
    const payKeyRes = await call('/burner/keys', {
      method: 'POST',
      body: { wallet: ownerLower, label: 'payer', maxAmountUsd: 5, dailyLimitUsd: 100 },
      headers: await proof(ownerLower),
    });
    payKey = payKeyRes.body.key;

    // Issue an invoice billed *to* the burner so it is the payer.
    const issuer = privateKeyToAccount(generatePrivateKey());
    await ownerWallet.sendTransaction({ to: issuer.address, value: 10n ** 16n }).then((h) =>
      pub.waitForTransactionReceipt({ hash: h })
    );
    const issuerWallet = createWalletClient({ account: issuer, chain, transport: http(addresses.rpcUrl) });
    const { decodeEventLog } = await import('viem');
    const routerAbi = JSON.parse(
      fs.readFileSync(path.join(__dirname, '..', 'src', 'contracts', 'InvoiceRouter.json'), 'utf8')
    ).abi;

    const createRc = await pub.waitForTransactionReceipt({
      hash: await issuerWallet.writeContract({
        address: addresses.InvoiceRouter,
        abi: routerAbi,
        functionName: 'createSingleInvoice',
        args: [burnerAccount.address, USD(0.5), 'Burner pays this', '', 0n],
      }),
    });
    let incomingId;
    for (const l of createRc.logs) {
      try {
        const p = decodeEventLog({ abi: routerAbi, data: l.data, topics: l.topics });
        if (p.eventName === 'SingleInvoiceCreated') { incomingId = p.args.invoiceId; break; }
      } catch { /* not ours */ }
    }
    ok(`invoice billed to the burner — ${incomingId?.slice(0, 12)}…`);

    // Wait for the indexer, then pay it.
    let payable = false;
    for (let i = 0; i < 20 && !payable; i++) {
      const got = await call(`/public/invoices/${incomingId}`, { headers: { Authorization: `Bearer ${payKey}` } });
      payable = got.ok;
      if (!payable) await new Promise((r) => setTimeout(r, 2500));
    }
    check('invoice visible to the burner via the agent API', payable);

    const burnerGasBefore = await pub.getBalance({ address: burnerAccount.address });

    const paid = await call(`/public/invoices/${incomingId}/pay`, {
      method: 'POST', headers: { Authorization: `Bearer ${payKey}` }, body: {},
    });
    check('paid via the agent API', paid.status === 200, `tx ${paid.body.txHash?.slice(0, 12)}…`);
    check('settled gaslessly', paid.body.rail === 'AUTHORIZATION');

    const burnerGasAfter = await pub.getBalance({ address: burnerAccount.address });
    check('burner spent no tQDAY on payment', burnerGasBefore === burnerGasAfter,
      `${burnerGasBefore} → ${burnerGasAfter}`);

    const rep = await call(`/public/invoices/${incomingId}/pay`, {
      method: 'POST', headers: { Authorization: `Bearer ${payKey}` }, body: {},
    });
    // Rejected either way: ITEM_ALREADY_PAID when the line is flagged but the
    // invoice has not flipped yet, NOT_PAYABLE once it has. Both are correct.
    check(
      'cannot pay twice',
      rep.status >= 400 && /ALREADY|NOT_PAYABLE/.test(rep.body.code ?? ''),
      `status ${rep.status}, code ${rep.body.code}`
    );


  }

  // ═════ 10. Kill switches ══════════════════════════════════════════════════
  say('10. Kill switches');

  // Section 9 may have been skipped for lack of tUSD8, and its key would not
  // exist then. The kill switches are independent of that, so they get their
  // own key rather than depending on another section having run.
  const killSwitchRes = await call('/burner/keys', {
    method: 'POST',
    body: { wallet: ownerLower, label: 'kill-switch', maxAmountUsd: 5, dailyLimitUsd: 50 },
    headers: await proof(ownerLower),
  });
  const killKey = killSwitchRes.body.key;
  check('kill-switch key minted', killSwitchRes.status === 201);

  const revokeRes = await call(`/burner/keys/${keyRes.body.id}`, {
    method: 'DELETE', body: { wallet: ownerLower }, headers: await proof(ownerLower),
  });
  check('key revoked', revokeRes.ok && revokeRes.body.revokedAt);

  const afterRevoke = await call('/public/me', { headers: auth });
  check('revoked key stops working immediately', afterRevoke.status === 401);

  await call('/burner/disable-automation', {
    method: 'POST', body: { wallet: ownerLower }, headers: await proof(ownerLower),
  });
  const afterDisable = await call('/public/me', {
    headers: { Authorization: `Bearer ${killKey}` },
  });
  check('disabling automation blocks all keys', afterDisable.status === 403,
    `status ${afterDisable.status}, ${afterDisable.body.code}`);

  const reEnabled = await call('/burner/enable-automation', {
    method: 'POST',
    body: { wallet: ownerLower, rawPrivateKey: burnerKey },
    headers: await proof(ownerLower),
  });
  check('automation can be re-enabled with the key', reEnabled.status === 200);

  const afterEnable = await call('/public/me', {
    headers: { Authorization: `Bearer ${killKey}` },
  });
  check('key works again after re-enabling', afterEnable.ok,
    `status ${afterEnable.status}${afterEnable.body.code ? `, ${afterEnable.body.code}` : ''}`);

  console.log(
    failures === 0
      ? '\nAll burner and agent API checks passed.\n'
      : `\n${failures} check(s) FAILED.\n`
  );
  if (failures) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`\nFAILED: ${e.message}`);
  process.exitCode = 1;
});
