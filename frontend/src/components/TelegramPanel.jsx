import { useState } from 'react';
import { useTelegram } from '../hooks/useTelegram';
import { timeAgo } from '../lib/format';
import { Alert, CopyButton, Field, Panel, Spinner, Stat } from './ui';

const EVENT_LABELS = {
  invoicePaid: ['Invoice paid', 'Someone settles an invoice you issued'],
  invoiceReceived: ['New invoice for you', 'You are named as the payer on a new invoice'],
  invoiceCancelled: ['Invoice cancelled', 'An invoice involving you is cancelled'],
  invoiceExpired: ['Invoice expired', 'Your invoice passes its deadline unpaid'],
  agentAction: ['Automation activity', 'Everything an API key did — refusals included'],
};

const MUTE_OPTIONS = [
  { label: '1h', seconds: 3600 },
  { label: '8h', seconds: 8 * 3600 },
  { label: '1d', seconds: 86400 },
];

export default function TelegramPanel({ wallet }) {
  const tg = useTelegram(wallet);
  const [copied, setCopied] = useState('');

  const linked = tg.status?.linked;
  const prefs = tg.status?.prefs ?? {};
  const botLink = tg.status?.bot || 'https://t.me/invoxel_bot';

  async function togglePref(key, value) {
    await tg.setPrefs({ [key]: value });
  }

  function copy(value, what) {
    navigator.clipboard?.writeText(value);
    setCopied(what);
    setTimeout(() => setCopied(''), 2000);
  }

  return (
    <div className="space-y-4">
      {tg.error && <Alert kind="error">{tg.error}</Alert>}

      {/* ── Status ─────────────────────────────────────────────────────── */}
      <Panel>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="eyebrow mb-2">Telegram</p>
            <h2 className="mb-2 text-lg text-ink">
              {linked ? 'Wallet linked to Telegram.' : 'Get payment alerts in Telegram.'}
            </h2>
            <p className="max-w-2xl text-[11px] leading-relaxed text-quiet">
              The bot reports what happens to your invoices and, importantly,
              everything automation does on your behalf — including the times a
              key was refused. It observes and can revoke. It never blocks a
              payment in progress.
            </p>
          </div>

          <a href={botLink} target="_blank" rel="noreferrer" className="btn-primary">
            Open @invoxel_bot
          </a>
        </div>

        {linked && (
          <div className="mt-5 grid grid-cols-2 gap-3">
            <Stat label="Connected as" value={tg.status.firstName || tg.status.username || '—'}
                  sub={tg.status.username ? `@${tg.status.username}` : null} />
            <Stat label="Linked" value={timeAgo(tg.status.linkedAt)} />
          </div>
        )}
      </Panel>

      {/* ── Linking ────────────────────────────────────────────────────── */}
      {!linked ? (
        <Panel>
          <p className="eyebrow mb-3">Link your wallet</p>

          {!tg.linkCode ? (
            <div className="space-y-4">
              <p className="text-[11px] leading-relaxed text-quiet">
                Generate a one-time code, then send it to the bot. The code
                expires in ten minutes and only one is live at a time.
              </p>
              <button
                type="button"
                onClick={tg.generateCode}
                disabled={Boolean(tg.busy)}
                className="btn-primary"
              >
                {tg.busy === 'code' ? <><Spinner /> Signing request…</> : 'Generate link code'}
              </button>
            </div>
          ) : (
            <div className="space-y-5">
              <Alert kind="info" title="Send this to the bot">
                <div className="mb-3 flex items-center gap-2">
                  <code className="flex-1 border border-accent/30 bg-ink-950 px-3 py-2 text-center text-lg tracking-[0.3em] text-accent">
                    {tg.linkCode.code}
                  </code>
                  <button type="button" className="btn-ghost" onClick={() => copy(tg.linkCode.code, 'code')}>
                    {copied === 'code' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <ol className="space-y-1 text-[11px]">
                  <li>1. Open <a href={tg.linkCode.bot || botLink} target="_blank" rel="noreferrer" className="text-accent underline">@invoxel_bot</a></li>
                  <li>2. Send <code className="text-accent">/link {tg.linkCode.code}</code></li>
                </ol>
              </Alert>

              <div className="flex items-center gap-2">
                <button type="button" className="btn-ghost" onClick={tg.generateCode}>
                  {tg.busy === 'code' ? <Spinner /> : null} New code
                </button>
                <p className="text-[10px] text-quiet">
                  Generating a new code invalidates the current one.
                </p>
              </div>
            </div>
          )}
        </Panel>
      ) : (
        <>
          {/* ── Preferences ────────────────────────────────────────────── */}
          <Panel>
            <p className="eyebrow mb-3">Notifications</p>
            <div className="divide-y divide-line">
              {Object.entries(EVENT_LABELS).map(([key, [label, hint]]) => {
                const on = prefs[key] !== false;
                return (
                  <label key={key} className="flex cursor-pointer items-start justify-between gap-4 py-3">
                    <span className="min-w-0">
                      <span className="block text-[11px] text-ink">{label}</span>
                      <span className="block text-[10px] text-quiet">{hint}</span>
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={on}
                      onClick={() => togglePref(key, !on)}
                      disabled={tg.busy === 'prefs'}
                      className={`relative h-5 w-9 shrink-0 border transition-colors ${
                        on ? 'border-accent/30 bg-accent-soft' : 'border-line-strong bg-inset'
                      }`}
                    >
                      <span
                        className={`absolute top-0.5 h-3.5 w-3.5 transition-all ${
                          on ? 'left-[18px] bg-accent' : 'left-0.5 bg-line-strong'
                        }`}
                      />
                    </button>
                  </label>
                );
              })}
            </div>
          </Panel>

          {/* ── Controls ───────────────────────────────────────────────── */}
          <Panel>
            <p className="eyebrow mb-3">Controls</p>

            <Field label="Pause alerts" hint="Temporarily silence everything without unlinking.">
              <div className="flex flex-wrap gap-2">
                {MUTE_OPTIONS.map((o) => (
                  <button
                    key={o.label}
                    type="button"
                    disabled={Boolean(tg.busy)}
                    onClick={() => tg.setMute(o.seconds)}
                    className="btn-ghost"
                  >
                    {tg.busy === 'mute' ? <Spinner /> : null} {o.label}
                  </button>
                ))}
                <button type="button" disabled={Boolean(tg.busy)} onClick={() => tg.setMute(0)} className="btn-ghost">
                  Unmute
                </button>
              </div>
            </Field>

            {tg.status.muted && (
              <div className="mt-3">
                <Alert kind="warn" title="Alerts are paused">
                  Muted until {new Date(tg.status.mutedUntil * 1000).toLocaleString()}.
                </Alert>
              </div>
            )}

            <div className="mt-5 border-t border-line pt-5">
              <button
                type="button"
                disabled={Boolean(tg.busy)}
                onClick={() => window.confirm('Unlink Telegram from this wallet?') && tg.unlink()}
                className="btn-ghost border-bad/30 text-bad hover:border-bad/30"
              >
                {tg.busy === 'unlink' ? <Spinner /> : null} Unlink Telegram
              </button>
              <p className="mt-2 text-[10px] text-quiet">
                Alerts stop immediately. Your invoices and keys are unaffected.
              </p>
            </div>
          </Panel>
        </>
      )}
    </div>
  );
}
