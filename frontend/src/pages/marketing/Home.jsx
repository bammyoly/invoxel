import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

import { Reveal } from '../../components/marketing/primitives';
import {
  LivePanel, StatBlock, StatPlaceholder, useBlockHeight,
} from '../../components/marketing/LivePanel';
import {
  INVOICE_ROUTER_ADDRESS, TUSD8_ADDRESS, RPC_URL, explorerAddress, EXPLORER_URL,
} from '../../contracts';
import { apiStats } from '../../lib/api';


// ── Content ─────────────────────────────────────────────────────────────────


const STEPS = [
  {
    n: '01',
    title: 'Issue it',
    body: 'Name who owes you, set an amount or line items, choose a deadline. Single or itemized — up to fifty lines.',
    detail: 'The invoice is a single transaction. Itemized invoices store each line on-chain, so the payer can settle them one at a time.',
    fn: 'createSingleInvoice',
  },
  {
    n: '02',
    title: 'Send one link',
    body: 'Every invoice gets a shareable URL and a QR code. No account, no sign-up — your client opens it and sees exactly what is owed.',
    detail: 'The creation event carries the invoice id. The link is /app/pay/<id>, and the QR code encodes that same URL.',
    fn: 'SingleInvoiceCreated · MultiInvoiceCreated',
  },
  {
    n: '03',
    title: 'They pay in one step',
    body: 'Your client approves the amount with a single signature. Nothing else leaves their wallet — no fee on top, and no other token to buy first.',
    detail: 'The payer signs EIP-712 typed data for tUSD8 (EIP-3009). Their wallet sends no transaction, and the signature covers the recipient, the amount, and a validity window.',
    fn: 'payWithAuthorization',
  },
  {
    n: '04',
    title: 'It closes itself',
    body: 'Itemized invoices stay open until the last line clears, then settle automatically. Overdue ones report as expired with no transaction at all.',
    detail: 'When the last line is paid, the invoice closes. Past its deadline it can no longer be paid and reports as expired.',
    fn: 'markExpired',
  },
];


const LIFECYCLE = [
  { key: 'draft', label: 'Draft', color: 'var(--quiet)', note: 'Who owes you, how much, and by when. Nothing is recorded yet.' },
  { key: 'issued', label: 'Issued', color: 'var(--accent)', note: 'The invoice is recorded. The link and QR code now work for your client.' },
  { key: 'signed', label: 'Signed', color: 'var(--warn)', note: 'Your client approves the amount with one signature. Nothing else leaves their wallet.' },
  { key: 'paid', label: 'Settled', color: 'var(--ok)', note: 'The payment goes through. The invoice closes and records how it was paid.' },
];


// Illustrative only. Not read from the chain.
const DEMO = { id: 'INV-0142', title: 'Design work — November', amount: 1250, bill: '0x9f3a…c21' };


const RAILS = [
  {
    key: 'AUTHORIZATION',
    label: 'Gasless',
    tone: 'text-accent',
    flow: ['Client signs', 'Relayer submits', 'Invoice settles'],
    signatures: '1',
    payerTxs: '0',
    gas: 'Relayer covers it',
    allowance: 'None is created',
    note: 'The payer signs an EIP-3009 authorization for the invoice amount. Their wallet sends nothing, so there is no fee to cover and no other token to hold.',
  },
  {
    key: 'PERMIT',
    label: 'Permit',
    tone: 'text-ok',
    flow: ['Client signs permit', 'Client submits payment', 'Invoice settles'],
    signatures: '1',
    payerTxs: '1',
    gas: 'Payer, once',
    allowance: 'Used by the payment',
    note: 'One signature sets the allowance and one transaction spends it, so nothing is left open afterwards.',
  },
  {
    key: 'DIRECT',
    label: 'Direct',
    tone: 'text-quiet',
    flow: ['Client approves the token', 'Client pays invoice', 'Invoice settles'],
    signatures: '0',
    payerTxs: '2',
    gas: 'Payer, twice',
    allowance: 'Stays open unless approved exactly',
    note: 'The classic approve-then-pay flow. It works everywhere, but costs two transactions and can leave an allowance behind.',
  },
];


const SIDES = [
  {
    role: 'For the issuer',
    title: 'Getting paid shouldn’t need a tutorial.',
    cta: 'Issue an invoice',
    to: '/app/create',
    points: [
      'Send one link. Your client needs no account, and nothing to buy first.',
      'Itemized invoices settle line by line, or in one go.',
      'Deadlines are enforced by the contract, not by chasing anyone.',
      'Export a statement with every transaction reference already attached.',
    ],
  },
  {
    role: 'For the payer',
    title: 'Pay what you owe. Nothing more.',
    cta: 'Open a payment link',
    to: '/app/pay',
    points: [
      'Three ways to pay: one signature, one transaction, or plain approval.',
      'The one-signature path costs you nothing extra — the invoice amount is all that leaves your wallet.',
      'No allowance is left sitting open afterwards.',
      'Scan a QR code instead of pasting anything.',
    ],
  },
];


const PROBLEMS = [
  ['The step before the payment', 'Before a new client can pay you, they have to buy a completely different token just to cover the network fee. Most of them give up there — not at the price, at the setup.'],
  ['The two-step', 'Approve, then pay. Two wallet popups for one payment, and an allowance left open afterwards that nobody revokes.'],
  ['No reconciliation', 'A block explorer tells you a transfer happened. It does not tell you it settled invoice 42, or which of four lines it closed.'],
  ['No ceiling for software', 'Give an integration a signing key and it can do anything you can. Most are one leaked credential from an unbounded drain.'],
];


// Illustrative transcript of an agent hitting its cap. Not a recording.
const TRANSCRIPT = [
  { kind: 'cmd', text: 'create_invoice recipient=0x9f…c21 amount=12.00 tUSD8' },
  { kind: 'ok', text: 'within cap · 12.00 of 50.00 daily · created invoice #142' },
  { kind: 'cmd', text: 'create_invoice recipient=0x9f…c21 amount=45.00 tUSD8' },
  { kind: 'refuse', text: 'refused · 45.00 would exceed the 50.00 daily cap (12.00 used) · nothing was created or paid' },
  { kind: 'note', text: 'the agent can lower the amount or wait for the window to reset. Nothing is retried blindly.' },
];


const TOOLS = [
  ['create_invoice', 'capped'],
  ['create_itemized_invoice', 'capped, on the total'],
  ['pay_invoice', 'capped · gasless'],
  ['quote_payment', 'read-only'],
  ['get_balance', 'read-only · shows allowance'],
];


const CONTRACTS = [
  {
    role: 'InvoiceRouter',
    name: 'Invoice lifecycle and settlement',
    desc: 'Single and itemized invoices, three settlement rails, per-line accounting. Compiled for Shanghai at 200 optimizer runs with viaIR.',
    address: INVOICE_ROUTER_ADDRESS,
  },
  {
    role: 'tUSD8',
    name: 'The settlement token',
    desc: 'A Circle FiatToken V2 fork at six decimals. Its EIP-712 domain and all three typehashes match the canonical definitions byte for byte, so signing needs no vendor quirks.',
    address: TUSD8_ADDRESS,
  },
];


// ── Hooks ───────────────────────────────────────────────────────────────────


function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  return reduced;
}


/** Live visibility, so off-screen animation can pause. */
function useVisible(threshold = 0.35) {
  const ref = useRef(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const io = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { threshold });
    io.observe(el);
    return () => io.disconnect();
  }, [threshold]);
  return [ref, visible];
}


/** Writes the pointer position into CSS variables. No re-renders on move. */
function useSpotlight() {
  const ref = useRef(null);
  const onPointerMove = useCallback((e) => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    el.style.setProperty('--mx', `${e.clientX - r.left}px`);
    el.style.setProperty('--my', `${e.clientY - r.top}px`);
  }, []);
  return { ref, onPointerMove };
}


/** Subtle 3D tilt that follows the pointer. Disabled when motion is reduced. */
function useTilt(enabled, max = 5) {
  const ref = useRef(null);
  const onPointerMove = useCallback((e) => {
    const el = ref.current;
    if (!el || !enabled) return;
    const r = el.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width - 0.5;
    const py = (e.clientY - r.top) / r.height - 0.5;
    el.style.transform =
      `perspective(1200px) rotateX(${(-py * max).toFixed(2)}deg) rotateY(${(px * max).toFixed(2)}deg)`;
  }, [enabled, max]);
  const onPointerLeave = useCallback(() => {
    if (ref.current) ref.current.style.transform = '';
  }, []);
  return { ref, onPointerMove, onPointerLeave };
}


/** Eases a number toward a target. Keeps track of the live value so an interrupted tween starts from where it is. */
function useTween(target, duration = 800) {
  const [value, setValue] = useState(target);
  const currentRef = useRef(target);

  useEffect(() => {
    const from = currentRef.current;
    if (duration === 0 || from === target) {
      currentRef.current = target;
      setValue(target);
      return undefined;
    }
    let raf = 0;
    const start = performance.now();
    const step = (now) => {
      const t = Math.min((now - start) / duration, 1);
      const eased = 1 - Math.pow(1 - t, 3);
      const v = from + (target - from) * eased;
      currentRef.current = v;
      setValue(v);
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, duration]);

  return value;
}


function useCopy() {
  const [copied, setCopied] = useState(null);
  const copy = useCallback(async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(text);
      setTimeout(() => setCopied((c) => (c === text ? null : c)), 1600);
    } catch {
      /* Clipboard blocked: the address is still visible and selectable. */
    }
  }, []);
  return [copied, copy];
}


// ── Small components ────────────────────────────────────────────────────────


/** Reading-progress line along the top of the page. */
function ScrollProgress() {
  const ref = useRef(null);

  useEffect(() => {
    let raf = 0;
    const update = () => {
      raf = 0;
      const el = document.documentElement;
      const max = el.scrollHeight - el.clientHeight;
      const p = max > 0 ? el.scrollTop / max : 0;
      if (ref.current) ref.current.style.transform = `scaleX(${p})`;
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <div
      ref={ref}
      aria-hidden
      className="pointer-events-none fixed inset-x-0 top-0 z-50 h-[2px] origin-left bg-accent"
      style={{ transform: 'scaleX(0)' }}
    />
  );
}


/** A panel whose surface lights up under the cursor. */
function SpotlightCard({ className = '', children }) {
  const { ref, onPointerMove } = useSpotlight();
  return (
    <div ref={ref} onPointerMove={onPointerMove} className={`group relative overflow-hidden ${className}`}>
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-500 group-hover:opacity-100"
        style={{
          background:
            'radial-gradient(360px circle at var(--mx, 50%) var(--my, 50%), var(--accent-soft), transparent 70%)',
        }}
      />
      <div className="relative h-full">{children}</div>
    </div>
  );
}


// ── Hero: animated invoice lifecycle ────────────────────────────────────────


function LifecycleDemo({ reduced }) {
  const [index, setIndex] = useState(0);
  const [hold, setHold] = useState(false);
  const tilt = useTilt(!reduced);

  const current = reduced ? LIFECYCLE.length - 1 : index;
  const stage = LIFECYCLE[current];
  const paid = useTween(current >= 3 ? DEMO.amount : 0, reduced ? 0 : 900);

  useEffect(() => {
    if (reduced || hold) return undefined;
    const t = setTimeout(
      () => setIndex((i) => (i + 1) % LIFECYCLE.length),
      index === LIFECYCLE.length - 1 ? 4200 : 2400
    );
    return () => clearTimeout(t);
  }, [index, hold, reduced]);

  const fmt = (n) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  return (
    <div className="relative">
      {/* Soft glow behind the card. Decorative only. */}
      <div
        aria-hidden
        className="pointer-events-none absolute -inset-8 -z-10 rounded-[2.5rem] blur-3xl"
        style={{ background: 'radial-gradient(closest-side, var(--accent-soft), transparent)' }}
      />

      <div
        ref={tilt.ref}
        onPointerMove={tilt.onPointerMove}
        onPointerEnter={() => setHold(true)}
        onPointerLeave={() => { setHold(false); tilt.onPointerLeave(); }}
        role="region"
        aria-label="Example invoice moving through its lifecycle"
        className="rounded-2xl border border-line bg-surface p-6 shadow-sm transition-transform duration-300 ease-out md:p-7"
      >
        <div className="flex items-center justify-between gap-4">
          <p className="font-mono text-[11px] text-quiet">{DEMO.id} · single</p>
          <span
            key={stage.key}
            className="invx-fade-up flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.15em]"
            style={{ color: stage.color }}
          >
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: stage.color }} />
            {stage.label}
          </span>
        </div>

        <p className="mt-5 text-[15px] text-ink">{DEMO.title}</p>
        <p className="mt-1 font-mono text-[11px] text-quiet">Bill to {DEMO.bill}</p>

        <p className="mt-6 text-[10px] uppercase tracking-[0.15em] text-quiet">Amount due</p>
        <p className="mt-1 font-mono text-4xl tabular-nums text-ink">
          {fmt(DEMO.amount)} <span className="text-base text-quiet">tUSD8</span>
        </p>

        <div className="mt-4 h-1.5 overflow-hidden bg-inset">
          <div
            className="h-full"
            style={{ width: `${(paid / DEMO.amount) * 100}%`, background: 'var(--ok)' }}
          />
        </div>
        <p className="mt-2 text-[11px] tabular-nums text-quiet">Settled {fmt(paid)} tUSD8</p>

        <p key={stage.key} className="invx-fade-up mt-6 min-h-[3.25rem] text-[13px] leading-relaxed text-ink-soft">
          {stage.note}
        </p>

        <div className="mt-6 grid grid-cols-2 gap-3 text-[11px]">
          <div className="border border-line bg-inset p-3">
            <p className="text-quiet">What you pay in fees</p>
            <p className="mt-1 font-mono text-ink">0</p>
          </div>
          <div className="border border-line bg-inset p-3">
            <p className="text-quiet">Who covers them</p>
            <p className="mt-1 font-mono text-ink">
              {current < 2 ? '—' : current === 2 ? 'Relayer, on submit' : 'Relayer'}
            </p>
          </div>
        </div>

        <div className="mt-6 flex gap-1.5" role="group" aria-label="Lifecycle stage">
          {LIFECYCLE.map((s, i) => (
            <button
              key={s.key}
              type="button"
              aria-pressed={i === current}
              onClick={() => setIndex(i)}
              className="group flex-1 py-2 text-left"
            >
              <span className="block h-1 overflow-hidden bg-line">
                <span
                  className="block h-full transition-[width] duration-500 ease-out"
                  style={{ width: i <= current ? '100%' : '0%', background: s.color }}
                />
              </span>
              <span
                className={`mt-2 block font-mono text-[10px] uppercase tracking-[0.12em] transition-colors ${
                  i === current ? 'text-ink' : 'text-quiet group-hover:text-ink-soft'
                }`}
              >
                {s.label}
              </span>
            </button>
          ))}
        </div>
      </div>

      <p className="mt-4 text-[10px] text-quiet">
        Illustrative invoice. Hover to pause, or pick a stage.
      </p>
    </div>
  );
}


// ── Payer rails ─────────────────────────────────────────────────────────────


function RailExplorer() {
  const [i, setI] = useState(0);
  const rail = RAILS[i];

  return (
    <div className="panel mt-8 p-6 md:p-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="section-kicker">The payer’s view</p>
          <h3 className="mt-2 text-[18px] font-semibold tracking-tight text-ink">
            Three ways to settle, and who pays for each
          </h3>
        </div>

        <div role="group" aria-label="Settlement rail" className="flex gap-1 rounded-full border border-line bg-inset p-1">
          {RAILS.map((r, idx) => (
            <button
              key={r.key}
              type="button"
              aria-pressed={idx === i}
              onClick={() => setI(idx)}
              className={`rounded-full px-4 py-1.5 text-[12px] transition-colors ${
                idx === i ? 'bg-accent-soft text-accent' : 'text-quiet hover:text-ink-soft'
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      <ol key={rail.key} className="mt-8 grid gap-3 md:grid-cols-3">
        {rail.flow.map((f, n) => (
          <li
            key={`${rail.key}-${n}`}
            className="invx-fade-up border border-line bg-inset p-4"
            style={{ animationDelay: `${n * 90}ms` }}
          >
            <p className="font-mono text-[10px] text-quiet">0{n + 1}</p>
            <p className={`mt-2 text-[12.5px] ${rail.tone}`}>{f}</p>
          </li>
        ))}
      </ol>

      <dl className="mt-6 grid grid-cols-2 gap-px overflow-hidden border border-line bg-line md:grid-cols-4">
        {[
          ['Payer signatures', rail.signatures],
          ['Payer transactions', rail.payerTxs],
          ['Fees paid by', rail.gas],
          ['Allowance afterwards', rail.allowance],
        ].map(([k, v]) => (
          <div key={k} className="bg-surface p-4">
            <dt className="text-[10px] uppercase tracking-[0.12em] text-quiet">{k}</dt>
            <dd className="mt-2 text-[13px] text-ink">{v}</dd>
          </div>
        ))}
      </dl>

      <p className="mt-5 text-[12.5px] leading-relaxed text-quiet">{rail.note}</p>
    </div>
  );
}


// ── How it settles: keyboard-driven stepper ─────────────────────────────────


function SettlementStepper({ steps, reduced }) {
  const [active, setActive] = useState(0);
  const [picked, setPicked] = useState(false);
  const [viewRef, visible] = useVisible(0.4);
  const tabRefs = useRef([]);

  const autoplay = visible && !picked && !reduced;

  useEffect(() => {
    if (!autoplay) return undefined;
    const t = setTimeout(() => setActive((i) => (i + 1) % steps.length), 5500);
    return () => clearTimeout(t);
  }, [active, autoplay, steps.length]);

  const choose = (i) => {
    setPicked(true);
    setActive(i);
  };

  const onKeyDown = (e) => {
    const last = steps.length - 1;
    let next = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = active === last ? 0 : active + 1;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = active === 0 ? last : active - 1;
    if (e.key === 'Home') next = 0;
    if (e.key === 'End') next = last;
    if (next === null) return;
    e.preventDefault();
    choose(next);
    tabRefs.current[next]?.focus();
  };

  const step = steps[active];

  return (
    <div ref={viewRef} className="grid gap-8 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
      <div role="tablist" aria-orientation="vertical" className="flex flex-col gap-2" onKeyDown={onKeyDown}>
        {steps.map((s, i) => {
          const on = i === active;
          return (
            <button
              key={s.n}
              ref={(el) => { tabRefs.current[i] = el; }}
              type="button"
              role="tab"
              id={`settle-tab-${i}`}
              aria-selected={on}
              aria-controls="settle-panel"
              tabIndex={on ? 0 : -1}
              onClick={() => choose(i)}
              className={`relative overflow-hidden border px-5 py-4 text-left transition-colors ${
                on ? 'border-accent/30 bg-accent-soft' : 'border-line hover:bg-inset'
              }`}
            >
              <span className="flex items-baseline gap-4">
                <span className={`font-mono text-[11px] ${on ? 'text-accent' : 'text-quiet'}`}>{s.n}</span>
                <span className={`text-[14px] font-medium ${on ? 'text-ink' : 'text-ink-soft'}`}>{s.title}</span>
              </span>

              {on && (
                <span
                  key={`${active}-${autoplay}`}
                  aria-hidden
                  className="absolute bottom-0 left-0 h-[2px] bg-accent"
                  style={{
                    animation: autoplay ? 'invx-progress 5.5s linear forwards' : 'none',
                    width: autoplay ? undefined : '100%',
                  }}
                />
              )}
            </button>
          );
        })}
      </div>

      <div
        id="settle-panel"
        role="tabpanel"
        aria-labelledby={`settle-tab-${active}`}
        key={step.n}
        className="invx-fade-up panel flex flex-col justify-between p-8"
      >
        <div>
          <p className="section-kicker">Step {step.n}</p>
          <h3 className="mt-3 text-[22px] font-semibold tracking-tight text-ink">{step.title}</h3>
          <p className="mt-4 text-[14px] leading-relaxed text-ink-soft">{step.body}</p>
          <p className="mt-4 text-[12.5px] leading-relaxed text-quiet">{step.detail}</p>
        </div>

        <div className="mt-8 flex flex-wrap items-center justify-between gap-4 border-t border-line pt-5">
          <code className="text-[11.5px] text-accent">{step.fn}</code>
          <div className="flex gap-1.5" aria-hidden>
            {steps.map((_, i) => (
              <span key={i} className={`h-1 w-5 ${i === active ? 'bg-accent' : 'bg-line-strong'}`} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}


// ── For software: typed transcript ──────────────────────────────────────────


const LINE_STYLE = {
  cmd: { prefix: '>', tone: 'text-accent', text: 'text-ink' },
  ok: { prefix: '✓', tone: 'text-ok', text: 'text-ink-soft' },
  refuse: { prefix: '✕', tone: 'text-bad', text: 'text-bad' },
  note: { prefix: '·', tone: 'text-quiet', text: 'text-quiet' },
};


function AgentConsole({ reduced }) {
  const [ref, visible] = useVisible(0.35);
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (reduced) {
      setCount(TRANSCRIPT.length);
      return undefined;
    }
    if (!visible || count >= TRANSCRIPT.length) return undefined;
    const t = setTimeout(() => setCount((c) => c + 1), count === 0 ? 300 : 900);
    return () => clearTimeout(t);
  }, [visible, count, reduced]);

  return (
    <div ref={ref} className="overflow-hidden rounded-2xl border border-line bg-inset">
      <div className="flex items-center justify-between border-b border-line px-5 py-3">
        <div className="flex items-center gap-1.5" aria-hidden>
          <span className="h-2 w-2 rounded-full bg-line-strong" />
          <span className="h-2 w-2 rounded-full bg-line-strong" />
          <span className="h-2 w-2 rounded-full bg-line-strong" />
        </div>
        <p className="font-mono text-[10px] uppercase tracking-[0.15em] text-quiet">
          agent · transcript · illustrative
        </p>
      </div>

      <ol className="space-y-2.5 p-5 font-mono text-[11.5px] leading-relaxed" aria-live="polite">
        {TRANSCRIPT.slice(0, count).map((line, idx) => {
          const s = LINE_STYLE[line.kind];
          return (
            <li key={idx} className="invx-fade-up flex gap-3">
              <span className={`w-3 shrink-0 ${s.tone}`} aria-hidden>{s.prefix}</span>
              <span className={s.text}>{line.text}</span>
            </li>
          );
        })}
        {count < TRANSCRIPT.length && (
          <li aria-hidden className="invx-caret h-3.5 w-2 bg-accent" />
        )}
      </ol>
    </div>
  );
}


// ── Contracts ───────────────────────────────────────────────────────────────


function ContractCard({ c }) {
  const [copied, copy] = useCopy();
  const isCopied = copied === c.address;

  return (
    <SpotlightCard className="contract-card">
      <p className="contract-role">{c.role}</p>
      <h3 className="contract-name">{c.name}</h3>
      <p className="contract-desc">{c.desc}</p>

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <a
          href={explorerAddress(c.address)}
          target="_blank"
          rel="noreferrer"
          className="contract-link"
        >
          {c.address}
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden>
            <path d="M6 3h7v7M13 3L4 12" stroke="currentColor" strokeWidth="1.5"
                  strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </a>
        <button
          type="button"
          onClick={() => copy(c.address)}
          aria-label={`Copy ${c.role} address`}
          className="border border-line px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.12em] text-quiet transition-colors hover:text-ink"
        >
          {isCopied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </SpotlightCard>
  );
}


// ── Page ────────────────────────────────────────────────────────────────────


export default function Home() {
  const [stats, setStats] = useState(null);
  const block = useBlockHeight(RPC_URL);
  const reduced = usePrefersReducedMotion();
  const hero = useSpotlight();

  useEffect(() => {
    let live = true;
    apiStats()
      .then((s) => { if (live) setStats(s); })
      .catch(() => { if (live) setStats(null); });
    return () => { live = false; };
  }, []);

  const settled = stats ? Number(stats.totalSettled) : 0;

  return (
    <>
      <ScrollProgress />

      {/* ── Hero ─────────────────────────────────────────────────────────── */}
      <section
        ref={hero.ref}
        onPointerMove={hero.onPointerMove}
        className="relative overflow-hidden"
      >
        {/* Faint grid, faded toward the bottom. */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0"
          style={{
            backgroundImage:
              'linear-gradient(var(--line) 1px, transparent 1px), linear-gradient(90deg, var(--line) 1px, transparent 1px)',
            backgroundSize: '56px 56px',
            maskImage: 'radial-gradient(ellipse 70% 60% at 50% 0%, black, transparent)',
            WebkitMaskImage: 'radial-gradient(ellipse 70% 60% at 50% 0%, black, transparent)',
            opacity: 0.45,
          }}
        />
        {/* Light that follows the pointer. */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              'radial-gradient(640px circle at var(--mx, 75%) var(--my, 25%), var(--accent-soft), transparent 70%)',
          }}
        />

        <div className="relative mx-auto grid w-full max-w-6xl items-center gap-14 px-6 pb-24 pt-24 lg:grid-cols-[1.05fr_0.95fr]">
          <div className="text-left">
            <Reveal>
              <p className="section-kicker flex items-center gap-2">
                <span className="invx-pulse inline-block h-1.5 w-1.5 rounded-full bg-ok" aria-hidden />
                Stablecoin invoicing on QDay Aevum
              </p>
            </Reveal>

            <Reveal delay={80}>
              <h1 className="hero-title mt-6">
                Invoices that settle <em>themselves</em>.
              </h1>
            </Reveal>

            <Reveal delay={150}>
              <p className="hero-sub">
                By chat, by agent, or by one signature.
                <br />
                Your client signs once and pays no gas. Agents stay inside the
                spending caps you set. Nothing to chase.
              </p>
            </Reveal>

            <Reveal delay={210}>
              <div className="hero-cta justify-start">
                <Link to="/app/create" className="btn-primary group">
                  Issue an invoice
                  <svg
                    className="transition-transform duration-300 group-hover:translate-x-0.5"
                    width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden
                  >
                    <path d="M3 8h10M9 4l4 4-4 4" stroke="currentColor" strokeWidth="1.7"
                          strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </Link>
                <Link to="/app/pay" className="btn-ghost">Settle one</Link>
              </div>
            </Reveal>

            <Reveal delay={260}>
              <p className="hero-note">
                <span className="chip chip-ok">Live on Aevum testnet</span>
                <span>Settled in a 6-decimal stablecoin</span>
              </p>
            </Reveal>
          </div>

          <Reveal delay={200}>
            <LifecycleDemo reduced={reduced} />
          </Reveal>
        </div>
      </section>

      {/* ── Live data ────────────────────────────────────────────────────── */}
      <section className="mx-auto w-full max-w-6xl px-6 pb-24">
        <Reveal>
          <LivePanel
            eyebrow="On chain right now"
            title="Indexed from the contract, not curated"
            action={
              <a href={EXPLORER_URL} target="_blank" rel="noreferrer" className="btn-ghost btn-sm">
                Block explorer
              </a>
            }
          >
            <StatBlock
              value={stats?.totalInvoices ?? 0}
              label="Invoices indexed"
              source={<>Read live: <code>SingleInvoiceCreated</code> and <code>MultiInvoiceCreated</code></>}
            />
            <StatBlock
              value={settled}
              decimals={settled % 1 === 0 ? 0 : 2}
              suffix="tUSD8"
              label="Settled on-chain"
              source={<>Read live: <code>InvoicePaid</code> totals on InvoiceRouter</>}
            />
            <StatBlock
              value={stats?.gaslessSharePct ?? 0}
              suffix="%"
              label="Settled with no network fee from the payer"
              source="Every settlement records which rail it used"
            />
            {block !== undefined ? (
              <StatBlock
                value={block}
                label="Latest block"
                source={<><code>eth_blockNumber</code> · QDay Aevum · 44005</>}
              />
            ) : (
              <StatPlaceholder label="Latest block" source={<code>eth_blockNumber</code>} />
            )}
          </LivePanel>
        </Reveal>

        <Reveal delay={120}>
          <p className="mt-5 text-[11px] leading-relaxed text-quiet">
            Nothing on this page is written by hand. The figures come from the same
            indexer that serves the app.
          </p>
        </Reveal>
      </section>

      {/* ── The problem ──────────────────────────────────────────────────── */}
      <section className="section pt-4">
        <Reveal>
          <div className="section-head">
            <p className="section-kicker">The problem</p>
            <h2 className="section-title">Getting paid is harder than the payment.</h2>
            <p className="section-lede">
              Sending the money is one call. Everything around it — the token your
              client doesn’t hold, the two-step approval that confuses them, the
              reconciliation nobody can do afterwards — is what actually loses the
              money.
            </p>
          </div>
        </Reveal>

        <div className="steps">
          {PROBLEMS.map(([title, body], i) => (
            <Reveal key={title} delay={i * 70} className="h-full">
              <SpotlightCard className="step">
                <p className="step-no">//</p>
                <h3 className="step-title">{title}</h3>
                <p className="step-body">{body}</p>
              </SpotlightCard>
            </Reveal>
          ))}
        </div>
      </section>

      {/* ── Two sides ────────────────────────────────────────────────────── */}
      <section className="section pt-6">
        <Reveal>
          <div className="section-head">
            <p className="section-kicker">One invoice, two sides</p>
            <h2 className="section-title">Whichever side you are on.</h2>
          </div>
        </Reveal>

        <div className="split">
          {SIDES.map((side, i) => (
            <Reveal key={side.role} delay={i * 110} className="h-full">
              <SpotlightCard className="split-card">
                <p className="split-role">{side.role}</p>
                <h3 className="split-title">{side.title}</h3>
                <ul className="split-list">
                  {side.points.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
                <Link to={side.to} className="btn-primary group mt-7">
                  {side.cta}
                  <svg
                    className="transition-transform duration-300 group-hover:translate-x-0.5"
                    width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden
                  >
                    <path d="M3 8h10M9 4l4 4-4 4" stroke="currentColor" strokeWidth="1.7"
                          strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </Link>
              </SpotlightCard>
            </Reveal>
          ))}
        </div>

        <Reveal>
          <RailExplorer />
        </Reveal>
      </section>

      {/* ── How it settles ───────────────────────────────────────────────── */}
      <section className="section pt-6">
        <Reveal>
          <div className="section-head">
            <p className="section-kicker">How an invoice settles</p>
            <h2 className="section-title">Four steps, and the contract does the rest.</h2>
            <p className="section-lede">
              Each one is a permissionless call. Nothing here needs a keeper, a
              relayer whitelist, or an oracle.
            </p>
          </div>
        </Reveal>

        <Reveal>
          <SettlementStepper steps={STEPS} reduced={reduced} />
        </Reveal>
      </section>

      {/* ── For software ─────────────────────────────────────────────────── */}
      <section className="section pt-6">
        <div className="split items-start">
          <Reveal>
            <div className="section-head">
              <p className="section-kicker">Built for software too</p>
              <h2 className="section-title">An agent that can spend, with a ceiling it cannot argue with.</h2>
              <p className="section-lede">
                INVOXEL ships a Claude MCP server and a Telegram bot on the same
                API. Both act through a capped key — never a signing key.
              </p>
            </div>

            <ul className="split-list">
              <li>Caps are checked server-side against a hashed key and a rolling daily counter. An injected agent hits the same wall as an honest one.</li>
              <li>The agent never holds a key. What it holds is a token authorising capped intent.</li>
              <li>Every action — including every refusal — is recorded and mirrored to Telegram.</li>
              <li>Revoke one key, or delete the server’s signing copy outright.</li>
            </ul>

            <div className="hero-cta justify-start">
              <Link to="/protocol" className="btn-ghost">How the security model works</Link>
            </div>
          </Reveal>

          <Reveal delay={130}>
            <div className="space-y-5">
              <AgentConsole reduced={reduced} />

              <div className="rounded-2xl border border-line bg-surface p-6">
                <p className="section-kicker">Nine tools, one ceiling</p>
                <div className="mt-5 space-y-2.5">
                  {TOOLS.map(([name, tag]) => (
                    <div
                      key={name}
                      className="flex items-center justify-between gap-4 rounded-xl border border-line bg-inset px-4 py-3 transition-colors hover:border-line-strong"
                    >
                      <code className="text-[11.5px] text-ink">{name}</code>
                      <span className="text-[10px] uppercase tracking-[0.12em] text-quiet">{tag}</span>
                    </div>
                  ))}
                  <p className="pt-1 text-center text-[10px] uppercase tracking-[0.15em] text-quiet">
                    + 4 more
                  </p>
                </div>

                <p className="mt-6 text-[11.5px] leading-relaxed text-quiet">
                  A refusal tells the agent what did <em className="text-ink">not</em> happen —
                  “nothing was created or paid” — and what would change it. An agent
                  that cannot tell a block from a partial success retries blindly.
                </p>
              </div>
            </div>
          </Reveal>
        </div>
      </section>

      {/* ── Contracts ────────────────────────────────────────────────────── */}
      <section className="section pt-6">
        <Reveal>
          <div className="section-head">
            <p className="section-kicker">Built on Aevum, not next to it</p>
            <h2 className="section-title">Two contracts, and nothing hidden behind them.</h2>
            <p className="section-lede">
              INVOXEL adds invoicing on top of the network’s own token. The
              settlement asset, its signature schemes and its domain are all the
              ones already deployed — verified byte for byte before we wrote a
              line against them.
            </p>
          </div>
        </Reveal>

        <div className="contract-grid">
          {CONTRACTS.map((c, i) => (
            <Reveal key={c.role} delay={i * 110} className="h-full">
              <ContractCard c={c} />
            </Reveal>
          ))}
        </div>
      </section>

      {/* ── Close ────────────────────────────────────────────────────────── */}
      <section className="mx-auto w-full max-w-6xl px-6 pb-28 pt-8">
        <Reveal>
          <SpotlightCard className="rounded-2xl border border-line bg-surface px-8 py-16 text-center sm:px-16">
            <div className="mx-auto mb-10 h-px w-24 bg-accent" />
            <h2 className="display mx-auto max-w-2xl text-[clamp(1.95rem,4.4vw,3.05rem)] text-ink">
              Bill your next client.
            </h2>
            <p className="mx-auto mt-5 max-w-lg text-[15px] leading-relaxed text-quiet">
              It runs on testnet, so you can watch the whole loop in about a
              minute — create the invoice, open the link, settle it.
            </p>

            <div className="hero-cta justify-center">
              <Link to="/app/create" className="btn-primary">Issue an invoice</Link>
              <Link to="/docs" className="btn-ghost">Read the docs</Link>
            </div>
          </SpotlightCard>
        </Reveal>
      </section>
    </>
  );
}
