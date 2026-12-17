import { test, expect } from '@playwright/test';
import { clearInProgressAttempts, enterPaper, login } from '../e2e/helpers';

const PORTAL_CAPTURES = [
  ['/contests', 'contests'],
  ['/student', 'student'],
  ['/exams/vsat-toan-illustration-2026', 'exam-detail-vsat-toan'],
  ['/dang-ky', 'dang-ky'],
  ['/policy', 'policy'],
  ['/help', 'help'],
] as const;

test('capture current portal and V-SAT implementation for review', async ({ page, browser }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });

  const guestContext = await browser.newContext({
    viewport: { width: 1400, height: 754 },
    storageState: { cookies: [], origins: [] },
  });
  try {
    const guestPage = await guestContext.newPage();
    await guestPage.emulateMedia({ reducedMotion: 'reduce' });
    const loginResponse = await guestPage.goto('/login');
    expect(loginResponse?.status(), '/login').toBe(200);
    await expect(guestPage).toHaveURL(/\/login$/);
    await expect(
      guestPage.getByRole('textbox', { name: 'Tên đăng nhập', exact: true }),
    ).toBeVisible();
    await guestPage.screenshot({
      path: 'test-results/screenshots/login-guest.png',
      fullPage: true,
    });
  } finally {
    await guestContext.close();
  }

  await login(page);

  for (const [route, name] of PORTAL_CAPTURES) {
    const response = await page.goto(route);
    expect(response?.status(), route).toBe(200);
    await expect(page).toHaveURL(new RegExp(`${route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
    await expect(page.locator('main h1').first()).toBeVisible();
    await page.screenshot({ path: `test-results/screenshots/${name}.png`, fullPage: true });
  }

  for (const [width, height, name] of [
    [390, 844, 'mobile'],
    [768, 1024, 'tablet'],
  ] as const) {
    await page.setViewportSize({ width, height });
    const response = await page.goto('/contests');
    expect(response?.status(), `/contests (${name})`).toBe(200);
    await expect(page).toHaveURL(/\/contests$/);
    await expect(page.locator('main h1').first()).toBeVisible();
    await page.screenshot({
      path: `test-results/screenshots/contests-${name}.png`,
      fullPage: true,
    });
  }

  await page.setViewportSize({ width: 1400, height: 754 });
  await clearInProgressAttempts('vsat-ngu-van-illustration-2026');
  try {
    await enterPaper(page);
    for (const [number, name] of [
      [1, 'true-false'],
      [10, 'reading-group'],
      [16, 'matching'],
      [21, 'essay'],
    ] as const) {
      await page.getByRole('button', { name: new RegExp(`^Câu ${number},`) }).click();
      if (number === 10) {
        await page
          .locator('.vsat-content > section')
          .nth(1)
          .evaluate((section) => {
            window.scrollTo({
              top: window.scrollY + section.getBoundingClientRect().top - 98,
              behavior: 'instant',
            });
          });
        await expect(page.locator('.reading-passage').first()).toBeInViewport({ ratio: 0.6 });
      } else {
        await expect(page.locator(`#question-${number}`)).toBeInViewport({ ratio: 0.75 });
      }
      await page.screenshot({
        path: `test-results/screenshots/${name}.png`,
        animations: 'disabled',
      });
    }
  } finally {
    await clearInProgressAttempts('vsat-ngu-van-illustration-2026');
  }
});
