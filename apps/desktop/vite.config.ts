import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// 미리보기 빌드는 파일 하나로 열려야 한다. 조각으로 쪼개지면 file:// 에서 CORS 로 막힌다.
const singleFile = Boolean(process.env.VITE_CHIYU_PREVIEW);

export default defineConfig({
  root: 'src/renderer',
  base: './',
  plugins: [react()],
  server: { port: 43110, proxy: { '/v1': 'http://127.0.0.1:43100', '/health': 'http://127.0.0.1:43100' } },
  build: {
    outDir: '../../dist-renderer',
    emptyOutDir: true,
    ...(singleFile ? { rolldownOptions: { output: { codeSplitting: false, inlineDynamicImports: true } } } : {})
  }
});
