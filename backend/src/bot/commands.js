import { formatEther, getAddress, isAddress } from 'viem';
import { prisma } from '../db/client.js';
import { config } from '../config.js';
import { createLogger } from '../lib/logger.js';
import { formatAmount, parseAmount } from '../lib/money.js';
import { decryptFromServer, encryptForServer, looksLikeApiKey } from '../lib/burnerCrypto.js';
import { agent, AgentError, explain } from '../lib/agentClient.js';
import { EVENTS } from './notifier.js';

const log = createLogger('bot');

const esc = (s) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const code = (s) => `<code>${esc(s)}</code>`;

/**
 * Addresses are stored lowercase so database lookups are reliable, but shown
 * checksummed. The mixed-case form is what people copy out of a chat, and it
 * is the only one that catches a mistyped character.
 */
const displayAddress = (a) => {
  try {
    return getAddress(a);
  } catch {
    return a;
  }
};
const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '—');

const STATUS_EMOJI = { PENDING: '⏳', PAID: '✅', CANCELLED: '❌', EXPIRED: '⏰' };

const DURATIONS = {
  '1h': 3600, '4h': 4 * 3600, '8h': 8 * 3600, '1d': 86400, '7d': 7 * 86400,
};

// ─────────────────────────────────────────────────────────────────────────────
// Lookup helpers
// ─────────────────────────────────────────────────────────────────────────────

const linkFor = (chatId) =>
  prisma.telegramLink.findUnique({ where: { chatId: String(chatId) } });

/** Every action needs a registered API key; say so once, consistently. */
const NEED_KEY =
  'This bot acts through an API key so it cannot exceed your limits.\n\n' +
  '1. Open the dashboard → Automation\n' +
  '2. Create a key\n' +
  '3. Send ' + code('/apikey YOUR_KEY');

async function keyFor(chatId) {
  const link = await linkFor(chatId);
  if (!link) {
    throw new UserError(
      'No wallet linked yet. Generate a code in the dashboard, then send ' + code('/link CODE')
    );
  }
  if (!link.encryptedApiKey) {
    throw new UserError(NEED_KEY);
  }
  return { link, apiKey: decryptFromServer(link.encryptedApiKey) };
}

/** A message the user caused, not a system fault — rendered without a stack. */
class UserError extends Error {}

function statusOf(inv) {
  // The API already folds overdue-but-unflagged into EXPIRED.
  return inv.status;
}

// ─────────────────────────────────────────────────────────────────────────────
// Commands
// ─────────────────────────────────────────────────────────────────────────────

export const commands = {
  async start(msg, args) {
    const [codeArg] = args;
    if (codeArg) return commands.link(msg, [codeArg]);

    return [
      `👋 <b>INVOXEL</b>`,
      '',
      'Invoicing in tUSD8 on the QDay Aevum testnet.',
      '',
      'Link your wallet to get payment alerts, then register an API key to',
      'create and settle invoices right here in chat.',
      '',
      `Commands: ${code('/help')}`,
      '',
      `Contract ${code(config.contracts.invoiceRouter)}`,
    ].join('\n');
  },

  async help() {
    const rows = [
      ['/link CODE', 'Connect your wallet with a code from the dashboard'],
      ['/unlink', 'Disconnect this wallet'],
      ['/address', 'Show the linked wallet'],
      ['/apikey KEY', 'Register an API key for creating and paying'],
      ['/balance', 'tUSD8 and tQDAY, for the wallet and its burner'],
      ['/invoices [filter]', 'Recent invoices (pending, paid, cancelled, expired)'],
      ['/status ID', 'Full detail for one invoice'],
      ['/create AMOUNT ADDRESS TITLE', 'Issue an invoice from your burner'],
      ['/pay ID', 'Review an invoice before paying it'],
      ['/confirmpay ID', 'Actually pay the one you reviewed'],
      ['/cancel ID', 'Cancel an invoice you issued'],
      ['/actions', 'What automation has done on your behalf'],
      ['/alerts on\\|off', 'Turn all notifications on or off'],
      ['/mute 1h\\|8h\\|1d', 'Silence notifications for a while'],
      ['/unlink', 'Disconnect this wallet'],
    ];

    return [
      '<b>Commands</b>',
      '',
      ...rows.map(([c, d]) => `${code(c)}\n  ${esc(d)}`),
    ].join('\n');
  },

  // ── Linking ──────────────────────────────────────────────────────────────

  async link(msg, args) {
    const [oneTimeCode] = args;
    if (!oneTimeCode) {
      return `Send a code from the dashboard: ${code('/link CODE')}`;
    }

    // Uppercased because people type into a phone. The codes are generated from
    // an upper-case alphabet, and Telegram autocorrect happily lowercases them
    // mid-message — a case mismatch is indistinguishable from a bogus code.
    const record = await prisma.telegramCode.findUnique({
      where: { code: oneTimeCode.trim().toUpperCase() },
    });
    const now = BigInt(Math.floor(Date.now() / 1000));

    // One generic message for every failure mode: a wrong code and an expired
    // one are the same problem to the person typing.
    if (!record || record.usedAt || record.expiresAt < now) {
      return 'That code is not valid or has expired. Generate a fresh one in the dashboard.';
    }

    await prisma.telegramCode.update({
      where: { code: record.code },
      data: { usedAt: now },
    });

    await prisma.telegramLink.upsert({
      where: { wallet: record.wallet },
      create: {
        wallet: record.wallet,
        chatId: String(msg.chat.id),
        username: msg.from?.username ?? null,
        firstName: msg.from?.first_name ?? null,
        linkedAt: now,
        prefs: {},
      },
      update: {
        chatId: String(msg.chat.id),
        username: msg.from?.username ?? null,
        firstName: msg.from?.first_name ?? null,
        linkedAt: now,
        mutedUntil: null,
      },
    });

    return [
      '🔗 <b>Wallet linked</b>',
      '',
      code(displayAddress(record.wallet)),
      '',
      'Payment alerts are on. Register a key with ' + code('/apikey KEY') + ' to act.',
    ].join('\n');
  },

  async unlink(msg) {
    const link = await linkFor(msg.chat.id);
    if (!link) return 'No wallet is linked to this chat.';

    // Keep the link row's wallet mapping but detach this chat, so re-linking is
    // just another /link rather than a migration.
    await prisma.telegramLink.delete({ where: { wallet: link.wallet } });
    return 'Unlinked. You will no longer receive alerts here.';
  },

  async address(msg) {
    const link = await linkFor(msg.chat.id);
    if (!link) return 'No wallet linked. Use ' + code('/link CODE') + ' first.';
    return `Linked wallet: ${code(displayAddress(link.wallet))}`;
  },

  // ── API key ──────────────────────────────────────────────────────────────

  async apikey(msg, args) {
    const [rawKey] = args;
    if (!rawKey) return `Send the key: ${code('/apikey ivx_live_…')}`;
    if (!looksLikeApiKey(rawKey.trim())) {
      return 'That does not look like an INVOXEL key — it should start with ' + code('ivx_live_');
    }

    const link = await linkFor(msg.chat.id);
    if (!link) {
      return 'Link a wallet first: ' + code('/link CODE');
    }

    const key = rawKey.trim();

    // Validate before storing. Storing a bad key would surface as a confusing
    // failure on the next command rather than now, when the user can fix it.
    let me;
    try {
      me = await agent.me(key);
    } catch (e) {
      return `That key was rejected: ${esc(e.message)}`;
    }

    await prisma.telegramLink.update({
      where: { wallet: link.wallet },
      data: { encryptedApiKey: encryptForServer(key) },
    });

    return [
      '🔑 <b>API key registered</b>',
      '',
      `Per invoice: ${code(`${me.cappedAt.perInvoice} tUSD8`)}`,
      `Per day: ${code(`${me.cappedAt.daily} tUSD8`)}`,
      `Burner: ${code(short(me.burnerAddress))}`,
      '',
      'The bot can never spend beyond these limits. They are enforced',
      'server-side, not here in the conversation.',
    ].join('\n');
  },

  // ── Balances ─────────────────────────────────────────────────────────────

  async balance(msg) {
    const { link, apiKey } = await keyFor(msg.chat.id);

    const [me, bal] = await Promise.all([
      agent.me(apiKey),
      agent.balance(apiKey),
    ]);

    return [
      '<b>Balances</b>',
      '',
      `Burner ${code(short(bal.burnerAddress))}`,
      `  tUSD8  ${code(formatAmount(bal.tUSD8))}`,
      `  tQDAY  ${code(Number(formatEther(BigInt(bal.tQDAY))).toFixed(6))}`,
      '',
      '<b>Allowance</b>',
      `  per invoice  ${code(`${me.cappedAt.perInvoice} tUSD8`)}`,
      `  today        ${code(`${me.usage.usedToday} / ${me.cappedAt.daily} tUSD8`)}`,
      '',
      bal.canSendTransactions
        ? 'Burner has gas, so it can issue invoices.'
        : '⚠️ Burner has no tQDAY — it cannot issue invoices until it is funded.',
    ].join('\n');
  },

  // ── Invoices ─────────────────────────────────────────────────────────────

  async invoices(msg, args) {
    const { apiKey } = await keyFor(msg.chat.id);
    const filter = (args[0] || '').toUpperCase();

    const valid = ['PENDING', 'PAID', 'CANCELLED', 'EXPIRED'];
    const params = { limit: 8 };
    if (valid.includes(filter)) params.status = filter;

    const { invoices } = await agent.listInvoices(apiKey, params);

    if (!invoices.length) {
      return filter
        ? `No ${esc(filter.toLowerCase())} invoices.`
        : 'No invoices yet. Create one with ' + code('/create 25 0x… Consulting');
    }

    return [
      filter ? `<b>${esc(filter)} invoices</b>` : '<b>Recent invoices</b>',
      '',
      ...invoices.map((i) =>
        [
          `${STATUS_EMOJI[statusOf(i)] ?? ''} ${esc(i.title || 'Untitled')}`,
          `  ${code(`${i.totalAmount} tUSD8`)} · ${esc(i.kind === 'MULTI' ? `${i.items.length} lines` : 'single')}`,
          `  ${code(i.id.slice(0, 12) + '…')} · ${i.status.toLowerCase()}`,
        ].join('\n')
      ),
    ].join('\n\n');
  },

  async status(msg, args) {
    const [id] = args;
    if (!id) return `Send an invoice id: ${code('/status 0x…')}`;

    const { apiKey } = await keyFor(msg.chat.id);
    const inv = await agent.getInvoice(apiKey, id.trim());

    const rows = [
      `<b>${esc(inv.title || 'Untitled')}</b>`,
      '',
      `Status    ${code(inv.status)}`,
      `Total     ${code(`${inv.totalAmount} tUSD8`)}`,
      `Settled   ${code(`${inv.paidAmount} tUSD8`)}`,
      `Outstanding ${code(`${inv.outstanding} tUSD8`)}`,
      `Billed to ${code(short(inv.recipient))}`,
      `Issued by ${code(short(inv.creator))}`,
    ];

    if (inv.items?.length > 1) {
      rows.push('', '<b>Lines</b>');
      for (const it of inv.items) {
        rows.push(
          `  ${it.paid ? '✅' : '⬜'} ${esc(it.description)} — ${code(`${it.amount} tUSD8`)}`
        );
      }
    }

    rows.push('', code(inv.id));
    return rows.join('\n');
  },

  // ── Create ───────────────────────────────────────────────────────────────

  async create(msg, args) {
    // <amount> <recipient> <title...> — the title is whatever is left over,
    // so it may contain spaces without quoting.
    const [amountRaw, recipient, ...titleParts] = args;

    if (!amountRaw || !recipient) {
      return [
        'Usage: ' + code('/create 25 0xRecipient… Consulting — November'),
        '',
        'The amount is in tUSD8. The title is everything after the address.',
      ].join('\n');
    }

    let amount;
    try {
      amount = parseAmount(amountRaw);
    } catch (e) {
      return `Amount problem: ${esc(e.message)}`;
    }

    if (!isAddress(recipient)) {
      return 'That does not look like a wallet address.';
    }

    const title = titleParts.join(' ').trim() || 'Untitled invoice';

    let apiKey;
    try {
      ({ apiKey } = await keyFor(msg.chat.id));
    } catch (e) {
      return e.message;
    }

    try {
      const created = await agent.createInvoice(apiKey, {
        recipient,
        amount: formatAmount(amount),
        title,
      });

      return [
        '🧾 <b>Invoice created</b>',
        '',
        esc(title),
        `Amount    ${code(`${created.amount} tUSD8`)}`,
        `Billed to ${code(short(created.recipient))}`,
        '',
        `Pay link: ${esc(created.payUrl || '(set PUBLIC_APP_URL to get links)')}`,
        '',
        `Used today: ${code(`${created.usage.usedTodayUsd} / ${created.usage.dailyLimitUsd} tUSD8`)}`,
      ].join('\n');
    } catch (e) {
      return `Could not create it: ${esc(explain(e))}`;
    }
  },

  // ── Pay ──────────────────────────────────────────────────────────────────

  /**
   * Two-step on purpose. /pay shows what is about to move and /confirmpay
   * moves it. A chat message that spends money the moment it is typed is a
   * bad habit to build, even on a testnet.
   */
  async pay(msg, args) {
    const [id] = args;
    if (!id) return `Review an invoice first: ${code('/pay 0x…')}`;

    const { apiKey } = await keyFor(msg.chat.id);
    const inv = await agent.getInvoice(apiKey, id.trim());

    const rows = [
      '<b>Review payment</b>',
      '',
      esc(inv.title || 'Untitled'),
      `Amount    ${code(`${inv.outstanding} tUSD8`)} (outstanding)`,
      `To        ${code(short(inv.creator))}`,
      `Status    ${code(inv.status)}`,
    ];

    if (inv.status !== 'PENDING') {
      rows.push('', `This invoice is ${esc(inv.status.toLowerCase())} and cannot be paid.`);
      return rows.join('\n');
    }

    rows.push(
      '',
      'To confirm: ' + code(`/confirmpay ${inv.id}`),
      '',
      'Payment is gasless — your burner signs, the relayer submits.',
    );
    return rows.join('\n');
  },

  async confirmpay(msg, args) {
    const [id] = args;
    if (!id) return `Confirm a payment: ${code('/confirmpay 0x…')}`;

    let apiKey;
    try {
      ({ apiKey } = await keyFor(msg.chat.id));
    } catch (e) {
      return e.message;
    }

    try {
      const paid = await agent.payInvoice(apiKey, id.trim());
      return [
        '✅ <b>Payment sent</b>',
        '',
        `Amount  ${code(`${paid.amount} tUSD8`)}`,
        `Via     ${code(paid.rail === 'AUTHORIZATION' ? 'gasless (EIP-3009)' : paid.rail)}`,
        `Tx      ${code(paid.txHash.slice(0, 18) + '…')}`,
        '',
        `Used today: ${code(`${paid.usage.usedTodayUsd} / ${paid.usage.dailyLimitUsd} tUSD8`)}`,
      ].join('\n');
    } catch (e) {
      return `Payment refused: ${esc(explain(e))}`;
    }
  },

  async cancel(msg, args) {
    const [id] = args;
    if (!id) return `Cancel an invoice: ${code('/cancel 0x…')}`;

    let apiKey;
    try {
      ({ apiKey } = await keyFor(msg.chat.id));
    } catch (e) {
      return e.message;
    }

    try {
      const r = await agent.cancelInvoice(apiKey, id.trim());
      return [
        '❌ <b>Invoice cancelled</b>',
        '',
        `Tx ${code(r.txHash.slice(0, 18) + '…')}`,
      ].join('\n');
    } catch (e) {
      return `Could not cancel it: ${esc(explain(e))}`;
    }
  },

  async actions(msg) {
    let apiKey;
    try {
      ({ apiKey } = await keyFor(msg.chat.id));
    } catch (e) {
      return e.message;
    }

    const { actions } = await agent.actions(apiKey, 8);
    if (!actions.length) return 'No automation activity yet.';

    return [
      '<b>Recent automation</b>',
      '',
      ...actions.map((a) => {
        const mark = a.outcome === 'allowed' ? '🤖' : '⛔';
        return `${mark} ${esc(a.tool)} — ${esc(a.outcome)}${a.reason ? ` (${esc(a.reason)})` : ''}${
          a.amount ? ` · ${esc(a.amount)}` : ''
        }`;
      }),
    ].join('\n');
  },

  // ── Preferences ──────────────────────────────────────────────────────────

  async alerts(msg, args) {
    const link = await linkFor(msg.chat.id);
    if (!link) return 'No wallet linked. Use ' + code('/link CODE') + ' first.';

    const mode = (args[0] || '').toLowerCase();
    if (!['on', 'off'].includes(mode)) {
      return 'Usage: ' + code('/alerts on') + ' or ' + code('/alerts off');
    }

    // A single switch over every event keeps this command honest: it is all
    // on or all off. Per-event control lives in the dashboard.
    const prefs = {};
    for (const key of Object.keys(EVENTS)) prefs[key] = mode === 'on';

    await prisma.telegramLink.update({
      where: { wallet: link.wallet },
      data: { prefs },
    });

    return mode === 'on' ? '🔔 Alerts on.' : '🔕 Alerts off.';
  },

  async mute(msg, args) {
    const link = await linkFor(msg.chat.id);
    if (!link) return 'No wallet linked. Use ' + code('/link CODE') + ' first.';

    const key = (args[0] || '').toLowerCase();
    const seconds = DURATIONS[key];
    if (!seconds) {
      return `Usage: ${code('/mute 1h')} — one of ${Object.keys(DURATIONS).map(code).join(', ')}`;
    }

    await prisma.telegramLink.update({
      where: { wallet: link.wallet },
      data: { mutedUntil: BigInt(Math.floor(Date.now() / 1000) + seconds) },
    });

    return `🔕 Muted for ${esc(key)}.`;
  },

  async unmute(msg) {
    const link = await linkFor(msg.chat.id);
    if (!link) return 'No wallet linked.';
    await prisma.telegramLink.update({
      where: { wallet: link.wallet },
      data: { mutedUntil: null },
    });
    return '🔔 Muted no longer.';
  },
};

export { UserError, esc, code };

export const HELP_TEXT = Object.keys(commands);

export async function runCommand(name, msg, args) {
  const handler = commands[name];
  if (!handler) return `Unknown command. Try ${code('/help')}`;

  try {
    return await handler(msg, args);
  } catch (e) {
    if (e instanceof UserError) return e.message;
    if (e instanceof AgentError) {
      log.warn(`command /${name} failed: ${e.code} ${e.message}`);
      return `That did not work: ${esc(explain(e))}`;
    }
    log.error(`command /${name} crashed: ${e.stack || e.message}`);
    return 'Something went wrong handling that. The error has been logged.';
  }
}
