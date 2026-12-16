import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DbService } from '../common/db.service.ts';
import { registry } from '../../../../packages/exam-config/src/index.ts';
import type {
  ExamDetail,
  ExamSummary,
  ExamType,
  Paper,
  Subject,
} from '../../../../packages/types/src/index.ts';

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
    return Promise.all(
      type.subjects.map(
        async (s) =>
          ({
            ...s,
            examCount: await this.db.exam.count({
              where: {
                typeCode: type.code,
                subjectSlug: s.slug,
                published: true,
                accessMode: 'OPEN_TO_ALLOWED',
              },
            }),
          }) as Subject,
      ),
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
    isStaff = false,
    actorId?: string,
  ) {
    const now = new Date();
    let hiddenExamIds: string[] = [];
    if (!isStaff) {
      const [upcoming, running] = await Promise.all([
        this.db.contest.findMany({
          where: { published: true, startsAt: { gt: now }, examId: { not: null } },
          select: { examId: true },
        }),
        this.db.contest.findMany({
          where: {
            published: true,
            startsAt: { lte: now },
            endsAt: { gte: now },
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

    let actor: { id: string; grade: number | null; className: string | null } | null = null;
    if (!isStaff && actorId) {
      actor = await this.db.user.findUnique({
        where: { id: actorId },
        select: { id: true, grade: true, className: true },
      });
    }

    const accessFilter: Prisma.ExamWhereInput = isStaff
      ? {}
      : actor
        ? {
            OR: [
              { accessMode: 'OPEN_TO_ALLOWED' },
              {
                accessMode: 'RESTRICTED',
                accessGrants: {
                  some: {
                    OR: [
                      { userId: actor.id },
                      ...(actor.grade !== null ? [{ grade: actor.grade }] : []),
                      ...(actor.className?.trim()
                        ? [
                            {
                              className: {
                                equals: actor.className.trim(),
                                mode: 'insensitive' as const,
                              },
                            },
                          ]
                        : []),
                    ],
                  },
                },
              },
            ],
          }
        : { accessMode: 'OPEN_TO_ALLOWED' };

    const difficultyFilter =
      query.difficulty === 'STANDARD' || query.difficulty === 'MEDIUM'
        ? { difficulty: { in: ['STANDARD', 'MEDIUM'] } }
        : query.difficulty
          ? { difficulty: query.difficulty }
          : {};

    const where: Prisma.ExamWhereInput = {
      published: true,
      type: { status: 'ACTIVE' },
      typeCode: query.type ?? 'VSAT',
      ...(hiddenExamIds.length > 0 ? { id: { notIn: hiddenExamIds } } : {}),
      ...accessFilter,
      ...(query.q ? { title: { contains: query.q, mode: 'insensitive' as const } } : {}),
      ...(query.subject ? { subjectSlug: query.subject } : {}),
      ...(query.year ? { year: query.year } : {}),
      ...(query.kind ? { kind: query.kind } : {}),
      ...difficultyFilter,
    };

    const [items, total] = await this.db.$transaction([
      this.db.exam.findMany({
        where,
        select: visibleSelect,
        orderBy: { updatedAt: query.sort === 'oldest' ? 'asc' : 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.db.exam.count({ where }),
    ]);

    return {
      items: items.map((e) => {
        const d = summarize(e);
        const {
          source: _s,
          description: _d,
          structureVersion: _v,
          uiVersion: _u,
          sections: _sections,
          modes: _m,
          reviewPolicy: _r,
          releaseAt: _t,
          ...summary
        } = d;
        return summary as ExamSummary;
      }),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async detail(id: string, isStaff = false, actorId?: string) {
    const exam = await this.db.exam.findFirst({
      where: { id, type: { status: 'ACTIVE' } },
      select: {
        ...visibleSelect,
        published: true,
        accessGrants: { select: { userId: true, className: true, grade: true } },
      },
    });
    if (!exam) throw new NotFoundException('Đề thi không tồn tại hoặc chưa phát hành.');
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
    const [runningContests, upcomingContests, virtualContests, endedContests] = await Promise.all([
      this.db.contest.findMany({
        where: {
          examId: id,
          published: true,
          startsAt: { lte: now },
          endsAt: { gte: now },
        },
        orderBy: { startsAt: 'desc' },
        include: contestInclude,
      }),
      this.db.contest.findMany({
        where: {
          examId: id,
          published: true,
          startsAt: { gt: now },
        },
        orderBy: { startsAt: 'asc' },
        include: contestInclude,
      }),
      this.db.contest.findMany({
        where: {
          examId: id,
          published: true,
          endsAt: { lt: now },
          allowVirtualAfterEnd: true,
        },
        orderBy: { endsAt: 'desc' },
        include: contestInclude,
      }),
      this.db.contest.findMany({
        where: {
          examId: id,
          published: true,
          endsAt: { lt: now },
        },
        orderBy: { endsAt: 'desc' },
        include: contestInclude,
      }),
    ]);

    let actor: {
      id: string;
      active: boolean;
      examAccess: boolean;
      grade: number | null;
      className: string | null;
    } | null = null;
    if (!isStaff && actorId) {
      actor = await this.db.user.findUnique({
        where: { id: actorId },
        select: { id: true, active: true, examAccess: true, grade: true, className: true },
      });
    }

    const canAccessContest = (c: (typeof runningContests)[number]): boolean => {
      if (isStaff) return true;
      if (!actor || !actor.active) return false;
      if (c.onlineClass) {
        if (!c.onlineClass.published) return false;
        if (c.onlineClass.members.length > 0) return true;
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
      return actor.examAccess;
    };

    const pickContest = (list: typeof runningContests) => {
      if (list.length === 0) return null;
      if (isStaff) return list[0]!;
      const memberMatch = list.find(
        (c) => c.onlineClass?.published && c.onlineClass.members.length > 0,
      );
      if (memberMatch) return memberMatch;
      const eligible = list.find(canAccessContest);
      return eligible ?? null;
    };

    const runningContest = pickContest(runningContests);
    const upcomingContest = runningContest ? null : pickContest(upcomingContests);
    const virtualContest = runningContest || upcomingContest ? null : pickContest(virtualContests);
    const endedContest =
      runningContest || upcomingContest || virtualContest ? null : pickContest(endedContests);
    const activeContest = runningContest ?? upcomingContest ?? virtualContest ?? endedContest;

    if (!isStaff) {
      const hasAnyContest =
        runningContests.length > 0 ||
        upcomingContests.length > 0 ||
        virtualContests.length > 0 ||
        endedContests.length > 0;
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
      if (exam.accessMode === 'RESTRICTED' && !isEnrolledClassMember) {
        if (!actor || !actor.active) {
          throw new ForbiddenException('Vui lòng đăng nhập để truy cập đề thi này.');
        }
        const permitted = exam.accessGrants.some(
          (g) =>
            (g.userId && g.userId === actor!.id) ||
            (g.className &&
              actor!.className &&
              g.className.trim().toUpperCase() === actor!.className.trim().toUpperCase()) ||
            (g.grade !== null && actor!.grade !== null && g.grade === actor!.grade),
        );
        if (!permitted) {
          throw new ForbiddenException(
            'Đề thi này chỉ mở cho danh sách khối, lớp hoặc học sinh được phân quyền.',
          );
        }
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
        pendingManual: Boolean(g?.pendingManual),
      };
    });

    const base = summarize(exam);
    const requiresAccessCode = isStaff
      ? false
      : Boolean(exam.accessCode?.trim() || activeContest?.accessCode?.trim());
    const modes: Array<'SIMULATION' | 'PRACTICE'> = isStaff
      ? ['SIMULATION', 'PRACTICE']
      : runningContest || upcomingContest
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
