/**
 * Charts.
 *
 * Hand-drawn SVG rather than a charting library. The shapes here are simple
 * enough that a dependency would cost more in bundle weight and theme friction
 * than it saves — and a library's defaults would need overriding to sit
 * properly on the cream palette anyway.
 */

const PALETTE = {
  accent: 'var(--accent)',
  ok: 'var(--ok)',
  warn: 'var(--warn)',
  bad: 'var(--bad)',
  quiet: 'var(--line-strong)',
};

/**
 * Donut chart.
 *
 * Segments are drawn as one circle per slice using stroke-dasharray, which
 * keeps the arcs perfectly rounded at the joins — the usual approach of
 * drawing paths with arc commands shows seams at small slice widths.
 */
export function DonutChart({
  data = [],
  size = 168,
  thickness = 20,
  centerLabel,
  centerValue,
  emptyLabel = 'No data yet',
}) {
  const radius = (size - thickness) / 2;
  const circumference = 2 * Math.PI * radius;
  const total = data.reduce((sum, d) => sum + (Number(d.value) || 0), 0);

  if (total === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-3">
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
          <circle
            cx={size / 2} cy={size / 2} r={radius}
            fill="none" stroke="var(--line)" strokeWidth={thickness}
          />
        </svg>
        <p className="text-[11px] text-quiet">{emptyLabel}</p>
      </div>
    );
  }

  let offset = 0;

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={data.map((d) => `${d.label}: ${d.value}`).join(', ')}
    >
      <g transform={`rotate(-90 ${size / 2} ${size / 2})`}>
        {data.map((d, i) => {
          const value = Number(d.value) || 0;
          if (value <= 0) return null;

          const fraction = value / total;
          // A hairline gap between slices reads as separate segments without
          // needing stroke borders, which would distort the outer radius.
          const gap = fraction < 1 ? 1.5 : 0;
          const length = Math.max(fraction * circumference - gap, 0);
          const dashOffset = -offset;
          offset += fraction * circumference;

          return (
            <circle
              key={d.label}
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="none"
              stroke={d.color ?? PALETTE.quiet}
              strokeWidth={thickness}
              strokeDasharray={`${length} ${circumference - length}`}
              strokeDashoffset={dashOffset}
              strokeLinecap="butt"
            >
              <title>{`${d.label}: ${d.value}`}</title>
            </circle>
          );
        })}
      </g>

      {centerValue !== undefined && (
        <>
          <text
            x={size / 2} y={size / 2 - 2}
            textAnchor="middle"
            style={{ fill: 'var(--ink)', fontSize: 24, fontWeight: 650, letterSpacing: '-0.03em' }}
          >
            {centerValue}
          </text>
          {centerLabel && (
            <text
              x={size / 2} y={size / 2 + 18}
              textAnchor="middle"
              style={{ fill: 'var(--quiet)', fontSize: 10, letterSpacing: '0.12em', textTransform: 'uppercase' }}
            >
              {centerLabel}
            </text>
          )}
        </>
      )}
    </svg>
  );
}

export function ChartLegend({ data = [] }) {
  return (
    <ul className="space-y-2">
      {data.map((d) => (
        <li key={d.label} className="flex items-center gap-2.5">
          <span
            className="h-2.5 w-2.5 shrink-0 rounded-full"
            style={{ background: d.color ?? PALETTE.quiet }}
          />
          <span className="min-w-0 flex-1 truncate text-[12px] text-ink-soft">{d.label}</span>
          <span className="text-[12px] tabular-nums text-ink">{d.value}</span>
          {d.hint !== undefined && (
            <span className="w-10 text-right text-[11px] tabular-nums text-quiet">{d.hint}</span>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * Horizontal bar list — the right shape for comparing a handful of named
 * quantities where the absolute number matters as much as the proportion.
 */
export function BarList({ data = [], unit = '' }) {
  const max = Math.max(...data.map((d) => Number(d.value) || 0), 1);

  return (
    <ul className="space-y-3.5">
      {data.map((d) => (
        <li key={d.label}>
          <div className="mb-1.5 flex items-baseline justify-between gap-3">
            <span className="text-[12px] text-ink-soft">{d.label}</span>
            <span className="text-[12px] tabular-nums text-ink">
              {d.display ?? d.value}{unit}
            </span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-inset">
            <div
              className="h-full rounded-full transition-[width] duration-700 ease-out"
              style={{
                width: `${Math.min((Number(d.value) / max) * 100, 100)}%`,
                background: d.color ?? PALETTE.accent,
              }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * Two-series line chart.
 *
 * Pending and settled are the two things a reader wants to see move against
 * each other over time — so they get their own colours and share one axis.
 * Drawn as straight segments rather than smoothed curves: a curve through
 * monthly counts implies values between the months that were never observed.
 */
export function LineChart({
  labels = [],
  series = [],
  height = 180,
  width = 420,
  unit = '',
}) {
  const pad = { top: 12, right: 12, bottom: 26, left: 34 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;

  const peak = Math.max(1, ...series.flatMap((s) => s.values.map((v) => Number(v) || 0)));
  // Round the axis ceiling up to a friendly step so the top line is not
  // crushed against the frame.
  const step = peak <= 5 ? 1 : peak <= 20 ? 5 : peak <= 100 ? 20 : 50;
  const top = Math.ceil(peak / step) * step;

  const x = (i) => pad.left + (labels.length === 1 ? innerW / 2 : (i / (labels.length - 1)) * innerW);
  const y = (v) => pad.top + innerH - (Number(v) / top) * innerH;

  const ticks = [0, top / 2, top];

  return (
    <svg
      width="100%"
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={series.map((s) => `${s.label}: ${s.values.join(', ')}`).join('; ')}
    >
      {/* Horizontal rules with their values — a reader should never have to
          guess the scale to judge how far apart two lines are. */}
      {ticks.map((t) => (
        <g key={t}>
          <line
            x1={pad.left} x2={width - pad.right} y1={y(t)} y2={y(t)}
            stroke="var(--line)" strokeWidth="1"
          />
          <text
            x={pad.left - 8} y={y(t) + 3.5}
            textAnchor="end"
            style={{ fill: 'var(--quiet)', fontSize: 9, fontFamily: 'var(--font-mono)' }}
          >
            {t}
          </text>
        </g>
      ))}

      {labels.map((label, i) => (
        <text
          key={label + i}
          x={x(i)} y={height - 8}
          textAnchor="middle"
          style={{ fill: 'var(--quiet)', fontSize: 9, fontFamily: 'var(--font-mono)' }}
        >
          {label}
        </text>
      ))}

      {series.map((s) => {
        const d = s.values
          .map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i)},${y(v)}`)
          .join(' ');

        return (
          <g key={s.label}>
            <path
              d={d}
              fill="none"
              stroke={s.color ?? PALETTE.accent}
              strokeWidth="2"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
            {s.values.map((v, i) => (
              <circle
                key={i}
                cx={x(i)}
                cy={y(v)}
                r="3"
                fill="var(--surface)"
                stroke={s.color ?? PALETTE.accent}
                strokeWidth="1.75"
              >
                <title>{`${s.label} · ${labels[i]}: ${v}${unit}`}</title>
              </circle>
            ))}
          </g>
        );
      })}
    </svg>
  );
}

/** A chart card with a title, optional supporting line, and a legend. */
export function ChartCard({ title, hint, children, legend, className = '' }) {
  return (
    <section className={`panel flex flex-col p-6 ${className}`}>
      <header className="mb-5">
        <h3 className="text-[13px] font-semibold tracking-tight text-ink">{title}</h3>
        {hint && <p className="mt-1 text-[11px] leading-relaxed text-quiet">{hint}</p>}
      </header>

      <div className="flex flex-1 items-center gap-6">
        <div className="shrink-0">{children}</div>
        {legend && <div className="min-w-0 flex-1">{legend}</div>}
      </div>
    </section>
  );
}

export { PALETTE as CHART_COLORS };


