import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  AntiShareFixtureContext,
  assertSafeTestDatabaseUrl,
  defaultAntiShareEnvFlags,
  type CreatedFixtureUser,
} from '../helpers/anti-share-fixtures';
import { AntiShareOidcMockServer } from '../helpers/anti-share-oidc-mock';

const ROOT_DIR = path.resolve(process.cwd());
const API_PORT = 4000;
const WEB_PORT = 3105;
const API_BASE = `http://127.0.0.1:${API_PORT}`;
const WEB_BASE = `http://localhost:${WEB_PORT}`;

const requireApi = createRequire(path.resolve(ROOT_DIR, 'apps/api/package.json'));
const requireWeb = createRequire(path.resolve(ROOT_DIR, 'apps/web/package.json'));

async function waitForHttpOk(url: string, label: string, timeoutMs = 45_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2_500) });
      if (res.ok) return;
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for ${label} at ${url} (last error: ${lastError})`);
}

async function stopChildProcess(child: ChildProcess | null): Promise<void> {
  if (!child || child.exitCode !== null || child.killed) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve();
    }, 5_000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      child.kill('SIGTERM');
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

async function submitLoginForm(page: Page, username: string, password: string): Promise<void> {
  await page.goto(`${WEB_BASE}/login`);
  await page.getByLabel('Tên đăng nhập', { exact: true }).fill(username);
  await page.getByLabel('Mật khẩu', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
}

test.describe('Anti-Share 2-Browser Real E2E (Devices A & B + Teacher Approval + Watermark + Multi-Tab + Offline)', () => {
  let oidc: AntiShareOidcMockServer;
  let apiProc: ChildProcess | null = null;
  let webProc: ChildProcess | null = null;
  let prisma: { $disconnect: () => Promise<void> } | null = null;
  let fixtures: AntiShareFixtureContext | null = null;
  let student: CreatedFixtureUser;
  let teacher: CreatedFixtureUser;
  const serverLogs: string[] = [];

  test.beforeAll(async () => {
    assertSafeTestDatabaseUrl();
    mkdirSync(path.join(ROOT_DIR, 'test-results'), { recursive: true });

    // 1. Start local RS256 OIDC mock server
    oidc = new AntiShareOidcMockServer();
    await oidc.start();

    // 2. Seed isolated test student + teacher + shared online class in exam_test
    const { PrismaClient } = requireApi(
      '@prisma/client',
    ) as typeof import('../../apps/api/node_modules/@prisma/client');
    const db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    prisma = db;
    fixtures = new AntiShareFixtureContext(db as never);

    student = await fixtures.createStudent({
      suffix: 'e2e-stu',
      fullName: 'Nguyễn Minh Quân E2E',
      className: '12A1',
    });
    teacher = await fixtures.createTeacher({
      suffix: 'e2e-teacher',
      fullName: 'Cô Lan Giám Thị',
    });
    await fixtures.createOnlineClass({
      suffix: 'e2e-class',
      title: 'Lớp Toán 12A1 E2E',
      teacherIds: [teacher.id],
      studentIds: [student.id],
    });

    oidc.setDefaultUser({
      sub: student.googleAccountId!,
      email: student.googleEmail!,
      emailVerified: true,
      name: student.fullName,
    });

    // 3. Start compiled API on dedicated port 4105 with full Anti-Share flags + RS256 OIDC Mock
    const apiEnv: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'test',
      API_PORT: String(API_PORT),
      WEB_ORIGIN: WEB_BASE,
      REDIS_URL: process.env.REDIS_URL || 'redis://127.0.0.1:56389',
      ...defaultAntiShareEnvFlags({
        ANTI_SHARE_ADMIN_MFA_ENABLED: 'false',
        ANTI_SHARE_WATERMARK_ENABLED: 'true',
      }),
      ...oidc.getEnvOverrides({
        redirectUri: `${WEB_BASE}/api/v1/admin/google/callback`,
      }),
    };

    apiProc = spawn(process.execPath, [path.join(ROOT_DIR, 'apps/api/dist/apps/api/src/main.js')], {
      cwd: path.join(ROOT_DIR, 'apps/api'),
      env: apiEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    apiProc.stdout?.on('data', (d) => serverLogs.push(`[api] ${String(d).trim()}`));
    apiProc.stderr?.on('data', (d) => serverLogs.push(`[api:err] ${String(d).trim()}`));

    await waitForHttpOk(`${API_BASE}/api/v1/ready`, 'Anti-Share E2E API');

    // 4. Start built Next.js Web server on dedicated port 3105 proxying /api -> 127.0.0.1:4105
    const nextBin = requireWeb.resolve('next/dist/bin/next');
    webProc = spawn(process.execPath, [nextBin, 'start', '-p', String(WEB_PORT)], {
      cwd: path.join(ROOT_DIR, 'apps/web'),
      env: {
        ...process.env,
        NODE_ENV: 'production',
        API_INTERNAL_URL: API_BASE,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    webProc.stdout?.on('data', (d) => serverLogs.push(`[web] ${String(d).trim()}`));
    webProc.stderr?.on('data', (d) => serverLogs.push(`[web:err] ${String(d).trim()}`));

    await waitForHttpOk(`${WEB_BASE}/login`, 'Anti-Share E2E Web');
  }, 90_000);

  test.afterAll(async () => {
    await stopChildProcess(webProc);
    await stopChildProcess(apiProc);
    try {
      await fixtures?.cleanup();
    } finally {
      await prisma?.$disconnect();
      await oidc?.close();
    }
  }, 30_000);

  test('Full 2-browser flow: A exams + watermark + multi-tab + offline -> B requests transfer -> Teacher approves -> B inherits drafts & deadline -> A blocked -> Student security panel', async ({
    browser,
  }) => {
    const contextA = await browser.newContext({
      viewport: { width: 1400, height: 820 },
      extraHTTPHeaders: { 'X-Forwarded-For': '203.0.113.11' },
    });
    const contextB = await browser.newContext({
      viewport: { width: 1400, height: 820 },
      extraHTTPHeaders: { 'X-Forwarded-For': '198.51.100.22' },
    });
    const contextTeacher = await browser.newContext({
      viewport: { width: 1400, height: 820 },
      extraHTTPHeaders: { 'X-Forwarded-For': '192.0.2.33' },
    });

    try {
      const pageA = await contextA.newPage();
      const pageB = await contextB.newPage();
      const pageTeacher = await contextTeacher.newPage();

      // =====================================================================
      // 1. Browser A logs in, passes real RS256 Google OIDC verify, enters V-SAT SIMULATION
      // =====================================================================
      await submitLoginForm(pageA, student.username, student.password);
      await expect(pageA.getByTestId('login-challenge-panel')).toBeVisible({ timeout: 15_000 });
      await pageA
        .getByRole('button', { name: 'Xác minh bằng tài khoản Google đã liên kết', exact: true })
        .click();
      await expect(pageA).toHaveURL(/\/contests$/, { timeout: 20_000 });

      await pageA.goto(`${WEB_BASE}/exams/vsat-toan-illustration-2026`);
      await pageA.getByRole('link', { name: 'Vào thi', exact: true }).click();
      await pageA.getByRole('checkbox').check();
      await pageA.getByRole('button', { name: 'Bắt đầu thi', exact: true }).click();
      await expect(pageA.locator('.vsat-header')).toBeVisible({ timeout: 20_000 });

      const examUrl = pageA.url();
      expect(examUrl).toMatch(/\/vsat\/exam-room\/[0-9a-f-]+$/);
      const attemptId = new URL(examUrl).pathname.split('/').at(-1)!;

      // Capture original server deadline via Browser A API
      const attemptBeforeRes = await pageA.request.get(`${WEB_BASE}/api/v1/attempts/${attemptId}`);
      expect(attemptBeforeRes.ok()).toBe(true);
      const attemptBefore = await attemptBeforeRes.json();
      const originalDeadline = attemptBefore.deadline as string;

      // A selects Q1 ý 1: Đúng and confirms autosave
      await pageA.getByRole('radio', { name: 'Câu 1, ý 1: Đúng', exact: true }).check();
      await expect(pageA.getByRole('status')).toContainText('Đã lưu trên máy chủ', {
        timeout: 15_000,
      });

      // Verify short non-PII exam watermark overlay is rendered
      const watermark = pageA.getByTestId('exam-watermark');
      await expect(watermark).toBeVisible({ timeout: 10_000 });
      const traceText = ((await watermark.textContent()) ?? '').trim();
      expect(traceText).toMatch(/^[A-Z0-9-]{6,12}$/);
      expect(traceText).not.toContain(student.username);

      // Screenshot #3: Exam room with unobtrusive watermark
      await pageA.screenshot({
        path: path.join(ROOT_DIR, 'test-results/anti-share-03-exam-watermark.png'),
      });

      // Multi-tab check (Ca 7): open second tab in same contextA -> see warning without breaking attempt!
      const pageA2 = await contextA.newPage();
      await pageA2.goto(examUrl);
      await expect(pageA2.locator('.vsat-header')).toBeVisible({ timeout: 15_000 });
      await expect(pageA2.getByRole('button', { name: 'Dùng tab này', exact: true })).toBeVisible({
        timeout: 10_000,
      });
      await pageA2.close();

      // Offline + Reconnect check (Ca 7): edit offline, reconnect, confirm synced to server!
      await contextA.setOffline(true);
      await pageA.getByRole('radio', { name: 'Câu 1, ý 2: Sai', exact: true }).check();
      await contextA.setOffline(false);
      await expect(pageA.getByRole('status')).toContainText('Đã lưu trên máy chủ', {
        timeout: 15_000,
      });

      // =====================================================================
      // 2. Browser B (independent context) logs in -> Google verify -> Transfer Pending Screen
      // =====================================================================
      await submitLoginForm(pageB, student.username, student.password);
      await expect(pageB.getByTestId('login-challenge-panel')).toBeVisible({ timeout: 15_000 });
      await pageB
        .getByRole('button', { name: 'Xác minh bằng tài khoản Google đã liên kết', exact: true })
        .click();

      // Lands on transfer approval screen (NEVER interrupts Browser A!)
      await expect(pageB.getByTestId('login-transfer-status')).toBeVisible({ timeout: 20_000 });
      await pageB
        .getByLabel(/Lý do cần chuyển máy thi/i)
        .fill('Máy tính A bị sập nguồn đột ngột, cần chuyển sang máy B');
      await pageB.getByRole('button', { name: 'Gửi yêu cầu chuyển máy', exact: true }).click();
      await expect(pageB.getByTestId('login-transfer-status')).toContainText(
        'Đang chờ Giáo viên / Quản trị viên duyệt chuyển máy',
        { timeout: 15_000 },
      );

      // Screenshot #1: Login transfer waiting screen on Browser B
      await pageB.screenshot({
        path: path.join(ROOT_DIR, 'test-results/anti-share-01-login-transfer.png'),
      });

      // While B is PENDING approval, Browser A MUST STILL save answers normally (Ca 2)!
      await pageA.getByRole('radio', { name: 'Câu 1, ý 3: Đúng', exact: true }).check();
      await expect(pageA.getByRole('status')).toContainText('Đã lưu trên máy chủ', {
        timeout: 15_000,
      });

      // =====================================================================
      // 3. Teacher logs in -> opens /admin?tab=security -> approves transfer request!
      // =====================================================================
      await submitLoginForm(pageTeacher, teacher.username, teacher.password);
      await expect(pageTeacher).toHaveURL(/\/admin/, { timeout: 20_000 });
      await pageTeacher.goto(`${WEB_BASE}/admin?tab=security`);
      await expect(pageTeacher.getByTestId('admin-security-panel')).toBeVisible({
        timeout: 15_000,
      });

      const targetRow = pageTeacher.locator('tbody tr', { hasText: student.username }).first();
      await expect(targetRow).toBeVisible({ timeout: 15_000 });

      // Screenshot #2: Admin/Teacher security transfer queue
      await pageTeacher.screenshot({
        path: path.join(ROOT_DIR, 'test-results/anti-share-02-admin-queue.png'),
      });

      await targetRow.getByTestId('admin-transfer-approve-btn').click();
      await expect(pageTeacher.getByRole('dialog')).toBeVisible({ timeout: 10_000 });
      await pageTeacher
        .getByRole('button', { name: 'Xác nhận duyệt chuyển máy', exact: true })
        .click();
      await expect(pageTeacher.getByRole('status')).toContainText('Đã duyệt chuyển máy thi', {
        timeout: 15_000,
      });

      // =====================================================================
      // 4. Browser B automatically finishes transfer & inherits ALL saved answers + original deadline!
      // =====================================================================
      // Trigger immediate check if still on login page, then wait for automatic redirect to /contests
      const checkNowBtn = pageB.getByRole('button', { name: 'Kiểm tra lại ngay' });
      if (await checkNowBtn.isVisible().catch(() => false)) {
        await checkNowBtn.click().catch(() => {});
      }
      await expect(pageB).toHaveURL(/\/contests$/, { timeout: 25_000 });

      // Browser B enters the exact exam attempt -> sees ALL 3 answers from A and exact original deadline!
      await pageB.goto(examUrl);
      await expect(pageB.locator('.vsat-header')).toBeVisible({ timeout: 20_000 });
      await expect(pageB.getByRole('radio', { name: 'Câu 1, ý 1: Đúng', exact: true })).toBeChecked(
        { timeout: 10_000 },
      );
      await expect(
        pageB.getByRole('radio', { name: 'Câu 1, ý 2: Sai', exact: true }),
      ).toBeChecked();
      await expect(
        pageB.getByRole('radio', { name: 'Câu 1, ý 3: Đúng', exact: true }),
      ).toBeChecked();

      const attemptAfterRes = await pageB.request.get(`${WEB_BASE}/api/v1/attempts/${attemptId}`);
      expect(attemptAfterRes.ok()).toBe(true);
      const attemptAfter = await attemptAfterRes.json();
      expect(attemptAfter.deadline).toBe(originalDeadline);
      expect(attemptAfter.controlVersion).toBe(2);

      // =====================================================================
      // 5. Old Browser A tries saving -> MUST be rejected (cannot overwrite B's attempt!)
      // =====================================================================
      const aSaveResponsePromise = pageA.waitForResponse(
        (res) =>
          res.url().includes(`/api/v1/attempts/${attemptId}/answers`) &&
          res.request().method() === 'PATCH',
        { timeout: 15_000 },
      );
      await pageA.getByRole('radio', { name: 'Câu 1, ý 4: Sai', exact: true }).check();
      const aSaveRes = await aSaveResponsePromise;
      expect([401, 409]).toContain(aSaveRes.status());

      // Verify on Browser B (fresh server state) that Q1 ý 4 was NEVER written by Browser A!
      const verifyBRes = await pageB.request.get(`${WEB_BASE}/api/v1/attempts/${attemptId}`);
      const verifyB = await verifyBRes.json();
      const q1Id = verifyB.paper.questions[0].id as string;
      expect(verifyB.answers[q1Id].value).toEqual([true, false, true, null]);

      // =====================================================================
      // 6. Browser B opens /student -> "Thiết bị & Bảo mật" tab and verifies security overview
      // =====================================================================
      await pageB.goto(`${WEB_BASE}/student`);
      const secTab = pageB.getByTestId('student-security-tab');
      await expect(secTab).toBeVisible({ timeout: 15_000 });
      await secTab.click();
      await expect(pageB.getByTestId('student-security-panel')).toBeVisible({ timeout: 15_000 });
      await expect(pageB.getByTestId('student-security-panel')).toContainText('Thiết bị tin cậy');

      // Screenshot #4: Student "Thiết bị & Bảo mật" panel
      await pageB.screenshot({
        path: path.join(ROOT_DIR, 'test-results/anti-share-04-student-security.png'),
      });
    } finally {
      await contextA.close();
      await contextB.close();
      await contextTeacher.close();
    }
  });
});
