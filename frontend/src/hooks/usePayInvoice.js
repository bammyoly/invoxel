import { useCallback, useRef, useState } from 'react';
import { usePublicClient, useSignTypedData, useWriteContract } from 'wagmi';

import {
  invoiceRouterAbi, INVOICE_ROUTER_ADDRESS, tusd8Abi, TUSD8_ADDRESS, CHAIN_ID,
} from '../contracts';
import { apiQuote, apiRelayAuthorization, apiRelayPermit } from '../lib/api';

/** tUSD8's EIP-712 domain, verified byte-for-byte against the live token. */
const DOMAIN = {
  name: 'tUSD8',
  version: '2',
  chainId: CHAIN_ID,
  verifyingContract: TUSD8_ADDRESS,
};

const RECEIVE_TYPES = {
  ReceiveWithAuthorization: [
    { name: 'from', type: 'address' },
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' },
    { name: 'validBefore', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' },
  ],
};

const PERMIT_TYPES = {
  Permit: [
    { name: 'owner', type: 'address' },
    { name: 'spender', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
};

/**
 * Split a 65-byte signature.
 *
 * Some wallets return v as 0/1 rather than 27/28. ecrecover only accepts the
 * latter, so normalise — otherwise the token rejects a perfectly valid
 * signature and the failure looks like a signing bug.
 */
function splitSignature(sig) {
  const r = `0x${sig.slice(2, 66)}`;
  const s = `0x${sig.slice(66, 130)}`;
  let v = parseInt(sig.slice(130, 132), 16);
  if (v < 27) v += 27;
  return { v, r, s };
}

function freshNonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `0x${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

const ONE_HOUR = 3600;

/**
 * Settlement across all three rails.
 *
 * `step` drives the UI's progress list; `rail` records which path ran so the
 * success screen can say how it settled.
 */
export function usePayInvoice({ invoiceId, payer, onSettled }) {
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const { signTypedDataAsync } = useSignTypedData();

  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState(-1);
  const [failedAt, setFailedAt] = useState(null);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  // The step is mirrored into a ref because the failure handler would
  // otherwise read whatever `step` was when the callback was created, and
  // blame the wrong line in the progress list.
  const stepRef = useRef(-1);
  const goto = useCallback((n) => { stepRef.current = n; setStep(n); }, []);

  const reset = useCallback(() => {
    stepRef.current = -1;
    setBusy(false); setStep(-1); setFailedAt(null); setError(''); setResult(null);
  }, []);

  /** Authoritative amount for the chosen lines, read from the contract. */
  const quote = useCallback(
    async (itemIndexes) => {
      try {
        const q = await apiQuote(invoiceId, itemIndexes);
        return BigInt(q.value);
      } catch {
        // Backend unreachable — ask the chain directly rather than guessing.
        return publicClient.readContract({
          address: INVOICE_ROUTER_ADDRESS,
          abi: invoiceRouterAbi,
          functionName: 'quoteItems',
          args: [invoiceId, itemIndexes.map((i) => BigInt(i))],
        });
      }
    },
    [invoiceId, publicClient]
  );

  function fail(err) {
    const msg = err?.shortMessage || err?.message || 'Payment failed';
    setFailedAt(stepRef.current);
    setError(
      /User rejected|denied/i.test(msg)
        ? 'You rejected the request in your wallet.'
        : msg
    );
    setBusy(false);
  }

  // ── Rail 3: gasless ───────────────────────────────────────────────────────
  const payGasless = useCallback(
    async (itemIndexes) => {
      reset(); setBusy(true);
      try {
        goto(0);
        const value = await quote(itemIndexes);

        goto(1);
        const validBefore = BigInt(Math.floor(Date.now() / 1000) + ONE_HOUR);
        const nonce = freshNonce();
        const signature = await signTypedDataAsync({
          domain: DOMAIN,
          types: RECEIVE_TYPES,
          primaryType: 'ReceiveWithAuthorization',
          message: {
            from: payer,
            to: INVOICE_ROUTER_ADDRESS,
            value,
            validAfter: 0n,
            validBefore,
            nonce,
          },
        });
        const { v, r, s } = splitSignature(signature);

        goto(2);
        const relayed = await apiRelayAuthorization({
          invoiceId,
          itemIndexes,
          value: value.toString(),
          validAfter: '0',
          validBefore: validBefore.toString(),
          nonce, v, r, s,
        });

        goto(3);
        setResult({ rail: 'AUTHORIZATION', txHash: relayed.txHash, value });
        setBusy(false);
        onSettled?.();
      } catch (e) {
        fail(e);
      }
    },
    [invoiceId, payer, quote, signTypedDataAsync, reset, onSettled, goto]
  );

  // ── Rail 2: permit ────────────────────────────────────────────────────────
  const payWithPermit = useCallback(
    async (itemIndexes) => {
      reset(); setBusy(true);
      try {
        goto(0);
        const value = await quote(itemIndexes);
        const nonce = await publicClient.readContract({
          address: TUSD8_ADDRESS, abi: tusd8Abi, functionName: 'nonces', args: [payer],
        });

        goto(1);
        const deadline = BigInt(Math.floor(Date.now() / 1000) + ONE_HOUR);
        const signature = await signTypedDataAsync({
          domain: DOMAIN,
          types: PERMIT_TYPES,
          primaryType: 'Permit',
          message: {
            owner: payer,
            spender: INVOICE_ROUTER_ADDRESS,
            value,
            nonce,
            deadline,
          },
        });
        const { v, r, s } = splitSignature(signature);

        goto(2);
        const relayed = await apiRelayPermit({
          invoiceId,
          itemIndexes,
          value: value.toString(),
          deadline: deadline.toString(),
          v, r, s,
        });

        goto(3);
        setResult({ rail: 'PERMIT', txHash: relayed.txHash, value });
        setBusy(false);
        onSettled?.();
      } catch (e) {
        fail(e);
      }
    },
    [invoiceId, payer, quote, publicClient, signTypedDataAsync, reset, onSettled, goto]
  );

  // ── Rail 1: direct ────────────────────────────────────────────────────────
  const payDirect = useCallback(
    async (itemIndexes, isMulti) => {
      reset(); setBusy(true);
      try {
        goto(0);
        const value = await quote(itemIndexes);

        const allowance = await publicClient.readContract({
          address: TUSD8_ADDRESS, abi: tusd8Abi, functionName: 'allowance',
          args: [payer, INVOICE_ROUTER_ADDRESS],
        });

        if (allowance < value) {
          goto(1);
          const approveHash = await writeContractAsync({
            address: TUSD8_ADDRESS, abi: tusd8Abi, functionName: 'approve',
            args: [INVOICE_ROUTER_ADDRESS, value],
          });
          await publicClient.waitForTransactionReceipt({ hash: approveHash });
        }

        goto(2);
        // payItems is MULTI-only on-chain; a single invoice must use payItem.
        const useBatch = isMulti && itemIndexes.length > 1;
        const hash = await writeContractAsync({
          address: INVOICE_ROUTER_ADDRESS,
          abi: invoiceRouterAbi,
          functionName: useBatch ? 'payItems' : 'payItem',
          args: useBatch
            ? [invoiceId, itemIndexes.map((i) => BigInt(i))]
            : [invoiceId, BigInt(itemIndexes[0])],
        });
        await publicClient.waitForTransactionReceipt({ hash });

        goto(3);
        setResult({ rail: 'DIRECT', txHash: hash, value });
        setBusy(false);
        onSettled?.();
      } catch (e) {
        fail(e);
      }
    },
    [invoiceId, payer, quote, publicClient, writeContractAsync, reset, onSettled, goto]
  );

  return { busy, step, failedAt, error, result, reset, payGasless, payWithPermit, payDirect, quote };
}

export const RAIL_STEPS = {
  AUTHORIZATION: ['Read the amount due', 'Sign the authorization', 'Relayer submits it', 'Settled'],
  PERMIT: ['Read the amount due', 'Sign the permit', 'Relayer submits it', 'Settled'],
  DIRECT: ['Read the amount due', 'Approve tUSD8', 'Send the payment', 'Settled'],
};
