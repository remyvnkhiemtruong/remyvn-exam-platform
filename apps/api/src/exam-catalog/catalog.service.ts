import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DbService } from '../common/db.service.ts';
import {
  ALWAYS_OPEN_CONTEST_CUTOFF,
  isAlwaysOpenContestEnd,
} from '../common/review-policy.ts';
import { registry } from '../../../../packages/exam-config/src/index.ts';
import type {
  ExamDetail,
  ExamSummary,
  ExamType,
  Paper,
  Subject,
} from '../../../../packages/types/src/index.ts';

const listSelect = {
  id: true,
  typeCode: true,
  title: true,
  subjectSlug: true,
  year: true,
  kind: true,
  difficulty: true,
  updatedAt: true,
  accessCode: true,
  subject: { select: { name: true } },
  versions: {
    orderBy: { version: 'desc' as const },
    take: 1,
    select: {
      id: true,
      minutes: true,
      maxPoints: true,
    },
  },
} satisfies Prisma.ExamSelect;

const visibleSelect = {
  id: true,
  typeCode: true,
  title: true,
  subjectSlug: true,
  year: true,
  kind: true,
  difficulty: true,
  updatedAt: true,
  reviewPolicy: true,
  releaseAt: true,
  accessMode: true,
  accessCode: true,
  subject: { select: { name: true } },
  versions: {
    orderBy: { version: 'desc' as const },
    take: 1,
    select: {
      id: true,
      minutes: true,
      maxPoints: true,
      source: true,
      description: true,
      structureVersion: true,
      uiVersion: true,
      paper: true,
    },
  },
} satisfies Prisma.ExamSelect;

type CatalogExam = Prisma.ExamGetPayload<{ select: typeof visibleSelect }>;

export function summarize(exam: CatalogExam): ExamDetail {
  const v = exam.versions[0];
  if (!v) throw new NotFoundException('Đề chưa có phiên bản phát hành.');
  const paper = v.paper as unknown as Paper;
  return {
    id: exam.id,
    typeCode: exam.typeCode,
    title: exam.title,
    subjectSlug: exam.subjectSlug,
    subjectName: exam.subject.name,
    year: exam.year,
    kind: exam.kind,
    difficulty: exam.difficulty,
    minutes: v.minutes,
    questionCount: paper.questions.length + (paper.sectioned?.branches[0]?.questions.length ?? 0),
    maxPoints: v.maxPoints,
    updatedAt: exam.updatedAt.toISOString(),
    versionId: v.id,
    source: v.source,
    description: v.description,
    structureVersion: v.structureVersion,
    uiVersion: v.uiVersion,
    sections: paper.sections,
    modes:
      exam.releaseAt !== null && exam.releaseAt.getTime() <= Date.now()
        ? ['SIMULATION', 'PRACTICE']
        : ['SIMULATION'],
    reviewPolicy: exam.reviewPolicy,
    releaseAt: exam.releaseAt?.toISOString() ?? null,
    requiresAccessCode: Boolean(exam.accessCode?.trim()),
  };
}

@Injectable()
export class CatalogService {
  constructor(@Inject(DbService) private db: DbService) {}

  async types() {
    return (
      await this.db.examType.findMany({
        where: { status: { not: 'DISABLED' } },
        orderBy: { code: 'asc' },
      })
    )
      .map((x) => x.manifest as unknown as ExamType)
      .sort((a, b) => {
        const active = Number(b.status === 'ACTIVE') - Number(a.status === 'ACTIVE');
        if (active) return active;
        const rank = (code: string) => {
          const index = registry.findIndex((item) => item.code === code);
          return index < 0 ? registry.length : index;
        };
        return rank(a.code) - rank(b.code);
      });
  }

  async type(code: string) {
    const type = await this.db.examType.findFirst({
      where: { OR: [{ code: code.toUpperCase() }, { slug: code.toLowerCase() }] },
    });
    if (!type || type.status === 'DISABLED') throw new NotFoundException('Không tìm thấy kỳ thi.');
    return type.manifest as unknown as ExamType;
  }

  async subjects(code: string) {
    const type = await this.type(code);
    const counts = await this.db.exam.groupBy({
      by: ['subjectSlug'],
      where: {
        typeCode: type.code,
        published: true,
        lifecycleStatus: { not: 'ARCHIVED' },
        accessMode: 'OPEN_TO_ALLOWED',
      },
      _count: { _all: true },
    });
    const countMap = new Map(counts.map((c) => [c.subjectSlug, c._count._all]));
    return type.subjects.map(
      (s) =>
        ({
          ...s,
          examCount: countMap.get(s.slug) ?? 0,
        }) as Subject,
    );
  }

  async list(
    query: {
      type?: string;
      q?: string;
      subject?: string;
      year?: number;
      kind?: string;
      difficulty?: string;
      page: number;
      pageSize: number;
      sort?: string;
    },
    isAdmin = false,
    actorId?: string,
    isTeacher = false,
  ) {
    const isStaff = isAdmin || isTeacher;
    const now = new Date();
    let hiddenExamIds: string[] = [];
    if (!isStaff) {
      const [upcoming, running] = await Promise.all([
        this.db.contest.findMany({
          where: {
            published: true,
            startsAt: { gt: now },
            endsAt: { lt: ALWAYS_OPEN_CONTEST_CUTOFF },
            answersPublished: false,
            examId: { not: null },
          },
          select: { examId: true },
        }),
        this.db.contest.findMany({
          where: {
            published: true,
            startsAt: { lte: now },
            endsAt: { gte: now, lt: ALWAYS_OPEN_CONTEST_CUTOFF },
            examId: { not: null },
          },
          select: { examId: true },
        }),
      ]);
      const runningSet = new Set(running.map((c) => c.examId!).filter(Boolean));
      hiddenExamIds = upcoming
        .map((c) => c.examId!)
        .filter((id) => id && !runningSet.has(id));
    }

    let actor: {
      id: string;
      active: boolean;
      examAccess: boolean;
      grade: number | null;
      className: string | null;
    } | null = null;
    let enrolledClassCount = 0;
    let classExamIds: string[] = [];
    if (!isStaff && actorId) {
      const [u, classCount] = await Promise.all([
        this.db.user.findUnique({
          where: { id: actorId },
          select: { id: true, active: true, examAccess: true, grade: true, className: true },
        }),
        this.db.onlineClassMember.count({
          where: { userId: actorId, onlineClass: { published: true } },
        }),
      ]);
      actor = u;
      enrolledClassCount = classCount;
      if (actor?.active && !actor.examAccess && enrolledClassCount > 0) {
        const classContests = await this.db.contest.findMany({
          where: {
            published: true,
            examId: { not: null },
            onlineClass: {
              published: true,
              members: { some: { userId: actor.id } },
            },
          },
          select: { examId: true },
        });
        classExamIds = Array.from(
          new Set(classContests.map((c) => c.examId).filter((eid): eid is string => Boolean(eid))),
        );
      }
    }

    if (!isStaff && (!actor || !actor.active)) {
      return {
        items: [],
        total: 0,
        page: query.page,
        pageSize: query.pageSize,
      };
    }

    const allowGroupGrants = Boolean(actor && (actor.examAccess || enrolledClassCount > 0));
    const grantOr: Prisma.ExamAccessGrantWhereInput[] = actor
      ? [
          { userId: actor.id },
          ...(allowGroupGrants && actor.grade !== null ? [{ grade: actor.grade }] : []),
          ...(allowGroupGrants && actor.className?.trim()
            ? [
                {
                  className: {
                    equals: actor.className.trim(),
                    mode: 'insensitive' as const,
                  },
                },
              ]
            : []),
        ]
      : [];

    const accessFilter: Prisma.ExamWhereInput = isStaff
      ? {}
      : {
          OR: [
            ...(actor!.examAccess ? [{ accessMode: 'OPEN_TO_ALLOWED' }] : []),
            ...(classExamIds.length > 0 ? [{ id: { in: classExamIds } }] : []),
            {
              accessMode: 'RESTRICTED',
              accessGrants: {
                some: {
                  OR: grantOr,
                },
              },
            },
          ],
        };

    const difficultyFilter =
      query.difficulty === 'STANDARD' || query.difficulty === 'MEDIUM'
        ? { difficulty: { in: ['STANDARD', 'MEDIUM'] } }
        : query.difficulty
          ? { difficulty: query.difficulty }
          : {};

    const whereAnd: Prisma.ExamWhereInput[] = [];
    if (isTeacher) {
      whereAnd.push({ kind: { notIn: ['OFFICIAL', 'INTERNAL'] } });
    }
    if (query.kind) {
      whereAnd.push({ kind: query.kind });
    }

    const where: Prisma.ExamWhereInput = {
      published: true,
      ...(!isAdmin ? { lifecycleStatus: { not: 'ARCHIVED' } } : {}),
      type: { status: 'ACTIVE' },
      typeCode: query.type ?? 'VSAT',
      ...(hiddenExamIds.length > 0 ? { id: { notIn: hiddenExamIds } } : {}),
      ...accessFilter,
      ...(query.q ? { title: { contains: query.q, mode: 'insensitive' as const } } : {}),
      ...(query.subject ? { subjectSlug: query.subject } : {}),
      ...(query.year ? { year: query.year } : {}),
      ...(whereAnd.length > 0 ? { AND: whereAnd } : {}),
      ...difficultyFilter,
    };

    const [items, total] = await this.db.$transaction([
      this.db.exam.findMany({
        where,
        select: listSelect,
        orderBy: { updatedAt: query.sort === 'oldest' ? 'asc' : 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.db.exam.count({ where }),
    ]);

    const versionIds = items
      .map((e) => e.versions[0]?.id)
      .filter((vid): vid is string => Boolean(vid));

    const questionCountRows =
      versionIds.length > 0
        ? await this.db.$queryRaw<Array<{ id: string; questionCount: number }>>`
            SELECT
              "id",
              (
                CASE
                  WHEN jsonb_typeof("paper"->'questions') = 'array'
                  THEN jsonb_array_length("paper"->'questions')
                  ELSE 0
                END
                +
                CASE
                  WHEN jsonb_typeof("paper"->'sectioned'->'branches'->0->'questions') = 'array'
                  THEN jsonb_array_length("paper"->'sectioned'->'branches'->0->'questions')
                  ELSE 0
                END
              )::int AS "questionCount"
            FROM "ExamVersion"
            WHERE "id" IN (${Prisma.join(versionIds)})
          `
        : [];
    const questionCountMap = new Map(
      questionCountRows.map((row) => [row.id, Number(row.questionCount)]),
    );

    return {
      items: items.map((e) => {
        const v = e.versions[0];
        if (!v) throw new NotFoundException('Đề chưa có phiên bản phát hành.');
        return {
          id: e.id,
          typeCode: e.typeCode,
          title: e.title,
          subjectSlug: e.subjectSlug,
          subjectName: e.subject.name,
          year: e.year,
          kind: e.kind,
          difficulty: e.difficulty,
          minutes: v.minutes,
          questionCount: questionCountMap.get(v.id) ?? 0,
          maxPoints: v.maxPoints,
          updatedAt: e.updatedAt.toISOString(),
          versionId: v.id,
          requiresAccessCode: Boolean(e.accessCode?.trim()),
        } as ExamSummary;
      }),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async detail(
    id: string,
    isAdmin = false,
    actorId?: string,
    requestedContestId?: string,
    isTeacher = false,
  ) {
    const isStaff = isAdmin || isTeacher;
    const exam = await this.db.exam.findFirst({
      where: { id, type: { status: 'ACTIVE' } },
      select: {
        ...visibleSelect,
        published: true,
        lifecycleStatus: true,
        accessGrants: { select: { userId: true, className: true, grade: true } },
      },
    });
    if (!exam) throw new NotFoundException('Đề thi không tồn tại hoặc chưa phát hành.');
    if (!isAdmin && exam.lifecycleStatus === 'ARCHIVED') {
      throw new NotFoundException('Đề thi đã được lưu trữ và không còn khả dụng.');
    }
    if (isTeacher) {
      if (exam.kind === 'OFFICIAL' || exam.kind === 'INTERNAL') {
        throw new ForbiddenException(
          'Giáo viên không có quyền truy cập đề thi chính thức hoặc nội bộ.',
        );
      }
      if (!exam.published) {
        throw new ForbiddenException('Giáo viên không có quyền truy cập đề thi chưa phát hành.');
      }
    }
    const now = new Date();
    const contestInclude = {
      onlineClass: {
        include: {
          members: actorId
            ? { where: { userId: actorId }, select: { id: true } }
            : { where: { userId: '__none__' }, select: { id: true } },
        },
      },
    };
    const [allContests, actorLookup] = await Promise.all([
      this.db.contest.findMany({
        where: { examId: id, published: true },
        include: contestInclude,
      }),
      !isStaff && actorId
        ? Promise.all([
            this.db.user.findUnique({
              where: { id: actorId },
              select: { id: true, active: true, examAccess: true, grade: true, className: true },
            }),
            this.db.onlineClassMember.count({
              where: { userId: actorId, onlineClass: { published: true } },
            }),
          ])
        : Promise.resolve([null, 0] as const),
    ]);
    const [actor, enrolledClassCount] = actorLookup;
    const nowMs = now.getTime();
    const hasAnyBlockingFixedUnpublished = allContests.some(
      (c) => !isAlwaysOpenContestEnd(c.endsAt) && c.endsAt.getTime() >= nowMs && !c.answersPublished,
    );
    const runningContests = allContests
      .filter((c) => c.startsAt.getTime() <= nowMs && c.endsAt.getTime() >= nowMs)
      .sort((a, b) => {
        const fixedDiff =
          Number(isAlwaysOpenContestEnd(a.endsAt)) - Number(isAlwaysOpenContestEnd(b.endsAt));
        if (fixedDiff !== 0) return fixedDiff;
        return b.startsAt.getTime() - a.startsAt.getTime();
      });
    const upcomingContests = allContests
      .filter((c) => c.startsAt.getTime() > nowMs)
      .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
    const endedContests = allContests
      .filter((c) => c.endsAt.getTime() < nowMs)
      .sort((a, b) => b.endsAt.getTime() - a.endsAt.getTime());
    const virtualContests = endedContests.filter((c) => c.allowVirtualAfterEnd);

    const allowGroupGrants = Boolean(actor && (actor.examAccess || enrolledClassCount > 0));
    const hasDirectExamGrant = Boolean(
      actor &&
        actor.active &&
        exam.accessGrants.some(
          (g) =>
            (g.userId && g.userId === actor.id) ||
            (allowGroupGrants &&
              ((g.className &&
                actor.className &&
                g.className.trim().toUpperCase() === actor.className.trim().toUpperCase()) ||
                (g.grade !== null && actor.grade !== null && g.grade === actor.grade))),
        ),
    );

    const canAccessContest = (c: (typeof allContests)[number]): boolean => {
      if (isStaff) return true;
      if (!actor || !actor.active) return false;
      if (c.onlineClass) {
        if (!c.onlineClass.published) return false;
        if (c.onlineClass.members.length > 0) return true;
        if (exam.accessMode === 'RESTRICTED' && !hasDirectExamGrant) return false;
        if (!actor.examAccess) return false;
        if (c.onlineClass.accessMode !== 'RESTRICTED') return true;
        const gradeOk = actor.grade !== null && c.onlineClass.allowedGrades.includes(actor.grade);
        const classOk =
          Boolean(actor.className?.trim()) &&
          c.onlineClass.allowedClasses.some(
            (cl) => cl.trim().toUpperCase() === actor!.className!.trim().toUpperCase(),
          );
        return gradeOk || classOk;
      }
      return exam.accessMode === 'RESTRICTED' ? hasDirectExamGrant : actor.examAccess;
    };

    const pickContest = (list: typeof allContests) => {
      if (list.length === 0) return null;
      if (isStaff) return list[0]!;
      const pickFrom = (subset: typeof allContests) => {
        if (subset.length === 0) return null;
        const memberMatch = subset.find(
          (c) => c.onlineClass?.published && c.onlineClass.members.length > 0,
        );
        if (memberMatch) return memberMatch;
        return subset.find(canAccessContest) ?? null;
      };
      const fixed = list.filter((c) => !isAlwaysOpenContestEnd(c.endsAt));
      const fixedPick = pickFrom(fixed);
      if (fixedPick) return fixedPick;
      return pickFrom(list.filter((c) => isAlwaysOpenContestEnd(c.endsAt)));
    };

    let runningContest: (typeof allContests)[number] | null = null;
    let upcomingContest: (typeof allContests)[number] | null = null;
    let virtualContest: (typeof allContests)[number] | null = null;
    let endedContest: (typeof allContests)[number] | null = null;
    let activeContest: (typeof allContests)[number] | null = null;
    let hasOtherBlockingContest = false;

    if (requestedContestId) {
      const requested = allContests.find((c) => c.id === requestedContestId);
      if (!requested) {
        throw new NotFoundException('Không tìm thấy kỳ thi tương ứng với đề này.');
      }
      if (!isStaff && !canAccessContest(requested)) {
        throw new ForbiddenException('Bạn không có quyền truy cập kỳ thi này.');
      }
      if (!isStaff && isAlwaysOpenContestEnd(requested.endsAt)) {
        const blockingFixedContest = allContests.find(
          (c) =>
            c.id !== requested.id &&
            !isAlwaysOpenContestEnd(c.endsAt) &&
            canAccessContest(c) &&
            ((c.startsAt.getTime() <= nowMs && c.endsAt.getTime() >= nowMs) ||
              (c.startsAt.getTime() > nowMs && !c.answersPublished)),
        );
        if (blockingFixedContest) {
          throw new ForbiddenException(
            'Đề thi này đang thuộc kỳ thi đang mở hoặc sắp diễn ra. Vui lòng tham gia đúng kỳ thi chính thức.',
          );
        }
      }
      activeContest = requested;
      if (requested.startsAt.getTime() <= nowMs && requested.endsAt.getTime() >= nowMs) {
        runningContest = requested;
      } else if (requested.startsAt.getTime() > nowMs) {
        upcomingContest = requested;
      } else if (requested.allowVirtualAfterEnd) {
        virtualContest = requested;
      } else {
        endedContest = requested;
      }
      hasOtherBlockingContest =
        !isStaff &&
        allContests.some(
          (c) =>
            c.id !== requested.id &&
            canAccessContest(c) &&
            ((c.startsAt.getTime() <= nowMs && c.endsAt.getTime() >= nowMs) ||
              (c.startsAt.getTime() > nowMs && !c.answersPublished)),
        );
    } else {
      const runningFixed = runningContests.filter((c) => !isAlwaysOpenContestEnd(c.endsAt));
      const runningAlwaysOpen = runningContests.filter((c) => isAlwaysOpenContestEnd(c.endsAt));
      const upcomingFixedUnpublished = upcomingContests.filter(
        (c) => !isAlwaysOpenContestEnd(c.endsAt) && !c.answersPublished,
      );
      runningContest = pickContest(runningFixed);
      if (!runningContest) {
        const blockingUpcoming = !isStaff ? pickContest(upcomingFixedUnpublished) : null;
        if (blockingUpcoming) {
          upcomingContest = blockingUpcoming;
        } else {
          runningContest = pickContest(runningAlwaysOpen);
          upcomingContest = runningContest ? null : pickContest(upcomingContests);
        }
      }
      virtualContest = runningContest || upcomingContest ? null : pickContest(virtualContests);
      endedContest =
        runningContest || upcomingContest || virtualContest ? null : pickContest(endedContests);
      activeContest = runningContest ?? upcomingContest ?? virtualContest ?? endedContest;
    }

    if (!isStaff) {
      if (!actor || !actor.active) {
        throw new ForbiddenException('Vui lòng đăng nhập để truy cập đề thi này.');
      }
      const hasAnyContest = allContests.length > 0;
      if (!exam.published && !activeContest) {
        if (hasAnyContest) {
          throw new ForbiddenException(
            'Bạn không có quyền truy cập đề thi hoặc kỳ thi thuộc lớp học này.',
          );
        }
        throw new NotFoundException('Đề thi đang nằm trong kho nội bộ và chưa đến giờ mở kỳ thi.');
      }
      const isEnrolledClassMember = Boolean(
        activeContest?.onlineClass?.published && activeContest.onlineClass.members.length > 0,
      );
      if (exam.accessMode === 'RESTRICTED' && !isEnrolledClassMember && !hasDirectExamGrant) {
        throw new ForbiddenException(
          'Đề thi này chỉ mở cho danh sách khối, lớp hoặc học sinh được phân quyền.',
        );
      }
      if (
        exam.accessMode !== 'RESTRICTED' &&
        !actor.examAccess &&
        !isEnrolledClassMember &&
        !hasDirectExamGrant
      ) {
        throw new ForbiddenException(
          'Tài khoản của bạn chưa được cấp quyền truy cập đề thi. Vui lòng liên hệ giáo viên hoặc quản trị viên để mở quyền.',
        );
      }
      const hasEligibleFixedActiveOrUpcoming = Boolean(
        (runningContest && !isAlwaysOpenContestEnd(runningContest.endsAt)) ||
          (upcomingContest && !isAlwaysOpenContestEnd(upcomingContest.endsAt)),
      );
      if (!hasEligibleFixedActiveOrUpcoming && hasAnyBlockingFixedUnpublished) {
        throw new ForbiddenException(
          'Đề thi này đang được giữ cho kỳ thi chính thức đang mở hoặc sắp diễn ra.',
        );
      }
    }

    const myAttemptRows = actorId
      ? await this.db.examAttempt.findMany({
          where: { userId: actorId, version: { examId: id } },
          orderBy: { startedAt: 'desc' },
          take: 20,
          select: {
            id: true,
            mode: true,
            status: true,
            startedAt: true,
            submittedAt: true,
            pendingManual: true,
            grade: true,
            version: { select: { maxPoints: true } },
          },
        })
      : [];

    const myAttempts = myAttemptRows.map((a) => {
      const g = a.grade as {
        autoPoints?: number;
        totalPoints?: number | null;
        maxPoints?: number;
        pendingManual?: boolean;
      } | null;
      const score =
        g && g.totalPoints !== undefined && g.totalPoints !== null
          ? g.totalPoints
          : g && typeof g.autoPoints === 'number'
            ? g.autoPoints
            : null;
      return {
        id: a.id,
        mode: a.mode as 'PRACTICE' | 'SIMULATION',
        status: a.status as 'IN_PROGRESS' | 'SUBMITTED' | 'EXPIRED',
        startedAt: a.startedAt.toISOString(),
        submittedAt: a.submittedAt?.toISOString() ?? null,
        score,
        maxPoints: g?.maxPoints ?? a.version.maxPoints,
        pendingManual: Boolean(a.pendingManual || g?.pendingManual),
      };
    });

    const base = summarize(exam);
    const requiresAccessCode = isStaff
      ? false
      : Boolean(exam.accessCode?.trim() || activeContest?.accessCode?.trim());
    const modes: Array<'SIMULATION' | 'PRACTICE'> = isStaff
      ? ['SIMULATION', 'PRACTICE']
      : runningContest || upcomingContest || hasOtherBlockingContest
        ? ['SIMULATION']
        : virtualContest
          ? ['SIMULATION', 'PRACTICE']
          : base.modes;

    const contestStatus: 'UPCOMING' | 'RUNNING' | 'ENDED' | null = activeContest
      ? now.getTime() < activeContest.startsAt.getTime()
        ? 'UPCOMING'
        : now.getTime() <= activeContest.endsAt.getTime()
          ? 'RUNNING'
          : 'ENDED'
      : null;

    return {
      ...base,
      minutes: activeContest?.timeLimitMinutes ?? base.minutes,
      requiresAccessCode,
      modes,
      serverTime: now.toISOString(),
      contest:
        activeContest && contestStatus
          ? {
              id: activeContest.id,
              code: activeContest.code,
              title: activeContest.title,
              startsAt: activeContest.startsAt.toISOString(),
              endsAt: activeContest.endsAt.toISOString(),
              status: contestStatus,
              allowVirtualAfterEnd: activeContest.allowVirtualAfterEnd,
              answersPublished: activeContest.answersPublished,
              scoreboardPublished: activeContest.scoreboardPublished,
            }
          : null,
      myAttempts,
    };
  }
}
