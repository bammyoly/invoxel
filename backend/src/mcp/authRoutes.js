import express from 'express';
import { mcpAuthMetadataRouter, mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';

import { prisma } from '../db/client.js';
import { config } from '../config.js';
import { createLogger } from '../lib/logger.js';
import { verifyProof } from '../lib/walletAuth.js';
import { encryptForServer, generateApiKey, hashApiKey } from '../lib/burnerCrypto.js';
import { get, put, oauthProvider } from './oauth.js';
import { oauthBaseUrl } from './env.js';

const log = createLogger('mcp-oauth');

const baseUrl = oauthBaseUrl;

export const mcpUrl = new URL(`${baseUrl()}/mcp`);
export const issuerUrl = new URL(baseUrl());

/**
 * OAuth routes for the Claude connector.
 *
 * Three RFCs' worth of endpoints, none of which we write by hand:
 *   - RFC 8414  authorization-server metadata
 *   - RFC 9728  protected-resource metadata
 *   - RFC 7591  dynamic client registration
 *
 * The SDK generates those from `oauthProvider`. What is ours is the approval
 * page, where the decision actually gets made.
 */
export function buildAuthRouter() {
  const router = express.Router();

  // Metadata for both the authorization server and the resource it protects.
  // Claude reads these before anything else — if one is missing, the connector
  // fails with "not an OAuth server" rather than anything specific.
  router.use(
    mcpAuthMetadataRouter({
      oauthMetadata: {
        issuer: issuerUrl.toString(),
        authorization_endpoint: `${baseUrl()}/authorize`,
        token_endpoint: `${baseUrl()}/token`,
        registration_endpoint: `${baseUrl()}/register`,
        revocation_endpoint: `${baseUrl()}/revoke`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
        scopes_supported: ['invoxel'],
      },
      resourceServerUrl: mcpUrl,
      resourceName: 'INVOXEL',
    })
  );

  router.use(
    mcpAuthRouter({
      provider: oauthProvider,
      issuerUrl,
      serviceDocumentationUrl: new URL(`${baseUrl()}/docs`),
      scopesSupported: ['invoxel'],
    })
  );

  // ── The approval page ─────────────────────────────────────────────────────
  //
  // Served by us so there is no second app to keep in sync. It asks for a
  // wallet signature — the same proof of ownership the dashboard uses — which
  // is what "the owner approved this" actually means.
  router.get('/mcp/oauth/approve', (req, res) => {
    res.type('html').send(approvalPage(req.query));
  });

  router.post('/mcp/oauth/approve', express.json(), async (req, res) => {
    const { wallet, nonce, signature, redirectUri, code, state, maxAmountUsd, dailyLimitUsd } =
      req.body ?? {};

    let proved;
    try {
      // Verifies the signature and consumes the one-shot nonce.
      proved = await verifyProof({ wallet, nonce, signature });
    } catch (e) {
      log.warn(`approval refused: ${e.message}`);
      return res.status(401).json({ error: e.message || 'Signature could not be verified' });
    }

    if (!redirectUri) return res.status(400).json({ error: 'Missing redirect_uri' });

    // Mint a fresh API key and bind it to this authorization. The token that
    // Claude ends up holding can only act through *this* key and its caps, so
    // revoking it in the dashboard revokes Claude immediately.
    //
    // One gesture, no key to paste: the key is created at approval rather than
    // supplied beforehand, and it is an ordinary capped key — not a special
    // "Claude" credential.
    const burner = await prisma.burnerWallet.findUnique({ where: { wallet: proved } });
    if (!burner) {
      return res.status(400).json({
        error:
          'This wallet has no burner yet. Create one at Automation first — it is ' +
          'the wallet Claude would sign from.',
      });
    }

    const plaintext = generateApiKey();
    const record = await prisma.apiKey.create({
      data: {
        wallet: proved,
        keyHash: hashApiKey(plaintext),
        label: 'Claude',
        maxAmountUsd: Number(maxAmountUsd) || 25,
        dailyLimitUsd: Number(dailyLimitUsd) || 100,
        usageResetAt: BigInt(Date.now() + 24 * 60 * 60 * 1000),
        createdAt: BigInt(Math.floor(Date.now() / 1000)),
      },
    });

    // The code was minted when the authorization started and is bound to the
    // PKCE challenge. Attaching the key completes it.
    const existing = await get('code', code);
    if (!existing) {
      return res.status(400).json({ error: 'Authorization code expired — start again in Claude' });
    }

    await put(
      'code',
      code,
      {
        ...existing,
        wallet: proved,
        apiKeyId: record.id,
        encryptedKey: encryptForServer(plaintext),
      },
      10 * 60 * 1000
    );

    log.info(`authorization approved for ${proved} — key ${record.id}`);

    const target = new URL(redirectUri);
    target.searchParams.set('code', code);
    if (state) target.searchParams.set('state', state);

    res.json({ redirect: target.toString() });
  });

  return router;
}

/** Minimal self-contained approval page. */
function approvalPage(query = {}) {
  const { code = '', state = '', redirect_uri = '', client_id = '' } = query;
  const api = baseUrl();

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Authorise Claude · INVOXEL</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: grid; place-items: center;
    background: #15100c; color: #f8f2ea;
    font: 15px/1.6 ui-sans-serif, system-ui, -apple-system, sans-serif;
  }
  .card {
    width: min(520px, 92vw); padding: 32px;
    background: #211914; border: 1px solid #3b2d23; border-radius: 20px;
    box-shadow: 0 12px 40px -12px rgba(0,0,0,.6);
  }
  h1 { margin: 0 0 8px; font-size: 22px; letter-spacing: -.02em; }
  p  { margin: 0 0 18px; color: #a08b78; font-size: 13px; }
  dl { margin: 0 0 22px; padding: 14px 16px; background: #2a2019; border-radius: 12px; }
  dt { font-size: 10px; text-transform: uppercase; letter-spacing: .16em; color: #a08b78; }
  dd { margin: 2px 0 12px; font-size: 13px; word-break: break-all; }
  dd:last-child { margin-bottom: 0; }
  button {
    width: 100%; padding: 13px; border: 0; border-radius: 999px;
    background: #f2703c; color: #1a0f08; font: inherit; font-weight: 600;
    cursor: pointer;
  }
  button:disabled { opacity: .5; cursor: not-allowed; }
  .note { margin-top: 14px; font-size: 11px; color: #a08b78; }
  .err { margin-top: 14px; font-size: 12px; color: #ef7d6e; }
</style>
</head>
<body>
  <div class="card">
    <h1>Authorise Claude</h1>
    <p>Claude is asking to connect to your INVOXEL account. Approving proves
       you hold this wallet — it costs nothing and sends no transaction.</p>

    <dl>
      <dt>Requesting client</dt><dd>${escapeHtml(client_id || 'Unknown connector')}</dd>
      <dt>Redirects to</dt><dd>${escapeHtml(redirect_uri || '—')}</dd>
    </dl>

    <button id="go">Sign to approve</button>
    <div class="err" id="err" hidden></div>
    <p class="note">The resulting token can only act within the spending limits
       already set on your API key.</p>
  </div>

<script>
const payload = ${JSON.stringify({ code, state, redirectUri: redirect_uri, api })};
const $ = (id) => document.getElementById(id);

$('go').addEventListener('click', async () => {
  const err = $('err');
  err.hidden = true;
  $('go').disabled = true;

  try {
    const ethereum = window.ethereum;
    if (!ethereum) throw new Error('No wallet found. Install a wallet such as MetaMask and reload.');

    const [wallet] = await ethereum.request({ method: 'eth_requestAccounts' });

    // Same one-shot challenge the dashboard uses.
    const challenge = await fetch(payload.api + '/api/auth/challenge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ wallet }),
    }).then((r) => r.json());

    const signature = await ethereum.request({
      method: 'personal_sign',
      params: [challenge.message, wallet],
    });

    const res = await fetch(payload.api + '/mcp/oauth/approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        wallet,
        nonce: challenge.nonce,
        signature,
        code: payload.code,
        state: payload.state,
        redirectUri: payload.redirectUri,
      }),
    });

    const out = await res.json();
    if (!res.ok) throw new Error(out.error || 'Approval failed');

    // Hand control back to Claude.
    window.location.assign(out.redirect);
  } catch (e) {
    err.textContent = e.message || 'Something went wrong.';
    err.hidden = false;
    $('go').disabled = false;
  }
});
</script>
</body>
</html>`;
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
