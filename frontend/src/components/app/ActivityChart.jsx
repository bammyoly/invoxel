import { useEffect, useMemo, useRef, useState } from 'react';
import { CHART_COLORS as C } from './Charts';
import { SegmentedTabs } from '../ui';


const RANGES = [
  { value: '1D', label: '1D' },
  { value: '1W', label: '1W' },
  { value: '1M', label: '1M' },
];


const MODES = [
  { value: 'BOTH', label: 'Both' },
  { value: 'PENDING', label: 'Pending' },
  { value: 'SETTLED', label: 'Settled' },
];


const VW = 560;
const VH = 244;
const P = { top: 14, right: 14, bottom: 28, left: 38 };


function pad2(n) { return String(n).padStart(2, '0'); }

function dayLabel(d) {
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function hourLabel(d) {
  return `${pad2(d.getHours())}:00`;
}


/**
 * Bucket invoices per time cell. 1D uses hours, 1W/1M use days.
 * A bucket only sees invoices created inside it — we deliberately do not
 * extrapolate historical states; this is "created this bucket, still pending".
 */
function buildBuckets(range, invoices) {
  const now = new Date();
  const buckets = [];

  if (range === '1D') {
    const start = new Date(now); start.setHours(0, 0, 0, 0);
    for (let i = 0; i < 24; i++) {
      const t0 = new Date(start.getTime() + i * 3600_000);
      buckets.push({ t0, label: hourLabel(t0), pending: 0, settled: 0 });
    }
  } else {
    const days = range === '1W' ? 7 : 30;
    const today = new Date(now); today.setHours(0, 0, 0, 0);
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(today.getTime() - i * 86400_000);
      buckets.push({ t0: d, label: dayLabel(d), pending: 0, settled: 0 });
    }
  }

  const span = range === '1D' ? 3600_000 : 86400_000;
  for (const inv of invoices) {
    const ts = (inv.createdAt ?? 0) * 1000;
    if (!ts) continue;
    for (const b of buckets) {
      if (ts >= b.t0.getTime() && ts < b.t0.getTime() + span) {
        if (inv.status === 'PENDING') b.pending++;
        else if (inv.status === 'PAID') b.settled++;
        break;
      }
    }
  }
  return buckets;
}


function gridStep(max) {
  for (const s of [1, 2, 3, 5, 10, 20, 50, 100]) {
    if (Math.floor(max / s) <= 4) return s;
  }
  return 100;
}


function StatBlock({ glyph, value, label, range }) {
  return (
    <div className="flex items-center gap-2.5">
      <span
        className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
        style={{ background: glyph }}
        aria-hidden
      />
      <div>
        <p className="text-[10px] uppercase tracking-[0.14em] text-quiet">{label}</p>
        <p className="mt-0.5 flex items-baseline gap-1.5">
          <span className="text-[22px] font-semibold tabular-nums text-ink">{value}</span>
          <span className="text-[9px] uppercase tracking-[0.12em] text-quiet">{range}</span>
        </p>
      </div>
    </div>
  );
}


export default function ActivityChart({ invoices = [], className = '' }) {
  const [range, setRange] = useState('1M');
  const [mode, setMode] = useState('BOTH');
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState(0);
  const [dragging, setDragging] = useState(false);

  const containerRef = useRef(null);
  const dragState = useRef(null);

  const buckets = useMemo(() => buildBuckets(range, invoices), [range, invoices]);

  const total = buckets.length;
  const visibleCount = Math.min(total, Math.max(4, Math.round(total / zoom)));
  const maxPan = Math.max(0, total - visibleCount);
  const offset = Math.min(pan, maxPan);
  const visible = buckets.slice(offset, offset + visibleCount);

  const totals = useMemo(() => {
    let p = 0, s = 0;
    for (const b of buckets) { p += b.pending; s += b.settled; }
    return { pending: p, settled: s, total: p + s };
  }, [buckets]);

  // Reset zoom/pan when the window changes range.
  useEffect(() => { setZoom(1); setPan(0); }, [range]);

  // Wheel zoom — React attaches wheel as passive, so this is attached
  // imperatively with { passive: false } to get preventDefault.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e) => {
      e.preventDefault();
      if (e.deltaY < 0) setZoom((z) => Math.min(4, z + 1));
      else setZoom((z) => Math.max(1, z - 1));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // ── Pointer panning ─────────────────────────────────────────────────────
  const onPointerDown = (e) => {
    if (maxPan <= 0) return;
    dragState.current = { startX: e.clientX, startPan: pan };
    setDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e) => {
    const d = dragState.current;
    if (!d) return;
    const width = e.currentTarget.clientWidth;
    if (!width) return;
    const bucketPx = width / visibleCount;
    const dx = e.clientX - d.startX;
    const newPan = Math.min(Math.max(d.startPan - Math.round(dx / bucketPx), 0), maxPan);
    setPan(newPan);
  };

  const endDrag = () => {
    dragState.current = null;
    setDragging(false);
  };

  // ── Geometry ─────────────────────────────────────────────────────────────
  const innerW = VW - P.left - P.right;
  const innerH = VH - P.top - P.bottom;

  const active = visible.map((b) => ({
    ...b,
    pending: mode === 'SETTLED' ? null : b.pending,
    settled: mode === 'PENDING' ? null : b.settled,
  }));

  const maxVal = Math.max(
    1,
    ...active.flatMap((b) => [b.pending, b.settled].filter((v) => v !== null))
  );

  const step = gridStep(maxVal);
  const top = Math.max(step, Math.ceil(maxVal / step) * step);

  const y = (v) => P.top + innerH - (v / top) * innerH;
  const x = (i) => P.left + (visibleCount === 1 ? innerW / 2 : (i / (visibleCount - 1)) * innerW);

  const ticks = [];
  for (let t = 0; t <= top; t += step) ticks.push(t);

  const labelEvery = Math.ceil(visibleCount / 6);

  const series = [];
  if (mode !== 'SETTLED') {
    series.push({ key: 'pending', color: C.warn, label: 'Pending', values: active.map((b) => b.pending) });
  }
  if (mode !== 'PENDING') {
    series.push({ key: 'settled', color: C.ok, label: 'Settled', values: active.map((b) => b.settled) });
  }

  const isEmpty = totals.total === 0;

  return (
    <section className={`panel flex flex-col p-6 ${className}`}>
      <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="label mb-1 text-accent">Activity</p>
          <h3 className="text-[13px] font-semibold tracking-tight text-ink">Pending vs settled</h3>
          <p className="mt-1 text-[11px] text-quiet">
            Invoices created per period, by current status
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <SegmentedTabs value={range} onChange={setRange} options={RANGES} />
          <SegmentedTabs value={mode} onChange={setMode} options={MODES} />
        </div>
      </header>

      <div className="mb-4 flex flex-wrap gap-x-8 gap-y-3 border-b border-line pb-4">
        <StatBlock glyph={C.warn} value={totals.pending} label="Pending" range={range} />
        <StatBlock glyph={C.ok} value={totals.settled} label="Settled" range={range} />
        <StatBlock glyph="var(--ink)" value={totals.total} label="Total" range={range} />
      </div>

      <div
        ref={containerRef}
        className={`relative w-full select-none ${maxPan > 0 ? (dragging ? 'cursor-grabbing' : 'cursor-grab') : ''}`}
        style={{ touchAction: 'none' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <svg
          viewBox={`0 0 ${VW} ${VH}`}
          className="block w-full"
          role="img"
          aria-label="Pending vs settled invoice activity"
        >
          {/* Dotted gridlines with y-axis labels */}
          {ticks.map((t) => (
            <g key={t}>
              <line
                x1={P.left}
                x2={VW - P.right}
                y1={y(t)}
                y2={y(t)}
                stroke="var(--line)"
                strokeWidth="1"
                strokeDasharray="2 4"
              />
              <text
                x={P.left - 8}
                y={y(t) + 3.5}
                textAnchor="end"
                style={{ fill: 'var(--quiet)', fontSize: 9, fontFamily: 'var(--font-mono)' }}
              >
                {t}
              </text>
            </g>
          ))}

          {/* X-axis labels */}
          {visible.map((b, i) =>
            i % labelEvery === 0 ? (
              <text
                key={b.label + i}
                x={x(i)}
                y={VH - 8}
                textAnchor="middle"
                style={{ fill: 'var(--quiet)', fontSize: 9, fontFamily: 'var(--font-mono)' }}
              >
                {b.label}
              </text>
            ) : null
          )}

          {isEmpty ? (
            <text
              x={VW / 2}
              y={P.top + innerH / 2}
              textAnchor="middle"
              style={{
                fill: 'var(--quiet)',
                fontSize: 10,
                letterSpacing: '0.2em',
                textTransform: 'uppercase',
                fontFamily: 'var(--font-mono)',
              }}
            >
              No invoices in this period
            </text>
          ) : (
            series.map((s) => {
              const d = s.values
                .map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(2)},${y(Math.max(v, 0)).toFixed(2)}`)
                .join(' ');
              return (
                <g key={s.key}>
                  <path
                    d={d}
                    fill="none"
                    stroke={s.color}
                    strokeWidth="2"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                  {s.values.map((v, i) => (
                    <circle
                      key={i}
                      cx={x(i)}
                      cy={y(Math.max(v, 0))}
                      r="3"
                      fill="var(--surface)"
                      stroke={s.color}
                      strokeWidth="1.75"
                    >
                      <title>{`${s.label} · ${visible[i]?.label}: ${v}`}</title>
                    </circle>
                  ))}
                </g>
              );
            })
          )}
        </svg>
      </div>

      <footer className="mt-4 flex items-center justify-between gap-3 border-t border-line pt-3">
        <p className="text-[9.5px] uppercase tracking-[0.14em] text-quiet">
          {total > visibleCount ? 'Scroll to zoom · drag to pan' : ' "]'}
        </p>
        <div className="flex items-center gap-4">
          {[
            ['Pending', C.warn],
            ['Settled', C.ok],
          ].map(([label, color]) => (
            <span key={label} className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full" style={{ background: color }} aria-hidden />
              <span className="text-[10px] uppercase tracking-[0.12em] text-quiet">{label}</span>
            </span>
          ))}
        </div>
      </footer>
    </section>
  );
}

