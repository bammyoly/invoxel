import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import { Reveal } from '../../components/marketing/primitives';
import {
  LivePanel, StatBlock, StatPlaceholder, useBlockHeight,
} from '../../components/marketing/LivePanel';
import {
  INVOICE_ROUTER_ADDRESS, TUSD8_ADDRESS, RPC_URL, explorerAddress, EXPLORER_URL,
} from '../../contracts';
import { apiStats } from '../../lib/api';

const STEPS = [
  {
    n: '01',
    title: 'Issue it',
    body: 'Name a wallet, set an amount or line items, choose a deadline. Single or itemized — up to fifty lines.',
    fn: 'createSingleInvoice',
  },
  {
    n: '02',
    title: 'Send one link',
    body: 'Every invoice gets a shareable URL and a QR code. No account, no sign-up — the payer opens it and sees exactly what is owed.',
    fn: 'InvoiceCreated event',
  },
  {
    n: '03',
    title: 'They sign, not pay gas',
    body: 'The payer signs a message. A relayer submits it and covers the gas, so their wallet balance moves only by the amount of the invoice.',
    fn: 'payWithAuthorization',
  },
  {
    n: '04',
    title: 'It closes itself',
    body: 'Itemized invoices stay open until the last line clears, then settle automatically. Overdue ones report as expired with no transaction at all.',
    fn: 'markExpired',
  },
];

const SIDES = [
  {
    role: 'For the issuer',
    title: 'Stop losing clients at the faucet.',
    cta: 'Issue an invoice',
    to: '/app/create',
    points: [
      'Send one link. The payer needs no account and no gas token.',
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
      'Three rails: gasless, one-transaction permit, or plain approval.',
      'The gasless path costs you no tQDAY at all — sign once and you are done.',
      'No allowance is left sitting open afterwards.',
      'Scan a QR code instead of pasting anything.',
    ],
  },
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

export default function Home() {
  const [stats, setStats] = useState(null);
  const block = useBlockHeight(RPC_URL);

  useEffect(() => {
    apiStats().then(setStats).catch(() => setStats(null));
  }, []);

  const settled = stats ? Number(stats.totalSettled) : 0;

  return (
    <>
      {/* ── Hero ─────────────────────────────────────────────────────────── */}
      <header className="hero">
        <Reveal>
          <p className="section-kicker">Stablecoin invoicing on QDay Aevum</p>
        </Reveal>

        <Reveal delay={80}>
          <h1 className="hero-title mt-6">
            Send the invoice.
            <br />
            They don’t need <em>gas</em>.
          </h1>
        </Reveal>

        <Reveal delay={150}>
          <p className="hero-sub">
            INVOXEL issues and settles tUSD8 invoices on-chain. Your client signs a
            message; a relayer submits it and pays the gas. For software, spending is
            bounded by caps the server enforces — not by what a prompt says.
          </p>
        </Reveal>

        <Reveal delay={210}>
          <div className="hero-cta">
            <Link to="/app/create" className="btn-primary">
              Issue an invoice
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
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
            <span>Gasless settlement via EIP-3009 · 6-decimal tUSD8 · Shanghai EVM</span>
          </p>
        </Reveal>
      </header>

      {/* ── Live data ────────────────────────────────────────────────────── */}
      <section className="mx-auto w-full max-w-6xl px-6 pb-24">
        <Reveal>
          <LivePanel
            eyebrow="On chain right now"
            title="Indexed from the contract, not curated"
            action={
              <a
                href={EXPLORER_URL}
                target="_blank"
                rel="noreferrer"
                className="btn-ghost btn-sm"
              >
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
              label="Settled with no gas from the payer"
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
            <h2 className="section-title">Getting paid on-chain is harder than the payment.</h2>
            <p className="section-lede">
              A stablecoin transfer is one call. Everything around it — the gas
              token your client does not have, the two-step approve that confuses
              people, the reconciliation nobody can do — is what actually loses
              the money.
            </p>
          </div>
        </Reveal>

        <div className="steps">
          {[
            ['The gas wall', 'A first-time client cannot pay until someone funds their wallet with the native token. That step loses more people than anything else in the flow.'],
            ['The two-step', 'Approve, then pay. Two wallet popups for one payment, and an allowance left open afterwards that nobody revokes.'],
            ['No reconciliation', 'A block explorer tells you a transfer happened. It does not tell you it settled invoice 42, or which of four lines it closed.'],
            ['No ceiling for software', 'Give an integration a signing key and it can do anything you can. Most are one leaked credential from an unbounded drain.'],
          ].map(([title, body]) => (
            <Reveal key={title} className="step">
              <p className="step-no">//</p>
              <h3 className="step-title">{title}</h3>
              <p className="step-body">{body}</p>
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
            <Reveal key={side.role} delay={i * 110} className="split-card">
              <p className="split-role">{side.role}</p>
              <h3 className="split-title">{side.title}</h3>
              <ul className="split-list">
                {side.points.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
              <Link to={side.to} className="btn-primary mt-7">
                {side.cta}
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden>
                  <path d="M3 8h10M9 4l4 4-4 4" stroke="currentColor" strokeWidth="1.7"
                        strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </Link>
            </Reveal>
          ))}
        </div>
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

        <div className="steps">
          {STEPS.map((step, i) => (
            <Reveal key={step.n} delay={i * 90} className="step">
              <p className="step-no">{step.n}</p>
              <h3 className="step-title">{step.title}</h3>
              <p className="step-body">{step.body}</p>
              <code className="step-fn">{step.fn}</code>
            </Reveal>
          ))}
        </div>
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

            <div className="hero-cta">
              <Link to="/protocol" className="btn-ghost">How the security model works</Link>
            </div>
          </Reveal>

          <Reveal delay={130}>
            <div className="rounded-2xl border border-line bg-surface p-7">
              <p className="section-kicker">Nine tools, one ceiling</p>
              <div className="mt-6 space-y-3">
                {[
                  ['create_invoice', 'capped'],
                  ['create_itemized_invoice', 'capped, on the total'],
                  ['pay_invoice', 'capped · gasless'],
                  ['quote_payment', 'read-only'],
                  ['get_balance', 'read-only · shows allowance'],
                ].map(([name, tag]) => (
                  <div
                    key={name}
                    className="flex items-center justify-between gap-4 rounded-xl border border-line bg-inset px-4 py-3"
                  >
                    <code className="text-[11.5px] text-ink">{name}</code>
                    <span className="text-[10px] uppercase tracking-[0.12em] text-quiet">{tag}</span>
                  </div>
                ))}
              </div>

              <p className="mt-6 text-[11.5px] leading-relaxed text-quiet">
                A refusal tells the agent what did <em className="text-ink">not</em> happen —
                “nothing was created or paid” — and what would change it. An agent
                that cannot tell a block from a partial success retries blindly.
              </p>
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
            <Reveal key={c.role} delay={i * 110} className="contract-card">
              <p className="contract-role">{c.role}</p>
              <h3 className="contract-name">{c.name}</h3>
              <p className="contract-desc">{c.desc}</p>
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
            </Reveal>
          ))}
        </div>
      </section>

      {/* ── Close ────────────────────────────────────────────────────────── */}
      <section className="mx-auto w-full max-w-6xl px-6 pb-28 pt-8">
        <Reveal>
          <div className="overflow-hidden rounded-2xl border border-line bg-surface px-8 py-16 text-center sm:px-16">
            <div className="mx-auto mb-10 h-px w-24 bg-accent" />
            <h2 className="display mx-auto max-w-2xl text-[clamp(1.95rem,4.4vw,3.05rem)] text-ink">
              Send one to yourself.
            </h2>
            <p className="mx-auto mt-5 max-w-lg text-[15px] leading-relaxed text-quiet">
              It runs on testnet. Issue an invoice, open the link in another tab,
              and settle it on the gasless rail — the whole loop takes about a
              minute.
            </p>

            <div className="hero-cta justify-center">
              <Link to="/app/create" className="btn-primary">Issue an invoice</Link>
              <Link to="/docs" className="btn-ghost">Read the docs</Link>
            </div>
          </div>
        </Reveal>
      </section>
    </>
  );
}
