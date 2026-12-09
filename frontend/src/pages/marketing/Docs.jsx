import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Reveal } from '../../components/marketing/primitives';
import { CHAPTERS } from './docs/chapters';
import './Docs.css';


/**
 * Documentation, as a book.
 *
 * The turn is physical. A leaf of paper hinges on the spine and rotates in 3D:
 * its face shows for the first half of the turn and its reverse for the second.
 * The page underneath is already the destination, and the spine darkens as the
 * leaf passes over it, so the eye reads a turn rather than a swap.
 *
 * One number drives the leaf, progress from 0 to 1, and it lives in a ref. The
 * pointer, the buttons and the keyboard all write to it, so a drag released
 * halfway finishes with the same easing as a click. Progress never goes through
 * React state, so a turn does not re-render the page on every frame.
 *
 * Narrow screens and reduced motion skip the physics and fade the new page in.
 */


const LAST = CHAPTERS.length - 1;
const TURN_MS = 760;      // time for a full 180° turn
const RELEASE_AT = 0.4;   // a released drag past this point completes the turn
const DRAG_SLOP = 8;      // px of movement before a press counts as a drag


const chapterNo = (i) => String(i + 1).padStart(2, '0');
const clamp01 = (v) => Math.min(1, Math.max(0, v));


function useMedia(query) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = () => setMatches(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}


function Arrow({ dir = 'right', size = 13 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden
      className={dir === 'left' ? 'rotate-180' : undefined}
    >
      <path
        d="M3 8h10M9 4l4 4-4 4"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}


/** One page of text: running head, scrolling body, folio. */
function PageContent({ index, plain = false }) {
  const c = CHAPTERS[index];
  return (
    <div className={`dx-inner ${plain ? 'dx-fade' : ''}`}>
      <header className="dx-running">
        <span>INVOXEL · Documentation</span>
        <span className="truncate pl-6">{c.title}</span>
      </header>
      <div className="dx-scroll">
        <article className="dx-prose">{c.body}</article>
      </div>
      <footer className="dx-folio">{chapterNo(index)}</footer>
    </div>
  );
}


/** The title page on the left of every spread. Remounts per chapter. */
function CoverLeft({ index, onNext }) {
  const c = CHAPTERS[index];
  const next = CHAPTERS[index + 1];

  return (
    <aside className="dx-sheet dx-sheet--left">
      <div className="dx-left dx-fade">
        <div className="flex items-start justify-between gap-6">
          <span className="dx-chapter-no" aria-hidden>{chapterNo(index)}</span>
          <p className="pt-2 font-mono text-[10px] uppercase tracking-[0.18em] text-quiet">
            {chapterNo(index)} of {chapterNo(LAST)}
          </p>
        </div>

        <div>
          <h2 className="dx-left-title">{c.title}</h2>
          <span className="dx-ornament" aria-hidden />
          <p className="dx-left-brief">{c.brief}</p>
        </div>

        <div>
          {next ? (
            <button type="button" onClick={onNext} className="dx-up">
              <span className="dx-up-label">Up next</span>
              <span className="dx-up-title">{next.title}</span>
              <Arrow />
            </button>
          ) : (
            <p className="dx-up-label">End of the book</p>
          )}
          <p className="mt-8 font-mono text-[10px] uppercase tracking-[0.18em] text-quiet">
            INVOXEL · Documentation
          </p>
        </div>
      </div>
    </aside>
  );
}


export default function Docs() {
  const [index, setIndex] = useState(0);
  // { dir, to } while a leaf is in motion, otherwise null.
  const [flip, setFlip] = useState(null);

  const reduced = useMedia('(prefers-reduced-motion: reduce)');
  const narrow = useMedia('(max-width: 767px)');
  const plain = reduced || narrow;

  const pageRef = useRef(null);
  const leafRef = useRef(null);
  const shadeRef = useRef(null);
  const rafRef = useRef(0);
  const progress = useRef(0);
  const dirRef = useRef('next');
  const targetRef = useRef(0);
  const busy = useRef(false);
  const drag = useRef(null);
  const suppressClick = useRef(false);

  const isLast = index === LAST;

  // While a leaf is in the air, the page under it is the destination for a
  // forward turn, and the current page for a backward one.
  const shownBase = flip?.dir === 'next' ? flip.to : index;
  const leafFront = flip ? (flip.dir === 'next' ? index : flip.to) : index;


  // ── Animation core ───────────────────────────────────────────────────────


  /** Writes progress to the DOM. Reads only refs, so it is stable. */
  const paint = useCallback(() => {
    const p = progress.current;
    const angle = dirRef.current === 'next' ? -180 * p : -180 * (1 - p);

    if (leafRef.current) {
      leafRef.current.style.transform =
        `perspective(2400px) rotateY(${angle.toFixed(2)}deg)`;
    }
    if (shadeRef.current) {
      // Darkest when the leaf is edge-on at 90°, clear when it lies flat.
      const lift = Math.sin((Math.abs(angle) * Math.PI) / 180);
      shadeRef.current.style.opacity = (lift * 0.9).toFixed(3);
    }
  }, []);

  // Layout effect so the leaf is positioned before the browser paints it.
  useLayoutEffect(() => {
    if (flip) paint();
  }, [flip, paint]);

  useEffect(() => () => {
    cancelAnimationFrame(rafRef.current);
    document.body.style.userSelect = '';
  }, []);


  /** Eases progress toward `target`. Resolves when it arrives. */
  const animate = useCallback((target, msPerTurn) => new Promise((resolve) => {
    cancelAnimationFrame(rafRef.current);
    const from = progress.current;
    const span = Math.abs(target - from);
    if (span < 1e-4) {
      progress.current = target;
      paint();
      resolve();
      return;
    }

    const duration = msPerTurn * span;
    const t0 = performance.now();

    const frame = (now) => {
      const t = Math.min((now - t0) / duration, 1);
      // Ease in and out, the way a sheet of paper actually moves.
      const e = t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
      progress.current = from + (target - from) * e;
      paint();
      if (t < 1) rafRef.current = requestAnimationFrame(frame);
      else resolve();
    };

    rafRef.current = requestAnimationFrame(frame);
  }), [paint]);

  const begin = useCallback((to, dir) => {
    busy.current = true;
    dirRef.current = dir;
    targetRef.current = to;
    progress.current = 0;
    setFlip({ dir, to });
  }, []);

  const endTurn = useCallback(() => {
    progress.current = 0;
    busy.current = false;
    setFlip(null);
  }, []);

  const commit = useCallback((to) => {
    setIndex(to);
    endTurn();
  }, [endTurn]);

  /** Finishes the turn or rolls it back, from wherever progress is now. */
  const settle = useCallback(async (complete) => {
    const to = targetRef.current;
    await animate(complete ? 1 : 0, TURN_MS);
    if (complete) commit(to);
    else endTurn();
  }, [animate, commit, endTurn]);

  const go = useCallback((to, dir) => {
    if (busy.current || to === index || to < 0 || to > LAST) return;
    if (plain) {
      setIndex(to);
      return;
    }
    begin(to, dir);
    settle(true);
  }, [index, plain, begin, settle]);


  // ── Corner drag ──────────────────────────────────────────────────────────


  const onCornerDown = (e) => {
    if (busy.current || isLast || plain) return;
    suppressClick.current = false;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      x: e.clientX,
      w: pageRef.current?.offsetWidth || 600,
      active: false,
    };
    // Stops the browser selecting text while the page is being pulled.
    document.body.style.userSelect = 'none';
  };

  const onCornerMove = (e) => {
    const d = drag.current;
    if (!d) return;

    const dx = d.x - e.clientX; // positive as the pointer moves left
    if (!d.active) {
      if (dx < DRAG_SLOP) return;
      d.active = true;
      begin(index + 1, 'next');
    }

    progress.current = clamp01(dx / (d.w * 0.9));
    paint();
  };

  const onCornerUp = () => {
    const d = drag.current;
    drag.current = null;
    document.body.style.userSelect = '';
    if (!d?.active) return;

    // A drag should not also count as a click when the pointer is released.
    suppressClick.current = true;
    settle(progress.current > RELEASE_AT);
  };

  const onCornerClick = () => {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    go(index + 1, 'next');
  };


  // ── Keyboard ─────────────────────────────────────────────────────────────


  useEffect(() => {
    const onKey = (e) => {
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === 'ArrowRight') go(index + 1, 'next');
      else if (e.key === 'ArrowLeft') go(index - 1, 'prev');
      else if (e.key === 'Home') go(0, 'prev');
      else if (e.key === 'End') go(LAST, 'next');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, index]);


  // ── Render ───────────────────────────────────────────────────────────────


  return (
    <>
      {/* ── Header ──────────────────────────────────────────────────────── */}
      <section className="mx-auto w-full max-w-6xl px-6 pb-10 pt-[136px]">
        <Reveal>
          <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_240px] lg:items-end">
            <div>
              <p className="eyebrow mb-5">Documentation</p>
              <h1 className="display max-w-3xl text-[clamp(2.4rem,5.4vw,3.8rem)] text-ink">
                Everything you need to build on INVOXEL.
              </h1>
              <p className="lede mt-6 max-w-2xl">
                {CHAPTERS.length} chapters, from running it locally to the security
                model and the MCP tools.
              </p>
            </div>

            <dl className="hidden space-y-3 rounded-xl border border-line bg-surface p-5 text-[12px] lg:block">
              {[
                [['→'], 'Next page'],
                [['←'], 'Previous page'],
                [['Home', 'End'], 'First and last'],
              ].map(([keys, label]) => (
                <div key={label} className="flex items-center justify-between gap-4">
                  <dt className="text-quiet">{label}</dt>
                  <dd className="flex gap-1">
                    {keys.map((k) => (
                      <kbd key={k} className="dx-kbd">{k}</kbd>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </Reveal>
      </section>

      {/* ── Chapter tabs, pinned above the book ─────────────────────────── */}
      <nav
        aria-label="Documentation chapters"
        className="sticky top-[72px] z-30 -mx-6 mb-10 border-y border-line bg-canvas/92 px-6 backdrop-blur-md"
      >
        <div className="relative mx-auto flex w-full max-w-6xl gap-1 overflow-x-auto py-3">
          {CHAPTERS.map((c, i) => (
            <button
              key={c.title}
              type="button"
              onClick={() => go(i, i > index ? 'next' : 'prev')}
              aria-current={i === index ? 'page' : undefined}
              className={`shrink-0 whitespace-nowrap rounded-full px-4 py-2 text-[12px] transition-colors ${
                i === index
                  ? 'bg-accent text-accent-ink'
                  : 'text-quiet hover:bg-inset hover:text-ink'
              }`}
            >
              <span className="mr-2 font-mono text-[10px] opacity-70">{chapterNo(i)}</span>
              {c.title}
            </button>
          ))}
        </div>
        <div aria-hidden className="absolute inset-x-0 bottom-0 h-px bg-line">
          <div
            className="h-full bg-accent transition-[width] duration-500 ease-out"
            style={{ width: `${((index + 1) / CHAPTERS.length) * 100}%` }}
          />
        </div>
      </nav>

      {/* ── The book ────────────────────────────────────────────────────── */}
      <section className="mx-auto w-full max-w-6xl px-6 pb-8">
        <Reveal>
          <div className="dx-book">
            <div className="dx-board">
              <div className="dx-spread">
                <CoverLeft
                  key={index}
                  index={index}
                  onNext={() => go(index + 1, 'next')}
                />

                <section ref={pageRef} className="dx-sheet dx-sheet--right">
                  <PageContent key={shownBase} index={shownBase} plain={plain} />

                  {flip && <div ref={shadeRef} className="dx-shade" aria-hidden />}

                  {flip && (
                    <div ref={leafRef} className="dx-leaf" aria-hidden>
                      <div className="dx-face dx-face--front">
                        <PageContent index={leafFront} />
                      </div>
                      <div className="dx-face dx-face--back">
                        <div className="dx-verso" />
                      </div>
                    </div>
                  )}

                  {!isLast && (
                    <button
                      type="button"
                      className="dx-corner"
                      aria-label="Turn the page. Drag, or press to go on."
                      onPointerDown={onCornerDown}
                      onPointerMove={onCornerMove}
                      onPointerUp={onCornerUp}
                      onPointerCancel={onCornerUp}
                      onClick={onCornerClick}
                    />
                  )}
                </section>
              </div>

              <div className="dx-spine" aria-hidden />
            </div>
          </div>
        </Reveal>

        <p className="mt-5 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-[11px] text-quiet">
          <span className="hidden md:inline">Drag the bottom-right corner to turn the page</span>
          <span className="hidden md:inline" aria-hidden>·</span>
          <span>← → to turn</span>
          <span aria-hidden>·</span>
          <span>Home / End to jump</span>
        </p>

        {/* ── Controls ──────────────────────────────────────────────────── */}
        <div className="mx-auto mt-8 flex max-w-[1100px] items-center justify-between gap-4">
          <button
            type="button"
            className="btn-ghost"
            disabled={index === 0}
            onClick={() => go(index - 1, 'prev')}
          >
            <Arrow dir="left" />
            Previous
          </button>

          <div className="flex items-center gap-1.5">
            {CHAPTERS.map((c, i) => (
              <button
                key={c.title}
                type="button"
                aria-label={`Go to ${c.title}`}
                aria-current={i === index ? 'step' : undefined}
                onClick={() => go(i, i > index ? 'next' : 'prev')}
                className={`dx-dot ${i === index ? 'is-active' : ''}`}
              />
            ))}
          </div>

          {isLast ? (
            <Link to="/app/dashboard" className="btn-primary">
              Open the app
              <Arrow />
            </Link>
          ) : (
            <button type="button" className="btn-primary" onClick={() => go(index + 1, 'next')}>
              Next
              <Arrow />
            </button>
          )}
        </div>

        <p aria-live="polite" className="sr-only">
          Chapter {chapterNo(index)} of {chapterNo(LAST)}: {CHAPTERS[index].title}
        </p>
      </section>
    </>
  );
}