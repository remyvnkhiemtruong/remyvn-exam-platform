import { test, expect } from '@playwright/test';

test('mobile portal navigation and student routes stay within the viewport', async ({ page }) => {
  await page.goto('/contests');
  await expect(page.getByRole('heading', { name: 'Kỳ thi', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Mở danh mục', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Điều hướng chính' })).toBeVisible();
  await page.getByRole('button', { name: 'Đóng danh mục', exact: true }).click();

  for (const route of ['/contests', '/student', '/exams/vsat-toan-illustration-2026']) {
    const response = await page.goto(route);
    expect(response?.status(), route).toBe(200);
    await expect(page.locator('main h1').first()).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      `${route}: mobile overflow`,
    ).toBe(true);
  }
});
