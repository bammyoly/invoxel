import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatEther, formatUnits } from 'viem';
import { TUSD8_DECIMALS } from '../../contracts';
import { useBurner } from '../../hooks/useBurner';
import { downloadAuditPdf } from '../../lib/auditPdf';
import { addressUrl, short, timeAgo, txUrl, usd } from '../../lib/format';
import {
  Alert, CopyButton, Field, Panel, SegmentedTabs, Spinner, Stat, StatusBadge,
} from '../ui';

/**
 * Application panels.
 *
 * The dashboard's tab content, factored out so each one can live at its own
 * route in the sidebar. Each panel owns its own data where it makes sense;
 * the ones that need a wallet-wide view (export, the invoice table) take it
 * as props so they can share one fetch with the page that mounts them.
 */

// ── Small pieces ─────────────────────────────────────────────────────────────

export function RailBar({ rails }) {
  const total = (rails?.DIRECT ?? 0) + (rails?.PERMIT ?? 0) + (rails?.AUTHORIZATION ?? 0);
  if (!total) return null;

  const parts = [
    { key: 'AUTHORIZATION', label: 'Gasless', cls: 'bg-accent' },
    { key: 'PERMIT', label: 'Permit', cls: 'bg-accent' },
    { key: 'DIRECT', label: 'Direct', cls: 'bg-line-strong' },
  ];

  return (
    <Panel>
      <div className="mb-3 flex items-center justify-between">
        <p className="label">Settlement mix</p>
        <p className="text-[10px] text-quiet">{rails.gaslessSharePct ?? 0}% gasless</p>
      </div>

      <div className="flex h-2 w-full overflow-hidden">
        {parts.map((p) => (
          <div
            key={p.key}
            className={p.cls}
            style={{ width: `${((rails[p.key] ?? 0) / total) * 100}%` }}
            title={`${p.label}: ${rails[p.key] ?? 0}`}
          />
        ))}
      </div>

      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1">
        {parts.map((p) => (
          <div key={p.key} className="flex items-center gap-2">
            <span className={`h-2 w-2 ${p.cls}`} />
            <span className="text-[10px] text-quiet">{p.label}</span>
            <span className="text-[11px] text-ink">{rails[p.key] ?? 0}</span>
          </div>
        ))}
      </div>
    </Panel>
  );
}

// ── Transactions ─────────────────────────────────────────────────────────────

export function TxTable({ invoices, wallet, wallets, emptyHint }) {
  // Both the main wallet and its burner count as "mine". Callers that pass a
  // single `wallet` get the old behavior unchanged.
  const myAddresses = useMemo(
    () => [...new Set((wallets ?? (wallet ? [wallet] : [])).map((a) => a?.toLowerCase()).filter(Boolean))],
    [wallet, wallets]
  );

  if (!invoices?.length) {
    return (
      <Panel>
        <p className="text-[12px] text-quiet">{emptyHint}</p>
      </Panel>
    );
  }

  return (
    <div className="panel overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-left">
          <thead>
            <tr className="border-b border-line">
              {['Description', 'Counterparty', 'Role', 'Status', 'Total', 'Settled', 'When', 'Tx'].map(
                (h, i) => (
                  <th key={h} className={`th ${i >= 4 && i <= 5 ? 'text-right' : ''}`}>
                    {h}
                  </th>
                )
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {invoices.map((inv) => {
              const isCreator = myAddresses.includes(inv.creator?.toLowerCase());
              const isRecipient = myAddresses.includes(inv.recipient?.toLowerCase());

              // An invoice issued by the burner and sent to the main wallet (or
              // vice versa) is a transfer *within* the account — it gets its own
              // badge rather than being counted as a normal issue or receive.
              const internal = isCreator && isRecipient;
              const role = internal
                ? 'Both'
                : isCreator
                  ? 'Issued'
                  : isRecipient
                    ? 'Received'
                    : '—';

              // In the explorer view the connected wallet is not a party at all;
              // neutral role, issuer shown as the counterparty.
              const counterparty = internal
                ? null
                : isCreator
                  ? inv.recipient
                  : inv.creator;

              return (
                <tr key={inv.id} className="row-hover">
                  <td className="px-4 py-3">
                    <Link to={`/app/pay/${inv.id}`} className="text-[11px] text-ink hover:text-accent">
                      {inv.title || 'Untitled'}
                    </Link>
                    <p className="mt-0.5 text-[10px] text-quiet">
                      {inv.kind === 'MULTI' ? `${inv.itemCount} lines` : 'Single'}
                    </p>
                  </td>
                  <td className="px-4 py-3">
                    {internal ? (
                      <span className="text-[11px] text-quiet">Internal</span>
                    ) : (
                      <a
                        href={addressUrl(counterparty)}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[11px] text-accent hover:text-accent"
                      >
                        {short(counterparty, 5)}
                      </a>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`border px-1.5 py-0.5 text-[9px] uppercase tracking-wider ${
                        role === 'Issued' || role === 'Both'
                          ? 'border-accent/30 text-accent'
                          : role === 'Received'
                            ? 'border-line-strong text-ink-soft'
                            : 'border-line text-quiet'
                      }`}
                    >
                      {role}
                    </span>
                  </td>
                  <td className="px-4 py-3"><StatusBadge status={inv.status} /></td>
                  <td className="px-4 py-3 text-right text-[11px] tabular-nums text-ink">
                    {usd(inv.totalAmount)}
                  </td>
                  <td className="px-4 py-3 text-right text-[11px] tabular-nums text-ink-soft">
                    {usd(inv.paidAmount)}
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap text-[10px] text-quiet">
                    {timeAgo(inv.createdAt)}
                  </td>
                  <td className="px-4 py-3">
                    <a
                      href={txUrl(inv.paidTxHash || inv.createdTxHash)}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[10px] text-quiet hover:text-accent"
                    >
                      ↗
                    </a>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── Export ───────────────────────────────────────────────────────────────────

export function ExportTab({ dashboard, invoices, wallet }) {
  const [perspective, setPerspective] = useState('both');
  const [includeMemo, setIncludeMemo] = useState(false);
  const [sections, setSections] = useState({
    summary: true, ledger: true, rails: true, appendix: true,
  });
  const [range, setRange] = useState('all');
  const [status, setStatus] = useState('');

  const filtered = useMemo(() => {
    if (range === 'all') return invoices;
    const days = range === '1w' ? 7 : range === '1m' ? 30 : 90;
    const cutoff = Math.floor(Date.now() / 1000) - days * 86400;
    return invoices.filter((i) => i.createdAt >= cutoff);
  }, [invoices, range]);

  function onExport() {
    try {
      const name = downloadAuditPdf({
        dashboard,
        invoices: filtered,
        wallet,
        perspective,
        options: { ...sections, includeMemo, range },
      });
      setStatus(`Downloaded ${name}`);
    } catch (e) {
      setStatus(`Export failed: ${e.message}`);
    }
  }

  return (
    <div className="space-y-4">
      <Panel>
        <p className="eyebrow mb-2">Export</p>
        <h2 className="mb-2 text-lg text-ink">Account statement</h2>
        <p className="mb-5 max-w-2xl text-[11px] leading-relaxed text-quiet">
          A PDF you can hand to an accountant or a client. It carries the
          contract addresses and transaction hashes so any line can be checked
          against the explorer independently.
        </p>

        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
          <div>
            <p className="label mb-2">Perspective</p>
            <div className="space-y-1.5">
              {[
                { v: 'merchant', label: 'Merchant', hint: 'What you billed and collected' },
                { v: 'payer', label: 'Payer', hint: 'What you owe and paid' },
                { v: 'both', label: 'Both', hint: 'Full ledger for reconciliation' },
              ].map((o) => (
                <label
                  key={o.v}
                  className={`flex cursor-pointer items-start gap-3 border px-3 py-2 ${
                    perspective === o.v ? 'border-accent/30 bg-accent-soft' : 'border-line'
                  }`}
                >
                  <input
                    type="radio"
                    name="perspective"
                    checked={perspective === o.v}
                    onChange={() => setPerspective(o.v)}
                    className="mt-0.5 accent-accent"
                  />
                  <span>
                    <span className="block text-[11px] text-ink">{o.label}</span>
                    <span className="block text-[10px] text-quiet">{o.hint}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>

          <div className="space-y-5">
            <div>
              <p className="label mb-2">Period</p>
              <SegmentedTabs
                value={range}
                onChange={setRange}
                options={[
                  { value: 'all', label: 'All' },
                  { value: '1w', label: '1w' },
                  { value: '1m', label: '1m' },
                  { value: '3m', label: '3m' },
                ]}
              />
            </div>

            <div>
              <p className="label mb-2">Include</p>
              <div className="space-y-1.5">
                {[
                  ['summary', 'Summary totals'],
                  ['ledger', 'Invoice ledger'],
                  ['rails', 'Settlement mix'],
                  ['appendix', 'Transaction appendix'],
                ].map(([k, label]) => (
                  <label key={k} className="flex cursor-pointer items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={sections[k]}
                      onChange={(e) => setSections({ ...sections, [k]: e.target.checked })}
                      className="h-3.5 w-3.5 accent-accent"
                    />
                    <span className="text-[11px] text-ink-soft">{label}</span>
                  </label>
                ))}
                <label className="flex cursor-pointer items-center gap-2.5 pt-1">
                  <input
                    type="checkbox"
                    checked={includeMemo}
                    onChange={(e) => setIncludeMemo(e.target.checked)}
                    className="h-3.5 w-3.5 accent-accent"
                  />
                  <span className="text-[11px] text-ink-soft">Include memos</span>
                </label>
              </div>
            </div>
          </div>
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-line pt-5">
          <button type="button" onClick={onExport} className="btn-primary" disabled={!filtered.length}>
            Download PDF
          </button>
          <p className="text-[10px] text-quiet">
            {filtered.length} invoice{filtered.length === 1 ? '' : 's'} in scope
          </p>
          {status && <p className="text-[10px] text-ok">{status}</p>}
        </div>
      </Panel>
    </div>
  );
}


