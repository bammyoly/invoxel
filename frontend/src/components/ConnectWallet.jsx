import { useEffect, useRef, useState } from 'react';
import { useAccount, useBalance, useChainId, useConnect, useDisconnect, useReadContract } from 'wagmi';
import { formatEther, formatUnits } from 'viem';

import { aevum } from '../config/chain';
import { TUSD8_ADDRESS, TUSD8_DECIMALS, tusd8Abi, explorerAddress } from '../contracts';
import { short, usd } from '../lib/format';

/**
 * Wallet connection.
 *
 * A dropdown rather than a modal. A modal blocks the page and makes choosing a
 * wallet feel like a system dialog; a menu attached to the button keeps the
 * visitor in the page and lets the list be styled like the rest of the product.
 *
 * The button itself is deliberately the same shape and weight as the primary
 * call to action — on the marketing header it *is* the primary action, and a
 * mismatched one reads as third-party chrome bolted onto the design.
 */

function WalletIcon({ name }) {
  // Generic marks rather than vendor logos — accurate enough to tell the
  // options apart without shipping someone else's brand assets.
  const common = { width: 18, height: 18, viewBox: '0 0 20 20', fill: 'none', 'aria-hidden': true };

  if (name?.toLowerCase().includes('meta')) {
    return (
      <svg {...common}>
        <path d="M3 6.2 5.1 3l2.9 1.9h4L14.9 3 17 6.2l-2 8.6-3.1-2.1H8.1l-3.1 2.1-2-8.6Z"
              stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
        <path d="M7.6 8.4h4.8M7.6 11h3" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
      </svg>
    );
  }
  if (name?.toLowerCase().includes('walletconnect')) {
    return (
      <svg {...common}>
        <path d="M6 8.4a4.6 4.6 0 0 1 8 0l.7.8-1 1-.7-.7a3.2 3.2 0 0 0-5.9 0l-.8.7-1-1 .7-.8Z"
            stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
        <path d="M8.4 10.6h3.2l.8.8v2h-4.8v-2l.8-.8Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <rect x="2.5" y="4.5" width="15" height="11" rx="2.2" stroke="currentColor" strokeWidth="1.35" />
      <circle cx="13.5" cy="10" r="1.2" stroke="currentColor" strokeWidth="1.35" />
    </svg>
  );
}

function Chevron({ open }) {
  return (
    <svg
      width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden
      className={`transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
    >
      <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export default function ConnectWallet({ variant = 'primary', size = 'md' }) {
  const { address, isConnected, isConnecting } = useAccount();
  const chainId = useChainId();
  const { connectors, connectAsync, isPending } = useConnect();
  const { disconnect } = useDisconnect();

  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  const wrapRef = useRef(null);

  const { data: gasBalance } = useBalance({ address, query: { enabled: isConnected } });
  const { data: tokenBalance } = useReadContract({
    address: TUSD8_ADDRESS,
    abi: tusd8Abi,
    functionName: 'balanceOf',
    args: address ? [address] : undefined,
    query: { enabled: Boolean(address) },
  });

  // Close on any outside click or Escape — an open menu that will not go away
  // is the fastest way to make a custom control feel worse than the default.
  useEffect(() => {
    if (!open) return;

    const onDown = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };

    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  function copy(value, what) {
    navigator.clipboard?.writeText(value);
    setCopied(what);
    setTimeout(() => setCopied(''), 1600);
  }

  // ── Disconnected ──────────────────────────────────────────────────────────
  if (!isConnected) {
    return (
      <div ref={wrapRef} className="relative">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-haspopup="menu"
          className={`btn-primary ${size === 'sm' ? 'btn-sm' : ''}`}
        >
          <svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden>
            <rect x="2.5" y="5" width="15" height="11" rx="2.2" stroke="currentColor" strokeWidth="1.6" />
            <circle cx="13.6" cy="10.5" r="1.3" fill="currentColor" />
          </svg>
          {isConnecting || isPending ? 'Connecting…' : 'Connect wallet'}
          <Chevron open={open} />
        </button>

        {open && (
          <div
            role="menu"
            className="absolute right-0 top-[calc(100%+10px)] z-50 w-[286px] overflow-hidden rounded-2xl border border-line bg-surface p-2"
            style={{ boxShadow: 'var(--shadow-lg)' }}
          >
            <p className="px-3 pb-2 pt-2 text-[10px] uppercase tracking-[0.18em] text-quiet">
              Choose a wallet
            </p>

            {connectors.map((connector) => (
              <button
                key={connector.uid}
                type="button"
                role="menuitem"
                onClick={async () => {
                  setError('');
                  try {
                    await connectAsync({ connector });
                    setOpen(false);
                  } catch (e) {
                    setError(
                      /rejected|denied/i.test(e?.message ?? '')
                        ? 'Connection was declined.'
                        : e?.shortMessage || e?.message || 'Could not connect.'
                    );
                  }
                }}
                className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-inset"
              >
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-line bg-inset text-ink-soft">
                  <WalletIcon name={connector.name} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12.5px] text-ink">{connector.name}</span>
                  <span className="block text-[10px] text-quiet">
                    {connector.type === 'injected' ? 'Browser extension' : 'Mobile & desktop'}
                  </span>
                </span>
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden
                     className="shrink-0 text-quiet">
                  <path d="M3 8h10M9 4l4 4-4 4" stroke="currentColor" strokeWidth="1.6"
                        strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            ))}

            {error && (
              <p className="mt-2 border-t border-line px-3 pb-1 pt-3 text-[11px] text-bad">
                {error}
              </p>
            )}

            <p className="mt-2 border-t border-line px-3 pb-1 pt-3 text-[10px] leading-relaxed text-quiet">
              You are connecting to <strong className="text-ink-soft">{aevum.name}</strong>.
              Nothing here costs real value.
            </p>
          </div>
        )}
      </div>
    );
  }

  // ── Connected ─────────────────────────────────────────────────────────────
  const onWrongChain = chainId !== aevum.id;

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="menu"
        className={`btn-ghost ${size === 'sm' ? 'btn-sm' : ''}`}
      >
        <span className={`h-1.5 w-1.5 rounded-full ${onWrongChain ? 'bg-warn' : 'bg-ok'}`} />
        <span className="font-mono">{short(address, 4)}</span>
        <Chevron open={open} />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 top-[calc(100%+10px)] z-50 w-[300px] overflow-hidden rounded-2xl border border-line bg-surface"
          style={{ boxShadow: 'var(--shadow-lg)' }}
        >
          <div className="border-b border-line px-5 py-4">
            <p className="label mb-1.5">Connected</p>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate text-[11px] text-ink">{address}</code>
              <button
                type="button"
                onClick={() => copy(address, 'address')}
                className="shrink-0 rounded-md border border-line px-2 py-1 text-[9.5px] uppercase tracking-wider text-quiet hover:border-accent hover:text-accent"
              >
                {copied === 'address' ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>

          <div className="border-b border-line px-5 py-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-[10px] uppercase tracking-[0.16em] text-quiet">Network</p>
                <p className={`mt-1 text-[12px] ${onWrongChain ? 'text-warn' : 'text-ink'}`}>
                  {onWrongChain ? `Wrong network (chain ${chainId})` : aevum.name}
                </p>
              </div>
              <span className={`chip ${onWrongChain ? 'chip-warn' : 'chip-ok'}`}>
                {onWrongChain ? 'Switch' : '44005'}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 divide-x divide-line border-b border-line">
            <div className="px-5 py-4">
              <p className="text-[10px] uppercase tracking-[0.16em] text-quiet">tUSD8</p>
              <p className="mt-1 text-[15px] font-semibold tabular-nums text-ink">
                {tokenBalance !== undefined ? usd(formatUnits(tokenBalance, TUSD8_DECIMALS)) : '—'}
              </p>
            </div>
            <div className="px-5 py-4">
              <p className="text-[10px] uppercase tracking-[0.16em] text-quiet">tQDAY</p>
              <p className="mt-1 text-[15px] font-semibold tabular-nums text-ink">
                {gasBalance ? Number(formatEther(gasBalance.value)).toFixed(4) : '—'}
              </p>
            </div>
          </div>

          <div className="p-2">
            <a
              href={explorerAddress(address)}
              target="_blank"
              rel="noreferrer"
              className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[12px] text-ink-soft transition-colors hover:bg-inset"
            >
              <span className="grid h-7 w-7 place-items-center rounded-lg border border-line bg-inset">
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden>
                  <path d="M6 3h7v7M13 3L4 12" stroke="currentColor" strokeWidth="1.5"
                        strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
              View on explorer
            </a>

            <button
              type="button"
              onClick={() => { setOpen(false); disconnect(); }}
              className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[12px] text-bad transition-colors hover:bg-bad/10"
            >
              <span className="grid h-7 w-7 place-items-center rounded-lg border border-bad/25">
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden>
                  <path d="M10 2.5H4.5A1.5 1.5 0 0 0 3 4v8a1.5 1.5 0 0 0 1.5 1.5H10M9 8h6M12.5 5.5 15 8l-2.5 2.5"
                        stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
              Disconnect
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
