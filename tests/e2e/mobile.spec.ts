import { test, expect } from '@playwright/test';
test('mobile portal and subjects stay within the viewport', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Mở menu' }).click();
  await expect(page.getByRole('navigation', { name: 'Điều hướng chính' })).toBeVisible();
  await page.goto('/vsat');
  await expect(page.locator('.subject')).toHaveCount(8);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
