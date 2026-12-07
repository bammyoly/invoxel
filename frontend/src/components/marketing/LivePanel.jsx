import { useEffect, useRef, useState } from 'react';

/**
 * Live protocol panel.
 *
 * Every figure here is on-chain and every figure says where it came from. That
 * is the point: a number without a source is marketing, and a number with one
 * is a claim a reader can go and check. The two reference builds we studied
 * both do this, and it is the single detail that most separates a demo from
 * something that looks production-grade.
 */

/** Ease-out counting, running only once the element is actually on screen. */
function useCountUp(target, { duration = 1200, decimals = 0, enabled = true } = {}) {
  const [value, setValue] = useState(0);
  const ref = useRef(null);
  const started = useRef(false);

  useEffect(() => {
    const node = ref.current;
    if (!node || !enabled) return;

    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const end = Number(target);
    if (!Number.isFinite(end)) return;

    // Skip the animation for readers who have asked for less of it — or when
    // the number is trivially small and a count-up would look silly.
    if (reduce || Math.abs(end) < 1) {
      setValue(end);
      return;
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting || started.current) return;
        started.current = true;
        observer.disconnect();

        const from = 0;
        const start = performance.now();

        const frame = (now) => {
          const t = Math.min((now - start) / duration, 1);
          // cubic-out: fast at the start, settling gently onto the figure.
          const eased = 1 - Math.pow(1 - t, 3);
          const current = from + (end - from) * eased;
          setValue(Number(current.toFixed(decimals)));
          if (t < 1) requestAnimationFrame(frame);
          else setValue(end);
        };

        requestAnimationFrame(frame);
      },
      { threshold: 0.35 }
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [target, duration, decimals, enabled]);

  return [value, ref];
}

function formatNumber(value, decimals = 0) {
  return Number(value).toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function StatBlock({ value, decimals = 0, prefix = '', suffix = '', label, source, animate = true }) {
  const [shown, ref] = useCountUp(value, { decimals, enabled: animate });

  return (
    <div ref={ref} className="live-cell">
      <p className="live-value">
        {prefix}
        {formatNumber(shown, decimals)}
        {suffix && <span className="ml-1 text-[0.55em] text-quiet">{suffix}</span>}
      </p>
      <p className="mt-2 text-[12px] font-medium text-ink-soft">{label}</p>
      {source && <p className="live-source">{source}</p>}
    </div>
  );
}

export function LivePanel({ eyebrow, title, action, children }) {
  return (
    <section className="live-panel">
      {(eyebrow || title) && (
        <header className="live-panel-head">
          <div>
            {eyebrow && <p className="section-kicker">{eyebrow}</p>}
            {title && (
              <h2 className="mt-2 text-[15px] font-semibold tracking-tight text-ink">{title}</h2>
            )}
          </div>
          {action}
        </header>
      )}
      <div className="live-grid">{children}</div>
    </section>
  );
}

/**
 * A figure that is not yet available still gets a cell — showing "—" with its
 * source is more credible than quietly dropping the row.
 */
export function StatPlaceholder({ label, source, note = '—' }) {
  return (
    <div className="live-cell">
      <p className="live-value text-quiet">{note}</p>
      <p className="mt-2 text-[12px] font-medium text-ink-soft">{label}</p>
      {source && <p className="live-source">{source}</p>}
    </div>
  );
}

/**
 * Current head block, read straight from the RPC.
 *
 * Deliberately not a wagmi hook: the landing page has to render for someone who
 * has not connected a wallet and may never connect one. Pulling in the wallet
 * provider for one number would make the first screen depend on infrastructure
 * the visitor is not using.
 */
export function useBlockHeight(rpcUrl, pollMs = 20_000) {
  const [block, setBlock] = useState(undefined);

  useEffect(() => {
    if (!rpcUrl) return;
    let cancelled = false;

    const read = async () => {
      try {
        const res = await fetch(rpcUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', method: 'eth_blockNumber', params: [], id: 1 }),
          signal: AbortSignal.timeout(8000),
        });
        const json = await res.json();
        if (!cancelled && json?.result) {
          setBlock(Number(BigInt(json.result)));
        }
      } catch {
        // Leave it undefined — the panel shows a placeholder rather than lying.
      }
    };

    read();
    const t = setInterval(read, pollMs);
    return () => { cancelled = true; clearInterval(t); };
  }, [rpcUrl, pollMs]);

  return block;
}

export { useCountUp, formatNumber };
