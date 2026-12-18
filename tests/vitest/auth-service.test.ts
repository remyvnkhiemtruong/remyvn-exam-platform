import { createRequire } from 'node:module';
import type { Request, Response } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../apps/api/src/common/security.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../apps/api/src/common/security')>();
  return {
    ...actual,
    hashPassword: vi.fn(async (password: string) => `mock-scrypt$${password}`),
    verifyPassword: vi.fn(
      async (password: string, hash: string) => hash === `mock-scrypt$${password}`,
    ),
  };
});

import { AuthService, type AuthRequest } from '../../apps/api/src/auth/auth.service';
import type { DbService } from '../../apps/api/src/common/db.service';
import { digest, hashPassword } from '../../apps/api/src/common/security.ts';

const requireApi = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  UnauthorizedException,
} = requireApi('@nestjs/common') as typeof import('@nestjs/common');

function createMockDb() {
  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(1),
    user: {
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    studentRoster: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    classEnrollmentRequest: {
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({
        id: 'req-1',
        classId: 'cls-1',
        status: 'PENDING',
        note: '',
        createdAt: new Date('2026-12-17T08:00:00.000Z'),
        reviewedAt: null,
      }),
      update: vi.fn().mockResolvedValue({ id: 'req-1' }),
      upsert: vi.fn(),
    },
    onlineClassMember: {
      count: vi.fn().mockResolvedValue(0),
      findUnique: vi.fn().mockResolvedValue(null),
    },
    onlineClassTeacher: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    notification: {
      createMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    session: {
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      create: vi.fn().mockResolvedValue({ id: 'sess-new' }),
    },
    auditLog: {
      create: vi.fn().mockResolvedValue({ id: 'audit-1' }),
    },
  };

  const db = {
    $transaction: vi.fn(async <T>(cb: (client: typeof tx) => Promise<T>) => cb(tx)),
    onlineClass: {
      findFirst: vi.fn().mockResolvedValue(null),
      count: vi.fn().mockResolvedValue(0),
    },
    studentRoster: {
      findUnique: vi.fn().mockResolvedValue(null),
    },
    user: {
      findUnique: vi.fn().mockResolvedValue(null),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    classEnrollmentRequest: {
      findUnique: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
    },
    onlineClassMember: {
      count: vi.fn().mockResolvedValue(0),
    },
    examAccessGrant: {
      findFirst: vi.fn().mockResolvedValue(null),
    },
    session: {
      findUnique: vi.fn().mockResolvedValue(null),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    auditLog: {
      create: vi.fn().mockResolvedValue({ id: 'audit-1' }),
    },
  };

  return { db, tx };
}

function makeOnlineClass(overrides: Partial<{ id: string; title: string }> = {}) {
  return {
    id: overrides.id ?? 'cls-1',
    title: overrides.title ?? 'Lớp Toán 12A',
    subjectName: 'Toán',
    teacherName: 'Cô Lan',
  };
}

function makeAuthReq(
  opts: {
    method?: string;
    path?: string;
    cookie?: string;
    csrfHeader?: string;
    ip?: string;
  } = {},
): AuthRequest {
  const headers: Record<string, string | undefined> = {
    'x-csrf-token': opts.csrfHeader,
  };
  return {
    method: opts.method ?? 'GET',
    path: opts.path ?? '/api/v1/exams',
    ip: opts.ip ?? '127.0.0.1',
    socket: { remoteAddress: opts.ip ?? '127.0.0.1' },
    cookies: opts.cookie !== undefined ? { exam_session: opts.cookie } : {},
    header: (name: string) => headers[name.toLowerCase()],
  } as unknown as AuthRequest;
}

function makeMockRes() {
  return {
    cookie: vi.fn(),
    clearCookie: vi.fn(),
  } as unknown as Response & {
    cookie: ReturnType<typeof vi.fn>;
    clearCookie: ReturnType<typeof vi.fn>;
  };
}

function withEnv(overrides: Record<string, string | undefined>, fn: () => Promise<void> | void) {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(overrides)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const restore = () => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  const result = fn();
  if (result && typeof (result as Promise<void>).finally === 'function') {
    return (result as Promise<void>).finally(restore);
  }
  restore();
  return undefined;
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('AuthService.registerTempStudent', () => {
  it('throws 404 fast-fail on roster lookup miss without calling hashPassword', async () => {
    const { db } = createMockDb();
    const service = new AuthService(db as unknown as DbService);
    vi.mocked(hashPassword).mockClear();

    db.onlineClass.findFirst.mockResolvedValueOnce(makeOnlineClass());
    db.studentRoster.findUnique.mockResolvedValueOnce(null);

    const err = await service
      .registerTempStudent({
        fullName: 'Nguyễn Văn Đạt',
        className: 'Lớp: 12/1',
        onlineClassId: 'cls-1',
      })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(NotFoundException);
    expect(db.studentRoster.findUnique).toHaveBeenCalledWith({
      where: {
        normalizedName_normalizedClass: {
          normalizedName: 'nguyen van dat',
          normalizedClass: '121',
        },
      },
    });
    expect(hashPassword).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('rejects invalid name/class (400) and missing/unpublished online class (404) without hashing', async () => {
    const { db } = createMockDb();
    const service = new AuthService(db as unknown as DbService);
    vi.mocked(hashPassword).mockClear();

    await expect(
      service.registerTempStudent({ fullName: 'A', className: '12A1', onlineClassId: 'cls-1' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.registerTempStudent({
        fullName: 'Nguyễn An',
        className: '1',
        onlineClassId: 'cls-1',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    db.onlineClass.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.registerTempStudent({
        fullName: 'Nguyễn An',
        className: '12A1',
        onlineClassId: 'missing-cls',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(hashPassword).not.toHaveBeenCalled();
  });

  it('Branch A (unclaimed roster): creates user, atomically claims roster, creates PENDING request, notifies ADMINs + teachers with /admin?tab=users', async () => {
    const { db, tx } = createMockDb();
    const service = new AuthService(db as unknown as DbService);
    vi.mocked(hashPassword).mockClear();

    const onlineClass = makeOnlineClass({ id: 'cls-toan', title: 'Lớp Toán 12A1' });
    db.onlineClass.findFirst.mockResolvedValueOnce(onlineClass);
    db.studentRoster.findUnique.mockResolvedValueOnce({
      id: 'roster-1',
      fullName: 'Nguyễn Văn An',
      className: '12A1',
      grade: null,
      normalizedName: 'nguyen van an',
      normalizedClass: '12A1',
      claimedUserId: null,
    });

    tx.user.findFirst.mockResolvedValueOnce(null);
    tx.user.create.mockImplementationOnce(async ({ data }: { data: Record<string, unknown> }) => ({
      id: 'stu-new-1',
      username: data.username,
      fullName: data.fullName,
      className: data.className,
      grade: data.grade,
    }));
    tx.studentRoster.updateMany.mockResolvedValueOnce({ count: 1 });
    // Admin 'adm-1' is also listed as teacher to verify deduplication
    tx.user.findMany.mockResolvedValueOnce([{ id: 'adm-1' }, { id: 'adm-2' }]);
    tx.onlineClassTeacher.findMany.mockResolvedValueOnce([
      { userId: 'adm-1' },
      { userId: 'tch-1' },
    ]);

    const res = await service.registerTempStudent({
      fullName: 'Nguyễn Văn An',
      className: 'Lớp: 12.A1',
      onlineClassId: 'cls-toan',
    });

    expect(hashPassword).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({
      username: '12a1.nguyenvanan',
      fullName: 'Nguyễn Văn An',
      className: '12A1',
      grade: 12,
      onlineClass,
      enrollmentPending: true,
    });
    expect(res.password).toMatch(/^[A-Z][a-z]{3}[2-9]{4}$/);

    // Atomic claim requires claimedUserId: null
    expect(tx.studentRoster.updateMany).toHaveBeenCalledWith({
      where: { id: 'roster-1', claimedUserId: null },
      data: { claimedUserId: 'stu-new-1' },
    });

    // Pending enrollment request created
    expect(tx.classEnrollmentRequest.create).toHaveBeenCalledWith({
      data: {
        userId: 'stu-new-1',
        classId: 'cls-toan',
        status: 'PENDING',
      },
    });

    // Deduplicated reviewer notifications pointing to /admin?tab=users
    expect(tx.notification.createMany).toHaveBeenCalledTimes(1);
    const notifArgs = tx.notification.createMany.mock.calls[0]?.[0] as {
      data: Array<{ userId: string; type: string; href: string; title: string; body: string }>;
    };
    expect(notifArgs.data.map((n) => n.userId).sort()).toEqual(['adm-1', 'adm-2', 'tch-1']);
    for (const item of notifArgs.data) {
      expect(item.type).toBe('SYSTEM');
      expect(item.href).toBe('/admin?tab=users');
      expect(item.title).toContain('Nguyễn Văn An');
    }

    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: 'stu-new-1',
          event: 'SELF_REGISTER_ROSTER',
          resourceId: 'cls-toan',
        }),
      }),
    );
  });

  it('Branch A: retries cleanly on P2002 username collision and increments suffix without re-trying failed candidate', async () => {
    const { db, tx } = createMockDb();
    const service = new AuthService(db as unknown as DbService);

    db.onlineClass.findFirst.mockResolvedValueOnce(makeOnlineClass());
    db.studentRoster.findUnique.mockResolvedValueOnce({
      id: 'roster-2',
      fullName: 'Trần Minh Khôi',
      className: '11B2',
      grade: 11,
      normalizedName: 'tran minh khoi',
      normalizedClass: '11B2',
      claimedUserId: null,
    });

    const attemptedUsernames: string[] = [];
    const committedByRace = new Set<string>();
    tx.user.findFirst.mockImplementation(
      async ({ where }: { where: { username: { equals: string } } }) =>
        committedByRace.has(where.username.equals.toLowerCase()) ? { id: 'other' } : null,
    );
    tx.user.create.mockImplementation(async ({ data }: { data: { username: string } }) => {
      attemptedUsernames.push(data.username);
      if (attemptedUsernames.length === 1) {
        committedByRace.add(data.username.toLowerCase());
        throw { code: 'P2002', meta: { target: ['username'] } };
      }
      if (attemptedUsernames.length === 2) {
        committedByRace.add(data.username.toLowerCase());
        throw { code: 'P2002', meta: { target: 'User_username_key' } };
      }
      return {
        id: 'stu-retry-ok',
        username: data.username,
        fullName: 'Trần Minh Khôi',
        className: '11B2',
        grade: 11,
      };
    });
    tx.user.findMany.mockResolvedValue([{ id: 'adm-1' }]);

    const res = await service.registerTempStudent({
      fullName: 'Trần Minh Khôi',
      className: '11B2',
      onlineClassId: 'cls-1',
    });

    expect(db.$transaction).toHaveBeenCalledTimes(3);
    expect(attemptedUsernames).toEqual([
      '11b2.tranminhkhoi',
      '11b2.tranminhkhoi2',
      '11b2.tranminhkhoi3',
    ]);
    expect(res.username).toBe('11b2.tranminhkhoi3');
    expect(res.enrollmentPending).toBe(true);
  });

  it('Branch A: throws 409 Conflict when atomic roster claim loses race (count === 0)', async () => {
    const { db, tx } = createMockDb();
    const service = new AuthService(db as unknown as DbService);

    db.onlineClass.findFirst.mockResolvedValueOnce(makeOnlineClass());
    db.studentRoster.findUnique.mockResolvedValueOnce({
      id: 'roster-race',
      fullName: 'Lê Thu Hà',
      className: '10A1',
      grade: 10,
      normalizedName: 'le thu ha',
      normalizedClass: '10A1',
      claimedUserId: null,
    });
    tx.user.create.mockResolvedValueOnce({
      id: 'stu-race',
      username: '10a1.lethuha',
      fullName: 'Lê Thu Hà',
      className: '10A1',
      grade: 10,
    });
    tx.studentRoster.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(
      service.registerTempStudent({
        fullName: 'Lê Thu Hà',
        className: '10A1',
        onlineClassId: 'cls-1',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.classEnrollmentRequest.create).not.toHaveBeenCalled();
  });

  it('Branch B (claimed roster): blocks re-issue with 409 (without hashing) for activated, Google-linked, examAccess, enrolled, or REJECTED accounts', async () => {
    const baseUser = {
      id: 'stu-claimed',
      username: '12a1.nguyenvanb',
      fullName: 'Nguyễn Văn B',
      className: '12A1',
      grade: 12,
      active: true,
      mustChangePassword: true,
      googleAccountId: null as string | null,
      examAccess: false,
      _count: { classMemberships: 0 },
    };

    const blockingCases: Array<{
      name: string;
      userOverrides?: Partial<typeof baseUser>;
      existingRequest?: { id: string; status: string } | null;
    }> = [
      { name: '!mustChangePassword', userOverrides: { mustChangePassword: false } },
      { name: 'googleAccountId != null', userOverrides: { googleAccountId: 'google-sub-123' } },
      { name: 'examAccess === true', userOverrides: { examAccess: true } },
      { name: 'classMemberships > 0', userOverrides: { _count: { classMemberships: 1 } } },
      {
        name: 'existing ClassEnrollmentRequest.status === REJECTED',
        existingRequest: { id: 'req-rej', status: 'REJECTED' },
      },
    ];

    for (const tc of blockingCases) {
      const { db } = createMockDb();
      const service = new AuthService(db as unknown as DbService);
      vi.mocked(hashPassword).mockClear();

      db.onlineClass.findFirst.mockResolvedValueOnce(makeOnlineClass());
      db.studentRoster.findUnique.mockResolvedValueOnce({
        id: 'roster-b',
        fullName: 'Nguyễn Văn B',
        className: '12A1',
        grade: 12,
        normalizedName: 'nguyen van b',
        normalizedClass: '12A1',
        claimedUserId: 'stu-claimed',
      });
      db.user.findUnique.mockResolvedValueOnce({ ...baseUser, ...tc.userOverrides });
      db.classEnrollmentRequest.findUnique.mockResolvedValueOnce(tc.existingRequest ?? null);

      const err = await service
        .registerTempStudent({
          fullName: 'Nguyễn Văn B',
          className: '12A1',
          onlineClassId: 'cls-1',
        })
        .catch((e: unknown) => e);

      expect(err, `case ${tc.name} should throw ConflictException`).toBeInstanceOf(
        ConflictException,
      );
      expect(hashPassword, `case ${tc.name} must not call hashPassword`).not.toHaveBeenCalled();
      expect(db.$transaction, `case ${tc.name} must not open tx`).not.toHaveBeenCalled();
    }
  });

  it('Branch B (claimed roster): re-issues temp password for unactivated student and refreshes createdAt when reopening prior APPROVED request', async () => {
    vi.useFakeTimers();
    const reopenedAt = new Date('2026-12-17T10:30:00.000Z');
    vi.setSystemTime(reopenedAt);

    const { db, tx } = createMockDb();
    const service = new AuthService(db as unknown as DbService);
    vi.mocked(hashPassword).mockClear();

    const onlineClass = makeOnlineClass({ id: 'cls-1', title: 'Lớp Lý 12A' });
    db.onlineClass.findFirst.mockResolvedValueOnce(onlineClass);
    db.studentRoster.findUnique.mockResolvedValueOnce({
      id: 'roster-b-ok',
      fullName: 'Phạm Thị C',
      className: '12A1',
      grade: 12,
      normalizedName: 'pham thi c',
      normalizedClass: '12A1',
      claimedUserId: 'stu-unactivated',
    });
    db.user.findUnique.mockResolvedValueOnce({
      id: 'stu-unactivated',
      username: '12a1.phamthic',
      fullName: 'Phạm Thị C',
      className: '12A1',
      grade: 12,
      active: true,
      mustChangePassword: true,
      googleAccountId: null,
      examAccess: false,
      _count: { classMemberships: 0 },
    });
    db.classEnrollmentRequest.findUnique.mockResolvedValueOnce({
      id: 'req-prev-approved',
      status: 'APPROVED',
    });

    tx.onlineClassMember.count.mockResolvedValueOnce(0);
    tx.user.updateMany.mockResolvedValueOnce({ count: 1 });
    tx.onlineClassMember.findUnique.mockResolvedValueOnce(null);
    tx.classEnrollmentRequest.findUnique.mockResolvedValueOnce({
      id: 'req-prev-approved',
      status: 'APPROVED',
    });
    tx.user.findMany.mockResolvedValueOnce([{ id: 'adm-1' }]);
    tx.onlineClassTeacher.findMany.mockResolvedValueOnce([{ userId: 'tch-9' }]);

    const res = await service.registerTempStudent({
      fullName: 'Phạm Thị C',
      className: '12A1',
      onlineClassId: 'cls-1',
    });

    expect(hashPassword).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({
      username: '12a1.phamthic',
      fullName: 'Phạm Thị C',
      className: '12A1',
      grade: 12,
      onlineClass,
      enrollmentPending: true,
    });
    expect(tx.user.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'stu-unactivated',
        active: true,
        mustChangePassword: true,
        googleAccountId: null,
        examAccess: false,
      },
      data: { passwordHash: `mock-scrypt$${res.password}`, mustChangePassword: true },
    });
    expect(tx.classEnrollmentRequest.update).toHaveBeenCalledWith({
      where: { id: 'req-prev-approved' },
      data: {
        status: 'PENDING',
        note: '',
        reviewedById: null,
        reviewedAt: null,
        createdAt: reopenedAt,
      },
    });
    expect(tx.notification.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({ userId: 'adm-1', href: '/admin?tab=users' }),
        expect.objectContaining({ userId: 'tch-9', href: '/admin?tab=users' }),
      ]),
    });
    expect(tx.session.deleteMany).toHaveBeenCalledWith({ where: { userId: 'stu-unactivated' } });
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: 'stu-unactivated',
          event: 'TEMP_PASSWORD_ISSUED',
        }),
      }),
    );
  });
});

describe('AuthService.requestClassEnrollment', () => {
  it('rejects ADMIN and TEACHER accounts with 403 ForbiddenException', async () => {
    for (const roles of [['ADMIN'], ['TEACHER'], ['ADMIN', 'TEACHER']]) {
      const { db } = createMockDb();
      const service = new AuthService(db as unknown as DbService);
      db.user.findUnique.mockResolvedValueOnce({
        id: 'staff-1',
        username: 'staff1',
        fullName: 'Giáo viên A',
        className: null,
        active: true,
        roles,
      });

      await expect(service.requestClassEnrollment('staff-1', 'cls-1')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(db.$transaction).not.toHaveBeenCalled();
    }
  });

  it('returns ALREADY_MEMBER when student is already enrolled and alreadyPending when PENDING', async () => {
    const onlineClass = makeOnlineClass();
    const student = {
      id: 'stu-1',
      username: '12a1.sv1',
      fullName: 'Sinh viên 1',
      className: '12A1',
      active: true,
      roles: ['STUDENT'],
    };

    // Case 1: ALREADY_MEMBER
    const { db: db1, tx: tx1 } = createMockDb();
    const svc1 = new AuthService(db1 as unknown as DbService);
    db1.user.findUnique.mockResolvedValueOnce(student);
    db1.onlineClass.findFirst.mockResolvedValueOnce(onlineClass);
    tx1.onlineClassMember.findUnique.mockResolvedValueOnce({ id: 'mem-1' });

    const r1 = await svc1.requestClassEnrollment('stu-1', 'cls-1');
    expect(r1).toEqual({
      status: 'ALREADY_MEMBER',
      alreadyMember: true,
      alreadyPending: false,
      onlineClass,
    });
    expect(tx1.classEnrollmentRequest.upsert).not.toHaveBeenCalled();

    // Case 2: ALREADY_PENDING
    const { db: db2, tx: tx2 } = createMockDb();
    const svc2 = new AuthService(db2 as unknown as DbService);
    db2.user.findUnique.mockResolvedValueOnce(student);
    db2.onlineClass.findFirst.mockResolvedValueOnce(onlineClass);
    tx2.onlineClassMember.findUnique.mockResolvedValueOnce(null);
    const createdAt = new Date('2026-12-16T09:00:00.000Z');
    tx2.classEnrollmentRequest.findUnique.mockResolvedValueOnce({
      id: 'req-pend',
      classId: 'cls-1',
      status: 'PENDING',
      note: '',
      createdAt,
      reviewedAt: null,
    });

    const r2 = await svc2.requestClassEnrollment('stu-1', 'cls-1');
    expect(r2).toMatchObject({
      status: 'PENDING',
      alreadyMember: false,
      alreadyPending: true,
      onlineClass,
      request: {
        id: 'req-pend',
        classId: 'cls-1',
        status: 'PENDING',
        createdAt: createdAt.toISOString(),
      },
    });
    expect(tx2.classEnrollmentRequest.upsert).not.toHaveBeenCalled();
    expect(tx2.notification.createMany).not.toHaveBeenCalled();
  });

  it('re-opens REJECTED enrollment request to PENDING with fresh createdAt and reviewer notifications', async () => {
    vi.useFakeTimers();
    const now = new Date('2026-12-17T11:45:00.000Z');
    vi.setSystemTime(now);

    const { db, tx } = createMockDb();
    const service = new AuthService(db as unknown as DbService);
    const onlineClass = makeOnlineClass({ id: 'cls-en', title: 'Lớp Anh 12' });

    db.user.findUnique.mockResolvedValueOnce({
      id: 'stu-2',
      username: '12a2.sv2',
      fullName: 'Trần Văn B',
      className: '12A2',
      active: true,
      roles: ['STUDENT'],
    });
    db.onlineClass.findFirst.mockResolvedValueOnce(onlineClass);
    tx.onlineClassMember.findUnique.mockResolvedValueOnce(null);
    tx.classEnrollmentRequest.findUnique.mockResolvedValueOnce({
      id: 'req-rej-1',
      classId: 'cls-en',
      status: 'REJECTED',
      note: 'Sai lớp',
      createdAt: new Date('2026-12-10T00:00:00.000Z'),
      reviewedAt: new Date('2026-12-11T00:00:00.000Z'),
    });
    tx.classEnrollmentRequest.upsert.mockResolvedValueOnce({
      id: 'req-rej-1',
      classId: 'cls-en',
      status: 'PENDING',
      note: '',
      createdAt: now,
      reviewedAt: null,
    });
    tx.user.findMany.mockResolvedValueOnce([{ id: 'adm-1' }]);
    tx.onlineClassTeacher.findMany.mockResolvedValueOnce([{ userId: 'tch-2' }]);

    const res = await service.requestClassEnrollment('stu-2', 'cls-en');

    expect(tx.classEnrollmentRequest.upsert).toHaveBeenCalledWith({
      where: { userId_classId: { userId: 'stu-2', classId: 'cls-en' } },
      create: { userId: 'stu-2', classId: 'cls-en', status: 'PENDING', createdAt: now },
      update: {
        status: 'PENDING',
        note: '',
        reviewedById: null,
        reviewedAt: null,
        createdAt: now,
      },
    });
    expect(tx.notification.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({ userId: 'adm-1', href: '/admin?tab=users' }),
        expect.objectContaining({ userId: 'tch-2', href: '/admin?tab=users' }),
      ]),
    });
    expect(res).toEqual({
      status: 'PENDING',
      alreadyMember: false,
      alreadyPending: false,
      onlineClass,
      request: {
        id: 'req-rej-1',
        classId: 'cls-en',
        status: 'PENDING',
        note: '',
        createdAt: now.toISOString(),
        reviewedAt: null,
        onlineClass,
      },
    });
  });
});

describe('AuthService.authenticate', () => {
  function mockSessionUser(overrides: Record<string, unknown> = {}) {
    return {
      id: 'u-stu',
      username: '12a1.student',
      fullName: 'Học sinh A',
      roles: ['STUDENT'],
      active: true,
      examAccess: true,
      mustChangePassword: false,
      googleAccountId: 'g-123',
      googleEmail: 'student@gmail.com',
      grade: 12,
      className: '12A1',
      dateOfBirth: null,
      phone: null,
      email: null,
      schoolName: null,
      ...overrides,
    };
  }

  it('rejects missing, unknown, expired, or inactive-user session cookies with 401', async () => {
    const { db } = createMockDb();
    const service = new AuthService(db as unknown as DbService);

    await expect(service.authenticate(makeAuthReq({ cookie: '' }))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    db.session.findUnique.mockResolvedValueOnce(null);
    await expect(service.authenticate(makeAuthReq({ cookie: 'raw-tok' }))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(db.session.findUnique).toHaveBeenCalledWith({
      where: { tokenHash: digest('raw-tok') },
      include: { user: true },
    });

    db.session.findUnique.mockResolvedValueOnce({
      id: 's-exp',
      csrfToken: 'csrf-1',
      expiresAt: new Date(Date.now() - 1_000),
      user: mockSessionUser(),
    });
    await expect(service.authenticate(makeAuthReq({ cookie: 'exp-tok' }))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    db.session.findUnique.mockResolvedValueOnce({
      id: 's-inact',
      csrfToken: 'csrf-1',
      expiresAt: new Date(Date.now() + 60_000),
      user: mockSessionUser({ active: false }),
    });
    await expect(service.authenticate(makeAuthReq({ cookie: 'inact-tok' }))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('enforces CSRF token validation on POST mutations while allowing safe GET requests', async () => {
    const { db } = createMockDb();
    const service = new AuthService(db as unknown as DbService);
    const validSession = {
      id: 's-1',
      csrfToken: 'csrf-token-exact-1234',
      expiresAt: new Date(Date.now() + 3600_000),
      user: mockSessionUser(),
    };

    // GET succeeds without x-csrf-token
    db.session.findUnique.mockResolvedValueOnce(validSession);
    await expect(
      service.authenticate(makeAuthReq({ method: 'GET', path: '/api/v1/exams', cookie: 'tok' })),
    ).resolves.toBe(true);

    // POST missing CSRF -> 403
    db.session.findUnique.mockResolvedValueOnce(validSession);
    await expect(
      service.authenticate(
        makeAuthReq({ method: 'POST', path: '/api/v1/attempts', cookie: 'tok' }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // POST mismatched same-length CSRF -> 403
    db.session.findUnique.mockResolvedValueOnce(validSession);
    await expect(
      service.authenticate(
        makeAuthReq({
          method: 'POST',
          path: '/api/v1/attempts',
          cookie: 'tok',
          csrfHeader: 'csrf-token-exact-9999',
        }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // POST matching CSRF -> succeeds
    db.session.findUnique.mockResolvedValueOnce(validSession);
    await expect(
      service.authenticate(
        makeAuthReq({
          method: 'POST',
          path: '/api/v1/attempts',
          cookie: 'tok',
          csrfHeader: 'csrf-token-exact-1234',
        }),
      ),
    ).resolves.toBe(true);
  });

  it('enforces mustChangePassword allowlist and blocks all other routes with 403', async () => {
    const { db } = createMockDb();
    const service = new AuthService(db as unknown as DbService);
    const session = {
      id: 's-mcp',
      csrfToken: 'csrf-ok',
      expiresAt: new Date(Date.now() + 3600_000),
      user: mockSessionUser({ mustChangePassword: true, googleAccountId: null }),
    };

    const allowedPaths = [
      { method: 'GET', path: '/api/v1/auth/me' },
      { method: 'GET', path: '/api/v1/auth/me/' },
      { method: 'POST', path: '/api/v1/auth/change-password' },
      { method: 'POST', path: '/api/v1/auth/logout' },
    ];
    for (const route of allowedPaths) {
      db.session.findUnique.mockResolvedValueOnce(session);
      await expect(
        service.authenticate(
          makeAuthReq({
            method: route.method,
            path: route.path,
            cookie: 'tok',
            csrfHeader: 'csrf-ok',
          }),
        ),
      ).resolves.toBe(true);
    }

    const blockedPaths = [
      '/api/v1/exams',
      '/api/v1/auth/refresh',
      '/api/v1/auth/google/link-url',
      '/api/v1/attempts',
    ];
    for (const path of blockedPaths) {
      db.session.findUnique.mockResolvedValueOnce(session);
      await expect(
        service.authenticate(makeAuthReq({ method: 'GET', path, cookie: 'tok' })),
      ).rejects.toThrow(/đổi mật khẩu/i);
    }
  });

  it('enforces mustLinkGoogle allowlist for unlinked students and teachers when Google OAuth is configured and exempts admin', async () => {
    await withEnv({ GOOGLE_CLIENT_ID: 'cid-test', GOOGLE_CLIENT_SECRET: 'csec-test' }, async () => {
      const { db } = createMockDb();
      const service = new AuthService(db as unknown as DbService);

      const unlinkedStudentSession = {
        id: 's-gl',
        csrfToken: 'csrf-ok',
        expiresAt: new Date(Date.now() + 3600_000),
        user: mockSessionUser({ mustChangePassword: false, googleAccountId: null }),
      };

      const allowed = [
        { method: 'GET', path: '/api/v1/auth/me' },
        { method: 'POST', path: '/api/v1/auth/change-password' },
        { method: 'POST', path: '/api/v1/auth/logout' },
        { method: 'POST', path: '/api/v1/auth/refresh' },
        { method: 'GET', path: '/api/v1/auth/google/link-url' },
      ];
      for (const route of allowed) {
        db.session.findUnique.mockResolvedValueOnce(unlinkedStudentSession);
        await expect(
          service.authenticate(
            makeAuthReq({
              method: route.method,
              path: route.path,
              cookie: 'tok',
              csrfHeader: 'csrf-ok',
            }),
          ),
        ).resolves.toBe(true);
      }

      for (const path of ['/api/v1/exams', '/api/v1/online-classes', '/api/v1/attempts']) {
        db.session.findUnique.mockResolvedValueOnce(unlinkedStudentSession);
        const err = await service
          .authenticate(makeAuthReq({ method: 'GET', path, cookie: 'tok' }))
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(ForbiddenException);
        expect((err as Error).message).toMatch(/liên kết tài khoản Google/i);
      }

      // Teacher without Google account must also link Google before accessing portal routes
      db.session.findUnique.mockResolvedValueOnce({
        id: 's-tch',
        csrfToken: 'csrf-ok',
        expiresAt: new Date(Date.now() + 3600_000),
        user: mockSessionUser({ roles: ['TEACHER'], googleAccountId: null }),
      });
      const teacherErr = await service
        .authenticate(makeAuthReq({ method: 'GET', path: '/api/v1/admin/overview', cookie: 'tok' }))
        .catch((e: unknown) => e);
      expect(teacherErr).toBeInstanceOf(ForbiddenException);
      expect((teacherErr as Error).message).toMatch(/liên kết tài khoản Google/i);

      // Admin without Google account remains exempt
      db.session.findUnique.mockResolvedValueOnce({
        id: 's-adm',
        csrfToken: 'csrf-ok',
        expiresAt: new Date(Date.now() + 3600_000),
        user: mockSessionUser({ roles: ['ADMIN'], googleAccountId: null }),
      });
      await expect(
        service.authenticate(
          makeAuthReq({ method: 'GET', path: '/api/v1/admin/overview', cookie: 'tok' }),
        ),
      ).resolves.toBe(true);
    });
  });
});

describe('AuthService.login per-(ip, username) lockout', () => {
  it('locks out after 8 failed logins for 15 minutes per (ip, username) without affecting another IP or another username', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-17T06:00:00.000Z'));

    const { db } = createMockDb();
    const service = new AuthService(db as unknown as DbService);

    const storedUser = {
      id: 'u-lock-1',
      username: 'StudentA',
      fullName: 'Học sinh A',
      passwordHash: 'mock-scrypt$CorrectPass1',
      roles: ['STUDENT'],
      active: true,
      examAccess: true,
      mustChangePassword: false,
      googleAccountId: 'g-1',
      googleEmail: 'a@gmail.com',
      grade: 12,
      className: '12A1',
      dateOfBirth: null,
      phone: null,
      email: null,
      schoolName: null,
    };
    db.user.findFirst.mockResolvedValue(storedUser);

    const makeLoginReq = (ip: string) =>
      ({
        ip,
        socket: { remoteAddress: ip },
        cookies: {},
      }) as unknown as Request;

    // 8 failures from IP 10.0.0.1 for StudentA
    for (let i = 0; i < 8; i++) {
      await expect(
        service.login('StudentA', 'WrongPass', makeLoginReq('10.0.0.1'), makeMockRes()),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    }

    // 9th attempt from SAME IP + SAME username (case-insensitive) -> 429 BEFORE DB lookup
    const findCallsBefore9th = db.user.findFirst.mock.calls.length;
    const lockedErr = await service
      .login('  studenta  ', 'CorrectPass1', makeLoginReq('10.0.0.1'), makeMockRes())
      .catch((e: unknown) => e);
    expect(lockedErr).toBeInstanceOf(HttpException);
    expect((lockedErr as { getStatus: () => number }).getStatus()).toBe(429);
    expect(db.user.findFirst.mock.calls.length).toBe(findCallsBefore9th);

    // DIFFERENT IP for SAME username StudentA is NOT locked out and logs in cleanly!
    const otherIpRes = makeMockRes();
    const otherIpLogin = await service.login(
      'StudentA',
      'CorrectPass1',
      makeLoginReq('10.0.0.2'),
      otherIpRes,
    );
    expect(otherIpLogin.user.username).toBe('StudentA');
    expect(otherIpRes.cookie).toHaveBeenCalledWith(
      'exam_session',
      expect.any(String),
      expect.objectContaining({ httpOnly: true, path: '/' }),
    );

    // SAME IP for DIFFERENT username is also NOT locked out (gets 401, not 429)
    await expect(
      service.login('StudentB', 'WrongPass', makeLoginReq('10.0.0.1'), makeMockRes()),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    // Still locked at 14m 59s
    vi.advanceTimersByTime(15 * 60 * 1000 - 1_000);
    const stillLocked = await service
      .login('StudentA', 'CorrectPass1', makeLoginReq('10.0.0.1'), makeMockRes())
      .catch((e: unknown) => e);
    expect(stillLocked).toBeInstanceOf(HttpException);
    expect((stillLocked as { getStatus: () => number }).getStatus()).toBe(429);

    // Unlocked after 15 minutes pass
    vi.advanceTimersByTime(2_000);
    const unlockedRes = makeMockRes();
    const unlockedLogin = await service.login(
      'StudentA',
      'CorrectPass1',
      makeLoginReq('10.0.0.1'),
      unlockedRes,
    );
    expect(unlockedLogin.user.id).toBe('u-lock-1');
    expect(unlockedRes.cookie).toHaveBeenCalledTimes(1);
  });
});

describe('AuthService MAINTENANCE_MODE', () => {
  const baseUser = {
    id: 'u-maint-1',
    username: '12a1.hocsinh',
    fullName: 'Học sinh Test',
    passwordHash: 'mock-scrypt$CorrectPass1',
    roles: ['STUDENT'],
    active: true,
    examAccess: true,
    mustChangePassword: false,
    googleAccountId: 'g-1',
    googleEmail: 'hs@gmail.com',
    grade: 12,
    className: '12A1',
    dateOfBirth: null,
    phone: null,
    email: null,
    schoolName: null,
  };

  it('blocks student login (503) while allowing ADMIN and TEACHER login normally', async () => {
    await withEnv({ MAINTENANCE_MODE: 'true' }, async () => {
      const { db, tx } = createMockDb();
      const service = new AuthService(db as unknown as DbService);

      const makeLoginReq = (ip: string) =>
        ({
          ip,
          socket: { remoteAddress: ip },
          cookies: {},
        }) as unknown as Request;

      // Student login -> 503 and no session created
      db.user.findFirst.mockResolvedValueOnce(baseUser);
      const stuRes = makeMockRes();
      const err = await service
        .login('12a1.hocsinh', 'CorrectPass1', makeLoginReq('10.1.0.1'), stuRes)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(HttpException);
      expect((err as { getStatus: () => number }).getStatus()).toBe(503);
      expect(tx.session.create).not.toHaveBeenCalled();
      expect(stuRes.cookie).not.toHaveBeenCalled();

      // ADMIN login -> succeeds
      db.user.findFirst.mockResolvedValueOnce({
        ...baseUser,
        id: 'u-adm',
        username: 'khiemtm',
        roles: ['ADMIN'],
      });
      const admRes = makeMockRes();
      const admLogin = await service.login(
        'khiemtm',
        'CorrectPass1',
        makeLoginReq('10.1.0.2'),
        admRes,
      );
      expect(admLogin.user.roles).toContain('ADMIN');
      expect(admRes.cookie).toHaveBeenCalledTimes(1);

      // TEACHER login -> succeeds
      db.user.findFirst.mockResolvedValueOnce({
        ...baseUser,
        id: 'u-tch',
        username: 'gv.lenguyenthebao',
        roles: ['TEACHER'],
      });
      const tchRes = makeMockRes();
      const tchLogin = await service.login(
        'gv.lenguyenthebao',
        'CorrectPass1',
        makeLoginReq('10.1.0.3'),
        tchRes,
      );
      expect(tchLogin.user.roles).toContain('TEACHER');
      expect(tchRes.cookie).toHaveBeenCalledTimes(1);
    });
  });

  it('blocks active student sessions (503) except /api/v1/auth/logout, while allowing staff sessions and blocking temp registration', async () => {
    await withEnv({ MAINTENANCE_MODE: 'true' }, async () => {
      const { db } = createMockDb();
      const service = new AuthService(db as unknown as DbService);

      const studentSession = {
        id: 's-stu',
        csrfToken: 'csrf-maint',
        expiresAt: new Date(Date.now() + 3600_000),
        user: baseUser,
      };

      // Student /auth/me -> 503
      db.session.findUnique.mockResolvedValueOnce(studentSession);
      const err = await service
        .authenticate(makeAuthReq({ method: 'GET', path: '/api/v1/auth/me', cookie: 'tok' }))
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(HttpException);
      expect((err as { getStatus: () => number }).getStatus()).toBe(503);

      // Student /auth/logout -> allowed (with valid CSRF)
      db.session.findUnique.mockResolvedValueOnce(studentSession);
      await expect(
        service.authenticate(
          makeAuthReq({
            method: 'POST',
            path: '/api/v1/auth/logout',
            cookie: 'tok',
            csrfHeader: 'csrf-maint',
          }),
        ),
      ).resolves.toBe(true);

      // Staff session -> allowed
      db.session.findUnique.mockResolvedValueOnce({
        ...studentSession,
        id: 's-adm',
        user: { ...baseUser, id: 'u-adm', roles: ['ADMIN'] },
      });
      await expect(
        service.authenticate(
          makeAuthReq({ method: 'GET', path: '/api/v1/admin/overview', cookie: 'tok' }),
        ),
      ).resolves.toBe(true);

      // Public temp registration -> 503
      const regErr = await service
        .registerTempStudent({
          fullName: 'Nguyễn Văn A',
          className: '12A1',
          onlineClassId: 'cls-1',
        })
        .catch((e: unknown) => e);
      expect(regErr).toBeInstanceOf(HttpException);
      expect((regErr as { getStatus: () => number }).getStatus()).toBe(503);
    });
  });
});

describe('AuthService 2-step lookupRosterForRegistration & completeRosterRegistration', () => {
  it('validates Vietnamese phone number on lookup and returns suggestedUsername when matched', async () => {
    const { db } = createMockDb();
    const service = new AuthService(db as unknown as DbService);

    await expect(
      service.lookupRosterForRegistration({
        fullName: 'Nguyễn Văn An',
        className: '12A1',
        phone: '12345',
        onlineClassId: 'cls-1',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    db.onlineClass.findFirst.mockResolvedValueOnce(makeOnlineClass());
    db.studentRoster.findUnique.mockResolvedValueOnce({
      id: 'r-new-1',
      fullName: 'Nguyễn Văn An',
      className: '12A1',
      grade: 12,
      normalizedName: 'nguyen van an',
      normalizedClass: '12A1',
      claimedUserId: null,
    });
    db.user.findFirst.mockResolvedValueOnce(null);

    const res = await service.lookupRosterForRegistration({
      fullName: 'Nguyễn Văn An',
      className: '12A1',
      phone: '+84 912 345 678',
      onlineClassId: 'cls-1',
    });
    expect(res).toMatchObject({
      rosterId: 'r-new-1',
      fullName: 'Nguyễn Văn An',
      className: '12A1',
      phone: '0912345678',
      suggestedUsername: '12a1.nguyenvanan',
    });
  });

  it('creates user with chosen password (mustChangePassword=false, phone saved), sets session cookie and defers admin notify until Google linked', async () => {
    await withEnv({ GOOGLE_CLIENT_ID: 'cid-test', GOOGLE_CLIENT_SECRET: 'csec-test' }, async () => {
      const { db, tx } = createMockDb();
      const service = new AuthService(db as unknown as DbService);

      await expect(
        service.completeRosterRegistration(
          {
            fullName: 'Nguyễn Văn An',
            className: '12A1',
            phone: '0912345678',
            onlineClassId: 'cls-1',
            password: 'NewPassword123',
            confirmPassword: 'DifferentPassword',
          },
          makeAuthReq({ ip: '10.0.0.1' }) as unknown as Request,
          makeMockRes(),
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      db.onlineClass.findFirst.mockResolvedValueOnce(makeOnlineClass());
      db.studentRoster.findUnique.mockResolvedValueOnce({
        id: 'r-new-2',
        fullName: 'Nguyễn Văn An',
        className: '12A1',
        grade: 12,
        normalizedName: 'nguyen van an',
        normalizedClass: '12A1',
        claimedUserId: null,
      });
      tx.user.findFirst.mockResolvedValueOnce(null);
      tx.user.create.mockImplementationOnce(
        async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'stu-reg-1',
          username: data.username,
          fullName: data.fullName,
          roles: ['STUDENT'],
          active: true,
          mustChangePassword: data.mustChangePassword,
          examAccess: false,
          className: data.className,
          grade: data.grade,
          phone: data.phone,
          googleAccountId: null,
          googleEmail: null,
          dateOfBirth: null,
          email: null,
          schoolName: null,
        }),
      );
      tx.studentRoster.updateMany.mockResolvedValueOnce({ count: 1 });
      tx.session.create.mockResolvedValueOnce({ id: 'sess-reg-1' });

      const mockRes = makeMockRes();
      const res = await service.completeRosterRegistration(
        {
          fullName: 'Nguyễn Văn An',
          className: '12A1',
          phone: '0912345678',
          onlineClassId: 'cls-1',
          password: 'NewPassword123',
          confirmPassword: 'NewPassword123',
        },
        makeAuthReq({ ip: '10.0.0.1' }) as unknown as Request,
        mockRes,
      );

      expect(res.status).toBe('AUTHENTICATED');
      expect(res.phone).toBe('0912345678');
      expect(res.user.mustChangePassword).toBe(false);
      expect(res.user.mustLinkGoogle).toBe(true);
      expect(mockRes.cookie).toHaveBeenCalledWith(
        'exam_session',
        expect.any(String),
        expect.objectContaining({ httpOnly: true, path: '/' }),
      );
      // Notification deferred until student links Google!
      expect(tx.notification.createMany).not.toHaveBeenCalled();
    });
  });
});
