import { defineChain } from 'viem';
import { CHAIN_ID, RPC_URL, EXPLORER_URL } from '../contracts';

/**
 * QDay Aevum Testnet.
 *
 * Verified against the live chain on 2026-11-30:
 *   chainId        44005 (0xabe5)
 *   gas token      tQDAY, 18 decimals
 *   baseFeePerGas  present (~7 wei) — the chain is post-London and live
 *                  traffic is type-2, so we do NOT force legacy transactions
 *                  here. Wallets send EIP-1559 and the chain accepts it.
 *   eth_getLogs    hard capped at 1000 blocks — see lib/logs.js
 */
export const aevum = defineChain({
  id: CHAIN_ID,
  name: 'QDay Aevum Testnet',
  network: 'aevum-testnet',
  nativeCurrency: { name: 'tQDAY', symbol: 'tQDAY', decimals: 18 },
  rpcUrls: {
    default: { http: [RPC_URL] },
    public: { http: [RPC_URL] },
  },
  blockExplorers: {
    default: { name: 'Aevum Explorer', url: EXPLORER_URL },
  },
  testnet: true,
});

/** The RPC rejects any eth_getLogs span wider than this. */
export const MAX_LOG_RANGE = 1000n;
