import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const root = path.resolve(import.meta.dirname, '..');
const output = path.join(root, 'verification-results/public-screenshots');
fs.mkdirSync(output, { recursive: true });
const browser = await chromium.launch({
  channel: process.env.EXAM_BROWSER_CHANNEL === 'chrome' ? 'chrome' : undefined,
});
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    reducedMotion: 'reduce',
  });
  for (const [route, name] of [
    ['/', 'home-desktop'],
    ['/hsa', 'hsa-overview-desktop'],
    ['/qda', 'qda-overview-desktop'],
    ['/exams?type=HSA', 'hsa-bank-desktop'],
  ]) {
    await page.goto('https://36.50.135.241:8443' + route);
    await page.locator('main h1').first().waitFor();
    await page.screenshot({ path: path.join(output, `${name}.png`), fullPage: true });
  }
  await page.goto('https://36.50.135.241:8443/vsat');
  await page.locator('.subject').last().waitFor();
  assert.equal(await page.locator('.subject').count(), 8);
  await page.screenshot({ path: path.join(output, 'vsat-desktop.png'), fullPage: true });
  await page.goto('https://36.50.135.241:8443/vsat/exams');
  await page.locator('.exam-row').first().waitFor();
  const response = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v1/exams?') && r.url().includes('subject=toan') && r.status() === 200,
  );
  await page.getByRole('button', { name: 'Toán', exact: true }).click();
  await response;
  await page.locator('.exam-row').filter({ hasText: 'Toán' }).first().waitFor();
  await page.screenshot({ path: path.join(output, 'catalog-desktop.png'), fullPage: true });
  await page.getByRole('button', { name: 'Xóa bộ lọc' }).click();
  await page.getByRole('button', { name: 'Tất cả môn', exact: true }).waitFor();
  assert.equal(
    await page
      .getByRole('button', { name: 'Tất cả môn', exact: true })
      .getAttribute('aria-pressed'),
    'true',
  );
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [route, name] of [
    ['/', 'home-mobile'],
    ['/hsa', 'hsa-overview-mobile'],
    ['/qda', 'qda-overview-mobile'],
    ['/vsat', 'vsat-mobile'],
    ['/vsat/exams', 'catalog-mobile'],
  ]) {
    await page.goto('https://36.50.135.241:8443' + route);
    await page
      .locator(route === '/vsat' ? '.subject' : route === '/vsat/exams' ? '.exam-row' : 'main h1')
      .first()
      .waitFor();
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      `${route}: mobile overflow`,
    );
    await page.screenshot({ path: path.join(output, `${name}.png`), fullPage: true });
  }
  console.log(
    'Public subject selection, catalog filtering, reset and mobile overflow checks passed; screenshots saved in verification-results/public-screenshots.',
  );
} finally {
  await browser.close();
}
