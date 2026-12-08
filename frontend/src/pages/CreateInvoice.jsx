import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAccount, usePublicClient, useWriteContract } from 'wagmi';
import { decodeEventLog, formatEther } from 'viem';

import { invoiceRouterAbi, INVOICE_ROUTER_ADDRESS } from '../contracts';
import { isAddress, toUnits, txUrl, usd } from '../lib/format';
import { useBurner } from '../hooks/useBurner';
import QrCode from '../components/app/QrCode';
import ConnectWallet from '../components/ConnectWallet';
import { Alert, Field, PageHeader, Panel, SegmentedTabs, Spinner, CopyButton } from '../components/ui';


const MAX_ITEMS = 50;
const blankItem = () => ({ key: crypto.randomUUID(), description: '', amount: '' });


const DUE_PRESETS = [
  { label: 'None', days: 0 },
  { label: '7 days', days: 7 },
  { label: '14 days', days: 14 },
  { label: '30 days', days: 30 },
];


/** Sum line items without ever going through a float. */
function sumItems(items) {
  let total = 0n;
  for (const it of items) {
    if (!/^\d+(\.\d{1,6})?$/.test(it.amount.trim())) continue;
    try {
      total += toUnits(it.amount.trim());
    } catch {
      /* ignore partial input while typing */
    }
  }
  return total;
}


function validAmount(v) {
  const s = String(v ?? '').trim();
  if (!s) return 'Required';
  if (!/^\d+(\.\d{1,6})?$/.test(s)) return 'Up to 6 decimal places';
  try {
    if (toUnits(s) <= 0n) return 'Must be more than zero';
  } catch {
    return 'Invalid amount';
  }
  return null;
}


export default function CreateInvoice() {
  const { address, isConnected } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();

  const [kind, setKind] = useState('SINGLE');
  const [recipient, setRecipient] = useState('');
  const [title, setTitle] = useState('');
  const [memo, setMemo] = useState('');
  const [amount, setAmount] = useState('');
  const [dueDays, setDueDays] = useState(0);
  const [items, setItems] = useState([blankItem(), blankItem()]);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [touched, setTouched] = useState(false);

  // Which wallet signs the creation. The burner has to be able to issue
  // invoices in its own right — it is the issuer, and therefore the sender.
  const [issuer, setIssuer] = useState('main');
  const [burnerPassword, setBurnerPassword] = useState('');

  const burner = useBurner(isConnected ? address : null);
  const useBurnerWallet = issuer === 'burner';
  const burnerReady = Boolean(burner.burner);

  const isMulti = kind === 'MULTI';

  const total = useMemo(
    () => (isMulti ? sumItems(items) : validAmount(amount) ? 0n : toUnits(amount.trim())),
    [isMulti, items, amount]
  );

  const errors = useMemo(() => {
    const e = {};
    if (!recipient.trim()) e.recipient = 'Required';
    else if (!isAddress(recipient.trim())) e.recipient = 'Not a valid 0x address';
    else if (address && recipient.trim().toLowerCase() === address.toLowerCase())
      e.recipient = 'You cannot invoice yourself';

    if (!title.trim()) e.title = 'Required';
    else if (title.length > 200) e.title = 'Max 200 characters';
    if (memo.length > 500) e.memo = 'Max 500 characters';

    if (isMulti) {
      const filled = items.filter((i) => i.description.trim() || i.amount.trim());
      if (filled.length === 0) e.items = 'Add at least one line item';
      else if (filled.length > MAX_ITEMS) e.items = `Max ${MAX_ITEMS} line items`;
      else {
        for (const it of filled) {
          if (!it.description.trim()) { e.items = 'Every line needs a description'; break; }
          const bad = validAmount(it.amount);
          if (bad) { e.items = `Line amounts: ${bad.toLowerCase()}`; break; }
        }
      }
    } else {
      const bad = validAmount(amount);
      if (bad) e.amount = bad;
    }
    return e;
  }, [recipient, title, memo, amount, items, isMulti, address]);

  const valid = Object.keys(errors).length === 0;

  const updateItem = (key, patch) =>
    setItems((prev) => prev.map((i) => (i.key === key ? { ...i, ...patch } : i)));
  const addItem = () => setItems((prev) => (prev.length >= MAX_ITEMS ? prev : [...prev, blankItem()]));
  const removeItem = (key) =>
    setItems((prev) => (prev.length <= 1 ? prev : prev.filter((i) => i.key !== key)));

  async function handleSubmit(e) {
    e.preventDefault();
    setTouched(true);
    setError('');
    if (!valid || !isConnected) return;

    if (useBurnerWallet && !burnerPassword) {
      setError('Enter the account password to sign as the burner.');
      return;
    }

    setSubmitting(true);
    try {
      const dueAt = dueDays > 0 ? Math.floor(Date.now() / 1000) + dueDays * 86400 : 0;

      // The burner path decrypts and signs in the browser; the hook keeps the
      // plaintext key out of this component entirely.
      if (useBurnerWallet) {
        const filled = items
          .filter((i) => i.description.trim() && i.amount.trim())
          .map((i) => ({ description: i.description.trim(), amount: i.amount.trim() }));

        const created = await burner.createInvoiceFromBurner(burnerPassword, {
          recipient: recipient.trim(),
          title: title.trim(),
          memo: memo.trim(),
          dueAt,
          amount: amount.trim(),
          items: isMulti ? filled : [],
        });
        if (!created) {
          setError(burner.error || 'Could not create the invoice as the burner.');
          return;
        }

        setResult({
          invoiceId: created.invoiceId,
          hash: created.txHash,
          total,
          issuer: 'burner',
          issuerAddress: created.issuer,
        });
        setBurnerPassword('');
        return;
      }

      let hash;
      if (isMulti) {
        const filled = items.filter((i) => i.description.trim() && i.amount.trim());
        hash = await writeContractAsync({
          address: INVOICE_ROUTER_ADDRESS,
          abi: invoiceRouterAbi,
          functionName: 'createMultiInvoice',
          args: [
            recipient.trim(),
            filled.map((i) => i.description.trim()),
            filled.map((i) => toUnits(i.amount.trim())),
            title.trim(),
            memo.trim(),
            dueAt,
          ],
        });
      } else {
        hash = await writeContractAsync({
          address: INVOICE_ROUTER_ADDRESS,
          abi: invoiceRouterAbi,
          functionName: 'createSingleInvoice',
          args: [recipient.trim(), toUnits(amount.trim()), title.trim(), memo.trim(), dueAt],
        });
      }

      const receipt = await publicClient.waitForTransactionReceipt({ hash });

      // A mined receipt is not a successful one. Without this check a revert
      // falls through to event decoding, finds nothing, and shows a success
      // screen with no invoice id, no link, and no QR code.
      if (receipt.status !== 'success') {
        throw new Error('The invoice transaction reverted.');
      }

      // Pull the id straight from the receipt — waiting on the indexer here
      // would make the success screen feel broken for ~12 seconds.
      let invoiceId = null;
      for (const log of receipt.logs) {
        if (log.address.toLowerCase() !== INVOICE_ROUTER_ADDRESS.toLowerCase()) continue;
        try {
          const parsed = decodeEventLog({ abi: invoiceRouterAbi, data: log.data, topics: log.topics });
          if (parsed.eventName === 'SingleInvoiceCreated' || parsed.eventName === 'MultiInvoiceCreated') {
            invoiceId = parsed.args.invoiceId;
            break;
          }
        } catch { /* not one of ours */ }
      }

      setResult({ invoiceId, hash, total, issuer: 'main', issuerAddress: address });
    } catch (err) {
      const msg = err?.shortMessage || err?.message || 'Transaction failed';
      setError(msg.includes('User rejected') ? 'You rejected the transaction in your wallet.' : msg);
    } finally {
      setSubmitting(false);
    }
  }

  function reset() {
    setResult(null);
    setRecipient(''); setTitle(''); setMemo(''); setAmount('');
    setItems([blankItem(), blankItem()]); setDueDays(0); setTouched(false);
  }

  // ── Success ──────────────────────────────────────────────────────────────
  if (result) {
    // The id comes back as a bigint from the event (or whatever the burner
    // hook returns). Normalize once: everything downstream — the URL, the
    // copy button, the QR payload — wants a string, and a missing id must
    // never become the literal path "/app/pay/null".
    const hasInvoiceId = result.invoiceId !== null && result.invoiceId !== undefined;
    const invoiceId = hasInvoiceId ? String(result.invoiceId) : null;
    const payLink = invoiceId
      ? `${window.location.origin}/app/pay/${encodeURIComponent(invoiceId)}`
      : null;

    return (
      <div className="mx-auto max-w-3xl px-4 py-16">
        <PageHeader eyebrow="Invoice created" title="On-chain and payable." />

        <Panel className="space-y-5">
          <div>
            <p className="label mb-1">Amount</p>
            <p className="text-2xl text-ink">
              {usd(Number(result.total) / 1e6)} <span className="text-sm text-quiet">tUSD8</span>
            </p>
          </div>

          {invoiceId && payLink ? (
            <>
              <div>
                <p className="label mb-1">Invoice ID</p>
                <div className="flex items-center gap-2">
                  <code className="min-w-0 flex-1 truncate border border-line bg-ink-950 px-3 py-2 text-[11px] text-ink-soft">
                    {invoiceId}
                  </code>
                  <CopyButton value={invoiceId} />
                </div>
              </div>

              <div>
                <p className="label mb-1">Share this link with the payer</p>
                <div className="flex items-center gap-2">
                  <code className="min-w-0 flex-1 truncate border border-line bg-ink-950 px-3 py-2 text-[11px] text-accent">
                    {payLink}
                  </code>
                  <CopyButton value={payLink} label="Copy link" />
                </div>
                <p className="mt-2 text-[10px] text-quiet">
                  They can settle without holding any tQDAY — the gasless rail is the default.
                </p>
              </div>

              {/* The QR is rendered, not just imported — that was the bug.
                  Same link as above, for a payer standing next to you. */}
              <div className="border-t border-line pt-5">
                <p className="label mb-3">Scan to pay</p>
                <div className="flex justify-center">
                  <QrCode
                    value={payLink}
                    size={224}
                    caption="Point a camera at it to open the invoice and pay."
                  />
                </div>
              </div>
            </>
          ) : (
            <Alert kind="warn" title="Invoice ID not found">
              The transaction went through, but the creation event could not be
              decoded, so there is no link or QR code to share yet. Open the
              transaction below to confirm it, then find the invoice on your
              dashboard.
            </Alert>
          )}

          <div className="flex flex-wrap gap-3 pt-2">
            {invoiceId && (
              <Link to={`/app/pay/${encodeURIComponent(invoiceId)}`} className="btn-primary">
                View invoice
              </Link>
            )}
            <a href={txUrl(result.hash)} target="_blank" rel="noreferrer" className="btn-ghost">
              Transaction
            </a>
            <button type="button" onClick={reset} className="btn-ghost">Create another</button>
          </div>
        </Panel>
      </div>
    );
  }

  // ── Form ─────────────────────────────────────────────────────────────────
  return (
    <div className="mx-auto max-w-3xl px-4 py-16">
      <PageHeader
        eyebrow="New invoice"
        title="Bill someone in tUSD8."
        subtitle="One amount, or an itemized list the payer can settle line by line."
        right={<SegmentedTabs
          value={kind}
          onChange={(v) => { setKind(v); setError(''); }}
          options={[{ value: 'SINGLE', label: 'Single' }, { value: 'MULTI', label: 'Itemized' }]}
        />}
      />

      {!isConnected && (
        <div className="mb-6">
          <Alert kind="warn" title="Wallet not connected">
            <div className="flex flex-wrap items-center gap-3">
              <span>Connect a wallet on Aevum to issue an invoice.</span>
              <ConnectWallet />
            </div>
          </Alert>
        </div>
      )}

      {/* Issuer switch — the first decision, so it sits above everything else. */}
      <div className="panel mb-6 p-5">
        <p className="label mb-3">Issue this invoice from</p>
        <SegmentedTabs
          value={issuer}
          onChange={(v) => { setIssuer(v); setError(''); }}
          options={[
            { value: 'main', label: 'Main wallet' },
            { value: 'burner', label: 'Burner wallet' },
          ]}
        />

        <div className="mt-4">
          {useBurnerWallet ? (
            !burnerReady ? (
              <Alert kind="warn" title="No burner wallet">
                <Link to="/app/automation" className="text-accent underline">
                  Create or recover one
                </Link>{' '}
                to issue invoices from it.
              </Alert>
            ) : (
              <div className="space-y-3">
                <p className="text-[11.5px] leading-relaxed text-quiet">
                  The burner is the issuer, so it signs the transaction and pays the
                  gas. Its key is decrypted in your browser with your password and
                  never leaves this tab.
                </p>
                <Field label="Account password" required>
                  <input
                    className="field max-w-sm"
                    type="password"
                    autoComplete="current-password"
                    value={burnerPassword}
                    onChange={(e) => setBurnerPassword(e.target.value)}
                  />
                </Field>
                <p className="text-[10.5px] text-quiet">
                  Issuing from {burner.burner.burnerAddress.slice(0, 12)}… ·{' '}
                  {burner.balances
                    ? `${Number(formatEther(BigInt(burner.balances.tQDAY))).toFixed(5)} tQDAY`
                    : 'loading balances'}
                </p>

                {/* Issuing is a transaction *from* the burner, so it needs gas.
                    Without this the only clue is a failed submit — say it first. */}
                {burner.balances && !burner.balances.canSendTransactions && (
                  <Alert kind="warn" title="This burner has no gas">
                    Issuing an invoice is a transaction from the burner, so it needs
                    tQDAY. Fund it under{' '}
                    <Link to="/app/automation" className="text-accent underline">
                      Automation → Funding
                    </Link>
                    , or create this invoice from your main wallet instead. Paying
                    one is unaffected — that is gasless.
                  </Alert>
                )}
              </div>
            )
          ) : (
            <p className="text-[11.5px] leading-relaxed text-quiet">
              The connected wallet is the issuer. It signs the transaction in your
              wallet extension and pays the gas itself.
            </p>
          )}
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-5">
        <Panel className="space-y-5">
          <Field
            label="Bill to"
            required
            hint="The wallet that owes you. Only this address can settle the invoice."
            error={touched ? errors.recipient : null}
          >
            <input
              className="field"
              placeholder="0x…"
              spellCheck={false}
              value={recipient}
              onChange={(e) => setRecipient(e.target.value)}
            />
          </Field>

          <Field label="Title" required error={touched ? errors.title : null}>
            <input
              className="field"
              placeholder="Design work — November"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </Field>

          <Field label="Memo" hint="Optional note shown to the payer." error={touched ? errors.memo : null}>
            <textarea
              className="field resize-none"
              rows={2}
              placeholder="Net 30. Bank details on file."
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
            />
          </Field>

          <Field label="Payment terms" hint="After the deadline the invoice can no longer be paid.">
            <div className="flex flex-wrap gap-2">
              {DUE_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => setDueDays(p.days)}
                  className={`border px-3 py-1.5 text-[11px] uppercase tracking-[0.1em] transition-colors ${
                    dueDays === p.days
                      ? 'border-accent/30 bg-accent-soft text-accent'
                      : 'border-line text-quiet hover:text-ink-soft'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </Field>
        </Panel>

        {/* ── Amount or line items ───────────────────────────────────────── */}
        {isMulti ? (
          <Panel className="space-y-4">
            <div className="flex items-center justify-between">
              <p className="label">Line items</p>
              <p className="text-[10px] text-quiet">{items.length} / {MAX_ITEMS}</p>
            </div>

            <div className="space-y-2">
              {items.map((it, i) => (
                <div key={it.key} className="flex items-start gap-2">
                  <span className="w-6 shrink-0 pt-2.5 text-[10px] text-quiet">{i + 1}</span>
                  <input
                    className="field flex-1"
                    placeholder="Description"
                    value={it.description}
                    onChange={(e) => updateItem(it.key, { description: e.target.value })}
                  />
                  <input
                    className="field w-32 text-right"
                    placeholder="0.00"
                    inputMode="decimal"
                    value={it.amount}
                    onChange={(e) => updateItem(it.key, { amount: e.target.value })}
                  />
                  <button
                    type="button"
                    onClick={() => removeItem(it.key)}
                    disabled={items.length <= 1}
                    title="Remove line"
                    className="mt-0.5 border border-line px-2.5 py-2 text-[11px] text-quiet transition-colors hover:border-bad/30 hover:text-bad disabled:opacity-30 disabled:hover:border-line disabled:hover:text-quiet"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between border-t border-line pt-4">
              <button
                type="button"
                onClick={addItem}
                disabled={items.length >= MAX_ITEMS}
                className="btn-ghost"
              >
                + Add line
              </button>
              <div className="text-right">
                <p className="label mb-0.5">Invoice total</p>
                <p className="text-xl text-ink">
                  {usd(Number(total) / 1e6)} <span className="text-xs text-quiet">tUSD8</span>
                </p>
              </div>
            </div>

            {touched && errors.items && (
              <p className="text-[10px] text-bad">{errors.items}</p>
            )}

            <p className="text-[10px] leading-relaxed text-quiet">
              The payer can settle lines individually or all at once. The invoice
              closes automatically when the last line is paid.
            </p>
          </Panel>
        ) : (
          <Panel>
            <Field label="Amount (tUSD8)" required error={touched ? errors.amount : null}>
              <div className="relative">
                <input
                  className="field pr-16 text-lg"
                  placeholder="0.00"
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[11px] text-quiet">
                  tUSD8
                </span>
              </div>
            </Field>
          </Panel>
        )}

        {error && <Alert kind="error" title="Could not create invoice">{error}</Alert>}

        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={
              submitting || !isConnected || (touched && !valid) ||
              (useBurnerWallet && (!burnerReady || !burnerPassword))
            }
            className="btn-primary min-w-44"
          >
            {submitting
              ? (<><Spinner /> {useBurnerWallet ? 'Signing as burner…' : 'Confirming…'}</>)
              : `Create as ${useBurnerWallet ? 'burner' : 'main wallet'}`}
          </button>
          {total > 0n && (
            <p className="text-[11px] text-quiet">
              Billing {usd(Number(total) / 1e6)} tUSD8
            </p>
          )}
        </div>
      </form>
    </div>
  );
}