import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type {
  AuthChallengeResponse,
  GoogleEmailAuditResponse,
  WatermarkLookupResult,
} from '../../packages/types/src/index';
import {
  AntiShareFixtureContext,
  applyEnvOverrides,
  assertSafeTestDatabaseUrl,
  defaultAntiShareEnvFlags,
  generateTotpCode,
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
import { AntiShareOidcMockServer, createBarrier } from '../helpers/anti-share-oidc-mock';

const requireApi = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { createApp } = requireApi(
  './dist/apps/api/src/main.js',
) as typeof import('../../apps/api/src/main.ts');
const { DbService } = requireApi(
  './dist/apps/api/src/common/db.service.js',
) as typeof import('../../apps/api/src/common/db.service.ts');

const ORIGIN = process.env.WEB_ORIGIN ?? 'http://localhost:3000';

describe('Anti-Share Integration: Race Re-check, Valid Transfer, Resilience, Expiry & Full Regression (Ca 3, 5, 7, 8, 12)', () => {
  let app: Awaited<ReturnType<typeof createApp>>;
  let db: InstanceType<typeof DbService>;
  let fixtures: AntiShareFixtureContext;
  let oidc: AntiShareOidcMockServer;
  let envSnap: EnvSnapshot;

  function client() {
    return request.agent(app.getHttpServer());
  }

  beforeAll(async () => {
    assertSafeTestDatabaseUrl();
    oidc = new AntiShareOidcMockServer();
    await oidc.start();

    envSnap = applyEnvOverrides({
      ...defaultAntiShareEnvFlags({
        ANTI_SHARE_ADMIN_MFA_ENABLED: 'true',
        ANTI_SHARE_WATERMARK_ENABLED: 'true',
      }),
      ...oidc.getEnvOverrides({
        redirectUri: 'http://127.0.0.1:4000/api/v1/admin/google/callback',
      }),
      REDIS_URL: process.env.REDIS_URL || 'redis://127.0.0.1:56389',
      WEB_ORIGIN: ORIGIN,
    });

    app = await createApp();
    await app.init();
    db = app.get(DbService);
    fixtures = new AntiShareFixtureContext(db as never);
  }, 30_000);

  afterEach(() => {
    oidc.reset();
  });

  afterAll(async () => {
    try {
      await fixtures?.cleanup();
    } finally {
      await app?.close();
      await oidc?.close();
      envSnap?.restore();
    }
  }, 30_000);

  // =========================================================================
  // CA 3: A bắt đầu thi giữa lúc B đang xác minh và B hoàn tất đăng nhập
  //       -> re-check trong giao dịch, không ngắt bài của A
  // =========================================================================
  it('Ca 3: Re-checks active exam inside transaction when A starts exam mid-OIDC or before B confirms takeover, never interrupting A', async () => {
    // Sub-case 3a: A starts SIMULATION while B's OIDC /token exchange is literally mid-flight (barrier)
    const stu3a = await fixtures.createStudent({ suffix: 'ca3a-stu' });
    const agentA = client();
    const authA = await loginStudentFull(agentA, oidc, stu3a, ORIGIN, {
      deviceLabel: 'Device A Ca3a',
    });
    if (!isAuthenticatedResponse(authA)) throw new Error('Expected A authenticated');

    // A has NOT started an exam yet. B initiates login -> REQUIRE_GOOGLE_VERIFY
    const agentB = client();
    const loginB = await postLogin(agentB, ORIGIN, {
      username: stu3a.username,
      password: stu3a.password,
      deviceLabel: 'Device B Ca3a',
    });
    const chB = loginB.response as AuthChallengeResponse;
    expect(chB.nextAction).toBe('REQUIRE_GOOGLE_VERIFY');

    // Install deterministic barrier on OIDC /token exchange
    const tokenBarrier = createBarrier();
    const verifyPromise = performGoogleChallengeVerify(agentB, oidc, chB.challengeId, ORIGIN, {
      behavior: {
        outcome: 'approve',
        user: {
          sub: stu3a.googleAccountId!,
          email: stu3a.googleEmail!,
          emailVerified: true,
          name: stu3a.fullName,
        },
        tokenExchangeBarrier: tokenBarrier,
      },
    });

    // Wait until B's callback is paused inside POST /token
    await tokenBarrier.arrived;

    // Right now, while B is mid-verification, A starts a SIMULATION attempt and saves Q1!
    const attemptIdA = await startExamAttempt(agentA, authA.csrfToken, ORIGIN);
    const activeA = (await agentA.get(`/api/v1/attempts/${attemptIdA}`).expect(200)).body;
    const q1Id = activeA.paper.questions[0].id as string;
    await agentA
      .patch(`/api/v1/attempts/${attemptIdA}/answers`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authA.csrfToken)
      .send({
        baseRevision: activeA.revision,
        changes: { [q1Id]: { value: [true, false, false, true], flagged: false } },
      })
      .expect(200);

    // Release B's OIDC token exchange -> B tries to complete challenge!
    tokenBarrier.release();
    const trip = await verifyPromise;
    expect(trip.googleVerifyParam).toBe('ok');

    const completeB = await agentB
      .post(`/api/v1/auth/challenges/${chB.challengeId}/complete`)
      .set('Origin', ORIGIN)
      .send({})
      .expect(201);
    expect(completeB.body.status).toBe('CHALLENGE_REQUIRED');
    expect(completeB.body.nextAction).toBe('REQUIRE_EXAM_TRANSFER_APPROVAL');
    expect(completeB.body.activeExamTransfer.attemptId).toBe(attemptIdA);

    // A MUST still be alive and able to save Q2!
    const q2Id = activeA.paper.questions[1].id as string;
    await agentA
      .patch(`/api/v1/attempts/${attemptIdA}/answers`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authA.csrfToken)
      .send({
        baseRevision: activeA.revision + 1,
        changes: { [q2Id]: { value: [false, true, false, false], flagged: false } },
      })
      .expect(200);

    // Sub-case 3b: B ALREADY reached REQUIRE_SESSION_TAKEOVER_CONFIRM before A started exam,
    //              then A starts SIMULATION, then B calls /confirm-takeover -> atomic TOCTOU guard blocks B!
    const stu3b = await fixtures.createStudent({ suffix: 'ca3b-stu' });
    const agentA2 = client();
    const authA2 = await loginStudentFull(agentA2, oidc, stu3b, ORIGIN, {
      deviceLabel: 'Device A Ca3b',
    });
    if (!isAuthenticatedResponse(authA2)) throw new Error('Expected A2 authenticated');

    const agentB2 = client();
    const chB2 = await loginStudentFull(agentB2, oidc, stu3b, ORIGIN, {
      deviceLabel: 'Device B Ca3b',
      autoConfirmTakeover: false,
    });
    expect(isChallengeResponse(chB2)).toBe(true);
    if (!isChallengeResponse(chB2)) return;
    expect(chB2.nextAction).toBe('REQUIRE_SESSION_TAKEOVER_CONFIRM');

    // Now A2 starts SIMULATION right before B2 clicks confirm-takeover!
    const attemptIdA2 = await startExamAttempt(agentA2, authA2.csrfToken, ORIGIN);

    const confirmRes = await agentB2
      .post(`/api/v1/auth/challenges/${chB2.challengeId}/confirm-takeover`)
      .set('Origin', ORIGIN)
      .send({})
      .expect(201);
    expect(confirmRes.body.status).toBe('CHALLENGE_REQUIRED');
    expect(confirmRes.body.nextAction).toBe('REQUIRE_EXAM_TRANSFER_APPROVAL');
    expect(confirmRes.body.activeExamTransfer.attemptId).toBe(attemptIdA2);

    // B2 has NO session; A2 continues uninterrupted!
    await agentB2.get('/api/v1/auth/me').expect(401);
    await agentA2.get(`/api/v1/attempts/${attemptIdA2}`).expect(200);
  }, 30_000);

  // =========================================================================
  // CA 5: Chuyển máy hợp lệ A -> B -> B nhận bản lưu mới nhất + thời hạn gốc;
  //       mọi yêu cầu save/advance/submit từ A (hoặc controlVersion cũ) bị từ chối (401/409)
  // =========================================================================
  it('Ca 5: Valid transfer A->B preserves latest answers and exact original deadline while rejecting stale writes from A and stale controlVersion with 409', async () => {
    const student = await fixtures.createStudent({ suffix: 'ca5-stu' });
    const teacher = await fixtures.createTeacher({ suffix: 'ca5-teacher' });
    await fixtures.createOnlineClass({
      suffix: 'ca5-class',
      teacherIds: [teacher.id],
      studentIds: [student.id],
    });

    // A logs in and starts QDA SIMULATION (has save + advance + submit!)
    const agentA = client();
    const authA = await loginStudentFull(agentA, oidc, student, ORIGIN, {
      deviceLabel: 'Device A Ca5',
    });
    if (!isAuthenticatedResponse(authA)) throw new Error('Expected A authenticated');

    const attemptId = await startExamAttempt(
      agentA,
      authA.csrfToken,
      ORIGIN,
      'qda-practice-2026-01',
      'SIMULATION',
    );
    let stateA = (await agentA.get(`/api/v1/attempts/${attemptId}`).expect(200)).body;
    expect(stateA.controlVersion).toBe(1);

    // Advance CHOICE -> INTRO -> Section 1 ANSWER
    stateA = (
      await agentA
        .post(`/api/v1/attempts/${attemptId}/advance`)
        .set('Origin', ORIGIN)
        .set('X-CSRF-Token', authA.csrfToken)
        .send({
          revision: stateA.revision,
          section: stateA.phase.section,
          stage: stateA.phase.stage,
          branch: stateA.choices[0].id,
          controlVersion: 1,
        })
        .expect(201)
    ).body;
    stateA = (
      await agentA
        .post(`/api/v1/attempts/${attemptId}/advance`)
        .set('Origin', ORIGIN)
        .set('X-CSRF-Token', authA.csrfToken)
        .send({
          revision: stateA.revision,
          section: stateA.phase.section,
          stage: stateA.phase.stage,
          controlVersion: 1,
        })
        .expect(201)
    ).body;

    const originalDeadline = stateA.deadline as string;
    const q1Id = stateA.paper.questions[0].id as string;
    const q2Id = stateA.paper.questions[1].id as string;

    const savedA = await agentA
      .patch(`/api/v1/attempts/${attemptId}/answers`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authA.csrfToken)
      .set('X-Attempt-Control-Version', '1')
      .send({
        baseRevision: stateA.revision,
        changes: {
          [q1Id]: { value: 'B', flagged: true },
          [q2Id]: { value: 'C', flagged: false },
        },
      })
      .expect(200);
    const latestRevBeforeTransfer = savedA.body.revision as number;

    // Device B verifies Google and requests exam transfer
    const agentB = client();
    const chB = await loginStudentFull(agentB, oidc, student, ORIGIN, {
      deviceLabel: 'Device B Ca5',
    });
    if (!isChallengeResponse(chB)) throw new Error('Expected B transfer challenge');
    expect(chB.nextAction).toBe('REQUIRE_EXAM_TRANSFER_APPROVAL');

    const reqTransfer = await agentB
      .post(`/api/v1/auth/challenges/${chB.challengeId}/request-exam-transfer`)
      .set('Origin', ORIGIN)
      .send({ reason: 'Máy A treo màn hình, xin chuyển sang máy B' })
      .expect(201);
    const transferRequestId = reqTransfer.body.activeExamTransfer.transferRequestId as string;

    // Teacher in class approves transfer
    const agentTeacher = client();
    const authTeacher = await loginStaff(agentTeacher, teacher, ORIGIN);
    await agentTeacher
      .post(`/api/v1/admin/security/transfer-requests/${transferRequestId}/approve`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authTeacher.csrfToken)
      .send({ note: 'Đã xác nhận sự cố máy A' })
      .expect(201);

    // B completes challenge and receives control!
    const completeB = await agentB
      .post(`/api/v1/auth/challenges/${chB.challengeId}/complete`)
      .set('Origin', ORIGIN)
      .send({})
      .expect(201);
    expect(isAuthenticatedResponse(completeB.body)).toBe(true);
    const csrfB = completeB.body.csrfToken as string;

    // Verify B receives EXACT latest saved answers, EXACT original deadline, and controlVersion === 2
    const stateB = (await agentB.get(`/api/v1/attempts/${attemptId}`).expect(200)).body;
    expect(stateB.deadline).toBe(originalDeadline);
    expect(stateB.revision).toBe(latestRevBeforeTransfer);
    expect(stateB.controlVersion).toBe(2);
    expect(stateB.transferNotice).toMatchObject({
      transferred: true,
      controlVersion: 2,
    });
    expect(stateB.answers[q1Id]).toEqual({ value: 'B', flagged: true });
    expect(stateB.answers[q2Id]).toEqual({ value: 'C', flagged: false });

    // ALL requests from old Device A (save, advance, submit) MUST be rejected!
    const aSaveAfter = await agentA
      .patch(`/api/v1/attempts/${attemptId}/answers`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authA.csrfToken)
      .set('X-Attempt-Control-Version', '1')
      .send({
        baseRevision: latestRevBeforeTransfer,
        changes: { [q1Id]: { value: 'D', flagged: false } },
      });
    expect([401, 409]).toContain(aSaveAfter.status);

    const aAdvanceAfter = await agentA
      .post(`/api/v1/attempts/${attemptId}/advance`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authA.csrfToken)
      .send({
        revision: latestRevBeforeTransfer,
        section: stateB.phase.section,
        stage: stateB.phase.stage,
        controlVersion: 1,
      });
    expect([401, 409]).toContain(aAdvanceAfter.status);

    const aSubmitAfter = await agentA
      .post(`/api/v1/attempts/${attemptId}/submit`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authA.csrfToken)
      .send({ idempotencyKey: randomUUID(), controlVersion: 1 });
    expect([401, 409]).toContain(aSubmitAfter.status);

    // Even using B's valid session with STALE controlVersion=1 (header or body) MUST fail 409 ATTEMPT_CONTROL_TRANSFERRED!
    const staleSave = await agentB
      .patch(`/api/v1/attempts/${attemptId}/answers`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', csrfB)
      .set('X-Attempt-Control-Version', '1')
      .send({
        baseRevision: latestRevBeforeTransfer,
        changes: { [q1Id]: { value: 'D', flagged: false } },
      })
      .expect(409);
    expect(staleSave.body.error.code).toBe('ATTEMPT_CONTROL_TRANSFERRED');

    const staleAdvance = await agentB
      .post(`/api/v1/attempts/${attemptId}/advance`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', csrfB)
      .send({
        revision: latestRevBeforeTransfer,
        section: stateB.phase.section,
        stage: stateB.phase.stage,
        controlVersion: 1,
      })
      .expect(409);
    expect(staleAdvance.body.error.code).toBe('ATTEMPT_CONTROL_TRANSFERRED');

    const staleSubmit = await agentB
      .post(`/api/v1/attempts/${attemptId}/submit`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', csrfB)
      .send({ idempotencyKey: randomUUID(), controlVersion: 1 })
      .expect(409);
    expect(staleSubmit.body.error.code).toBe('ATTEMPT_CONTROL_TRANSFERRED');

    // AuditLog MUST record EXAM_CONTROL_TRANSFERRED and EXAM_LOCK_VIOLATION
    const transferAudit = await db.auditLog.findFirst({
      where: { userId: student.id, event: 'EXAM_CONTROL_TRANSFERRED', resourceId: attemptId },
    });
    expect(transferAudit).not.toBeNull();
    const violationAudit = await db.auditLog.findFirst({
      where: { userId: student.id, event: 'EXAM_LOCK_VIOLATION', resourceId: attemptId },
    });
    expect(violationAudit).not.toBeNull();

    // Verify rejected writes did NOT alter Q1 answer in DB, and B with controlVersion=2 CAN save!
    const verifyAfter = (await agentB.get(`/api/v1/attempts/${attemptId}`).expect(200)).body;
    expect(verifyAfter.answers[q1Id]).toEqual({ value: 'B', flagged: true });

    await agentB
      .patch(`/api/v1/attempts/${attemptId}/answers`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', csrfB)
      .set('X-Attempt-Control-Version', '2')
      .send({
        baseRevision: latestRevBeforeTransfer,
        changes: { [q1Id]: { value: 'A', flagged: false } },
      })
      .expect(200);
  }, 30_000);

  // =========================================================================
  // CA 7: A mất mạng, đổi IP, tải lại, mở 2 tab, refresh token
  //       -> không mất nháp hợp lệ, không tự chuyển máy, không tự nộp trước hạn
  // =========================================================================
  it('Ca 7: IP change, reload, multi-tab event, offline/reconnect events, and token refresh preserve drafts without transfer or premature submission', async () => {
    const student = await fixtures.createStudent({ suffix: 'ca7-stu' });
    const agentA = client();
    const authA = await loginStudentFull(agentA, oidc, student, ORIGIN, {
      deviceLabel: 'Device A Ca7',
      ip: '203.0.113.10',
    });
    if (!isAuthenticatedResponse(authA)) throw new Error('Expected A authenticated');

    const attemptId = await startExamAttempt(agentA, authA.csrfToken, ORIGIN);
    const active = (await agentA.get(`/api/v1/attempts/${attemptId}`).expect(200)).body;
    const q1Id = active.paper.questions[0].id as string;
    const q2Id = active.paper.questions[1].id as string;

    // Save Q1 from original IP
    const save1 = await agentA
      .patch(`/api/v1/attempts/${attemptId}/answers`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authA.csrfToken)
      .set('X-Forwarded-For', '203.0.113.10')
      .set('X-Attempt-Control-Version', '1')
      .send({
        baseRevision: active.revision,
        changes: { [q1Id]: { value: [true, false, true, false], flagged: false } },
      })
      .expect(200);

    // Network switch / IP change + OFFLINE + RECONNECTED + MULTI_TAB_DETECTED events
    await agentA
      .post(`/api/v1/attempts/${attemptId}/events`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authA.csrfToken)
      .set('X-Forwarded-For', '198.51.100.77')
      .send({ event: 'OFFLINE', controlVersion: 1 })
      .expect(201);
    await agentA
      .post(`/api/v1/attempts/${attemptId}/events`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authA.csrfToken)
      .set('X-Forwarded-For', '198.51.100.77')
      .send({ event: 'RECONNECTED', controlVersion: 1, details: { offlineDurationMs: 4200 } })
      .expect(201);
    await agentA
      .post(`/api/v1/attempts/${attemptId}/events`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authA.csrfToken)
      .set('X-Forwarded-For', '198.51.100.77')
      .send({ event: 'MULTI_TAB_DETECTED', controlVersion: 1, details: { activeTabCount: 2 } })
      .expect(201);

    // Reload from new IP
    const reloaded = await agentA
      .get(`/api/v1/attempts/${attemptId}`)
      .set('X-Forwarded-For', '198.51.100.77')
      .expect(200);
    expect(reloaded.body.status).toBe('IN_PROGRESS');
    expect(reloaded.body.controlVersion).toBe(1);
    expect(reloaded.body.answers[q1Id]).toEqual({
      value: [true, false, true, false],
      flagged: false,
    });

    // Token refresh on new IP (rotates session token + CSRF token while preserving sessionId & exam lease!)
    const refreshed = await agentA
      .post('/api/v1/auth/refresh')
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authA.csrfToken)
      .set('X-Forwarded-For', '192.0.2.55')
      .send({})
      .expect(201);
    const nextCsrf = refreshed.body.csrfToken as string;
    expect(nextCsrf).toBeTruthy();
    expect(nextCsrf).not.toBe(authA.csrfToken);

    // Save Q2 after refresh from yet another IP
    await agentA
      .patch(`/api/v1/attempts/${attemptId}/answers`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', nextCsrf)
      .set('X-Forwarded-For', '192.0.2.55')
      .set('X-Attempt-Control-Version', '1')
      .send({
        baseRevision: save1.body.revision,
        changes: { [q2Id]: { value: [false, true, true, false], flagged: true } },
      })
      .expect(200);

    // Confirm DB state: still IN_PROGRESS, transferCount === 0, controlVersion === 1, both drafts intact!
    const dbAttempt = await db.examAttempt.findUniqueOrThrow({ where: { id: attemptId } });
    expect(dbAttempt.status).toBe('IN_PROGRESS');
    expect(dbAttempt.submittedAt).toBeNull();
    expect(dbAttempt.transferCount).toBe(0);
    expect(dbAttempt.controlVersion).toBe(1);
    expect(await db.submission.count({ where: { attemptId } })).toBe(0);
  }, 30_000);

  // =========================================================================
  // CA 8: Hết giờ trong lúc offline hoặc chờ duyệt
  //       -> server kết thúc đúng quy tắc hiện có, không khôi phục bài đã hết hạn
  // =========================================================================
  it('Ca 8: Expires attempt cleanly when offline or pending transfer approval and never resurrects expired attempts', async () => {
    // 8a: Offline expiry
    const stuOffline = await fixtures.createStudent({ suffix: 'ca8-off' });
    const agentOff = client();
    const authOff = await loginStudentFull(agentOff, oidc, stuOffline, ORIGIN);
    if (!isAuthenticatedResponse(authOff)) throw new Error('Expected login');
    const offAttemptId = await startExamAttempt(agentOff, authOff.csrfToken, ORIGIN);

    await fixtures.expireAttemptDeadline(offAttemptId, 10_000);

    const lateSave = await agentOff
      .patch(`/api/v1/attempts/${offAttemptId}/answers`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authOff.csrfToken)
      .send({ baseRevision: 0, changes: {} })
      .expect(409);
    expect(lateSave.body.error.status).toBe(409);

    const offRow = await db.examAttempt.findUniqueOrThrow({ where: { id: offAttemptId } });
    expect(offRow.status).toBe('EXPIRED');
    expect(offRow.grade).not.toBeNull();
    expect(await db.submission.count({ where: { attemptId: offAttemptId } })).toBe(1);

    // 8b: Expiry while B is waiting for transfer approval -> teacher approval rejected (409 ATTEMPT_CLOSED)
    const stuPending = await fixtures.createStudent({ suffix: 'ca8-pend' });
    const teacher = await fixtures.createTeacher({ suffix: 'ca8-teacher' });
    await fixtures.createOnlineClass({
      suffix: 'ca8-class',
      teacherIds: [teacher.id],
      studentIds: [stuPending.id],
    });

    const agentA = client();
    const authA = await loginStudentFull(agentA, oidc, stuPending, ORIGIN, {
      deviceLabel: 'Device A Ca8',
    });
    if (!isAuthenticatedResponse(authA)) throw new Error('Expected A login');
    const pendingAttemptId = await startExamAttempt(agentA, authA.csrfToken, ORIGIN);

    const agentB = client();
    const chB = await loginStudentFull(agentB, oidc, stuPending, ORIGIN, {
      deviceLabel: 'Device B Ca8',
    });
    if (!isChallengeResponse(chB)) throw new Error('Expected B challenge');
    const tr = await agentB
      .post(`/api/v1/auth/challenges/${chB.challengeId}/request-exam-transfer`)
      .set('Origin', ORIGIN)
      .send({ reason: 'Xin chuyển máy khi còn giờ' })
      .expect(201);
    const reqId = tr.body.activeExamTransfer.transferRequestId as string;

    // Deadline passes while request is PENDING!
    await fixtures.expireAttemptDeadline(pendingAttemptId, 10_000);

    // Teacher tries to approve after exam expired -> 409 ATTEMPT_CLOSED!
    const agentTeacher = client();
    const authTeacher = await loginStaff(agentTeacher, teacher, ORIGIN);
    const lateApprove = await agentTeacher
      .post(`/api/v1/admin/security/transfer-requests/${reqId}/approve`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authTeacher.csrfToken)
      .send({ note: 'Duyệt sau khi đã hết giờ' })
      .expect(409);
    expect(lateApprove.body.error.code).toBe('ATTEMPT_CLOSED');

    // Reading attempt transitions it to EXPIRED; B completing normal login still CANNOT resurrect or save into it!
    const afterExpRead = await agentA.get(`/api/v1/attempts/${pendingAttemptId}`).expect(200);
    expect(afterExpRead.body.status).toBe('EXPIRED');

    let completeB = await agentB
      .post(`/api/v1/auth/challenges/${chB.challengeId}/complete`)
      .set('Origin', ORIGIN)
      .send({})
      .expect(201);
    if (completeB.body.nextAction === 'REQUIRE_SESSION_TAKEOVER_CONFIRM') {
      completeB = await agentB
        .post(`/api/v1/auth/challenges/${chB.challengeId}/confirm-takeover`)
        .set('Origin', ORIGIN)
        .send({})
        .expect(201);
    }
    expect(isAuthenticatedResponse(completeB.body)).toBe(true);
    const csrfB = completeB.body.csrfToken as string;

    await agentB
      .patch(`/api/v1/attempts/${pendingAttemptId}/answers`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', csrfB)
      .send({ baseRevision: 0, changes: {} })
      .expect(409);
    const finalRow = await db.examAttempt.findUniqueOrThrow({ where: { id: pendingAttemptId } });
    expect(finalRow.status).toBe('EXPIRED');
  }, 30_000);

  // =========================================================================
  // CA 12: Hồi quy V-SAT, HSA, QDA, PRACTICE, Contest, Result & Review
  //        + Admin MFA TOTP/Step-Up + Watermark cấp & tra cứu + Mục 003 Google Email Audit
  // =========================================================================
  it('Ca 12: Full regression for V-SAT, HSA, QDA, PRACTICE, Contest, Result/Review, Admin MFA/Step-Up, Watermark & Google Email Audit', async () => {
    const stu = await fixtures.createStudent({ suffix: 'ca12-stu' });
    const admin = await fixtures.createAdmin({ suffix: 'ca12-admin' });
    const stuMismatch = await fixtures.createStudent({
      suffix: 'ca12-mismatch',
      email: 'profile.other@school.edu.vn',
      googleAccountId: `sub-mismatch-${fixtures.runId}`,
      googleEmail: `verified.${fixtures.runId}@gmail.com`,
    });

    const agentStu = client();
    const authStu = await loginStudentFull(agentStu, oidc, stu, ORIGIN, {
      deviceLabel: 'Device Ca12',
    });
    if (!isAuthenticatedResponse(authStu)) throw new Error('Expected student authenticated');
    const csrfStu = authStu.csrfToken;

    // 12a: V-SAT Literature pending essay + Watermark trace code issuance (non-PII!)
    const litAttemptId = await startExamAttempt(
      agentStu,
      csrfStu,
      ORIGIN,
      'vsat-ngu-van-illustration-2026',
      'SIMULATION',
      { ip: '198.51.100.12' },
    );
    const litAttempt = (await agentStu.get(`/api/v1/attempts/${litAttemptId}`).expect(200)).body;
    expect(litAttempt.watermark?.enabled).toBe(true);
    const traceCode = litAttempt.watermark?.traceCode as string;
    expect(traceCode).toMatch(/^[A-Z0-9-]{6,12}$/);
    expect(traceCode).not.toContain(stu.username);
    expect(traceCode).not.toContain('@');

    const wmRes = await agentStu
      .get(`/api/v1/security/watermark?attemptId=${litAttemptId}`)
      .expect(200);
    expect(wmRes.body.enabled).toBe(true);
    expect(wmRes.body.traceCode).toMatch(/^[A-Z0-9-]{6,12}$/);

    const essayQ = (litAttempt.paper.questions as Array<{ id: string; kind: string }>).find(
      (q) => q.kind === 'ESSAY',
    );
    expect(essayQ).toBeTruthy();
    await agentStu
      .patch(`/api/v1/attempts/${litAttemptId}/answers`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', csrfStu)
      .send({
        baseRevision: litAttempt.revision,
        changes: {
          [essayQ!.id]: {
            value: 'Bài viết nghị luận mẫu đủ ý để kiểm thử chấm thủ công.',
            flagged: false,
          },
        },
      })
      .expect(200);
    await agentStu
      .post(`/api/v1/attempts/${litAttemptId}/submit`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', csrfStu)
      .send({ idempotencyKey: randomUUID() })
      .expect(201);
    const litResult = (await agentStu.get(`/api/v1/attempts/${litAttemptId}/result`).expect(200))
      .body;
    expect(litResult.grade.pendingManual).toBe(true);

    // 12b: HSA sectioned exam regression (S1 -> S2 -> branch CHOICE -> S3 -> SUBMITTED)
    const hsaId = await startExamAttempt(
      agentStu,
      csrfStu,
      ORIGIN,
      'hsa-practice-2026-01',
      'SIMULATION',
      { ip: '198.51.100.12' },
    );
    let hsa = (await agentStu.get(`/api/v1/attempts/${hsaId}`).expect(200)).body;
    expect(hsa.phase.stage).toBe('INTRO');
    for (let i = 0; i < 4; i++) {
      hsa = (
        await agentStu
          .post(`/api/v1/attempts/${hsaId}/advance`)
          .set('Origin', ORIGIN)
          .set('X-CSRF-Token', csrfStu)
          .send({ revision: hsa.revision, section: hsa.phase.section, stage: hsa.phase.stage })
          .expect(201)
      ).body;
    }
    expect(hsa.phase.section).toBe(3);
    expect(hsa.phase.stage).toBe('CHOICE');
    hsa = (
      await agentStu
        .post(`/api/v1/attempts/${hsaId}/advance`)
        .set('Origin', ORIGIN)
        .set('X-CSRF-Token', csrfStu)
        .send({
          revision: hsa.revision,
          section: 3,
          stage: 'CHOICE',
          branch: hsa.choices[0].id,
        })
        .expect(201)
    ).body;
    hsa = (
      await agentStu
        .post(`/api/v1/attempts/${hsaId}/advance`)
        .set('Origin', ORIGIN)
        .set('X-CSRF-Token', csrfStu)
        .send({ revision: hsa.revision, section: 3, stage: 'INTRO' })
        .expect(201)
    ).body;
    hsa = (
      await agentStu
        .post(`/api/v1/attempts/${hsaId}/advance`)
        .set('Origin', ORIGIN)
        .set('X-CSRF-Token', csrfStu)
        .send({ revision: hsa.revision, section: 3, stage: 'ANSWER' })
        .expect(201)
    ).body;
    expect(hsa.status).toBe('SUBMITTED');
    const hsaResult = (await agentStu.get(`/api/v1/attempts/${hsaId}/result`).expect(200)).body;
    expect(hsaResult.grade.maxPoints).toBe(150);

    // 12c: QDA sectioned exam regression (CHOICE -> S1 -> S2 -> S3 -> SUBMITTED)
    const qdaId = await startExamAttempt(
      agentStu,
      csrfStu,
      ORIGIN,
      'qda-practice-2026-01',
      'SIMULATION',
      { ip: '198.51.100.12' },
    );
    let qda = (await agentStu.get(`/api/v1/attempts/${qdaId}`).expect(200)).body;
    expect(qda.phase.stage).toBe('CHOICE');
    qda = (
      await agentStu
        .post(`/api/v1/attempts/${qdaId}/advance`)
        .set('Origin', ORIGIN)
        .set('X-CSRF-Token', csrfStu)
        .send({
          revision: qda.revision,
          section: 1,
          stage: 'CHOICE',
          branch: qda.choices[0].id,
        })
        .expect(201)
    ).body;
    for (let i = 0; i < 6; i++) {
      qda = (
        await agentStu
          .post(`/api/v1/attempts/${qdaId}/advance`)
          .set('Origin', ORIGIN)
          .set('X-CSRF-Token', csrfStu)
          .send({ revision: qda.revision, section: qda.phase.section, stage: qda.phase.stage })
          .expect(201)
      ).body;
    }
    expect(qda.status).toBe('SUBMITTED');

    // 12d: Contest (running -> review blocked -> ended + answersPublished -> review allowed + PRACTICE mode allowed)
    const contest = await fixtures.createContest({
      suffix: 'ca12-ct',
      examId: 'vsat-vat-li-illustration-2026',
      startsAt: new Date(Date.now() - 10 * 60_000),
      endsAt: new Date(Date.now() + 45 * 60_000),
      answersPublished: false,
    });
    const contestAttemptId = await startExamAttempt(
      agentStu,
      csrfStu,
      ORIGIN,
      'vsat-vat-li-illustration-2026',
      'SIMULATION',
      { contestId: contest.id, ip: '198.51.100.12' },
    );
    await agentStu
      .post(`/api/v1/attempts/${contestAttemptId}/submit`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', csrfStu)
      .send({ idempotencyKey: randomUUID() })
      .expect(201);
    // Review MUST be blocked (403) before contest ends & answersPublished=true
    await agentStu.get(`/api/v1/attempts/${contestAttemptId}/review`).expect(403);

    // End contest & publish answers -> review opens (200) and virtual PRACTICE mode is allowed!
    await db.contest.update({
      where: { id: contest.id },
      data: { endsAt: new Date(Date.now() - 60_000), answersPublished: true },
    });
    const review = await agentStu.get(`/api/v1/attempts/${contestAttemptId}/review`).expect(200);
    expect(Object.keys(review.body.solutions).length).toBeGreaterThan(0);

    const practiceId = await startExamAttempt(
      agentStu,
      csrfStu,
      ORIGIN,
      'vsat-vat-li-illustration-2026',
      'PRACTICE',
      { contestId: contest.id, ip: '198.51.100.12' },
    );
    await agentStu
      .post(`/api/v1/attempts/${practiceId}/submit`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', csrfStu)
      .send({ idempotencyKey: randomUUID() })
      .expect(201);

    // 12e: Admin MFA TOTP enrollment -> MFA login challenge -> Step-Up required (403 STEP_UP_REQUIRED) -> Step-Up verify -> Watermark Lookup + Google Email Audit
    const agentAdmin1 = client();
    const authAdmin1 = await loginStaff(agentAdmin1, admin, ORIGIN);
    const setupRes = await agentAdmin1
      .post('/api/v1/auth/mfa/totp/setup')
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authAdmin1.csrfToken)
      .send({})
      .expect(201);
    const totpSecret = setupRes.body.secret as string;
    expect(totpSecret.length).toBeGreaterThanOrEqual(16);

    const nowMs = Date.now();
    // Confirm TOTP using T-30s step (valid within +/-1 step window, leaves T and T+30s free for login + step-up anti-replay!)
    const confirmMfa = await agentAdmin1
      .post('/api/v1/auth/mfa/totp/confirm')
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authAdmin1.csrfToken)
      .send({ code: generateTotpCode(totpSecret, nowMs - 30_000) })
      .expect(201);
    expect(confirmMfa.body.enabled).toBe(true);
    expect(confirmMfa.body.recoveryCodes.length).toBeGreaterThanOrEqual(8);

    // Admin logs in on a fresh agent -> MUST hit REQUIRE_ADMIN_MFA!
    const agentAdmin2 = client();
    const adminLogin2 = await postLogin(agentAdmin2, ORIGIN, {
      username: admin.username,
      password: admin.password,
    });
    expect(isChallengeResponse(adminLogin2.response)).toBe(true);
    const mfaCh = adminLogin2.response as AuthChallengeResponse;
    expect(mfaCh.nextAction).toBe('REQUIRE_ADMIN_MFA');

    // Submit valid TOTP code (step T)
    let mfaAuthRes = await agentAdmin2
      .post(`/api/v1/auth/challenges/${mfaCh.challengeId}/mfa`)
      .set('Origin', ORIGIN)
      .send({ method: 'TOTP', code: generateTotpCode(totpSecret, nowMs) })
      .expect(201);
    if (mfaAuthRes.body.nextAction === 'REQUIRE_SESSION_TAKEOVER_CONFIRM') {
      mfaAuthRes = await agentAdmin2
        .post(`/api/v1/auth/challenges/${mfaCh.challengeId}/confirm-takeover`)
        .set('Origin', ORIGIN)
        .send({})
        .expect(201);
    }
    expect(isAuthenticatedResponse(mfaAuthRes.body)).toBe(true);
    const adminCsrf2 = mfaAuthRes.body.csrfToken as string;
    const adminSessionId2 = mfaAuthRes.body.sessionId as string;

    // Expire stepUpVerifiedAt to verify 403 STEP_UP_REQUIRED enforcement on sensitive lookup
    await db.session.update({
      where: { id: adminSessionId2 },
      data: { stepUpVerifiedAt: new Date(Date.now() - 3600_000) },
    });
    const blockedLookup = await agentAdmin2
      .post('/api/v1/admin/security/watermark/lookup')
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', adminCsrf2)
      .send({ traceCode, reason: 'Kiểm tra rò rỉ ảnh đề thi' })
      .expect(403);
    expect(blockedLookup.body.error.code).toBe('STEP_UP_REQUIRED');

    // Complete Step-Up with step T+30s TOTP code -> retry watermark lookup succeeds!
    await agentAdmin2
      .post('/api/v1/auth/mfa/step-up')
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', adminCsrf2)
      .send({ method: 'TOTP', code: generateTotpCode(totpSecret, nowMs + 30_000) })
      .expect(201);

    const lookupRes = await agentAdmin2
      .post('/api/v1/admin/security/watermark/lookup')
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', adminCsrf2)
      .send({ traceCode, reason: 'Kiểm tra rò rỉ ảnh đề thi' })
      .expect(201);
    const lookupBody = lookupRes.body as WatermarkLookupResult;
    expect(lookupBody.found).toBe(true);
    expect(lookupBody.match?.student.id).toBe(stu.id);
    expect(lookupBody.match?.attemptId).toBe(litAttemptId);

    // Item 003: Google email audit detects our MISMATCH student cleanly
    const auditRes = await agentAdmin2
      .get(`/api/v1/admin/security/google-email-audit?issue=MISMATCH&q=${stuMismatch.username}`)
      .expect(200);
    const auditBody = auditRes.body as GoogleEmailAuditResponse;
    expect(
      auditBody.items.some((item) => item.userId === stuMismatch.id && item.issue === 'MISMATCH'),
    ).toBe(true);
  }, 45_000);
});
