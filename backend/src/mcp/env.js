import { config } from '../config.js';

/**
 * Public base URL of the service that serves the OAuth routes.
 *
 * Kept in one place because three modules need it and each previously carried
 * its own copy — which is how the metadata ended up pointing at the frontend
 * while the approval page was served by the backend. A connector reading the
 * metadata and being redirected somewhere else fails in a way that looks like
 * a misconfigured redirect, not a bug in our URL resolution.
 */
export function oauthBaseUrl() {
  return (
    process.env.MCP_BASE_URL?.replace(/\/$/, '') ||
    process.env.API_PUBLIC_URL?.replace(/\/$/, '') ||
    `http://localhost:${config.PORT}`
  );
}
