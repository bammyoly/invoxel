import { useEffect, useState } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { ConnectButton } from '@rainbow-me/rainbowkit';
import { Mark } from '../Brand';
import { ThemeToggle } from '../../lib/theme';
import ConnectWallet from '../ConnectWallet';

/**
 * Application chrome.
 *
 * Deliberately different from the marketing site: the marketing pages are read
 * front to back, so they get a top bar and editorial spacing; this is a working
 * surface, so it gets a persistent sidebar and denser rhythm. Switching between
 * the two modes is the clearest signal to a user that they have moved from
 * reading about the product to using it.
 *
 * The sidebar collapses to icons. On a data-heavy page the labels cost a lot of
 * width for information the user has already learned, so being able to fold
 * them away is worth the toggle — and it has to remember the choice, or it is
 * an annoyance rather than a feature.
 */

const NAV = [
  {
    group: 'Invoicing',
    items: [
      { to: '/app/dashboard', label: 'Overview', icon: IconGrid },
      { to: '/app/create', label: 'Create invoice', icon: IconPlus },
      { to: '/app/pay', label: 'Pay invoice', icon: IconArrow },
      { to: '/app/invoices', label: 'All invoices', icon: IconList },
    ],
  },
  {
    group: 'Connect',
    items: [
      { to: '/app/automation', label: 'Automation', icon: IconKey },
      { to: '/app/tools', label: 'Tools', icon: IconPlug },
    ],
  },
  {
    group: 'Account',
    items: [{ to: '/app/settings', label: 'Settings', icon: IconCog }],
  },
];

const STORE_KEY = 'invoxel-sidebar-collapsed';

function readCollapsed() {
  try {
    return window.localStorage.getItem(STORE_KEY) === '1';
  } catch {
    return false;
  }
}

export default function AppShell({ children }) {
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const location = useLocation();

  useEffect(() => { setOpen(false); }, [location.pathname]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORE_KEY, collapsed ? '1' : '0');
    } catch {
      /* private browsing — the choice simply will not persist */
    }
  }, [collapsed]);

  return (
    <div className="min-h-screen">
      <div className="aurora" />

      {/* ── Sidebar ─────────────────────────────────────────────────────── */}
      <aside
        className={`app-sidebar fixed inset-y-0 left-0 z-40 border-r border-line
          bg-canvas/85 backdrop-blur-2xl ${collapsed ? 'is-collapsed w-[72px]' : 'w-[264px]'}
          ${open ? 'translate-x-0' : '-translate-x-full'} lg:translate-x-0`}
        aria-label="Main navigation"
      >
        <div className="flex h-full flex-col">
          {/* The toggle lives beside the logo — the only permanently visible
              corner of the sidebar, so the control is always where you left it. */}
          <div
            className={`flex h-[72px] shrink-0 items-center gap-2 px-4 ${
              collapsed ? 'justify-center' : 'justify-between'
            }`}
          >
            <Link to="/" className="flex items-center gap-2.5">
              <Mark className="h-7 w-7 shrink-0" />
              {!collapsed && (
                <span className="nav-label text-[14px] font-semibold tracking-[-0.02em] text-ink">
                  INVOXEL
                </span>
              )}
            </Link>

            <button
              type="button"
              onClick={() => setCollapsed((v) => !v)}
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-expanded={!collapsed}
              className="group hidden h-8 w-8 shrink-0 place-items-center rounded-lg border border-line
                         text-quiet transition-colors hover:border-accent hover:text-accent
                         focus-visible:outline-2 lg:grid"
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 20 20"
                fill="none"
                aria-hidden
                className={`transition-transform duration-300 ${collapsed ? '' : 'rotate-180'}`}
              >
                {/* A panel with its sidebar folding away. */}
                <rect x="2.5" y="3.5" width="15" height="13" rx="2" stroke="currentColor" strokeWidth="1.5" />
                <path d="M8 3.5v13" stroke="currentColor" strokeWidth="1.5" />
                <path d="M5 10h1.2M11 7.5 13.5 10 11 12.5" stroke="currentColor" strokeWidth="1.5"
                      strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>

            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close menu"
              className="grid h-8 w-8 place-items-center rounded-lg text-quiet lg:hidden"
            >
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden>
                <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            </button>
          </div>

          <nav className="flex-1 overflow-y-auto overflow-x-hidden px-3 pb-6">
            {NAV.map((section) => (
              <div key={section.group} className="mb-6">
                <p className="nav-group px-3 pb-2 font-mono text-[9px] uppercase tracking-[0.22em] text-quiet">
                  {section.group}
                </p>
                <div className="space-y-0.5">
                  {section.items.map(({ to, label, icon: Icon }) => (
                    <NavLink
                      key={to}
                      to={to}
                      end={to.endsWith('pay')}
                      title={collapsed ? label : undefined}
                      className={({ isActive }) =>
                        `nav-item group relative flex items-center gap-3 rounded-xl px-3 py-2.5
                         text-[13px] transition-colors duration-200 ${
                          isActive
                            ? 'bg-white/[0.08] text-ink'
                            : 'text-quiet hover:bg-inset hover:text-ink'
                        }`
                      }
                    >
                      {({ isActive }) => (
                        <>
                          {isActive && (
                            <span className="absolute left-0 top-1/2 h-5 w-[2px] -translate-y-1/2 rounded-r bg-accent" />
                          )}
                          <span className="shrink-0">
                            <Icon active={isActive} />
                          </span>
                          <span className="nav-label truncate">{label}</span>

                          {/* Only needed once the label is gone — and a
                              tooltip is what makes the icon-only state usable
                              rather than a memory test. */}
                          {collapsed && (
                            <span
                              role="tooltip"
                              className="pointer-events-none absolute left-full top-1/2 z-50 ml-3
                                         -translate-y-1/2 whitespace-nowrap rounded-lg border
                                         border-line bg-surface px-2.5 py-1.5 text-[11px] text-ink
                                         opacity-0 shadow-lg transition-opacity duration-150
                                         group-hover:opacity-100"
                            >
                              {label}
                            </span>
                          )}
                        </>
                      )}
                    </NavLink>
                  ))}
                </div>
              </div>
            ))}
          </nav>

          <div className="shrink-0 border-t border-line p-3">
            <div
              className={`mb-3 flex items-center gap-2 text-[11px] text-quiet ${
                collapsed ? 'justify-center' : ''
              }`}
            >
              <span className="glow-dot shrink-0" />
              {!collapsed && <span className="nav-label">QDay Aevum · 44005</span>}
            </div>

            {collapsed ? (
              <Link
                to="/"
                title="Back to site"
                className="grid h-9 w-full place-items-center rounded-lg border border-line text-quiet
                           transition-colors hover:border-accent hover:text-accent"
              >
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden>
                  <path d="M13 8H3M7 4 3 8l4 4" stroke="currentColor" strokeWidth="1.6"
                        strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </Link>
            ) : (
              <Link to="/" className="btn-ghost btn-sm w-full text-[11px]">
                ← Back to site
              </Link>
            )}
          </div>
        </div>
      </aside>

      {open && (
        <button
          type="button"
          aria-label="Close menu"
          onClick={() => setOpen(false)}
          className="fixed inset-0 z-30 bg-black/50 backdrop-blur-sm lg:hidden"
        />
      )}

      {/* ── Main ────────────────────────────────────────────────────────── */}
      {/* The two widths are written out rather than interpolated: Tailwind
          scans the source for literal class names, so a computed `pl-[…]`
          would silently produce no rule at all and the content would slide
          under the sidebar. */}
      <div className={`app-main ${collapsed ? 'lg:pl-[72px]' : 'lg:pl-[264px]'}`}>
        <header className="sticky top-0 z-20 border-b border-line bg-canvas/70 backdrop-blur-2xl">
          <div className="flex h-[72px] items-center justify-between gap-4 px-5 sm:px-8">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setOpen(true)}
                aria-label="Open menu"
                className="grid h-9 w-9 place-items-center rounded-lg border border-line text-quiet lg:hidden"
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
                  <path d="M2.5 5h11M2.5 11h11" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
              </button>

              <div className="hidden items-center gap-2 lg:flex">
                <span className="glow-dot" />
                <span className="font-mono text-[11px] text-quiet">
                  tUSD8 invoicing on Aevum
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              <ThemeToggle />
              <ConnectWallet />
            </div>
          </div>
        </header>

        <main className="px-5 py-8 sm:px-8 sm:py-10">{children}</main>
      </div>
    </div>
  );
}

/* ── Icons ────────────────────────────────────────────────────────────────────
   Small, single-colour, 16px. Stroked so they sit quietly beside text — filled
   icons at this size turn the sidebar into a strip of noise. They also have to
   read alone, since that is exactly the state the collapsed sidebar puts them in.
   ─────────────────────────────────────────────────────────────────────────── */

function IconGrid({ active }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none"
         className={active ? 'text-accent' : ''} aria-hidden>
      <rect x="2" y="2" width="5" height="5" rx="1.3" stroke="currentColor" strokeWidth="1.35" />
      <rect x="9" y="2" width="5" height="5" rx="1.3" stroke="currentColor" strokeWidth="1.35" />
      <rect x="2" y="9" width="5" height="5" rx="1.3" stroke="currentColor" strokeWidth="1.35" />
      <rect x="9" y="9" width="5" height="5" rx="1.3" stroke="currentColor" strokeWidth="1.35" />
    </svg>
  );
}

function IconPlus({ active }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none"
         className={active ? 'text-accent' : ''} aria-hidden>
      <rect x="2" y="2.5" width="12" height="11" rx="2.2" stroke="currentColor" strokeWidth="1.35" />
      <path d="M8 5.75v4.5M5.75 8h4.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

function IconArrow({ active }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none"
         className={active ? 'text-accent' : ''} aria-hidden>
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.35" />
      <path d="M5.5 8h5M8.5 6l2 2-2 2" stroke="currentColor" strokeWidth="1.35"
            strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function IconList({ active }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none"
         className={active ? 'text-accent' : ''} aria-hidden>
      <path d="M5.5 4h8M5.5 8h8M5.5 12h8" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
      <circle cx="2.6" cy="4" r="1" fill="currentColor" />
      <circle cx="2.6" cy="8" r="1" fill="currentColor" />
      <circle cx="2.6" cy="12" r="1" fill="currentColor" />
    </svg>
  );
}

function IconKey({ active }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none"
         className={active ? 'text-accent' : ''} aria-hidden>
      <circle cx="5" cy="8" r="2.75" stroke="currentColor" strokeWidth="1.35" />
      <path d="M7.75 8H14M12 8v2.2M10 8v1.8" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

function IconPlug({ active }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none"
         className={active ? 'text-accent' : ''} aria-hidden>
      <path d="M5.5 2.5v3M10.5 2.5v3" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
      <path d="M3.5 5.5h9v2.2a4.5 4.5 0 0 1-4.5 4.5 4.5 4.5 0 0 1-4.5-4.5V5.5Z"
            stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
      <path d="M8 12.2v1.8" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

function IconCog({ active }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none"
         className={active ? 'text-accent' : ''} aria-hidden>
      <circle cx="8" cy="8" r="2.25" stroke="currentColor" strokeWidth="1.35" />
      <path d="M8 1.9v1.3M8 12.8v1.3M14.1 8h-1.3M3.2 8H1.9M12.3 3.7l-.9.9M4.6 11.4l-.9.9M12.3 12.3l-.9-.9M4.6 4.6l-.9-.9"
            stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}
