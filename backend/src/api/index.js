import { Router } from 'express';
import { formatEther } from 'viem';
import { config } from '../config.js';
import { prisma } from '../db/client.js';
import { publicClient, rpcHealth, withRetry } from '../chain/client.js';
import { indexerStatus } from '../chain/indexer.js';
import { relayerBalance, relayerStatus } from '../relayer/index.js';
import { getTelegramBot } from '../bot/index.js';
import { asyncRoute } from '../lib/errors.js';
import { createChallenge } from '../lib/walletAuth.js';
import { formatAmount } from '../lib/money.js';
import { invoicesRouter } from './invoices.js';
import { dashboardRouter } from './dashboard.js';
import { relayRouter } from './relay.js';
import { burnerRouter } from './burner.js';
import { telegramRouter } from './telegram.js';
import { publicRouter } from './public.js';

export const api = Router();

/**
 * GET /api/health
 *
 * Deep rather than shallow: reports DB, RPC, indexer lag and relayer funding,
 * because the way this service actually fails is the indexer silently falling
 * behind or the relayer running dry — neither of which a 200 would reveal.
 */
api.get(
  '/health',
  asyncRoute(async (_req, res) => {
    const checks = {};
    let ok = true;

    try {
      await prisma.$queryRaw`SELECT 1`;
      checks.database = { ok: true };
    } catch (e) {
      ok = false;
      checks.database = { ok: false, error: e.message };
    }

    try {
      const head = await withRetry('health head', () => publicClient.getBlockNumber());
      const idx = indexerStatus();
      const cursor = idx.lastTick ? BigInt(idx.lastTick.cursor) : null;
      const lag = cursor === null ? null : Number(head - cursor);

      checks.chain = { ok: true, chainId: config.CHAIN_ID, head: head.toString(), rpc: rpcHealth() };
      checks.indexer = {
        ok: idx.running && (lag === null || lag < 500),
        running: idx.running,
        cursor: cursor?.toString() ?? null,
        blocksBehind: lag,
        lastTick: idx.lastTick?.at ?? null,
      };
      if (!checks.indexer.ok) ok = false;
    } catch (e) {
      ok = false;
      checks.chain = { ok: false, error: e.shortMessage || e.message };
    }

    // Telegram is the audit channel, so its health is worth reporting: the
    // service is still "up" without it, but silently missing alerts.
    checks.telegram = {
      ok: config.bot.enabled,
      enabled: config.bot.enabled,
      connected: Boolean(getTelegramBot()),
      bot: config.bot.enabled ? config.bot.link : null,
    };

    const relay = relayerStatus();
    if (relay.enabled) {
      try {
        const bal = await relayerBalance();
        const funded = bal > 10n ** 15n; // > 0.001 tQDAY
        checks.relayer = {
          ok: funded,
          address: relay.address,
          balance: formatEther(bal),
          note: funded ? undefined : 'relayer is nearly out of tQDAY',
        };
        if (!funded) ok = false;
      } catch (e) {
        checks.relayer = { ok: false, error: e.message };
      }
    } else {
      checks.relayer = { ok: true, enabled: false };
    }

    res.status(ok ? 200 : 503).json({ ok, time: Date.now(), checks });
  })
);

/**
 * POST /api/auth/challenge
 *
 * Issues a one-shot message for the wallet to sign. Sensitive dashboard
 * endpoints accept the resulting signature as proof of ownership.
 */
api.post('/auth/challenge', asyncRoute(async (req, res) => {
  res.json(await createChallenge(req.body?.wallet));
}));

/** GET /api/stats — protocol-wide totals for the explorer. */
api.get(
  '/stats',
  asyncRoute(async (_req, res) => {
    const [total, byStatus, agg, rails, parties] = await Promise.all([
      prisma.invoice.count(),
      prisma.invoice.groupBy({ by: ['status'], _count: true }),
      prisma.invoice.findMany({ select: { totalAmount: true, paidAmount: true } }),
      prisma.invoiceItem.groupBy({ by: ['rail'], _count: true, where: { paid: true } }),
      prisma.invoice.findMany({ select: { creator: true, recipient: true } }),
    ]);

    const billed = agg.reduce((a, r) => a + BigInt(r.totalAmount), 0n);
    const settled = agg.reduce((a, r) => a + BigInt(r.paidAmount), 0n);

    const statusCounts = { PENDING: 0, PAID: 0, CANCELLED: 0, EXPIRED: 0 };
    for (const row of byStatus) statusCounts[row.status] = row._count;

    const railCounts = { DIRECT: 0, PERMIT: 0, AUTHORIZATION: 0 };
    for (const row of rails) if (row.rail) railCounts[row.rail] = row._count;

    const wallets = new Set();
    for (const p of parties) {
      wallets.add(p.creator);
      wallets.add(p.recipient);
    }

    const paidItems = railCounts.DIRECT + railCounts.PERMIT + railCounts.AUTHORIZATION;

    res.json({
      totalInvoices: total,
      byStatus: statusCounts,
      totalBilled: formatAmount(billed),
      totalSettled: formatAmount(settled),
      outstanding: formatAmount(billed - settled),
      activeWallets: wallets.size,
      rails: railCounts,
      gaslessSharePct: paidItems
        ? Math.round(((railCounts.PERMIT + railCounts.AUTHORIZATION) / paidItems) * 100)
        : 0,
      contract: config.contracts.invoiceRouter,
      chainId: config.CHAIN_ID,
    });
  })
);

api.use('/invoices', invoicesRouter);
api.use('/dashboard', dashboardRouter);
api.use('/relay', relayRouter);
api.use('/burner', burnerRouter);
api.use('/telegram', telegramRouter);
// Agent surface — shared by the Telegram bot and the Claude MCP server.
api.use('/public', publicRouter);
