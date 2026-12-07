import { Link } from 'react-router-dom';
import { CodeBlock, GlassCard, Reveal, SectionHeading } from '../../components/marketing/primitives';
import { INVOICE_ROUTER_ADDRESS, TUSD8_ADDRESS, explorerAddress } from '../../contracts';

const LAYERS = [
  {
    n: '01',
    name: 'Settlement',
    where: 'Aevum testnet',
    body: 'InvoiceRouter and tUSD8. Holds the truth: who issued what, to whom, for how much, and what is outstanding.',
  },
  {
    n: '02',
    name: 'Indexing',
    where: 'PostgreSQL',
    body: 'A chunked event indexer turns raw logs into something queryable. Amounts are emitted in events, so rendering an invoice needs no contract calls at all.',
  },
  {
    n: '03',
    name: 'Automation',
    where: 'Burner + API keys',
    body: 'Server-side signing for unattended work, bounded by caps checked against a hashed key. The signing key is encrypted at rest and can be destroyed on demand.',
  },
  {
    n: '04',
    name: 'Surfaces',
    where: 'Web · API · MCP · Telegram',
    body: 'One HTTP API, four clients. No first-party shortcut — the Telegram bot and the Claude MCP server authenticate and are capped exactly like any external caller.',
  },
];

const REAL_WORLD = [
  {
    title: 'A freelancer bills a first-time client abroad',
    body:
      'That client does not hold tQDAY and should not have to. With the gasless rail they ' +
      'sign a message and the invoice settles. The onboarding step that normally loses ' +
      'them never happens.',
  },
  {
    title: 'A studio runs invoicing from an AI agent',
    body:
      'The agent drafts and issues invoices through the MCP server. A daily cap bounds ' +
      'what it can create; a per-invoice cap bounds any single one. Revoking one token ' +
      'stops it entirely, and every action lands in the audit log.',
  },
  {
    title: 'An accountant asks what a transfer was for',
    body:
      'The exported statement maps each settlement to an invoice and a line item, and ' +
      'carries the transaction hashes and contract addresses so any row can be checked ' +
      'independently against the explorer.',
  },
];

export default function Protocol() {
  return (
    <>
      <div className="" />

      <section className="mx-auto w-full max-w-6xl px-6 pb-10 pt-[140px]">
        <Reveal>
          <p className="eyebrow mb-4">Protocol</p>
          <h1 className="display max-w-3xl text-[clamp(2.3rem,5.2vw,3.65rem)] text-ink">
            What the technology is actually solving.
          </h1>
          <p className="lede mt-6 max-w-2xl">
            Not “payments on-chain” — that part works. The problems are everything
            around the payment: getting a new payer to the point where they can pay,
            giving software bounded authority, and producing records someone else can
            reconcile.
          </p>
        </Reveal>
      </section>

      {/* ── Problem framing ──────────────────────────────────────────────── */}
      <section className="section pt-6">
        <Reveal>
          <SectionHeading
            eyebrow="The shape of the problem"
            title="The transfer is the easy part."
            lede="A stablecoin transfer is one call. Everything that makes an invoice usable — discoverability, deadlines, partial settlement, accountability — is what has to be built around it."
          />
        </Reveal>

        <div className="grid gap-5 lg:grid-cols-3">
          {REAL_WORLD.map((r, i) => (
            <Reveal key={r.title} delay={i * 90}>
              <GlassCard className="h-full p-7">
                <h3 className="mb-3 text-[17px] font-semibold leading-snug tracking-tight text-ink">
                  {r.title}
                </h3>
                <p className="text-[13.5px] leading-relaxed text-ink-soft">{r.body}</p>
              </GlassCard>
            </Reveal>
          ))}
        </div>
      </section>

      {/* ── Architecture ─────────────────────────────────────────────────── */}
      <section className="section pt-6">
        <Reveal>
          <SectionHeading eyebrow="Architecture" title="Four layers, one contract." />
        </Reveal>

        <div className="space-y-4">
          {LAYERS.map((layer, i) => (
            <Reveal key={layer.n} delay={i * 70}>
              <div className="panel flex flex-col gap-5 p-7 sm:flex-row sm:items-start">
                <div className="flex shrink-0 items-center gap-4 sm:w-[190px] sm:flex-col sm:items-start">
                  <span className="font-mono text-[11px] text-accent/70">{layer.n}</span>
                  <div>
                    <p className="text-[16px] font-semibold tracking-tight text-ink">
                      {layer.name}
                    </p>
                    <p className="mt-0.5 font-mono text-[10px] uppercase tracking-[0.16em] text-quiet">
                      {layer.where}
                    </p>
                  </div>
                </div>
                <p className="text-[14px] leading-relaxed text-ink-soft">{layer.body}</p>
              </div>
            </Reveal>
          ))}
        </div>
      </section>

      {/* ── Settlement mechanics ─────────────────────────────────────────── */}
      <section className="section pt-6">
        <div className="grid gap-12 lg:grid-cols-2">
          <Reveal>
            <SectionHeading
              eyebrow="Settlement mechanics"
              title="Why the gasless rail cannot be gamed."
              lede="A relayer submits the payer’s transaction and pays the gas. That only works if the relayer cannot do anything the payer did not sign for."
            />

            <div className="prose-docs">
              <p>
                tUSD8 recovers the signer from the EIP-712 signature and refuses unless
                it is the invoice’s named recipient. Authority never comes from the
                transaction sender, so the relayer is a courier — it can decline to
                deliver, but it cannot alter the package.
              </p>
              <p>
                The signed message binds the <strong>exact amount</strong>, the{' '}
                <strong>exact recipient contract</strong>, a validity window, and a
                one-time nonce. Replay is blocked twice over: the token burns the nonce,
                and the line item is already marked paid.
              </p>
            </div>

            <CodeBlock label="ReceiveWithAuthorization">
{`from         payer wallet
to           InvoiceRouter
value        exact amount due
validAfter   0
validBefore  now + 1h
nonce        random bytes32

// tUSD8 requires 'to' to equal msg.sender, so
// this authorisation is redeemable only by the
// router. That makes it front-run proof.`}
            </CodeBlock>
          </Reveal>

          <Reveal delay={120}>
            <SectionHeading
              eyebrow="Accounting"
              title="A record that reconciles."
            />

            <div className="prose-docs">
              <p>
                Amounts are public on this chain, so the contract emits them in its
                events. That has a useful consequence: the indexer needs no contract
                calls to render an invoice, which means history loads without hammering
                a single public RPC.
              </p>
              <p>
                Each settlement records which rail it used. When someone asks whether
                their clients are actually hitting the gasless path, that is one query
                rather than an investigation.
              </p>
            </div>

            <div className="mt-6 grid grid-cols-2 gap-3">
              <div className="panel-soft px-5 py-4">
                <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-quiet">
                  Itemized
                </p>
                <p className="mt-2 text-[13px] leading-relaxed text-ink-soft">
                  Up to 50 lines, settled individually or as a batch. The invoice closes
                  on its own when the last line clears.
                </p>
              </div>
              <div className="panel-soft px-5 py-4">
                <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-quiet">
                  Deadlines
                </p>
                <p className="mt-2 text-[13px] leading-relaxed text-ink-soft">
                  Optional due dates. Overdue invoices report as expired without anyone
                  having to send a transaction to flag them.
                </p>
              </div>
            </div>
          </Reveal>
        </div>
      </section>

      {/* ── Security model ───────────────────────────────────────────────── */}
      <section className="section pt-6">
        <Reveal>
          <SectionHeading
            eyebrow="Security model"
            title="Bounded authority for unattended software."
            lede="The interesting question about agent payments is not whether they work. It is what happens when the agent is wrong, confused, or compromised."
          />
        </Reveal>

        <div className="grid gap-5 md:grid-cols-2">
          {[
            [
              'Caps are not in the prompt',
              'They are checked server-side against a SHA-256 key hash and a rolling daily counter. A prompt-injected agent hits exactly the same wall as an honest one.',
            ],
            [
              'The agent never holds a key',
              'The burner’s private key sits AES-256-GCM encrypted under a wrapping key the agent cannot reach. What it holds is a token authorising capped intent.',
            ],
            [
              'Blast radius by construction',
              'The burner is funded deliberately and kept apart from the main wallet. Worst case is the daily cap — not the owner’s balance.',
            ],
            [
              'Two instant kill switches',
              'Revoke one key, or disable automation and delete the server’s signing copy outright. The owner’s password-encrypted backup survives.',
            ],
            [
              'Everything is auditable',
              'Every action, allowed or refused, is recorded and mirrored to Telegram. The refusals are what make the claim checkable.',
            ],
            [
              'Wallet ownership is proven',
              'The dashboard’s sensitive routes require a signature over a one-shot challenge, so knowing an address is not enough to act on it.',
            ],
          ].map(([title, body], i) => (
            <Reveal key={title} delay={i * 60}>
              <GlassCard className="h-full p-7">
                <h3 className="mb-2.5 text-[16px] font-semibold tracking-tight text-ink">
                  {title}
                </h3>
                <p className="text-[13.5px] leading-relaxed text-ink-soft">{body}</p>
              </GlassCard>
            </Reveal>
          ))}
        </div>
      </section>

      {/* ── Contracts ────────────────────────────────────────────────────── */}
      <section className="section pt-6">
        <Reveal>
          <SectionHeading eyebrow="On-chain" title="Contracts." />
        </Reveal>

        <div className="grid gap-5 lg:grid-cols-2">
          <GlassCard className="p-7">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-accent/80">
              InvoiceRouter
            </p>
            <a
              href={explorerAddress(INVOICE_ROUTER_ADDRESS)}
              target="_blank" rel="noreferrer"
              className="mt-2 block break-all font-mono text-[12px] text-ink-soft hover:text-accent"
            >
              {INVOICE_ROUTER_ADDRESS}
            </a>
            <p className="mt-4 text-[13.5px] leading-relaxed text-ink-soft">
              Invoice lifecycle, three settlement rails, per-item accounting. Compiled
              for Shanghai with the optimizer on at 200 runs and <code>viaIR</code>.
            </p>
          </GlassCard>

          <GlassCard className="p-7">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-accent/80">
              tUSD8
            </p>
            <a
              href={explorerAddress(TUSD8_ADDRESS)}
              target="_blank" rel="noreferrer"
              className="mt-2 block break-all font-mono text-[12px] text-ink-soft hover:text-accent"
            >
              {TUSD8_ADDRESS}
            </a>
            <p className="mt-4 text-[13.5px] leading-relaxed text-ink-soft">
              A Circle FiatToken V2 fork at six decimals. Its EIP-712 domain and all
              three typehashes match the canonical definitions byte for byte, so
              off-chain signing needs no vendor quirks.
            </p>
          </GlassCard>
        </div>

        <Reveal>
          <div className="prose-docs mt-10 max-w-3xl">
            <h3>Known limits</h3>
            <ul>
              <li>Testnet only. Nothing here has been audited.</li>
              <li>The explorer’s source verifier is not working yet — verify by rebuilding from the stated compiler settings.</li>
              <li>The relayer is a single service with one funded key. It is a courier, not a custodian, but it is a point of availability.</li>
              <li><code>eth_getLogs</code> is capped at 1,000 blocks on Aevum, so the indexer reads in chunks and persists a cursor.</li>
            </ul>
          </div>
        </Reveal>
      </section>

      {/* ── CTA ──────────────────────────────────────────────────────────── */}
      <section className="pb-28">
        <div className="mx-auto w-full max-w-6xl px-6">
          <Reveal>
            <div className="panel px-8 py-14 text-center sm:px-16">
              <h2 className="display mx-auto max-w-xl text-[clamp(1.85rem,4vw,2.65rem)] text-ink">
                Read the docs, or just try it.
              </h2>
              <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
                <Link to="/app/dashboard" className="btn-primary">Open the app</Link>
                <Link to="/docs" className="btn-ghost">Documentation</Link>
              </div>
            </div>
          </Reveal>
        </div>
      </section>
    </>
  );
}
