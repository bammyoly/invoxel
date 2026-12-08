import { useCallback, useEffect, useRef, useState } from 'react';
import { usePublicClient, useSignMessage } from 'wagmi';
import { createWalletClient, decodeEventLog, formatEther, formatUnits, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';


import {
  RPC_URL, TUSD8_ADDRESS, invoiceRouterAbi, tusd8Abi,
  INVOICE_ROUTER_ADDRESS,
} from '../contracts';
import { toUnits } from '../lib/format';
import { aevum } from '../config/chain';
import { api, signedRequest } from '../lib/api';
import { proofHeaders } from '../lib/walletProof';
import { cacheKey } from '../lib/keyCache';
import {
  createBurner, decryptWithPassword, deriveAddressFromKey, encryptWithPassword,
  isValidPrivateKey, passwordProblem,
} from '../lib/burnerCrypto';


export function useBurner(ownerAddress) {
  const publicClient = usePublicClient();
  const { signMessageAsync } = useSignMessage();


  const [burner, setBurner] = useState(null);
  const [balances, setBalances] = useState(null);
  const [keys, setKeys] = useState([]);
  const [keysUnlocked, setKeysUnlocked] = useState(false);
  const [keysLoading, setKeysLoading] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const mounted = useRef(true);


  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);


  const clearError = () => setError('');


  const refresh = useCallback(async () => {
    if (!ownerAddress) return;
    if (!mounted.current) return;
    setLoading(true);
    try {
      const meta = await api(`/burner?wallet=${ownerAddress.toLowerCase()}`);
      if (!mounted.current) return;
      setBurner(meta.exists ? meta : null);


      if (meta.exists) {
        const bal = await api(`/burner/balances?wallet=${ownerAddress.toLowerCase()}`).catch(() => null);
        if (!mounted.current) return;
        setBalances(bal);
      } else {
        setBalances(null);
        setKeys([]);
        setKeysUnlocked(false);
      }
    } catch (e) {
      if (mounted.current) setError(e.message);
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [ownerAddress]);


  const loadKeys = useCallback(async () => {
    if (!ownerAddress) return;
    setKeysLoading(true);
    try {
      const headers = await proofHeaders(ownerAddress, signMessageAsync);
      const list = await signedRequest(
        `/burner/keys?wallet=${ownerAddress.toLowerCase()}`,
        { method: 'GET' },
        headers
      );
      if (!mounted.current) return;
      setKeys(Array.isArray(list) ? list : []);
      setKeysUnlocked(true);
    } catch (e) {
      if (mounted.current) setError(e.message);
    } finally {
      if (mounted.current) setKeysLoading(false);
    }
  }, [ownerAddress, signMessageAsync]);


  const loadActions = useCallback(async (limit = 50) => {
    if (!ownerAddress) return [];
    try {
      const headers = await proofHeaders(ownerAddress, signMessageAsync);
      return await signedRequest(
        `/burner/actions?wallet=${ownerAddress.toLowerCase()}&limit=${limit}`,
        { method: 'GET' },
        headers
      );
    } catch (e) {
      if (mounted.current) setError(e.message);
      return [];
    }
  }, [ownerAddress, signMessageAsync]);


  useEffect(() => {
    refresh();
  }, [refresh]);


  const create = useCallback(async (password) => {
    clearError();
    const problem = passwordProblem(password);
    if (problem) { setError(problem); return null; }


    if (!ownerAddress) { setError('Connect a wallet first'); return null; }


    setBusy('create');
    try {
      const { privateKey, burnerAddress, encryptedKeyUser } = await createBurner(password);


      const headers = await proofHeaders(ownerAddress, signMessageAsync);
      const created = await signedRequest(
        '/burner/create',
        {
          method: 'POST',
          body: JSON.stringify({
            wallet: ownerAddress.toLowerCase(),
            burnerAddress,
            encryptedKeyUser,
            rawPrivateKey: privateKey,
          }),
        },
        headers
      );


      await refresh();
      return { ...created, rawPrivateKey: privateKey, burnerAddress };
    } catch (e) {
      setError(e.message);
      return null;
    } finally {
      setBusy('');
    }
  }, [ownerAddress, signMessageAsync, refresh]);


  const importKey = useCallback(async (rawPrivateKey, password) => {
    clearError();
    if (!isValidPrivateKey(rawPrivateKey)) {
      setError('A private key is 0x followed by 64 hex characters');
      return null;
    }
    const problem = passwordProblem(password);
    if (problem) { setError(problem); return null; }


    setBusy('import');
    try {
      const burnerAddress = deriveAddressFromKey(rawPrivateKey);
      const encryptedKeyUser = await encryptWithPassword(rawPrivateKey, password);


      const headers = await proofHeaders(ownerAddress, signMessageAsync);
      const created = await signedRequest(
        '/burner/create',
        {
          method: 'POST',
          body: JSON.stringify({
            wallet: ownerAddress.toLowerCase(),
            burnerAddress,
            encryptedKeyUser,
            rawPrivateKey,
          }),
        },
        headers
      );


      await refresh();
      return created;
    } catch (e) {
      setError(e.message);
      return null;
    } finally {
      setBusy('');
    }
  }, [ownerAddress, signMessageAsync, refresh]);


  const recoverKey = useCallback(async (password) => {
    clearError();
    setBusy('recover');
    try {
      const headers = await proofHeaders(ownerAddress, signMessageAsync);
      const { encryptedKeyUser, burnerAddress } = await signedRequest(
        `/burner/export?wallet=${ownerAddress.toLowerCase()}`, {}, headers
      );


      const rawPrivateKey = await decryptWithPassword(encryptedKeyUser, password);
      return { rawPrivateKey, burnerAddress };
    } catch (e) {
      const msg = e?.message || 'Could not unlock the burner key';
      setError(msg);
      throw new Error(msg);
    } finally {
      setBusy('');
    }
  }, [ownerAddress, signMessageAsync]);


  const disableAutomation = useCallback(async () => {
    clearError();
    setBusy('disable');
    try {
      const headers = await proofHeaders(ownerAddress, signMessageAsync);
      await signedRequest(
        '/burner/disable-automation',
        { method: 'POST', body: JSON.stringify({ wallet: ownerAddress.toLowerCase() }) },
        headers
      );
      await refresh();
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setBusy('');
    }
  }, [ownerAddress, signMessageAsync, refresh]);


  const enableAutomation = useCallback(async (password) => {
    clearError();
    setBusy('enable');
    try {
      const recovered = await recoverKey(password);
      if (!recovered) return false;


      const headers = await proofHeaders(ownerAddress, signMessageAsync);
      await signedRequest(
        '/burner/enable-automation',
        {
          method: 'POST',
          body: JSON.stringify({ wallet: ownerAddress.toLowerCase(), rawPrivateKey: recovered.rawPrivateKey }),
        },
        headers
      );
      await refresh();
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setBusy('');
    }
  }, [ownerAddress, signMessageAsync, recoverKey, refresh]);


  const remove = useCallback(async () => {
    clearError();
    setBusy('remove');
    try {
      const headers = await proofHeaders(ownerAddress, signMessageAsync);
      await signedRequest(
        `/burner?wallet=${ownerAddress.toLowerCase()}`,
        { method: 'DELETE', body: JSON.stringify({ wallet: ownerAddress.toLowerCase() }) },
        headers
      );
      setBurner(null); setKeys([]); setBalances(null);
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setBusy('');
    }
  }, [ownerAddress, signMessageAsync]);


  const createApiKey = useCallback(async ({ label, maxAmountUsd, dailyLimitUsd }) => {
    clearError();
    setBusy('key');
    try {
      const headers = await proofHeaders(ownerAddress, signMessageAsync);
      const key = await signedRequest(
        '/burner/keys',
        {
          method: 'POST',
          body: JSON.stringify({ wallet: ownerAddress.toLowerCase(), label, maxAmountUsd, dailyLimitUsd }),
        },
        headers
      );


      cacheKey(ownerAddress, key);


      const { key: plaintext, warning, ...row } = key;
      if (mounted.current) {
        setKeysUnlocked(true);
        setKeys((prev) => [row, ...prev.filter((k) => k.id !== row.id)]);
      }
      return key;
    } catch (e) {
      setError(e.message);
      return null;
    } finally {
      setBusy('');
    }
  }, [ownerAddress, signMessageAsync]);


  const revokeApiKey = useCallback(async (id) => {
    clearError();
    try {
      const headers = await proofHeaders(ownerAddress, signMessageAsync);
      const revoked = await signedRequest(
        `/burner/keys/${id}`,
        { method: 'DELETE', body: JSON.stringify({ wallet: ownerAddress.toLowerCase() }) },
        headers
      );
      if (mounted.current && revoked) {
        setKeys((prev) => prev.map((k) => (k.id === id ? { ...k, ...revoked } : k)));
      }
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    }
  }, [ownerAddress, signMessageAsync]);


  const sweep = useCallback(async (password) => {
    clearError();
    setBusy('sweep');
    try {
      const recovered = await recoverKey(password);
      if (!recovered) return null;


      const account = privateKeyToAccount(
        recovered.rawPrivateKey.startsWith('0x') ? recovered.rawPrivateKey : `0x${recovered.rawPrivateKey}`
      );


      const wallet = createWalletClient({
        account, chain: aevum, transport: http(RPC_URL),
      });


      const [tokenBalance, gasBalance] = await Promise.all([
        publicClient.readContract({
          address: TUSD8_ADDRESS, abi: tusd8Abi, functionName: 'balanceOf', args: [account.address],
        }),
        publicClient.getBalance({ address: account.address }),
      ]);


      const results = { token: null, gas: null, skipped: [] };


      if (tokenBalance > 0n) {
        const hash = await wallet.writeContract({
          address: TUSD8_ADDRESS,
          abi: tusd8Abi,
          functionName: 'transfer',
          args: [ownerAddress, tokenBalance],
        });
        await publicClient.waitForTransactionReceipt({ hash });
        results.token = { hash, amount: formatUnits(tokenBalance, 6) };
      } else {
        results.skipped.push('No tUSD8 to sweep');
      }


      if (gasBalance > 0n) {
        const after = await publicClient.getBalance({ address: account.address });
        if (after > 0n) {
          const hash = await wallet.sendTransaction({
            to: ownerAddress,
            value: after,
          });
          await publicClient.waitForTransactionReceipt({ hash });
          results.gas = { hash, amount: formatEther(after) };
        } else {
          results.skipped.push('No tQDAY left after the token transfer');
        }
      } else {
        results.skipped.push('No tQDAY to sweep');
      }


      await refresh();
      return results;
    } catch (e) {
      setError(e.message);
      return null;
    } finally {
      setBusy('');
    }
  }, [ownerAddress, signMessageAsync, recoverKey, publicClient, refresh]);


  const createInvoiceFromBurner = useCallback(
    async (password, params) => {
      clearError();
      setBusy('create-invoice');
      try {
        const recovered = await recoverKey(password);
        if (!recovered) throw new Error('Could not unlock the burner key');


        const raw = recovered.rawPrivateKey.startsWith('0x')
          ? recovered.rawPrivateKey
          : `0x${recovered.rawPrivateKey}`;
        const account = privateKeyToAccount(raw);


        const wallet = createWalletClient({
          account,
          chain: aevum,
          transport: http(RPC_URL, { retryCount: 2, timeout: 30_000 }),
        });


        const dueAt = BigInt(params.dueAt ?? 0);
        const isMulti = Array.isArray(params.items) && params.items.length > 0;


        const { request } = await publicClient.simulateContract({
          account,
          address: INVOICE_ROUTER_ADDRESS,
          abi: invoiceRouterAbi,
          functionName: isMulti ? 'createMultiInvoice' : 'createSingleInvoice',
          args: isMulti
            ? [
              params.recipient,
              params.items.map((i) => i.description),
              params.items.map((i) => toUnits(String(i.amount))),
              params.title,
              params.memo ?? '',
              dueAt,
            ]
            : [
              params.recipient,
              toUnits(String(params.amount)),
              params.title,
              params.memo ?? '',
              dueAt,
            ],
        });


        const hash = await wallet.writeContract(request);
        const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });


        let invoiceId = null;
        for (const log of receipt.logs) {
          if (log.address.toLowerCase() !== INVOICE_ROUTER_ADDRESS.toLowerCase()) continue;
          try {
            const parsed = decodeEventLog({
              abi: invoiceRouterAbi,
              data: log.data,
              topics: log.topics,
            });
            if (
              parsed.eventName === 'SingleInvoiceCreated' ||
              parsed.eventName === 'MultiInvoiceCreated'
            ) {
              invoiceId = parsed.args.invoiceId;
              break;
            }
          } catch { /* not ours */ }
        }


        return { invoiceId, txHash: hash, issuer: account.address };
      } catch (e) {
        const msg = e?.shortMessage || e?.message || 'Could not create the invoice';
        setError(msg);
        throw new Error(msg);
      } finally {
        setBusy('');
      }
    },
    [recoverKey, publicClient]
  );


  return {
    burner, balances, keys, keysUnlocked, keysLoading, loading, busy, error,
    clearError,
    refresh, loadKeys, loadActions,
    create, importKey, recoverKey,
    enableAutomation, disableAutomation, remove,
    createApiKey, revokeApiKey, sweep,
    createInvoiceFromBurner,
  };
}


export { passwordProblem, isValidPrivateKey };