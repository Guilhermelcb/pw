import { defineConfig } from '@playwright/test';

/** Two-browser shared campaign demonstration against the local demonstration server (in-memory database, fictional sessions). */
export const demoTokens = ['demo-token-a-000000000000000000000000000000', 'demo-token-b-000000000000000000000000000000'];
export default defineConfig({
  testDir: 'tests/shared',
  timeout: 120_000,
  use: { baseURL: 'http://127.0.0.1:5331', viewport: { width: 1400, height: 900 } },
  webServer: [
    { command: 'pnpm dev --port 5331 --strictPort', url: 'http://127.0.0.1:5331', reuseExistingServer: !process.env.CI },
    { command: 'pnpm --dir apps/server demo', url: 'http://127.0.0.1:8797/health', reuseExistingServer: false,
      env: { ATLAS_DEMO_TOKEN_A: demoTokens[0], ATLAS_DEMO_TOKEN_B: demoTokens[1], ATLAS_DEMO_FRONTEND: 'http://127.0.0.1:5331', ATLAS_DEMO_PORT: '8797' } },
  ],
});
