import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// base: './' 让 dist/ 放在任何子路径下都能用（GitHub Pages 的 /<repo>/）。
// 两个页面：index.html（图解工程包）和 yarn.html（手染线预览，Studio 里切到该标签时才用 iframe 加载）。
export default defineConfig({
  base: './',
  build: {
    target: 'es2022', outDir: 'dist', chunkSizeWarningLimit: 2000,
    rollupOptions: { input: { main: resolve(import.meta.dirname, 'index.html'), yarn: resolve(import.meta.dirname, 'yarn.html') } },
  },
  worker: { format: 'es' },
});
