import { formatUnits, parseUnits } from 'viem';

export const DECIMALS = 6;

/**
 * tUSD8 amounts are integers of micro-dollars. They travel through this
 * codebase as decimal strings of the raw integer ("1500000"), get converted
 * to BigInt for arithmetic, and are only formatted for display at the API
 * boundary. Floats never touch an amount.
 */

/** "1.50" → 1500000n */
export function parseAmount(human) {
  if (human === null || human === undefined || human === '') {
    throw new Error('amount is required');
  }
  const s = String(human).trim();
  if (!/^\d+(\.\d{1,6})?$/.test(s)) {
    throw new Error(
      `invalid amount "${s}" — expected a positive decimal with at most ${DECIMALS} places`
    );
  }
  const units = parseUnits(s, DECIMALS);
  if (units <= 0n) throw new Error('amount must be greater than zero');
  return units;
}

/** 1500000n → "1.50" */
export function formatAmount(units) {
  return formatUnits(BigInt(units), DECIMALS);
}

/** Whole-unit value, floored — only for comparing against integer caps. */
export function toWholeUnits(units) {
  return Number(BigInt(units) / 10n ** BigInt(DECIMALS));
}

/** Round *up* to whole units when charging a cap, so sub-unit spend can't slip past. */
export function toWholeUnitsCeil(units) {
  const d = 10n ** BigInt(DECIMALS);
  const v = BigInt(units);
  return Number(v / d + (v % d === 0n ? 0n : 1n));
}

/** BigInt isn't JSON-serialisable — normalise before responding. */
export function jsonSafe(value) {
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, jsonSafe(v)]));
  }
  return value;
}
