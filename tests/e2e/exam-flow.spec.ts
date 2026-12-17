import { test, expect } from '@playwright/test';
import { clearInProgressAttempts, enterPaper, login } from './helpers';

const SHORT_ANSWER_SUBJECTS = [
  'toan',
  'tieng-anh',
  'vat-li',
  'hoa-hoc',
  'sinh-hoc',
  'lich-su',
  'dia-li',
] as const;

const VSAT_EXAM_IDS = ['ngu-van', ...SHORT_ANSWER_SUBJECTS].map(
  (subject) => `vsat-${subject}-illustration-2026`,
);

test.beforeEach(async () => {
  await clearInProgressAttempts(VSAT_EXAM_IDS);
});

test('full literature flow, autosave, refresh, partial answers, offline retry and pending essay', async ({
  page,
  context,
}) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/contests$/);
  await expect(page.getByRole('heading', { name: 'Kỳ thi', exact: true })).toBeVisible();
  await login(page);
  await enterPaper(page);
  await page.getByRole('radio', { name: 'Câu 1, ý 1: Sai', exact: true }).check();
  await expect(page.getByRole('status')).toContainText('Đã lưu trên máy chủ');
  const url = page.url();
  await page.reload();
  await expect(page.getByRole('radio', { name: 'Câu 1, ý 1: Sai', exact: true })).toBeChecked();
  await context.setOffline(true);
  await page.getByRole('radio', { name: 'Câu 1, ý 2: Đúng', exact: true }).check();
  await context.setOffline(false);
  await expect(page.getByRole('status')).toContainText('Đã lưu trên máy chủ', { timeout: 15000 });
  await page.getByRole('button', { name: /^Câu 10,/ }).click();
  await page.locator('#question-10 input[type=radio]').first().check();
  await page.getByRole('button', { name: /^Câu 16,/ }).click();
  await page.getByLabel('Câu 16, ý 1', { exact: true }).selectOption('A');
  await page.getByRole('button', { name: /^Câu 21,/ }).click();
  await page
    .getByRole('textbox', { name: 'Bài tự luận câu 21' })
    .fill('Tôi tự xây dựng lập luận và kiểm chứng thông tin trước khi sử dụng công cụ số.');
  await expect(page.locator('.word-count')).toContainText(/[1-9]\d*\s+từ/);
  await page.getByRole('button', { name: 'NỘP BÀI', exact: true }).click();
  await page.getByRole('button', { name: 'Xác nhận nộp bài', exact: true }).click();
  await expect(page).toHaveURL(/\/vsat\/results\//);
  await expect(page.locator('.vsat-result-score')).toHaveText('Chờ chấm bài tự luận');
  await page.goto(url);
  await expect(page).toHaveURL(/\/vsat\/results\//);
});
for (const subject of SHORT_ANSWER_SUBJECTS)
  test(`starts and submits ${subject} with short answers`, async ({ page }) => {
    await login(page);
    await enterPaper(page, subject);
    await page.getByRole('button', { name: /^Câu 21,/ }).click();
    await page.getByRole('textbox', { name: 'Trả lời ngắn câu 21' }).fill('-1/2');
    await page.getByRole('button', { name: 'NỘP BÀI', exact: true }).click();
    await page.getByRole('button', { name: 'Xác nhận nộp bài', exact: true }).click();
    await expect(page).toHaveURL(/\/vsat\/results\//);
    await expect(
      page.getByRole('heading', { name: 'Thông tin thí sinh', exact: true }),
    ).toBeVisible();
    await expect(page.locator('.vsat-result-score')).toHaveText(
      /Điểm thi:\s*\d+(?:[.,]\d+)?\s*điểm/,
    );
  });
