import { Router } from 'express';
import { formatEther, getAddress, isAddress } from 'viem';
import { z } from 'zod';
import { prisma } from '../db/client.js';
import { asyncRoute, badRequest, forbidden, notFound } from '../lib/errors.js';
import {
  authenticateApiKey, assertWithinCaps, chargeKey, describeKey, logDenial, requireApiKey,
} from '../lib/apiKeyAuth.js';
import {
  cancelInvoiceAsBurner, createInvoiceAsBurner, createItemizedInvoiceAsBurner,
  burnerBalances, payInvoiceAsBurner,
} from '../lib/burnerSigner.js';
import { formatAmount, parseAmount } from '../lib/money.js';
import { applyPayment, upsertInvoice } from '../lib/invoiceStore.js';
import { mapRevert } from '../lib/revert.js';

/**
 * The agent-facing API.
 *
 * One surface, three callers: the Telegram bot, the Claude MCP server, and any
 * external integration. They all get the same semantics and, more importantly,
 * the same enforcement — the caps do not depend on which caller is asking, so
 * an agent reached through Claude behaves identically to one reached through
 * Telegram.
 *
 * Auth is a Bearer API key scoped to one burner wallet, with a per-invoice cap
 * and a rolling daily cap. There is no human approval step: the limit *is* the
 * control, checked server-side against a hashed key, and every call — allowed
 * or denied — is written to the audit log.
 */
export const publicRouter = Router();

publicRouter.use(requireApiKey());

const addr = z.string().refine(isAddress, 'expected a 0x address');
const id32 = z.string().regex(/^0x[a-fA-F0-9]{64}$/, 'expected a 0x invoice id');

const amountSchema = z.string().transform((v, ctx) => {
  try {
    return parseAmount(v);
  } catch (e) {
    ctx.addIssue({ code: 'custom', message: e.message });
    return z.NEVER;
  }
});

/** Idempotent-safe index array with the contract's 50-line ceiling. */
const indexes = z
  .array(z.coerce.number().int().min(0).max(49))
  .min(1, 'at least one line item')
  .max(50);

function invoiceSummary(inv) {
  const total = BigInt(inv.totalAmount);
  const paid = BigInt(inv.paidAmount);
  return {
    id: inv.id,
    title: inv.title,
    kind: inv.kind,
    status: inv.status,
    recipient: inv.recipient,
    creator: inv.creator,
    totalAmount: formatAmount(total),
    paidAmount: formatAmount(paid),
    outstanding: formatAmount(total - paid),
    dueAt: inv.dueAt ? Number(inv.dueAt) : null,
    createdAt: Number(inv.createdAt),
    items: inv.items?.map((it) => ({
      index: it.itemIndex,
      description: it.description,
      amount: formatAmount(it.amount),
      paid: it.paid,
      rail: it.rail,
    })),
  };
}

/** Load an invoice the caller's burner is allowed to see. */
async function loadOwnedInvoice(ctx, invoiceId) {
  const inv = await prisma.invoice.findUnique({
    where: { id: invoiceId.toLowerCase() },
    include: { items: { orderBy: { itemIndex: 'asc' } } },
  });
  if (!inv) throw notFound('Invoice not found');

  // A burner may only act on invoices it issued or was billed for. Without
  // this, any key could cancel or pay someone else's invoice.
  const me = ctx.burnerAddress;
  if (inv.creator !== me && inv.recipient !== me) {
    throw forbidden('This invoice does not belong to your burner wallet', 'NOT_YOUR_INVOICE');
  }
  return inv;
}

// ─────────────────────────────────────────────────────────────────────────────
// Identity and balance
// ─────────────────────────────────────────────────────────────────────────────

/** GET /api/public/me — is this key valid, and what may it do? */
publicRouter.get('/me', (req, res) => {
  res.json({ ok: true, ...describeKey(req.api) });
});

/** GET /api/public/balance */
publicRouter.get(
  '/balance',
  asyncRoute(async (req, res) => {
    const balances = await burnerBalances(req.api.burnerAddress);
    res.json({
      burnerAddress: req.api.burnerAddress,
      // tQDAY is 18dp and tUSD8 is 6dp — format each with its own scale.
      tQDAY: formatEther(balances.tQDAY),
      tUSD8: formatAmount(balances.tUSD8),
      canSendTransactions: balances.canSendTransactions,
    });
  })
);

// ─────────────────────────────────────────────────────────────────────────────
// Creation
// ─────────────────────────────────────────────────────────────────────────────

const createSchema = z.object({
  recipient: addr,
  amount: amountSchema,
  title: z.string().min(1).max(200),
  memo: z.string().max(500).optional().default(''),
  dueAt: z.coerce.number().int().min(0).optional().default(0),
});

/**
 * POST /api/public/invoices
 *
 * Creates a single-line invoice, signed by the burner and paid for in tQDAY by
 * the burner. Charges the key's allowance once the transaction confirms.
 */
publicRouter.post(
  '/invoices',
  asyncRoute(async (req, res) => {
    const parsed = createSchema.safeParse(req.body);
    if (!parsed.success) {
      throw badRequest(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    }
    const { recipient, amount, title, memo, dueAt } = parsed.data;

    if (recipient.toLowerCase() === req.api.burnerAddress) {
      throw badRequest('The recipient cannot be the issuing burner wallet');
    }

    // Refuse before spending anything, and record why.
    let units;
    try {
      units = assertWithinCaps(req.api, amount, 'invoice');
    } catch (e) {
      await logDenial(req.api, 'create_invoice', e.code, {
        amount: amount.toString(),
        invoiceId: null,
      });
      throw e;
    }

    const created = await createInvoiceAsBurner({
      encryptedKeyServer: req.api.key.burner.encryptedKeyServer,
      recipient: getAddress(recipient).toLowerCase(),
      amount,
      title,
      memo,
      dueAt: BigInt(dueAt),
    });

    // Persist now rather than waiting for the indexer to poll. Without this,
    // "create then read back" reports the invoice as missing for a whole poll
    // cycle, which reads exactly like the create having failed.
    await upsertInvoice({
      id: created.invoiceId,
      creator: req.api.burnerAddress,
      recipient,
      kind: 'SINGLE',
      title,
      memo,
      items: [{ itemIndex: 0, description: title, amount: amount.toString() }],
      totalAmount: amount,
      dueAt,
      createdAt: created.blockTimestamp ?? Math.floor(Date.now() / 1000),
      createdAtBlock: created.blockNumber,
      createdTxHash: created.txHash,
    });

    // Charge only after confirmation — a revert must not consume allowance.
    await chargeKey(req.api, units, {
      tool: 'create_invoice',
      invoiceId: created.invoiceId,
      txHash: created.txHash,
    });

    res.status(201).json({
      invoiceId: created.invoiceId,
      txHash: created.txHash,
      creator: req.api.burnerAddress,
      recipient: getAddress(recipient).toLowerCase(),
      amount: formatAmount(amount),
      title,
      payUrl: `${process.env.PUBLIC_APP_URL || ''}/app/pay/${created.invoiceId}`,
      usage: {
        usedTodayUsd: req.api.usage.usedTodayUsd + units,
        remainingTodayUsd: Math.max(0, req.api.usage.remainingTodayUsd - units),
        dailyLimitUsd: req.api.caps.dailyLimitUsd,
      },
    });
  })
);

const itemizedSchema = z.object({
  recipient: addr,
  title: z.string().min(1).max(200),
  memo: z.string().max(500).optional().default(''),
  dueAt: z.coerce.number().int().min(0).optional().default(0),
  items: z
    .array(z.object({ description: z.string().min(1).max(200), amount: amountSchema }))
    .min(1)
    .max(50),
});

/** POST /api/public/invoices/itemized */
publicRouter.post(
  '/invoices/itemized',
  asyncRoute(async (req, res) => {
    const parsed = itemizedSchema.safeParse(req.body);
    if (!parsed.success) {
      throw badRequest(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    }
    const { recipient, title, memo, dueAt, items } = parsed.data;

    // The cap applies to the invoice as a whole, not per line — otherwise
    // 500 lines of 0.99 would walk straight past a 500 limit.
    const total = items.reduce((acc, it) => acc + it.amount, 0n);

    let units;
    try {
      units = assertWithinCaps(req.api, total, 'invoice total');
    } catch (e) {
      await logDenial(req.api, 'create_itemized_invoice', e.code, { amount: total.toString() });
      throw e;
    }

    const created = await createItemizedInvoiceAsBurner({
      encryptedKeyServer: req.api.key.burner.encryptedKeyServer,
      recipient: getAddress(recipient).toLowerCase(),
      descriptions: items.map((i) => i.description),
      amounts: items.map((i) => i.amount),
      title,
      memo,
      dueAt: BigInt(dueAt),
    });

    await upsertInvoice({
      id: created.invoiceId,
      creator: req.api.burnerAddress,
      recipient,
      kind: 'MULTI',
      title,
      memo,
      items: items.map((it, i) => ({
        itemIndex: i,
        description: it.description,
        amount: it.amount.toString(),
      })),
      totalAmount: total,
      dueAt,
      createdAt: created.blockTimestamp ?? Math.floor(Date.now() / 1000),
      createdAtBlock: created.blockNumber,
      createdTxHash: created.txHash,
    });

    await chargeKey(req.api, units, {
      tool: 'create_itemized_invoice',
      invoiceId: created.invoiceId,
      txHash: created.txHash,
    });

    res.status(201).json({
      invoiceId: created.invoiceId,
      txHash: created.txHash,
      amount: formatAmount(total),
      itemCount: items.length,
      title,
      payUrl: `${process.env.PUBLIC_APP_URL || ''}/app/pay/${created.invoiceId}`,
      usage: {
        usedTodayUsd: req.api.usage.usedTodayUsd + units,
        remainingTodayUsd: Math.max(0, req.api.usage.remainingTodayUsd - units),
        dailyLimitUsd: req.api.caps.dailyLimitUsd,
      },
    });
  })
);

// ─────────────────────────────────────────────────────────────────────────────
// Reads
// ─────────────────────────────────────────────────────────────────────────────

publicRouter.get(
  '/invoices',
  asyncRoute(async (req, res) => {
    const status = req.query.status ? String(req.query.status).toUpperCase() : null;
    const limit = Math.min(Number(req.query.limit) || 25, 100);

    const where = { OR: [{ creator: req.api.burnerAddress }, { recipient: req.api.burnerAddress }] };
    if (status && ['PENDING', 'PAID', 'CANCELLED', 'EXPIRED'].includes(status)) where.status = status;

    const invoices = await prisma.invoice.findMany({
      where,
      include: { items: { orderBy: { itemIndex: 'asc' } } },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });

    res.json({
      invoices: invoices.map(invoiceSummary),
      count: invoices.length,
    });
  })
);

publicRouter.get(
  '/invoices/:id',
  asyncRoute(async (req, res) => {
    const parsed = id32.safeParse(req.params.id);
    if (!parsed.success) throw badRequest('invalid invoice id');
    const inv = await loadOwnedInvoice(req.api, req.params.id);
    res.json(invoiceSummary(inv));
  })
);

// ─────────────────────────────────────────────────────────────────────────────
// Actions
// ─────────────────────────────────────────────────────────────────────────────

/**
 * POST /api/public/invoices/:id/pay
 *
 * Pays an invoice the burner was billed for. Gasless — the burner signs, the
 * relayer submits — so the burner needs tUSD8 but no tQDAY.
 */
publicRouter.post(
  '/invoices/:id/pay',
  asyncRoute(async (req, res) => {
    const parsed = id32.safeParse(req.params.id);
    if (!parsed.success) throw badRequest('invalid invoice id');

    const bodyIndexes = z
      .object({ itemIndexes: indexes.optional() })
      .safeParse(req.body ?? {});
    if (!bodyIndexes.success) throw badRequest('itemIndexes must be a list of line numbers');

    const inv = await loadOwnedInvoice(req.api, req.params.id);

    if (inv.recipient !== req.api.burnerAddress) {
      await logDenial(req.api, 'pay_invoice', 'NOT_THE_PAYER', { invoiceId: inv.id });
      throw forbidden('Only the billed party can pay this invoice', 'NOT_THE_PAYER');
    }
    if (inv.status !== 'PENDING') {
      await logDenial(req.api, 'pay_invoice', `INVOICE_${inv.status}`, { invoiceId: inv.id });
      throw forbidden(`Invoice is ${inv.status.toLowerCase()}, not payable`, 'NOT_PAYABLE');
    }

    // Default to everything still outstanding.
    const unpaid = inv.items.filter((i) => !i.paid).map((i) => i.itemIndex);
    const chosen = bodyIndexes.data.itemIndexes ?? unpaid;

    for (const i of chosen) {
      const item = inv.items.find((it) => it.itemIndex === i);
      if (!item) throw badRequest(`Line ${i} does not exist on this invoice`);
      if (item.paid) throw forbidden(`Line ${i} is already paid`, 'ITEM_ALREADY_PAID');
    }

    // The charge is computed from the lines themselves so the caller can never
    // pass an amount below the real one and slip under the cap.
    const value = inv.items
      .filter((i) => chosen.includes(i.itemIndex))
      .reduce((acc, i) => acc + BigInt(i.amount), 0n);

    let units;
    try {
      units = assertWithinCaps(req.api, value, 'payment');
    } catch (e) {
      await logDenial(req.api, 'pay_invoice', e.code, {
        invoiceId: inv.id,
        amount: value.toString(),
      });
      throw e;
    }

    const paid = await payInvoiceAsBurner({
      encryptedKeyServer: req.api.key.burner.encryptedKeyServer,
      invoiceId: inv.id,
      itemIndexes: chosen,
      value,
    });

    await applyPayment({
      id: inv.id,
      itemIndexes: chosen,
      payer: req.api.burnerAddress,
      amount: value,
      rail: 'AUTHORIZATION',
      txHash: paid.txHash,
      paidAt: paid.blockTimestamp ?? Math.floor(Date.now() / 1000),
    });

    await chargeKey(req.api, units, {
      tool: 'pay_invoice',
      invoiceId: inv.id,
      txHash: paid.txHash,
    });

    res.json({
      ok: true,
      rail: paid.rail,
      txHash: paid.txHash,
      invoiceId: inv.id,
      itemIndexes: chosen,
      amount: formatAmount(value),
      usage: {
        usedTodayUsd: req.api.usage.usedTodayUsd + units,
        remainingTodayUsd: Math.max(0, req.api.usage.remainingTodayUsd - units),
        dailyLimitUsd: req.api.caps.dailyLimitUsd,
      },
    });
  })
);

/** POST /api/public/invoices/:id/cancel — creator only, spends nothing. */
publicRouter.post(
  '/invoices/:id/cancel',
  asyncRoute(async (req, res) => {
    const parsed = id32.safeParse(req.params.id);
    if (!parsed.success) throw badRequest('invalid invoice id');

    const inv = await loadOwnedInvoice(req.api, req.params.id);

    if (inv.creator !== req.api.burnerAddress) {
      await logDenial(req.api, 'cancel_invoice', 'NOT_THE_CREATOR', { invoiceId: inv.id });
      throw forbidden('Only the issuing wallet can cancel this invoice', 'NOT_THE_CREATOR');
    }
    if (inv.status !== 'PENDING') {
      throw forbidden(`Invoice is ${inv.status.toLowerCase()} and cannot be cancelled`, 'NOT_PENDING');
    }

    const result = await cancelInvoiceAsBurner({
      encryptedKeyServer: req.api.key.burner.encryptedKeyServer,
      invoiceId: inv.id,
    });

    await logDenial(req.api, 'cancel_invoice', 'cancelled', { invoiceId: inv.id });
    res.json({ ok: true, txHash: result.txHash, invoiceId: inv.id, status: 'CANCELLED' });
  })
);

/**
 * GET /api/public/actions
 *
 * What this key has done. Exposed to the caller so an agent can see its own
 * denials and reason about the remaining allowance, rather than guessing.
 */
publicRouter.get(
  '/actions',
  asyncRoute(async (req, res) => {
    const actions = await prisma.agentAction.findMany({
      where: { apiKeyId: req.api.key.id },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Number(req.query.limit) || 25, 100),
    });

    res.json({
      actions: actions.map((a) => ({
        tool: a.tool,
        outcome: a.outcome,
        reason: a.reason,
        invoiceId: a.invoiceId,
        amount: a.amount ? formatAmount(a.amount) : null,
        txHash: a.txHash,
        at: a.createdAt.toISOString(),
      })),
    });
  })
);

export { loadOwnedInvoice };
