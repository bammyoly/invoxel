import { createHash, randomBytes } from 'node:crypto';
import { prisma } from '../db/client.js';
import { createLogger } from '../lib/logger.js';
import { oauthBaseUrl } from './env.js';
import { InvalidRequestError, InvalidTokenError, ServerError } from '@modelcontextprotocol/sdk/server/auth/errors.js';

const log = createLogger('mcp-oauth');

/**
 * OAuth 2.1 authorization server for the Claude connector.
 *
 * Claude's remote MCP connectors will not talk to a server that merely holds a
 * bearer key in a URL — they expect an authorization server: metadata
 * endpoints, dynamic client registration, PKCE, the works. The MCP SDK
 * implements all of that plumbing; what it needs from us is five methods on
 * `OAuthServerProvider`.
 *
 * The design decision worth stating: **the authorization step is a wallet
 * signature.** We already have a challenge-and-signature proof of ownership
 * (`lib/walletAuth.js`), so "approve" means proving you hold the wallet that
 * owns the burner — not typing a password, and not trusting a session cookie.
 * The token that comes out is then bound to that wallet's capped API key.
 */

const CODE_TTL_MS = 10 * 60 * 1000;
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

const nowSec = () => Math.floor(Date.now() / 1000);
const opaque = (n = 32) => randomBytes(n).toString('base64url');

async function put(kind, key, payload, ttlMs) {
  await prisma.oAuthCredential.upsert({
    where: { kind_key: { kind, key } },
    create: {
      kind,
      key,
      payload: JSON.stringify(payload),
      issuedAt: BigInt(Date.now()),
      expiresAt: ttlMs ? BigInt(Date.now() + ttlMs) : null,
    },
    update: {
      payload: JSON.stringify(payload),
      issuedAt: BigInt(Date.now()),
      expiresAt: ttlMs ? BigInt(Date.now() + ttlMs) : null,
    },
  });
}

async function get(kind, key) {
  const row = await prisma.oAuthCredential.findUnique({
    where: { kind_key: { kind, key } },
  });
  if (!row) return null;
  if (row.expiresAt && Number(row.expiresAt) < Date.now()) {
    await prisma.oAuthCredential.delete({ where: { kind_key: { kind, key } } }).catch(() => {});
    return null;
  }
  return JSON.parse(row.payload);
}

// ─────────────────────────────────────────────────────────────────────────────
// Client registration (RFC 7591)
// ─────────────────────────────────────────────────────────────────────────────

export const clientsStore = {
  async getClient(clientId) {
    return (await get('client', clientId)) ?? undefined;
  },

  async registerClient(client) {
    // Registration is open by design — this is how a first-time connector
    // learns its client_id. The caps that matter live on the API key behind
    // the token, not on the OAuth client.
    //
    // Defaulting the auth method to `none` matters: Claude's connector is a
    // public client with PKCE and no secret. Without this the SDK's token
    // handler demands a `client_secret` that was never issued and the exchange
    // fails with "Client secret is required".
    const normalised = {
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      ...client,
    };

    await put('client', normalised.client_id, normalised, null);
    log.info(`client registered: ${normalised.client_id}`);

    // Must return the stored client. The SDK does `clientInfo = await
    // registerClient(...)` and then serialises it — returning nothing yields a
    // 201 with an empty body, and the connector never learns its client_id.
    return normalised;
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// The provider
// ─────────────────────────────────────────────────────────────────────────────

export const oauthProvider = {
  clientsStore,

  /**
   * Send the user to an approval page.
   *
   * We do not decide anything here — the page does, by asking for a wallet
   * signature. Everything the flow needs is carried in the state parameter so
   * the callback can reconstruct it.
   */
  async authorize(client, params, res) {
    const authorizationCode = opaque(24);
    await put(
      'code',
      authorizationCode,
      {
        clientId: client.client_id,
        redirectUri: params.redirectUri,
        codeChallenge: params.codeChallenge,
        state: params.state,
        scope: params.scope,
        resource: params.resource?.toString(),
      },
      CODE_TTL_MS
    );

    const base = approvalBaseUrl();
    const url = new URL('/mcp/oauth/approve', base);
    url.searchParams.set('code', authorizationCode);
    url.searchParams.set('client_id', client.client_id);
    if (params.state) url.searchParams.set('state', params.state);
    if (params.redirectUri) url.searchParams.set('redirect_uri', params.redirectUri);

    res.redirect(url.toString());
  },

  async challengeForAuthorizationCode(_client, authorizationCode) {
    const rec = await get('code', authorizationCode);
    return rec?.codeChallenge ?? '';
  },

  async exchangeAuthorizationCode(client, authorizationCode, codeVerifier) {
    const rec = await get('code', authorizationCode);

    // Logs here because the SDK's token handler converts anything that is not
    // an OAuthError into a generic 500 — the real cause would otherwise never
    // reach the log at all.
    if (!rec) {
      log.warn(`exchange: no code record for ${String(authorizationCode).slice(0, 8)}…`);
      throw new InvalidRequestError('authorization_code', 'Invalid authorization code');
    }
    if (rec.clientId !== client.client_id) {
      log.warn(`exchange: code belongs to ${rec.clientId}, not ${client.client_id}`);
      throw new InvalidRequestError('authorization_code', 'Invalid authorization code');
    }
    if (!rec.encryptedKey) {
      log.warn('exchange: code has no bound key — approval did not complete');
      throw new InvalidRequestError('authorization_code', 'Authorization was not completed');
    }
    // PKCE is validated by the SDK against `challengeForAuthorizationCode`
    // *before* this is called — it only forwards `code_verifier` here when
    // `skipLocalPkceValidation` is set. Re-checking it unconditionally
    // compared the stored challenge against the hash of an undefined verifier
    // and rejected every legitimate exchange.
    //
    // The check is kept for the case where a verifier is actually supplied,
    // which is what the skip option is for.
    if (codeVerifier && rec.codeChallenge !== computeChallenge(codeVerifier)) {
      log.warn('exchange: PKCE mismatch on forwarded verifier');
      throw new InvalidRequestError('code_verifier', 'PKCE verification failed');
    }

    // One-shot: consuming the code is what makes it safe to put in a redirect.
    await prisma.oAuthCredential
      .delete({ where: { kind_key: { kind: 'code', key: authorizationCode } } })
      .catch(() => {});

    return issueTokens(rec);
  },

  async exchangeRefreshToken(_client, refreshToken) {
    const rec = await get('refresh', refreshToken);
    if (!rec) throw new InvalidTokenError('Invalid refresh token');

    // Rotate on use — a leaked refresh token stops being useful the moment the
    // legitimate holder refreshes.
    await prisma.oAuthCredential
      .delete({ where: { kind_key: { kind: 'refresh', key: refreshToken } } })
      .catch(() => {});

    return issueTokens(rec);
  },

  async verifyAccessToken(token) {
    const rec = await get('access', token);
    if (!rec) throw new InvalidTokenError('Invalid or expired access token');

    // The caller needs the key this token acts through, not just its identity.
    return {
      token,
      clientId: rec.clientId,
      apiKeyId: rec.apiKeyId,
      encryptedKey: rec.encryptedKey,
      scopes: rec.scopes ?? [],
      expiresAt: rec.expiresAt,
    };
  },

  async revokeToken(_client, request) {
    for (const [kind, key] of [
      ['access', request.token],
      ['refresh', request.token],
    ]) {
      await prisma.oAuthCredential
        .delete({ where: { kind_key: { kind, key } } })
        .catch(() => {});
    }
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

async function issueTokens({ clientId, scope, resource, apiKeyId, encryptedKey }) {
  const accessToken = opaque();
  const refreshToken = opaque();
  const scopes = scope ? String(scope).split(/\s+/).filter(Boolean) : [];

  // The token carries the key it acts through, encrypted with the same
  // AES-256-GCM scheme the burner keys use. Storing the plaintext would undo
  // the point of hashing it on the ApiKey table.
  const access = {
    clientId,
    apiKeyId,
    encryptedKey,
    scopes,
    resource,
    expiresAt: nowSec() + TOKEN_TTL_MS / 1000,
  };
  const refresh = { clientId, scope, resource, apiKeyId, encryptedKey };

  // Fire-and-forget: the token is already being returned to the caller, and a
  // slow database must not delay the handshake.
  await put('access', accessToken, access, TOKEN_TTL_MS).catch((e) => {
    // A token the caller cannot redeem is worse than no token at all.
    log.error(`could not persist access token: ${e.message}`);
    throw new ServerError('Internal Server Error');
  });
  await put('refresh', refreshToken, refresh, TOKEN_TTL_MS * 7).catch(() => {});

  return {
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: Math.floor(TOKEN_TTL_MS / 1000),
    refresh_token: refreshToken,
    scope: scopes.join(' '),
  };
}

/**
 * PKCE code challenge (S256) — the SHA-256 of the verifier, base64url-encoded.
 * Must match exactly what the client computes from `code_verifier`, including
 * the "no padding" base64url encoding; a mismatch looks like an auth failure
 * rather than a hashing bug.
 */
function computeChallenge(verifier) {
  return createHash('sha256').update(verifier).digest('base64url');
}

// The approval page is served by this process, so it must point at the
// backend — not at the web app, which serves no OAuth routes at all.
const approvalBaseUrl = oauthBaseUrl;

/**
 * Credentials that belong to one wallet's Claude connection.
 *
 * `mcp-link` records the wallet outright; the tokens issued after the OAuth
 * handshake carry the key they act through instead, so both shapes have to be
 * matched. The payload is a JSON string with no index over it, but the table is
 * small and filtering here keeps the rule in one readable place rather than
 * spread across string matching in SQL.
 */
async function walletCredentials(wallet) {
  const owner = String(wallet).toLowerCase();

  const keyRows = await prisma.apiKey.findMany({ where: { wallet: owner }, select: { id: true } });
  const apiKeyIds = new Set(keyRows.map((k) => k.id));

  const rows = await prisma.oAuthCredential.findMany({
    where: { kind: { in: ['mcp-link', 'access', 'refresh'] } },
    select: { kind: true, key: true, payload: true },
  });

  return rows.filter((row) => {
    let payload;
    try {
      payload = JSON.parse(row.payload);
    } catch {
      return false;
    }
    if (payload?.wallet && String(payload.wallet).toLowerCase() === owner) return true;
    return Boolean(payload?.apiKeyId && apiKeyIds.has(payload.apiKeyId));
  });
}

/** Is there a connector credential for this wallet that still works? */
export async function hasWalletAccess(wallet) {
  return (await walletCredentials(wallet)).length > 0;
}

/**
 * Cut a wallet's Claude connection off at the server.
 *
 * Removing the connector inside Claude tells us nothing — there is no callback
 * — so a token we issued would otherwise stay valid until it expired. This is
 * what makes "disconnected" true rather than merely displayed.
 *
 * Deliberately scoped to the connector's own credentials. Revoking the API key
 * would work too, but it would also stop Telegram and everything else acting
 * through that key, which is not what someone disconnecting Claude asked for.
 */
export async function revokeWalletAccess(wallet) {
  const doomed = await walletCredentials(wallet);
  if (doomed.length === 0) return 0;

  await prisma.oAuthCredential.deleteMany({
    where: { OR: doomed.map((d) => ({ kind: d.kind, key: d.key })) },
  });
  return doomed.length;
}

export { computeChallenge, issueTokens, get, put };
