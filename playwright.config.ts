import { defineConfig, devices } from '@playwright/test';
import { existsSync } from 'node:fs';
if (existsSync('.env')) process.loadEnvFile('.env');
// Keep test server & browser runs isolated from local/production Google OAuth credentials
// (preserve only when explicitly targeting a local 127.0.0.1 OIDC mock server).
const isLocalMockOidc = (process.env.GOOGLE_AUTH_URL ?? '').startsWith('http://127.0.0.1:');
if (!isLocalMockOidc) {
  for (const key of [
    'GOOGLE_CLIENT_ID',
    'GOOGLE_CLIENT_SECRET',
    'GOOGLE_REDIRECT_URI',
    'GOOGLE_STATE_SECRET',
    'GOOGLE_TOKEN_ENCRYPTION_KEY',
  ]) {
    process.env[key] = '';
  }
}
const browserChannel = process.env.EXAM_BROWSER_CHANNEL;
if (browserChannel && browserChannel !== 'chrome')
  throw new Error('EXAM_BROWSER_CHANNEL must be chrome or unset.');
export default defineConfig({
  testDir: './tests',
  testMatch: ['e2e/**/*.spec.ts', 'visual/**/*.spec.ts'],
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: 'http://localhost:3000',
    ...(browserChannel ? { channel: browserChannel } : {}),
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'setup',
      testMatch: '**/auth.setup.ts',
      use: { trace: 'off', screenshot: 'off' },
    },
    {
      name: 'desktop',
      dependencies: ['setup'],
      testIgnore: '**/mobile.spec.ts',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1400, height: 754 },
        storageState: 'test-results/.auth/student.json',
      },
    },
    {
      name: 'mobile',
      dependencies: ['setup'],
      testMatch: '**/e2e/mobile.spec.ts',
      use: {
        ...devices['iPhone 13'],
        defaultBrowserType: 'chromium',
        storageState: 'test-results/.auth/student.json',
      },
    },
  ],
  webServer: [
    {
      command: 'node scripts/dev.mjs api',
      url: 'http://127.0.0.1:4000/api/v1/ready',
      reuseExistingServer: !process.env.CI,
      timeout: 60000,
    },
    {
      command: 'node scripts/dev.mjs web',
      url: 'http://localhost:3000',
      reuseExistingServer: !process.env.CI,
      timeout: 120000,
    },
  ],
});
