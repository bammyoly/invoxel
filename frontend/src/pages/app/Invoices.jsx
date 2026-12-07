import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAccount } from 'wagmi';

import AppHeader, { EmptyState } from '../../components/app/AppHeader';
import ProtocolOverview from '../../components/app/ProtocolOverview';
import { TxTable } from '../../components/app/panels';
import { Alert, SegmentedTabs, Spinner } from '../../components/ui';
import { SkeletonTable } from '../../components/Skeleton';
import { apiInvoices, ApiError } from '../../lib/api';

/**
 * The ledger.
 *
 * This page is the explorer, so it shows every invoice on the protocol — not
 * just the connected wallet's. An earlier version filtered by the wallet and
 * then said "no invoices yet", while the protocol card above it proudly showed
 * eighty-one. Two tables, two different scopes, no indication that they
 * disagreed.
 *
 * Scope is a first-class control rather than an assumption: "All activity" is
 * the explorer view, "My wallet" is the personal one. Search and status filters
 * apply on top of whichever is selected.
 */

const STATUS_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'PENDING', label: 'Pending' },
  { value: 'PAID', label: 'Paid' },
  { value: 'CANCELLED', label: 'Cancelled' },
  { value: 'EXPIRED', label: 'Expired' },
];

const SCOPES = [
  { value: 'all', label: 'All activity' },
  { value: 'mine', label: 'My wallet' },
];

// The API caps `limit` at 100 per request; the explorer pages through with
// offset rather than silently truncating at whatever comes back first.
const PAGE_SIZE = 50;

const SEARCH_HINT = 'Invoice ID, transaction hash, address, title or memo';

function SearchBox({ value, onChange, busy, resultCount, hasQuery }) {
  return (
    <div className="flex flex-1 items-center gap-2">
      <div className="relative min-w-0 flex-1 sm:max-w-md">
        <svg
          width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden
          className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-quiet"
        >
          <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.5" />
          <path d="M10.5 10.5 14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>

        <input
          type="search"
          className="field pl-10 pr-9"
          placeholder={SEARCH_HINT}
          aria-label="Search invoices"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          spellCheck={false}
          autoComplete="off"
        />

        {/* Clearing lives inside the field — a separate button a screen away is
            what makes search feel like a trap you have to escape. */}
        {(value || hasQuery) && (
          <button
            type="button"
            onClick={() => onChange('')}
            aria-label="Clear search"
            className="absolute right-2.5 top-1/2 grid h-5 w-5 -translate-y-1/2 place-items-center rounded-full text-quiet transition-colors hover:bg-inset hover:text-ink"
          >
            <svg width="10" height="10" viewBox="0 0 16 16" fill="none" aria-hidden>
              <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        )}

        {busy && (
          <span className="absolute right-9 top-1/2 -translate-y-1/2">
            <Spinner className="text-accent" />
          </span>
        )}
      </div>

      {hasQuery && !busy && (
        <p className="hidden shrink-0 text-[11px] text-quiet sm:block">
          {resultCount === 0 ? 'No matches' : `${resultCount} match${resultCount === 1 ? '' : 'es'}`}
        </p>
      )}
    </div>
  );
}

export default function Invoices() {
  const { address, isConnected } = useAccount();

  const [scope, setScope] = useState('all');
  const [filter, setFilter] = useState('all');

  // `searchInput` updates on every keystroke so the field stays responsive;
  // `query` is what actually reaches the API, trailing the input.
  const [searchInput, setSearchInput] = useState('');
  const [query, setQuery] = useState('');
  const debounceRef = useRef(null);

  const [invoices, setInvoices] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => setQuery(searchInput.trim()), 300);
    return () => clearTimeout(debounceRef.current);
  }, [searchInput]);

  // Recomputed whenever the query shape changes — including "my wallet" once
  // a wallet connects, which would otherwise leave a stale empty list behind.
  const fetchArgs = useMemo(() => {
    const q = { limit: PAGE_SIZE, offset: 0 };
    if (scope === 'mine' && address) q.party = address.toLowerCase();
    if (query) q.q = query;
    return q;
  }, [scope, address, query]);

  const load = useCallback(
    async ({ append = false, offset = 0 } = {}) => {
      if (scope === 'mine' && !address) {
        setInvoices([]);
        setTotal(0);
        setLoading(false);
        return;
      }

      append ? setLoadingMore(true) : setLoading(true);
      setError('');

      try {
        const res = await apiInvoices({ ...fetchArgs, offset });
        const rows = res.invoices ?? [];
        setInvoices((prev) => (append ? [...prev, ...rows] : rows));
        setTotal(res.total ?? rows.length);
      } catch (e) {
        setError(
          e instanceof ApiError && e.code === 'OFFLINE'
            ? 'Cannot reach the INVOXEL API. Is the backend running?'
            : e.message
        );
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [fetchArgs, scope, address]
  );

  useEffect(() => {
    load();
  }, [load]);

  const shown = useMemo(
    () => (filter === 'all' ? invoices : invoices.filter((i) => i.status === filter)),
    [invoices, filter]
  );

  const hasQuery = Boolean(query);
  const hasMore = invoices.length < total;

  return (
    <>
      <AppHeader
        title="All invoices"
        subtitle="Every invoice on INVOXEL — the protocol ledger, not just your own."
        loading={loading}
        actions={
          <button type="button" onClick={() => load()} className="btn-ghost btn-sm">
            Refresh
          </button>
        }
      />

      {error && <div className="mb-6"><Alert kind="error">{error}</Alert></div>}

      {/* Protocol-wide first, then the ledger beneath it. */}
      <ProtocolOverview />

      <div className="mb-4">
        <SearchBox
          value={searchInput}
          onChange={setSearchInput}
          busy={loading && hasQuery}
          resultCount={shown.length}
          hasQuery={hasQuery}
        />
      </div>

      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <SegmentedTabs value={scope} onChange={setScope} options={SCOPES} />
          <SegmentedTabs value={filter} onChange={setFilter} options={STATUS_FILTERS} />
        </div>

        <p className="text-[11px] text-quiet">
          {scope === 'mine' && !isConnected
            ? 'Connect a wallet to see your own invoices'
            : hasQuery
            ? `${total} match${total === 1 ? '' : 'es'} for “${query}”`
            : `Showing ${shown.length}${hasMore ? ` of ${total}` : ''} invoice${shown.length === 1 ? '' : 's'}`}
        </p>
      </div>

      {loading ? (
        // Skeleton rows rather than a spinner: the table is about to occupy
        // this exact space, so a shimmer that matches its shape keeps the page
        // from reflowing when the data lands. Switching to "My wallet" is the
        // case where it is most visible.
        <SkeletonTable rows={PAGE_SIZE > 8 ? 8 : PAGE_SIZE} />
      ) : scope === 'mine' && !isConnected ? (
        <EmptyState
          title="Connect a wallet"
          body="Switch to All activity to browse the whole protocol without connecting."
          action={
            <button type="button" className="btn-ghost btn-sm" onClick={() => setScope('all')}>
              Show all activity
            </button>
          }
        />
      ) : shown.length === 0 ? (
        <EmptyState
          title={
            hasQuery
              ? `Nothing matches “${query}”`
              : filter === 'all'
              ? scope === 'mine'
                ? 'Nothing for this wallet yet'
                : 'No invoices yet'
              : `No ${filter.toLowerCase()} invoices`
          }
          body={
            hasQuery
              ? `Search covers invoice IDs, transaction hashes, addresses, titles, memos and line items. Try a shorter fragment — a few characters of the hash is usually enough.`
              : filter === 'all'
              ? scope === 'mine'
                ? 'Invoices you issue or are billed for will appear here.'
                : 'The protocol has no invoices yet.'
              : 'Try a different filter.'
          }
          action={
            hasQuery ? (
              <button type="button" className="btn-ghost btn-sm" onClick={() => setSearchInput('')}>
                Clear search
              </button>
            ) : filter === 'all' && scope === 'all' ? (
              <Link to="/app/create" className="btn-primary btn-sm">Create invoice</Link>
            ) : null
          }
        />
      ) : (
        <>
          <TxTable invoices={shown} wallet={address} emptyHint="" />

          {hasMore && (
            <div className="mt-5 flex justify-center">
              <button
                type="button"
                className="btn-ghost"
                disabled={loadingMore}
                onClick={() => load({ append: true, offset: invoices.length })}
              >
                {loadingMore ? (
                  <><Spinner /> Loading…</>
                ) : (
                  `Load ${Math.min(PAGE_SIZE, total - invoices.length)} more`
                )}
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}
