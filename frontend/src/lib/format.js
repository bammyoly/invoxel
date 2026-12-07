import { formatUnits, parseUnits } from 'viem';
import { EXPLORER_URL, TUSD8_DECIMALS } from '../contracts';

export const short = (addr, n = 4) =>
  addr ? `${addr.slice(0, 2 + n)}…${addr.slice(-n)}` : '';

export const shortHash = (h) => (h ? `${h.slice(0, 10)}…${h.slice(-6)}` : '');

export const txUrl = (h) => `${EXPLORER_URL}/tx/${h}`;
export const addressUrl = (a) => `${EXPLORER_URL}/address/${a}`;

/** Display amount with thousands separators and exactly 2 decimals. */
export function usd(amount) {
  const n = Number(amount ?? 0);
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export const toUnits = (human) => parseUnits(String(human), TUSD8_DECIMALS);
export const fromUnits = (units) => formatUnits(BigInt(units), TUSD8_DECIMALS);

export function timeAgo(unixSeconds) {
  if (!unixSeconds) return '—';
  const secs = Math.floor(Date.now() / 1000) - Number(unixSeconds);
  if (secs < 60) return 'just now';
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(Number(unixSeconds) * 1000).toLocaleDateString();
}

export function dueLabel(dueAt) {
  if (!dueAt) return 'No deadline';
  const secs = Number(dueAt) - Math.floor(Date.now() / 1000);
  if (secs < 0) return `Overdue by ${timeAgo(dueAt).replace(' ago', '')}`;
  const days = Math.floor(secs / 86400);
  if (days >= 1) return `Due in ${days}d`;
  const hrs = Math.floor(secs / 3600);
  if (hrs >= 1) return `Due in ${hrs}h`;
  return `Due in ${Math.max(1, Math.floor(secs / 60))}m`;
}

export const STATUS_STYLE = {
  PENDING: 'text-amber-400 border-amber-400/30 bg-amber-400/10',
  PAID: 'text-emerald-400 border-emerald-400/30 bg-emerald-400/10',
  CANCELLED: 'text-rose-400 border-rose-400/30 bg-rose-400/10',
  EXPIRED: 'text-zinc-400 border-zinc-500/30 bg-zinc-500/10',
};

export const RAIL_LABEL = {
  DIRECT: 'Direct',
  PERMIT: 'Permit',
  AUTHORIZATION: 'Gasless',
};

export const isAddress = (v) => /^0x[a-fA-F0-9]{40}$/.test(v ?? '');
export const isInvoiceId = (v) => /^0x[a-fA-F0-9]{64}$/.test(v ?? '');
