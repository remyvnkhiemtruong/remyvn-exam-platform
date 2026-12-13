import { Inject, Injectable, NotFoundException } from '@nestjs/common';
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
              where: { typeCode: type.code, subjectSlug: s.slug, published: true },
            }),
          }) as Subject,
      ),
    );
  }
  async list(query: {
    type?: string;
    q?: string;
    subject?: string;
    year?: number;
    kind?: string;
    difficulty?: string;
    page: number;
    pageSize: number;
    sort?: string;
  }) {
    const where: Prisma.ExamWhereInput = {
      published: true,
      type: { status: 'ACTIVE' },
      typeCode: query.type ?? 'VSAT',
      ...(query.q ? { title: { contains: query.q, mode: 'insensitive' as const } } : {}),
      ...(query.subject ? { subjectSlug: query.subject } : {}),
      ...(query.year ? { year: query.year } : {}),
      ...(query.kind ? { kind: query.kind } : {}),
      ...(query.difficulty ? { difficulty: query.difficulty } : {}),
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
  async detail(id: string, isStaff = false) {
    const exam = await this.db.exam.findFirst({
      where: { id, type: { status: 'ACTIVE' } },
      select: { ...visibleSelect, published: true },
    });
    if (!exam) throw new NotFoundException('Đề thi không tồn tại hoặc chưa phát hành.');
    const now = new Date();
    const [runningContest, upcomingContest, virtualContest] = await Promise.all([
      this.db.contest.findFirst({
        where: {
          examId: id,
          published: true,
          startsAt: { lte: now },
          endsAt: { gte: now },
        },
        orderBy: { startsAt: 'desc' },
        select: { id: true, accessCode: true, timeLimitMinutes: true },
      }),
      this.db.contest.findFirst({
        where: {
          examId: id,
          published: true,
          startsAt: { gt: now },
        },
        orderBy: { startsAt: 'asc' },
        select: { id: true },
      }),
      this.db.contest.findFirst({
        where: {
          examId: id,
          published: true,
          endsAt: { lt: now },
          allowVirtualAfterEnd: true,
        },
        orderBy: { endsAt: 'desc' },
        select: { id: true, timeLimitMinutes: true },
      }),
    ]);
    if (!isStaff && upcomingContest && !runningContest) {
      throw new NotFoundException('Đề thi gắn với kỳ thi chưa đến giờ mở.');
    }
    if (!isStaff && !exam.published && !runningContest && !virtualContest) {
      throw new NotFoundException('Đề thi đang nằm trong kho nội bộ và chưa đến giờ mở kỳ thi.');
    }
    const base = summarize(exam);
    const activeContest = runningContest ?? virtualContest;
    const requiresAccessCode = isStaff
      ? false
      : Boolean(exam.accessCode?.trim() || runningContest?.accessCode?.trim());
    const modes: Array<'SIMULATION' | 'PRACTICE'> = isStaff
      ? ['SIMULATION', 'PRACTICE']
      : runningContest
        ? ['SIMULATION']
        : virtualContest
          ? ['SIMULATION', 'PRACTICE']
          : base.modes;
    return {
      ...base,
      minutes: activeContest?.timeLimitMinutes ?? base.minutes,
      requiresAccessCode,
      modes,
    };
  }
}
