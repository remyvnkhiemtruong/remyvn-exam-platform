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
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DbService } from '../common/db.service.ts';
import { digest } from '../common/security.ts';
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
const ACCESS_CODE_WINDOW_MS = 15 * 60 * 1000;
const ACCESS_CODE_MAX_FAILS = 6;
const MAX_ACCESS_CODE_BUCKETS = 10_000;

@Injectable()
export class AttemptService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private sweeping = false;
  private logger = new Logger(AttemptService.name);
  private accessCodeFails = new Map<string, { count: number; lockedUntil: number; lastAt: number }>();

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
    const hardMs = a.hardDeadline?.getTime();
    const rules = (a.version.paper as unknown as Paper).sectioned;
    if (!rules) {
      const effectiveDeadline =
        hardMs !== undefined ? Math.min(a.deadline.getTime(), hardMs) : a.deadline.getTime();
      return effectiveDeadline <= Date.now()
        ? this.finish(tx, a, 'EXPIRED', `expiry:${a.id}`)
        : a;
    }
    const before = a.phase as unknown as SectionPhase;
    if (!before) throw new ConflictException('Bài thi thiếu trạng thái phần.');
    const phase = advanceDue(
      rules,
      before,
      Date.now(),
      () => rules.branches[randomInt(rules.branches.length)]!.id,
      hardMs,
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
      const hardMs = a.hardDeadline?.getTime();
      let phase: SectionPhase;
      try {
        phase = stepPhase(rules, current, Date.now(), branch, hardMs);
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
    const rawSubmitted = reason === 'EXPIRED' ? a.deadline : now;
    const submittedAt =
      rawSubmitted.getTime() < a.startedAt.getTime() ? a.startedAt : rawSubmitted;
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
        ORDER BY deadline ASC
        LIMIT 50
      `;
      for (const row of expired) {
        try {
          await this.db.$transaction(async (tx) => {
            await this.lock(tx, row.id);
            const a = await this.owned(tx, row.id);
            if (a.status === 'IN_PROGRESS' && a.deadline.getTime() <= Date.now()) {
              await this.synchronize(tx, a);
            }
          });
        } catch (err) {
          this.logger.error(
            `Sweep failed for attempt ${row.id}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      try {
        await this.db.session.deleteMany({ where: { expiresAt: { lt: new Date() } } });
      } catch (err) {
        this.logger.error(
          `Session sweep failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    } finally {
      this.sweeping = false;
    }
  }

  private checkAccessCodeRateLimit(bucket: string) {
    const now = Date.now();
    const rec = this.accessCodeFails.get(bucket);
    if (!rec) return;
    if (rec.lockedUntil > now) {
      const mins = Math.max(1, Math.ceil((rec.lockedUntil - now) / 60000));
      throw new HttpException(
        `Bạn đã nhập sai mã truy cập quá nhiều lần. Vui lòng thử lại sau ${mins} phút.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (now - rec.lastAt > ACCESS_CODE_WINDOW_MS) {
      this.accessCodeFails.delete(bucket);
    }
  }

  private recordAccessCodeFailure(bucket: string) {
    const now = Date.now();
    if (this.accessCodeFails.size >= MAX_ACCESS_CODE_BUCKETS) {
      for (const [k, v] of this.accessCodeFails) {
        if (now - v.lastAt > ACCESS_CODE_WINDOW_MS && v.lockedUntil <= now) {
          this.accessCodeFails.delete(k);
        }
      }
      if (this.accessCodeFails.size >= MAX_ACCESS_CODE_BUCKETS) {
        const firstKey = this.accessCodeFails.keys().next().value;
        if (firstKey !== undefined) this.accessCodeFails.delete(firstKey);
      }
    }
    const prev = this.accessCodeFails.get(bucket);
    const next = prev && now - prev.lastAt <= ACCESS_CODE_WINDOW_MS ? prev.count + 1 : 1;
    this.accessCodeFails.set(bucket, {
      count: next,
      lockedUntil: next >= ACCESS_CODE_MAX_FAILS ? now + ACCESS_CODE_WINDOW_MS : 0,
      lastAt: now,
    });
  }

  async start(
    examId: string,
    userId: string,
    mode: Mode,
    key: string,
    accessCode?: string,
    requestedContestId?: string,
  ) {
    const actor = await this.db.user.findUnique({
      where: { id: userId },
      select: { id: true, active: true, roles: true, examAccess: true, grade: true, className: true },
    });
    if (!actor || !actor.active) {
      throw new ForbiddenException('Tài khoản không hợp lệ hoặc đã bị khóa.');
    }
    const isStaff = actor.roles.includes('ADMIN') || actor.roles.includes('TEACHER');
    const nowDate = new Date();
    if (requestedContestId) {
      const requestedContest = await this.db.contest.findFirst({
        where: { id: requestedContestId, examId, published: true },
        select: { id: true },
      });
      if (!requestedContest) {
        throw new NotFoundException('Không tìm thấy kỳ thi tương ứng với đề này.');
      }
    }

    const [runningContests, upcomingContest, virtualContests, examAccessInfo] = await Promise.all([
      this.db.contest.findMany({
        where: {
          examId,
          published: true,
          startsAt: { lte: nowDate },
          endsAt: { gte: nowDate },
          ...(requestedContestId ? { id: requestedContestId } : {}),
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
          ...(requestedContestId ? { id: requestedContestId } : {}),
        },
        orderBy: { startsAt: 'asc' },
        select: { id: true },
      }),
      this.db.contest.findMany({
        where: {
          examId,
          published: true,
          endsAt: { lt: nowDate },
          allowVirtualAfterEnd: true,
          ...(requestedContestId ? { id: requestedContestId } : {}),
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
      this.db.exam.findUnique({
        where: { id: examId },
        select: {
          published: true,
          releaseAt: true,
          accessCode: true,
          accessMode: true,
          accessGrants: { select: { userId: true, className: true, grade: true } },
        },
      }),
    ]);

    if (!isStaff && upcomingContest && runningContests.length === 0) {
      throw new ForbiddenException('Kỳ thi chưa đến giờ mở. Vui lòng quay lại khi đến giờ thi.');
    }

    const isEligibleForContest = (c: (typeof runningContests)[number]): boolean => {
      if (isStaff) return true;
      if (c.onlineClass) {
        if (!c.onlineClass.published) return false;
        if (c.onlineClass.members.length > 0) return true;
        if (!actor.examAccess) return false;
        if (c.onlineClass.accessMode !== 'RESTRICTED') return true;
        const gradeOk = actor.grade !== null && c.onlineClass.allowedGrades.includes(actor.grade);
        const classOk =
          Boolean(actor.className?.trim()) &&
          c.onlineClass.allowedClasses.some(
            (cl) => cl.trim().toUpperCase() === actor.className!.trim().toUpperCase(),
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
      const eligible = list.find(isEligibleForContest);
      return eligible ?? list[0]!;
    };

    const runningContest = pickContest(runningContests);
    const virtualContest = runningContest ? null : pickContest(virtualContests);
    const activeContest = runningContest ?? virtualContest;
    const isEnrolledClassMember = Boolean(
      activeContest?.onlineClass?.published && activeContest.onlineClass.members.length > 0,
    );

    const hasDirectGrant = Boolean(
      examAccessInfo?.accessMode === 'RESTRICTED' &&
        examAccessInfo.accessGrants.some(
          (g) =>
            (g.userId && g.userId === actor.id) ||
            (g.className &&
              actor.className &&
              g.className.trim().toUpperCase() === actor.className.trim().toUpperCase()) ||
            (g.grade !== null && actor.grade !== null && g.grade === actor.grade),
        ),
    );

    if (!isStaff) {
      if (!runningContest && !virtualContest && !examAccessInfo?.published) {
        throw new ForbiddenException('Kỳ thi đã kết thúc và không mở luyện tập sau giờ thi.');
      }
      if (activeContest?.onlineClass && !activeContest.onlineClass.published) {
        throw new ForbiddenException('Lớp học trực tuyến của kỳ thi này hiện đang ẩn.');
      }
      if (!actor.examAccess && !isEnrolledClassMember && !hasDirectGrant) {
        throw new ForbiddenException(
          'Tài khoản của bạn chưa được cấp quyền truy cập đề thi. Vui lòng liên hệ giáo viên hoặc quản trị viên để mở quyền.',
        );
      }
      if (activeContest?.onlineClass) {
        const cls = activeContest.onlineClass;
        const classGradeOk = actor.grade !== null && cls.allowedGrades.includes(actor.grade);
        const classNameOk =
          Boolean(actor.className?.trim()) &&
          cls.allowedClasses.some(
            (c) => c.trim().toUpperCase() === actor.className!.trim().toUpperCase(),
          );
        const classPermitted =
          isEnrolledClassMember ||
          (actor.examAccess && (cls.accessMode !== 'RESTRICTED' || classGradeOk || classNameOk));
        if (!classPermitted) {
          throw new ForbiddenException(
            'Kỳ thi này chỉ dành cho học sinh thuộc lớp học trực tuyến được gán.',
          );
        }
      }
      if (examAccessInfo?.accessMode === 'RESTRICTED' && !isEnrolledClassMember && !hasDirectGrant) {
        throw new ForbiddenException(
          'Đề thi này chỉ mở cho danh sách khối, lớp hoặc học sinh được phân quyền.',
        );
      }
    }

    const requiredCode = activeContest?.accessCode?.trim() || examAccessInfo?.accessCode?.trim();
    if (!isStaff && requiredCode) {
      const bucket = `${userId}:${examId}`;
      this.checkAccessCodeRateLimit(bucket);
      const providedHash = Buffer.from(digest((accessCode ?? '').trim().toUpperCase()));
      const requiredHash = Buffer.from(digest(requiredCode.toUpperCase()));
      if (!timingSafeEqual(providedHash, requiredHash)) {
        this.recordAccessCodeFailure(bucket);
        await this.db.auditLog
          .create({
            data: {
              userId,
              event: 'ACCESS_CODE_FAILED',
              resourceId: activeContest?.id ?? examId,
            },
          })
          .catch(() => {});
        throw new ForbiddenException('Mã truy cập không chính xác hoặc chưa được nhập.');
      }
      this.accessCodeFails.delete(bucket);
    }

    const examEnded =
      (examAccessInfo?.releaseAt !== null &&
        examAccessInfo?.releaseAt !== undefined &&
        examAccessInfo.releaseAt.getTime() <= Date.now()) ||
      Boolean(!runningContest && virtualContest);
    if (!isStaff && mode === 'PRACTICE' && (runningContest || !examEnded)) {
      throw new ForbiddenException(
        'Chế độ luyện tập hiện đang tắt và chỉ khả dụng sau khi kỳ thi kết thúc.',
      );
    }

    // Enforce single attempt per student during a scheduled live contest (always-open contests allow repeated 90-min attempts)
    const isAlwaysOpenRunning = Boolean(
      runningContest && runningContest.endsAt.getUTCFullYear() >= 2090,
    );
    if (!isStaff && runningContest && !isAlwaysOpenRunning) {
      const finishedInContest = await this.db.examAttempt.findFirst({
        where: {
          userId,
          mode: 'SIMULATION',
          status: { in: ['SUBMITTED', 'EXPIRED'] },
          OR: [
            { contestId: runningContest.id },
            {
              version: { examId },
              startedAt: { gte: runningContest.startsAt, lte: runningContest.endsAt },
            },
          ],
        },
        select: { id: true },
      });
      if (finishedInContest) {
        throw new ForbiddenException(
          'Bạn đã hoàn thành lượt thi cho kỳ thi này. Mỗi thí sinh chỉ được làm bài một lần trong thời gian thi chính thức.',
        );
      }
    }

    const detail = await this.catalog.detail(examId, isStaff, userId);
    const version = await this.db.examVersion.findUniqueOrThrow({
      where: { id: detail.versionId },
    });
    const rules = (version.paper as unknown as Paper).sectioned;

    try {
      return await this.db.$transaction(async (tx) => {
        // Lock user row to serialize concurrent start() requests and prevent duplicate IN_PROGRESS attempts
        await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;

        const existingByKey = await tx.examAttempt.findUnique({
          where: { userId_startKey: { userId, startKey: key } },
          include: { version: { select: { examId: true } } },
        });
        if (existingByKey) {
          if (existingByKey.version.examId !== examId || existingByKey.mode !== mode) {
            throw new ConflictException('Mã bắt đầu đã dùng cho một bài thi khác.');
          }
          return { id: existingByKey.id };
        }

        const inProgressList = await tx.examAttempt.findMany({
          where: {
            userId,
            mode,
            status: 'IN_PROGRESS',
            version: { examId },
          },
          orderBy: { startedAt: 'desc' },
          include: { version: { include: { exam: true } }, user: true },
        });
        for (const prev of inProgressList) {
          const synced = await this.synchronize(tx, prev);
          if (synced.status === 'IN_PROGRESS') {
            return { id: synced.id };
          }
        }

        // Re-check single-attempt contest rule after finalizing any stale IN_PROGRESS attempt
        if (!isStaff && runningContest && !isAlwaysOpenRunning) {
          const doneNow = await tx.examAttempt.findFirst({
            where: {
              userId,
              mode: 'SIMULATION',
              status: { in: ['SUBMITTED', 'EXPIRED'] },
              OR: [
                { contestId: runningContest.id },
                {
                  version: { examId },
                  startedAt: { gte: runningContest.startsAt, lte: runningContest.endsAt },
                },
              ],
            },
            select: { id: true },
          });
          if (doneNow) {
            throw new ForbiddenException(
              'Bạn đã hoàn thành lượt thi cho kỳ thi này. Mỗi thí sinh chỉ được làm bài một lần trong thời gian thi chính thức.',
            );
          }
        }

        const startedAt = new Date();
        if (!isStaff && runningContest && runningContest.endsAt.getTime() <= startedAt.getTime()) {
          throw new ForbiddenException('Kỳ thi đã kết thúc.');
        }

        // Always grant the full attempt duration (e.g. 90 minutes) once entered, even if submission falls after contest endsAt
        const rawPhase = rules ? initialPhase(rules, startedAt.getTime()) : undefined;
        const durationMinutes = activeContest?.timeLimitMinutes ?? detail.minutes;
        const effectiveDeadlineMs = rawPhase
          ? new Date(rawPhase.deadline).getTime()
          : startedAt.getTime() + durationMinutes * 60000;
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
            contestId: activeContest?.id ?? null,
            isPreview: isStaff,
            hardDeadline: null,
            ...(phase ? { phase: json(phase) } : {}),
          },
        });
        await tx.auditLog.create({
          data: {
            userId,
            event: 'ATTEMPT_STARTED',
            resourceId: a.id,
            metadata: {
              mode,
              versionId: detail.versionId,
              contestId: activeContest?.id ?? null,
              isPreview: isStaff,
            },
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

  private async canReviewAttempt(
    exam: {
      id: string;
      published: boolean;
      kind: string;
      reviewPolicy: string;
      answersPublished: boolean;
      releaseAt: Date | null;
    },
    contestId: string | null,
    isStaff: boolean,
  ): Promise<boolean> {
    if (isStaff) return true;
    if (exam.reviewPolicy === 'NEVER') return false;

    if (contestId) {
      const contest = await this.db.contest.findUnique({
        where: { id: contestId },
        select: { answersPublished: true },
      });
      if (contest) {
        return contest.answersPublished;
      }
    }

    const now = new Date();
    const nonEndedUnpublishedContest = await this.db.contest.findFirst({
      where: {
        examId: exam.id,
        endsAt: { gte: now },
        answersPublished: false,
      },
      select: { id: true },
    });
    if (nonEndedUnpublishedContest) return false;

    const publishedAnswerContest = await this.db.contest.findFirst({
      where: {
        examId: exam.id,
        published: true,
        answersPublished: true,
      },
      select: { id: true },
    });
    if (publishedAnswerContest) return true;

    return Boolean(exam.answersPublished);
  }

  private async getInternal(id: string, userId: string, includePaperAfterFinish: boolean): Promise<Attempt> {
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
    const isStaff = a.user.roles.includes('ADMIN') || a.user.roles.includes('TEACHER');
    const subject = await this.db.subject.findUniqueOrThrow({
      where: { slug: metadata.subjectSlug },
    });
    const fullPaper = a.version.paper as unknown as Paper;
    const phase = a.phase as unknown as SectionPhase | undefined;
    let paper = phase ? currentPaper(fullPaper, phase) : fullPaper;
    const totalQuestions = phase
      ? selectedPaper(fullPaper, phase).questions.length
      : fullPaper.questions.length;

    if (!includePaperAfterFinish && a.status !== 'IN_PROGRESS' && !isStaff) {
      const reviewAllowed = await this.canReviewAttempt(metadata, a.contestId, false);
      if (!reviewAllowed) {
        paper = { ...paper, questions: [], passages: [] };
      }
    }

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
      questionCount: totalQuestions,
      maxPoints: a.version.maxPoints,
      updatedAt: metadata.updatedAt.toISOString(),
      versionId: a.version.id,
      source: a.version.source,
      description: a.version.description,
      structureVersion: a.version.structureVersion,
      uiVersion: a.version.uiVersion,
      sections: paper.sections,
      modes:
        metadata.releaseAt !== null && metadata.releaseAt.getTime() <= Date.now()
          ? ['SIMULATION', 'PRACTICE']
          : ['SIMULATION'],
      reviewPolicy: metadata.reviewPolicy,
      releaseAt: metadata.releaseAt?.toISOString() ?? null,
    };

    return {
      ...(phase
        ? {
            phase,
            choices: fullPaper.sectioned!.branches.map((b) => ({ id: b.id, title: b.title })),
          }
        : {}),
      id: a.id,
      exam,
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

  async get(id: string, userId: string): Promise<Attempt> {
    return this.getInternal(id, userId, false);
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
    const current = await this.getInternal(id, userId, true);
    if (current.status === 'IN_PROGRESS') throw new ForbiddenException('Bài thi chưa kết thúc.');
    const a = await this.db.examAttempt.findUniqueOrThrow({
      where: { id },
      include: { version: { include: { exam: true } }, user: true },
    });
    const isStaff = a.user.roles.includes('ADMIN') || a.user.roles.includes('TEACHER');
    const rawGrade = a.grade as unknown as Grade;
    const canReview = await this.canReviewAttempt(a.version.exam, a.contestId, isStaff);

    // Exclude pilot questions from answered/completed/unanswered stats
    const scoredPaper: Paper = {
      ...current.paper,
      questions: current.paper.questions.filter((q) => !q.isPilot),
    };
    const p = progress(scoredPaper, current.answers);
    const scoredQuestions = rawGrade.questions.filter((q) => q.maxPoints > 0 || q.points === null);

    // Build explicit essay feedback payload (always visible to the student once graded by teacher,
    // without leaking per-question objective answer keys while review is locked)
    const essayQuestionIds = new Set(
      scoredPaper.questions.filter((q) => q.kind === 'ESSAY').map((q) => q.id),
    );
    const essayFeedback = scoredPaper.questions
      .filter((q) => q.kind === 'ESSAY')
      .map((q) => {
        const gq = rawGrade.questions.find((item) => item.questionId === q.id);
        const ans = current.answers[q.id]?.value;
        return {
          questionId: q.id,
          number: q.number,
          maxPoints: q.maxPoints,
          points: gq?.points ?? null,
          comment: gq?.comment?.trim() ?? '',
          studentAnswer: typeof ans === 'string' ? ans : '',
          ...(gq?.rubric ? { rubric: gq.rubric } : {}),
        };
      });

    // Redact per-question and per-section objective points while review is locked (prevents answer-key oracle)
    const grade: Grade = canReview
      ? rawGrade
      : {
          ...rawGrade,
          sections: rawGrade.sections.map((s) => ({
            ...s,
            points: 0,
          })),
          questions: rawGrade.questions.map((q) =>
            essayQuestionIds.has(q.questionId)
              ? { ...q, correct: null }
              : {
                  ...q,
                  points: q.points === null ? null : 0,
                  correct: null,
                },
          ),
        };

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
      ...(essayFeedback.length > 0 ? { essayFeedback } : {}),
      completed: p.completed,
      correct: canReview ? scoredQuestions.filter((q) => q.correct === true).length : 0,
      wrong: canReview ? scoredQuestions.filter((q) => q.correct === false && q.answered).length : 0,
      unanswered: scoredQuestions.filter((q) => !q.answered).length,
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

  async review(id: string, userId: string) {
    const a = await this.getInternal(id, userId, true);
    if (a.status === 'IN_PROGRESS') throw new ForbiddenException('Chưa được xem đáp án.');
    const stored = await this.db.examAttempt.findUniqueOrThrow({
      where: { id },
      include: { version: { include: { exam: true } }, user: true },
    });
    const isStaff = stored.user.roles.includes('ADMIN') || stored.user.roles.includes('TEACHER');
    const reviewAllowed = await this.canReviewAttempt(
      stored.version.exam,
      stored.contestId,
      isStaff,
    );
    if (!reviewAllowed) {
      throw new ForbiddenException(
        'Đáp án chưa được giáo viên hoặc quản trị viên công bố.',
      );
    }
    // Filter answerKey strictly to questions in the candidate's selected paper (excluding pilot questions)
    const allowedIds = new Set(a.paper.questions.filter((q) => !q.isPilot).map((q) => q.id));
    const rawKey = stored.version.answerKey as unknown as AnswerKey;
    const solutions = Object.fromEntries(
      Object.entries(rawKey).filter(([qid]) => allowedIds.has(qid)),
    );
    const grade = stored.grade as unknown as Grade;
    return { paper: a.paper, answers: a.answers, solutions, grade };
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
