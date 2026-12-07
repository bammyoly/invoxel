import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db/client.js';
import { asyncRoute, badRequest, notFound } from '../lib/errors.js';
import { formatAmount } from '../lib/money.js';

export const invoicesRouter = Router();

const addr = z.string().regex(/^0x[a-fA-F0-9]{40}$/, 'expected a 0x address');
const id32 = z.string().regex(/^0x[a-fA-F0-9]{64}$/, 'expected a 0x bytes32 id');

const listQuery = z.object({
  creator: addr.optional(),
  recipient: addr.optional(),
  /** Either side of the invoice — "show me everything touching this wallet". */
  party: addr.optional(),
  status: z.enum(['PENDING', 'PAID', 'CANCELLED', 'EXPIRED']).optional(),
  kind: z.enum(['SINGLE', 'MULTI']).optional(),
  /**
   * Free-text search. Matches an invoice id, either transaction hash, an
   * address, the title or memo, or a line-item description. Capped in length
   * because it feeds a LIKE pattern on the database.
   */
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

/**
 * Stored status is only as fresh as the last `markExpired` someone bothered to
 * send. Overdue-but-unflagged invoices are presented as EXPIRED so the UI
 * matches `getEffectiveStatus` on-chain, with the raw value kept alongside.
 */
function withEffectiveStatus(inv, now = BigInt(Math.floor(Date.now() / 1000))) {
  const overdue =
    inv.status === 'PENDING' && inv.dueAt !== null && inv.dueAt > 0n && now > inv.dueAt;
  return {
    ...inv,
    status: overdue ? 'EXPIRED' : inv.status,
    onChainStatus: inv.status,
    isOverdue: overdue,
  };
}

function serialize(inv) {
  const e = withEffectiveStatus(inv);
  const total = BigInt(inv.totalAmount);
  const paid = BigInt(inv.paidAmount);

  return {
    id: inv.id,
    creator: inv.creator,
    recipient: inv.recipient,
    kind: inv.kind,
    status: e.status,
    onChainStatus: e.onChainStatus,
    isOverdue: e.isOverdue,

    title: inv.title,
    memo: inv.memo,

    itemCount: inv.itemCount,
    paidItems: inv.paidItems,

    totalAmount: formatAmount(total),
    paidAmount: formatAmount(paid),
    outstanding: formatAmount(total - paid),
    totalAmountRaw: inv.totalAmount,

    dueAt: inv.dueAt ? Number(inv.dueAt) : null,
    createdAt: Number(inv.createdAt),
    createdAtBlock: Number(inv.createdAtBlock),
    createdTxHash: inv.createdTxHash,
    paidAt: inv.paidAt ? Number(inv.paidAt) : null,
    paidTxHash: inv.paidTxHash,
    cancelledAt: inv.cancelledAt ? Number(inv.cancelledAt) : null,

    items: (inv.items ?? []).map((it) => ({
      index: it.itemIndex,
      description: it.description,
      amount: formatAmount(it.amount),
      amountRaw: it.amount,
      paid: it.paid,
      paidBy: it.paidBy,
      paidAt: it.paidAt ? Number(it.paidAt) : null,
      paidTxHash: it.paidTxHash,
      rail: it.rail,
    })),
  };
}

/** GET /api/invoices */
invoicesRouter.get(
  '/',
  asyncRoute(async (req, res) => {
    const parsed = listQuery.safeParse(req.query);
    if (!parsed.success) {
      throw badRequest(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    }
    const { creator, recipient, party, status, kind, q, limit, offset } = parsed.data;

    // Each constraint is an independent AND term. Both `party` and the search
    // need their own OR group, and assigning either onto one shared object
    // would silently replace the other — so conditions are collected instead.
    const conditions = [];
    if (creator) conditions.push({ creator: creator.toLowerCase() });
    if (recipient) conditions.push({ recipient: recipient.toLowerCase() });
    if (party) {
      conditions.push({
        OR: [{ creator: party.toLowerCase() }, { recipient: party.toLowerCase() }],
      });
    }
    if (kind) conditions.push({ kind });

    if (q) {
      // Addresses and hashes are stored lowercased, so the needle is too. Titles
      // and memos keep their case and match insensitively instead.
      const lower = q.toLowerCase();
      conditions.push({
        OR: [
          { id: { contains: lower } },
          { creator: { contains: lower } },
          { recipient: { contains: lower } },
          { createdTxHash: { contains: lower } },
          { paidTxHash: { contains: lower } },
          { title: { contains: q, mode: 'insensitive' } },
          { memo: { contains: q, mode: 'insensitive' } },
          { items: { some: { description: { contains: q, mode: 'insensitive' } } } },
        ],
      });
    }

    // PENDING must not hide overdue rows, and EXPIRED must include them —
    // so filter in SQL only for the statuses the DB can answer exactly.
    if (status && status !== 'PENDING' && status !== 'EXPIRED') {
      conditions.push({ status });
    }

    const where = conditions.length ? { AND: conditions } : {};

    const [rows, total] = await Promise.all([
      prisma.invoice.findMany({
        where,
        include: { items: { orderBy: { itemIndex: 'asc' } } },
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
      }),
      prisma.invoice.count({ where }),
    ]);

    let invoices = rows.map(serialize);
    if (status === 'PENDING' || status === 'EXPIRED') {
      invoices = invoices.filter((i) => i.status === status);
    }

    res.json({ invoices, total, limit, offset });
  })
);

/** GET /api/invoices/:id */
invoicesRouter.get(
  '/:id',
  asyncRoute(async (req, res) => {
    const parsed = id32.safeParse(req.params.id);
    if (!parsed.success) throw badRequest('invalid invoice id');

    const inv = await prisma.invoice.findUnique({
      where: { id: req.params.id.toLowerCase() },
      include: { items: { orderBy: { itemIndex: 'asc' } } },
    });
    if (!inv) throw notFound('Invoice not found');

    res.json(serialize(inv));
  })
);

export { serialize as serializeInvoice };
