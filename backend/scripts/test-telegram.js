/**
 * Telegram integration verification.
 *
 *   node scripts/test-telegram.js
 *
 * Covers the parts that can be checked without a person typing at a phone:
 * the dashboard endpoints, command handlers against a synthetic chat, and —
 * the interesting bit — notification routing. Every outbound message goes
 * through a stub bot that records instead of sends, so the test can assert on
 * *who would have been told what*, including that the mute and preference
 * switches actually suppress delivery.
 */
import 'dotenv/config';
import { createPublicClient, createWalletClient, http } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { prisma } from '../src/db/client.js';
import { encryptForServer, decryptFromServer, generateApiKey, hashApiKey } from '../src/lib/burnerCrypto.js';
import { createChallenge, verifyProof } from '../src/lib/walletAuth.js';
import { runCommand } from '../src/bot/commands.js';
import { notifyInvoiceEvent, notifyAgentAction, setBot } from '../src/bot/notifier.js';

const API = process.env.API_URL || 'http://localhost:3001';

let failures = 0;
const say = (s) => console.log(`\n── ${s}`);
const ok = (s) => console.log(`   ✓ ${s}`);
function check(label, cond, detail = '') {
  if (cond) ok(`${label}${detail ? ` — ${detail}` : ''}`);
  else { failures++; console.error(`   ✗ ${label}${detail ? ` — ${detail}` : ''}`); }
}

const CHAT_ID = '7700000001';
// A fresh throwaway owner each run, so the account starts genuinely empty and
// nothing a person created is ever touched. The configured key pays for gas and
// is never the subject of the suite.
const owner = privateKeyToAccount(generatePrivateKey());
const funder = privateKeyToAccount(process.env.RELAYER_KEY.startsWith('0x')
  ? process.env.RELAYER_KEY : `0x${process.env.RELAYER_KEY}`);
const ownerLower = owner.address.toLowerCase();

/** Records outbound Telegram calls instead of sending them. */
const sent = [];
const stubBot = {
  api: { sendMessage: async (params) => { sent.push(params); return { message_id: sent.length }; } },
};

async function proofHeaders(wallet) {
  const challenge = await createChallenge(wallet);
  const signature = await owner.signMessage({ message: challenge.message });
  return { 'X-Wallet-Nonce': challenge.nonce, 'X-Wallet-Signature': signature };
}

async function call(path, { method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(`${API}/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body: json };
}

/** A synthetic Telegram message — the shape handlers actually receive. */
const msg = (text) => ({
  chat: { id: Number(CHAT_ID), type: 'private' },
  from: { id: 42, username: 'tester', first_name: 'Test' },
  text,
});

const cmd = (name, ...args) => runCommand(name, msg(`/${name} ${args.join(' ')}`), args);

async function main() {
  console.log('INVOXEL — Telegram integration\n');
  setBot(stubBot);

  // ═════ 1. Dashboard endpoints ════════════════════════════════════════════
  say('1. Dashboard endpoints');

  const statusBefore = await call(`/telegram/status?wallet=${ownerLower}`);
  check('status readable without a proof', statusBefore.ok);
  check('reports the bot link', statusBefore.body.bot?.includes('t.me'), statusBefore.body.bot);
  check('event catalogue exposed for the dashboard', Boolean(statusBefore.body.events?.invoicePaid));

  const unauth = await call('/telegram/link-code', {
    method: 'POST', body: { wallet: ownerLower },
  });
  check('link code requires a wallet proof', unauth.status === 401, `status ${unauth.status}`);

  const badSigner = privateKeyToAccount(generatePrivateKey());
  const challenge = await createChallenge(ownerLower);
  const forged = await badSigner.signMessage({ message: challenge.message });
  const forgedRes = await call('/telegram/link-code', {
    method: 'POST',
    body: { wallet: ownerLower },
    headers: { 'X-Wallet-Nonce': challenge.nonce, 'X-Wallet-Signature': forged },
  });
  check("someone else's signature rejected", forgedRes.status === 401, `status ${forgedRes.status}`);

  const codeRes = await call('/telegram/link-code', {
    method: 'POST', body: { wallet: ownerLower }, headers: await proofHeaders(ownerLower),
  });
  check('link code issued', codeRes.status === 200, codeRes.body.code);
  const linkCode = codeRes.body.code;
  check('code is short and unambiguous', /^[A-Z2-9]{6}$/.test(linkCode), linkCode);
  check('instructions name the bot', codeRes.body.instructions?.includes('/link'));

  // The stored expiry must be in the same unit as the clock the bot compares
  // it to. It was written in milliseconds and read in seconds, so
  // `expiresAt < now` was never true and codes lived forever.
  const row = await prisma.telegramCode.findUnique({ where: { code: linkCode } });
  const ttlSeconds = Number(row.expiresAt - row.createdAt);
  check(
    'expiry stored in seconds like the comparison clock',
    ttlSeconds > 0 && ttlSeconds <= 60 * 60,
    `ttl ${ttlSeconds}s`
  );

  // A second code supersedes the first rather than leaving two live.
  const code2 = await call('/telegram/link-code', {
    method: 'POST', body: { wallet: ownerLower }, headers: await proofHeaders(ownerLower),
  });
  const stale = await prisma.telegramCode.findUnique({ where: { code: linkCode } });
  check('old code superseded', !stale || Boolean(stale.usedAt), 'first code no longer live');

  // ═════ 2. Linking ════════════════════════════════════════════════════════
  say('2. Linking a chat to a wallet');

  const badCode = await cmd('link', 'ZZZZZZ');
  check('invalid code rejected', badCode.includes('not valid'), badCode.slice(0, 40));

  const linked = await cmd('link', code2.body.code);
  check('link succeeds with a fresh code', linked.includes('linked'), linked.slice(0, 30));
  const link = await prisma.telegramLink.findUnique({ where: { wallet: ownerLower } });
  check('chat mapped to wallet', link?.chatId === CHAT_ID, `chatId ${link?.chatId}`);

  const replay = await cmd('link', code2.body.code);
  check('code is single-use', replay.includes('not valid'), replay.slice(0, 30));

  // Codes get typed into a phone, where autocorrect and muscle memory both
  // mangle case. A case mismatch is indistinguishable from a bogus code to the
  // person reading "invalid or expired", so matching has to ignore case.
  const lowerRes = await call('/telegram/link-code', {
    method: 'POST', body: { wallet: ownerLower }, headers: await proofHeaders(ownerLower),
  });
  const lowered = await cmd('link', lowerRes.body.code.toLowerCase());
  check('code matches regardless of case', lowered.includes('linked'), lowered.slice(0, 30));

  // And expiry has to actually bite.
  const expRes = await call('/telegram/link-code', {
    method: 'POST', body: { wallet: ownerLower }, headers: await proofHeaders(ownerLower),
  });
  await prisma.telegramCode.update({
    where: { code: expRes.body.code },
    data: { expiresAt: BigInt(Math.floor(Date.now() / 1000) - 1) },
  });
  const expired = await cmd('link', expRes.body.code);
  check('expired code rejected', expired.includes('not valid'), expired.slice(0, 30));

  const addr = await cmd('address');
  check('/address reports the wallet', addr.includes(owner.address), owner.address);
  check('/address is checksummed', addr === `Linked wallet: <code>${owner.address}</code>`, addr);

  // ═════ 3. API key registration ═══════════════════════════════════════════
  say('3. Registering an API key from chat');

  // Ensure a burner exists, then mint a key against it. Upserted rather than
  // deleted and recreated: a burner can hold real funds and its key may exist
  // in no backup, so nothing in a test may remove one. A row that is already
  // here is kept exactly as it is — including its key material.
  const burnerKey = generatePrivateKey();
  const burnerAccount = privateKeyToAccount(burnerKey);
  const burnerRow = await prisma.burnerWallet.upsert({
    where: { wallet: ownerLower },
    create: {
      wallet: ownerLower,
      burnerAddress: burnerAccount.address.toLowerCase(),
      encryptedKeyUser: 'v1.AAAA.AAAA.AAAA',
      encryptedKeyServer: encryptForServer(burnerKey),
      automationEnabled: true,
      createdAt: BigInt(Math.floor(Date.now() / 1000)),
    },
    update: {
      // Only automation is turned back on, so the assertions below are
      // deterministic. Everything else, keys included, is left untouched.
      automationEnabled: true,
    },
  });

  const plaintextKey = generateApiKey();
  await prisma.apiKey.create({
    data: {
      wallet: ownerLower,
      keyHash: hashApiKey(plaintextKey),
      label: 'Telegram test',
      maxAmountUsd: 25,
      dailyLimitUsd: 50,
      usageResetAt: BigInt(Date.now() + 86400_000),
      createdAt: BigInt(Math.floor(Date.now() / 1000)),
    },
  });

  const noKey = await cmd('balance');
  check('explains how to get a key when none is registered', noKey.includes('/apikey'), noKey.slice(0, 30));

  const badKey = await cmd('apikey', 'not-a-key');
  check('malformed key rejected with guidance', badKey.includes('ivx_live_'), badKey.slice(0, 40));

  const registered = await cmd('apikey', plaintextKey);
  check('key registered', registered.includes('registered'), registered.slice(0, 30));
  check('caps shown to the user', registered.includes('25 tUSD8') && registered.includes('50 tUSD8'));
  check('explains the caps are server-side', registered.includes('server-side'));

  const stored = await prisma.telegramLink.findUnique({ where: { wallet: ownerLower } });
  check('key stored encrypted, not in the clear', Boolean(stored.encryptedApiKey) && !stored.encryptedApiKey.includes(plaintextKey.slice(12)));
  check('stored key round-trips', decryptFromServer(stored.encryptedApiKey) === plaintextKey);

  // ═════ 4. Read commands ══════════════════════════════════════════════════
  say('4. Read commands');

  const bal = await cmd('balance');
  check('/balance shows allowance', bal.includes('25') && bal.includes('50'), bal.split('\n').length + ' lines');
  check('/balance warns about gas', /gas|tQDAY/.test(bal));

  const empty = await cmd('invoices');
  check('/invoices handles an empty account', empty.includes('No invoices yet'), empty.slice(0, 40));

  const unknown = await cmd('status', '0x' + 'ab'.repeat(32));
  check('/status handles an unknown id without crashing', unknown.length > 0, unknown.slice(0, 50));

  // ═════ 5. Creating an invoice from chat ══════════════════════════════════
  say('5. Creating an invoice from chat');

  // Give the burner gas so it can actually issue one.
  const rpc = process.env.AEVUM_RPC_URL || 'https://rpc-test.qday.info';
  const pub = createPublicClient({ transport: http(rpc) });
  // Gas comes from the configured key. The throwaway owner holds none and needs
  // none — every command it runs is a read or an action the server signs.
  const funderWallet = createWalletClient({ account: funder, transport: http(rpc) });
  const fund = await funderWallet.sendTransaction({
    // The burner that is actually registered, which is not necessarily the one
    // generated just above — an existing row is left as it is.
    to: burnerRow.burnerAddress, value: 10n ** 16n,
  });
  await pub.waitForTransactionReceipt({ hash: fund });

  const usage = await cmd('create');
  check('usage shown when args are missing', usage.includes('/create'), usage.split('\n')[0]);

  const badAmount = await cmd('create', 'abc', owner.address, 'Test');
  check('bad amount rejected clearly', badAmount.includes('Amount problem'), badAmount.slice(0, 50));

  const badAddr = await cmd('create', '5', '0xnothex', 'Test');
  check('bad address rejected', badAddr.includes('wallet address'), badAddr.slice(0, 50));

  const created = await cmd('create', '0.25', owner.address, 'Consulting — November');
  check('invoice created from chat', created.includes('Invoice created'), created.split('\n')[0]);
  check('multi-word title preserved', created.includes('Consulting — November'));
  check('reports remaining allowance', created.includes('Used today'), created.split('\n').slice(-2).join(' | '));

  // ═════ 6. Notification routing ═══════════════════════════════════════════
  say('6. Notification routing');

  sent.length = 0;
  await notifyInvoiceEvent('invoiceCreated', {
    invoiceId: '0x' + 'cd'.repeat(32),
    creator: '0x' + '11'.repeat(20),
    recipient: ownerLower,
    amount: 250000n,
    title: 'Alert check',
  });
  check('payer notified of a new invoice', sent.length === 1, `${sent.length} message(s)`);
  check('message includes the amount', sent[0]?.text.includes('0.25'), '0.25 tUSD8');
  check('sent to the linked chat', sent[0]?.chat_id === CHAT_ID);

  sent.length = 0;
  await notifyAgentAction({
    wallet: ownerLower, tool: 'create_invoice', outcome: 'allowed',
    amount: '250000', invoiceId: '0x' + 'cd'.repeat(32),
  });
  check('allowed automation mirrored to chat', sent.length === 1 && sent[0].text.includes('Automation'));

  sent.length = 0;
  await notifyAgentAction({
    wallet: ownerLower, tool: 'pay_invoice', outcome: 'denied', reason: 'OVER_DAILY_LIMIT',
  });
  check('refusals mirrored too', sent.length === 1 && sent[0].text.includes('blocked'));
  check('refusal says why', sent[0].text.includes('OVER_DAILY_LIMIT'));

  // ═════ 7. Mute and preference switches actually suppress ═════════════════
  say('7. Mute and preferences suppress delivery');

  sent.length = 0;
  const muted = await cmd('mute', '1h');
  check('/mute acknowledges', muted.includes('Muted'), muted.trim());
  await notifyInvoiceEvent('invoicePaid', {
    invoiceId: '0x' + 'ee'.repeat(32), creator: ownerLower,
    recipient: '0x' + '11'.repeat(20), title: 'While muted', totalPaid: 100000n,
  });
  check('nothing delivered while muted', sent.length === 0, `${sent.length} message(s)`);

  await cmd('unmute');
  sent.length = 0;
  await notifyInvoiceEvent('invoicePaid', {
    invoiceId: '0x' + 'ee'.repeat(32), creator: ownerLower,
    recipient: '0x' + '11'.repeat(20), title: 'After unmute', totalPaid: 100000n,
  });
  check('delivery resumes after /unmute', sent.length === 1, `${sent.length} message(s)`);

  sent.length = 0;
  await cmd('alerts', 'off');
  await notifyInvoiceEvent('invoicePaid', {
    invoiceId: '0x' + 'ff'.repeat(32), creator: ownerLower,
    recipient: '0x' + '11'.repeat(20), title: 'Alerts off', totalPaid: 100000n,
  });
  check('/alerts off silences delivery', sent.length === 0, `${sent.length} message(s)`);

  await cmd('alerts', 'on');
  sent.length = 0;
  await notifyInvoiceEvent('invoiceExpired', {
    invoiceId: '0x' + 'ab'.repeat(32), creator: ownerLower,
    recipient: '0x' + '11'.repeat(20), title: 'Alerts on again',
  });
  check('/alerts on restores delivery', sent.length === 1, `${sent.length} message(s)`);

  // ═════ 8. Unlink ═════════════════════════════════════════════════════════
  say('8. Unlink');

  sent.length = 0;
  await notifyInvoiceEvent('invoicePaid', {
    invoiceId: '0x' + 'c1'.repeat(32), creator: ownerLower,
    recipient: '0x' + '11'.repeat(20), title: 'Before unlink', totalPaid: 1n,
  });
  check('delivered while linked', sent.length === 1);

  const unlinked = await cmd('unlink');
  check('/unlink confirms', unlinked.includes('Unlinked'), unlinked.trim());

  sent.length = 0;
  await notifyInvoiceEvent('invoicePaid', {
    invoiceId: '0x' + 'c2'.repeat(32), creator: ownerLower,
    recipient: '0x' + '11'.repeat(20), title: 'After unlink', totalPaid: 1n,
  });
  check('nothing delivered after unlink', sent.length === 0, `${sent.length} message(s)`);

  const noWallet = await cmd('balance');
  check('unlinked chat is told to link', noWallet.includes('/link'), noWallet.slice(0, 40));

  // ═════ 9. Unsubscribe endpoint ═══════════════════════════════════════════
  say('9. Dashboard endpoints for prefs and mute');

  await prisma.telegramLink.upsert({
    where: { wallet: ownerLower },
    create: { wallet: ownerLower, chatId: '7700000002', linkedAt: BigInt(Math.floor(Date.now() / 1000)), prefs: {} },
    update: { chatId: '7700000002' },
  });

  const prefsRes = await call('/telegram/prefs', {
    method: 'POST',
    body: { wallet: ownerLower, prefs: { invoicePaid: false, agentAction: true, bogusEvent: true } },
    headers: await proofHeaders(ownerLower),
  });
  check('prefs updated', prefsRes.status === 200);
  check('unknown event keys ignored', prefsRes.body.prefs.bogusEvent === undefined);
  check('known keys applied', prefsRes.body.prefs.invoicePaid === false);

  const muteRes = await call('/telegram/mute', {
    method: 'POST', body: { wallet: ownerLower, seconds: 600 },
    headers: await proofHeaders(ownerLower),
  });
  check('mute endpoint works', muteRes.status === 200);

  const badMute = await call('/telegram/mute', {
    method: 'POST', body: { wallet: ownerLower, seconds: 99999999 },
    headers: await proofHeaders(ownerLower),
  });
  check('implausible mute rejected', badMute.status === 400, `status ${badMute.status}`);

  const unlinkRes = await call('/telegram/unlink', {
    method: 'POST', body: { wallet: ownerLower }, headers: await proofHeaders(ownerLower),
  });
  check('unlink endpoint works', unlinkRes.status === 200 && unlinkRes.body.unlinked === true);

  // ═════ 10. Bot process is actually live ══════════════════════════════════
  say('10. Bot connectivity');

  const health = await call('/health');
  check('health reports Telegram', Boolean(health.body.checks?.telegram), JSON.stringify(health.body.checks?.telegram));
  check('bot connected', health.body.checks?.telegram?.connected === true);

  console.log(
    failures === 0 ? '\nAll Telegram checks passed.\n' : `\n${failures} check(s) FAILED.\n`
  );
  if (failures) process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error(`\nFAILED: ${e.stack || e.message}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
