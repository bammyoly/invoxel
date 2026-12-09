import { useState } from 'react';
import { useSendTransaction } from 'wagmi';
import { formatEther, formatUnits, parseEther, parseUnits } from 'viem';

import { Alert, Field, SegmentedTabs, Spinner, Stat } from '../ui';
import { Skeleton, SkeletonText } from '../Skeleton';
import { explorerAddress } from '../../contracts';
import { TUSD8_DECIMALS } from '../../contracts';
import { usd } from '../../lib/format';
import { isValidPrivateKey, passwordProblem } from '../../lib/burnerCrypto';

/**
 * Burner wallet administration.
 *
 * The burner is the whole basis for unattended work, so its lifecycle is laid
 * out here in the order a person actually thinks about it: does one exist, what
 * can it spend, who holds a key to it, and how do I get its money back.
 *
 * Every action that touches key material asks for the account password, which
 * is the thing the key is actually encrypted with. There is no way to shortcut
 * it — and deliberately no way to spend without it.
 */

const SECTIONS = ['Wallet', 'Funding', 'API keys'];

/**
 * Re-reads balances from the chain.
 *
 * Only rendered once a burner exists — there is nothing to refresh before that.
 * It matters because balances also move from outside the app: tQDAY arrives from
 * a faucet, or an external transfer lands, and the figures on screen stay where
 * they were until something asks again. That reads as "the transfer failed".
 */
function RefreshBalanceButton({ burnerApi }) {
  const [busy, setBusy] = useState(false);

  return (
    <button
      type="button"
      disabled={busy}
      aria-label="Refresh burner balance"
      className="btn-ghost btn-sm inline-flex items-center gap-1.5"
      onClick={async () => {
        setBusy(true);
        try {
          await burnerApi.refresh();
        } finally {
          setBusy(false);
        }
      }}
    >
      <svg
        width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden
        className={busy ? 'animate-spin' : ''}
      >
        <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        <path d="M13.5 2v3.2h-3.2" stroke="currentColor" strokeWidth="1.6"
              strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      {busy ? 'Refreshing…' : 'Refresh balance'}
    </button>
  );
}


export default function BurnerManager({ wallet, burnerApi }) {
  const [section, setSection] = useState('Wallet');
  const burner = burnerApi.burner;
  const hasBurner = Boolean(burner);

  return (
    <div>
      <div className="mb-6">
        <SegmentedTabs
          value={section}
          onChange={setSection}
          options={SECTIONS.map((s) => ({ value: s, label: s }))}
        />
      </div>

      {burnerApi.error && (
        <div className="mb-5">
          <Alert kind="error">{burnerApi.error}</Alert>
        </div>
      )}

      {!hasBurner && section !== 'Wallet' ? (
        <Alert kind="warn" title="No burner wallet yet">
          Create or recover one in the Wallet tab first — the other sections
          manage it.
        </Alert>
      ) : section === 'Wallet' ? (
        <WalletSection wallet={wallet} burnerApi={burnerApi} />
      ) : section === 'Funding' ? (
        <FundingSection wallet={wallet} burnerApi={burnerApi} />
      ) : (
        <ApiKeysSection burnerApi={burnerApi} />
      )}
    </div>
  );
}

/* ── Wallet: create, recover, freeze, delete ────────────────────────────────── */

function WalletSection({ wallet, burnerApi }) {
  const burner = burnerApi.burner;
  const [mode, setMode] = useState('create');
  const [password, setPassword] = useState('');
  const [pasteKey, setPasteKey] = useState('');
  const [backup, setBackup] = useState(null);
  const [revealed, setRevealed] = useState(null);
  const [notice, setNotice] = useState('');

  const on = burner?.automationEnabled;
  const busy = burnerApi.busy;

  if (!burner) {
    return (
      <div className="space-y-5">
        <section className="panel p-7">
          <h2 className="text-[15px] font-semibold tracking-tight text-ink">
            Get a burner wallet
          </h2>
          <p className="mt-1.5 max-w-2xl text-[12.5px] leading-relaxed text-quiet">
            A dedicated signing wallet for automation. Its key is encrypted in your
            browser and used only to sign invoice transactions — it never touches
            your main balance.
          </p>

          <div className="mt-5">
            <SegmentedTabs
              value={mode}
              onChange={setMode}
              options={[
                { value: 'create', label: 'Create new' },
                { value: 'recover', label: 'Recover by private key' },
              ]}
            />
          </div>
        </section>

        {mode === 'create' ? (
          <section className="panel p-7">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const created = await burnerApi.create(password);
                if (created) {
                  setBackup(created);
                  setPassword('');
                }
              }}
              className="space-y-4"
            >
              <Field
                label="Account password"
                hint="Encrypts the key in your browser. The server never sees it — and it is the only way to recover the key later."
                error={passwordProblem(password) && password ? passwordProblem(password) : null}
              >
                <input
                  className="field max-w-sm"
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </Field>
              <button
                type="submit"
                disabled={Boolean(busy) || Boolean(passwordProblem(password))}
                className="btn-primary"
              >
                {busy === 'create' ? <><Spinner /> Generating…</> : 'Create burner wallet'}
              </button>
            </form>
          </section>
        ) : (
          <section className="panel p-7">
            <p className="mb-5 text-[12.5px] leading-relaxed text-quiet">
              Already have a burner? Paste its private key and set a password to
              bring it back under management. This re-registers it and rebuilds the
              server's signing copy.
            </p>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const created = await burnerApi.importKey(pasteKey.trim(), password);
                if (created) {
                  setBackup({ rawPrivateKey: pasteKey.trim(), burnerAddress: created.burnerAddress });
                  setPasteKey('');
                  setPassword('');
                }
              }}
              className="space-y-4"
            >
              <Field label="Burner private key" required>
                <input
                  className="field max-w-2xl"
                  type="password"
                  placeholder="0x…"
                  spellCheck={false}
                  value={pasteKey}
                  onChange={(e) => setPasteKey(e.target.value)}
                />
              </Field>
              <Field label="Account password" required>
                <input
                  className="field max-w-sm"
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </Field>
              <button
                type="submit"
                disabled={Boolean(busy) || !isValidPrivateKey(pasteKey) || Boolean(passwordProblem(password))}
                className="btn-primary"
              >
                {busy === 'import' ? <><Spinner /> Recovering…</> : 'Recover burner wallet'}
              </button>
              {pasteKey.trim() && !isValidPrivateKey(pasteKey) && (
                <p className="text-[11px] text-bad">
                  A private key is 0x followed by 64 hexadecimal characters.
                </p>
              )}
            </form>
          </section>
        )}

        {backup && (
          <Alert kind="warn" title="Save this now — it is shown once">
            <p className="mb-2">Store it in a password manager before continuing.</p>
            <code className="block break-all rounded-lg bg-inset px-3 py-2 text-[10px] text-ink">
              {backup.rawPrivateKey}
            </code>
            <button type="button" className="btn-ghost btn-sm mt-3"
                    onClick={() => navigator.clipboard?.writeText(backup.rawPrivateKey)}>
              Copy key
            </button>
          </Alert>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {notice && <Alert kind="success">{notice}</Alert>}

      {/* ── Status ───────────────────────────────────────────────────────── */}
      <section className="panel p-7">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-[15px] font-semibold tracking-tight text-ink">
              Burner wallet
            </h2>
            <a
              href={explorerAddress(burner.burnerAddress)}
              target="_blank" rel="noreferrer"
              className="mt-2 block break-all font-mono text-[11.5px] text-accent hover:underline"
            >
              {burner.burnerAddress}
            </a>
            <p className="mt-1.5 text-[11px] text-quiet">
              Created {new Date(burner.createdAt * 1000).toLocaleString()}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <RefreshBalanceButton burnerApi={burnerApi} />
            <span className={`chip ${on ? 'chip-ok' : 'chip-warn'}`}>
              {on ? 'Automation active' : 'Automation frozen'}
            </span>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
          <Stat
            label="tUSD8"
            value={burnerApi.balances
              ? usd(formatUnits(BigInt(burnerApi.balances.tUSD8), TUSD8_DECIMALS))
              : '…'}
            sub="available to pay"
          />
          <Stat
            label="tQDAY"
            value={burnerApi.balances
              ? Number(formatEther(BigInt(burnerApi.balances.tQDAY))).toFixed(5)
              : '…'}
            sub="gas for issuing"
          />
          <Stat
            label="Active keys"
            // Not zero until the list is unlocked — a locked list is not an
            // empty one, and showing 0 here would say the wrong thing.
            value={
              burnerApi.keysUnlocked
                ? burnerApi.keys.filter((k) => !k.revokedAt).length
                : '—'
            }
            sub={burnerApi.keysUnlocked ? 'authorised to act' : 'sign in to see'}
          />
          <Stat
            label="Automation"
            value={on ? 'On' : 'Frozen'}
            accent={Boolean(on)}
            sub={on ? 'server can sign' : 'server cannot sign'}
          />
        </div>

        {burnerApi.balances && !burnerApi.balances.canSendTransactions && (
          <div className="mt-5">
            <Alert kind="warn" title="No gas">
              This burner cannot issue invoices until it holds tQDAY. Paying one is
              unaffected — payments are relayed gaslessly.
            </Alert>
          </div>
        )}
      </section>

      {/* ── Automation switch ────────────────────────────────────────────── */}
      <section className="panel p-7">
        <div className="flex flex-wrap items-center justify-between gap-5">
          <div>
            <h3 className="text-[13px] font-semibold tracking-tight text-ink">
              Automation
            </h3>
            <p className="mt-1.5 max-w-2xl text-[12px] leading-relaxed text-quiet">
              {on
                ? 'The server can sign invoice transactions on your behalf, within the limits on each API key.'
                : 'Frozen. The server\'s signing copy has been deleted — nothing can be signed until you unfreeze it.'}
            </p>
          </div>

          {on ? (
            <button
              type="button"
              className="btn-danger"
              disabled={Boolean(busy)}
              onClick={async () => {
                if (await burnerApi.disableAutomation()) {
                  setNotice('Automation frozen. The server can no longer sign.');
                }
              }}
            >
              {busy === 'disable' ? <Spinner /> : null} Freeze automation
            </button>
          ) : (
            <button
              type="button"
              className="btn-primary"
              disabled={!password || Boolean(busy)}
              onClick={async () => {
                if (await burnerApi.enableAutomation(password)) {
                  setNotice('Automation resumed.');
                  setPassword('');
                }
              }}
            >
              {busy === 'enable' ? <Spinner /> : null} Unfreeze
            </button>
          )}
        </div>

        {!on && (
          <div className="mt-5">
            <Field
              label="Account password"
              hint="Unfreezing rebuilds the signing key, which only your password can decrypt."
            >
              <input
                className="field max-w-sm"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
          </div>
        )}
      </section>

      {/* ── Recovery ─────────────────────────────────────────────────────── */}
      <section className="panel p-7">
        <h3 className="text-[13px] font-semibold tracking-tight text-ink">
          Recover the private key
        </h3>
        <p className="mt-1.5 max-w-2xl text-[12px] leading-relaxed text-quiet">
          Decrypts your password-encrypted backup in the browser. The server never
          sees the plaintext or your password.
        </p>

        <div className="mt-5 flex flex-wrap items-end gap-3">
          <div className="min-w-[220px]">
            <Field label="Account password">
              <input
                className="field"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
          </div>
          <button
            type="button"
            className="btn-ghost"
            disabled={!password || Boolean(busy)}
            onClick={async () => {
              try {
                const got = await burnerApi.recoverKey(password);
                if (got) { setRevealed(got.rawPrivateKey); setPassword(''); }
              } catch {
                // recoverKey has already recorded the reason; the panel renders
                // it. Without this the rejection escapes as an unhandled one and
                // the button simply does nothing.
              }
            }}
          >
            {busy === 'recover' ? <Spinner /> : null} Reveal key
          </button>
        </div>

        {revealed && (
          <div className="mt-5">
            <Alert kind="warn" title="Your burner private key">
              <p className="mb-2">Store this securely. It is not shown again.</p>
              <code className="block break-all rounded-lg bg-inset px-3 py-2 text-[10px] text-ink">
                {revealed}
              </code>
              <div className="mt-3 flex gap-2">
                <button type="button" className="btn-ghost btn-sm"
                        onClick={() => navigator.clipboard?.writeText(revealed)}>
                  Copy
                </button>
                <button type="button" className="btn-ghost btn-sm"
                        onClick={() => setRevealed(null)}>
                  Hide
                </button>
              </div>
            </Alert>
          </div>
        )}
      </section>

      {/* ── Delete ───────────────────────────────────────────────────────── */}
      <section className="panel p-7">
        <h3 className="text-[13px] font-semibold tracking-tight text-ink">Delete burner</h3>
        <p className="mt-1.5 max-w-2xl text-[12px] leading-relaxed text-quiet">
          Removes the burner and revokes every API key attached to it. Sweep its
          funds first — after this the server cannot sign for it at all.
        </p>
        <button
          type="button"
          className="btn-danger mt-4"
          disabled={Boolean(busy)}
          onClick={() =>
            window.confirm('Delete this burner and revoke all its API keys?') &&
            burnerApi.remove()
          }
        >
          Delete burner wallet
        </button>
      </section>
    </div>
  );
}

/* ── Funding ────────────────────────────────────────────────────────────────── */

function FundingSection({ wallet, burnerApi }) {
  const burner = burnerApi.burner;
  const { sendTransactionAsync, isPending } = useSendTransaction();
  const [asset, setAsset] = useState('tUSD8');
  const [amount, setAmount] = useState('1');
  const [notice, setNotice] = useState('');
  const [password, setPassword] = useState('');

  async function onFund() {
    setNotice('');
    try {
      const value = asset === 'tQDAY' ? parseEther(amount || '0') : undefined;
      // Hand-encode the ERC-20 transfer rather than pulling an ABI in for one
      // call — `transfer(address,uint256)` with a fixed layout.
      const data = asset === 'tUSD8'
        ? `0xa9059cbb${burner.burnerAddress.slice(2).toLowerCase().padStart(64, '0')}${
            parseUnits(amount || '0', 6).toString(16).padStart(64, '0')
          }`
        : undefined;

      const hash = await sendTransactionAsync({ to: burner.burnerAddress, value, data });
      setNotice(`Sent ${amount} ${asset} to the burner — ${hash.slice(0, 16)}…`);
      // Re-read the balances now that the transfer is in. Without this the
      // figures sit where they were and the funding looks like it did nothing.
      await burnerApi.refresh();
    } catch (e) {
      setNotice(`Funding failed: ${e.shortMessage || e.message}`);
    }
  }

  return (
    <div className="space-y-5">
      {notice && <Alert kind="info">{notice}</Alert>}

      <section className="panel p-7">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <h2 className="text-[15px] font-semibold tracking-tight text-ink">Fund the burner</h2>
          <RefreshBalanceButton burnerApi={burnerApi} />
        </div>
        <p className="mt-1.5 max-w-2xl text-[12.5px] leading-relaxed text-quiet">
          Sent from the wallet you have connected. Issuing an invoice costs gas, so
          the burner needs tQDAY; paying one is gasless and only needs tUSD8.
        </p>

        <div className="mt-5 flex flex-wrap items-end gap-3">
          <div>
            <p className="label">Asset</p>
            <SegmentedTabs
              value={asset}
              onChange={setAsset}
              options={[
                { value: 'tUSD8', label: 'tUSD8' },
                { value: 'tQDAY', label: 'tQDAY (gas)' },
              ]}
            />
          </div>
          <div className="min-w-[140px] flex-1">
            <Field label="Amount">
              <input
                className="field"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </Field>
          </div>
          <button type="button" className="btn-primary" disabled={isPending} onClick={onFund}>
            {isPending ? <><Spinner /> Sending…</> : 'Send funds'}
          </button>
        </div>
      </section>

      <section className="panel p-7">
        <h2 className="text-[15px] font-semibold tracking-tight text-ink">
          Sweep to main wallet
        </h2>
        <p className="mt-1.5 max-w-2xl text-[12.5px] leading-relaxed text-quiet">
          Moves everything back to {wallet ? wallet.slice(0, 10) : 'your wallet'}…
          Entirely in the browser — the server is not a participant and cannot move
          funds on its own.
        </p>

        <div className="mt-5 flex flex-wrap items-end gap-3">
          <div className="min-w-[220px]">
            <Field label="Account password">
              <input
                className="field"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
          </div>
          <button
            type="button"
            className="btn-primary"
            disabled={!password || Boolean(burnerApi.busy)}
            onClick={async () => {
              const r = await burnerApi.sweep(password);
              if (r) {
                setNotice(
                  `Swept ${r.token ? `${r.token.amount} tUSD8` : 'no tUSD8'}` +
                    `${r.gas ? ` and ${r.gas.amount} tQDAY` : ''}.`
                );
                setPassword('');
              }
            }}
          >
            {burnerApi.busy === 'sweep' ? <><Spinner /> Sweeping…</> : 'Sweep all funds'}
          </button>
        </div>
      </section>
    </div>
  );
}

/**
 * The gate in front of the key list.
 *
 * Key labels, caps and spending counters are private, so the server will not
 * hand them over without a signature — but asking for one on every visit was
 * the bug that made these pages unusable. So the panel waits: it explains what
 * is behind the door and takes the signature only when someone actually wants
 * in. Once signed, the list stays open for the session.
 */
function LockedKeys({ onUnlock, busy }) {
  return (
    <div className="mt-4">
      {busy ? (
        <div className="space-y-4" aria-hidden>
          {[0, 1].map((i) => (
            <div key={i} className="flex items-center gap-5 py-1">
              <div className="min-w-32 flex-1">
                <Skeleton className="h-3 w-24" />
                <Skeleton className="mt-2 h-2.5 w-40" />
              </div>
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-6 w-16 rounded-lg" />
            </div>
          ))}
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-line bg-inset/50 px-6 py-8 text-center">
          <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-inset text-quiet">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
              <rect x="4" y="10.5" width="16" height="10" rx="2.2" />
              <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" />
            </svg>
          </div>
          <p className="mt-3 text-[12.5px] font-medium text-ink">
            Your API keys are private
          </p>
          <p className="mx-auto mt-1.5 max-w-sm text-[11.5px] leading-relaxed text-quiet">
            Labels, limits and spending counters are only released to the wallet
            that owns them. Signing proves it is you — it costs nothing and moves
            nothing.
          </p>
          <button type="button" className="btn-primary btn-sm mt-5" onClick={onUnlock}>
            Sign to view API keys
          </button>
        </div>
      )}
    </div>
  );
}

/* ── API keys ───────────────────────────────────────────────────────────────── */

function ApiKeysSection({ burnerApi }) {
  const [label, setLabel] = useState('Claude');
  const [maxAmount, setMaxAmount] = useState('25');
  const [dailyLimit, setDailyLimit] = useState('100');
  const [issued, setIssued] = useState(null);

  const active = burnerApi.keys.filter((k) => !k.revokedAt);
  const revoked = burnerApi.keys.filter((k) => k.revokedAt);

  return (
    <div className="space-y-5">
      {issued && (
        <Alert kind="warn" title="Copy this key now — it is shown once">
          <code className="mt-2 block break-all rounded-lg bg-inset px-3 py-2 text-[10.5px] text-ink">
            {issued.key}
          </code>
          <button
            type="button"
            className="btn-ghost btn-sm mt-3"
            onClick={() => navigator.clipboard?.writeText(issued.key)}
          >
            Copy key
          </button>
        </Alert>
      )}

      {/* ── Create ───────────────────────────────────────────────────────── */}
      <section className="panel p-7">
        <h2 className="text-[15px] font-semibold tracking-tight text-ink">
          Create an API key
        </h2>
        <p className="mt-1.5 max-w-2xl text-[12.5px] leading-relaxed text-quiet">
          Each key is a bearer token scoped to this burner. The limits below are
          enforced by the server against a hashed key and a rolling counter — a
          caller cannot talk its way past them, however it is prompted. Once
          created, the newest active key is used automatically by Telegram and
          the Claude connector; you never have to paste it into a tool.
        </p>

        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const key = await burnerApi.createApiKey({
              label,
              maxAmountUsd: Number(maxAmount),
              dailyLimitUsd: Number(dailyLimit),
            });
            if (key) setIssued(key);
          }}
          className="mt-5 grid gap-4 sm:grid-cols-3"
        >
          <Field label="Label">
            <input className="field" value={label} onChange={(e) => setLabel(e.target.value)} />
          </Field>
          <Field label="Per invoice (tUSD8)" hint="Most a single invoice may be.">
            <input className="field" inputMode="numeric" value={maxAmount}
                   onChange={(e) => setMaxAmount(e.target.value)} />
          </Field>
          <Field label="Per day (tUSD8)" hint="Most all actions may total in 24h.">
            <input className="field" inputMode="numeric" value={dailyLimit}
                   onChange={(e) => setDailyLimit(e.target.value)} />
          </Field>
          <div className="sm:col-span-3">
            <button type="submit" className="btn-primary" disabled={Boolean(burnerApi.busy)}>
              {burnerApi.busy === 'key' ? <><Spinner /> Creating…</> : 'Create API key'}
            </button>
          </div>
        </form>
      </section>

      {/* ── Active ───────────────────────────────────────────────────────── */}
      <section className="panel p-7">
        <h2 className="text-[15px] font-semibold tracking-tight text-ink">
          Active keys
        </h2>

        {!burnerApi.keysUnlocked ? (
          <LockedKeys onUnlock={burnerApi.loadKeys} busy={burnerApi.keysLoading} />
        ) : active.length === 0 ? (
          <p className="mt-4 text-[12px] text-quiet">
            None yet. Create one above to let the bot, Claude or a script act for you.
          </p>
        ) : (
          <div className="mt-4 divide-y divide-line">
            {active.map((k) => (
              <div key={k.id} className="flex flex-wrap items-center gap-x-5 gap-y-2 py-3.5">
                <div className="min-w-32 flex-1">
                  <p className="text-[12.5px] text-ink">{k.label || 'Unlabelled'}</p>
                  <p className="mt-0.5 text-[10.5px] text-quiet">
                    created {new Date(k.createdAt * 1000).toLocaleDateString()}
                    {k.lastUsedAt ? ` · last used ${new Date(k.lastUsedAt * 1000).toLocaleDateString()}` : ' · never used'}
                  </p>
                </div>

                <div className="text-right">
                  <p className="text-[10px] text-quiet">per invoice</p>
                  <p className="text-[11.5px] tabular-nums text-ink">{k.maxAmountUsd} tUSD8</p>
                </div>

                <div className="w-32">
                  <p className="mb-1 text-right text-[10px] text-quiet">
                    {k.usedTodayUsd} / {k.dailyLimitUsd} today
                  </p>
                  <div className="h-1.5 overflow-hidden rounded-full bg-inset">
                    <div
                      className="h-full rounded-full bg-accent"
                      style={{
                        width: `${Math.min((k.usedTodayUsd / Math.max(k.dailyLimitUsd, 1)) * 100, 100)}%`,
                      }}
                    />
                  </div>
                </div>

                <button
                  type="button"
                  className="btn-danger btn-sm"
                  onClick={() =>
                    window.confirm('Revoke this key? It stops working immediately.') &&
                    burnerApi.revokeApiKey(k.id)
                  }
                >
                  Revoke
                </button>
              </div>
            ))}
          </div>
        )}

        {burnerApi.keysUnlocked && revoked.length > 0 && (
          <details className="mt-5">
            <summary className="cursor-pointer text-[11px] text-quiet hover:text-ink">
              {revoked.length} revoked key{revoked.length === 1 ? '' : 's'}
            </summary>
            <div className="mt-3 space-y-1.5">
              {revoked.map((k) => (
                <div key={k.id} className="flex items-center justify-between text-[11px] text-quiet">
                  <span>{k.label || 'Unlabelled'}</span>
                  <span>revoked {new Date(k.createdAt * 1000).toLocaleDateString()}</span>
                </div>
              ))}
            </div>
          </details>
        )}
      </section>
    </div>
  );
}
