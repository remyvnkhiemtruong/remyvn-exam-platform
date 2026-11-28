import { expect, type Page } from '@playwright/test';
export async function login(page: Page) {
  const session = await page.request.get('/api/v1/auth/me');
  if (session.ok()) {
    expect((await session.json()).user.username).toBe('student.dev');
    await page.goto('/vsat');
    return;
  }
  expect(session.status()).toBe(401);
  const password = process.env.DEV_STUDENT_PASSWORD;
  if (!password) throw new Error('Set DEV_STUDENT_PASSWORD for browser tests.');
  await page.goto('/login');
  await page.getByLabel('Tên đăng nhập', { exact: true }).fill('student.dev');
  await page.getByLabel('Mật khẩu', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(page).toHaveURL(/\/vsat$/);
}
export async function enterPaper(page: Page, subject = 'ngu-van') {
  await page.goto(`/vsat/exams/vsat-${subject}-illustration-2026`);
  await page.getByRole('link', { name: 'Đọc hướng dẫn' }).click();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Bắt đầu thi', exact: true }).click();
  await expect(page.locator('.vsat-header')).toBeVisible({ timeout: 15000 });
}
