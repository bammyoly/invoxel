import { prisma } from '../db/client.js';
import { badRequest, forbidden, unauthorized } from './errors.js';
import { toWholeUnitsCeil } from './money.js';
import { hashApiKey, looksLikeApiKey } from './burnerCrypto.js';
import { notifyAgentAction } from '../bot/notifier.js';

/**
 * Bearer authentication for the agent-facing surface.
 *
 * This is the trust boundary that lets an unattended agent use INVOXEL without
 * a human approving each action. It works because the authorisation is *narrow*:
 * a key is not "the wallet", it is a capped spending allowance attached to a
 * burner wallet the user funded deliberately.
 *
 * The limits are enforced here, server-side, against a hashed key and a rolling
 * counter. They do not live in any prompt or tool description, so a confused,
 * injected, or adversarial agent hits exactly the same wall as an honest one.
 *
 * Two kill switches, both immediate:
 *   - revoke the key   → this middleware rejects it on the very next call
 *   - disable automation → the signing key is deleted from the server entirely
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** Caps are whole tUSD8; sub-unit spend rounds up so it cannot slip past one. */
function chargeUnits(rawUnits) {
  return toWholeUnitsCeil(rawUnits);
}

/**
 * Resolve a Bearer key to its owner, with caps and usage state.
 * Returns a context object the route can spend against.
 */
export async function authenticateApiKey(req) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : null;

  if (!token) throw unauthorized('Missing Authorization: Bearer <api key>');

  // Two credential shapes reach this function and both resolve to the same
  // ApiKey row and the same caps:
  //
  //   ivx_live_…   an API key, looked up by hash
  //   anything     a connection link token minted for Claude, which maps to the
  //                key it was issued against
  //
  // Neither grants authority the key does not already describe.
  let key;
  if (looksLikeApiKey(token)) {
    key = await prisma.apiKey.findUnique({
      where: { keyHash: hashApiKey(token) },
      include: { burner: true },
    });
  } else {
    const link = await prisma.oAuthCredential.findUnique({
      where: { kind_key: { kind: 'mcp-link', key: token } },
    });
    if (!link || !link.payload) throw unauthorized('Unknown or expired connection link');

    const parsed = JSON.parse(link.payload);
    if (Number(link.expiresAt ?? 0) < Date.now()) {
      throw unauthorized('Unknown or expired connection link');
    }

    key = await prisma.apiKey.findUnique({
      where: { id: parsed.apiKeyId },
      include: { burner: true },
    });
  }

  // Deliberately identical error for "no such key" and "revoked key": a caller
  // must not learn which of the two happened from the response.
  if (!key || key.revokedAt) throw unauthorized('Invalid or revoked API key');

  const now = BigInt(Math.floor(Date.now() / 1000));
  const wallet = key.burner;

  if (!wallet) throw forbidden('API key has no burner wallet attached', 'NO_BURNER');

  // The kill switch: no server-side key means no signing is possible at all,
  // regardless of what any caller asks for.
  if (!wallet.encryptedKeyServer) {
    throw forbidden(
      'Server-side automation is disabled for this wallet — re-enable it in the dashboard',
      'AUTOMATION_DISABLED'
    );
  }

  // Lazy daily reset. Cheaper than a cron, and correct: the counter only
  // matters when someone reads it, so reset it exactly then.
  let usedToday = key.usedTodayUsd;
  if (now > key.usageResetAt) {
    usedToday = 0;
    await prisma.apiKey.update({
      where: { id: key.id },
      data: { usedTodayUsd: 0, usageResetAt: BigInt(Date.now() + DAY_MS) },
    });
  }

  return {
    key,
    burnerAddress: wallet.burnerAddress.toLowerCase(),
    ownerWallet: key.wallet.toLowerCase(),
    caps: {
      maxAmountUsd: key.maxAmountUsd,
      dailyLimitUsd: key.dailyLimitUsd,
    },
    usage: {
      usedTodayUsd: usedToday,
      remainingTodayUsd: Math.max(0, key.dailyLimitUsd - usedToday),
    },
    resetAt: Number(key.usageResetAt),
  };
}

/**
 * Assert a spend fits inside the key's envelope.
 *
 * Rounding is deliberate: a key capped at 500 must not be able to shift
 * 500.99 by paying in sub-units, so anything with a fraction charges a whole
 * unit against the daily counter.
 */
export function assertWithinCaps(ctx, rawUnits, what = 'amount') {
  const units = chargeUnits(rawUnits);

  if (units > ctx.caps.maxAmountUsd) {
    throw forbidden(
      `Per-invoice cap is ${ctx.caps.maxAmountUsd} tUSD8, requested ${what} costs ${units}`,
      'OVER_PER_INVOICE_CAP'
    );
  }

  const nextUsed = ctx.usage.usedTodayUsd + units;
  if (nextUsed > ctx.caps.dailyLimitUsd) {
    throw forbidden(
      `Daily limit is ${ctx.caps.dailyLimitUsd} tUSD8; ${ctx.usage.usedTodayUsd} already used, ` +
        `so only ${ctx.usage.remainingTodayUsd} remains`,
      'OVER_DAILY_LIMIT'
    );
  }

  return units;
}

/**
 * Charge a key after a successful action.
 *
 * Only called once the transaction has actually confirmed — charging on
 * attempt would let a revert consume the user's allowance.
 */
export async function chargeKey(ctx, units, detail = {}) {
  const now = BigInt(Math.floor(Date.now() / 1000));

  await prisma.apiKey.update({
    where: { id: ctx.key.id },
    data: {
      usedTodayUsd: { increment: units },
      lastUsedAt: now,
      // If the counter was stale, restart the window at the moment of this spend.
      ...(now > ctx.key.usageResetAt ? { usageResetAt: BigInt(Date.now() + DAY_MS) } : {}),
    },
  });

  await logAgentAction({
    wallet: ctx.ownerWallet,
    apiKeyId: ctx.key.id,
    outcome: 'allowed',
    amount: units.toString(),
    ...detail,
  });
}

/**
 * Append-only audit record for every agent action, allowed or denied.
 *
 * This is what makes "the agent cannot overspend" a verifiable claim rather
 * than a promise — the denials are recorded too, not just the successes.
 */
export async function logAgentAction({
  wallet,
  apiKeyId = null,
  tool,
  outcome,
  reason = null,
  invoiceId = null,
  amount = null,
  txHash = null,
}) {
  try {
    await prisma.agentAction.create({
      data: { wallet, apiKeyId, tool, outcome, reason, invoiceId, amount, txHash },
    });

    // Mirror to Telegram. This is the audit channel: every automation action,
    // allowed or refused, reaches the person who owns the key. It observes and
    // can revoke — it never gates anything in flight.
    await notifyAgentAction({ wallet, tool, outcome, reason, invoiceId, amount, txHash });
  } catch (e) {
    // Never let an audit-write failure break the call that succeeded.
    console.error(`[audit] could not record ${tool}/${outcome}: ${e.message}`);
  }
}

/** Record a refusal with enough detail to explain it after the fact. */
export async function logDenial(ctx, tool, reason, extra = {}) {
  return logAgentAction({
    wallet: ctx?.ownerWallet ?? 'unknown',
    apiKeyId: ctx?.key?.id ?? null,
    tool,
    outcome: 'denied',
    reason,
    ...extra,
  });
}

/** Express middleware variant for routes that only need "is this key valid". */
export function requireApiKey() {
  return async (req, res, next) => {
    try {
      req.api = await authenticateApiKey(req);
      next();
    } catch (e) {
      next(e);
    }
  };
}

/** What a caller is allowed to see about themselves — never the key material. */
export function describeKey(ctx) {
  return {
    label: ctx.key.label,
    cappedAt: {
      perInvoice: ctx.caps.maxAmountUsd,
      daily: ctx.caps.dailyLimitUsd,
    },
    usage: {
      usedToday: ctx.usage.usedTodayUsd,
      remainingToday: ctx.usage.remainingTodayUsd,
      resetsAt: ctx.resetAt,
    },
    burnerAddress: ctx.burnerAddress,
    createdAt: Number(ctx.key.createdAt),
  };
}

export { badRequest, forbidden, unauthorized };
