import { z } from 'zod';
import { explainError, ApiError } from './client.js';

/**
 * Tool definitions for the INVOXEL MCP server.
 *
 * These descriptions are read by a model, not a person, so they state what the
 * tool does to the *caller's* allowance and what happens when it refuses. An
 * agent that cannot tell "this was blocked" from "this partially worked" will
 * retry blindly, which on a spending tool is the failure mode that matters.
 *
 * Everything is autonomous. There is no approval step: the constraint is the
 * spending envelope, enforced server-side, and every tool here respects it.
 */

const ok = (data) => ({
  content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
});

const fail = (message) => ({
  isError: true,
  content: [{ type: 'text', text: message }],
});

/** Wrap a handler so every failure becomes a readable tool error. */
function handle(ctx, fn) {
  return async (args) => {
    try {
      return ok(await fn(args));
    } catch (err) {
      const caps = ctx.lastCaps ?? {};
      const usage = ctx.lastUsage ?? {};
      return fail(explainError(err, { caps, usage }));
    }
  };
}

const address = z
  .string()
  .regex(/^0x[a-fA-F0-9]{40}$/, 'must be a 0x-prefixed 20-byte address');

const invoiceId = z
  .string()
  .regex(/^0x[a-fA-F0-9]{64}$/, 'must be a 0x-prefixed 32-byte invoice id');

const amount = z
  .string()
  .regex(/^\d+(\.\d{1,6})?$/, 'decimal string in tUSD8, e.g. "25" or "25.50"')
  .describe('Amount in tUSD8 as a decimal string. Up to 6 decimal places.');

const lineItems = z
  .array(
    z.object({
      description: z.string().min(1).max(200),
      amount,
    })
  )
  .min(1)
  .max(50);

export function registerTools(server, ctx) {
  const { client } = ctx;

  // Every handler goes through handle(), so a refusal surfaces as guidance the
  // model can act on rather than a stack trace it has to interpret.
  const tool = (name, config, fn) => server.registerTool(name, config, handle(ctx, fn));

  // ───────────────────────────────────────────────────────────────────────────
  // Reads
  // ───────────────────────────────────────────────────────────────────────────

  tool(
    'list_invoices',
    {
      title: 'List invoices',
      description:
        'List invoices involving the burner wallet, newest first. Use this to find an ' +
        'invoice before paying or cancelling it. Returns id, title, kind (SINGLE or ' +
        'MULTI), status, amounts and counterparty for each.',
      inputSchema: {
        role: z
          .enum(['issued', 'received', 'all'])
          .optional()
          .describe('Filter by relationship to the burner wallet. Default: all.'),
        status: z
          .enum(['PENDING', 'PAID', 'CANCELLED', 'EXPIRED'])
          .optional()
          .describe('Filter by lifecycle state.'),
        limit: z.coerce.number().int().min(1).max(100).optional().describe('Max rows. Default 25.'),
      },
    },
    async ({ role, status, limit }) => {
      const { invoices } = await client.listInvoices({ status, limit });
      const me = (await client.me()).burnerAddress;

      const filtered =
        role === 'issued'
          ? invoices.filter((i) => i.creator === me)
          : role === 'received'
          ? invoices.filter((i) => i.recipient === me)
          : invoices;

      return { count: filtered.length, invoices: filtered };
    }
  );

  tool(
    'get_invoice',
    {
      title: 'Get invoice',
      description:
        'Fetch one invoice in full, including every line item and which are already paid. ' +
        'Use before pay_invoice to see exactly what is outstanding. ' +
        'Fails with NOT_FOUND if the id does not exist or belongs to a different wallet.',
      inputSchema: { invoiceId },
    },
    async ({ invoiceId: id }) => client.getInvoice(id)
  );

  tool(
    'get_balance',
    {
      title: 'Get balance and allowance',
      description:
        'Report the burner wallet balances and, importantly, the remaining spending ' +
        'allowance. Check this before attempting a payment: a spend above the remaining ' +
        'allowance will be refused server-side, not partially applied.',
      inputSchema: {},
    },
    async () => {
      const [me, bal] = await Promise.all([client.me(), client.balance()]);

      // Cache the caps so a later refusal can explain itself in real numbers.
      ctx.lastCaps = me.cappedAt;
      ctx.lastUsage = me.usage;

      return {
        burnerAddress: bal.burnerAddress,
        tUSD8: bal.tUSD8,
        tQDAY: bal.tQDAY,
        canIssueInvoices: bal.canSendTransactions,
        allowance: {
          perInvoice: me.cappedAt.perInvoice,
          daily: me.cappedAt.daily,
          usedToday: me.usage.usedToday,
          remainingToday: me.usage.remainingToday,
          resetsAt: me.usage.resetAt,
        },
      };
    }
  );

  tool(
    'get_summary',
    {
      title: 'Get activity summary',
      description:
        'Summarise invoice activity: counts by status, amounts billed and collected, ' +
        'settlement rate, and the most recent actions this key has taken — including ' +
        'anything that was refused.',
      inputSchema: {
        recentLimit: z.coerce.number().int().min(1).max(50).optional().describe('How many recent actions to include. Default 10.'),
      },
    },
    async ({ recentLimit }) => {
      const { invoices } = await client.listInvoices({ limit: 100 });
      const { actions } = await client.actions(recentLimit ?? 10);

      const byStatus = { PENDING: 0, PAID: 0, CANCELLED: 0, EXPIRED: 0 };
      let billed = 0;
      let collected = 0;
      for (const i of invoices) {
        byStatus[i.status] = (byStatus[i.status] ?? 0) + 1;
        billed += Number(i.totalAmount);
        collected += Number(i.paidAmount);
      }

      return {
        totalInvoices: invoices.length,
        byStatus,
        totalBilled: billed.toFixed(2),
        totalCollected: collected.toFixed(2),
        outstanding: (billed - collected).toFixed(2),
        settlementRate: invoices.length
          ? Math.round((byStatus.PAID / invoices.length) * 100)
          : 0,
        recentActions: actions,
      };
    }
  );

  // ───────────────────────────────────────────────────────────────────────────
  // Writes — all capped, all autonomous
  // ───────────────────────────────────────────────────────────────────────────

  tool(
    'create_invoice',
    {
      title: 'Create invoice',
      description:
        'Issue a single-line invoice in tUSD8. The burner wallet signs and pays the gas, ' +
        'so this costs tQDAY as well as consuming allowance. ' +
        'Charges the per-invoice and daily caps: if the amount exceeds either, the ' +
        'invoice is NOT created and nothing is spent. The returned payUrl is what to ' +
        'send the recipient.',
      inputSchema: {
        recipient: address.describe('Wallet address that will be billed.'),
        amount,
        title: z.string().min(1).max(200).describe('Short description, e.g. "Consulting — November".'),
        memo: z.string().max(500).optional().describe('Optional note shown to the recipient.'),
        dueAt: z.coerce
          .number()
          .int()
          .min(0)
          .optional()
          .describe('Unix seconds deadline. 0 or omitted means no deadline.'),
      },
    },
    async ({ recipient, amount: amt, title, memo, dueAt }) => {
      const created = await client.createInvoice({
        recipient,
        amount: amt,
        title,
        memo: memo ?? '',
        dueAt: dueAt ?? 0,
      });
      return {
        created: true,
        invoiceId: created.invoiceId,
        amount: created.amount,
        payUrl: created.payUrl,
        txHash: created.txHash,
        allowanceRemainingToday: created.usage?.remainingTodayUsd,
      };
    }
  );

  tool(
    'create_itemized_invoice',
    {
      title: 'Create itemized invoice',
      description:
        'Issue an invoice with several line items. The recipient can settle lines ' +
        'individually or all at once. The spending caps apply to the TOTAL, not to ' +
        'each line — a 50-line invoice costing 500 in total needs 500 of allowance. ' +
        'If the total exceeds a cap, nothing is created.',
      inputSchema: {
        recipient: address.describe('Wallet address that will be billed.'),
        title: z.string().min(1).max(200),
        items: lineItems.describe('1 to 50 line items.'),
        memo: z.string().max(500).optional(),
        dueAt: z.coerce.number().int().min(0).optional().describe('Unix seconds deadline. 0 or omitted means none.'),
      },
    },
    async ({ recipient, title, items, memo, dueAt }) => {
      const created = await client.createItemized({
        recipient,
        title,
        items,
        memo: memo ?? '',
        dueAt: dueAt ?? 0,
      });
      return {
        created: true,
        invoiceId: created.invoiceId,
        amount: created.amount,
        itemCount: created.itemCount,
        payUrl: created.payUrl,
        txHash: created.txHash,
        allowanceRemainingToday: created.usage?.remainingTodayUsd,
      };
    }
  );

  tool(
    'quote_payment',
    {
      title: 'Quote payment',
      description:
        'Read-only. Report what paying a set of line items would cost right now, and ' +
        'whether it fits within the remaining allowance. Use this to decide before ' +
        'calling pay_invoice — it spends nothing and moves no funds.',
      inputSchema: {
        invoiceId,
        itemIndexes: z
          .array(z.coerce.number().int().min(0).max(49))
          .optional()
          .describe('Line numbers to pay, starting at 0. Omit to pay everything outstanding.'),
      },
    },
    async ({ invoiceId: id, itemIndexes }) => {
      const inv = await client.getInvoice(id);
      const chosen = itemIndexes ?? inv.items.filter((i) => !i.paid).map((i) => i.index);

      const lines = inv.items.filter((i) => chosen.includes(i.index));
      const total = lines.reduce((a, i) => a + Number(i.amount), 0);

      const me = await client.me();
      ctx.lastCaps = me.cappedAt;
      ctx.lastUsage = me.usage;

      return {
        invoiceId: id,
        itemIndexes: chosen,
        lines: lines.map((i) => ({ index: i.index, description: i.description, amount: i.amount })),
        total: total.toFixed(2),
        alreadyPaid: lines.filter((i) => i.paid).map((i) => i.index),
        allowance: {
          perInvoice: me.cappedAt.perInvoice,
          remainingToday: me.usage.remainingToday,
        },
        fitsPerInvoiceCap: total <= me.cappedAt.perInvoice,
        fitsDailyAllowance: total <= me.usage.remainingToday,
        payable: inv.status === 'PENDING',
        invoiceStatus: inv.status,
      };
    }
  );

  tool(
    'pay_invoice',
    {
      title: 'Pay invoice',
      description:
        'Settle an invoice this burner was billed for. Payment is gasless: the burner ' +
        'signs an authorization and a relayer submits it, so no tQDAY is spent. ' +
        'Requires tUSD8 balance and allowance. If the spend exceeds a cap, the payment ' +
        'is refused outright — it is never partially applied. ' +
        'Pass itemIndexes to pay specific lines of an itemized invoice, or omit to pay ' +
        'everything outstanding.',
      inputSchema: {
        invoiceId,
        itemIndexes: z
          .array(z.coerce.number().int().min(0).max(49))
          .optional()
          .describe('Line numbers to pay, starting at 0. Omit for all outstanding lines.'),
      },
    },
    async ({ invoiceId: id, itemIndexes }) => {
      const paid = await client.payInvoice(id, itemIndexes);
      return {
        paid: true,
        invoiceId: paid.invoiceId,
        amount: paid.amount,
        rail: paid.rail,
        itemIndexes: paid.itemIndexes,
        txHash: paid.txHash,
        allowanceRemainingToday: paid.usage?.remainingTodayUsd,
      };
    }
  );

  tool(
    'cancel_invoice',
    {
      title: 'Cancel invoice',
      description:
        'Cancel an unpaid invoice this burner issued. Only the issuing wallet may do ' +
        'this. Spends no allowance and no funds — but note the burner still paid gas ' +
        'to create it.',
      inputSchema: { invoiceId },
    },
    async ({ invoiceId: id }) => {
      const r = await client.cancelInvoice(id);
      return { cancelled: true, invoiceId: r.invoiceId, txHash: r.txHash };
    }
  );
}
