import { randomInt, timingSafeEqual } from 'node:crypto';
import {
  initialPhase,
  stepPhase,
  advanceDue,
  selectedPaper,
  currentPaper,
} from '../../../../packages/exam-core/src/sections.ts';
import type { SectionPhase } from '../../../../packages/types/src/index.ts';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DbService } from '../common/db.service.ts';
import { CatalogService } from '../exam-catalog/catalog.service.ts';
import { publicUser } from '../auth/auth.service.ts';
import { gradePaper } from '../scoring/vsat/score.ts';
import { progress, validAnswer } from '../../../../packages/exam-core/src/index.ts';
import type {
  AnswerKey,
  AnswerMap,
  Attempt,
  AttemptStatus,
  ExamDetail,
  Grade,
  Mode,
  Paper,
  Result,
  ScoringRule,
} from '../../../../packages/types/src/index.ts';
type Tx = Prisma.TransactionClient;
type StoredAttempt = Prisma.ExamAttemptGetPayload<{
  include: { version: { include: { exam: true } }; user: true };
}>;
export interface AnswerPatch {
  baseRevision: number;
  changes: AnswerMap;
  currentQuestion?: number;
}
const json = (value: unknown) => value as Prisma.InputJsonValue;
@Injectable()
export class AttemptService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private sweeping = false;
  private logger = new Logger(AttemptService.name);
  constructor(
    @Inject(DbService) private db: DbService,
    @Inject(CatalogService) private catalog: CatalogService,
  ) {}
  onModuleInit() {
    this.timer = setInterval(() => {
      void this.sweep().catch((error) => this.logger.error(error));
    }, 5000);
    this.timer.unref();
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }
  private async lock(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT "id" FROM "ExamAttempt" WHERE "id" = ${id} FOR UPDATE`;
  }
  private async owned(tx: Tx, id: string, userId?: string): Promise<StoredAttempt> {
    const a = await tx.examAttempt.findUnique({
      where: { id },
      include: { version: { include: { exam: true } }, user: true },
    });
    if (!a || (userId && a.userId !== userId))
      throw new NotFoundException('Không tìm thấy lượt thi.');
    return a;
  }
  private async synchronize(tx: Tx, a: StoredAttempt): Promise<StoredAttempt> {
    if (a.status !== 'IN_PROGRESS') return a;
    const rules = (a.version.paper as unknown as Paper).sectioned;
    if (!rules)
      return a.deadline.getTime() <= Date.now()
        ? this.finish(tx, a, 'EXPIRED', `expiry:${a.id}`)
        : a;
    const before = a.phase as unknown as SectionPhase;
    if (!before) throw new ConflictException('Bài thi thiếu trạng thái phần.');
    const phase = advanceDue(
      rules,
      before,
      Date.now(),
      () => rules.branches[randomInt(rules.branches.length)]!.id,
    );
    if (JSON.stringify(phase) !== JSON.stringify(before)) {
      a = await tx.examAttempt.update({
        where: { id: a.id },
        data: {
          phase: json(phase),
          deadline: new Date(phase.deadline),
          revision: { increment: 1 },
        },
        include: { version: { include: { exam: true } }, user: true },
      });
      await tx.auditLog.create({
        data: {
          userId: a.userId,
          resourceId: a.id,
          event: 'SECTION_AUTO_ADVANCED',
          metadata: json(phase),
        },
      });
    }
    return phase.stage === 'DONE' ? this.finish(tx, a, 'EXPIRED', `expiry:${a.id}`) : a;
  }
  async advance(
    id: string,
    userId: string,
    revision: number,
    section: number,
    stage: string,
    branch?: string,
  ) {
    const response = await this.db.$transaction(async (tx) => {
      await this.lock(tx, id);
      const a = await this.synchronize(tx, await this.owned(tx, id, userId));
      const rules = (a.version.paper as unknown as Paper).sectioned;
      const current = a.phase as unknown as SectionPhase;
      if (!rules || !current)
        throw new BadRequestException('Bài thi không chia phần theo thời gian.');
      if (
        a.status !== 'IN_PROGRESS' ||
        a.revision !== revision ||
        current.section !== section ||
        current.stage !== stage
      )
        return { conflict: true };
      let phase: SectionPhase;
      try {
        phase = stepPhase(rules, current, Date.now(), branch);
      } catch {
        throw new BadRequestException('Tổ hợp không hợp lệ.');
      }
      let saved = await tx.examAttempt.update({
        where: { id },
        data: {
          phase: json(phase),
          deadline: new Date(phase.deadline),
          revision: { increment: 1 },
        },
        include: { version: { include: { exam: true } }, user: true },
      });
      await tx.auditLog.create({
        data: { userId, resourceId: id, event: 'SECTION_ADVANCED', metadata: json(phase) },
      });
      if (phase.stage === 'DONE')
        saved = await this.finish(tx, saved, 'SUBMITTED', `section-submit:${id}`);
      return { conflict: false, status: saved.status };
    });
    if (response.conflict) throw new ConflictException('Phần thi đã thay đổi. Tải lại bài.');
    return this.get(id, userId);
  }
  private async finish(tx: Tx, a: StoredAttempt, reason: 'SUBMITTED' | 'EXPIRED', key: string) {
    if (a.status !== 'IN_PROGRESS') return a;
    const now = new Date();
    const submittedAt = reason === 'EXPIRED' ? a.deadline : now;
    const grade = gradePaper(
      a.phase
        ? selectedPaper(a.version.paper as unknown as Paper, a.phase as unknown as SectionPhase)
        : (a.version.paper as unknown as Paper),
      a.version.answerKey as unknown as AnswerKey,
      a.answers as unknown as AnswerMap,
      a.version.scoringRule as unknown as ScoringRule,
    );
    await tx.submission.create({
      data: { attemptId: a.id, idempotencyKey: key, submittedAt, reason },
    });
    await tx.auditLog.create({
      data: {
        userId: a.userId,
        event: reason === 'EXPIRED' ? 'ATTEMPT_EXPIRED' : 'ATTEMPT_SUBMITTED',
        resourceId: a.id,
      },
    });
    return tx.examAttempt.update({
      where: { id: a.id },
      data: { status: reason, submittedAt, grade: json(grade) },
      include: { version: { include: { exam: true } }, user: true },
    });
  }
  private async sweep() {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const expired = await this.db.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "ExamAttempt"
        WHERE status = 'IN_PROGRESS' AND deadline <= NOW()
        FOR UPDATE SKIP LOCKED
        LIMIT 100
      `;
      for (const row of expired)
        await this.db.$transaction(async (tx) => {
          await this.lock(tx, row.id);
          const a = await this.owned(tx, row.id);
          if (a.status === 'IN_PROGRESS' && a.deadline.getTime() <= Date.now())
            await this.synchronize(tx, a);
        });
      await this.db.session.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    } finally {
      this.sweeping = false;
    }
  }
  async start(examId: string, userId: string, mode: Mode, key: string, accessCode?: string) {
    const actor = await this.db.user.findUnique({
      where: { id: userId },
      select: { id: true, active: true, roles: true, examAccess: true, grade: true, className: true },
    });
    if (!actor || !actor.active) {
      throw new ForbiddenException('Tài khoản không hợp lệ hoặc đã bị khóa.');
    }
    const isStaff = actor.roles.includes('ADMIN') || actor.roles.includes('TEACHER');
    if (isStaff) {
      throw new ForbiddenException(
        'Tài khoản quản trị viên và giáo viên chỉ sử dụng cho trang Quản trị, không tham gia làm bài thi.',
      );
    }
    const nowDate = new Date();
    const [runningContest, upcomingContest, virtualContest] = await Promise.all([
      this.db.contest.findFirst({
        where: {
          examId,
          published: true,
          startsAt: { lte: nowDate },
          endsAt: { gte: nowDate },
        },
        orderBy: { startsAt: 'desc' },
        include: {
          onlineClass: {
            include: {
              members: { where: { userId }, select: { id: true } },
            },
          },
        },
      }),
      this.db.contest.findFirst({
        where: {
          examId,
          published: true,
          startsAt: { gt: nowDate },
        },
        orderBy: { startsAt: 'asc' },
        select: { id: true },
      }),
      this.db.contest.findFirst({
        where: {
          examId,
          published: true,
          endsAt: { lt: nowDate },
          allowVirtualAfterEnd: true,
        },
        orderBy: { endsAt: 'desc' },
        include: {
          onlineClass: {
            include: {
              members: { where: { userId }, select: { id: true } },
            },
          },
        },
      }),
    ]);
    if (upcomingContest && !runningContest) {
      throw new ForbiddenException('Kỳ thi chưa đến giờ mở. Vui lòng quay lại khi đến giờ thi.');
    }
    const activeContest = runningContest ?? virtualContest;
    const isEnrolledClassMember = Boolean(
      activeContest?.onlineClass?.published && activeContest.onlineClass.members.length,
    );

    if (!isStaff) {
      if (!actor.examAccess && !isEnrolledClassMember) {
        throw new ForbiddenException(
          'Tài khoản của bạn chưa được cấp quyền truy cập đề thi. Vui lòng liên hệ giáo viên hoặc quản trị viên để mở quyền.',
        );
      }
      if (activeContest?.onlineClass) {
        const cls = activeContest.onlineClass;
        if (!cls.published) {
          throw new ForbiddenException('Lớp học trực tuyến của kỳ thi này hiện đang ẩn.');
        }
        const classGradeOk = actor.grade !== null && cls.allowedGrades.includes(actor.grade);
        const classNameOk =
          Boolean(actor.className) &&
          cls.allowedClasses.some((c) => c.toUpperCase() === actor.className!.toUpperCase());
        const classPermitted =
          isEnrolledClassMember ||
          (actor.examAccess && (cls.accessMode !== 'RESTRICTED' || classGradeOk || classNameOk));
        if (!classPermitted) {
          throw new ForbiddenException(
            'Kỳ thi này chỉ dành cho học sinh thuộc lớp học trực tuyến được gán.',
          );
        }
      }
      const examAccessInfo = await this.db.exam.findUnique({
        where: { id: examId },
        select: {
          accessMode: true,
          accessGrants: { select: { userId: true, className: true, grade: true } },
        },
      });
      if (examAccessInfo?.accessMode === 'RESTRICTED' && !isEnrolledClassMember) {
        const permitted = examAccessInfo.accessGrants.some(
          (g) =>
            (g.userId && g.userId === actor.id) ||
            (g.className && actor.className && g.className.toUpperCase() === actor.className.toUpperCase()) ||
            (g.grade !== null && actor.grade !== null && g.grade === actor.grade),
        );
        if (!permitted) {
          throw new ForbiddenException(
            'Đề thi này chỉ mở cho danh sách khối, lớp hoặc học sinh được phân quyền.',
          );
        }
      }
    }
    const examPolicy = await this.db.exam.findUnique({
      where: { id: examId },
      select: { releaseAt: true, accessCode: true },
    });
    const requiredCode = runningContest?.accessCode?.trim() || examPolicy?.accessCode?.trim();
    if (requiredCode) {
      const providedBuf = Buffer.from((accessCode ?? '').trim().toUpperCase());
      const requiredBuf = Buffer.from(requiredCode.toUpperCase());
      if (providedBuf.length !== requiredBuf.length || !timingSafeEqual(providedBuf, requiredBuf)) {
        throw new ForbiddenException('Mã truy cập không chính xác hoặc chưa được nhập.');
      }
    }
    const examEnded =
      (examPolicy?.releaseAt !== null &&
        examPolicy?.releaseAt !== undefined &&
        examPolicy.releaseAt.getTime() <= Date.now()) ||
      Boolean(!runningContest && virtualContest);
    if (mode === 'PRACTICE' && (runningContest || !examEnded)) {
      throw new ForbiddenException(
        'Chế độ luyện tập hiện đang tắt và chỉ khả dụng sau khi kỳ thi kết thúc.',
      );
    }
    const existing = await this.db.examAttempt.findUnique({
      where: { userId_startKey: { userId, startKey: key } },
      include: { version: { select: { examId: true } } },
    });
    if (existing) {
      if (existing.version.examId !== examId || existing.mode !== mode)
        throw new ConflictException('Mã bắt đầu đã dùng cho một bài thi khác.');
      return { id: existing.id };
    }
    const active = await this.db.examAttempt.findFirst({
      where: {
        userId,
        mode,
        status: 'IN_PROGRESS',
        deadline: { gt: new Date() },
        version: { examId },
      },
      orderBy: { startedAt: 'desc' },
      select: { id: true },
    });
    if (active) return { id: active.id };
    const detail = await this.catalog.detail(examId);
    const version = await this.db.examVersion.findUniqueOrThrow({
      where: { id: detail.versionId },
    });
    const rules = (version.paper as unknown as Paper).sectioned;
    try {
      return await this.db.$transaction(async (tx) => {
        const startedAt = new Date();
        const rawPhase = rules ? initialPhase(rules, startedAt.getTime()) : undefined;
        const durationMinutes = activeContest?.timeLimitMinutes ?? detail.minutes;
        const rawDeadlineMs = rawPhase
          ? new Date(rawPhase.deadline).getTime()
          : startedAt.getTime() + durationMinutes * 60000;
        const effectiveDeadlineMs = runningContest
          ? Math.min(rawDeadlineMs, runningContest.endsAt.getTime())
          : rawDeadlineMs;
        const phase = rawPhase
          ? { ...rawPhase, deadline: new Date(effectiveDeadlineMs).toISOString() }
          : undefined;
        const a = await tx.examAttempt.create({
          data: {
            userId,
            versionId: detail.versionId,
            startKey: key,
            mode,
            startedAt,
            deadline: new Date(effectiveDeadlineMs),
            ...(phase ? { phase: json(phase) } : {}),
          },
        });
        await tx.auditLog.create({
          data: {
            userId,
            event: 'ATTEMPT_STARTED',
            resourceId: a.id,
            metadata: { mode, versionId: detail.versionId },
          },
        });
        return { id: a.id };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const a = await this.db.examAttempt.findUniqueOrThrow({
          where: { userId_startKey: { userId, startKey: key } },
          include: { version: { select: { examId: true } } },
        });
        if (a.version.examId !== examId || a.mode !== mode)
          throw new ConflictException('Mã bắt đầu không hợp lệ.');
        return { id: a.id };
      }
      throw error;
    }
  }
  async mine(userId: string) {
    const rows = await this.db.examAttempt.findMany({
      where: { userId },
      orderBy: { startedAt: 'desc' },
      take: 20,
      select: {
        id: true,
        status: true,
        startedAt: true,
        version: { select: { exam: { select: { title: true, typeCode: true } } } },
      },
    });
    return {
      items: rows.map((a) => ({
        id: a.id,
        title: a.version.exam.title,
        typeCode: a.version.exam.typeCode,
        status: a.status,
        startedAt: a.startedAt.toISOString(),
      })),
    };
  }
  async get(id: string, userId: string): Promise<Attempt> {
    let a = await this.owned(this.db, id, userId);
    const now = Date.now();
    const needsSync = a.status === 'IN_PROGRESS' && a.deadline.getTime() <= now;
    if (needsSync) {
      a = await this.db.$transaction(async (tx) => {
        await this.lock(tx, id);
        const locked = await this.owned(tx, id, userId);
        return this.synchronize(tx, locked);
      });
    }
    // Use the attempt's immutable snapshot, never the latest catalog version.
    const metadata = a.version.exam;
    const subject = await this.db.subject.findUniqueOrThrow({
      where: { slug: metadata.subjectSlug },
    });
    const fullPaper = a.version.paper as unknown as Paper;
    const exam: ExamDetail = {
      id: metadata.id,
      typeCode: metadata.typeCode,
      title: metadata.title,
      subjectSlug: metadata.subjectSlug,
      subjectName: subject.name,
      year: metadata.year,
      kind: metadata.kind,
      difficulty: metadata.difficulty,
      minutes: a.version.minutes,
      questionCount:
        fullPaper.questions.length + (fullPaper.sectioned?.branches[0]?.questions.length ?? 0),
      maxPoints: a.version.maxPoints,
      updatedAt: metadata.updatedAt.toISOString(),
      versionId: a.version.id,
      source: a.version.source,
      description: a.version.description,
      structureVersion: a.version.structureVersion,
      uiVersion: a.version.uiVersion,
      sections: (a.version.paper as unknown as Paper).sections,
      modes:
        metadata.releaseAt !== null && metadata.releaseAt.getTime() <= Date.now()
          ? ['SIMULATION', 'PRACTICE']
          : ['SIMULATION'],
      reviewPolicy: metadata.reviewPolicy,
      releaseAt: metadata.releaseAt?.toISOString() ?? null,
    };
    const phase = a.phase as unknown as SectionPhase | undefined;
    const paper = phase ? currentPaper(fullPaper, phase) : fullPaper;
    return {
      ...(phase
        ? {
            phase,
            choices: fullPaper.sectioned!.branches.map((b) => ({ id: b.id, title: b.title })),
          }
        : {}),
      id: a.id,
      exam: {
        ...exam,
        versionId: a.versionId,
        structureVersion: a.version.structureVersion,
        uiVersion: a.version.uiVersion,
        minutes: a.version.minutes,
        maxPoints: a.version.maxPoints,
        questionCount: phase ? 150 : paper.questions.length,
        sections: paper.sections,
      },
      mode: a.mode as Mode,
      status: a.status as AttemptStatus,
      startedAt: a.startedAt.toISOString(),
      deadline: a.deadline.toISOString(),
      submittedAt: a.submittedAt?.toISOString() ?? null,
      serverTime: new Date().toISOString(),
      revision: a.revision,
      answers: a.answers as unknown as AnswerMap,
      currentQuestion: a.currentQuestion,
      paper,
      candidate: publicUser(a.user),
    };
  }
  async save(id: string, userId: string, patch: AnswerPatch) {
    const outcome = await this.db.$transaction(async (tx) => {
      await this.lock(tx, id);
      const original = await this.owned(tx, id, userId);
      const a = await this.synchronize(tx, original);
      if (a.revision !== original.revision) return { closed: true as const };
      if (a.status !== 'IN_PROGRESS') return { closed: true as const };
      if (a.revision !== patch.baseRevision)
        throw new ConflictException(
          'Bài thi đã được cập nhật tại cửa sổ khác. Bản cục bộ vẫn được giữ; hãy tải lại để đối chiếu.',
        );
      const phase = a.phase as unknown as SectionPhase | undefined;
      if (phase && phase.stage !== 'ANSWER') throw new ConflictException('Phần thi chưa bắt đầu.');
      const paper = phase
        ? currentPaper(a.version.paper as unknown as Paper, phase)
        : (a.version.paper as unknown as Paper);
      for (const [qid, answer] of Object.entries(patch.changes)) {
        const q = paper.questions.find((q) => q.id === qid);
        if (!q || !validAnswer(q, answer.value))
          throw new BadRequestException('Đáp án không đúng định dạng câu hỏi.');
      }
      if (
        patch.currentQuestion !== undefined &&
        !paper.questions.some((q) => q.number === patch.currentQuestion)
      )
        throw new BadRequestException('Vị trí câu hỏi không hợp lệ.');
      const answers = { ...(a.answers as unknown as AnswerMap), ...patch.changes };
      const revision = a.revision + 1;
      await tx.examAttempt.update({
        where: { id },
        data: {
          answers: json(answers),
          revision,
          ...(patch.currentQuestion ? { currentQuestion: patch.currentQuestion } : {}),
        },
      });
      await tx.answerRevision.create({ data: { attemptId: id, revision, patch: json(patch) } });
      return { closed: false as const, revision, serverTime: new Date().toISOString() };
    });
    if (outcome.closed)
      throw new ConflictException('Lượt thi đã kết thúc. Đáp án gửi sau hạn không được chấp nhận.');
    return outcome;
  }
  async submit(id: string, userId: string, key: string) {
    return this.db.$transaction(async (tx) => {
      await this.lock(tx, id);
      const a = await this.synchronize(tx, await this.owned(tx, id, userId));
      if (a.phase && a.status === 'IN_PROGRESS')
        throw new ConflictException('Hãy kết thúc lần lượt từng phần thi.');
      const status = a.deadline.getTime() <= Date.now() ? 'EXPIRED' : 'SUBMITTED';
      const done = await this.finish(tx, a, status, key);
      return { id: done.id, status: done.status, submittedAt: done.submittedAt?.toISOString() };
    });
  }
  async result(id: string, userId: string): Promise<Result> {
    const current = await this.get(id, userId);
    if (current.status === 'IN_PROGRESS') throw new ForbiddenException('Bài thi chưa kết thúc.');
    const a = await this.db.examAttempt.findUniqueOrThrow({
      where: { id },
      include: { version: { include: { exam: true } } },
    });
    const grade = a.grade as unknown as Grade;
    const p = progress(current.paper, current.answers);
    const now = new Date();
    const activeOrUpcomingContest = await this.db.contest.findFirst({
      where: {
        examId: a.version.examId,
        published: true,
        endsAt: { gte: now },
      },
      select: { id: true },
    });
    const canReview = !activeOrUpcomingContest && this.allowReview(a.version.exam);
    return {
      attemptId: id,
      exam: current.exam,
      status: current.status,
      submittedAt: a.submittedAt!.toISOString(),
      elapsedSeconds: Math.max(
        0,
        Math.floor((a.submittedAt!.getTime() - a.startedAt.getTime()) / 1000),
      ),
      grade,
      completed: p.completed,
      correct: grade.questions.filter((q) => q.correct === true).length,
      wrong: grade.questions.filter((q) => q.correct === false && q.answered).length,
      unanswered: grade.questions.filter((q) => !q.answered).length,
      canReview,
      ...(current.phase?.branch
        ? {
            selectedBranch: {
              id: current.phase.branch,
              title:
                current.choices?.find((b) => b.id === current.phase!.branch)?.title ??
                current.phase.branch,
            },
          }
        : {}),
    };
  }
  private allowReview(exam: { reviewPolicy: string; releaseAt: Date | null }) {
    return (
      exam.reviewPolicy === 'AFTER_SUBMISSION' ||
      (exam.reviewPolicy === 'AT_TIME' &&
        exam.releaseAt !== null &&
        exam.releaseAt.getTime() <= Date.now())
    );
  }
  async review(id: string, userId: string) {
    const a = await this.get(id, userId);
    if (a.status === 'IN_PROGRESS') throw new ForbiddenException('Chưa được xem đáp án.');
    const stored = await this.db.examAttempt.findUniqueOrThrow({
      where: { id },
      include: { version: { include: { exam: true } } },
    });
    const now = new Date();
    const runningOrUpcomingContest = await this.db.contest.findFirst({
      where: {
        examId: stored.version.examId,
        published: true,
        endsAt: { gte: now },
      },
      select: { id: true },
    });
    if (runningOrUpcomingContest) {
      throw new ForbiddenException(
        'Không được xem đáp án trước khi kỳ thi kết thúc.',
      );
    }
    if (!this.allowReview(stored.version.exam))
      throw new ForbiddenException('Đáp án chưa đến thời điểm công bố.');
    return { paper: a.paper, answers: a.answers, solutions: stored.version.answerKey };
  }
  async event(id: string, userId: string, event: string) {
    await this.db.$transaction(async (tx) => {
      const a = await this.owned(tx, id, userId);
      if (a.status !== 'IN_PROGRESS') throw new ConflictException('Lượt thi đã kết thúc.');
      await tx.auditLog.create({ data: { userId, event: `CLIENT_${event}`, resourceId: id } });
    });
    return { recorded: true };
  }
}
