import { defineConfig } from 'vite';

// base: './' 让 dist/ 放在任何子路径下都能用（GitHub Pages 的 /<repo>/）。
export default defineConfig({
  base: './',
  build: { target: 'es2022', outDir: 'dist', chunkSizeWarningLimit: 2000 },
  worker: { format: 'es' },
});
