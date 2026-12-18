import { defineConfig } from 'vitest/config';
import { existsSync } from 'node:fs';
if (existsSync('.env')) process.loadEnvFile('.env');
// Prevent local/production Google OAuth credentials from leaking into test runs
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
export default defineConfig({
  test: {
    include: ['tests/integration/**/*.test.ts'],
    fileParallelism: false,
    hookTimeout: 30000,
    testTimeout: 15000,
  },
});
