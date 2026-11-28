import { test as setup } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { login } from './e2e/helpers';

setup('sign in through the student form once per browser run', async ({ page }) => {
  if (
    !process.env.DATABASE_URL ||
    !new URL(process.env.DATABASE_URL).pathname.endsWith('_test') ||
    process.env.NODE_ENV === 'production'
  )
    throw new Error(
      'Browser tests require the isolated _test database. Use scripts/verify-local.mjs.',
    );
  await login(page);
  mkdirSync('test-results/.auth', { recursive: true });
  await page.context().storageState({ path: 'test-results/.auth/student.json' });
});
