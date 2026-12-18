import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AuthChallengeResponse } from '../../packages/types/src/index';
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

const requireApi = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { createApp } = requireApi(
  './dist/apps/api/src/main.js',
) as typeof import('../../apps/api/src/main.ts');
const { DbService } = requireApi(
  './dist/apps/api/src/common/db.service.js',
) as typeof import('../../apps/api/src/common/db.service.ts');

const ORIGIN = process.env.WEB_ORIGIN ?? 'http://localhost:3000';

describe('Anti-Share Real PostgreSQL 17 Concurrency Tests (Ca 6)', () => {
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
        ANTI_SHARE_ADMIN_MFA_ENABLED: 'false',
        ANTI_SHARE_MAX_TRUSTED_DEVICES: '2',
        ANTI_SHARE_MAX_SELF_REPLACEMENTS_30D: '2',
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
  // Ca 6a: Concurrent device registrations at boundary (1 existing + 2 parallel new logins)
  //        -> MUST NEVER exceed maxTrustedDevices (2 ACTIVE primary devices)
  // =========================================================================
  it('Ca 6a: Two simultaneous new-device completions at the 2-device boundary never exceed 2 ACTIVE primary devices', async () => {
    const student = await fixtures.createStudent({ suffix: 'ca6a-stu' });

    // Register Device 1 (takes slot 1 of 2), then log out so B & C do not stall on takeover prompt
    const dev1 = client();
    const auth1 = await loginStudentFull(dev1, oidc, student, ORIGIN, {
      deviceLabel: 'Device 1',
    });
    if (!isAuthenticatedResponse(auth1)) throw new Error('Expected dev1 auth');
    await dev1
      .post('/api/v1/auth/logout')
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', auth1.csrfToken)
      .send({})
      .expect(201);

    // Prepare Device B and Device C up through real Google OIDC verification (stop BEFORE /complete)
    const devB = client();
    const devC = client();
    const initB = await postLogin(devB, ORIGIN, {
      username: student.username,
      password: student.password,
      deviceLabel: 'Concurrent Device B',
    });
    const initC = await postLogin(devC, ORIGIN, {
      username: student.username,
      password: student.password,
      deviceLabel: 'Concurrent Device C',
    });
    const chB = initB.response as AuthChallengeResponse;
    const chC = initC.response as AuthChallengeResponse;

    const googleUser = {
      sub: student.googleAccountId!,
      email: student.googleEmail!,
      emailVerified: true,
      name: student.fullName,
    };
    const tripB = await performGoogleChallengeVerify(devB, oidc, chB.challengeId, ORIGIN, {
      behavior: { outcome: 'approve', user: googleUser },
    });
    const tripC = await performGoogleChallengeVerify(devC, oidc, chC.challengeId, ORIGIN, {
      behavior: { outcome: 'approve', user: googleUser },
    });
    expect(tripB.googleVerifyParam).toBe('ok');
    expect(tripC.googleVerifyParam).toBe('ok');

    // Fire BOTH /complete calls concurrently against PostgreSQL 17!
    const [resB, resC] = await Promise.all([
      devB
        .post(`/api/v1/auth/challenges/${chB.challengeId}/complete`)
        .set('Origin', ORIGIN)
        .send({}),
      devC
        .post(`/api/v1/auth/challenges/${chC.challengeId}/complete`)
        .set('Origin', ORIGIN)
        .send({}),
    ]);

    expect([200, 201]).toContain(resB.status);
    expect([200, 201]).toContain(resC.status);

    // Strict DB invariant: NEVER more than 2 ACTIVE primary devices!
    const activePrimaryCount = await db.trustedDevice.count({
      where: { userId: student.id, status: 'ACTIVE', isSharedDevice: false },
    });
    expect(activePrimaryCount).toBe(2);

    // Strict session invariant: at most 1 active non-revoked session!
    const activeSessions = await db.session.count({
      where: { userId: student.id, revokedAt: null, expiresAt: { gt: new Date() } },
    });
    expect(activeSessions).toBe(1);

    // Exactly one authenticated and the other got REQUIRE_DEVICE_REPLACE (or takeover/challenge)!
    const authenticatedCount = [resB.body, resC.body].filter(isAuthenticatedResponse).length;
    expect(authenticatedCount).toBe(1);
    const loser = isAuthenticatedResponse(resB.body) ? resC.body : resB.body;
    expect(isChallengeResponse(loser)).toBe(true);
    expect((loser as AuthChallengeResponse).nextAction).toBe('REQUIRE_DEVICE_REPLACE');
  }, 30_000);

  // =========================================================================
  // Ca 6b: Two concurrent transfer approvals by two authorized reviewers
  //        -> EXACTLY 1 succeeds (201) and 1 fails (409 EXAM_TRANSFER_ALREADY_USED)
  // =========================================================================
  it('Ca 6b: Two simultaneous transfer approvals by Teacher and Admin yield exactly 1 success and 1 409 conflict', async () => {
    const student = await fixtures.createStudent({ suffix: 'ca6b-stu' });
    const teacher = await fixtures.createTeacher({ suffix: 'ca6b-teacher' });
    const admin = await fixtures.createAdmin({ suffix: 'ca6b-admin' });
    await fixtures.createOnlineClass({
      suffix: 'ca6b-class',
      teacherIds: [teacher.id],
      studentIds: [student.id],
    });

    const agentA = client();
    const authA = await loginStudentFull(agentA, oidc, student, ORIGIN, { deviceLabel: 'A Ca6b' });
    if (!isAuthenticatedResponse(authA)) throw new Error('Expected A auth');
    await startExamAttempt(agentA, authA.csrfToken, ORIGIN);

    const agentB = client();
    const chB = await loginStudentFull(agentB, oidc, student, ORIGIN, { deviceLabel: 'B Ca6b' });
    if (!isChallengeResponse(chB)) throw new Error('Expected B challenge');
    const tr = await agentB
      .post(`/api/v1/auth/challenges/${chB.challengeId}/request-exam-transfer`)
      .set('Origin', ORIGIN)
      .send({ reason: 'Đua duyệt chuyển máy đồng thời' })
      .expect(201);
    const reqId = tr.body.activeExamTransfer.transferRequestId as string;

    const agentTeacher = client();
    const authTeacher = await loginStaff(agentTeacher, teacher, ORIGIN);
    const agentAdmin = client();
    const authAdmin = await loginStaff(agentAdmin, admin, ORIGIN);

    // Fire BOTH approvals concurrently!
    const [resTeacher, resAdmin] = await Promise.all([
      agentTeacher
        .post(`/api/v1/admin/security/transfer-requests/${reqId}/approve`)
        .set('Origin', ORIGIN)
        .set('X-CSRF-Token', authTeacher.csrfToken)
        .send({ note: 'Teacher approve' }),
      agentAdmin
        .post(`/api/v1/admin/security/transfer-requests/${reqId}/approve`)
        .set('Origin', ORIGIN)
        .set('X-CSRF-Token', authAdmin.csrfToken)
        .send({ note: 'Admin approve' }),
    ]);

    const statuses = [resTeacher.status, resAdmin.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const failedRes = resTeacher.status === 409 ? resTeacher : resAdmin;
    expect(failedRes.body.error.code).toBe('EXAM_TRANSFER_ALREADY_USED');

    const approvedAudits = await db.auditLog.count({
      where: { event: 'EXAM_TRANSFER_APPROVED', resourceId: reqId },
    });
    const reusedAudits = await db.auditLog.count({
      where: { event: 'EXAM_TRANSFER_DENIED_REUSED', resourceId: reqId },
    });
    expect(approvedAudits).toBe(1);
    expect(reusedAudits).toBe(1);
  }, 30_000);

  // =========================================================================
  // Ca 6c: Concurrent transfer consume (2 simultaneous /complete) + 5 concurrent submissions
  //        -> NEVER 2 active writer sessions, NEVER 2 Submission rows
  // =========================================================================
  it('Ca 6c: Concurrent transfer consume creates strictly 1 active writer session and 5 simultaneous submits create strictly 1 Submission', async () => {
    const student = await fixtures.createStudent({ suffix: 'ca6c-stu' });
    const admin = await fixtures.createAdmin({ suffix: 'ca6c-admin' });

    const agentA = client();
    const authA = await loginStudentFull(agentA, oidc, student, ORIGIN, { deviceLabel: 'A Ca6c' });
    if (!isAuthenticatedResponse(authA)) throw new Error('Expected A auth');
    const attemptId = await startExamAttempt(agentA, authA.csrfToken, ORIGIN);

    const agentB = client();
    const chB = await loginStudentFull(agentB, oidc, student, ORIGIN, { deviceLabel: 'B Ca6c' });
    if (!isChallengeResponse(chB)) throw new Error('Expected B challenge');
    const tr = await agentB
      .post(`/api/v1/auth/challenges/${chB.challengeId}/request-exam-transfer`)
      .set('Origin', ORIGIN)
      .send({ reason: 'Đua tiêu thụ quyền chuyển máy và nộp bài' })
      .expect(201);
    const reqId = tr.body.activeExamTransfer.transferRequestId as string;

    const agentAdmin = client();
    const authAdmin = await loginStaff(agentAdmin, admin, ORIGIN);
    await agentAdmin
      .post(`/api/v1/admin/security/transfer-requests/${reqId}/approve`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', authAdmin.csrfToken)
      .send({ note: 'OK' })
      .expect(201);

    // Fire TWO simultaneous /complete calls to consume the same approved transfer!
    const [c1, c2] = await Promise.all([
      agentB
        .post(`/api/v1/auth/challenges/${chB.challengeId}/complete`)
        .set('Origin', ORIGIN)
        .send({}),
      agentB
        .post(`/api/v1/auth/challenges/${chB.challengeId}/complete`)
        .set('Origin', ORIGIN)
        .send({}),
    ]);

    const okCompletes = [c1, c2].filter((r) => r.status === 201 && isAuthenticatedResponse(r.body));
    const rejectedOrNonAuth = [c1, c2].filter(
      (r) => r.status >= 400 || (r.status === 201 && isChallengeResponse(r.body)),
    );
    expect(okCompletes).toHaveLength(1);
    expect(rejectedOrNonAuth).toHaveLength(1);
    // Strict contract check: the losing concurrent /complete on an already-consumed transfer/challenge MUST return 401/409, not 201 CHALLENGE_REQUIRED!
    const loser = rejectedOrNonAuth[0]!;
    expect(
      loser.status,
      `Expected losing concurrent /complete to return 401 or 409, got ${loser.status}: ${JSON.stringify(loser.body)}`,
    ).toBeGreaterThanOrEqual(400);

    // Strictly ONE active non-revoked session in PostgreSQL!
    const activeSessions = await db.session.findMany({
      where: { userId: student.id, revokedAt: null, expiresAt: { gt: new Date() } },
    });
    expect(activeSessions).toHaveLength(1);

    // Extract the winning session cookie + CSRF token into a clean agent to race 5 concurrent submissions!
    const winner = okCompletes[0]!;
    const winnerCsrf = winner.body.csrfToken as string;
    const rawCookies = (
      Array.isArray(winner.headers['set-cookie'])
        ? winner.headers['set-cookie']
        : [winner.headers['set-cookie']]
    ).filter((c): c is string => typeof c === 'string');
    const sessionCookie = findSetCookie(rawCookies, 'exam_session');
    expect(sessionCookie?.value).toBeTruthy();
    const sessionPair = `exam_session=${sessionCookie!.value}`;

    const submitResults = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(app.getHttpServer())
          .post(`/api/v1/attempts/${attemptId}/submit`)
          .set('Origin', ORIGIN)
          .set('Cookie', sessionPair!)
          .set('X-CSRF-Token', winnerCsrf)
          .set('X-Attempt-Control-Version', '2')
          .send({ idempotencyKey: randomUUID(), controlVersion: 2 }),
      ),
    );
    const submitStatuses = submitResults.map((r) => ({ status: r.status, body: r.body }));
    expect(
      submitResults.every((r) => r.status === 201 || r.status === 409),
      `Unexpected concurrent submit responses: ${JSON.stringify(submitStatuses)}`,
    ).toBe(true);
    expect(submitResults.some((r) => r.status === 201)).toBe(true);

    // PostgreSQL Submission table MUST have strictly ONE row!
    expect(await db.submission.count({ where: { attemptId } })).toBe(1);
    const attemptRow = await db.examAttempt.findUniqueOrThrow({ where: { id: attemptId } });
    expect(attemptRow.status).toBe('SUBMITTED');
  }, 30_000);

  // =========================================================================
  // Ca 6d: Live PG lock contention between A starting SIMULATION & B confirming takeover
  //        -> Strict invariant: never 2 active sessions; if attempt created, its boundSession is alive!
  // =========================================================================
  it('Ca 6d: Simultaneous exam start by A and takeover confirmation by B preserves strict single-writer invariant', async () => {
    const student = await fixtures.createStudent({ suffix: 'ca6d-stu' });

    const agentA = client();
    const authA = await loginStudentFull(agentA, oidc, student, ORIGIN, { deviceLabel: 'A Ca6d' });
    if (!isAuthenticatedResponse(authA)) throw new Error('Expected A auth');

    const agentB = client();
    const chB = await loginStudentFull(agentB, oidc, student, ORIGIN, {
      deviceLabel: 'B Ca6d',
      autoConfirmTakeover: false,
    });
    if (!isChallengeResponse(chB)) throw new Error('Expected B takeover challenge');
    expect(chB.nextAction).toBe('REQUIRE_SESSION_TAKEOVER_CONFIRM');

    // Race A starting exam vs B confirming takeover concurrently!
    const [startRes, takeoverRes] = await Promise.all([
      agentA
        .post('/api/v1/exams/vsat-toan-illustration-2026/attempts')
        .set('Origin', ORIGIN)
        .set('X-CSRF-Token', authA.csrfToken)
        .send({ mode: 'SIMULATION', idempotencyKey: randomUUID() }),
      agentB
        .post(`/api/v1/auth/challenges/${chB.challengeId}/confirm-takeover`)
        .set('Origin', ORIGIN)
        .send({}),
    ]);

    // Always strictly ONE active non-revoked session!
    const activeSessions = await db.session.findMany({
      where: { userId: student.id, revokedAt: null, expiresAt: { gt: new Date() } },
    });
    expect(activeSessions).toHaveLength(1);

    if (startRes.status === 201) {
      // A won the user lock first -> B MUST have been diverted to REQUIRE_EXAM_TRANSFER_APPROVAL!
      expect(isChallengeResponse(takeoverRes.body)).toBe(true);
      expect((takeoverRes.body as AuthChallengeResponse).nextAction).toBe(
        'REQUIRE_EXAM_TRANSFER_APPROVAL',
      );
      const attempt = await db.examAttempt.findUniqueOrThrow({ where: { id: startRes.body.id } });
      expect(attempt.boundSessionId).toBe(activeSessions[0]!.id);
    } else {
      // B won the user lock first -> A's session was revoked (401) and B authenticated cleanly!
      expect(startRes.status).toBe(401);
      expect(isAuthenticatedResponse(takeoverRes.body)).toBe(true);
    }
  }, 30_000);

  // =========================================================================
  // Ca 6e: Double-click race on the SAME AuthChallenge /complete for a 0-device student
  //        -> MUST register strictly 1 TrustedDevice (never burn 2 slots from 1 login!)
  // =========================================================================
  it('Ca 6e: Two simultaneous /complete calls on the SAME AuthChallenge register strictly 1 TrustedDevice and 1 active Session', async () => {
    const student = await fixtures.createStudent({ suffix: 'ca6e-double' });
    const agent = client();
    const init = await postLogin(agent, ORIGIN, {
      username: student.username,
      password: student.password,
      deviceLabel: 'Double-Click Device',
    });
    const ch = init.response as AuthChallengeResponse;
    expect(ch.nextAction).toBe('REQUIRE_GOOGLE_VERIFY');

    const trip = await performGoogleChallengeVerify(agent, oidc, ch.challengeId, ORIGIN, {
      behavior: {
        outcome: 'approve',
        user: {
          sub: student.googleAccountId!,
          email: student.googleEmail!,
          emailVerified: true,
          name: student.fullName,
        },
      },
    });
    expect(trip.googleVerifyParam).toBe('ok');

    // Simulate user double-clicking "Complete" -> 2 concurrent POST /challenges/:id/complete
    const [r1, r2] = await Promise.all([
      agent
        .post(`/api/v1/auth/challenges/${ch.challengeId}/complete`)
        .set('Origin', ORIGIN)
        .send({}),
      agent
        .post(`/api/v1/auth/challenges/${ch.challengeId}/complete`)
        .set('Origin', ORIGIN)
        .send({}),
    ]);

    const successes = [r1, r2].filter((r) => r.status === 201 && isAuthenticatedResponse(r.body));
    expect(successes).toHaveLength(1);

    const activeSessions = await db.session.count({
      where: { userId: student.id, revokedAt: null, expiresAt: { gt: new Date() } },
    });
    expect(activeSessions).toBe(1);

    // CRITICAL INVARIANT: 1 login challenge MUST NEVER consume 2 trusted device slots!
    const registeredDevices = await db.trustedDevice.count({
      where: { userId: student.id, status: 'ACTIVE', isSharedDevice: false },
    });
    expect(registeredDevices).toBe(1);
  }, 30_000);
});
