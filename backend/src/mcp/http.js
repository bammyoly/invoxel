import { randomUUID } from 'node:crypto';
import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

import { config } from '../config.js';
import { prisma } from '../db/client.js';
import { createLogger } from '../lib/logger.js';
import { decryptFromServer, hashApiKey, looksLikeApiKey } from '../lib/burnerCrypto.js';
import { logAgentAction } from '../lib/apiKeyAuth.js';
import { createServer } from './index.js';
import { oauthProvider } from './oauth.js';

const log = createLogger('mcp-http');

/**
 * The MCP server over HTTP, so it can be added to Claude as a connector.
 *
 * The tool set is identical to the stdio build — both come from
 * `createServer()` — and the credential is the same capped API key. That is
 * deliberate: a connector link must not become a way to sidestep the spending
 * envelope, and a tool added for one transport must not be missing from the
 * other.
 *
 * Authentication is the key itself, carried either as a bearer header or in
 * the path (`/mcp/:key`). Claude connectors generally supply a URL and nothing
 * else, so the path form is the one a pasted link uses; the header form is
 * there for anything that can set one.
 */

/** Collect one live transport per session so we can shut it down cleanly. */
const sessions = new Map();

/**
 * Return whatever credential the caller presented.
 *
 * Deliberately unfiltered: an OAuth access token and a raw `ivx_live_` key have
 * different shapes, and this function used to return only things that looked
 * like API keys — which silently discarded every OAuth token before
 * `resolveApiKey` ever saw it.
 */
function extractCredential(req) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) {
    const t = header.slice(7).trim();
    if (t) return t;
  }
  return req.params?.key || null;
}

export const mcpRouter = express.Router();

// The SDK needs the parsed body before the transport sees the request.
// No body parser here on purpose. The SDK transport reads the request stream
// itself, and `express.json()` would consume it first — which is what produced
// "Parse error" on perfectly valid JSON-RPC. This router is mounted ahead of
// the app-level parser in index.js so the stream is still intact.

/**
 * Resolve a request to the API key it acts through.
 *
 * Two forms are accepted and they end up in the same place:
 *
 *   - an **OAuth access token**, which is what Claude's connector flow issues.
 *     We look up the credential and find the key it was minted for.
 *   - a **raw API key**, for anything that can set a header or a path segment
 *     and does not want the OAuth round trip.
 *
 * Either way the key is the permission boundary — the token grants no standing
 * the key's caps do not already describe.
 */
async function resolveApiKey(req) {
  const candidate = extractCredential(req);
  if (!candidate) return null;

  // Try it as an OAuth token first. Those are opaque and never look like an
  // `ivx_live_` key, so the two cannot be confused for one another.
  if (!looksLikeApiKey(candidate)) {
    try {
      // Either an OAuth access token or a connection link token. Both resolve
      // to an ApiKey row; neither carries key material.
      let apiKeyId = null;

      try {
        const auth = await oauthProvider.verifyAccessToken(candidate);
        apiKeyId = auth.apiKeyId;
      } catch {
        const link = await prisma.oAuthCredential.findUnique({
          where: { kind_key: { kind: 'mcp-link', key: candidate } },
        });
        if (!link || Number(link.expiresAt ?? 0) < Date.now()) return null;
        apiKeyId = JSON.parse(link.payload).apiKeyId;
      }

      if (!apiKeyId) return null;

      const record = await prisma.apiKey.findUnique({ where: { id: apiKeyId } });
      if (!record || record.revokedAt) return null;

      // The credential is handed on as the bearer for downstream REST calls,
      // so the REST layer resolves it the same way. No plaintext key exists.
      return { key: candidate, record, via: 'token' };
    } catch (e) {
      // Fall through only if it is not an OAuth token at all; if verification
      // itself failed we want that on record rather than a bare 401.
      log.debug(`oauth credential rejected: ${e.message}`);
    }
    return null;
  }

  const record = await prisma.apiKey.findUnique({
    where: { keyHash: hashApiKey(candidate) },
  });
  if (!record || record.revokedAt) return null;
  return { key: candidate, record, via: 'key' };
}

async function handle(req, res) {
  const resolved = await resolveApiKey(req);

  // The transport validates its argument as a JSON-RPC message, so an empty or
  // missing body surfaces as "Parse error" rather than anything specific.
  log.debug(
    `handle ${req.method} body=${req.body ? typeof req.body : 'undefined'} ` +
      `keys=${req.body ? Object.keys(req.body).join(',') : '-'}`
  );

  if (!resolved) {
    return res.status(401).json({
      jsonrpc: '2.0',
      error: {
        code: -32001,
        message:
          'A valid INVOXEL credential is required. Connect through Claude, or ' +
          'use /mcp/<api-key> with a key from Tools → Automation.',
      },
      id: null,
    });
  }

  const { record } = resolved;

  const serverKey = `${req.headers['mcp-session-id'] ?? randomUUID()}`;

  if (sessions.has(serverKey)) {
    const existing = sessions.get(serverKey);
    return existing.transport.handleRequest(req, res, req.body);
  }

  const { server, ctx } = createServer({ apiKey: resolved.key });

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
    onsessioninitialized: (id) => {
      sessions.set(id, { transport, server, ctx });
      // The credential is resolved before this point; `key` alone is not in
      // scope here and never was after the resolver refactor. It threw a
      // ReferenceError that the transport wrapped as "Parse error".
      log.info(`session ${id} opened via ${resolved.via} …${String(record.id).slice(-6)}`);
    },
  });

  transport.onclose = () => {
    if (transport.sessionId) sessions.delete(transport.sessionId);
  };

  server.connect(transport);

  // undefined on purpose: it tells the transport to read the stream, which is
  // the only way it can parse reliably through Express middleware.
  await transport.handleRequest(req, res, undefined);

  // A connector has reached us. This is the signal the dashboard reads to
  // report "Connected" — the same audit table every other action lands in.
  logAgentAction({
    wallet: record.wallet,
    apiKeyId: record.id,
    tool: 'mcp_connect',
    outcome: 'allowed',
  }).catch(() => {});
}

mcpRouter.post('/', handle);
mcpRouter.get('/', handle);
mcpRouter.delete('/', handle);

// Key carried in the path, for connectors that only accept a URL.
mcpRouter.post('/:key', handle);
mcpRouter.get('/:key', handle);
mcpRouter.delete('/:key', handle);

export function closeMcpSessions() {
  for (const [id, s] of sessions) {
    s.transport.close?.().catch(() => {});
    sessions.delete(id);
  }
  log.info(`${sessions.size} session(s) closed`);
}
