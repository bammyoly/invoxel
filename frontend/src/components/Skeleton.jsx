/**
 * Loading skeletons.
 *
 * Shape-matched to the real components rather than generic bars: a stat
 * placeholder sits where the number will be, a chart placeholder occupies the
 * ring. When the data arrives the layout should not jump — that is the whole
 * difference between a skeleton and a spinner.
 */

export function Skeleton({ className = '', style }) {
  return <div className={`skeleton ${className}`} style={style} aria-hidden />;
}

/** A run of lines with the last one short, as real copy is. */
export function SkeletonText({ lines = 3, className = '' }) {
  return (
    <div className={`space-y-2 ${className}`} aria-hidden>
      {Array.from({ length: lines }).map((_, i) => (
        <Skeleton
          key={i}
          className="h-3"
          style={{ width: i === lines - 1 ? '62%' : '100%' }}
        />
      ))}
    </div>
  );
}

/** Matches the `Stat` tile's height and internal rhythm. */
export function SkeletonStat() {
  return (
    <div className="panel px-5 py-4" aria-hidden>
      <Skeleton className="h-2.5 w-20" />
      <Skeleton className="mt-2.5 h-6 w-24" />
      <Skeleton className="mt-2 h-2 w-16" />
    </div>
  );
}

/** A row of stats — the shape the dashboard opens with. */
export function SkeletonStatGrid({ count = 4 }) {
  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4" aria-hidden>
      {Array.from({ length: count }).map((_, i) => (
        <SkeletonStat key={i} />
      ))}
    </div>
  );
}

/** Ring-shaped, so it fills the same space the donut will. */
export function SkeletonDonut({ size = 168 }) {
  return (
    <div className="relative" style={{ width: size, height: size }} aria-hidden>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={(size - 20) / 2}
          fill="none"
          stroke="var(--line)"
          strokeWidth="20"
          strokeDasharray="4 8"
        />
      </svg>
      <div className="skeleton absolute left-1/2 top-1/2 h-7 w-16 -translate-x-1/2 -translate-y-1/2" />
    </div>
  );
}

/** A chart card with a placeholder plot area. */
export function SkeletonChartCard({ withLegend = true }) {
  return (
    <section className="panel flex flex-col p-6" aria-hidden>
      <Skeleton className="h-3 w-32" />
      <Skeleton className="mt-2 h-2.5 w-48" />
      <div className="mt-5 flex flex-1 items-center gap-6">
        <SkeletonDonut size={132} />
        {withLegend && (
          <div className="flex-1 space-y-3">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex items-center gap-2.5">
                <Skeleton className="h-2.5 w-2.5 rounded-full" />
                <Skeleton className="h-2.5 flex-1" />
                <Skeleton className="h-2.5 w-8" />
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

/** A line-chart plot — bars of decreasing width read as a rising series. */
export function SkeletonLineChart({ height = 196 }) {
  return (
    <div className="flex items-end gap-2.5 px-2" style={{ height }} aria-hidden>
      {[0.35, 0.55, 0.42, 0.72, 0.6, 0.88, 0.7, 1].map((h, i) => (
        <Skeleton
          key={i}
          className="flex-1 rounded-full"
          style={{ height: `${Math.round(h * (height - 24))}px` }}
        />
      ))}
    </div>
  );
}

/** Table rows matching `TxTable`'s density. */
export function SkeletonRows({ rows = 6 }) {
  return (
    <div className="divide-y divide-line" aria-hidden>
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-4 px-4 py-3.5">
          <div className="min-w-0 flex-1">
            <Skeleton className="h-3 w-40" />
            <Skeleton className="mt-2 h-2 w-16" />
          </div>
          <Skeleton className="h-3 w-20" />
          <Skeleton className="h-5 w-16 rounded-full" />
          <Skeleton className="h-5 w-16 rounded-full" />
          <Skeleton className="h-3 w-12" />
          <Skeleton className="h-3 w-12" />
          <Skeleton className="h-3 w-10" />
        </div>
      ))}
    </div>
  );
}

/** The panel shape the ledger table sits in. */
export function SkeletonTable({ rows = 6 }) {
  return (
    <div className="panel overflow-hidden" aria-hidden>
      <div className="flex items-center gap-4 border-b border-line px-4 py-3">
        {[64, 80, 48, 56, 40, 52, 40, 24].map((w, i) => (
          <Skeleton key={i} className="h-2.5" style={{ width: w }} />
        ))}
      </div>
      <SkeletonRows rows={rows} />
    </div>
  );
}
