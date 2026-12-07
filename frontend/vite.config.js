import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const API_TARGET = process.env.VITE_API_PROXY || 'http://127.0.0.1:3001';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Pre-bundle these up front rather than as they turn up.
  //
  // Vite's optimizer otherwise discovers part of the graph late and re-runs,
  // renaming chunks underneath the browser. The request then lands on a file
  // that no longer exists and the whole module fails to load:
  //
  //   "The file does not exist at …/optimizeDeps/index.es-<hash>.js …
  //    Try adding it to optimizeDeps.exclude"
  //
  // That message means the *cache* is stale, not that the package is
  // incompatible — it usually follows a Vite upgrade, which rewrites the chunk
  // naming scheme while the old graph is still in the browser. If it happens
  // anyway, remove node_modules/.vite and restart.
  optimizeDeps: {
    include: [
      'qrcode',
      'jsqr',
      'wagmi',
      'viem',
      '@rainbow-me/rainbowkit',
      '@tanstack/react-query',
      'jspdf',
      'jspdf-autotable',
    ],
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    // Hosted previews serve this through a proxy host, which Vite otherwise
    // rejects as a DNS-rebinding guard.
    allowedHosts: true,
    // The browser may be on a different machine from the backend, so it must
    // never be told to call localhost. Everything goes to /api on this origin
    // and is forwarded from here.
    proxy: {
      '/api': { target: API_TARGET, changeOrigin: true },
    },
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
    allowedHosts: true,
    proxy: {
      '/api': { target: API_TARGET, changeOrigin: true },
    },
  },
});
