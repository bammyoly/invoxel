import { useEffect, useState } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { Mark } from '../Brand';
import { ThemeToggle } from '../../lib/theme';

const LINKS = [
  { to: '/', label: 'Home', end: true },
  { to: '/protocol', label: 'Protocol' },
  { to: '/docs', label: 'Docs' },
  { to: '/faq', label: 'FAQ' },
];

/**
 * Marketing navigation.
 *
 * Sits over the hero transparently and picks up a panel surface once the page
 * scrolls — a solid bar over the top of a hero always looks like it is
 * interrupting the design rather than framing it.
 */
export default function TopNav() {
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  const location = useLocation();

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // Close the mobile sheet on navigation; leaving it open across a route change
  // is disorienting and covers the new page's content.
  useEffect(() => { setOpen(false); }, [location.pathname]);

  return (
    <header
      className={`fixed inset-x-0 top-0 z-50 transition-all duration-500 ${
        scrolled
          ? 'border-b border-line bg-canvas/85 backdrop-blur-2xl'
          : 'border-b border-transparent'
      }`}
    >
      <div className="mx-auto flex h-[72px] w-full max-w-6xl items-center justify-between px-6">
        <Link to="/" className="flex items-center gap-2.5">
          <Mark className="h-8 w-8" />
          <span className="text-[15px] font-semibold tracking-[-0.02em] text-ink">
            INVOXEL
          </span>
        </Link>

        <nav className="hidden items-center gap-1 md:flex">
          {LINKS.map(({ to, label, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                `rounded-full px-4 py-2 text-[13px] transition-colors duration-200 ${
                  isActive
                    ? 'bg-inset text-ink'
                    : 'text-ink-soft hover:bg-inset hover:text-ink'
                }`
              }
            >
              {label}
            </NavLink>
          ))}
        </nav>

        <div className="flex items-center gap-2.5">
          <ThemeToggle />
          <Link to="/app/dashboard" className="btn-primary btn-sm">
            Open app
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden>
              <path d="M3 8h10M9 4l4 4-4 4" stroke="currentColor" strokeWidth="1.6"
                    strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </Link>

          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-label={open ? 'Close menu' : 'Open menu'}
            aria-expanded={open}
            className="grid h-9 w-9 place-items-center rounded-full border border-line text-ink-soft md:hidden"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
              {open ? (
                <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              ) : (
                <path d="M2.5 5h11M2.5 11h11" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              )}
            </svg>
          </button>
        </div>
      </div>

      {open && (
        <div className="border-t border-line bg-canvas px-6 py-4 backdrop-blur-2xl md:hidden">
          <nav className="flex flex-col gap-1">
            {LINKS.map(({ to, label, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                className={({ isActive }) =>
                  `rounded-xl px-4 py-3 text-[14px] ${
                    isActive ? 'bg-inset text-ink' : 'text-ink-soft'
                  }`
                }
              >
                {label}
              </NavLink>
            ))}
          </nav>
        </div>
      )}
    </header>
  );
}
