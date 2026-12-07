import { prisma } from '../db/client.js';
import { createLogger } from '../lib/logger.js';
import { formatAmount } from '../lib/money.js';

const log = createLogger('notify');

/**
 * Outbound Telegram notifications.
 *
 * Everything here is best-effort and fire-and-forget. A Telegram outage must
 * never stall the indexer or fail a payment, so every call is wrapped and every
 * failure is logged rather than thrown.
 *
 * Two event families:
 *
 *   invoice  — on-chain activity concerning the user's wallet
 *   agent    — everything an automation key did on their behalf, including
 *              refusals. This is the audit channel the user asked for: the bot
 *              observes and can stop, but never blocks an action in flight.
 */

export const EVENTS = {
  invoicePaid: {
    label: 'Invoice paid',
    default: true,
  },
  invoiceReceived: {
    label: 'New invoice for you',
    default: true,
  },
  invoiceCancelled: {
    label: 'Invoice cancelled',
    default: true,
  },
  invoiceExpired: {
    label: 'Invoice expired',
    default: true,
  },
  agentAction: {
    label: 'Automation activity',
    default: true,
  },
};

function prefEnabled(prefs, event) {
  const p = typeof prefs === 'string' ? safeParse(prefs) : prefs ?? {};
  // Default to on; an explicit false is the only thing that silences it.
  return p[event] !== false;
}

function safeParse(value) {
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

async function resolveRecipient(wallet) {
  const link = await prisma.telegramLink.findUnique({
    where: { wallet: wallet.toLowerCase() },
  });
  if (!link) return null;

  const now = BigInt(Math.floor(Date.now() / 1000));
  if (link.mutedUntil && link.mutedUntil > now) return null;

  return link;
}

/**
 * Send a message to whoever is linked to `wallet`.
 *
 * @returns {Promise<boolean>} whether it was actually delivered — callers use
 *   this only for logging; nothing depends on it succeeding.
 */
export async function notifyWallet(wallet, event, text, extra = {}) {
  try {
    const link = await resolveRecipient(wallet);
    if (!link) return false;
    if (!prefEnabled(link.prefs, event)) return false;

    const bot = getBot();
    if (!bot) return false;

    // The wire API is one method per Bot API method, each taking a single
    // params object — not a positional signature.
    await bot.api.sendMessage({
      chat_id: link.chatId,
      text,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      ...extra,
    });
    return true;
  } catch (e) {
    log.warn(`could not notify ${wallet}: ${e.message}`);
    return false;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Invoice events, driven by the indexer
// ─────────────────────────────────────────────────────────────────────────────

const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '—');
const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** `<b>Label</b> — <code>value</code>` for message rows. */
const line = (label, value) => `${label}: <code>${esc(value)}</code>`;

/**
 * Called by the indexer once an event is persisted.
 *
 * `data` carries public values only — amounts are public on Aevum, which is
 * what makes these messages useful. With encrypted handles they could not have
 * said "you were paid 0.25 tUSD8".
 */
export async function notifyInvoiceEvent(kind, data) {
  const {
    invoiceId, creator, recipient, amount, totalPaid, title = '', txHash,
  } = data;

  const idShort = invoiceId ? `${invoiceId.slice(0, 10)}…` : '';
  const link = `https://t.me/${process.env.BOT_USERNAME || ''}`;

  const line = (label, value) => `${label}: <code>${esc(value)}</code>`;

  switch (kind) {
    case 'invoiceCreated':
      // The payer is the one who needs to know; the creator just did it.
      if (recipient) {
        await notifyWallet(recipient, 'invoiceReceived', [
          `🧾 <b>New invoice</b>`,
          '',
          esc(title || 'Untitled'),
          line('From', short(creator)),
          line('Amount', `${formatAmount(amount)} tUSD8`),
          line('Invoice', idShort),
          '',
          `Pay it from the app, or use <code>/pay ${esc(invoiceId)}</code> here.`,
        ].join('\n'));
      }
      break;

    case 'invoicePaid':
      await notifyWallet(creator, 'invoicePaid', [
        `✅ <b>Invoice paid</b>`,
        '',
        esc(title || 'Untitled'),
        line('From', short(recipient)),
        line('Received', `${formatAmount(totalPaid ?? amount)} tUSD8`),
        line('Invoice', idShort),
      ].join('\n'));

      // If it was settled line by line, the payer also benefits from a receipt.
      if (recipient && recipient !== creator) {
        await notifyWallet(recipient, 'invoicePaid', [
          `✅ <b>Payment settled</b>`,
          '',
          esc(title || 'Untitled'),
          line('To', short(creator)),
          line('Paid', `${formatAmount(totalPaid ?? amount)} tUSD8`),
        ].join('\n'));
      }
      break;

    case 'invoiceCancelled':
      await notifyWallet(recipient, 'invoiceCancelled', [
        `❌ <b>Invoice cancelled</b>`,
        '',
        esc(title || 'Untitled'),
        line('By', short(creator)),
        line('Invoice', idShort),
      ].join('\n'));
      break;

    case 'invoiceExpired':
      await notifyWallet(creator, 'invoiceExpired', [
        `⏰ <b>Invoice expired</b>`,
        '',
        esc(title || 'Untitled'),
        line('Billed to', short(recipient)),
        line('Invoice', idShort),
      ].join('\n'));
      break;

    default:
      break;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Agent activity
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Mirror an automation action to Telegram.
 *
 * Refusals get the same visibility as successes. That asymmetry is the point:
 * the interesting thing an agent does is usually the thing that was stopped.
 */
export async function notifyAgentAction(action) {
  const { wallet, tool, outcome, reason, amount, invoiceId, txHash } = action;

  const verbs = {
    create_invoice: ['Created an invoice', 'creating an invoice'],
    create_itemized_invoice: ['Created an itemized invoice', 'creating an itemized invoice'],
    pay_invoice: ['Paid an invoice', 'paying an invoice'],
    cancel_invoice: ['Cancelled an invoice', 'cancelling an invoice'],
  };
  const [done, gerund] = verbs[tool] ?? ['Acted', 'acting'];

  if (outcome === 'denied') {
    return notifyWallet(wallet, 'agentAction', [
      `⛔ <b>Automation blocked</b>`,
      '',
      `A key tried to ${gerund} and was refused.`,
      reason ? line('Reason', reason) : '',
      amount !== null && amount !== undefined ? line('Amount', `${formatAmount(amount)} tUSD8`) : '',
      invoiceId ? line('Invoice', `${invoiceId.slice(0, 10)}…`) : '',
    ].filter(Boolean).join('\n'));
  }

  return notifyWallet(wallet, 'agentAction', [
    `🤖 <b>Automation</b>`,
    '',
    `A key ${done.charAt(0).toLowerCase() + done.slice(1)}.`,
    amount !== null && amount !== undefined ? line('Amount', `${formatAmount(amount)} tUSD8`) : '',
    invoiceId ? line('Invoice', `${invoiceId.slice(0, 10)}…`) : '',
    txHash ? line('Tx', `${txHash.slice(0, 14)}…`) : '',
  ].filter(Boolean).join('\n'));
}

// ─────────────────────────────────────────────────────────────────────────────
// Bot handle
//
// The bot is created in bot/index.js. This indirection exists so the indexer
// can be imported and tested without pulling in the whole Telegram stack.
// ─────────────────────────────────────────────────────────────────────────────

let _bot = null;

export function setBot(bot) {
  _bot = bot;
}

export function getBot() {
  return _bot;
}
