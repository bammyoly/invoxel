import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAccount, useSignMessage } from 'wagmi';

import AppHeader from '../../components/app/AppHeader';
import TelegramPanel from '../../components/TelegramPanel';
import { Alert, Spinner } from '../../components/ui';
import { useBurner } from '../../hooks/useBurner';
import { useTelegram } from '../../hooks/useTelegram';
import { apiMcpConnect, apiMcpDisconnect, apiMcpStatus } from '../../lib/api';
import { proofHeaders } from '../../lib/walletProof';

/**
 * Tools.
 *
 * Integrations as cards rather than nested navigation. A card can carry live
 * status, what the integration does, and a single obvious next action — which
 * a flat list of links cannot do.
 *
 * Connecting Claude never asks for an API key. A link is minted against the
 * wallet's existing active key and carries a short-lived token that maps to
 * that key's authority — so the user picks nothing, pastes nothing, and never
 * handles key material here. Keys are made in Automation; this page only wires
 * one into a connector.
 */

function ToolIcon({ name }) {
  const common = { width: 20, height: 20, viewBox: '0 0 20 20', fill: 'none', 'aria-hidden': true };

  if (name === 'telegram') {
    return (
      <svg {...common}>
        <path
          d="M18 3.2 2.4 9.1c-.9.35-.88 1.64.03 1.95l3.9 1.3 1.5 4.5c.27.8 1.3.98 1.83.33l2.1-2.6 3.9 2.87c.62.46 1.5.12 1.66-.63l2.3-13.2c.18-.8-.6-1.5-1.62-1.32Z"
          stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"
        />
        <path d="m6.5 12.4 9.1-6.4-6.7 7.2" stroke="currentColor" strokeWidth="1.4"
              strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }

  return (
    <svg {...common}>
      <rect x="3" y="3.5" width="14" height="13" rx="2.5" stroke="currentColor" strokeWidth="1.4" />
      <path d="M7 8h6M7 11h4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="13.5" cy="11.5" r="1.5" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

/** Refresh arrow. Turns while a refresh is in flight. */
function RefreshIcon({ spinning }) {
  return (
    <svg
      width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden
      className={spinning ? 'animate-spin' : 'transition-transform duration-500'}
    >
      <path
        d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9"
        stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"
      />
      <path
        d="M13.5 2v3.2h-3.2"
        stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"
      />
    </svg>
  );
}


export default function Tools() {
  const { address, isConnected } = useAccount();
  const [selected, setSelected] = useState('claude');

  const burnerApi = useBurner(isConnected ? address : null);
  const telegram = useTelegram(isConnected ? address : null);

  // Live connection state, held here rather than inside each card so the cards
  // can show it without every one of them polling for itself.
  const [mcpStatus, setMcpStatus] = useState(null);
  const [refreshing, setRefreshing] = useState(false);

  const telegramRefresh = telegram.refresh;
  const telegramLinked = Boolean(telegram.status?.linked);
  const claudeConnected = Boolean(mcpStatus?.connected);

  const refreshAll = useCallback(async () => {
    if (!address) return;
    setRefreshing(true);
    await Promise.all([
      apiMcpStatus(address).then(setMcpStatus).catch(() => {}),
      Promise.resolve(telegramRefresh?.()).catch(() => {}),
    ]);
    setRefreshing(false);
  }, [address, telegramRefresh]);

  // Once something is connected the state can change without any action from
  // the user — Claude connects in another tab, a chat gets unlinked — so poll
  // slowly. Before that there is nothing to change and polling would be noise.
  useEffect(() => {
    if (!address) return undefined;
    refreshAll();
    if (!telegramLinked && !claudeConnected) return undefined;
    const t = setInterval(refreshAll, 15_000);
    return () => clearInterval(t);
  }, [address, telegramLinked, claudeConnected, refreshAll]);

  const cards = [
    {
      id: 'claude',
      name: 'Claude',
      icon: 'mcp',
      tagline: 'Invoice and settle from Claude',
      description:
        'Generate a link, paste it into Claude, done. It acts through your ' +
        'existing API key and its spending limits — nothing to copy.',
      status: claudeConnected ? 'connected' : 'ready',
      statusLabel: claudeConnected ? 'Connected' : 'Connect',
    },
    {
      id: 'telegram',
      name: 'Telegram',
      icon: 'telegram',
      tagline: 'Fourteen commands and live alerts',
      description:
        'Create, review and settle invoices in chat — /create, /pay, ' +
        '/confirmpay — plus notifications and an audit trail.',
      status: telegramLinked ? 'connected' : 'ready',
      statusLabel: telegramLinked ? 'Linked' : 'Not linked',
    },
  ];

  return (
    <>
      <AppHeader
        title="Tools"
        subtitle="Connect and manage the services that act on your behalf."
      />

      {!isConnected && (
        <div className="mb-6">
          <Alert kind="warn" title="Wallet not connected">
            Connect a wallet to configure integrations.
          </Alert>
        </div>
      )}

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-[11px] text-quiet">
          {telegramLinked || claudeConnected
            ? 'Status refreshes on its own while something is connected.'
            : 'Connect a service and its status will keep itself up to date.'}
        </p>
        <button
          type="button"
          onClick={refreshAll}
          disabled={refreshing || !isConnected}
          aria-label="Refresh connection status"
          className="btn-ghost btn-sm inline-flex items-center gap-1.5"
        >
          <RefreshIcon spinning={refreshing} />
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {cards.map((card) => {
          const active = selected === card.id;
          return (
            <button
              key={card.id}
              type="button"
              onClick={() => setSelected(card.id)}
              aria-pressed={active}
              className={`panel panel-hover flex flex-col p-6 text-left transition-colors ${
                active ? 'border-accent ring-1 ring-accent/25' : ''
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <span
                  className={`grid h-11 w-11 place-items-center rounded-xl border ${
                    active ? 'border-accent/40 bg-accent-soft text-accent' : 'border-line bg-inset text-ink-soft'
                  }`}
                >
                  <ToolIcon name={card.icon} />
                </span>
                <span className={`chip ${card.status === 'connected' ? 'chip-ok' : 'chip-accent'}`}>
                  {card.statusLabel}
                </span>
              </div>

              <h2 className="mt-5 text-[16px] font-semibold tracking-tight text-ink">{card.name}</h2>
              <p className="mt-1.5 text-[12px] font-medium text-accent">{card.tagline}</p>
              <p className="mt-3 flex-1 text-[12.5px] leading-relaxed text-quiet">{card.description}</p>

              <span className={`mt-5 inline-flex items-center gap-1.5 text-[12px] font-medium ${active ? 'text-accent' : 'text-ink-soft'}`}>
                {active ? 'Managing' : 'Manage'}
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden>
                  <path d="M3 8h10M9 4l4 4-4 4" stroke="currentColor" strokeWidth="1.7"
                        strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
            </button>
          );
        })}
      </div>

      <div className="mt-6">
        {selected === 'claude' ? (
          <ClaudeConnector
            wallet={address}
            burnerApi={burnerApi}
            status={mcpStatus}
            onStatusChange={refreshAll}
          />
        ) : (
          <>
            <PanelHeading
              title="Telegram"
              subtitle="Link a chat to this wallet, choose what to be notified about, and act from chat."
            />
            <TelegramPanel wallet={address} />
          </>
        )}
      </div>
    </>
  );
}

function PanelHeading({ title, subtitle }) {
  return (
    <div className="mb-5">
      <h2 className="text-[15px] font-semibold tracking-tight text-ink">{title}</h2>
      <p className="mt-1.5 max-w-2xl text-[12.5px] leading-relaxed text-quiet">{subtitle}</p>
    </div>
  );
}

/**
 * The connector flow: mint a link, paste it into Claude, watch the status.
 *
 * No key field. The link is bound server-side to whatever active key the
 * wallet already has, so the only things this panel can show you are whether
 * you are ready to connect and whether Claude has reached you.
 */
/**
 * Coarse recency, from a timestamp the server has already truncated to the
 * hour. "Two hours ago" is what the badge needs; the exact second would say
 * more than anyone looking at this panel wants to publish.
 */
function ago(iso) {
  if (!iso) return 'earlier';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 60) return `${Math.max(mins, 1)} minute${mins === 1 ? '' : 's'} ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}


function ClaudeConnector({ wallet, burnerApi, status, onStatusChange }) {
  const { signMessageAsync } = useSignMessage();
  const [link, setLink] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [copied, setCopied] = useState('');

  const activeKeys = burnerApi.keys.filter((k) => !k.revokedAt);
  const hasBurner = Boolean(burnerApi.burner);

  // Set only when the server says so. The key list itself is private and is not
  // fetched just to render this page — that was what kept prompting for a
  // signature on every visit — so "has this wallet got a key?" is answered by
  // the connect call, which is the thing that needed to know anyway.
  const [noKey, setNoKey] = useState(false);

  async function onConnect() {
    setError('');
    setNoKey(false);
    setBusy(true);
    try {
      const headers = await proofHeaders(wallet, signMessageAsync);
      const res = await apiMcpConnect(wallet, headers);
      setLink(res);
    } catch (e) {
      // /connect answers 404 only when the wallet has no active key, and its
      // message already tells the user where to go — so route that case to the
      // readiness panel rather than dropping it into a red toast.
      if (e.status === 404) setNoKey(true);
      else setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  /**
   * Revoke the connector's credentials on our side.
   *
   * Removing the connector in Claude does not reach us, so the token we minted
   * would keep working until it expired. This is what makes the state actually
   * change rather than just the badge. The API key itself is left alone, so
   * Telegram and anything else on it keeps working.
   */
  async function onDisconnect() {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const headers = await proofHeaders(wallet, signMessageAsync);
      const res = await apiMcpDisconnect(wallet, headers);
      setLink(null);
      setNotice(res?.note || 'Disconnected.');
      onStatusChange?.();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  function copy(value) {
    navigator.clipboard?.writeText(value);
    setCopied('url');
    setTimeout(() => setCopied(''), 1800);
  }

  return (
    <div className="space-y-5">
      <PanelHeading
        title="Claude"
        subtitle="One link connects it. It acts through your API key and its limits — Claude gets no special standing."
      />

      {notice && <Alert kind="success">{notice}</Alert>}

      {error && <Alert kind="error">{error}</Alert>}

      {/* ── Status ───────────────────────────────────────────────────────── */}
      <section className="panel flex flex-wrap items-center justify-between gap-4 p-6">
        <div>
          <h3 className="text-[13px] font-semibold tracking-tight text-ink">Connection status</h3>
          <p className="mt-1 text-[11.5px] text-quiet">
            {!status
              ? 'Checking…'
              : !status.connected
                ? 'Not connected — generate a link below.'
                : status.recentlyActive
                  ? 'Claude can reach your INVOXEL server.'
                  : `Connected, but idle — last activity ${ago(status.lastSeenAt)}.`}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {status?.connected && (
            <button
              type="button"
              onClick={onDisconnect}
              disabled={busy}
              className="btn-ghost btn-sm"
            >
              {busy ? 'Working…' : 'Disconnect'}
            </button>
          )}
          <span className={`chip ${status?.connected ? 'chip-ok' : 'chip-warn'}`}>
            {status?.connected ? 'Connected' : 'Not connected'}
          </span>
        </div>
      </section>

      {/* ── Readiness ────────────────────────────────────────────────────── */}
      {!hasBurner || noKey ? (
        <section className="panel p-6">
          <Alert kind="warn" title={!hasBurner ? 'A burner wallet is needed first' : 'An API key is needed first'}>
            {!hasBurner
              ? 'The burner is the wallet Claude signs from. Create one under Automation.'
              : 'Claude acts through an API key and its spending limits. Create or activate one under Automation — there is nothing to paste afterwards.'}
          </Alert>
          <Link to="/app/automation" className="btn-primary mt-5">
            Go to Automation
          </Link>
        </section>
      ) : (
        <>
          {/* ── Generate ─────────────────────────────────────────────────── */}
          <section className="panel p-6">
            <h3 className="text-[13px] font-semibold tracking-tight text-ink">Connect Claude</h3>

            <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-line bg-inset px-4 py-3">
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-ok/12 text-ok">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
                  <path d="M3.5 8.5l3 3 6-7" stroke="currentColor" strokeWidth="1.8"
                        strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
              <div className="min-w-0">
                <p className="text-[12px] text-ink">
                  Your active API key will be used automatically
                </p>
                <p className="mt-0.5 text-[10.5px] text-quiet">
                  {/* The list is private, so the caps are only named when the
                      user has already unlocked it. The link works either way —
                      the server picks the key, not this page. */}
                  {burnerApi.keysUnlocked && activeKeys[0]
                    ? `${activeKeys[0].label || 'Unlabelled'} · up to ${activeKeys[0].maxAmountUsd} tUSD8 per invoice, ${activeKeys[0].dailyLimitUsd} tUSD8 per day`
                    : 'Your newest active key, with whatever limits you set on it'}
                </p>
              </div>
            </div>

            <button
              type="button"
              className="btn-primary mt-5"
              disabled={busy || !wallet}
              onClick={onConnect}
            >
              {busy ? <><Spinner /> Generating…</> : 'Generate connector link'}
            </button>

            {link && (
              <div className="mt-5 rounded-xl border border-accent/30 bg-accent-soft/40 p-5">
                {/* An unopenable link does not look broken here — it looks fine.
                    Claude just cannot reach it, and then asks for a bearer token
                    by hand. Warn at the source instead. */}
                {link.reachable === false && (
                  <Alert kind="warn" title="Claude cannot reach this link yet">
                    {link.warning}
                  </Alert>
                )}
                {link.reachable === true && (
                  <p className="mb-3 text-[10.5px] text-ok">
                    Public https endpoint — Claude can open this link.
                  </p>
                )}

                <p className="label mb-2">Paste this into Claude</p>
                <code className="block break-all rounded-lg border border-line bg-surface px-3 py-2.5 text-[11px] text-ink">
                  {link.url}
                </code>

                <ol className="mt-4 space-y-1.5 text-[11.5px] text-ink-soft">
                  {link.instructions?.map((step, i) => (
                    <li key={step} className="flex gap-2.5">
                      <span className="mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full bg-accent/15 text-[9px] text-accent">
                        {i + 1}
                      </span>
                      {step}
                    </li>
                  ))}
                </ol>

                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <button type="button" className="btn-ghost btn-sm" onClick={() => copy(link.url)}>
                    {copied === 'url' ? 'Copied' : 'Copy link'}
                  </button>
                  <span className="text-[10px] text-quiet">
                    Link valid for {link.validForHours ?? 24}h · revoking the key cuts it off instantly
                  </span>
                </div>
              </div>
            )}
          </section>

          {/* ── What Claude can do ───────────────────────────────────────── */}
          <section className="panel p-6">
            <h3 className="text-[13px] font-semibold tracking-tight text-ink">What Claude can do</h3>
            <div className="mt-4 grid gap-2.5 sm:grid-cols-2">
              {[
                ['list_invoices', 'read'],
                ['get_invoice', 'read'],
                ['get_balance', 'read · shows remaining allowance'],
                ['get_summary', 'read'],
                ['quote_payment', 'read · dry run'],
                ['create_invoice', 'capped write'],
                ['create_itemized_invoice', 'capped write · on the total'],
                ['pay_invoice', 'capped write · gasless'],
                ['cancel_invoice', 'no spend'],
              ].map(([name, tag]) => (
                <div key={name} className="flex items-center justify-between gap-4 rounded-lg border border-line bg-inset px-3.5 py-2.5">
                  <code className="text-[11px] text-ink">{name}</code>
                  <span className="text-[9.5px] uppercase tracking-[0.12em] text-quiet">{tag}</span>
                </div>
              ))}
            </div>

            <p className="mt-5 text-[11.5px] leading-relaxed text-quiet">
              A refusal tells the model what did <em className="text-ink">not</em> happen —
              "nothing was created or paid" — and what would change it.
            </p>
          </section>
        </>
      )}
    </div>
  );
}
