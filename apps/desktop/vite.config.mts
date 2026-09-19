import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: 'src/renderer',
  base: './',
  plugins: [react()],
  server: { port: 43110, proxy: { '/v1': 'http://127.0.0.1:43100', '/health': 'http://127.0.0.1:43100' } },
  build: { outDir: '../../dist-renderer', emptyOutDir: true }
});
