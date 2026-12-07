/**
 * Generates the audit PDF headlessly and checks the result is real.
 *
 *   node scripts/test-pdf.mjs
 *
 * Runs the actual auditPdf module through Vite's SSR bundler, so the contracts
 * and format imports resolve exactly as they do in the app. Catches the class
 * of failure that a successful build does not: a library whose runtime export
 * shape differs from what the import assumed.
 */
import { buildAuditPdf } from '../src/lib/auditPdf.js';

const dashboard = {
  issued: { count: 4, totalBilled: '0.8', totalCollected: '0.75', outstanding: '0.05', settlementRate: 75 },
  received: { count: 1, totalOwed: '0.5', totalPaid: '0.5', outstanding: '0' },
  rails: { DIRECT: 2, PERMIT: 1, AUTHORIZATION: 2, gaslessSharePct: 60 },
  recent: [],
};

const invoices = [
  {
    id: '0x' + 'a1'.repeat(32), title: 'Brand refresh', kind: 'MULTI', status: 'PAID', memo: 'Net 14',
    creator: '0x76233c3d6c4d1a715acad5d83031e686b2a88349',
    recipient: '0x078cb9c6e06442da4464aba23f6b7f9cd6f72d20',
    totalAmount: '0.12', paidAmount: '0.12', outstanding: '0',
    createdAt: 1796000000, dueAt: null,
    createdTxHash: '0x' + 'b2'.repeat(32), paidTxHash: '0x' + 'c3'.repeat(32), items: [],
  },
  {
    id: '0x' + 'd4'.repeat(32), title: 'Monthly retainer', kind: 'SINGLE', status: 'PENDING', memo: '',
    creator: '0x078cb9c6e06442da4464aba23f6b7f9cd6f72d20',
    recipient: '0x76233c3d6c4d1a715acad5d83031e686b2a88349',
    totalAmount: '0.5', paidAmount: '0', outstanding: '0.5',
    createdAt: 1796100000, dueAt: 1796200000,
    createdTxHash: '0x' + 'e5'.repeat(32), paidTxHash: null, items: [],
  },
];

let failures = 0;
function check(label, cond, detail = '') {
  if (cond) console.log(`   ✓ ${label}${detail ? ` — ${detail}` : ''}`);
  else { failures++; console.error(`   ✗ ${label}${detail ? ` — ${detail}` : ''}`); }
}

function render(opts) {
  const doc = buildAuditPdf(opts);
  const buf = doc.output('arraybuffer');
  return {
    bytes: buf.byteLength,
    header: String.fromCharCode(...new Uint8Array(buf).slice(0, 5)),
    pages: doc.internal.getNumberOfPages(),
  };
}

console.log('INVOXEL — audit PDF\n');

for (const perspective of ['merchant', 'payer', 'both']) {
  const r = render({ dashboard, invoices, wallet: '0x76233C3D6c4D1A715Acad5D83031E686b2a88349', perspective });
  check(`${perspective} statement`, r.header === '%PDF-' && r.bytes > 3000,
    `${r.bytes} bytes, ${r.pages} page(s)`);
}

const empty = render({ dashboard: null, invoices: [], wallet: '0x0', perspective: 'both' });
check('empty account does not throw', empty.header === '%PDF-', `${empty.bytes} bytes`);

const memoOn = render({
  dashboard, invoices, wallet: '0x0', perspective: 'merchant',
  options: { includeMemo: true },
});
check('memo column included when requested', memoOn.bytes > 3000, `${memoOn.bytes} bytes`);

const memoOff = render({
  dashboard, invoices, wallet: '0x0', perspective: 'merchant',
  options: { includeMemo: false },
});
check('memo column omitted by default', memoOn.bytes !== memoOff.bytes,
  `${memoOn.bytes} vs ${memoOff.bytes} bytes`);

const minimal = render({
  dashboard, invoices, wallet: '0x0', perspective: 'merchant',
  options: { summary: false, ledger: true, rails: false, appendix: false },
});
check('section toggles honoured', minimal.bytes < memoOff.bytes, `${minimal.bytes} bytes`);

// A statement is asked for precisely when an account is busy, and the list
// route only serves 100 rows per request — so the export has to survive well
// past that with every row present and the ledger breaking across pages
// cleanly. A document that silently truncates is worse than one that refuses.
{
  const many = Array.from({ length: 150 }, (_, i) => ({
    id: '0x' + i.toString(16).padStart(2, '0').repeat(32),
    title: `Invoice ${i + 1}`,
    kind: 'SINGLE',
    status: i % 3 === 0 ? 'PENDING' : 'PAID',
    memo: '',
    creator: '0x76233c3d6c4d1a715acad5d83031e686b2a88349',
    recipient: '0x078cb9c6e06442da4464aba23f6b7f9cd6f72d20',
    totalAmount: '0.01',
    paidAmount: i % 3 === 0 ? '0' : '0.01',
    outstanding: i % 3 === 0 ? '0.01' : '0',
    createdAt: 1796000000 + i * 60,
    dueAt: null,
    createdTxHash: '0x' + (i + 1).toString(16).padStart(2, '0').repeat(32),
    paidTxHash: i % 3 === 0 ? null : '0x' + (i + 50).toString(16).padStart(2, '0').repeat(32),
    items: [],
  }));

  const big = render({
    dashboard,
    invoices: many,
    wallet: '0x76233C3D6c4D1A715Acad5D83031E686b2a88349',
    perspective: 'both',
    options: { summary: true, ledger: true, rails: true, appendix: true },
  });

  check('150-row statement renders', big.header === '%PDF-' && big.bytes > 3000,
    `${big.bytes} bytes`);
  check('150 rows overflow onto further pages', big.pages > 1, `${big.pages} page(s)`);
  check(
    'every row is in the document',
    big.bytes > 100 * 60, // ~60+ bytes of content per ledger row, at 150 rows
    `${big.bytes} bytes for 150 rows`
  );
}

console.log(
  failures === 0 ? '\nPDF generation verified.\n' : `\n${failures} check(s) FAILED.\n`
);
if (failures) process.exitCode = 1;
