import { useEffect, useState } from 'react';
import { Stat } from '../ui';
import { CHART_COLORS as C, ChartLegend, DonutChart } from './Charts';
import { useCountUp } from '../marketing/LivePanel';
import { Skeleton, SkeletonDonut, SkeletonStat } from '../Skeleton';
import { apiStats } from '../../lib/api';
import { INVOICE_ROUTER_ADDRESS, explorerAddress } from '../../contracts';
import { usd } from '../../lib/format';

/**
 * Protocol-wide activity.
 *
 * The invoice table answers "what did I do"; this answers "what is happening".
 * Both matter on the same screen — someone scanning a ledger wants to know
 * whether the numbers in front of them are the whole story or a slice of a much
 * busier one.
 *
 * Separate from the wallet-scoped figures on the Overview, and labelled as
 * such. Mixing the two without saying which is which is how a dashboard starts
 * lying to people.
 */

/** A counting value, styled for the app rather than the marketing pages. */
function AnimatedStat({ value, decimals = 0, suffix, label, sub, accent }) {
  const [shown, ref] = useCountUp(value, { decimals });

  return (
    <div ref={ref} className="panel px-5 py-4">
      <p className="label mb-1">{label}</p>
      <p className={`text-[22px] font-semibold tracking-tight tabular-nums ${accent ? 'text-accent' : 'text-ink'}`}>
        {Number(shown).toLocaleString('en-US', {
          minimumFractionDigits: decimals,
          maximumFractionDigits: decimals,
        })}
        {suffix && <span className="ml-1 text-[11px] font-normal text-quiet">{suffix}</span>}
      </p>
      {sub && <p className="mt-1 text-[10.5px] text-quiet">{sub}</p>}
    </div>
  );
}

export default function ProtocolOverview() {
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    apiStats()
      .then((s) => { if (!cancelled) { setStats(s); setLoading(false); } })
      .catch(() => {
        if (!cancelled) {
          setError('Protocol figures are unavailable.');
          setLoading(false);
        }
      });
    return () => { cancelled = true; };
  }, []);

  const byStatus = stats?.byStatus ?? { PENDING: 0, PAID: 0, CANCELLED: 0, EXPIRED: 0 };
  const total = Object.values(byStatus).reduce((a, b) => a + b, 0);

  const statusData = [
    { label: 'Paid', value: byStatus.PAID ?? 0, color: C.ok },
    { label: 'Pending', value: byStatus.PENDING ?? 0, color: C.warn },
    { label: 'Expired', value: byStatus.EXPIRED ?? 0, color: C.quiet },
    { label: 'Cancelled', value: byStatus.CANCELLED ?? 0, color: C.bad },
  ];

  const railTotal = stats
    ? (stats.rails?.DIRECT ?? 0) + (stats.rails?.PERMIT ?? 0) + (stats.rails?.AUTHORIZATION ?? 0)
    : 0;

  return (
    <section className="panel mb-6 overflow-hidden">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-6 py-5">
        <div>
          <p className="label mb-1 text-accent">Protocol activity</p>
          <h2 className="text-[14px] font-semibold tracking-tight text-ink">
            Every invoice on INVOXEL, not just yours
          </h2>
        </div>

        <a
          href={explorerAddress(INVOICE_ROUTER_ADDRESS)}
          target="_blank"
          rel="noreferrer"
          className="font-mono text-[10px] text-quiet hover:text-accent"
        >
          {INVOICE_ROUTER_ADDRESS.slice(0, 12)}…↗
        </a>
      </header>

      {loading && !stats ? (
        // Same shape as the live figures so the panel does not resize.
        <div className="flex flex-col gap-6 p-6 lg:flex-row lg:items-center">
          <div className="grid flex-1 grid-cols-2 gap-3 sm:grid-cols-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <SkeletonStat key={i} />
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-6 rounded-xl border border-line bg-inset px-6 py-5">
            <SkeletonDonut size={132} />
            <div className="min-w-0 space-y-3">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="flex items-center gap-2.5">
                  <Skeleton className="h-2.5 w-2.5 rounded-full" />
                  <Skeleton className="h-2.5 w-24" />
                  <Skeleton className="h-2.5 w-8" />
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : error ? (
        <p className="px-6 py-8 text-[12px] text-quiet">{error}</p>
      ) : (
        <div className="flex flex-col gap-6 p-6 lg:flex-row lg:items-center">
          <div className="grid flex-1 grid-cols-2 gap-3 sm:grid-cols-3">
            <AnimatedStat
              value={stats?.totalInvoices ?? 0}
              label="Total invoices"
              sub="recorded on-chain"
            />
            <AnimatedStat
              value={byStatus.PAID ?? 0}
              label="Settled"
              sub="fully paid"
              accent
            />
            <AnimatedStat
              value={byStatus.PENDING ?? 0}
              label="Pending"
              sub="awaiting payment"
            />
            <AnimatedStat
              value={Number(stats?.totalSettled ?? 0)}
              decimals={Number(stats?.totalSettled ?? 0) % 1 === 0 ? 0 : 2}
              suffix="tUSD8"
              label="Total settled"
              sub="moved on-chain"
            />
            <AnimatedStat
              value={stats?.activeWallets ?? 0}
              label="Active wallets"
              sub="issuing or paying"
            />
            <AnimatedStat
              value={stats?.gaslessSharePct ?? 0}
              suffix="%"
              label="Gasless share"
              sub="payer held no gas"
              accent
            />
          </div>

          {total > 0 && (
            <div className="flex shrink-0 items-center gap-6 rounded-xl border border-line bg-inset px-6 py-5">
              <DonutChart data={statusData} size={132} thickness={16}
                          centerValue={total} centerLabel="Invoices" />
              <div className="min-w-0">
                <ChartLegend
                  data={statusData.map((d) => ({
                    ...d,
                    hint: total ? `${Math.round((d.value / total) * 100)}%` : '—',
                  }))}
                />
                {railTotal > 0 && (
                  <p className="mt-4 border-t border-line pt-3 text-[10.5px] leading-relaxed text-quiet">
                    {stats?.gaslessSharePct ?? 0}% of settlements needed no gas token
                    from the payer.
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}


