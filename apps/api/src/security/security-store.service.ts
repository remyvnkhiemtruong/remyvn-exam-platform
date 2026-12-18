import { randomInt } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DbService } from '../common/db.service.ts';
import type {
  AuthChallengePurpose,
  DeviceChangeEventType,
  DevicePublicKeyJwk,
  ExamTransferStatus,
  LoginNextAction,
  Mode,
  SecurityAlertStatus,
  SecurityRiskReason,
  SecurityRiskSeverity,
  SessionRevokeReason,
  TrustedDeviceVerifyMethod,
} from '../../../../packages/types/src/index.ts';

export type SecurityTx = Prisma.TransactionClient;
export type SecurityDbOrTx = DbService | SecurityTx;

export const DEFAULT_CHALLENGE_TTL_MS = 10 * 60 * 1000;
export const DEFAULT_TRANSFER_TTL_MS = 15 * 60 * 1000;
export const DEFAULT_RISK_RETENTION_DAYS = 90;
export const DEFAULT_WATERMARK_RETENTION_DAYS = 90;
export const DEFAULT_DEVICE_QUOTA_WINDOW_DAYS = 30;
export const DEFAULT_REVOKED_SESSION_GRACE_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_EXPIRED_CHALLENGE_GRACE_MS = 24 * 60 * 60 * 1000;

const TRACE_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const SEVERITY_RANK: Record<SecurityRiskSeverity, number> = {
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
  CRITICAL: 4,
};

const json = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;

function isUniqueConstraintError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      'code' in err &&
      (err as { code?: unknown }).code === 'P2002',
  );
}

function truncateOrNull(value: string | null | undefined, maxLen: number): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length <= maxLen ? trimmed : trimmed.slice(0, maxLen);
}

function truncateText(value: string | null | undefined, maxLen: number): string {
  if (!value) return '';
  const trimmed = value.trim();
  return trimmed.length <= maxLen ? trimmed : trimmed.slice(0, maxLen);
}

function effectiveDeadlineMs(attempt: { deadline: Date; hardDeadline?: Date | null }): number {
  return attempt.hardDeadline
    ? Math.min(attempt.deadline.getTime(), attempt.hardDeadline.getTime())
    : attempt.deadline.getTime();
}

export function generatePseudonymousTraceCode(): string {
  // 8 Crockford-safe unambiguous chars split as XXXX-XXXX (9 chars total, ~39.6 bits entropy)
  let chars = '';
  for (let i = 0; i < 8; i++) {
    chars += TRACE_CODE_ALPHABET[randomInt(TRACE_CODE_ALPHABET.length)]!;
  }
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
}

export function normalizeTraceCode(raw: string): string {
  const cleaned = raw.trim().toUpperCase().replace(/\s+/g, '');
  const stripped = cleaned.replace(/-/g, '');
  if (/^[A-Z0-9]{8}$/.test(stripped)) {
    return `${stripped.slice(0, 4)}-${stripped.slice(4, 8)}`;
  }
  return cleaned;
}

function mergeJsonObjects(
  base: Prisma.JsonValue | null | undefined,
  patch?: Record<string, unknown>,
): Prisma.InputJsonValue {
  const current =
    base && typeof base === 'object' && !Array.isArray(base)
      ? (base as Record<string, unknown>)
      : {};
  if (!patch) return json(current);
  return json({ ...current, ...patch });
}

function escalateSeverity(
  current: SecurityRiskSeverity,
  incoming: SecurityRiskSeverity,
): SecurityRiskSeverity {
  return SEVERITY_RANK[incoming] > SEVERITY_RANK[current] ? incoming : current;
}

// ============================================================================
// Input & Result Interfaces
// ============================================================================

export interface RegisterTrustedDeviceInput {
  userId: string;
  tokenHash: string;
  label?: string;
  browserName?: string;
  osName?: string;
  publicKeyJwk?: DevicePublicKeyJwk | null;
  keyFingerprint?: string | null;
  isSharedDevice?: boolean;
  verifiedVia: TrustedDeviceVerifyMethod;
  lastIpPrefix?: string | null;
  maxPrimaryDevices?: number;
  recordEvent?: {
    eventType: DeviceChangeEventType;
    actorId?: string | null;
    reason?: string;
    countsTowardQuota?: boolean;
    metadata?: Record<string, unknown>;
  };
  now?: Date;
}

export type RegisterTrustedDeviceResult =
  | {
      ok: true;
      device: Prisma.TrustedDeviceGetPayload<Record<string, never>>;
      activePrimaryCount: number;
    }
  | {
      ok: false;
      reason: 'MAX_PRIMARY_DEVICES_REACHED';
      activePrimaryCount: number;
      maxPrimaryDevices: number;
      activeDevices: Array<Prisma.TrustedDeviceGetPayload<Record<string, never>>>;
    };

export interface ReplaceTrustedDeviceInput {
  userId: string;
  oldDeviceIds?: string[];
  newDevice: {
    tokenHash: string;
    label?: string;
    browserName?: string;
    osName?: string;
    publicKeyJwk?: DevicePublicKeyJwk | null;
    keyFingerprint?: string | null;
    isSharedDevice?: boolean;
    verifiedVia: TrustedDeviceVerifyMethod;
    lastIpPrefix?: string | null;
  };
  eventType: DeviceChangeEventType;
  actorId?: string | null;
  reason?: string;
  metadata?: Record<string, unknown>;
  quotaWindowDays?: number;
  maxSelfReplacementsInWindow?: number;
  enforceQuota?: boolean;
  revokeReason?: SessionRevokeReason;
  now?: Date;
}

export type ReplaceTrustedDeviceResult =
  | {
      ok: true;
      device: Prisma.TrustedDeviceGetPayload<Record<string, never>>;
      revokedDeviceIds: string[];
      revokedSessionCount: number;
      changeEvent: Prisma.DeviceChangeEventGetPayload<Record<string, never>>;
      quotaUsedInWindow: number;
    }
  | {
      ok: false;
      reason: 'DEVICE_CHANGE_QUOTA_EXCEEDED' | 'TARGET_DEVICE_NOT_FOUND';
      quotaUsedInWindow: number;
      quotaLimit: number;
      nextAvailableAt: Date | null;
    };

export interface RevokeTrustedDeviceInput {
  userId: string;
  deviceId: string;
  revokedById?: string | null;
  revokedReason: string;
  sessionRevokeReason?: SessionRevokeReason;
  eventType?: DeviceChangeEventType;
  countsTowardQuota?: boolean;
  metadata?: Record<string, unknown>;
  now?: Date;
}

export interface RevokeTrustedDeviceResult {
  found: boolean;
  alreadyRevoked: boolean;
  deviceId: string;
  revokedSessionCount: number;
  changeEventId: string | null;
}

export interface CreateSessionAtomicInput {
  userId: string;
  tokenHash: string;
  csrfToken: string;
  expiresAt: Date;
  deviceId?: string | null;
  isSharedDevice?: boolean;
  mfaVerifiedAt?: Date | null;
  stepUpVerifiedAt?: Date | null;
  ipPrefix?: string | null;
  userAgent?: string | null;
  priorCookieTokenHash?: string | null;
  revokeOtherSessions?: boolean;
  revokeReason?: SessionRevokeReason;
  blockIfActiveExam?: boolean;
  blockExamModes?: Mode[];
  allowSameDeviceForActiveExam?: boolean;
  now?: Date;
}

export interface BlockingActiveExamInfo {
  id: string;
  versionId: string;
  mode: Mode;
  contestId: string | null;
  deadline: Date;
  hardDeadline: Date | null;
  boundDeviceId: string | null;
  boundSessionId: string | null;
  controlVersion: number;
  transferCount: number;
}

export type CreateSessionAtomicResult =
  | {
      status: 'CREATED';
      session: Prisma.SessionGetPayload<Record<string, never>>;
      revokedSessionCount: number;
    }
  | {
      status: 'EXAM_TRANSFER_REQUIRED';
      activeAttempt: BlockingActiveExamInfo;
    };

export interface CreateAuthChallengeInput {
  userId: string;
  purpose: AuthChallengePurpose;
  nextAction?: LoginNextAction | '';
  cookieTokenHash: string;
  nonceHash?: string | null;
  stateHash?: string | null;
  deviceTokenHash?: string | null;
  deviceLabel?: string | null;
  sharedDevice?: boolean;
  requestedPublicKeyJwk?: DevicePublicKeyJwk | null;
  popNonce?: string | null;
  matchedDeviceId?: string | null;
  targetAttemptId?: string | null;
  transferRequestId?: string | null;
  ipPrefix?: string | null;
  metadata?: Record<string, unknown>;
  maxAttempts?: number;
  ttlMs?: number;
  cancelExistingSamePurpose?: boolean;
  now?: Date;
}

export interface UpdateAuthChallengeProgressInput {
  challengeId: string;
  userId: string;
  nextAction?: LoginNextAction | '';
  stateHash?: string | null;
  nonceHash?: string | null;
  deviceTokenHash?: string | null;
  deviceLabel?: string | null;
  sharedDevice?: boolean;
  requestedPublicKeyJwk?: DevicePublicKeyJwk | null;
  popNonce?: string | null;
  popVerifiedAt?: Date | null;
  googleVerifiedAt?: Date | null;
  mfaVerifiedAt?: Date | null;
  matchedDeviceId?: string | null;
  targetAttemptId?: string | null;
  transferRequestId?: string | null;
  metadataMerge?: Record<string, unknown>;
  now?: Date;
}

export interface ConsumeAuthChallengeInput {
  challengeId: string;
  userId: string;
  expectedPurpose?: AuthChallengePurpose;
  expectedCookieTokenHash?: string;
  expectedDeviceTokenHash?: string;
  now?: Date;
}

export type ConsumeAuthChallengeResult =
  | {
      ok: true;
      challenge: Prisma.AuthChallengeGetPayload<Record<string, never>>;
    }
  | {
      ok: false;
      reason:
        | 'NOT_FOUND'
        | 'ALREADY_CONSUMED'
        | 'EXPIRED'
        | 'LOCKED'
        | 'CANCELLED'
        | 'MISMATCH';
      challenge?: Prisma.AuthChallengeGetPayload<Record<string, never>>;
    };

export interface CreateExamTransferRequestInput {
  attemptId: string;
  userId: string;
  fromDeviceId?: string | null;
  targetDeviceId?: string | null;
  targetChallengeId?: string | null;
  targetClassId?: string | null;
  reason?: string;
  ipPrefix?: string | null;
  ttlMs?: number;
  now?: Date;
}

export type CreateExamTransferRequestResult =
  | {
      ok: true;
      created: boolean;
      request: Prisma.ExamTransferRequestGetPayload<Record<string, never>>;
    }
  | {
      ok: false;
      reason: 'ATTEMPT_NOT_FOUND' | 'ATTEMPT_CLOSED';
    };

export interface ReviewExamTransferRequestInput {
  requestId: string;
  reviewerId: string;
  decision: 'APPROVE' | 'REJECT';
  reviewNote?: string;
  approvedConsumeTtlMs?: number;
  now?: Date;
}

export type ReviewExamTransferRequestResult =
  | {
      ok: true;
      request: Prisma.ExamTransferRequestGetPayload<Record<string, never>>;
    }
  | {
      ok: false;
      reason: 'NOT_FOUND' | 'NOT_PENDING' | 'EXPIRED' | 'ATTEMPT_CLOSED';
      currentStatus?: ExamTransferStatus;
    };

export interface ConsumeExamTransferAtomicInput {
  requestId: string;
  userId: string;
  attemptId: string;
  targetDeviceId: string | null;
  newSessionId?: string;
  createSession?: {
    tokenHash: string;
    csrfToken: string;
    expiresAt: Date;
    isSharedDevice?: boolean;
    mfaVerifiedAt?: Date | null;
    stepUpVerifiedAt?: Date | null;
    ipPrefix?: string | null;
    userAgent?: string | null;
    priorCookieTokenHash?: string | null;
  };
  challengeId?: string | null;
  expectedCookieTokenHash?: string;
  now?: Date;
}

export type ConsumeExamTransferAtomicResult =
  | {
      ok: true;
      attemptId: string;
      requestId: string;
      previousSessionId: string | null;
      previousDeviceId: string | null;
      boundDeviceId: string | null;
      boundSessionId: string;
      controlVersion: number;
      transferCount: number;
      transferredAt: Date;
      revokedSessionCount: number;
      session?: Prisma.SessionGetPayload<Record<string, never>>;
    }
  | {
      ok: false;
      reason:
        | 'NOT_FOUND'
        | 'NOT_APPROVED'
        | 'ALREADY_CONSUMED'
        | 'REJECTED'
        | 'EXPIRED'
        | 'ATTEMPT_CLOSED'
        | 'CHALLENGE_INVALID'
        | 'SESSION_REQUIRED';
    };

export interface RecordRiskSignalInput {
  userId: string;
  deviceId?: string | null;
  attemptId?: string | null;
  sessionId?: string | null;
  ipPrefix?: string | null;
  severity: SecurityRiskSeverity;
  signalType: string;
  scoreDelta: number;
  windowKey: string;
  explanation?: string;
  metadata?: Record<string, unknown>;
  dedupeInWindow?: boolean;
  retentionDays?: number;
  upsertAlert?: {
    signalType?: string;
    severity?: SecurityRiskSeverity;
    confidence?: 'LOW' | 'MEDIUM' | 'HIGH';
    explanation?: string;
    reasons?: SecurityRiskReason[];
    metadata?: Record<string, unknown>;
    scoreMode?: 'INCREMENT' | 'SET';
    scoreValue?: number;
  };
  now?: Date;
}

export interface IssueWatermarkGrantInput {
  userId: string;
  resourceType: string;
  resourceId: string;
  attemptId?: string | null;
  classId?: string | null;
  sessionId?: string | null;
  retentionDays?: number;
  reuseExisting?: boolean;
  now?: Date;
}

export interface PurgeExpiredSecurityResult {
  expiredTransfersMarked: number;
  deletedChallenges: number;
  deletedSessions: number;
  deletedRiskEvents: number;
  deletedSecurityAlerts: number;
  deletedWatermarkGrants: number;
}

// ============================================================================
// Service Implementation
// ============================================================================

@Injectable()
export class SecurityStoreService {
  constructor(@Inject(DbService) private readonly db: DbService) {}

  // --------------------------------------------------------------------------
  // 1. Deadlock-Free Advisory Lock Primitives
  //    Strict DAG order:
  //      Level 1: user:<userId> (sorted ascending when multiple)
  //      Level 2: attempt:<attemptId> (sorted ascending when multiple)
  //      Level 3: SELECT "id" FROM "ExamAttempt" WHERE "id" = $1 FOR UPDATE
  // --------------------------------------------------------------------------

  async lockUser(tx: SecurityTx, userId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('user:' || ${userId}, 0))`;
  }

  async lockAttempt(tx: SecurityTx, attemptId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('attempt:' || ${attemptId}, 0))`;
  }

  async lockAttemptRow(tx: SecurityTx, attemptId: string): Promise<void> {
    await tx.$queryRaw`SELECT "id" FROM "ExamAttempt" WHERE "id" = ${attemptId} FOR UPDATE`;
  }

  async withUserLock<T>(userId: string, fn: (tx: SecurityTx) => Promise<T>): Promise<T> {
    return this.db.$transaction(async (tx) => {
      await this.lockUser(tx, userId);
      return fn(tx);
    });
  }

  async withUsersLock<T>(userIds: string[], fn: (tx: SecurityTx) => Promise<T>): Promise<T> {
    const ordered = Array.from(new Set(userIds)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return this.db.$transaction(async (tx) => {
      for (const uid of ordered) {
        await this.lockUser(tx, uid);
      }
      return fn(tx);
    });
  }

  async withAttemptLock<T>(
    attemptId: string,
    fn: (tx: SecurityTx) => Promise<T>,
    opts?: { lockRow?: boolean },
  ): Promise<T> {
    return this.db.$transaction(async (tx) => {
      await this.lockAttempt(tx, attemptId);
      if (opts?.lockRow) {
        await this.lockAttemptRow(tx, attemptId);
      }
      return fn(tx);
    });
  }

  async withUserAndAttemptLock<T>(
    userId: string,
    attemptId: string,
    fn: (tx: SecurityTx) => Promise<T>,
    opts?: { lockAttemptRow?: boolean },
  ): Promise<T> {
    return this.db.$transaction(async (tx) => {
      await this.lockUser(tx, userId);
      await this.lockAttempt(tx, attemptId);
      if (opts?.lockAttemptRow) {
        await this.lockAttemptRow(tx, attemptId);
      }
      return fn(tx);
    });
  }

  // --------------------------------------------------------------------------
  // 2. TrustedDevice & 30-Day Replacement Quota
  // --------------------------------------------------------------------------

  async findDeviceById(deviceId: string, client: SecurityDbOrTx = this.db) {
    return client.trustedDevice.findUnique({ where: { id: deviceId } });
  }

  async findDeviceByTokenHash(tokenHash: string, client: SecurityDbOrTx = this.db) {
    return client.trustedDevice.findUnique({ where: { tokenHash } });
  }

  async listUserDevices(
    userId: string,
    opts?: { includeRevoked?: boolean },
    client: SecurityDbOrTx = this.db,
  ) {
    return client.trustedDevice.findMany({
      where: {
        userId,
        ...(opts?.includeRevoked ? {} : { status: 'ACTIVE' }),
      },
      orderBy: [{ status: 'asc' }, { lastSeenAt: 'desc' }],
    });
  }

  async countDeviceChangesInWindow(
    userId: string,
    windowDays = DEFAULT_DEVICE_QUOTA_WINDOW_DAYS,
    opts?: { onlyQuotaCounted?: boolean; now?: Date },
    client: SecurityDbOrTx = this.db,
  ): Promise<number> {
    const now = opts?.now ?? new Date();
    const cutoff = new Date(now.getTime() - windowDays * 24 * 60 * 60 * 1000);
    return client.deviceChangeEvent.count({
      where: {
        userId,
        createdAt: { gte: cutoff },
        ...(opts?.onlyQuotaCounted !== false ? { countsTowardQuota: true } : {}),
      },
    });
  }

  async getDeviceChangeQuotaStatus(
    userId: string,
    opts?: { windowDays?: number; limit?: number; now?: Date },
    client: SecurityDbOrTx = this.db,
  ): Promise<{
    used: number;
    limit: number;
    windowDays: number;
    remaining: number;
    nextAvailableAt: Date | null;
  }> {
    const windowDays = opts?.windowDays ?? DEFAULT_DEVICE_QUOTA_WINDOW_DAYS;
    const limit = opts?.limit ?? 2;
    const now = opts?.now ?? new Date();
    const windowMs = windowDays * 24 * 60 * 60 * 1000;
    const cutoff = new Date(now.getTime() - windowMs);
    const events = await client.deviceChangeEvent.findMany({
      where: { userId, countsTowardQuota: true, createdAt: { gte: cutoff } },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    });
    const used = events.length;
    const remaining = Math.max(0, limit - used);
    let nextAvailableAt: Date | null = null;
    if (remaining === 0 && events.length > 0) {
      const oldestBlockingIndex = Math.max(0, used - limit);
      const oldest = events[oldestBlockingIndex];
      if (oldest) {
        nextAvailableAt = new Date(oldest.createdAt.getTime() + windowMs);
      }
    }
    return { used, limit, windowDays, remaining, nextAvailableAt };
  }

  async registerTrustedDevice(
    input: RegisterTrustedDeviceInput,
  ): Promise<RegisterTrustedDeviceResult> {
    const now = input.now ?? new Date();
    const isShared = Boolean(input.isSharedDevice);
    return this.withUserLock(input.userId, async (tx) => {
      const activePrimary = await tx.trustedDevice.findMany({
        where: { userId: input.userId, status: 'ACTIVE', isSharedDevice: false },
        orderBy: { lastSeenAt: 'desc' },
      });

      if (
        !isShared &&
        input.maxPrimaryDevices !== undefined &&
        activePrimary.length >= input.maxPrimaryDevices
      ) {
        return {
          ok: false as const,
          reason: 'MAX_PRIMARY_DEVICES_REACHED' as const,
          activePrimaryCount: activePrimary.length,
          maxPrimaryDevices: input.maxPrimaryDevices,
          activeDevices: activePrimary,
        };
      }

      const device = await tx.trustedDevice.create({
        data: {
          userId: input.userId,
          tokenHash: input.tokenHash,
          label: truncateText(input.label, 120),
          browserName: truncateText(input.browserName, 64),
          osName: truncateText(input.osName, 64),
          ...(input.publicKeyJwk ? { publicKeyJwk: json(input.publicKeyJwk) } : {}),
          keyFingerprint: truncateOrNull(input.keyFingerprint, 128),
          isSharedDevice: isShared,
          status: 'ACTIVE',
          verifiedVia: input.verifiedVia,
          lastIpPrefix: truncateOrNull(input.lastIpPrefix, 64),
          lastSeenAt: now,
        },
      });

      if (input.recordEvent) {
        await tx.deviceChangeEvent.create({
          data: {
            userId: input.userId,
            eventType: input.recordEvent.eventType,
            newDeviceId: device.id,
            actorId: input.recordEvent.actorId ?? input.userId,
            countsTowardQuota:
              input.recordEvent.countsTowardQuota ?? input.recordEvent.eventType === 'SELF_REPLACE',
            reason: truncateText(input.recordEvent.reason, 300),
            metadata: json(input.recordEvent.metadata ?? {}),
            createdAt: now,
          },
        });
      }

      return {
        ok: true as const,
        device,
        activePrimaryCount: isShared ? activePrimary.length : activePrimary.length + 1,
      };
    });
  }

  async replaceTrustedDevice(
    input: ReplaceTrustedDeviceInput,
  ): Promise<ReplaceTrustedDeviceResult> {
    const now = input.now ?? new Date();
    const windowDays = input.quotaWindowDays ?? DEFAULT_DEVICE_QUOTA_WINDOW_DAYS;
    const quotaLimit = input.maxSelfReplacementsInWindow ?? 2;
    const countsTowardQuota = input.eventType === 'SELF_REPLACE';
    const shouldEnforceQuota = input.enforceQuota ?? countsTowardQuota;

    return this.withUserLock(input.userId, async (tx) => {
      const quota = await this.getDeviceChangeQuotaStatus(
        input.userId,
        { windowDays, limit: quotaLimit, now },
        tx,
      );

      if (shouldEnforceQuota && quota.remaining <= 0) {
        return {
          ok: false as const,
          reason: 'DEVICE_CHANGE_QUOTA_EXCEEDED' as const,
          quotaUsedInWindow: quota.used,
          quotaLimit,
          nextAvailableAt: quota.nextAvailableAt,
        };
      }

      const targetOldDevices =
        input.oldDeviceIds && input.oldDeviceIds.length > 0
          ? await tx.trustedDevice.findMany({
              where: {
                id: { in: input.oldDeviceIds },
                userId: input.userId,
                status: 'ACTIVE',
              },
              select: { id: true },
            })
          : await tx.trustedDevice.findMany({
              where: {
                userId: input.userId,
                status: 'ACTIVE',
                isSharedDevice: false,
              },
              select: { id: true },
            });

      if (input.oldDeviceIds && input.oldDeviceIds.length > 0 && targetOldDevices.length === 0) {
        return {
          ok: false as const,
          reason: 'TARGET_DEVICE_NOT_FOUND' as const,
          quotaUsedInWindow: quota.used,
          quotaLimit,
          nextAvailableAt: quota.nextAvailableAt,
        };
      }

      const oldIds = targetOldDevices.map((d) => d.id);
      const newDevice = await tx.trustedDevice.create({
        data: {
          userId: input.userId,
          tokenHash: input.newDevice.tokenHash,
          label: truncateText(input.newDevice.label, 120),
          browserName: truncateText(input.newDevice.browserName, 64),
          osName: truncateText(input.newDevice.osName, 64),
          ...(input.newDevice.publicKeyJwk
            ? { publicKeyJwk: json(input.newDevice.publicKeyJwk) }
            : {}),
          keyFingerprint: truncateOrNull(input.newDevice.keyFingerprint, 128),
          isSharedDevice: Boolean(input.newDevice.isSharedDevice),
          status: 'ACTIVE',
          verifiedVia: input.newDevice.verifiedVia,
          lastIpPrefix: truncateOrNull(input.newDevice.lastIpPrefix, 64),
          lastSeenAt: now,
        },
      });

      let revokedSessionCount = 0;
      if (oldIds.length > 0) {
        await tx.trustedDevice.updateMany({
          where: { id: { in: oldIds }, userId: input.userId, status: 'ACTIVE' },
          data: {
            status: 'REVOKED',
            revokedAt: now,
            revokedReason: input.revokeReason ?? 'DEVICE_REPLACED',
            revokedById: input.actorId ?? input.userId,
            replacedByDeviceId: newDevice.id,
          },
        });
        const revoked = await tx.session.updateMany({
          where: {
            userId: input.userId,
            deviceId: { in: oldIds },
            revokedAt: null,
          },
          data: {
            revokedAt: now,
            revokedReason: input.revokeReason ?? 'DEVICE_REPLACED',
          },
        });
        revokedSessionCount = revoked.count;
      }

      const changeEvent = await tx.deviceChangeEvent.create({
        data: {
          userId: input.userId,
          eventType: input.eventType,
          oldDeviceId: oldIds[0] ?? null,
          newDeviceId: newDevice.id,
          actorId: input.actorId ?? input.userId,
          countsTowardQuota,
          reason: truncateText(input.reason, 300),
          metadata: json({
            ...(input.metadata ?? {}),
            ...(oldIds.length > 1 ? { replacedDeviceIds: oldIds } : {}),
          }),
          createdAt: now,
        },
      });

      return {
        ok: true as const,
        device: newDevice,
        revokedDeviceIds: oldIds,
        revokedSessionCount,
        changeEvent,
        quotaUsedInWindow: countsTowardQuota ? quota.used + 1 : quota.used,
      };
    });
  }

  async revokeTrustedDevice(input: RevokeTrustedDeviceInput): Promise<RevokeTrustedDeviceResult> {
    const now = input.now ?? new Date();
    return this.withUserLock(input.userId, async (tx) => {
      const existing = await tx.trustedDevice.findFirst({
        where: { id: input.deviceId, userId: input.userId },
        select: { id: true, status: true },
      });
      if (!existing) {
        return {
          found: false,
          alreadyRevoked: false,
          deviceId: input.deviceId,
          revokedSessionCount: 0,
          changeEventId: null,
        };
      }
      if (existing.status === 'REVOKED') {
        return {
          found: true,
          alreadyRevoked: true,
          deviceId: existing.id,
          revokedSessionCount: 0,
          changeEventId: null,
        };
      }

      await tx.trustedDevice.update({
        where: { id: existing.id },
        data: {
          status: 'REVOKED',
          revokedAt: now,
          revokedReason: truncateText(input.revokedReason, 120),
          revokedById: input.revokedById ?? null,
        },
      });

      const revokedSessions = await tx.session.updateMany({
        where: { userId: input.userId, deviceId: existing.id, revokedAt: null },
        data: {
          revokedAt: now,
          revokedReason: input.sessionRevokeReason ?? 'DEVICE_REVOKED',
        },
      });

      let changeEventId: string | null = null;
      if (input.eventType) {
        const evt = await tx.deviceChangeEvent.create({
          data: {
            userId: input.userId,
            eventType: input.eventType,
            oldDeviceId: existing.id,
            actorId: input.revokedById ?? input.userId,
            countsTowardQuota: input.countsTowardQuota ?? false,
            reason: truncateText(input.revokedReason, 300),
            metadata: json(input.metadata ?? {}),
            createdAt: now,
          },
          select: { id: true },
        });
        changeEventId = evt.id;
      }

      return {
        found: true,
        alreadyRevoked: false,
        deviceId: existing.id,
        revokedSessionCount: revokedSessions.count,
        changeEventId,
      };
    });
  }

  async touchTrustedDevice(
    deviceId: string,
    opts?: {
      now?: Date;
      minIntervalMs?: number;
      ipPrefix?: string | null;
      label?: string;
      browserName?: string;
      osName?: string;
      publicKeyJwk?: DevicePublicKeyJwk | null;
      keyFingerprint?: string | null;
    },
  ): Promise<boolean> {
    const now = opts?.now ?? new Date();
    const minIntervalMs = opts?.minIntervalMs ?? 60_000;
    const staleBefore = new Date(now.getTime() - minIntervalMs);
    const hasMetadataUpdate =
      opts?.label !== undefined ||
      opts?.browserName !== undefined ||
      opts?.osName !== undefined ||
      opts?.publicKeyJwk !== undefined ||
      opts?.keyFingerprint !== undefined ||
      opts?.ipPrefix !== undefined;

    const updated = await this.db.trustedDevice.updateMany({
      where: {
        id: deviceId,
        status: 'ACTIVE',
        ...(hasMetadataUpdate ? {} : { lastSeenAt: { lt: staleBefore } }),
      },
      data: {
        lastSeenAt: now,
        ...(opts?.ipPrefix !== undefined
          ? { lastIpPrefix: truncateOrNull(opts.ipPrefix, 64) }
          : {}),
        ...(opts?.label !== undefined ? { label: truncateText(opts.label, 120) } : {}),
        ...(opts?.browserName !== undefined
          ? { browserName: truncateText(opts.browserName, 64) }
          : {}),
        ...(opts?.osName !== undefined ? { osName: truncateText(opts.osName, 64) } : {}),
        ...(opts?.publicKeyJwk !== undefined
          ? {
              publicKeyJwk: opts.publicKeyJwk ? json(opts.publicKeyJwk) : Prisma.DbNull,
            }
          : {}),
        ...(opts?.keyFingerprint !== undefined
          ? { keyFingerprint: truncateOrNull(opts.keyFingerprint, 128) }
          : {}),
      },
    });
    return updated.count > 0;
  }

  async listDeviceChangeEvents(
    userId: string,
    opts?: { limit?: number; since?: Date },
    client: SecurityDbOrTx = this.db,
  ) {
    return client.deviceChangeEvent.findMany({
      where: {
        userId,
        ...(opts?.since ? { createdAt: { gte: opts.since } } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: Math.min(100, Math.max(1, opts?.limit ?? 30)),
    });
  }

  // --------------------------------------------------------------------------
  // 3. Session Atomic Lifecycle & Single-Session Takeover
  // --------------------------------------------------------------------------

  async createSessionAtomic(input: CreateSessionAtomicInput): Promise<CreateSessionAtomicResult> {
    const now = input.now ?? new Date();
    const blockModes = input.blockExamModes ?? ['SIMULATION'];

    return this.withUserLock(input.userId, async (tx) => {
      if (input.blockIfActiveExam) {
        const activeAttempts = await tx.examAttempt.findMany({
          where: {
            userId: input.userId,
            status: 'IN_PROGRESS',
            mode: { in: blockModes },
            boundSessionId: { not: null },
          },
          orderBy: { startedAt: 'desc' },
          select: {
            id: true,
            versionId: true,
            mode: true,
            contestId: true,
            deadline: true,
            hardDeadline: true,
            boundDeviceId: true,
            boundSessionId: true,
            controlVersion: true,
            transferCount: true,
          },
        });

        const blocking = activeAttempts.find((a) => {
          if (effectiveDeadlineMs(a) <= now.getTime()) return false;
          if (
            input.allowSameDeviceForActiveExam &&
            input.deviceId &&
            a.boundDeviceId === input.deviceId
          ) {
            return false;
          }
          return true;
        });

        if (blocking) {
          return {
            status: 'EXAM_TRANSFER_REQUIRED' as const,
            activeAttempt: {
              ...blocking,
              mode: blocking.mode as Mode,
            },
          };
        }
      }

      if (input.priorCookieTokenHash) {
        await tx.session.updateMany({
          where: { tokenHash: input.priorCookieTokenHash, revokedAt: null },
          data: {
            revokedAt: now,
            revokedReason: input.revokeReason ?? 'SESSION_TAKEOVER',
          },
        });
      }

      let revokedSessionCount = 0;
      if (input.revokeOtherSessions !== false) {
        const revoked = await tx.session.updateMany({
          where: {
            userId: input.userId,
            revokedAt: null,
            expiresAt: { gt: now },
          },
          data: {
            revokedAt: now,
            revokedReason: input.revokeReason ?? 'SESSION_TAKEOVER',
          },
        });
        revokedSessionCount = revoked.count;
      }

      const session = await tx.session.create({
        data: {
          userId: input.userId,
          tokenHash: input.tokenHash,
          csrfToken: input.csrfToken,
          expiresAt: input.expiresAt,
          deviceId: input.deviceId ?? null,
          isSharedDevice: Boolean(input.isSharedDevice),
          mfaVerifiedAt: input.mfaVerifiedAt ?? null,
          stepUpVerifiedAt: input.stepUpVerifiedAt ?? null,
          lastSeenAt: now,
          ipPrefix: truncateOrNull(input.ipPrefix, 64),
          userAgent: truncateOrNull(input.userAgent, 200),
        },
      });

      return {
        status: 'CREATED' as const,
        session,
        revokedSessionCount,
      };
    });
  }

  async findSessionByTokenHash(tokenHash: string, client: SecurityDbOrTx = this.db) {
    return client.session.findUnique({
      where: { tokenHash },
      include: { user: true, device: true },
    });
  }

  async findSessionById(sessionId: string, client: SecurityDbOrTx = this.db) {
    return client.session.findUnique({
      where: { id: sessionId },
      include: { device: true },
    });
  }

  async listActiveSessions(
    filter?: { userId?: string; userIds?: string[]; now?: Date; limit?: number },
    client: SecurityDbOrTx = this.db,
  ) {
    const now = filter?.now ?? new Date();
    return client.session.findMany({
      where: {
        revokedAt: null,
        expiresAt: { gt: now },
        ...(filter?.userId ? { userId: filter.userId } : {}),
        ...(filter?.userIds ? { userId: { in: filter.userIds } } : {}),
      },
      include: {
        device: true,
        user: {
          select: {
            id: true,
            username: true,
            fullName: true,
            className: true,
            roles: true,
          },
        },
      },
      orderBy: [{ lastSeenAt: 'desc' }, { createdAt: 'desc' }],
      ...(filter?.limit ? { take: Math.min(200, Math.max(1, filter.limit)) } : {}),
    });
  }

  async revokeSession(
    sessionId: string,
    reason: SessionRevokeReason | string,
    opts?: { userId?: string; now?: Date },
    client: SecurityDbOrTx = this.db,
  ): Promise<number> {
    const now = opts?.now ?? new Date();
    const res = await client.session.updateMany({
      where: {
        id: sessionId,
        revokedAt: null,
        ...(opts?.userId ? { userId: opts.userId } : {}),
      },
      data: {
        revokedAt: now,
        revokedReason: reason,
      },
    });
    return res.count;
  }

  async revokeAllUserSessions(
    userId: string,
    reason: SessionRevokeReason | string,
    opts?: { exceptSessionId?: string; now?: Date },
  ): Promise<number> {
    const now = opts?.now ?? new Date();
    return this.withUserLock(userId, async (tx) => {
      const res = await tx.session.updateMany({
        where: {
          userId,
          revokedAt: null,
          ...(opts?.exceptSessionId ? { id: { not: opts.exceptSessionId } } : {}),
        },
        data: {
          revokedAt: now,
          revokedReason: reason,
        },
      });
      return res.count;
    });
  }

  async markSessionMfaVerified(
    sessionId: string,
    userId: string,
    opts?: { mfaVerified?: boolean; stepUpVerified?: boolean; now?: Date },
  ): Promise<boolean> {
    const now = opts?.now ?? new Date();
    return this.withUserLock(userId, async (tx) => {
      const data: Prisma.SessionUpdateManyMutationInput = {};
      if (opts?.mfaVerified !== false) data.mfaVerifiedAt = now;
      if (opts?.stepUpVerified) data.stepUpVerifiedAt = now;
      const res = await tx.session.updateMany({
        where: { id: sessionId, userId, revokedAt: null, expiresAt: { gt: now } },
        data,
      });
      return res.count > 0;
    });
  }

  async touchSession(
    sessionId: string,
    opts?: { ipPrefix?: string | null; minIntervalMs?: number; now?: Date },
  ): Promise<boolean> {
    const now = opts?.now ?? new Date();
    const minIntervalMs = opts?.minIntervalMs ?? 60_000;
    const staleBefore = new Date(now.getTime() - minIntervalMs);
    const res = await this.db.session.updateMany({
      where: {
        id: sessionId,
        revokedAt: null,
        expiresAt: { gt: now },
        OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: staleBefore } }],
      },
      data: {
        lastSeenAt: now,
        ...(opts?.ipPrefix !== undefined
          ? { ipPrefix: truncateOrNull(opts.ipPrefix, 64) }
          : {}),
      },
    });
    return res.count > 0;
  }

  // --------------------------------------------------------------------------
  // 4. AuthChallenge Atomic Single-Use State Machine
  // --------------------------------------------------------------------------

  async createAuthChallenge(input: CreateAuthChallengeInput) {
    const now = input.now ?? new Date();
    const ttlMs = input.ttlMs ?? DEFAULT_CHALLENGE_TTL_MS;
    const expiresAt = new Date(now.getTime() + ttlMs);

    return this.withUserLock(input.userId, async (tx) => {
      if (input.cancelExistingSamePurpose) {
        await tx.authChallenge.updateMany({
          where: {
            userId: input.userId,
            purpose: input.purpose,
            status: 'PENDING',
          },
          data: { status: 'CANCELLED' },
        });
      }

      return tx.authChallenge.create({
        data: {
          userId: input.userId,
          purpose: input.purpose,
          status: 'PENDING',
          nextAction: input.nextAction ?? '',
          attemptCount: 0,
          maxAttempts: Math.max(1, input.maxAttempts ?? 5),
          cookieTokenHash: input.cookieTokenHash,
          nonceHash: input.nonceHash ?? null,
          stateHash: input.stateHash ?? null,
          deviceTokenHash: input.deviceTokenHash ?? null,
          deviceLabel: truncateOrNull(input.deviceLabel, 120),
          sharedDevice: Boolean(input.sharedDevice),
          ...(input.requestedPublicKeyJwk
            ? { requestedPublicKeyJwk: json(input.requestedPublicKeyJwk) }
            : {}),
          popNonce: input.popNonce ?? null,
          matchedDeviceId: input.matchedDeviceId ?? null,
          targetAttemptId: input.targetAttemptId ?? null,
          transferRequestId: input.transferRequestId ?? null,
          ipPrefix: truncateOrNull(input.ipPrefix, 64),
          metadata: json(input.metadata ?? {}),
          expiresAt,
        },
      });
    });
  }

  async findAuthChallengeById(challengeId: string, client: SecurityDbOrTx = this.db) {
    return client.authChallenge.findUnique({ where: { id: challengeId } });
  }

  async findAuthChallengeByCookieTokenHash(
    cookieTokenHash: string,
    client: SecurityDbOrTx = this.db,
  ) {
    return client.authChallenge.findUnique({ where: { cookieTokenHash } });
  }

  async findAuthChallengeByNonceHash(nonceHash: string, client: SecurityDbOrTx = this.db) {
    return client.authChallenge.findUnique({ where: { nonceHash } });
  }

  async findAuthChallengeByStateHash(stateHash: string, client: SecurityDbOrTx = this.db) {
    return client.authChallenge.findUnique({ where: { stateHash } });
  }

  async updateAuthChallengeProgress(input: UpdateAuthChallengeProgressInput) {
    const now = input.now ?? new Date();
    return this.withUserLock(input.userId, async (tx) => {
      const existing = await tx.authChallenge.findFirst({
        where: { id: input.challengeId, userId: input.userId },
      });
      if (!existing || existing.status !== 'PENDING' || existing.expiresAt <= now) {
        return null;
      }

      return tx.authChallenge.update({
        where: { id: existing.id },
        data: {
          ...(input.nextAction !== undefined ? { nextAction: input.nextAction } : {}),
          ...(input.stateHash !== undefined ? { stateHash: input.stateHash } : {}),
          ...(input.nonceHash !== undefined ? { nonceHash: input.nonceHash } : {}),
          ...(input.deviceTokenHash !== undefined
            ? { deviceTokenHash: input.deviceTokenHash }
            : {}),
          ...(input.deviceLabel !== undefined
            ? { deviceLabel: truncateOrNull(input.deviceLabel, 120) }
            : {}),
          ...(input.sharedDevice !== undefined ? { sharedDevice: input.sharedDevice } : {}),
          ...(input.requestedPublicKeyJwk !== undefined
            ? {
                requestedPublicKeyJwk: input.requestedPublicKeyJwk
                  ? json(input.requestedPublicKeyJwk)
                  : Prisma.DbNull,
              }
            : {}),
          ...(input.popNonce !== undefined ? { popNonce: input.popNonce } : {}),
          ...(input.popVerifiedAt !== undefined ? { popVerifiedAt: input.popVerifiedAt } : {}),
          ...(input.googleVerifiedAt !== undefined
            ? { googleVerifiedAt: input.googleVerifiedAt }
            : {}),
          ...(input.mfaVerifiedAt !== undefined ? { mfaVerifiedAt: input.mfaVerifiedAt } : {}),
          ...(input.matchedDeviceId !== undefined
            ? { matchedDeviceId: input.matchedDeviceId }
            : {}),
          ...(input.targetAttemptId !== undefined
            ? { targetAttemptId: input.targetAttemptId }
            : {}),
          ...(input.transferRequestId !== undefined
            ? { transferRequestId: input.transferRequestId }
            : {}),
          ...(input.metadataMerge !== undefined
            ? { metadata: mergeJsonObjects(existing.metadata, input.metadataMerge) }
            : {}),
        },
      });
    });
  }

  private async consumeAuthChallengeInTx(
    tx: SecurityTx,
    input: ConsumeAuthChallengeInput,
  ): Promise<ConsumeAuthChallengeResult> {
    const now = input.now ?? new Date();
    const existing = await tx.authChallenge.findUnique({ where: { id: input.challengeId } });
    if (!existing || existing.userId !== input.userId) {
      return { ok: false, reason: 'NOT_FOUND' };
    }
    if (existing.status === 'CONSUMED' || existing.consumedAt != null) {
      return { ok: false, reason: 'ALREADY_CONSUMED', challenge: existing };
    }
    if (existing.status === 'CANCELLED') {
      return { ok: false, reason: 'CANCELLED', challenge: existing };
    }
    if (existing.status === 'LOCKED' || existing.attemptCount >= existing.maxAttempts) {
      return { ok: false, reason: 'LOCKED', challenge: existing };
    }
    if (existing.status === 'EXPIRED' || existing.expiresAt <= now) {
      if (existing.status === 'PENDING') {
        await tx.authChallenge.updateMany({
          where: { id: existing.id, status: 'PENDING' },
          data: { status: 'EXPIRED' },
        });
      }
      return { ok: false, reason: 'EXPIRED', challenge: existing };
    }
    if (input.expectedPurpose && existing.purpose !== input.expectedPurpose) {
      return { ok: false, reason: 'MISMATCH', challenge: existing };
    }
    if (
      input.expectedCookieTokenHash &&
      existing.cookieTokenHash !== input.expectedCookieTokenHash
    ) {
      return { ok: false, reason: 'MISMATCH', challenge: existing };
    }
    if (
      input.expectedDeviceTokenHash &&
      existing.deviceTokenHash !== input.expectedDeviceTokenHash
    ) {
      return { ok: false, reason: 'MISMATCH', challenge: existing };
    }

    // Conditional CAS guarantees single-use even under concurrent calls
    const cas = await tx.authChallenge.updateMany({
      where: {
        id: existing.id,
        userId: input.userId,
        status: 'PENDING',
        consumedAt: null,
        expiresAt: { gt: now },
        attemptCount: { lt: existing.maxAttempts },
      },
      data: {
        status: 'CONSUMED',
        consumedAt: now,
        attemptCount: { increment: 1 },
      },
    });

    if (cas.count === 0) {
      const fresh = await tx.authChallenge.findUnique({ where: { id: existing.id } });
      return {
        ok: false,
        reason: fresh?.consumedAt ? 'ALREADY_CONSUMED' : 'EXPIRED',
        ...(fresh ? { challenge: fresh } : {}),
      };
    }

    const updated = await tx.authChallenge.findUniqueOrThrow({ where: { id: existing.id } });
    return { ok: true, challenge: updated };
  }

  async consumeAuthChallenge(
    input: ConsumeAuthChallengeInput,
    tx?: SecurityTx,
  ): Promise<ConsumeAuthChallengeResult> {
    if (tx) {
      return this.consumeAuthChallengeInTx(tx, input);
    }
    return this.withUserLock(input.userId, (innerTx) =>
      this.consumeAuthChallengeInTx(innerTx, input),
    );
  }

  async recordAuthChallengeFailure(
    challengeId: string,
    userId: string,
    opts?: { now?: Date },
  ): Promise<{
    found: boolean;
    locked: boolean;
    attemptCount: number;
    maxAttempts: number;
  }> {
    const now = opts?.now ?? new Date();
    return this.withUserLock(userId, async (tx) => {
      const existing = await tx.authChallenge.findFirst({
        where: { id: challengeId, userId },
      });
      if (!existing) {
        return { found: false, locked: false, attemptCount: 0, maxAttempts: 0 };
      }
      if (existing.status !== 'PENDING' || existing.expiresAt <= now) {
        return {
          found: true,
          locked: existing.status === 'LOCKED' || existing.attemptCount >= existing.maxAttempts,
          attemptCount: existing.attemptCount,
          maxAttempts: existing.maxAttempts,
        };
      }
      const nextCount = existing.attemptCount + 1;
      const locked = nextCount >= existing.maxAttempts;
      await tx.authChallenge.update({
        where: { id: existing.id },
        data: {
          attemptCount: nextCount,
          ...(locked ? { status: 'LOCKED' } : {}),
        },
      });
      return {
        found: true,
        locked,
        attemptCount: nextCount,
        maxAttempts: existing.maxAttempts,
      };
    });
  }

  async cancelAuthChallenge(challengeId: string, userId: string): Promise<boolean> {
    return this.withUserLock(userId, async (tx) => {
      const res = await tx.authChallenge.updateMany({
        where: { id: challengeId, userId, status: 'PENDING' },
        data: { status: 'CANCELLED' },
      });
      return res.count > 0;
    });
  }

  // --------------------------------------------------------------------------
  // 5. ExamAttempt Control Binding, Heartbeat & Atomic Control Transfer
  // --------------------------------------------------------------------------

  async bindAttemptControl(
    input: {
      attemptId: string;
      userId: string;
      deviceId: string | null;
      sessionId: string;
      onlyIfUnbound?: boolean;
      now?: Date;
    },
    tx?: SecurityTx,
  ): Promise<{
    updated: boolean;
    boundDeviceId: string | null;
    boundSessionId: string | null;
    controlVersion: number;
  }> {
    const now = input.now ?? new Date();
    const run = async (innerTx: SecurityTx) => {
      const attempt = await innerTx.examAttempt.findFirst({
        where: { id: input.attemptId, userId: input.userId },
        select: {
          id: true,
          status: true,
          boundDeviceId: true,
          boundSessionId: true,
          controlVersion: true,
        },
      });
      if (!attempt || attempt.status !== 'IN_PROGRESS') {
        return {
          updated: false,
          boundDeviceId: attempt?.boundDeviceId ?? null,
          boundSessionId: attempt?.boundSessionId ?? null,
          controlVersion: attempt?.controlVersion ?? 1,
        };
      }
      if (input.onlyIfUnbound && attempt.boundSessionId !== null) {
        return {
          updated: false,
          boundDeviceId: attempt.boundDeviceId,
          boundSessionId: attempt.boundSessionId,
          controlVersion: attempt.controlVersion,
        };
      }

      const saved = await innerTx.examAttempt.update({
        where: { id: attempt.id },
        data: {
          boundDeviceId: input.deviceId,
          boundSessionId: input.sessionId,
          lastHeartbeatAt: now,
        },
        select: {
          boundDeviceId: true,
          boundSessionId: true,
          controlVersion: true,
        },
      });
      return { updated: true, ...saved };
    };

    if (tx) return run(tx);
    return this.withUserAndAttemptLock(input.userId, input.attemptId, run, {
      lockAttemptRow: true,
    });
  }

  async recordAttemptHeartbeat(input: {
    attemptId: string;
    userId: string;
    sessionId: string;
    controlVersion?: number;
    now?: Date;
  }): Promise<
    | { ok: true; controlVersion: number; lastHeartbeatAt: Date }
    | { ok: false; reason: 'NOT_FOUND' | 'CLOSED' | 'CONTROL_MISMATCH'; controlVersion?: number }
  > {
    const now = input.now ?? new Date();
    const attempt = await this.db.examAttempt.findFirst({
      where: { id: input.attemptId, userId: input.userId },
      select: {
        id: true,
        status: true,
        boundSessionId: true,
        controlVersion: true,
      },
    });
    if (!attempt) return { ok: false, reason: 'NOT_FOUND' };
    if (attempt.status !== 'IN_PROGRESS') {
      return { ok: false, reason: 'CLOSED', controlVersion: attempt.controlVersion };
    }
    if (attempt.boundSessionId && attempt.boundSessionId !== input.sessionId) {
      return { ok: false, reason: 'CONTROL_MISMATCH', controlVersion: attempt.controlVersion };
    }
    if (input.controlVersion !== undefined && attempt.controlVersion !== input.controlVersion) {
      return { ok: false, reason: 'CONTROL_MISMATCH', controlVersion: attempt.controlVersion };
    }

    const res = await this.db.examAttempt.updateMany({
      where: {
        id: attempt.id,
        status: 'IN_PROGRESS',
        ...(attempt.boundSessionId ? { boundSessionId: input.sessionId } : {}),
        ...(input.controlVersion !== undefined ? { controlVersion: input.controlVersion } : {}),
      },
      data: { lastHeartbeatAt: now },
    });
    if (res.count === 0) {
      return { ok: false, reason: 'CONTROL_MISMATCH', controlVersion: attempt.controlVersion };
    }
    return { ok: true, controlVersion: attempt.controlVersion, lastHeartbeatAt: now };
  }

  async listActiveAttemptsForUser(
    userId: string,
    opts?: { modes?: Mode[]; now?: Date },
    client: SecurityDbOrTx = this.db,
  ) {
    const now = opts?.now ?? new Date();
    const rows = await client.examAttempt.findMany({
      where: {
        userId,
        status: 'IN_PROGRESS',
        ...(opts?.modes ? { mode: { in: opts.modes } } : {}),
      },
      include: {
        version: {
          select: {
            exam: { select: { id: true, title: true, typeCode: true } },
          },
        },
      },
      orderBy: { startedAt: 'desc' },
    });
    return rows.filter((a) => effectiveDeadlineMs(a) > now.getTime());
  }

  async createExamTransferRequest(
    input: CreateExamTransferRequestInput,
  ): Promise<CreateExamTransferRequestResult> {
    const now = input.now ?? new Date();
    const ttlMs = input.ttlMs ?? DEFAULT_TRANSFER_TTL_MS;
    const expiresAt = new Date(now.getTime() + ttlMs);

    return this.withUserAndAttemptLock(input.userId, input.attemptId, async (tx) => {
      const attempt = await tx.examAttempt.findFirst({
        where: { id: input.attemptId, userId: input.userId },
        select: {
          id: true,
          status: true,
          deadline: true,
          hardDeadline: true,
          boundDeviceId: true,
          boundSessionId: true,
        },
      });
      if (!attempt) {
        return { ok: false as const, reason: 'ATTEMPT_NOT_FOUND' as const };
      }
      if (attempt.status !== 'IN_PROGRESS' || effectiveDeadlineMs(attempt) <= now.getTime()) {
        return { ok: false as const, reason: 'ATTEMPT_CLOSED' as const };
      }

      // Mark stale pending requests as EXPIRED first
      await tx.examTransferRequest.updateMany({
        where: {
          attemptId: input.attemptId,
          status: 'PENDING',
          expiresAt: { lte: now },
        },
        data: { status: 'EXPIRED' },
      });

      const existingPending = await tx.examTransferRequest.findFirst({
        where: {
          attemptId: input.attemptId,
          userId: input.userId,
          status: 'PENDING',
          expiresAt: { gt: now },
        },
        orderBy: { createdAt: 'desc' },
      });
      if (existingPending) {
        return { ok: true as const, created: false, request: existingPending };
      }

      const request = await tx.examTransferRequest.create({
        data: {
          attemptId: input.attemptId,
          userId: input.userId,
          fromDeviceId: input.fromDeviceId ?? attempt.boundDeviceId ?? null,
          fromSessionId: attempt.boundSessionId ?? null,
          targetDeviceId: input.targetDeviceId ?? null,
          targetChallengeId: input.targetChallengeId ?? null,
          targetClassId: input.targetClassId ?? null,
          status: 'PENDING',
          reason: truncateText(input.reason, 400),
          ipPrefix: truncateOrNull(input.ipPrefix, 64),
          expiresAt,
        },
      });

      return { ok: true as const, created: true, request };
    });
  }

  async getExamTransferRequestById(requestId: string, client: SecurityDbOrTx = this.db) {
    return client.examTransferRequest.findUnique({
      where: { id: requestId },
      include: {
        user: {
          select: { id: true, username: true, fullName: true, className: true },
        },
        approvedBy: {
          select: { id: true, fullName: true, username: true },
        },
        targetClass: {
          select: { id: true, title: true },
        },
        attempt: {
          select: {
            id: true,
            mode: true,
            status: true,
            deadline: true,
            hardDeadline: true,
            contestId: true,
            boundDeviceId: true,
            boundSessionId: true,
            controlVersion: true,
            transferCount: true,
            version: {
              select: {
                exam: { select: { id: true, title: true, typeCode: true } },
              },
            },
          },
        },
      },
    });
  }

  async listExamTransferRequests(
    filter?: {
      userId?: string;
      attemptId?: string;
      status?: ExamTransferStatus | ExamTransferStatus[];
      classIds?: string[];
      userIds?: string[];
      limit?: number;
    },
    client: SecurityDbOrTx = this.db,
  ) {
    const statusFilter = filter?.status
      ? Array.isArray(filter.status)
        ? { in: filter.status }
        : filter.status
      : undefined;

    return client.examTransferRequest.findMany({
      where: {
        ...(filter?.userId ? { userId: filter.userId } : {}),
        ...(filter?.userIds ? { userId: { in: filter.userIds } } : {}),
        ...(filter?.attemptId ? { attemptId: filter.attemptId } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(filter?.classIds ? { targetClassId: { in: filter.classIds } } : {}),
      },
      include: {
        user: {
          select: { id: true, username: true, fullName: true, className: true },
        },
        approvedBy: {
          select: { id: true, fullName: true, username: true },
        },
        targetClass: {
          select: { id: true, title: true },
        },
        attempt: {
          select: {
            id: true,
            mode: true,
            status: true,
            deadline: true,
            hardDeadline: true,
            version: {
              select: {
                exam: { select: { id: true, title: true, typeCode: true } },
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: Math.min(200, Math.max(1, filter?.limit ?? 50)),
    });
  }

  async reviewExamTransferRequest(
    input: ReviewExamTransferRequestInput,
  ): Promise<ReviewExamTransferRequestResult> {
    const now = input.now ?? new Date();
    const ref = await this.db.examTransferRequest.findUnique({
      where: { id: input.requestId },
      select: { id: true, userId: true, attemptId: true },
    });
    if (!ref) {
      return { ok: false, reason: 'NOT_FOUND' };
    }

    return this.withUserAndAttemptLock(ref.userId, ref.attemptId, async (tx) => {
      const req = await tx.examTransferRequest.findUnique({
        where: { id: ref.id },
      });
      if (!req) {
        return { ok: false as const, reason: 'NOT_FOUND' as const };
      }
      if (req.status !== 'PENDING') {
        return {
          ok: false as const,
          reason: 'NOT_PENDING' as const,
          currentStatus: req.status as ExamTransferStatus,
        };
      }
      if (req.expiresAt <= now) {
        await tx.examTransferRequest.updateMany({
          where: { id: req.id, status: 'PENDING' },
          data: { status: 'EXPIRED' },
        });
        return {
          ok: false as const,
          reason: 'EXPIRED' as const,
          currentStatus: 'EXPIRED' as const,
        };
      }

      if (input.decision === 'APPROVE') {
        const attempt = await tx.examAttempt.findUnique({
          where: { id: req.attemptId },
          select: { status: true, deadline: true, hardDeadline: true },
        });
        if (
          !attempt ||
          attempt.status !== 'IN_PROGRESS' ||
          effectiveDeadlineMs(attempt) <= now.getTime()
        ) {
          await tx.examTransferRequest.updateMany({
            where: { id: req.id, status: 'PENDING' },
            data: { status: 'EXPIRED' },
          });
          return {
            ok: false as const,
            reason: 'ATTEMPT_CLOSED' as const,
            currentStatus: 'EXPIRED' as const,
          };
        }
      }

      const nextStatus: ExamTransferStatus =
        input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
      const nextExpiresAt =
        input.decision === 'APPROVE' && input.approvedConsumeTtlMs
          ? new Date(Math.max(req.expiresAt.getTime(), now.getTime() + input.approvedConsumeTtlMs))
          : req.expiresAt;

      const cas = await tx.examTransferRequest.updateMany({
        where: { id: req.id, status: 'PENDING' },
        data: {
          status: nextStatus,
          approvedById: input.reviewerId,
          approvedAt: now,
          reviewNote: truncateText(input.reviewNote, 400),
          expiresAt: nextExpiresAt,
        },
      });
      if (cas.count === 0) {
        return { ok: false as const, reason: 'NOT_PENDING' as const };
      }

      const updated = await tx.examTransferRequest.findUniqueOrThrow({ where: { id: req.id } });
      return { ok: true as const, request: updated };
    });
  }

  async consumeExamTransferAtomic(
    input: ConsumeExamTransferAtomicInput,
  ): Promise<ConsumeExamTransferAtomicResult> {
    const now = input.now ?? new Date();
    if (!input.newSessionId && !input.createSession) {
      return { ok: false, reason: 'SESSION_REQUIRED' };
    }

    return this.withUserAndAttemptLock(
      input.userId,
      input.attemptId,
      async (tx) => {
        const req = await tx.examTransferRequest.findUnique({
          where: { id: input.requestId },
        });
        if (!req || req.userId !== input.userId || req.attemptId !== input.attemptId) {
          return { ok: false as const, reason: 'NOT_FOUND' as const };
        }
        if (req.status === 'CONSUMED' || req.consumedAt != null) {
          return { ok: false as const, reason: 'ALREADY_CONSUMED' as const };
        }
        if (req.status === 'REJECTED') {
          return { ok: false as const, reason: 'REJECTED' as const };
        }
        if (req.status === 'EXPIRED' || req.expiresAt <= now) {
          if (req.status === 'PENDING' || req.status === 'APPROVED') {
            await tx.examTransferRequest.updateMany({
              where: { id: req.id, status: { in: ['PENDING', 'APPROVED'] } },
              data: { status: 'EXPIRED' },
            });
          }
          return { ok: false as const, reason: 'EXPIRED' as const };
        }
        if (req.status !== 'APPROVED') {
          return { ok: false as const, reason: 'NOT_APPROVED' as const };
        }

        const attempt = await tx.examAttempt.findFirst({
          where: { id: input.attemptId, userId: input.userId },
          select: {
            id: true,
            status: true,
            deadline: true,
            hardDeadline: true,
            boundDeviceId: true,
            boundSessionId: true,
            controlVersion: true,
            transferCount: true,
          },
        });
        if (
          !attempt ||
          attempt.status !== 'IN_PROGRESS' ||
          effectiveDeadlineMs(attempt) <= now.getTime()
        ) {
          return { ok: false as const, reason: 'ATTEMPT_CLOSED' as const };
        }

        // Validate existing target session BEFORE mutating challenge/transfer/sessions
        if (!input.createSession && input.newSessionId) {
          const existingTargetSession = await tx.session.findFirst({
            where: {
              id: input.newSessionId,
              userId: input.userId,
              revokedAt: null,
              expiresAt: { gt: now },
            },
            select: { id: true },
          });
          if (!existingTargetSession) {
            return { ok: false as const, reason: 'SESSION_REQUIRED' as const };
          }
        }

        const challengeIdToConsume = input.challengeId ?? req.targetChallengeId;
        if (challengeIdToConsume) {
          const chRes = await this.consumeAuthChallengeInTx(tx, {
            challengeId: challengeIdToConsume,
            userId: input.userId,
            ...(input.expectedCookieTokenHash
              ? { expectedCookieTokenHash: input.expectedCookieTokenHash }
              : {}),
            now,
          });
          if (!chRes.ok) {
            return { ok: false as const, reason: 'CHALLENGE_INVALID' as const };
          }
        }

        // 1. Atomic CAS on ExamTransferRequest: APPROVED -> CONSUMED
        const cas = await tx.examTransferRequest.updateMany({
          where: {
            id: req.id,
            status: 'APPROVED',
            consumedAt: null,
            expiresAt: { gt: now },
          },
          data: {
            status: 'CONSUMED',
            consumedAt: now,
            targetDeviceId: input.targetDeviceId ?? req.targetDeviceId,
          },
        });
        if (cas.count === 0) {
          return { ok: false as const, reason: 'ALREADY_CONSUMED' as const };
        }

        // 2. Soft-revoke old exam session(s) and create/reuse new session atomically
        if (input.createSession?.priorCookieTokenHash) {
          await tx.session.updateMany({
            where: {
              tokenHash: input.createSession.priorCookieTokenHash,
              revokedAt: null,
            },
            data: {
              revokedAt: now,
              revokedReason: 'EXAM_CONTROL_TRANSFERRED',
            },
          });
        }

        const revokedSessions = await tx.session.updateMany({
          where: {
            userId: input.userId,
            revokedAt: null,
            ...(input.newSessionId ? { id: { not: input.newSessionId } } : {}),
          },
          data: {
            revokedAt: now,
            revokedReason: 'EXAM_CONTROL_TRANSFERRED',
          },
        });

        let createdSession: Prisma.SessionGetPayload<Record<string, never>> | undefined;
        let boundSessionId = input.newSessionId ?? '';
        if (input.createSession) {
          createdSession = await tx.session.create({
            data: {
              userId: input.userId,
              tokenHash: input.createSession.tokenHash,
              csrfToken: input.createSession.csrfToken,
              expiresAt: input.createSession.expiresAt,
              deviceId: input.targetDeviceId,
              isSharedDevice: Boolean(input.createSession.isSharedDevice),
              mfaVerifiedAt: input.createSession.mfaVerifiedAt ?? null,
              stepUpVerifiedAt: input.createSession.stepUpVerifiedAt ?? null,
              lastSeenAt: now,
              ipPrefix: truncateOrNull(input.createSession.ipPrefix, 64),
              userAgent: truncateOrNull(input.createSession.userAgent, 200),
            },
          });
          boundSessionId = createdSession.id;
        }

        // 3. Transfer exclusive control on ExamAttempt (increment controlVersion & transferCount)
        const updatedAttempt = await tx.examAttempt.update({
          where: { id: attempt.id },
          data: {
            boundDeviceId: input.targetDeviceId,
            boundSessionId,
            controlVersion: { increment: 1 },
            transferCount: { increment: 1 },
            lastControlTransferredAt: now,
            lastHeartbeatAt: now,
          },
          select: {
            boundDeviceId: true,
            boundSessionId: true,
            controlVersion: true,
            transferCount: true,
            lastControlTransferredAt: true,
          },
        });

        return {
          ok: true as const,
          attemptId: attempt.id,
          requestId: req.id,
          previousSessionId: attempt.boundSessionId ?? req.fromSessionId ?? null,
          previousDeviceId: attempt.boundDeviceId ?? req.fromDeviceId ?? null,
          boundDeviceId: updatedAttempt.boundDeviceId,
          boundSessionId: updatedAttempt.boundSessionId!,
          controlVersion: updatedAttempt.controlVersion,
          transferCount: updatedAttempt.transferCount,
          transferredAt: updatedAttempt.lastControlTransferredAt ?? now,
          revokedSessionCount: revokedSessions.count,
          ...(createdSession ? { session: createdSession } : {}),
        };
      },
      { lockAttemptRow: true },
    );
  }

  // --------------------------------------------------------------------------
  // 6. Admin MFA (TOTP + One-Time Recovery Codes) & Passkeys
  // --------------------------------------------------------------------------

  async getMfaCredential(userId: string, client: SecurityDbOrTx = this.db) {
    return client.userMfaCredential.findUnique({ where: { userId } });
  }

  async upsertPendingMfaCredential(userId: string, pendingSecretEncrypted: string) {
    return this.withUserLock(userId, async (tx) => {
      const existing = await tx.userMfaCredential.findUnique({ where: { userId } });
      if (!existing) {
        return tx.userMfaCredential.create({
          data: {
            userId,
            type: 'TOTP',
            secretEncrypted: '',
            pendingSecretEncrypted,
            status: 'PENDING',
          },
        });
      }
      // Preserve active secretEncrypted while new pendingSecretEncrypted awaits verification
      return tx.userMfaCredential.update({
        where: { userId },
        data: {
          pendingSecretEncrypted,
          ...(existing.status === 'DISABLED' ? { status: 'PENDING' } : {}),
        },
      });
    });
  }

  async activateMfaCredential(
    userId: string,
    params: {
      verifiedStep: number;
      recoveryCodeHashes: string[];
      secretEncrypted?: string;
      now?: Date;
    },
  ) {
    const now = params.now ?? new Date();
    return this.withUserLock(userId, async (tx) => {
      const existing = await tx.userMfaCredential.findUnique({ where: { userId } });
      const finalSecret =
        params.secretEncrypted ?? existing?.pendingSecretEncrypted ?? existing?.secretEncrypted;
      if (!finalSecret) {
        return null;
      }

      const credential = existing
        ? await tx.userMfaCredential.update({
            where: { userId },
            data: {
              secretEncrypted: finalSecret,
              pendingSecretEncrypted: null,
              status: 'ACTIVE',
              verifiedAt: now,
              lastUsedStep: params.verifiedStep,
              lastUsedAt: now,
              failedAttempts: 0,
              lockedUntil: null,
            },
          })
        : await tx.userMfaCredential.create({
            data: {
              userId,
              type: 'TOTP',
              secretEncrypted: finalSecret,
              pendingSecretEncrypted: null,
              status: 'ACTIVE',
              verifiedAt: now,
              lastUsedStep: params.verifiedStep,
              lastUsedAt: now,
              failedAttempts: 0,
            },
          });

      await tx.userMfaRecoveryCode.deleteMany({ where: { userId } });
      if (params.recoveryCodeHashes.length > 0) {
        await tx.userMfaRecoveryCode.createMany({
          data: params.recoveryCodeHashes.map((codeHash) => ({ userId, codeHash })),
          skipDuplicates: true,
        });
      }

      return credential;
    });
  }

  async verifyAndRecordTotpStep(
    userId: string,
    step: number,
    opts?: { now?: Date },
  ): Promise<
    | { ok: true; verifiedStep: number }
    | { ok: false; reason: 'NOT_ACTIVE' | 'LOCKED' | 'STEP_REPLAY'; lockedUntil?: Date | null }
  > {
    const now = opts?.now ?? new Date();
    return this.withUserLock(userId, async (tx) => {
      const cred = await tx.userMfaCredential.findUnique({ where: { userId } });
      if (!cred || cred.status !== 'ACTIVE') {
        return { ok: false as const, reason: 'NOT_ACTIVE' as const };
      }
      if (cred.lockedUntil && cred.lockedUntil > now) {
        return { ok: false as const, reason: 'LOCKED' as const, lockedUntil: cred.lockedUntil };
      }
      if (cred.lastUsedStep != null && step <= cred.lastUsedStep) {
        return { ok: false as const, reason: 'STEP_REPLAY' as const };
      }

      await tx.userMfaCredential.update({
        where: { userId },
        data: {
          lastUsedStep: step,
          lastUsedAt: now,
          failedAttempts: 0,
          lockedUntil: null,
        },
      });
      return { ok: true as const, verifiedStep: step };
    });
  }

  async recordMfaFailure(
    userId: string,
    opts?: { maxFailures?: number; lockDurationMs?: number; now?: Date },
  ): Promise<{ failedAttempts: number; lockedUntil: Date | null }> {
    const now = opts?.now ?? new Date();
    const maxFailures = opts?.maxFailures ?? 5;
    const lockDurationMs = opts?.lockDurationMs ?? 15 * 60 * 1000;

    return this.withUserLock(userId, async (tx) => {
      const cred = await tx.userMfaCredential.findUnique({ where: { userId } });
      if (!cred) return { failedAttempts: 0, lockedUntil: null };
      const nextFailures = cred.failedAttempts + 1;
      const lockedUntil =
        nextFailures >= maxFailures ? new Date(now.getTime() + lockDurationMs) : cred.lockedUntil;
      await tx.userMfaCredential.update({
        where: { userId },
        data: { failedAttempts: nextFailures, lockedUntil },
      });
      return { failedAttempts: nextFailures, lockedUntil };
    });
  }

  async consumeMfaRecoveryCode(
    userId: string,
    codeHash: string,
    opts?: { now?: Date },
  ): Promise<{ ok: boolean; remainingCount: number }> {
    const now = opts?.now ?? new Date();
    return this.withUserLock(userId, async (tx) => {
      const cas = await tx.userMfaRecoveryCode.updateMany({
        where: { userId, codeHash, usedAt: null },
        data: { usedAt: now },
      });
      if (cas.count > 0) {
        await tx.userMfaCredential.updateMany({
          where: { userId },
          data: { failedAttempts: 0, lockedUntil: null, lastUsedAt: now },
        });
      }
      const remainingCount = await tx.userMfaRecoveryCode.count({
        where: { userId, usedAt: null },
      });
      return { ok: cas.count > 0, remainingCount };
    });
  }

  async replaceMfaRecoveryCodes(userId: string, recoveryCodeHashes: string[]): Promise<number> {
    return this.withUserLock(userId, async (tx) => {
      await tx.userMfaRecoveryCode.deleteMany({ where: { userId } });
      if (recoveryCodeHashes.length === 0) return 0;
      const res = await tx.userMfaRecoveryCode.createMany({
        data: recoveryCodeHashes.map((codeHash) => ({ userId, codeHash })),
        skipDuplicates: true,
      });
      return res.count;
    });
  }

  async countRemainingRecoveryCodes(
    userId: string,
    client: SecurityDbOrTx = this.db,
  ): Promise<number> {
    return client.userMfaRecoveryCode.count({ where: { userId, usedAt: null } });
  }

  async disableMfaCredential(userId: string): Promise<void> {
    await this.withUserLock(userId, async (tx) => {
      await tx.userMfaRecoveryCode.deleteMany({ where: { userId } });
      await tx.userMfaCredential.updateMany({
        where: { userId },
        data: {
          status: 'DISABLED',
          pendingSecretEncrypted: null,
          failedAttempts: 0,
          lockedUntil: null,
        },
      });
    });
  }

  async createPasskeyCredential(input: {
    userId: string;
    credentialId: string;
    publicKey: string;
    publicKeyJwk?: Record<string, unknown> | null;
    coseAlg?: number;
    counter?: number;
    transports?: string[];
    deviceType?: string;
    backedUp?: boolean;
    aaguid?: string | null;
    label?: string;
  }) {
    return this.withUserLock(input.userId, (tx) =>
      tx.userPasskeyCredential.create({
        data: {
          userId: input.userId,
          credentialId: input.credentialId,
          publicKey: input.publicKey,
          ...(input.publicKeyJwk ? { publicKeyJwk: json(input.publicKeyJwk) } : {}),
          coseAlg: input.coseAlg ?? -7,
          counter: BigInt(Math.max(0, Math.trunc(input.counter ?? 0))),
          transports: input.transports ?? [],
          deviceType: input.deviceType ?? 'singleDevice',
          backedUp: Boolean(input.backedUp),
          aaguid: truncateOrNull(input.aaguid, 64),
          label: truncateText(input.label, 120),
          status: 'ACTIVE',
        },
      }),
    );
  }

  async listUserPasskeys(
    userId: string,
    opts?: { includeRevoked?: boolean },
    client: SecurityDbOrTx = this.db,
  ) {
    const rows = await client.userPasskeyCredential.findMany({
      where: {
        userId,
        ...(opts?.includeRevoked ? {} : { status: 'ACTIVE' }),
      },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((row) => ({
      ...row,
      counterNumber: Number(row.counter),
    }));
  }

  async findPasskeyByCredentialId(credentialId: string, client: SecurityDbOrTx = this.db) {
    const row = await client.userPasskeyCredential.findUnique({ where: { credentialId } });
    if (!row) return null;
    return { ...row, counterNumber: Number(row.counter) };
  }

  async verifyAndUpdatePasskeyCounter(
    credentialId: string,
    userId: string,
    nextCounter: number,
    opts?: { now?: Date },
  ): Promise<
    | { ok: true; counter: number }
    | { ok: false; reason: 'NOT_FOUND' | 'REVOKED' | 'COUNTER_REPLAY' }
  > {
    const now = opts?.now ?? new Date();
    const nextBig = BigInt(Math.max(0, Math.trunc(nextCounter)));
    return this.withUserLock(userId, async (tx) => {
      const cred = await tx.userPasskeyCredential.findFirst({
        where: { credentialId, userId },
      });
      if (!cred) return { ok: false as const, reason: 'NOT_FOUND' as const };
      if (cred.status !== 'ACTIVE') return { ok: false as const, reason: 'REVOKED' as const };
      // Per WebAuthn spec: if either stored or incoming signCount > 0, incoming must strictly increase
      if ((cred.counter > 0n || nextBig > 0n) && nextBig <= cred.counter) {
        return { ok: false as const, reason: 'COUNTER_REPLAY' as const };
      }
      await tx.userPasskeyCredential.update({
        where: { id: cred.id },
        data: { counter: nextBig, lastUsedAt: now },
      });
      return { ok: true as const, counter: Number(nextBig) };
    });
  }

  async revokePasskeyCredential(
    credentialId: string,
    userId: string,
    opts?: { now?: Date },
  ): Promise<boolean> {
    const now = opts?.now ?? new Date();
    return this.withUserLock(userId, async (tx) => {
      const res = await tx.userPasskeyCredential.updateMany({
        where: { credentialId, userId, status: 'ACTIVE' },
        data: { status: 'REVOKED', revokedAt: now },
      });
      return res.count > 0;
    });
  }

  // --------------------------------------------------------------------------
  // 7. Security Risk Events, Security Alerts (90-Day TTL) & Watermark Grants
  // --------------------------------------------------------------------------

  async recordRiskSignal(input: RecordRiskSignalInput): Promise<{
    deduplicated: boolean;
    event: Prisma.SecurityRiskEventGetPayload<Record<string, never>>;
    alert: Prisma.SecurityAlertGetPayload<Record<string, never>> | null;
  }> {
    const now = input.now ?? new Date();
    const retentionDays = input.retentionDays ?? DEFAULT_RISK_RETENTION_DAYS;
    const expiresAt = new Date(now.getTime() + retentionDays * 24 * 60 * 60 * 1000);

    return this.withUserLock(input.userId, async (tx) => {
      if (input.dedupeInWindow) {
        const existingEvent = await tx.securityRiskEvent.findFirst({
          where: {
            userId: input.userId,
            signalType: input.signalType,
            windowKey: input.windowKey,
          },
          orderBy: { createdAt: 'desc' },
        });
        if (existingEvent) {
          const existingAlert = existingEvent.alertId
            ? await tx.securityAlert.findUnique({ where: { id: existingEvent.alertId } })
            : null;
          return { deduplicated: true, event: existingEvent, alert: existingAlert };
        }
      }

      let alert: Prisma.SecurityAlertGetPayload<Record<string, never>> | null = null;
      if (input.upsertAlert) {
        const alertSignalType = input.upsertAlert.signalType ?? input.signalType;
        const incomingSeverity = input.upsertAlert.severity ?? input.severity;
        const activeAlert = await tx.securityAlert.findFirst({
          where: {
            userId: input.userId,
            signalType: alertSignalType,
            windowKey: input.windowKey,
            status: { in: ['OPEN', 'ACKNOWLEDGED'] },
          },
          orderBy: { createdAt: 'desc' },
        });

        if (activeAlert) {
          const nextSeverity = escalateSeverity(
            activeAlert.severity as SecurityRiskSeverity,
            incomingSeverity,
          );
          const nextScore =
            input.upsertAlert.scoreMode === 'SET' && input.upsertAlert.scoreValue !== undefined
              ? input.upsertAlert.scoreValue
              : activeAlert.scoreDelta + (input.upsertAlert.scoreValue ?? input.scoreDelta);

          alert = await tx.securityAlert.update({
            where: { id: activeAlert.id },
            data: {
              severity: nextSeverity,
              scoreDelta: nextScore,
              ...(input.upsertAlert.confidence
                ? { confidence: input.upsertAlert.confidence }
                : {}),
              ...(input.upsertAlert.explanation !== undefined
                ? { explanation: truncateText(input.upsertAlert.explanation, 500) }
                : {}),
              ...(input.upsertAlert.reasons !== undefined
                ? { reasons: json(input.upsertAlert.reasons) }
                : {}),
              ...(input.upsertAlert.metadata !== undefined
                ? { metadata: mergeJsonObjects(activeAlert.metadata, input.upsertAlert.metadata) }
                : {}),
              expiresAt,
            },
          });
        } else {
          alert = await tx.securityAlert.create({
            data: {
              userId: input.userId,
              severity: incomingSeverity,
              signalType: alertSignalType,
              scoreDelta: input.upsertAlert.scoreValue ?? input.scoreDelta,
              confidence: input.upsertAlert.confidence ?? 'MEDIUM',
              windowKey: input.windowKey,
              explanation: truncateText(
                input.upsertAlert.explanation ?? input.explanation,
                500,
              ),
              reasons: json(input.upsertAlert.reasons ?? []),
              metadata: json(input.upsertAlert.metadata ?? input.metadata ?? {}),
              status: 'OPEN',
              expiresAt,
            },
          });
        }
      }

      const event = await tx.securityRiskEvent.create({
        data: {
          userId: input.userId,
          deviceId: input.deviceId ?? null,
          attemptId: input.attemptId ?? null,
          sessionId: input.sessionId ?? null,
          ipPrefix: truncateOrNull(input.ipPrefix, 64),
          severity: input.severity,
          signalType: input.signalType,
          scoreDelta: input.scoreDelta,
          windowKey: input.windowKey,
          explanation: truncateText(input.explanation, 500),
          metadata: json(input.metadata ?? {}),
          alertId: alert?.id ?? null,
          expiresAt,
          createdAt: now,
        },
      });

      return { deduplicated: false, event, alert };
    });
  }

  async listUserRiskEvents(
    userId: string,
    opts?: { since?: Date; signalType?: string; limit?: number },
    client: SecurityDbOrTx = this.db,
  ) {
    return client.securityRiskEvent.findMany({
      where: {
        userId,
        ...(opts?.since ? { createdAt: { gte: opts.since } } : {}),
        ...(opts?.signalType ? { signalType: opts.signalType } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: Math.min(200, Math.max(1, opts?.limit ?? 50)),
    });
  }

  async listSecurityAlerts(
    filter?: {
      status?: SecurityAlertStatus | SecurityAlertStatus[];
      severity?: SecurityRiskSeverity | SecurityRiskSeverity[];
      userId?: string;
      userIds?: string[];
      limit?: number;
      offset?: number;
    },
    client: SecurityDbOrTx = this.db,
  ) {
    const statusWhere = filter?.status
      ? Array.isArray(filter.status)
        ? { in: filter.status }
        : filter.status
      : undefined;
    const severityWhere = filter?.severity
      ? Array.isArray(filter.severity)
        ? { in: filter.severity }
        : filter.severity
      : undefined;

    return client.securityAlert.findMany({
      where: {
        ...(statusWhere ? { status: statusWhere } : {}),
        ...(severityWhere ? { severity: severityWhere } : {}),
        ...(filter?.userId ? { userId: filter.userId } : {}),
        ...(filter?.userIds ? { userId: { in: filter.userIds } } : {}),
      },
      include: {
        user: {
          select: { id: true, username: true, fullName: true, className: true },
        },
        reviewedBy: {
          select: { id: true, fullName: true, username: true },
        },
      },
      orderBy: [{ createdAt: 'desc' }],
      take: Math.min(200, Math.max(1, filter?.limit ?? 50)),
      skip: Math.max(0, filter?.offset ?? 0),
    });
  }

  async countOpenAlertsBySeverity(
    filter?: { userIds?: string[] },
    client: SecurityDbOrTx = this.db,
  ): Promise<{ high: number; medium: number; low: number; critical: number; total: number }> {
    const rows = await client.securityAlert.findMany({
      where: {
        status: 'OPEN',
        ...(filter?.userIds ? { userId: { in: filter.userIds } } : {}),
      },
      select: { severity: true },
    });
    let critical = 0;
    let high = 0;
    let medium = 0;
    let low = 0;
    for (const row of rows) {
      if (row.severity === 'CRITICAL') critical++;
      else if (row.severity === 'HIGH') high++;
      else if (row.severity === 'MEDIUM') medium++;
      else low++;
    }
    return {
      critical,
      high: high + critical,
      medium,
      low,
      total: rows.length,
    };
  }

  async reviewSecurityAlert(input: {
    alertId: string;
    reviewerId: string;
    status: SecurityAlertStatus;
    reviewNote?: string;
    now?: Date;
  }) {
    const now = input.now ?? new Date();
    const existing = await this.db.securityAlert.findUnique({
      where: { id: input.alertId },
      select: { id: true, userId: true },
    });
    if (!existing) return null;

    return this.withUserLock(existing.userId, (tx) =>
      tx.securityAlert.update({
        where: { id: existing.id },
        data: {
          status: input.status,
          reviewedById: input.reviewerId,
          reviewedAt: now,
          ...(input.reviewNote !== undefined
            ? { reviewNote: truncateText(input.reviewNote, 500) }
            : {}),
        },
      }),
    );
  }

  async issueWatermarkGrant(input: IssueWatermarkGrantInput) {
    const now = input.now ?? new Date();
    const retentionDays = input.retentionDays ?? DEFAULT_WATERMARK_RETENTION_DAYS;
    const expiresAt = new Date(now.getTime() + retentionDays * 24 * 60 * 60 * 1000);

    if (input.reuseExisting !== false) {
      const existing = await this.db.contentWatermarkGrant.findFirst({
        where: {
          userId: input.userId,
          resourceType: input.resourceType,
          resourceId: input.resourceId,
          ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
          expiresAt: { gt: now },
        },
        orderBy: { issuedAt: 'desc' },
      });
      if (existing) return existing;
    }

    for (let attempt = 0; attempt < 6; attempt++) {
      const traceCode = generatePseudonymousTraceCode();
      try {
        return await this.db.contentWatermarkGrant.create({
          data: {
            traceCode,
            userId: input.userId,
            resourceType: input.resourceType,
            resourceId: input.resourceId,
            attemptId: input.attemptId ?? null,
            classId: input.classId ?? null,
            sessionId: input.sessionId ?? null,
            issuedAt: now,
            expiresAt,
          },
        });
      } catch (err) {
        if (isUniqueConstraintError(err) && attempt < 5) continue;
        throw err;
      }
    }
    throw new Error('Không thể cấp mã truy vết duy nhất sau nhiều lần thử.');
  }

  async ensureAttemptTraceCode(input: {
    attemptId: string;
    userId: string;
    classId?: string | null;
    sessionId?: string | null;
    retentionDays?: number;
    now?: Date;
  }): Promise<{ traceCode: string; created: boolean }> {
    const now = input.now ?? new Date();
    const retentionDays = input.retentionDays ?? DEFAULT_WATERMARK_RETENTION_DAYS;
    const expiresAt = new Date(now.getTime() + retentionDays * 24 * 60 * 60 * 1000);

    // Retry outside the transaction so a PostgreSQL P2002 rolls back cleanly before retrying
    for (let i = 0; i < 6; i++) {
      const candidateCode = generatePseudonymousTraceCode();
      try {
        return await this.withUserAndAttemptLock(
          input.userId,
          input.attemptId,
          async (tx) => {
            const attempt = await tx.examAttempt.findFirst({
              where: { id: input.attemptId, userId: input.userId },
              select: { id: true, traceCode: true },
            });
            if (!attempt) {
              throw new Error('Không tìm thấy lượt thi để gắn mã truy vết.');
            }
            if (attempt.traceCode) {
              return { traceCode: attempt.traceCode, created: false };
            }

            await tx.examAttempt.update({
              where: { id: attempt.id },
              data: { traceCode: candidateCode },
            });
            await tx.contentWatermarkGrant.create({
              data: {
                traceCode: candidateCode,
                userId: input.userId,
                resourceType: 'EXAM_ATTEMPT',
                resourceId: attempt.id,
                attemptId: attempt.id,
                classId: input.classId ?? null,
                sessionId: input.sessionId ?? null,
                issuedAt: now,
                expiresAt,
              },
            });
            return { traceCode: candidateCode, created: true };
          },
          { lockAttemptRow: true },
        );
      } catch (err) {
        if (isUniqueConstraintError(err) && i < 5) continue;
        throw err;
      }
    }
    throw new Error('Không thể tạo mã truy vết cho lượt thi.');
  }

  async getSecurityMetricsSnapshot(
    filter?: { userIds?: string[]; classIds?: string[]; now?: Date },
    client: SecurityDbOrTx = this.db,
  ): Promise<{
    pendingTransferCount: number;
    activeSessionCount: number;
    distinctActiveUsers: number;
    multiDeviceUserCount: number;
    openAlertCounts: { high: number; medium: number; low: number; critical: number; total: number };
  }> {
    const now = filter?.now ?? new Date();
    const [pendingTransferCount, activeSessions, activePrimaryDevices, openAlertCounts] =
      await Promise.all([
        client.examTransferRequest.count({
          where: {
            status: 'PENDING',
            expiresAt: { gt: now },
            ...(filter?.userIds ? { userId: { in: filter.userIds } } : {}),
            ...(filter?.classIds ? { targetClassId: { in: filter.classIds } } : {}),
          },
        }),
        client.session.findMany({
          where: {
            revokedAt: null,
            expiresAt: { gt: now },
            ...(filter?.userIds ? { userId: { in: filter.userIds } } : {}),
          },
          select: { userId: true },
        }),
        client.trustedDevice.findMany({
          where: {
            status: 'ACTIVE',
            isSharedDevice: false,
            ...(filter?.userIds ? { userId: { in: filter.userIds } } : {}),
          },
          select: { userId: true },
        }),
        this.countOpenAlertsBySeverity(
          filter?.userIds ? { userIds: filter.userIds } : undefined,
          client,
        ),
      ]);

    const distinctUsers = new Set(activeSessions.map((s) => s.userId)).size;
    const deviceCountByUser = new Map<string, number>();
    for (const d of activePrimaryDevices) {
      deviceCountByUser.set(d.userId, (deviceCountByUser.get(d.userId) ?? 0) + 1);
    }
    let multiDeviceUserCount = 0;
    for (const count of deviceCountByUser.values()) {
      if (count > 1) multiDeviceUserCount++;
    }

    return {
      pendingTransferCount,
      activeSessionCount: activeSessions.length,
      distinctActiveUsers: distinctUsers,
      multiDeviceUserCount,
      openAlertCounts,
    };
  }

  async lookupWatermarkGrant(rawTraceCode: string, client: SecurityDbOrTx = this.db) {
    const normalized = normalizeTraceCode(rawTraceCode);
    const trimmedUpper = rawTraceCode.trim().toUpperCase();
    const candidates = Array.from(new Set([normalized, trimmedUpper].filter(Boolean)));
    if (candidates.length === 0) return null;

    return client.contentWatermarkGrant.findFirst({
      where: { traceCode: { in: candidates } },
      include: {
        user: {
          select: { id: true, username: true, fullName: true, className: true },
        },
        onlineClass: {
          select: { id: true, title: true },
        },
      },
    });
  }

  // --------------------------------------------------------------------------
  // 8. Retention Sweep (strictly isolated from AuditLog, ExamAttempt, TrustedDevice, DeviceChangeEvent)
  // --------------------------------------------------------------------------

  async purgeExpiredSecurityRecords(
    now = new Date(),
    opts?: {
      expiredChallengeGraceMs?: number;
      revokedSessionGraceMs?: number;
    },
  ): Promise<PurgeExpiredSecurityResult> {
    const challengeCutoff = new Date(
      now.getTime() - (opts?.expiredChallengeGraceMs ?? DEFAULT_EXPIRED_CHALLENGE_GRACE_MS),
    );
    const revokedSessionCutoff = new Date(
      now.getTime() - (opts?.revokedSessionGraceMs ?? DEFAULT_REVOKED_SESSION_GRACE_MS),
    );

    const [
      expiredTransfers,
      deletedChallenges,
      deletedSessions,
      deletedRiskEvents,
      deletedSecurityAlerts,
      deletedWatermarkGrants,
    ] = await Promise.all([
      this.db.examTransferRequest.updateMany({
        where: {
          status: { in: ['PENDING', 'APPROVED'] },
          expiresAt: { lte: now },
        },
        data: { status: 'EXPIRED' },
      }),
      this.db.authChallenge.deleteMany({
        where: { expiresAt: { lt: challengeCutoff } },
      }),
      this.db.session.deleteMany({
        where: {
          OR: [
            { revokedAt: null, expiresAt: { lt: now } },
            { revokedAt: { lt: revokedSessionCutoff } },
          ],
        },
      }),
      this.db.securityRiskEvent.deleteMany({
        where: { expiresAt: { lt: now } },
      }),
      this.db.securityAlert.deleteMany({
        where: { expiresAt: { lt: now } },
      }),
      this.db.contentWatermarkGrant.deleteMany({
        where: { expiresAt: { lt: now } },
      }),
    ]);

    return {
      expiredTransfersMarked: expiredTransfers.count,
      deletedChallenges: deletedChallenges.count,
      deletedSessions: deletedSessions.count,
      deletedRiskEvents: deletedRiskEvents.count,
      deletedSecurityAlerts: deletedSecurityAlerts.count,
      deletedWatermarkGrants: deletedWatermarkGrants.count,
    };
  }
}
