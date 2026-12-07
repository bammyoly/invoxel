import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { WagmiProvider } from 'wagmi';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RainbowKitProvider, darkTheme, lightTheme } from '@rainbow-me/rainbowkit';

import '@rainbow-me/rainbowkit/styles.css';
import './index.css';

import { ThemeProvider, useTheme } from './lib/theme';
import { wagmiConfig } from './config/wagmi';
import { aevum } from './config/chain';
import App from './App';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Aevum has one public RPC — do not hammer it.
      staleTime: 10_000,
      retry: 2,
      refetchOnWindowFocus: false,
    },
  },
});

/**
 * The wallet modal is themed separately from the app, so it has to be told
 * which way we are going. Without this it stays dark over a cream page and
 * looks like it belongs to a different product.
 */
function ThemedShell() {
  const { theme } = useTheme();

  const palette =
    theme === 'dark'
      ? darkTheme({
          accentColor: '#f2703c',
          accentColorForeground: '#1a0f08',
          borderRadius: 'large',
          fontStack: 'system',
        })
      : lightTheme({
          accentColor: '#d1541b',
          accentColorForeground: '#fff7f0',
          borderRadius: 'large',
          fontStack: 'system',
        });

  return (
    <RainbowKitProvider initialChain={aevum} theme={palette}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </RainbowKitProvider>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <ThemedShell />
        </ThemeProvider>
      </QueryClientProvider>
    </WagmiProvider>
  </React.StrictMode>
);
