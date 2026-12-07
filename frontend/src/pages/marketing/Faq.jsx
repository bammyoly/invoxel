import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Reveal, SectionHeading } from '../../components/marketing/primitives';

const GROUPS = [
  {
    name: 'Getting started',
    items: [
      {
        q: 'What do I need to use INVOXEL?',
        a: 'A wallet on the QDay Aevum testnet with a little tUSD8, and enough tQDAY to send transactions. If you only intend to pay by the gasless rail, you do not need tQDAY at all.',
      },
      {
        q: 'Is this real money?',
        a: 'No. Everything runs on the Aevum testnet and settles in tUSD8, a test stablecoin. Nothing here should hold value you care about.',
      },
      {
        q: 'Do I need an account?',
        a: 'No. Connecting a wallet is the whole sign-up. Invoices are opened from a link by anyone, with or without a wallet connected.',
      },
      {
        q: 'How do I get test tokens?',
        a: 'The Aevum tUSD8 faucet is at 0x4551B2a3dE4F43e6613E23edf798Ab4FB0211564. You will also need tQDAY for gas, which has its own faucet.',
      },
    ],
  },
  {
    name: 'Paying and getting paid',
    items: [
      {
        q: 'My client has no tQDAY. Can they still pay?',
        a: 'Yes — that is the point of the gasless rail. They sign an EIP-712 authorization and a relayer submits it and covers the gas. Their native balance does not move at all.',
      },
      {
        q: 'What happens if a payment is intercepted?',
        a: 'It cannot be redirected. The signature binds the exact amount and the exact recipient contract, and tUSD8 will only redeem it for that contract. A relayer submitting the transaction cannot change what was signed.',
      },
      {
        q: 'Can someone else pay my invoice?',
        a: 'No. Only the wallet named as the recipient can settle it. The contract enforces this, not the interface.',
      },
      {
        q: 'Can an itemized invoice be paid partially?',
        a: 'Yes. The payer can settle individual lines or a batch. The invoice stays open until the last line clears, then closes itself.',
      },
      {
        q: 'What if a deadline passes?',
        a: 'The invoice can no longer be paid. It reports as expired without anyone needing to send a transaction to mark it.',
      },
    ],
  },
  {
    name: 'Automation and security',
    items: [
      {
        q: 'What is a burner wallet?',
        a: 'A separate wallet whose key is encrypted at rest with AES-256-GCM and used only to sign invoice transactions. It is funded deliberately and kept apart from your main wallet, so automation cannot touch your real balance.',
      },
      {
        q: 'How much can an AI agent spend?',
        a: 'Exactly what its API key allows. Each key carries a per-invoice cap and a rolling daily cap, checked server-side against a hashed key. These are not suggestions in a prompt — they are enforced by the service.',
      },
      {
        q: 'What if an agent is compromised?',
        a: 'Its blast radius is the daily cap on that one key. Revoke the key and it stops immediately; disable automation and the server deletes its signing copy entirely. Both take effect on the next call.',
      },
      {
        q: 'Can I use this with Claude?',
        a: 'Yes. There is a stdio MCP server exposing nine tools. It is a client of the same HTTP API and is capped the same way. See the MCP section of the docs for the config snippet.',
      },
      {
        q: 'Is the Telegram bot a separate system?',
        a: 'No. It is another client of the same API, with no privileged access. That is deliberate — it means the bot and the MCP server cannot drift apart in behaviour.',
      },
      {
        q: 'How do I recover funds from a burner?',
        a: 'There is a recovery script that sweeps tUSD8 and leftover gas back to an address you control, using the server’s encrypted signing copy. From the app you can also sweep using your password.',
      },
    ],
  },
  {
    name: 'Building and self-hosting',
    items: [
      {
        q: 'How do I run this myself?',
        a: 'Node 22 plus PostgreSQL. `docker compose up -d postgres` gets the database running; the backend and frontend are `npm install && npm run dev`. There is an all-in-Docker profile too.',
      },
      {
        q: 'Which chain does it target?',
        a: 'QDay Aevum testnet, chain ID 44005. The contracts are compiled for Shanghai — that matters, because local tooling defaults to Cancun and will happily produce bytecode that fails there.',
      },
      {
        q: 'Can I verify the contracts?',
        a: 'The explorer’s source verifier is not working yet. Rebuild from the stated compiler settings — solc 0.8.24, optimizer at 200 runs, viaIR, Shanghai — and compare, or check the commit hash published alongside the address.',
      },
      {
        q: 'Why PostgreSQL rather than reading the chain directly?',
        a: 'Speed and one public RPC. Indexing once lets the app answer queries without a round trip per invoice, and the indexer only needs a few contract calls because amounts are emitted in events.',
      },
    ],
  },
];

function Item({ q, a, open, onToggle }) {
  return (
    <div className="panel-soft overflow-hidden">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-start justify-between gap-6 px-6 py-5 text-left transition-colors hover:bg-inset"
      >
        <span className="text-[15px] font-medium leading-snug tracking-tight text-ink">
          {q}
        </span>
        <span
          className={`mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full border border-line
            transition-transform duration-300 ${open ? 'rotate-45 border-accent/40 text-accent' : 'text-ink-soft'}`}
        >
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden>
            <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
          </svg>
        </span>
      </button>

      <div
        className={`grid transition-all duration-300 ease-out ${
          open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
        }`}
      >
        <div className="overflow-hidden">
          <p className="px-6 pb-6 text-[14px] leading-relaxed text-ink-soft">{a}</p>
        </div>
      </div>
    </div>
  );
}

export default function Faq() {
  const [open, setOpen] = useState('Getting started-0');

  return (
    <>
      <div className="" />

      <section className="mx-auto w-full max-w-6xl px-6 pb-6 pt-[140px]">
        <Reveal>
          <p className="eyebrow mb-4">Frequently asked</p>
          <h1 className="display max-w-3xl text-[clamp(2.3rem,5.2vw,3.65rem)] text-ink">
            Questions people actually ask.
          </h1>
          <p className="lede mt-6 max-w-2xl">
            If something here is unclear, that is worth knowing — the answer should not
            require reading the source.
          </p>
        </Reveal>
      </section>

      <section className="mx-auto w-full max-w-4xl px-6 pb-28">
        {GROUPS.map((group, gi) => (
          <Reveal key={group.name} delay={gi * 60}>
            <div className="mb-14">
              <h2 className="mb-5 font-mono text-[11px] uppercase tracking-[0.22em] text-accent/80">
                {group.name}
              </h2>
              <div className="space-y-3">
                {group.items.map((item, i) => {
                  const key = `${group.name}-${i}`;
                  return (
                    <Item
                      key={key}
                      q={item.q}
                      a={item.a}
                      open={open === key}
                      onToggle={() => setOpen(open === key ? null : key)}
                    />
                  );
                })}
              </div>
            </div>
          </Reveal>
        ))}

        <Reveal>
          <div className="panel px-8 py-12 text-center">
            <h2 className="display text-[clamp(1.7rem,3.6vw,2.35rem)] text-ink">
              Still stuck?
            </h2>
            <p className="lede mx-auto mt-4 max-w-md text-center">
              The documentation covers the protocol, the API and the agent integrations
              in more depth.
            </p>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <Link to="/docs" className="btn-primary">Read the docs</Link>
              <Link to="/app/dashboard" className="btn-ghost">Open the app</Link>
            </div>
          </div>
        </Reveal>
      </section>
    </>
  );
}
