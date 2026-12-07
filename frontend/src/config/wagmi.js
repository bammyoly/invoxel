import { getDefaultConfig } from '@rainbow-me/rainbowkit';
import { createConfig, http } from 'wagmi';
import { injected } from 'wagmi/connectors';
import { aevum } from './chain';

const projectId = import.meta.env.VITE_WALLETCONNECT_PROJECT_ID?.trim();

/**
 * RainbowKit's getDefaultConfig requires a WalletConnect project id. Rather
 * than hard-failing without one — which would block anyone cloning the repo —
 * we fall back to an injected-only config. MetaMask and Rabby still work; only
 * the WalletConnect QR flow is unavailable.
 *
 * Get a free id at https://cloud.reown.com and set VITE_WALLETCONNECT_PROJECT_ID.
 */
export const hasWalletConnect = Boolean(projectId);

export const wagmiConfig = hasWalletConnect
  ? getDefaultConfig({
      appName: 'INVOXEL',
      projectId,
      chains: [aevum],
      transports: { [aevum.id]: http(aevum.rpcUrls.default.http[0]) },
      ssr: false,
    })
  : createConfig({
      chains: [aevum],
      connectors: [injected()],
      transports: { [aevum.id]: http(aevum.rpcUrls.default.http[0]) },
    });

if (!hasWalletConnect && import.meta.env.DEV) {
  console.warn(
    '[INVOXEL] VITE_WALLETCONNECT_PROJECT_ID is not set — running with ' +
      'injected wallets only (MetaMask / Rabby). WalletConnect is disabled.'
  );
}
