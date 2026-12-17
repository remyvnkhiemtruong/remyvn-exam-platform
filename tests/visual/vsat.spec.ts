import { test, expect } from '@playwright/test';
import { clearInProgressAttempts, enterPaper, login } from '../e2e/helpers';

const VSAT_LITERATURE_EXAM_ID = 'vsat-ngu-van-illustration-2026';

test('portal and four room states at the reference viewport', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await login(page);

  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', (error) => {
    pageErrors.push(error.message);
  });
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push(message.text());
    }
  });

  for (const [route, screenshotName] of [
    ['/contests', 'contests'],
    [`/exams/${VSAT_LITERATURE_EXAM_ID}`, 'exam-detail-vsat-ngu-van'],
  ] as const) {
    const response = await page.goto(route);
    expect(response?.status(), route).toBe(200);
    await expect(page).toHaveURL(new RegExp(`${route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
    const heading = page.locator('main h1').first();
    await expect(heading).toBeVisible();
    const headingBox = await heading.boundingBox();
    expect(headingBox, `${route} heading bounding box`).not.toBeNull();
    expect(headingBox!.width, `${route} heading width`).toBeGreaterThan(0);
    expect(headingBox!.height, `${route} heading height`).toBeGreaterThan(0);
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(hasOverflow, `${route} horizontal overflow`).toBe(false);
    await page.screenshot({ path: `test-results/${screenshotName}.png`, fullPage: true });
  }

  await clearInProgressAttempts(VSAT_LITERATURE_EXAM_ID);
  try {
    await enterPaper(page);
    const headerBox = await page.locator('.vsat-header').boundingBox();
    expect(headerBox, '.vsat-header bounding box').not.toBeNull();
    expect(headerBox!.width, '.vsat-header width').toBeGreaterThan(0);
    expect(headerBox!.height, '.vsat-header height').toBeGreaterThan(0);

    for (const [number, name] of [
      [1, 'true-false'],
      [10, 'reading-group'],
      [16, 'matching'],
      [21, 'essay'],
    ] as const) {
      const question = page.locator(`#question-${number}`);
      await question.scrollIntoViewIfNeeded();
      await expect(question).toBeVisible();
      const box = await question.boundingBox();
      expect(box, `#question-${number} bounding box`).not.toBeNull();
      expect(box!.width, `#question-${number} width`).toBeGreaterThan(0);
      expect(box!.height, `#question-${number} height`).toBeGreaterThan(0);
      const hasOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      );
      expect(hasOverflow, `horizontal overflow at #question-${number}`).toBe(false);

      if (process.env.VISUAL_SNAPSHOT === '1') {
        await expect(page).toHaveScreenshot(`${name}.png`, {
          animations: 'disabled',
          mask: [
            page.locator('.room-timer'),
            page.locator('.candidate-fields'),
            page.locator('.candidate-name'),
            page.locator('.sync-status'),
          ],
        });
      } else {
        await page.screenshot({
          path: `test-results/visual-${name}.png`,
          animations: 'disabled',
        });
      }
    }
  } finally {
    await clearInProgressAttempts(VSAT_LITERATURE_EXAM_ID);
  }

  expect(pageErrors, 'unexpected uncaught page errors').toEqual([]);
  expect(consoleErrors, 'unexpected console errors').toEqual([]);
});
