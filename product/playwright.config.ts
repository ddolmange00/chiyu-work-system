import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 30_000,
  use: { baseURL: 'http://127.0.0.1:43110', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: [
    { command: 'pnpm --filter @chiyu/api dev', port: 43100, reuseExistingServer: true },
    { command: 'pnpm --filter @chiyu/desktop dev:web --host 127.0.0.1', port: 43110, reuseExistingServer: true }
  ]
});

