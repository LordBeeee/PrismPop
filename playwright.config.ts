import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e', fullyParallel: false, workers: 1, retries: 0,
  timeout: 60000,
  reporter: 'list',
  use: { baseURL: 'http://localhost:8791', browserName: 'chromium', actionTimeout: 10000,
    trace: 'off', screenshot: 'only-on-failure' },
  webServer: {
    command: 'node scripts/e2e-server.mjs', url: 'http://localhost:8791/auth/status',
    timeout: 120000, reuseExistingServer: false,
  },
});
