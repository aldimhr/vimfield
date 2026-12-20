import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root,
  plugins: [react()],
  // draft-js (legacy) expects a CommonJS-style `global`.
  define: { global: 'globalThis' },
  server: {
    port: 4173,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: fileURLToPath(new URL('./index.html', import.meta.url)),
        iframe: fileURLToPath(new URL('./iframe.html', import.meta.url)),
        frameworkFrame: fileURLToPath(new URL('./framework-frame.html', import.meta.url)),
      },
    },
  },
});
