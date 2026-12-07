import ConnectWallet from '../../components/ConnectWallet';
import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useAccount } from 'wagmi';

import AppHeader, { AppPanel, EmptyState } from '../../components/app/AppHeader';
import { TxTable } from '../../components/app/panels';
import {
  BarList, CHART_COLORS as C, ChartCard, ChartLegend, DonutChart, LineChart,
} from '../../components/app/Charts';
import { Alert, Stat } from '../../components/ui';
import {
  Skeleton, SkeletonChartCard, SkeletonLineChart, SkeletonStatGrid,
} from '../../components/Skeleton';
import { useActivity } from '../../hooks/useActivity';
import { usd } from '../../lib/format';

const STATUS_ORDER = ['PAID', 'PENDING', 'EXPIRED', 'CANCELLED'];

/** Status colours are semantic across the whole app, not just here. */
const STATUS_COLOR = {
  PAID: C.ok,
  PENDING: C.warn,
  EXPIRED: C.quiet,
  CANCELLED: C.bad,
};

export default function Dashboard() {
  const { address, isConnected } = useAccount();
  const { dashboard, invoices, loading, error, refresh } = useActivity(address, {
    pollMs: 20_000,
  });

  /**
   * Derived figures. Everything here is computed from the invoice list rather
   * than trusted from the summary endpoint, so the charts and the numbers
   * cannot disagree with each other — a chart that contradicts the table
   * beneath it is worse than no chart.
   */
  const stats = useMemo(() => {
    const byStatus = { PAID: 0, PENDING: 0, CANCELLED: 0, EXPIRED: 0 };
    const issued = { count: 0, billed: 0, collected: 0 };
    const received = { count: 0, owed: 0, paid: 0 };
    const rails = { DIRECT: 0, PERMIT: 0, AUTHORIZATION: 0 };
    const months = new Map();

    for (const inv of invoices) {
      const total = Number(inv.totalAmount) || 0;
      const settled = Number(inv.paidAmount) || 0;
      byStatus[inv.status] = (byStatus[inv.status] ?? 0) + 1;

      const isIssuer = inv.creator === address?.toLowerCase();
      if (isIssuer) {
        issued.count++;
        issued.billed += total;
        issued.collected += settled;
      } else {
        received.count++;
        received.owed += total;
        received.paid += settled;
      }

      for (const item of inv.items ?? []) {
        if (item.rail && rails[item.rail] !== undefined) rails[item.rail]++;
      }

      const when = new Date((inv.createdAt ?? 0) * 1000);
      const key = when.toLocaleDateString(undefined, { month: 'short' });
      const bucket = months.get(key) ?? { created: 0, settled: 0, pending: 0 };
      bucket.created++;
      if (inv.status === 'PAID') bucket.settled++;
      if (inv.status === 'PENDING') bucket.pending++;
      months.set(key, bucket);
    }

    return {
      byStatus,
      issued,
      received,
      rails,
      monthly: [...months.entries()].slice(-6).map(([label, v]) => ({ label, ...v })),
    };
  }, [invoices, address]);

  const statusData = useMemo(
    () =>
      STATUS_ORDER.map((s) => ({
        label: s.charAt(0) + s.slice(1).toLowerCase(),
        value: stats.byStatus[s] ?? 0,
        color: STATUS_COLOR[s],
      })),
    [stats]
  );

  const sideData = useMemo(
    () => [
      { label: 'Issued by you', value: stats.issued.count, color: C.accent },
      { label: 'Sent to you', value: stats.received.count, color: C.warn },
    ],
    [stats]
  );

  const railData = useMemo(
    () => [
      { label: 'Gasless', value: stats.rails.AUTHORIZATION, color: C.accent },
      { label: 'Permit', value: stats.rails.PERMIT, color: C.ok },
      { label: 'Direct', value: stats.rails.DIRECT, color: C.quiet },
    ],
    [stats]
  );

  const moneyData = useMemo(
    () => [
      { label: 'Billed out', value: stats.issued.billed, display: usd(stats.issued.billed), color: C.accent },
      { label: 'Collected', value: stats.issued.collected, display: usd(stats.issued.collected), color: C.ok },
      { label: 'Received', value: stats.received.owed, display: usd(stats.received.owed), color: C.warn },
      { label: 'Paid out', value: stats.received.paid, display: usd(stats.received.paid), color: C.quiet },
    ],
    [stats]
  );

  const totalInvoices = invoices.length;
  const settledCount = stats.byStatus.PAID ?? 0;
  const settlementRate = totalInvoices ? Math.round((settledCount / totalInvoices) * 100) : 0;

  if (!isConnected) {
    return (
      <>
        <AppHeader
          title="Overview"
          subtitle="Connect a wallet to see invoicing activity and analytics."
        />
        <AppPanel className="px-8 py-16">
          <div className="flex flex-col items-center gap-5 text-center">
            <p className="text-[13px] text-quiet">
              Analytics are scoped to a wallet. Connect one to begin.
            </p>
            <ConnectWallet />
          </div>
        </AppPanel>
      </>
    );
  }

  return (
    <>
      <AppHeader
        title="Overview"
        subtitle="Invoicing activity for this wallet, and how it has been settling."
        loading={loading}
        actions={
          <>
            <button type="button" onClick={() => refresh()} className="btn-ghost btn-sm">
              Refresh
            </button>
            <Link to="/app/create" className="btn-primary btn-sm">New invoice</Link>
          </>
        }
      />

      {error && <div className="mb-6"><Alert kind="error">{error}</Alert></div>}

      {/* Skeletons occupy the shapes the real panels will, so nothing jumps
          when the numbers land. */}
      {loading && !dashboard ? (
        <div className="space-y-5">
          <SkeletonStatGrid />
          <div className="grid gap-5 lg:grid-cols-3">
            <SkeletonChartCard />
            <SkeletonChartCard />
            <SkeletonChartCard />
          </div>
          <section className="panel p-6">
            <Skeleton className="h-3 w-36" />
            <Skeleton className="mt-2 h-2.5 w-56" />
            <div className="mt-5"><SkeletonLineChart /></div>
          </section>
        </div>
      ) : (
      <>
      {/* ── Headline figures ─────────────────────────────────────────────── */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
        <Stat label="Invoices" value={totalInvoices} sub="all time" />
        <Stat label="Settled" value={settledCount} accent sub={`${settlementRate}% of total`} />
        <Stat label="Pending" value={stats.byStatus.PENDING ?? 0} sub="awaiting payment" />
        <Stat label="Billed" value={`${usd(stats.issued.billed)} tUSD8`} sub="issued by you" />
        <Stat label="Outstanding" value={`${usd(stats.issued.billed - stats.issued.collected)} tUSD8`}
              sub="still owed to you" />
      </div>

      {/* ── Charts ───────────────────────────────────────────────────────── */}
      <div className="mt-6 grid gap-5 lg:grid-cols-3">
        <ChartCard
          title="Invoices by status"
          hint="How everything you have touched has ended up."
          legend={<ChartLegend data={statusData.map((d) => ({ ...d, hint: `${totalInvoices ? Math.round((d.value / totalInvoices) * 100) : 0}%` }))} />}
        >
          <DonutChart
            data={statusData}
            centerValue={totalInvoices}
            centerLabel="Total"
          />
        </ChartCard>

        <ChartCard
          title="Issued vs received"
          hint="Which side of the invoice you have been on."
          legend={
            <ChartLegend
              data={sideData.map((d) => ({
                ...d,
                hint: `${totalInvoices ? Math.round((d.value / totalInvoices) * 100) : 0}%`,
              }))}
            />
          }
        >
          <DonutChart data={sideData} centerValue={totalInvoices} centerLabel="Invoices" />
        </ChartCard>

        <ChartCard
          title="Settlement rails"
          hint="How payments actually arrived. Gasless share is the one to watch."
          legend={
            <ChartLegend
              data={railData.map((d) => ({
                ...d,
                hint: (() => {
                  const t = railData.reduce((a, b) => a + b.value, 0);
                  return t ? `${Math.round((d.value / t) * 100)}%` : '—';
                })(),
              }))}
            />
          }
        >
          <DonutChart
            data={railData}
            centerValue={`${(() => {
              const t = railData.reduce((a, b) => a + b.value, 0);
              return t ? Math.round(((stats.rails.PERMIT + stats.rails.AUTHORIZATION) / t) * 100) : 0;
            })()}%`}
            centerLabel="Gasless"
          />
        </ChartCard>
      </div>

      {/* ── Activity over time ───────────────────────────────────────────── */}
      <div className="mt-5">
        <section className="panel p-6">
          <header className="mb-5 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-[13px] font-semibold tracking-tight text-ink">
                Invoice activity
              </h3>
              <p className="mt-1 text-[11px] text-quiet">
                Pending against settled, by month, for this wallet
              </p>
            </div>

            <div className="flex items-center gap-4">
              {[
                ['Settled', C.ok],
                ['Pending', C.warn],
              ].map(([label, color]) => (
                <div key={label} className="flex items-center gap-2">
                  <span className="h-0.5 w-5 rounded-full" style={{ background: color }} />
                  <span className="text-[10.5px] text-quiet">{label}</span>
                </div>
              ))}
            </div>
          </header>

          {stats.monthly.length === 0 ? (
            <p className="py-10 text-center text-[12px] text-quiet">
              Not enough history yet — the chart fills in as invoices accumulate.
            </p>
          ) : (
            <LineChart
              labels={stats.monthly.map((m) => m.label)}
              series={[
                { label: 'Settled', color: C.ok, values: stats.monthly.map((m) => m.settled) },
                { label: 'Pending', color: C.warn, values: stats.monthly.map((m) => m.pending) },
              ]}
              height={196}
            />
          )}
        </section>
      </div>

      {/* ── Flow and monthly ─────────────────────────────────────────────── */}
      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <section className="panel p-6">
          <header className="mb-5">
            <h3 className="text-[13px] font-semibold tracking-tight text-ink">Money flow</h3>
            <p className="mt-1 text-[11px] text-quiet">tUSD8, all time</p>
          </header>
          <BarList data={moneyData} unit=" tUSD8" />
        </section>

        <section className="panel p-6">
          <header className="mb-5">
            <h3 className="text-[13px] font-semibold tracking-tight text-ink">Recent months</h3>
            <p className="mt-1 text-[11px] text-quiet">Invoices created against those settled</p>
          </header>

          {stats.monthly.length === 0 ? (
            <p className="py-8 text-center text-[12px] text-quiet">
              Not enough history yet.
            </p>
          ) : (
            <ul className="space-y-3.5">
              {stats.monthly.map((m) => (
                <li key={m.label}>
                  <div className="mb-1.5 flex items-baseline justify-between">
                    <span className="text-[12px] text-ink-soft">{m.label}</span>
                    <span className="text-[11px] tabular-nums text-quiet">
                      {m.settled} of {m.created} settled
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-inset">
                    <div
                      className="h-full rounded-full bg-accent transition-[width] duration-700"
                      style={{ width: `${m.created ? (m.settled / m.created) * 100 : 0}%` }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* ── Recent ───────────────────────────────────────────────────────── */}
      <div className="mt-10">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-[15px] font-medium tracking-tight text-ink">Recent activity</h2>
          <Link to="/app/invoices" className="text-[12px] text-accent hover:underline">
            View all →
          </Link>
        </div>

        {invoices.length === 0 ? (
          <EmptyState
            title="No invoices yet"
            body="Create one and it will appear here the moment it is on-chain."
            action={<Link to="/app/create" className="btn-primary btn-sm">Create invoice</Link>}
          />
        ) : (
          <TxTable invoices={invoices.slice(0, 8)} wallet={address} emptyHint="" />
        )}
      </div>
      </>
      )}
    </>
  );
}
