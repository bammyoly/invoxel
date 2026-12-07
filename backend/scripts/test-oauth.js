/**
 * OAuth 2.1 handshake, exercised the way Claude's connector does it.
 *
 *   node scripts/test-oauth.js
 *
 * Registration → authorization → approval → token exchange → calling the MCP
 * server with the resulting bearer. Every step is a real HTTP request against
 * the running server, so this catches the failures that only show up when the
 * pieces are wired together: a wrong issuer, an empty registration response, a
 * client treated as confidential when it is public, a PKCE mismatch.
 */
import 'dotenv/config';
import { createHash, randomBytes } from 'node:crypto';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const BASE = process.env.TEST_API_URL || 'http://localhost:3001';
const REDIRECT = 'https://claude.ai/api/mcp/callback';

let failures = 0;
const say = (s) => console.log(`\n── ${s}`);
const ok = (s) => console.log(`   ✓ ${s}`);
function check(label, cond, detail = '') {
  if (cond) ok(`${label}${detail ? ` — ${detail}` : ''}`);
  else { failures++; console.error(`   ✗ ${label}${detail ? ` — ${detail}` : ''}`); }
}

const parse = async (r) => {
  const t = await r.text();
  try { return JSON.parse(t); } catch { return { _raw: t }; }
};
const post = (url, body, headers = {}) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

async function walletProof(owner) {
  const ch = await parse(await post(`${BASE}/api/auth/challenge`, { wallet: owner.address }));
  return {
    'X-Wallet-Nonce': ch.nonce,
    'X-Wallet-Signature': await owner.signMessage({ message: ch.message }),
  };
}

async function main() {
  console.log('INVOXEL — OAuth 2.1 connector handshake\n');

  const owner = privateKeyToAccount(
    process.env.RELAYER_KEY.startsWith('0x') ? process.env.RELAYER_KEY : `0x${process.env.RELAYER_KEY}`
  );

  // ═══ 0. A burner must exist — it is what the connector signs from ═══════
  say('0. Preparing the wallet');
  let proof = await walletProof(owner);
  const burner = privateKeyToAccount(generatePrivateKey());
  await post(`${BASE}/api/burner/create`, {
    wallet: owner.address,
    burnerAddress: burner.address,
    encryptedKeyUser: 'v1.AAAA.AAAA.AAAA',
    rawPrivateKey: generatePrivateKey(),
  }, proof).then(parse);
  ok('burner registered');

  // ═══ 1. Discovery ═══════════════════════════════════════════════════════
  say('1. Discovery metadata');

  const meta = await parse(await fetch(`${BASE}/.well-known/oauth-authorization-server`));
  check('RFC 8414 metadata served', Boolean(meta.issuer), meta.issuer);
  check('issuer is this service, not the web app', String(meta.issuer).includes(':3001') || !String(meta.issuer).includes(':5173'));
  check('all endpoints present',
    Boolean(meta.authorization_endpoint && meta.token_endpoint && meta.registration_endpoint));
  check('PKCE S256 supported', (meta.code_challenge_methods_supported || []).includes('S256'));

  const resource = await parse(await fetch(`${BASE}/.well-known/oauth-protected-resource/mcp`));
  check('RFC 9728 resource metadata', resource.resource_name === 'INVOXEL');

  // ═══ 2. Registration ════════════════════════════════════════════════════
  say('2. Dynamic client registration');

  const reg = await parse(await post(`${BASE}/register`, {
    redirect_uris: [REDIRECT],
    client_name: 'Claude',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  }));
  check('client_id issued', Boolean(reg.client_id), reg.client_id ? String(reg.client_id).slice(0, 8) + '…' : JSON.stringify(reg).slice(0, 60));
  check('registered as a public client', reg.token_endpoint_auth_method === 'none', reg.token_endpoint_auth_method);

  // ═══ 3. Authorization ═══════════════════════════════════════════════════
  say('3. Authorization');

  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');

  const authRes = await fetch(
    `${BASE}/authorize?client_id=${encodeURIComponent(reg.client_id)}` +
      `&redirect_uri=${encodeURIComponent(REDIRECT)}&response_type=code` +
      `&code_challenge=${challenge}&code_challenge_method=S256&state=st123`,
    { redirect: 'manual' }
  );
  const location = authRes.headers.get('location') ?? '';
  check('redirects to the approval page', authRes.status === 302, location.split('?')[0]);

  const code = new URL(location).searchParams.get('code');
  check('authorization code minted', Boolean(code), code ? String(code).slice(0, 10) + '…' : 'none');

  // ═══ 4. Approval ════════════════════════════════════════════════════════
  say('4. Approval (wallet signature)');

  proof = await walletProof(owner);
  const approval = await parse(await post(`${BASE}/mcp/oauth/approve`, {
    wallet: owner.address,
    nonce: proof['X-Wallet-Nonce'],
    signature: proof['X-Wallet-Signature'],
    code,
    state: 'st123',
    redirectUri: REDIRECT,
  }));
  check('approval accepted', Boolean(approval.redirect), approval.error ?? '');

  const finalCode = approval.redirect ? new URL(approval.redirect).searchParams.get('code') : null;
  check('redirect returns the code', Boolean(finalCode));
  check('state is returned for the client to correlate',
    approval.redirect ? new URL(approval.redirect).searchParams.get('state') === 'st123' : false);

  // ═══ 5. Token exchange ══════════════════════════════════════════════════
  say('5. Token exchange');

  const tokenRes = await fetch(`${BASE}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: finalCode,
      redirect_uri: REDIRECT,
      client_id: reg.client_id,
      code_verifier: verifier,
    }),
  });
  const tokens = await parse(tokenRes);
  check('access token issued', Boolean(tokens.access_token),
    tokens.access_token ? String(tokens.access_token).slice(0, 12) + '…' : JSON.stringify(tokens).slice(0, 70));
  check('token type is Bearer', tokens.token_type === 'Bearer', tokens.token_type);
  check('refresh token issued', Boolean(tokens.refresh_token));

  // A wrong PKCE verifier must not work — that is the whole point of PKCE.
  const wrongPkce = await fetch(`${BASE}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code', code: finalCode, redirect_uri: REDIRECT,
      client_id: reg.client_id, code_verifier: 'the-wrong-verifier',
    }),
  });
  check('wrong PKCE verifier refused', wrongPkce.status >= 400, `status ${wrongPkce.status}`);
  check('a code is single-use', (await fetch(`${BASE}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code', code: finalCode, redirect_uri: REDIRECT,
      client_id: reg.client_id, code_verifier: verifier,
    }),
  })).status >= 400, 'replay rejected');

  // ═══ 6. Use the token against the MCP server ════════════════════════════
  say('6. Calling the MCP server');

  const init = {
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'claude-connector-test', version: '1.0' },
    },
  };
  const authed = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${tokens.access_token}`,
  };

  const mcpRes = await fetch(`${BASE}/mcp`, { method: 'POST', headers: authed, body: JSON.stringify(init) });
  const mcpText = await mcpRes.text();
  const serverInfo = mcpText.match(/"serverInfo":\{"name":"([^"]+)","version":"([^"]+)"/);
  check('initialize accepted with the token', mcpRes.status === 200,
    serverInfo ? `${serverInfo[1]} v${serverInfo[2]}` : '');
  if (mcpRes.status !== 200) {
    // The full JSON-RPC error distinguishes "the body was unreadable" from
    // "the body was readable but not a valid message" — two different bugs.
    console.log(`     raw: ${mcpText}`);
  }

  const sid = mcpRes.headers.get('mcp-session-id');
  const toolsRes = await fetch(`${BASE}/mcp`, {
    method: 'POST',
    headers: { ...authed, ...(sid ? { 'mcp-session-id': sid } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
  });
  const toolsText = await toolsRes.text();
  const names = [...toolsText.matchAll(/"name":"([a-z_]+)"/g)].map((m) => m[1]);
  check('tools listed', names.length === 9, `${names.length} tools`);

  // ═══ 7. Refresh, and rejection ══════════════════════════════════════════
  say('7. Refresh and rejection');

  const refreshRes = await fetch(`${BASE}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: reg.client_id,
    }),
  });
  const refreshed = await parse(refreshRes);
  check('refresh token works', Boolean(refreshed.access_token), `status ${refreshRes.status}`);

  const bogus = await fetch(`${BASE}/mcp`, {
    method: 'POST',
    headers: { ...authed, Authorization: 'Bearer definitely-not-a-token' },
    body: JSON.stringify(init),
  });
  check('unknown token refused', bogus.status === 401, `status ${bogus.status}`);

  console.log(
    failures === 0 ? '\nAll OAuth handshake checks passed.\n' : `\n${failures} check(s) FAILED.\n`
  );
  if (failures) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`\nFAILED: ${e.stack || e.message}`);
  process.exitCode = 1;
});
