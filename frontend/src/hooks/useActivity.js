import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiDashboard, apiInvoices, ApiError } from '../lib/api';

/**
 * Wallet-wide activity — the summary figures and the full invoice list.
 *
 * Several pages need the same two reads (overview, the invoice table, the
 * export panel). Fetching them once here and passing the result down keeps
 * each page from issuing its own pair and keeps the numbers consistent across
 * screens that are visible at different times.
 *
 * `extraParty` is the registered burner wallet (if any). Both addresses are
 * part of the wallet's identity: invoices issued by either of them are
 * "yours". Results are merged and deduplicated by invoice id, then sorted
 * newest-first, so the top rows of Recent activity and the monthly series
 * never lag the all-invoices page.
 */
export function useActivity(address, { limit = 100, pollMs = 0, extraParty = null } = {}) {
  const [dashboard, setDashboard] = useState(null);
  const [invoices, setInvoices] = useState([]);
  const [loading, setLoading] = useState(Boolean(address));
  const [error, setError] = useState('');

  const parties = useMemo(() => {
    const list = [];
    if (address) list.push(address.toLowerCase());
    if (extraParty) list.push(extraParty.toLowerCase());
    return [...new Set(list)];
  }, [address, extraParty]);

  const load = useCallback(
    async ({ quiet = false } = {}) => {
      if (!address || parties.length === 0) return;
      if (!quiet) setLoading(true);
      try {
        const [dash, ...lists] = await Promise.all([
          apiDashboard(address),
          // A failed fetch for one party must not empty the other's rows.
          ...parties.map((p) =>
            apiInvoices({ party: p, limit }).catch(() => ({ invoices: [] }))
          ),
        ]);

        // An invoice where both addresses are parties comes back twice —
        // once per party. Deduplicate by id.
        const byId = new Map();
        for (const list of lists) {
          for (const inv of list.invoices ?? []) {
            if (inv?.id == null) continue;
            byId.set(inv.id, inv);
          }
        }

        setDashboard(dash);
        setInvoices(
          [...byId.values()].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
        );
        setError('');
      } catch (e) {
        setError(
          e instanceof ApiError && e.code === 'OFFLINE'
            ? 'Cannot reach the INVOXEL API. Is the backend running?'
            : e.message
        );
      } finally {
        if (!quiet) setLoading(false);
      }
    },
    [address, parties, limit]
  );

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!pollMs || !address) return;
    const t = setInterval(() => load({ quiet: true }), pollMs);
    return () => clearInterval(t);
  }, [pollMs, address, load]);

  return { dashboard, invoices, loading, error, refresh: load };
}


