import { Router } from 'express';
import { getAddress, isAddress } from 'viem';
import { z } from 'zod';
import { prisma } from '../db/client.js';
import { asyncRoute, badRequest, forbidden, notFound } from '../lib/errors.js';
import { requireWalletProof } from '../lib/walletAuth.js';
import {
  burnerCryptoReady, encryptForServer, generateApiKey, hashApiKey,
} from '../lib/burnerCrypto.js';
import { burnerBalances } from '../lib/burnerSigner.js';

export const burnerRouter = Router();

const DAY_MS = 24 * 60 * 60 * 1000;
const wallet = z.string().refine(isAddress, 'expected a 0x address');

/** Never hand back the stored blobs alongside ordinary metadata. */
function describe(burner) {
  return {
    exists: true,
    wallet: burner.wallet,
    burnerAddress: burner.burnerAddress,
    automationEnabled: Boolean(burner.encryptedKeyServer),
    createdAt: Number(burner.createdAt),
  };
}

function requireCrypto() {
  if (!burnerCryptoReady()) {
    throw forbidden(
      'BURNER_WRAPPING_KEY is not set for this server. Add it to backend/.env ' +
        '(the file the app reads both when run from source and in Docker) and ' +
        'restart. Generate one with: node -e "console.log(' +
        'require(\'crypto\').randomBytes(32).toString(\'base64\'))"',
      'NO_WRAP_KEY'
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Read — safe without a proof; returns metadata only
// ─────────────────────────────────────────────────────────────────────────────

burnerRouter.get(
  '/',
  asyncRoute(async (req, res) => {
    const parsed = wallet.safeParse(req.query.wallet);
    if (!parsed.success) throw badRequest('Expected ?wallet=0x…');

    const address = getAddress(parsed.data).toLowerCase();
    const burner = await prisma.burnerWallet.findUnique({ where: { wallet: address } });
    if (!burner) return res.json({ exists: false, wallet: address });

    res.json(describe(burner));
  })
);

/**
 * GET /api/burner/balances
 *
 * Read-only chain lookups, no proof needed — balances are public on-chain.
 */
burnerRouter.get(
  '/balances',
  asyncRoute(async (req, res) => {
    const parsed = wallet.safeParse(req.query.wallet);
    if (!parsed.success) throw badRequest('Expected ?wallet=0x…');

    const burner = await prisma.burnerWallet.findUnique({
      where: { wallet: getAddress(parsed.data).toLowerCase() },
    });
    if (!burner) throw notFound('No burner wallet for this address');

    const balances = await burnerBalances(burner.burnerAddress);
    res.json({
      burnerAddress: burner.burnerAddress,
      tQDAY: balances.tQDAY.toString(),
      tUSD8: balances.tUSD8.toString(),
      canSendTransactions: balances.canSendTransactions,
    });
  })
);

// ─────────────────────────────────────────────────────────────────────────────
// Mutation — requires a signed wallet proof
// ─────────────────────────────────────────────────────────────────────────────

/**
 * POST /api/burner/create
 *
 * The browser generates the key and encrypts it under the user's password
 * before anything leaves the machine. It also sends the raw key once, so the
 * server can produce its own encrypted copy for unattended signing. The raw
 * value is discarded immediately after that single encryption.
 */
burnerRouter.post(
  '/create',
  requireWalletProof(),
  asyncRoute(async (req, res) => {
    requireCrypto();

    const schema = z.object({
      wallet: z.string().refine(isAddress),
      burnerAddress: z.string().refine(isAddress),
      encryptedKeyUser: z.string().min(16),
      rawPrivateKey: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      throw badRequest(parsed.error.issues.map((i) => i.message).join('; '));
    }

    const { burnerAddress, encryptedKeyUser, rawPrivateKey } = parsed.data;
    const owner = getAddress(parsed.data.wallet).toLowerCase();

    const existing = await prisma.burnerWallet.findUnique({ where: { wallet: owner } });
    if (existing) throw forbidden('This wallet already has a burner', 'BURNER_EXISTS');

    const clash = await prisma.burnerWallet.findUnique({
      where: { burnerAddress: getAddress(burnerAddress).toLowerCase() },
    });
    if (clash) throw forbidden('That burner address is already registered', 'BURNER_TAKEN');

    // The only moment this plaintext exists server-side, and only long enough
    // to encrypt it. Nothing is logged and nothing is cached.
    const encryptedKeyServer = encryptForServer(rawPrivateKey);

    const burner = await prisma.burnerWallet.create({
      data: {
        wallet: owner,
        burnerAddress: getAddress(burnerAddress).toLowerCase(),
        encryptedKeyUser,
        encryptedKeyServer,
        automationEnabled: true,
        createdAt: BigInt(Math.floor(Date.now() / 1000)),
      },
    });

    res.status(201).json(describe(burner));
  })
);

/**
 * GET /api/burner/export
 *
 * Returns the user's password-encrypted blob so the browser can recover the key
 * locally. The server still cannot read it — only the password can.
 */
burnerRouter.get(
  '/export',
  requireWalletProof(),
  asyncRoute(async (req, res) => {
    const burner = await prisma.burnerWallet.findUnique({
      where: { wallet: req.proofWallet },
    });
    if (!burner) throw notFound('No burner wallet for this address');

    res.json({
      burnerAddress: burner.burnerAddress,
      encryptedKeyUser: burner.encryptedKeyUser,
    });
  })
);

/**
 * POST /api/burner/enable-automation
 *
 * The browser decrypts the key with the user's password first, then posts the
 * raw value so the server can rebuild its signing copy. That is why re-enabling
 * needs the password and disabling does not.
 */
burnerRouter.post(
  '/enable-automation',
  requireWalletProof(),
  asyncRoute(async (req, res) => {
    requireCrypto();
    const raw = String(req.body?.rawPrivateKey ?? '');
    if (!/^0x[0-9a-fA-F]{64}$/.test(raw)) throw badRequest('Invalid private key');

    const burner = await prisma.burnerWallet.findUnique({ where: { wallet: req.proofWallet } });
    if (!burner) throw notFound('No burner wallet for this address');

    const updated = await prisma.burnerWallet.update({
      where: { wallet: req.proofWallet },
      data: { encryptedKeyServer: encryptForServer(raw), automationEnabled: true },
    });

    res.json(describe(updated));
  })
);

/**
 * POST /api/burner/disable-automation
 *
 * The kill switch. Deletes the server's signing copy outright — after this the
 * server cannot sign anything for the burner, no matter what an API key asks.
 * The user's password-encrypted copy is untouched, so nothing is lost.
 */
burnerRouter.post(
  '/disable-automation',
  requireWalletProof(),
  asyncRoute(async (req, res) => {
    await prisma.burnerWallet.update({
      where: { wallet: req.proofWallet },
      data: { encryptedKeyServer: null, automationEnabled: false },
    });

    res.json({ ok: true, automationEnabled: false });
  })
);

burnerRouter.delete(
  '/',
  requireWalletProof(),
  asyncRoute(async (req, res) => {
    const burner = await prisma.burnerWallet.findUnique({ where: { wallet: req.proofWallet } });
    if (!burner) throw notFound('No burner wallet for this address');

    // Cascade removes the API keys too, so a deleted burner cannot leave
    // behind live tokens that still authorise invoice creation.
    await prisma.burnerWallet.delete({ where: { wallet: req.proofWallet } });

    res.json({ ok: true, removed: true });
  })
);

// ─────────────────────────────────────────────────────────────────────────────
// API keys
// ─────────────────────────────────────────────────────────────────────────────

function describeKey(key) {
  return {
    id: key.id,
    label: key.label,
    maxAmountUsd: key.maxAmountUsd,
    dailyLimitUsd: key.dailyLimitUsd,
    usedTodayUsd: key.usedTodayUsd,
    remainingTodayUsd: Math.max(0, key.dailyLimitUsd - key.usedTodayUsd),
    createdAt: Number(key.createdAt),
    lastUsedAt: key.lastUsedAt ? Number(key.lastUsedAt) : null,
    revokedAt: key.revokedAt ? Number(key.revokedAt) : null,
  };
}

/**
 * GET /api/burner/keys
 *
 * Read-only metadata — labels, caps, usage — but it is still private: those
 * labels and spending counters belong to one wallet and there is no reason to
 * hand them to anyone who knows an address. So this is proof-gated like every
 * other route.
 *
 * That used to be a UX problem, not a security one: the client fetched the key
 * list on mount, so merely visiting Automation or Tools popped a wallet prompt.
 * The fix belongs on the client — it asks for the list when the user opens the
 * section — not here. Opening the server to fix a dialog would be the wrong
 * trade in the wrong direction.
 */
burnerRouter.get(
  '/keys',
  requireWalletProof(),
  asyncRoute(async (req, res) => {
    const keys = await prisma.apiKey.findMany({
      where: { wallet: req.proofWallet },
      orderBy: { createdAt: 'desc' },
    });
    res.json(keys.map(describeKey));
  })
);

burnerRouter.post(
  '/keys',
  requireWalletProof(),
  asyncRoute(async (req, res) => {
    const schema = z.object({
      label: z.string().max(80).optional(),
      maxAmountUsd: z.coerce.number().int().min(1).max(100_000).default(500),
      dailyLimitUsd: z.coerce.number().int().min(1).max(1_000_000).default(2000),
    });

    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw badRequest(parsed.error.issues.map((i) => i.message).join('; '));
    }
    const { label, maxAmountUsd, dailyLimitUsd } = parsed.data;

    // A daily limit below the per-invoice one is incoherent — the caller would
    // create one invoice and then be locked out with an unhelpful error.
    if (dailyLimitUsd < maxAmountUsd) {
      throw badRequest(
        `dailyLimitUsd (${dailyLimitUsd}) must be at least maxAmountUsd (${maxAmountUsd})`
      );
    }

    const burner = await prisma.burnerWallet.findUnique({ where: { wallet: req.proofWallet } });
    if (!burner) {
      throw badRequest('Create a burner wallet before issuing API keys', 'NO_BURNER');
    }

    const plaintext = generateApiKey();
    const key = await prisma.apiKey.create({
      data: {
        wallet: req.proofWallet,
        keyHash: hashApiKey(plaintext),
        label: label ?? null,
        maxAmountUsd,
        dailyLimitUsd,
        usageResetAt: BigInt(Date.now() + DAY_MS),
        createdAt: BigInt(Math.floor(Date.now() / 1000)),
      },
    });

    // Shown exactly once. Only the hash was stored, so it cannot be retrieved.
    res.status(201).json({
      ...describeKey(key),
      key: plaintext,
      warning: 'This key is shown once. Copy it now — it cannot be retrieved later.',
    });
  })
);

burnerRouter.delete(
  '/keys/:id',
  requireWalletProof(),
  asyncRoute(async (req, res) => {
    const key = await prisma.apiKey.findUnique({ where: { id: req.params.id } });
    if (!key) throw notFound('No such API key');
    if (key.wallet !== req.proofWallet) throw notFound('No such API key');

    if (key.revokedAt) return res.json(describeKey(key));

    // Soft delete: the row stays so the audit trail remains complete, while the
    // key stops working on the very next request.
    const revoked = await prisma.apiKey.update({
      where: { id: key.id },
      data: { revokedAt: BigInt(Math.floor(Date.now() / 1000)) },
    });

    res.json(describeKey(revoked));
  })
);

/**
 * GET /api/burner/actions
 *
 * The audit trail. Includes denials, so "the agent cannot overspend" can be
 * demonstrated rather than asserted.
 *
 * It names the invoices a wallet paid and what it paid, which is exactly the
 * sort of thing an address alone should not unlock. Proof-gated, same as the
 * key list.
 */
burnerRouter.get(
  '/actions',
  requireWalletProof(),
  asyncRoute(async (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const actions = await prisma.agentAction.findMany({
      where: { wallet: req.proofWallet },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });

    res.json(
      actions.map((a) => ({
        id: a.id,
        tool: a.tool,
        outcome: a.outcome,
        reason: a.reason,
        invoiceId: a.invoiceId,
        amount: a.amount,
        txHash: a.txHash,
        apiKeyId: a.apiKeyId,
        at: a.createdAt.toISOString(),
      }))
    );
  })
);
