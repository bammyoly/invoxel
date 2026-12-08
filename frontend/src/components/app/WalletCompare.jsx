import { useMemo } from 'react';
import { CHART_COLORS as C } from './Charts';


function CompareBar({ label, value, max, color, suffix }) {
  const pct = max ? (value / max) * 100 : 0;
  return (
    <div className="mb-2 last:mb-0">
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <span className="text-[10px] uppercase tracking-[0.12em] text-quiet">{label}</span>
        <span className="text-[10px] tabular-nums text-ink">
          {value}
          {suffix ? <span className="text-quiet"> · {suffix}</span> : null}
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-line-strong">
        <div
          className="h-full rounded-full transition-[width] duration-700 ease-out"
          style={{ width: `${pct}%`, background: color }}
        />
      </div>
    </div>
  );
}


function CompareRow({ label, data, max }) {
  const settledPct = data.created ? `${Math.round((data.settled / data.created) * 100)}% settled` : null;
  return (
    <div className="rounded-xl border border-line bg-inset px-4 py-3.5">
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-soft">{label}</p>
        <p className="text-[10px] tabular-nums text-quiet">
          {data.created} invoice{data.created === 1 ? '' : 's'}
        </p>
      </div>
      <CompareBar label="Created" value={data.created} max={max} color={C.accent} />
      <CompareBar label="Pending" value={data.pending} max={max} color={C.warn} />
      <CompareBar label="Settled" value={data.settled} max={max} color={C.ok} suffix={settledPct} />
    </div>
  );
}


export default function WalletCompare({ mainAddress, burnerAddress, invoices = [], className = '' }) {
  const rows = useMemo(() => {
    const burnAddr = burnerAddress?.toLowerCase();
    const acc = {
      main: { created: 0, settled: 0, pending: 0 },
      burner: { created: 0, settled: 0, pending: 0 },
    };
    for (const inv of invoices) {
      const target = burnAddr && inv.creator?.toLowerCase() === burnAddr ? acc.burner : acc.main;
      target.created++;
      if (inv.status === 'PAID') target.settled++;
      else if (inv.status === 'PENDING') target.pending++;
    }
    const max = Math.max(acc.main.created, acc.burner.created, 1);
    return { main: acc.main, burner: acc.burner, max, hasBurner: Boolean(burnAddr) };
  }, [invoices, burnerAddress]);

  const anything = rows.main.created + rows.burner.created;

  return (
    <section className={`panel flex flex-col p-6 ${className}`}>
      <header className="mb-4">
        <p className="label mb-1 text-accent">Split by issuer</p>
        <h3 className="text-[13px] font-semibold tracking-tight text-ink">Main vs burner</h3>
        <p className="mt-1 text-[11px] leading-relaxed text-quiet">
          Which wallet created the invoice and how much of it has settled.
        </p>
      </header>

      {anything === 0 ? (
        <p className="flex flex-1 items-center justify-center py-10 text-center text-[12px] text-quiet">
          No invoices yet.
        </p>
      ) : (
        <div className="flex-1 space-y-3.5">
          <CompareRow label="Main wallet" data={rows.main} max={rows.max} />
          {rows.hasBurner ? (
            <CompareRow label="Burner wallet" data={rows.burner} max={rows.max} />
          ) : (
            <p className="rounded-xl border border-dashed border-line px-4 py-3.5 text-[11px] leading-relaxed text-quiet">
              No burner is registered. Create one under Automation → Funding and
              this card will split by issuer.
            </p>
          )}
        </div>
      )}

      <footer className="mt-auto flex flex-wrap gap-x-4 gap-y-1 border-t border-line pt-3">
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full" style={{ background: C.accent }} aria-hidden />
          <span className="text-[9.5px] uppercase tracking-[0.12em] text-quiet">Created</span>
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full" style={{ background: C.warn }} aria-hidden />
          <span className="text-[9.5px] uppercase tracking-[0.12em] text-quiet">Pending</span>
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full" style={{ background: C.ok }} aria-hidden />
          <span className="text-[9.5px] uppercase tracking-[0.12em] text-quiet">Settled</span>
        </span>
      </footer>
    </section>
  );
}

