import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DbService } from '../common/db.service.ts';

export interface CreateContestInput {
  code: string;
  title: string;
  description?: string;
  examId?: string | null;
  onlineClassId?: string | null;
  startsAt: string;
  endsAt: string;
  timeLimitMinutes?: number | null;
  isPrivate?: boolean;
  accessCode?: string | null;
  scoreboardVisibility?: 'VISIBLE' | 'FROZEN' | 'HIDDEN';
  scoreboardPublished?: boolean;
  answersPublished?: boolean;
  freezeBeforeEndMinutes?: number;
  allowVirtualAfterEnd?: boolean;
  published?: boolean;
}

function contestStatus(startsAt: Date, endsAt: Date, now: number): 'UPCOMING' | 'RUNNING' | 'ENDED' {
  if (now < startsAt.getTime()) return 'UPCOMING';
  if (now <= endsAt.getTime()) return 'RUNNING';
  return 'ENDED';
}

function buildClassStudentFilter(cls: {
  accessMode: string;
  allowedGrades: number[];
  allowedClasses: string[];
  members: Array<{ userId: string }>;
}): Prisma.UserWhereInput | null {
  const memberIds = cls.members.map((m) => m.userId);
  const orConditions: Prisma.UserWhereInput[] = [];
  if (memberIds.length > 0) {
    orConditions.push({ id: { in: memberIds } });
  }
  if (cls.accessMode !== 'RESTRICTED') {
    orConditions.push({ examAccess: true });
  } else {
    if (cls.allowedGrades.length > 0) {
      orConditions.push({ examAccess: true, grade: { in: cls.allowedGrades } });
    }
    for (const cName of cls.allowedClasses) {
      const trimmed = cName.trim();
      if (trimmed) {
        orConditions.push({
          examAccess: true,
          className: { equals: trimmed, mode: 'insensitive' },
        });
      }
    }
  }
  if (orConditions.length === 0) return null;
  return {
    NOT: { roles: { hasSome: ['ADMIN', 'TEACHER'] } },
    OR: orConditions,
  };
}

@Injectable()
export class ContestService {
  constructor(@Inject(DbService) private db: DbService) {}

  private async assertTeacherOwnsClass(actorId: string, classId: string) {
    const assigned = await this.db.onlineClassTeacher.findUnique({
      where: { classId_userId: { classId, userId: actorId } },
      select: { id: true },
    });
    if (!assigned) {
      throw new ForbiddenException('Bạn không được phân công giảng dạy lớp học trực tuyến này.');
    }
  }

  private async assertCanManageContest(
    actorId: string,
    actorRoles: string[],
    contest: { onlineClassId: string | null; createdById: string | null },
  ) {
    if (actorRoles.includes('ADMIN')) return;
    if (contest.onlineClassId) {
      await this.assertTeacherOwnsClass(actorId, contest.onlineClassId);
      return;
    }
    if (contest.createdById === actorId) return;
    throw new ForbiddenException(
      'Giáo viên chỉ có quyền quản lý kỳ thi thuộc lớp học trực tuyến được phân công.',
    );
  }

  async listForAdmin(actorId: string, actorRoles: string[]) {
    const isAdmin = actorRoles.includes('ADMIN');
    const rows = await this.db.contest.findMany({
      where: isAdmin
        ? undefined
        : {
            OR: [
              { onlineClass: { teachers: { some: { userId: actorId } } } },
              { onlineClassId: null, createdById: actorId },
            ],
          },
      orderBy: { startsAt: 'desc' },
    });
    const now = Date.now();
    return {
      items: rows.map((c) => {
        const status = contestStatus(c.startsAt, c.endsAt, now);
        const freezeAt = new Date(c.endsAt.getTime() - c.freezeBeforeEndMinutes * 60000);
        const scoreboardFrozen =
          status === 'RUNNING' &&
          (c.scoreboardVisibility === 'HIDDEN' ||
            (c.scoreboardVisibility === 'FROZEN' && now >= freezeAt.getTime()));
        return {
          ...c,
          startsAt: c.startsAt.toISOString(),
          endsAt: c.endsAt.toISOString(),
          status,
          scoreboardFrozen,
          virtualAvailable: status === 'ENDED' && c.allowVirtualAfterEnd,
        };
      }),
    };
  }

  async listPublic(userId: string, roles: string[]) {
    const isAdmin = roles.includes('ADMIN');
    const isTeacher = roles.includes('TEACHER');
    const actor =
      isAdmin || isTeacher
        ? null
        : await this.db.user.findUnique({
            where: { id: userId },
            select: { active: true, examAccess: true, grade: true, className: true },
          });
    const rows = await this.db.contest.findMany({
      where: { published: true },
      orderBy: { startsAt: 'desc' },
      include: {
        onlineClass: {
          include: {
            members: { where: { userId }, select: { id: true } },
            teachers: { where: { userId }, select: { id: true } },
          },
        },
      },
    });
    const examIds = Array.from(
      new Set(rows.map((c) => c.examId).filter((id): id is string => Boolean(id))),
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
      if (isTeacher) {
        if (c.onlineClass) return c.onlineClass.teachers.length > 0;
        return c.createdById === userId;
      }
      if (!actor || !actor.active) return false;
      if (c.onlineClass) {
        if (!c.onlineClass.published) return false;
        const isMember = c.onlineClass.members.length > 0;
        const gradeOk = actor.grade !== null && c.onlineClass.allowedGrades.includes(actor.grade);
        const classOk =
          Boolean(actor.className?.trim()) &&
          c.onlineClass.allowedClasses.some(
            (cls) => cls.trim().toUpperCase() === actor.className!.trim().toUpperCase(),
          );
        return (
          isMember ||
          (actor.examAccess && (c.onlineClass.accessMode !== 'RESTRICTED' || gradeOk || classOk))
        );
      }
      return actor.examAccess;
    });
    return {
      serverTime: new Date(now).toISOString(),
      items: visible.map((c) => {
        const status = contestStatus(c.startsAt, c.endsAt, now);
        const canRevealUpcoming = isAdmin || isTeacher;
        const examCode = c.examId ? examAccessCodes.get(c.examId) : null;
        return {
          id: c.id,
          code: c.code,
          title: c.title,
          description: c.description,
          examId: status === 'UPCOMING' && !canRevealUpcoming ? null : c.examId,
          startsAt: c.startsAt.toISOString(),
          endsAt: c.endsAt.toISOString(),
          timeLimitMinutes: c.timeLimitMinutes,
          isPrivate: c.isPrivate,
          requiresAccessCode: Boolean(c.accessCode?.trim() || examCode?.trim()),
          scoreboardVisibility: c.scoreboardVisibility,
          scoreboardPublished: c.scoreboardPublished,
          scoreboardAvailable: status === 'ENDED' && c.scoreboardPublished,
          answersPublished: c.answersPublished,
          answersAvailable: status === 'ENDED' && c.answersPublished,
          freezeBeforeEndMinutes: c.freezeBeforeEndMinutes,
          allowVirtualAfterEnd: c.allowVirtualAfterEnd,
          status,
          virtualAvailable: status === 'ENDED' && c.allowVirtualAfterEnd,
        };
      }),
    };
  }

  async create(actorId: string, actorRoles: string[], input: CreateContestInput) {
    const isAdmin = actorRoles.includes('ADMIN');
    if (!isAdmin) {
      if (!input.onlineClassId) {
        throw new ForbiddenException(
          'Giáo viên chỉ được tạo kỳ thi gắn với lớp học trực tuyến do mình phụ trách.',
        );
      }
      await this.assertTeacherOwnsClass(actorId, input.onlineClassId);
    }

    const code = input.code.trim().toUpperCase();
    const existing = await this.db.contest.findUnique({ where: { code } });
    if (existing) throw new ConflictException(`Mã kỳ thi "${code}" đã tồn tại.`);
    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);
    if (endsAt.getTime() <= startsAt.getTime()) {
      throw new BadRequestException('Thời điểm kết thúc kỳ thi phải sau thời điểm bắt đầu.');
    }
    if (input.examId?.trim()) {
      const examExists = await this.db.exam.findUnique({
        where: { id: input.examId.trim() },
        select: { id: true },
      });
      if (!examExists) throw new BadRequestException('Đề thi được chọn không tồn tại.');
    }
    if (input.onlineClassId) {
      const clsExists = await this.db.onlineClass.findUnique({
        where: { id: input.onlineClassId },
        select: { id: true },
      });
      if (!clsExists) throw new BadRequestException('Lớp học trực tuyến được chọn không tồn tại.');
    }
    try {
      const created = await this.db.$transaction(async (tx) => {
        const row = await tx.contest.create({
          data: {
            code,
            title: input.title.trim(),
            description: input.description?.trim() ?? '',
            examId: input.examId?.trim() || null,
            onlineClassId: input.onlineClassId ?? null,
            createdById: actorId,
            startsAt,
            endsAt,
            timeLimitMinutes: input.timeLimitMinutes ?? null,
            isPrivate: input.isPrivate ?? true,
            accessCode: input.accessCode?.trim() ? input.accessCode.trim().toUpperCase() : null,
            scoreboardVisibility: input.scoreboardVisibility ?? 'HIDDEN',
            scoreboardPublished: false,
            answersPublished: false,
            freezeBeforeEndMinutes: input.freezeBeforeEndMinutes ?? 30,
            allowVirtualAfterEnd: input.allowVirtualAfterEnd ?? true,
            published: input.published ?? true,
          },
        });
        await tx.auditLog.create({
          data: {
            userId: actorId,
            event: 'ADMIN_CONTEST_CREATED',
            resourceId: row.id,
            metadata: { code: row.code, title: row.title, onlineClassId: row.onlineClassId },
          },
        });
        return row;
      });
      return created;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException(`Mã kỳ thi "${code}" đã tồn tại.`);
      }
      throw error;
    }
  }

  async update(
    actorId: string,
    actorRoles: string[],
    id: string,
    input: Partial<CreateContestInput>,
  ) {
    const existing = await this.db.contest.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Không tìm thấy kỳ thi.');
    await this.assertCanManageContest(actorId, actorRoles, existing);

    const isAdmin = actorRoles.includes('ADMIN');
    if (input.onlineClassId !== undefined && input.onlineClassId !== existing.onlineClassId) {
      if (!isAdmin) {
        if (!input.onlineClassId) {
          throw new ForbiddenException(
            'Chỉ quản trị viên mới được chuyển kỳ thi thành kỳ thi toàn hệ thống.',
          );
        }
        await this.assertTeacherOwnsClass(actorId, input.onlineClassId);
      }
      if (input.onlineClassId) {
        const clsExists = await this.db.onlineClass.findUnique({
          where: { id: input.onlineClassId },
          select: { id: true },
        });
        if (!clsExists) throw new BadRequestException('Lớp học trực tuyến được chọn không tồn tại.');
      }
    }

    if (input.examId !== undefined && input.examId?.trim()) {
      const examExists = await this.db.exam.findUnique({
        where: { id: input.examId.trim() },
        select: { id: true },
      });
      if (!examExists) throw new BadRequestException('Đề thi được chọn không tồn tại.');
    }

    const startsAt = input.startsAt ? new Date(input.startsAt) : existing.startsAt;
    const endsAt = input.endsAt ? new Date(input.endsAt) : existing.endsAt;
    if (endsAt.getTime() <= startsAt.getTime()) {
      throw new BadRequestException('Thời điểm kết thúc kỳ thi phải sau thời điểm bắt đầu.');
    }

    const now = Date.now();
    if (input.scoreboardPublished === true && now <= endsAt.getTime()) {
      throw new BadRequestException(
        'Chỉ được công bố bảng xếp hạng sau khi kỳ thi đã kết thúc.',
      );
    }
    if (input.answersPublished === true && now <= endsAt.getTime()) {
      throw new BadRequestException(
        'Chỉ được công bố đáp án sau khi kỳ thi đã kết thúc.',
      );
    }
    const nextScoreboardPublished =
      endsAt.getTime() > now
        ? false
        : input.scoreboardPublished !== undefined
          ? input.scoreboardPublished
          : undefined;
    const nextAnswersPublished =
      endsAt.getTime() > now
        ? false
        : input.answersPublished !== undefined
          ? input.answersPublished
          : undefined;

    const updated = await this.db.$transaction(async (tx) => {
      const row = await tx.contest.update({
        where: { id },
        data: {
          ...(input.title !== undefined ? { title: input.title.trim() } : {}),
          ...(input.description !== undefined ? { description: input.description.trim() } : {}),
          ...(input.examId !== undefined ? { examId: input.examId?.trim() || null } : {}),
          ...(input.onlineClassId !== undefined ? { onlineClassId: input.onlineClassId } : {}),
          ...(input.startsAt !== undefined ? { startsAt } : {}),
          ...(input.endsAt !== undefined ? { endsAt } : {}),
          ...(input.timeLimitMinutes !== undefined ? { timeLimitMinutes: input.timeLimitMinutes } : {}),
          ...(input.isPrivate !== undefined ? { isPrivate: input.isPrivate } : {}),
          ...(input.accessCode !== undefined
            ? { accessCode: input.accessCode?.trim() ? input.accessCode.trim().toUpperCase() : null }
            : {}),
          ...(input.scoreboardVisibility !== undefined
            ? { scoreboardVisibility: input.scoreboardVisibility }
            : {}),
          ...(nextScoreboardPublished !== undefined
            ? { scoreboardPublished: nextScoreboardPublished }
            : {}),
          ...(nextAnswersPublished !== undefined
            ? { answersPublished: nextAnswersPublished }
            : {}),
          ...(input.freezeBeforeEndMinutes !== undefined
            ? { freezeBeforeEndMinutes: input.freezeBeforeEndMinutes }
            : {}),
          ...(input.allowVirtualAfterEnd !== undefined
            ? { allowVirtualAfterEnd: input.allowVirtualAfterEnd }
            : {}),
          ...(input.published !== undefined ? { published: input.published } : {}),
        },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_CONTEST_UPDATED',
          resourceId: id,
          metadata: {
            code: row.code,
            endsAt: row.endsAt.toISOString(),
            scoreboardPublished: row.scoreboardPublished,
            answersPublished: row.answersPublished,
            accessCodeUpdated: input.accessCode !== undefined,
          },
        },
      });
      return row;
    });
    return updated;
  }

  async scoreboard(contestId: string, actorId: string, actorRoles: string[]) {
    const c = await this.db.contest.findUnique({
      where: { id: contestId },
      include: {
        onlineClass: {
          include: {
            members: { select: { userId: true } },
            teachers: { where: { userId: actorId }, select: { id: true } },
          },
        },
      },
    });
    if (!c) throw new NotFoundException('Không tìm thấy kỳ thi.');
    const now = Date.now();
    const status = contestStatus(c.startsAt, c.endsAt, now);
    const isAdmin = actorRoles.includes('ADMIN');
    const isTeacher = actorRoles.includes('TEACHER');

    if (isAdmin) {
      // Full visibility
    } else if (isTeacher) {
      const teachesClass = Boolean(c.onlineClass && c.onlineClass.teachers.length > 0);
      const ownsStandalone = !c.onlineClassId && c.createdById === actorId;
      if (!teachesClass && !ownsStandalone) {
        throw new ForbiddenException('Bạn không được phân công quản lý kỳ thi này.');
      }
    } else {
      if (!c.published) throw new NotFoundException('Không tìm thấy kỳ thi.');
      const actor = await this.db.user.findUnique({
        where: { id: actorId },
        select: { active: true, examAccess: true, grade: true, className: true },
      });
      if (!actor || !actor.active) {
        throw new ForbiddenException('Tài khoản không hợp lệ hoặc đã bị khóa.');
      }
      if (c.onlineClass) {
        if (!c.onlineClass.published) {
          throw new ForbiddenException('Lớp học trực tuyến của kỳ thi này hiện đang ẩn.');
        }
        const isMember = c.onlineClass.members.some((m) => m.userId === actorId);
        const gradeOk = actor.grade !== null && c.onlineClass.allowedGrades.includes(actor.grade);
        const classOk =
          Boolean(actor.className?.trim()) &&
          c.onlineClass.allowedClasses.some(
            (cl) => cl.trim().toUpperCase() === actor.className!.trim().toUpperCase(),
          );
        const allowed =
          isMember ||
          (actor.examAccess && (c.onlineClass.accessMode !== 'RESTRICTED' || gradeOk || classOk));
        if (!allowed) {
          throw new ForbiddenException('Bạn không thuộc danh sách được phép xem kỳ thi này.');
        }
      } else if (!actor.examAccess) {
        throw new ForbiddenException('Tài khoản chưa được cấp quyền xem kỳ thi này.');
      }

      if (!(status === 'ENDED' && c.scoreboardPublished)) {
        throw new ForbiddenException(
          'Bảng xếp hạng chỉ được công bố sau khi kỳ thi kết thúc và được quản trị viên hoặc giáo viên cho phép.',
        );
      }
    }

    if (!c.examId) {
      return {
        contestId: c.id,
        title: c.title,
        status,
        scoreboardPublished: c.scoreboardPublished,
        entries: [],
      };
    }

    let userFilter: Prisma.UserWhereInput = {
      NOT: { roles: { hasSome: ['ADMIN', 'TEACHER'] } },
    };
    if (c.onlineClass) {
      const classFilter = buildClassStudentFilter(c.onlineClass);
      if (!classFilter) {
        return {
          contestId: c.id,
          title: c.title,
          status,
          scoreboardPublished: c.scoreboardPublished,
          entries: [],
        };
      }
      userFilter = classFilter;
    }

    const attempts = await this.db.examAttempt.findMany({
      where: {
        isPreview: false,
        mode: 'SIMULATION',
        status: { in: ['SUBMITTED', 'EXPIRED'] },
        user: userFilter,
        OR: [
          { contestId: c.id },
          {
            contestId: null,
            version: { examId: c.examId },
            startedAt: { gte: c.startsAt, lte: c.endsAt },
          },
        ],
      },
      orderBy: [{ submittedAt: 'asc' }, { id: 'asc' }],
      include: {
        user: { select: { id: true, username: true, fullName: true, className: true } },
        version: { select: { maxPoints: true } },
      },
    });

    const bestByUser = new Map<
      string,
      {
        username: string;
        fullName: string;
        className: string;
        score: number;
        maxPoints: number;
        pendingManual: boolean;
        elapsedSeconds: number;
        submittedAt: string | null;
      }
    >();

    for (const a of attempts) {
      const g = (a.grade ?? {}) as {
        totalPoints?: number | null;
        autoPoints?: number;
        maxPoints?: number;
        pendingManual?: boolean;
      };
      const pendingManual = Boolean(g.pendingManual);
      const score = g.totalPoints ?? g.autoPoints ?? 0;
      const finishTime = a.submittedAt ?? a.deadline;
      const elapsedSeconds = finishTime
        ? Math.max(0, Math.floor((finishTime.getTime() - a.startedAt.getTime()) / 1000))
        : Number.MAX_SAFE_INTEGER;
      const prev = bestByUser.get(a.user.id);
      const isBetter =
        !prev ||
        (prev.pendingManual && !pendingManual) ||
        (prev.pendingManual === pendingManual &&
          (score > prev.score ||
            (score === prev.score && elapsedSeconds < prev.elapsedSeconds)));
      if (isBetter) {
        bestByUser.set(a.user.id, {
          username: a.user.username,
          fullName: a.user.fullName,
          className: a.user.className ?? '',
          score,
          maxPoints: g.maxPoints ?? a.version.maxPoints,
          pendingManual,
          elapsedSeconds,
          submittedAt: a.submittedAt?.toISOString() ?? null,
        });
      }
    }

    const sorted = Array.from(bestByUser.values()).sort(
      (x, y) =>
        y.score - x.score ||
        x.elapsedSeconds - y.elapsedSeconds ||
        (x.submittedAt ?? '').localeCompare(y.submittedAt ?? '') ||
        x.username.localeCompare(y.username),
    );

    let lastRank = 0;
    let lastScore: number | null = null;
    let lastElapsed: number | null = null;
    const entries = sorted.map((row, idx) => {
      if (lastScore !== row.score || lastElapsed !== row.elapsedSeconds) {
        lastRank = idx + 1;
        lastScore = row.score;
        lastElapsed = row.elapsedSeconds;
      }
      return { rank: lastRank, ...row };
    });

    return {
      contestId: c.id,
      title: c.title,
      status,
      scoreboardPublished: c.scoreboardPublished,
      entries,
    };
  }

  async remove(actorId: string, actorRoles: string[], id: string) {
    const existing = await this.db.contest.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Không tìm thấy kỳ thi.');
    await this.assertCanManageContest(actorId, actorRoles, existing);
    await this.db.$transaction(async (tx) => {
      await tx.contest.delete({ where: { id } });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_CONTEST_DELETED',
          resourceId: id,
          metadata: { code: existing.code, title: existing.title },
        },
      });
    });
    return { deleted: true };
  }
}
