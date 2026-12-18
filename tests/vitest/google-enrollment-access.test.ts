import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminService } from '../../apps/api/src/admin/admin.service.ts';
import {
  GoogleService,
  type ClassGoogleAccessGrantResult,
} from '../../apps/api/src/google/google.service.ts';
import type { DbService } from '../../apps/api/src/common/db.service.ts';

const requireApi = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { BadRequestException } = requireApi('@nestjs/common') as typeof import('@nestjs/common');

async function withEnv<T>(
  vars: Record<string, string | undefined>,
  fn: () => Promise<T>,
): Promise<T> {
  const prev = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(vars)) {
    prev.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of prev.entries()) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function createAdminMockDb() {
  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(1),
    classEnrollmentRequest: {
      findUnique: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    user: {
      findUnique: vi.fn(),
    },
    onlineClassMember: {
      upsert: vi.fn().mockResolvedValue({}),
    },
    notification: {
      create: vi.fn().mockResolvedValue({}),
    },
    auditLog: {
      create: vi.fn().mockResolvedValue({}),
    },
  };
  const db = {
    $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    onlineClassTeacher: { findMany: vi.fn().mockResolvedValue([]) },
    classEnrollmentRequest: { findMany: vi.fn().mockResolvedValue([]) },
  };
  return { db, tx };
}

function createGoogleMockDb() {
  const tx = {
    onlineClassSession: {
      update: vi.fn().mockResolvedValue({}),
    },
    auditLog: {
      create: vi.fn().mockResolvedValue({}),
    },
  };
  const db = {
    $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    user: {
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue({ roles: ['ADMIN'] }),
    },
    onlineClassMember: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    onlineClassTeacher: {
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue(null),
    },
    onlineClass: {
      findUnique: vi.fn().mockResolvedValue({
        id: 'cls-1',
        title: 'Lớp Văn Thầy Bảo',
        subjectName: 'Ngữ văn',
        teacherName: 'Thầy Bảo',
        youtubeUrl: null,
        accessMode: 'RESTRICTED',
        allowedGrades: [],
        allowedClasses: [],
      }),
    },
    onlineClassSession: {
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(null),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      update: vi.fn().mockResolvedValue({}),
    },
    googleIntegration: {
      findUnique: vi.fn().mockResolvedValue({
        id: 'default',
        email: 'owner@school.edu.vn',
        refreshToken: 'refresh-tok',
        accessToken: 'valid-access-tok',
        tokenExpiresAt: new Date(Date.now() + 3600_000),
      }),
    },
    auditLog: {
      create: vi.fn().mockResolvedValue({}),
    },
  };
  return { db, tx };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('AdminService enrollment approval -> automatic Google Drive & Meet grant', () => {
  const reqRow = (id: string, userId: string, classId = 'cls-1') => ({
    id,
    userId,
    classId,
    status: 'PENDING',
    user: { id: userId, username: `u.${userId}`, fullName: `Học sinh ${userId}`, active: true },
    onlineClass: { id: classId, title: 'Lớp Văn Thầy Bảo', teachers: [{ userId: 'tch-1' }] },
  });

  const sampleGrantResult: ClassGoogleAccessGrantResult = {
    attempted: true,
    googleConnected: true,
    eligibleEmails: ['stu1@gmail.com'],
    skippedUnlinkedUserIds: [],
    driveVideosTotal: 3,
    driveVideosGranted: 3,
    driveVideosFailed: 0,
    meetSessionsTotal: 1,
    meetSessionsSynced: 1,
    meetSessionsFailed: 0,
    warnings: [],
  };

  it('blocks APPROVE with 400 when student has not linked Google (missing googleAccountId or googleEmail) and NEVER calls Google grant', async () => {
    await withEnv({ GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csec' }, async () => {
      const { db, tx } = createAdminMockDb();
      const mockGoogle = {
        grantClassGoogleAccessForUsers: vi.fn().mockResolvedValue(sampleGrantResult),
      };
      const service = new AdminService(
        db as unknown as DbService,
        mockGoogle as unknown as GoogleService,
      );

      // Case 1: missing googleAccountId
      tx.classEnrollmentRequest.findUnique.mockResolvedValueOnce(reqRow('req-1', 'stu-1'));
      tx.user.findUnique.mockResolvedValueOnce({
        active: true,
        googleAccountId: null,
        googleEmail: 'stu1@gmail.com',
      });
      await expect(
        service.reviewEnrollmentRequest('adm-1', ['ADMIN'], 'req-1', 'APPROVE'),
      ).rejects.toBeInstanceOf(BadRequestException);

      // Case 2: googleAccountId set but missing googleEmail
      tx.classEnrollmentRequest.findUnique.mockResolvedValueOnce(reqRow('req-2', 'stu-2'));
      tx.user.findUnique.mockResolvedValueOnce({
        active: true,
        googleAccountId: 'sub-2',
        googleEmail: null,
      });
      await expect(
        service.reviewEnrollmentRequest('adm-1', ['ADMIN'], 'req-2', 'APPROVE'),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(mockGoogle.grantClassGoogleAccessForUsers).not.toHaveBeenCalled();
      expect(tx.onlineClassMember.upsert).not.toHaveBeenCalled();
    });
  });

  it('automatically grants all Drive videos & Meet sessions on single APPROVE for a Google-linked student', async () => {
    await withEnv({ GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csec' }, async () => {
      const { db, tx } = createAdminMockDb();
      const mockGoogle = {
        grantClassGoogleAccessForUsers: vi.fn().mockResolvedValue(sampleGrantResult),
      };
      const service = new AdminService(
        db as unknown as DbService,
        mockGoogle as unknown as GoogleService,
      );

      tx.classEnrollmentRequest.findUnique.mockResolvedValueOnce(reqRow('req-1', 'stu-1', 'cls-1'));
      tx.user.findUnique.mockResolvedValueOnce({
        active: true,
        googleAccountId: 'sub-1',
        googleEmail: 'stu1@gmail.com',
      });

      const res = await service.reviewEnrollmentRequest('adm-1', ['ADMIN'], 'req-1', 'APPROVE');

      expect(mockGoogle.grantClassGoogleAccessForUsers).toHaveBeenCalledTimes(1);
      expect(mockGoogle.grantClassGoogleAccessForUsers).toHaveBeenCalledWith('adm-1', 'cls-1', [
        'stu-1',
      ]);
      expect(res).toEqual({
        id: 'req-1',
        status: 'APPROVED',
        googleSync: sampleGrantResult,
      });
    });
  });

  it('bulkReviewEnrollmentRequests batches Google Drive/Meet grant ONCE per class and skips unlinked students', async () => {
    await withEnv({ GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csec' }, async () => {
      const { db, tx } = createAdminMockDb();
      const mockGoogle = {
        grantClassGoogleAccessForUsers: vi.fn().mockResolvedValue({
          ...sampleGrantResult,
          eligibleEmails: ['stu1@gmail.com', 'stu2@gmail.com'],
        }),
      };
      const service = new AdminService(
        db as unknown as DbService,
        mockGoogle as unknown as GoogleService,
      );

      tx.classEnrollmentRequest.findUnique
        .mockResolvedValueOnce(reqRow('req-1', 'stu-1', 'cls-1'))
        .mockResolvedValueOnce(reqRow('req-unlinked', 'stu-unlinked', 'cls-1'))
        .mockResolvedValueOnce(reqRow('req-2', 'stu-2', 'cls-1'));

      tx.user.findUnique
        .mockResolvedValueOnce({
          active: true,
          googleAccountId: 'sub-1',
          googleEmail: 'stu1@gmail.com',
        })
        .mockResolvedValueOnce({
          active: true,
          googleAccountId: null,
          googleEmail: null,
        })
        .mockResolvedValueOnce({
          active: true,
          googleAccountId: 'sub-2',
          googleEmail: 'stu2@gmail.com',
        });

      const res = await service.bulkReviewEnrollmentRequests(
        'adm-1',
        ['ADMIN'],
        ['req-1', 'req-unlinked', 'req-2'],
        'APPROVE',
      );

      expect(res.processed).toBe(2);
      expect(res.skipped).toBe(1);
      expect(res.succeededIds).toEqual(['req-1', 'req-2']);
      expect(res.failed[0]?.id).toBe('req-unlinked');
      expect(mockGoogle.grantClassGoogleAccessForUsers).toHaveBeenCalledTimes(1);
      expect(mockGoogle.grantClassGoogleAccessForUsers).toHaveBeenCalledWith('adm-1', 'cls-1', [
        'stu-1',
        'stu-2',
      ]);
    });
  });
});

describe('GoogleService.grantClassGoogleAccessForUsers', () => {
  it('refuses to grant any Drive or Meet permissions to unlinked users (zero Google API calls)', async () => {
    await withEnv(
      {
        GOOGLE_CLIENT_ID: 'cid',
        GOOGLE_CLIENT_SECRET: 'csec',
        GOOGLE_STRICT_VERIFIED_EMAIL_ONLY: 'true',
      },
      async () => {
        const { db } = createGoogleMockDb();
        db.user.findMany.mockResolvedValueOnce([
          {
            id: 'stu-unlinked',
            roles: ['STUDENT'],
            googleAccountId: null,
            googleEmail: 'spoofed@gmail.com',
            active: true,
          },
        ]);
        db.onlineClassMember.findMany.mockResolvedValueOnce([{ userId: 'stu-unlinked' }]);
        db.onlineClassSession.findMany.mockResolvedValueOnce([
          {
            id: 's1',
            title: 'Buổi 1',
            googleDriveFileId: 'drive-vid-1',
            youtubeUrl: 'https://drive.google.com/file/d/drive-vid-1/preview',
            googleEventId: 'ev-1',
            endsAt: new Date(Date.now() + 3600_000),
            actualEndedAt: null,
            endedManually: false,
            googleSyncError: null,
          },
        ]);

        const fetchSpy = vi.spyOn(globalThis, 'fetch');
        const google = new GoogleService(db as unknown as DbService);

        const res = await google.grantClassGoogleAccessForUsers('adm-1', 'cls-1', ['stu-unlinked']);

        expect(fetchSpy).not.toHaveBeenCalled();
        expect(res.attempted).toBe(false);
        expect(res.eligibleEmails).toEqual([]);
        expect(res.skippedUnlinkedUserIds).toEqual(['stu-unlinked']);
        expect(res.driveVideosGranted).toBe(0);
        expect(res.meetSessionsSynced).toBe(0);
      },
    );
  });

  it('grants reader on all non-quarantined Drive videos and syncs only upcoming Google Meet events for linked students', async () => {
    await withEnv(
      {
        GOOGLE_CLIENT_ID: 'cid',
        GOOGLE_CLIENT_SECRET: 'csec',
        GOOGLE_STRICT_VERIFIED_EMAIL_ONLY: 'true',
      },
      async () => {
        const { db } = createGoogleMockDb();
        const futureEnd = new Date(Date.now() + 4 * 3600_000);
        const pastEnd = new Date(Date.now() - 24 * 3600_000);

        db.user.findMany.mockResolvedValueOnce([
          {
            id: 'stu-linked',
            roles: ['STUDENT'],
            googleAccountId: 'sub-linked-1',
            googleEmail: 'linked.student@gmail.com',
            active: true,
          },
          {
            id: 'stu-unlinked',
            roles: ['STUDENT'],
            googleAccountId: null,
            googleEmail: null,
            active: true,
          },
        ]);

        // Call 1: membership check in grantClassGoogleAccessForUsers
        // Call 2: getClassMemberEmails for Drive reconciliation
        // Call 3: getClassMemberEmails inside createOrSyncMeetForSession
        const memberRowsWithUsers = [
          {
            user: {
              id: 'stu-linked',
              email: 'other-profile@gmail.com',
              googleEmail: 'linked.student@gmail.com',
              googleAccountId: 'sub-linked-1',
              roles: ['STUDENT'],
              active: true,
            },
          },
          {
            user: {
              id: 'stu-unlinked',
              email: 'unlinked-profile@gmail.com',
              googleEmail: null,
              googleAccountId: null,
              roles: ['STUDENT'],
              active: true,
            },
          },
        ];
        db.onlineClassMember.findMany
          .mockResolvedValueOnce([{ userId: 'stu-linked' }, { userId: 'stu-unlinked' }])
          .mockResolvedValueOnce(memberRowsWithUsers)
          .mockResolvedValueOnce(memberRowsWithUsers);

        db.onlineClassSession.findMany.mockResolvedValueOnce([
          {
            id: 's-vid-1',
            title: 'Buổi 1',
            googleDriveFileId: 'drive-vid-1',
            youtubeUrl: 'https://drive.google.com/file/d/drive-vid-1/preview',
            googleEventId: 'ev-past',
            endsAt: pastEnd,
            actualEndedAt: pastEnd,
            endedManually: false,
            googleSyncError: null,
          },
          {
            id: 's-vid-2',
            title: 'Buổi 2 (link Drive thủ công)',
            googleDriveFileId: null,
            youtubeUrl: 'https://drive.google.com/file/d/drive-vid-2-raw/preview',
            googleEventId: null,
            endsAt: pastEnd,
            actualEndedAt: pastEnd,
            endedManually: false,
            googleSyncError: null,
          },
          {
            id: 's-quarantined',
            title: 'Buổi bị cách ly',
            googleDriveFileId: 'drive-leaked',
            youtubeUrl: null,
            googleEventId: null,
            endsAt: pastEnd,
            actualEndedAt: pastEnd,
            endedManually: false,
            googleSyncError: 'Đã chặn công bố video vì không thể thu hồi quyền chia sẻ công khai.',
          },
          {
            id: 's-upcoming-meet',
            title: 'Buổi 3 sắp học',
            googleDriveFileId: null,
            youtubeUrl: null,
            googleEventId: 'ev-upcoming-3',
            endsAt: futureEnd,
            actualEndedAt: null,
            endedManually: false,
            googleSyncError: null,
          },
        ]);

        // For createOrSyncMeetForSession('adm-1', 'cls-1', 's-upcoming-meet')
        db.onlineClassSession.findFirst
          .mockResolvedValueOnce({ id: 's-upcoming-meet' })
          .mockResolvedValueOnce({
            id: 's-upcoming-meet',
            classId: 'cls-1',
            title: 'Buổi 3 sắp học',
            description: 'Luyện đề',
            startsAt: new Date(Date.now() + 2 * 3600_000),
            endsAt: futureEnd,
            meetUrl: 'https://meet.google.com/abc-defg-hij',
            googleEventId: 'ev-upcoming-3',
            onlineClass: {
              title: 'Lớp Văn Thầy Bảo',
              subjectName: 'Ngữ văn',
              teacherName: 'Thầy Bảo',
            },
          });

        const calls: Array<{ url: string; method: string; body?: string }> = [];
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
          const url = String(input);
          const method = (init?.method ?? 'GET').toUpperCase();
          const body = typeof init?.body === 'string' ? init.body : undefined;
          calls.push({ url, method, body });

          if (
            method === 'GET' &&
            url.includes('/drive/v3/files/') &&
            url.includes('/permissions')
          ) {
            return new Response(
              JSON.stringify({
                permissions: [
                  {
                    id: 'perm-owner',
                    emailAddress: 'owner@school.edu.vn',
                    role: 'owner',
                    type: 'user',
                  },
                  {
                    id: 'perm-intruder',
                    emailAddress: 'outsider-not-in-class@gmail.com',
                    role: 'reader',
                    type: 'user',
                  },
                ],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          if (url.includes('/calendar/v3/calendars/primary/events/ev-upcoming-3')) {
            return new Response(
              JSON.stringify({
                id: 'ev-upcoming-3',
                hangoutLink: 'https://meet.google.com/abc-defg-hij',
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          if (url.includes('meet.googleapis.com/v2/spaces')) {
            return new Response(JSON.stringify({ name: 'spaces/abc' }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({ id: 'perm-ok' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        });

        const google = new GoogleService(db as unknown as DbService);
        const res = await google.grantClassGoogleAccessForUsers('adm-1', 'cls-1', [
          'stu-linked',
          'stu-unlinked',
        ]);

        expect(res.googleConnected).toBe(true);
        expect(res.eligibleEmails).toEqual(['linked.student@gmail.com']);
        expect(res.skippedUnlinkedUserIds).toEqual(['stu-unlinked']);
        expect(res.driveVideosTotal).toBe(2);
        expect(res.driveVideosGranted).toBe(2);
        expect(res.driveVideosFailed).toBe(0);
        expect(res.drivePermissionsRevoked).toBe(2);
        expect(res.meetSessionsTotal).toBe(1);
        expect(res.meetSessionsSynced).toBe(1);
        expect(res.meetSessionsFailed).toBe(0);

        // Verify unauthorized outsider email NOT in class was IMMEDIATELY REVOKED on both Drive videos
        const driveRevokeCalls = calls.filter(
          (c) =>
            c.method === 'DELETE' &&
            c.url.includes('/drive/v3/files/') &&
            c.url.includes('/permissions/perm-intruder'),
        );
        expect(driveRevokeCalls).toHaveLength(2);

        // Verify Drive permission calls on both valid videos & NONE on quarantined video
        const drivePermCalls = calls.filter(
          (c) =>
            c.method === 'POST' &&
            c.url.includes('/drive/v3/files/') &&
            c.url.includes('/permissions'),
        );
        expect(drivePermCalls).toHaveLength(2);
        expect(drivePermCalls.some((c) => c.url.includes('drive-vid-1'))).toBe(true);
        expect(drivePermCalls.some((c) => c.url.includes('drive-vid-2-raw'))).toBe(true);
        expect(drivePermCalls.some((c) => c.url.includes('drive-leaked'))).toBe(false);
        for (const c of drivePermCalls) {
          expect(JSON.parse(c.body!)).toEqual({
            role: 'reader',
            type: 'user',
            emailAddress: 'linked.student@gmail.com',
          });
        }

        // Verify Calendar PATCH sent ONLY verified Google email (never unlinked or profile-only email)
        const calPatch = calls.find(
          (c) =>
            c.method === 'PATCH' &&
            c.url.includes('/calendar/v3/calendars/primary/events/ev-upcoming-3'),
        );
        expect(calPatch).toBeDefined();
        const calPayload = JSON.parse(calPatch!.body!);
        expect(calPayload.attendees).toEqual([{ email: 'linked.student@gmail.com' }]);
        expect(calPayload.guestsCanInviteOthers).toBe(false);

        // Past Meet event must NOT be re-synced
        expect(calls.some((c) => c.url.includes('ev-past'))).toBe(false);

        // Audit log recorded
        expect(db.auditLog.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              event: 'ADMIN_GOOGLE_ENROLLMENT_ACCESS_GRANTED',
              resourceId: 'cls-1',
            }),
          }),
        );
      },
    );
  });

  it('schedules automatic retry via googleSyncNextAt when a Drive video permission grant fails', async () => {
    await withEnv({ GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csec' }, async () => {
      const { db } = createGoogleMockDb();
      db.user.findMany.mockResolvedValueOnce([
        {
          id: 'stu-1',
          roles: ['STUDENT'],
          googleAccountId: 'sub-1',
          googleEmail: 'stu1@gmail.com',
          active: true,
        },
      ]);
      db.onlineClassMember.findMany.mockResolvedValueOnce([{ userId: 'stu-1' }]);
      db.onlineClassSession.findMany.mockResolvedValueOnce([
        {
          id: 's-fail',
          title: 'Buổi 1',
          googleDriveFileId: 'drive-vid-fail',
          youtubeUrl: 'https://drive.google.com/file/d/drive-vid-fail/preview',
          googleEventId: null,
          endsAt: new Date(Date.now() - 3600_000),
          actualEndedAt: new Date(Date.now() - 3600_000),
          endedManually: false,
          googleSyncError: null,
        },
      ]);

      vi.spyOn(globalThis, 'fetch').mockImplementation(
        async () =>
          new Response(JSON.stringify({ error: { message: 'Internal Error' } }), { status: 500 }),
      );

      const google = new GoogleService(db as unknown as DbService);
      const res = await google.grantClassGoogleAccessForUsers('adm-1', 'cls-1', ['stu-1']);

      expect(res.driveVideosTotal).toBe(1);
      expect(res.driveVideosGranted).toBe(0);
      expect(res.driveVideosFailed).toBe(1);
      expect(res.warnings.length).toBeGreaterThan(0);
      expect(db.onlineClassSession.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: { in: ['s-fail'] } },
          data: expect.objectContaining({ googleSyncAttempts: 0 }),
        }),
      );
    });
  });

  it('reconcileClassGoogleAccessNow immediately revokes ALL non-member emails (including when class has 0 students)', async () => {
    await withEnv(
      {
        GOOGLE_CLIENT_ID: 'cid',
        GOOGLE_CLIENT_SECRET: 'csec',
        GOOGLE_STRICT_VERIFIED_EMAIL_ONLY: 'true',
      },
      async () => {
        const { db } = createGoogleMockDb();
        // Zero active members in class!
        db.onlineClassMember.findMany.mockResolvedValue([]);
        db.onlineClassTeacher.findMany.mockResolvedValue([]);
        db.onlineClassSession.findMany.mockResolvedValueOnce([
          {
            id: 's1',
            title: 'Buổi 1',
            googleDriveFileId: 'drive-vid-clean',
            youtubeUrl: 'https://drive.google.com/file/d/drive-vid-clean/preview',
            googleEventId: null,
            endsAt: new Date(Date.now() - 3600_000),
            actualEndedAt: new Date(Date.now() - 3600_000),
            endedManually: false,
            googleSyncError: null,
          },
        ]);

        const revokedIds: string[] = [];
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
          const url = String(input);
          const method = (init?.method ?? 'GET').toUpperCase();
          if (method === 'GET' && url.includes('/permissions')) {
            return new Response(
              JSON.stringify({
                permissions: [
                  {
                    id: 'p-owner',
                    emailAddress: 'owner@school.edu.vn',
                    role: 'owner',
                    type: 'user',
                  },
                  {
                    id: 'p-old-1',
                    emailAddress: 'removed1@gmail.com',
                    role: 'reader',
                    type: 'user',
                  },
                  {
                    id: 'p-old-2',
                    emailAddress: 'removed2@gmail.com',
                    role: 'writer',
                    type: 'user',
                  },
                ],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          if (method === 'DELETE' && url.includes('/permissions/')) {
            const match = url.match(/\/permissions\/([^?]+)/);
            if (match?.[1]) revokedIds.push(match[1]);
          }
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        });

        const google = new GoogleService(db as unknown as DbService);
        const res = await google.reconcileClassGoogleAccessNow('adm-1', 'cls-1');

        expect(res.driveVideosTotal).toBe(1);
        expect(res.driveVideosGranted).toBe(1);
        expect(res.drivePermissionsRevoked).toBe(2);
        expect(revokedIds.sort()).toEqual(['p-old-1', 'p-old-2']);
      },
    );
  });
});
