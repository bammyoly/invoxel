import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

/**
 * Burner key material, encrypted in the browser.
 *
 * The plaintext private key exists in exactly one place — this tab — for the
 * duration of one operation. It is never sent to the server unencrypted except
 * over the single create/enable call where the server must produce its own
 * signing copy, and the server discards it immediately after encrypting it.
 *
 * Scheme: PBKDF2-SHA256 (600k iterations) → AES-256-GCM.
 *
 * The iteration count is deliberately high for a testnet app. It is the only
 * thing standing between an attacker with the database and the key, and a
 * modern GPU cracks PBKDF2 orders of magnitude faster than it did when lower
 * counts were common.
 */

const ITERATIONS = 600_000;
const SALT_LEN = 16;
const IV_LEN = 12;
const PREFIX = 'v1';

/** TextEncoder is stable, but keeping it here avoids repeating the dance. */
const enc = new TextEncoder();
const dec = new TextDecoder();

function toBytes(password) {
  return enc.encode(String(password));
}

/** Derive a 256-bit AES key from a password and a per-blob salt. */
async function deriveKey(password, salt) {
  const material = await crypto.subtle.importKey(
    'raw', toBytes(password), 'PBKDF2', false, ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS },
    material,
    { name: 'AES-GCM', length: 256 },
    // extractable: false — the key cannot be read back out of the WebCrypto
    // handle even by code in this page.
    false,
    ['encrypt', 'decrypt']
  );
}

function b64(buf) {
  return btoa(String.fromCharCode(...new Uint8Array(buf)));
}

function unb64(str) {
  return Uint8Array.from(atob(str), (c) => c.charCodeAt(0));
}

/**
 * Blob: v1.<base64 salt><base64 iv><base64 ciphertext>
 * GCM appends its own auth tag to the ciphertext, so it needs no separate slot.
 */
export async function encryptWithPassword(plaintext, password) {
  if (!password) throw new Error('A password is required');

  const salt = crypto.getRandomValues(new Uint8Array(SALT_LEN));
  const iv = crypto.getRandomValues(new Uint8Array(IV_LEN));
  const key = await deriveKey(password, salt);

  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    enc.encode(String(plaintext))
  );

  return [PREFIX, b64(salt), b64(iv), b64(ciphertext)].join('.');
}

export async function decryptWithPassword(blob, password) {
  const [version, saltPart, ivPart, body] = String(blob).split('.');
  if (version !== PREFIX || !body) throw new Error('Unrecognised key format');

  const salt = unb64(saltPart);
  const iv = unb64(ivPart);
  const ciphertext = unb64(body);
  const key = await deriveKey(password, salt);

  let plain;
  try {
    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
  } catch {
    // GCM auth fails identically for a wrong password and a tampered blob.
    // One message for both: the user cannot act on the difference, and
    // distinguishing them would help an attacker.
    throw new Error('Wrong password, or this backup has been modified');
  }
  return dec.decode(plain);
}

/** Generate a fresh burner and its password-encrypted backup in one step. */
export async function createBurner(password) {
  const privateKey = generatePrivateKey();
  const account = privateKeyToAccount(privateKey);
  const encryptedKeyUser = await encryptWithPassword(privateKey, password);
  return { privateKey, burnerAddress: account.address, encryptedKeyUser };
}

export function deriveAddressFromKey(rawPrivateKey) {
  return privateKeyToAccount(
    rawPrivateKey.startsWith('0x') ? rawPrivateKey : `0x${rawPrivateKey}`
  ).address;
}

/** Validate a pasted key before the server ever sees it. */
export function isValidPrivateKey(value) {
  return /^0x[0-9a-fA-F]{64}$/.test(String(value ?? '').trim());
}

/** Password strength gate — enforced client-side where the password lives. */
export function passwordProblem(password) {
  const p = String(password ?? '');
  if (p.length < 8) return 'Use at least 8 characters';
  if (p.length > 200) return 'Too long';
  return null;
}
