import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const root = path.resolve(import.meta.dirname, '..');
const origin = process.env.DEPLOY_ORIGIN || 'https://36.50.135.241:8443';
const output = path.join(root, 'verification-results/public-screenshots');
const PUBLIC_ROUTES = [
  ['/login', 'login'],
  ['/dang-ky', 'dang-ky'],
  ['/policy', 'policy'],
  ['/help', 'help'],
];

fs.mkdirSync(output, { recursive: true });
const browser = await chromium.launch({
  channel: process.env.EXAM_BROWSER_CHANNEL === 'chrome' ? 'chrome' : undefined,
});
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    reducedMotion: 'reduce',
  });
  const pageErrors = [];
  page.on('pageerror', (error) => {
    pageErrors.push(error.message);
  });

  for (const [viewportName, viewport] of [
    ['desktop', { width: 1440, height: 1000 }],
    ['mobile', { width: 390, height: 844 }],
  ]) {
    await page.setViewportSize(viewport);
    for (const [route, name] of PUBLIC_ROUTES) {
      const response = await page.goto(origin + route, { waitUntil: 'domcontentloaded' });
      assert.equal(
        response?.status(),
        200,
        `${route} (${viewportName}): expected HTTP 200, got ${response?.status()}`,
      );
      assert.equal(
        new URL(page.url()).pathname,
        route,
        `${route} (${viewportName}): unexpected redirect to ${page.url()}`,
      );
      await page.locator('main h1').first().waitFor({ state: 'visible', timeout: 20000 });
      if (route === '/login') {
        await page
          .getByLabel('Tên đăng nhập', { exact: true })
          .waitFor({ state: 'visible', timeout: 20000 });
      }
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        `${route} (${viewportName}): horizontal overflow detected`,
      );
      await page.screenshot({
        path: path.join(output, `${name}-${viewportName}.png`),
        fullPage: true,
      });
    }
  }

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
  console.log(
    'Public route captures (/login, /dang-ky, /policy, /help) and overflow checks passed; screenshots saved in verification-results/public-screenshots.',
  );
} finally {
  await browser.close();
}
