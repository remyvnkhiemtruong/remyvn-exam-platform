import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type {
  AuthChallengeResponse,
  StudentSecurityOverview,
} from '../../packages/types/src/index';
import {
  AntiShareFixtureContext,
  applyEnvOverrides,
  assertSafeTestDatabaseUrl,
  defaultAntiShareEnvFlags,
  findSetCookie,
  type EnvSnapshot,
} from '../helpers/anti-share-fixtures';
import {
  isAuthenticatedResponse,
  isChallengeResponse,
  loginStaff,
  loginStudentFull,
  performGoogleChallengeVerify,
  postLogin,
  startExamAttempt,
} from '../helpers/anti-share-http';
import { AntiShareOidcMockServer } from '../helpers/anti-share-oidc-mock';
import { AntiShareRedisProxy } from '../helpers/anti-share-redis-proxy';

const requireApi = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { createApp } = requireApi(
  './dist/apps/api/src/main.js',
) as typeof import('../../apps/api/src/main.ts');
const { DbService } = requireApi(
  './dist/apps/api/src/common/db.service.js',
) as typeof import('../../apps/api/src/common/db.service.ts');
const { SecurityRateLimitService } = requireApi(
  './dist/apps/api/src/security/security-rate-limit.service.js',
) as typeof import('../../apps/api/src/security/security-rate-limit.service.ts');

const ORIGIN = process.env.WEB_ORIGIN ?? 'http://localhost:3000';
const UPSTREAM_REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:56389';

describe('Anti-Share Integration: Auth, Device Limits, Scope, OIDC/Redis Failures & Legacy Compatibility (Ca 1, 2, 4, 9, 10, 11)', () => {
  let app: Awaited<ReturnType<typeof createApp>>;
  let db: InstanceType<typeof DbService>;
  let rateLimitService: InstanceType<typeof SecurityRateLimitService>;
  let fixtures: AntiShareFixtureContext;
  let oidc: AntiShareOidcMockServer;
  let redisProxy: AntiShareRedisProxy;
  let envSnap: EnvSnapshot;

  function client() {
    return request.agent(app.getHttpServer());
  }

  beforeAll(async () => {
    assertSafeTestDatabaseUrl();

    oidc = new AntiShareOidcMockServer();
    await oidc.start();

    redisProxy = new AntiShareRedisProxy({
      targetUrl: UPSTREAM_REDIS_URL,
      initialMode: 'PASS_THROUGH',
    });
    await redisProxy.start();

    envSnap = applyEnvOverrides({
      ...defaultAntiShareEnvFlags({
        ANTI_SHARE_ADMIN_MFA_ENABLED: 'false',
      }),
      ...oidc.getEnvOverrides({
        redirectUri: 'http://127.0.0.1:4000/api/v1/admin/google/callback',
      }),
      REDIS_URL: redisProxy.url,
      WEB_ORIGIN: ORIGIN,
    });

    app = await createApp();
    await app.init();
    db = app.get(DbService);
    rateLimitService = app.get(SecurityRateLimitService);
    fixtures = new AntiShareFixtureContext(db as never);
  }, 30_000);

  afterEach(() => {
    oidc.reset();
    redisProxy.setMode('PASS_THROUGH');
  });

  afterAll(async () => {
    try {
      await fixtures?.cleanup();
    } finally {
      await app?.close();
      await redisProxy?.close();
      await oidc?.close();
      envSnap?.restore();
    }
  }, 30_000);

  // =========================================================================
  // CA 1: A đang thi, B nhập đúng mật khẩu rồi hủy hoặc xác minh sai
  //       -> A tiếp tục đọc/lưu/chuyển phần/nộp bình thường, B không xem được đề/đáp án
  // =========================================================================
  it('Ca 1: Device B entering right password then cancelling or failing Google verify never disrupts Device A or leaks exam content', async () => {
    const studentA = await fixtures.createStudent({ suffix: 'ca1-stu' });
    const agentA = client();

    const authA = await loginStudentFull(agentA, oidc, studentA, ORIGIN, {
      deviceLabel: 'Laptop Thiết bị A',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 DeviceA',
    });
    expect(isAuthenticatedResponse(authA)).toBe(true);
    if (!isAuthenticatedResponse(authA)) return;

    // A starts a sectioned QDA SIMULATION exam so we verify read, save, advance, AND submit!
    const attemptId = await startExamAttempt(
      agentA,
      authA.csrfToken,
      ORIGIN,
      'qda-practice-2026-01',
      'SIMULATION',
    );
    let stateA = (await agentA.get(`/api/v1/attempts/${attemptId}`).expect(200)).body;
    expect(stateA.phase.stage).toBe('CHOICE');

    // A advances CHOICE -> INTRO -> ANSWER (section 1)
    const advanceA = async (branch?: string) => {
      const res = await agentA
        .post(`/api/v1/attempts/${attemptId}/advance`)
        .set('Origin', ORIGIN)
        .set('X-CSRF-Token', authA.csrfToken)
        .set('X-Attempt-Control-Version', String(stateA.controlVersion ?? 1))
        .send({
          revision: stateA.revision,
          section: stateA.phase.section,
          stage: stateA.phase.stage,
          ...(branch ? { branch } : {}),
        })
        .expect(201);
      stateA = res.body;
    };
    await advanceA(stateA.choices[0].id);
    await advanceA();
    expect(stateA.phase.stage).toBe('ANSWER');
    expect(stateA.paper.questions.length).toBeGreaterThan(0);

    const q1Id = stateA.paper.questions[0].id as string;
    const save1 = await agentA
      .patch(`/api/v1/attempts/${attemptId}/answers`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authA.csrfToken)
      .set('X-Attempt-Control-Version', String(stateA.controlVersion ?? 1))
      .send({
        baseRevision: stateA.revision,
        changes: { [q1Id]: { value: 'A', flagged: false } },
      })
      .expect(200);
    stateA.revision = save1.body.revision;

    // Device B (fresh cookie jar) enters A's valid username + password
    const agentB = client();
    const loginB = await postLogin(
      agentB,
      ORIGIN,
      { username: studentA.username, password: studentA.password, deviceLabel: 'Thiết bị B' },
      { userAgent: 'Mozilla/5.0 (Macintosh) Safari/605.1 DeviceB' },
    );
    expect(loginB.status).toBe(201);
    expect(isChallengeResponse(loginB.response)).toBe(true);
    const challengeB1 = loginB.response as AuthChallengeResponse;
    expect(challengeB1.nextAction).toBe('REQUIRE_GOOGLE_VERIFY');
    // Crucially: NO exam_session cookie issued to B!
    expect(findSetCookie(loginB.setCookie, 'exam_session')).toBeUndefined();

    // Sub-case 1a: B starts Google verify then cancels (access_denied) + cancels challenge
    const cancelRoundTrip = await performGoogleChallengeVerify(
      agentB,
      oidc,
      challengeB1.challengeId,
      ORIGIN,
      { behavior: { outcome: 'cancel' } },
    );
    expect(cancelRoundTrip.googleVerifyParam).toBe('cancelled');
    await agentB
      .post(`/api/v1/auth/challenges/${challengeB1.challengeId}/cancel`)
      .set('Origin', ORIGIN)
      .send({})
      .expect(201);

    // Sub-case 1b: B logs in again and presents WRONG Google sub
    const loginB2 = await postLogin(agentB, ORIGIN, {
      username: studentA.username,
      password: studentA.password,
      deviceLabel: 'Thiết bị B lần 2',
    });
    const challengeB2 = loginB2.response as AuthChallengeResponse;
    expect(challengeB2.nextAction).toBe('REQUIRE_GOOGLE_VERIFY');

    const wrongSubTrip = await performGoogleChallengeVerify(
      agentB,
      oidc,
      challengeB2.challengeId,
      ORIGIN,
      {
        behavior: {
          outcome: 'approve',
          user: {
            sub: 'google-sub-attacker-999',
            email: 'attacker@evil.test',
            emailVerified: true,
            name: 'Attacker',
          },
        },
      },
    );
    expect(wrongSubTrip.googleVerifyParam).toBe('mismatch');

    // Verify B CANNOT access exam questions, answers, or review!
    await agentB.get('/api/v1/auth/me').expect(401);
    await agentB.get(`/api/v1/attempts/${attemptId}`).expect(401);
    await agentB.get(`/api/v1/attempts/${attemptId}/questions`).expect(401);
    await agentB.get(`/api/v1/attempts/${attemptId}/review`).expect(401);

    // Verify A is 100% undisturbed: can read, save Q2, advance all sections, and finish/submit!
    const q2Id = stateA.paper.questions[1].id as string;
    const save2 = await agentA
      .patch(`/api/v1/attempts/${attemptId}/answers`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authA.csrfToken)
      .set('X-Attempt-Control-Version', String(stateA.controlVersion ?? 1))
      .send({
        baseRevision: stateA.revision,
        changes: { [q2Id]: { value: 'B', flagged: true } },
      })
      .expect(200);
    stateA.revision = save2.body.revision;

    // Advance Section 1 -> 2 -> 3 -> DONE (SUBMITTED)
    await advanceA(); // S1 ANSWER -> S2 INTRO
    await advanceA(); // S2 INTRO -> S2 ANSWER
    await advanceA(); // S2 ANSWER -> S3 INTRO
    await advanceA(); // S3 INTRO -> S3 ANSWER
    await advanceA(); // S3 ANSWER -> DONE (SUBMITTED)
    expect(stateA.status).toBe('SUBMITTED');

    const resultA = await agentA.get(`/api/v1/attempts/${attemptId}/result`).expect(200);
    expect(resultA.body.status).toBe('SUBMITTED');
    expect(resultA.body.completed).toBeGreaterThanOrEqual(2);
  }, 30_000);

  // =========================================================================
  // CA 2: A đang thi, B xác minh Google thành công nhưng chưa được duyệt
  //       -> B chỉ thấy trạng thái chờ duyệt, A tiếp tục làm bài bình thường
  // =========================================================================
  it('Ca 2: Device B passing Google verify while A is in SIMULATION only sees PENDING approval while A keeps working', async () => {
    const studentA = await fixtures.createStudent({ suffix: 'ca2-stu' });
    const agentA = client();
    const authA = await loginStudentFull(agentA, oidc, studentA, ORIGIN, {
      deviceLabel: 'Device A Ca2',
    });
    expect(isAuthenticatedResponse(authA)).toBe(true);
    if (!isAuthenticatedResponse(authA)) return;

    const attemptId = await startExamAttempt(
      agentA,
      authA.csrfToken,
      ORIGIN,
      'vsat-toan-illustration-2026',
      'SIMULATION',
    );
    const activeA = (await agentA.get(`/api/v1/attempts/${attemptId}`).expect(200)).body;
    const q1Id = activeA.paper.questions[0].id as string;

    // Device B passes real Google OIDC verify with A's exact sub
    const agentB = client();
    const afterVerifyB = await loginStudentFull(agentB, oidc, studentA, ORIGIN, {
      deviceLabel: 'Device B Ca2',
    });
    expect(isChallengeResponse(afterVerifyB)).toBe(true);
    if (!isChallengeResponse(afterVerifyB)) return;
    expect(afterVerifyB.nextAction).toBe('REQUIRE_EXAM_TRANSFER_APPROVAL');
    expect(afterVerifyB.activeExamTransfer?.attemptId).toBe(attemptId);
    expect(afterVerifyB.activeExamTransfer?.transferStatus).toBe('NONE');

    // B submits transfer request -> PENDING
    const reqTransferRes = await agentB
      .post(`/api/v1/auth/challenges/${afterVerifyB.challengeId}/request-exam-transfer`)
      .set('Origin', ORIGIN)
      .send({ reason: 'Máy tính A bị sập nguồn giữa giờ thi' })
      .expect(201);
    expect(reqTransferRes.body.nextAction).toBe('REQUIRE_EXAM_TRANSFER_APPROVAL');
    expect(reqTransferRes.body.activeExamTransfer.transferStatus).toBe('PENDING');
    expect(reqTransferRes.body.activeExamTransfer.transferRequestId).toBeTruthy();

    // B polls challenge -> only sees PENDING status (zero questions / answer keys / session)
    const polledB = await agentB
      .get(`/api/v1/auth/challenges/${afterVerifyB.challengeId}`)
      .expect(200);
    expect(polledB.body.nextAction).toBe('REQUIRE_EXAM_TRANSFER_APPROVAL');
    expect(polledB.body.activeExamTransfer.transferStatus).toBe('PENDING');
    expect(JSON.stringify(polledB.body)).not.toMatch(/answerKey|questions|paper/);

    // B trying to bypass approval via /complete stays blocked on PENDING
    const bypassAttemptB = await agentB
      .post(`/api/v1/auth/challenges/${afterVerifyB.challengeId}/complete`)
      .set('Origin', ORIGIN)
      .send({})
      .expect(201);
    expect(bypassAttemptB.body.status).toBe('CHALLENGE_REQUIRED');
    expect(bypassAttemptB.body.nextAction).toBe('REQUIRE_EXAM_TRANSFER_APPROVAL');
    expect(bypassAttemptB.body.activeExamTransfer.transferStatus).toBe('PENDING');

    // B still unauthenticated and cannot read exam
    await agentB.get('/api/v1/auth/me').expect(401);
    await agentB.get(`/api/v1/attempts/${attemptId}`).expect(401);

    // Device A continues saving answers without any interruption
    await agentA
      .patch(`/api/v1/attempts/${attemptId}/answers`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authA.csrfToken)
      .set('X-Attempt-Control-Version', String(activeA.controlVersion ?? 1))
      .send({
        baseRevision: activeA.revision,
        changes: { [q1Id]: { value: [true, false, true, false], flagged: false } },
      })
      .expect(200);
  }, 30_000);

  // =========================================================================
  // CA 4: Giáo viên ngoài lớp duyệt, đơn hết hạn, hoặc đơn dùng lại
  //       -> từ chối + ghi AuditLog tương ứng
  // =========================================================================
  it('Ca 4: Rejects out-of-scope teacher, expired transfer request, and reused transfer request with required AuditLog events', async () => {
    const studentA = await fixtures.createStudent({ suffix: 'ca4-stu' });
    const teacherInClass = await fixtures.createTeacher({ suffix: 'ca4-t-in' });
    const teacherOutClass = await fixtures.createTeacher({ suffix: 'ca4-t-out' });

    await fixtures.createOnlineClass({
      suffix: 'ca4-c1',
      teacherIds: [teacherInClass.id],
      studentIds: [studentA.id],
    });
    await fixtures.createOnlineClass({
      suffix: 'ca4-c2',
      teacherIds: [teacherOutClass.id],
      studentIds: [],
    });

    // A logs in and starts SIMULATION
    const agentA = client();
    const authA = await loginStudentFull(agentA, oidc, studentA, ORIGIN, {
      deviceLabel: 'Device A Ca4',
    });
    if (!isAuthenticatedResponse(authA)) throw new Error('Expected A authenticated');
    const attemptId = await startExamAttempt(agentA, authA.csrfToken, ORIGIN);

    // B verifies Google and creates transfer request #1
    const agentB = client();
    const chB = await loginStudentFull(agentB, oidc, studentA, ORIGIN, {
      deviceLabel: 'Device B Ca4',
    });
    if (!isChallengeResponse(chB)) throw new Error('Expected B challenge');
    const tr1 = await agentB
      .post(`/api/v1/auth/challenges/${chB.challengeId}/request-exam-transfer`)
      .set('Origin', ORIGIN)
      .send({ reason: 'Chuyển sang laptop dự phòng do hết pin' })
      .expect(201);
    const requestId1 = tr1.body.activeExamTransfer.transferRequestId as string;

    // 4a: Teacher OUTSIDE A's class cannot see or approve the transfer -> 403 + EXAM_TRANSFER_DENIED_SCOPE
    const agentOut = client();
    const authOut = await loginStaff(agentOut, teacherOutClass, ORIGIN);
    const outList = await agentOut
      .get('/api/v1/admin/security/transfer-requests?status=PENDING')
      .expect(200);
    expect(
      (outList.body.items as Array<{ id: string }>).some((item) => item.id === requestId1),
    ).toBe(false);

    await agentOut
      .post(`/api/v1/admin/security/transfer-requests/${requestId1}/approve`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authOut.csrfToken)
      .send({ note: 'Cố duyệt ngoài lớp' })
      .expect(403);

    const scopeAudit = await db.auditLog.findFirst({
      where: {
        userId: teacherOutClass.id,
        event: 'EXAM_TRANSFER_DENIED_SCOPE',
        resourceId: requestId1,
      },
    });
    expect(scopeAudit).not.toBeNull();

    // 4b: Expired transfer request -> 409 EXAM_TRANSFER_EXPIRED + EXAM_TRANSFER_DENIED_EXPIRED
    await db.examTransferRequest.update({
      where: { id: requestId1 },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    const agentIn = client();
    const authIn = await loginStaff(agentIn, teacherInClass, ORIGIN);
    const expiredRes = await agentIn
      .post(`/api/v1/admin/security/transfer-requests/${requestId1}/approve`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authIn.csrfToken)
      .send({ note: 'Duyệt đơn hết hạn' })
      .expect(409);
    expect(expiredRes.body.error.code).toBe('EXAM_TRANSFER_EXPIRED');

    const expiredAudit = await db.auditLog.findFirst({
      where: {
        userId: teacherInClass.id,
        event: 'EXAM_TRANSFER_DENIED_EXPIRED',
        resourceId: requestId1,
      },
    });
    expect(expiredAudit).not.toBeNull();

    // 4c: Create fresh transfer request #2, approve once, then attempt reuse -> 409 EXAM_TRANSFER_ALREADY_USED + EXAM_TRANSFER_DENIED_REUSED
    const tr2 = await agentB
      .post(`/api/v1/auth/challenges/${chB.challengeId}/request-exam-transfer`)
      .set('Origin', ORIGIN)
      .send({ reason: 'Gửi lại đơn chuyển máy mới hợp lệ' })
      .expect(201);
    const requestId2 = tr2.body.activeExamTransfer.transferRequestId as string;
    expect(requestId2).not.toBe(requestId1);

    await agentIn
      .post(`/api/v1/admin/security/transfer-requests/${requestId2}/approve`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authIn.csrfToken)
      .send({ note: 'Duyệt hợp lệ lần đầu' })
      .expect(201);

    // Re-approving the already-approved request must fail with 409 + EXAM_TRANSFER_DENIED_REUSED
    const reuseRes = await agentIn
      .post(`/api/v1/admin/security/transfer-requests/${requestId2}/approve`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authIn.csrfToken)
      .send({ note: 'Duyệt lặp lại' })
      .expect(409);
    expect(reuseRes.body.error.code).toBe('EXAM_TRANSFER_ALREADY_USED');

    const reusedAudit = await db.auditLog.findFirst({
      where: {
        userId: teacherInClass.id,
        event: 'EXAM_TRANSFER_DENIED_REUSED',
        resourceId: requestId2,
      },
    });
    expect(reusedAudit).not.toBeNull();

    // Ensure attempt is still bound to A because B never consumed requestId2 yet
    const attemptRow = await db.examAttempt.findUniqueOrThrow({ where: { id: attemptId } });
    expect(attemptRow.status).toBe('IN_PROGRESS');
  }, 30_000);

  // =========================================================================
  // CA 9: Máy thứ 3, hết hạn mức 2 lần/30 ngày, cookie bị xóa, máy dùng chung
  //       -> chính sách có hiệu lực, hướng khôi phục rõ, không tự tin cậy máy mới
  // =========================================================================
  it('Ca 9: Enforces 2 trusted devices, 2 self-replacements/30d quota, cookie wipe re-verification, and shared-device non-persistence', async () => {
    const student = await fixtures.createStudent({ suffix: 'ca9-stu' });

    // Device 1 registers cleanly
    const dev1 = client();
    const auth1 = await loginStudentFull(dev1, oidc, student, ORIGIN, {
      deviceLabel: 'Laptop 1',
      autoConfirmTakeover: true,
    });
    expect(isAuthenticatedResponse(auth1)).toBe(true);
    const dev1Id = isAuthenticatedResponse(auth1) ? auth1.deviceId! : '';
    expect(dev1Id).toBeTruthy();

    // Device 2 registers cleanly (takes slot 2 of 2)
    const dev2 = client();
    const auth2 = await loginStudentFull(dev2, oidc, student, ORIGIN, {
      deviceLabel: 'Laptop 2',
      autoConfirmTakeover: true,
    });
    expect(isAuthenticatedResponse(auth2)).toBe(true);
    const dev2Id = isAuthenticatedResponse(auth2) ? auth2.deviceId! : '';
    expect(dev2Id).toBeTruthy();
    expect(dev2Id).not.toBe(dev1Id);

    // Device 3 logs in -> hits 2-device limit -> REQUIRE_DEVICE_REPLACE (remaining: 2)
    const dev3 = client();
    const ch3 = await loginStudentFull(dev3, oidc, student, ORIGIN, {
      deviceLabel: 'Laptop 3',
    });
    expect(isChallengeResponse(ch3)).toBe(true);
    if (!isChallengeResponse(ch3)) return;
    expect(ch3.nextAction).toBe('REQUIRE_DEVICE_REPLACE');
    expect(ch3.deviceChangeQuota).toMatchObject({
      used: 0,
      limit: 2,
      windowDays: 30,
      remaining: 2,
    });
    expect(ch3.trustedDevices).toHaveLength(2);

    // Replacement #1: Device 3 replaces Device 1
    let res3 = await dev3
      .post(`/api/v1/auth/challenges/${ch3.challengeId}/replace-device`)
      .set('Origin', ORIGIN)
      .send({ revokeDeviceId: dev1Id })
      .expect(201);
    if (res3.body.nextAction === 'REQUIRE_SESSION_TAKEOVER_CONFIRM') {
      res3 = await dev3
        .post(`/api/v1/auth/challenges/${ch3.challengeId}/confirm-takeover`)
        .set('Origin', ORIGIN)
        .send({})
        .expect(201);
    }
    expect(isAuthenticatedResponse(res3.body)).toBe(true);

    // Device 4 logs in -> REQUIRE_DEVICE_REPLACE (used: 1, remaining: 1) -> Replacement #2 replaces Device 2
    const dev4 = client();
    const ch4 = await loginStudentFull(dev4, oidc, student, ORIGIN, {
      deviceLabel: 'Laptop 4',
    });
    expect(isChallengeResponse(ch4)).toBe(true);
    if (!isChallengeResponse(ch4)) return;
    expect(ch4.nextAction).toBe('REQUIRE_DEVICE_REPLACE');
    expect(ch4.deviceChangeQuota).toMatchObject({ used: 1, limit: 2, remaining: 1 });

    let res4 = await dev4
      .post(`/api/v1/auth/challenges/${ch4.challengeId}/replace-device`)
      .set('Origin', ORIGIN)
      .send({ revokeDeviceId: dev2Id })
      .expect(201);
    if (res4.body.nextAction === 'REQUIRE_SESSION_TAKEOVER_CONFIRM') {
      res4 = await dev4
        .post(`/api/v1/auth/challenges/${ch4.challengeId}/confirm-takeover`)
        .set('Origin', ORIGIN)
        .send({})
        .expect(201);
    }
    expect(isAuthenticatedResponse(res4.body)).toBe(true);

    // Device 5 logs in -> quota exhausted (2/2 used in 30d) -> REQUIRE_ADMIN_RECOVERY + DEVICE_CHANGE_QUOTA_EXCEEDED
    const dev5 = client();
    const ch5 = await loginStudentFull(dev5, oidc, student, ORIGIN, {
      deviceLabel: 'Laptop 5',
    });
    expect(isChallengeResponse(ch5)).toBe(true);
    if (!isChallengeResponse(ch5)) return;
    expect(ch5.nextAction).toBe('REQUIRE_ADMIN_RECOVERY');
    expect(ch5.errorCode).toBe('DEVICE_CHANGE_QUOTA_EXCEEDED');
    expect(ch5.deviceChangeQuota).toMatchObject({ used: 2, limit: 2, remaining: 0 });
    expect(ch5.message).toMatch(/quản trị viên|giáo viên/i);

    // Cookie cleared: brand-new agent without exam_device cookie MUST NOT auto-trust; requires Google verify!
    const wipedBrowser = client();
    const wipedLogin = await postLogin(wipedBrowser, ORIGIN, {
      username: student.username,
      password: student.password,
      deviceLabel: 'Wiped Cookie Browser',
    });
    expect(isChallengeResponse(wipedLogin.response)).toBe(true);
    expect((wipedLogin.response as AuthChallengeResponse).nextAction).toBe('REQUIRE_GOOGLE_VERIFY');

    // Shared device (`sharedDevice: true`): requires Google verify, succeeds WITHOUT registering a trusted device or exam_device cookie!
    const sharedBrowser = client();
    const sharedInit = await postLogin(sharedBrowser, ORIGIN, {
      username: student.username,
      password: student.password,
      sharedDevice: true,
      deviceLabel: 'Máy phòng net',
    });
    expect(isChallengeResponse(sharedInit.response)).toBe(true);
    const sharedChallenge = sharedInit.response as AuthChallengeResponse;
    expect(sharedChallenge.nextAction).toBe('REQUIRE_GOOGLE_VERIFY');
    expect(sharedChallenge.sharedDevice).toBe(true);

    const sharedTrip = await performGoogleChallengeVerify(
      sharedBrowser,
      oidc,
      sharedChallenge.challengeId,
      ORIGIN,
      {
        behavior: {
          outcome: 'approve',
          user: {
            sub: student.googleAccountId!,
            email: student.googleEmail!,
            emailVerified: true,
            name: student.fullName,
          },
        },
      },
    );
    expect(sharedTrip.googleVerifyParam).toBe('ok');

    let sharedDone = await sharedBrowser
      .post(`/api/v1/auth/challenges/${sharedChallenge.challengeId}/complete`)
      .set('Origin', ORIGIN)
      .send({})
      .expect(201);
    if (sharedDone.body.nextAction === 'REQUIRE_SESSION_TAKEOVER_CONFIRM') {
      sharedDone = await sharedBrowser
        .post(`/api/v1/auth/challenges/${sharedChallenge.challengeId}/confirm-takeover`)
        .set('Origin', ORIGIN)
        .send({})
        .expect(201);
    }
    expect(isAuthenticatedResponse(sharedDone.body)).toBe(true);
    expect(sharedDone.body.sharedDevice).toBe(true);
    expect(sharedDone.body.deviceId).toBeNull();
    expect(findSetCookie(sharedDone.headers['set-cookie'], 'exam_device')).toBeUndefined();

    // Confirm overview shows sharedDevice=true and active primary trusted devices remain strictly 2!
    const overviewRes = await sharedBrowser.get('/api/v1/security/overview').expect(200);
    const overview = overviewRes.body as StudentSecurityOverview;
    expect(overview.sharedDevice).toBe(true);
    expect(overview.currentDeviceId).toBeNull();
    expect(overview.devices.filter((d) => d.status === 'ACTIVE' && !d.isSharedDevice)).toHaveLength(
      2,
    );
  }, 30_000);

  // =========================================================================
  // CA 10: Google sai định danh (sub khác), challenge hết hạn/dùng lại, Redis gián đoạn
  //        -> không cấp quyền trái phép, không mất phiên hợp lệ
  // =========================================================================
  it('Ca 10: Rejects wrong Google sub without overwriting linkage, rejects expired/replayed challenges & bad RS256, and survives real Redis outage', async () => {
    const student = await fixtures.createStudent({ suffix: 'ca10-stu' });
    const origSub = student.googleAccountId!;
    const origEmail = student.googleEmail!;

    // 10a: Device A logs in normally and starts an active SIMULATION exam
    const agentA = client();
    const authA = await loginStudentFull(agentA, oidc, student, ORIGIN, {
      deviceLabel: 'Device A Ca10',
    });
    if (!isAuthenticatedResponse(authA)) throw new Error('Expected A authenticated');
    const attemptId = await startExamAttempt(agentA, authA.csrfToken, ORIGIN);
    const activeA = (await agentA.get(`/api/v1/attempts/${attemptId}`).expect(200)).body;
    const q1Id = activeA.paper.questions[0].id as string;

    // 10b: Wrong Google sub -> GOOGLE_REVERIFY_MISMATCH, NEVER overwrites user.googleAccountId/googleEmail!
    const agentBad = client();
    const badLogin = await postLogin(agentBad, ORIGIN, {
      username: student.username,
      password: student.password,
    });
    const badCh = badLogin.response as AuthChallengeResponse;
    const badTrip = await performGoogleChallengeVerify(agentBad, oidc, badCh.challengeId, ORIGIN, {
      behavior: {
        outcome: 'approve',
        user: {
          sub: 'different-google-sub-xyz',
          email: 'different@evil.test',
          emailVerified: true,
        },
      },
    });
    expect(badTrip.googleVerifyParam).toBe('mismatch');

    const dbUserAfter = await db.user.findUniqueOrThrow({ where: { id: student.id } });
    expect(dbUserAfter.googleAccountId).toBe(origSub);
    expect(dbUserAfter.googleEmail).toBe(origEmail);

    const mismatchLog = await db.auditLog.findFirst({
      where: {
        userId: student.id,
        event: 'GOOGLE_REVERIFY_MISMATCH',
        resourceId: badCh.challengeId,
      },
    });
    expect(mismatchLog).not.toBeNull();

    // 10c: Tampered RS256 signature & unknown JWKS kid both fail cryptographic verification
    const tamperedTrip = await performGoogleChallengeVerify(
      agentBad,
      oidc,
      badCh.challengeId,
      ORIGIN,
      { behavior: { outcome: 'approve', tamperSignature: true } },
    );
    expect(tamperedTrip.googleVerifyParam).toBe('error');

    const rogueTrip = await performGoogleChallengeVerify(
      agentBad,
      oidc,
      badCh.challengeId,
      ORIGIN,
      {
        behavior: { outcome: 'approve', signWithUnknownKey: true },
      },
    );
    expect(rogueTrip.googleVerifyParam).toBe('error');

    // 10d: Expired challenge -> 401 CHALLENGE_EXPIRED
    await db.authChallenge.update({
      where: { id: badCh.challengeId },
      data: { expiresAt: new Date(Date.now() - 10_000) },
    });
    const expPoll = await agentBad.get(`/api/v1/auth/challenges/${badCh.challengeId}`).expect(401);
    expect(expPoll.body.error.code).toBe('CHALLENGE_EXPIRED');
    const expComplete = await agentBad
      .post(`/api/v1/auth/challenges/${badCh.challengeId}/complete`)
      .set('Origin', ORIGIN)
      .send({})
      .expect(401);
    expect(expComplete.body.error.code).toBe('CHALLENGE_EXPIRED');

    // 10e: Replaying an already-CONSUMED challenge -> 401 CHALLENGE_EXPIRED
    const freshStudent = await fixtures.createStudent({ suffix: 'ca10-replay' });
    const agentReplay = client();
    const replayInit = await postLogin(agentReplay, ORIGIN, {
      username: freshStudent.username,
      password: freshStudent.password,
    });
    const replayCh = replayInit.response as AuthChallengeResponse;
    await performGoogleChallengeVerify(agentReplay, oidc, replayCh.challengeId, ORIGIN, {
      behavior: {
        outcome: 'approve',
        user: {
          sub: freshStudent.googleAccountId!,
          email: freshStudent.googleEmail!,
          emailVerified: true,
        },
      },
    });
    await agentReplay
      .post(`/api/v1/auth/challenges/${replayCh.challengeId}/complete`)
      .set('Origin', ORIGIN)
      .send({})
      .expect(201);
    // Second complete attempt on the same challenge MUST fail!
    const replayAgain = await agentReplay
      .post(`/api/v1/auth/challenges/${replayCh.challengeId}/complete`)
      .set('Origin', ORIGIN)
      .send({})
      .expect(401);
    expect(replayAgain.body.error.code).toBe('CHALLENGE_EXPIRED');

    // 10f: REAL Redis outage via AntiShareRedisProxy!
    // First prove real Redis traffic flows through our proxy
    const healthyHit = await rateLimitService.consume({
      scope: `ca10-probe-${fixtures.runId}`,
      userId: student.id,
      ip: '198.51.100.12',
      accountLimit: 10,
      windowSeconds: 60,
    });
    expect(healthyHit.allowed).toBe(true);
    expect(healthyHit.backend).toBe('redis');
    expect(redisProxy.getStats().bytesToUpstream).toBeGreaterThan(0);

    // Cut Redis suddenly (REFUSE + RESET)
    redisProxy.setMode('REFUSE');

    // SecurityRateLimitService degrades cleanly to bounded memory (does NOT crash or allow unlimited bypass)
    const degraded1 = await rateLimitService.consume({
      scope: `ca10-outage-${fixtures.runId}`,
      userId: student.id,
      ip: '198.51.100.12',
      accountLimit: 1,
      windowSeconds: 60,
    });
    const degraded2 = await rateLimitService.consume({
      scope: `ca10-outage-${fixtures.runId}`,
      userId: student.id,
      ip: '198.51.100.12',
      accountLimit: 1,
      windowSeconds: 60,
    });
    expect(degraded1.backend).toBe('memory');
    expect(degraded1.allowed).toBe(true);
    expect(degraded2.allowed).toBe(false);

    // During Redis outage: A's valid exam session remains 100% alive (reads, heartbeats, saves)!
    await agentA.get('/api/v1/auth/me').expect(200);
    await agentA
      .post(`/api/v1/attempts/${attemptId}/heartbeat`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authA.csrfToken)
      .send({ controlVersion: activeA.controlVersion ?? 1, tabVisible: true })
      .expect(201);
    await agentA
      .patch(`/api/v1/attempts/${attemptId}/answers`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authA.csrfToken)
      .set('X-Attempt-Control-Version', String(activeA.controlVersion ?? 1))
      .send({
        baseRevision: activeA.revision,
        changes: { [q1Id]: { value: [true, true, false, false], flagged: false } },
      })
      .expect(200);

    // During Redis outage: B STILL cannot gain unauthorized access with wrong sub!
    const agentDuringOutage = client();
    const outLogin = await postLogin(agentDuringOutage, ORIGIN, {
      username: student.username,
      password: student.password,
    });
    const outCh = outLogin.response as AuthChallengeResponse;
    const outTrip = await performGoogleChallengeVerify(
      agentDuringOutage,
      oidc,
      outCh.challengeId,
      ORIGIN,
      {
        behavior: {
          outcome: 'approve',
          user: { sub: 'wrong-sub-during-outage', email: 'wrong@evil.test', emailVerified: true },
        },
      },
    );
    expect(outTrip.googleVerifyParam).toBe('mismatch');
    await agentDuringOutage.get(`/api/v1/attempts/${attemptId}`).expect(401);

    // Restore Redis and verify recovery
    redisProxy.setMode('PASS_THROUGH');
    await agentA.get(`/api/v1/attempts/${attemptId}`).expect(200);
  }, 30_000);

  // =========================================================================
  // CA 11: Tài khoản tạm, học sinh cũ / dữ liệu trước migration, giáo viên, admin
  //        -> onboarding & phân quyền đúng, không khóa hàng loạt hay mất bài
  // =========================================================================
  it('Ca 11: Handles temp student onboarding, legacy pre-migration attempt auto-bind vs hijack block, and teacher/admin RBAC', async () => {
    // 11a: Temp student (mustChangePassword=true, googleAccountId=null) logs in via onboarding exemption
    const tempStu = await fixtures.createTempStudent({ suffix: 'ca11-temp' });
    const agentTemp = client();
    const tempLogin = await postLogin(agentTemp, ORIGIN, {
      username: tempStu.username,
      password: tempStu.password,
    });
    expect(tempLogin.status).toBe(201);
    expect(isAuthenticatedResponse(tempLogin.response)).toBe(true);
    if (!isAuthenticatedResponse(tempLogin.response)) return;
    expect(tempLogin.response.user.mustChangePassword).toBe(true);

    // Temp student is still forced to change password before accessing exams
    await agentTemp.get('/api/v1/exams').expect(403);
    const changedPw = await agentTemp
      .post('/api/v1/auth/change-password')
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', tempLogin.response.csrfToken)
      .send({
        currentPassword: tempStu.password,
        newPassword: `NewSecure#${fixtures.runId}!`,
      })
      .expect(201);
    expect(changedPw.body.user.mustChangePassword).toBe(false);

    // 11b: Legacy pre-migration student & pre-migration attempt (boundDeviceId=null, boundSessionId=null)
    const legacyStu = await fixtures.createLegacyStudent({ suffix: 'ca11-legacy' });
    const agentLegacyOrig = client();
    const authLegacy = await loginStudentFull(agentLegacyOrig, oidc, legacyStu, ORIGIN, {
      deviceLabel: 'Legacy Original Device',
      ip: '198.51.100.21',
    });
    if (!isAuthenticatedResponse(authLegacy)) throw new Error('Expected legacy login');

    const legacyAttemptId = await startExamAttempt(agentLegacyOrig, authLegacy.csrfToken, ORIGIN);
    // Simulate pre-migration state: null out boundSessionId & boundDeviceId, while startedAt is >= session.createdAt
    await db.examAttempt.update({
      where: { id: legacyAttemptId },
      data: { boundSessionId: null, boundDeviceId: null },
    });

    // Original session (created before attempt started) can read & auto-bind smoothly without losing attempt!
    const legacyRead = await agentLegacyOrig.get(`/api/v1/attempts/${legacyAttemptId}`).expect(200);
    const qId = legacyRead.body.paper.questions[0].id as string;
    await agentLegacyOrig
      .patch(`/api/v1/attempts/${legacyAttemptId}/answers`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authLegacy.csrfToken)
      .send({
        baseRevision: legacyRead.body.revision,
        changes: { [qId]: { value: [true, false, false, false], flagged: false } },
      })
      .expect(200);

    // Now test hijack attempt: create a second legacy student whose pre-migration attempt has
    // boundSessionId=null, boundDeviceId=null, and startedAt 10 minutes in the past BEFORE a brand-new session!
    const legacyHijackStu = await fixtures.createLegacyStudent({ suffix: 'ca11-hijack' });
    const version = await db.examVersion.findFirstOrThrow({
      where: { examId: 'vsat-toan-illustration-2026' },
    });
    const oldStartedAt = new Date(Date.now() - 10 * 60_000);
    const preMigrationAttempt = await db.examAttempt.create({
      data: {
        userId: legacyHijackStu.id,
        versionId: version.id,
        startKey: randomUUID(),
        mode: 'SIMULATION',
        status: 'IN_PROGRESS',
        startedAt: oldStartedAt,
        deadline: new Date(Date.now() + 60 * 60_000),
        boundSessionId: null,
        boundDeviceId: null,
      },
    });
    // Brand-new untrusted device B tries logging in -> exam lock detects active SIMULATION -> CANNOT auto-takeover!
    const agentNewDevice = client();
    const newDevRes = await loginStudentFull(agentNewDevice, oidc, legacyHijackStu, ORIGIN, {
      deviceLabel: 'New Device Trying Hijack',
      ip: '198.51.100.22',
    });
    expect(isChallengeResponse(newDevRes)).toBe(true);
    if (isChallengeResponse(newDevRes)) {
      expect(newDevRes.nextAction).toBe('REQUIRE_EXAM_TRANSFER_APPROVAL');
      expect(newDevRes.activeExamTransfer?.attemptId).toBe(preMigrationAttempt.id);
    }

    // 11c: Teacher & Admin authenticate cleanly without student device lockouts and have strict RBAC boundaries
    const teacher = await fixtures.createTeacher({ suffix: 'ca11-teacher' });
    const admin = await fixtures.createAdmin({ suffix: 'ca11-admin' });

    const agentTeacher = client();
    await loginStaff(agentTeacher, teacher, ORIGIN);
    await agentTeacher.get('/api/v1/admin/security/overview').expect(200);
    await agentTeacher.get('/api/v1/admin/security/transfer-requests').expect(200);
    // Teacher MUST receive 403 on Admin-only endpoints
    await agentTeacher.get('/api/v1/admin/security/sessions').expect(403);
    await agentTeacher.get('/api/v1/admin/security/policy').expect(403);
    await agentTeacher.get('/api/v1/admin/security/google-email-audit').expect(403);

    const agentAdmin = client();
    await loginStaff(agentAdmin, admin, ORIGIN);
    await agentAdmin.get('/api/v1/admin/security/overview').expect(200);
    await agentAdmin.get('/api/v1/admin/security/sessions').expect(200);
    await agentAdmin.get('/api/v1/admin/security/policy').expect(200);
    await agentAdmin.get('/api/v1/admin/security/google-email-audit').expect(200);
  }, 30_000);
});
