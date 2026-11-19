import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// In development the Go server runs on 127.0.0.1:8080; Vite proxies API and
// realtime calls so the page and API share one origin, as in production.
const api = process.env.SCP_API ?? 'http://127.0.0.1:8080';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    // The SCP Notify starter code bundles the admin examples in ../tools/notify.
    fs: { allow: ['.', '../tools/notify'] },
    proxy: {
      '/api': { target: api, changeOrigin: false },
      '/ws': { target: api, ws: true },
    },
  },
  build: { outDir: 'dist', sourcemap: false, chunkSizeWarningLimit: 1500 },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
