import { useCallback, useEffect, useRef, useState } from 'react';
import { usePublicClient } from 'wagmi';
import { formatUnits } from 'viem';
import { invoiceRouterAbi, INVOICE_ROUTER_ADDRESS } from '../contracts';
import { apiInvoice, ApiError } from '../lib/api';

const STATUS = ['PENDING', 'PAID', 'CANCELLED', 'EXPIRED'];
const KIND = ['SINGLE', 'MULTI'];
const fmt = (v) => formatUnits(BigInt(v), 6);

/**
 * Reads the contract directly and shapes the result like an API response.
 *
 * The indexer runs on a 12s poll, so for the first few seconds after creation
 * the API returns 404. Falling back to the chain means a freshly created
 * invoice opens immediately instead of showing "not found" to the person who
 * just made it.
 */
async function readFromChain(publicClient, invoiceId) {
  const [inv, items] = await Promise.all([
    publicClient.readContract({
      address: INVOICE_ROUTER_ADDRESS,
      abi: invoiceRouterAbi,
      functionName: 'getInvoice',
      args: [invoiceId],
    }),
    publicClient.readContract({
      address: INVOICE_ROUTER_ADDRESS,
      abi: invoiceRouterAbi,
      functionName: 'getAllItems',
      args: [invoiceId],
    }),
  ]);

  const [creator, recipient, kind, status, title, memo, createdAt, dueAt, itemCount, paidItems, totalAmount, paidAmount] = inv;
  const [descriptions, amounts, paidStatus, paidByList, paidAtList] = items;

  const now = BigInt(Math.floor(Date.now() / 1000));
  const overdue = Number(status) === 0 && dueAt > 0n && now > dueAt;

  return {
    id: invoiceId,
    creator: creator.toLowerCase(),
    recipient: recipient.toLowerCase(),
    kind: KIND[Number(kind)],
    status: overdue ? 'EXPIRED' : STATUS[Number(status)],
    onChainStatus: STATUS[Number(status)],
    isOverdue: overdue,
    title,
    memo,
    itemCount: Number(itemCount),
    paidItems: Number(paidItems),
    totalAmount: fmt(totalAmount),
    paidAmount: fmt(paidAmount),
    outstanding: fmt(totalAmount - paidAmount),
    totalAmountRaw: totalAmount.toString(),
    dueAt: dueAt > 0n ? Number(dueAt) : null,
    createdAt: Number(createdAt),
    items: descriptions.map((description, i) => ({
      index: i,
      description,
      amount: fmt(amounts[i]),
      amountRaw: amounts[i].toString(),
      paid: paidStatus[i],
      paidBy: paidByList[i] === '0x0000000000000000000000000000000000000000' ? null : paidByList[i].toLowerCase(),
      paidAt: Number(paidAtList[i]) || null,
      rail: null, // only the indexer knows which rail was used
    })),
    _source: 'chain',
  };
}

export function useInvoice(invoiceId, { pollMs = 0 } = {}) {
  const publicClient = usePublicClient();
  const [invoice, setInvoice] = useState(null);
  const [loading, setLoading] = useState(Boolean(invoiceId));
  const [error, setError] = useState(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(
    async ({ quiet = false } = {}) => {
      if (!invoiceId) return;
      if (!quiet) setLoading(true);
      try {
        const data = await apiInvoice(invoiceId);
        if (mounted.current) { setInvoice(data); setError(null); }
      } catch (e) {
        // 404 just means the indexer hasn't got there yet; the chain has it.
        const recoverable = e instanceof ApiError && (e.status === 404 || e.code === 'OFFLINE');
        if (recoverable && publicClient) {
          try {
            const onChain = await readFromChain(publicClient, invoiceId);
            if (mounted.current) { setInvoice(onChain); setError(null); }
          } catch (chainErr) {
            if (mounted.current) {
              setError(
                /NotFound/.test(chainErr?.message ?? '')
                  ? new Error('No invoice with that ID exists on Aevum.')
                  : chainErr
              );
            }
          }
        } else if (mounted.current) {
          setError(e);
        }
      } finally {
        if (mounted.current && !quiet) setLoading(false);
      }
    },
    [invoiceId, publicClient]
  );

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!pollMs || !invoiceId) return;
    const t = setInterval(() => load({ quiet: true }), pollMs);
    return () => clearInterval(t);
  }, [pollMs, invoiceId, load]);

  return { invoice, loading, error, refresh: load };
}
