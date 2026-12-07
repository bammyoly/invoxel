import { Router } from 'express';
import { randomBytes } from 'node:crypto';
import { isAddress, getAddress } from 'viem';
import { z } from 'zod';
import { prisma } from '../db/client.js';
import { asyncRoute, badRequest, notFound } from '../lib/errors.js';
import { requireWalletProof } from '../lib/walletAuth.js';
import { config } from '../config.js';
import { EVENTS } from '../bot/notifier.js';

export const telegramRouter = Router();

/**
 * Dashboard-side Telegram integration.
 *
 * Linking is deliberately asymmetric. The dashboard issues a short-lived code;
 * the *Telegram account* presents it. That way possession of a wallet is proven
 * where it matters — issuing the code needs a signed wallet proof — while the
 * chat side only has to type six characters.
 */

const CODE_TTL_MS = 10 * 60 * 1000;
const wallet = z.string().refine(isAddress, 'expected a 0x address');

function normalise(input) {
  return getAddress(String(input)).toLowerCase();
}

function describeLink(link) {
  return {
    linked: true,
    wallet: link.wallet,
    username: link.username ?? null,
    firstName: link.firstName ?? null,
    linkedAt: Number(link.linkedAt),
    muted: link.mutedUntil ? Number(link.mutedUntil) > Math.floor(Date.now() / 1000) : false,
    mutedUntil: link.mutedUntil ? Number(link.mutedUntil) : null,
    prefs: typeof link.prefs === 'string' ? JSON.parse(link.prefs) : link.prefs ?? {},
    bot: config.bot.enabled ? config.bot.link : null,
  };
}

/** GET /api/telegram/status?wallet=0x… — read-only, no proof needed. */
telegramRouter.get(
  '/status',
  asyncRoute(async (req, res) => {
    const parsed = wallet.safeParse(req.query.wallet);
    if (!parsed.success) throw badRequest('Expected ?wallet=0x…');

    const link = await prisma.telegramLink.findUnique({
      where: { wallet: normalise(parsed.data) },
    });

    if (!link) {
      return res.json({
        linked: false,
        bot: config.bot.enabled ? config.bot.link : null,
        events: EVENTS,
      });
    }

    res.json({ ...describeLink(link), events: EVENTS });
  })
);

/**
 * POST /api/telegram/link-code
 *
 * Requires a signed wallet proof — issuing this code is what would let an
 * attacker receive a stranger's payment alerts, so it must not be reachable by
 * anyone who merely knows an address.
 */
telegramRouter.post(
  '/link-code',
  requireWalletProof(),
  asyncRoute(async (req, res) => {
    const addr = req.proofWallet;

    // Codes are six alphanumeric characters without the characters people mix
    // up when typing into a phone: 0/O, 1/l/I.
    const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    const bytes = randomBytes(6);
    let code = '';
    for (const b of bytes) code += alphabet[b % alphabet.length];

    const now = BigInt(Math.floor(Date.now() / 1000));

    // One live code per wallet; a stale one from an earlier attempt is
    // superseded rather than lingering to be typed in by accident.
    await prisma.telegramCode.deleteMany({ where: { wallet: addr } });
    await prisma.telegramCode.create({
      data: {
        code,
        wallet: addr,
        createdAt: now,
        // Seconds, like createdAt and like the clock the bot compares against.
        // This was Date.now() + TTL, i.e. milliseconds, against a seconds
        // timestamp — so `expiresAt < now` was never true and codes lived
        // forever.
        expiresAt: now + BigInt(CODE_TTL_MS / 1000),
      },
    });

    res.json({
      code,
      expiresInMs: CODE_TTL_MS,
      expiresAt: Date.now() + CODE_TTL_MS,
      bot: config.bot.enabled ? config.bot.link : null,
      botUsername: config.bot.username,
      instructions: `Open ${config.bot.link} and send /link ${code}`,
    });
  })
);

/** POST /api/telegram/unlink */
telegramRouter.post(
  '/unlink',
  requireWalletProof(),
  asyncRoute(async (req, res) => {
    const removed = await prisma.telegramLink.deleteMany({
      where: { wallet: req.proofWallet },
    });
    res.json({ ok: true, unlinked: removed.count > 0 });
  })
);

const prefsSchema = z.record(z.boolean());

/** POST /api/telegram/prefs — per-event notification toggles. */
telegramRouter.post(
  '/prefs',
  requireWalletProof(),
  asyncRoute(async (req, res) => {
    const parsed = prefsSchema.safeParse(req.body?.prefs ?? {});
    if (!parsed.success) throw badRequest('prefs must be an object of booleans');

    // Only keys we recognise; an unknown one would be silently inert.
    const clean = {};
    for (const [key, value] of Object.entries(parsed.data)) {
      if (key in EVENTS) clean[key] = value;
    }

    const link = await prisma.telegramLink.findUnique({
      where: { wallet: req.proofWallet },
    });
    if (!link) throw notFound('No Telegram account is linked to this wallet');

    const merged = {
      ...(typeof link.prefs === 'string' ? JSON.parse(link.prefs) : link.prefs ?? {}),
      ...clean,
    };

    await prisma.telegramLink.update({
      where: { wallet: req.proofWallet },
      data: { prefs: merged },
    });

    res.json({ ok: true, prefs: merged });
  })
);

/**
 * POST /api/telegram/mute — silence alerts for a while without unlinking.
 * Body: { wallet, seconds }
 */
telegramRouter.post(
  '/mute',
  requireWalletProof(),
  asyncRoute(async (req, res) => {
    const seconds = Number(req.body?.seconds ?? 0);
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > 30 * 86400) {
      throw badRequest('seconds must be between 0 and 30 days');
    }

    const link = await prisma.telegramLink.findUnique({
      where: { wallet: req.proofWallet },
    });
    if (!link) throw notFound('No Telegram account is linked to this wallet');

    await prisma.telegramLink.update({
      where: { wallet: req.proofWallet },
      data: { mutedUntil: BigInt(Math.floor(Date.now() / 1000) + seconds) },
    });

    res.json({ ok: true, mutedUntil: Math.floor(Date.now() / 1000) + seconds });
  })
);
