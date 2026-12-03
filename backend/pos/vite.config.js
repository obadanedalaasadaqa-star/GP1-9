// POS web app (Phase 16). Built into ../public/pos and served by Express at /pos.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: '/pos/',
  // Vite's own JSX transform (no @vitejs/plugin-react, see the phase report).
  oxc: { jsx: { runtime: 'automatic' } },
  build: { outDir: '../public/pos', emptyOutDir: true },
  server: { proxy: { '/api': 'http://localhost:3001' } },
});
