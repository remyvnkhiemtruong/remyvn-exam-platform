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
import { redactLogText } from '../common/redact.ts';
import {
  ATTEMPT_SAVE_GRACE_MS,
  evaluateCanReviewAttempt,
  isAlwaysOpenContestEnd,
} from '../common/review-policy.ts';
import { digest } from '../common/security.ts';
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
const SESSION_SWEEP_INTERVAL_MS = 10 * 60 * 1000;
const SWEEP_FAILURE_BACKOFF_MS = 60 * 1000;
const MAX_SWEEP_FAILURE_BACKOFF_MS = 15 * 60 * 1000;
const MAX_SWEEP_FAILURE_ENTRIES = 1_000;

function effectiveDeadlineMs(a: { deadline: Date; hardDeadline?: Date | null }): number {
  return a.hardDeadline
    ? Math.min(a.deadline.getTime(), a.hardDeadline.getTime())
    : a.deadline.getTime();
}

function isTeacherRestrictedExam(exam: {
  kind: string;
  published: boolean;
  lifecycleStatus?: string;
}): boolean {
  return (
    exam.kind === 'OFFICIAL' ||
    exam.kind === 'INTERNAL' ||
    !exam.published ||
    exam.lifecycleStatus === 'ARCHIVED'
  );
}

@Injectable()
export class AttemptService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private sweeping = false;
  private lastSessionSweepAt = 0;
  private logger = new Logger(AttemptService.name);
  private accessCodeFails = new Map<string, { count: number; lockedUntil: number; lastAt: number }>();
  private sweepFailures = new Map<string, { count: number; retryAfter: number }>();

  constructor(@Inject(DbService) private db: DbService) {}

  onModuleInit() {
    this.timer = setInterval(() => {
      void this.sweep().catch((error) =>
        this.logger.error(redactLogText(error instanceof Error ? error.message : String(error))),
      );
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
      return effectiveDeadlineMs(a) <= Date.now()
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
        phase = stepPhase(rules, current, Date.now(), branch, hardMs, rules.branches[0]?.id);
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
    const rawSubmitted = reason === 'EXPIRED' ? new Date(effectiveDeadlineMs(a)) : now;
    const submittedAt =
      rawSubmitted.getTime() < a.startedAt.getTime() ? a.startedAt : rawSubmitted;

    const fullPaper = a.version.paper as unknown as Paper;
    const origPhase = a.phase as unknown as SectionPhase | null;
    let resolvedPhase = origPhase;
    let phaseUpdated = false;
    if (fullPaper.sectioned) {
      const fallbackBranch = fullPaper.sectioned.branches[0]?.id ?? null;
      if (!resolvedPhase) {
        resolvedPhase = {
          section: 3,
          stage: 'DONE',
          branch: fallbackBranch,
          deadline: submittedAt.toISOString(),
        };
        phaseUpdated = true;
      } else if (!resolvedPhase.branch && fallbackBranch) {
        resolvedPhase = { ...resolvedPhase, branch: fallbackBranch };
        phaseUpdated = true;
      }
    }

    const grade = gradePaper(
      resolvedPhase ? selectedPaper(fullPaper, resolvedPhase) : fullPaper,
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
      data: {
        status: reason,
        submittedAt,
        grade: json(grade),
        pendingManual: Boolean(grade.pendingManual),
        ...(phaseUpdated && resolvedPhase ? { phase: json(resolvedPhase) } : {}),
      },
      include: { version: { include: { exam: true } }, user: true },
    });
  }

  private recordSweepFailure(attemptId: string) {
    const now = Date.now();
    if (this.sweepFailures.size >= MAX_SWEEP_FAILURE_ENTRIES) {
      for (const [k, v] of this.sweepFailures) {
        if (v.retryAfter <= now) {
          this.sweepFailures.delete(k);
        }
      }
      if (this.sweepFailures.size >= MAX_SWEEP_FAILURE_ENTRIES) {
        const oldestKey = this.sweepFailures.keys().next().value;
        if (oldestKey !== undefined) this.sweepFailures.delete(oldestKey);
      }
    }
    const prev = this.sweepFailures.get(attemptId);
    const count = (prev?.count ?? 0) + 1;
    const backoff = Math.min(
      MAX_SWEEP_FAILURE_BACKOFF_MS,
      SWEEP_FAILURE_BACKOFF_MS * Math.pow(2, Math.min(count - 1, 4)),
    );
    this.sweepFailures.set(attemptId, { count, retryAfter: now + backoff });
  }

  private async sweep() {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const now = Date.now();
      const skipIds: string[] = [];
      for (const [attemptId, info] of this.sweepFailures) {
        if (info.retryAfter > now) {
          skipIds.push(attemptId);
        } else if (now - info.retryAfter > MAX_SWEEP_FAILURE_BACKOFF_MS) {
          this.sweepFailures.delete(attemptId);
        }
      }

      const cutoff = new Date(now - ATTEMPT_SAVE_GRACE_MS);
      const expired =
        skipIds.length > 0
          ? await this.db.$queryRaw<Array<{ id: string }>>`
              SELECT "id" FROM "ExamAttempt"
              WHERE "status" = 'IN_PROGRESS'
                AND LEAST("deadline", COALESCE("hardDeadline", "deadline")) <= ${cutoff}
                AND "id" NOT IN (${Prisma.join(skipIds)})
              ORDER BY LEAST("deadline", COALESCE("hardDeadline", "deadline")) ASC
              LIMIT 50
            `
          : await this.db.$queryRaw<Array<{ id: string }>>`
              SELECT "id" FROM "ExamAttempt"
              WHERE "status" = 'IN_PROGRESS'
                AND LEAST("deadline", COALESCE("hardDeadline", "deadline")) <= ${cutoff}
              ORDER BY LEAST("deadline", COALESCE("hardDeadline", "deadline")) ASC
              LIMIT 50
            `;
      for (const row of expired) {
        try {
          await this.db.$transaction(async (tx) => {
            const lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
              SELECT "id" FROM "ExamAttempt" WHERE "id" = ${row.id} FOR UPDATE SKIP LOCKED
            `;
            if (lockedRows.length === 0) return;
            const a = await this.owned(tx, row.id);
            if (
              a.status === 'IN_PROGRESS' &&
              effectiveDeadlineMs(a) <= Date.now() - ATTEMPT_SAVE_GRACE_MS
            ) {
              await this.synchronize(tx, a);
            }
          });
          this.sweepFailures.delete(row.id);
        } catch (err) {
          this.recordSweepFailure(row.id);
          const msg = redactLogText(err instanceof Error ? err.message : String(err));
          this.logger.error(`Sweep failed for attempt ${row.id}: ${msg}`);
        }
      }
      if (Date.now() - this.lastSessionSweepAt >= SESSION_SWEEP_INTERVAL_MS) {
        this.lastSessionSweepAt = Date.now();
        try {
          await this.db.session.deleteMany({ where: { expiresAt: { lt: new Date() } } });
        } catch (err) {
          const msg = redactLogText(err instanceof Error ? err.message : String(err));
          this.logger.error(`Session sweep failed: ${msg}`);
        }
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
    const isAdmin = actor.roles.includes('ADMIN');
    const isTeacher = !isAdmin && actor.roles.includes('TEACHER');
    const isStaff = isAdmin || isTeacher;
    const nowDate = new Date();
    const nowMs = nowDate.getTime();

    // Always load ALL published contests for examId (never pre-filter by requestedContestId)
    const [allPublishedContests, examAccessInfo, enrolledClassCount] = await Promise.all([
      this.db.contest.findMany({
        where: { examId, published: true },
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
          id: true,
          kind: true,
          published: true,
          lifecycleStatus: true,
          releaseAt: true,
          accessCode: true,
          accessMode: true,
          type: { select: { status: true } },
          accessGrants: { select: { userId: true, className: true, grade: true } },
          versions: {
            orderBy: { version: 'desc' },
            take: 1,
            select: { id: true, minutes: true, paper: true },
          },
        },
      }),
      !isStaff
        ? this.db.onlineClassMember.count({
            where: { userId, onlineClass: { published: true } },
          })
        : Promise.resolve(0),
    ]);

    if (!examAccessInfo || examAccessInfo.type.status !== 'ACTIVE') {
      throw new NotFoundException('Đề thi không tồn tại hoặc chưa phát hành.');
    }
    if (!isAdmin && examAccessInfo.lifecycleStatus === 'ARCHIVED') {
      throw new ForbiddenException('Đề thi này đã được lưu trữ và không còn mở làm bài.');
    }
    if (isTeacher) {
      if (examAccessInfo.kind === 'OFFICIAL' || examAccessInfo.kind === 'INTERNAL') {
        throw new ForbiddenException(
          'Giáo viên không có quyền xem trước hoặc làm đề thi chính thức hoặc nội bộ.',
        );
      }
      if (!examAccessInfo.published) {
        throw new ForbiddenException('Giáo viên không có quyền xem trước đề thi chưa phát hành.');
      }
    }
    const version = examAccessInfo.versions[0];
    if (!version) {
      throw new NotFoundException('Đề chưa có phiên bản phát hành.');
    }

    type ContestWithClass = (typeof allPublishedContests)[number];

    const allowGroupGrants = actor.examAccess || enrolledClassCount > 0;
    const hasDirectExamGrant = examAccessInfo.accessGrants.some(
      (g) =>
        (g.userId && g.userId === actor.id) ||
        (allowGroupGrants &&
          ((g.className &&
            actor.className &&
            g.className.trim().toUpperCase() === actor.className.trim().toUpperCase()) ||
            (g.grade !== null && actor.grade !== null && g.grade === actor.grade))),
    );

    const isEligibleForContest = (c: ContestWithClass): boolean => {
      if (isStaff) return true;
      if (c.onlineClass) {
        if (!c.onlineClass.published) return false;
        if (c.onlineClass.members.length > 0) return true;
        if (examAccessInfo.accessMode === 'RESTRICTED' && !hasDirectExamGrant) return false;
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
      return examAccessInfo.accessMode === 'RESTRICTED' ? hasDirectExamGrant : actor.examAccess;
    };

    const pickContest = (list: ContestWithClass[]): ContestWithClass | null => {
      if (list.length === 0) return null;
      if (isStaff) return list[0]!;
      const pickFrom = (subset: ContestWithClass[]): ContestWithClass | null => {
        if (subset.length === 0) return null;
        const memberMatch = subset.find(
          (c) => c.onlineClass?.published && c.onlineClass.members.length > 0,
        );
        if (memberMatch) return memberMatch;
        return subset.find(isEligibleForContest) ?? null;
      };
      const fixed = list.filter((c) => !isAlwaysOpenContestEnd(c.endsAt));
      const fixedPick = pickFrom(fixed);
      if (fixedPick) return fixedPick;
      return pickFrom(list.filter((c) => isAlwaysOpenContestEnd(c.endsAt)));
    };

    const allRunningContests = allPublishedContests
      .filter((c) => c.startsAt.getTime() <= nowMs && c.endsAt.getTime() >= nowMs)
      .sort((a, b) => {
        const fixedDiff =
          Number(isAlwaysOpenContestEnd(a.endsAt)) - Number(isAlwaysOpenContestEnd(b.endsAt));
        if (fixedDiff !== 0) return fixedDiff;
        return b.startsAt.getTime() - a.startsAt.getTime();
      });
    const allUpcomingContests = allPublishedContests
      .filter((c) => c.startsAt.getTime() > nowMs)
      .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
    const allVirtualContests = allPublishedContests
      .filter((c) => c.endsAt.getTime() < nowMs && c.allowVirtualAfterEnd)
      .sort((a, b) => b.endsAt.getTime() - a.endsAt.getTime());

    const hasAnyBlockingFixedUnpublished = allPublishedContests.some(
      (c) => !isAlwaysOpenContestEnd(c.endsAt) && c.endsAt.getTime() >= nowMs && !c.answersPublished,
    );

    const eligibleRunningContests = allRunningContests.filter(isEligibleForContest);
    const eligibleUpcomingContests = allUpcomingContests.filter(isEligibleForContest);
    const eligibleVirtualContests = allVirtualContests.filter(isEligibleForContest);

    let runningContest: ContestWithClass | null = null;
    let virtualContest: ContestWithClass | null = null;
    let activeContest: ContestWithClass | null = null;

    if (requestedContestId) {
      const requested = allPublishedContests.find((c) => c.id === requestedContestId);
      if (!requested) {
        throw new NotFoundException('Không tìm thấy kỳ thi tương ứng với đề này.');
      }
      if (!isStaff && !isEligibleForContest(requested)) {
        throw new ForbiddenException('Bạn không có quyền tham gia kỳ thi này.');
      }
      const isReqUpcoming = requested.startsAt.getTime() > nowMs;
      const isReqRunning =
        requested.startsAt.getTime() <= nowMs && requested.endsAt.getTime() >= nowMs;
      if (isReqUpcoming) {
        if (!isStaff) {
          throw new ForbiddenException(
            'Kỳ thi chưa đến giờ mở. Vui lòng quay lại khi đến giờ thi.',
          );
        }
        activeContest = requested;
      } else if (isReqRunning) {
        if (!isStaff && isAlwaysOpenContestEnd(requested.endsAt)) {
          const otherBlockingFixedRunning = eligibleRunningContests.some(
            (c) => c.id !== requested.id && !isAlwaysOpenContestEnd(c.endsAt),
          );
          const otherBlockingFixedUpcoming = eligibleUpcomingContests.some(
            (c) =>
              c.id !== requested.id &&
              !isAlwaysOpenContestEnd(c.endsAt) &&
              !c.answersPublished,
          );
          if (otherBlockingFixedRunning || otherBlockingFixedUpcoming) {
            throw new ForbiddenException(
              'Đề thi này đang thuộc kỳ thi đang mở hoặc sắp diễn ra. Vui lòng tham gia đúng kỳ thi chính thức.',
            );
          }
        }
        runningContest = requested;
        activeContest = requested;
      } else {
        if (!isStaff && !requested.allowVirtualAfterEnd) {
          throw new ForbiddenException('Kỳ thi đã kết thúc và không mở luyện tập sau giờ thi.');
        }
        const otherBlockingRunning = eligibleRunningContests.some((c) => c.id !== requested.id);
        const otherBlockingUpcoming = eligibleUpcomingContests.some(
          (c) => c.id !== requested.id && !c.answersPublished,
        );
        if (!isStaff && (otherBlockingRunning || otherBlockingUpcoming)) {
          throw new ForbiddenException(
            'Đề thi này đang thuộc kỳ thi đang mở hoặc sắp diễn ra. Không thể vào thi qua kỳ thi cũ.',
          );
        }
        virtualContest = requested.allowVirtualAfterEnd ? requested : null;
        activeContest = requested;
      }
    } else {
      const eligibleRunningFixed = eligibleRunningContests.filter(
        (c) => !isAlwaysOpenContestEnd(c.endsAt),
      );
      const eligibleRunningAlwaysOpen = eligibleRunningContests.filter((c) =>
        isAlwaysOpenContestEnd(c.endsAt),
      );
      const eligibleUpcomingFixedUnpublished = eligibleUpcomingContests.filter(
        (c) => !isAlwaysOpenContestEnd(c.endsAt) && !c.answersPublished,
      );

      runningContest = pickContest(eligibleRunningFixed);
      if (!runningContest) {
        if (!isStaff && eligibleUpcomingFixedUnpublished.length > 0) {
          throw new ForbiddenException(
            'Kỳ thi chưa đến giờ mở. Vui lòng quay lại khi đến giờ thi.',
          );
        }
        runningContest = pickContest(eligibleRunningAlwaysOpen);
      }
      const eligibleUpcoming = pickContest(eligibleUpcomingContests);
      if (!isStaff && eligibleUpcoming && !runningContest) {
        throw new ForbiddenException('Kỳ thi chưa đến giờ mở. Vui lòng quay lại khi đến giờ thi.');
      }
      virtualContest = runningContest ? null : pickContest(eligibleVirtualContests);
      const eligibleEndedContests = allPublishedContests
        .filter((c) => c.endsAt.getTime() < nowMs && !c.allowVirtualAfterEnd)
        .filter(isEligibleForContest);
      if (!isStaff && !runningContest && !virtualContest && eligibleEndedContests.length > 0) {
        throw new ForbiddenException('Kỳ thi đã kết thúc và không mở luyện tập sau giờ thi.');
      }
      activeContest = runningContest ?? virtualContest;
    }

    const isEnrolledClassMember = Boolean(
      activeContest?.onlineClass?.published && activeContest.onlineClass.members.length > 0,
    );

    if (!isStaff) {
      if (!runningContest && !virtualContest && !examAccessInfo.published) {
        throw new ForbiddenException('Kỳ thi đã kết thúc và không mở luyện tập sau giờ thi.');
      }
      if (activeContest?.onlineClass && !activeContest.onlineClass.published) {
        throw new ForbiddenException('Lớp học trực tuyến của kỳ thi này hiện đang ẩn.');
      }
      if (!actor.examAccess && !isEnrolledClassMember && !hasDirectExamGrant) {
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
      if (
        examAccessInfo.accessMode === 'RESTRICTED' &&
        !isEnrolledClassMember &&
        !hasDirectExamGrant
      ) {
        throw new ForbiddenException(
          'Đề thi này chỉ mở cho danh sách khối, lớp hoặc học sinh được phân quyền.',
        );
      }
      const enteringRunningFixedContest = Boolean(
        runningContest && !isAlwaysOpenContestEnd(runningContest.endsAt),
      );
      if (!enteringRunningFixedContest && hasAnyBlockingFixedUnpublished) {
        throw new ForbiddenException(
          'Đề thi này đang được giữ cho kỳ thi chính thức đang mở hoặc sắp diễn ra.',
        );
      }
    }

    const requiredCode = activeContest?.accessCode?.trim() || examAccessInfo.accessCode?.trim();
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
      (examAccessInfo.releaseAt !== null &&
        examAccessInfo.releaseAt.getTime() <= Date.now()) ||
      Boolean(!runningContest && virtualContest);
    if (!isStaff && mode === 'PRACTICE' && (runningContest || !examEnded)) {
      throw new ForbiddenException(
        'Chế độ luyện tập hiện đang tắt và chỉ khả dụng sau khi kỳ thi kết thúc.',
      );
    }

    // Enforce single attempt per student during a scheduled live contest (always-open contests allow repeated 90-min attempts)
    const isAlwaysOpenRunning = Boolean(
      runningContest && isAlwaysOpenContestEnd(runningContest.endsAt),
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
              contestId: null,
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

    const rules = (version.paper as unknown as Paper).sectioned;
    const targetContestId = activeContest?.id ?? null;

    try {
      return await this.db.$transaction(async (tx) => {
        // Use transaction-scoped advisory lock instead of User FOR UPDATE to avoid AB-BA deadlocks with AuditLog FK checks
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('user:' || ${userId}, 0))`;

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

        // Prevent parallel cross-contest SIMULATION or PRACTICE while an IN_PROGRESS SIMULATION exists on this exam
        if (!isStaff) {
          const activeSimulations = await tx.examAttempt.findMany({
            where: {
              userId,
              mode: 'SIMULATION',
              status: 'IN_PROGRESS',
              version: { examId },
            },
            orderBy: { startedAt: 'desc' },
            select: { id: true },
          });
          for (const simRef of activeSimulations) {
            await this.lock(tx, simRef.id);
            const sim = await this.owned(tx, simRef.id, userId);
            const syncedSim = await this.synchronize(tx, sim);
            if (syncedSim.status === 'IN_PROGRESS') {
              if (mode === 'PRACTICE') {
                throw new ForbiddenException(
                  'Bạn đang có lượt thi chính thức chưa kết thúc cho đề này. Vui lòng hoàn thành lượt thi trước khi mở chế độ luyện tập.',
                );
              }
              if ((syncedSim.contestId ?? null) !== targetContestId) {
                throw new ForbiddenException(
                  'Bạn đang có lượt thi chính thức chưa kết thúc cho đề này. Vui lòng hoàn thành hoặc nộp bài trước.',
                );
              }
            }
          }
        }

        const inProgressList = await tx.examAttempt.findMany({
          where: {
            userId,
            mode,
            status: 'IN_PROGRESS',
            contestId: targetContestId,
            version: { examId },
          },
          orderBy: { startedAt: 'desc' },
          select: { id: true },
        });
        for (const prevRef of inProgressList) {
          await this.lock(tx, prevRef.id);
          const prev = await this.owned(tx, prevRef.id, userId);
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
                  contestId: null,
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
        const rawPhase = rules
          ? initialPhase(rules, startedAt.getTime(), undefined, rules.branches[0]?.id)
          : undefined;
        const durationMinutes = activeContest?.timeLimitMinutes ?? version.minutes;
        const computedDeadlineMs = rawPhase
          ? new Date(rawPhase.deadline).getTime()
          : startedAt.getTime() + durationMinutes * 60000;
        const phase = rawPhase
          ? { ...rawPhase, deadline: new Date(computedDeadlineMs).toISOString() }
          : undefined;

        const a = await tx.examAttempt.create({
          data: {
            userId,
            versionId: version.id,
            startKey: key,
            mode,
            startedAt,
            deadline: new Date(computedDeadlineMs),
            contestId: targetContestId,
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
              versionId: version.id,
              contestId: targetContestId,
              isPreview: isStaff,
            },
          },
        });
        return { id: a.id };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const target = (error.meta as { target?: unknown } | undefined)?.target;
        const isStartKeyConflict =
          (Array.isArray(target) && target.includes('startKey')) ||
          (typeof target === 'string' && target.includes('startKey'));
        if (isStartKeyConflict) {
          const a = await this.db.examAttempt.findUniqueOrThrow({
            where: { userId_startKey: { userId, startKey: key } },
            include: { version: { select: { examId: true } } },
          });
          if (a.version.examId !== examId || a.mode !== mode)
            throw new ConflictException('Mã bắt đầu không hợp lệ.');
          return { id: a.id };
        }
      }
      throw error;
    }
  }

  async mine(userId: string, limit = 50) {
    const take = Math.min(100, Math.max(1, Math.trunc(limit) || 50));
    const rows = await this.db.examAttempt.findMany({
      where: { userId },
      orderBy: { startedAt: 'desc' },
      take,
      select: {
        id: true,
        mode: true,
        status: true,
        startedAt: true,
        submittedAt: true,
        pendingManual: true,
        grade: true,
        version: {
          select: {
            maxPoints: true,
            exam: {
              select: {
                id: true,
                title: true,
                typeCode: true,
                subject: { select: { name: true } },
              },
            },
          },
        },
      },
    });
    return {
      items: rows.map((a) => {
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
          examId: a.version.exam.id,
          title: a.version.exam.title,
          typeCode: a.version.exam.typeCode,
          subjectName: a.version.exam.subject.name,
          mode: a.mode as Mode,
          status: a.status as AttemptStatus,
          startedAt: a.startedAt.toISOString(),
          submittedAt: a.submittedAt?.toISOString() ?? null,
          score,
          maxPoints: g?.maxPoints ?? a.version.maxPoints,
          pendingManual: Boolean(a.pendingManual || g?.pendingManual),
        };
      }),
    };
  }

  private async canUserReviewAttempt(
    exam: {
      id: string;
      published: boolean;
      kind: string;
      lifecycleStatus: string;
      reviewPolicy: string;
      answersPublished: boolean;
      releaseAt: Date | null;
    },
    contestId: string | null,
    roles: string[],
    userId: string,
  ): Promise<boolean> {
    const isAdmin = roles.includes('ADMIN');
    const isTeacher = !isAdmin && roles.includes('TEACHER');
    if (isTeacher) {
      return !isTeacherRestrictedExam(exam);
    }
    return evaluateCanReviewAttempt(this.db, exam, contestId, {
      isAdmin,
      isStaff: isAdmin,
      userId,
      now: new Date(),
    });
  }

  private async getWithStored(
    id: string,
    userId: string,
    includePaperAfterFinish: boolean,
  ): Promise<{ attempt: Attempt; stored: StoredAttempt }> {
    let a = await this.owned(this.db, id, userId);
    const now = Date.now();
    const needsSync = a.status === 'IN_PROGRESS' && effectiveDeadlineMs(a) <= now;
    if (needsSync) {
      a = await this.db.$transaction(async (tx) => {
        await this.lock(tx, id);
        const locked = await this.owned(tx, id, userId);
        return this.synchronize(tx, locked);
      });
    }
    // Use the attempt's immutable snapshot, never the latest catalog version.
    const metadata = a.version.exam;
    const isAdmin = a.user.roles.includes('ADMIN');
    const isTeacher = !isAdmin && a.user.roles.includes('TEACHER');
    if (isTeacher && isTeacherRestrictedExam(metadata) && a.status === 'IN_PROGRESS') {
      throw new ForbiddenException(
        'Giáo viên không có quyền truy cập đề thi chính thức, nội bộ hoặc chưa phát hành.',
      );
    }
    const subject = await this.db.subject.findUniqueOrThrow({
      where: { slug: metadata.subjectSlug },
    });
    const fullPaper = a.version.paper as unknown as Paper;
    const rawPhase = a.phase as unknown as SectionPhase | null;
    const phase: SectionPhase | undefined = rawPhase
      ? fullPaper.sectioned && rawPhase.stage === 'DONE' && !rawPhase.branch
        ? { ...rawPhase, branch: fullPaper.sectioned.branches[0]?.id ?? null }
        : rawPhase
      : undefined;
    let paper = phase ? currentPaper(fullPaper, phase) : fullPaper;
    const selectedBranch =
      fullPaper.sectioned && phase?.branch
        ? fullPaper.sectioned.branches.find((b) => b.id === phase.branch)
        : undefined;
    const totalQuestions = fullPaper.sectioned
      ? fullPaper.questions.length +
        (selectedBranch?.questions.length ?? fullPaper.sectioned.branches[0]?.questions.length ?? 0)
      : fullPaper.questions.length;

    if (!includePaperAfterFinish && a.status !== 'IN_PROGRESS') {
      const reviewAllowed = await this.canUserReviewAttempt(
        metadata,
        a.contestId,
        a.user.roles,
        userId,
      );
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

    const attempt: Attempt = {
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
      deadline: new Date(effectiveDeadlineMs(a)).toISOString(),
      submittedAt: a.submittedAt?.toISOString() ?? null,
      serverTime: new Date().toISOString(),
      revision: a.revision,
      answers: a.answers as unknown as AnswerMap,
      currentQuestion: a.currentQuestion,
      paper,
      candidate: publicUser(a.user),
    };

    return { attempt, stored: a };
  }

  async get(id: string, userId: string): Promise<Attempt> {
    const { attempt } = await this.getWithStored(id, userId, false);
    return attempt;
  }

  async status(id: string, userId: string) {
    const row = await this.db.examAttempt.findUnique({
      where: { id },
      select: {
        id: true,
        userId: true,
        status: true,
        revision: true,
        deadline: true,
        hardDeadline: true,
        phase: true,
      },
    });
    if (!row || row.userId !== userId) {
      throw new NotFoundException('Không tìm thấy lượt thi.');
    }

    let current: {
      id: string;
      status: string;
      revision: number;
      deadline: Date;
      hardDeadline: Date | null;
      phase: Prisma.JsonValue;
    } = row;

    const syncThreshold = row.phase ? Date.now() : Date.now() - ATTEMPT_SAVE_GRACE_MS;
    if (row.status === 'IN_PROGRESS' && effectiveDeadlineMs(row) <= syncThreshold) {
      const synced = await this.db.$transaction(async (tx) => {
        await this.lock(tx, id);
        const locked = await this.owned(tx, id, userId);
        const lockedThreshold = locked.phase ? Date.now() : Date.now() - ATTEMPT_SAVE_GRACE_MS;
        if (locked.status === 'IN_PROGRESS' && effectiveDeadlineMs(locked) > lockedThreshold) {
          return locked;
        }
        return this.synchronize(tx, locked);
      });
      current = {
        id: synced.id,
        status: synced.status,
        revision: synced.revision,
        deadline: synced.deadline,
        hardDeadline: synced.hardDeadline,
        phase: synced.phase,
      };
    }

    const phase = (current.phase as unknown as SectionPhase | null) ?? null;
    return {
      id: current.id,
      status: current.status as AttemptStatus,
      revision: current.revision,
      serverTime: new Date().toISOString(),
      deadline: new Date(effectiveDeadlineMs(current)).toISOString(),
      phase,
    };
  }

  async save(id: string, userId: string, patch: AnswerPatch) {
    const outcome = await this.db.$transaction(async (tx) => {
      await this.lock(tx, id);
      const original = await this.owned(tx, id, userId);
      if (original.status !== 'IN_PROGRESS') return { closed: true as const };

      // Allow a 3-second final-flush grace window only while IN_PROGRESS so debounced
      // answers sent right at client expiry are not dropped due to network RTT or timer skew.
      const withinGrace = Date.now() <= effectiveDeadlineMs(original) + ATTEMPT_SAVE_GRACE_MS;
      let a = original;
      if (!withinGrace) {
        a = await this.synchronize(tx, original);
        if (a.revision !== original.revision) return { closed: true as const };
        if (a.status !== 'IN_PROGRESS') return { closed: true as const };
      }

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
      const status = effectiveDeadlineMs(a) <= Date.now() ? 'EXPIRED' : 'SUBMITTED';
      const done = await this.finish(tx, a, status, key);
      return { id: done.id, status: done.status, submittedAt: done.submittedAt?.toISOString() };
    });
  }

  async result(id: string, userId: string): Promise<Result> {
    const { attempt: current, stored: a } = await this.getWithStored(id, userId, true);
    if (current.status === 'IN_PROGRESS') throw new ForbiddenException('Bài thi chưa kết thúc.');
    const rawGrade = a.grade as unknown as Grade;
    const canReview = await this.canUserReviewAttempt(
      a.version.exam,
      a.contestId,
      a.user.roles,
      userId,
    );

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
    const { attempt: a, stored } = await this.getWithStored(id, userId, true);
    if (a.status === 'IN_PROGRESS') throw new ForbiddenException('Chưa được xem đáp án.');
    const isAdmin = stored.user.roles.includes('ADMIN');
    const isTeacher = !isAdmin && stored.user.roles.includes('TEACHER');
    if (isTeacher && isTeacherRestrictedExam(stored.version.exam)) {
      throw new ForbiddenException(
        'Giáo viên không có quyền xem đáp án đề thi chính thức, nội bộ hoặc chưa phát hành.',
      );
    }
    const reviewAllowed = await this.canUserReviewAttempt(
      stored.version.exam,
      stored.contestId,
      stored.user.roles,
      userId,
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
    const a = await this.db.examAttempt.findUnique({
      where: { id },
      select: { id: true, userId: true, status: true },
    });
    if (!a || a.userId !== userId) {
      throw new NotFoundException('Không tìm thấy lượt thi.');
    }
    if (a.status !== 'IN_PROGRESS') {
      throw new ConflictException('Lượt thi đã kết thúc.');
    }
    await this.db.auditLog.create({
      data: { userId, event: `CLIENT_${event}`, resourceId: id },
    });
    return { recorded: true };
  }
}
