import { test, expect } from '@playwright/test';
import { login, enterPaper } from '../e2e/helpers';
test('capture current portal and V-SAT implementation for review', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.screenshot({ path: 'test-results/screenshots/home.png', fullPage: true });
  await page.goto('/vsat');
  await page.screenshot({ path: 'test-results/screenshots/vsat.png', fullPage: true });
  for (const route of ['login', 'exams', 'student', 'hsa', 'qda']) {
    await page.goto(`/${route}`);
    await page.screenshot({ path: `test-results/screenshots/${route}-ui2.png`, fullPage: true });
  }
  for (const [width, height, name] of [
    [390, 844, 'mobile'],
    [768, 1024, 'tablet'],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await page.screenshot({
      path: `test-results/screenshots/home-${name}-ui2.png`,
      fullPage: true,
    });
  }
  await page.setViewportSize({ width: 1400, height: 754 });
  await login(page);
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
});
