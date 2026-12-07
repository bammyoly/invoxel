import { useCallback, useEffect, useState } from 'react';
import { apiDashboard, apiInvoices, ApiError } from '../lib/api';

/**
 * Wallet-wide activity — the summary figures and the full invoice list.
 *
 * Several pages need the same two reads (overview, the invoice table, the
 * export panel). Fetching them once here and passing the result down keeps
 * each page from issuing its own pair and keeps the numbers consistent across
 * screens that are visible at different times.
 */
export function useActivity(address, { limit = 100, pollMs = 0 } = {}) {
  const [dashboard, setDashboard] = useState(null);
  const [invoices, setInvoices] = useState([]);
  const [loading, setLoading] = useState(Boolean(address));
  const [error, setError] = useState('');

  const load = useCallback(
    async ({ quiet = false } = {}) => {
      if (!address) return;
      if (!quiet) setLoading(true);
      try {
        const [dash, list] = await Promise.all([
          apiDashboard(address),
          apiInvoices({ party: address.toLowerCase(), limit }),
        ]);
        setDashboard(dash);
        setInvoices(list.invoices ?? []);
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
    [address, limit]
  );

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!pollMs || !address) return;
    const t = setInterval(() => load({ quiet: true }), pollMs);
    return () => clearInterval(t);
  }, [pollMs, address, load]);

  return { dashboard, invoices, loading, error, refresh: load };
}
