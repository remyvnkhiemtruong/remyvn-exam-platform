import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DbService } from '../common/db.service.ts';
import { GoogleService, type ClassGoogleAccessGrantResult } from '../google/google.service.ts';
import { buildCsvDocument } from '../common/csv.ts';
import { createSeededRng, generateReadableSeed, seededShuffle } from '../common/prng.ts';
import {
  normalizeRosterClass,
  normalizeRosterName,
  parseGradeFromClass,
} from '../common/roster-normalize.ts';
import { hashPassword } from '../common/security.ts';
import {
  ATTEMPT_STATUS_LABELS,
  ESSAY_PARAGRAPH_RUBRIC,
  formatAuditEventLabel,
  getEssayRubricBand,
  getExamType,
  getScoringRuleForExam,
  LIFECYCLE_STATUS_LABELS,
  MODE_LABELS,
  QUESTION_KIND_LABELS,
} from '../../../../packages/exam-config/src/index.ts';
import {
  sectionTotals,
  validatePaperIntegrity,
  validSolution,
} from '../../../../packages/exam-core/src/index.ts';
import { selectedPaper } from '../../../../packages/exam-core/src/sections.ts';
import type {
  AnswerKey,
  EssayRubricItemScore,
  EssayRubricRecord,
  Grade,
  Paper,
  Passage,
  Question,
  QuestionKind,
  RichContent,
  ScoringRule,
  Section,
  SectionPhase,
  Solution,
} from '../../../../packages/types/src/index.ts';

const json = (v: unknown) => v as Prisma.InputJsonValue;
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const escapeLike = (raw: string) => raw.replace(/[!%_]/g, '!$&');

function formatUtc7(date: Date | null | undefined): string {
  if (!date) return '';
  const vn = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(vn.getUTCDate())}/${pad(vn.getUTCMonth() + 1)}/${vn.getUTCFullYear()} ${pad(vn.getUTCHours())}:${pad(vn.getUTCMinutes())}:${pad(vn.getUTCSeconds())}`;
}

function summarizeStudentAnswer(q: Question, value: unknown): string {
  if (value === null || value === undefined || value === '') return 'Chưa trả lời';
  if (q.kind === 'TRUE_FALSE' && Array.isArray(value)) {
    const letters = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    return value
      .map(
        (v, idx) =>
          `${letters[idx] ?? String(idx + 1)}: ${v === true ? 'Đ' : v === false ? 'S' : '—'}`,
      )
      .join(', ');
  }
  if (q.kind === 'MATCHING' && Array.isArray(value)) {
    return value.map((v, idx) => `${idx + 1}→${v ? String(v) : '—'}`).join(', ');
  }
  const raw = typeof value === 'string' ? value.trim() : JSON.stringify(value);
  if (!raw) return 'Chưa trả lời';
  return raw.length > 160 ? `${raw.slice(0, 157)}...` : raw;
}

export interface ManualRubricItemInput {
  criterionId: string;
  criterionTitle?: string;
  level: 4 | 3 | 2 | 1 | 0;
  levelLabel?: string;
  points: number;
  maxPoints?: number;
}

export interface ManualRubricInput {
  rubricId: string;
  totalPoints?: number;
  maxPoints?: number;
  bandLevel?: 4 | 3 | 2 | 1;
  bandLabel?: string;
  items: ManualRubricItemInput[];
}

export function validateAndCanonicalizeRubric(
  q: Question,
  raw: ManualRubricInput,
  scoreVal: number,
): EssayRubricRecord {
  if (q.maxPoints !== ESSAY_PARAGRAPH_RUBRIC.maxPoints) {
    throw new BadRequestException(
      `Câu ${q.number} có thang điểm ${q.maxPoints}, không áp dụng bảng tiêu chí ${ESSAY_PARAGRAPH_RUBRIC.maxPoints} điểm.`,
    );
  }
  if (raw.rubricId !== ESSAY_PARAGRAPH_RUBRIC.id) {
    throw new BadRequestException(
      `Mã bảng tiêu chí "${raw.rubricId}" của Câu ${q.number} không hợp lệ.`,
    );
  }
  const expectedCritMap = new Map(ESSAY_PARAGRAPH_RUBRIC.criteria.map((c) => [c.id, c]));
  if (!Array.isArray(raw.items) || raw.items.length !== expectedCritMap.size) {
    throw new BadRequestException(
      `Bảng tiêu chí Câu ${q.number} phải có đủ ${expectedCritMap.size} tiêu chí (${[...expectedCritMap.keys()].join(', ')}).`,
    );
  }
  const seenIds = new Set<string>();
  const canonicalByCrit = new Map<string, EssayRubricItemScore>();
  for (const item of raw.items) {
    const crit = expectedCritMap.get(item.criterionId);
    if (!crit) {
      throw new BadRequestException(
        `Tiêu chí "${item.criterionId}" ở Câu ${q.number} không thuộc bảng tiêu chí hợp lệ.`,
      );
    }
    if (seenIds.has(item.criterionId)) {
      throw new BadRequestException(
        `Tiêu chí "${item.criterionId}" ở Câu ${q.number} bị trùng lặp.`,
      );
    }
    seenIds.add(item.criterionId);
    const lvl = crit.levels.find((l) => l.level === item.level);
    if (!lvl) {
      throw new BadRequestException(
        `Mức đánh giá (${item.level}) không hợp lệ cho tiêu chí "${crit.title}" ở Câu ${q.number}.`,
      );
    }
    if (!Number.isFinite(item.points) || item.points < 0 || item.points > crit.maxPoints) {
      throw new BadRequestException(
        `Điểm tiêu chí "${crit.title}" ở Câu ${q.number} phải nằm trong khoảng từ 0 đến ${crit.maxPoints}.`,
      );
    }
    const itemPoints = round2(item.points);
    if (Math.abs(itemPoints - lvl.points) > 1e-6) {
      throw new BadRequestException(
        `Điểm tiêu chí "${crit.title}" ở Câu ${q.number} (${itemPoints}) không khớp với ${lvl.label} (${lvl.points} điểm).`,
      );
    }
    canonicalByCrit.set(crit.id, {
      criterionId: crit.id,
      criterionTitle: crit.title,
      level: lvl.level,
      levelLabel: lvl.label,
      points: itemPoints,
      maxPoints: crit.maxPoints,
    });
  }
  const canonicalItems = ESSAY_PARAGRAPH_RUBRIC.criteria.map((c) => canonicalByCrit.get(c.id)!);
  const rubricSum = round2(canonicalItems.reduce((sum, it) => sum + it.points, 0));
  if (Math.abs(rubricSum - scoreVal) > 1e-6) {
    throw new BadRequestException(
      `Tổng điểm các tiêu chí Câu ${q.number} (${rubricSum}) không khớp với điểm đã nhập (${scoreVal}).`,
    );
  }
  const band = getEssayRubricBand(rubricSum, ESSAY_PARAGRAPH_RUBRIC);
  return {
    rubricId: ESSAY_PARAGRAPH_RUBRIC.id,
    totalPoints: rubricSum,
    maxPoints: ESSAY_PARAGRAPH_RUBRIC.maxPoints,
    bandLevel: band.level,
    bandLabel: band.label,
    items: canonicalItems,
  };
}

const KIND_DEFAULT_TITLE: Record<
  QuestionKind,
  { title: string; instruction: string; points: number }
> = {
  TRUE_FALSE: {
    title: 'Phần I. Câu trắc nghiệm đúng sai',
    instruction: 'Trong mỗi ý a), b), c), d) ở mỗi câu, thí sinh chọn Đúng hoặc Sai.',
    points: 6,
  },
  SINGLE_CHOICE: {
    title: 'Phần II. Câu trắc nghiệm nhiều phương án lựa chọn',
    instruction: 'Mỗi câu hỏi thí sinh chỉ chọn một phương án đúng nhất.',
    points: 6,
  },
  MATCHING: {
    title: 'Phần III. Câu hỏi ghép cặp',
    instruction: 'Chọn phương án ở cột phải tương ứng với từng nội dung ở cột trái.',
    points: 6,
  },
  SHORT_ANSWER: {
    title: 'Phần IV. Câu trắc nghiệm trả lời ngắn',
    instruction: 'Thí sinh nhập trực tiếp đáp án ngắn vào ô trả lời.',
    points: 6,
  },
  ESSAY: {
    title: 'Phần V. Tự luận',
    instruction: 'Thí sinh trình bày bài làm chi tiết vào khung soạn thảo.',
    points: 30,
  },
};

function defaultPointsForRule(kind: QuestionKind, rule: ScoringRule, statementCount = 4): number {
  if (kind === 'SINGLE_CHOICE') return rule.singleChoice > 0 ? rule.singleChoice : 1;
  if (kind === 'SHORT_ANSWER') return rule.shortAnswer > 0 ? rule.shortAnswer : 1;
  if (kind === 'TRUE_FALSE') {
    const idx = Math.min(statementCount, rule.trueFalse.length - 1);
    const val = rule.trueFalse[idx] ?? 0;
    return val > 0 ? val : 1;
  }
  if (kind === 'MATCHING') {
    const val = round2(rule.matchingItem * statementCount);
    return val > 0 ? val : 1;
  }
  return rule.essay > 0 ? rule.essay : 30;
}

function difficultyWhere(difficulty?: string): Prisma.QuestionBankItemWhereInput {
  if (!difficulty || difficulty === 'ALL') return {};
  if (difficulty === 'STANDARD' || difficulty === 'MEDIUM') {
    return { difficulty: { in: ['STANDARD', 'MEDIUM'] } };
  }
  return { difficulty };
}

export interface BankQuestionInput {
  typeCode: string;
  subjectSlug: string;
  kind: QuestionKind;
  difficulty?: string;
  topic?: string;
  tags?: string[];
  prompt: RichContent;
  statements?: RichContent[];
  options?: { id: string; content: RichContent }[];
  items?: RichContent[];
  input?: { kind: 'TEXT' | 'NUMBER' | 'AUDIO'; maxLength: number };
  maxPoints?: number;
  solution: Solution;
}

export interface UpdateBankQuestionInput {
  typeCode?: string;
  subjectSlug?: string;
  kind?: QuestionKind;
  difficulty?: string;
  topic?: string;
  tags?: string[];
  prompt?: RichContent;
  statements?: RichContent[] | null;
  options?: { id: string; content: RichContent }[] | null;
  items?: RichContent[] | null;
  input?: { kind: 'TEXT' | 'NUMBER' | 'AUDIO'; maxLength: number } | null;
  maxPoints?: number;
  solution?: Solution;
}

export interface ImportExamInput {
  title: string;
  typeCode: string;
  subjectSlug: string;
  year: number;
  kind: string;
  difficulty: string;
  minutes: number;
  maxPoints?: number;
  published: boolean;
  source?: string;
  description?: string;
  reviewPolicy?: string;
  alsoSaveToBank?: boolean;
  paper?: Paper;
  answerKey?: AnswerKey;
  questions?: Array<{
    kind: QuestionKind;
    section?: number;
    groupId?: string;
    topic?: string;
    difficulty?: string;
    prompt: RichContent;
    statements?: RichContent[];
    options?: { id: string; content: RichContent }[];
    items?: RichContent[];
    input?: { kind: 'TEXT' | 'NUMBER' | 'AUDIO'; maxLength: number };
    maxPoints?: number;
    solution: Solution;
  }>;
  passages?: Passage[];
  sections?: Section[];
}

export interface GenerateExamInput {
  title: string;
  typeCode: string;
  subjectSlug: string;
  year: number;
  difficulty: string;
  minutes: number;
  published: boolean;
  description?: string;
  /** Số mã đề cần sinh (1-24). */
  variantCount?: number;
  /** SAME_QUESTIONS: cùng bộ câu, đảo thứ tự. DISTINCT: mỗi mã đề ưu tiên câu khác nhau. */
  variantMode?: 'SAME_QUESTIONS' | 'DISTINCT';
  /** Đảo thứ tự phương án trắc nghiệm 4 lựa chọn. */
  shuffleOptions?: boolean;
  /** Mã đề đầu tiên (mặc định 101). */
  startCode?: number;
  /** Mã seed giúp tái lập chính xác cùng bộ đề ngẫu nhiên. */
  seed?: string;
  blueprint: Array<{
    kind: QuestionKind;
    count: number;
    difficulty?: string;
    topic?: string;
    sectionTitle?: string;
    sectionInstruction?: string;
    pointsPerQuestion?: number;
  }>;
}

function buildTempQuestion(input: BankQuestionInput): Question {
  return {
    id: 'validate-q',
    number: 1,
    section: 1,
    kind: input.kind,
    prompt: input.prompt,
    statements: input.statements,
    options: input.options,
    items: input.items,
    input: input.input,
    maxPoints: input.maxPoints ?? KIND_DEFAULT_TITLE[input.kind].points,
  };
}

function assertValidBankQuestion(input: BankQuestionInput, label = 'Câu hỏi') {
  if (!input.prompt?.text?.trim()) {
    throw new BadRequestException(`${label}: nội dung câu hỏi không được để trống.`);
  }
  if (input.kind === 'TRUE_FALSE' && (!input.statements || input.statements.length === 0)) {
    throw new BadRequestException(`${label}: câu Đúng/Sai phải có danh sách mệnh đề.`);
  }
  if (input.kind === 'SINGLE_CHOICE' && (!input.options || input.options.length < 2)) {
    throw new BadRequestException(`${label}: câu trắc nghiệm phải có ít nhất 2 phương án.`);
  }
  if (input.kind === 'MATCHING' && (!input.items?.length || !input.options?.length)) {
    throw new BadRequestException(
      `${label}: câu ghép cặp phải có danh sách vế trái và các phương án ghép tương ứng.`,
    );
  }
  if (input.options) {
    const optIds = new Set(input.options.map((o) => o.id));
    if (optIds.size !== input.options.length) {
      throw new BadRequestException(`${label}: danh sách phương án bị trùng mã lựa chọn.`);
    }
  }
  const q = buildTempQuestion(input);
  if (!input.solution || !validSolution(q, input.solution)) {
    throw new BadRequestException(
      `${label}: đáp án không khớp cấu trúc dạng ${QUESTION_KIND_LABELS[input.kind]}.`,
    );
  }
}

@Injectable()
export class AdminService {
  constructor(
    @Inject(DbService) private db: DbService,
    @Optional() @Inject(GoogleService) private readonly google?: GoogleService,
  ) {}

  private async teacherScopedClassIds(actorId: string): Promise<string[]> {
    const rows = await this.db.onlineClassTeacher.findMany({
      where: { userId: actorId },
      select: { classId: true },
    });
    return rows.map((r) => r.classId);
  }

  private async teacherScopedAttemptWhere(
    actorId: string,
  ): Promise<Prisma.ExamAttemptWhereInput | null> {
    const classIds = await this.teacherScopedClassIds(actorId);
    if (classIds.length === 0) return null;
    const contests = await this.db.contest.findMany({
      where: {
        published: true,
        onlineClassId: { in: classIds },
        examId: { not: null },
      },
      select: { id: true, examId: true, onlineClassId: true, startsAt: true, endsAt: true },
    });
    if (contests.length === 0) return null;
    const contestOr: Prisma.ExamAttemptWhereInput[] = [];
    for (const c of contests) {
      if (!c.onlineClassId || !c.examId) continue;
      contestOr.push({
        contestId: c.id,
        user: { NOT: { roles: { hasSome: ['ADMIN', 'TEACHER'] } } },
      });
      contestOr.push({
        contestId: null,
        mode: 'SIMULATION',
        version: { examId: c.examId },
        startedAt: { gte: c.startsAt, lte: c.endsAt },
        user: {
          classMemberships: { some: { classId: c.onlineClassId } },
          NOT: { roles: { hasSome: ['ADMIN', 'TEACHER'] } },
        },
      });
    }
    if (contestOr.length === 0) return null;
    return {
      isPreview: false,
      user: { NOT: { roles: { hasSome: ['ADMIN', 'TEACHER'] } } },
      OR: contestOr,
    };
  }

  async listExamTypes() {
    const now = new Date();
    const [rows, publishedExamGroups, activeContestRows] = await Promise.all([
      this.db.examType.findMany({ orderBy: { code: 'asc' } }),
      this.db.exam.groupBy({
        by: ['typeCode'],
        where: { published: true },
        _count: { _all: true },
      }),
      this.db.$queryRaw<Array<{ typeCode: string; count: bigint }>>(Prisma.sql`
        SELECT e."typeCode" AS "typeCode", COUNT(DISTINCT c."id")::bigint AS "count"
        FROM "Contest" c
        JOIN "Exam" e ON e."id" = c."examId"
        WHERE c."published" = true AND c."endsAt" > ${now}
        GROUP BY e."typeCode"
      `),
    ]);
    const publishedByType = new Map(publishedExamGroups.map((g) => [g.typeCode, g._count._all]));
    const activeContestsByType = new Map(
      activeContestRows.map((r) => [r.typeCode, Number(r.count)]),
    );
    return {
      items: rows.map((r) => {
        const m = (r.manifest ?? {}) as { name?: string; fullName?: string; slug?: string };
        return {
          code: r.code,
          slug: m.slug ?? r.code.toLowerCase(),
          name: m.name ?? r.code,
          fullName: m.fullName ?? r.code,
          status: r.status,
          publishedExamCount: publishedByType.get(r.code) ?? 0,
          activeContestCount: activeContestsByType.get(r.code) ?? 0,
        };
      }),
    };
  }

  async listExamTypeSubjects(typeCode: string) {
    const subjects = await this.db.subject.findMany({
      where: { typeCode },
      orderBy: { name: 'asc' },
      select: {
        slug: true,
        name: true,
        typeCode: true,
        _count: { select: { exams: true } },
      },
    });
    return subjects.map((s) => ({
      slug: s.slug,
      name: s.name,
      typeCode: s.typeCode,
      examCount: s._count.exams,
    }));
  }

  async updateExamTypeStatus(actorId: string, code: string, status: 'ACTIVE' | 'DISABLED') {
    const existing = await this.db.examType.findUnique({ where: { code } });
    if (!existing) throw new NotFoundException(`Không tìm thấy kỳ thi ${code}.`);
    const manifest = { ...((existing.manifest ?? {}) as Record<string, unknown>), status };
    const updated = await this.db.$transaction(async (tx) => {
      const row = await tx.examType.update({
        where: { code },
        data: { status, manifest: json(manifest) },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_EXAM_TYPE_UPDATED',
          resourceId: code,
          metadata: { code, status },
        },
      });
      return row;
    });
    return { code: updated.code, status: updated.status };
  }

  async overview(actorId: string, actorRoles: string[]) {
    const isAdmin = actorRoles.includes('ADMIN');
    const teacherStudentWhere: Prisma.UserWhereInput = !isAdmin
      ? {
          roles: { has: 'STUDENT' },
          NOT: { roles: { hasSome: ['ADMIN', 'TEACHER'] } },
          classMemberships: {
            some: { onlineClass: { teachers: { some: { userId: actorId } } } },
          },
        }
      : {};
    const teacherAttemptWhere = isAdmin
      ? ({ isPreview: false } as Prisma.ExamAttemptWhereInput)
      : await this.teacherScopedAttemptWhere(actorId);
    const [
      totalUsers,
      activeUsers,
      allowedUsers,
      totalExams,
      publishedExams,
      totalAttempts,
      inProgressAttempts,
      totalQuestions,
      kindGroups,
      subjectGroups,
      recentLogs,
    ] = await Promise.all([
      this.db.user.count({ where: teacherStudentWhere }),
      this.db.user.count({ where: { ...teacherStudentWhere, active: true } }),
      this.db.user.count({
        where: {
          ...teacherStudentWhere,
          roles: { has: 'STUDENT' },
          NOT: { roles: { hasSome: ['ADMIN', 'TEACHER'] } },
          OR: [{ examAccess: true }, { classMemberships: { some: {} } }],
        },
      }),
      this.db.exam.count(),
      this.db.exam.count({ where: { published: true } }),
      teacherAttemptWhere
        ? this.db.examAttempt.count({ where: teacherAttemptWhere })
        : Promise.resolve(0),
      teacherAttemptWhere
        ? this.db.examAttempt.count({
            where: { AND: [teacherAttemptWhere, { status: 'IN_PROGRESS' }] },
          })
        : Promise.resolve(0),
      this.db.questionBankItem.count({ where: { active: true } }),
      this.db.questionBankItem.groupBy({
        by: ['kind'],
        where: { active: true },
        _count: { _all: true },
      }),
      this.db.questionBankItem.groupBy({
        by: ['subjectSlug'],
        where: { active: true },
        _count: { _all: true },
      }),
      this.db.auditLog.findMany({
        where: isAdmin ? undefined : { userId: actorId },
        orderBy: { createdAt: 'desc' },
        take: 15,
        include: { user: { select: { username: true, fullName: true } } },
      }),
    ]);

    return {
      stats: {
        totalUsers,
        activeUsers,
        allowedUsers,
        totalExams,
        publishedExams,
        draftExams: totalExams - publishedExams,
        totalAttempts,
        inProgressAttempts,
        totalQuestions,
      },
      questionsByKind: kindGroups.map((g) => ({ kind: g.kind, count: g._count._all })),
      questionsBySubject: subjectGroups.map((g) => ({
        subjectSlug: g.subjectSlug,
        count: g._count._all,
      })),
      recentLogs: recentLogs.map((l) => ({
        id: l.id,
        event: l.event,
        eventLabel: formatAuditEventLabel(l.event),
        resourceId: l.resourceId,
        metadata: l.metadata,
        createdAt: l.createdAt.toISOString(),
        actor: l.user ? `${l.user.fullName} (${l.user.username})` : 'Hệ thống',
      })),
    };
  }

  async listUsers(
    query: {
      q?: string;
      grade?: number;
      className?: string;
      onlineClassId?: string;
      examAccess?: string;
      role?: string;
      page: number;
      pageSize: number;
    },
    actorId: string,
    actorRoles: string[],
  ) {
    const isAdmin = actorRoles.includes('ADMIN');
    const andFilters: Prisma.UserWhereInput[] = [];
    if (!isAdmin) {
      andFilters.push({
        roles: { has: 'STUDENT' },
        NOT: { roles: { hasSome: ['ADMIN', 'TEACHER'] } },
        classMemberships: {
          some: { onlineClass: { teachers: { some: { userId: actorId } } } },
        },
      });
    }
    if (query.onlineClassId) {
      andFilters.push({
        classMemberships: {
          some: {
            classId: query.onlineClassId,
            ...(!isAdmin ? { onlineClass: { teachers: { some: { userId: actorId } } } } : {}),
          },
        },
      });
    }
    if (query.examAccess === 'true') {
      andFilters.push({
        OR: [{ examAccess: true }, { classMemberships: { some: {} } }],
      });
    } else if (query.examAccess === 'false') {
      andFilters.push({
        examAccess: false,
        classMemberships: { none: {} },
      });
    }
    const where: Prisma.UserWhereInput = {
      ...(andFilters.length ? { AND: andFilters } : {}),
      ...(query.q
        ? {
            OR: [
              { username: { contains: query.q, mode: 'insensitive' } },
              { fullName: { contains: query.q, mode: 'insensitive' } },
              { className: { contains: query.q, mode: 'insensitive' } },
              { phone: { contains: query.q, mode: 'insensitive' } },
              { email: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
      ...(query.grade ? { grade: query.grade } : {}),
      ...(query.className ? { className: { equals: query.className, mode: 'insensitive' } } : {}),
      ...(isAdmin && query.role ? { roles: { has: query.role } } : {}),
    };

    const teacherScopeSql = !isAdmin
      ? Prisma.sql`AND EXISTS (
          SELECT 1
          FROM "OnlineClassMember" m
          JOIN "OnlineClassTeacher" t ON t."classId" = m."classId"
          WHERE m."userId" = u."id" AND t."userId" = ${actorId}
        )`
      : Prisma.empty;

    const [users, total, statsRows] = await Promise.all([
      this.db.user.findMany({
        where,
        orderBy: [{ grade: 'asc' }, { className: 'asc' }, { fullName: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        select: {
          id: true,
          username: true,
          fullName: true,
          roles: true,
          active: true,
          grade: true,
          className: true,
          dateOfBirth: true,
          phone: true,
          email: true,
          schoolName: true,
          note: true,
          examAccess: true,
          createdAt: true,
          classMemberships: {
            ...(!isAdmin
              ? { where: { onlineClass: { teachers: { some: { userId: actorId } } } } }
              : {}),
            select: {
              onlineClass: {
                select: { id: true, title: true, subjectName: true, teacherName: true },
              },
            },
          },
          _count: { select: { attempts: true } },
        },
      }),
      this.db.user.count({ where }),
      this.db.$queryRaw<
        Array<{
          grade: number | null;
          className: string | null;
          total: bigint;
          allowed: bigint;
          globalAllowed: bigint;
        }>
      >(Prisma.sql`
        SELECT
          u."grade" AS "grade",
          NULLIF(UPPER(TRIM(COALESCE(u."className", ''))), '') AS "className",
          COUNT(*)::bigint AS "total",
          COUNT(*) FILTER (
            WHERE u."examAccess" = true
              OR EXISTS (SELECT 1 FROM "OnlineClassMember" cm WHERE cm."userId" = u."id")
          )::bigint AS "allowed",
          COUNT(*) FILTER (WHERE u."examAccess" = true)::bigint AS "globalAllowed"
        FROM "User" u
        WHERE u."roles" @> ARRAY['STUDENT']::text[]
          AND NOT (u."roles" && ARRAY['ADMIN', 'TEACHER']::text[])
          ${teacherScopeSql}
        GROUP BY u."grade", NULLIF(UPPER(TRIM(COALESCE(u."className", ''))), '')
      `),
    ]);

    const classMap = new Map<
      string,
      {
        className: string;
        grade: number | null;
        total: number;
        allowed: number;
        globalAllowed: number;
      }
    >();
    const gradeMap = new Map<
      number,
      { grade: number; total: number; allowed: number; globalAllowed: number }
    >();
    let totalStudents = 0;
    let allowedStudents = 0;
    let globalAllowedStudents = 0;

    for (const s of statsRows) {
      const rowTotal = Number(s.total);
      const rowAllowed = Number(s.allowed);
      const rowGlobalAllowed = Number(s.globalAllowed);
      totalStudents += rowTotal;
      allowedStudents += rowAllowed;
      globalAllowedStudents += rowGlobalAllowed;
      if (s.grade !== null) {
        const g = gradeMap.get(s.grade) ?? {
          grade: s.grade,
          total: 0,
          allowed: 0,
          globalAllowed: 0,
        };
        g.total += rowTotal;
        g.allowed += rowAllowed;
        g.globalAllowed += rowGlobalAllowed;
        gradeMap.set(s.grade, g);
      }
      if (s.className) {
        const c = classMap.get(s.className) ?? {
          className: s.className,
          grade: s.grade,
          total: 0,
          allowed: 0,
          globalAllowed: 0,
        };
        c.total += rowTotal;
        c.allowed += rowAllowed;
        c.globalAllowed += rowGlobalAllowed;
        if (c.grade === null && s.grade !== null) c.grade = s.grade;
        classMap.set(s.className, c);
      }
    }

    return {
      items: users.map((u) => ({
        id: u.id,
        username: u.username,
        fullName: u.fullName,
        roles: u.roles,
        active: u.active,
        grade: u.grade,
        className: u.className,
        dateOfBirth: u.dateOfBirth,
        phone: u.phone,
        email: u.email,
        schoolName: u.schoolName,
        note: isAdmin ? u.note : null,
        examAccess: u.examAccess,
        createdAt: u.createdAt.toISOString(),
        attemptCount: u._count.attempts,
        onlineClasses: u.classMemberships.map((m) => m.onlineClass),
      })),
      total,
      page: query.page,
      pageSize: query.pageSize,
      summary: {
        totalStudents,
        allowedStudents,
        globalAllowedStudents,
        grades: [...gradeMap.values()].sort((a, b) => a.grade - b.grade),
        classes: [...classMap.values()].sort((a, b) =>
          a.className.localeCompare(b.className, 'vi', { numeric: true }),
        ),
      },
    };
  }

  async getUserProfile(id: string, actorId: string, actorRoles: string[]) {
    const isAdmin = actorRoles.includes('ADMIN');
    let teacherClassIds: string[] = [];
    let teacherAttemptWhere: Prisma.ExamAttemptWhereInput | null = null;
    if (!isAdmin) {
      teacherClassIds = await this.teacherScopedClassIds(actorId);
      if (teacherClassIds.length === 0) {
        throw new ForbiddenException('Bạn chỉ có thể xem hồ sơ học sinh thuộc lớp mình phụ trách.');
      }
      const inTeacherClass = await this.db.onlineClassMember.findFirst({
        where: {
          userId: id,
          classId: { in: teacherClassIds },
        },
        select: { id: true },
      });
      if (!inTeacherClass) {
        throw new ForbiddenException('Bạn chỉ có thể xem hồ sơ học sinh thuộc lớp mình phụ trách.');
      }
      teacherAttemptWhere = await this.teacherScopedAttemptWhere(actorId);
    }
    const attemptsWhere: Prisma.ExamAttemptWhereInput = isAdmin
      ? { isPreview: false }
      : teacherAttemptWhere
        ? { AND: [{ isPreview: false }, teacherAttemptWhere] }
        : { id: { in: [] } };
    const u = await this.db.user.findUnique({
      where: { id },
      select: {
        id: true,
        username: true,
        fullName: true,
        roles: true,
        active: true,
        grade: true,
        className: true,
        dateOfBirth: true,
        phone: true,
        email: true,
        googleAccountId: true,
        googleEmail: true,
        googleLinkedAt: true,
        schoolName: true,
        note: true,
        examAccess: true,
        createdAt: true,
        classMemberships: {
          ...(!isAdmin ? { where: { classId: { in: teacherClassIds } } } : {}),
          orderBy: { addedAt: 'desc' },
          select: {
            addedAt: true,
            onlineClass: {
              select: { id: true, title: true, subjectName: true, teacherName: true },
            },
          },
        },
        attempts: {
          where: attemptsWhere,
          orderBy: { startedAt: 'desc' },
          take: 15,
          select: {
            id: true,
            status: true,
            mode: true,
            startedAt: true,
            submittedAt: true,
            pendingManual: true,
            grade: true,
            version: {
              select: {
                maxPoints: true,
                exam: { select: { id: true, title: true, typeCode: true } },
              },
            },
          },
        },
      },
    });
    if (!u) throw new NotFoundException('Không tìm thấy tài khoản.');
    if (!isAdmin && (u.roles.includes('ADMIN') || u.roles.includes('TEACHER'))) {
      throw new ForbiddenException('Giáo viên chỉ được xem hồ sơ tài khoản học sinh.');
    }
    return {
      id: u.id,
      username: u.username,
      fullName: u.fullName,
      roles: u.roles,
      active: u.active,
      grade: u.grade,
      className: u.className,
      dateOfBirth: u.dateOfBirth,
      phone: u.phone,
      email: u.email,
      googleLinked: Boolean(u.googleAccountId),
      googleEmail: u.googleEmail ?? null,
      googleLinkedAt: u.googleLinkedAt?.toISOString() ?? null,
      schoolName: u.schoolName,
      note: isAdmin ? u.note : null,
      examAccess: u.examAccess,
      createdAt: u.createdAt.toISOString(),
      onlineClasses: u.classMemberships.map((m) => ({
        ...m.onlineClass,
        addedAt: m.addedAt.toISOString(),
      })),
      attempts: u.attempts.map((a) => {
        const g = (a.grade ?? null) as {
          autoPoints?: number;
          totalPoints?: number | null;
          pendingManual?: boolean;
        } | null;
        return {
          id: a.id,
          examTitle: a.version.exam.title,
          typeCode: a.version.exam.typeCode,
          status: a.status,
          mode: a.mode,
          score: g ? (g.totalPoints ?? g.autoPoints ?? null) : null,
          pendingManual: a.pendingManual || Boolean(g?.pendingManual),
          maxPoints: a.version.maxPoints,
          startedAt: a.startedAt.toISOString(),
          submittedAt: a.submittedAt?.toISOString() ?? null,
        };
      }),
    };
  }

  async createUser(
    actorId: string,
    actorRoles: string[],
    input: {
      username: string;
      fullName: string;
      password: string;
      roles: string[];
      onlineClassId?: string | null;
      grade?: number | null;
      className?: string | null;
      dateOfBirth?: string | null;
      phone?: string | null;
      email?: string | null;
      schoolName?: string | null;
      note?: string | null;
      examAccess?: boolean;
    },
  ) {
    const isAdmin = actorRoles.includes('ADMIN');
    const dedupRoles = [...new Set(input.roles)];
    if (!isAdmin && (dedupRoles.includes('ADMIN') || dedupRoles.includes('TEACHER'))) {
      throw new ForbiddenException(
        'Chỉ quản trị viên mới có quyền tạo tài khoản quản trị hoặc giáo viên.',
      );
    }
    if (
      !isAdmin &&
      (input.grade != null ||
        Boolean(input.className?.trim()) ||
        input.examAccess === true ||
        Boolean(input.note?.trim()))
    ) {
      throw new ForbiddenException(
        'Chỉ quản trị viên mới có quyền gán khối/lớp trường, quyền thi toàn hệ thống hoặc ghi chú khi tạo tài khoản.',
      );
    }
    const targetClassId = input.onlineClassId?.trim() || null;
    if (!isAdmin) {
      if (!targetClassId) {
        throw new BadRequestException(
          'Giáo viên cần chọn lớp học trực tuyến do mình phụ trách khi tạo tài khoản học sinh.',
        );
      }
      const teachesClass = await this.db.onlineClassTeacher.findUnique({
        where: { classId_userId: { classId: targetClassId, userId: actorId } },
        select: { id: true },
      });
      if (!teachesClass) {
        throw new ForbiddenException(
          'Bạn chỉ có thể thêm học sinh vào lớp học trực tuyến do mình phụ trách.',
        );
      }
    } else if (targetClassId) {
      const cls = await this.db.onlineClass.findUnique({
        where: { id: targetClassId },
        select: { id: true },
      });
      if (!cls) throw new NotFoundException('Không tìm thấy lớp học trực tuyến.');
    }

    const existing = await this.db.user.findFirst({
      where: { username: { equals: input.username, mode: 'insensitive' } },
      select: { id: true },
    });
    if (existing) throw new ConflictException(`Tên đăng nhập "${input.username}" đã tồn tại.`);
    const passwordHash = await hashPassword(input.password);
    const examAccess = isAdmin ? (input.examAccess ?? !dedupRoles.includes('STUDENT')) : false;
    const grade = isAdmin ? (input.grade ?? null) : null;
    const className = isAdmin ? input.className?.trim() || null : null;
    const note = isAdmin ? input.note?.trim() || null : null;
    try {
      const created = await this.db.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            username: input.username,
            fullName: input.fullName,
            passwordHash,
            roles: dedupRoles,
            grade,
            className,
            dateOfBirth: input.dateOfBirth?.trim() || null,
            phone: input.phone?.trim() || null,
            email: input.email?.trim() || null,
            schoolName: input.schoolName?.trim() || null,
            note,
            examAccess,
            active: true,
          },
        });
        if (targetClassId) {
          await tx.onlineClassMember.create({
            data: { classId: targetClassId, userId: user.id },
          });
        }
        await tx.auditLog.create({
          data: {
            userId: actorId,
            event: 'ADMIN_USER_CREATED',
            resourceId: user.id,
            metadata: {
              username: user.username,
              roles: user.roles,
              examAccess: user.examAccess,
              ...(targetClassId ? { onlineClassId: targetClassId } : {}),
            },
          },
        });
        return user;
      });
      return {
        id: created.id,
        username: created.username,
        fullName: created.fullName,
        roles: created.roles,
        active: created.active,
        grade: created.grade,
        className: created.className,
        examAccess: created.examAccess,
        onlineClassId: targetClassId,
        createdAt: created.createdAt.toISOString(),
      };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException(`Tên đăng nhập "${input.username}" đã tồn tại.`);
      }
      throw error;
    }
  }

  async updateUser(
    actorId: string,
    id: string,
    input: {
      fullName?: string;
      roles?: string[];
      active?: boolean;
      examAccess?: boolean;
      grade?: number | null;
      className?: string | null;
      dateOfBirth?: string | null;
      phone?: string | null;
      email?: string | null;
      schoolName?: string | null;
      note?: string | null;
      password?: string;
    },
    actorRoles: string[],
  ) {
    const existing = await this.db.user.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Không tìm thấy tài khoản.');
    const actorIsAdmin = actorRoles.includes('ADMIN');
    if (!actorIsAdmin) {
      if (input.roles !== undefined) {
        throw new ForbiddenException('Chỉ quản trị viên mới có quyền thay đổi vai trò tài khoản.');
      }
      if (
        input.active !== undefined ||
        input.password !== undefined ||
        input.examAccess !== undefined ||
        input.grade !== undefined ||
        input.className !== undefined ||
        input.note !== undefined
      ) {
        throw new ForbiddenException(
          'Chỉ quản trị viên mới có quyền khóa/mở tài khoản, đặt lại mật khẩu, phân quyền thi hoặc chỉnh sửa khối/lớp/ghi chú.',
        );
      }
      if (existing.roles.includes('ADMIN') || existing.roles.includes('TEACHER')) {
        throw new ForbiddenException(
          'Giáo viên không có quyền chỉnh sửa tài khoản quản trị viên hoặc giáo viên khác.',
        );
      }
      // Prevent cross-class teacher takeover: teacher can only edit students enrolled in their own classes
      const teachesStudent = await this.db.onlineClassMember.findFirst({
        where: {
          userId: id,
          onlineClass: { teachers: { some: { userId: actorId } } },
        },
        select: { id: true },
      });
      if (!teachesStudent) {
        throw new ForbiddenException(
          'Giáo viên chỉ có quyền chỉnh sửa học sinh thuộc lớp học trực tuyến do mình phụ trách.',
        );
      }
    }
    if (id === actorId && input.active === false) {
      throw new BadRequestException('Không thể tự khóa tài khoản đang đăng nhập.');
    }
    if (
      id === actorId &&
      input.roles !== undefined &&
      existing.roles.includes('ADMIN') &&
      !input.roles.includes('ADMIN')
    ) {
      throw new BadRequestException('Không thể tự gỡ quyền quản trị viên của chính mình.');
    }
    const data: Prisma.UserUpdateInput = {};
    if (input.fullName !== undefined) data.fullName = input.fullName;
    if (input.roles !== undefined) data.roles = [...new Set(input.roles)];
    if (input.active !== undefined) data.active = input.active;
    if (input.examAccess !== undefined) data.examAccess = input.examAccess;
    if (input.grade !== undefined) data.grade = input.grade;
    if (input.className !== undefined) {
      data.className = input.className?.trim() || null;
    }
    if (input.dateOfBirth !== undefined) data.dateOfBirth = input.dateOfBirth?.trim() || null;
    if (input.phone !== undefined) data.phone = input.phone?.trim() || null;
    if (input.email !== undefined) data.email = input.email?.trim() || null;
    if (input.schoolName !== undefined) data.schoolName = input.schoolName?.trim() || null;
    if (actorIsAdmin && input.note !== undefined) data.note = input.note?.trim() || null;
    if (input.password) {
      data.passwordHash = await hashPassword(input.password);
      data.mustChangePassword = true;
    }

    const updated = await this.db.$transaction(async (tx) => {
      const user = await tx.user.update({ where: { id }, data });
      if (input.active === false || input.password) {
        await tx.session.deleteMany({ where: { userId: id } });
      }
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_USER_UPDATED',
          resourceId: id,
          metadata: {
            username: user.username,
            active: user.active,
            examAccess: user.examAccess,
            roles: user.roles,
            passwordReset: Boolean(input.password),
          },
        },
      });
      return user;
    });
    if (this.google && existing.active && input.active === false) {
      try {
        const [mRows, tRows] = await Promise.all([
          this.db.onlineClassMember.findMany({ where: { userId: id }, select: { classId: true } }),
          this.db.onlineClassTeacher.findMany({ where: { userId: id }, select: { classId: true } }),
        ]);
        const affectedClassIds = Array.from(
          new Set([...mRows.map((r) => r.classId), ...tRows.map((r) => r.classId)]),
        );
        for (const cid of affectedClassIds) {
          await this.google.reconcileClassGoogleAccessNow(actorId, cid);
        }
      } catch {
        // Best-effort immediate revocation; DB active=false already persisted
      }
    }

    return {
      id: updated.id,
      username: updated.username,
      fullName: updated.fullName,
      roles: updated.roles,
      active: updated.active,
      examAccess: updated.examAccess,
      grade: updated.grade,
      className: updated.className,
    };
  }

  async bulkSetExamAccess(
    actorId: string,
    actorRoles: string[],
    input: {
      examAccess: boolean;
      grade?: number;
      className?: string;
      userIds?: string[];
      allStudents?: boolean;
    },
  ) {
    if (!actorRoles.includes('ADMIN')) {
      throw new ForbiddenException('Chỉ quản trị viên mới có quyền phân quyền thi hàng loạt.');
    }
    const where: Prisma.UserWhereInput = {
      roles: { has: 'STUDENT' },
      NOT: { roles: { hasSome: ['ADMIN', 'TEACHER'] } },
    };
    const normalizedClass = input.className?.trim().toUpperCase() || undefined;
    if (input.userIds?.length) {
      where.id = { in: input.userIds };
    } else if (normalizedClass) {
      where.className = { equals: normalizedClass, mode: 'insensitive' };
    } else if (input.grade) {
      where.grade = input.grade;
    } else if (!input.allStudents) {
      throw new BadRequestException('Cần chọn Khối, Lớp, danh sách học sinh hoặc Toàn trường.');
    }

    const res = await this.db.$transaction(async (tx) => {
      const updated = await tx.user.updateMany({
        where,
        data: { examAccess: input.examAccess },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_BULK_EXAM_ACCESS',
          metadata: {
            examAccess: input.examAccess,
            grade: input.grade ?? null,
            className: normalizedClass ?? null,
            allStudents: Boolean(input.allStudents),
            affected: updated.count,
          },
        },
      });
      return updated.count;
    });

    return { affected: res, examAccess: input.examAccess };
  }

  async getExamAccess(examId: string) {
    const exam = await this.db.exam.findUnique({
      where: { id: examId },
      select: {
        id: true,
        title: true,
        accessMode: true,
        accessGrants: {
          select: {
            id: true,
            grade: true,
            className: true,
            userId: true,
            user: { select: { username: true, fullName: true, className: true } },
          },
        },
      },
    });
    if (!exam) throw new NotFoundException('Không tìm thấy đề thi.');
    return {
      examId: exam.id,
      title: exam.title,
      accessMode: exam.accessMode,
      grades: exam.accessGrants.filter((g) => g.grade !== null).map((g) => g.grade as number),
      classNames: exam.accessGrants.filter((g) => g.className).map((g) => g.className as string),
      users: exam.accessGrants
        .filter((g) => g.userId && g.user)
        .map((g) => ({
          id: g.userId as string,
          username: g.user!.username,
          fullName: g.user!.fullName,
          className: g.user!.className,
        })),
    };
  }

  async setExamAccess(
    actorId: string,
    examId: string,
    input: {
      accessMode: 'OPEN_TO_ALLOWED' | 'RESTRICTED';
      grades: number[];
      classNames: string[];
      userIds: string[];
    },
  ) {
    const exam = await this.db.exam.findUnique({ where: { id: examId } });
    if (!exam) throw new NotFoundException('Không tìm thấy đề thi.');

    const uniqueUserIds = [...new Set(input.userIds)];
    if (input.accessMode === 'RESTRICTED' && uniqueUserIds.length > 0) {
      const found = await this.db.user.findMany({
        where: { id: { in: uniqueUserIds } },
        select: { id: true },
      });
      if (found.length !== uniqueUserIds.length) {
        throw new BadRequestException('Một hoặc nhiều tài khoản được cấp quyền không tồn tại.');
      }
    }

    const normalizedClasses = [
      ...new Set(input.classNames.map((c) => c.trim().toUpperCase()).filter(Boolean)),
    ];
    await this.db.$transaction(async (tx) => {
      await tx.exam.update({ where: { id: examId }, data: { accessMode: input.accessMode } });
      await tx.examAccessGrant.deleteMany({ where: { examId } });
      if (input.accessMode === 'RESTRICTED') {
        const rows: Prisma.ExamAccessGrantCreateManyInput[] = [
          ...[...new Set(input.grades)].map((grade) => ({ examId, grade })),
          ...normalizedClasses.map((className) => ({ examId, className })),
          ...uniqueUserIds.map((userId) => ({ examId, userId })),
        ];
        if (rows.length) {
          await tx.examAccessGrant.createMany({ data: rows });
        }
      }
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_EXAM_ACCESS_UPDATED',
          resourceId: examId,
          metadata: {
            accessMode: input.accessMode,
            grades: [...new Set(input.grades)],
            classNames: normalizedClasses,
            userCount: uniqueUserIds.length,
          },
        },
      });
    });

    return this.getExamAccess(examId);
  }

  async listExams(
    query: {
      type?: string;
      subject?: string;
      published?: string;
      lifecycleStatus?: string;
      q?: string;
    },
    actorRoles: string[],
  ) {
    const isAdmin = actorRoles.includes('ADMIN');
    const where: Prisma.ExamWhereInput = {
      ...(query.type ? { typeCode: query.type } : {}),
      ...(query.subject ? { subjectSlug: query.subject } : {}),
      ...(query.published === 'true'
        ? { published: true }
        : query.published === 'false'
          ? { published: false }
          : {}),
      ...(query.lifecycleStatus ? { lifecycleStatus: query.lifecycleStatus } : {}),
      ...(query.q ? { title: { contains: query.q, mode: 'insensitive' } } : {}),
      ...(!isAdmin
        ? {
            OR: [{ published: true }, { kind: { notIn: ['OFFICIAL', 'INTERNAL'] } }],
          }
        : {}),
    };
    const exams = await this.db.exam.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      include: {
        subject: { select: { name: true } },
        _count: { select: { accessGrants: true } },
        versions: {
          orderBy: { version: 'desc' },
          take: 1,
          select: {
            id: true,
            version: true,
            minutes: true,
            maxPoints: true,
          },
        },
      },
    });
    const latestVersionIds = exams
      .map((e) => e.versions[0]?.id)
      .filter((id): id is string => Boolean(id));
    const examIds = exams.map((e) => e.id);

    const [questionCountRows, attemptCountRows] = await Promise.all([
      latestVersionIds.length > 0
        ? this.db.$queryRaw<Array<{ id: string; questionCount: number }>>(Prisma.sql`
            SELECT
              "id",
              (
                CASE
                  WHEN jsonb_typeof("paper"->'questions') = 'array'
                  THEN jsonb_array_length("paper"->'questions')
                  ELSE 0
                END
                + CASE
                    WHEN jsonb_typeof("paper"->'sectioned'->'branches') = 'array'
                    THEN CASE
                      WHEN jsonb_typeof("paper"->'sectioned'->'branches'->0->'questions') = 'array'
                      THEN jsonb_array_length("paper"->'sectioned'->'branches'->0->'questions')
                      ELSE 0
                    END
                    ELSE 0
                  END
              )::int AS "questionCount"
            FROM "ExamVersion"
            WHERE "id" IN (${Prisma.join(latestVersionIds)})
          `)
        : Promise.resolve([]),
      examIds.length > 0
        ? this.db.$queryRaw<Array<{ examId: string; attemptCount: number }>>(Prisma.sql`
            SELECT v."examId", COUNT(a."id")::int AS "attemptCount"
            FROM "ExamVersion" v
            JOIN "ExamAttempt" a ON a."versionId" = v."id"
            WHERE v."examId" IN (${Prisma.join(examIds)})
              AND a."isPreview" = false
            GROUP BY v."examId"
          `)
        : Promise.resolve([]),
    ]);

    const questionCountByVersion = new Map(
      questionCountRows.map((r) => [r.id, Number(r.questionCount)]),
    );
    const attemptCountByExam = new Map(
      attemptCountRows.map((r) => [r.examId, Number(r.attemptCount)]),
    );

    return {
      items: exams.map((e) => {
        const v = e.versions[0];
        return {
          id: e.id,
          typeCode: e.typeCode,
          subjectSlug: e.subjectSlug,
          subjectName: e.subject.name,
          title: e.title,
          year: e.year,
          kind: e.kind,
          difficulty: e.difficulty,
          published: e.published,
          lifecycleStatus: e.lifecycleStatus,
          answersPublished: e.answersPublished,
          accessMode: e.accessMode,
          grantCount: e._count.accessGrants,
          reviewPolicy: e.reviewPolicy,
          accessCode: isAdmin ? (e.accessCode ?? null) : null,
          hasAccessCode: Boolean(e.accessCode?.trim()),
          releaseAt: e.releaseAt?.toISOString() ?? null,
          examEnded: e.releaseAt !== null && e.releaseAt.getTime() <= Date.now(),
          minutes: v?.minutes ?? 0,
          maxPoints: v?.maxPoints ?? 0,
          version: v?.version ?? 0,
          questionCount: v ? (questionCountByVersion.get(v.id) ?? 0) : 0,
          attemptCount: attemptCountByExam.get(e.id) ?? 0,
          updatedAt: e.updatedAt.toISOString(),
        };
      }),
    };
  }

  async updateExam(
    actorId: string,
    actorRoles: string[],
    id: string,
    input: {
      title?: string;
      year?: number;
      kind?: string;
      difficulty?: string;
      published?: boolean;
      answersPublished?: boolean;
      reviewPolicy?: string;
      releaseAt?: string | null;
      accessCode?: string | null;
    },
  ) {
    const existing = await this.db.exam.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Không tìm thấy đề thi.');
    const isAdmin = actorRoles.includes('ADMIN');
    if (!isAdmin && (existing.kind === 'OFFICIAL' || existing.kind === 'INTERNAL')) {
      throw new ForbiddenException(
        'Chỉ quản trị viên mới có quyền chỉnh sửa đề thi chính thức hoặc nội bộ.',
      );
    }
    if (!isAdmin && (existing.published || existing.lifecycleStatus !== 'DRAFT')) {
      throw new ForbiddenException(
        'Chỉ quản trị viên mới có quyền chỉnh sửa đề thi đã gửi duyệt hoặc đã phát hành.',
      );
    }
    if (!isAdmin && (input.kind === 'OFFICIAL' || input.kind === 'INTERNAL')) {
      throw new ForbiddenException(
        'Chỉ quản trị viên mới có quyền chuyển đề sang loại chính thức hoặc nội bộ.',
      );
    }
    if (
      !isAdmin &&
      (input.published !== undefined ||
        input.answersPublished !== undefined ||
        input.reviewPolicy !== undefined ||
        input.releaseAt !== undefined ||
        input.accessCode !== undefined)
    ) {
      throw new ForbiddenException(
        'Chỉ quản trị viên mới có quyền xuất bản, mở đáp án, thay đổi chính sách xem lại, hẹn giờ công bố hoặc đặt mã truy cập đề thi. Giáo viên vui lòng gửi đề sang bước Chờ duyệt.',
      );
    }
    const data: Prisma.ExamUpdateInput = {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.year !== undefined ? { year: input.year } : {}),
      ...(input.kind !== undefined ? { kind: input.kind } : {}),
      ...(input.difficulty !== undefined ? { difficulty: input.difficulty } : {}),
      ...(input.published !== undefined
        ? {
            published: input.published,
            lifecycleStatus: input.published ? 'PUBLISHED' : 'DRAFT',
            archivedAt: null,
          }
        : {}),
      ...(input.answersPublished !== undefined ? { answersPublished: input.answersPublished } : {}),
      ...(input.reviewPolicy !== undefined ? { reviewPolicy: input.reviewPolicy } : {}),
      ...(input.releaseAt !== undefined
        ? { releaseAt: input.releaseAt === null ? null : new Date(input.releaseAt) }
        : {}),
      ...(input.accessCode !== undefined
        ? { accessCode: input.accessCode?.trim() ? input.accessCode.trim().toUpperCase() : null }
        : {}),
    };
    const updated = await this.db.$transaction(async (tx) => {
      const exam = await tx.exam.update({ where: { id }, data });
      // Never write plaintext accessCode into AuditLog.metadata
      const { accessCode: _redacted, ...safeMeta } = input;
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_EXAM_UPDATED',
          resourceId: id,
          metadata: {
            ...safeMeta,
            ...(input.accessCode !== undefined
              ? { accessCodeUpdated: true, hasAccessCode: Boolean(exam.accessCode) }
              : {}),
          },
        },
      });
      return exam;
    });
    return {
      id: updated.id,
      title: updated.title,
      published: updated.published,
      difficulty: updated.difficulty,
      accessCode: isAdmin ? (updated.accessCode ?? null) : null,
      releaseAt: updated.releaseAt?.toISOString() ?? null,
      examEnded: updated.releaseAt !== null && updated.releaseAt.getTime() <= Date.now(),
      updatedAt: updated.updatedAt.toISOString(),
    };
  }

  private async buildAttemptsScopeWhere(
    actorId: string,
    actorRoles: string[],
    examId?: string,
    q?: string,
  ): Promise<Prisma.ExamAttemptWhereInput | null> {
    const isAdmin = actorRoles.includes('ADMIN');
    let scopeWhere: Prisma.ExamAttemptWhereInput = {
      isPreview: false,
      user: { NOT: { roles: { hasSome: ['ADMIN', 'TEACHER'] } } },
    };
    if (!isAdmin) {
      const teacherWhere = await this.teacherScopedAttemptWhere(actorId);
      if (!teacherWhere) return null;
      scopeWhere = teacherWhere;
    }
    const andParts: Prisma.ExamAttemptWhereInput[] = [scopeWhere];
    if (examId) {
      andParts.push({ version: { examId } });
    }
    const qTrim = q?.trim();
    if (qTrim) {
      andParts.push({
        user: {
          OR: [
            { fullName: { contains: qTrim, mode: 'insensitive' } },
            { username: { contains: qTrim, mode: 'insensitive' } },
            { className: { contains: qTrim, mode: 'insensitive' } },
          ],
        },
      });
    }
    return andParts.length === 1 ? scopeWhere : { AND: andParts };
  }

  async getAttemptStats(actorId: string, actorRoles: string[]) {
    const baseWhere = await this.buildAttemptsScopeWhere(actorId, actorRoles);
    if (!baseWhere) {
      return { pendingManualCount: 0, totalCount: 0 };
    }
    const [pendingManualCount, totalCount] = await Promise.all([
      this.db.examAttempt.count({
        where: {
          AND: [baseWhere, { status: { not: 'IN_PROGRESS' } }, { pendingManual: true }],
        },
      }),
      this.db.examAttempt.count({ where: baseWhere }),
    ]);
    return { pendingManualCount, totalCount };
  }

  async listAttempts(
    query: {
      page: number;
      pageSize: number;
      filter: 'ALL' | 'PENDING' | 'GRADED' | 'IN_PROGRESS';
      examId?: string;
      q?: string;
    },
    actorId: string,
    actorRoles: string[],
  ) {
    const page = Math.max(1, query.page);
    const pageSize = Math.max(1, Math.min(query.pageSize, 200));
    const filter = query.filter ?? 'ALL';
    const baseWhere = await this.buildAttemptsScopeWhere(
      actorId,
      actorRoles,
      query.examId,
      query.q,
    );
    if (!baseWhere) {
      return {
        items: [],
        total: 0,
        page,
        pageSize,
        stats: { pendingCount: 0, gradedCount: 0, inProgressCount: 0, totalCount: 0 },
      };
    }

    const pendingWhere: Prisma.ExamAttemptWhereInput = {
      AND: [baseWhere, { status: { not: 'IN_PROGRESS' } }, { pendingManual: true }],
    };
    const inProgressWhere: Prisma.ExamAttemptWhereInput = {
      AND: [baseWhere, { status: 'IN_PROGRESS' }],
    };
    const gradedWhere: Prisma.ExamAttemptWhereInput = {
      AND: [baseWhere, { status: { not: 'IN_PROGRESS' } }, { pendingManual: false }],
    };

    const queryWhere =
      filter === 'PENDING'
        ? pendingWhere
        : filter === 'GRADED'
          ? gradedWhere
          : filter === 'IN_PROGRESS'
            ? inProgressWhere
            : baseWhere;

    const orderBy: Prisma.ExamAttemptOrderByWithRelationInput[] =
      filter === 'PENDING'
        ? [{ submittedAt: 'asc' }, { startedAt: 'asc' }]
        : [{ startedAt: 'desc' }];

    const [attempts, totalCount, pendingCount, inProgressCount] = await Promise.all([
      this.db.examAttempt.findMany({
        where: queryWhere,
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true,
          mode: true,
          status: true,
          startedAt: true,
          submittedAt: true,
          pendingManual: true,
          grade: true,
          user: { select: { username: true, fullName: true, className: true } },
          version: {
            select: {
              maxPoints: true,
              exam: { select: { id: true, title: true, typeCode: true } },
            },
          },
        },
      }),
      this.db.examAttempt.count({ where: baseWhere }),
      this.db.examAttempt.count({ where: pendingWhere }),
      this.db.examAttempt.count({ where: inProgressWhere }),
    ]);
    const gradedCount = Math.max(0, totalCount - pendingCount - inProgressCount);
    const filteredTotal =
      filter === 'PENDING'
        ? pendingCount
        : filter === 'GRADED'
          ? gradedCount
          : filter === 'IN_PROGRESS'
            ? inProgressCount
            : totalCount;

    return {
      stats: { pendingCount, gradedCount, inProgressCount, totalCount },
      total: filteredTotal,
      page,
      pageSize,
      items: attempts.map((a) => {
        const grade = a.grade as {
          autoPoints?: number;
          totalPoints?: number | null;
          pendingManual?: boolean;
        } | null;
        return {
          id: a.id,
          username: a.user.username,
          fullName: a.user.fullName,
          className: a.user.className ?? '',
          examId: a.version.exam.id,
          examTitle: a.version.exam.title,
          typeCode: a.version.exam.typeCode,
          mode: a.mode,
          status: a.status,
          startedAt: a.startedAt.toISOString(),
          submittedAt: a.submittedAt?.toISOString() ?? null,
          autoPoints: grade?.autoPoints ?? null,
          totalPoints: grade?.totalPoints ?? null,
          pendingManual: a.pendingManual || Boolean(grade?.pendingManual),
          maxPoints: a.version.maxPoints,
        };
      }),
    };
  }

  async listQuestions(query: {
    type?: string;
    subject?: string;
    kind?: string;
    difficulty?: string;
    topic?: string;
    status?: 'ACTIVE' | 'ARCHIVED' | 'ALL';
    q?: string;
    page: number;
    pageSize: number;
  }) {
    const activeFilter =
      query.status === 'ARCHIVED'
        ? { active: false }
        : query.status === 'ALL'
          ? {}
          : { active: true };
    const where: Prisma.QuestionBankItemWhereInput = {
      ...activeFilter,
      ...(query.type ? { typeCode: query.type } : {}),
      ...(query.subject ? { subjectSlug: query.subject } : {}),
      ...(query.kind ? { kind: query.kind } : {}),
      ...difficultyWhere(query.difficulty),
      ...(query.topic ? { topic: { contains: query.topic, mode: 'insensitive' } } : {}),
    };

    const availabilityGroups = await this.db.questionBankItem.groupBy({
      by: ['kind'],
      where: {
        active: true,
        ...(query.type ? { typeCode: query.type } : {}),
        ...(query.subject ? { subjectSlug: query.subject } : {}),
        ...difficultyWhere(query.difficulty),
      },
      _count: { _all: true },
    });
    const availability: Record<string, number> = {};
    for (const row of availabilityGroups) {
      availability[row.kind] = row._count._all;
    }

    const qTrim = query.q?.trim();
    let total: number;
    let slice: Array<
      Prisma.QuestionBankItemGetPayload<{ include: { subject: { select: { name: true } } } }>
    >;

    if (!qTrim) {
      const [rows, cnt] = await Promise.all([
        this.db.questionBankItem.findMany({
          where,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
          include: { subject: { select: { name: true } } },
        }),
        this.db.questionBankItem.count({ where }),
      ]);
      slice = rows;
      total = cnt;
    } else {
      const conditions: Prisma.Sql[] = [];
      if (query.status === 'ARCHIVED') {
        conditions.push(Prisma.sql`"active" = false`);
      } else if (query.status !== 'ALL') {
        conditions.push(Prisma.sql`"active" = true`);
      }
      if (query.type) conditions.push(Prisma.sql`"typeCode" = ${query.type}`);
      if (query.subject) conditions.push(Prisma.sql`"subjectSlug" = ${query.subject}`);
      if (query.kind) conditions.push(Prisma.sql`"kind" = ${query.kind}`);
      if (query.difficulty && query.difficulty !== 'ALL') {
        if (query.difficulty === 'STANDARD' || query.difficulty === 'MEDIUM') {
          conditions.push(Prisma.sql`"difficulty" IN ('STANDARD', 'MEDIUM')`);
        } else {
          conditions.push(Prisma.sql`"difficulty" = ${query.difficulty}`);
        }
      }
      if (query.topic) {
        const topicPattern = `%${escapeLike(query.topic)}%`;
        conditions.push(Prisma.sql`"topic" ILIKE ${topicPattern} ESCAPE '!'`);
      }
      const qPattern = `%${escapeLike(qTrim)}%`;
      conditions.push(Prisma.sql`(
        COALESCE("prompt"->>'text', '') ILIKE ${qPattern} ESCAPE '!'
        OR "topic" ILIKE ${qPattern} ESCAPE '!'
        OR EXISTS (SELECT 1 FROM unnest("tags") AS tag WHERE tag ILIKE ${qPattern} ESCAPE '!')
      )`);
      const whereSql = Prisma.sql`WHERE ${Prisma.join(conditions, ' AND ')}`;
      const offset = (query.page - 1) * query.pageSize;

      const [idRows, countRows] = await Promise.all([
        this.db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT "id"
          FROM "QuestionBankItem"
          ${whereSql}
          ORDER BY "createdAt" DESC, "id" DESC
          LIMIT ${query.pageSize}
          OFFSET ${offset}
        `),
        this.db.$queryRaw<Array<{ cnt: bigint }>>(Prisma.sql`
          SELECT COUNT(*)::bigint AS cnt
          FROM "QuestionBankItem"
          ${whereSql}
        `),
      ]);
      total = Number(countRows[0]?.cnt ?? 0);
      const ids = idRows.map((r) => r.id);
      if (ids.length === 0) {
        slice = [];
      } else {
        const rows = await this.db.questionBankItem.findMany({
          where: { id: { in: ids } },
          include: { subject: { select: { name: true } } },
        });
        const byId = new Map(rows.map((r) => [r.id, r]));
        slice = ids.map((id) => byId.get(id)).filter((r): r is NonNullable<typeof r> => Boolean(r));
      }
    }

    return {
      items: slice.map((item) => ({
        id: item.id,
        typeCode: item.typeCode,
        subjectSlug: item.subjectSlug,
        subjectName: item.subject.name,
        kind: item.kind,
        difficulty: item.difficulty,
        topic: item.topic,
        tags: item.tags,
        prompt: item.prompt,
        statements: item.statements,
        options: item.options,
        items: item.items,
        input: item.input,
        maxPoints: item.maxPoints,
        solution: item.solution,
        active: item.active,
        createdById: item.createdById ?? null,
        createdAt: item.createdAt.toISOString(),
      })),
      total,
      page: query.page,
      pageSize: query.pageSize,
      availability,
    };
  }

  async createQuestion(actorId: string, input: BankQuestionInput) {
    assertValidBankQuestion(input);
    const subject = await this.db.subject.findUnique({ where: { slug: input.subjectSlug } });
    if (!subject) throw new BadRequestException(`Không tìm thấy môn học "${input.subjectSlug}".`);
    const typeCode = input.typeCode.toUpperCase();
    if (subject.typeCode !== typeCode) {
      throw new BadRequestException(
        `Môn học "${subject.name}" thuộc kỳ thi ${subject.typeCode}, không khớp loại đề ${typeCode}.`,
      );
    }
    const rule = getScoringRuleForExam(subject.typeCode, subject.slug);
    const defaultPts = defaultPointsForRule(
      input.kind,
      rule,
      input.statements?.length ?? input.items?.length ?? 4,
    );

    const created = await this.db.questionBankItem.create({
      data: {
        typeCode: subject.typeCode,
        subjectSlug: input.subjectSlug,
        kind: input.kind,
        difficulty: input.difficulty ?? 'STANDARD',
        topic: input.topic ?? '',
        tags: input.tags ?? [],
        prompt: json(input.prompt),
        statements: input.statements ? json(input.statements) : Prisma.JsonNull,
        options: input.options ? json(input.options) : Prisma.JsonNull,
        items: input.items ? json(input.items) : Prisma.JsonNull,
        input: input.input ? json(input.input) : Prisma.JsonNull,
        maxPoints: input.maxPoints ?? defaultPts,
        solution: json(input.solution),
        createdById: actorId,
      },
    });
    return { id: created.id, kind: created.kind, subjectSlug: created.subjectSlug };
  }

  async updateQuestion(
    actorId: string,
    actorRoles: string[],
    id: string,
    input: UpdateBankQuestionInput,
  ) {
    const existing = await this.db.questionBankItem.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Không tìm thấy câu hỏi.');
    if (!actorRoles.includes('ADMIN') && existing.createdById !== actorId) {
      throw new ForbiddenException('Giáo viên chỉ có quyền chỉnh sửa câu hỏi do chính mình tạo.');
    }

    const merged: BankQuestionInput = {
      typeCode: (input.typeCode ?? existing.typeCode).toUpperCase(),
      subjectSlug: input.subjectSlug ?? existing.subjectSlug,
      kind: (input.kind ?? existing.kind) as QuestionKind,
      difficulty: input.difficulty ?? existing.difficulty,
      topic: input.topic ?? existing.topic,
      tags: input.tags ?? existing.tags,
      prompt: input.prompt ?? (existing.prompt as unknown as RichContent),
      statements:
        input.statements === undefined
          ? ((existing.statements as unknown as RichContent[] | null) ?? undefined)
          : (input.statements ?? undefined),
      options:
        input.options === undefined
          ? ((existing.options as unknown as { id: string; content: RichContent }[] | null) ??
            undefined)
          : (input.options ?? undefined),
      items:
        input.items === undefined
          ? ((existing.items as unknown as RichContent[] | null) ?? undefined)
          : (input.items ?? undefined),
      input:
        input.input === undefined
          ? ((existing.input as unknown as {
              kind: 'TEXT' | 'NUMBER' | 'AUDIO';
              maxLength: number;
            } | null) ?? undefined)
          : (input.input ?? undefined),
      maxPoints: input.maxPoints ?? existing.maxPoints,
      solution: input.solution ?? (existing.solution as unknown as Solution),
    };

    const subject = await this.db.subject.findUnique({ where: { slug: merged.subjectSlug } });
    if (!subject) throw new BadRequestException(`Không tìm thấy môn học "${merged.subjectSlug}".`);
    if (subject.typeCode !== merged.typeCode) {
      throw new BadRequestException(
        `Môn học "${subject.name}" thuộc kỳ thi ${subject.typeCode}, không khớp loại đề ${merged.typeCode}.`,
      );
    }
    assertValidBankQuestion(merged);

    const updated = await this.db.$transaction(async (tx) => {
      const row = await tx.questionBankItem.update({
        where: { id },
        data: {
          typeCode: subject.typeCode,
          subjectSlug: merged.subjectSlug,
          kind: merged.kind,
          difficulty: merged.difficulty ?? 'STANDARD',
          topic: merged.topic ?? '',
          tags: merged.tags ?? [],
          prompt: json(merged.prompt),
          statements: merged.statements ? json(merged.statements) : Prisma.JsonNull,
          options: merged.options ? json(merged.options) : Prisma.JsonNull,
          items: merged.items ? json(merged.items) : Prisma.JsonNull,
          input: merged.input ? json(merged.input) : Prisma.JsonNull,
          maxPoints: merged.maxPoints ?? existing.maxPoints,
          solution: json(merged.solution),
        },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_QUESTION_UPDATED',
          resourceId: id,
          metadata: {
            subjectSlug: row.subjectSlug,
            kind: row.kind,
            difficulty: row.difficulty,
            topic: row.topic,
          },
        },
      });
      return row;
    });
    return {
      id: updated.id,
      typeCode: updated.typeCode,
      subjectSlug: updated.subjectSlug,
      kind: updated.kind,
      difficulty: updated.difficulty,
      topic: updated.topic,
      maxPoints: updated.maxPoints,
      updatedAt: updated.updatedAt.toISOString(),
    };
  }

  async bulkImportQuestions(actorId: string, items: BankQuestionInput[]) {
    if (!items.length) throw new BadRequestException('Danh sách câu hỏi trống.');
    items.forEach((item, idx) => assertValidBankQuestion(item, `Câu #${idx + 1}`));

    const slugs = [...new Set(items.map((i) => i.subjectSlug))];
    const subjectsFound = await this.db.subject.findMany({ where: { slug: { in: slugs } } });
    const subjectBySlug = new Map(subjectsFound.map((s) => [s.slug, s]));
    const rowsToCreate: Prisma.QuestionBankItemCreateManyInput[] = [];
    for (const [idx, item] of items.entries()) {
      const subj = subjectBySlug.get(item.subjectSlug);
      if (!subj) {
        throw new BadRequestException(
          `Câu #${idx + 1}: không tìm thấy môn học "${item.subjectSlug}".`,
        );
      }
      if (subj.typeCode !== item.typeCode.toUpperCase()) {
        throw new BadRequestException(
          `Câu #${idx + 1}: môn "${subj.name}" thuộc kỳ thi ${subj.typeCode}, không khớp ${item.typeCode}.`,
        );
      }
      const rule = getScoringRuleForExam(subj.typeCode, subj.slug);
      const defaultPts = defaultPointsForRule(
        item.kind,
        rule,
        item.statements?.length ?? item.items?.length ?? 4,
      );
      rowsToCreate.push({
        typeCode: subj.typeCode,
        subjectSlug: item.subjectSlug,
        kind: item.kind,
        difficulty: item.difficulty ?? 'STANDARD',
        topic: item.topic ?? '',
        tags: item.tags ?? [],
        prompt: json(item.prompt),
        statements: item.statements ? json(item.statements) : Prisma.JsonNull,
        options: item.options ? json(item.options) : Prisma.JsonNull,
        items: item.items ? json(item.items) : Prisma.JsonNull,
        input: item.input ? json(item.input) : Prisma.JsonNull,
        maxPoints: item.maxPoints ?? defaultPts,
        solution: json(item.solution),
        createdById: actorId,
      });
    }

    const imported = await this.db.$transaction(async (tx) => {
      const created = await tx.questionBankItem.createMany({ data: rowsToCreate });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_BANK_BULK_IMPORT',
          metadata: { count: created.count, subjects: slugs },
        },
      });
      return created.count;
    });
    return { imported };
  }

  async deleteQuestion(actorId: string, actorRoles: string[], id: string) {
    const existing = await this.db.questionBankItem.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Không tìm thấy câu hỏi.');
    if (!actorRoles.includes('ADMIN') && existing.createdById !== actorId) {
      throw new ForbiddenException('Giáo viên chỉ có quyền xóa câu hỏi do chính mình tạo.');
    }
    await this.db.$transaction([
      this.db.questionBankItem.update({ where: { id }, data: { active: false } }),
      this.db.auditLog.create({
        data: { userId: actorId, event: 'ADMIN_QUESTION_DELETED', resourceId: id },
      }),
    ]);
    return { deleted: true };
  }

  async syncBankFromExistingExams(actorId: string) {
    const exams = await this.db.exam.findMany({
      where: {
        published: true,
        lifecycleStatus: { not: 'ARCHIVED' },
        kind: { notIn: ['OFFICIAL', 'INTERNAL'] },
      },
      include: {
        versions: { orderBy: { version: 'desc' }, take: 1 },
      },
    });
    const existingItems = await this.db.questionBankItem.findMany({
      where: { active: true },
      select: { subjectSlug: true, kind: true, prompt: true },
    });
    const seen = new Set(
      existingItems.map(
        (x) =>
          `${x.subjectSlug}::${x.kind}::${((x.prompt as Partial<RichContent>)?.text ?? '').trim()}`,
      ),
    );

    let added = 0;
    let skipped = 0;

    await this.db.$transaction(
      async (tx) => {
        for (const exam of exams) {
          const v = exam.versions[0];
          if (!v) continue;
          const paper = v.paper as unknown as Paper;
          const answerKey = v.answerKey as unknown as AnswerKey;
          const allQuestions: Question[] = [
            ...paper.questions,
            ...(paper.sectioned?.branches.flatMap((b) => b.questions) ?? []),
          ];
          for (const q of allQuestions) {
            if (q.isPilot || !(q.maxPoints > 0)) {
              skipped++;
              continue;
            }
            const sol = answerKey[q.id];
            if (!sol || !validSolution(q, sol)) {
              skipped++;
              continue;
            }
            const key = `${exam.subjectSlug}::${q.kind}::${(q.prompt?.text ?? '').trim()}`;
            if (seen.has(key)) {
              skipped++;
              continue;
            }
            seen.add(key);
            await tx.questionBankItem.create({
              data: {
                typeCode: exam.typeCode,
                subjectSlug: exam.subjectSlug,
                kind: q.kind,
                difficulty:
                  exam.difficulty === 'MEDIUM' ? 'STANDARD' : exam.difficulty || 'STANDARD',
                topic: exam.title,
                tags: ['synced-from-exam'],
                prompt: json(q.prompt),
                statements: q.statements ? json(q.statements) : Prisma.JsonNull,
                options: q.options ? json(q.options) : Prisma.JsonNull,
                items: q.items ? json(q.items) : Prisma.JsonNull,
                input: q.input ? json(q.input) : Prisma.JsonNull,
                maxPoints: q.maxPoints,
                solution: json(sol),
                createdById: actorId,
              },
            });
            added++;
          }
        }
        await tx.auditLog.create({
          data: {
            userId: actorId,
            event: 'ADMIN_BANK_SYNCED_FROM_EXAMS',
            metadata: { added, skipped },
          },
        });
      },
      { timeout: 60000 },
    );

    return { added, skipped };
  }

  async importExam(actorId: string, actorRoles: string[], input: ImportExamInput) {
    const isAdmin = actorRoles.includes('ADMIN');
    if (!isAdmin && (input.kind === 'OFFICIAL' || input.kind === 'INTERNAL')) {
      throw new ForbiddenException(
        'Chỉ quản trị viên mới có quyền tạo đề thi chính thức hoặc nội bộ.',
      );
    }
    const published = isAdmin ? Boolean(input.published) : false;
    const subject = await this.db.subject.findUnique({ where: { slug: input.subjectSlug } });
    if (!subject) throw new BadRequestException(`Không tìm thấy môn học "${input.subjectSlug}".`);
    const typeCode = input.typeCode.toUpperCase();
    if (subject.typeCode !== typeCode) {
      throw new BadRequestException(
        `Môn học "${subject.name}" thuộc kỳ thi ${subject.typeCode}, không khớp loại đề ${typeCode}.`,
      );
    }

    const scoringRule = getScoringRuleForExam(subject.typeCode, subject.slug);
    let paper: Paper;
    let answerKey: AnswerKey;
    const perQuestionMeta = new Map<string, { topic?: string; difficulty?: string }>();

    if (input.paper && input.answerKey) {
      paper = input.paper;
      answerKey = input.answerKey;
      if (!Array.isArray(paper.questions) || !paper.questions.length) {
        throw new BadRequestException('Đề thi phải có ít nhất 1 câu hỏi.');
      }
      if (!Array.isArray(paper.sections)) paper.sections = [];
      if (!Array.isArray(paper.passages)) paper.passages = [];
      const integrity = validatePaperIntegrity(paper);
      if (!integrity.valid) {
        throw new BadRequestException(`Cấu trúc đề thi không hợp lệ: ${integrity.errors[0]}`);
      }
      const allPaperQuestions: Question[] = [
        ...paper.questions,
        ...(paper.sectioned?.branches.flatMap((b) => b.questions) ?? []),
      ];
      for (const q of allPaperQuestions) {
        if (!answerKey[q.id] || !validSolution(q, answerKey[q.id])) {
          throw new BadRequestException(`Đáp án câu ${q.number} (${q.id}) không hợp lệ.`);
        }
      }
    } else if (input.questions?.length) {
      const sectionsMap = new Map<number, Section>();
      const builtQuestions: Question[] = [];
      const builtKey: AnswerKey = {};

      input.questions.forEach((raw, idx) => {
        const num = idx + 1;
        const secId = raw.section ?? 1;
        const qId = `q-${num}`;
        const maxPoints =
          raw.maxPoints ??
          defaultPointsForRule(
            raw.kind,
            scoringRule,
            raw.statements?.length ?? raw.items?.length ?? 4,
          );
        assertValidBankQuestion(
          {
            typeCode: subject.typeCode,
            subjectSlug: input.subjectSlug,
            kind: raw.kind,
            prompt: raw.prompt,
            statements: raw.statements,
            options: raw.options,
            items: raw.items,
            input: raw.input,
            maxPoints,
            solution: raw.solution,
          },
          `Câu #${num}`,
        );
        const q: Question = {
          id: qId,
          number: num,
          section: secId,
          kind: raw.kind,
          prompt: raw.prompt,
          ...(raw.groupId ? { groupId: raw.groupId } : {}),
          ...(raw.statements ? { statements: raw.statements } : {}),
          ...(raw.options ? { options: raw.options } : {}),
          ...(raw.items ? { items: raw.items } : {}),
          ...(raw.input ? { input: raw.input } : {}),
          maxPoints,
        };
        builtQuestions.push(q);
        builtKey[qId] = raw.solution;
        perQuestionMeta.set(qId, { topic: raw.topic, difficulty: raw.difficulty });

        const existingSec = sectionsMap.get(secId);
        if (existingSec) {
          existingSec.maxPoints = round2(existingSec.maxPoints + maxPoints);
        } else {
          const customSec = input.sections?.find((s) => s.id === secId);
          sectionsMap.set(secId, {
            id: secId,
            title: customSec?.title ?? KIND_DEFAULT_TITLE[raw.kind].title,
            instruction: customSec?.instruction ?? KIND_DEFAULT_TITLE[raw.kind].instruction,
            maxPoints: round2(maxPoints),
          });
        }
      });

      paper = {
        questions: builtQuestions,
        passages: input.passages ?? [],
        sections: [...sectionsMap.values()].sort((a, b) => a.id - b.id),
      };
      answerKey = builtKey;
      const integrity = validatePaperIntegrity(paper);
      if (!integrity.valid) {
        throw new BadRequestException(`Cấu trúc đề thi không hợp lệ: ${integrity.errors[0]}`);
      }
    } else {
      throw new BadRequestException(
        'Cần cung cấp danh sách câu hỏi (questions) hoặc đầy đủ (paper + answerKey).',
      );
    }

    const totalPoints = round2(
      [...paper.questions, ...(paper.sectioned?.branches[0]?.questions ?? [])].reduce(
        (s, q) => s + (q.isPilot ? 0 : q.maxPoints),
        0,
      ),
    );

    const bankRowsToCreate: Prisma.QuestionBankItemCreateManyInput[] = [];
    if (
      Boolean(input.alsoSaveToBank) &&
      published &&
      input.kind !== 'OFFICIAL' &&
      input.kind !== 'INTERNAL'
    ) {
      for (const q of paper.questions) {
        if (q.isPilot || !(q.maxPoints > 0)) continue;
        const sol = answerKey[q.id];
        if (!sol) continue;
        const qMeta = perQuestionMeta.get(q.id);
        bankRowsToCreate.push({
          typeCode: subject.typeCode,
          subjectSlug: input.subjectSlug,
          kind: q.kind,
          difficulty: qMeta?.difficulty || input.difficulty,
          topic: qMeta?.topic?.trim() || input.title,
          tags: ['imported-exam'],
          prompt: json(q.prompt),
          statements: q.statements ? json(q.statements) : Prisma.JsonNull,
          options: q.options ? json(q.options) : Prisma.JsonNull,
          items: q.items ? json(q.items) : Prisma.JsonNull,
          input: q.input ? json(q.input) : Prisma.JsonNull,
          maxPoints: q.maxPoints,
          solution: json(sol),
          createdById: actorId,
        });
      }
    }

    const created = await this.db.$transaction(async (tx) => {
      const exam = await tx.exam.create({
        data: {
          typeCode: subject.typeCode,
          subjectSlug: input.subjectSlug,
          title: input.title,
          year: input.year,
          kind: input.kind,
          difficulty: input.difficulty,
          published,
          lifecycleStatus: published ? 'PUBLISHED' : 'DRAFT',
          reviewPolicy: input.reviewPolicy ?? 'AFTER_SUBMISSION',
        },
      });
      const uiVersion = getExamType(subject.typeCode)?.uiVersion ?? '2026-reference-v1';
      const version = await tx.examVersion.create({
        data: {
          examId: exam.id,
          version: 1,
          structureVersion: '2026-reference-v1',
          uiVersion,
          minutes: input.minutes,
          maxPoints: totalPoints,
          source: input.source?.trim() || 'Nhập từ trang Quản trị',
          description:
            input.description?.trim() ||
            `Đề thi gồm ${paper.questions.length} câu hỏi (${totalPoints} điểm), nhập bởi quản trị viên.`,
          paper: json(paper),
          answerKey: json(answerKey),
          scoringRule: json(scoringRule),
        },
      });

      let savedToBank = 0;
      if (bankRowsToCreate.length > 0) {
        const res = await tx.questionBankItem.createMany({ data: bankRowsToCreate });
        savedToBank = res.count;
      }

      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_EXAM_IMPORTED',
          resourceId: exam.id,
          metadata: {
            title: exam.title,
            questionCount: paper.questions.length,
            savedToBank,
            published: exam.published,
          },
        },
      });

      return { exam, version, savedToBank };
    });

    return {
      id: created.exam.id,
      versionId: created.version.id,
      title: created.exam.title,
      questionCount: paper.questions.length,
      maxPoints: totalPoints,
      savedToBank: created.savedToBank,
      published: created.exam.published,
    };
  }

  async generateRandomExam(actorId: string, actorRoles: string[], input: GenerateExamInput) {
    const isAdmin = actorRoles.includes('ADMIN');
    const published = isAdmin ? Boolean(input.published) : false;
    const variantCount = Math.max(1, Math.min(24, Math.floor(input.variantCount ?? 1)));
    const variantMode = input.variantMode ?? 'SAME_QUESTIONS';
    const shuffleOpts = input.shuffleOptions ?? variantCount > 1;
    const startCode = Math.max(1, Math.floor(input.startCode ?? 101));
    const seed = input.seed?.trim() || generateReadableSeed();
    const rng = createSeededRng(seed);
    const subject = await this.db.subject.findUnique({ where: { slug: input.subjectSlug } });
    if (!subject) throw new BadRequestException(`Không tìm thấy môn học "${input.subjectSlug}".`);
    const typeCode = input.typeCode.toUpperCase();
    if (subject.typeCode !== typeCode) {
      throw new BadRequestException(
        `Môn học "${subject.name}" thuộc kỳ thi ${subject.typeCode}, không khớp loại đề ${typeCode}.`,
      );
    }

    const activeRules = input.blueprint.filter((r) => r.count > 0);
    if (!activeRules.length) {
      throw new BadRequestException(
        'Ma trận sinh đề phải có ít nhất 1 dạng câu hỏi với số lượng > 0.',
      );
    }
    const totalRequested = activeRules.reduce((sum, r) => sum + r.count, 0);
    if (totalRequested > 200) {
      throw new BadRequestException('Tổng số câu hỏi sinh đề không được vượt quá 200 câu.');
    }

    const scoringRule = getScoringRuleForExam(subject.typeCode, subject.slug);

    // Fetch candidate IDs only per rule first, then sample most-constrained rules first
    const rulePools = await Promise.all(
      activeRules.map(async (rule, origIdx) => {
        const pool = await this.db.questionBankItem.findMany({
          where: {
            active: true,
            typeCode: subject.typeCode,
            subjectSlug: input.subjectSlug,
            kind: rule.kind,
            ...difficultyWhere(rule.difficulty),
            ...(rule.topic?.trim()
              ? { topic: { contains: rule.topic.trim(), mode: 'insensitive' } }
              : {}),
          },
          select: { id: true },
          orderBy: { id: 'asc' },
        });
        return { rule, origIdx, pool };
      }),
    );

    const orderedByConstraint = [...rulePools].sort(
      (a, b) => a.pool.length - a.rule.count - (b.pool.length - b.rule.count),
    );
    const usage = new Map<string, number>();

    // Chọn bộ câu cho 1 mã đề: ưu tiên câu ít được dùng nhất ở các mã đề trước (DISTINCT)
    const pickIdSet = (): Map<number, string[]> => {
      const chosenIds = new Set<string>();
      const result = new Map<number, string[]>();
      for (const entry of orderedByConstraint) {
        const available = entry.pool.filter((item) => !chosenIds.has(item.id));
        if (available.length < entry.rule.count) {
          throw new BadRequestException(
            `Không đủ câu hỏi dạng ${QUESTION_KIND_LABELS[entry.rule.kind]} trong ngân hàng cho môn ${subject.name}: cần ${entry.rule.count}, hiện có ${available.length}.`,
          );
        }
        const ranked = seededShuffle(available, rng).sort(
          (a, b) => (usage.get(a.id) ?? 0) - (usage.get(b.id) ?? 0),
        );
        const picked = ranked.slice(0, entry.rule.count).map((item) => item.id);
        for (const id of picked) {
          chosenIds.add(id);
          usage.set(id, (usage.get(id) ?? 0) + 1);
        }
        result.set(entry.origIdx, picked);
      }
      return result;
    };

    const baseIdPicks = pickIdSet();
    const variantIdPicks: Array<Map<number, string[]>> = [];
    for (let v = 0; v < variantCount; v++) {
      variantIdPicks.push(v === 0 || variantMode === 'SAME_QUESTIONS' ? baseIdPicks : pickIdSet());
    }

    // Fetch full rows ONLY for the chosen IDs
    const allChosenIds = [...usage.keys()];
    const fullRows = await this.db.questionBankItem.findMany({
      where: { id: { in: allChosenIds } },
    });
    const rowById = new Map(fullRows.map((row) => [row.id, row]));

    const variants: Array<{
      code: number;
      paper: Paper;
      answerKey: AnswerKey;
      totalPoints: number;
      questionCount: number;
    }> = [];

    for (let v = 0; v < variantCount; v++) {
      const idMap = variantIdPicks[v]!;
      const picks = new Map<number, (typeof fullRows)[number][]>();
      for (const [ruleIdx, ids] of idMap.entries()) {
        picks.set(
          ruleIdx,
          ids
            .map((id) => rowById.get(id))
            .filter((row): row is NonNullable<typeof row> => Boolean(row)),
        );
      }
      const built = this.buildGeneratedPaper(
        activeRules,
        picks,
        scoringRule,
        subject.typeCode,
        variantCount > 1 && v > 0,
        shuffleOpts,
        rng,
      );
      variants.push({ code: startCode + v, ...built });
    }

    const groupTag = variantCount > 1 ? `G${Date.now().toString(36).toUpperCase()}` : null;
    const blueprintSummary = activeRules.map((r) => ({ kind: r.kind, count: r.count }));
    const results = await this.db.$transaction(
      async (tx) => {
        const createdList = [];
        for (const variant of variants) {
          const title = variantCount > 1 ? `${input.title} – Mã đề ${variant.code}` : input.title;
          const created = await this.persistGeneratedExam(
            tx,
            actorId,
            input,
            published,
            subject,
            scoringRule,
            {
              title,
              paper: variant.paper,
              answerKey: variant.answerKey,
              totalPoints: variant.totalPoints,
              questionCount: variant.questionCount,
              variantCode: variantCount > 1 ? variant.code : null,
              groupTag,
              seed,
              blueprint: blueprintSummary,
            },
          );
          createdList.push({ ...created, variantCode: variantCount > 1 ? variant.code : null });
        }
        return createdList;
      },
      { timeout: 20_000 },
    );

    const first = results[0]!;
    const distinctQuestionCount = usage.size;
    return {
      id: first.id,
      versionId: first.versionId,
      title: variantCount > 1 ? input.title : first.title,
      questionCount: first.questionCount,
      maxPoints: first.maxPoints,
      published: first.published,
      seed,
      variantCount,
      variantMode,
      distinctQuestionCount,
      variants: results,
    };
  }

  private buildGeneratedPaper(
    activeRules: GenerateExamInput['blueprint'],
    picks: Map<
      number,
      Array<{
        kind: string;
        prompt: unknown;
        statements: unknown;
        options: unknown;
        items: unknown;
        input: unknown;
        solution: unknown;
        maxPoints: number;
      }>
    >,
    scoringRule: ReturnType<typeof getScoringRuleForExam>,
    typeCode: string,
    shuffleQuestionOrder: boolean,
    shuffleOptions: boolean,
    rng: () => number,
  ) {
    const sections: Section[] = [];
    const questions: Question[] = [];
    const answerKey: AnswerKey = {};
    let qNumber = 1;

    for (let idx = 0; idx < activeRules.length; idx++) {
      const rule = activeRules[idx]!;
      const sectionId = idx + 1;
      const rawPicked = picks.get(idx) ?? [];
      const picked = shuffleQuestionOrder ? seededShuffle(rawPicked, rng) : rawPicked;
      let sectionPoints = 0;

      for (const item of picked) {
        const qId = `gen-q-${qNumber}`;
        const ruleDefaultPts = defaultPointsForRule(
          rule.kind,
          scoringRule,
          Array.isArray(item.statements)
            ? item.statements.length
            : Array.isArray(item.items)
              ? item.items.length
              : 4,
        );
        const pts =
          rule.pointsPerQuestion ?? (typeCode === 'VSAT' ? item.maxPoints : ruleDefaultPts);
        sectionPoints = round2(sectionPoints + pts);

        let options = item.options as { id: string; content: RichContent }[] | null | undefined;
        let solution = item.solution as unknown as Solution;
        // Đảo phương án trắc nghiệm 4 lựa chọn, gán lại nhãn A/B/C/D và cập nhật đáp án
        if (
          shuffleOptions &&
          item.kind === 'SINGLE_CHOICE' &&
          Array.isArray(options) &&
          options.length > 1 &&
          solution &&
          typeof (solution as { value?: unknown }).value === 'string'
        ) {
          const letters = options.map((o) => o.id);
          const shuffled = seededShuffle(options, rng);
          const remap = new Map<string, string>();
          shuffled.forEach((o, i) => remap.set(o.id, letters[i]!));
          options = shuffled.map((o, i) => ({ ...o, id: letters[i]! }));
          const oldVal = (solution as { value: string }).value;
          solution = { ...solution, value: remap.get(oldVal) ?? oldVal } as Solution;
        }

        const q: Question = {
          id: qId,
          number: qNumber,
          section: sectionId,
          kind: item.kind as QuestionKind,
          prompt: item.prompt as unknown as RichContent,
          ...(item.statements ? { statements: item.statements as unknown as RichContent[] } : {}),
          ...(options ? { options } : {}),
          ...(item.items ? { items: item.items as unknown as RichContent[] } : {}),
          ...(item.input
            ? {
                input: item.input as unknown as {
                  kind: 'TEXT' | 'NUMBER' | 'AUDIO';
                  maxLength: number;
                },
              }
            : {}),
          maxPoints: pts,
        };
        questions.push(q);
        answerKey[qId] = solution;
        qNumber++;
      }

      const defaults = KIND_DEFAULT_TITLE[rule.kind];
      sections.push({
        id: sectionId,
        title: rule.sectionTitle?.trim() || defaults.title,
        instruction: rule.sectionInstruction?.trim() || defaults.instruction,
        maxPoints: round2(sectionPoints),
      });
    }

    const totalPoints = round2(questions.reduce((s, q) => s + q.maxPoints, 0));
    const paper: Paper = { questions, passages: [], sections };
    return { paper, answerKey, totalPoints, questionCount: questions.length };
  }

  private async persistGeneratedExam(
    tx: Prisma.TransactionClient,
    actorId: string,
    input: GenerateExamInput,
    published: boolean,
    subject: { typeCode: string },
    scoringRule: ReturnType<typeof getScoringRuleForExam>,
    data: {
      title: string;
      paper: Paper;
      answerKey: AnswerKey;
      totalPoints: number;
      questionCount: number;
      variantCode: number | null;
      groupTag: string | null;
      seed: string;
      blueprint: Array<{ kind: string; count: number }>;
    },
  ) {
    const { paper, answerKey, totalPoints } = data;
    const questions = paper.questions;
    const activeRules = data.blueprint;
    const exam = await tx.exam.create({
      data: {
        typeCode: subject.typeCode,
        subjectSlug: input.subjectSlug,
        title: data.title,
        year: input.year,
        kind: 'PRACTICE',
        difficulty: input.difficulty,
        published,
        lifecycleStatus: published ? 'PUBLISHED' : 'DRAFT',
        reviewPolicy: 'AFTER_SUBMISSION',
      },
    });
    const uiVersion = getExamType(subject.typeCode)?.uiVersion ?? '2026-reference-v1';
    const version = await tx.examVersion.create({
      data: {
        examId: exam.id,
        version: 1,
        structureVersion: '2026-reference-v1',
        uiVersion,
        minutes: input.minutes,
        maxPoints: totalPoints,
        source: 'Sinh ngẫu nhiên từ Ngân hàng câu hỏi',
        description:
          input.description?.trim() ||
          `Đề sinh ngẫu nhiên theo ma trận gồm ${questions.length} câu hỏi (${totalPoints} điểm).`,
        paper: json(paper),
        answerKey: json(answerKey),
        scoringRule: json(scoringRule),
      },
    });
    await tx.auditLog.create({
      data: {
        userId: actorId,
        event: 'ADMIN_EXAM_GENERATED',
        resourceId: exam.id,
        metadata: {
          title: exam.title,
          subjectSlug: input.subjectSlug,
          questionCount: questions.length,
          blueprint: activeRules,
          seed: data.seed,
          ...(data.variantCode ? { variantCode: data.variantCode, groupTag: data.groupTag } : {}),
        },
      },
    });

    return {
      id: exam.id,
      versionId: version.id,
      title: exam.title,
      questionCount: questions.length,
      maxPoints: totalPoints,
      published: exam.published,
    };
  }

  private async assertCanGradeAttempt(attemptId: string, actorId: string, actorRoles: string[]) {
    if (actorRoles.includes('ADMIN')) return;
    const teacherWhere = await this.teacherScopedAttemptWhere(actorId);
    if (!teacherWhere) {
      throw new ForbiddenException('Bạn không có quyền xem hoặc chấm bài làm này.');
    }
    const allowed = await this.db.examAttempt.findFirst({
      where: { id: attemptId, AND: [teacherWhere] },
      select: { id: true },
    });
    if (!allowed) {
      throw new ForbiddenException(
        'Giáo viên chỉ được chấm bài thuộc lớp học trực tuyến do mình phụ trách.',
      );
    }
  }

  async getAttemptForGrading(attemptId: string, actorId: string, actorRoles: string[]) {
    await this.assertCanGradeAttempt(attemptId, actorId, actorRoles);
    const attempt = await this.db.examAttempt.findUnique({
      where: { id: attemptId },
      include: {
        user: { select: { id: true, username: true, fullName: true, className: true } },
        version: {
          select: {
            paper: true,
            answerKey: true,
            maxPoints: true,
            exam: { select: { id: true, title: true, typeCode: true } },
          },
        },
      },
    });
    if (!attempt) throw new NotFoundException('Không tìm thấy lượt làm bài.');
    const rawPaper = attempt.version.paper as unknown as Paper;
    const activePaper = attempt.phase
      ? selectedPaper(rawPaper, attempt.phase as unknown as SectionPhase)
      : rawPaper;
    const answerKey = (attempt.version.answerKey ?? {}) as unknown as AnswerKey;
    const passageById = new Map((activePaper.passages ?? []).map((p) => [p.id, p]));
    const answers = (attempt.answers ?? {}) as Record<
      string,
      { value: unknown; flagged?: boolean }
    >;
    const grade = (attempt.grade ?? null) as (Grade & { gradeRevision?: number }) | null;

    const essayQuestions = (activePaper.questions ?? [])
      .filter((q) => q.kind === 'ESSAY' && !q.isPilot)
      .map((q) => {
        const ans = answers[q.id]?.value;
        const gq = grade?.questions?.find((item) => item.questionId === q.id);
        const linkedPassage = q.groupId ? (passageById.get(q.groupId) ?? null) : null;
        return {
          questionId: q.id,
          number: q.number,
          promptText: q.prompt?.text ?? '',
          prompt: q.prompt,
          passage: linkedPassage,
          markingGuide: answerKey[q.id]?.explanation ?? '',
          maxPoints: q.maxPoints,
          studentAnswer: typeof ans === 'string' ? ans : '',
          currentPoints: gq?.points ?? null,
          currentComment: gq?.comment ?? '',
          currentRubric: gq?.rubric ?? null,
        };
      });

    const objectiveSummary = (activePaper.questions ?? [])
      .filter((q) => q.kind !== 'ESSAY' && !q.isPilot)
      .map((q) => {
        const rawPrompt = (q.prompt?.text ?? '').replace(/\s+/g, ' ').trim();
        const promptExcerpt = rawPrompt.length > 160 ? `${rawPrompt.slice(0, 157)}...` : rawPrompt;
        const gq = grade?.questions?.find((item) => item.questionId === q.id);
        return {
          questionId: q.id,
          number: q.number,
          kind: q.kind,
          promptExcerpt,
          studentAnswerSummary: summarizeStudentAnswer(q, answers[q.id]?.value),
          points: gq?.points ?? null,
          maxPoints: q.maxPoints,
          correct: gq?.correct ?? null,
        };
      });

    const historyLogs = await this.db.auditLog.findMany({
      where: { resourceId: attemptId, event: 'ADMIN_ATTEMPT_GRADED' },
      orderBy: { createdAt: 'desc' },
      take: 20,
      include: { user: { select: { username: true, fullName: true } } },
    });

    const gradeRevision =
      typeof grade?.gradeRevision === 'number' &&
      Number.isInteger(grade.gradeRevision) &&
      grade.gradeRevision >= 0
        ? grade.gradeRevision
        : historyLogs.length < 20
          ? historyLogs.length
          : await this.db.auditLog.count({
              where: { resourceId: attemptId, event: 'ADMIN_ATTEMPT_GRADED' },
            });

    return {
      id: attempt.id,
      status: attempt.status,
      startedAt: attempt.startedAt.toISOString(),
      submittedAt: attempt.submittedAt?.toISOString() ?? null,
      student: {
        username: attempt.user.username,
        fullName: attempt.user.fullName,
        className: attempt.user.className ?? '',
      },
      exam: {
        id: attempt.version.exam.id,
        title: attempt.version.exam.title,
        typeCode: attempt.version.exam.typeCode,
      },
      grade,
      gradeRevision,
      maxPoints: attempt.version.maxPoints,
      essayQuestions,
      objectiveSummary,
      gradingHistory: historyLogs.map((log) => {
        const meta = (log.metadata ?? {}) as {
          previousTotalPoints?: number | null;
          totalPoints?: number | null;
          scores?: Record<string, number>;
          previousScores?: Record<string, number | null>;
          rubrics?: Record<string, unknown>;
          rubricChanged?: boolean;
          reason?: string;
        };
        const rubricChanged =
          typeof meta.rubricChanged === 'boolean'
            ? meta.rubricChanged
            : Boolean(meta.rubrics && Object.keys(meta.rubrics).length > 0);
        return {
          id: log.id,
          actor: log.user ? `${log.user.fullName} (${log.user.username})` : 'Hệ thống',
          createdAt: log.createdAt.toISOString(),
          previousTotalPoints: meta.previousTotalPoints ?? null,
          totalPoints: meta.totalPoints ?? null,
          scores: meta.scores ?? {},
          previousScores: meta.previousScores ?? {},
          rubricChanged,
          reason: meta.reason ?? '',
        };
      }),
    };
  }

  async gradeAttemptManual(
    actorId: string,
    actorRoles: string[],
    attemptId: string,
    scores: Record<string, number>,
    comments: Record<string, string> = {},
    rubrics: Record<string, ManualRubricInput | null> = {},
    reason?: string,
    expectedRevision?: number,
  ) {
    if (!Object.keys(scores).length) {
      throw new BadRequestException('Cần nhập điểm cho ít nhất một câu tự luận.');
    }
    await this.assertCanGradeAttempt(attemptId, actorId, actorRoles);

    return this.db.$transaction(async (tx) => {
      // Serialize concurrent manual grading writes on the same attempt
      await tx.$queryRaw`SELECT "id" FROM "ExamAttempt" WHERE "id" = ${attemptId} FOR UPDATE`;
      const attempt = await tx.examAttempt.findUnique({
        where: { id: attemptId },
        include: {
          version: {
            select: {
              paper: true,
              exam: { select: { id: true, title: true, typeCode: true } },
            },
          },
        },
      });
      if (!attempt) throw new NotFoundException('Không tìm thấy lượt làm bài.');
      if (attempt.status === 'IN_PROGRESS') {
        throw new BadRequestException('Chỉ chấm điểm sau khi học sinh đã nộp bài.');
      }
      const grade = attempt.grade as (Grade & { gradeRevision?: number }) | null;
      if (!grade || !Array.isArray(grade.questions)) {
        throw new BadRequestException('Bài làm chưa có dữ liệu điểm để chấm tự luận.');
      }

      const currentGradeRevision =
        typeof grade.gradeRevision === 'number' &&
        Number.isInteger(grade.gradeRevision) &&
        grade.gradeRevision >= 0
          ? grade.gradeRevision
          : await tx.auditLog.count({
              where: { resourceId: attemptId, event: 'ADMIN_ATTEMPT_GRADED' },
            });
      if (expectedRevision !== undefined && expectedRevision !== currentGradeRevision) {
        throw new ConflictException(
          'Bài làm này vừa được người khác chấm điểm. Vui lòng tải lại trước khi lưu.',
        );
      }
      const nextGradeRevision = currentGradeRevision + 1;

      const rawPaper = attempt.version.paper as unknown as Paper;
      const activePaper = attempt.phase
        ? selectedPaper(rawPaper, attempt.phase as unknown as SectionPhase)
        : rawPaper;
      const essayMap = new Map(
        (activePaper.questions ?? [])
          .filter((q) => q.kind === 'ESSAY' && !q.isPilot)
          .map((q) => [q.id, q]),
      );

      const roundedScores: Record<string, number> = {};
      for (const [qId, val] of Object.entries(scores)) {
        const q = essayMap.get(qId);
        if (!q) {
          throw new BadRequestException(
            `Câu hỏi "${qId}" không phải câu tự luận tính điểm của đề này.`,
          );
        }
        if (!Number.isFinite(val) || val < 0 || val > q.maxPoints) {
          throw new BadRequestException(
            `Điểm câu ${q.number} phải nằm trong khoảng từ 0 đến ${q.maxPoints}.`,
          );
        }
        roundedScores[qId] = round2(val);
      }
      for (const qId of Object.keys(comments)) {
        if (!essayMap.has(qId)) {
          throw new BadRequestException(
            `Câu hỏi "${qId}" không phải câu tự luận tính điểm của đề này.`,
          );
        }
      }
      const canonicalRubrics: Record<string, EssayRubricRecord | null> = {};
      for (const [qId, rb] of Object.entries(rubrics)) {
        const q = essayMap.get(qId);
        if (!q) {
          throw new BadRequestException(
            `Câu hỏi "${qId}" không phải câu tự luận tính điểm của đề này.`,
          );
        }
        if (rb === null) {
          canonicalRubrics[qId] = null;
          continue;
        }
        if (!Object.prototype.hasOwnProperty.call(roundedScores, qId)) {
          throw new BadRequestException(
            `Cần gửi kèm điểm tổng cho Câu ${q.number} khi chấm theo bảng tiêu chí.`,
          );
        }
        canonicalRubrics[qId] = validateAndCanonicalizeRubric(q, rb, roundedScores[qId]!);
      }

      const previousScores: Record<string, number | null> = {};
      for (const qId of Object.keys(roundedScores)) {
        const prev = grade.questions.find((gq) => gq.questionId === qId);
        previousScores[qId] = prev?.points ?? null;
      }
      const previousTotalPoints = grade.totalPoints;
      const wasPending = Boolean(grade.pendingManual);

      const nextQuestions = grade.questions.map((gq) => {
        const hasScore = Object.prototype.hasOwnProperty.call(roundedScores, gq.questionId);
        const hasComment = Object.prototype.hasOwnProperty.call(comments, gq.questionId);
        const hasRubric = Object.prototype.hasOwnProperty.call(canonicalRubrics, gq.questionId);
        if (!hasScore && !hasComment && !hasRubric) return gq;
        const nextItem = { ...gq };
        if (hasScore) {
          const pts = roundedScores[gq.questionId]!;
          nextItem.points = pts;
          nextItem.correct = gq.maxPoints > 0 && Math.abs(pts - gq.maxPoints) <= 1e-6;
        }
        if (hasComment) {
          const trimmed = (comments[gq.questionId] ?? '').trim();
          if (trimmed) {
            nextItem.comment = trimmed;
          } else {
            delete nextItem.comment;
          }
        }
        if (hasRubric) {
          const rb = canonicalRubrics[gq.questionId];
          if (rb) {
            nextItem.rubric = rb;
          } else {
            delete nextItem.rubric;
          }
        } else if (hasScore) {
          // Clear stale rubric if score is updated without a matching rubric
          delete nextItem.rubric;
        }
        return nextItem;
      });

      const rubricChanged = Object.keys(roundedScores).some((qId) => {
        const prevItem = grade.questions.find((gq) => gq.questionId === qId);
        const nextItem = nextQuestions.find((gq) => gq.questionId === qId);
        return (
          JSON.stringify(prevItem?.rubric ?? null) !== JSON.stringify(nextItem?.rubric ?? null)
        );
      });

      const pendingManual = nextQuestions.some((gq) => gq.points === null);
      const totalSum = round2(nextQuestions.reduce((sum, gq) => sum + (gq.points ?? 0), 0));
      // Preserve canonical Grade['sections'] schema ({ id, points, maxPoints, pendingManual })
      const nextSections = sectionTotals({ questions: nextQuestions }, activePaper);

      const nextGrade: Grade & { gradeRevision: number } = {
        ...grade,
        questions: nextQuestions,
        sections: nextSections.length ? nextSections : grade.sections,
        pendingManual,
        totalPoints: pendingManual ? null : totalSum,
        gradeRevision: nextGradeRevision,
      };

      await tx.examAttempt.update({
        where: { id: attemptId },
        data: {
          grade: json(nextGrade),
          pendingManual: nextGrade.pendingManual,
        },
      });
      const commentedCount = Object.values(comments).filter((c) => c.trim().length > 0).length;
      const trimmedReason = reason?.trim() || undefined;
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_ATTEMPT_GRADED',
          resourceId: attemptId,
          metadata: json({
            previousScores,
            scores: roundedScores,
            rubrics: canonicalRubrics,
            rubricChanged,
            previousTotalPoints,
            commentedCount,
            totalPoints: nextGrade.totalPoints,
            pendingManual,
            gradeRevision: nextGradeRevision,
            ...(trimmedReason ? { reason: trimmedReason } : {}),
          }),
        },
      });

      const totalChanged =
        previousTotalPoints === null || nextGrade.totalPoints === null
          ? previousTotalPoints !== nextGrade.totalPoints
          : Math.abs(nextGrade.totalPoints - previousTotalPoints) > 1e-6;

      if (!pendingManual && (wasPending || totalChanged)) {
        const typeSlug = attempt.version.exam.typeCode.toLowerCase();
        await tx.notification.create({
          data: {
            userId: attempt.userId,
            type: 'ESSAY_GRADED',
            title: wasPending
              ? 'Bài tự luận của bạn đã được chấm điểm'
              : 'Điểm bài tự luận của bạn đã được cập nhật',
            body: `Tổng điểm đạt được: ${nextGrade.totalPoints ?? 0} điểm. Bấm để xem chi tiết tiêu chí chấm điểm và nhận xét của giáo viên.`,
            href: `/${typeSlug}/results/${attemptId}`,
          },
        });
      }

      return { id: attemptId, grade: nextGrade, gradeRevision: nextGradeRevision };
    });
  }

  async unlinkUserGoogle(actorId: string, actorRoles: string[], targetUserId: string) {
    if (!actorRoles.includes('ADMIN')) {
      throw new ForbiddenException('Chỉ quản trị viên mới có quyền gỡ liên kết tài khoản Google.');
    }
    const target = await this.db.user.findUnique({
      where: { id: targetUserId },
      select: { id: true, username: true, roles: true, googleEmail: true },
    });
    if (!target) throw new NotFoundException('Không tìm thấy tài khoản.');
    await this.db.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: targetUserId },
        data: {
          googleAccountId: null,
          googleEmail: null,
          googleLinkedAt: null,
          googleMeetUserId: null,
        },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_USER_GOOGLE_UNLINKED',
          resourceId: targetUserId,
          metadata: { username: target.username, previousEmail: target.googleEmail },
        },
      });
    });

    if (this.google) {
      try {
        const [mRows, tRows] = await Promise.all([
          this.db.onlineClassMember.findMany({
            where: { userId: targetUserId },
            select: { classId: true },
          }),
          this.db.onlineClassTeacher.findMany({
            where: { userId: targetUserId },
            select: { classId: true },
          }),
        ]);
        const affectedClassIds = Array.from(
          new Set([...mRows.map((r) => r.classId), ...tRows.map((r) => r.classId)]),
        );
        for (const cid of affectedClassIds) {
          await this.google.reconcileClassGoogleAccessNow(actorId, cid);
        }
      } catch {
        // Best-effort immediate revocation; DB google unlink already persisted
      }
    }
    return { unlinked: true };
  }

  async cloneQuestion(actorId: string, id: string) {
    const src = await this.db.questionBankItem.findUnique({ where: { id } });
    if (!src) throw new NotFoundException('Không tìm thấy câu hỏi trong ngân hàng.');
    const created = await this.db.$transaction(async (tx) => {
      const copy = await tx.questionBankItem.create({
        data: {
          typeCode: src.typeCode,
          subjectSlug: src.subjectSlug,
          kind: src.kind,
          difficulty: src.difficulty,
          topic: src.topic ? `${src.topic} (Bản sao)` : 'Bản sao',
          tags: src.tags,
          prompt: src.prompt as Prisma.InputJsonValue,
          statements:
            src.statements === null ? Prisma.JsonNull : (src.statements as Prisma.InputJsonValue),
          options: src.options === null ? Prisma.JsonNull : (src.options as Prisma.InputJsonValue),
          items: src.items === null ? Prisma.JsonNull : (src.items as Prisma.InputJsonValue),
          input: src.input === null ? Prisma.JsonNull : (src.input as Prisma.InputJsonValue),
          maxPoints: src.maxPoints,
          solution: src.solution as Prisma.InputJsonValue,
          active: true,
          createdById: actorId,
        },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_QUESTION_CLONED',
          resourceId: copy.id,
          metadata: { sourceId: src.id, subjectSlug: src.subjectSlug, kind: src.kind },
        },
      });
      return copy;
    });
    return { id: created.id, topic: created.topic };
  }

  async restoreQuestion(actorId: string, actorRoles: string[], id: string) {
    const existing = await this.db.questionBankItem.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Không tìm thấy câu hỏi.');
    if (!actorRoles.includes('ADMIN') && existing.createdById !== actorId) {
      throw new ForbiddenException('Giáo viên chỉ có quyền khôi phục câu hỏi do chính mình tạo.');
    }
    await this.db.$transaction(async (tx) => {
      await tx.questionBankItem.update({ where: { id }, data: { active: true } });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_QUESTION_RESTORED',
          resourceId: id,
          metadata: { subjectSlug: existing.subjectSlug, kind: existing.kind },
        },
      });
    });
    return { restored: true, id };
  }

  async exportAttemptsCsv(
    actorId: string,
    actorRoles: string[],
    filter: 'ALL' | 'PENDING' | 'GRADED' | 'IN_PROGRESS' = 'ALL',
    examId?: string,
    q?: string,
  ) {
    const headers = [
      'Họ và tên',
      'Tên đăng nhập',
      'Lớp',
      'Đề thi',
      'Loại kỳ thi',
      'Chế độ',
      'Trạng thái',
      'Điểm trắc nghiệm',
      'Điểm tự luận',
      'Tổng điểm',
      'Điểm tối đa',
      'Chờ chấm tự luận',
      'Mức tiêu chí',
      'Nhận xét giáo viên',
      'Thời gian bắt đầu',
      'Thời gian nộp',
    ];

    const baseWhere = await this.buildAttemptsScopeWhere(actorId, actorRoles, examId, q);
    if (!baseWhere) {
      await this.db.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_ATTEMPTS_EXPORTED',
          metadata: { filter, examId: examId ?? null, q: q ?? null, rowCount: 0, truncated: false },
        },
      });
      return buildCsvDocument(headers, []);
    }

    const queryWhere: Prisma.ExamAttemptWhereInput =
      filter === 'PENDING'
        ? { AND: [baseWhere, { status: { not: 'IN_PROGRESS' } }, { pendingManual: true }] }
        : filter === 'GRADED'
          ? { AND: [baseWhere, { status: { not: 'IN_PROGRESS' } }, { pendingManual: false }] }
          : filter === 'IN_PROGRESS'
            ? { AND: [baseWhere, { status: 'IN_PROGRESS' }] }
            : baseWhere;

    const orderBy: Prisma.ExamAttemptOrderByWithRelationInput[] =
      filter === 'PENDING'
        ? [{ submittedAt: 'asc' }, { id: 'asc' }]
        : [{ startedAt: 'desc' }, { id: 'desc' }];

    const MAX_EXPORT = 5000;
    const CHUNK_SIZE = 250;
    type ExportAttemptRow = {
      id: string;
      versionId: string;
      mode: string;
      status: string;
      startedAt: Date;
      submittedAt: Date | null;
      pendingManual: boolean;
      grade: Prisma.JsonValue;
      user: { username: string; fullName: string; className: string | null };
      version: {
        maxPoints: number;
        exam: { id: string; title: string; typeCode: string };
      };
    };

    const collected: ExportAttemptRow[] = [];
    let cursorId: string | undefined;
    let truncated = false;

    while (collected.length < MAX_EXPORT) {
      const remaining = MAX_EXPORT - collected.length;
      const take = Math.min(CHUNK_SIZE, remaining);
      const chunk = await this.db.examAttempt.findMany({
        where: queryWhere,
        orderBy,
        take,
        ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
        select: {
          id: true,
          versionId: true,
          mode: true,
          status: true,
          startedAt: true,
          submittedAt: true,
          pendingManual: true,
          grade: true,
          user: { select: { username: true, fullName: true, className: true } },
          version: {
            select: {
              maxPoints: true,
              exam: { select: { id: true, title: true, typeCode: true } },
            },
          },
        },
      });
      if (chunk.length === 0) break;
      collected.push(...chunk);
      cursorId = chunk[chunk.length - 1]!.id;
      if (chunk.length < take) break;
      if (collected.length >= MAX_EXPORT) {
        const extra = await this.db.examAttempt.findFirst({
          where: queryWhere,
          orderBy,
          cursor: { id: cursorId },
          skip: 1,
          select: { id: true },
        });
        truncated = Boolean(extra);
        break;
      }
    }

    const versionIds = [...new Set(collected.map((a) => a.versionId))];
    const essayIdsByVersion = new Map<string, Set<string>>();
    if (versionIds.length > 0) {
      const essayMetaRows = await this.db.$queryRaw<
        Array<{ versionId: string; questionId: string }>
      >(
        Prisma.sql`
          SELECT v."id" AS "versionId", q->>'id' AS "questionId"
          FROM "ExamVersion" v,
               LATERAL jsonb_array_elements(
                 CASE
                   WHEN jsonb_typeof(v."paper"->'questions') = 'array'
                   THEN v."paper"->'questions'
                   ELSE '[]'::jsonb
                 END
               ) AS q
          WHERE v."id" IN (${Prisma.join(versionIds)})
            AND jsonb_typeof(q) = 'object'
            AND q->>'id' IS NOT NULL
            AND q->>'kind' = 'ESSAY'
            AND q->'isPilot' IS DISTINCT FROM 'true'::jsonb
          UNION ALL
          SELECT v."id" AS "versionId", q->>'id' AS "questionId"
          FROM "ExamVersion" v,
               LATERAL jsonb_array_elements(
                 CASE
                   WHEN jsonb_typeof(v."paper"->'sectioned'->'branches') = 'array'
                   THEN v."paper"->'sectioned'->'branches'
                   ELSE '[]'::jsonb
                 END
               ) AS b,
               LATERAL jsonb_array_elements(
                 CASE
                   WHEN jsonb_typeof(b->'questions') = 'array'
                   THEN b->'questions'
                   ELSE '[]'::jsonb
                 END
               ) AS q
          WHERE v."id" IN (${Prisma.join(versionIds)})
            AND jsonb_typeof(q) = 'object'
            AND q->>'id' IS NOT NULL
            AND q->>'kind' = 'ESSAY'
            AND q->'isPilot' IS DISTINCT FROM 'true'::jsonb
        `,
      );
      for (const r of essayMetaRows) {
        const set = essayIdsByVersion.get(r.versionId) ?? new Set<string>();
        set.add(r.questionId);
        essayIdsByVersion.set(r.versionId, set);
      }
    }

    const rows = collected.map((a) => {
      const grade = a.grade as Grade | null;
      const isPending = a.pendingManual || Boolean(grade?.pendingManual);
      const essayIds = essayIdsByVersion.get(a.versionId);

      let essayPointsCell: number | string = '';
      if (grade && essayIds && essayIds.size > 0) {
        let sum = 0;
        let hasGradedEssay = false;
        for (const qg of grade.questions ?? []) {
          if (essayIds.has(qg.questionId) && typeof qg.points === 'number') {
            sum += qg.points;
            hasGradedEssay = true;
          }
        }
        if (hasGradedEssay) essayPointsCell = round2(sum);
      }

      const bandLabels = (grade?.questions ?? [])
        .map((qg) => qg.rubric?.bandLabel?.trim())
        .filter((v): v is string => Boolean(v));
      const teacherComments = (grade?.questions ?? [])
        .map((qg) => qg.comment?.trim())
        .filter((v): v is string => Boolean(v));

      return [
        a.user.fullName,
        a.user.username,
        a.user.className ?? '',
        a.version.exam.title,
        a.version.exam.typeCode,
        MODE_LABELS[a.mode] ?? a.mode,
        ATTEMPT_STATUS_LABELS[a.status] ?? a.status,
        grade?.autoPoints ?? '',
        essayPointsCell,
        grade?.totalPoints ?? '',
        a.version.maxPoints,
        isPending ? 'Có' : 'Không',
        bandLabels.join('; '),
        teacherComments.join(' | '),
        formatUtc7(a.startedAt),
        formatUtc7(a.submittedAt),
      ];
    });

    await this.db.auditLog.create({
      data: {
        userId: actorId,
        event: 'ADMIN_ATTEMPTS_EXPORTED',
        metadata: {
          filter,
          examId: examId ?? null,
          q: q ?? null,
          rowCount: rows.length,
          truncated,
        },
      },
    });

    return buildCsvDocument(headers, rows);
  }

  async listAuditLogs(
    actorId: string,
    actorRoles: string[],
    query: { event?: string; page: number; pageSize: number },
  ) {
    const isAdmin = actorRoles.includes('ADMIN');
    const where: Prisma.AuditLogWhereInput = {
      ...(!isAdmin ? { userId: actorId } : {}),
      ...(query.event ? { event: query.event } : {}),
    };
    const [items, total] = await Promise.all([
      this.db.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: { user: { select: { username: true, fullName: true } } },
      }),
      this.db.auditLog.count({ where }),
    ]);
    return {
      total,
      page: query.page,
      pageSize: query.pageSize,
      items: items.map((l) => ({
        id: l.id,
        event: l.event,
        eventLabel: formatAuditEventLabel(l.event),
        resourceId: l.resourceId,
        metadata: l.metadata,
        createdAt: l.createdAt.toISOString(),
        actor: l.user ? `${l.user.fullName} (${l.user.username})` : 'Hệ thống',
      })),
    };
  }

  async transitionExamLifecycle(
    actorId: string,
    actorRoles: string[],
    examId: string,
    targetStatus: 'DRAFT' | 'REVIEW' | 'APPROVED' | 'PUBLISHED' | 'ARCHIVED',
    note?: string,
  ) {
    const isAdmin = actorRoles.includes('ADMIN');
    const exam = await this.db.exam.findUnique({ where: { id: examId } });
    if (!exam) throw new NotFoundException('Không tìm thấy đề thi.');
    if (!isAdmin && (exam.kind === 'OFFICIAL' || exam.kind === 'INTERNAL')) {
      throw new ForbiddenException(
        'Chỉ quản trị viên mới có quyền thay đổi trạng thái đề thi chính thức hoặc nội bộ.',
      );
    }

    const current = (exam.lifecycleStatus || (exam.published ? 'PUBLISHED' : 'DRAFT')) as
      'DRAFT' | 'REVIEW' | 'APPROVED' | 'PUBLISHED' | 'ARCHIVED';
    const ALLOWED: Record<string, string[]> = {
      DRAFT: ['REVIEW', 'PUBLISHED', 'ARCHIVED'],
      REVIEW: ['APPROVED', 'DRAFT', 'ARCHIVED'],
      APPROVED: ['PUBLISHED', 'REVIEW', 'DRAFT', 'ARCHIVED'],
      PUBLISHED: ['ARCHIVED', 'DRAFT'],
      ARCHIVED: ['DRAFT'],
    };
    if (!ALLOWED[current]?.includes(targetStatus)) {
      const currentLabel = LIFECYCLE_STATUS_LABELS[current] ?? current;
      const targetLabel = LIFECYCLE_STATUS_LABELS[targetStatus] ?? targetStatus;
      throw new BadRequestException(
        `Không thể chuyển trạng thái đề từ "${currentLabel}" sang "${targetLabel}".`,
      );
    }
    if (!isAdmin && (current !== 'DRAFT' || targetStatus !== 'REVIEW')) {
      throw new ForbiddenException(
        'Giáo viên chỉ có quyền gửi đề nháp sang trạng thái Chờ duyệt. Chỉ quản trị viên mới có quyền duyệt, xuất bản hoặc lưu trữ đề thi.',
      );
    }

    const updated = await this.db.$transaction(async (tx) => {
      const next = await tx.exam.update({
        where: { id: examId },
        data: {
          lifecycleStatus: targetStatus,
          published: targetStatus === 'PUBLISHED',
          archivedAt: targetStatus === 'ARCHIVED' ? new Date() : null,
        },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_EXAM_LIFECYCLE_CHANGED',
          resourceId: examId,
          metadata: {
            from: current,
            to: targetStatus,
            ...(note?.trim() ? { note: note.trim() } : {}),
          },
        },
      });
      return next;
    });
    return {
      id: updated.id,
      lifecycleStatus: updated.lifecycleStatus,
      published: updated.published,
    };
  }

  async cloneExam(actorId: string, actorRoles: string[], examId: string) {
    const isAdmin = actorRoles.includes('ADMIN');
    const src = await this.db.exam.findUnique({
      where: { id: examId },
      include: { versions: { orderBy: { version: 'desc' }, take: 1 } },
    });
    if (!src || !src.versions[0]) throw new NotFoundException('Không tìm thấy đề thi để nhân bản.');
    if (!isAdmin && (src.kind === 'OFFICIAL' || src.kind === 'INTERNAL')) {
      throw new ForbiddenException(
        'Chỉ quản trị viên mới có quyền nhân bản đề thi chính thức hoặc nội bộ.',
      );
    }
    if (!isAdmin && !src.published) {
      throw new ForbiddenException('Giáo viên chỉ có thể nhân bản các đề thi đã xuất bản.');
    }
    const latest = src.versions[0];
    const created = await this.db.$transaction(async (tx) => {
      const exam = await tx.exam.create({
        data: {
          typeCode: src.typeCode,
          subjectSlug: src.subjectSlug,
          title: `${src.title} (Bản sao)`,
          year: src.year,
          kind: 'PRACTICE',
          difficulty: src.difficulty,
          published: false,
          lifecycleStatus: 'DRAFT',
          reviewPolicy: src.reviewPolicy,
          answersPublished: false,
        },
      });
      const version = await tx.examVersion.create({
        data: {
          examId: exam.id,
          version: 1,
          structureVersion: latest.structureVersion,
          uiVersion: latest.uiVersion,
          minutes: latest.minutes,
          maxPoints: latest.maxPoints,
          source: latest.source,
          description: latest.description,
          paper: latest.paper as Prisma.InputJsonValue,
          answerKey: latest.answerKey as Prisma.InputJsonValue,
          scoringRule: latest.scoringRule as Prisma.InputJsonValue,
        },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_EXAM_CLONED',
          resourceId: exam.id,
          metadata: { sourceExamId: src.id, title: exam.title },
        },
      });
      return { exam, version };
    });
    return { id: created.exam.id, title: created.exam.title, versionId: created.version.id };
  }

  async exportExamJson(actorId: string, actorRoles: string[], examId: string) {
    const isAdmin = actorRoles.includes('ADMIN');
    const src = await this.db.exam.findUnique({
      where: { id: examId },
      include: { versions: { orderBy: { version: 'desc' }, take: 1 } },
    });
    if (!src || !src.versions[0]) throw new NotFoundException('Không tìm thấy đề thi.');
    if (!isAdmin && (src.kind === 'OFFICIAL' || src.kind === 'INTERNAL')) {
      throw new ForbiddenException(
        'Chỉ quản trị viên mới có quyền xuất đề thi chính thức hoặc nội bộ.',
      );
    }
    if (!isAdmin && !src.published) {
      throw new ForbiddenException('Giáo viên chỉ có thể xuất các đề thi đã xuất bản.');
    }
    const latest = src.versions[0];
    await this.db.auditLog.create({
      data: {
        userId: actorId,
        event: 'ADMIN_EXAM_EXPORTED',
        resourceId: examId,
        metadata: {
          title: src.title,
          typeCode: src.typeCode,
          subjectSlug: src.subjectSlug,
          kind: src.kind,
        },
      },
    });
    return {
      title: src.title,
      typeCode: src.typeCode,
      subjectSlug: src.subjectSlug,
      year: src.year,
      kind: src.kind,
      difficulty: src.difficulty,
      minutes: latest.minutes,
      maxPoints: latest.maxPoints,
      source: latest.source,
      description: latest.description,
      paper: latest.paper,
      answerKey: latest.answerKey,
    };
  }

  async getExamAnalytics(actorId: string, actorRoles: string[], examId: string) {
    const isAdmin = actorRoles.includes('ADMIN');
    const exam = await this.db.exam.findUnique({
      where: { id: examId },
      include: { versions: { orderBy: { version: 'desc' }, take: 1 } },
    });
    if (!exam || !exam.versions[0]) throw new NotFoundException('Không tìm thấy đề thi.');
    if (!isAdmin && (exam.kind === 'OFFICIAL' || exam.kind === 'INTERNAL')) {
      throw new ForbiddenException(
        'Chỉ quản trị viên mới có quyền xem phân tích đề thi chính thức hoặc nội bộ.',
      );
    }
    const latest = exam.versions[0];
    const paper = latest.paper as unknown as Paper;

    let attempts: Array<{ grade: Prisma.JsonValue; pendingManual: boolean }> = [];
    if (isAdmin) {
      attempts = await this.db.examAttempt.findMany({
        where: {
          versionId: latest.id,
          isPreview: false,
          status: { not: 'IN_PROGRESS' },
          user: { NOT: { roles: { hasSome: ['ADMIN', 'TEACHER'] } } },
        },
        select: { grade: true, pendingManual: true },
      });
    } else {
      const teacherWhere = await this.teacherScopedAttemptWhere(actorId);
      if (teacherWhere) {
        attempts = await this.db.examAttempt.findMany({
          where: {
            AND: [
              teacherWhere,
              {
                versionId: latest.id,
                isPreview: false,
                status: { not: 'IN_PROGRESS' },
              },
            ],
          },
          select: { grade: true, pendingManual: true },
        });
      }
    }

    const totals: number[] = [];
    let pendingManualCount = 0;
    const qStats = new Map<
      string,
      {
        number: number;
        kind: string;
        branchId: string | null;
        maxPoints: number;
        attempts: number;
        gradedAttempts: number;
        correct: number;
        answered: number;
        sumPts: number;
      }
    >();
    for (const q of paper.questions ?? []) {
      if (q.isPilot) continue;
      qStats.set(q.id, {
        number: q.number,
        kind: q.kind,
        branchId: null,
        maxPoints: q.maxPoints,
        attempts: 0,
        gradedAttempts: 0,
        correct: 0,
        answered: 0,
        sumPts: 0,
      });
    }
    for (const branch of paper.sectioned?.branches ?? []) {
      for (const q of branch.questions ?? []) {
        if (q.isPilot || qStats.has(q.id)) continue;
        qStats.set(q.id, {
          number: q.number,
          kind: q.kind,
          branchId: branch.id,
          maxPoints: q.maxPoints,
          attempts: 0,
          gradedAttempts: 0,
          correct: 0,
          answered: 0,
          sumPts: 0,
        });
      }
    }

    for (const a of attempts) {
      const g = a.grade as Grade | null;
      const isPending = a.pendingManual || Boolean(g?.pendingManual);
      if (isPending) pendingManualCount++;
      if (!g) continue;
      if (!isPending) {
        const score = typeof g.totalPoints === 'number' ? g.totalPoints : g.autoPoints;
        if (typeof score === 'number' && Number.isFinite(score)) totals.push(score);
      }
      for (const qg of g.questions ?? []) {
        const st = qStats.get(qg.questionId);
        if (!st) continue;
        st.attempts++;
        if (qg.answered) st.answered++;
        if (qg.correct) st.correct++;
        if (typeof qg.points === 'number') {
          st.gradedAttempts++;
          st.sumPts += qg.points;
        }
      }
    }

    totals.sort((a, b) => a - b);
    const avg = totals.length ? round2(totals.reduce((s, x) => s + x, 0) / totals.length) : null;
    const median = totals.length
      ? round2(
          totals.length % 2 === 1
            ? totals[Math.floor(totals.length / 2)]!
            : (totals[totals.length / 2 - 1]! + totals[totals.length / 2]!) / 2,
        )
      : null;

    return {
      examId: exam.id,
      versionId: latest.id,
      title: exam.title,
      maxPoints: latest.maxPoints,
      submittedCount: attempts.length,
      gradedCount: totals.length,
      pendingManualCount,
      avgScore: avg,
      medianScore: median,
      minScore: totals.length ? totals[0]! : null,
      maxScore: totals.length ? totals[totals.length - 1]! : null,
      questions: Array.from(qStats.entries())
        .map(([questionId, st]) => ({
          questionId,
          number: st.number,
          kind: st.kind,
          branchId: st.branchId,
          maxPoints: st.maxPoints,
          attempts: st.attempts,
          correctRate: st.gradedAttempts ? Math.round((st.correct / st.gradedAttempts) * 100) : 0,
          skipRate: st.attempts ? Math.round(((st.attempts - st.answered) / st.attempts) * 100) : 0,
          avgPoints: st.gradedAttempts ? round2(st.sumPts / st.gradedAttempts) : 0,
        }))
        .sort((a, b) => a.number - b.number || (a.branchId ?? '').localeCompare(b.branchId ?? '')),
    };
  }

  async listStudentRoster(query: { q?: string; page: number; pageSize: number }) {
    const q = query.q?.trim();
    const where: Prisma.StudentRosterWhereInput = q
      ? {
          OR: [
            { fullName: { contains: q, mode: 'insensitive' } },
            { className: { contains: q, mode: 'insensitive' } },
          ],
        }
      : {};
    const claimedWhere: Prisma.StudentRosterWhereInput = q
      ? { AND: [where, { claimedUserId: { not: null } }] }
      : { claimedUserId: { not: null } };
    const [items, total, claimedCount] = await Promise.all([
      this.db.studentRoster.findMany({
        where,
        orderBy: [{ className: 'asc' }, { fullName: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.db.studentRoster.count({ where }),
      this.db.studentRoster.count({ where: claimedWhere }),
    ]);
    return {
      total,
      claimedCount,
      unclaimedCount: Math.max(0, total - claimedCount),
      page: query.page,
      pageSize: query.pageSize,
      items: items.map((r) => ({
        id: r.id,
        fullName: r.fullName,
        className: r.className,
        grade: r.grade,
        claimed: Boolean(r.claimedUserId),
        createdAt: r.createdAt.toISOString(),
      })),
    };
  }

  async bulkUpsertRoster(actorId: string, items: Array<{ fullName: string; className: string }>) {
    const deduped: Prisma.StudentRosterCreateManyInput[] = [];
    const seen = new Set<string>();
    for (const raw of items) {
      const fullName = raw.fullName.trim();
      const className = normalizeRosterClass(raw.className);
      const normalizedName = normalizeRosterName(fullName);
      if (normalizedName.length < 2 || className.length < 2) {
        continue;
      }
      const key = `${normalizedName}::${className}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      const grade = parseGradeFromClass(className);
      deduped.push({
        fullName,
        className,
        grade,
        normalizedName,
        normalizedClass: className,
      });
    }

    const added = await this.db.$transaction(async (tx) => {
      const created = deduped.length
        ? await tx.studentRoster.createMany({
            data: deduped,
            skipDuplicates: true,
          })
        : { count: 0 };
      const skippedCount = items.length - created.count;
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_ROSTER_BULK_IMPORTED',
          metadata: { totalInput: items.length, added: created.count, skipped: skippedCount },
        },
      });
      return created.count;
    });

    return { added, skipped: items.length - added };
  }

  async deleteRosterItem(actorId: string, id: string) {
    return this.db.$transaction(async (tx) => {
      const existing = await tx.studentRoster.findUnique({ where: { id } });
      if (!existing)
        throw new NotFoundException('Không tìm thấy học sinh trong danh sách tra cứu.');
      if (existing.claimedUserId) {
        throw new BadRequestException(
          'Học sinh này đã kích hoạt tài khoản, không thể xóa khỏi danh sách tra cứu.',
        );
      }
      await tx.studentRoster.delete({ where: { id } });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_ROSTER_DELETED',
          resourceId: id,
          metadata: { fullName: existing.fullName, className: existing.className },
        },
      });
      return { deleted: true };
    });
  }

  async listEnrollmentRequests(
    actorId: string,
    actorRoles: string[],
    status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'ALL' = 'PENDING',
  ) {
    const isAdmin = actorRoles.includes('ADMIN');
    const baseWhere: Prisma.ClassEnrollmentRequestWhereInput = !isAdmin
      ? { onlineClass: { teachers: { some: { userId: actorId } } } }
      : {};
    const where: Prisma.ClassEnrollmentRequestWhereInput = {
      ...baseWhere,
      ...(status !== 'ALL' ? { status } : {}),
    };
    const [items, pendingCount] = await Promise.all([
      this.db.classEnrollmentRequest.findMany({
        where,
        orderBy: { updatedAt: 'desc' },
        take: 100,
        include: {
          user: {
            select: {
              id: true,
              username: true,
              fullName: true,
              className: true,
              grade: true,
              phone: true,
              mustChangePassword: true,
              googleAccountId: true,
              googleEmail: true,
              googleLinkedAt: true,
            },
          },
          onlineClass: {
            select: { id: true, title: true, subjectName: true },
          },
        },
      }),
      this.db.classEnrollmentRequest.count({ where: { ...baseWhere, status: 'PENDING' } }),
    ]);
    return {
      pendingCount,
      items: items.map((r) => ({
        id: r.id,
        status: r.status as 'PENDING' | 'APPROVED' | 'REJECTED',
        note: r.note,
        createdAt: r.createdAt.toISOString(),
        reviewedAt: r.reviewedAt?.toISOString() ?? null,
        onlineClass: r.onlineClass,
        student: {
          id: r.user.id,
          username: r.user.username,
          fullName: r.user.fullName,
          className: r.user.className ?? '',
          grade: r.user.grade,
          phone: r.user.phone ?? '',
          passwordChanged: !r.user.mustChangePassword,
          googleLinked: Boolean(r.user.googleAccountId),
          googleEmail: r.user.googleEmail ?? null,
          googleLinkedAt: r.user.googleLinkedAt?.toISOString() ?? null,
        },
      })),
    };
  }

  private async executeEnrollmentReviewTx(
    actorId: string,
    actorRoles: string[],
    requestId: string,
    decision: 'APPROVE' | 'REJECT',
    note?: string,
  ): Promise<{ id: string; status: 'APPROVED' | 'REJECTED'; classId: string; userId: string }> {
    const isAdmin = actorRoles.includes('ADMIN');
    const nextStatus: 'APPROVED' | 'REJECTED' = decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    const trimmedNote = note?.trim() ?? '';

    return this.db.$transaction(async (tx) => {
      const reqRow = await tx.classEnrollmentRequest.findUnique({
        where: { id: requestId },
        include: {
          user: { select: { id: true, username: true, fullName: true, active: true } },
          onlineClass: {
            select: {
              id: true,
              title: true,
              teachers: { select: { userId: true } },
            },
          },
        },
      });
      if (!reqRow) throw new NotFoundException('Không tìm thấy yêu cầu duyệt vào lớp.');
      if (!isAdmin && !reqRow.onlineClass.teachers.some((t) => t.userId === actorId)) {
        throw new ForbiddenException('Bạn không có quyền duyệt yêu cầu của lớp này.');
      }

      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('user:' || ${reqRow.userId}, 0))`;

      if (decision === 'APPROVE') {
        const freshUser = await tx.user.findUnique({
          where: { id: reqRow.userId },
          select: { active: true, googleAccountId: true, googleEmail: true },
        });
        if (!freshUser?.active) {
          throw new BadRequestException(
            'Tài khoản học sinh này đang bị khóa, không thể duyệt vào lớp.',
          );
        }
        const googleConfigured = Boolean(
          process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim(),
        );
        if (
          googleConfigured &&
          (!freshUser.googleAccountId?.trim() || !freshUser.googleEmail?.trim())
        ) {
          throw new BadRequestException(
            'Học sinh chưa liên kết tài khoản Google hợp lệ. Chỉ phê duyệt vào lớp và cấp quyền video/Meet sau khi học sinh hoàn tất liên kết Google.',
          );
        }
      }

      const cas = await tx.classEnrollmentRequest.updateMany({
        where: { id: requestId, status: 'PENDING' },
        data: {
          status: nextStatus,
          note: trimmedNote,
          reviewedById: actorId,
          reviewedAt: new Date(),
        },
      });
      if (cas.count === 0) {
        throw new ConflictException('Yêu cầu này đã được xử lý trước đó.');
      }

      if (decision === 'APPROVE') {
        await tx.onlineClassMember.upsert({
          where: { classId_userId: { classId: reqRow.classId, userId: reqRow.userId } },
          create: { classId: reqRow.classId, userId: reqRow.userId },
          update: {},
        });
        await tx.notification.create({
          data: {
            userId: reqRow.userId,
            type: 'CLASS_ENROLLED',
            title: `Bạn đã được duyệt vào ${reqRow.onlineClass.title}`,
            body: 'Bạn đã có thể xem lịch học trực tuyến, video bài giảng, liên kết Google Meet và các kỳ thi của lớp.',
            href: '/online-class',
          },
        });
      } else {
        await tx.notification.create({
          data: {
            userId: reqRow.userId,
            type: 'SYSTEM',
            title: `Yêu cầu vào ${reqRow.onlineClass.title} chưa được duyệt`,
            body:
              trimmedNote || 'Vui lòng liên hệ giáo viên hoặc quản trị viên để biết thêm chi tiết.',
            href: '/student',
          },
        });
      }
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: decision === 'APPROVE' ? 'ADMIN_ENROLLMENT_APPROVED' : 'ADMIN_ENROLLMENT_REJECTED',
          resourceId: requestId,
          metadata: {
            studentId: reqRow.userId,
            username: reqRow.user.username,
            classId: reqRow.classId,
            classTitle: reqRow.onlineClass.title,
            ...(trimmedNote ? { note: trimmedNote } : {}),
          },
        },
      });
      return {
        id: requestId,
        status: nextStatus,
        classId: reqRow.classId,
        userId: reqRow.userId,
      };
    });
  }

  async reviewEnrollmentRequest(
    actorId: string,
    actorRoles: string[],
    requestId: string,
    decision: 'APPROVE' | 'REJECT',
    note?: string,
  ) {
    const result = await this.executeEnrollmentReviewTx(
      actorId,
      actorRoles,
      requestId,
      decision,
      note,
    );

    if (decision === 'APPROVE' && this.google) {
      let googleSync: ClassGoogleAccessGrantResult;
      try {
        googleSync = await this.google.grantClassGoogleAccessForUsers(actorId, result.classId, [
          result.userId,
        ]);
      } catch (err) {
        googleSync = {
          attempted: true,
          googleConnected: false,
          eligibleEmails: [],
          skippedUnlinkedUserIds: [],
          driveVideosTotal: 0,
          driveVideosGranted: 0,
          driveVideosFailed: 0,
          meetSessionsTotal: 0,
          meetSessionsSynced: 0,
          meetSessionsFailed: 0,
          warnings: [
            err instanceof Error
              ? `Không thể tự động cấp quyền Google Drive/Meet: ${err.message}`
              : 'Không thể tự động cấp quyền Google Drive/Meet.',
          ],
        };
      }
      return { id: result.id, status: result.status, googleSync };
    }

    return { id: result.id, status: result.status };
  }

  async bulkReviewEnrollmentRequests(
    actorId: string,
    actorRoles: string[],
    ids: string[],
    action: 'APPROVE' | 'REJECT',
    note?: string,
  ) {
    const isAdmin = actorRoles.includes('ADMIN');
    const uniqueIds = [...new Set(ids)];
    if (!isAdmin) {
      const teacherClassIds = new Set(await this.teacherScopedClassIds(actorId));
      const found = await this.db.classEnrollmentRequest.findMany({
        where: { id: { in: uniqueIds } },
        select: { id: true, classId: true },
      });
      if (found.some((r) => !teacherClassIds.has(r.classId))) {
        throw new ForbiddenException(
          'Bạn không có quyền xử lý yêu cầu của lớp học không thuộc phạm vi phụ trách.',
        );
      }
    }

    const succeededIds: string[] = [];
    const failed: Array<{ id: string; reason: string }> = [];
    const approvedByClass = new Map<string, string[]>();
    for (const reqId of uniqueIds) {
      try {
        const res = await this.executeEnrollmentReviewTx(actorId, actorRoles, reqId, action, note);
        succeededIds.push(reqId);
        if (action === 'APPROVE') {
          const list = approvedByClass.get(res.classId) ?? [];
          list.push(res.userId);
          approvedByClass.set(res.classId, list);
        }
      } catch (err) {
        if (err instanceof ForbiddenException) {
          throw err;
        }
        failed.push({
          id: reqId,
          reason: err instanceof Error ? err.message : 'Không thể xử lý yêu cầu này.',
        });
      }
    }

    let googleSync: ClassGoogleAccessGrantResult | undefined;
    if (action === 'APPROVE' && this.google && approvedByClass.size > 0) {
      const eligibleEmails = new Set<string>();
      const skippedUnlinkedUserIds = new Set<string>();
      const warnings: string[] = [];
      let googleConnected = false;
      let driveVideosTotal = 0;
      let driveVideosGranted = 0;
      let driveVideosFailed = 0;
      let drivePermissionsRevoked = 0;
      let driveRevokeFailed = 0;
      let meetSessionsTotal = 0;
      let meetSessionsSynced = 0;
      let meetSessionsFailed = 0;

      for (const [classId, userIds] of approvedByClass.entries()) {
        try {
          const grant = await this.google.grantClassGoogleAccessForUsers(actorId, classId, userIds);
          if (grant.googleConnected) googleConnected = true;
          for (const e of grant.eligibleEmails) eligibleEmails.add(e);
          for (const u of grant.skippedUnlinkedUserIds) skippedUnlinkedUserIds.add(u);
          driveVideosTotal += grant.driveVideosTotal;
          driveVideosGranted += grant.driveVideosGranted;
          driveVideosFailed += grant.driveVideosFailed;
          drivePermissionsRevoked += grant.drivePermissionsRevoked ?? 0;
          driveRevokeFailed += grant.driveRevokeFailed ?? 0;
          meetSessionsTotal += grant.meetSessionsTotal;
          meetSessionsSynced += grant.meetSessionsSynced;
          meetSessionsFailed += grant.meetSessionsFailed;
          warnings.push(...grant.warnings);
        } catch (err) {
          warnings.push(
            err instanceof Error
              ? `Lỗi đồng bộ Google Drive/Meet: ${err.message}`
              : 'Lỗi đồng bộ Google Drive/Meet.',
          );
        }
      }

      googleSync = {
        attempted: true,
        googleConnected,
        eligibleEmails: Array.from(eligibleEmails),
        skippedUnlinkedUserIds: Array.from(skippedUnlinkedUserIds),
        driveVideosTotal,
        driveVideosGranted,
        driveVideosFailed,
        drivePermissionsRevoked,
        driveRevokeFailed,
        meetSessionsTotal,
        meetSessionsSynced,
        meetSessionsFailed,
        warnings: Array.from(new Set(warnings)),
      };
    }

    return {
      action,
      processed: succeededIds.length,
      skipped: failed.length,
      succeededIds,
      failed,
      ...(googleSync ? { googleSync } : {}),
    };
  }
}
