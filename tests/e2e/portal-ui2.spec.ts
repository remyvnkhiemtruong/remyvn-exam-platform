import { test, expect } from '@playwright/test';

const sizes = [
  [360, 800],
  [390, 844],
  [768, 1024],
  [1024, 768],
  [1280, 720],
  [1366, 768],
  [1440, 900],
  [1920, 1080],
  [2560, 1440],
] as const;

const portalRoutes = [
  '/contests',
  '/exams/vsat-toan-illustration-2026',
  '/student',
  '/dang-ky',
  '/policy',
  '/help',
] as const;

test('portal routes reflow across the requested viewport matrix', async ({ page }) => {
  test.setTimeout(240000);
  const runtime: string[] = [];
  page.on('pageerror', (error) => runtime.push(error.message));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    for (const route of portalRoutes) {
      const response = await page.goto(route);
      expect(response?.status(), route).toBe(200);
      await expect(page.locator('main h1').first()).toBeVisible();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        `${route}: ${width}px overflow`,
      ).toBe(true);
    }
  }
  expect(runtime).toEqual([]);
});

test('portal navigation and paper details use real published data', async ({ page }) => {
  await page.goto('/contests');
  await expect(page.getByRole('heading', { name: 'Kỳ thi', exact: true })).toBeVisible();
  await expect(
    page
      .getByRole('navigation', { name: 'Điều hướng chính' })
      .getByRole('link', { name: 'Kỳ thi', exact: true }),
  ).toHaveAttribute('aria-current', 'page');

  for (const [examId, slug] of [
    ['vsat-toan-illustration-2026', 'vsat'],
    ['hsa-practice-2026-01', 'hsa'],
    ['qda-practice-2026-01', 'qda'],
  ] as const) {
    await page.goto(`/exams/${examId}`);
    await expect(page.getByRole('heading', { name: 'Cấu trúc đề thi', exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Vào thi', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/${slug}/instructions/${examId}`));
    await expect(
      page.getByRole('heading', { name: 'Hướng dẫn làm bài', exact: true }),
    ).toBeVisible();
  }
});

test('keyboard menu, password visibility and theme retain accessible names', async ({
  page,
  browser,
}) => {
  // Verify unauthenticated /login controls without triggering authenticated redirect
  const guestContext = await browser.newContext({
    storageState: { cookies: [], origins: [] },
  });
  try {
    const guestPage = await guestContext.newPage();
    await guestPage.goto('/login');
    await expect(
      guestPage.getByRole('textbox', { name: 'Tên đăng nhập', exact: true }),
    ).toBeVisible();
    await guestPage.getByRole('button', { name: 'Hiện mật khẩu', exact: true }).click();
    await expect(guestPage.getByLabel('Mật khẩu', { exact: true })).toHaveAttribute('type', 'text');
    await guestPage.getByRole('button', { name: 'Ẩn mật khẩu', exact: true }).click();
    await expect(guestPage.getByLabel('Mật khẩu', { exact: true })).toHaveAttribute(
      'type',
      'password',
    );
    await guestPage.getByRole('button', { name: 'Chuyển giao diện tối' }).click();
    await expect(guestPage.locator('html')).toHaveAttribute('data-theme', 'dark');
    await guestPage.getByRole('button', { name: 'Chuyển giao diện sáng' }).click();
    await expect(guestPage.locator('html')).toHaveAttribute('data-theme', 'light');
  } finally {
    await guestContext.close();
  }

  // Verify keyboard-driven mobile menu open + Escape close + focus return on authenticated portal
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/contests');
  const menuBtn = page.getByRole('button', { name: 'Mở danh mục', exact: true });
  await expect(menuBtn).toBeVisible();
  await menuBtn.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('navigation', { name: 'Điều hướng chính' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menuBtn).toHaveAttribute('aria-expanded', 'false');
  await expect(menuBtn).toBeFocused();
});
