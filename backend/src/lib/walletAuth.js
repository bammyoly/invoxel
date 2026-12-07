import { randomBytes } from 'node:crypto';
import { getAddress, verifyMessage } from 'viem';
import { prisma } from '../db/client.js';
import { badRequest, forbidden, unauthorized } from './errors.js';

/**
 * Proof of wallet ownership for the dashboard.
 *
 * The dashboard can read and write burner signing material, so knowing an
 * address must not be enough to operate on it. The caller signs a one-shot
 * challenge instead — a signature proves they hold the key without ever
 * revealing it, and the one-shot nonce stops the proof being replayed forever.
 *
 * Nonces are single-use and expire after five minutes. A proof is bound to the
 * exact address that will be acted on, so a signature cannot be redirected at
 * someone else's wallet even if intercepted.
 */

const TTL_MS = 5 * 60 * 1000;

const ADDR = /^0x[a-fA-F0-9]{40}$/;

/**
 * Canonical form of an address for signing.
 *
 * The checksummed and lowercase spellings denote the same account, but they
 * produce different message bytes. If the challenge embeds whichever spelling
 * happened to arrive and the request arrives spelled the other way, the
 * signature fails to verify — a bug that looks like a bad signature and will
 * hit every client that normalises addresses differently.
 *
 * So the address is always normalised before it goes into a message.
 */
const canonical = (w) => getAddress(String(w));

function challengeText(wallet, nonce) {
  return [
    'INVOXEL wants to prove you control this wallet.',
    '',
    `Wallet: ${canonical(wallet)}`,
    `Nonce:  ${nonce}`,
    '',
    'This signature is free — it sends no transaction and costs no gas.',
    'Signing does not authorise any payment.',
  ].join('\n');
}

/** Issue a challenge to be signed client-side. */
export async function createChallenge(walletInput) {
  const wallet = String(walletInput ?? '').trim();
  if (!ADDR.test(wallet)) throw badRequest('Expected a 0x wallet address');

  const normalised = canonical(wallet).toLowerCase();
  const nonce = randomBytes(16).toString('hex');
  const expiresAt = BigInt(Date.now() + TTL_MS);

  await prisma.authNonce.create({
    data: { nonce, wallet: normalised, expiresAt },
  });

  // Opportunistic tidy-up. Cheap, and without it this table grows by one row
  // per page load forever.
  await prisma.authNonce.deleteMany({
    where: { expiresAt: { lt: BigInt(Date.now() - TTL_MS) } },
  });

  return {
    nonce,
    expiresAt: Number(expiresAt),
    message: challengeText(wallet, nonce),
  };
}

/**
 * Verify an X-Wallet-* pair and consume the nonce.
 *
 * Returns the normalised address the caller proved they control — routes must
 * act on *that*, never on a wallet supplied in the request body, or the proof
 * protects nothing.
 */
export async function verifyProof({ wallet, nonce, signature }) {
  if (!wallet || !nonce || !signature) {
    throw unauthorized('Missing X-Wallet-Signature, X-Wallet-Nonce or wallet');
  }
  if (!ADDR.test(wallet)) throw badRequest('Expected a 0x wallet address');

  const normalised = canonical(wallet).toLowerCase();

  const row = await prisma.authNonce.findUnique({ where: { nonce } });
  if (!row) throw unauthorized('Unknown or already-used challenge');
  if (row.wallet !== normalised) {
    // Same error as a bad signature: do not tell a caller they found someone
    // else's valid nonce.
    throw unauthorized('Wallet does not match this challenge');
  }
  if (row.usedAt) throw unauthorized('Challenge has already been used');
  if (BigInt(Date.now()) > row.expiresAt) throw unauthorized('Challenge has expired');

  let recovered;
  try {
    recovered = await verifyMessage({
      address: canonical(wallet),
      message: challengeText(wallet, nonce),
      signature,
    });
  } catch {
    throw unauthorized('Invalid signature');
  }
  if (!recovered) throw unauthorized('Invalid signature');

  // Burn it before returning, so a second request with the same proof fails.
  await prisma.authNonce.update({ where: { nonce }, data: { usedAt: BigInt(Date.now()) } });

  return normalised;
}

/** Express middleware. Sets req.proofWallet to the verified address. */
export function requireWalletProof() {
  return async (req, res, next) => {
    try {
      const wallet = req.query.wallet || req.body?.wallet;
      const signature = req.header('X-Wallet-Signature');
      const nonce = req.header('X-Wallet-Nonce');

      const proved = await verifyProof({ wallet, nonce, signature });

      // The proof is the identity. If the route also names a wallet in its
      // body, it must be the same one — otherwise the proof is decorative.
      const claimed = req.body?.wallet ? String(req.body.wallet).toLowerCase() : proved;
      if (claimed !== proved) {
        throw forbidden('Signed wallet does not match the request', 'WALLET_MISMATCH');
      }

      req.proofWallet = proved;
      next();
    } catch (e) {
      next(e);
    }
  };
}
