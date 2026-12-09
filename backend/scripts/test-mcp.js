/**
 * MCP server verification over the real stdio transport.
 *
 *   node scripts/test-mcp.js
 *
 * Spawns the server as Claude Desktop would and speaks JSON-RPC to it, so this
 * exercises the actual protocol path rather than calling handlers in-process.
 *
 * The first half needs no wallet and is the part that matters most structurally:
 * that the server boots, that every tool advertises a usable schema, and that a
 * failure produces guidance rather than a stack trace.
 *
 * The second half runs only when live credentials are supplied:
 *
 *   INVOXEL_TEST_WALLET  0x…  the wallet that owns the burner
 *   INVOXEL_TEST_KEY     ivx_live_…  a key for it (or it is created if the
 *                                  wallet key is in INVOXEL_TEST_WALLET_KEY)
 *
 * That gating is deliberate: live runs move real tUSD8, and those should only
 * ever move through a wallet the project owner holds.
 */
import 'dotenv/config';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { linkReachability } from '../src/api/mcp.js';
import { hasWalletAccess, revokeWalletAccess } from '../src/mcp/oauth.js';
import { prisma } from '../src/db/client.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createPublicClient, createWalletClient, http } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const API_URL = process.env.INVOXEL_API_URL || 'http://localhost:3001';
const API_KEY = process.env.INVOXEL_API_KEY || 'ivx_live_' + '0'.repeat(60);

let failures = 0;
const say = (s) => console.log(`\n── ${s}`);
const ok = (s) => console.log(`   ✓ ${s}`);
function check(label, cond, detail = '') {
  if (cond) ok(`${label}${detail ? ` — ${detail}` : ''}`);
  else { failures++; console.error(`   ✗ ${label}${detail ? ` — ${detail}` : ''}`); }
}

const EXPECTED_TOOLS = [
  'list_invoices', 'get_invoice', 'get_balance', 'get_summary',
  'create_invoice', 'create_itemized_invoice', 'quote_payment', 'pay_invoice', 'cancel_invoice',
];

/** Start the server exactly as a client would. */
async function connect(env = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    // Resolved against this file rather than the working directory. A bare
    // relative path made the whole suite pass or fail depending on where it was
    // invoked from — the child would exit immediately and every check would
    // report a misleading "Connection closed".
    args: [fileURLToPath(new URL('../src/mcp/index.js', import.meta.url))],
    env: { ...process.env, INVOXEL_API_URL: API_URL, INVOXEL_API_KEY: API_KEY, ...env },
    stderr: 'pipe',
  });

  const client = new Client({ name: 'test-harness', version: '1.0.0' });
  await client.connect(transport);

  const stderr = [];
  transport.stderr?.on('data', (d) => stderr.push(d.toString()));

  return { client, transport, stderr };
}

/**
 * Register a burner for `wallet` and mint an API key against it, using the same
 * wallet-ownership proof the dashboard sends.
 *
 * Funded from the deployer wallet so the fixture can actually transact — the
 * tUSD8 lands in a burner belonging to the supplied wallet, so it stays
 * recoverable by whoever holds that key.
 */
async function provisionFixture(wallet, rawWalletKey) {
  const rpc = process.env.AEVUM_RPC_URL || 'https://rpc-test.qday.info';
  const account = privateKeyToAccount(rawWalletKey.startsWith('0x') ? rawWalletKey : `0x${rawWalletKey}`);
  if (account.address.toLowerCase() !== wallet.toLowerCase()) {
    throw new Error(`key does not derive ${wallet} (it derives ${account.address})`);
  }

  const pub = createPublicClient({ transport: http(rpc) });

  const proof = async () => {
    const ch = await fetch(`${API_URL}/api/auth/challenge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ wallet: account.address }),
    }).then((r) => r.json());
    const signature = await account.signMessage({ message: ch.message });
    return { 'X-Wallet-Nonce': ch.nonce, 'X-Wallet-Signature': signature };
  };

  const send = async (path, { method = 'POST', body, headers = {} } = {}) => {
    const r = await fetch(`${API_URL}/api${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body ?? {}),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${j.error ?? ''}`);
    return j;
  };

  // Never remove an existing burner. It can hold real funds and its key may
  // exist in no backup, so there is no version of this that is safe to delete.
  // If one is already here the fixture is not ours to recreate — stop, and let
  // the caller point at a different wallet or clear it themselves.
  const existing = await fetch(`${API_URL}/api/burner?wallet=${account.address.toLowerCase()}`).then((r) => r.json());
  if (existing.exists) {
    throw new Error(
      `${account.address} already has a burner. This suite will not remove it — ` +
        'use a different INVOXEL_TEST_WALLET_KEY, or clear it yourself from the dashboard.'
    );
  }

  const burnerKey = generatePrivateKey();
  const burner = privateKeyToAccount(burnerKey);

  await send('/burner/create', {
    body: {
      wallet: account.address,
      burnerAddress: burner.address,
      encryptedKeyUser: 'v1.AAAA.AAAA.AAAA',
      rawPrivateKey: burnerKey,
    },
    headers: await proof(),
  });

  // Fund the burner so it can create (needs tQDAY) and pay (needs tUSD8).
  // Prefer the test wallet as the source: value then stays inside the wallet
  // family the owner holds, and the deployer keeps its tQDAY for relaying.
  const funderKey = process.env.INVOXEL_TEST_WALLET_KEY || process.env.RELAYER_KEY;
  const funder = privateKeyToAccount(funderKey.startsWith('0x') ? funderKey : `0x${funderKey}`);
  const funderWallet = createWalletClient({ account: funder, transport: http(rpc) });

  // Gas for the burner to sign transactions. Sized to what the funder can
  // actually afford — a fixed amount fails outright when the funder is low,
  // which says nothing about the code under test.
  const funderGas = await pub.getBalance({ address: funder.address });
  const gasGift = funderGas > 5n * 10n ** 16n ? 10n ** 16n : funderGas / 2n;
  if (gasGift === 0n) throw new Error('the funder has no tQDAY to give the burner for gas');

  const gasTx = await funderWallet.sendTransaction({ to: burner.address, value: gasGift });
  await pub.waitForTransactionReceipt({ hash: gasTx });

  const tokenAbi = [
    { type: 'function', name: 'transfer', stateMutability: 'nonpayable',
      inputs: [{ name: 'to', type: 'address' }, { name: 'v', type: 'uint256' }],
      outputs: [{ name: '', type: 'bool' }] },
    { type: 'function', name: 'balanceOf', stateMutability: 'view',
      inputs: [{ name: '', type: 'address' }], outputs: [{ name: '', type: 'uint256' }] },
  ];
  const TOKEN = '0x456569838f1d43009A91ebA4263147Afd7233483';

  // Sized from what the funder actually holds rather than a fixed figure: the
  // run needs enough for one payment plus headroom, and a hardcoded amount
  // would silently skip funding whenever the balance dipped below it.
  const WANTED = 1_000_000n; // 1 tUSD8
  const bal = await pub.readContract({ address: TOKEN, abi: tokenAbi, functionName: 'balanceOf', args: [funder.address] });
  const fundAmount = bal > WANTED ? WANTED : bal / 2n;

  if (fundAmount > 0n) {
    const t = await funderWallet.writeContract({
      address: TOKEN, abi: tokenAbi, functionName: 'transfer', args: [burner.address, fundAmount],
    });
    await pub.waitForTransactionReceipt({ hash: t });
    console.log(`   funded burner with ${Number(fundAmount) / 1e6} tUSD8 (funder kept ${Number(bal - fundAmount) / 1e6})`);
  } else {
    console.log(`   ⚠ funder holds only ${Number(bal) / 1e6} tUSD8 — burner left unfunded`);
  }

  const keyRes = await send('/burner/keys', {
    body: { wallet: account.address, label: 'MCP test', maxAmountUsd: 25, dailyLimitUsd: 100 },
    headers: await proof(),
  });

  console.log(`   burner ${burner.address}`);
  return { apiKey: keyRes.key, burnerAddress: burner.address };
}

/**
 * Issue an invoice billed TO the burner, from a wallet outside it.
 *
 * The MCP can only pay an invoice where the burner is the payer, so the live
 * run needs someone else to bill it first. Creation moves no tUSD8 — only gas —
 * so this is cheap and keeps the value that does move inside the test wallet.
 */
async function billTheBurner(burnerAddress, title = 'Billed to the burner') {
  const rpc = process.env.AEVUM_RPC_URL || 'https://rpc-test.qday.info';
  const funderKey = process.env.INVOXEL_TEST_WALLET_KEY || process.env.RELAYER_KEY;
  const funder = privateKeyToAccount(funderKey.startsWith('0x') ? funderKey : `0x${funderKey}`);
  const wallet = createWalletClient({ account: funder, transport: http(rpc) });
  const pub = createPublicClient({ transport: http(rpc) });

  const { readFileSync } = await import('node:fs');
  const routerAbi = JSON.parse(readFileSync('src/contracts/InvoiceRouter.json', 'utf8')).abi;
  const ROUTER = JSON.parse(readFileSync('src/contracts/addresses.json', 'utf8')).InvoiceRouter;

  // Bill a modest amount the burner can definitely cover — the point of the
  // exercise is the payment path, not draining the fixture.
  const TOKEN = '0x456569838f1d43009A91ebA4263147Afd7233483';
  const tokenAbi = [
    { type: 'function', name: 'balanceOf', stateMutability: 'view',
      inputs: [{ name: '', type: 'address' }], outputs: [{ name: '', type: 'uint256' }] },
  ];
  const burnerBal = await pub.readContract({
    address: TOKEN, abi: tokenAbi, functionName: 'balanceOf', args: [burnerAddress],
  });
  // A tenth of what it holds, capped at 0.1 tUSD8 — enough to prove the
  // payment path without draining the fixture.
  const bill = burnerBal / 10n > 100000n ? 100000n : burnerBal / 10n;
  if (bill === 0n) throw new Error('the burner holds no tUSD8 to pay with');

  const hash = await wallet.writeContract({
    address: ROUTER,
    abi: routerAbi,
    functionName: 'createSingleInvoice',
    args: [burnerAddress, bill, title, 'paid via the MCP', 0n],
  });
  const rc = await pub.waitForTransactionReceipt({ hash });

  const { decodeEventLog } = await import('viem');
  for (const l of rc.logs) {
    try {
      const parsed = decodeEventLog({ abi: routerAbi, data: l.data, topics: l.topics });
      if (parsed.eventName === 'SingleInvoiceCreated') return parsed.args.invoiceId;
    } catch { /* not ours */ }
  }
  throw new Error('could not read the invoice id from the receipt');
}

async function main() {
  console.log('INVOXEL — MCP server\n');

  // ═════ 1. Server boots and negotiates ═════════════════════════════════════
  say('1. Server startup and protocol handshake');

  const { client, transport, stderr } = await connect();

  const info = client.getServerVersion();
  check('server identifies itself', info?.name === 'invoxel', `${info?.name} v${info?.version}`);

  const caps = client.getServerCapabilities();
  check('advertises tool support', Boolean(caps?.tools), Object.keys(caps ?? {}).join(', '));

  // ═════ 2. Tool surface ════════════════════════════════════════════════════
  say('2. Tool surface');

  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);

  check('registers all 9 tools', names.length === 9, `${names.length} tools`);
  for (const expected of EXPECTED_TOOLS) {
    check(`tool present: ${expected}`, names.includes(expected));
  }
  check('no unexpected tools', EXPECTED_TOOLS.every((t) => names.includes(t)) && names.length === EXPECTED_TOOLS.length);

  const descriptions = tools.filter((t) => t.description && t.description.length > 40);
  check('every tool is documented', descriptions.length === tools.length,
    `${descriptions.length}/${tools.length} with a substantial description`);

  // A model that cannot see what a tool costs will guess. Make sure the spend
  // consequences are spelled out on every tool that can move value.
  const spending = ['create_invoice', 'create_itemized_invoice', 'pay_invoice'];
  for (const name of spending) {
    const t = tools.find((x) => x.name === name);
    const mentions =
      /cap|allowance|limit|refus/i.test(t.description ?? '') &&
      /not|never|refused|nothing/i.test(t.description ?? '');
    check(`${name} documents the refusal behaviour`, mentions);
  }

  // Schemas must be present and shaped sanely — a tool with no schema is
  // unusable no matter how good its description is.
  for (const t of tools) {
    const props = Object.keys(t.inputSchema?.properties ?? {});
    // JSON Schema drops `required` entirely when nothing is required, so its
    // absence is the correct encoding of "all optional", not a missing field.
    const required = t.inputSchema?.required ?? [];
    const valid = Array.isArray(t.inputSchema?.required) || required.length === 0;
    check(`${t.name} has a schema`, t.inputSchema?.type === 'object', `${props.length} params`);
    check(
      `${t.name} required fields are well formed`,
      valid,
      required.length ? `required: ${required.join(', ')}` : 'all optional'
    );
  }

  // ═════ 3. Failure surfaces as guidance, not a stack trace ═════════════════
  say('3. Error handling');

  // Deliberately invalid key: the model must get something it can act on.
  await transport.close();

  const bad = await connect({ INVOXEL_API_KEY: 'ivx_live_' + 'deadbeef'.repeat(8) });
  const badRes = await bad.client.callTool({
    name: 'get_balance',
    arguments: {},
  });
  check('bad key produces a tool error', badRes.isError === true);
  const errText = badRes.content?.[0]?.text ?? '';
  check('error is prose, not a stack trace', !/at .*\.js:/.test(errText), errText.slice(0, 70));
  check('error tells the caller what to do', /dashboard|new key|invalid/i.test(errText), errText.slice(0, 70));

  const missingArgs = await bad.client.callTool({
    name: 'get_invoice',
    arguments: {},
  }).catch((e) => ({ isError: true, content: [{ text: String(e.message) }] }));
  check('missing required args rejected', missingArgs.isError === true, 'no crash');

  const malformedId = await bad.client.callTool({
    name: 'get_invoice',
    arguments: { invoiceId: 'not-an-id' },
  }).catch((e) => ({ isError: true, content: [{ text: String(e.message) }] }));
  check('malformed invoice id rejected', malformedId.isError === true);

  // The startup probe should have logged the problem to stderr, not stdout.
  const errOut = bad.stderr.join('');
  check('diagnostics go to stderr, not stdout', errOut.includes('could not verify') || errOut.includes('ready'),
    errOut.split('\n').filter(Boolean).slice(-1)[0]?.slice(0, 60));

  await bad.transport.close();

  // ═════ 4. Live tool calls (opt-in) ════════════════════════════════════════
  say('4. Live tool calls');

  let liveKey = process.env.INVOXEL_TEST_KEY;
  let provisionedBurner = null;
  const liveWallet = process.env.INVOXEL_TEST_WALLET;
  const walletKey = process.env.INVOXEL_TEST_WALLET_KEY;

  // If a wallet key is supplied but no API key, provision the fixture:
  // register a burner under that wallet and mint a capped key for it. This is
  // what the dashboard does, done headlessly so one command runs the whole
  // thing.
  if (!liveKey && liveWallet && walletKey) {
    say('4a. Provisioning the test agent fixture');
    try {
      const fixture = await provisionFixture(liveWallet, walletKey);
      liveKey = fixture.apiKey;
      provisionedBurner = fixture.burnerAddress;
      ok('burner registered and API key minted');
    } catch (e) {
      console.log(`   ⚠ could not provision: ${e.message}`);
    }
  }

  if (!liveKey || !liveWallet) {
    console.log('   ⚠ skipped — set INVOXEL_TEST_WALLET and INVOXEL_TEST_KEY to run');
    console.log('     (or INVOXEL_TEST_WALLET + INVOXEL_TEST_WALLET_KEY to provision one)');
    console.log('     These move real tUSD8, so they only run against a wallet you hold.');
  } else {
    check('using the supplied test wallet', liveWallet.startsWith('0x'), liveWallet);
    const burnerForPaying = provisionedBurner || process.env.INVOXEL_TEST_BURNER || null;
    const burnerGas = async (addr) => {
      if (!addr) return null;
      const { createPublicClient, http } = await import('viem');
      const p = createPublicClient({
        transport: http(process.env.AEVUM_RPC_URL || 'https://rpc-test.qday.info'),
      });
      return (await p.getBalance({ address: addr })).toString();
    };

    const live = await connect({ INVOXEL_API_KEY: liveKey });

    const call = async (name, args = {}) => {
      const r = await live.client.callTool({ name, arguments: args });
      const text = r.content?.[0]?.text ?? '';
      let parsed;
      try { parsed = JSON.parse(text); } catch { parsed = { raw: text }; }
      return { ...parsed, _isError: r.isError === true, _text: text };
    };

    // A failing tool call has to explain itself, or the output is unfixable.
    const explain = (label, res) =>
      res._isError ? ` — FAILED: ${res._text.slice(0, 110)}` : '';

    const bal = await call('get_balance');
    check('get_balance', !bal._isError, `tUSD8 ${bal.tUSD8}, tQDAY ${bal.tQDAY}`);
    check('reports the allowance', typeof bal.allowance?.perInvoice === 'number',
      `${bal.allowance?.perInvoice}/invoice, ${bal.allowance?.remainingToday} left today`);
    check('burner address reported', bal.burnerAddress?.startsWith('0x'), bal.burnerAddress);
    check('burner is funded to transact', Number(bal.tUSD8) > 0, `${bal.tUSD8} tUSD8`);

    const before = bal.allowance.remainingToday;

    // ── create ──────────────────────────────────────────────────────────
    const created = await call('create_invoice', {
      recipient: liveWallet,
      amount: '0.25',
      title: 'MCP smoke test',
    });
    check('create_invoice', !created._isError, created.invoiceId?.slice(0, 14) + '…');
    check('returns a pay link', typeof created.payUrl === 'string', created.payUrl);
    check('allowance decreased', created.allowanceRemainingToday === before - 1,
      `${before} → ${created.allowanceRemainingToday}`);

    const fetched = await call('get_invoice', { invoiceId: created.invoiceId });
    check('get_invoice sees it', !fetched._isError && fetched.title === 'MCP smoke test',
      `${fetched.status}, ${fetched.totalAmount} tUSD8`);

    const list = await call('list_invoices', { limit: 5 });
    check('list_invoices includes it', list.count >= 1, `${list.count} invoice(s)`);

    // ── itemized ────────────────────────────────────────────────────────
    const itemized = await call('create_itemized_invoice', {
      recipient: liveWallet,
      title: 'MCP itemized',
      items: [
        { description: 'Discovery', amount: '0.2' },
        { description: 'Build', amount: '0.3' },
      ],
    });
    check('create_itemized_invoice', !itemized._isError,
      `${itemized.itemCount} lines, ${itemized.amount} tUSD8`);

    // ── quote ───────────────────────────────────────────────────────────
    const quoted = await call('quote_payment', {
      invoiceId: itemized.invoiceId,
      itemIndexes: [1],
    });
    check('quote_payment prices one line', !quoted._isError && quoted.total === '0.30',
      `${quoted.total} for line 1`);
    check('quote reports cap fit', quoted.fitsPerInvoiceCap === true && quoted.fitsDailyAllowance === true);
    check('quote is read-only — nothing was paid', quoted.payable === true, quoted.invoiceStatus);

    // ── cap enforcement through the tool surface ────────────────────────
    const overCap = await call('create_invoice', {
      recipient: liveWallet,
      amount: String(bal.allowance.perInvoice + 1),
      title: 'Should be refused',
    });
    check('over-cap creation refused by the tool', overCap._isError === true);
    check('refusal is actionable', /cap/i.test(overCap._text), overCap._text.slice(0, 70));
    check('refusal says nothing happened', /not (been )?created|nothing/i.test(overCap._text),
      overCap._text.slice(0, 90));

    // ── cancel ──────────────────────────────────────────────────────────
    const cancelled = await call('cancel_invoice', { invoiceId: itemized.invoiceId });
    check('cancel_invoice', !cancelled._isError || /already/i.test(cancelled._text),
      cancelled._text.slice(0, 50));

    // ── pay an invoice billed TO the burner ─────────────────────────────
    // The burner has been issuing invoices; to exercise pay_invoice it must be
    // the payer, so bill it from outside.
    say('4b. Paying an invoice billed to the burner (gasless)');
    const incomingId = await billTheBurner(burnerForPaying, liveWallet);
    check('incoming invoice created', Boolean(incomingId), incomingId?.slice(0, 14) + '…');

    let payable = null;
    for (let i = 0; i < 20 && !payable; i++) {
      const probe = await call('get_invoice', { invoiceId: incomingId }).catch(() => null);
      if (probe && !probe._isError) payable = probe;
      else await new Promise((r) => setTimeout(r, 2500));
    }
    check('incoming invoice visible to the agent', Boolean(payable));

    if (payable) {
      const gasBefore = await burnerGas(burnerForPaying);
      const paid = await call('pay_invoice', { invoiceId: incomingId });
      check('pay_invoice', !paid._isError, `${paid.amount} tUSD8, tx ${paid.txHash?.slice(0, 12)}…`);
      check('settled via the gasless rail', paid.rail === 'AUTHORIZATION', paid.rail);

      const gasAfter = await burnerGas(burnerForPaying);
      check('burner spent no tQDAY paying', gasBefore === gasAfter,
        `${gasBefore} → ${gasAfter}`);
    }

    // ── summary ─────────────────────────────────────────────────────────
    const summary = await call('get_summary');
    check('get_summary', !summary._isError,
      `${summary.totalInvoices} invoice(s), ${summary.settlementRate}% settled`);
    check('summary counts by status', typeof summary.byStatus?.PENDING === 'number');
    check('summary shows recent actions', Array.isArray(summary.recentActions),
      `${summary.recentActions?.length} action(s)`);

    const ghost = await call('quote_payment', { invoiceId: '0x' + 'ab'.repeat(32) });
    check('quote against unknown invoice is refused cleanly', ghost._isError, ghost._text.slice(0, 60));

    await live.transport.close();
  }

  // ═════ 5. Is the connector link something Claude can actually open? ══════
  //
  // A remote connector must be https on a public host. A link built from a
  // local request is http://localhost:3001/…, which Claude cannot resolve — and
  // an unopenable connector does not error out, it silently falls back to asking
  // for a bearer token by hand. That reads as "the app wants an API key pasted
  // in", so this is worth guarding explicitly.
  say('5. Connector link reachability');
  {
    const cases = [
      ['http://localhost:3001/mcp/x', false, 'loopback'],
      ['http://127.0.0.1:3001/mcp/x', false, 'loopback ip'],
      ['http://192.168.1.20:3001/mcp/x', false, 'private lan'],
      ['http://10.0.0.4:3001/mcp/x', false, 'private lan'],
      ['http://172.16.0.9:3001/mcp/x', false, 'private lan'],
      ['http://demo.example.com/mcp/x', false, 'public but plain http'],
      ['https://demo.example.com/mcp/x', true, 'public https'],
      ['https://xxxx.ngrok-free.app/mcp/y', true, 'ngrok https'],
    ];
    for (const [url, want, why] of cases) {
      const r = linkReachability(url);
      check(
        `${url} → ${want ? 'reachable' : 'blocked'} (${why})`,
        r.reachable === want && (want ? r.warning === null : Boolean(r.warning)),
        r.warning ? r.warning.slice(0, 48) + '…' : 'ok'
      );
    }
  }

  // ═════ 6. Disconnect revokes the connector — and only the connector ═════
  //
  // Removing the connector inside Claude gives us no signal at all, so the
  // token we minted would otherwise stay usable until it expired. The property
  // worth pinning is the negative one: cutting one wallet off must leave every
  // other wallet, and every other thing that key does, completely alone.
  say('6. Disconnect');
  {
    const mine = '0x' + 'cd'.repeat(20);
    const stranger = '0x' + 'ab'.repeat(20);

    const stamp = Date.now();

    // ApiKey.wallet is a real foreign key, so the owner has to exist first —
    // which is also the shape the app creates. Upserted rather than created,
    // so a run that failed part-way through does not poison the next one.
    const mkBurner = (wallet) =>
      prisma.burnerWallet.upsert({
        where: { wallet },
        create: {
          wallet,
          burnerAddress: `0x${wallet.slice(2, 12)}${String(stamp).padStart(54, '0')}`.slice(0, 42),
          encryptedKeyUser: 'test-only',
          createdAt: BigInt(Math.floor(stamp / 1000)),
        },
        update: {},
      });

    const mkKey = (wallet) =>
      prisma.apiKey.create({
        data: {
          wallet,
          keyHash: `test-${wallet}-${stamp}-${Math.random().toString(36).slice(2)}`,
          maxAmountUsd: 1,
          dailyLimitUsd: 1,
          usageResetAt: BigInt(stamp),
          createdAt: BigInt(Math.floor(stamp / 1000)),
        },
      });

    // Sweep anything a previous failed run left behind. The counts asserted
    // below have to describe this run, not the sum of every run so far.
    await prisma.oAuthCredential.deleteMany({ where: { key: { startsWith: 't-' } } });
    await prisma.apiKey.deleteMany({ where: { keyHash: { startsWith: 'test-' } } });

    await mkBurner(mine);
    await mkBurner(stranger);
    const mineKey = await mkKey(mine);
    const strangerKey = await mkKey(stranger);

    // All three shapes the handshake produces: the link token names the wallet
    // outright, the access and refresh tokens name the key they act through.
    const mk = (kind, payload) =>
      prisma.oAuthCredential.create({
        data: {
          kind,
          key: `t-${Date.now()}-${Math.random().toString(36).slice(2)}`,
          payload: JSON.stringify(payload),
          issuedAt: BigInt(Date.now()),
        },
      });

    await mk('mcp-link', { wallet: mine, apiKeyId: mineKey.id });
    await mk('access', { apiKeyId: mineKey.id });
    await mk('refresh', { apiKeyId: mineKey.id });
    const strangerCred = await mk('access', { apiKeyId: strangerKey.id });

    check('a live credential counts as connected', (await hasWalletAccess(mine)) === true);

    const revoked = await revokeWalletAccess(mine);
    check('disconnect revokes the connector credentials', revoked === 3, `${revoked} revoked`);
    check('the wallet is no longer connected', (await hasWalletAccess(mine)) === false);

    const survivor = await prisma.oAuthCredential.findUnique({
      where: { kind_key: { kind: strangerCred.kind, key: strangerCred.key } },
    });
    check('another wallet is left completely alone', Boolean(survivor), 'unrelated credential survives');

    const keySurvives = await prisma.apiKey.findUnique({ where: { id: mineKey.id } });
    check('the API key itself is not revoked', Boolean(keySurvives),
      'Telegram and anything else on that key keep working');

    // Tidy the rows this run created. Deliberately not the burner wallets:
    // they are left in place. They are fixed test-only addresses, reused by an
    // upsert on the next run, so they do not accumulate — and a rule that says
    // a test never removes a burner is worth having without exceptions, even
    // for burners the test made itself.
    await prisma.oAuthCredential.deleteMany({ where: { key: strangerCred.key } });
    await prisma.apiKey.deleteMany({ where: { id: { in: [mineKey.id, strangerKey.id] } } });
  }

  console.log(
    failures === 0 ? '\nAll MCP checks passed.\n' : `\n${failures} check(s) FAILED.\n`
  );
  if (failures) process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error(`\nFAILED: ${e.stack || e.message}`);
    process.exitCode = 1;
  });
