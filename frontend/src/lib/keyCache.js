/**
 * Local cache of API key plaintexts.
 *
 * A key is displayed exactly once — only its SHA-256 hash is stored server-side,
 * which is the right security decision but leaves a gap: anything that later
 * needs the key (connecting Claude, wiring a script) forces the user to go find
 * where they pasted it months ago.
 *
 * The cache closes that gap by keeping the plaintext at the one moment it
 * exists — when the key is created — scoped to the wallet that owns it. It
 * lives in localStorage, on the user's own device, alongside the wallet session
 * itself.
 *
 * The tradeoff is real and worth stating: this puts a usable bearer token on
 * disk. It is the same token the user would otherwise paste into a config file
 * anyway, and it never leaves the browser — but if you would rather it did not
 * persist at all, `clearKeys()` empties it and the UI falls back to asking for
 * the key.
 */

const PREFIX = 'invoxel_api_keys_';

const storeKey = (wallet) => `${PREFIX}${String(wallet).toLowerCase()}`;

function read(wallet) {
  try {
    return JSON.parse(window.localStorage.getItem(storeKey(wallet)) ?? '[]');
  } catch {
    return [];
  }
}

function write(wallet, records) {
  try {
    window.localStorage.setItem(storeKey(wallet), JSON.stringify(records));
  } catch {
    // Private browsing or a full quota. The app still works; the user just
    // has to paste keys by hand.
  }
}

/** Record a key at creation time — the only moment the plaintext exists. */
export function cacheKey(wallet, { id, label, key, maxAmountUsd, dailyLimitUsd }) {
  if (!wallet || !key) return;
  const records = read(wallet).filter((r) => r.id !== id);

  records.unshift({
    id,
    label: label ?? 'Untitled',
    key,
    maxAmountUsd: maxAmountUsd ?? null,
    dailyLimitUsd: dailyLimitUsd ?? null,
    createdAt: Date.now(),
  });

  // Bounded — a long-lived account should not accumulate a list nobody reads.
  write(wallet, records.slice(0, 25));
}

/** Every key we still hold plaintext for, newest first. */
export function cachedKeys(wallet) {
  return read(wallet);
}

/** The most recently created key, which is what a "connect Claude" flow wants. */
export function latestKey(wallet) {
  return read(wallet)[0] ?? null;
}

export function forgetKey(wallet, id) {
  write(wallet, read(wallet).filter((r) => r.id !== id));
}

export function clearKeys(wallet) {
  try {
    window.localStorage.removeItem(storeKey(wallet));
  } catch {
    /* nothing to do */
  }
}
