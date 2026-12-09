/**
 * Minimal client for the INVOXEL agent API.
 *
 * Deliberately standalone rather than importing the server's own route
 * handlers: an MCP server is meant to run wherever Claude is running, which may
 * be a different machine from the backend. If it only worked by importing the
 * server it would not really be a client at all.
 */

const READ_TIMEOUT_MS = 20_000;
const WRITE_TIMEOUT_MS = 150_000;

export class ApiError extends Error {
  constructor(status, message, code, url) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.url = url;
  }
}

export function makeClient({ baseUrl, apiKey }) {
  // The API is mounted under /api on the configured host. Assembling the URL in
  // one place keeps every call from having to remember the prefix — and stops
  // the classic failure where the request lands on a 404 handler and gets
  // reported to the caller as an unrelated domain error.
  const base = String(baseUrl).replace(/\/$/, '');
  const apiRoot = `${base}/api`;

  async function call(path, { method = 'GET', body } = {}) {
    const timeoutMs = method === 'GET' ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS;

    let res;
    try {
      res = await fetch(`${apiRoot}${path}`, {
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
          ? `no response after ${Math.round(timeoutMs / 1000)}s`
          : e.name;
      throw new ApiError(0, `Cannot reach INVOXEL at ${apiRoot} (${why})`, 'UNREACHABLE', apiRoot);
    }

    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError(
        res.status, json.error || `Request failed (${res.status})`, json.code || 'ERROR', apiRoot
      );
    }
    return json;
  }

  return {
    call,
    me: () => call('/public/me'),
    balance: () => call('/public/balance'),
    listInvoices: (params = {}) => {
      const qs = new URLSearchParams(
        Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')
      ).toString();
      return call(`/public/invoices${qs ? `?${qs}` : ''}`);
    },
    getInvoice: (id) => call(`/public/invoices/${id}`),
    createInvoice: (payload) => call('/public/invoices', { method: 'POST', body: payload }),
    createItemized: (payload) =>
      call('/public/invoices/itemized', { method: 'POST', body: payload }),
    payInvoice: (id, itemIndexes) =>
      call(`/public/invoices/${id}/pay`, {
        method: 'POST',
        body: itemIndexes ? { itemIndexes } : {},
      }),
    cancelInvoice: (id) =>
      call(`/public/invoices/${id}/cancel`, { method: 'POST', body: {} }),
    actions: (limit = 10) => call(`/public/actions?limit=${limit}`),
  };
}

/**
 * Turn an API refusal into guidance.
 *
 * A model reading this needs to know what it may do next, not just that
 * something failed. "Insufficient allowance" alone invites a retry that will
 * fail identically; saying which limit and what remains makes the next action
 * obvious — or makes it clear there is no next action.
 */
export function explainError(err, ctx = {}) {
  if (!(err instanceof ApiError)) return err?.message || 'Unknown error';

  const cap = ctx.caps ?? {};
  switch (err.code) {
    case 'OVER_PER_INVOICE_CAP':
      return (
        `Refused: this exceeds the per-invoice cap of ${cap.perInvoice ?? '?'} tUSD8. ` +
        `Nothing was created or paid. Split it into smaller invoices, or have the ` +
        `owner raise the cap in the dashboard.`
      );
    case 'OVER_DAILY_LIMIT': {
      const used = ctx.usage?.usedToday;
      return (
        `Refused: today's spending limit is ${cap.daily ?? '?'} tUSD8` +
        (used !== undefined ? ` and ${used} is already used` : '') +
        `. Nothing was created or paid. The allowance resets at ` +
        `${ctx.usage?.resetAt ? new Date(ctx.usage.resetAt).toISOString() : 'the next 24-hour window'}.`
      );
    }
    case 'AUTOMATION_DISABLED':
      return 'Refused: server-side automation is off for this wallet. The owner must re-enable it in the dashboard.';
    case 'NOT_YOUR_INVOICE':
      return 'Refused: that invoice belongs to a different wallet.';
    case 'NOT_THE_PAYER':
      return 'Refused: only the billed party can pay this invoice.';
    case 'NOT_THE_CREATOR':
      return 'Refused: only the wallet that issued this invoice can cancel it.';
    case 'ITEM_ALREADY_PAID':
    case 'ALREADY_PAID':
      return 'That invoice is already settled. No action was needed.';
    case 'NOT_PAYABLE':
    case 'CANCELLED':
    case 'EXPIRED':
      return 'That invoice is no longer payable, so it was not paid.';
    case 'NO_BURNER':
      return 'No burner wallet is set up for this key. The owner must create one in the dashboard first.';
    case 'UNAUTHORIZED':
      return 'The API key is invalid or revoked. A new key is needed from the dashboard.';
    case 'VALUE_MISMATCH':
      return 'The quoted amount did not match the invoice. Re-read it with get_invoice and try again.';
    case 'NOT_FOUND':
      return 'No invoice with that id.';
    case 'UNREACHABLE':
      return (
        `${err.message}. Nothing was created or paid. Check that the INVOXEL API ` +
        `is running and that INVOXEL_API_URL points at it — currently ${err.url ?? 'unset'}. ` +
        `The port has to match where the API actually listens: 3001 locally, but a ` +
        `host like Render assigns its own PORT, so set INVOXEL_API_URL to that. ` +
        `If this server is remote, localhost is not your desktop — use the public URL.`
      );
    default:
      return err.message;
  }
}
