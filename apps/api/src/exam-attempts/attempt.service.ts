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
  Optional,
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
import { SecurityStoreService } from '../security/security-store.service.ts';
import { SecurityPolicyService } from '../security/security-policy.service.ts';
import { SecurityMonitoringService } from '../security/security-monitoring.service.ts';
import { progress, validAnswer } from '../../../../packages/exam-core/src/index.ts';
import type {
  AnswerKey,
  AnswerMap,
  Attempt,
  AttemptStatus,
  AttemptTransferNotice,
  AttemptWatermark,
  ExamDetail,
  Grade,
  Mode,
  Paper,
  Result,
  ScoringRule,
  SecurityErrorCode,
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

export interface AttemptSessionContext {
  sessionId?: string;
  deviceId?: string | null;
  isSharedDevice?: boolean;
  sessionCreatedAt?: Date;
  clientControlVersion?: number;
  rawIp?: string | null;
}

export interface AttemptClientEventDetails {
  offlineDurationMs?: number;
  activeTabCount?: number;
}

type LeaseCheckAttempt = {
  id: string;
  userId: string;
  mode: string;
  status: string;
  startedAt: Date;
  contestId: string | null;
  isPreview?: boolean;
  boundDeviceId?: string | null;
  boundSessionId?: string | null;
  controlVersion?: number;
  transferCount?: number;
};

type LeaseViolation = {
  code: Extract<SecurityErrorCode, 'ATTEMPT_CONTROL_TRANSFERRED' | 'ATTEMPT_LOCKED_OTHER_DEVICE'>;
  message: string;
  details: {
    attemptId: string;
    controlVersion: number;
    canSelfResume: boolean;
    mode: Mode;
  };
  recordViolation: boolean;
  attempt: LeaseCheckAttempt;
};

type LeaseCheckResult = { ok: true; autoBind: boolean } | { ok: false; violation: LeaseViolation };

const json = (value: unknown) => value as Prisma.InputJsonValue;
const ACCESS_CODE_WINDOW_MS = 15 * 60 * 1000;
const ACCESS_CODE_MAX_FAILS = 6;
const MAX_ACCESS_CODE_BUCKETS = 10_000;
const SESSION_SWEEP_INTERVAL_MS = 10 * 60 * 1000;
const SWEEP_FAILURE_BACKOFF_MS = 60 * 1000;
const MAX_SWEEP_FAILURE_BACKOFF_MS = 15 * 60 * 1000;
const MAX_SWEEP_FAILURE_ENTRIES = 1_000;
const LEGACY_SESSION_GRACE_MS = 5_000;
const HEARTBEAT_DB_THROTTLE_MS = 60_000;
const MAX_HEARTBEAT_CACHE_ENTRIES = 20_000;
const CLIENT_EVENT_THROTTLE_MS = 3_000;
const MAX_EVENT_THROTTLE_ENTRIES = 20_000;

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
  private accessCodeFails = new Map<
    string,
    { count: number; lockedUntil: number; lastAt: number }
  >();
  private sweepFailures = new Map<string, { count: number; retryAfter: number }>();
  private heartbeatCache = new Map<
    string,
    {
      sessionId: string;
      deviceId: string | null;
      controlVersion: number;
      lastSeenAt: number;
      lastDbFlushAt: number;
    }
  >();
  private eventThrottle = new Map<string, number>();

  constructor(
    @Inject(DbService) private db: DbService,
    @Optional() @Inject(SecurityStoreService) private securityStore?: SecurityStoreService,
    @Optional() @Inject(SecurityPolicyService) private securityPolicy?: SecurityPolicyService,
    @Optional()
    @Inject(SecurityMonitoringService)
    private securityMonitoring?: SecurityMonitoringService,
  ) {}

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

  private isExamLockEnabled(): boolean {
    return Boolean(this.securityPolicy?.isExamLockEnabled());
  }

  private async lockUser(tx: Tx, userId: string) {
    if (typeof tx.$executeRaw === 'function') {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('user:' || ${userId}, 0))`;
    }
  }

  /**
   * Level 2 -> Level 3 lock order matching SecurityStoreService DAG:
   *   attempt:<attemptId> advisory lock -> SELECT ... FOR UPDATE.
   */
  private async lock(tx: Tx, id: string) {
    if (typeof tx.$executeRaw === 'function') {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('attempt:' || ${id}, 0))`;
    }
    await tx.$queryRaw`SELECT "id" FROM "ExamAttempt" WHERE "id" = ${id} FOR UPDATE`;
  }

  private async resolveSessionCreatedAt(
    ctx: AttemptSessionContext,
    client: DbService | Tx = this.db,
  ): Promise<Date | null> {
    if (ctx.sessionCreatedAt instanceof Date) {
      return ctx.sessionCreatedAt;
    }
    if (!ctx.sessionId) return null;
    if (!client.session || typeof client.session.findUnique !== 'function') {
      return null;
    }
    const row = await client.session
      .findUnique({ where: { id: ctx.sessionId }, select: { createdAt: true } })
      .catch(() => null);
    return row?.createdAt ?? null;
  }

  private async evaluateAttemptControl(
    attempt: LeaseCheckAttempt,
    ctx?: AttemptSessionContext,
    opts?: { client?: DbService | Tx; isMutation?: boolean },
  ): Promise<LeaseCheckResult> {
    if (
      attempt.status !== 'IN_PROGRESS' ||
      !this.isExamLockEnabled() ||
      attempt.isPreview ||
      !ctx
    ) {
      return { ok: true, autoBind: false };
    }

    const controlVersion = attempt.controlVersion ?? 1;
    const transferCount = attempt.transferCount ?? 0;
    const boundSessionId = attempt.boundSessionId ?? null;
    const boundDeviceId = attempt.boundDeviceId ?? null;
    const canSelfResume = attempt.mode === 'PRACTICE' && attempt.contestId === null;
    const mode = attempt.mode as Mode;

    const makeTransferred = (): LeaseCheckResult => ({
      ok: false,
      violation: {
        code: 'ATTEMPT_CONTROL_TRANSFERRED',
        message:
          'Quyền làm bài đã được chuyển sang thiết bị hoặc phiên khác. Bản nháp trên máy này không thể gửi lên.',
        details: {
          attemptId: attempt.id,
          controlVersion,
          canSelfResume,
          mode,
        },
        recordViolation: true,
        attempt,
      },
    });

    const makeLockedOther = (recordViolation: boolean): LeaseCheckResult => ({
      ok: false,
      violation: {
        code: 'ATTEMPT_LOCKED_OTHER_DEVICE',
        message: 'Lượt thi này đang được mở trên thiết bị hoặc phiên khác.',
        details: {
          attemptId: attempt.id,
          controlVersion,
          canSelfResume,
          mode,
        },
        recordViolation,
        attempt,
      },
    });

    // Legacy pre-migration attempt with neither boundSessionId nor boundDeviceId:
    // ONLY allow auto-binding if the current session already existed when the attempt started.
    if (boundSessionId === null && boundDeviceId === null) {
      if (!ctx.sessionId) {
        return makeLockedOther(Boolean(opts?.isMutation));
      }
      const sessionCreatedAt = await this.resolveSessionCreatedAt(ctx, opts?.client ?? this.db);
      if (
        sessionCreatedAt &&
        sessionCreatedAt.getTime() <= attempt.startedAt.getTime() + LEGACY_SESSION_GRACE_MS
      ) {
        if (ctx.clientControlVersion !== undefined && ctx.clientControlVersion !== controlVersion) {
          return makeTransferred();
        }
        return { ok: true, autoBind: true };
      }
      return makeLockedOther(Boolean(opts?.isMutation));
    }

    // Attempt bound to a device without a session id (rare edge): require matching device
    if (boundSessionId === null && boundDeviceId !== null) {
      if (ctx.clientControlVersion !== undefined && ctx.clientControlVersion < controlVersion) {
        return makeTransferred();
      }
      if (ctx.deviceId && ctx.deviceId === boundDeviceId && ctx.sessionId) {
        if (ctx.clientControlVersion !== undefined && ctx.clientControlVersion !== controlVersion) {
          return makeTransferred();
        }
        return { ok: true, autoBind: true };
      }
      return makeLockedOther(Boolean(opts?.isMutation));
    }

    // Active session binding check
    if (!ctx.sessionId || boundSessionId !== ctx.sessionId) {
      if (
        transferCount > 0 ||
        (ctx.clientControlVersion !== undefined && ctx.clientControlVersion < controlVersion)
      ) {
        return makeTransferred();
      }
      return makeLockedOther(Boolean(opts?.isMutation));
    }

    // Same sessionId: verify controlVersion & optional deviceId consistency
    if (ctx.clientControlVersion !== undefined && ctx.clientControlVersion !== controlVersion) {
      return makeTransferred();
    }
    if (boundDeviceId !== null && ctx.deviceId && boundDeviceId !== ctx.deviceId) {
      return makeLockedOther(true);
    }

    // Opportunistically fill boundDeviceId if legacy attempt only had boundSessionId
    const needsDeviceBackfill = boundDeviceId === null && Boolean(ctx.deviceId);
    return { ok: true, autoBind: needsDeviceBackfill };
  }

  /**
   * Persist EXAM_LOCK_VIOLATION audit + SecurityRiskEvent STRICTLY OUTSIDE any
   * attempt-locked transaction (preserves Level 1 -> Level 2 lock DAG & survives 409 rollback).
   */
  private async handleLockViolation(
    violation: LeaseViolation,
    action: string,
    ctx?: AttemptSessionContext,
  ): Promise<never> {
    if (violation.recordViolation) {
      const a = violation.attempt;
      const ipPrefix = this.securityPolicy?.redactIpPrefix(ctx?.rawIp) ?? null;

      await this.db.auditLog
        .create({
          data: {
            userId: a.userId,
            event: 'EXAM_LOCK_VIOLATION',
            resourceId: a.id,
            metadata: json({
              source: 'SERVER_VERIFIED',
              action,
              code: violation.code,
              mode: a.mode,
              expectedSessionId: a.boundSessionId ?? null,
              actualSessionId: ctx?.sessionId ?? null,
              expectedDeviceId: a.boundDeviceId ?? null,
              actualDeviceId: ctx?.deviceId ?? null,
              expectedControlVersion: a.controlVersion ?? 1,
              clientControlVersion: ctx?.clientControlVersion ?? null,
              ...(ipPrefix ? { ipPrefix } : {}),
            }),
          },
        })
        .catch(() => {});

      const violationMetadata = {
        source: 'SERVER_VERIFIED',
        action,
        code: violation.code,
        mode: a.mode,
        expectedControlVersion: a.controlVersion ?? 1,
        clientControlVersion: ctx?.clientControlVersion ?? null,
      };

      if (this.securityMonitoring) {
        void this.securityMonitoring
          .recordAndEvaluateSignal({
            userId: a.userId,
            signalType: 'EXAM_LOCK_VIOLATION',
            ip: ctx?.rawIp ?? null,
            ipPrefix,
            deviceId: ctx?.deviceId ?? null,
            sessionId: ctx?.sessionId ?? null,
            attemptId: a.id,
            metadata: violationMetadata,
          })
          .catch(() => {});
      } else if (this.securityStore) {
        const windowBucket = Math.floor(Date.now() / (15 * 60_000));
        await this.securityStore
          .recordRiskSignal({
            userId: a.userId,
            deviceId: ctx?.deviceId ?? null,
            attemptId: a.id,
            sessionId: ctx?.sessionId ?? null,
            ipPrefix,
            severity: violation.code === 'ATTEMPT_CONTROL_TRANSFERRED' ? 'HIGH' : 'MEDIUM',
            signalType: 'EXAM_LOCK_VIOLATION',
            scoreDelta: violation.code === 'ATTEMPT_CONTROL_TRANSFERRED' ? 30 : 15,
            windowKey: `exam-lock:${a.id}:${ctx?.sessionId ?? 'nosess'}:${windowBucket}`,
            explanation:
              violation.code === 'ATTEMPT_CONTROL_TRANSFERRED'
                ? 'Phát hiện thao tác từ phiên hoặc thiết bị cũ sau khi quyền làm bài đã được chuyển.'
                : 'Phát hiện thao tác vào lượt thi đang mở từ phiên hoặc thiết bị khác.',
            metadata: violationMetadata,
            dedupeInWindow: true,
            retentionDays: this.securityPolicy?.getMonitoringRetentionDays(),
          })
          .catch(() => {});
      }
    }

    throw new ConflictException({
      code: violation.code,
      message: violation.message,
      details: violation.details,
    });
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
    ctx?: AttemptSessionContext,
  ) {
    const response = await this.db.$transaction(async (tx) => {
      await this.lock(tx, id);
      let raw = await this.owned(tx, id, userId);

      if (raw.status === 'IN_PROGRESS') {
        const lease = await this.evaluateAttemptControl(raw, ctx, { client: tx, isMutation: true });
        if (!lease.ok) return { lockViolation: lease.violation } as const;
        if (lease.autoBind && ctx?.sessionId) {
          raw = await tx.examAttempt.update({
            where: { id },
            data: {
              boundSessionId: ctx.sessionId,
              ...(ctx.deviceId !== undefined ? { boundDeviceId: ctx.deviceId } : {}),
            },
            include: { version: { include: { exam: true } }, user: true },
          });
        }
      }

      const a = await this.synchronize(tx, raw);
      const rules = (a.version.paper as unknown as Paper).sectioned;
      const current = a.phase as unknown as SectionPhase;
      if (!rules || !current)
        throw new BadRequestException('Bài thi không chia phần theo thời gian.');
      if (a.status !== 'IN_PROGRESS') {
        return { closed: true } as const;
      }
      if (a.revision !== revision || current.section !== section || current.stage !== stage)
        return { conflict: true } as const;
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
      return { conflict: false, closed: false, status: saved.status } as const;
    });

    if ('lockViolation' in response && response.lockViolation) {
      await this.handleLockViolation(response.lockViolation, 'advance', ctx);
    }
    if ('closed' in response && response.closed) {
      throw new ConflictException({
        code: 'ATTEMPT_CLOSED',
        message: 'Lượt thi đã kết thúc.',
      });
    }
    if ('conflict' in response && response.conflict) {
      throw new ConflictException({
        code: 'ATTEMPT_REVISION_CONFLICT',
        message: 'Phần thi đã thay đổi. Tải lại bài.',
      });
    }
    return this.get(id, userId, ctx);
  }

  private async finish(tx: Tx, a: StoredAttempt, reason: 'SUBMITTED' | 'EXPIRED', key: string) {
    if (a.status !== 'IN_PROGRESS') return a;
    const now = new Date();
    const rawSubmitted = reason === 'EXPIRED' ? new Date(effectiveDeadlineMs(a)) : now;
    const submittedAt = rawSubmitted.getTime() < a.startedAt.getTime() ? a.startedAt : rawSubmitted;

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
    this.heartbeatCache.delete(a.id);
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
    ctx?: AttemptSessionContext,
  ) {
    const actor = await this.db.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        active: true,
        roles: true,
        examAccess: true,
        grade: true,
        className: true,
      },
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
      (c) =>
        !isAlwaysOpenContestEnd(c.endsAt) && c.endsAt.getTime() >= nowMs && !c.answersPublished,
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
              c.id !== requested.id && !isAlwaysOpenContestEnd(c.endsAt) && !c.answersPublished,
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
      (examAccessInfo.releaseAt !== null && examAccessInfo.releaseAt.getTime() <= Date.now()) ||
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
      const txResult = await this.db.$transaction(async (tx) => {
        // Level 1 lock: user:<userId> (strictly before any Level 2 attempt:<attemptId> lock)
        await this.lockUser(tx, userId);

        const existingByKey = await tx.examAttempt.findUnique({
          where: { userId_startKey: { userId, startKey: key } },
          include: { version: { select: { examId: true } } },
        });
        if (existingByKey) {
          if (existingByKey.version.examId !== examId || existingByKey.mode !== mode) {
            throw new ConflictException('Mã bắt đầu đã dùng cho một bài thi khác.');
          }
          if (existingByKey.status === 'IN_PROGRESS') {
            await this.lock(tx, existingByKey.id);
            const fullExisting = await this.owned(tx, existingByKey.id, userId);
            const syncedExisting = await this.synchronize(tx, fullExisting);
            if (syncedExisting.status === 'IN_PROGRESS') {
              const lease = await this.evaluateAttemptControl(syncedExisting, ctx, {
                client: tx,
                isMutation: false,
              });
              if (!lease.ok) return { lockViolation: lease.violation } as const;
              if (lease.autoBind && ctx?.sessionId) {
                await tx.examAttempt.update({
                  where: { id: syncedExisting.id },
                  data: {
                    boundSessionId: ctx.sessionId,
                    ...(ctx.deviceId !== undefined ? { boundDeviceId: ctx.deviceId } : {}),
                  },
                });
              }
            }
          }
          return { id: existingByKey.id } as const;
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
            const lease = await this.evaluateAttemptControl(synced, ctx, {
              client: tx,
              isMutation: false,
            });
            if (!lease.ok) return { lockViolation: lease.violation } as const;
            if (lease.autoBind && ctx?.sessionId) {
              await tx.examAttempt.update({
                where: { id: synced.id },
                data: {
                  boundSessionId: ctx.sessionId,
                  ...(ctx.deviceId !== undefined ? { boundDeviceId: ctx.deviceId } : {}),
                },
              });
            }
            return { id: synced.id } as const;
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
            ...(ctx?.sessionId
              ? {
                  boundSessionId: ctx.sessionId,
                  boundDeviceId: ctx.deviceId ?? null,
                  controlVersion: 1,
                  lastHeartbeatAt: startedAt,
                }
              : {}),
            ...(phase ? { phase: json(phase) } : {}),
          },
        });
        await tx.auditLog.create({
          data: {
            userId,
            event: 'ATTEMPT_STARTED',
            resourceId: a.id,
            metadata: {
              source: 'SERVER_VERIFIED',
              mode,
              versionId: version.id,
              contestId: targetContestId,
              isPreview: isStaff,
              ...(ctx?.sessionId ? { sessionId: ctx.sessionId } : {}),
              ...(ctx?.deviceId ? { deviceId: ctx.deviceId } : {}),
            },
          },
        });
        return { id: a.id } as const;
      });

      if ('lockViolation' in txResult && txResult.lockViolation) {
        await this.handleLockViolation(txResult.lockViolation, 'start', ctx);
      }
      return { id: (txResult as { id: string }).id };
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
          if (a.status === 'IN_PROGRESS') {
            const lease = await this.evaluateAttemptControl(a, ctx, { isMutation: false });
            if (!lease.ok) {
              await this.handleLockViolation(lease.violation, 'start', ctx);
            }
          }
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
    ctx?: AttemptSessionContext,
    enforceLease = true,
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

    if (enforceLease && a.status === 'IN_PROGRESS') {
      const lease = await this.evaluateAttemptControl(a, ctx, { isMutation: false });
      if (!lease.ok) {
        return await this.handleLockViolation(lease.violation, 'get', ctx);
      }
      if (lease.autoBind && ctx?.sessionId) {
        const rebound = await this.db.$transaction(async (tx) => {
          await this.lock(tx, id);
          const locked = await this.owned(tx, id, userId);
          if (locked.status !== 'IN_PROGRESS') return { attempt: locked } as const;
          const recheck = await this.evaluateAttemptControl(locked, ctx, {
            client: tx,
            isMutation: false,
          });
          if (!recheck.ok) return { lockViolation: recheck.violation } as const;
          if (!recheck.autoBind) return { attempt: locked } as const;
          const updated = await tx.examAttempt.update({
            where: { id },
            data: {
              boundSessionId: ctx.sessionId,
              ...(ctx.deviceId !== undefined ? { boundDeviceId: ctx.deviceId } : {}),
            },
            include: { version: { include: { exam: true } }, user: true },
          });
          return { attempt: updated } as const;
        });
        if ('lockViolation' in rebound && rebound.lockViolation) {
          await this.handleLockViolation(rebound.lockViolation, 'get', ctx);
        }
        a = (rebound as { attempt: StoredAttempt }).attempt;
      }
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

    let watermark: AttemptWatermark | undefined;
    if (
      enforceLease &&
      a.status === 'IN_PROGRESS' &&
      !a.isPreview &&
      this.securityPolicy?.isWatermarkEnabled() &&
      this.securityStore
    ) {
      try {
        const traceCode =
          a.traceCode ||
          (
            await this.securityStore.ensureAttemptTraceCode({
              attemptId: a.id,
              userId,
              sessionId: ctx?.sessionId ?? null,
              retentionDays: this.securityPolicy.getMonitoringRetentionDays(),
            })
          ).traceCode;
        if (traceCode) {
          watermark = { enabled: true, traceCode };
        }
      } catch (err) {
        this.logger.warn(
          `Unable to ensure attempt watermark traceCode for ${a.id}: ${redactLogText(
            err instanceof Error ? err.message : String(err),
          )}`,
        );
      }
    }

    let transferNotice: AttemptTransferNotice | undefined;
    if ((a.transferCount ?? 0) > 0 && a.lastControlTransferredAt) {
      transferNotice = {
        transferred: true,
        controlVersion: a.controlVersion ?? 1,
        transferredAt: a.lastControlTransferredAt.toISOString(),
        syncedOnlyNotice: true,
      };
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
      controlVersion: a.controlVersion ?? 1,
      sharedDevice: Boolean(ctx?.isSharedDevice),
      ...(watermark ? { watermark } : {}),
      ...(transferNotice ? { transferNotice } : {}),
      answers: a.answers as unknown as AnswerMap,
      currentQuestion: a.currentQuestion,
      paper,
      candidate: publicUser(a.user),
    };

    return { attempt, stored: a };
  }

  async get(id: string, userId: string, ctx?: AttemptSessionContext): Promise<Attempt> {
    const { attempt } = await this.getWithStored(id, userId, false, ctx, true);
    return attempt;
  }

  private async readAndSyncStatusRow(id: string, userId: string) {
    const row = await this.db.examAttempt.findUnique({
      where: { id },
      select: {
        id: true,
        userId: true,
        mode: true,
        status: true,
        startedAt: true,
        revision: true,
        deadline: true,
        hardDeadline: true,
        phase: true,
        contestId: true,
        isPreview: true,
        boundDeviceId: true,
        boundSessionId: true,
        controlVersion: true,
        transferCount: true,
        lastHeartbeatAt: true,
      },
    });
    if (!row || row.userId !== userId) {
      throw new NotFoundException('Không tìm thấy lượt thi.');
    }

    let current = row;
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
        userId: synced.userId,
        mode: synced.mode,
        status: synced.status,
        startedAt: synced.startedAt,
        revision: synced.revision,
        deadline: synced.deadline,
        hardDeadline: synced.hardDeadline,
        phase: synced.phase,
        contestId: synced.contestId,
        isPreview: synced.isPreview,
        boundDeviceId: synced.boundDeviceId,
        boundSessionId: synced.boundSessionId,
        controlVersion: synced.controlVersion,
        transferCount: synced.transferCount,
        lastHeartbeatAt: synced.lastHeartbeatAt,
      };
    }

    return current;
  }

  async status(id: string, userId: string, ctx?: AttemptSessionContext) {
    let current = await this.readAndSyncStatusRow(id, userId);

    if (current.status === 'IN_PROGRESS') {
      const lease = await this.evaluateAttemptControl(current, ctx, { isMutation: false });
      if (!lease.ok) {
        return await this.handleLockViolation(lease.violation, 'status', ctx);
      }
      if (lease.autoBind && ctx?.sessionId) {
        const rebound = await this.db.$transaction(async (tx) => {
          await this.lock(tx, id);
          const locked = await this.owned(tx, id, userId);
          if (locked.status !== 'IN_PROGRESS') return { attempt: locked } as const;
          const recheck = await this.evaluateAttemptControl(locked, ctx, {
            client: tx,
            isMutation: false,
          });
          if (!recheck.ok) return { lockViolation: recheck.violation } as const;
          if (!recheck.autoBind) return { attempt: locked } as const;
          const updated = await tx.examAttempt.update({
            where: { id },
            data: {
              boundSessionId: ctx.sessionId,
              ...(ctx.deviceId !== undefined ? { boundDeviceId: ctx.deviceId } : {}),
            },
            include: { version: { include: { exam: true } }, user: true },
          });
          return { attempt: updated } as const;
        });
        if ('lockViolation' in rebound && rebound.lockViolation) {
          await this.handleLockViolation(rebound.lockViolation, 'status', ctx);
        }
        const a = (rebound as { attempt: StoredAttempt }).attempt;
        current = { ...current, boundSessionId: a.boundSessionId, boundDeviceId: a.boundDeviceId };
      }
    }

    const phase = (current.phase as unknown as SectionPhase | null) ?? null;
    return {
      id: current.id,
      status: current.status as AttemptStatus,
      revision: current.revision,
      controlVersion: current.controlVersion ?? 1,
      serverTime: new Date().toISOString(),
      deadline: new Date(effectiveDeadlineMs(current)).toISOString(),
      phase,
      leaseActive: current.status === 'IN_PROGRESS',
    };
  }

  async heartbeat(
    id: string,
    userId: string,
    ctx: AttemptSessionContext,
    _input?: { tabVisible?: boolean },
  ) {
    let current = await this.readAndSyncStatusRow(id, userId);

    if (current.status === 'IN_PROGRESS') {
      const lease = await this.evaluateAttemptControl(current, ctx, { isMutation: false });
      if (!lease.ok) {
        return await this.handleLockViolation(lease.violation, 'heartbeat', ctx);
      }
      if (lease.autoBind && ctx.sessionId) {
        const rebound = await this.db.$transaction(async (tx) => {
          await this.lock(tx, id);
          const locked = await this.owned(tx, id, userId);
          if (locked.status !== 'IN_PROGRESS') return { attempt: locked } as const;
          const recheck = await this.evaluateAttemptControl(locked, ctx, {
            client: tx,
            isMutation: false,
          });
          if (!recheck.ok) return { lockViolation: recheck.violation } as const;
          if (!recheck.autoBind) return { attempt: locked } as const;
          const updated = await tx.examAttempt.update({
            where: { id },
            data: {
              boundSessionId: ctx.sessionId,
              ...(ctx.deviceId !== undefined ? { boundDeviceId: ctx.deviceId } : {}),
              lastHeartbeatAt: new Date(),
            },
            include: { version: { include: { exam: true } }, user: true },
          });
          return { attempt: updated } as const;
        });
        if ('lockViolation' in rebound && rebound.lockViolation) {
          await this.handleLockViolation(rebound.lockViolation, 'heartbeat', ctx);
        }
        const a = (rebound as { attempt: StoredAttempt }).attempt;
        current = {
          ...current,
          boundSessionId: a.boundSessionId,
          boundDeviceId: a.boundDeviceId,
          lastHeartbeatAt: a.lastHeartbeatAt,
        };
      }

      const now = Date.now();
      const controlVersion = current.controlVersion ?? 1;
      const existing = this.heartbeatCache.get(id);
      const lastDbFlushAt = existing?.lastDbFlushAt ?? current.lastHeartbeatAt?.getTime() ?? 0;
      const shouldFlushDb = now - lastDbFlushAt >= HEARTBEAT_DB_THROTTLE_MS;

      if (this.heartbeatCache.size >= MAX_HEARTBEAT_CACHE_ENTRIES && !existing) {
        for (const [k, v] of this.heartbeatCache) {
          if (now - v.lastSeenAt > 10 * 60_000) this.heartbeatCache.delete(k);
        }
        if (this.heartbeatCache.size >= MAX_HEARTBEAT_CACHE_ENTRIES) {
          const oldest = this.heartbeatCache.keys().next().value;
          if (oldest !== undefined) this.heartbeatCache.delete(oldest);
        }
      }

      let nextDbFlushAt = lastDbFlushAt;
      if (shouldFlushDb && ctx.sessionId) {
        if (this.securityStore) {
          const hbRes = await this.securityStore
            .recordAttemptHeartbeat({
              attemptId: id,
              userId,
              sessionId: ctx.sessionId,
              controlVersion,
              now: new Date(now),
            })
            .catch(() => null);
          if (hbRes && !hbRes.ok && hbRes.reason === 'CONTROL_MISMATCH') {
            await this.handleLockViolation(
              {
                code: 'ATTEMPT_CONTROL_TRANSFERRED',
                message:
                  'Quyền làm bài đã được chuyển sang thiết bị hoặc phiên khác. Bản nháp trên máy này không thể gửi lên.',
                details: {
                  attemptId: id,
                  controlVersion: hbRes.controlVersion ?? controlVersion,
                  canSelfResume: current.mode === 'PRACTICE' && current.contestId === null,
                  mode: current.mode as Mode,
                },
                recordViolation: true,
                attempt: current,
              },
              'heartbeat',
              ctx,
            );
          }
          if (hbRes?.ok) {
            nextDbFlushAt = now;
          }
        } else {
          const res = await this.db.examAttempt
            .updateMany({
              where: {
                id,
                status: 'IN_PROGRESS',
                ...(current.boundSessionId ? { boundSessionId: ctx.sessionId } : {}),
                controlVersion,
              },
              data: { lastHeartbeatAt: new Date(now) },
            })
            .catch(() => ({ count: 0 }));
          if (res.count > 0) {
            nextDbFlushAt = now;
          }
        }
      }

      this.heartbeatCache.set(id, {
        sessionId: ctx.sessionId ?? '',
        deviceId: ctx.deviceId ?? null,
        controlVersion,
        lastSeenAt: now,
        lastDbFlushAt: nextDbFlushAt,
      });
    }

    const phase = (current.phase as unknown as SectionPhase | null) ?? null;
    return {
      id: current.id,
      status: current.status as AttemptStatus,
      revision: current.revision,
      controlVersion: current.controlVersion ?? 1,
      serverTime: new Date().toISOString(),
      deadline: new Date(effectiveDeadlineMs(current)).toISOString(),
      phase,
      leaseActive: current.status === 'IN_PROGRESS',
    };
  }

  async resume(
    id: string,
    userId: string,
    ctx: AttemptSessionContext,
    input: { confirmTransfer?: boolean; reason?: string } = {},
  ) {
    if (!ctx.sessionId) {
      throw new ForbiddenException('Phiên đăng nhập không hợp lệ.');
    }

    const outcome = await this.db.$transaction(async (tx) => {
      // Strictly follow Level 1 (user) -> Level 2 (attempt) -> Level 3 (FOR UPDATE)
      await this.lockUser(tx, userId);
      await this.lock(tx, id);

      const a = await this.synchronize(tx, await this.owned(tx, id, userId));
      if (a.status !== 'IN_PROGRESS') {
        throw new ConflictException({
          code: 'ATTEMPT_CLOSED',
          message: 'Lượt thi đã kết thúc.',
        });
      }

      const currentControlVersion = a.controlVersion ?? 1;
      const alreadyController =
        a.boundSessionId === ctx.sessionId &&
        (!a.boundDeviceId || !ctx.deviceId || a.boundDeviceId === ctx.deviceId);
      if (alreadyController) {
        return {
          id: a.id,
          controlVersion: currentControlVersion,
          transferred: false,
          revision: a.revision,
          deadline: new Date(effectiveDeadlineMs(a)).toISOString(),
          serverTime: new Date().toISOString(),
          syncedOnlyNotice: false,
        };
      }

      const canSelfResume = (a.mode === 'PRACTICE' && a.contestId === null) || Boolean(a.isPreview);
      if (!canSelfResume) {
        throw new ConflictException({
          code: 'ATTEMPT_LOCKED_OTHER_DEVICE',
          message:
            'Bài thi chính thức hoặc mô phỏng không hỗ trợ tự chuyển thiết bị. Vui lòng gửi yêu cầu chuyển thiết bị để giáo viên hoặc giám thị phê duyệt.',
          details: {
            attemptId: a.id,
            controlVersion: currentControlVersion,
            canSelfResume: false,
            mode: a.mode as Mode,
          },
        });
      }

      if (input.confirmTransfer !== true) {
        throw new ConflictException({
          code: 'ATTEMPT_LOCKED_OTHER_DEVICE',
          message:
            'Lượt luyện tập này đang mở trên phiên hoặc thiết bị khác. Xác nhận chuyển phiên để tiếp tục trên máy này.',
          details: {
            attemptId: a.id,
            controlVersion: currentControlVersion,
            canSelfResume: true,
            mode: a.mode as Mode,
          },
        });
      }

      const now = new Date();
      const nextControlVersion = currentControlVersion + 1;
      const nextTransferCount = (a.transferCount ?? 0) + 1;

      await tx.examAttempt.update({
        where: { id: a.id },
        data: {
          boundSessionId: ctx.sessionId,
          boundDeviceId: ctx.deviceId ?? null,
          controlVersion: nextControlVersion,
          transferCount: nextTransferCount,
          lastControlTransferredAt: now,
          lastHeartbeatAt: now,
        },
      });

      await tx.auditLog.create({
        data: {
          userId,
          event: 'ATTEMPT_CONTROL_TRANSFERRED',
          resourceId: a.id,
          metadata: json({
            source: 'SERVER_VERIFIED',
            mode: a.mode,
            isPreview: Boolean(a.isPreview),
            fromSessionId: a.boundSessionId ?? null,
            toSessionId: ctx.sessionId,
            fromDeviceId: a.boundDeviceId ?? null,
            toDeviceId: ctx.deviceId ?? null,
            prevControlVersion: currentControlVersion,
            controlVersion: nextControlVersion,
            transferCount: nextTransferCount,
            reason: (input.reason ?? '').trim().slice(0, 300),
          }),
        },
      });

      return {
        id: a.id,
        controlVersion: nextControlVersion,
        transferred: true,
        revision: a.revision,
        deadline: new Date(effectiveDeadlineMs(a)).toISOString(),
        serverTime: now.toISOString(),
        syncedOnlyNotice: true,
        message:
          'Đã chuyển quyền tiếp tục luyện tập sang thiết bị này. Thời hạn làm bài gốc được giữ nguyên.',
      };
    });

    this.heartbeatCache.delete(id);
    return outcome;
  }

  async save(id: string, userId: string, patch: AnswerPatch, ctx?: AttemptSessionContext) {
    const proctor = await this.getProctorState(id);
    if (proctor.locked) {
      throw new ForbiddenException({
        code: 'PROCTOR_LOCKED',
        message:
          'Bài thi đã bị tạm khóa do vi phạm quy chế quá 2 lần. Vui lòng chờ Giáo viên hoặc Quản trị viên duyệt mở khóa.',
      });
    }
    const outcome = await this.db.$transaction(async (tx) => {
      await this.lock(tx, id);
      const original = await this.owned(tx, id, userId);
      if (original.status !== 'IN_PROGRESS') return { closed: true as const };

      // Verify control lease INSIDE the locked transaction BEFORE revision / grace checks
      const lease = await this.evaluateAttemptControl(original, ctx, {
        client: tx,
        isMutation: true,
      });
      if (!lease.ok) {
        return { closed: false as const, lockViolation: lease.violation };
      }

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
        throw new ConflictException({
          code: 'ATTEMPT_REVISION_CONFLICT',
          message:
            'Bài thi đã được cập nhật tại cửa sổ khác. Bản cục bộ vẫn được giữ; hãy tải lại để đối chiếu.',
        });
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
          ...(lease.autoBind && ctx?.sessionId
            ? {
                boundSessionId: ctx.sessionId,
                ...(ctx.deviceId !== undefined ? { boundDeviceId: ctx.deviceId } : {}),
              }
            : {}),
        },
      });
      await tx.answerRevision.create({ data: { attemptId: id, revision, patch: json(patch) } });
      return {
        closed: false as const,
        revision,
        controlVersion: a.controlVersion ?? 1,
        serverTime: new Date().toISOString(),
      };
    });

    if ('lockViolation' in outcome && outcome.lockViolation) {
      await this.handleLockViolation(outcome.lockViolation, 'save', ctx);
    }
    if (outcome.closed)
      throw new ConflictException({
        code: 'ATTEMPT_CLOSED',
        message: 'Lượt thi đã kết thúc. Đáp án gửi sau hạn không được chấp nhận.',
      });
    return outcome;
  }

  async submit(id: string, userId: string, key: string, ctx?: AttemptSessionContext) {
    const outcome = await this.db.$transaction(async (tx) => {
      await this.lock(tx, id);
      let raw = await this.owned(tx, id, userId);

      if (raw.status === 'IN_PROGRESS') {
        const lease = await this.evaluateAttemptControl(raw, ctx, { client: tx, isMutation: true });
        if (!lease.ok) {
          return { lockViolation: lease.violation } as const;
        }
        if (lease.autoBind && ctx?.sessionId) {
          raw = await tx.examAttempt.update({
            where: { id },
            data: {
              boundSessionId: ctx.sessionId,
              ...(ctx.deviceId !== undefined ? { boundDeviceId: ctx.deviceId } : {}),
            },
            include: { version: { include: { exam: true } }, user: true },
          });
        }
      }

      const a = await this.synchronize(tx, raw);
      if (a.phase && a.status === 'IN_PROGRESS')
        throw new ConflictException('Hãy kết thúc lần lượt từng phần thi.');
      const status = effectiveDeadlineMs(a) <= Date.now() ? 'EXPIRED' : 'SUBMITTED';
      const done = await this.finish(tx, a, status, key);
      return { id: done.id, status: done.status, submittedAt: done.submittedAt?.toISOString() };
    });

    if ('lockViolation' in outcome && outcome.lockViolation) {
      await this.handleLockViolation(outcome.lockViolation, 'submit', ctx);
    }
    return outcome as { id: string; status: string; submittedAt: string | undefined };
  }

  async result(id: string, userId: string): Promise<Result> {
    const { attempt: current, stored: a } = await this.getWithStored(
      id,
      userId,
      true,
      undefined,
      false,
    );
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
      wrong: canReview
        ? scoredQuestions.filter((q) => q.correct === false && q.answered).length
        : 0,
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
    const { attempt: a, stored } = await this.getWithStored(id, userId, true, undefined, false);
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
      throw new ForbiddenException('Đáp án chưa được giáo viên hoặc quản trị viên công bố.');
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

  async event(
    id: string,
    userId: string,
    event: string,
    ctx?: AttemptSessionContext,
    details?: AttemptClientEventDetails,
  ) {
    const a = await this.db.examAttempt.findUnique({
      where: { id },
      select: {
        id: true,
        userId: true,
        mode: true,
        status: true,
        startedAt: true,
        contestId: true,
        isPreview: true,
        boundDeviceId: true,
        boundSessionId: true,
        controlVersion: true,
        transferCount: true,
      },
    });
    if (!a || a.userId !== userId) {
      throw new NotFoundException('Không tìm thấy lượt thi.');
    }
    if (a.status !== 'IN_PROGRESS') {
      throw new ConflictException({
        code: 'ATTEMPT_CLOSED',
        message: 'Lượt thi đã kết thúc.',
      });
    }

    const lease = await this.evaluateAttemptControl(a, ctx, { isMutation: false });
    if (!lease.ok) {
      await this.handleLockViolation(lease.violation, 'event', ctx);
    }

    // Lightweight per-attempt-per-event throttle to avoid AuditLog spam without ever penalizing the student
    const now = Date.now();
    const throttleKey = `${id}:${event}`;
    const lastAt = this.eventThrottle.get(throttleKey);
    if (lastAt !== undefined && now - lastAt < CLIENT_EVENT_THROTTLE_MS) {
      return { recorded: true, throttled: true };
    }
    if (this.eventThrottle.size >= MAX_EVENT_THROTTLE_ENTRIES) {
      for (const [k, ts] of this.eventThrottle) {
        if (now - ts >= 60_000) this.eventThrottle.delete(k);
      }
      if (this.eventThrottle.size >= MAX_EVENT_THROTTLE_ENTRIES) {
        const oldest = this.eventThrottle.keys().next().value;
        if (oldest !== undefined) this.eventThrottle.delete(oldest);
      }
    }
    this.eventThrottle.set(throttleKey, now);

    await this.db.auditLog.create({
      data: {
        userId,
        event: `CLIENT_${event}`,
        resourceId: id,
        metadata: json({
          source: 'CLIENT_REPORTED',
          clientEvent: event,
          sessionId: ctx?.sessionId ?? null,
          deviceId: ctx?.deviceId ?? null,
          controlVersion: a.controlVersion ?? 1,
          ...(details ? { details } : {}),
        }),
      },
    });
    return { recorded: true };
  }

  async getProctorState(attemptId: string): Promise<{
    count: number;
    locked: boolean;
    lockedAt: string | null;
    lastReason: string | null;
  }> {
    if (!this.db.auditLog?.findFirst) {
      return { count: 0, locked: false, lockedAt: null, lastReason: null };
    }
    const latest = await this.db.auditLog.findFirst({
      where: {
        resourceId: attemptId,
        event: { in: ['EXAM_PROCTOR_VIOLATION', 'EXAM_PROCTOR_LOCKED', 'EXAM_PROCTOR_UNLOCKED'] },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (!latest || latest.event === 'EXAM_PROCTOR_UNLOCKED') {
      return { count: 0, locked: false, lockedAt: null, lastReason: null };
    }
    const meta = (latest.metadata ?? {}) as Record<string, unknown>;
    return {
      count: typeof meta.count === 'number' ? meta.count : 0,
      locked: latest.event === 'EXAM_PROCTOR_LOCKED' || meta.locked === true,
      lockedAt:
        typeof meta.lockedAt === 'string'
          ? meta.lockedAt
          : latest.event === 'EXAM_PROCTOR_LOCKED'
            ? latest.createdAt.toISOString()
            : null,
      lastReason: typeof meta.reason === 'string' ? meta.reason : null,
    };
  }

  async recordProctorViolation(attemptId: string, userId: string, reason: string) {
    const attempt = await this.db.examAttempt.findFirst({
      where: { id: attemptId, userId },
      include: {
        user: { select: { id: true, fullName: true, username: true, roles: true } },
        version: { include: { exam: { select: { title: true } } } },
      },
    });
    if (
      !attempt ||
      attempt.status !== 'IN_PROGRESS' ||
      attempt.user.roles.some((r) => r === 'ADMIN' || r === 'TEACHER')
    ) {
      return { count: 0, locked: false, lockedAt: null, lastReason: null };
    }

    const current = await this.getProctorState(attemptId);
    if (current.locked) {
      return current;
    }

    const nextCount = current.count + 1;
    const shouldLock = nextCount > 2;
    const nowIso = new Date().toISOString();

    await this.db.auditLog.create({
      data: {
        userId,
        event: shouldLock ? 'EXAM_PROCTOR_LOCKED' : 'EXAM_PROCTOR_VIOLATION',
        resourceId: attemptId,
        metadata: json({
          count: nextCount,
          locked: shouldLock,
          reason,
          lockedAt: shouldLock ? nowIso : null,
          studentName: attempt.user.fullName,
          studentUsername: attempt.user.username,
          examTitle: attempt.version.exam.title,
        }),
      },
    });

    if (shouldLock) {
      const staff = await this.db.user.findMany({
        where: {
          active: true,
          roles: { hasSome: ['ADMIN', 'TEACHER'] },
        },
        select: { id: true },
      });
      if (staff.length > 0) {
        await this.db.notification.createMany({
          data: staff.map((s) => ({
            userId: s.id,
            type: 'PROCTOR_LOCK',
            title: `Khóa bài thi: ${attempt.user.fullName}`,
            body: `Học sinh ${attempt.user.fullName} (${attempt.user.username}) đã vi phạm quy chế phòng thi quá 2 lần (${nextCount} lần): ${reason}. Vào Quản trị → Bảo mật để duyệt mở khóa.`,
            href: '/admin?tab=security',
          })),
        });
      }
    }

    return {
      count: nextCount,
      locked: shouldLock,
      lockedAt: shouldLock ? nowIso : null,
      lastReason: reason,
    };
  }

  async listProctorLocks() {
    const activeAttempts = await this.db.examAttempt.findMany({
      where: { status: 'IN_PROGRESS' },
      include: {
        user: { select: { id: true, fullName: true, username: true, className: true } },
        version: { include: { exam: { select: { title: true } } } },
      },
      orderBy: { startedAt: 'desc' },
      take: 200,
    });
    if (activeAttempts.length === 0) return [];

    const ids = activeAttempts.map((a) => a.id);
    const logs = await this.db.auditLog.findMany({
      where: {
        resourceId: { in: ids },
        event: { in: ['EXAM_PROCTOR_LOCKED', 'EXAM_PROCTOR_UNLOCKED'] },
      },
      orderBy: { createdAt: 'desc' },
    });

    const latestByAttempt = new Map<string, (typeof logs)[number]>();
    for (const log of logs) {
      if (log.resourceId && !latestByAttempt.has(log.resourceId)) {
        latestByAttempt.set(log.resourceId, log);
      }
    }

    const locked: Array<{
      attemptId: string;
      studentName: string;
      studentUsername: string;
      className: string | null;
      examTitle: string;
      count: number;
      lastReason: string;
      lockedAt: string;
    }> = [];

    for (const a of activeAttempts) {
      const log = latestByAttempt.get(a.id);
      if (!log || log.event !== 'EXAM_PROCTOR_LOCKED') continue;
      const meta = (log.metadata ?? {}) as Record<string, unknown>;
      locked.push({
        attemptId: a.id,
        studentName: a.user.fullName,
        studentUsername: a.user.username,
        className: a.user.className ?? null,
        examTitle: a.version.exam.title,
        count: typeof meta.count === 'number' ? meta.count : 3,
        lastReason: typeof meta.reason === 'string' ? meta.reason : 'Vi phạm quy chế phòng thi',
        lockedAt: typeof meta.lockedAt === 'string' ? meta.lockedAt : log.createdAt.toISOString(),
      });
    }
    return locked;
  }

  async unlockProctorLock(
    attemptId: string,
    staff: { id: string; fullName?: string; username?: string },
  ) {
    const attempt = await this.db.examAttempt.findUnique({
      where: { id: attemptId },
      select: { id: true, userId: true, status: true },
    });
    if (!attempt) throw new NotFoundException('Không tìm thấy lượt thi.');

    const nowIso = new Date().toISOString();
    await this.db.auditLog.create({
      data: {
        userId: staff.id,
        event: 'EXAM_PROCTOR_UNLOCKED',
        resourceId: attemptId,
        metadata: json({
          unlockedById: staff.id,
          unlockedByName: staff.fullName || staff.username || 'Giáo viên/Quản trị',
          unlockedAt: nowIso,
        }),
      },
    });

    await this.db.notification.create({
      data: {
        userId: attempt.userId,
        type: 'PROCTOR_UNLOCK',
        title: 'Bài thi đã được duyệt mở khóa',
        body: `${staff.fullName || 'Giáo viên/Quản trị viên'} đã duyệt mở khóa bài thi của bạn. Bạn có thể tiếp tục làm bài.`,
        href: `/vsat/exam-room/${attemptId}`,
      },
    });

    return { ok: true, unlockedAt: nowIso };
  }

  async getContestMonitor(contestId: string) {
    const contest = await this.db.contest.findUnique({
      where: { id: contestId },
      select: { id: true, title: true, onlineClassId: true, examId: true },
    });
    if (!contest) throw new NotFoundException('Không tìm thấy kỳ thi.');

    const [attempts, members] = await Promise.all([
      this.db.examAttempt.findMany({
        where: { contestId, isPreview: false },
        include: {
          user: { select: { id: true, fullName: true, username: true, className: true } },
        },
        orderBy: { startedAt: 'desc' },
      }),
      contest.onlineClassId
        ? this.db.onlineClassMember.findMany({
            where: { classId: contest.onlineClassId },
            include: {
              user: { select: { id: true, fullName: true, username: true, className: true } },
            },
          })
        : Promise.resolve([]),
    ]);

    const attemptIds = attempts.map((a) => a.id);
    const logs =
      attemptIds.length > 0
        ? await this.db.auditLog.findMany({
            where: {
              resourceId: { in: attemptIds },
              event: {
                in: ['EXAM_PROCTOR_VIOLATION', 'EXAM_PROCTOR_LOCKED', 'EXAM_PROCTOR_UNLOCKED'],
              },
            },
            orderBy: { createdAt: 'desc' },
          })
        : [];

    const latestProctorByAttempt = new Map<string, (typeof logs)[number]>();
    for (const log of logs) {
      if (log.resourceId && !latestProctorByAttempt.has(log.resourceId)) {
        latestProctorByAttempt.set(log.resourceId, log);
      }
    }

    const attemptByUser = new Map<string, (typeof attempts)[number]>();
    for (const a of attempts) {
      if (!attemptByUser.has(a.userId)) attemptByUser.set(a.userId, a);
    }

    const userMap = new Map<
      string,
      { id: string; fullName: string; username: string; className: string | null }
    >();
    for (const m of members) {
      userMap.set(m.user.id, m.user);
    }
    for (const a of attempts) {
      userMap.set(a.user.id, a.user);
    }

    const students = Array.from(userMap.values())
      .map((u) => {
        const a = attemptByUser.get(u.id);
        if (!a) {
          return {
            userId: u.id,
            attemptId: null as string | null,
            fullName: u.fullName,
            username: u.username,
            className: u.className,
            state: 'NOT_STARTED' as 'NOT_STARTED' | 'IN_PROGRESS' | 'WARNED' | 'LOCKED' | 'SUBMITTED',
            answeredCount: 0,
            violationCount: 0,
            lastReason: null as string | null,
            startedAt: null as string | null,
            submittedAt: null as string | null,
            score: null as number | null,
          };
        }

        const ansObj = (a.answers ?? {}) as Record<string, { value?: unknown }>;
        const answeredCount = Object.values(ansObj).filter(
          (v) => v && v.value !== null && v.value !== undefined && v.value !== '',
        ).length;

        const log = latestProctorByAttempt.get(a.id);
        const meta = (log?.metadata ?? {}) as Record<string, unknown>;
        const unlocked = !log || log.event === 'EXAM_PROCTOR_UNLOCKED';
        const violationCount = unlocked ? 0 : typeof meta.count === 'number' ? meta.count : 0;
        const locked = !unlocked && (log.event === 'EXAM_PROCTOR_LOCKED' || meta.locked === true);
        const lastReason = unlocked ? null : typeof meta.reason === 'string' ? meta.reason : null;

        const gradeObj = (a.grade ?? null) as { total?: number; earned?: number } | null;
        const score =
          typeof gradeObj?.total === 'number'
            ? gradeObj.total
            : typeof gradeObj?.earned === 'number'
              ? gradeObj.earned
              : null;

        let state: 'NOT_STARTED' | 'IN_PROGRESS' | 'WARNED' | 'LOCKED' | 'SUBMITTED' =
          'IN_PROGRESS';
        if (a.status !== 'IN_PROGRESS') {
          state = 'SUBMITTED';
        } else if (locked) {
          state = 'LOCKED';
        } else if (violationCount > 0) {
          state = 'WARNED';
        }

        return {
          userId: u.id,
          attemptId: a.id,
          fullName: u.fullName,
          username: u.username,
          className: u.className,
          state,
          answeredCount,
          violationCount,
          lastReason,
          startedAt: a.startedAt.toISOString(),
          submittedAt: a.submittedAt ? a.submittedAt.toISOString() : null,
          score,
        };
      })
      .sort((x, y) => {
        const order = { LOCKED: 0, WARNED: 1, IN_PROGRESS: 2, SUBMITTED: 3, NOT_STARTED: 4 };
        if (order[x.state] !== order[y.state]) return order[x.state] - order[y.state];
        return x.fullName.localeCompare(y.fullName, 'vi');
      });

    return {
      contestId: contest.id,
      contestTitle: contest.title,
      summary: {
        total: students.length,
        inProgress: students.filter((s) => s.state === 'IN_PROGRESS' || s.state === 'WARNED' || s.state === 'LOCKED').length,
        locked: students.filter((s) => s.state === 'LOCKED').length,
        warned: students.filter((s) => s.state === 'WARNED').length,
        submitted: students.filter((s) => s.state === 'SUBMITTED').length,
        notStarted: students.filter((s) => s.state === 'NOT_STARTED').length,
      },
      students,
    };
  }
}
