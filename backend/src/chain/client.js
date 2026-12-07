import { createPublicClient, createWalletClient, defineChain, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { config } from '../config.js';
import { createLogger } from '../lib/logger.js';

const log = createLogger('chain');

export const aevum = defineChain({
  id: config.CHAIN_ID,
  name: 'QDay Aevum Testnet',
  nativeCurrency: { name: 'tQDAY', symbol: 'tQDAY', decimals: 18 },
  rpcUrls: { default: { http: [config.AEVUM_RPC_URL] } },
  blockExplorers: { default: { name: 'Aevum Explorer', url: config.contracts.explorer } },
  testnet: true,
});

export const publicClient = createPublicClient({
  chain: aevum,
  transport: http(config.AEVUM_RPC_URL, {
    // viem's own retry handles transport blips; withRetry below covers the
    // slower application-level failures (rate limits, brief node restarts).
    retryCount: 2,
    retryDelay: 400,
    timeout: 20_000,
  }),
});

export const relayerAccount =
  config.RELAYER_ENABLED && config.RELAYER_KEY
    ? privateKeyToAccount(
        config.RELAYER_KEY.startsWith('0x') ? config.RELAYER_KEY : `0x${config.RELAYER_KEY}`
      )
    : null;

export const walletClient = relayerAccount
  ? createWalletClient({ account: relayerAccount, chain: aevum, transport: http(config.AEVUM_RPC_URL) })
  : null;

// ─────────────────────────────────────────────────────────────────────────────
// Resilience
//
// Aevum has one public RPC. There is no second provider to fail over to, so
// instead of the multi-provider rotation that made sense on Sepolia we lean on
// bounded retries with backoff and a short circuit-breaker, and we let the
// indexer cursor hold position rather than skipping blocks.
// ─────────────────────────────────────────────────────────────────────────────

const BREAKER = { failures: 0, openUntil: 0, threshold: 5, cooldownMs: 30_000 };

export function rpcHealth() {
  return {
    failures: BREAKER.failures,
    open: Date.now() < BREAKER.openUntil,
    openUntil: BREAKER.openUntil || null,
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A contract revert is deterministic — retrying it just burns four round-trips
 * and 3.5s of backoff before failing with the same error. Only transport-level
 * trouble is worth a second attempt.
 */
function isDeterministic(err) {
  const name = err?.name ?? '';
  if (name === 'ContractFunctionRevertedError') return true;
  if (typeof err?.walk === 'function') {
    const inner = err.walk((e) => e?.name === 'ContractFunctionRevertedError');
    if (inner) return true;
  }
  const msg = (err?.shortMessage || err?.message || '').toLowerCase();
  return (
    msg.includes('execution reverted') ||
    msg.includes('invalid opcode') ||
    msg.includes('insufficient funds for gas')
  );
}

export async function withRetry(label, fn, { attempts = 4, baseMs = 500 } = {}) {
  if (Date.now() < BREAKER.openUntil) {
    throw new Error(`RPC circuit open for another ${BREAKER.openUntil - Date.now()}ms`);
  }

  let lastError;
  for (let i = 0; i < attempts; i++) {
    try {
      const result = await fn();
      BREAKER.failures = 0;
      return result;
    } catch (err) {
      lastError = err;

      // Reverts are the contract answering, not the network failing — surface
      // them immediately and leave the breaker alone.
      if (isDeterministic(err)) throw err;

      const wait = baseMs * 2 ** i;
      log.warn(`${label} failed (attempt ${i + 1}/${attempts}), retrying in ${wait}ms: ${err.shortMessage || err.message}`);
      if (i < attempts - 1) await sleep(wait);
    }
  }

  BREAKER.failures += 1;
  if (BREAKER.failures >= BREAKER.threshold) {
    BREAKER.openUntil = Date.now() + BREAKER.cooldownMs;
    BREAKER.failures = 0;
    log.error(`RPC circuit opened for ${BREAKER.cooldownMs}ms after repeated failures`);
  }
  throw lastError;
}

/**
 * eth_getLogs across an arbitrary span, split to respect Aevum's hard
 * 1000-block cap. Yields one chunk at a time so the caller can persist a
 * cursor after each — a failure mid-span never loses completed work.
 */
export async function* getLogsChunked({ address, events, fromBlock, toBlock }) {
  let from = BigInt(fromBlock);
  const end = BigInt(toBlock);

  while (from <= end) {
    const to = from + config.LOG_CHUNK - 1n > end ? end : from + config.LOG_CHUNK - 1n;

    const logs = await withRetry(`getLogs ${from}-${to}`, () =>
      publicClient.getLogs({ address, events, fromBlock: from, toBlock: to })
    );

    yield { fromBlock: from, toBlock: to, logs };
    from = to + 1n;
  }
}

/** Block timestamps, fetched once per block and cached for the process. */
const tsCache = new Map();

export async function getBlockTimestamp(blockNumber) {
  const key = blockNumber.toString();
  if (tsCache.has(key)) return tsCache.get(key);

  const block = await withRetry(`getBlock ${key}`, () =>
    publicClient.getBlock({ blockNumber: BigInt(blockNumber), includeTransactions: false })
  );

  tsCache.set(key, block.timestamp);
  // Unbounded growth would matter on a long backfill; 5k blocks is plenty of
  // locality for the forward-poll case.
  if (tsCache.size > 5000) {
    for (const k of [...tsCache.keys()].slice(0, 2500)) tsCache.delete(k);
  }
  return block.timestamp;
}
