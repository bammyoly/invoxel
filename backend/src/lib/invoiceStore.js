import { prisma } from '../db/client.js';

/**
 * Shared invoice persistence.
 *
 * Used by both the indexer (reading chain events) and the agent API (writing
 * the row at the moment it creates an invoice). Having one construction path
 * matters: if each built its own row they would drift, and because the indexer
 * skips rows that already exist, the first writer's version would silently win.
 *
 * The API writing the row is what gives an agent read-your-own-writes. Without
 * it, "create an invoice, then read it back" fails for as long as the indexer
 * takes to poll — which looks exactly like the create having failed.
 *
 * Idempotent throughout: replaying an event or retrying a create converges
 * rather than duplicating.
 */

/**
 * @param {object} row
 * @param {string} row.id              0x bytes32, lowercased
 * @param {string} row.creator
 * @param {string} row.recipient
 * @param {'SINGLE'|'MULTI'} row.kind
 * @param {string} row.title
 * @param {string} row.memo
 * @param {Array<{itemIndex:number, description:string, amount:string}>} row.items
 * @param {bigint|string} row.totalAmount
 * @param {bigint|string} [row.dueAt]   0 means no deadline
 * @param {bigint|string} row.createdAt     block timestamp
 * @param {bigint|string} row.createdAtBlock
 * @param {string} row.createdTxHash
 */
export async function upsertInvoice(row) {
  const id = row.id.toLowerCase();
  const items = row.items ?? [];
  const totalAmount = BigInt(row.totalAmount);

  // Already known — nothing to do. This is what makes the indexer and the API
  // safe to both write.
  const existing = await prisma.invoice.findUnique({
    where: { id },
    include: { items: true },
  });
  if (existing) return existing;

  return prisma.invoice.create({
    data: {
      id,
      creator: row.creator.toLowerCase(),
      recipient: row.recipient.toLowerCase(),
      kind: row.kind,
      status: 'PENDING',
      title: row.title,
      memo: row.memo ?? '',
      itemCount: items.length,
      paidItems: 0,
      totalAmount: totalAmount.toString(),
      paidAmount: '0',
      dueAt: BigInt(row.dueAt ?? 0) > 0n ? BigInt(row.dueAt) : null,
      createdAt: BigInt(row.createdAt),
      createdAtBlock: BigInt(row.createdAtBlock),
      createdTxHash: row.createdTxHash,
      items: {
        create: items.map((it) => ({
          itemIndex: it.itemIndex,
          description: it.description,
          amount: BigInt(it.amount).toString(),
        })),
      },
    },
    include: { items: { orderBy: { itemIndex: 'asc' } } },
  });
}

/**
 * Record a settlement the caller performed itself.
 *
 * The indexer will see the same events shortly after and find the work already
 * done — every handler there is idempotent for exactly this reason. Doing it
 * here means a caller can pay an invoice and read it back as PAID immediately,
 * instead of watching it stay PENDING for a poll cycle.
 */
export async function applyPayment({ id, itemIndexes, payer, amount, rail, txHash, paidAt }) {
  const invoiceId = id.toLowerCase();

  return prisma.$transaction(async (tx) => {
    for (const index of itemIndexes) {
      await tx.invoiceItem.updateMany({
        where: { invoiceId, itemIndex: index, paid: false },
        data: {
          paid: true,
          paidBy: payer.toLowerCase(),
          paidAt: BigInt(paidAt),
          paidTxHash: txHash,
          rail,
        },
      });
    }

    const inv = await tx.invoice.findUnique({ where: { id: invoiceId } });
    if (!inv) return null;

    const paidItems = await tx.invoiceItem.count({
      where: { invoiceId, paid: true },
    });

    // `amount` is stored as a string of raw 6-decimal units, because that is
    // what survives a JSON round-trip without losing precision past 2^53. The
    // cost is that Prisma cannot aggregate it — _sum is for numeric columns —
    // so the total is computed here instead of being asked of the database.
    const settledItems = await tx.invoiceItem.findMany({
      where: { invoiceId, paid: true },
      select: { amount: true },
    });
    const totalPaid = settledItems.reduce((acc, it) => acc + BigInt(it.amount), 0n);
    const complete = paidItems >= inv.itemCount;

    return tx.invoice.update({
      where: { id: invoiceId },
      data: {
        paidItems,
        paidAmount: totalPaid.toString(),
        ...(complete ? { status: 'PAID', paidAt: BigInt(paidAt), paidTxHash: txHash } : {}),
      },
      include: { items: { orderBy: { itemIndex: 'asc' } } },
    });
  });
}
