import { parseAbiItem } from 'viem';
import { config } from '../config.js';
import { prisma } from '../db/client.js';
import { createLogger } from '../lib/logger.js';
import { getBlockTimestamp, getLogsChunked, publicClient, withRetry } from './client.js';
import { notifyInvoiceEvent } from '../bot/notifier.js';
import { upsertInvoice } from '../lib/invoiceStore.js';

const log = createLogger('indexer');

const CURSOR_KEY = 'InvoiceRouter';
const ROUTER = config.contracts.invoiceRouter;

const KIND = ['SINGLE', 'MULTI'];
const STATUS = ['PENDING', 'PAID', 'CANCELLED', 'EXPIRED'];
const RAIL = ['DIRECT', 'PERMIT', 'AUTHORIZATION'];

/**
 * Explicit event signatures rather than the whole ABI: viem then filters by
 * topic0 server-side, so we pull back only our events instead of every log the
 * contract ever emitted.
 */
const EVENTS = [
  parseAbiItem(
    'event SingleInvoiceCreated(bytes32 indexed invoiceId, address indexed creator, address indexed recipient, uint256 amount, uint256 dueAt, string title)'
  ),
  parseAbiItem(
    'event MultiInvoiceCreated(bytes32 indexed invoiceId, address indexed creator, address indexed recipient, uint256 itemCount, uint256 totalAmount, uint256 dueAt, string title)'
  ),
  parseAbiItem(
    'event InvoiceItemPaid(bytes32 indexed invoiceId, uint256 indexed itemIndex, address indexed payer, uint256 amount, uint8 rail, uint256 paidAt)'
  ),
  parseAbiItem(
    'event InvoicePaid(bytes32 indexed invoiceId, address indexed payer, uint256 totalPaid, uint256 paidAt)'
  ),
  parseAbiItem('event InvoiceCancelled(bytes32 indexed invoiceId, address indexed by)'),
  parseAbiItem('event InvoiceExpired(bytes32 indexed invoiceId)'),
  parseAbiItem('event InvoiceMemoUpdated(bytes32 indexed invoiceId, string newMemo)'),
];

const lc = (a) => String(a).toLowerCase();

let running = false;
let stopping = false;
let lastTick = null;

// ─────────────────────────────────────────────────────────────────────────────
// Cursor
// ─────────────────────────────────────────────────────────────────────────────

async function readCursor() {
  const row = await prisma.indexerCursor.findUnique({ where: { key: CURSOR_KEY } });
  if (row) return row.lastBlock;
  // First boot: start one block before deployment so the deploy block itself
  // is inside the first scanned range.
  const start = config.contracts.deployBlock > 0n ? config.contracts.deployBlock - 1n : 0n;
  await prisma.indexerCursor.create({
    data: { key: CURSOR_KEY, lastBlock: start },
  });
  log.info(`cursor initialised at ${start} (deploy block ${config.contracts.deployBlock})`);
  return start;
}

async function saveCursor(block) {
  await prisma.indexerCursor.upsert({
    where: { key: CURSOR_KEY },
    create: { key: CURSOR_KEY, lastBlock: block },
    update: { lastBlock: block },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Contract reads
//
// Events carry amounts (they are public on Aevum, unlike the FHE design this
// replaces), so the indexer needs almost nothing from contract calls. Two
// exceptions: `memo`, which is not emitted, and the line items of an itemized
// invoice. Both are read once at creation.
// ─────────────────────────────────────────────────────────────────────────────

async function readInvoice(invoiceId) {
  return withRetry(`getInvoice ${invoiceId.slice(0, 10)}`, () =>
    publicClient.readContract({
      address: ROUTER,
      abi: config.abi.invoiceRouter,
      functionName: 'getInvoice',
      args: [invoiceId],
    })
  );
}

async function readAllItems(invoiceId) {
  return withRetry(`getAllItems ${invoiceId.slice(0, 10)}`, () =>
    publicClient.readContract({
      address: ROUTER,
      abi: config.abi.invoiceRouter,
      functionName: 'getAllItems',
      args: [invoiceId],
    })
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Handlers — every one is idempotent, so replaying a chunk is harmless.
// ─────────────────────────────────────────────────────────────────────────────

async function onInvoiceCreated(entry, kind) {
  const { args, blockNumber, transactionHash } = entry;
  const invoiceId = lc(args.invoiceId);

  // upsertInvoice is a no-op if the agent API already wrote this row, which is
  // exactly what we want: whoever gets there first defines it, and the values
  // are identical either way.
  const existing = await prisma.invoice.findUnique({ where: { id: invoiceId } });
  if (existing) return;

  const createdAt = await getBlockTimestamp(blockNumber);

  // One read for memo (not emitted) and to confirm on-chain truth.
  let memo = '';
  try {
    const inv = await readInvoice(args.invoiceId);
    memo = inv[5] ?? '';
  } catch (e) {
    log.warn(`could not read memo for ${invoiceId}: ${e.shortMessage || e.message}`);
  }

  const isMulti = kind === 'MULTI';
  const totalAmount = isMulti ? args.totalAmount : args.amount;
  const itemCount = isMulti ? Number(args.itemCount) : 1;

  let items;
  if (isMulti) {
    const [descriptions, amounts] = await readAllItems(args.invoiceId);
    items = descriptions.map((description, i) => ({
      itemIndex: i,
      description,
      amount: amounts[i].toString(),
    }));
  } else {
    // A single invoice has exactly one item whose description is the title.
    items = [{ itemIndex: 0, description: args.title, amount: args.amount.toString() }];
  }

  await upsertInvoice({
    id: invoiceId,
    creator: lc(args.creator),
    recipient: lc(args.recipient),
    kind,
    title: args.title,
    memo,
    items: items.map((it, i) => ({ ...it, itemIndex: i })),
    totalAmount,
    dueAt: args.dueAt,
    createdAt,
    createdAtBlock: blockNumber,
    createdTxHash: transactionHash,
  });

  log.info(`+ ${kind} ${invoiceId.slice(0, 10)}… ${args.title} (${itemCount} item${itemCount === 1 ? '' : 's'})`);

  // Best-effort. A Telegram outage must never stop the indexer, and the event
  // is already persisted, so nothing is lost if this does not send.
  await notifyInvoiceEvent('invoiceCreated', {
    invoiceId,
    creator: lc(args.creator),
    recipient: lc(args.recipient),
    amount: totalAmount,
    title: args.title,
    txHash: transactionHash,
  });
}

async function onItemPaid(entry) {
  const { args, transactionHash } = entry;
  const invoiceId = lc(args.invoiceId);
  const itemIndex = Number(args.itemIndex);

  const item = await prisma.invoiceItem.findUnique({
    where: { invoiceId_itemIndex: { invoiceId, itemIndex } },
  });
  if (!item) {
    log.warn(`item ${itemIndex} of ${invoiceId.slice(0, 10)}… not indexed yet — skipping`);
    return;
  }
  if (item.paid) return; // already applied

  // Mark the item and roll the invoice totals in one transaction, so a crash
  // between the two can never leave paidAmount disagreeing with the items.
  await prisma.$transaction(async (tx) => {
    await tx.invoiceItem.update({
      where: { invoiceId_itemIndex: { invoiceId, itemIndex } },
      data: {
        paid: true,
        paidBy: lc(args.payer),
        paidAt: args.paidAt,
        paidTxHash: transactionHash,
        rail: RAIL[Number(args.rail)] ?? 'DIRECT',
      },
    });

    const inv = await tx.invoice.findUnique({ where: { id: invoiceId } });
    if (!inv) return;

    await tx.invoice.update({
      where: { id: invoiceId },
      data: {
        paidItems: inv.paidItems + 1,
        paidAmount: (BigInt(inv.paidAmount) + args.amount).toString(),
      },
    });
  });

  log.info(`$ item ${itemIndex} of ${invoiceId.slice(0, 10)}… via ${RAIL[Number(args.rail)]}`);
}

async function onInvoicePaid(entry) {
  const { args, transactionHash } = entry;
  const invoiceId = lc(args.invoiceId);
  const row = await prisma.invoice.findUnique({ where: { id: invoiceId } });

  await prisma.invoice.updateMany({
    where: { id: invoiceId },
    data: { status: 'PAID', paidAt: args.paidAt, paidTxHash: transactionHash },
  });
  log.info(`= PAID ${invoiceId.slice(0, 10)}…`);

  if (row) {
    await notifyInvoiceEvent('invoicePaid', {
      invoiceId,
      creator: row.creator,
      recipient: row.recipient,
      title: row.title,
      totalPaid: args.totalPaid,
      txHash: transactionHash,
    });
  }
}

async function onInvoiceCancelled(entry) {
  const invoiceId = lc(entry.args.invoiceId);
  const ts = await getBlockTimestamp(entry.blockNumber);
  const row = await prisma.invoice.findUnique({ where: { id: invoiceId } });
  await prisma.invoice.updateMany({
    where: { id: invoiceId },
    data: { status: 'CANCELLED', cancelledAt: ts },
  });
  log.info(`x CANCELLED ${invoiceId.slice(0, 10)}…`);

  if (row) {
    await notifyInvoiceEvent('invoiceCancelled', {
      invoiceId, creator: row.creator, recipient: row.recipient, title: row.title,
    });
  }
}

async function onInvoiceExpired(entry) {
  const invoiceId = lc(entry.args.invoiceId);
  const ts = await getBlockTimestamp(entry.blockNumber);
  const row = await prisma.invoice.findUnique({ where: { id: invoiceId } });
  await prisma.invoice.updateMany({
    where: { id: invoiceId },
    data: { status: 'EXPIRED', expiredAt: ts },
  });
  log.info(`! EXPIRED ${invoiceId.slice(0, 10)}…`);

  if (row) {
    await notifyInvoiceEvent('invoiceExpired', {
      invoiceId, creator: row.creator, recipient: row.recipient, title: row.title,
    });
  }
}

async function onMemoUpdated(entry) {
  const invoiceId = lc(entry.args.invoiceId);
  await prisma.invoice.updateMany({
    where: { id: invoiceId },
    data: { memo: entry.args.newMemo },
  });
}

async function dispatch(entry) {
  switch (entry.eventName) {
    case 'SingleInvoiceCreated': return onInvoiceCreated(entry, 'SINGLE');
    case 'MultiInvoiceCreated':  return onInvoiceCreated(entry, 'MULTI');
    case 'InvoiceItemPaid':      return onItemPaid(entry);
    case 'InvoicePaid':          return onInvoicePaid(entry);
    case 'InvoiceCancelled':     return onInvoiceCancelled(entry);
    case 'InvoiceExpired':       return onInvoiceExpired(entry);
    case 'InvoiceMemoUpdated':   return onMemoUpdated(entry);
    default:
      log.debug(`ignoring ${entry.eventName}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Tick
// ─────────────────────────────────────────────────────────────────────────────

async function tick() {
  const head = await withRetry('getBlockNumber', () => publicClient.getBlockNumber());
  let cursor = await readCursor();

  if (cursor >= head) {
    lastTick = { at: new Date().toISOString(), head: head.toString(), cursor: cursor.toString(), processed: 0 };
    return;
  }

  const from = cursor + 1n;
  const span = head - cursor;
  if (span > config.LOG_CHUNK) {
    log.info(`backfilling ${span} blocks (${from} → ${head}) in chunks of ${config.LOG_CHUNK}`);
  }

  let processed = 0;

  for await (const { toBlock, logs } of getLogsChunked({
    address: ROUTER,
    events: EVENTS,
    fromBlock: from,
    toBlock: head,
  })) {
    if (stopping) break;

    // Chain order matters: a create must land before the pay that follows it,
    // even when both sit in the same chunk.
    logs.sort((a, b) =>
      a.blockNumber === b.blockNumber
        ? Number(a.logIndex - b.logIndex)
        : Number(a.blockNumber - b.blockNumber)
    );

    for (const entry of logs) {
      try {
        await dispatch(entry);
        processed++;
      } catch (e) {
        // Advancing the cursor past an event we failed to apply would lose it
        // permanently, so stop here and let the next tick retry this chunk.
        log.error(`failed on ${entry.eventName} in ${entry.transactionHash}: ${e.message}`);
        throw e;
      }
    }

    // Only after a chunk fully applies.
    await saveCursor(toBlock);
    cursor = toBlock;
  }

  lastTick = {
    at: new Date().toISOString(),
    head: head.toString(),
    cursor: cursor.toString(),
    processed,
  };
  if (processed) log.info(`tick done — ${processed} event(s), cursor at ${cursor}`);
}

export function indexerStatus() {
  return { running, lastTick };
}

export async function startIndexer() {
  if (!config.INDEXER_ENABLED) {
    log.warn('indexer disabled (INDEXER_ENABLED=false)');
    return;
  }
  if (running) return;
  running = true;
  stopping = false;

  log.info(`starting — router ${ROUTER}, poll ${config.INDEXER_POLL_MS}ms, chunk ${config.LOG_CHUNK}`);

  (async function loop() {
    while (!stopping) {
      try {
        await tick();
      } catch (e) {
        // Cursor holds position; the same range is retried next tick.
        log.error(`tick failed, holding cursor: ${e.shortMessage || e.message}`);
      }
      await new Promise((r) => setTimeout(r, config.INDEXER_POLL_MS));
    }
    running = false;
    log.info('stopped');
  })();
}

export function stopIndexer() {
  stopping = true;
}
