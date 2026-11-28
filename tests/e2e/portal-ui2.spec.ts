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
test('portal routes reflow across the requested viewport matrix', async ({ page }) => {
  test.setTimeout(240000);
  const runtime: string[] = [];
  page.on('pageerror', (error) => runtime.push(error.message));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    for (const route of ['/', '/login', '/exams', '/hsa', '/qda', '/student']) {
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

test('exam navigation, bank filters and paper details use real published data', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByText('Kỳ thi', { exact: true }).filter({ visible: true }).first().click();
  await page.getByRole('link', { name: 'HSA Luyện thi', exact: true }).click();
  await expect(page).toHaveURL(/\/hsa$/);
  for (const code of ['HSA', 'QDA']) {
    await page.goto(`/exams?type=${code}`);
    await expect(
      page
        .getByRole('navigation', { name: 'Kỳ thi trong kho đề' })
        .getByRole('link', { name: code, exact: true }),
    ).toHaveAttribute('aria-current', 'page');
    await page
      .locator('.exam-row')
      .first()
      .getByRole('link', { name: 'Xem đề', exact: false })
      .click();
    await expect(page).toHaveURL(/\/exams\//);
    await expect(page.getByRole('heading', { name: 'Cấu trúc đề thi', exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Đọc hướng dẫn', exact: false }).click();
    await expect(page).toHaveURL(new RegExp(`/${code.toLowerCase()}#exam-`));
  }
});

test('keyboard menu, password visibility and theme retain accessible names', async ({ page }) => {
  await page.goto('/login');
  const password = page.getByRole('textbox', { name: 'Tên đăng nhập', exact: true });
  await expect(password).toBeVisible();
  await page.getByRole('button', { name: 'Hiện mật khẩu', exact: true }).click();
  await expect(page.getByLabel('Mật khẩu', { exact: true })).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Ẩn mật khẩu', exact: true }).click();
  await expect(page.getByLabel('Mật khẩu', { exact: true })).toHaveAttribute('type', 'password');
  await page.getByRole('button', { name: 'Chuyển giao diện tối' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: 'Chuyển giao diện sáng' }).click();
  await page.locator('.exam-menu summary').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.exam-menu')).toHaveAttribute('open', '');
  await page.keyboard.press('Escape');
  await expect(page.locator('.exam-menu')).not.toHaveAttribute('open');
});
