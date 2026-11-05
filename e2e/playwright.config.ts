import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT ?? 4321);

/**
 * End-to-end tests run against the PRODUCTION build (`npm run build` first): the same Node
 * process that would run on Render/Fly, serving the built React app and the WebSocket.
 */
export default defineConfig({
  testDir: './tests',
  timeout: 30_000,
  fullyParallel: true,
  retries: 0,
  reporter: [['list']],
  outputDir: './test-results',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'node ../server/dist/index.js',
    url: `http://127.0.0.1:${PORT}/api/health`,
    env: { PORT: String(PORT), HOST: '127.0.0.1', LOG_LEVEL: 'warn', RUN_TIMEOUT_MS: '3000' },
    reuseExistingServer: false,
    timeout: 20_000,
  },
});
