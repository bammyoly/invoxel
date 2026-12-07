import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

/**
 * Theme state.
 *
 * Light is the default because the cream palette is the product's signature —
 * a first-time visitor should see it before they see anything else. The choice
 * is remembered, and the initial value is applied before first paint by an
 * inline script in index.html, so a dark-theme user never sees a cream flash.
 */

const ThemeContext = createContext(null);
const STORAGE_KEY = 'invoxel-theme';

function readStored() {
  if (typeof window === 'undefined') return 'light';
  const stored = window.localStorage.getItem(STORAGE_KEY);
  if (stored === 'light' || stored === 'dark') return stored;
  // No explicit choice yet — follow the system, but default to light when it
  // does not express a preference.
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function ThemeProvider({ children }) {
  const [theme, setThemeState] = useState(readStored);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      window.localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      /* private browsing — the choice simply will not persist */
    }
  }, [theme]);

  const setTheme = useCallback((next) => {
    setThemeState(next === 'dark' ? 'dark' : 'light');
  }, []);

  const toggle = useCallback(() => {
    setThemeState((current) => (current === 'dark' ? 'light' : 'dark'));
  }, []);

  const value = useMemo(() => ({ theme, setTheme, toggle }), [theme, setTheme, toggle]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside ThemeProvider');
  return ctx;
}

/** Compact sun/moon switch used in both the marketing and app headers. */
export function ThemeToggle({ className = '' }) {
  const { theme, toggle } = useTheme();
  const isDark = theme === 'dark';

  return (
    <button
      type="button"
      onClick={toggle}
      role="switch"
      aria-checked={isDark}
      aria-label={`Switch to ${isDark ? 'light' : 'dark'} theme`}
      title={`Switch to ${isDark ? 'light' : 'dark'} theme`}
      className={`group relative flex h-9 w-[62px] items-center rounded-full border-2
        border-line-strong bg-inset px-1 transition-all duration-200
        hover:border-accent hover:shadow-[0_0_0_3px_var(--accent-soft)]
        ${className}`}
    >
      <span
        className={`absolute h-7 w-7 rounded-full bg-accent shadow-sm transition-transform duration-300
          ease-out ${isDark ? 'translate-x-[26px]' : 'translate-x-0'}`}
      />

      {/* Sun */}
      <svg
        width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden
        className={`relative z-10 ml-[7px] transition-opacity ${isDark ? 'opacity-45' : 'opacity-0'}`}
      >
        <circle cx="8" cy="8" r="3" stroke="var(--accent-ink)" strokeWidth="1.5" />
        <path d="M8 1.4v1.6M8 13v1.6M1.4 8h1.6M13 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1"
              stroke="var(--accent-ink)" strokeWidth="1.5" strokeLinecap="round" />
      </svg>

      {/* Moon */}
      <svg
        width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden
        className={`relative z-10 ml-auto mr-[7px] transition-opacity ${isDark ? 'opacity-0' : 'opacity-45'}`}
      >
        <path d="M13.2 9.6A5.6 5.6 0 0 1 6.4 2.8 5.6 5.6 0 1 0 13.2 9.6Z"
              stroke="var(--accent-ink)" strokeWidth="1.5" strokeLinejoin="round" />
      </svg>
    </button>
  );
}
