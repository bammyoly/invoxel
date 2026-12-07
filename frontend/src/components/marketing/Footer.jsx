import { Link } from 'react-router-dom';
import { Mark } from '../Brand';
import {
  INVOICE_ROUTER_ADDRESS, TUSD8_ADDRESS, EXPLORER_URL, explorerAddress,
} from '../../contracts';

/**
 * Footer.
 *
 * Addresses live here rather than in the hero. They are the detail a judge or
 * an integrator goes looking for once they have already decided they care —
 * putting them first would spend the most valuable screen in the product on
 * something most visitors cannot read yet.
 */

const COLUMNS = [
  {
    title: 'Product',
    links: [
      { to: '/app/dashboard', label: 'Overview' },
      { to: '/app/create', label: 'Create invoice' },
      { to: '/app/pay', label: 'Settle an invoice' },
      { to: '/app/invoices', label: 'All invoices' },
    ],
  },
  {
    title: 'Connect',
    links: [
      { to: '/app/automation', label: 'Automation & API keys' },
      { to: '/app/tools', label: 'Telegram & Claude MCP' },
      { to: '/app/settings', label: 'Settings' },
    ],
  },
  {
    title: 'Learn',
    links: [
      { to: '/protocol', label: 'Protocol' },
      { to: '/docs', label: 'Documentation' },
      { to: '/faq', label: 'FAQ' },
    ],
  },
];

const CHAIN = [
  ['Network', 'QDay Aevum Testnet'],
  ['Chain ID', '44005 · 0xabe5'],
  ['Settlement token', 'tUSD8 · 6 decimals'],
  ['EVM target', 'Shanghai'],
];

export default function Footer() {
  return (
    <footer className="border-t border-line">
      <div className="mx-auto w-full max-w-6xl px-6 py-16">
        <div className="grid gap-12 lg:grid-cols-[1.25fr_2fr]">
          <div>
            <Link to="/" className="flex items-center gap-2.5">
              <Mark className="h-8 w-8" />
              <span className="text-[15px] font-semibold tracking-[-0.02em] text-ink">
                INVOXEL
              </span>
            </Link>

            <p className="mt-5 max-w-sm text-[13px] leading-relaxed text-quiet">
              Stablecoin invoicing on the QDay Aevum testnet. Issue it, send one
              link, get paid — gasless if that is what the payer needs.
            </p>

            <dl className="mt-8 space-y-2">
              {CHAIN.map(([k, v]) => (
                <div key={k} className="flex items-baseline gap-3">
                  <dt className="w-[112px] shrink-0 font-mono text-[10px] uppercase tracking-[0.16em] text-quiet">
                    {k}
                  </dt>
                  <dd className="text-[11.5px] text-ink-soft">{v}</dd>
                </div>
              ))}
            </dl>
          </div>

          <div className="grid grid-cols-2 gap-8 sm:grid-cols-3">
            {COLUMNS.map((col) => (
              <nav key={col.title} aria-label={col.title}>
                <p className="label mb-4">{col.title}</p>
                <ul className="space-y-2.5">
                  {col.links.map((link) => (
                    <li key={link.label}>
                      <Link
                        to={link.to}
                        className="text-[13px] text-quiet transition-colors hover:text-ink"
                      >
                        {link.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </nav>
            ))}
          </div>
        </div>

        {/* ── Contracts ───────────────────────────────────────────────────── */}
        <div className="mt-14 rounded-2xl border border-line bg-inset p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-accent">
              Deployed on Aevum
            </p>
            <a
              href={EXPLORER_URL}
              target="_blank"
              rel="noreferrer"
              className="text-[11px] text-quiet hover:text-accent"
            >
              Explorer ↗
            </a>
          </div>

          <dl className="mt-5 space-y-3">
            {[
              ['InvoiceRouter', INVOICE_ROUTER_ADDRESS],
              ['tUSD8', TUSD8_ADDRESS],
            ].map(([name, address]) => (
              <div key={name} className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-4">
                <dt className="shrink-0 font-mono text-[10px] uppercase tracking-[0.16em] text-quiet sm:w-[104px]">
                  {name}
                </dt>
                <dd className="min-w-0 flex-1">
                  <a
                    href={explorerAddress(address)}
                    target="_blank"
                    rel="noreferrer"
                    className="block break-all font-mono text-[11px] text-ink-soft transition-colors hover:text-accent"
                  >
                    {address}
                  </a>
                </dd>
              </div>
            ))}
          </dl>

          <p className="mt-5 border-t border-line pt-4 text-[10.5px] leading-relaxed text-quiet">
            Rebuildable from solc 0.8.24, optimizer at 200 runs, <code>viaIR</code>,
            EVM target Shanghai, OpenZeppelin pinned to 5.1.0. The explorer’s
            source verifier is not working yet.
          </p>
        </div>

        <div className="mt-12 flex flex-col gap-4 border-t border-line pt-8 sm:flex-row sm:items-center sm:justify-between">
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-quiet">
            Built for Aevum Builder Challenge #1
          </p>
          <p className="text-[11px] text-quiet">
            Testnet software. Unaudited. Do not use with anything of value.
          </p>
        </div>
      </div>
    </footer>
  );
}
