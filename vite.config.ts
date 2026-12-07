import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The view lives in `app/`, the built output in `dist/`, and the Node shell in
// `api/`. In dev, Vite serves the app and proxies `/api` to the Node server so
// the browser sees a single origin and no CORS handling is needed.
export default defineConfig({
  root: 'app',
  plugins: [react()],
  build: {
    outDir: '../dist',
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:34001',
    },
  },
});
