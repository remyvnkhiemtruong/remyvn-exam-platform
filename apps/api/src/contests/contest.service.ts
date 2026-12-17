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
import { NotificationService } from '../notifications/notification.service.ts';
import { isStudentEligibleForClass } from '../online-classes/online-class.service.ts';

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

export type UpdateContestInput = Partial<CreateContestInput> & {
  endNow?: boolean;
};

function contestStatus(startsAt: Date, endsAt: Date, now: number): 'UPCOMING' | 'RUNNING' | 'ENDED' {
  if (now < startsAt.getTime()) return 'UPCOMING';
  if (now <= endsAt.getTime()) return 'RUNNING';
  return 'ENDED';
}

function matchesExamAccessGrants(
  grants: Array<{ userId: string | null; className: string | null; grade: number | null }>,
  actor: { id: string; grade: number | null; className: string | null },
  allowGroupGrants: boolean,
): boolean {
  return grants.some(
    (g) =>
      Boolean(g.userId && g.userId === actor.id) ||
      (allowGroupGrants &&
        (Boolean(
          g.className &&
            actor.className &&
            g.className.trim().toUpperCase() === actor.className.trim().toUpperCase(),
        ) ||
          (g.grade !== null && actor.grade !== null && g.grade === actor.grade))),
  );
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
  constructor(
    @Inject(DbService) private db: DbService,
    @Inject(NotificationService) private notifications: NotificationService,
  ) {}

  private async notifyClassContestAssigned(
    tx: Prisma.TransactionClient,
    contest: { code: string; title: string; onlineClassId: string | null },
  ) {
    if (!contest.onlineClassId) return;
    const members = await tx.onlineClassMember.findMany({
      where: { classId: contest.onlineClassId, user: { active: true } },
      select: { userId: true },
    });
    if (members.length === 0) return;
    await this.notifications.createForUsers(
      members.map((m) => m.userId),
      {
        type: 'CONTEST_ASSIGNED',
        title: `Kỳ thi mới: ${contest.title}`,
        body: `Kỳ thi ${contest.code} đã được giao cho lớp học của bạn.`,
        href: '/online-class',
      },
      tx,
    );
  }

  private async assertExamAttachable(examId: string, isAdmin: boolean) {
    const exam = await this.db.exam.findUnique({
      where: { id: examId },
      select: { id: true, kind: true, published: true, lifecycleStatus: true },
    });
    if (!exam) throw new BadRequestException('Đề thi được chọn không tồn tại.');
    if (!isAdmin) {
      if (
        exam.kind === 'OFFICIAL' ||
        exam.kind === 'INTERNAL' ||
        exam.lifecycleStatus === 'ARCHIVED' ||
        !exam.published
      ) {
        throw new ForbiddenException(
          'Giáo viên chỉ được gắn đề thi đã phát hành (không thuộc đề chính thức, nội bộ hoặc đã lưu trữ).',
        );
      }
    }
  }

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
    let actor: {
      id: string;
      active: boolean;
      examAccess: boolean;
      grade: number | null;
      className: string | null;
    } | null = null;
    let enrolledClassCount = 0;
    if (!isAdmin && !isTeacher) {
      const [u, classCount] = await Promise.all([
        this.db.user.findUnique({
          where: { id: userId },
          select: { id: true, active: true, examAccess: true, grade: true, className: true },
        }),
        this.db.onlineClassMember.count({
          where: { userId, onlineClass: { published: true } },
        }),
      ]);
      actor = u;
      enrolledClassCount = classCount;
    }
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
    const examMap = examIds.length
      ? new Map(
          (
            await this.db.exam.findMany({
              where: { id: { in: examIds } },
              select: {
                id: true,
                accessCode: true,
                accessMode: true,
                lifecycleStatus: true,
                type: { select: { status: true } },
                accessGrants: { select: { userId: true, className: true, grade: true } },
              },
            })
          ).map((e) => [e.id, e]),
        )
      : new Map<
          string,
          {
            id: string;
            accessCode: string | null;
            accessMode: string;
            lifecycleStatus: string;
            type: { status: string };
            accessGrants: Array<{ userId: string | null; className: string | null; grade: number | null }>;
          }
        >();

    const now = Date.now();
    const visible = rows.filter((c) => {
      const linkedExam = c.examId ? (examMap.get(c.examId) ?? null) : null;
      if (c.examId) {
        if (
          !linkedExam ||
          linkedExam.type.status !== 'ACTIVE' ||
          linkedExam.lifecycleStatus === 'ARCHIVED'
        ) {
          return false;
        }
      }
      if (isAdmin) return true;
      if (isTeacher) {
        if (c.onlineClass) return c.onlineClass.teachers.length > 0;
        return c.createdById === userId;
      }
      if (!actor || !actor.active) return false;
      const isMember = Boolean(c.onlineClass && c.onlineClass.members.length > 0);
      if (c.onlineClass) {
        if (!c.onlineClass.published) return false;
        if (!isStudentEligibleForClass(c.onlineClass, actor, isMember)) return false;
        const hasExamGrant = Boolean(
          linkedExam &&
            matchesExamAccessGrants(linkedExam.accessGrants, actor, actor.examAccess || isMember),
        );
        if (linkedExam?.accessMode === 'RESTRICTED' && !isMember && !hasExamGrant) {
          return false;
        }
        return true;
      }
      // Standalone contest: enforce RESTRICTED exam access grants and isPrivate consistently
      const hasExamGrant = Boolean(
        linkedExam &&
          matchesExamAccessGrants(
            linkedExam.accessGrants,
            actor,
            actor.examAccess || enrolledClassCount > 0,
          ),
      );
      if (linkedExam?.accessMode === 'RESTRICTED') {
        return hasExamGrant;
      }
      if (c.isPrivate) {
        return actor.examAccess;
      }
      return actor.examAccess;
    });
    return {
      serverTime: new Date(now).toISOString(),
      items: visible.map((c) => {
        const status = contestStatus(c.startsAt, c.endsAt, now);
        const examCode = c.examId ? (examMap.get(c.examId)?.accessCode ?? null) : null;
        return {
          id: c.id,
          code: c.code,
          title: c.title,
          description: c.description,
          examId: c.examId,
          startsAt: c.startsAt.toISOString(),
          endsAt: c.endsAt.toISOString(),
          timeLimitMinutes: c.timeLimitMinutes,
          isPrivate: c.isPrivate,
          requiresAccessCode: Boolean(c.accessCode?.trim() || examCode?.trim()),
          scoreboardVisibility: c.scoreboardVisibility,
          scoreboardPublished: c.scoreboardPublished,
          scoreboardAvailable: status === 'ENDED' && c.scoreboardPublished,
          answersPublished: c.answersPublished,
          answersAvailable: c.answersPublished,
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
    const now = Date.now();
    const isFixedWindow = endsAt.getUTCFullYear() < 2090;
    if (input.answersPublished === true && isFixedWindow && now <= endsAt.getTime()) {
      throw new BadRequestException('Chỉ được công bố đáp án sau khi kỳ thi đã kết thúc.');
    }
    if (input.examId?.trim()) {
      await this.assertExamAttachable(input.examId.trim(), isAdmin);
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
            answersPublished: input.answersPublished ?? false,
            freezeBeforeEndMinutes: input.freezeBeforeEndMinutes ?? 30,
            allowVirtualAfterEnd: input.allowVirtualAfterEnd ?? true,
            published: input.published ?? true,
          },
        });
        if (row.onlineClassId && row.published) {
          await this.notifyClassContestAssigned(tx, row);
        }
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
    input: UpdateContestInput,
  ) {
    const existing = await this.db.contest.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Không tìm thấy kỳ thi.');
    await this.assertCanManageContest(actorId, actorRoles, existing);

    const isAdmin = actorRoles.includes('ADMIN');
    const effectiveOnlineClassId =
      input.onlineClassId !== undefined ? input.onlineClassId : existing.onlineClassId;
    const definedKeys = Object.entries(input)
      .filter(([, value]) => value !== undefined)
      .map(([key]) => key);
    const isHideOnlyRequest =
      definedKeys.length === 1 && definedKeys[0] === 'published' && input.published === false;
    if (!isAdmin && !effectiveOnlineClassId && !isHideOnlyRequest) {
      if (input.onlineClassId === null && existing.onlineClassId !== null) {
        throw new ForbiddenException(
          'Chỉ quản trị viên mới được chuyển kỳ thi thành kỳ thi toàn hệ thống.',
        );
      }
      throw new ForbiddenException(
        'Kỳ thi chưa được gán lớp học trực tuyến. Giáo viên vui lòng gán kỳ thi vào lớp mình phụ trách trước khi cập nhật hoặc hiển thị.',
      );
    }
    if (input.onlineClassId !== undefined && input.onlineClassId !== existing.onlineClassId) {
      if (!isAdmin && input.onlineClassId) {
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

    const nextExamId = input.examId !== undefined ? input.examId?.trim() || null : undefined;
    if (nextExamId !== undefined && nextExamId !== existing.examId && nextExamId !== null) {
      await this.assertExamAttachable(nextExamId, isAdmin);
    }

    const now = Date.now();
    const startsAt = input.startsAt ? new Date(input.startsAt) : existing.startsAt;
    let endsAt: Date;
    if (input.endNow === true) {
      if (existing.endsAt.getTime() < now) {
        throw new BadRequestException('Kỳ thi đã kết thúc trước đó.');
      }
      const serverEndMs = now - 1;
      if (serverEndMs <= startsAt.getTime()) {
        throw new BadRequestException('Kỳ thi chưa bắt đầu nên không thể kết thúc ngay.');
      }
      endsAt = new Date(serverEndMs);
    } else {
      endsAt = input.endsAt ? new Date(input.endsAt) : existing.endsAt;
    }
    if (endsAt.getTime() <= startsAt.getTime()) {
      throw new BadRequestException('Thời điểm kết thúc kỳ thi phải sau thời điểm bắt đầu.');
    }

    if (input.scoreboardPublished === true && now <= endsAt.getTime()) {
      throw new BadRequestException(
        'Chỉ được công bố bảng xếp hạng sau khi kỳ thi đã kết thúc.',
      );
    }
    const isFixedWindow = endsAt.getUTCFullYear() < 2090;
    if (input.answersPublished === true && isFixedWindow && now <= endsAt.getTime()) {
      throw new BadRequestException('Chỉ được công bố đáp án sau khi kỳ thi đã kết thúc.');
    }

    const nextScoreboardPublished =
      endsAt.getTime() > now
        ? false
        : input.scoreboardPublished !== undefined
          ? input.scoreboardPublished
          : undefined;
    const nextAnswersPublished =
      isFixedWindow && endsAt.getTime() > now
        ? false
        : input.answersPublished !== undefined
          ? input.answersPublished
          : undefined;

    // Detaching a contest from an online class forces published=false unless admin explicitly sets published=true
    const detachedFromClass = existing.onlineClassId !== null && input.onlineClassId === null;
    const nextPublished = detachedFromClass
      ? input.published === true
        ? true
        : false
      : input.published;

    const updated = await this.db.$transaction(async (tx) => {
      const row = await tx.contest.update({
        where: { id },
        data: {
          ...(input.title !== undefined ? { title: input.title.trim() } : {}),
          ...(input.description !== undefined ? { description: input.description.trim() } : {}),
          ...(nextExamId !== undefined ? { examId: nextExamId } : {}),
          ...(input.onlineClassId !== undefined ? { onlineClassId: input.onlineClassId } : {}),
          ...(input.startsAt !== undefined ? { startsAt } : {}),
          ...(input.endsAt !== undefined || input.endNow === true ? { endsAt } : {}),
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
          ...(nextPublished !== undefined ? { published: nextPublished } : {}),
        },
      });
      const becamePublishedClassContest =
        row.onlineClassId !== null &&
        row.published === true &&
        !(existing.onlineClassId === row.onlineClassId && existing.published);
      if (becamePublishedClassContest) {
        await this.notifyClassContestAssigned(tx, row);
      }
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

    const linkedExam = c.examId
      ? await this.db.exam.findUnique({
          where: { id: c.examId },
          select: {
            id: true,
            accessCode: true,
            accessMode: true,
            lifecycleStatus: true,
            type: { select: { status: true } },
            accessGrants: { select: { userId: true, className: true, grade: true } },
          },
        })
      : null;

    const now = Date.now();
    const status = contestStatus(c.startsAt, c.endsAt, now);
    const isAdmin = actorRoles.includes('ADMIN');
    const isTeacher = actorRoles.includes('TEACHER');

    if (isAdmin) {
      // Full visibility
    } else if (isTeacher) {
      if (!c.onlineClassId || !c.onlineClass) {
        throw new ForbiddenException(
          'Kỳ thi chưa được gán lớp học trực tuyến — vui lòng gán vào lớp bạn phụ trách để xem bảng xếp hạng.',
        );
      }
      const teachesClass = c.onlineClass.teachers.length > 0;
      if (!teachesClass) {
        throw new ForbiddenException('Bạn không được phân công quản lý kỳ thi này.');
      }
    } else {
      if (!c.published) throw new NotFoundException('Không tìm thấy kỳ thi.');
      if (
        c.examId &&
        (!linkedExam ||
          linkedExam.type.status !== 'ACTIVE' ||
          linkedExam.lifecycleStatus === 'ARCHIVED')
      ) {
        throw new NotFoundException('Kỳ thi hoặc đề thi hiện không khả dụng.');
      }
      const actor = await this.db.user.findUnique({
        where: { id: actorId },
        select: { id: true, active: true, examAccess: true, grade: true, className: true },
      });
      if (!actor || !actor.active) {
        throw new ForbiddenException('Tài khoản không hợp lệ hoặc đã bị khóa.');
      }
      const isMember = Boolean(
        c.onlineClass && c.onlineClass.members.some((m) => m.userId === actorId),
      );

      if (c.onlineClass) {
        if (!c.onlineClass.published) {
          throw new ForbiddenException('Lớp học trực tuyến của kỳ thi này hiện đang ẩn.');
        }
        if (!isStudentEligibleForClass(c.onlineClass, actor, isMember)) {
          throw new ForbiddenException('Bạn không thuộc danh sách được phép xem kỳ thi này.');
        }
        const hasExamGrant = Boolean(
          linkedExam &&
            matchesExamAccessGrants(linkedExam.accessGrants, actor, actor.examAccess || isMember),
        );
        if (linkedExam?.accessMode === 'RESTRICTED' && !isMember && !hasExamGrant) {
          throw new ForbiddenException('Đề thi của kỳ thi này chỉ mở cho học sinh được phân quyền.');
        }
      } else {
        const enrolledClassCount = actor.examAccess
          ? 0
          : await this.db.onlineClassMember.count({
              where: { userId: actorId, onlineClass: { published: true } },
            });
        const hasExamGrant = Boolean(
          linkedExam &&
            matchesExamAccessGrants(
              linkedExam.accessGrants,
              actor,
              actor.examAccess || enrolledClassCount > 0,
            ),
        );
        const hasDirectUserGrant = Boolean(
          linkedExam?.accessGrants.some((g) => g.userId === actor.id),
        );
        if (linkedExam?.accessMode === 'RESTRICTED') {
          if (!hasExamGrant) {
            throw new ForbiddenException('Đề thi của kỳ thi này chỉ mở cho học sinh được phân quyền.');
          }
        } else if (!actor.examAccess) {
          throw new ForbiddenException('Tài khoản chưa được cấp quyền xem kỳ thi này.');
        }
        // Private access-code-gated standalone contest scoreboard: require participation or explicit per-user grant
        const hasAccessCode = Boolean(c.accessCode?.trim() || linkedExam?.accessCode?.trim());
        if (c.isPrivate && hasAccessCode && !hasDirectUserGrant) {
          const participated = await this.db.examAttempt.findFirst({
            where: {
              userId: actorId,
              isPreview: false,
              OR: [
                {
                  contestId: c.id,
                  ...(c.examId ? { version: { examId: c.examId } } : {}),
                  startedAt: { lte: c.endsAt },
                },
                ...(c.examId
                  ? [
                      {
                        contestId: null,
                        version: { examId: c.examId },
                        startedAt: { gte: c.startsAt, lte: c.endsAt },
                      },
                    ]
                  : []),
              ],
            },
            select: { id: true },
          });
          if (!participated) {
            throw new ForbiddenException(
              'Bảng xếp hạng kỳ thi riêng tư chỉ hiển thị cho thí sinh đã tham dự.',
            );
          }
        }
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
        version: { examId: c.examId },
        user: userFilter,
        OR: [
          {
            contestId: c.id,
            startedAt: { lte: c.endsAt },
          },
          {
            contestId: null,
            startedAt: { gte: c.startsAt, lte: c.endsAt },
          },
        ],
      },
      orderBy: [{ submittedAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        startedAt: true,
        submittedAt: true,
        deadline: true,
        grade: true,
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
      const hasStudentAttempt = await tx.examAttempt.findFirst({
        where: { contestId: id, isPreview: false },
        select: { id: true },
      });
      if (hasStudentAttempt) {
        throw new ConflictException(
          'Không thể xóa kỳ thi đã có học sinh làm bài. Hãy ẩn hoặc kết thúc kỳ thi.',
        );
      }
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
