import { test, expect, type Page } from '@playwright/test';
import { clearInProgressAttempts, login } from './helpers';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const SECTIONED_EXAM_IDS = ['hsa-practice-2026-01', 'qda-practice-2026-01'] as const;

test.beforeEach(async () => {
  await clearInProgressAttempts(SECTIONED_EXAM_IDS);
});

async function expireCurrentTestSection(page: Page) {
  const databaseUrl = process.env.DATABASE_URL;
  if (
    !databaseUrl ||
    !new URL(databaseUrl).pathname.endsWith('_test') ||
    process.env.NODE_ENV === 'production'
  )
    throw new Error('Expiry regression requires the dedicated _test database.');
  const id = new URL(page.url()).pathname.split('/').at(-1)!;
  const response = await page.request.get(`/api/v1/attempts/${id}`);
  expect(response.ok()).toBe(true);
  const current = await response.json();
  expect(current.phase.stage).toBe('ANSWER');
  const requireApi = createRequire(resolve('apps/api/package.json'));
  const { PrismaClient } = requireApi(
    '@prisma/client',
  ) as typeof import('../../apps/api/node_modules/@prisma/client');
  const db = new PrismaClient({ datasourceUrl: databaseUrl });
  try {
    const deadline = new Date(Date.now() - 5000);
    await db.examAttempt.update({
      where: { id },
      data: { deadline, phase: { ...current.phase, deadline: deadline.toISOString() } },
    });
  } finally {
    await db.$disconnect();
  }
}

async function enterFullscreen(page: Page) {
  await page.locator('.sr-center button, .sr-question').first().waitFor();
  const enter = page.getByRole('button', { name: 'VÀO CHẾ ĐỘ TOÀN MÀN HÌNH', exact: true });
  if (await enter.isVisible()) {
    await enter.click();
    await Promise.race([
      page
        .locator('.sr-center')
        .waitFor({ state: 'hidden', timeout: 2000 })
        .catch(() => undefined),
      page
        .locator('.sectioned-error')
        .waitFor({ state: 'visible', timeout: 2000 })
        .catch(() => undefined),
    ]);
  }
  const unsupported = page.getByRole('button', { name: 'Tiếp tục làm bài', exact: true });
  if (await unsupported.isVisible()) await unsupported.click();
  const windowed = page.getByRole('button', { name: 'Tiếp tục trong cửa sổ', exact: true });
  if (await windowed.isVisible()) await windowed.click();
}
for (const code of ['hsa', 'qda'])
  test(`${code}: real section flow, autosave, reload, choice and result`, async ({ page }) => {
    test.setTimeout(180000);
    await login(page);
    await page.goto(`/exams/${code}-practice-2026-01`);
    await page.getByRole('link', { name: 'Vào thi', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/${code}/instructions/${code}-practice-2026-01`));
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Bắt đầu thi', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/${code}/exam-room/`));
    await expect(page.locator('.sr-header')).toBeVisible();
    await expect(page.locator('header img, .sr-monogram')).toHaveCount(0);
    await expect(page.locator(`.${code}-room`)).toBeVisible();
    await enterFullscreen(page);
    if (code === 'qda') {
      await page.locator('.sr-choices input[type=radio]').first().check();
      await page.getByRole('button', { name: 'XÁC NHẬN', exact: true }).click();
    }
    await page.getByRole('button', { name: 'BẮT ĐẦU', exact: true }).click();
    await expect(page.locator('.sr-question')).toHaveCount(50);
    const originalViewport = page.viewportSize();
    for (const viewport of [
      { width: 1920, height: 1080 },
      { width: 1400, height: 754 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await expect
        .poll(() =>
          page.evaluate(() => {
            const root = document.documentElement;
            return Math.max(
              root.scrollHeight - root.clientHeight,
              root.scrollWidth - root.clientWidth,
            );
          }),
        )
        .toBeLessThanOrEqual(1);
      const headerTop = await page
        .locator('.sr-header')
        .evaluate((element) => element.getBoundingClientRect().top);
      await page.locator('.sr-main').evaluate((element) => {
        element.scrollTo({ top: element.scrollHeight, behavior: 'instant' });
      });
      await expect(page.getByRole('button', { name: 'KẾT THÚC', exact: true })).toBeInViewport();
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      expect(
        await page.locator('.sr-header').evaluate((element) => element.getBoundingClientRect().top),
      ).toBe(headerTop);
      await page.locator('.sr-main').evaluate((element) => {
        element.scrollTo({ top: 0, behavior: 'instant' });
      });
    }
    if (originalViewport) await page.setViewportSize(originalViewport);
    const sidebar = await page.locator('.sr-answers').boundingBox();
    const content = await page.locator('.sr-main').boundingBox();
    expect(sidebar && content).toBeTruthy();
    expect(sidebar!.x).toBeGreaterThan(content!.x);
    await page.locator('.sr-question input[type=radio]').first().check();
    await expect(page.locator('.sr-answers [role=status]')).toHaveText('Đã lưu', {
      timeout: 15000,
    });
    await page.reload();
    await enterFullscreen(page);
    await expect(page.locator('.sr-question input[type=radio]').first()).toBeChecked();
    const questionIds = await page
      .locator('.sr-question')
      .evaluateAll((elements) => elements.map((element) => element.id));
    expect(new Set(questionIds).size).toBe(questionIds.length);
    if (await page.evaluate(() => !!document.fullscreenElement)) {
      await page.evaluate(() => document.exitFullscreen());
      await expect(page.getByRole('button', { name: 'TÔI ĐÃ HIỂU', exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'TÔI ĐÃ HIỂU', exact: true }).click();
      await expect(page.locator('.sr-question').first()).toBeVisible();
      await expect(page.locator('.sr-question input[type=radio]').first()).toBeChecked();
    }
    mkdirSync('verification-results/sectioned-screenshots', { recursive: true });
    await page.screenshot({ path: `verification-results/sectioned-screenshots/${code}-room.png` });
    for (let section = 1; section <= 3; section++) {
      await page.getByRole('button', { name: 'KẾT THÚC', exact: true }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.getByRole('button', { name: 'Không', exact: true }).click();
      await expect(page.getByRole('button', { name: 'KẾT THÚC', exact: true })).toBeFocused();
      await page.getByRole('button', { name: 'KẾT THÚC', exact: true }).click();
      await expect(
        page.getByText('Kết thúc phần này? Bạn không thể quay lại.', { exact: true }),
      ).toBeVisible();
      if (section === 1) {
        await expireCurrentTestSection(page);
        await expect(page.getByRole('dialog')).not.toBeVisible({ timeout: 15000 });
      } else await page.getByRole('button', { name: 'Có', exact: true }).click();
      if (section === 3) break;
      if (section === 2 && code === 'hsa') {
        await page.locator('.sr-choices input[type=radio]').last().check();
        await page.getByRole('button', { name: 'XÁC NHẬN', exact: true }).click();
      }
      await page.getByRole('button', { name: 'BẮT ĐẦU', exact: true }).click();
      await expect(page.locator('.sr-question')).toHaveCount(50);
      await expect(page.getByRole('dialog')).not.toBeVisible();
      await expect(page.locator('.sr-question').first()).toHaveAttribute(
        'id',
        new RegExp(
          `${section === 1 ? 'language-51' : code === 'hsa' ? 'tieng-anh-101' : '.*-101'}$`,
          'i',
        ),
      );
    }
    await expect(page).toHaveURL(new RegExp(`/${code}/results/`));
    await expect(
      page.getByRole('heading', { name: 'Thông tin thí sinh', exact: true }),
    ).toBeVisible();
    await expect(page.locator('.vsat-result-score')).toHaveText(
      /Điểm thi:\s*\d+(?:[.,]\d+)?\s*điểm/,
    );
  });
