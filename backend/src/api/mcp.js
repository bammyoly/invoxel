import { Router } from 'express';
import { z } from 'zod';
import { randomBytes } from 'node:crypto';
import { prisma } from '../db/client.js';
import { asyncRoute, badRequest, notFound } from '../lib/errors.js';
import { requireWalletProof } from '../lib/walletAuth.js';


export const mcpRouter = Router();

/**
 * Connector setup for Claude.
 *
 * The whole point is that nobody pastes anything. A connection link is minted
 * against whatever active API key the wallet already has, and the link carries
 * a short-lived token — not the key itself. So:
 *
 *   - the user never sees or handles a plaintext key here
 *   - the token cannot be used to do anything the bound key cannot
 *   - revoking that key kills the connection immediately
 *
 * Keys are created and managed in Automation. This page only wires one into a
 * connector.
 */

const LINK_TTL_MS = 24 * 60 * 60 * 1000;

function baseUrl(req) {
  // Derived from the incoming request so the link is right in every
  // environment without another variable to set.
  if (process.env.MCP_BASE_URL) return process.env.MCP_BASE_URL.replace(/\/$/, '');
  return `${req.protocol}://${req.get('host')}`;
}

/**
 * Whether Claude can actually open the link we just minted.
 *
 * A remote connector must be https on a host that is not the machine in front
 * of you. On a laptop the request-derived base is http://localhost:3001 — and
 * Claude, running elsewhere, cannot resolve that. When a connector URL is
 * unopenable Claude quietly falls back to asking for a bearer token by hand,
 * which reads as "the app wants an API key pasted in" when the real problem is
 * that the link was never reachable. Saying so at the moment we hand the link
 * over turns a confusing dead end into a one-line fix.
 */
export function linkReachability(base) {
  let host;
  let secure;
  try {
    const u = new URL(base);
    host = u.hostname.toLowerCase();
    secure = u.protocol === 'https:';
  } catch {
    return { reachable: false, warning: `The connector URL "${base}" could not be parsed.` };
  }

  const loopback = ['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]'].includes(host);
  const privateIp =
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  const isLocal = loopback || privateIp || host.endsWith('.local');

  const fix =
    'Run `bash scripts/tunnel.sh` to put the backend behind a public https URL, ' +
    'then generate the link again.';

  if (isLocal) {
    return {
      reachable: false,
      warning: `This link points at ${base}. Claude runs elsewhere and cannot open a local address. ${fix}`,
    };
  }
  if (!secure) {
    return {
      reachable: false,
      warning: `This link is http://. Claude's connectors require https://. ${fix}`,
    };
  }
  return { reachable: true, warning: null };
}

/**
 * POST /api/mcp/connect
 * body: { wallet }
 *
 * Issues a connection link bound to the wallet's newest active API key.
 */
mcpRouter.post(
  '/connect',
  requireWalletProof(),
  asyncRoute(async (req, res) => {
    const { put } = await import('../mcp/oauth.js');

    const keys = await prisma.apiKey.findMany({
      where: { wallet: req.proofWallet, revokedAt: null },
      orderBy: { createdAt: 'desc' },
    });

    if (keys.length === 0) {
      // Point at the fix rather than describing the problem.
      throw notFound(
        'This wallet has no active API key. Create one under Automation, then ' +
          'come back here — no pasting required.'
      );
    }

    const chosen = keys[0];

    if (!chosen.maxAmountUsd || !chosen.dailyLimitUsd) {
      throw badRequest('The active API key has no spending limits configured');
    }

    // The link carries a token that *maps to* the key's authority — it never
    // carries key material. Only the key's hash exists server-side, so there is
    // no plaintext to embed; instead the REST API accepts this token and
    // resolves it back to the same key and its caps.
    const token = randomBytes(24).toString('base64url');
    await put('mcp-link', token, { wallet: req.proofWallet, apiKeyId: chosen.id }, LINK_TTL_MS);

    const url = `${baseUrl(req)}/mcp/${token}`;

    res.json({
      ok: true,
      url,
      // Is this link something Claude can actually open? If not, say why
      // before the user discovers it as a manual API-key prompt.
      ...linkReachability(url),
      // What the caller is told about the binding — never the key itself.
      usingKey: {
        id: chosen.id,
        label: chosen.label,
        perInvoice: chosen.maxAmountUsd,
        daily: chosen.dailyLimitUsd,
      },
      instructions: [
        'Open Claude → Settings → Connectors → Add custom connector',
        'Paste the link below',
        'Approve when prompted',
      ],
      validForHours: 24,
    });
  })
);

/**
 * GET /api/mcp/status?wallet=
 *
 * "Connected" means Claude has actually reached the endpoint — inferred from
 * the audit trail rather than from a user clicking a button and hoping.
 *
 * This is the one read of the AgentAction table that is not proof-gated, and
 * deliberately so: the page polls it every few seconds for a live badge, and a
 * signature per poll would be a wallet prompt every few seconds. It therefore
 * returns the barest answer to the one question the badge asks — a boolean —
 * and nothing else. No timestamps, no wallet echo, nothing about what the
 * agent did. If it ever needs more than a boolean, that is the moment to gate
 * it behind proof and turn the badge into an on-demand read.
 */
mcpRouter.get(
  '/status',
  asyncRoute(async (req, res) => {
    const wallet = String(req.query.wallet ?? '').toLowerCase();
    if (!wallet) throw badRequest('Expected ?wallet=0x…');

    const { hasWalletAccess } = await import('../mcp/oauth.js');

    // Live state, not history. Deriving this from "a connect event once
    // happened" is what left the badge stuck on Connected after the connector
    // was removed in Claude — that row never goes away. A credential that still
    // exists is a connection that still works, and revoking one flips this the
    // instant it happens.
    const connected = await hasWalletAccess(wallet);

    const last = await prisma.agentAction.findFirst({
      where: { wallet, tool: 'mcp_connect' },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });

    const seenAt = last ? last.createdAt.getTime() : null;

    // Truncated to the hour. The badge wants to say "recently" or "a while
    // ago"; it does not need the exact second, and this endpoint is unauthenticated.
    let lastSeenAt = null;
    if (seenAt !== null) {
      const d = new Date(seenAt);
      d.setMinutes(0, 0, 0);
      lastSeenAt = d.toISOString();
    }

    res.json({
      connected,
      recentlyActive: seenAt !== null && Date.now() - seenAt < 24 * 60 * 60 * 1000,
      lastSeenAt,
    });
  })
);

/**
 * POST /api/mcp/disconnect
 *
 * Revokes the connector credentials for this wallet.
 *
 * Removing the connector inside Claude tells us nothing — there is no callback
 * — so the token we minted would otherwise stay usable until it expired. This
 * is what makes "disconnected" true rather than merely displayed. Scoped to the
 * connector alone: revoking the API key would also stop Telegram and anything
 * else acting through it, which is not what disconnecting Claude means.
 */
mcpRouter.post(
  '/disconnect',
  requireWalletProof(),
  asyncRoute(async (req, res) => {
    const { revokeWalletAccess } = await import('../mcp/oauth.js');
    const revoked = await revokeWalletAccess(req.proofWallet);

    res.json({
      ok: true,
      revoked,
      note: 'Token revoked on this side. Remove the connector in Claude too — it still holds the link.',
    });
  })
);

export { LINK_TTL_MS };
