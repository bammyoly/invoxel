import { STATUS_STYLE } from '../lib/format';

export function Eyebrow({ children }) {
  return <p className="eyebrow mb-3">{children}</p>;
}

export function PageHeader({ eyebrow, title, subtitle, right }) {
  return (
    <div className="mb-10 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div>
        {eyebrow && <Eyebrow>{eyebrow}</Eyebrow>}
        <h1 className="text-3xl font-bold tracking-tight text-ink">{title}</h1>
        {subtitle && <p className="mt-2 max-w-xl text-[12px] leading-relaxed text-quiet">{subtitle}</p>}
      </div>
      {right}
    </div>
  );
}

export function Stat({ label, value, accent = false, sub }) {
  return (
    <div className="panel px-4 py-3">
      <p className="label mb-1">{label}</p>
      <p className={`truncate text-[15px] ${accent ? 'text-accent' : 'text-ink'}`}>
        {value}
      </p>
      {sub && <p className="mt-0.5 text-[10px] text-quiet">{sub}</p>}
    </div>
  );
}

export function Panel({ children, className = '' }) {
  return <div className={`panel p-5 ${className}`}>{children}</div>;
}

export function Field({ label, hint, error, children, required }) {
  return (
    <label className="block">
      <span className="label mb-1.5 flex items-center gap-1.5">
        {label}
        {required && <span className="text-accent">*</span>}
      </span>
      {children}
      {error ? (
        <span className="mt-1 block text-[10px] text-bad">{error}</span>
      ) : hint ? (
        <span className="mt-1 block text-[10px] text-quiet">{hint}</span>
      ) : null}
    </label>
  );
}

export function StatusBadge({ status }) {
  return (
    <span
      className={`inline-block border px-2 py-0.5 text-[10px] uppercase tracking-[0.15em] ${
        STATUS_STYLE[status] ?? STATUS_STYLE.EXPIRED
      }`}
    >
      {status}
    </span>
  );
}

export function Alert({ kind = 'info', title, children }) {
  const style = {
    info: 'border-accent/30 bg-accent-soft text-accent',
    warn: 'border-warn/30 bg-warn/12 text-warn',
    error: 'border-bad/30 bg-bad/12 text-bad',
    success: 'border-ok/30 bg-ok/12 text-ok',
  }[kind];

  return (
    <div className={`border px-4 py-3 text-[11px] leading-relaxed ${style}`}>
      {title && <p className="mb-1 font-bold uppercase tracking-[0.15em]">{title}</p>}
      {children}
    </div>
  );
}

export function Spinner({ className = '' }) {
  return (
    <span
      className={`inline-block h-3 w-3 animate-spin border border-current border-t-transparent ${className}`}
      aria-hidden
    />
  );
}

export function SegmentedTabs({ options, value, onChange }) {
  return (
    <div className="inline-flex border border-line">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          className={`px-4 py-2 text-[11px] uppercase tracking-[0.15em] transition-colors ${
            value === o.value
              ? 'bg-accent-soft text-accent'
              : 'text-quiet hover:bg-inset hover:text-ink-soft'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Step indicator for multi-transaction flows (approve → pay). */
export function Steps({ steps, current, failedAt }) {
  return (
    <ol className="space-y-2">
      {steps.map((s, i) => {
        const done = i < current;
        const active = i === current;
        const failed = failedAt === i;
        return (
          <li key={s} className="flex items-center gap-3 text-[11px]">
            <span
              className={`flex h-5 w-5 shrink-0 items-center justify-center border text-[9px] ${
                failed
                  ? 'border-bad/30 text-bad'
                  : done
                  ? 'border-ok/30 text-ok'
                  : active
                  ? 'border-accent/30 text-accent'
                  : 'border-line text-quiet'
              }`}
            >
              {failed ? '×' : done ? '✓' : i + 1}
            </span>
            <span
              className={
                failed ? 'text-bad' : done ? 'text-ink-soft' : active ? 'text-ink' : 'text-quiet'
              }
            >
              {s}
            </span>
            {active && !failed && <Spinner className="text-accent" />}
          </li>
        );
      })}
    </ol>
  );
}

export function CopyButton({ value, label = 'Copy' }) {
  return (
    <button
      type="button"
      className="btn-ghost px-2 py-1 text-[10px]"
      onClick={() => navigator.clipboard?.writeText(value)}
    >
      {label}
    </button>
  );
}
