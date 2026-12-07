import { useEffect, useRef, useState } from 'react';

/**
 * Shared marketing-page primitives.
 *
 * Kept together so every page shares one set of headings, one spacing rhythm
 * and one entrance behaviour. Pages that each invent their own are what make a
 * marketing site feel assembled rather than designed.
 */

/** Fades children in once as they enter the viewport. */
export function Reveal({ children, delay = 0, className = '' }) {
  const ref = useRef(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;

    // Already on screen at mount (the hero) — no need to wait for a scroll.
    if (node.getBoundingClientRect().top < window.innerHeight * 0.92) {
      setVisible(true);
      return;
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { threshold: 0.12, rootMargin: '0px 0px -8% 0px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={ref}
      className={`reveal ${visible ? 'is-visible' : ''} ${className}`}
      style={delay ? { transitionDelay: `${delay}ms` } : undefined}
    >
      {children}
    </div>
  );
}

/**
 * Section heading, shared by every marketing page.
 *
 * Uses the same kicker / title / lede structure the landing page does, so a
 * reader moving from Home to Protocol does not feel the typographic system
 * change underneath them. That consistency is most of what makes a site feel
 * designed rather than assembled.
 */
export function SectionHeading({ eyebrow, title, lede, align = 'left' }) {
  return (
    <div className={`section-head ${align === 'center' ? 'mx-auto text-center' : ''}`}>
      {eyebrow && <p className="section-kicker">{eyebrow}</p>}
      <h2 className="section-title">{title}</h2>
      {lede && <p className="section-lede">{lede}</p>}
    </div>
  );
}

/** A panel card with optional accent hairline along the top. */
export function GlassCard({ children, className = '', accent = false }) {
  return (
    <div className={`panel panel-hover relative overflow-hidden ${className}`}>
      {accent && (
        <span className="absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-accent/70 to-transparent" />
      )}
      {children}
    </div>
  );
}

export function Numbered({ n, title, body, children }) {
  return (
    <div className="step">
      <p className="step-no">{n}</p>
      <h3 className="step-title">{title}</h3>
      <p className="step-body">{body}</p>
      {children}
    </div>
  );
}

export function StatTile({ value, label, hint }) {
  return (
    <div className="panel-soft px-5 py-4">
      <p className="display text-[26px] text-ink tabular-nums">{value}</p>
      <p className="mt-1 text-[12px] text-ink-soft">{label}</p>
      {hint && <p className="mt-0.5 font-mono text-[10px] text-quiet">{hint}</p>}
    </div>
  );
}

export function CodeBlock({ children, label }) {
  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-inset">
      {label && (
        <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
          <span className="h-1.5 w-1.5 rounded-full bg-inset" />
          <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-quiet">
            {label}
          </span>
        </div>
      )}
      <pre className="overflow-x-auto p-5 font-mono text-[12.5px] leading-[1.8] text-ink-soft">
        {children}
      </pre>
    </div>
  );
}

export function ArrowLink({ to, children }) {
  return (
    <a
      href={to}
      className="group inline-flex items-center gap-1.5 text-[13px] text-accent transition-colors hover:text-accent/80"
    >
      {children}
      <svg
        width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden
        className="transition-transform duration-300 group-hover:translate-x-1"
      >
        <path d="M3 8h10M9 4l4 4-4 4" stroke="currentColor" strokeWidth="1.6"
              strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </a>
  );
}
