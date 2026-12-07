import { Router } from 'express';
import { z } from 'zod';
import { asyncRoute, badRequest } from '../lib/errors.js';
import { formatAmount } from '../lib/money.js';
import { quoteItems, relayAuthorization, relayPermit } from '../relayer/index.js';

export const relayRouter = Router();

const id32 = z.string().regex(/^0x[a-fA-F0-9]{64}$/, 'expected a 0x bytes32');
const hex32 = id32;
const uintish = z.union([z.string(), z.number()]).transform((v) => BigInt(v));

const indexes = z
  .array(z.coerce.number().int().min(0).max(49))
  .min(1, 'at least one item index')
  .max(50);

/**
 * GET /api/relay/quote?invoiceId=0x..&items=0,1
 *
 * The amount to sign, read from the chain. Clients should always quote here
 * rather than computing locally — the contract is the authority, and
 * relay submission re-checks against this same call.
 */
relayRouter.get(
  '/quote',
  asyncRoute(async (req, res) => {
    const invoiceId = id32.parse(req.query.invoiceId);
    const items = String(req.query.items ?? '0')
      .split(',')
      .filter(Boolean)
      .map((s) => Number(s.trim()));
    const parsedItems = indexes.parse(items);

    const value = await quoteItems(invoiceId, parsedItems);
    res.json({
      invoiceId,
      items: parsedItems,
      value: value.toString(),
      valueFormatted: formatAmount(value),
    });
  })
);

const authSchema = z.object({
  invoiceId: id32,
  itemIndexes: indexes,
  value: uintish,
  validAfter: uintish,
  validBefore: uintish,
  nonce: hex32,
  v: z.coerce.number().int(),
  r: hex32,
  s: hex32,
});

/**
 * POST /api/relay/authorization
 *
 * Gasless settlement. The payer signs an EIP-3009 ReceiveWithAuthorization in
 * the browser; this endpoint submits it and absorbs the tQDAY.
 */
relayRouter.post(
  '/authorization',
  asyncRoute(async (req, res) => {
    const parsed = authSchema.safeParse(req.body);
    if (!parsed.success) {
      throw badRequest(
        parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
      );
    }

    const now = BigInt(Math.floor(Date.now() / 1000));
    if (parsed.data.validBefore <= now) {
      throw badRequest('Authorization has already expired', 'AUTH_EXPIRED');
    }

    const result = await relayAuthorization(parsed.data);
    res.json({ ok: true, rail: 'AUTHORIZATION', ...result });
  })
);

const permitSchema = z.object({
  invoiceId: id32,
  itemIndexes: indexes,
  value: uintish,
  deadline: uintish,
  v: z.coerce.number().int(),
  r: hex32,
  s: hex32,
});

/** POST /api/relay/permit — EIP-2612, also submitted on the payer's behalf. */
relayRouter.post(
  '/permit',
  asyncRoute(async (req, res) => {
    const parsed = permitSchema.safeParse(req.body);
    if (!parsed.success) {
      throw badRequest(
        parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
      );
    }

    const now = BigInt(Math.floor(Date.now() / 1000));
    if (parsed.data.deadline <= now) {
      throw badRequest('Permit deadline has already passed', 'PERMIT_EXPIRED');
    }

    const result = await relayPermit(parsed.data);
    res.json({ ok: true, rail: 'PERMIT', ...result });
  })
);
