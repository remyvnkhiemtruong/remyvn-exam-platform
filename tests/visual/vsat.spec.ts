import { test, expect } from '@playwright/test';
import { login, enterPaper } from '../e2e/helpers';
test('portal and four room states at the reference viewport', async ({ page }) => {
  await page.goto('/');
  await page.screenshot({ path: 'test-results/home.png', fullPage: true });
  await page.goto('/vsat');
  await page.screenshot({ path: 'test-results/vsat.png', fullPage: true });
  await login(page);
  await enterPaper(page);
  for (const [number, name] of [
    [1, 'true-false'],
    [10, 'reading-group'],
    [16, 'matching'],
    [21, 'essay'],
  ] as const) {
    await page.locator(`#question-${number}`).scrollIntoViewIfNeeded();
    await expect(page.locator(`#question-${number}`)).toBeVisible();
    await expect(page).toHaveScreenshot(`${name}.png`, {
      animations: 'disabled',
      mask: [
        page.locator('.room-timer'),
        page.locator('.candidate-fields'),
        page.locator('.candidate-name'),
        page.locator('.sync-status'),
      ],
    });
  }
});
