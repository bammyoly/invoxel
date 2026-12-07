import { ApiError, BASE } from './api';

/**
 * Signed proof of wallet ownership for the dashboard.
 *
 * Sensitive endpoints (burner key export, automation toggles, API key minting)
 * refuse to act on an address without proof that the caller holds its key. The
 * proof is a signature over a one-shot server challenge — free, off-chain, and
 * it authorises no payment.
 */

async function post(path, body) {
  const res = await fetch(`${BASE}/api${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, json.error || `Request failed (${res.status})`, json.code);
  return json;
}

/**
 * Obtain a signature from the connected wallet.
 *
 * `getSignerMessage` is injected rather than imported so this module does not
 * depend on a wagmi hook — it works from anywhere with a wallet client.
 */
export async function proveOwnership(wallet, signMessageAsync) {
  if (!wallet) throw new ApiError(401, 'Connect a wallet first', 'NO_WALLET');

  const challenge = await post('/auth/challenge', { wallet });

  let signature;
  try {
    signature = await signMessageAsync({ message: challenge.message });
  } catch (e) {
    if (/denied|rejected/i.test(e?.message ?? '')) {
      throw new ApiError(403, 'You declined the signature request', 'SIGN_REJECTED');
    }
    throw e;
  }

  return {
    headers: {
      'X-Wallet-Nonce': challenge.nonce,
      'X-Wallet-Signature': signature,
    },
    wallet,
  };
}

/** Proof headers for a request that names its wallet in the body or query. */
export async function proofHeaders(wallet, signMessageAsync) {
  const { headers } = await proveOwnership(wallet, signMessageAsync);
  return headers;
}
