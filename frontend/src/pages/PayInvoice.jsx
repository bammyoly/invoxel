import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useAccount, useBalance, useReadContract } from 'wagmi';
import { formatUnits } from 'viem';

import { tusd8Abi, TUSD8_ADDRESS } from '../contracts';
import { useInvoice } from '../hooks/useInvoice';
import { decodeQrFromFile } from '../components/app/QrCode';
import { RAIL_STEPS, usePayInvoice } from '../hooks/usePayInvoice';
import {
  addressUrl, dueLabel, isInvoiceId, RAIL_LABEL, short, timeAgo, txUrl, usd,
} from '../lib/format';
import ConnectWallet from '../components/ConnectWallet';
import {
  Alert, CopyButton, Field, PageHeader, Panel, Spinner, StatusBadge, Steps,
} from '../components/ui';

const RAILS = [
  {
    id: 'AUTHORIZATION',
    name: 'Gasless',
    tag: 'Recommended',
    blurb: 'Sign once. A relayer submits it and pays the gas — you need no tQDAY at all.',
    needsGas: false,
  },
  {
    id: 'PERMIT',
    name: 'Permit',
    blurb: 'Sign an allowance and pay in a single transaction. Also submitted for you.',
    needsGas: false,
  },
  {
    id: 'DIRECT',
    name: 'Direct',
    blurb: 'Approve, then pay, from your own wallet. Two transactions and you cover the gas.',
    needsGas: true,
  },
];

// ── Invoice lookup, when no id is in the URL ────────────────────────────────

/**
 * Accept whatever shape a payer is most likely to have: a full payment link, a
 * bare invoice id, or an invoice id embedded in a URL of any layout. Pasted
 * text from a chat message and a scanned code both arrive as the same thing.
 */
function resolveInvoiceRef(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return null;

  // A bare id is the simplest case.
  if (isInvoiceId(raw)) return raw;

  // Otherwise hunt for a 32-byte hex id anywhere in what was supplied.
  const match = raw.match(/0x[a-fA-F0-9]{64}/);
  return match ? match[0] : null;
}

function Lookup() {
  const [value, setValue] = useState('');
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState('');
  const navigate = useNavigate();

  const resolved = resolveInvoiceRef(value);

  async function onFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;

    setScanning(true);
    setScanError('');
    try {
      const data = await decodeQrFromFile(file);
      const id = resolveInvoiceRef(data);
      if (!id) {
        setScanError('That code did not contain an INVOXEL payment link.');
      } else {
        setValue(data);
        navigate(`/app/pay/${id}`);
      }
    } catch (err) {
      setScanError(err?.message || 'Could not read that image.');
    } finally {
      setScanning(false);
      // Allow re-uploading the same file after a failed attempt.
      e.target.value = '';
    }
  }

  return (
    <div className="mx-auto max-w-xl px-4 py-16">
      <PageHeader
        eyebrow="Pay an invoice"
        title="Open an invoice."
        subtitle="Paste the payment link you were sent, or upload a photo of its QR code."
      />

      <Panel>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (resolved) navigate(`/app/pay/${resolved}`);
          }}
          className="space-y-5"
        >
          <Field label="Payment link or invoice ID" error={value.trim() && !resolved ? 'No invoice id found in that text.' : null}>
            <input
              className="field"
              placeholder="https://…/app/pay/0x…  or  0x…"
              spellCheck={false}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </Field>

          <button type="submit" disabled={!resolved} className="btn-primary w-full">
            Open invoice
          </button>
        </form>

        <div className="my-6 flex items-center gap-4">
          <span className="hairline flex-1" />
          <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-quiet">or</span>
          <span className="hairline flex-1" />
        </div>

        <label className="flex cursor-pointer flex-col items-center gap-3 rounded-xl border border-dashed border-line-strong px-6 py-8 transition-colors hover:border-accent hover:bg-inset">
          <span className="grid h-11 w-11 place-items-center rounded-xl border border-line bg-inset text-accent">
            <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden>
              <rect x="3" y="3" width="5.5" height="5.5" rx="1" stroke="currentColor" strokeWidth="1.4" />
              <rect x="11.5" y="3" width="5.5" height="5.5" rx="1" stroke="currentColor" strokeWidth="1.4" />
              <rect x="3" y="11.5" width="5.5" height="5.5" rx="1" stroke="currentColor" strokeWidth="1.4" />
              <path d="M11.5 11.5h2.2v2.2h-2.2zM15 15h2v2h-2z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
            </svg>
          </span>
          <span className="text-[12px] text-ink">
            {scanning ? 'Reading code…' : 'Upload a QR code'}
          </span>
          <span className="text-[10.5px] text-quiet">PNG or JPG from your camera roll</span>

          <input type="file" accept="image/*" className="sr-only" onChange={onFile} disabled={scanning} />
        </label>

        {scanning && <Spinner className="mt-4 text-accent" />}
        {scanError && (
          <div className="mt-4">
            <Alert kind="error">{scanError}</Alert>
          </div>
        )}
      </Panel>
    </div>
  );
}

function Row({ label, children }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2">
      <span className="label shrink-0">{label}</span>
      <span className="min-w-0 truncate text-right text-[12px] text-ink">{children}</span>
    </div>
  );
}

/** Split out so the hooks below never sit behind a conditional return. */
export default function PayInvoice() {
  const { invoiceId } = useParams();
  return invoiceId ? <InvoiceView invoiceId={invoiceId} /> : <Lookup />;
}

function InvoiceView({ invoiceId }) {
  const { address, isConnected } = useAccount();
  const { invoice, loading, error, refresh } = useInvoice(invoiceId, { pollMs: 12_000 });
  const [rail, setRail] = useState('AUTHORIZATION');
  const [selected, setSelected] = useState(null); // null = "everything unpaid"

  const pay = usePayInvoice({ invoiceId, payer: address, onSettled: refresh });

  const { data: tokenBalance } = useReadContract({
    address: TUSD8_ADDRESS, abi: tusd8Abi, functionName: 'balanceOf',
    args: address ? [address] : undefined,
    query: { enabled: Boolean(address), refetchInterval: 15_000 },
  });
  const { data: gasBalance } = useBalance({ address, query: { enabled: Boolean(address) } });

  const unpaid = useMemo(
    () => (invoice?.items ?? []).filter((i) => !i.paid).map((i) => i.index),
    [invoice]
  );

  // Default to settling everything outstanding.
  useEffect(() => {
    if (invoice && selected === null) setSelected(unpaid);
  }, [invoice, unpaid, selected]);

  const chosen = selected ?? unpaid;

  const chosenTotal = useMemo(() => {
    if (!invoice) return 0n;
    return invoice.items
      .filter((i) => chosen.includes(i.index) && !i.paid)
      .reduce((a, i) => a + BigInt(i.amountRaw), 0n);
  }, [invoice, chosen]);

  if (loading && !invoice) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-24 text-center">
        <Spinner className="text-accent" />
        <p className="mt-3 text-[11px] text-quiet">Loading invoice…</p>
      </div>
    );
  }

  if (error && !invoice) {
    return (
      <div className="mx-auto max-w-xl px-4 py-24">
        <PageHeader eyebrow="Pay an invoice" title="Not found." />
        <Alert kind="error">{error.message}</Alert>
      </div>
    );
  }

  const isRecipient = isConnected && address?.toLowerCase() === invoice.recipient;
  const isCreator = isConnected && address?.toLowerCase() === invoice.creator;
  const payable = invoice.status === 'PENDING';
  const balance = tokenBalance !== undefined ? BigInt(tokenBalance) : null;
  const shortOfFunds = balance !== null && chosenTotal > balance;
  const noGas = gasBalance ? gasBalance.value === 0n : false;

  // ── Settled ───────────────────────────────────────────────────────────────
  if (pay.result) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-20">
        <PageHeader eyebrow="Payment settled" title="Paid." />
        <Panel className="space-y-5">
          <div>
            <p className="label mb-1">Amount</p>
            <p className="text-2xl text-ink">
              {usd(formatUnits(pay.result.value, 6))} <span className="text-sm text-quiet">tUSD8</span>
            </p>
          </div>
          <Row label="Settled via">{RAIL_LABEL[pay.result.rail]}</Row>
          {pay.result.rail !== 'DIRECT' && (
            <Alert kind="success" title="You spent no gas">
              The relayer submitted this transaction and paid the tQDAY. Your
              native balance is untouched.
            </Alert>
          )}
          <div className="flex flex-wrap gap-3 pt-1">
            <a href={txUrl(pay.result.txHash)} target="_blank" rel="noreferrer" className="btn-primary">
              View transaction
            </a>
            <button type="button" onClick={() => { pay.reset(); setSelected(null); refresh(); }} className="btn-ghost">
              Back to invoice
            </button>
          </div>
        </Panel>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-16">
      <PageHeader
        eyebrow={`Invoice · ${invoice.kind === 'MULTI' ? 'Itemized' : 'Single'}`}
        title={invoice.title}
        right={<StatusBadge status={invoice.status} />}
      />

      {/* ── Summary ───────────────────────────────────────────────────── */}
      <Panel className="mb-4">
        <div className="mb-4 flex items-end justify-between gap-4 border-b border-line pb-4">
          <div>
            <p className="label mb-1">{payable ? 'Amount due' : 'Invoice total'}</p>
            <p className="text-3xl text-ink">
              {usd(payable ? invoice.outstanding : invoice.totalAmount)}
              <span className="ml-2 text-sm text-quiet">tUSD8</span>
            </p>
          </div>
          {invoice.kind === 'MULTI' && (
            <p className="text-[11px] text-quiet">
              {invoice.paidItems} of {invoice.itemCount} lines paid
            </p>
          )}
        </div>

        <div className="divide-y divide-line">
          <Row label="From">
            <a href={addressUrl(invoice.creator)} target="_blank" rel="noreferrer" className="text-accent hover:text-accent">
              {short(invoice.creator, 6)}
            </a>
          </Row>
          <Row label="Billed to">
            <span className={isRecipient ? 'text-ok' : ''}>
              {short(invoice.recipient, 6)}{isRecipient && ' (you)'}
            </span>
          </Row>
          {invoice.memo && <Row label="Memo">{invoice.memo}</Row>}
          <Row label="Issued">{timeAgo(invoice.createdAt)}</Row>
          <Row label="Terms">{dueLabel(invoice.dueAt)}</Row>
          {invoice.paidAt && <Row label="Paid">{timeAgo(invoice.paidAt)}</Row>}
        </div>

        <div className="mt-4 flex items-center gap-2 border-t border-line pt-4">
          <code className="min-w-0 flex-1 truncate text-[10px] text-quiet">{invoice.id}</code>
          <CopyButton value={invoice.id} label="Copy ID" />
          <CopyButton value={window.location.href} label="Copy link" />
        </div>
      </Panel>

      {/* ── Line items ────────────────────────────────────────────────── */}
      {invoice.kind === 'MULTI' && (
        <Panel className="mb-4">
          <div className="mb-3 flex items-center justify-between">
            <p className="label">Line items</p>
            {payable && isRecipient && unpaid.length > 1 && (
              <div className="flex gap-2">
                <button type="button" className="btn-ghost px-2 py-1 text-[10px]" onClick={() => setSelected(unpaid)}>
                  Select all
                </button>
                <button type="button" className="btn-ghost px-2 py-1 text-[10px]" onClick={() => setSelected([])}>
                  Clear
                </button>
              </div>
            )}
          </div>

          <div className="divide-y divide-line">
            {invoice.items.map((item) => {
              const selectable = payable && isRecipient && !item.paid;
              const isOn = chosen.includes(item.index);
              return (
                <label
                  key={item.index}
                  className={`row-hover flex items-center gap-3 py-2.5 ${
                    selectable ? 'cursor-pointer' : ''
                  } ${item.paid ? 'opacity-50' : ''}`}
                >
                  {selectable ? (
                    <input
                      type="checkbox"
                      checked={isOn}
                      onChange={(e) =>
                        setSelected((prev) => {
                          const base = prev ?? unpaid;
                          return e.target.checked
                            ? [...new Set([...base, item.index])].sort((a, b) => a - b)
                            : base.filter((i) => i !== item.index);
                        })
                      }
                      className="h-3.5 w-3.5 shrink-0 accent-accent"
                    />
                  ) : (
                    <span className="w-3.5 shrink-0 text-center text-[10px] text-quiet">
                      {item.paid ? '✓' : '·'}
                    </span>
                  )}

                  <span className="w-5 shrink-0 text-[10px] text-quiet">{item.index + 1}</span>

                  <span className={`min-w-0 flex-1 truncate text-[12px] ${item.paid ? 'text-quiet line-through' : 'text-ink'}`}>
                    {item.description}
                  </span>

                  {item.paid && item.rail && (
                    <span className="shrink-0 border border-line px-1.5 py-0.5 text-[9px] uppercase tracking-wider text-quiet">
                      {RAIL_LABEL[item.rail]}
                    </span>
                  )}

                  <span className="shrink-0 text-right text-[12px] tabular-nums text-ink-soft">
                    {usd(item.amount)}
                  </span>
                </label>
              );
            })}
          </div>
        </Panel>
      )}

      {/* ── Pay ───────────────────────────────────────────────────────── */}
      {!payable ? (
        <Alert kind={invoice.status === 'PAID' ? 'success' : 'warn'}>
          {invoice.status === 'PAID' && 'This invoice is fully settled.'}
          {invoice.status === 'CANCELLED' && 'The issuer cancelled this invoice.'}
          {invoice.status === 'EXPIRED' && 'This invoice passed its deadline and can no longer be paid.'}
        </Alert>
      ) : !isConnected ? (
        <Alert kind="info" title="Connect to pay">
          <div className="flex flex-wrap items-center gap-3">
            <span>Connect the wallet this invoice was billed to.</span>
            <ConnectWallet />
          </div>
        </Alert>
      ) : !isRecipient ? (
        <Alert kind="warn" title="Not your invoice">
          Only {short(invoice.recipient, 6)} can settle this.
          {isCreator && ' You issued it — share the payment link with them.'}
        </Alert>
      ) : (
        <Panel className="space-y-5">
          <div className="flex items-end justify-between gap-4">
            <div>
              <p className="label mb-1">Paying now</p>
              <p className="text-2xl text-ink">
                {usd(formatUnits(chosenTotal, 6))} <span className="text-sm text-quiet">tUSD8</span>
              </p>
            </div>
            <p className="text-[10px] text-quiet">
              Balance {balance === null ? '…' : usd(formatUnits(balance, 6))} tUSD8
            </p>
          </div>

          <div>
            <p className="label mb-2">How do you want to pay?</p>
            <div className="space-y-2">
              {RAILS.map((r) => {
                const blocked = r.needsGas && noGas;
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setRail(r.id)}
                    disabled={pay.busy}
                    className={`block w-full border p-3 text-left transition-colors ${
                      rail === r.id
                        ? 'border-accent/30 bg-accent-soft'
                        : 'border-line hover:border-line-strong'
                    } ${pay.busy ? 'opacity-60' : ''}`}
                  >
                    <div className="mb-1 flex items-center gap-2">
                      <span className={`text-[11px] uppercase tracking-[0.15em] ${rail === r.id ? 'text-accent' : 'text-ink'}`}>
                        {r.name}
                      </span>
                      {r.tag && (
                        <span className="border border-ok/30 bg-ok/12 px-1.5 py-0.5 text-[9px] uppercase tracking-wider text-ok">
                          {r.tag}
                        </span>
                      )}
                      {blocked && (
                        <span className="text-[9px] uppercase tracking-wider text-warn">
                          needs tQDAY
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] leading-relaxed text-quiet">{r.blurb}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {noGas && rail === 'DIRECT' && (
            <Alert kind="warn" title="No gas token">
              This wallet holds no tQDAY, so it cannot send its own transaction.
              Use Gasless or Permit — a relayer covers it.
            </Alert>
          )}

          {shortOfFunds && (
            <Alert kind="error" title="Not enough tUSD8">
              You need {usd(formatUnits(chosenTotal, 6))} but hold{' '}
              {usd(formatUnits(balance ?? 0n, 6))}.
            </Alert>
          )}

          {pay.busy || pay.failedAt !== null ? (
            <div className="border border-line p-4">
              <Steps steps={RAIL_STEPS[rail]} current={pay.step} failedAt={pay.failedAt} />
            </div>
          ) : null}

          {pay.error && <Alert kind="error" title="Payment failed">{pay.error}</Alert>}

          <button
            type="button"
            disabled={pay.busy || chosen.length === 0 || chosenTotal === 0n || shortOfFunds || (rail === 'DIRECT' && noGas)}
            onClick={() => {
              if (rail === 'AUTHORIZATION') pay.payGasless(chosen);
              else if (rail === 'PERMIT') pay.payWithPermit(chosen);
              else pay.payDirect(chosen, invoice.kind === 'MULTI');
            }}
            className="btn-primary w-full"
          >
            {pay.busy ? (
              <><Spinner /> {RAIL_STEPS[rail][pay.step] ?? 'Working…'}</>
            ) : chosen.length === 0 ? (
              'Select at least one line'
            ) : (
              `Pay ${usd(formatUnits(chosenTotal, 6))} tUSD8${
                invoice.kind === 'MULTI' ? ` · ${chosen.length} line${chosen.length === 1 ? '' : 's'}` : ''
              }`
            )}
          </button>

          {rail !== 'DIRECT' && (
            <p className="text-center text-[10px] text-quiet">
              You sign a message, not a transaction. No tQDAY leaves your wallet.
            </p>
          )}
        </Panel>
      )}
    </div>
  );
}
