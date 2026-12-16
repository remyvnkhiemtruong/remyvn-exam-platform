import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DbService } from '../common/db.service.ts';
import {
  computeAttendanceStatus,
  computeEffectiveSessionStatus,
  EARLY_JOIN_MS,
} from '../google/attendance-utils.ts';

export interface CreateOnlineClassInput {
  title: string;
  subjectName: string;
  teacherName: string;
  teacherIds?: string[];
  description?: string;
  startsAt: string;
  endsAt: string;
  meetUrl: string;
  youtubeUrl?: string | null;
  accessMode: 'OPEN_TO_ALLOWED' | 'RESTRICTED';
  allowedGrades?: number[];
  allowedClasses?: string[];
  published?: boolean;
}

export interface CreateOnlineClassSessionInput {
  title: string;
  description?: string;
  startsAt: string;
  endsAt: string;
  meetUrl: string;
  youtubeUrl?: string | null;
  autoMeetEnabled?: boolean;
  minAttendanceMinutes?: number;
  endNow?: boolean;
}

function computeSessionStatus(startsAt: Date, endsAt: Date, now: number): 'UPCOMING' | 'LIVE' | 'ENDED' {
  const startMs = startsAt.getTime();
  const endMs = endsAt.getTime();
  return now > endMs ? 'ENDED' : now >= startMs - EARLY_JOIN_MS ? 'LIVE' : 'UPCOMING';
}

function computeContestStatus(startsAt: Date, endsAt: Date, now: number): 'UPCOMING' | 'RUNNING' | 'ENDED' {
  if (now < startsAt.getTime()) return 'UPCOMING';
  if (now <= endsAt.getTime()) return 'RUNNING';
  return 'ENDED';
}

function isDriveUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  return /drive\.google\.com/i.test(url);
}

@Injectable()
export class OnlineClassService {
  constructor(@Inject(DbService) private db: DbService) {}

  async listForStudent(userId: string) {
    const actor = await this.db.user.findUnique({
      where: { id: userId },
      select: { id: true, active: true, roles: true, examAccess: true, grade: true, className: true },
    });
    if (!actor || !actor.active) {
      return { permitted: false, reason: 'Tài khoản không hợp lệ hoặc đã bị khóa.', items: [] };
    }
    const isAdmin = actor.roles.includes('ADMIN');
    const isTeacher = actor.roles.includes('TEACHER');

    const rows = await this.db.onlineClass.findMany({
      where: { published: true },
      orderBy: { startsAt: 'asc' },
      include: {
        sessions: {
          orderBy: { startsAt: 'asc' },
          include: {
            attendances: {
              where: { userId },
              select: {
                status: true,
                durationSeconds: true,
                source: true,
                note: true,
              },
            },
          },
        },
        contests: {
          where: { published: true },
          orderBy: { startsAt: 'asc' },
        },
        members: {
          where: { userId },
          select: { id: true },
        },
        teachers: {
          where: { userId },
          select: { id: true },
        },
      },
    });

    const examIds = Array.from(
      new Set(
        rows
          .flatMap((c) => c.contests.map((ct) => ct.examId))
          .filter((id): id is string => Boolean(id)),
      ),
    );
    const examAccessCodes = examIds.length
      ? new Map(
          (
            await this.db.exam.findMany({
              where: { id: { in: examIds } },
              select: { id: true, accessCode: true },
            })
          ).map((e) => [e.id, e.accessCode]),
        )
      : new Map<string, string | null>();

    const now = Date.now();
    const visible = rows.filter((c) => {
      if (isAdmin) return true;
      if (isTeacher) return c.teachers.length > 0 || c.members.length > 0;
      if (c.members.length > 0) return true;
      if (!actor.examAccess) return false;
      if (c.accessMode !== 'RESTRICTED') return true;
      const gradeOk = actor.grade !== null && c.allowedGrades.includes(actor.grade);
      const classOk =
        Boolean(actor.className?.trim()) &&
        c.allowedClasses.some(
          (cls) => cls.trim().toUpperCase() === actor.className!.trim().toUpperCase(),
        );
      return gradeOk || classOk;
    });

    const isStaff = isAdmin || isTeacher;
    if (!isStaff && !actor.examAccess && visible.length === 0) {
      return {
        permitted: false,
        reason:
          'Tài khoản của bạn chưa được cấp quyền tham gia lớp học trực tuyến. Vui lòng liên hệ giáo viên hoặc quản trị viên.',
        items: [],
      };
    }

    return {
      permitted: true,
      serverTime: new Date(now).toISOString(),
      items: visible.map((c) => {
        const status = computeSessionStatus(c.startsAt, c.endsAt, now);
        const hasSessions = c.sessions.length > 0;
        const mappedSessions = c.sessions.map((s) => {
          const { status: sStatus, isOvertime } = computeEffectiveSessionStatus(s, now);
          const myAtt = s.attendances[0];
          return {
            id: s.id,
            title: s.title,
            description: s.description,
            startsAt: s.startsAt.toISOString(),
            endsAt: s.endsAt.toISOString(),
            status: sStatus,
            isOvertime,
            teacherInMeet: s.teacherInMeet,
            actualEndedAt: s.actualEndedAt?.toISOString() ?? null,
            meetUrl: sStatus === 'LIVE' ? s.meetUrl : null,
            youtubeUrl: sStatus === 'ENDED' ? (s.youtubeUrl ?? null) : null,
            minAttendanceMinutes: s.minAttendanceMinutes,
            attendanceSyncedAt: s.attendanceSyncedAt?.toISOString() ?? null,
            myAttendance: myAtt
              ? {
                  status: myAtt.status,
                  durationSeconds: myAtt.durationSeconds,
                  durationMinutes: Math.floor(myAtt.durationSeconds / 60),
                  source: myAtt.source,
                  note: myAtt.note ?? null,
                }
              : null,
          };
        });
        const anySessionLive = mappedSessions.some((s) => s.status === 'LIVE');
        const classStatus = anySessionLive ? 'LIVE' : status;
        return {
          id: c.id,
          title: c.title,
          subjectName: c.subjectName,
          teacherName: c.teacherName,
          description: c.description,
          startsAt: c.startsAt.toISOString(),
          endsAt: c.endsAt.toISOString(),
          status: classStatus,
          // Never leak parent meetUrl/youtubeUrl when individual sessions manage their own unlock windows
          meetUrl: !hasSessions && classStatus === 'LIVE' ? c.meetUrl : null,
          youtubeUrl: !hasSessions && classStatus === 'ENDED' ? (c.youtubeUrl ?? null) : null,
          sessions: mappedSessions,
          contests: c.contests.map((ct) => {
            const ctStatus = computeContestStatus(ct.startsAt, ct.endsAt, now);
            const examCode = ct.examId ? examAccessCodes.get(ct.examId) : null;
            return {
              id: ct.id,
              code: ct.code,
              title: ct.title,
              description: ct.description,
              examId: ctStatus === 'UPCOMING' && !isStaff ? null : ct.examId,
              startsAt: ct.startsAt.toISOString(),
              endsAt: ct.endsAt.toISOString(),
              timeLimitMinutes: ct.timeLimitMinutes,
              isPrivate: ct.isPrivate,
              requiresAccessCode: Boolean(ct.accessCode?.trim() || examCode?.trim()),
              scoreboardAvailable: ctStatus === 'ENDED' && ct.scoreboardPublished,
              allowVirtualAfterEnd: ct.allowVirtualAfterEnd,
              virtualAvailable: ctStatus === 'ENDED' && ct.allowVirtualAfterEnd,
              status: ctStatus,
            };
          }),
        };
      }),
    };
  }

  private async getActorRoles(actorId: string): Promise<string[]> {
    const actor = await this.db.user.findUnique({
      where: { id: actorId },
      select: { roles: true },
    });
    return actor?.roles ?? [];
  }

  async assertCanManageClass(actorId: string, classId: string): Promise<string[]> {
    const roles = await this.getActorRoles(actorId);
    if (roles.includes('ADMIN')) return roles;
    const assigned = await this.db.onlineClassTeacher.findUnique({
      where: { classId_userId: { classId, userId: actorId } },
      select: { id: true },
    });
    if (!assigned) {
      throw new ForbiddenException('Bạn không được phân công giảng dạy lớp học này.');
    }
    return roles;
  }

  async listAvailableTeachers() {
    const users = await this.db.user.findMany({
      where: {
        active: true,
        OR: [{ roles: { has: 'TEACHER' } }, { roles: { has: 'ADMIN' } }],
      },
      orderBy: { fullName: 'asc' },
      select: {
        id: true,
        username: true,
        fullName: true,
        email: true,
        roles: true,
      },
    });
    return { items: users };
  }

  async listForAdmin(actorId: string) {
    const roles = await this.getActorRoles(actorId);
    const isSuperAdmin = roles.includes('ADMIN');
    const rows = await this.db.onlineClass.findMany({
      where: isSuperAdmin ? undefined : { teachers: { some: { userId: actorId } } },
      orderBy: { startsAt: 'desc' },
      include: {
        sessions: {
          orderBy: { startsAt: 'asc' },
          include: {
            attendances: {
              where: { userId: { not: null } },
              select: { status: true },
            },
          },
        },
        contests: { orderBy: { startsAt: 'desc' } },
        teachers: {
          orderBy: { addedAt: 'asc' },
          include: {
            user: {
              select: { id: true, username: true, fullName: true, email: true },
            },
          },
        },
        _count: { select: { members: true } },
      },
    });
    const now = Date.now();
    return {
      items: rows.map((c) => {
        const status = computeSessionStatus(c.startsAt, c.endsAt, now);
        return {
          id: c.id,
          title: c.title,
          subjectName: c.subjectName,
          teacherName: c.teacherName,
          teachers: c.teachers.map((t) => ({
            id: t.user.id,
            username: t.user.username,
            fullName: t.user.fullName,
            email: t.user.email ?? '',
          })),
          description: c.description,
          startsAt: c.startsAt.toISOString(),
          endsAt: c.endsAt.toISOString(),
          meetUrl: c.meetUrl,
          youtubeUrl: c.youtubeUrl ?? null,
          accessMode: c.accessMode,
          allowedGrades: c.allowedGrades,
          allowedClasses: c.allowedClasses,
          published: c.published,
          status,
          memberCount: c._count.members,
          sessions: c.sessions.map((s) => {
            const { status: sStatus, isOvertime } = computeEffectiveSessionStatus(s, now);
            return {
              id: s.id,
              title: s.title,
              description: s.description,
              startsAt: s.startsAt.toISOString(),
              endsAt: s.endsAt.toISOString(),
              meetUrl: s.meetUrl,
              youtubeUrl: s.youtubeUrl ?? null,
              googleEventId: s.googleEventId ?? null,
              googleDriveFileId: s.googleDriveFileId ?? null,
              autoMeetEnabled: s.autoMeetEnabled,
              minAttendanceMinutes: s.minAttendanceMinutes,
              attendanceSyncedAt: s.attendanceSyncedAt?.toISOString() ?? null,
              attendancePresentCount: s.attendances.filter((a) => a.status === 'PRESENT').length,
              attendanceTotalCount: s.attendances.length,
              teacherInMeet: s.teacherInMeet,
              actualEndedAt: s.actualEndedAt?.toISOString() ?? null,
              isOvertime,
              status: sStatus,
            };
          }),
          contests: c.contests.map((ct) => ({
            id: ct.id,
            code: ct.code,
            title: ct.title,
            examId: ct.examId,
            startsAt: ct.startsAt.toISOString(),
            endsAt: ct.endsAt.toISOString(),
            timeLimitMinutes: ct.timeLimitMinutes,
            status: computeContestStatus(ct.startsAt, ct.endsAt, now),
          })),
        };
      }),
    };
  }

  async create(actorId: string, input: CreateOnlineClassInput) {
    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);
    if (endsAt.getTime() <= startsAt.getTime()) {
      throw new BadRequestException('Thời gian kết thúc phải sau thời gian bắt đầu.');
    }
    const roles = await this.getActorRoles(actorId);
    const isSuperAdmin = roles.includes('ADMIN');
    const teacherIds = isSuperAdmin
      ? Array.from(new Set(input.teacherIds ?? []))
      : [actorId];
    const validTeachers = teacherIds.length
      ? await this.db.user.findMany({
          where: {
            id: { in: teacherIds },
            active: true,
            OR: [{ roles: { has: 'TEACHER' } }, { roles: { has: 'ADMIN' } }],
          },
          select: { id: true, fullName: true },
        })
      : [];
    const resolvedTeacherName =
      input.teacherName.trim() ||
      validTeachers.map((t) => t.fullName).join(', ') ||
      'Giáo viên phụ trách';

    return this.db.$transaction(async (tx) => {
      const row = await tx.onlineClass.create({
        data: {
          title: input.title,
          subjectName: input.subjectName,
          teacherName: resolvedTeacherName,
          description: input.description ?? '',
          startsAt,
          endsAt,
          meetUrl: input.meetUrl,
          youtubeUrl: input.youtubeUrl?.trim() || null,
          accessMode: input.accessMode,
          allowedGrades: input.allowedGrades ?? [],
          allowedClasses: (input.allowedClasses ?? []).map((c) => c.trim().toUpperCase()).filter(Boolean),
          published: input.published ?? true,
        },
      });
      if (validTeachers.length > 0) {
        await tx.onlineClassTeacher.createMany({
          data: validTeachers.map((t) => ({ classId: row.id, userId: t.id })),
          skipDuplicates: true,
        });
      }
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_ONLINE_CLASS_CREATED',
          resourceId: row.id,
          metadata: {
            title: row.title,
            accessMode: row.accessMode,
            teacherCount: validTeachers.length,
          },
        },
      });
      return row;
    });
  }

  async update(actorId: string, id: string, input: Partial<CreateOnlineClassInput>) {
    const roles = await this.assertCanManageClass(actorId, id);
    const existing = await this.db.onlineClass.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Không tìm thấy lớp học online.');
    const startsAt = input.startsAt ? new Date(input.startsAt) : existing.startsAt;
    const endsAt = input.endsAt ? new Date(input.endsAt) : existing.endsAt;
    if (endsAt.getTime() <= startsAt.getTime()) {
      throw new BadRequestException('Thời gian kết thúc phải sau thời gian bắt đầu.');
    }

    let validTeachers: Array<{ id: string; fullName: string }> | null = null;
    if (input.teacherIds !== undefined) {
      if (!roles.includes('ADMIN')) {
        throw new ForbiddenException(
          'Chỉ quản trị viên mới có quyền thay đổi danh sách giáo viên phụ trách lớp.',
        );
      }
      const uniqueIds = Array.from(new Set(input.teacherIds));
      validTeachers = uniqueIds.length
        ? await this.db.user.findMany({
            where: {
              id: { in: uniqueIds },
              active: true,
              OR: [{ roles: { has: 'TEACHER' } }, { roles: { has: 'ADMIN' } }],
            },
            select: { id: true, fullName: true },
          })
        : [];
    }

    const resolvedTeacherName =
      input.teacherName !== undefined
        ? input.teacherName.trim() ||
          (validTeachers !== null
            ? validTeachers.length > 0
              ? validTeachers.map((t) => t.fullName).join(', ')
              : 'Giáo viên phụ trách'
            : existing.teacherName)
        : validTeachers !== null
          ? validTeachers.length > 0
            ? validTeachers.map((t) => t.fullName).join(', ')
            : 'Giáo viên phụ trách'
          : undefined;

    return this.db.$transaction(async (tx) => {
      const row = await tx.onlineClass.update({
        where: { id },
        data: {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.subjectName !== undefined ? { subjectName: input.subjectName } : {}),
          ...(resolvedTeacherName !== undefined ? { teacherName: resolvedTeacherName } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.startsAt !== undefined ? { startsAt } : {}),
          ...(input.endsAt !== undefined ? { endsAt } : {}),
          ...(input.meetUrl !== undefined ? { meetUrl: input.meetUrl } : {}),
          ...(input.youtubeUrl !== undefined
            ? { youtubeUrl: input.youtubeUrl?.trim() || null }
            : {}),
          ...(input.accessMode !== undefined ? { accessMode: input.accessMode } : {}),
          ...(input.allowedGrades !== undefined ? { allowedGrades: input.allowedGrades } : {}),
          ...(input.allowedClasses !== undefined
            ? { allowedClasses: input.allowedClasses.map((c) => c.trim().toUpperCase()).filter(Boolean) }
            : {}),
          ...(input.published !== undefined ? { published: input.published } : {}),
        },
      });
      if (validTeachers !== null) {
        await tx.onlineClassTeacher.deleteMany({ where: { classId: id } });
        if (validTeachers.length > 0) {
          await tx.onlineClassTeacher.createMany({
            data: validTeachers.map((t) => ({ classId: id, userId: t.id })),
            skipDuplicates: true,
          });
        }
      }
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_ONLINE_CLASS_UPDATED',
          resourceId: id,
          metadata: { youtubeImported: Boolean(input.youtubeUrl), published: row.published },
        },
      });
      return row;
    });
  }

  async remove(actorId: string, id: string) {
    const roles = await this.assertCanManageClass(actorId, id);
    const existing = await this.db.onlineClass.findUnique({
      where: { id },
      include: { _count: { select: { teachers: true } } },
    });
    if (!existing) throw new NotFoundException('Không tìm thấy lớp học online.');
    if (!roles.includes('ADMIN') && existing._count.teachers > 1) {
      throw new ForbiddenException(
        'Lớp học có nhiều giáo viên đồng phụ trách — chỉ quản trị viên mới có quyền xóa lớp.',
      );
    }
    await this.db.$transaction(async (tx) => {
      // Unpublish detached contests before deleting the class so private class contests never leak school-wide
      await tx.contest.updateMany({
        where: { onlineClassId: id },
        data: { onlineClassId: null, published: false },
      });
      await tx.onlineClass.delete({ where: { id } });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_ONLINE_CLASS_DELETED',
          resourceId: id,
          metadata: { title: existing.title },
        },
      });
    });
    return { deleted: true };
  }

  async createSession(actorId: string, classId: string, input: CreateOnlineClassSessionInput) {
    await this.assertCanManageClass(actorId, classId);
    const cls = await this.db.onlineClass.findUnique({ where: { id: classId } });
    if (!cls) throw new NotFoundException('Không tìm thấy lớp học online.');
    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);
    if (endsAt.getTime() <= startsAt.getTime()) {
      throw new BadRequestException('Thời gian kết thúc phải sau thời gian bắt đầu.');
    }
    const autoMeetEnabled =
      input.autoMeetEnabled ??
      (input.meetUrl.trim().toLowerCase() === 'https://meet.google.com/new');
    return this.db.$transaction(async (tx) => {
      const session = await tx.onlineClassSession.create({
        data: {
          classId,
          title: input.title,
          description: input.description ?? '',
          startsAt,
          endsAt,
          meetUrl: input.meetUrl,
          youtubeUrl: input.youtubeUrl?.trim() || null,
          autoMeetEnabled,
          minAttendanceMinutes: input.minAttendanceMinutes ?? 30,
        },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_ONLINE_CLASS_SESSION_CREATED',
          resourceId: session.id,
          metadata: { classId, title: session.title, autoMeetEnabled },
        },
      });
      return session;
    });
  }

  async updateSession(
    actorId: string,
    classId: string,
    sessionId: string,
    input: Partial<CreateOnlineClassSessionInput>,
  ) {
    await this.assertCanManageClass(actorId, classId);
    const existing = await this.db.onlineClassSession.findFirst({
      where: { id: sessionId, classId },
    });
    if (!existing) throw new NotFoundException('Không tìm thấy buổi học trong lớp này.');
    const startsAt = input.startsAt ? new Date(input.startsAt) : existing.startsAt;
    const endsAt = input.endsAt ? new Date(input.endsAt) : existing.endsAt;
    if (endsAt.getTime() <= startsAt.getTime()) {
      throw new BadRequestException('Thời gian kết thúc phải sau thời gian bắt đầu.');
    }
    const nextYoutubeUrl =
      input.youtubeUrl !== undefined ? input.youtubeUrl?.trim() || null : undefined;
    const shouldClearDriveId =
      nextYoutubeUrl !== undefined && (!nextYoutubeUrl || !isDriveUrl(nextYoutubeUrl));
    const nowDate = new Date();
    const shouldResetActualEnd =
      !input.endNow &&
      input.endsAt !== undefined &&
      endsAt.getTime() > existing.endsAt.getTime();

    return this.db.$transaction(async (tx) => {
      const row = await tx.onlineClassSession.update({
        where: { id: sessionId },
        data: {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.startsAt !== undefined ? { startsAt } : {}),
          ...(input.endsAt !== undefined ? { endsAt } : {}),
          ...(input.meetUrl !== undefined ? { meetUrl: input.meetUrl } : {}),
          ...(input.autoMeetEnabled !== undefined ? { autoMeetEnabled: input.autoMeetEnabled } : {}),
          ...(input.minAttendanceMinutes !== undefined
            ? { minAttendanceMinutes: input.minAttendanceMinutes }
            : {}),
          ...(nextYoutubeUrl !== undefined ? { youtubeUrl: nextYoutubeUrl } : {}),
          ...(shouldClearDriveId ? { googleDriveFileId: null } : {}),
          ...(shouldResetActualEnd ? { actualEndedAt: null } : {}),
          ...(input.endNow
            ? {
                teacherInMeet: false,
                actualEndedAt: nowDate,
                meetCheckedAt: nowDate,
                ...(nowDate.getTime() > startsAt.getTime() && nowDate.getTime() < endsAt.getTime()
                  ? { endsAt: nowDate }
                  : {}),
              }
            : {}),
        },
      });
      if (
        input.minAttendanceMinutes !== undefined &&
        input.minAttendanceMinutes !== existing.minAttendanceMinutes
      ) {
        const autoRows = await tx.onlineClassAttendance.findMany({
          where: { sessionId, source: 'GOOGLE_MEET' },
          select: { id: true, durationSeconds: true },
        });
        for (const ar of autoRows) {
          const nextStatus = computeAttendanceStatus(ar.durationSeconds, input.minAttendanceMinutes);
          await tx.onlineClassAttendance.update({
            where: { id: ar.id },
            data: { status: nextStatus },
          });
        }
      }
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_ONLINE_CLASS_SESSION_UPDATED',
          resourceId: sessionId,
          metadata: { classId, youtubeImported: Boolean(input.youtubeUrl) },
        },
      });
      return row;
    });
  }

  async removeSession(actorId: string, classId: string, sessionId: string) {
    await this.assertCanManageClass(actorId, classId);
    const existing = await this.db.onlineClassSession.findFirst({
      where: { id: sessionId, classId },
    });
    if (!existing) throw new NotFoundException('Không tìm thấy buổi học trong lớp này.');
    await this.db.$transaction(async (tx) => {
      await tx.onlineClassSession.delete({ where: { id: sessionId } });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_ONLINE_CLASS_SESSION_DELETED',
          resourceId: sessionId,
          metadata: { classId, title: existing.title },
        },
      });
    });
    return { deleted: true };
  }

  async assignContest(actorId: string, classId: string, contestId: string) {
    const roles = await this.assertCanManageClass(actorId, classId);
    const isAdmin = roles.includes('ADMIN');
    const [cls, contest] = await Promise.all([
      this.db.onlineClass.findUnique({ where: { id: classId } }),
      this.db.contest.findUnique({ where: { id: contestId } }),
    ]);
    if (!cls) throw new NotFoundException('Không tìm thấy lớp học trực tuyến.');
    if (!contest) throw new NotFoundException('Không tìm thấy kỳ thi.');
    if (!isAdmin && contest.onlineClassId === null && contest.createdById !== actorId) {
      throw new ForbiddenException(
        'Chỉ quản trị viên hoặc người tạo kỳ thi mới được gán kỳ thi toàn hệ thống vào lớp học.',
      );
    }
    if (contest.onlineClassId && contest.onlineClassId !== classId) {
      throw new BadRequestException(
        'Kỳ thi này đã được gán cho một lớp học khác. Vui lòng gỡ khỏi lớp cũ trước.',
      );
    }
    return this.db.$transaction(async (tx) => {
      const res = await tx.contest.updateMany({
        where: {
          id: contestId,
          OR: [{ onlineClassId: null }, { onlineClassId: classId }],
        },
        data: { onlineClassId: classId },
      });
      if (res.count === 0) {
        throw new BadRequestException(
          'Kỳ thi này vừa được gán cho một lớp học khác. Vui lòng tải lại trang.',
        );
      }
      const updated = await tx.contest.findUniqueOrThrow({ where: { id: contestId } });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_ONLINE_CLASS_CONTEST_ASSIGNED',
          resourceId: classId,
          metadata: { contestId, contestCode: contest.code },
        },
      });
      return updated;
    });
  }

  async unassignContest(actorId: string, classId: string, contestId: string) {
    await this.assertCanManageClass(actorId, classId);
    const contest = await this.db.contest.findFirst({
      where: { id: contestId, onlineClassId: classId },
    });
    if (!contest) throw new NotFoundException('Kỳ thi không được gán cho lớp này.');
    return this.db.$transaction(async (tx) => {
      // Unpublish when detaching from a class so private class contests never leak school-wide
      const updated = await tx.contest.update({
        where: { id: contestId },
        data: { onlineClassId: null, published: false },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_ONLINE_CLASS_CONTEST_UNASSIGNED',
          resourceId: classId,
          metadata: { contestId, contestCode: contest.code },
        },
      });
      return updated;
    });
  }

  async listMembers(actorId: string, classId: string) {
    await this.assertCanManageClass(actorId, classId);
    const cls = await this.db.onlineClass.findUnique({ where: { id: classId } });
    if (!cls) throw new NotFoundException('Không tìm thấy lớp học online.');
    const rows = await this.db.onlineClassMember.findMany({
      where: { classId },
      orderBy: { addedAt: 'desc' },
      include: {
        user: {
          select: {
            id: true,
            username: true,
            fullName: true,
            email: true,
            grade: true,
            className: true,
            examAccess: true,
            active: true,
          },
        },
      },
    });
    return {
      items: rows.map((m) => ({
        id: m.id,
        userId: m.userId,
        username: m.user.username,
        fullName: m.user.fullName,
        email: m.user.email ?? '',
        grade: m.user.grade,
        className: m.user.className ?? '',
        examAccess: m.user.examAccess,
        active: m.user.active,
        addedAt: m.addedAt.toISOString(),
      })),
    };
  }

  async addMembers(
    actorId: string,
    classId: string,
    input: { username?: string; className?: string; grade?: number },
  ) {
    await this.assertCanManageClass(actorId, classId);
    const cls = await this.db.onlineClass.findUnique({ where: { id: classId } });
    if (!cls) throw new NotFoundException('Không tìm thấy lớp học online.');

    const studentOnlyFilter: Prisma.UserWhereInput = {
      active: true,
      roles: { has: 'STUDENT' },
      NOT: { roles: { hasSome: ['ADMIN', 'TEACHER'] } },
    };

    let users: Array<{ id: string }> = [];
    if (input.username?.trim()) {
      const u = await this.db.user.findFirst({
        where: {
          username: input.username.trim(),
          ...studentOnlyFilter,
        },
        select: { id: true },
      });
      if (!u) {
        throw new NotFoundException(
          `Không tìm thấy tài khoản học sinh đang hoạt động "${input.username.trim()}".`,
        );
      }
      users = [u];
    } else if (input.className?.trim()) {
      users = await this.db.user.findMany({
        where: {
          className: { equals: input.className.trim(), mode: 'insensitive' },
          ...studentOnlyFilter,
        },
        select: { id: true },
      });
      if (!users.length) {
        throw new NotFoundException(`Không tìm thấy học sinh nào thuộc lớp "${input.className.trim()}".`);
      }
    } else if (input.grade !== undefined) {
      users = await this.db.user.findMany({
        where: { grade: input.grade, ...studentOnlyFilter },
        select: { id: true },
      });
      if (!users.length) {
        throw new NotFoundException(`Không tìm thấy học sinh nào thuộc khối ${input.grade}.`);
      }
    } else {
      throw new BadRequestException('Vui lòng nhập tên đăng nhập, lớp hoặc khối học sinh cần thêm.');
    }

    const result = await this.db.$transaction(async (tx) => {
      const created = await tx.onlineClassMember.createMany({
        data: users.map((u) => ({ classId, userId: u.id })),
        skipDuplicates: true,
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_ONLINE_CLASS_MEMBERS_ADDED',
          resourceId: classId,
          metadata: { addedCount: created.count, input },
        },
      });
      return created;
    });

    return { addedCount: result.count, matchedCount: users.length };
  }

  async removeMember(actorId: string, classId: string, userId: string) {
    await this.assertCanManageClass(actorId, classId);
    const existing = await this.db.onlineClassMember.findUnique({
      where: { classId_userId: { classId, userId } },
    });
    if (!existing) throw new NotFoundException('Học sinh không có trong danh sách lớp này.');
    await this.db.$transaction(async (tx) => {
      await tx.onlineClassMember.delete({ where: { id: existing.id } });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_ONLINE_CLASS_MEMBER_REMOVED',
          resourceId: classId,
          metadata: { removedUserId: userId },
        },
      });
    });
    return { deleted: true };
  }

  async listSubmissions(actorId: string, classId: string) {
    await this.assertCanManageClass(actorId, classId);
    const cls = await this.db.onlineClass.findUnique({
      where: { id: classId },
      include: {
        contests: {
          where: { examId: { not: null } },
          select: { id: true, code: true, title: true, examId: true, startsAt: true, endsAt: true },
        },
        members: { select: { userId: true } },
      },
    });
    if (!cls) throw new NotFoundException('Không tìm thấy lớp học online.');

    if (!cls.contests.length) {
      return {
        stats: { totalAttempts: 0, submittedCount: 0, pendingManualCount: 0, averageScore: null },
        items: [],
      };
    }

    const memberIds = cls.members.map((m) => m.userId);
    const userOr: Prisma.UserWhereInput[] = [];
    if (memberIds.length > 0) userOr.push({ id: { in: memberIds } });
    if (cls.accessMode !== 'RESTRICTED') {
      userOr.push({ examAccess: true });
    } else {
      if (cls.allowedGrades.length > 0) {
        userOr.push({ examAccess: true, grade: { in: cls.allowedGrades } });
      }
      for (const cName of cls.allowedClasses) {
        const trimmed = cName.trim();
        if (trimmed) {
          userOr.push({ examAccess: true, className: { equals: trimmed, mode: 'insensitive' } });
        }
      }
    }
    if (userOr.length === 0) {
      return {
        stats: { totalAttempts: 0, submittedCount: 0, pendingManualCount: 0, averageScore: null },
        items: [],
      };
    }

    const contestFilters: Prisma.ExamAttemptWhereInput[] = cls.contests.map((c) => ({
      OR: [
        { contestId: c.id },
        {
          contestId: null,
          version: { examId: c.examId! },
          startedAt: { gte: c.startsAt, lte: c.endsAt },
        },
      ],
    }));

    const baseWhere: Prisma.ExamAttemptWhereInput = {
      isPreview: false,
      mode: 'SIMULATION',
      user: {
        NOT: { roles: { hasSome: ['ADMIN', 'TEACHER'] } },
        OR: userOr,
      },
      OR: contestFilters,
    };

    const [totalAttempts, attempts] = await Promise.all([
      this.db.examAttempt.count({ where: baseWhere }),
      this.db.examAttempt.findMany({
        where: baseWhere,
        orderBy: { startedAt: 'desc' },
        take: 200,
        include: {
          user: { select: { id: true, username: true, fullName: true, className: true } },
          version: {
            select: {
              examId: true,
              maxPoints: true,
              exam: { select: { title: true, typeCode: true } },
            },
          },
        },
      }),
    ]);

    const contestById = new Map(cls.contests.map((c) => [c.id, c]));

    const items = attempts.map((a) => {
      const ct =
        (a.contestId ? contestById.get(a.contestId) : undefined) ??
        cls.contests.find(
          (c) =>
            c.examId === a.version.examId &&
            a.startedAt.getTime() >= c.startsAt.getTime() &&
            a.startedAt.getTime() <= c.endsAt.getTime(),
        ) ??
        cls.contests.find((c) => c.examId === a.version.examId);
      const g = (a.grade ?? {}) as {
        totalPoints?: number | null;
        autoPoints?: number;
        maxPoints?: number;
        pendingManual?: boolean;
      };
      const pendingManual = Boolean(g.pendingManual);
      const score =
        a.status === 'IN_PROGRESS'
          ? null
          : pendingManual
            ? (g.totalPoints ?? null)
            : (g.totalPoints ?? g.autoPoints ?? 0);
      const elapsedSeconds = a.submittedAt
        ? Math.max(0, Math.floor((a.submittedAt.getTime() - a.startedAt.getTime()) / 1000))
        : 0;
      return {
        attemptId: a.id,
        contestCode: ct?.code ?? '',
        contestTitle: ct?.title ?? a.version.exam.title,
        examTitle: a.version.exam.title,
        userId: a.user.id,
        username: a.user.username,
        fullName: a.user.fullName,
        className: a.user.className ?? '',
        status: a.status,
        score,
        pendingManual,
        maxPoints: g.maxPoints ?? a.version.maxPoints,
        startedAt: a.startedAt.toISOString(),
        submittedAt: a.submittedAt?.toISOString() ?? null,
        elapsedSeconds,
      };
    });

    const submitted = items.filter((i) => i.status !== 'IN_PROGRESS');
    const pendingManualCount = submitted.filter((i) => i.pendingManual).length;
    const finalizedScored = submitted.filter((i) => !i.pendingManual && i.score !== null);
    const averageScore = finalizedScored.length
      ? Math.round(
          (finalizedScored.reduce((s, i) => s + (i.score ?? 0), 0) / finalizedScored.length) * 100,
        ) / 100
      : null;

    return {
      stats: {
        totalAttempts,
        submittedCount: submitted.length,
        pendingManualCount,
        averageScore,
      },
      items,
    };
  }

  async getSessionAttendance(actorId: string, classId: string, sessionId: string) {
    await this.assertCanManageClass(actorId, classId);
    const session = await this.db.onlineClassSession.findFirst({
      where: { id: sessionId, classId },
      include: {
        attendances: {
          orderBy: [{ durationSeconds: 'desc' }, { meetDisplayName: 'asc' }],
        },
      },
    });
    if (!session) throw new NotFoundException('Không tìm thấy buổi học trong lớp này.');

    const members = await this.db.onlineClassMember.findMany({
      where: { classId },
      include: {
        user: {
          select: {
            id: true,
            username: true,
            fullName: true,
            className: true,
            grade: true,
            email: true,
            googleMeetUserId: true,
            active: true,
            roles: true,
          },
        },
      },
    });

    const attByUserId = new Map(
      session.attendances.filter((a) => a.userId).map((a) => [a.userId!, a]),
    );

    const students = members
      .filter(
        (m) =>
          m.user.active &&
          !m.user.roles.includes('ADMIN') &&
          !m.user.roles.includes('TEACHER'),
      )
      .sort(
        (a, b) =>
          (a.user.className ?? '').localeCompare(b.user.className ?? '', 'vi') ||
          a.user.fullName.localeCompare(b.user.fullName, 'vi'),
      );

    const seenUserIds = new Set(students.map((m) => m.user.id));
    const extraUserIds = Array.from(attByUserId.keys()).filter((uid) => !seenUserIds.has(uid));
    const extraUsers = extraUserIds.length
      ? await this.db.user.findMany({
          where: { id: { in: extraUserIds } },
          select: {
            id: true,
            username: true,
            fullName: true,
            className: true,
            grade: true,
            email: true,
            googleMeetUserId: true,
          },
        })
      : [];

    const allStudents = [...students.map((m) => m.user), ...extraUsers];

    const items = allStudents.map((u) => {
      const a = attByUserId.get(u.id);
      const durationSeconds = a?.durationSeconds ?? 0;
      const status = a?.status ?? 'ABSENT';
      return {
        attendanceId: a?.id ?? null,
        userId: u.id,
        username: u.username,
        fullName: u.fullName,
        className: u.className ?? '',
        grade: u.grade,
        email: u.email ?? '',
        googleMeetUserId: a?.googleUserId ?? u.googleMeetUserId ?? null,
        meetDisplayName: a?.meetDisplayName ?? '',
        durationSeconds,
        durationMinutes: Math.floor(durationSeconds / 60),
        firstJoinedAt: a?.firstJoinedAt?.toISOString() ?? null,
        lastLeftAt: a?.lastLeftAt?.toISOString() ?? null,
        joinCount: a?.joinCount ?? 0,
        status,
        source: a?.source ?? 'GOOGLE_MEET',
        note: a?.note ?? null,
      };
    });

    const unmatched = session.attendances
      .filter((a) => !a.userId)
      .map((a) => ({
        id: a.id,
        googleUserId: a.googleUserId,
        meetDisplayName: a.meetDisplayName,
        durationSeconds: a.durationSeconds,
        durationMinutes: Math.floor(a.durationSeconds / 60),
        firstJoinedAt: a.firstJoinedAt?.toISOString() ?? null,
        lastLeftAt: a.lastLeftAt?.toISOString() ?? null,
        joinCount: a.joinCount,
        status: a.status,
      }));

    const presentCount = items.filter((i) => i.status === 'PRESENT').length;
    const partialCount = items.filter((i) => i.status === 'PARTIAL').length;
    const excusedCount = items.filter((i) => i.status === 'EXCUSED').length;
    const absentCount = items.filter((i) => i.status === 'ABSENT').length;
    const attendanceRate = items.length
      ? Math.round((presentCount / items.length) * 1000) / 10
      : 0;

    return {
      session: {
        id: session.id,
        title: session.title,
        startsAt: session.startsAt.toISOString(),
        endsAt: session.endsAt.toISOString(),
        meetUrl: session.meetUrl,
        minAttendanceMinutes: session.minAttendanceMinutes,
        attendanceSyncedAt: session.attendanceSyncedAt?.toISOString() ?? null,
      },
      stats: {
        totalStudents: items.length,
        presentCount,
        partialCount,
        excusedCount,
        absentCount,
        unmatchedCount: unmatched.length,
        attendanceRate,
      },
      items,
      unmatched,
    };
  }

  async setManualAttendance(
    actorId: string,
    classId: string,
    sessionId: string,
    input: {
      userId: string;
      status: 'PRESENT' | 'PARTIAL' | 'ABSENT' | 'EXCUSED';
      note?: string | null;
    },
  ) {
    await this.assertCanManageClass(actorId, classId);
    const session = await this.db.onlineClassSession.findFirst({
      where: { id: sessionId, classId },
      select: { id: true },
    });
    if (!session) throw new NotFoundException('Không tìm thấy buổi học trong lớp này.');

    const student = await this.db.user.findUnique({
      where: { id: input.userId },
      select: { id: true, fullName: true, roles: true, active: true, examAccess: true },
    });
    if (!student || !student.active || student.roles.includes('ADMIN') || student.roles.includes('TEACHER')) {
      throw new NotFoundException('Không tìm thấy tài khoản học sinh hợp lệ.');
    }
    const clsMeta = await this.db.onlineClass.findUnique({
      where: { id: classId },
      select: { accessMode: true },
    });
    const isMember = await this.db.onlineClassMember.findUnique({
      where: { classId_userId: { classId, userId: input.userId } },
      select: { id: true },
    });
    if (!isMember && !(clsMeta?.accessMode === 'OPEN_TO_ALLOWED' && student.examAccess)) {
      throw new ForbiddenException('Học sinh này không thuộc danh sách lớp học.');
    }

    return this.db.$transaction(async (tx) => {
      const existing = await tx.onlineClassAttendance.findFirst({
        where: { sessionId, userId: input.userId },
      });
      const row = existing
        ? await tx.onlineClassAttendance.update({
            where: { id: existing.id },
            data: {
              status: input.status,
              source: 'MANUAL',
              ...(input.note !== undefined ? { note: input.note?.trim() || null } : {}),
            },
          })
        : await tx.onlineClassAttendance.create({
            data: {
              sessionId,
              userId: input.userId,
              status: input.status,
              source: 'MANUAL',
              note: input.note?.trim() || null,
            },
          });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_ONLINE_CLASS_ATTENDANCE_UPDATED',
          resourceId: sessionId,
          metadata: {
            classId,
            studentId: input.userId,
            status: input.status,
          },
        },
      });
      return row;
    });
  }

  async linkUnmatchedAttendance(
    actorId: string,
    classId: string,
    sessionId: string,
    attendanceId: string,
    userId: string,
  ) {
    await this.assertCanManageClass(actorId, classId);
    const session = await this.db.onlineClassSession.findFirst({
      where: { id: sessionId, classId },
      select: { id: true, minAttendanceMinutes: true },
    });
    if (!session) throw new NotFoundException('Không tìm thấy buổi học trong lớp này.');

    const unmatched = await this.db.onlineClassAttendance.findFirst({
      where: { id: attendanceId, sessionId, userId: null },
    });
    if (!unmatched) {
      throw new NotFoundException('Không tìm thấy bản ghi người tham gia Meet chưa ghép.');
    }

    const student = await this.db.user.findUnique({
      where: { id: userId },
      select: { id: true, fullName: true, roles: true, active: true, examAccess: true },
    });
    if (!student || !student.active || student.roles.includes('ADMIN') || student.roles.includes('TEACHER')) {
      throw new NotFoundException('Không tìm thấy học sinh hợp lệ.');
    }
    const clsMeta = await this.db.onlineClass.findUnique({
      where: { id: classId },
      select: { accessMode: true },
    });
    const isMember = await this.db.onlineClassMember.findUnique({
      where: { classId_userId: { classId, userId } },
      select: { id: true },
    });
    if (!isMember && !(clsMeta?.accessMode === 'OPEN_TO_ALLOWED' && student.examAccess)) {
      throw new ForbiddenException('Học sinh được chọn không thuộc danh sách lớp học này.');
    }

    return this.db.$transaction(async (tx) => {
      if (unmatched.googleUserId) {
        const conflictOwner = await tx.user.findFirst({
          where: { googleMeetUserId: unmatched.googleUserId, id: { not: userId } },
          select: { fullName: true },
        });
        if (conflictOwner) {
          throw new BadRequestException(
            `Tài khoản Google Meet này đã được gắn cho học sinh "${conflictOwner.fullName}".`,
          );
        }
        await tx.user.update({
          where: { id: userId },
          data: { googleMeetUserId: unmatched.googleUserId },
        });
      }

      const existing = await tx.onlineClassAttendance.findFirst({
        where: { sessionId, userId },
      });

      if (existing) {
        const totalDuration = existing.durationSeconds + unmatched.durationSeconds;
        const firstJoinedAt =
          existing.firstJoinedAt && unmatched.firstJoinedAt
            ? existing.firstJoinedAt < unmatched.firstJoinedAt
              ? existing.firstJoinedAt
              : unmatched.firstJoinedAt
            : (existing.firstJoinedAt ?? unmatched.firstJoinedAt);
        const lastLeftAt =
          existing.lastLeftAt && unmatched.lastLeftAt
            ? existing.lastLeftAt > unmatched.lastLeftAt
              ? existing.lastLeftAt
              : unmatched.lastLeftAt
            : (existing.lastLeftAt ?? unmatched.lastLeftAt);
        const nextStatus =
          existing.source === 'MANUAL'
            ? existing.status
            : computeAttendanceStatus(totalDuration, session.minAttendanceMinutes);

        await tx.onlineClassAttendance.update({
          where: { id: existing.id },
          data: {
            googleUserId: unmatched.googleUserId ?? existing.googleUserId,
            meetDisplayName: unmatched.meetDisplayName || existing.meetDisplayName,
            durationSeconds: totalDuration,
            firstJoinedAt,
            lastLeftAt,
            joinCount: existing.joinCount + unmatched.joinCount,
            status: nextStatus,
          },
        });
        await tx.onlineClassAttendance.delete({ where: { id: unmatched.id } });
      } else {
        const nextStatus = computeAttendanceStatus(
          unmatched.durationSeconds,
          session.minAttendanceMinutes,
        );
        await tx.onlineClassAttendance.update({
          where: { id: unmatched.id },
          data: {
            userId,
            status: nextStatus,
          },
        });
      }

      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_ONLINE_CLASS_ATTENDANCE_LINKED',
          resourceId: sessionId,
          metadata: {
            classId,
            studentId: userId,
            meetDisplayName: unmatched.meetDisplayName,
            googleUserId: unmatched.googleUserId,
          },
        },
      });

      return { linked: true };
    });
  }
}
