import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../common/db.service.ts';

const EARLY_JOIN_MS = 10 * 60 * 1000; // Allow joining Google Meet 10 minutes before start

export interface CreateOnlineClassInput {
  title: string;
  subjectName: string;
  teacherName: string;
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
    const isStaff = actor.roles.includes('ADMIN') || actor.roles.includes('TEACHER');
    if (!isStaff && !actor.examAccess) {
      return {
        permitted: false,
        reason:
          'Tài khoản của bạn chưa được cấp quyền tham gia lớp học online. Vui lòng liên hệ giáo viên hoặc quản trị viên.',
        items: [],
      };
    }

    const rows = await this.db.onlineClass.findMany({
      where: { published: true },
      orderBy: { startsAt: 'asc' },
      include: {
        sessions: { orderBy: { startsAt: 'asc' } },
        contests: {
          where: { published: true },
          orderBy: { startsAt: 'asc' },
        },
      },
    });

    const now = Date.now();
    const visible = rows.filter((c) => {
      if (isStaff) return true;
      if (c.accessMode !== 'RESTRICTED') return true;
      const gradeOk = actor.grade !== null && c.allowedGrades.includes(actor.grade);
      const classOk =
        Boolean(actor.className) &&
        c.allowedClasses.some((cls) => cls.toUpperCase() === actor.className!.toUpperCase());
      return gradeOk || classOk;
    });

    return {
      permitted: true,
      serverTime: new Date(now).toISOString(),
      items: visible.map((c) => {
        const status = computeSessionStatus(c.startsAt, c.endsAt, now);
        return {
          id: c.id,
          title: c.title,
          subjectName: c.subjectName,
          teacherName: c.teacherName,
          description: c.description,
          startsAt: c.startsAt.toISOString(),
          endsAt: c.endsAt.toISOString(),
          status,
          meetUrl: status === 'LIVE' ? c.meetUrl : null,
          youtubeUrl: status === 'ENDED' ? (c.youtubeUrl ?? null) : null,
          sessions: c.sessions.map((s) => {
            const sStatus = computeSessionStatus(s.startsAt, s.endsAt, now);
            return {
              id: s.id,
              title: s.title,
              description: s.description,
              startsAt: s.startsAt.toISOString(),
              endsAt: s.endsAt.toISOString(),
              status: sStatus,
              meetUrl: sStatus === 'LIVE' ? s.meetUrl : null,
              youtubeUrl: sStatus === 'ENDED' ? (s.youtubeUrl ?? null) : null,
            };
          }),
          contests: c.contests.map((ct) => ({
            id: ct.id,
            code: ct.code,
            title: ct.title,
            description: ct.description,
            examId: ct.examId,
            startsAt: ct.startsAt.toISOString(),
            endsAt: ct.endsAt.toISOString(),
            timeLimitMinutes: ct.timeLimitMinutes,
            isPrivate: ct.isPrivate,
            status: computeContestStatus(ct.startsAt, ct.endsAt, now),
          })),
        };
      }),
    };
  }

  async listForAdmin() {
    const rows = await this.db.onlineClass.findMany({
      orderBy: { startsAt: 'desc' },
      include: {
        sessions: { orderBy: { startsAt: 'asc' } },
        contests: { orderBy: { startsAt: 'desc' } },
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
          sessions: c.sessions.map((s) => ({
            id: s.id,
            title: s.title,
            description: s.description,
            startsAt: s.startsAt.toISOString(),
            endsAt: s.endsAt.toISOString(),
            meetUrl: s.meetUrl,
            youtubeUrl: s.youtubeUrl ?? null,
            status: computeSessionStatus(s.startsAt, s.endsAt, now),
          })),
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
    return this.db.$transaction(async (tx) => {
      const row = await tx.onlineClass.create({
        data: {
          title: input.title,
          subjectName: input.subjectName,
          teacherName: input.teacherName,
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
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_ONLINE_CLASS_CREATED',
          resourceId: row.id,
          metadata: { title: row.title, accessMode: row.accessMode },
        },
      });
      return row;
    });
  }

  async update(actorId: string, id: string, input: Partial<CreateOnlineClassInput>) {
    const existing = await this.db.onlineClass.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Không tìm thấy lớp học online.');
    const startsAt = input.startsAt ? new Date(input.startsAt) : existing.startsAt;
    const endsAt = input.endsAt ? new Date(input.endsAt) : existing.endsAt;
    if (endsAt.getTime() <= startsAt.getTime()) {
      throw new BadRequestException('Thời gian kết thúc phải sau thời gian bắt đầu.');
    }
    return this.db.$transaction(async (tx) => {
      const row = await tx.onlineClass.update({
        where: { id },
        data: {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.subjectName !== undefined ? { subjectName: input.subjectName } : {}),
          ...(input.teacherName !== undefined ? { teacherName: input.teacherName } : {}),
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
    const existing = await this.db.onlineClass.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Không tìm thấy lớp học online.');
    await this.db.$transaction(async (tx) => {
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
    const cls = await this.db.onlineClass.findUnique({ where: { id: classId } });
    if (!cls) throw new NotFoundException('Không tìm thấy lớp học online.');
    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);
    if (endsAt.getTime() <= startsAt.getTime()) {
      throw new BadRequestException('Thời gian kết thúc phải sau thời gian bắt đầu.');
    }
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
        },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_ONLINE_CLASS_SESSION_CREATED',
          resourceId: session.id,
          metadata: { classId, title: session.title },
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
    const existing = await this.db.onlineClassSession.findFirst({
      where: { id: sessionId, classId },
    });
    if (!existing) throw new NotFoundException('Không tìm thấy buổi học trong lớp này.');
    const startsAt = input.startsAt ? new Date(input.startsAt) : existing.startsAt;
    const endsAt = input.endsAt ? new Date(input.endsAt) : existing.endsAt;
    if (endsAt.getTime() <= startsAt.getTime()) {
      throw new BadRequestException('Thời gian kết thúc phải sau thời gian bắt đầu.');
    }
    return this.db.$transaction(async (tx) => {
      const row = await tx.onlineClassSession.update({
        where: { id: sessionId },
        data: {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.startsAt !== undefined ? { startsAt } : {}),
          ...(input.endsAt !== undefined ? { endsAt } : {}),
          ...(input.meetUrl !== undefined ? { meetUrl: input.meetUrl } : {}),
          ...(input.youtubeUrl !== undefined
            ? { youtubeUrl: input.youtubeUrl?.trim() || null }
            : {}),
        },
      });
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
    const [cls, contest] = await Promise.all([
      this.db.onlineClass.findUnique({ where: { id: classId } }),
      this.db.contest.findUnique({ where: { id: contestId } }),
    ]);
    if (!cls) throw new NotFoundException('Không tìm thấy lớp học online.');
    if (!contest) throw new NotFoundException('Không tìm thấy kỳ thi.');
    return this.db.$transaction(async (tx) => {
      const updated = await tx.contest.update({
        where: { id: contestId },
        data: { onlineClassId: classId },
      });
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
    const contest = await this.db.contest.findFirst({
      where: { id: contestId, onlineClassId: classId },
    });
    if (!contest) throw new NotFoundException('Kỳ thi không được gán cho lớp này.');
    return this.db.$transaction(async (tx) => {
      const updated = await tx.contest.update({
        where: { id: contestId },
        data: { onlineClassId: null },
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
}
