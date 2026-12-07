import { Link } from 'react-router-dom';
import { Spinner } from '../ui';

/** Consistent page head for the app: title, supporting line, actions. */
export default function AppHeader({ title, subtitle, actions, loading }) {
  return (
    <div className="mb-8 flex flex-wrap items-end justify-between gap-5">
      <div className="min-w-0">
        <h1 className="display text-[clamp(1.55rem,3vw,2rem)] text-ink">{title}</h1>
        {subtitle && (
          <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-quiet">
            {subtitle}
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        {loading && <Spinner className="text-accent" />}
        {actions}
      </div>
    </div>
  );
}

export function AppPanel({ children, className = '' }) {
  return <div className={`panel ${className}`}>{children}</div>;
}

export function EmptyState({ title, body, action }) {
  return (
    <div className="panel-soft flex flex-col items-center px-8 py-16 text-center">
      <div className="mb-5 grid h-12 w-12 place-items-center rounded-2xl border border-line bg-inset">
        <svg width="18" height="18" viewBox="0 0 16 16" fill="none" className="text-accent" aria-hidden>
          <path d="M4 2.5h5.5a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 12V4A1.5 1.5 0 0 1 4 2.5Z"
                stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
          <path d="M5.5 6h3M5.5 8.5h2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
        </svg>
      </div>
      <h3 className="text-[15px] font-medium text-ink">{title}</h3>
      {body && <p className="mt-2 max-w-sm text-[13px] leading-relaxed text-quiet">{body}</p>}
      {action && <div className="mt-6">{action}</div>}
    </div>
  );
}
