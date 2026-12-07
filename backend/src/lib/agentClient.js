import { config } from '../config.js';
import { createLogger } from './logger.js';

const log = createLogger('agent');

/**
 * Client for the agent API — used by the Telegram bot, and the same surface the
 * Claude MCP server will call.
 *
 * It talks to this process over HTTP rather than importing the route handlers
 * directly. That is deliberate: the bot is a *caller*, and making it go through
 * the real endpoint means it exercises the identical authentication, cap
 * enforcement and error shaping that any external agent gets. If the API
 * starts rejecting something, the bot starts failing the same way — there is no
 * privileged back door for first-party callers.
 */

const BASE = `http://127.0.0.1:${config.PORT}/api`;

export class AgentError extends Error {
  constructor(status, message, code) {
    super(message);
    this.name = 'AgentError';
    this.status = status;
    this.code = code;
  }

  /** Copy an over-cap or not-payable refusal into a sentence a human can act on. */
  get isRefusal() {
    return this.status === 403 || this.status === 409;
  }
}

/**
 * Reads return in milliseconds; writes wait for a transaction to confirm on
 * Aevum, which routinely takes several seconds and can take much longer when
 * the chain is busy. One timeout for both would either cut off legitimate
 * payments or leave a broken connection hanging, so they are budgeted apart.
 */
const READ_TIMEOUT_MS = 20_000;
const WRITE_TIMEOUT_MS = 150_000;

async function call(apiKey, path, { method = 'GET', body } = {}) {
  const timeoutMs = method === 'GET' ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS;

  let res;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    const why =
      e.name === 'TimeoutError'
        ? `The network took longer than ${Math.round(timeoutMs / 1000)}s to confirm`
        : e.name;
    throw new AgentError(0, `Could not reach the agent API: ${why}`, 'UNREACHABLE');
  }

  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new AgentError(
      res.status,
      json.error || `Request failed (${res.status})`,
      json.code || 'ERROR'
    );
  }
  return json;
}

export const agent = {
  me: (key) => call(key, '/public/me'),
  balance: (key) => call(key, '/public/balance'),

  listInvoices: (key, params = {}) => {
    const qs = new URLSearchParams(
      Object.entries(params).filter(([, v]) => v !== undefined && v !== null)
    ).toString();
    return call(key, `/public/invoices${qs ? `?${qs}` : ''}`);
  },

  getInvoice: (key, id) => call(key, `/public/invoices/${id}`),

  createInvoice: (key, payload) =>
    call(key, '/public/invoices', { method: 'POST', body: payload }),

  createItemized: (key, payload) =>
    call(key, '/public/invoices/itemized', { method: 'POST', body: payload }),

  payInvoice: (key, id, itemIndexes) =>
    call(key, `/public/invoices/${id}/pay`, {
      method: 'POST',
      body: itemIndexes ? { itemIndexes } : {},
    }),

  cancelInvoice: (key, id) =>
    call(key, `/public/invoices/${id}/cancel`, { method: 'POST', body: {} }),

  actions: (key, limit = 10) =>
    call(key, `/public/actions?limit=${limit}`),
};

/**
 * Turn an API refusal into one plain sentence.
 *
 * An agent can read the machine code; a person on Telegram wants to know what
 * to do next. These strings are the difference between a bot that feels broken
 * and one that is useful.
 */
export function explain(err, ctx = {}) {
  if (!(err instanceof AgentError)) return err?.message || 'Something went wrong';

  switch (err.code) {
    case 'OVER_PER_INVOICE_CAP':
      return `That is over the per-invoice cap on this key. ${err.message}`;
    case 'OVER_DAILY_LIMIT':
      return `You have hit today's spending limit. ${err.message}. It resets at ${
        ctx.resetAt ? new Date(ctx.resetAt).toLocaleTimeString() : 'midnight UTC'
      }.`;
    case 'AUTOMATION_DISABLED':
      return 'Automation is switched off for this wallet. Re-enable it in the dashboard to use bot actions.';
    case 'NOT_YOUR_INVOICE':
      return 'That invoice belongs to a different wallet.';
    case 'NOT_THE_PAYER':
      return 'Only the party billed can pay this invoice.';
    case 'NOT_THE_CREATOR':
      return 'Only the wallet that issued this invoice can cancel it.';
    case 'ITEM_ALREADY_PAID':
    case 'ALREADY_PAID':
      return 'That one is already settled.';
    case 'NOT_PAYABLE':
    case 'CANCELLED':
    case 'EXPIRED':
      return 'That invoice is no longer payable.';
    case 'NO_BURNER':
      return 'This wallet has no burner yet. Create one in the dashboard first.';
    case 'UNAUTHORIZED':
      return 'The registered API key is invalid or revoked. Register a new one with /apikey.';
    case 'VALUE_MISMATCH':
      return 'The amount did not match the invoice — try again with /status to see the current total.';
    default:
      return err.message;
  }
}

export { log as agentLog };
