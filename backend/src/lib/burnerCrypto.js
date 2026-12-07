import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';

/**
 * AES-256-GCM for burner signing keys at rest.
 *
 * Two blobs per burner, and the distinction is the whole security model:
 *
 *   encryptedKeyUser    produced in the browser under the user's password.
 *                       Opaque to this server. This is the recovery copy.
 *   encryptedKeyServer  produced here under BURNER_WRAPPING_KEY. This is what
 *                       signs for unattended automation. Nulling it is the
 *                       kill switch — after that the server cannot sign at all,
 *                       while the user's copy survives.
 *
 * Blob layout:  "v1." + base64( iv(12) || authTag(16) || ciphertext )
 *
 * The version prefix means we can change the KDF or cipher later without
 * silently misreading every stored key as garbage.
 */

const VERSION = 'v1';
const IV_LEN = 12; // NIST-recommended for GCM
const TAG_LEN = 16;
const KEY_LEN = 32;

function wrappingKey() {
  const raw = config.BURNER_WRAPPING_KEY;
  if (!raw) return null;

  // Accept either base64 or raw hex, since both come up when generating one.
  const decoded = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');

  if (decoded.length !== KEY_LEN) {
    throw new Error(
      `BURNER_WRAPPING_KEY must decode to exactly ${KEY_LEN} bytes (got ${decoded.length}). ` +
        `Generate one with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
    );
  }
  return decoded;
}

export function burnerCryptoReady() {
  return wrappingKey() !== null;
}

/** Encrypt the raw private key for storage on the server. */
export function encryptForServer(plaintext) {
  const key = wrappingKey();
  if (!key) throw new Error('BURNER_WRAPPING_KEY is not configured');

  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);

  return `${VERSION}.${Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64')}`;
}

/** Decrypt a blob produced by encryptForServer. Throws on tamper or wrong key. */
export function decryptFromServer(blob) {
  const key = wrappingKey();
  if (!key) throw new Error('BURNER_WRAPPING_KEY is not configured');

  const [version, payload] = String(blob).split('.');
  if (version !== VERSION || !payload) {
    throw new Error('Unrecognised key blob format');
  }

  const buf = Buffer.from(payload, 'base64');
  if (buf.length < IV_LEN + TAG_LEN + 1) throw new Error('Key blob is truncated');

  const iv = buf.subarray(0, IV_LEN);
  const tag = buf.subarray(IV_LEN, IV_LEN + TAG_LEN);
  const ciphertext = buf.subarray(IV_LEN + TAG_LEN);

  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  // GCM auth check happens here — a tampered or wrong-key blob throws.
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

// ─────────────────────────────────────────────────────────────────────────────
// API keys
//
// Plaintext is returned exactly once at creation and never stored — only its
// SHA-256 hash. That means a leaked database gives an attacker nothing they can
// spend, and "rotate the key" is a real remedy rather than theatre.
// ─────────────────────────────────────────────────────────────────────────────

import { createHash, randomBytes as rb } from 'node:crypto';

export const KEY_PREFIX = 'ivx_live_';

/** `ivx_live_` is a deliberate marker — keys are greppable in logs and secret scanners. */
export function generateApiKey() {
  return KEY_PREFIX + rb(30).toString('hex');
}

export function hashApiKey(plaintext) {
  return createHash('sha256').update(String(plaintext)).digest('hex');
}

export function looksLikeApiKey(value) {
  return typeof value === 'string' && value.startsWith(KEY_PREFIX) && value.length > KEY_PREFIX.length + 20;
}

/** Constant-time compare, in case a caller ever compares hashes directly. */
export function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}
