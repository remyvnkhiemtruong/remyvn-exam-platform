import { expect, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

export async function clearInProgressAttempts(
  examIds?: string | readonly string[],
  username = 'student.dev',
) {
  const databaseUrl = process.env.DATABASE_URL;
  if (
    !databaseUrl ||
    !new URL(databaseUrl).pathname.endsWith('_test') ||
    process.env.NODE_ENV === 'production'
  ) {
    throw new Error('Test attempt cleanup requires the dedicated _test database.');
  }
  const targetExamIds =
    examIds === undefined ? [] : Array.isArray(examIds) ? [...examIds] : [examIds];
  const requireApi = createRequire(resolve('apps/api/package.json'));
  const { PrismaClient } = requireApi(
    '@prisma/client',
  ) as typeof import('../../apps/api/node_modules/@prisma/client');
  const db = new PrismaClient({ datasourceUrl: databaseUrl });
  try {
    const baseWhere = {
      status: 'IN_PROGRESS',
      user: { username },
      ...(targetExamIds.length > 0 ? { version: { examId: { in: targetExamIds } } } : {}),
    };
    await db.examAttempt.deleteMany({
      where: { ...baseWhere, submission: { is: null } },
    });
    await db.examAttempt.updateMany({
      where: baseWhere,
      data: { status: 'EXPIRED', submittedAt: new Date() },
    });
  } finally {
    await db.$disconnect();
  }
}

export async function login(page: Page) {
  const session = await page.request.get('/api/v1/auth/me');
  if (session.ok()) {
    expect((await session.json()).user.username).toBe('student.dev');
    await page.goto('/contests');
    return;
  }
  expect(session.status()).toBe(401);
  const password = process.env.DEV_STUDENT_PASSWORD;
  if (!password) throw new Error('Set DEV_STUDENT_PASSWORD for browser tests.');
  await page.goto('/login');
  await page.getByLabel('Tên đăng nhập', { exact: true }).fill('student.dev');
  await page.getByLabel('Mật khẩu', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(page).toHaveURL(/\/contests$/);
}
export async function enterPaper(page: Page, subject = 'ngu-van') {
  await page.goto(`/exams/vsat-${subject}-illustration-2026`);
  await page.getByRole('link', { name: 'Vào thi', exact: true }).click();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Bắt đầu thi', exact: true }).click();
  await expect(page.locator('.vsat-header')).toBeVisible({ timeout: 15000 });
}
