import { defineConfig, devices } from '@playwright/test';

const browserChannel = process.env.EXAM_BROWSER_CHANNEL;
if (browserChannel && browserChannel !== 'chrome') {
  throw new Error('EXAM_BROWSER_CHANNEL must be chrome or unset.');
}

/**
 * Isolated Playwright configuration for `tests/e2e/anti-share-*.spec.ts`.
 * Those specs launch their own isolated local API + built Web + RS256 OIDC mock
 * against the confirmed `_test` PostgreSQL and test Redis instances.
 */
export default defineConfig({
  testDir: '../e2e',
  testMatch: ['anti-share-*.spec.ts'],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 180_000,
  reporter: [['list']],
  use: {
    ...(browserChannel ? { channel: browserChannel } : {}),
    viewport: { width: 1400, height: 820 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'anti-share-desktop',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1400, height: 820 },
      },
    },
  ],
});
