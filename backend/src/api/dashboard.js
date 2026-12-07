import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db/client.js';
import { asyncRoute, badRequest } from '../lib/errors.js';
import { formatAmount } from '../lib/money.js';
import { serializeInvoice } from './invoices.js';

export const dashboardRouter = Router();

const addr = z.string().regex(/^0x[a-fA-F0-9]{40}$/);

const sum = (rows, field = 'totalAmount') =>
  rows.reduce((acc, r) => acc + BigInt(r[field]), 0n);

/** GET /api/dashboard/:wallet */
dashboardRouter.get(
  '/:wallet',
  asyncRoute(async (req, res) => {
    const parsed = addr.safeParse(req.params.wallet);
    if (!parsed.success) throw badRequest('invalid wallet address');
    const wallet = req.params.wallet.toLowerCase();
    const now = BigInt(Math.floor(Date.now() / 1000));

    const [issued, received] = await Promise.all([
      prisma.invoice.findMany({
        where: { creator: wallet },
        include: { items: { orderBy: { itemIndex: 'asc' } } },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.invoice.findMany({
        where: { recipient: wallet },
        include: { items: { orderBy: { itemIndex: 'asc' } } },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    // Overdue-but-unflagged counts as expired here too, matching the UI.
    const effective = (i) =>
      i.status === 'PENDING' && i.dueAt && now > i.dueAt ? 'EXPIRED' : i.status;

    const bucket = (rows) => {
      const b = { PENDING: 0, PAID: 0, CANCELLED: 0, EXPIRED: 0 };
      for (const r of rows) b[effective(r)]++;
      return b;
    };

    const issuedPaid = issued.filter((i) => i.status === 'PAID');
    const receivedPaid = received.filter((i) => i.status === 'PAID');

    const settlementRate = issued.length
      ? Math.round((issuedPaid.length / issued.length) * 100)
      : 0;

    // Rails are the differentiator, so surface how payments actually arrived.
    const railCounts = { DIRECT: 0, PERMIT: 0, AUTHORIZATION: 0 };
    for (const inv of issued) {
      for (const it of inv.items) if (it.rail) railCounts[it.rail]++;
    }
    const gaslessShare =
      railCounts.DIRECT + railCounts.PERMIT + railCounts.AUTHORIZATION > 0
        ? Math.round(
            ((railCounts.PERMIT + railCounts.AUTHORIZATION) /
              (railCounts.DIRECT + railCounts.PERMIT + railCounts.AUTHORIZATION)) *
              100
          )
        : 0;

    res.json({
      wallet,
      issued: {
        count: issued.length,
        byStatus: bucket(issued),
        totalBilled: formatAmount(sum(issued)),
        totalCollected: formatAmount(sum(issued, 'paidAmount')),
        outstanding: formatAmount(sum(issued) - sum(issued, 'paidAmount')),
        settlementRate,
      },
      received: {
        count: received.length,
        byStatus: bucket(received),
        totalOwed: formatAmount(sum(received)),
        totalPaid: formatAmount(sum(received, 'paidAmount')),
        outstanding: formatAmount(sum(received) - sum(received, 'paidAmount')),
      },
      rails: { ...railCounts, gaslessSharePct: gaslessShare },
      recent: [...issued, ...received]
        .sort((a, b) => Number(b.createdAt - a.createdAt))
        .slice(0, 10)
        .map((i) => ({
          ...serializeInvoice(i),
          role: i.creator === wallet ? 'issued' : 'received',
        })),
      counts: { issuedPaid: issuedPaid.length, receivedPaid: receivedPaid.length },
    });
  })
);
