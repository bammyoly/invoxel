/**
 * Default to a same-origin relative path.
 *
 * The app is served through a proxy in hosted previews, where the browser
 * cannot reach the API on localhost — the dev server proxies /api to the
 * backend instead (see vite.config.js). Set VITE_API_URL only when the API
 * genuinely lives on another origin.
 */
export const BASE = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');

/**
 * What to tell a user to put in a config file. In development the app calls a
 * same-origin `/api` and Vite proxies it, which means the URL that works in the
 * browser is not the URL an external process should use — so this reports the
 * backend directly rather than echoing what the browser happens to call.
 */
export const API_BASE_HINT =
  import.meta.env.VITE_API_URL?.trim() || 'http://127.0.0.1:3001';

export class ApiError extends Error {
  constructor(status, message, code) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

async function request(path, options = {}) {
  let res;
  try {
    res = await fetch(`${BASE}/api${path}`, {
      ...options,
      headers: { 'Content-Type': 'application/json', ...(options.headers ?? {}) },
    });
  } catch {
    throw new ApiError(0, 'Cannot reach the INVOXEL API — is the backend running?', 'OFFLINE');
  }

  if (res.status === 204) return null;

  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(res.status, body.error || `Request failed (${res.status})`, body.code);
  }
  return body;
}

/**
 * Same as request(), but with wallet-ownership proof headers attached.
 * Used by the dashboard's sensitive endpoints.
 */
export function signedRequest(path, options = {}, headers = {}) {
  return request(path, { ...options, headers: { ...(options.headers ?? {}), ...headers } });
}

/**
 * Generic shorthand for a plain GET/POST without dedicated helpers.
 * Keeps call sites terse where the shape is obvious.
 */
export const api = request;

export const apiHealth = () => request('/health');
export const apiStats = () => request('/stats');

export function apiInvoices(params = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  }
  const q = qs.toString();
  return request(`/invoices${q ? `?${q}` : ''}`);
}

/**
 * Every invoice matching a filter, not just the first page.
 *
 * The list route caps `limit` at 100 per request, which is right for a table
 * but wrong for a statement: an export that silently stops at 100 rows is
 * worse than one that refuses, and asking for more than 100 does not paginate
 * — it is rejected outright as "Number must be less than or equal to 100".
 * So page through instead, stopping when a page comes back short.
 *
 * `total` is not trusted as the loop bound: for PENDING and EXPIRED the server
 * counts before it filters, so it can disagree with how many rows arrive.
 * Short-or-empty page is the only signal that means "done".
 */
export async function apiInvoicesAll(params = {}, { pageSize = 100, maxRows = 5000 } = {}) {
  const out = [];
  let offset = 0;

  for (;;) {
    const page = await apiInvoices({ ...params, limit: pageSize, offset });
    const rows = page.invoices ?? [];
    out.push(...rows);
    if (rows.length < pageSize) break;
    offset += rows.length;
    if (out.length >= maxRows) break;
  }

  return { invoices: out, total: out.length };
}

export const apiInvoice = (id) => request(`/invoices/${id}`);
export const apiDashboard = (wallet) => request(`/dashboard/${wallet.toLowerCase()}`);

/** Amount to sign, read from the contract — never computed client-side. */
export const apiQuote = (invoiceId, items) =>
  request(`/relay/quote?invoiceId=${invoiceId}&items=${items.join(',')}`);

export const apiRelayAuthorization = (payload) =>
  request('/relay/authorization', { method: 'POST', body: JSON.stringify(payload) });

export const apiRelayPermit = (payload) =>
  request('/relay/permit', { method: 'POST', body: JSON.stringify(payload) });

// ── Claude connector ───────────────────────────────────────────────────────

/**
 * Issue a connector link for Claude. No key is passed: the server binds the
 * wallet's active key and the link carries a short-lived token that maps to
 * that key's authority. The caller never handles key material.
 */
export const apiMcpConnect = (wallet, headers) =>
  signedRequest(
    '/mcp/connect',
    { method: 'POST', body: JSON.stringify({ wallet: wallet.toLowerCase() }) },
    headers
  );

/**
 * Is there a working connector credential for this wallet?
 *
 * Live state — a credential that still exists — rather than "a connect event
 * once happened". The historical reading never goes away, which is what left
 * the badge stuck on Connected after the connector was removed in Claude.
 */
export const apiMcpStatus = (wallet) =>
  request(`/mcp/status?wallet=${wallet.toLowerCase()}`);

/**
 * Cut Claude off at the server.
 *
 * Removing the connector inside Claude does not reach us, so the token we
 * minted stays usable until it expires. This revokes it immediately — and
 * deliberately leaves the API key alone, so Telegram and anything else on that
 * key keeps working.
 */
export const apiMcpDisconnect = (wallet, headers) =>
  signedRequest(
    '/mcp/disconnect',
    { method: 'POST', body: JSON.stringify({ wallet: wallet.toLowerCase() }) },
    headers
  );
