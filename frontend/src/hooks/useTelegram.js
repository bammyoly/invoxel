import { useCallback, useEffect, useRef, useState } from 'react';
import { useSignMessage } from 'wagmi';
import { api, signedRequest } from '../lib/api';
import { proofHeaders } from '../lib/walletProof';

/**
 * Telegram account linking and notification preferences.
 *
 * Linking needs a short-lived code from the dashboard, and issuing that code is
 * a privileged action — it is what would let someone else receive your payment
 * alerts. So every mutating call here carries a signed wallet proof.
 */
export function useTelegram(ownerAddress) {
  const { signMessageAsync } = useSignMessage();
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [linkCode, setLinkCode] = useState(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const refresh = useCallback(async () => {
    if (!ownerAddress) return;
    if (!mounted.current) return;
    setLoading(true);
    try {
      const data = await api(`/telegram/status?wallet=${ownerAddress.toLowerCase()}`);
      if (mounted.current) { setStatus(data); setError(''); }
    } catch (e) {
      if (mounted.current) setError(e.message);
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [ownerAddress]);

  useEffect(() => { refresh(); }, [refresh]);

  const withProof = useCallback(
    (path, options = {}) =>
      proofHeaders(ownerAddress, signMessageAsync).then((headers) =>
        signedRequest(path, { ...options, body: JSON.stringify({ wallet: ownerAddress.toLowerCase(), ...(options.payload ?? {}) }) }, headers)
      ),
    [ownerAddress, signMessageAsync]
  );

  /**
   * Issue a fresh link code. The previous one is invalidated server-side, so
   * pressing this twice does not leave two live codes lying around.
   */
  const generateCode = useCallback(async () => {
    setBusy('code');
    setError('');
    try {
      const res = await withProof('/telegram/link-code', { method: 'POST' });
      if (mounted.current) setLinkCode(res);
      return res;
    } catch (e) {
      if (mounted.current) setError(e.message);
      return null;
    } finally {
      setBusy('');
    }
  }, [withProof]);

  const setPrefs = useCallback(
    async (prefs) => {
      setBusy('prefs');
      try {
        await withProof('/telegram/prefs', { method: 'POST', payload: { prefs } });
        await refresh();
        return true;
      } catch (e) {
        setError(e.message);
        return false;
      } finally {
        setBusy('');
      }
    },
    [withProof, refresh]
  );

  const setMute = useCallback(
    async (seconds) => {
      setBusy('mute');
      try {
        await withProof('/telegram/mute', { method: 'POST', payload: { seconds } });
        await refresh();
        return true;
      } catch (e) {
        setError(e.message);
        return false;
      } finally {
        setBusy('');
      }
    },
    [withProof, refresh]
  );

  const unlink = useCallback(async () => {
    setBusy('unlink');
    try {
      await withProof('/telegram/unlink', { method: 'POST' });
      if (mounted.current) setLinkCode(null);
      await refresh();
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setBusy('');
    }
  }, [withProof, refresh]);

  return {
    status, loading, busy, error, linkCode,
    refresh, generateCode, setPrefs, setMute, unlink,
  };
}
