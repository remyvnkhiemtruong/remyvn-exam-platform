import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DbService } from '../../apps/api/src/common/db.service';
import { RiskEngineService } from '../../apps/api/src/security/risk-engine.service';
import { SecurityAdminController } from '../../apps/api/src/security/security-admin.controller';
import { SecurityMonitoringService } from '../../apps/api/src/security/security-monitoring.service';
import { SecurityPolicyService } from '../../apps/api/src/security/security-policy.service';
import { SecurityRateLimitService } from '../../apps/api/src/security/security-rate-limit.service';
import { SecurityRetentionService } from '../../apps/api/src/security/security-retention.service';
import type { SecurityStoreService } from '../../apps/api/src/security/security-store.service';
import {
  SecurityStudentController,
  type SecurityAuthRequest,
} from '../../apps/api/src/security/security-student.controller';
import { SecurityTransferService } from '../../apps/api/src/security/security-transfer.service';
import { WatermarkService } from '../../apps/api/src/security/watermark.service';

const requireApi = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { BadRequestException, ConflictException, ForbiddenException, HttpException } = requireApi(
  '@nestjs/common',
) as typeof import('@nestjs/common');

afterEach(() => {
  vi.restoreAllMocks();
});

function makeReq(overrides: {
  id?: string;
  roles: string[];
  sessionId?: string;
  stepUpVerifiedAt?: Date | string | null;
  ip?: string;
}): SecurityAuthRequest {
  return {
    user: {
      id: overrides.id ?? 'actor-1',
      username: overrides.roles.includes('ADMIN') ? 'admin1' : 'teacher1',
      fullName: overrides.roles.includes('ADMIN') ? 'Quản trị viên' : 'Giáo viên A',
      roles: overrides.roles,
    },
    sessionId: overrides.sessionId ?? 'sess-actor-1',
    csrfToken: 'csrf-1',
    ip: overrides.ip ?? '118.70.10.22',
    ...(overrides.stepUpVerifiedAt !== undefined
      ? { stepUpVerifiedAt: overrides.stepUpVerifiedAt }
      : {}),
  } as unknown as SecurityAuthRequest;
}

function makeTransferRow(overrides: Record<string, unknown> = {}) {
  const now = new Date('2026-12-18T08:00:00.000Z');
  return {
    id: 'tr-1',
    attemptId: 'att-1',
    userId: 'stu-1',
    targetClassId: 'cls-1',
    status: 'PENDING',
    reason: 'Máy bị sập nguồn giữa giờ thi',
    reviewNote: '',
    ipPrefix: '118.70.10.0/24',
    approvedById: null,
    approvedAt: null,
    consumedAt: null,
    expiresAt: new Date(now.getTime() + 15 * 60_000),
    createdAt: now,
    user: { id: 'stu-1', username: 'hs01', fullName: 'Nguyễn Văn A', className: '12A1' },
    approvedBy: null,
    targetClass: { id: 'cls-1', title: 'Lớp Toán 12A' },
    attempt: {
      id: 'att-1',
      mode: 'SIMULATION',
      status: 'IN_PROGRESS',
      deadline: new Date(now.getTime() + 45 * 60_000),
      hardDeadline: null,
      contestId: 'cnt-1',
      boundDeviceId: 'dev-1',
      boundSessionId: 'sess-old',
      controlVersion: 1,
      transferCount: 0,
      version: {
        exam: { id: 'exam-1', title: 'Đề thi thử V-SAT Toán', typeCode: 'VSAT' },
      },
    },
    ...overrides,
  };
}

function createHarness(env: NodeJS.ProcessEnv = {}) {
  const policy = new SecurityPolicyService(env);
  const riskEngine = new RiskEngineService(policy);
  const rateLimit = new SecurityRateLimitService(policy, { redisUrl: '' });

  const tx = {
    trustedDevice: {
      updateMany: vi.fn().mockResolvedValue({ count: 2 }),
    },
    session: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    deviceChangeEvent: {
      updateMany: vi.fn().mockResolvedValue({ count: 2 }),
      create: vi.fn().mockResolvedValue({ id: 'dce-1' }),
    },
  };

  const db = {
    onlineClassTeacher: {
      findMany: vi.fn().mockResolvedValue([{ classId: 'cls-1' }]),
    },
    onlineClassMember: {
      findFirst: vi.fn().mockResolvedValue({ id: 'mem-1' }),
      findMany: vi.fn().mockResolvedValue([{ userId: 'stu-1' }]),
      findUnique: vi.fn().mockResolvedValue({ id: 'mem-1' }),
    },
    contest: {
      findUnique: vi.fn().mockResolvedValue({ onlineClassId: 'cls-1' }),
    },
    user: {
      findUnique: vi.fn().mockResolvedValue({
        id: 'stu-1',
        username: 'hs01',
        fullName: 'Nguyễn Văn A',
        className: '12A1',
        roles: ['STUDENT'],
      }),
      findMany: vi.fn().mockResolvedValue([]),
    },
    auditLog: {
      create: vi.fn().mockResolvedValue({ id: 'audit-1' }),
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
      deleteMany: vi.fn(),
    },
    notification: {
      create: vi.fn().mockResolvedValue({ id: 'notif-1' }),
      createMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    examTransferRequest: {
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
    },
    examAttempt: {
      findFirst: vi.fn().mockResolvedValue({ id: 'att-1', contestId: 'cnt-1' }),
      findUnique: vi.fn().mockResolvedValue({
        version: { exam: { title: 'Đề thi thử V-SAT Toán' } },
      }),
      findMany: vi.fn().mockResolvedValue([]),
      deleteMany: vi.fn(),
    },
    exam: {
      findUnique: vi.fn().mockResolvedValue({ id: 'exam-1', title: 'Đề Toán', published: true }),
    },
    onlineClass: {
      findUnique: vi.fn().mockResolvedValue({ id: 'cls-1', title: 'Lớp Toán 12A' }),
    },
    onlineClassSession: {
      findUnique: vi.fn().mockResolvedValue({ id: 'ocs-1', classId: 'cls-1' }),
    },
    session: {
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
    },
    trustedDevice: {
      findMany: vi.fn().mockResolvedValue([]),
      deleteMany: vi.fn(),
    },
    deviceChangeEvent: {
      deleteMany: vi.fn(),
    },
    securityAlert: {
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue(null),
      count: vi.fn().mockResolvedValue(0),
    },
  };

  const securityStore = {
    withUserLock: vi.fn(async (_uid: string, fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    getExamTransferRequestById: vi.fn().mockResolvedValue(makeTransferRow()),
    reviewExamTransferRequest: vi.fn().mockResolvedValue({ ok: true, request: makeTransferRow({ status: 'APPROVED' }) }),
    listExamTransferRequests: vi.fn().mockResolvedValue([]),
    listUserDevices: vi.fn().mockResolvedValue([]),
    findDeviceById: vi.fn().mockResolvedValue(null),
    touchTrustedDevice: vi.fn().mockResolvedValue(true),
    revokeTrustedDevice: vi.fn().mockResolvedValue({
      found: true,
      alreadyRevoked: false,
      deviceId: 'dev-1',
      revokedSessionCount: 1,
      changeEventId: 'dce-lost-1',
    }),
    getDeviceChangeQuotaStatus: vi.fn().mockResolvedValue({
      used: 2,
      limit: 2,
      windowDays: 30,
      remaining: 0,
      nextAvailableAt: new Date('2027-01-10T00:00:00.000Z'),
    }),
    listDeviceChangeEvents: vi.fn().mockResolvedValue([]),
    listActiveSessions: vi.fn().mockResolvedValue([]),
    findSessionById: vi.fn().mockResolvedValue(null),
    revokeSession: vi.fn().mockResolvedValue(1),
    revokeAllUserSessions: vi.fn().mockResolvedValue(2),
    listActiveAttemptsForUser: vi.fn().mockResolvedValue([]),
    getMfaCredential: vi.fn().mockResolvedValue(null),
    listUserRiskEvents: vi.fn().mockResolvedValue([]),
    recordRiskSignal: vi.fn().mockResolvedValue({
      deduplicated: false,
      event: { id: 'evt-1' },
      alert: { id: 'alert-1' },
    }),
    countOpenAlertsBySeverity: vi.fn().mockResolvedValue({
      critical: 0,
      high: 1,
      medium: 2,
      low: 0,
      total: 3,
    }),
    reviewSecurityAlert: vi.fn().mockResolvedValue({
      id: 'alert-1',
      userId: 'stu-1',
      status: 'RESOLVED',
      reviewNote: 'Đã xác minh',
    }),
    getSecurityMetricsSnapshot: vi.fn().mockResolvedValue({
      pendingTransferCount: 1,
      activeSessionCount: 4,
      distinctActiveUsers: 3,
      multiDeviceUserCount: 1,
      openAlertCounts: { critical: 0, high: 1, medium: 2, low: 0, total: 3 },
    }),
    ensureAttemptTraceCode: vi.fn().mockResolvedValue({ traceCode: 'ABCD-2345', created: true }),
    issueWatermarkGrant: vi.fn().mockResolvedValue({ traceCode: 'WXYZ-6789' }),
    lookupWatermarkGrant: vi.fn().mockResolvedValue({
      id: 'wm-1',
      traceCode: 'ABCD-2345',
      userId: 'stu-1',
      resourceType: 'EXAM_ATTEMPT',
      resourceId: 'att-1',
      attemptId: 'att-1',
      sessionId: 'sess-1',
      issuedAt: new Date('2026-12-18T07:00:00.000Z'),
      expiresAt: new Date('2027-03-18T07:00:00.000Z'),
      user: { id: 'stu-1', username: 'hs01', fullName: 'Nguyễn Văn A', className: '12A1' },
      onlineClass: { id: 'cls-1', title: 'Lớp Toán 12A' },
    }),
    purgeExpiredSecurityRecords: vi.fn().mockResolvedValue({
      expiredTransfersMarked: 2,
      deletedChallenges: 5,
      deletedSessions: 12,
      deletedRiskEvents: 40,
      deletedSecurityAlerts: 4,
      deletedWatermarkGrants: 18,
    }),
  };

  const monitoring = new SecurityMonitoringService(
    db as unknown as DbService,
    securityStore as unknown as SecurityStoreService,
    policy,
    riskEngine,
    rateLimit,
  );
  const transfers = new SecurityTransferService(
    db as unknown as DbService,
    securityStore as unknown as SecurityStoreService,
    policy,
  );
  const watermarks = new WatermarkService(
    db as unknown as DbService,
    securityStore as unknown as SecurityStoreService,
    policy,
    rateLimit,
  );
  const retention = new SecurityRetentionService(
    db as unknown as DbService,
    securityStore as unknown as SecurityStoreService,
    policy,
  );

  const studentController = new SecurityStudentController(
    monitoring,
    transfers,
    watermarks,
    securityStore as unknown as SecurityStoreService,
  );
  const adminController = new SecurityAdminController(
    db as unknown as DbService,
    securityStore as unknown as SecurityStoreService,
    policy,
    monitoring,
    transfers,
    watermarks,
    retention,
  );

  return {
    policy,
    riskEngine,
    rateLimit,
    db,
    tx,
    securityStore,
    monitoring,
    transfers,
    watermarks,
    retention,
    studentController,
    adminController,
  };
}

describe('SecurityTransferService — TEACHER class scope, expiry, reuse, and audit logging', () => {
  it('allows TEACHER to approve a transfer request for a student in their assigned class and notifies student', async () => {
    const h = createHarness();
    h.securityStore.getExamTransferRequestById
      .mockResolvedValueOnce(makeTransferRow())
      .mockResolvedValueOnce(
        makeTransferRow({
          status: 'APPROVED',
          approvedAt: new Date('2026-12-18T08:05:00.000Z'),
          approvedBy: { id: 'teacher-1', fullName: 'Giáo viên A', username: 'gv01' },
          reviewNote: 'Đã xác nhận sự cố máy tại lớp',
        }),
      );

    const res = await h.adminController.approveTransfer(
      makeReq({ id: 'teacher-1', roles: ['TEACHER'] }),
      'tr-1',
      { note: 'Đã xác nhận sự cố máy tại lớp' },
    );

    expect(res.status).toBe('APPROVED');
    expect(res.approvedByName).toBe('Giáo viên A');
    expect(h.securityStore.reviewExamTransferRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: 'tr-1',
        reviewerId: 'teacher-1',
        decision: 'APPROVE',
      }),
    );
    expect(h.db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'teacher-1',
        event: 'EXAM_TRANSFER_APPROVED',
        resourceId: 'tr-1',
      }),
    });
    expect(h.db.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'stu-1',
        type: 'SYSTEM',
        href: '/student',
      }),
    });
  });

  it('rejects TEACHER approving a student outside their assigned class with 403 and logs EXAM_TRANSFER_DENIED_SCOPE', async () => {
    const h = createHarness();
    // Case A: student is NOT in teacher's class (OnlineClassMember returns null)
    h.db.onlineClassMember.findFirst.mockResolvedValueOnce(null);

    const err = await h.adminController
      .approveTransfer(makeReq({ id: 'teacher-1', roles: ['TEACHER'] }), 'tr-1', {})
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ForbiddenException);
    expect((err as { getStatus: () => number }).getStatus()).toBe(403);
    expect(h.securityStore.reviewExamTransferRequest).not.toHaveBeenCalled();
    expect(h.db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'teacher-1',
        event: 'EXAM_TRANSFER_DENIED_SCOPE',
        resourceId: 'tr-1',
      }),
    });

    // Case B: student is in teacher's cls-1, but request targets cls-other not assigned to teacher
    h.db.auditLog.create.mockClear();
    h.securityStore.getExamTransferRequestById.mockResolvedValueOnce(
      makeTransferRow({ targetClassId: 'cls-other' }),
    );
    const err2 = await h.adminController
      .approveTransfer(makeReq({ id: 'teacher-1', roles: ['TEACHER'] }), 'tr-1', {})
      .catch((e: unknown) => e);

    expect(err2).toBeInstanceOf(ForbiddenException);
    expect(h.db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'teacher-1',
        event: 'EXAM_TRANSFER_DENIED_SCOPE',
        resourceId: 'tr-1',
      }),
    });
  });

  it('returns 409 EXAM_TRANSFER_EXPIRED and logs EXAM_TRANSFER_DENIED_EXPIRED when transfer request expired', async () => {
    const h = createHarness();
    h.securityStore.reviewExamTransferRequest.mockResolvedValueOnce({
      ok: false,
      reason: 'EXPIRED',
      currentStatus: 'EXPIRED',
    });

    const err = await h.adminController
      .approveTransfer(makeReq({ id: 'admin-1', roles: ['ADMIN'] }), 'tr-1', {})
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ConflictException);
    expect((err as { getStatus: () => number }).getStatus()).toBe(409);
    expect((err as { getResponse: () => unknown }).getResponse()).toMatchObject({
      code: 'EXAM_TRANSFER_EXPIRED',
    });
    expect(h.db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'admin-1',
        event: 'EXAM_TRANSFER_DENIED_EXPIRED',
        resourceId: 'tr-1',
      }),
    });
  });

  it('returns 409 ATTEMPT_CLOSED (not EXAM_TRANSFER_EXPIRED) when attempt is closed even if store marks currentStatus EXPIRED', async () => {
    const h = createHarness();
    h.securityStore.reviewExamTransferRequest.mockResolvedValueOnce({
      ok: false,
      reason: 'ATTEMPT_CLOSED',
      currentStatus: 'EXPIRED',
    });

    const err = await h.adminController
      .approveTransfer(makeReq({ id: 'admin-1', roles: ['ADMIN'] }), 'tr-1', {})
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ConflictException);
    expect((err as { getStatus: () => number }).getStatus()).toBe(409);
    expect((err as { getResponse: () => unknown }).getResponse()).toMatchObject({
      code: 'ATTEMPT_CLOSED',
      message: 'Lượt thi đã kết thúc hoặc quá hạn, không thể duyệt chuyển máy.',
    });
    expect(h.db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'admin-1',
        event: 'EXAM_TRANSFER_DENIED_EXPIRED',
        resourceId: 'tr-1',
        metadata: expect.objectContaining({
          reason: 'ATTEMPT_CLOSED',
        }),
      }),
    });
  });

  it('returns 409 EXAM_TRANSFER_ALREADY_USED and logs EXAM_TRANSFER_DENIED_REUSED when already processed', async () => {
    const h = createHarness();
    h.securityStore.reviewExamTransferRequest.mockResolvedValueOnce({
      ok: false,
      reason: 'NOT_PENDING',
      currentStatus: 'CONSUMED',
    });

    const err = await h.adminController
      .approveTransfer(makeReq({ id: 'admin-1', roles: ['ADMIN'] }), 'tr-1', {})
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ConflictException);
    expect((err as { getStatus: () => number }).getStatus()).toBe(409);
    expect((err as { getResponse: () => unknown }).getResponse()).toMatchObject({
      code: 'EXAM_TRANSFER_ALREADY_USED',
    });
    expect(h.db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'admin-1',
        event: 'EXAM_TRANSFER_DENIED_REUSED',
        resourceId: 'tr-1',
      }),
    });
  });

  it('allows TEACHER to reject transfer request in their class and logs EXAM_TRANSFER_REJECTED', async () => {
    const h = createHarness();
    h.securityStore.reviewExamTransferRequest.mockResolvedValueOnce({
      ok: true,
      request: makeTransferRow({ status: 'REJECTED' }),
    });
    h.securityStore.getExamTransferRequestById
      .mockResolvedValueOnce(makeTransferRow())
      .mockResolvedValueOnce(makeTransferRow({ status: 'REJECTED', reviewNote: 'Chưa xác minh' }));

    const res = await h.adminController.rejectTransfer(
      makeReq({ id: 'teacher-1', roles: ['TEACHER'] }),
      'tr-1',
      { note: 'Chưa xác minh' },
    );

    expect(res.status).toBe('REJECTED');
    expect(h.db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'teacher-1',
        event: 'EXAM_TRANSFER_REJECTED',
      }),
    });
    expect(h.db.notification.create).toHaveBeenCalledTimes(1);
  });
});

describe('SecurityAdminController — ADMIN-only least privilege & Step-up MFA enforcement', () => {
  it('blocks TEACHER with 403 on all ADMIN-only endpoints', async () => {
    const h = createHarness();
    const teacherReq = makeReq({ id: 'teacher-1', roles: ['TEACHER'] });

    const calls: Array<() => unknown> = [
      () => h.adminController.getPolicy(teacherReq),
      () => h.adminController.updatePolicy(teacherReq, { watermarkEnabled: true }),
      () =>
        h.adminController.lookupWatermark(teacherReq, {
          traceCode: 'ABCD-2345',
          reason: 'Điều tra nghi vấn lộ đề thi',
        }),
      () =>
        h.adminController.recoverUserDevices(teacherReq, 'stu-1', {
          action: 'RESET_ALL_DEVICES',
          reason: 'Học sinh mất điện thoại',
        }),
      () => h.adminController.googleEmailAudit(teacherReq, {}),
      () => h.adminController.listSessions(teacherReq, {}),
      () => h.adminController.revokeSession(teacherReq, 'sess-1', { reason: 'Kiểm tra bảo mật' }),
      () =>
        h.adminController.revokeUserSessions(teacherReq, 'stu-1', { reason: 'Kiểm tra bảo mật' }),
      () => h.adminController.listUserDevices(teacherReq, 'stu-1'),
      () => h.adminController.listAlerts(teacherReq, {}),
      () => h.adminController.getAlertDetail(teacherReq, 'alert-1'),
      () => h.adminController.reviewAlert(teacherReq, 'alert-1', { status: 'RESOLVED' }),
      () => h.adminController.runRetention(teacherReq),
    ];

    for (const fn of calls) {
      const err = await Promise.resolve().then(fn).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ForbiddenException);
      expect((err as { getStatus: () => number }).getStatus()).toBe(403);
    }
  });

  it('enforces STEP_UP_REQUIRED (403) when ANTI_SHARE_ADMIN_MFA_ENABLED=true and step-up is missing or expired', async () => {
    const h = createHarness({
      ANTI_SHARE_ADMIN_MFA_ENABLED: 'true',
      ANTI_SHARE_STEP_UP_TTL_SECONDS: '900',
    });

    // Missing step-up
    const noStepUpReq = makeReq({ id: 'admin-1', roles: ['ADMIN'], stepUpVerifiedAt: null });
    const errMissing = await h.adminController
      .updatePolicy(noStepUpReq, { watermarkEnabled: true })
      .catch((e: unknown) => e);
    expect(errMissing).toBeInstanceOf(ForbiddenException);
    expect((errMissing as { getResponse: () => unknown }).getResponse()).toMatchObject({
      code: 'STEP_UP_REQUIRED',
    });

    // Expired step-up (20 minutes ago > 15 minute TTL)
    const expiredReq = makeReq({
      id: 'admin-1',
      roles: ['ADMIN'],
      stepUpVerifiedAt: new Date(Date.now() - 20 * 60_000),
    });
    const errExpired = await h.adminController
      .lookupWatermark(expiredReq, {
        traceCode: 'ABCD-2345',
        reason: 'Kiểm tra ảnh chụp đề bị chia sẻ',
      })
      .catch((e: unknown) => e);
    expect(errExpired).toBeInstanceOf(ForbiddenException);
    expect((errExpired as { getResponse: () => unknown }).getResponse()).toMatchObject({
      code: 'STEP_UP_REQUIRED',
    });

    // Fresh step-up (1 minute ago) succeeds and writes SECURITY_POLICY_UPDATED AuditLog
    const freshReq = makeReq({
      id: 'admin-1',
      roles: ['ADMIN'],
      stepUpVerifiedAt: new Date(Date.now() - 60_000),
    });
    const updated = await h.adminController.updatePolicy(freshReq, { watermarkEnabled: true });
    expect(updated.watermarkEnabled).toBe(true);
    expect(h.db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'admin-1',
        event: 'SECURITY_POLICY_UPDATED',
      }),
    });
  });

  it('executes ADMIN device recovery actions with DEVICE_RECOVERY_ADMIN audit log and student notification', async () => {
    const h = createHarness();
    const adminReq = makeReq({ id: 'admin-1', roles: ['ADMIN'] });

    const res = await h.adminController.recoverUserDevices(adminReq, 'stu-1', {
      action: 'RESET_ALL_DEVICES',
      reason: 'Học sinh bị hỏng điện thoại đã xác minh qua GVCN',
    });

    expect(res).toMatchObject({
      ok: true,
      userId: 'stu-1',
      action: 'RESET_ALL_DEVICES',
      revokedDeviceCount: 2,
      revokedSessionCount: 1,
      clearedQuotaEvents: 2,
    });
    expect(h.db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'admin-1',
        event: 'DEVICE_RECOVERY_ADMIN',
        resourceId: 'stu-1',
      }),
    });
    expect(h.db.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'stu-1',
        type: 'SYSTEM',
      }),
    });
  });

  it('returns accurate Google Email Audit (Measure 003) using buildGoogleEmailAuditResponse', async () => {
    const h = createHarness({ GOOGLE_STRICT_VERIFIED_EMAIL_ONLY: 'true' });
    h.db.user.findMany.mockResolvedValueOnce([
      {
        id: 'stu-ok',
        username: 'hs.ok',
        fullName: 'Học sinh chuẩn',
        className: '12A1',
        roles: ['STUDENT'],
        email: 'hs.ok@gmail.com',
        googleEmail: 'hs.ok@gmail.com',
        googleAccountId: 'g-1',
        googleLinkedAt: new Date('2026-12-01T00:00:00Z'),
      },
      {
        id: 'stu-mismatch',
        username: 'hs.diff',
        fullName: 'Học sinh lệch email',
        className: '12A1',
        roles: ['STUDENT'],
        email: 'banbe@gmail.com',
        googleEmail: 'chinhchu@gmail.com',
        googleAccountId: 'g-2',
        googleLinkedAt: new Date('2026-12-02T00:00:00Z'),
      },
      {
        id: 'stu-multi',
        username: 'hs.multi',
        fullName: 'Học sinh nhiều email',
        className: '12A2',
        roles: ['STUDENT'],
        email: 'a@gmail.com, b@gmail.com',
        googleEmail: 'a@gmail.com',
        googleAccountId: 'g-3',
        googleLinkedAt: new Date('2026-12-03T00:00:00Z'),
      },
    ]);

    const report = await h.adminController.googleEmailAudit(
      makeReq({ id: 'admin-1', roles: ['ADMIN'] }),
      { filter: 'MISMATCH' },
    );

    expect(report.strictVerifiedEmailOnly).toBe(true);
    expect(report.summary).toMatchObject({
      totalStudents: 3,
      verifiedLinkedCount: 3,
      mismatchCount: 1,
      multiEmailProfileCount: 1,
    });
    expect(report.items).toHaveLength(1);
    expect(report.items[0]?.userId).toBe('stu-mismatch');
    expect(report.items[0]?.issue).toBe('MISMATCH');
  });
});

describe('SecurityStudentController — lostDevice revoke bypasses quota, Watermark, Retention & Monitoring', () => {
  it('allows student lostDevice=true revoke without counting toward 30-day quota and logs DEVICE_LOST_REPORTED', async () => {
    const h = createHarness();
    const stuReq = makeReq({ id: 'stu-1', roles: ['STUDENT'], sessionId: 'sess-stu-1' });

    const res = await h.studentController.revokeDevice(stuReq, 'dev-lost', {
      lostDevice: true,
      reason: 'Mất điện thoại trên xe buýt',
    });

    expect(res).toMatchObject({
      ok: true,
      lostDevice: true,
      countsTowardQuota: false,
    });
    expect(h.securityStore.revokeTrustedDevice).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'stu-1',
        deviceId: 'dev-lost',
        eventType: 'LOST_DEVICE_REVOKE',
        countsTowardQuota: false,
      }),
    );
    expect(h.db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'stu-1',
        event: 'DEVICE_LOST_REPORTED',
        resourceId: 'dev-lost',
      }),
    });
  });

  it('logs WATERMARK_LOOKUP on every admin traceCode lookup and rate-limits at 10/min/admin', async () => {
    const h = createHarness({ ANTI_SHARE_WATERMARK_ENABLED: 'true' });
    const adminReq = makeReq({ id: 'admin-1', roles: ['ADMIN'] });

    // Found lookup writes AuditLog
    const found = await h.adminController.lookupWatermark(adminReq, {
      traceCode: 'abcd2345',
      reason: 'Kiểm tra ảnh chụp đề thi nghi vấn rò rỉ',
    });
    expect(found.found).toBe(true);
    expect(found.match?.traceCode).toBe('ABCD-2345');
    expect(found.match?.student.username).toBe('hs01');
    expect(h.db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'admin-1',
        event: 'WATERMARK_LOOKUP',
        metadata: expect.objectContaining({
          traceCode: 'ABCD-2345',
          found: true,
        }),
      }),
    });

    // Not-found lookup STILL writes AuditLog
    h.securityStore.lookupWatermarkGrant.mockResolvedValueOnce(null);
    const missing = await h.adminController.lookupWatermark(adminReq, {
      traceCode: 'ZZZZ-9999',
      reason: 'Kiểm tra mã không tồn tại trong hệ thống',
    });
    expect(missing.found).toBe(false);
    expect(h.db.auditLog.create).toHaveBeenLastCalledWith({
      data: expect.objectContaining({
        userId: 'admin-1',
        event: 'WATERMARK_LOOKUP',
        metadata: expect.objectContaining({
          traceCode: 'ZZZZ-9999',
          found: false,
        }),
      }),
    });

    // 8 more lookups (total 10) succeed, 11th triggers HTTP 429
    for (let i = 0; i < 8; i++) {
      await h.adminController.lookupWatermark(adminReq, {
        traceCode: 'ABCD-2345',
        reason: `Tra cứu điều tra lần thứ ${i + 3}`,
      });
    }
    const rateLimited = await h.adminController
      .lookupWatermark(adminReq, {
        traceCode: 'ABCD-2345',
        reason: 'Tra cứu vượt quá 10 lần/phút',
      })
      .catch((e: unknown) => e);
    expect(rateLimited).toBeInstanceOf(HttpException);
    expect((rateLimited as { getStatus: () => number }).getStatus()).toBe(429);

    // Student watermark respects watermarkEnabled flag
    const wm = await h.studentController.watermark(
      makeReq({ id: 'stu-1', roles: ['STUDENT'] }),
      { attemptId: 'att-1' },
    );
    expect(wm).toEqual({ enabled: true, traceCode: 'ABCD-2345' });
  });

  it('runs retention purge without ever deleting AuditLog, ExamAttempt, TrustedDevice, or DeviceChangeEvent', async () => {
    const h = createHarness();
    const res = await h.adminController.runRetention(
      makeReq({ id: 'admin-1', roles: ['ADMIN'] }),
    );

    expect(res).toMatchObject({
      retentionDays: 90,
      expiredTransfersMarked: 2,
      deletedChallenges: 5,
      deletedSessions: 12,
      deletedRiskEvents: 40,
      deletedSecurityAlerts: 4,
      deletedWatermarkGrants: 18,
    });
    expect(h.securityStore.purgeExpiredSecurityRecords).toHaveBeenCalledTimes(1);
    expect(h.db.auditLog.deleteMany).not.toHaveBeenCalled();
    expect(h.db.examAttempt.deleteMany).not.toHaveBeenCalled();
    expect(h.db.trustedDevice.deleteMany).not.toHaveBeenCalled();
    expect(h.db.deviceChangeEvent.deleteMany).not.toHaveBeenCalled();
    expect(h.db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'admin-1',
        event: 'SECURITY_RETENTION_PURGE',
      }),
    });
  });

  it('records high-risk signal, upserts explainable SecurityAlert, and deduplicates ADMIN notifications', async () => {
    const h = createHarness();
    h.securityStore.listUserRiskEvents.mockResolvedValue([
      {
        id: 'prev-1',
        userId: 'stu-1',
        signalType: 'SESSION_CONFLICT',
        windowKey: 'prev-sess-1',
        ipPrefix: '14.232.10.0/24',
        deviceId: 'dev-2',
        attemptId: null,
        metadata: {},
        createdAt: new Date('2026-12-18T07:55:00.000Z'),
      },
    ]);
    h.db.user.findMany.mockResolvedValue([{ id: 'admin-1' }, { id: 'admin-2' }]);
    h.db.notification.createMany.mockResolvedValue({ count: 2 });

    const now = new Date('2026-12-18T08:00:00.000Z');
    const first = await h.monitoring.recordAndEvaluateSignal({
      userId: 'stu-1',
      signalType: 'EXAM_LOCK_VIOLATION',
      attemptId: 'att-1',
      ip: '118.70.44.88',
      now,
    });

    expect(first.monitoringEnabled).toBe(true);
    expect(first.evaluation.riskLevel).toBe('HIGH');
    expect(first.evaluation.shouldCreateAlert).toBe(true);
    expect(first.notifiedAdminCount).toBe(2);
    expect(h.securityStore.recordRiskSignal).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'stu-1',
        ipPrefix: '118.70.44.0/24',
        upsertAlert: expect.objectContaining({
          severity: 'HIGH',
          confidence: 'HIGH',
          reasons: expect.arrayContaining([
            expect.objectContaining({ signalType: 'EXAM_LOCK_VIOLATION' }),
            expect.objectContaining({ signalType: 'SESSION_CONFLICT' }),
          ]),
        }),
      }),
    );

    // Repeat within same hour does NOT spam admins again
    const second = await h.monitoring.recordAndEvaluateSignal({
      userId: 'stu-1',
      signalType: 'EXAM_LOCK_VIOLATION',
      attemptId: 'att-2',
      ip: '118.70.44.88',
      now,
    });
    expect(second.notifiedAdminCount).toBe(0);
    expect(h.db.notification.createMany).toHaveBeenCalledTimes(1);
  });

  it('rejects empty PATCH /policy payload with 400 BadRequest', async () => {
    const h = createHarness();
    const err = await h.adminController
      .updatePolicy(makeReq({ id: 'admin-1', roles: ['ADMIN'] }), {})
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
  });
});
