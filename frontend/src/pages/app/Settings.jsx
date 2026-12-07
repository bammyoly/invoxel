import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAccount, useBalance, useSendTransaction, useSignMessage } from 'wagmi';
import { formatEther, formatUnits, parseEther, parseUnits } from 'viem';

import AppHeader from '../../components/app/AppHeader';
import { Alert, SegmentedTabs, Spinner, Stat } from '../../components/ui';
import { CHART_COLORS as C, ChartLegend, DonutChart } from '../../components/app/Charts';
import { ThemeToggle, useTheme } from '../../lib/theme';
import { useBurner } from '../../hooks/useBurner';
import { apiDashboard, apiInvoicesAll } from '../../lib/api';
import { downloadAuditPdf } from '../../lib/auditPdf';
import { TUSD8_DECIMALS, explorerAddress } from '../../contracts';
import { usd } from '../../lib/format';

/**
 * Settings.
 *
 * Reports and burner custody live here rather than in the sidebar. Exporting a
 * statement and managing a signing key are infrequent, consequential actions —
 * exactly the kind that belong behind a "settings" affordance rather than
 * sitting in the everyday navigation where they invite accidental clicks.
 */

export default function Settings() {
  const { address, isConnected } = useAccount();
  const { theme } = useTheme();

  return (
    <>
      <AppHeader
        title="Settings"
        subtitle="Account statements, burner wallet custody and preferences."
      />

      {!isConnected ? (
        <div className="panel px-8 py-16 text-center">
          <p className="text-[13px] text-quiet">Connect a wallet to manage its settings.</p>
        </div>
      ) : (
        <div className="space-y-5">
          <ReportSection wallet={address} />
          <BurnerPointer />
          <AppearanceSection current={theme} />
          <NetworkSection />
        </div>
      )}
    </>
  );
}

/* ── Reports ────────────────────────────────────────────────────────────────── */

function ReportSection({ wallet }) {
  const [source, setSource] = useState('main');
  const [perspective, setPerspective] = useState('both');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [preview, setPreview] = useState(null);

  const burner = useBurner(wallet);
  const burnerAddress = burner.burner?.burnerAddress?.toLowerCase() ?? null;

  // The burner's ledger is a subset of the same chain data — filtered by
  // address rather than fetched separately, so one statement format covers
  // both and the numbers cannot diverge between them.
  const loadPreview = useCallback(async () => {
    setError('');
    const scope = source === 'burner' && burnerAddress ? burnerAddress : wallet.toLowerCase();
    try {
      const [dash, list] = await Promise.all([
        apiDashboard(scope),
        // Everything in scope. Asking the list route for a large `limit` is
        // rejected (it caps at 100 per request), which used to fail the whole
        // preview and leave the Download button disabled on exactly the
        // accounts that most need a statement.
        apiInvoicesAll({ party: scope }),
      ]);
      setPreview({
        dashboard: dash,
        invoices: list.invoices ?? [],
        wallet: scope,
        source: source === 'burner' ? 'burner' : 'main',
      });
    } catch (e) {
      setError(e.message);
    }
  }, [wallet, source, burnerAddress]);

  useEffect(() => { loadPreview(); }, [loadPreview]);

  async function onExport() {
    if (!preview) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const name = downloadAuditPdf({
        dashboard: preview.dashboard,
        invoices: preview.invoices,
        wallet: preview.wallet,
        source: preview.source,
        perspective,
        options: { summary: true, ledger: true, rails: true, appendix: true },
      });
      setMessage(`Downloaded ${name}`);
    } catch (e) {
      setError(`Export failed: ${e.message}`);
    } finally {
      setBusy(false);
    }
  }

  // Null until the preview has actually loaded. Reporting 0 would claim the
  // scope is empty and make a failed load look like an empty account — with
  // the export button disabled and no obvious reason why.
  const count = preview ? preview.invoices.length : null;

  return (
    <section className="panel p-7">
      <header className="mb-6">
        <h2 className="text-[15px] font-semibold tracking-tight text-ink">Account statements</h2>
        <p className="mt-1.5 max-w-2xl text-[12.5px] leading-relaxed text-quiet">
          A PDF statement headed INVOXEL, suitable for an accountant or a client.
          Each row carries its transaction references so it can be checked
          independently against the explorer.
        </p>
      </header>

      <div className="grid gap-7 lg:grid-cols-[1fr_240px]">
        <div className="space-y-6">
          <div>
            <p className="label">Report covers</p>
            <SegmentedTabs
              value={source}
              onChange={setSource}
              options={[
                { value: 'main', label: 'Main wallet' },
                { value: 'burner', label: 'Burner wallet' },
              ]}
            />
            <p className="mt-2 text-[11px] text-quiet">
              {source === 'burner'
                ? burnerAddress
                  ? `Reporting on ${burnerAddress.slice(0, 10)}… — everything the automation key has issued or settled.`
                  : 'No burner wallet yet. Create one in Tools → Burner to report on it.'
                : `Reporting on ${wallet.slice(0, 10)}… — everything this wallet has touched.`}
            </p>
          </div>

          <div>
            <p className="label">Perspective</p>
            <div className="flex flex-wrap gap-2">
              {[
                ['merchant', 'Billing', 'What you billed and collected'],
                ['payer', 'Payments', 'What you owe and paid'],
                ['both', 'Reconciliation', 'The full ledger'],
              ].map(([value, label, hint]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setPerspective(value)}
                  className={`flex-1 rounded-xl border px-4 py-3 text-left transition-colors ${
                    perspective === value
                      ? 'border-accent bg-accent-soft'
                      : 'border-line bg-inset hover:border-line-strong'
                  }`}
                >
                  <span className="block text-[12px] font-medium text-ink">{label}</span>
                  <span className="mt-0.5 block text-[10.5px] leading-snug text-quiet">{hint}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={onExport}
              disabled={busy || !count}
              className="btn-primary"
            >
              {busy ? <><Spinner /> Building…</> : 'Download PDF'}
            </button>
            <span className="text-[11px] text-quiet">
              {count === null
                ? 'Loading statement scope…'
                : `${count} invoice${count === 1 ? '' : 's'} in scope`}
            </span>
            {message && <span className="text-[11px] text-ok">{message}</span>}
          </div>

          {error && <Alert kind="error">{error}</Alert>}
        </div>

        {/* Live preview of what is going into the document. */}
        <aside className="rounded-xl border border-line bg-inset p-5">
          <p className="label">Statement preview</p>
          <div className="mt-4 space-y-3">
            {[
              ['Invoices', String(count)],
              ['Issued', String(preview?.dashboard?.issued?.count ?? 0)],
              ['Received', String(preview?.dashboard?.received?.count ?? 0)],
              ['Settled', usd(preview?.dashboard?.issued?.totalCollected ?? '0')],
            ].map(([k, v]) => (
              <div key={k} className="flex items-baseline justify-between">
                <span className="text-[11px] text-quiet">{k}</span>
                <span className="text-[12px] tabular-nums text-ink">{v}</span>
              </div>
            ))}
          </div>
          <div className="mt-5 border-t border-line pt-4">
            <p className="text-[10px] leading-relaxed text-quiet">
              Heading reads INVOXEL · Account statement, with the wallet,
              perspective and generation time.
            </p>
          </div>
        </aside>
      </div>
    </section>
  );
}

/**
 * Burner custody lives on its own page — see /app/automation. Keeping two
 * copies of fund / sweep / freeze would mean two places to look when something
 * goes wrong, which is worse than a short hop.
 */
function BurnerPointer() {
  return (
    <section className="panel flex flex-wrap items-center justify-between gap-5 p-7">
      <div>
        <h2 className="text-[15px] font-semibold tracking-tight text-ink">Burner wallet</h2>
        <p className="mt-1.5 max-w-2xl text-[12.5px] leading-relaxed text-quiet">
          Creating, recovering, funding, sweeping and freezing the automation
          wallet all live on the Automation page, alongside the API keys that act
          through it.
        </p>
      </div>
      <Link to="/app/automation" className="btn-ghost">Open Automation</Link>
    </section>
  );
}

/* ── Appearance ─────────────────────────────────────────────────────────────── */

function AppearanceSection({ current }) {
  return (
    <section className="panel p-7">
      <div className="flex flex-wrap items-center justify-between gap-6">
        <div>
          <h2 className="text-[15px] font-semibold tracking-tight text-ink">Appearance</h2>
          <p className="mt-1.5 max-w-xl text-[12.5px] leading-relaxed text-quiet">
            INVOXEL defaults to the cream theme. Your choice is remembered on this
            device.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-[11px] uppercase tracking-[0.16em] text-quiet">
            {current === 'dark' ? 'Dark' : 'Light'}
          </span>
          <ThemeToggle />
        </div>
      </div>
    </section>
  );
}

/* ── Network ────────────────────────────────────────────────────────────────── */

function NetworkSection() {
  return (
    <section className="panel p-7">
      <h2 className="text-[15px] font-semibold tracking-tight text-ink">Network</h2>
      <div className="mt-5 grid gap-4 sm:grid-cols-3">
        {[
          ['Chain', 'QDay Aevum Testnet · 44005'],
          ['Settlement token', 'tUSD8 · 6 decimals'],
          ['EVM target', 'Shanghai'],
        ].map(([k, v]) => (
          <div key={k} className="rounded-xl border border-line bg-inset px-4 py-3">
            <p className="label">{k}</p>
            <p className="mt-1 text-[12px] text-ink">{v}</p>
          </div>
        ))}
      </div>
      <p className="mt-5 text-[11px] leading-relaxed text-quiet">
        Testnet software. Contracts are unaudited. Do not use with anything of value.
      </p>
    </section>
  );
}
