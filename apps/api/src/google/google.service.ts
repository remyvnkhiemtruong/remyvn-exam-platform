import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { Redis } from 'ioredis';
import { Prisma } from '@prisma/client';
import type { GoogleEmailAuditResponse } from '../../../../packages/types/src/index.ts';
import {
  generateDeviceToken,
  hashDeviceTokenForUser,
  parseBrowserAndOsFromUserAgent,
  readChallengeTokenCookie,
  readDeviceTokenCookie,
  setDeviceCookie,
  verifyChallengeCookieToken,
} from '../auth/device-cookie.util.ts';
import {
  GoogleJwksCache,
  matchesExpectedGoogleSub,
  resolveGoogleOidcEndpoints,
} from '../auth/oidc-verify.util.ts';
import { DbService } from '../common/db.service.ts';
import { decryptSecretToken, encryptSecretToken } from '../common/crypto.ts';
import { redactLogText } from '../common/redact.ts';
import { digest } from '../common/security.ts';
import { SecurityMonitoringService } from '../security/security-monitoring.service.ts';
import { SecurityPolicyService } from '../security/security-policy.service.ts';
import { SecurityStoreService } from '../security/security-store.service.ts';
import {
  computeAttendanceStatus,
  computeEffectiveSessionStatus,
  computeMergedDurationSeconds,
  matchMeetParticipantDetailed,
  MAX_OVERTIME_MS,
  normalizeVietnameseName,
  type ClassStudentCandidate,
  type TimeInterval,
} from './attendance-utils.ts';
import {
  buildGoogleEmailAuditResponse,
  isGoogleStrictVerifiedEmailOnlyEnabled,
  parseNormalizedEmails,
  selectEffectiveGoogleEmails,
  type GoogleEmailAuditQuery,
} from './email-policy.util.ts';

const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/meetings.space.created',
  'https://www.googleapis.com/auth/meetings.space.settings',
  'https://www.googleapis.com/auth/meetings.space.readonly',
  'https://www.googleapis.com/auth/contacts',
  'https://www.googleapis.com/auth/contacts.other.readonly',
].join(' ');

const OAUTH_STATE_COOKIE = 'google_oauth_nonce';
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 2000;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_AUTO_MEET_ATTEMPTS = 6;
const GOOGLE_CONCURRENCY = 4;
const AUTO_ATTENDANCE_INTERVAL_MS = 5 * 60_000; // Sync Meet attendance every 5 minutes
const AUTO_RECORDING_DELAY_AFTER_END_MS = 2 * 3600_000; // Start scanning recordings 2 hours after session ends
const AUTO_RECORDING_POLL_INTERVAL_MS = 5 * 60_000; // Poll every 5 minutes until recording link is attached
const AUTO_RECORDING_WINDOW_MS = 7 * 24 * 3600_000; // Keep retrying up to 7 days after session ends

function getGoogleConfig() {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim() || '';
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim() || '';
  const redirectUri =
    process.env.GOOGLE_REDIRECT_URI?.trim() ||
    'https://thi.tmkhiem.id.vn/api/v1/admin/google/callback';
  const webOrigin = (process.env.WEB_ORIGIN || 'https://thi.tmkhiem.id.vn').split(',')[0]!.trim();
  const stateSecret = process.env.GOOGLE_STATE_SECRET?.trim() || clientSecret;
  return {
    configured: Boolean(clientId && clientSecret && stateSecret),
    clientId,
    clientSecret,
    redirectUri,
    webOrigin,
    stateSecret,
  };
}

type OAuthPurpose = 'ADMIN_INTEGRATION' | 'USER_LINK' | 'AUTH_CHALLENGE_VERIFY';

export type ChallengeGoogleVerifyHook = (result: {
  challengeId: string;
  userId: string;
  matched: boolean;
  verifiedSub?: string;
  verifiedEmail?: string;
  reason?: 'mismatch' | 'error' | 'not_linked';
}) => Promise<void>;

export interface ClassGoogleAccessGrantResult {
  attempted: boolean;
  googleConnected: boolean;
  eligibleEmails: string[];
  skippedUnlinkedUserIds: string[];
  driveVideosTotal: number;
  driveVideosGranted: number;
  driveVideosFailed: number;
  drivePermissionsRevoked?: number;
  driveRevokeFailed?: number;
  meetSessionsTotal: number;
  meetSessionsSynced: number;
  meetSessionsFailed: number;
  warnings: string[];
}

function sanitizeNextPath(raw?: string): string {
  const trimmed = (raw ?? '').trim();
  if (
    !trimmed ||
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    trimmed.includes('#') ||
    trimmed.startsWith('/login')
  ) {
    return '/contests';
  }
  return trimmed.slice(0, 200);
}

function signState(
  actorId: string,
  nonce: string,
  purpose: OAuthPurpose,
  secret: string,
  nextPath?: string,
  challengeId?: string,
): string {
  const payload = Buffer.from(
    JSON.stringify({
      actorId,
      nonce,
      purpose,
      ...(nextPath ? { nextPath } : {}),
      ...(challengeId ? { challengeId } : {}),
      exp: Date.now() + OAUTH_STATE_TTL_MS,
    }),
  ).toString('base64url');
  const sig = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyState(
  state: string,
  secret: string,
): {
  actorId: string;
  nonce: string;
  purpose: OAuthPurpose;
  nextPath: string;
  challengeId?: string;
} {
  const parts = state.split('.');
  if (parts.length !== 2) throw new UnauthorizedException('Tham số xác thực Google không hợp lệ.');
  const [payload, sig] = parts as [string, string];
  const expected = createHmac('sha256', secret).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new UnauthorizedException('Chữ ký xác thực Google không hợp lệ.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw new UnauthorizedException('Dữ liệu xác thực Google không hợp lệ.');
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    typeof (parsed as { actorId?: unknown }).actorId !== 'string' ||
    typeof (parsed as { nonce?: unknown }).nonce !== 'string' ||
    typeof (parsed as { exp?: unknown }).exp !== 'number' ||
    !Number.isFinite((parsed as { exp: number }).exp)
  ) {
    throw new UnauthorizedException('Dữ liệu xác thực Google không hợp lệ.');
  }
  const { actorId, nonce, exp, purpose, nextPath, challengeId } = parsed as {
    actorId: string;
    nonce: string;
    exp: number;
    purpose?: string;
    nextPath?: string;
    challengeId?: string;
  };
  if (!actorId || !nonce || exp < Date.now()) {
    throw new UnauthorizedException('Phiên kết nối Google đã hết hạn, vui lòng thử lại.');
  }
  const resolvedPurpose: OAuthPurpose =
    purpose === 'USER_LINK'
      ? 'USER_LINK'
      : purpose === 'AUTH_CHALLENGE_VERIFY'
        ? 'AUTH_CHALLENGE_VERIFY'
        : 'ADMIN_INTEGRATION';
  return {
    actorId,
    nonce,
    purpose: resolvedPurpose,
    nextPath: sanitizeNextPath(nextPath),
    ...(typeof challengeId === 'string' && challengeId.trim()
      ? { challengeId: challengeId.trim() }
      : {}),
  };
}

function extractDriveFileId(input?: string): string | null {
  if (!input?.trim()) return null;
  const s = input.trim();
  const urlMatch = /\/d\/([a-zA-Z0-9_-]{15,})/.exec(s) ?? /[?&]id=([a-zA-Z0-9_-]{15,})/.exec(s);
  if (urlMatch) return urlMatch[1]!;
  if (/^[a-zA-Z0-9_-]{15,}$/.test(s)) return s;
  return null;
}

function extractMeetCode(meetUrl: string): string | null {
  const m = /meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})/i.exec(meetUrl);
  return m ? m[1]!.toLowerCase() : null;
}

function backoffDelayMs(attemptNumber: number): number {
  const minutes = Math.min(120, Math.round(2 * Math.pow(3, Math.max(0, attemptNumber - 1))));
  return minutes * 60_000;
}

async function sleep(ms: number) {
  await new Promise((r) => setTimeout(r, ms));
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let nextIdx = 0;
  const count = Math.min(Math.max(1, concurrency), items.length);
  const runners = Array.from({ length: count }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      await worker(items[idx]!, idx);
    }
  });
  await Promise.all(runners);
}

async function googleFetchJson<T>(
  url: string,
  init: RequestInit = {},
  timeoutMs = FETCH_TIMEOUT_MS,
): Promise<{ ok: boolean; status: number; data: T }> {
  const res = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let data: unknown = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: { message: text.slice(0, 200) } };
    }
  }
  return { ok: res.ok, status: res.status, data: data as T };
}

@Injectable()
export class GoogleService implements OnModuleInit, OnModuleDestroy {
  private presenceTimer: ReturnType<typeof setInterval> | null = null;
  private autoMeetTimer: ReturnType<typeof setInterval> | null = null;
  private recordingTimer: ReturnType<typeof setInterval> | null = null;
  private attendanceTimer: ReturnType<typeof setInterval> | null = null;
  private bootTimer: ReturnType<typeof setTimeout> | null = null;
  private presenceRunning = false;
  private autoMeetRunning = false;
  private recordingRunning = false;
  private attendanceRunning = false;
  private refreshInFlight: Promise<string> | null = null;
  private sessionLocks = new Map<string, Promise<unknown>>();
  private pendingStates = new Map<
    string,
    {
      actorId: string;
      purpose: OAuthPurpose;
      nextPath: string;
      exp: number;
      challengeId?: string;
      oidcNonce?: string;
      challengeCookieHash?: string;
    }
  >();
  private meetEmailCache = new Map<string, { emails: string[]; exp: number }>();
  private lastAutoAttendanceAttemptMs = new Map<string, number>();
  private jwksCache = new GoogleJwksCache();
  private challengeVerifyHook: ChallengeGoogleVerifyHook | null = null;
  private oauthRedis: Redis | null =
    process.env.NODE_ENV !== 'test' && process.env.REDIS_URL?.trim()
      ? new Redis(process.env.REDIS_URL.trim(), {
          lazyConnect: true,
          maxRetriesPerRequest: 0,
          connectTimeout: 1500,
          commandTimeout: 1500,
          enableOfflineQueue: false,
          retryStrategy: (times) => Math.min(times * 500, 10_000),
        })
      : null;
  private logger = new Logger(GoogleService.name);

  constructor(
    @Inject(DbService) private db: DbService,
    @Optional() @Inject(SecurityPolicyService) private policy?: SecurityPolicyService,
    @Optional() @Inject(SecurityStoreService) private securityStore?: SecurityStoreService,
    @Optional()
    @Inject(SecurityMonitoringService)
    private securityMonitoring?: SecurityMonitoringService,
  ) {
    this.oauthRedis?.on('error', () => undefined);
  }

  registerChallengeVerifyHook(hook: ChallengeGoogleVerifyHook | null) {
    this.challengeVerifyHook = hook;
  }

  private isStrictVerifiedEmailOnly(): boolean {
    if (this.policy) return this.policy.isStrictVerifiedGoogleEmailOnly();
    return isGoogleStrictVerifiedEmailOnlyEnabled();
  }

  private computeSafeEffectiveEndMs(
    session: { endsAt: Date; actualEndedAt: Date | null; teacherInMeet: boolean },
    nowMs: number,
  ): number {
    const scheduledEndMs = session.endsAt.getTime();
    if (session.actualEndedAt) {
      return Math.max(scheduledEndMs, session.actualEndedAt.getTime());
    }
    if (session.teacherInMeet && nowMs <= scheduledEndMs + MAX_OVERTIME_MS) {
      return Math.max(scheduledEndMs, nowMs);
    }
    return scheduledEndMs;
  }

  private async withSessionLock<T>(
    lockKey: string,
    coalesce: boolean,
    fn: () => Promise<T>,
  ): Promise<T> {
    const existing = this.sessionLocks.get(lockKey);
    if (existing) {
      if (coalesce) {
        return existing as Promise<T>;
      }
      await existing.catch(() => undefined);
      return this.withSessionLock(lockKey, false, fn);
    }
    const task = fn().finally(() => {
      if (this.sessionLocks.get(lockKey) === task) {
        this.sessionLocks.delete(lockKey);
      }
    });
    this.sessionLocks.set(lockKey, task);
    return task;
  }

  /**
   * Serializes Google Meet Calendar creation/sync across both cluster nodes using a short
   * Redis NX lock (falling back gracefully to in-process queue lock when Redis is absent),
   * preventing concurrent approvals or background ticks from ever sending duplicate invites.
   */
  private async withMeetDistributedLock<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
    return this.withSessionLock(`meet:${sessionId}`, false, async () => {
      const redis = this.oauthRedis;
      if (!redis) {
        return fn();
      }
      const lockKey = `meet:sync:lock:${sessionId}`;
      const token = randomUUID();
      let acquired = false;
      try {
        if (redis.status === 'wait') {
          await redis.connect().catch(() => undefined);
        }
        for (let attempt = 0; attempt < 20; attempt++) {
          const ok = await redis.set(lockKey, token, 'PX', 30_000, 'NX').catch(() => null);
          if (ok === 'OK') {
            acquired = true;
            break;
          }
          if (ok === null && redis.status !== 'ready') {
            // Redis unavailable — proceed under local session lock so Meet sync never stalls
            break;
          }
          await sleep(250);
        }
      } catch {
        // Fallback safely to in-process lock
      }
      try {
        return await fn();
      } finally {
        if (acquired) {
          await redis
            .eval(
              "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
              1,
              lockKey,
              token,
            )
            .catch(() => undefined);
        }
      }
    });
  }

  private async safeBindGoogleMeetUserId(userId: string, gUid: string): Promise<void> {
    try {
      const owner = await this.db.user.findFirst({
        where: { googleMeetUserId: gUid, id: { not: userId } },
        select: { id: true },
      });
      if (owner) return;
      await this.db.user.updateMany({
        where: { id: userId, googleMeetUserId: null },
        data: { googleMeetUserId: gUid },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return;
      }
      this.logger.warn(
        `Failed to auto-bind googleMeetUserId for user ${userId}: ${redactLogText(err instanceof Error ? err.message : String(err))}`,
      );
    }
  }

  onModuleInit() {
    if (
      process.env.NODE_ENV === 'test' ||
      process.env.DISABLE_BACKGROUND_SCHEDULERS?.trim().toLowerCase() === 'true'
    ) {
      return;
    }
    // Decoupled Zero-RAM automation tickers (each runs under its own guard/timer so slow
    // recording or attendance sweeps NEVER delay time-critical -30m Auto-Meet creation):
    // 0) Track live teacher presence in Google Meet (keeps overtime sessions LIVE until teacher leaves)
    // 1) Auto-create Google Meet & send strictly one-time invites for upcoming sessions + new members
    // 2) Auto-scan Google Meet REST v2 recordings & reconcile Drive permissions
    // 3) Auto-sync Google Meet attendance continuously every 5 minutes while live and up to 15m post-end
    this.bootTimer = setTimeout(() => {
      void this.runPresenceCycle();
      void this.runAutoMeetCycle();
      void this.runRecordingSyncCycle();
      void this.runAttendanceSyncCycle();
    }, 10_000);
    this.bootTimer.unref?.();
    this.presenceTimer = setInterval(() => {
      void this.runPresenceCycle();
    }, 60_000);
    this.presenceTimer.unref?.();
    this.autoMeetTimer = setInterval(() => {
      void this.runAutoMeetCycle();
    }, 60_000);
    this.autoMeetTimer.unref?.();
    this.recordingTimer = setInterval(() => {
      void this.runRecordingSyncCycle();
    }, 60_000);
    this.recordingTimer.unref?.();
    this.attendanceTimer = setInterval(() => {
      void this.runAttendanceSyncCycle();
    }, 60_000);
    this.attendanceTimer.unref?.();
  }

  onModuleDestroy() {
    if (this.bootTimer) {
      clearTimeout(this.bootTimer);
      this.bootTimer = null;
    }
    if (this.presenceTimer) {
      clearInterval(this.presenceTimer);
      this.presenceTimer = null;
    }
    if (this.autoMeetTimer) {
      clearInterval(this.autoMeetTimer);
      this.autoMeetTimer = null;
    }
    if (this.recordingTimer) {
      clearInterval(this.recordingTimer);
      this.recordingTimer = null;
    }
    if (this.attendanceTimer) {
      clearInterval(this.attendanceTimer);
      this.attendanceTimer = null;
    }
    if (this.oauthRedis) {
      const r = this.oauthRedis;
      this.oauthRedis = null;
      if (r.status === 'wait' || r.status === 'end') {
        r.disconnect();
      } else {
        void r.quit().catch(() => r.disconnect());
      }
    }
  }

  private async ensureIntegrationAccessToken(): Promise<string | null> {
    const cfg = getGoogleConfig();
    if (!cfg.configured) return null;
    const integration = await this.db.googleIntegration.findUnique({ where: { id: 'default' } });
    if (!integration?.refreshToken) return null;
    try {
      return await this.getValidAccessToken();
    } catch (err) {
      this.logger.warn(
        `Google auto-sync skipped (invalid token): ${redactLogText(err instanceof Error ? err.message : String(err))}`,
      );
      return null;
    }
  }

  private async runPresenceCycle() {
    if (this.presenceRunning) return;
    const cfg = getGoogleConfig();
    if (!cfg.configured) return;
    this.presenceRunning = true;
    try {
      const accessToken = await this.ensureIntegrationAccessToken();
      if (!accessToken) return;
      await this.checkLiveSessionsPresence(accessToken, Date.now());
    } catch (err) {
      this.logger.warn(
        `Google presence cycle error: ${redactLogText(err instanceof Error ? err.message : String(err))}`,
      );
    } finally {
      this.presenceRunning = false;
    }
  }

  async runAutoMeetCycle() {
    if (this.autoMeetRunning) return;
    const cfg = getGoogleConfig();
    if (!cfg.configured) return;
    this.autoMeetRunning = true;
    try {
      const accessToken = await this.ensureIntegrationAccessToken();
      if (!accessToken) return;

      const nowDate = new Date();
      // 1) Auto-create Google Meet & send initial 1-time invite for any upcoming autoMeetEnabled session
      const sessionsToCreate = await this.db.onlineClassSession.findMany({
        where: {
          autoMeetEnabled: true,
          googleEventId: null,
          endedManually: false,
          actualEndedAt: null,
          endsAt: { gt: nowDate },
          googleSyncAttempts: { lt: MAX_AUTO_MEET_ATTEMPTS },
          OR: [{ googleSyncNextAt: null }, { googleSyncNextAt: { lte: nowDate } }],
        },
        orderBy: { startsAt: 'asc' },
        take: 10,
        select: { id: true, classId: true, googleSyncAttempts: true },
      });
      for (const s of sessionsToCreate) {
        try {
          await this.createOrSyncMeetForSession(null, s.classId, s.id);
        } catch (err) {
          const nextAttempts = s.googleSyncAttempts + 1;
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.warn(`Auto Meet sync failed for session ${s.id}: ${redactLogText(msg)}`);
          await this.db.onlineClassSession
            .update({
              where: { id: s.id },
              data: {
                googleSyncAttempts: nextAttempts,
                googleSyncNextAt: new Date(Date.now() + backoffDelayMs(nextAttempts)),
                googleSyncError: msg.slice(0, 400),
              },
            })
            .catch(() => {});
        }
      }

      // 2) Auto-invite any newly approved/linked verified class members to upcoming sessions
      // that already have a Google Meet event (strictly 1-time per email; 0 API calls when in sync)
      const activeMeetSessions = await this.db.onlineClassSession.findMany({
        where: {
          googleEventId: { not: null },
          endedManually: false,
          actualEndedAt: null,
          endsAt: { gt: nowDate },
          googleSyncAttempts: { lt: MAX_AUTO_MEET_ATTEMPTS },
          OR: [{ googleSyncNextAt: null }, { googleSyncNextAt: { lte: nowDate } }],
        },
        orderBy: { startsAt: 'asc' },
        take: 15,
        select: {
          id: true,
          classId: true,
          googleInvitedEmails: true,
          googleSyncAttempts: true,
        },
      });
      if (activeMeetSessions.length > 0) {
        const classEmailCache = new Map<string, string[]>();
        for (const s of activeMeetSessions) {
          let desiredEmails = classEmailCache.get(s.classId);
          if (!desiredEmails) {
            const info = await this.getClassMemberEmails(s.classId);
            desiredEmails = Array.from(
              new Set(info.emails.map((e) => e.trim().toLowerCase()).filter(Boolean)),
            );
            classEmailCache.set(s.classId, desiredEmails);
          }
          const invitedSet = new Set(
            (s.googleInvitedEmails ?? []).map((e) => e.trim().toLowerCase()).filter(Boolean),
          );
          const hasUninvited = desiredEmails.some((e) => !invitedSet.has(e));
          if (!hasUninvited) continue;
          try {
            await this.createOrSyncMeetForSession(null, s.classId, s.id);
          } catch (err) {
            const nextAttempts = s.googleSyncAttempts + 1;
            const msg = err instanceof Error ? err.message : String(err);
            this.logger.warn(
              `Auto Meet attendee invite sync failed for session ${s.id}: ${redactLogText(msg)}`,
            );
            await this.db.onlineClassSession
              .update({
                where: { id: s.id },
                data: {
                  googleSyncAttempts: nextAttempts,
                  googleSyncNextAt: new Date(Date.now() + backoffDelayMs(nextAttempts)),
                  googleSyncError: msg.slice(0, 400),
                },
              })
              .catch(() => {});
          }
        }
      }
    } catch (err) {
      this.logger.error(
        `Google auto-Meet cycle error: ${redactLogText(err instanceof Error ? err.message : String(err))}`,
      );
    } finally {
      this.autoMeetRunning = false;
    }
  }

  private async runRecordingSyncCycle() {
    if (this.recordingRunning) return;
    const cfg = getGoogleConfig();
    if (!cfg.configured) return;
    this.recordingRunning = true;
    try {
      const accessToken = await this.ensureIntegrationAccessToken();
      if (!accessToken) return;

      const now = Date.now();
      const nowDate = new Date(now);
      const twoHoursAgo = new Date(now - AUTO_RECORDING_DELAY_AFTER_END_MS);
      const sevenDaysAgo = new Date(now - AUTO_RECORDING_WINDOW_MS);

      // 2a. Auto-scan Google Meet recordings starting 2 hours after session ACTUALLY ends
      const endedSessions = await this.db.onlineClassSession.findMany({
        where: {
          googleDriveFileId: null,
          youtubeUrl: null,
          teacherInMeet: false,
          AND: [
            { meetUrl: { contains: 'meet.google.com/' } },
            { meetUrl: { not: 'https://meet.google.com/new' } },
          ],
          endsAt: { lte: twoHoursAgo, gte: sevenDaysAgo },
          OR: [{ googleSyncNextAt: null }, { googleSyncNextAt: { lte: nowDate } }],
        },
        orderBy: [{ googleSyncNextAt: { sort: 'asc', nulls: 'first' } }, { endsAt: 'desc' }],
        take: 12,
        select: {
          id: true,
          classId: true,
          startsAt: true,
          endsAt: true,
          googleEventId: true,
          meetUrl: true,
          teacherInMeet: true,
          actualEndedAt: true,
          endedManually: true,
          meetCheckedAt: true,
          googleSyncAttempts: true,
        },
      });
      for (const s of endedSessions) {
        if (!extractMeetCode(s.meetUrl)) continue;
        if (computeEffectiveSessionStatus(s, now).status !== 'ENDED') continue;
        const effectiveEndMs = this.computeSafeEffectiveEndMs(s, now);
        if (effectiveEndMs > twoHoursAgo.getTime()) {
          await this.db.onlineClassSession
            .update({
              where: { id: s.id },
              data: {
                googleSyncNextAt: new Date(effectiveEndMs + AUTO_RECORDING_DELAY_AFTER_END_MS),
              },
            })
            .catch(() => {});
          continue;
        }
        try {
          await this.syncDriveRecordingForSession(null, ['ADMIN'], s.classId, s.id);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (err instanceof NotFoundException) {
            // Expected "recording not ready yet": do not increment attempts or write sync error;
            // apply progressive backoff (5m for first 2h past endsAt + 2h, 30m up to 24h, 4h up to 7d)
            const elapsedSinceEndMs = Math.max(0, Date.now() - effectiveEndMs);
            const delayMs =
              elapsedSinceEndMs <= 4 * 3600_000
                ? AUTO_RECORDING_POLL_INTERVAL_MS
                : elapsedSinceEndMs <= 24 * 3600_000
                  ? 30 * 60_000
                  : 4 * 3600_000;
            this.logger.debug(
              `Auto recording poll pending for session ${s.id}: ${redactLogText(msg)}`,
            );
            await this.db.onlineClassSession
              .update({
                where: { id: s.id },
                data: {
                  googleSyncNextAt: new Date(Date.now() + delayMs),
                },
              })
              .catch(() => {});
          } else {
            const nextAttempts = s.googleSyncAttempts + 1;
            const delayMs = backoffDelayMs(nextAttempts);
            this.logger.warn(
              `Auto recording sync failed for session ${s.id}: ${redactLogText(msg)}`,
            );
            await this.db.onlineClassSession
              .update({
                where: { id: s.id },
                data: {
                  googleSyncAttempts: nextAttempts,
                  googleSyncNextAt: new Date(Date.now() + delayMs),
                  googleSyncError: msg.slice(0, 400),
                },
              })
              .catch(() => {});
          }
        }
      }

      // 2b. Reconcile Drive permissions for sessions with existing googleDriveFileId
      //     (scheduled retries on failed permission grants or member removals)
      const reconcileSessions = await this.db.onlineClassSession.findMany({
        where: {
          googleDriveFileId: { not: null },
          googleSyncNextAt: { not: null, lte: nowDate },
          googleSyncAttempts: { lt: MAX_AUTO_MEET_ATTEMPTS },
        },
        orderBy: { googleSyncNextAt: 'asc' },
        take: 10,
        select: { id: true, classId: true, googleSyncAttempts: true },
      });
      for (const s of reconcileSessions) {
        try {
          await this.syncDriveRecordingForSession(null, ['ADMIN'], s.classId, s.id);
        } catch (err) {
          const nextAttempts = s.googleSyncAttempts + 1;
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.warn(
            `Drive permission reconcile failed for session ${s.id}: ${redactLogText(msg)}`,
          );
          await this.db.onlineClassSession
            .update({
              where: { id: s.id },
              data: {
                googleSyncAttempts: nextAttempts,
                googleSyncNextAt: new Date(Date.now() + backoffDelayMs(nextAttempts)),
                googleSyncError: msg.slice(0, 400),
              },
            })
            .catch(() => {});
        }
      }
    } catch (err) {
      this.logger.error(
        `Google recording sync cycle error: ${redactLogText(err instanceof Error ? err.message : String(err))}`,
      );
    } finally {
      this.recordingRunning = false;
    }
  }

  private async runAttendanceSyncCycle() {
    if (this.attendanceRunning) return;
    const cfg = getGoogleConfig();
    if (!cfg.configured) return;
    this.attendanceRunning = true;
    try {
      const accessToken = await this.ensureIntegrationAccessToken();
      if (!accessToken) return;

      const now = Date.now();
      const nowDate = new Date(now);
      const twentyFourHoursAgo = new Date(now - 24 * 3600_000);
      const attendanceCandidates = await this.db.onlineClassSession.findMany({
        where: {
          AND: [
            { meetUrl: { contains: 'meet.google.com/' } },
            { meetUrl: { not: 'https://meet.google.com/new' } },
          ],
          startsAt: { lte: nowDate },
          endsAt: { gte: twentyFourHoursAgo },
        },
        orderBy: { startsAt: 'desc' },
        take: 25,
        select: {
          id: true,
          classId: true,
          startsAt: true,
          endsAt: true,
          googleEventId: true,
          meetUrl: true,
          teacherInMeet: true,
          actualEndedAt: true,
          endedManually: true,
          meetCheckedAt: true,
          attendanceSyncedAt: true,
          googleSyncAttempts: true,
          googleSyncNextAt: true,
          googleSyncError: true,
        },
      });
      if (this.lastAutoAttendanceAttemptMs.size > 200) {
        this.lastAutoAttendanceAttemptMs.clear();
      }
      for (const s of attendanceCandidates) {
        if (!extractMeetCode(s.meetUrl)) continue;
        if (s.googleSyncError && s.googleSyncNextAt && s.googleSyncNextAt.getTime() > now) {
          continue;
        }
        const { status } = computeEffectiveSessionStatus(s, now);
        if (status === 'UPCOMING') continue;

        const effectiveEndMs = this.computeSafeEffectiveEndMs(s, now);
        const syncedMs = s.attendanceSyncedAt?.getTime() ?? null;

        // If already ended and we already ran a final sync >= 15 min after actual end, stop polling
        if (status === 'ENDED' && syncedMs !== null && syncedMs >= effectiveEndMs + 15 * 60_000) {
          continue;
        }
        // Throttle to every 5 minutes (by DB synced timestamp or in-memory last attempt timestamp)
        if (syncedMs !== null && now - syncedMs < AUTO_ATTENDANCE_INTERVAL_MS) {
          continue;
        }
        const lastAttempt = this.lastAutoAttendanceAttemptMs.get(s.id) ?? 0;
        if (now - lastAttempt < AUTO_ATTENDANCE_INTERVAL_MS) {
          continue;
        }

        this.lastAutoAttendanceAttemptMs.set(s.id, now);
        try {
          await this.syncMeetAttendanceForSession(null, s.classId, s.id);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.debug(
            `Auto attendance sync skipped for session ${s.id}: ${redactLogText(msg)}`,
          );
          if (err instanceof BadRequestException || err instanceof ForbiddenException) {
            const nextAttempts = s.googleSyncAttempts + 1;
            const delayMs = backoffDelayMs(nextAttempts);
            this.lastAutoAttendanceAttemptMs.set(s.id, now + delayMs);
            await this.db.onlineClassSession
              .update({
                where: { id: s.id },
                data: {
                  googleSyncAttempts: nextAttempts,
                  googleSyncNextAt: new Date(Date.now() + delayMs),
                  googleSyncError: msg.slice(0, 400),
                },
              })
              .catch(() => {});
          }
        }
      }
    } catch (err) {
      this.logger.error(
        `Google attendance sync cycle error: ${redactLogText(err instanceof Error ? err.message : String(err))}`,
      );
    } finally {
      this.attendanceRunning = false;
    }
  }

  /**
   * Polls Google Meet REST API v2 for currently active or overtime sessions:
   * - While at least one assigned teacher (verified via email or pre-bound Gaia ID ONLY) is still
   *   inside the Meet room, keeps `teacherInMeet = true` so the session remains LIVE even past `endsAt`.
   * - If `endedManually === false` and a session was auto-ended within `MAX_OVERTIME_MS`, allows
   *   re-opening if an assigned teacher rejoins the active Meet.
   * - Never resurrects a manually ended session (`endedManually: false` guard on every status write).
   */
  private async checkLiveSessionsPresence(accessToken: string, now: number) {
    const nowDate = new Date(now);
    const windowStart = new Date(now + 10 * 60_000);
    const windowOldestEnd = new Date(now - MAX_OVERTIME_MS);

    const activeCandidates = await this.db.onlineClassSession.findMany({
      where: {
        endedManually: false,
        AND: [
          { meetUrl: { contains: 'meet.google.com/' } },
          { meetUrl: { not: 'https://meet.google.com/new' } },
        ],
        startsAt: { lte: windowStart },
        endsAt: { gte: windowOldestEnd },
      },
      orderBy: { startsAt: 'asc' },
      take: 20,
      select: {
        id: true,
        classId: true,
        title: true,
        startsAt: true,
        endsAt: true,
        meetUrl: true,
        teacherInMeet: true,
        actualEndedAt: true,
        googleSyncAttempts: true,
        googleSyncNextAt: true,
        googleSyncError: true,
      },
    });

    for (const s of activeCandidates) {
      const meetingCode = extractMeetCode(s.meetUrl);
      if (!meetingCode) continue;
      if (s.googleSyncError && s.googleSyncNextAt && s.googleSyncNextAt.getTime() > now) {
        continue;
      }

      try {
        const spaceRes = await googleFetchJson<{
          name?: string;
          activeConference?: { conferenceRecord?: string };
          error?: { message?: string };
        }>(`https://meet.googleapis.com/v2/spaces/${encodeURIComponent(meetingCode)}`, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (!spaceRes.ok) {
          if (spaceRes.status === 403 || spaceRes.status === 404) {
            const nextAttempts = s.googleSyncAttempts + 1;
            const errMsg = spaceRes.data.error?.message ?? `HTTP ${spaceRes.status}`;
            await this.db.onlineClassSession
              .update({
                where: { id: s.id },
                data: {
                  googleSyncAttempts: nextAttempts,
                  googleSyncNextAt: new Date(Date.now() + backoffDelayMs(nextAttempts)),
                  googleSyncError: errMsg.slice(0, 400),
                },
              })
              .catch(() => {});
          }
          continue;
        }

        const activeConf = spaceRes.data.activeConference?.conferenceRecord;
        const pastScheduledEnd = now > s.endsAt.getTime();

        if (!activeConf || !/^conferenceRecords\/[a-zA-Z0-9_-]+$/.test(activeConf)) {
          // Meeting room has no active call right now -> nobody (no teacher) is in the room
          if (s.actualEndedAt && !s.teacherInMeet) {
            continue;
          }
          const updated = await this.db.onlineClassSession.updateMany({
            where: { id: s.id, endedManually: false },
            data: {
              teacherInMeet: false,
              meetCheckedAt: nowDate,
              ...(pastScheduledEnd ? { actualEndedAt: nowDate } : {}),
            },
          });
          if (pastScheduledEnd && !s.actualEndedAt && updated.count > 0) {
            await this.db.auditLog
              .create({
                data: {
                  userId: null,
                  event: 'AUTO_SESSION_ENDED_AFTER_TEACHER_LEFT',
                  resourceId: s.id,
                  metadata: { classId: s.classId, reason: 'conference_closed' },
                },
              })
              .catch(() => {});
          }
          continue;
        }

        // Active conference exists — inspect participants to verify whether any teacher is still inside
        type LiveParticipant = {
          latestEndTime?: string;
          signedinUser?: { user?: string; displayName?: string };
          anonymousUser?: { displayName?: string };
          phoneUser?: { displayName?: string };
        };
        const participants: LiveParticipant[] = [];
        let pToken = '';
        let participantsFetchFailed = false;
        for (let page = 0; page < 5; page++) {
          const qs = new URLSearchParams({ pageSize: '100' });
          if (pToken) qs.set('pageToken', pToken);
          const pRes = await googleFetchJson<{
            participants?: LiveParticipant[];
            nextPageToken?: string;
          }>(`https://meet.googleapis.com/v2/${activeConf}/participants?${qs.toString()}`, {
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          if (!pRes.ok) {
            participantsFetchFailed = true;
            break;
          }
          if (!pRes.data.participants?.length) break;
          participants.push(...pRes.data.participants);
          if (!pRes.data.nextPageToken) break;
          pToken = pRes.data.nextPageToken;
        }
        if (participantsFetchFailed) continue;

        const { students, teachers } = await this.getClassRosterForAttendance(s.classId);
        const teacherIdSet = new Set(teachers.map((t) => t.id));
        const combinedRoster: ClassStudentCandidate[] = [
          ...teachers,
          ...students.filter((st) => !teacherIdSet.has(st.id)),
        ];

        const knownBoundIds = new Set(
          combinedRoster.map((c) => c.googleMeetUserId).filter((v): v is string => Boolean(v)),
        );
        const uncachedGids = Array.from(
          new Set(
            participants
              .map((p) => p.signedinUser?.user?.trim() || null)
              .filter((id): id is string => Boolean(id && !knownBoundIds.has(id))),
          ),
        );
        const emailsByGid = await this.resolveMeetUserEmailsCached(accessToken, uncachedGids);

        let teacherCurrentlyInRoom = false;
        let latestTeacherLeftMs: number | null = null;
        const newBindings = new Map<string, string>();

        for (const p of participants) {
          // SECURITY (A06-01): NEVER match anonymous/phone guests or display names for teacher presence!
          const gUid = p.signedinUser?.user?.trim() || null;
          if (!gUid) continue;
          const displayName = (p.signedinUser?.displayName || '').trim();
          const resolvedEmails = emailsByGid.get(gUid) ?? [];
          const matchResult = matchMeetParticipantDetailed(
            gUid,
            displayName,
            combinedRoster,
            resolvedEmails,
            { allowDisplayNameFallback: false },
          );
          if (matchResult && teacherIdSet.has(matchResult.candidate.id)) {
            const matched = matchResult.candidate;
            if (matchResult.source === 'EMAIL' && !matched.googleMeetUserId) {
              newBindings.set(matched.id, gUid);
            }
            if (!p.latestEndTime) {
              teacherCurrentlyInRoom = true;
            } else {
              const leftMs = Date.parse(p.latestEndTime);
              if (Number.isFinite(leftMs)) {
                latestTeacherLeftMs =
                  latestTeacherLeftMs === null ? leftMs : Math.max(latestTeacherLeftMs, leftMs);
              }
            }
          }
        }

        for (const [uid, gUid] of newBindings) {
          await this.safeBindGoogleMeetUserId(uid, gUid);
        }

        const withinOvertimeWindow = now <= s.endsAt.getTime() + MAX_OVERTIME_MS;
        if (teacherCurrentlyInRoom && withinOvertimeWindow) {
          await this.db.onlineClassSession.updateMany({
            where: { id: s.id, endedManually: false },
            data: {
              teacherInMeet: true,
              actualEndedAt: null,
              meetCheckedAt: nowDate,
            },
          });
        } else {
          // Allow 2-minute Wi-Fi reconnect grace while the conference itself is still open
          const withinReconnectGrace =
            !s.actualEndedAt &&
            latestTeacherLeftMs !== null &&
            now - latestTeacherLeftMs < 2 * 60_000;
          if (withinReconnectGrace) {
            await this.db.onlineClassSession.updateMany({
              where: { id: s.id, endedManually: false },
              data: { meetCheckedAt: nowDate },
            });
          } else {
            if (s.actualEndedAt && !s.teacherInMeet) {
              continue;
            }
            const endedTimestamp = pastScheduledEnd
              ? new Date(Math.max(s.endsAt.getTime(), latestTeacherLeftMs ?? now))
              : null;
            const updated = await this.db.onlineClassSession.updateMany({
              where: { id: s.id, endedManually: false },
              data: {
                teacherInMeet: false,
                meetCheckedAt: nowDate,
                ...(endedTimestamp ? { actualEndedAt: endedTimestamp } : {}),
              },
            });
            if (endedTimestamp && !s.actualEndedAt && updated.count > 0) {
              await this.db.auditLog
                .create({
                  data: {
                    userId: null,
                    event: 'AUTO_SESSION_ENDED_AFTER_TEACHER_LEFT',
                    resourceId: s.id,
                    metadata: {
                      classId: s.classId,
                      reason: 'teacher_left_active_room',
                      actualEndedAt: endedTimestamp.toISOString(),
                    },
                  },
                })
                .catch(() => {});
            }
          }
        }
      } catch (err) {
        this.logger.debug(
          `Live presence check skipped for session ${s.id}: ${redactLogText(err instanceof Error ? err.message : String(err))}`,
        );
      }
    }
  }

  /**
   * Lightweight 15-minute cached email lookup for live 60-second Meet presence checks
   * (uses a single `people:batchGet` call only for uncached Gaia IDs).
   * Never caches empty results on transient failures (!res.ok / timeout); caps empty cache TTL to 60s.
   */
  private async resolveMeetUserEmailsCached(
    accessToken: string,
    googleUserIds: string[],
  ): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    const now = Date.now();
    const missing: string[] = [];

    for (const gUid of googleUserIds) {
      const cached = this.meetEmailCache.get(gUid);
      if (cached && cached.exp > now) {
        if (cached.emails.length > 0) out.set(gUid, cached.emails);
      } else {
        missing.push(gUid);
      }
    }

    if (missing.length === 0) return out;

    const numericIds = missing
      .map((id) => ({ gUid: id, num: id.replace(/^users\//, '') }))
      .filter((x) => /^\d{10,}$/.test(x.num))
      .slice(0, 50);

    if (numericIds.length === 0) return out;

    const qs = new URLSearchParams({ personFields: 'emailAddresses,metadata' });
    qs.append('sources', 'READ_SOURCE_TYPE_CONTACT');
    qs.append('sources', 'READ_SOURCE_TYPE_PROFILE');
    for (const item of numericIds) qs.append('resourceNames', `people/${item.num}`);

    let res: {
      ok: boolean;
      status: number;
      data: {
        responses?: Array<{
          requestedResourceName?: string;
          httpStatusCode?: number;
          person?: {
            resourceName?: string;
            emailAddresses?: Array<{ value?: string }>;
          };
        }>;
      };
    };
    try {
      res = await googleFetchJson(
        `https://people.googleapis.com/v1/people:batchGet?${qs.toString()}`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
        },
      );
    } catch {
      return out;
    }

    // NEVER cache empty results when the upstream call failed (429/503/timeout/etc.)
    if (!res.ok) {
      return out;
    }

    if (this.meetEmailCache.size > 500) {
      this.meetEmailCache.clear();
    }

    const foundByGid = new Map<string, string[]>();
    const itemStatusByGid = new Map<string, number>();
    for (const item of res.data.responses ?? []) {
      const rn = item.person?.resourceName || item.requestedResourceName || '';
      const num = rn.startsWith('people/') ? rn.slice('people/'.length) : '';
      if (!/^\d{10,}$/.test(num)) continue;
      const gUid = `users/${num}`;
      if (typeof item.httpStatusCode === 'number') {
        itemStatusByGid.set(gUid, item.httpStatusCode);
      }
      if (item.httpStatusCode !== 200 || !item.person) continue;
      const emails = (item.person.emailAddresses ?? [])
        .map((e) => e.value?.trim().toLowerCase())
        .filter((v): v is string => Boolean(v && v.includes('@')));
      if (emails.length > 0) {
        foundByGid.set(gUid, Array.from(new Set(emails)));
      }
    }

    const hitExp = now + 15 * 60_000;
    const emptyExp = now + 60_000; // Cap empty cache TTL to 60s
    for (const { gUid } of numericIds) {
      const emails = foundByGid.get(gUid) ?? [];
      if (emails.length > 0) {
        this.meetEmailCache.set(gUid, { emails, exp: hitExp });
        out.set(gUid, emails);
      } else {
        const status = itemStatusByGid.get(gUid);
        if (status === undefined || (status !== 429 && status < 500)) {
          this.meetEmailCache.set(gUid, { emails: [], exp: emptyExp });
        }
      }
    }
    return out;
  }

  private async assertCanManageClass(actorId: string | null, classId: string) {
    if (!actorId) return; // Internal automated scheduler
    const actor = await this.db.user.findUnique({
      where: { id: actorId },
      select: { roles: true },
    });
    if (actor?.roles.includes('ADMIN')) return;
    const assigned = await this.db.onlineClassTeacher.findUnique({
      where: { classId_userId: { classId, userId: actorId } },
      select: { id: true },
    });
    if (!assigned) {
      throw new ForbiddenException('Bạn không được phân công giảng dạy lớp học này.');
    }
  }

  async getStatus() {
    const cfg = getGoogleConfig();
    const row = await this.db.googleIntegration.findUnique({ where: { id: 'default' } });
    return {
      configured: cfg.configured,
      connected: Boolean(row?.refreshToken),
      email: row?.email ?? null,
      redirectUri: cfg.redirectUri,
      updatedAt: row?.updatedAt.toISOString() ?? null,
    };
  }

  private appendQueryParam(baseOrigin: string, path: string, key: string, value: string): string {
    const cleanPath = sanitizeNextPath(path);
    const sep = cleanPath.includes('?') ? '&' : '?';
    return `${baseOrigin}${cleanPath}${sep}${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
  }

  resolveCallbackErrorRedirect(state: string | undefined, reason: 'cancelled' | 'error'): string {
    const cfg = getGoogleConfig();
    if (state && cfg.stateSecret) {
      try {
        const verified = verifyState(state, cfg.stateSecret);
        if (verified.purpose === 'USER_LINK') {
          return this.appendQueryParam(cfg.webOrigin, verified.nextPath, 'google_link', reason);
        }
        if (verified.purpose === 'AUTH_CHALLENGE_VERIFY') {
          const qs = new URLSearchParams({ google_verify: reason });
          if (verified.challengeId) qs.set('challenge', verified.challengeId);
          return `${cfg.webOrigin}/login?${qs.toString()}`;
        }
      } catch {
        // Fall through to admin fallback if state cannot be verified
      }
    }
    return `${cfg.webOrigin}/admin?google=${reason}`;
  }

  private async allocatePendingNonce(
    actorId: string,
    purpose: OAuthPurpose,
    nextPath: string,
    res: Response,
    extra: {
      challengeId?: string;
      oidcNonce?: string;
      challengeCookieHash?: string;
    } = {},
  ): Promise<string> {
    const now = Date.now();
    for (const [k, v] of this.pendingStates) {
      if (v.exp < now) this.pendingStates.delete(k);
    }
    if (this.pendingStates.size >= MAX_PENDING_STATES) {
      const oldest = this.pendingStates.keys().next().value;
      if (oldest) this.pendingStates.delete(oldest);
    }
    const nonce = randomBytes(24).toString('base64url');
    const record = {
      actorId,
      purpose,
      nextPath,
      exp: now + OAUTH_STATE_TTL_MS,
      ...extra,
    };
    this.pendingStates.set(nonce, record);
    if (this.oauthRedis) {
      try {
        if (this.oauthRedis.status === 'wait') {
          await this.oauthRedis.connect();
        }
        await this.oauthRedis.set(
          `google:oauth_nonce:${nonce}`,
          JSON.stringify(record),
          'PX',
          OAUTH_STATE_TTL_MS,
        );
      } catch {
        // Fallback to local pendingStates map if Redis is temporarily unavailable
      }
    }
    res.cookie(OAUTH_STATE_COOKIE, nonce, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/api/v1/admin/google/callback',
      maxAge: OAUTH_STATE_TTL_MS,
    });
    return nonce;
  }

  private async consumePendingNonce(nonce: string) {
    const local = this.pendingStates.get(nonce);
    this.pendingStates.delete(nonce);
    if (this.oauthRedis) {
      try {
        if (this.oauthRedis.status === 'wait') {
          await this.oauthRedis.connect();
        }
        const raw = await this.oauthRedis.getdel(`google:oauth_nonce:${nonce}`);
        if (raw) {
          return JSON.parse(raw) as {
            actorId: string;
            purpose: OAuthPurpose;
            nextPath: string;
            exp: number;
            challengeId?: string;
            oidcNonce?: string;
            challengeCookieHash?: string;
          };
        }
      } catch {
        // Fall through to local map if Redis is unavailable
      }
    }
    return local;
  }

  async buildAuthUrl(actorId: string, res: Response) {
    const cfg = getGoogleConfig();
    if (!cfg.configured) {
      throw new BadRequestException(
        'Máy chủ chưa cấu hình GOOGLE_CLIENT_ID và GOOGLE_CLIENT_SECRET.',
      );
    }
    const endpoints = resolveGoogleOidcEndpoints();
    const nonce = await this.allocatePendingNonce(actorId, 'ADMIN_INTEGRATION', '/admin', res);
    const state = signState(actorId, nonce, 'ADMIN_INTEGRATION', cfg.stateSecret, '/admin');
    const params = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: cfg.redirectUri,
      response_type: 'code',
      scope: GOOGLE_SCOPES,
      access_type: 'offline',
      prompt: 'consent',
      state,
    });
    return { url: `${endpoints.authUrl}?${params.toString()}` };
  }

  /**
   * Builds a Google OAuth URL for individual student/user account linking (uses only basic
   * non-sensitive `openid email profile` scopes and reuses the already-whitelisted callback URI).
   * Rejects if the user already has a linked Google account (must be unlinked by admin first).
   */
  async buildUserLinkAuthUrl(actorId: string, nextPath: string | undefined, res: Response) {
    const cfg = getGoogleConfig();
    if (!cfg.configured) {
      throw new BadRequestException(
        'Máy chủ chưa cấu hình kết nối Google OAuth. Vui lòng báo quản trị viên.',
      );
    }
    const actor = await this.db.user.findUnique({
      where: { id: actorId },
      select: { active: true, googleAccountId: true },
    });
    if (!actor || !actor.active) {
      throw new UnauthorizedException('Tài khoản không hợp lệ hoặc đã bị khóa.');
    }
    if (actor.googleAccountId) {
      throw new ConflictException(
        'Tài khoản đã được liên kết Google trước đó. Vui lòng liên hệ quản trị viên nếu cần thay đổi.',
      );
    }
    const endpoints = resolveGoogleOidcEndpoints();
    const safeNext = sanitizeNextPath(nextPath);
    const oidcNonce = randomBytes(24).toString('base64url');
    const nonce = await this.allocatePendingNonce(actorId, 'USER_LINK', safeNext, res, {
      oidcNonce,
    });
    const state = signState(actorId, nonce, 'USER_LINK', cfg.stateSecret, safeNext);
    const params = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: cfg.redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      prompt: 'select_account',
      nonce: oidcNonce,
      state,
    });
    return { url: `${endpoints.authUrl}?${params.toString()}` };
  }

  /**
   * Builds an OIDC identity re-verification URL for an unauthenticated login `AuthChallenge`
   * (strictly separated from first-time `USER_LINK`). Requires an already-linked `googleAccountId`
   * and binds the OAuth round-trip to both an HTTP-only CSRF nonce cookie and `challengeCookieHash`.
   */
  async buildChallengeVerifyUrl(params: {
    userId: string;
    challengeId: string;
    challengeCookieHash: string;
    nextPath?: string;
    res: Response;
  }): Promise<{ url: string; oidcNonce: string }> {
    const cfg = getGoogleConfig();
    if (!cfg.configured) {
      throw new BadRequestException({
        code: 'GOOGLE_NOT_CONFIGURED',
        message: 'Máy chủ chưa cấu hình Google OAuth để xác minh danh tính thiết bị mới.',
      });
    }
    const actor = await this.db.user.findUnique({
      where: { id: params.userId },
      select: { active: true, googleAccountId: true },
    });
    if (!actor || !actor.active) {
      throw new UnauthorizedException('Tài khoản không hợp lệ hoặc đã bị khóa.');
    }
    if (!actor.googleAccountId) {
      throw new BadRequestException({
        code: 'GOOGLE_NOT_LINKED',
        message: 'Tài khoản chưa liên kết Google nên không thể tự xác minh thiết bị mới.',
      });
    }

    const endpoints = resolveGoogleOidcEndpoints();
    const safeNext = sanitizeNextPath(params.nextPath);
    const oidcNonce = randomBytes(24).toString('base64url');
    const nonce = await this.allocatePendingNonce(
      params.userId,
      'AUTH_CHALLENGE_VERIFY',
      safeNext,
      params.res,
      {
        challengeId: params.challengeId,
        oidcNonce,
        challengeCookieHash: params.challengeCookieHash,
      },
    );
    const state = signState(
      params.userId,
      nonce,
      'AUTH_CHALLENGE_VERIFY',
      cfg.stateSecret,
      safeNext,
      params.challengeId,
    );
    const qs = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: cfg.redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      prompt: 'select_account',
      nonce: oidcNonce,
      state,
    });
    return { url: `${endpoints.authUrl}?${qs.toString()}`, oidcNonce };
  }

  async handleCallback(
    code: string,
    state: string,
    req: Request,
    res: Response,
  ): Promise<{ redirectTo: string }> {
    const cfg = getGoogleConfig();
    const endpoints = resolveGoogleOidcEndpoints();
    res.clearCookie(OAUTH_STATE_COOKIE, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/api/v1/admin/google/callback',
    });
    if (!cfg.configured) {
      return { redirectTo: `${cfg.webOrigin}/admin?google=not_configured` };
    }

    const { actorId, nonce, purpose, nextPath, challengeId } = verifyState(state, cfg.stateSecret);
    const cookieNonce =
      typeof req.cookies?.[OAUTH_STATE_COOKIE] === 'string' ? req.cookies[OAUTH_STATE_COOKIE] : '';
    // Atomically consume single-use nonce across Redis cluster + local fallback before any external calls
    const stored = await this.consumePendingNonce(nonce);
    if (
      !stored ||
      stored.actorId !== actorId ||
      stored.purpose !== purpose ||
      stored.exp < Date.now() ||
      !cookieNonce ||
      cookieNonce.length !== nonce.length ||
      !timingSafeEqual(Buffer.from(cookieNonce), Buffer.from(nonce))
    ) {
      if (purpose === 'USER_LINK') {
        return {
          redirectTo: this.appendQueryParam(cfg.webOrigin, nextPath, 'google_link', 'error'),
        };
      }
      if (purpose === 'AUTH_CHALLENGE_VERIFY') {
        const qs = new URLSearchParams({ google_verify: 'error' });
        if (challengeId) qs.set('challenge', challengeId);
        return { redirectTo: `${cfg.webOrigin}/login?${qs.toString()}` };
      }
      throw new UnauthorizedException('Phiên xác thực Google không hợp lệ hoặc đã được sử dụng.');
    }

    // AUTH_CHALLENGE_VERIFY flow: runs BEFORE an exam_session exists, bound via HTTP-only
    // exam_auth_challenge cookie + OIDC ID token cryptographic JWKS verification + strict sub match.
    // NEVER overwrites user.googleAccountId or user.googleEmail!
    if (purpose === 'AUTH_CHALLENGE_VERIFY') {
      const boundChallengeId = stored.challengeId || challengeId || '';
      const buildChallengeRedirect = (status: 'ok' | 'mismatch' | 'error') => {
        const qs = new URLSearchParams({ google_verify: status });
        if (boundChallengeId) qs.set('challenge', boundChallengeId);
        return `${cfg.webOrigin}/login?${qs.toString()}`;
      };

      const rawChallengeCookie = readChallengeTokenCookie(req);
      if (
        !boundChallengeId ||
        !stored.oidcNonce ||
        !stored.challengeCookieHash ||
        !verifyChallengeCookieToken(rawChallengeCookie, stored.challengeCookieHash)
      ) {
        return { redirectTo: buildChallengeRedirect('error') };
      }

      const actor = await this.db.user.findUnique({
        where: { id: actorId },
        select: { id: true, active: true, googleAccountId: true, googleEmail: true },
      });
      if (!actor?.active || !actor.googleAccountId) {
        await this.challengeVerifyHook?.({
          challengeId: boundChallengeId,
          userId: actorId,
          matched: false,
          reason: 'not_linked',
        });
        return { redirectTo: buildChallengeRedirect('error') };
      }

      const tokenRes = await googleFetchJson<{
        access_token?: string;
        id_token?: string;
        error?: string;
      }>(endpoints.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          redirect_uri: cfg.redirectUri,
          grant_type: 'authorization_code',
        }),
      });
      if (!tokenRes.ok || !tokenRes.data.id_token) {
        await this.challengeVerifyHook?.({
          challengeId: boundChallengeId,
          userId: actorId,
          matched: false,
          reason: 'error',
        });
        return { redirectTo: buildChallengeRedirect('error') };
      }

      let identity: Awaited<ReturnType<GoogleJwksCache['verifyIdToken']>>;
      try {
        identity = await this.jwksCache.verifyIdToken(tokenRes.data.id_token, {
          expectedAudience: cfg.clientId,
          expectedNonce: stored.oidcNonce,
          requireVerifiedEmail: true,
        });
      } catch (err) {
        this.logger.warn(
          `Google OIDC ID token verification failed for challenge ${boundChallengeId}: ${redactLogText(err instanceof Error ? err.message : String(err))}`,
        );
        await this.db.auditLog
          .create({
            data: {
              userId: actorId,
              event: 'GOOGLE_REVERIFY_TOKEN_INVALID',
              resourceId: boundChallengeId,
              metadata: { challengeId: boundChallengeId },
            },
          })
          .catch(() => {});
        await this.securityStore
          ?.recordAuthChallengeFailure(boundChallengeId, actorId)
          .catch(() => {});
        void this.securityMonitoring
          ?.recordAndEvaluateSignal({
            userId: actorId,
            signalType: 'VERIFY_FAILURE_BURST',
            ip: (req.ip || req.socket?.remoteAddress || '').trim() || null,
            metadata: { source: 'GOOGLE_OIDC_TOKEN_INVALID', challengeId: boundChallengeId },
          })
          .catch(() => {});
        await this.challengeVerifyHook?.({
          challengeId: boundChallengeId,
          userId: actorId,
          matched: false,
          reason: 'error',
        });
        return { redirectTo: buildChallengeRedirect('error') };
      }

      if (!matchesExpectedGoogleSub(identity.sub, actor.googleAccountId)) {
        // CRITICAL SECURITY INVARIANT: NEVER overwrite linked googleAccountId/googleEmail on mismatch!
        await this.db.auditLog
          .create({
            data: {
              userId: actorId,
              event: 'GOOGLE_REVERIFY_MISMATCH',
              resourceId: boundChallengeId,
              metadata: { challengeId: boundChallengeId },
            },
          })
          .catch(() => {});
        await this.securityStore
          ?.recordAuthChallengeFailure(boundChallengeId, actorId)
          .catch(() => {});
        await this.securityStore
          ?.updateAuthChallengeProgress({
            challengeId: boundChallengeId,
            userId: actorId,
            metadataMerge: {
              googleVerifyStatus: 'mismatch',
              lastErrorCode: 'GOOGLE_ACCOUNT_MISMATCH',
            },
          })
          .catch(() => {});
        void this.securityMonitoring
          ?.recordAndEvaluateSignal({
            userId: actorId,
            signalType: 'VERIFY_FAILURE_BURST',
            ip: (req.ip || req.socket?.remoteAddress || '').trim() || null,
            metadata: { source: 'GOOGLE_ACCOUNT_MISMATCH', challengeId: boundChallengeId },
          })
          .catch(() => {});
        await this.challengeVerifyHook?.({
          challengeId: boundChallengeId,
          userId: actorId,
          matched: false,
          reason: 'mismatch',
        });
        return { redirectTo: buildChallengeRedirect('mismatch') };
      }

      const verifiedAt = new Date();
      await this.db.auditLog
        .create({
          data: {
            userId: actorId,
            event: 'GOOGLE_REVERIFY_SUCCESS',
            resourceId: boundChallengeId,
            metadata: { challengeId: boundChallengeId, googleEmail: identity.email },
          },
        })
        .catch(() => {});
      await this.securityStore
        ?.updateAuthChallengeProgress({
          challengeId: boundChallengeId,
          userId: actorId,
          googleVerifiedAt: verifiedAt,
          metadataMerge: {
            googleVerifyStatus: 'ok',
            verifiedGoogleEmail: identity.email,
            lastErrorCode: null,
          },
        })
        .catch(() => {});
      await this.challengeVerifyHook?.({
        challengeId: boundChallengeId,
        userId: actorId,
        matched: true,
        verifiedSub: identity.sub,
        verifiedEmail: identity.email,
      });
      return { redirectTo: buildChallengeRedirect('ok') };
    }

    // Verify browser's active exam_session cookie matches actorId (prevents cross-session OAuth fixation)
    const sessionRaw =
      typeof req.cookies?.exam_session === 'string' ? req.cookies.exam_session : '';
    if (!sessionRaw) {
      if (purpose === 'USER_LINK') {
        return { redirectTo: `${cfg.webOrigin}/login` };
      }
      throw new UnauthorizedException('Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.');
    }
    const activeSession = await this.db.session.findUnique({
      where: { tokenHash: digest(sessionRaw) },
      select: { id: true, userId: true, expiresAt: true, revokedAt: true, isSharedDevice: true },
    });
    if (
      !activeSession ||
      activeSession.revokedAt != null ||
      activeSession.expiresAt.getTime() <= Date.now() ||
      activeSession.userId !== actorId
    ) {
      if (purpose === 'USER_LINK') {
        return {
          redirectTo: this.appendQueryParam(cfg.webOrigin, nextPath, 'google_link', 'error'),
        };
      }
      throw new UnauthorizedException('Phiên đăng nhập không khớp với yêu cầu kết nối Google.');
    }

    if (purpose === 'USER_LINK') {
      const actor = await this.db.user.findUnique({
        where: { id: actorId },
        select: {
          id: true,
          active: true,
          email: true,
          mustChangePassword: true,
          googleAccountId: true,
        },
      });
      if (!actor?.active) {
        return { redirectTo: `${cfg.webOrigin}/login` };
      }
      if (actor.mustChangePassword) {
        return { redirectTo: `${cfg.webOrigin}/contests` };
      }
      if (actor.googleAccountId) {
        throw new ConflictException(
          'Tài khoản đã được liên kết Google trước đó. Vui lòng liên hệ quản trị viên nếu cần thay đổi.',
        );
      }

      const tokenRes = await googleFetchJson<{
        access_token?: string;
        id_token?: string;
        error?: string;
      }>(endpoints.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          redirect_uri: cfg.redirectUri,
          grant_type: 'authorization_code',
        }),
      });
      if (!tokenRes.ok || (!tokenRes.data.access_token && !tokenRes.data.id_token)) {
        return {
          redirectTo: this.appendQueryParam(cfg.webOrigin, nextPath, 'google_link', 'error'),
        };
      }

      let googleId: string | undefined;
      let email: string | undefined;
      if (tokenRes.data.id_token && stored.oidcNonce) {
        try {
          const verified = await this.jwksCache.verifyIdToken(tokenRes.data.id_token, {
            expectedAudience: cfg.clientId,
            expectedNonce: stored.oidcNonce,
            requireVerifiedEmail: true,
          });
          googleId = verified.sub;
          email = verified.email;
        } catch {
          return {
            redirectTo: this.appendQueryParam(cfg.webOrigin, nextPath, 'google_link', 'error'),
          };
        }
      } else if (tokenRes.data.access_token) {
        const userInfoRes = await googleFetchJson<{
          id?: string;
          email?: string;
          verified_email?: boolean;
        }>(endpoints.userinfoUrl, {
          headers: { Authorization: `Bearer ${tokenRes.data.access_token}` },
        });
        googleId = userInfoRes.ok ? userInfoRes.data.id?.trim() : undefined;
        email = userInfoRes.ok ? userInfoRes.data.email?.trim().toLowerCase() : undefined;
        if (!googleId || !email || userInfoRes.data.verified_email !== true) {
          return {
            redirectTo: this.appendQueryParam(cfg.webOrigin, nextPath, 'google_link', 'error'),
          };
        }
      }
      if (!googleId || !email) {
        return {
          redirectTo: this.appendQueryParam(cfg.webOrigin, nextPath, 'google_link', 'error'),
        };
      }

      const meetUserId = `users/${googleId}`;
      const conflict = await this.db.user.findFirst({
        where: {
          OR: [{ googleAccountId: googleId }, { googleMeetUserId: meetUserId }],
          NOT: { id: actorId },
        },
        select: { id: true },
      });
      if (conflict) {
        return {
          redirectTo: this.appendQueryParam(cfg.webOrigin, nextPath, 'google_link', 'already_used'),
        };
      }

      const now = new Date();
      try {
        await this.db.$transaction(async (tx) => {
          const updated = await tx.user.updateMany({
            where: { id: actorId, googleAccountId: null },
            data: {
              googleAccountId: googleId,
              googleEmail: email,
              googleLinkedAt: now,
              googleMeetUserId: meetUserId,
              ...(actor.email?.trim() ? {} : { email }),
            },
          });
          if (updated.count === 0) {
            throw new ConflictException('Tài khoản đã được liên kết Google trước đó.');
          }
          await tx.auditLog.create({
            data: {
              userId: actorId,
              event: 'USER_GOOGLE_LINKED',
              resourceId: actorId,
              metadata: { googleEmail: email },
            },
          });
          const pendingReqs = await tx.classEnrollmentRequest.findMany({
            where: { userId: actorId, status: 'PENDING' },
            include: {
              user: { select: { fullName: true, className: true, username: true } },
              onlineClass: {
                select: {
                  title: true,
                  teachers: {
                    where: { user: { active: true } },
                    select: { userId: true },
                  },
                },
              },
            },
          });
          if (pendingReqs.length > 0) {
            const admins = await tx.user.findMany({
              where: { active: true, roles: { has: 'ADMIN' } },
              select: { id: true },
            });
            const teacherIds = pendingReqs.flatMap((r) =>
              r.onlineClass.teachers.map((t) => t.userId),
            );
            const recipientIds = Array.from(new Set([...admins.map((a) => a.id), ...teacherIds]));
            if (recipientIds.length > 0) {
              const first = pendingReqs[0]!;
              await tx.notification.createMany({
                data: recipientIds.map((uid) => ({
                  userId: uid,
                  type: 'SYSTEM',
                  title:
                    `Sẵn sàng duyệt vào lớp: ${first.user.fullName} (${first.user.className ?? ''})`.slice(
                      0,
                      200,
                    ),
                  body: `Đã đổi mật khẩu & liên kết Google (${email}). Yêu cầu vào ${first.onlineClass.title}.`.slice(
                    0,
                    500,
                  ),
                  href: '/admin?tab=users',
                })),
              });
            }
          }
        });
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          return {
            redirectTo: this.appendQueryParam(
              cfg.webOrigin,
              nextPath,
              'google_link',
              'already_used',
            ),
          };
        }
        throw err;
      }

      // When anti-share device policy is enabled, auto-register the onboarding browser as the
      // student's 1st trusted device on first-time Google linking (unless in sharedDevice mode).
      if (
        this.securityStore &&
        this.policy?.isAntiShareDevicePolicyEnabled() &&
        !activeSession.isSharedDevice
      ) {
        try {
          const existingDevices = await this.securityStore.listUserDevices(actorId);
          if (existingDevices.filter((d) => !d.isSharedDevice).length === 0) {
            const rawDeviceToken = readDeviceTokenCookie(req) ?? generateDeviceToken();
            const tokenHash = hashDeviceTokenForUser(actorId, rawDeviceToken);
            const uaInfo = parseBrowserAndOsFromUserAgent(req.header?.('user-agent'));
            const ipPrefix = this.policy.redactIpPrefix(req.ip || req.socket?.remoteAddress);
            const reg = await this.securityStore.registerTrustedDevice({
              userId: actorId,
              tokenHash,
              label: uaInfo.label,
              browserName: uaInfo.browserName,
              osName: uaInfo.osName,
              isSharedDevice: false,
              verifiedVia: 'GOOGLE',
              lastIpPrefix: ipPrefix,
              maxPrimaryDevices: this.policy.getMaxTrustedDevices(),
            });
            if (reg.ok) {
              await this.db.session
                .updateMany({
                  where: { id: activeSession.id, userId: actorId, revokedAt: null },
                  data: { deviceId: reg.device.id },
                })
                .catch(() => {});
              setDeviceCookie(res, rawDeviceToken);
            }
          }
        } catch (err) {
          this.logger.warn(
            `Best-effort initial trusted device binding after USER_LINK skipped for user ${actorId}: ${redactLogText(err instanceof Error ? err.message : String(err))}`,
          );
        }
      }

      // Best-effort: if the user is already an assigned teacher or approved member of any class
      // (e.g. teacher re-linking Google or re-linked student), grant Drive lecture videos & upcoming Meet invites immediately.
      void (async () => {
        try {
          const [teacherClasses, memberClasses] = await Promise.all([
            this.db.onlineClassTeacher.findMany({
              where: { userId: actorId },
              select: { classId: true },
            }),
            this.db.onlineClassMember.findMany({
              where: { userId: actorId },
              select: { classId: true },
            }),
          ]);
          const classIds = Array.from(
            new Set([
              ...teacherClasses.map((c) => c.classId),
              ...memberClasses.map((c) => c.classId),
            ]),
          );
          for (const cid of classIds) {
            await this.grantClassGoogleAccessForUsers(null, cid, [actorId]);
          }
        } catch (err) {
          this.logger.warn(
            `Post-USER_LINK class Drive/Meet sync skipped for user ${actorId}: ${redactLogText(err instanceof Error ? err.message : String(err))}`,
          );
        }
      })();

      return {
        redirectTo: this.appendQueryParam(cfg.webOrigin, nextPath, 'google_link', 'linked'),
      };
    }

    // ADMIN_INTEGRATION flow: re-verify actor is still an active ADMIN
    const actor = await this.db.user.findUnique({
      where: { id: actorId },
      select: { active: true, roles: true },
    });
    if (!actor?.active || !actor.roles.includes('ADMIN')) {
      throw new ForbiddenException('Tài khoản không còn quyền quản trị viên.');
    }

    const tokenRes = await googleFetchJson<{
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error?: string;
    }>(endpoints.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        redirect_uri: cfg.redirectUri,
        grant_type: 'authorization_code',
      }),
    });
    if (!tokenRes.ok || !tokenRes.data.access_token) {
      return { redirectTo: `${cfg.webOrigin}/admin?google=error` };
    }

    const userInfoRes = await googleFetchJson<{ email?: string; verified_email?: boolean }>(
      endpoints.userinfoUrl,
      { headers: { Authorization: `Bearer ${tokenRes.data.access_token}` } },
    );
    const email = userInfoRes.ok ? userInfoRes.data.email?.trim().toLowerCase() : undefined;
    if (!email || userInfoRes.data.verified_email !== true) {
      return { redirectTo: `${cfg.webOrigin}/admin?google=error` };
    }

    const existing = await this.db.googleIntegration.findUnique({ where: { id: 'default' } });
    // Never pair an old Google account's refreshToken with a different email!
    const refreshToken =
      tokenRes.data.refresh_token ||
      (existing?.email.toLowerCase() === email ? existing.refreshToken : undefined);
    if (!refreshToken) {
      return { redirectTo: `${cfg.webOrigin}/admin?google=no_refresh_token` };
    }

    const encryptedRefresh = encryptSecretToken(refreshToken);
    const encryptedAccess = encryptSecretToken(tokenRes.data.access_token!);
    const tokenExpiresAt = new Date(Date.now() + (tokenRes.data.expires_in ?? 3500) * 1000);
    await this.db.$transaction(async (tx) => {
      await tx.googleIntegration.upsert({
        where: { id: 'default' },
        create: {
          id: 'default',
          email,
          refreshToken: encryptedRefresh,
          accessToken: encryptedAccess,
          tokenExpiresAt,
          connectedById: actorId,
        },
        update: {
          email,
          refreshToken: encryptedRefresh,
          accessToken: encryptedAccess,
          tokenExpiresAt,
          connectedById: actorId,
        },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_GOOGLE_CONNECTED',
          resourceId: 'default',
          metadata: { email },
        },
      });
    });

    return { redirectTo: `${cfg.webOrigin}/admin?google=connected` };
  }

  async disconnect(actorId: string) {
    const existing = await this.db.googleIntegration.findUnique({ where: { id: 'default' } });
    if (existing?.refreshToken) {
      // Best-effort decrypt & revoke at Google before deleting locally (never block disconnect if key rotated)
      try {
        const plainRefresh = decryptSecretToken(existing.refreshToken);
        await googleFetchJson(
          'https://oauth2.googleapis.com/revoke',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token: plainRefresh }),
          },
          8_000,
        ).catch(() => {});
      } catch (err) {
        this.logger.warn(
          `Could not decrypt Google refresh token during disconnect (deleting local integration anyway): ${redactLogText(err instanceof Error ? err.message : String(err))}`,
        );
      }
    }
    await this.db.$transaction(async (tx) => {
      await tx.googleIntegration.deleteMany({ where: { id: 'default' } });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_GOOGLE_DISCONNECTED',
          resourceId: 'default',
        },
      });
    });
    return { disconnected: true };
  }

  private async getValidAccessToken(): Promise<string> {
    const cfg = getGoogleConfig();
    if (!cfg.configured) {
      throw new BadRequestException(
        'Máy chủ chưa cấu hình GOOGLE_CLIENT_ID và GOOGLE_CLIENT_SECRET.',
      );
    }
    const row = await this.db.googleIntegration.findUnique({ where: { id: 'default' } });
    if (!row?.refreshToken) {
      throw new BadRequestException(
        'Chưa kết nối tài khoản Google. Vui lòng bấm "Kết nối tài khoản Google" trước.',
      );
    }
    if (
      row.accessToken &&
      row.tokenExpiresAt &&
      row.tokenExpiresAt.getTime() > Date.now() + 60_000
    ) {
      try {
        return decryptSecretToken(row.accessToken);
      } catch {
        throw new BadRequestException(
          'Không thể giải mã token Google đã lưu. Vui lòng ngắt kết nối và kết nối lại tài khoản Google.',
        );
      }
    }

    if (this.refreshInFlight) return this.refreshInFlight;

    let plainRefresh: string;
    try {
      plainRefresh = decryptSecretToken(row.refreshToken);
    } catch {
      throw new BadRequestException(
        'Không thể giải mã token Google đã lưu. Vui lòng ngắt kết nối và kết nối lại tài khoản Google.',
      );
    }
    const rowEmail = row.email;
    const tokenUrl = resolveGoogleOidcEndpoints().tokenUrl;
    this.refreshInFlight = (async () => {
      const res = await googleFetchJson<{
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
      }>(tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          refresh_token: plainRefresh,
          grant_type: 'refresh_token',
        }),
      });
      if (!res.ok || !res.data.access_token) {
        throw new BadRequestException(
          'Token Google đã hết hạn hoặc bị thu hồi. Vui lòng kết nối lại tài khoản Google.',
        );
      }
      await this.db.googleIntegration.updateMany({
        where: { id: 'default', email: rowEmail },
        data: {
          accessToken: encryptSecretToken(res.data.access_token),
          ...(res.data.refresh_token
            ? { refreshToken: encryptSecretToken(res.data.refresh_token) }
            : {}),
          tokenExpiresAt: new Date(Date.now() + (res.data.expires_in ?? 3500) * 1000),
        },
      });
      return res.data.access_token;
    })().finally(() => {
      this.refreshInFlight = null;
    });

    return this.refreshInFlight;
  }

  async getGoogleEmailAudit(query: GoogleEmailAuditQuery = {}): Promise<GoogleEmailAuditResponse> {
    const strictVerifiedEmailOnly = this.isStrictVerifiedEmailOnly();
    const users = await this.db.user.findMany({
      where: {
        active: true,
        roles: { has: 'STUDENT' },
      },
      orderBy: [{ className: 'asc' }, { fullName: 'asc' }],
      select: {
        id: true,
        username: true,
        fullName: true,
        className: true,
        roles: true,
        email: true,
        googleEmail: true,
        googleAccountId: true,
        googleLinkedAt: true,
      },
    });
    return buildGoogleEmailAuditResponse(users, {
      strictVerifiedEmailOnly,
      query,
    });
  }

  /**
   * Returns ONLY Google emails belonging to active users EXPLICITLY added to `classId`
   * (`OnlineClassMember` students + `OnlineClassTeacher` teachers).
   *
   * SECURITY INVARIANT:
   * Students NOT explicitly added to `OnlineClassMember` MUST NEVER receive Google Drive
   * lecture video or Google Meet permissions, regardless of class `accessMode`.
   */
  private async getClassMemberEmails(classId: string) {
    const strictVerifiedOnly = this.isStrictVerifiedEmailOnly();
    const userSelect = {
      id: true,
      email: true,
      googleEmail: true,
      googleAccountId: true,
      roles: true,
      active: true,
    } as const;
    const [members, teachers] = await Promise.all([
      this.db.onlineClassMember.findMany({
        where: { classId },
        include: { user: { select: userSelect } },
      }),
      this.db.onlineClassTeacher.findMany({
        where: { classId },
        include: { user: { select: userSelect } },
      }),
    ]);

    const userMap = new Map<
      string,
      {
        email: string | null;
        googleEmail: string | null;
        googleAccountId: string | null;
        roles: string[];
        active: boolean;
      }
    >();
    for (const m of members) {
      userMap.set(m.user.id, {
        email: m.user.email,
        googleEmail: m.user.googleEmail,
        googleAccountId: m.user.googleAccountId,
        roles: Array.isArray(m.user.roles) ? m.user.roles : ['STUDENT'],
        active: m.user.active,
      });
    }
    for (const t of teachers) {
      userMap.set(t.user.id, {
        email: t.user.email,
        googleEmail: t.user.googleEmail,
        googleAccountId: t.user.googleAccountId,
        roles: Array.isArray(t.user.roles) ? t.user.roles : ['TEACHER'],
        active: t.user.active,
      });
    }

    const activeUsers = Array.from(userMap.values()).filter((u) => u.active);
    const resolvedLists = activeUsers.map((u) => {
      const isStaff = u.roles.includes('ADMIN') || u.roles.includes('TEACHER');
      // In strict mode, students with explicit null/empty googleAccountId MUST NOT receive Meet/Drive access.
      const unlinkedInDb = u.googleAccountId === null || u.googleAccountId === '';
      const effectiveGoogleEmail =
        strictVerifiedOnly && !isStaff && unlinkedInDb ? null : u.googleEmail;
      return selectEffectiveGoogleEmails(
        { email: u.email, googleEmail: effectiveGoogleEmail, roles: u.roles },
        strictVerifiedOnly,
      );
    });
    const emails = Array.from(new Set(resolvedLists.flat()));
    const missingEmailCount = resolvedLists.filter((list) => list.length === 0).length;
    return { emails, missingEmailCount, totalMembers: activeUsers.length };
  }

  private async reconcileDriveFileStrict(params: {
    accessToken: string;
    ownerEmail: string;
    fileId: string;
    desiredEmails: string[];
    emailsToEnsureGrant?: string[];
  }): Promise<{
    ok: boolean;
    revokedCount: number;
    revokeFailedCount: number;
    publicShareBlocked: boolean;
    failedGrantCount: number;
  }> {
    const { accessToken, ownerEmail, fileId, desiredEmails } = params;
    const retryDelayMs = process.env.NODE_ENV === 'test' ? 1 : 800;

    // 1. Lock file against downloading/copying and editor re-sharing (Mục 044 + 045)
    const lockRes = await googleFetchJson<{ error?: { message?: string } }>(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          copyRequiresWriterPermission: true,
          writersCanShare: false,
        }),
      },
    );
    if (!lockRes.ok) {
      this.logger.warn(
        `Download lock failed for Drive file ${fileId}: ${redactLogText(lockRes.data.error?.message ?? String(lockRes.status))}`,
      );
    }

    // 2. Paginate ALL existing permissions (Mục 043) — fail closed if listing fails
    type DrivePerm = {
      id?: string;
      emailAddress?: string;
      role?: string;
      type?: string;
      permissionDetails?: Array<{ inherited?: boolean; inheritedFrom?: string }>;
    };
    const existingPerms: DrivePerm[] = [];
    let permPageToken = '';
    for (let page = 0; page < 20; page++) {
      const pqs = new URLSearchParams({
        fields:
          'nextPageToken,permissions(id,emailAddress,role,type,permissionDetails(inherited,inheritedFrom))',
        pageSize: '100',
        supportsAllDrives: 'true',
      });
      if (permPageToken) pqs.set('pageToken', permPageToken);
      const permsRes = await googleFetchJson<{
        permissions?: DrivePerm[];
        nextPageToken?: string;
        error?: { message?: string };
      }>(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions?${pqs.toString()}`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      if (!permsRes.ok) {
        return {
          ok: false,
          revokedCount: 0,
          revokeFailedCount: 0,
          publicShareBlocked: false,
          failedGrantCount: 1,
        };
      }
      if (permsRes.data.permissions?.length) {
        existingPerms.push(...permsRes.data.permissions);
      }
      if (!permsRes.data.nextPageToken) break;
      permPageToken = permsRes.data.nextPageToken;
    }

    const desiredSet = new Set(desiredEmails.map((e) => e.toLowerCase()));
    const existingEmails = new Set<string>();
    const permIdsToRevoke: string[] = [];
    const publicPermIds = new Set<string>();
    let unrevocablePublicCount = 0;

    for (const p of existingPerms) {
      if (p.role === 'owner') continue;
      if (p.type === 'anyone' || p.type === 'domain') {
        if (!p.id) {
          unrevocablePublicCount++;
          continue;
        }
        publicPermIds.add(p.id);
        permIdsToRevoke.push(p.id);
        continue;
      }
      if (!p.id) continue;
      const lowerEmail = p.emailAddress?.trim().toLowerCase() ?? '';
      if (lowerEmail) {
        existingEmails.add(lowerEmail);
        // STRICT CLASS MEMBERSHIP: immediately revoke ANY non-owner email NOT in this class!
        if (lowerEmail !== ownerEmail && !desiredSet.has(lowerEmail)) {
          permIdsToRevoke.push(p.id);
        }
      }
    }

    // 3. Immediately REVOKE all unauthorized / non-class / public / domain permissions
    let revokedCount = 0;
    let revokeFailedCount = unrevocablePublicCount;
    let publicRevokeFailedCount = unrevocablePublicCount;
    await runWithConcurrency(permIdsToRevoke, GOOGLE_CONCURRENCY, async (permId) => {
      let ok = false;
      for (let attempt = 0; attempt < 2; attempt++) {
        const delRes = await googleFetchJson(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions/${encodeURIComponent(permId)}?supportsAllDrives=true`,
          {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${accessToken}` },
          },
        );
        if (delRes.ok || delRes.status === 404) {
          ok = true;
          break;
        }
        if (delRes.status === 429 || delRes.status === 403 || delRes.status >= 500) {
          await sleep(retryDelayMs);
        } else {
          break;
        }
      }
      if (ok) {
        revokedCount++;
      } else {
        revokeFailedCount++;
        if (publicPermIds.has(permId)) publicRevokeFailedCount++;
      }
    });

    const publicShareBlocked = publicRevokeFailedCount > 0;
    let failedGrantCount = 0;

    // 4. Grant Viewer ('reader') ONLY to missing authorized class emails when no public leak exists
    if (!publicShareBlocked) {
      const grantPool = params.emailsToEnsureGrant ?? desiredEmails;
      const missingEmails = Array.from(
        new Set(
          grantPool
            .map((e) => e.toLowerCase())
            .filter((e) => e !== ownerEmail && desiredSet.has(e) && !existingEmails.has(e)),
        ),
      );
      await runWithConcurrency(missingEmails, GOOGLE_CONCURRENCY, async (email) => {
        let ok = false;
        for (let attempt = 0; attempt < 2; attempt++) {
          const permRes = await googleFetchJson<{ error?: { message?: string } }>(
            `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions?sendNotificationEmail=false&supportsAllDrives=true`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ role: 'reader', type: 'user', emailAddress: email }),
            },
          );
          if (permRes.ok) {
            ok = true;
            break;
          }
          if (permRes.status === 429 || permRes.status === 403 || permRes.status >= 500) {
            await sleep(retryDelayMs);
          } else {
            break;
          }
        }
        if (!ok) failedGrantCount++;
      });
    }

    return {
      ok: !publicShareBlocked && failedGrantCount === 0 && revokeFailedCount === 0,
      revokedCount,
      revokeFailedCount,
      publicShareBlocked,
      failedGrantCount,
    };
  }

  /**
   * Immediately reconciles ALL Google Drive lecture videos and active/upcoming Google Meet invites
   * for `classId` against the authoritative list of explicitly added class members & teachers:
   * - Grants Viewer ('reader') ONLY to active members/teachers with verified Google accounts.
   * - IMMEDIATELY REVOKES any email permission on Drive not belonging to this class.
   * - Updates upcoming Google Meet Calendar attendees so removed/unlinked users lose Meet access.
   */
  async reconcileClassGoogleAccessNow(
    actorId: string | null,
    classId: string,
  ): Promise<ClassGoogleAccessGrantResult> {
    const [cls, sessions, memberEmailInfo] = await Promise.all([
      this.db.onlineClass.findUnique({
        where: { id: classId },
        select: { id: true, youtubeUrl: true },
      }),
      this.db.onlineClassSession.findMany({
        where: { classId },
        select: {
          id: true,
          title: true,
          googleDriveFileId: true,
          youtubeUrl: true,
          googleEventId: true,
          endsAt: true,
          actualEndedAt: true,
          endedManually: true,
          googleSyncError: true,
        },
      }),
      this.getClassMemberEmails(classId),
    ]);

    const videoTargets = new Map<string, { fileId: string; sessionId: string | null }>();
    for (const s of sessions) {
      if (
        s.youtubeUrl === null &&
        s.googleSyncError &&
        s.googleSyncError.toLowerCase().includes('chia sẻ công khai')
      ) {
        continue;
      }
      const fromCol = s.googleDriveFileId?.trim() || null;
      const fromUrl = !fromCol ? extractDriveFileId(s.youtubeUrl ?? undefined) : null;
      const fileId = fromCol || fromUrl;
      if (fileId && !videoTargets.has(fileId)) {
        videoTargets.set(fileId, { fileId, sessionId: s.id });
      }
    }
    const classLevelDriveId = extractDriveFileId(cls?.youtubeUrl ?? undefined);
    if (classLevelDriveId && !videoTargets.has(classLevelDriveId)) {
      videoTargets.set(classLevelDriveId, { fileId: classLevelDriveId, sessionId: null });
    }

    const nowMs = Date.now();
    const activeMeetSessions = sessions.filter(
      (s) =>
        Boolean(s.googleEventId?.trim()) &&
        !s.endedManually &&
        !s.actualEndedAt &&
        s.endsAt.getTime() > nowMs,
    );
    const driveTargetsList = Array.from(videoTargets.values());

    const result: ClassGoogleAccessGrantResult = {
      attempted: true,
      googleConnected: false,
      eligibleEmails: memberEmailInfo.emails,
      skippedUnlinkedUserIds: [],
      driveVideosTotal: driveTargetsList.length,
      driveVideosGranted: 0,
      driveVideosFailed: 0,
      drivePermissionsRevoked: 0,
      driveRevokeFailed: 0,
      meetSessionsTotal: activeMeetSessions.length,
      meetSessionsSynced: 0,
      meetSessionsFailed: 0,
      warnings: [],
    };

    const accessToken = await this.ensureIntegrationAccessToken();
    if (!accessToken) {
      if (driveTargetsList.some((v) => v.sessionId)) {
        await this.db.onlineClassSession
          .updateMany({
            where: { classId, googleDriveFileId: { not: null } },
            data: { googleSyncNextAt: new Date(), googleSyncAttempts: 0 },
          })
          .catch(() => {});
      }
      result.warnings.push(
        'Hệ thống chưa kết nối Google Drive/Calendar quản trị; quyền xem video và Google Meet chưa thể đồng bộ tự động.',
      );
      return result;
    }

    result.googleConnected = true;
    const integration = await this.db.googleIntegration.findUnique({ where: { id: 'default' } });
    const ownerEmail = integration?.email?.toLowerCase() ?? '';

    const failedSessionIds: string[] = [];
    await runWithConcurrency(driveTargetsList, GOOGLE_CONCURRENCY, async (target) => {
      const rec = await this.reconcileDriveFileStrict({
        accessToken,
        ownerEmail,
        fileId: target.fileId,
        desiredEmails: memberEmailInfo.emails,
      });
      result.drivePermissionsRevoked = (result.drivePermissionsRevoked ?? 0) + rec.revokedCount;
      result.driveRevokeFailed = (result.driveRevokeFailed ?? 0) + rec.revokeFailedCount;
      if (rec.ok) {
        result.driveVideosGranted++;
      } else {
        result.driveVideosFailed++;
        if (target.sessionId) failedSessionIds.push(target.sessionId);
      }
    });

    if (failedSessionIds.length > 0) {
      await this.db.onlineClassSession
        .updateMany({
          where: { id: { in: failedSessionIds } },
          data: {
            googleSyncNextAt: new Date(Date.now() + 60_000),
            googleSyncAttempts: 0,
          },
        })
        .catch(() => {});
      result.warnings.push(
        `Chưa đồng bộ xong ${result.driveVideosFailed}/${result.driveVideosTotal} video Drive (hệ thống sẽ tự động thử lại).`,
      );
    }

    for (const session of activeMeetSessions) {
      try {
        await this.createOrSyncMeetForSession(actorId, classId, session.id);
        result.meetSessionsSynced++;
      } catch (err) {
        result.meetSessionsFailed++;
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `Immediate Meet attendee sync failed for session ${session.id}: ${redactLogText(msg)}`,
        );
      }
    }
    if (result.meetSessionsFailed > 0) {
      result.warnings.push(
        `Chưa đồng bộ xong ${result.meetSessionsFailed}/${result.meetSessionsTotal} buổi Google Meet sắp tới.`,
      );
    }

    await this.db.auditLog
      .create({
        data: {
          userId: actorId,
          event: 'ADMIN_GOOGLE_CLASS_ACCESS_RECONCILED',
          resourceId: classId,
          metadata: {
            classId,
            allowedEmailsCount: memberEmailInfo.emails.length,
            driveVideosTotal: result.driveVideosTotal,
            driveVideosGranted: result.driveVideosGranted,
            driveVideosFailed: result.driveVideosFailed,
            drivePermissionsRevoked: result.drivePermissionsRevoked ?? 0,
            driveRevokeFailed: result.driveRevokeFailed ?? 0,
            meetSessionsTotal: result.meetSessionsTotal,
            meetSessionsSynced: result.meetSessionsSynced,
            meetSessionsFailed: result.meetSessionsFailed,
          },
        },
      })
      .catch(() => {});

    return result;
  }

  /**
   * Grants Google Drive viewer ('reader') access to ALL lecture videos of `classId`,
   * IMMEDIATELY revokes any non-member email permissions on those Drive videos,
   * and syncs all active/upcoming Google Meet calendar invites for newly approved/added users.
   *
   * SECURITY INVARIANT:
   * Strictly verifies that each target user is active, explicitly added to `classId`
   * (`OnlineClassMember` or `OnlineClassTeacher`), AND has a verified Google OAuth link
   * (`googleAccountId` + valid `googleEmail`). Unlinked or non-member users NEVER receive access.
   */
  async grantClassGoogleAccessForUsers(
    actorId: string | null,
    classId: string,
    userIds: string[],
  ): Promise<ClassGoogleAccessGrantResult> {
    const uniqueUserIds = Array.from(new Set(userIds.filter((id) => Boolean(id?.trim()))));
    const emptyResult: ClassGoogleAccessGrantResult = {
      attempted: false,
      googleConnected: false,
      eligibleEmails: [],
      skippedUnlinkedUserIds: [],
      driveVideosTotal: 0,
      driveVideosGranted: 0,
      driveVideosFailed: 0,
      drivePermissionsRevoked: 0,
      driveRevokeFailed: 0,
      meetSessionsTotal: 0,
      meetSessionsSynced: 0,
      meetSessionsFailed: 0,
      warnings: [],
    };
    if (uniqueUserIds.length === 0) return emptyResult;

    const [users, memberships, teacherAssignments, cls, sessions] = await Promise.all([
      this.db.user.findMany({
        where: { id: { in: uniqueUserIds }, active: true },
        select: {
          id: true,
          roles: true,
          googleAccountId: true,
          googleEmail: true,
          active: true,
        },
      }),
      this.db.onlineClassMember.findMany({
        where: { classId, userId: { in: uniqueUserIds } },
        select: { userId: true },
      }),
      this.db.onlineClassTeacher.findMany({
        where: { classId, userId: { in: uniqueUserIds } },
        select: { userId: true },
      }),
      this.db.onlineClass.findUnique({
        where: { id: classId },
        select: { id: true, youtubeUrl: true },
      }),
      this.db.onlineClassSession.findMany({
        where: { classId },
        select: {
          id: true,
          title: true,
          googleDriveFileId: true,
          youtubeUrl: true,
          googleEventId: true,
          endsAt: true,
          actualEndedAt: true,
          endedManually: true,
          googleSyncError: true,
        },
      }),
    ]);

    const memberOrTeacherSet = new Set([
      ...memberships.map((m) => m.userId),
      ...teacherAssignments.map((t) => t.userId),
    ]);
    const userById = new Map(users.map((u) => [u.id, u]));

    const eligibleEmailSet = new Set<string>();
    const skippedUnlinkedUserIds: string[] = [];
    for (const uid of uniqueUserIds) {
      const u = userById.get(uid);
      if (!u || !u.active || !memberOrTeacherSet.has(uid)) {
        skippedUnlinkedUserIds.push(uid);
        continue;
      }
      const verifiedEmail = u.googleAccountId?.trim()
        ? (parseNormalizedEmails(u.googleEmail)[0] ?? null)
        : null;
      if (!verifiedEmail) {
        skippedUnlinkedUserIds.push(uid);
        continue;
      }
      eligibleEmailSet.add(verifiedEmail);
    }

    const eligibleEmails = Array.from(eligibleEmailSet);

    // Collect every Google Drive lecture video belonging to this class
    const videoTargets = new Map<string, { fileId: string; sessionId: string | null }>();
    for (const s of sessions) {
      // Preserve Mục 047 fail-closed quarantine: never grant access to a recording blocked due to public/domain leak
      if (
        s.youtubeUrl === null &&
        s.googleSyncError &&
        s.googleSyncError.toLowerCase().includes('chia sẻ công khai')
      ) {
        continue;
      }
      const fromCol = s.googleDriveFileId?.trim() || null;
      const fromUrl = !fromCol ? extractDriveFileId(s.youtubeUrl ?? undefined) : null;
      const fileId = fromCol || fromUrl;
      if (fileId && !videoTargets.has(fileId)) {
        videoTargets.set(fileId, { fileId, sessionId: s.id });
      }
    }
    const classLevelDriveId = extractDriveFileId(cls?.youtubeUrl ?? undefined);
    if (classLevelDriveId && !videoTargets.has(classLevelDriveId)) {
      videoTargets.set(classLevelDriveId, { fileId: classLevelDriveId, sessionId: null });
    }

    const nowMs = Date.now();
    const activeMeetSessions = sessions.filter(
      (s) =>
        Boolean(s.googleEventId?.trim()) &&
        !s.endedManually &&
        !s.actualEndedAt &&
        s.endsAt.getTime() > nowMs,
    );

    const driveTargetsList = Array.from(videoTargets.values());
    const result: ClassGoogleAccessGrantResult = {
      attempted: true,
      googleConnected: false,
      eligibleEmails,
      skippedUnlinkedUserIds,
      driveVideosTotal: driveTargetsList.length,
      driveVideosGranted: 0,
      driveVideosFailed: 0,
      drivePermissionsRevoked: 0,
      driveRevokeFailed: 0,
      meetSessionsTotal: activeMeetSessions.length,
      meetSessionsSynced: 0,
      meetSessionsFailed: 0,
      warnings: [],
    };

    if (eligibleEmails.length === 0) {
      result.attempted = false;
      result.warnings.push(
        'Chưa có tài khoản liên kết Google hợp lệ để cấp quyền Google Drive và Google Meet.',
      );
      return result;
    }

    const accessToken = await this.ensureIntegrationAccessToken();
    if (!accessToken) {
      if (driveTargetsList.some((v) => v.sessionId)) {
        await this.db.onlineClassSession
          .updateMany({
            where: { classId, googleDriveFileId: { not: null } },
            data: { googleSyncNextAt: new Date(), googleSyncAttempts: 0 },
          })
          .catch(() => {});
      }
      result.warnings.push(
        'Hệ thống chưa kết nối Google Drive/Calendar quản trị; quyền xem video và Google Meet chưa thể đồng bộ tự động.',
      );
      return result;
    }

    result.googleConnected = true;
    const integration = await this.db.googleIntegration.findUnique({ where: { id: 'default' } });
    const ownerEmail = integration?.email?.toLowerCase() ?? '';
    // Authoritative desired list = ONLY explicitly added active class members & teachers with verified Google
    const { emails: classAllowedEmails } = await this.getClassMemberEmails(classId);
    const authoritativeDesired = Array.from(new Set([...classAllowedEmails, ...eligibleEmails]));

    // 1. Reconcile ALL Drive lecture videos: immediately revoke any non-member email & grant newly approved verified email(s)
    const failedSessionIds: string[] = [];
    await runWithConcurrency(driveTargetsList, GOOGLE_CONCURRENCY, async (target) => {
      const rec = await this.reconcileDriveFileStrict({
        accessToken,
        ownerEmail,
        fileId: target.fileId,
        desiredEmails: authoritativeDesired,
        emailsToEnsureGrant: authoritativeDesired,
      });
      result.drivePermissionsRevoked = (result.drivePermissionsRevoked ?? 0) + rec.revokedCount;
      result.driveRevokeFailed = (result.driveRevokeFailed ?? 0) + rec.revokeFailedCount;
      if (rec.ok) {
        result.driveVideosGranted++;
      } else {
        result.driveVideosFailed++;
        if (target.sessionId) {
          failedSessionIds.push(target.sessionId);
        }
      }
    });

    if (failedSessionIds.length > 0) {
      await this.db.onlineClassSession
        .updateMany({
          where: { id: { in: failedSessionIds } },
          data: {
            googleSyncNextAt: new Date(Date.now() + 60_000),
            googleSyncAttempts: 0,
          },
        })
        .catch(() => {});
      result.warnings.push(
        `Chưa cấp/đối soát quyền xong cho ${result.driveVideosFailed}/${result.driveVideosTotal} video Drive (hệ thống sẽ tự động thử lại).`,
      );
    }

    // 2. Sync ALL active / upcoming Google Meet calendar invites for the class
    for (const session of activeMeetSessions) {
      try {
        await this.createOrSyncMeetForSession(actorId, classId, session.id);
        result.meetSessionsSynced++;
      } catch (err) {
        result.meetSessionsFailed++;
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `Auto Meet attendee sync failed for session ${session.id}: ${redactLogText(msg)}`,
        );
      }
    }
    if (result.meetSessionsFailed > 0) {
      result.warnings.push(
        `Chưa đồng bộ xong ${result.meetSessionsFailed}/${result.meetSessionsTotal} buổi Google Meet sắp tới.`,
      );
    }

    await this.db.auditLog
      .create({
        data: {
          userId: actorId,
          event: 'ADMIN_GOOGLE_ENROLLMENT_ACCESS_GRANTED',
          resourceId: classId,
          metadata: {
            classId,
            targetUserIds: uniqueUserIds,
            grantedEmails: eligibleEmails,
            skippedUnlinkedUserIds,
            driveVideosTotal: result.driveVideosTotal,
            driveVideosGranted: result.driveVideosGranted,
            driveVideosFailed: result.driveVideosFailed,
            drivePermissionsRevoked: result.drivePermissionsRevoked ?? 0,
            driveRevokeFailed: result.driveRevokeFailed ?? 0,
            meetSessionsTotal: result.meetSessionsTotal,
            meetSessionsSynced: result.meetSessionsSynced,
            meetSessionsFailed: result.meetSessionsFailed,
          },
        },
      })
      .catch(() => {});

    return result;
  }

  /**
   * Re-syncs active/upcoming Google Meet events for a class (used after removing a member so
   * expelled students lose Meet calendar invites immediately alongside Drive reconciliation).
   */
  async syncUpcomingMeetSessionsForClass(actorId: string | null, classId: string): Promise<void> {
    const accessToken = await this.ensureIntegrationAccessToken();
    if (!accessToken) return;
    const now = new Date();
    const sessions = await this.db.onlineClassSession.findMany({
      where: {
        classId,
        googleEventId: { not: null },
        endedManually: false,
        actualEndedAt: null,
        endsAt: { gt: now },
      },
      select: { id: true },
    });
    for (const s of sessions) {
      try {
        await this.createOrSyncMeetForSession(actorId, classId, s.id);
      } catch (err) {
        this.logger.warn(
          `Meet attendee reconciliation skipped for session ${s.id}: ${redactLogText(err instanceof Error ? err.message : String(err))}`,
        );
      }
    }
  }

  async createOrSyncMeetForSession(actorId: string | null, classId: string, sessionId: string) {
    await this.assertCanManageClass(actorId, classId);
    const owns = await this.db.onlineClassSession.findFirst({
      where: { id: sessionId, classId },
      select: { id: true },
    });
    if (!owns) throw new NotFoundException('Không tìm thấy buổi học trong lớp này.');
    return this.withMeetDistributedLock(sessionId, async () => {
      const session = await this.db.onlineClassSession.findFirst({
        where: { id: sessionId, classId },
        include: { onlineClass: { select: { title: true, subjectName: true, teacherName: true } } },
      });
      if (!session) throw new NotFoundException('Không tìm thấy buổi học trong lớp này.');

      const accessToken = await this.getValidAccessToken();
      const { emails, missingEmailCount } = await this.getClassMemberEmails(classId);
      const desiredEmails = Array.from(
        new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean)),
      ).sort();
      const desiredSet = new Set(desiredEmails);
      const storedInvitedEmails = Array.from(
        new Set(
          (session.googleInvitedEmails ?? []).map((e) => e.trim().toLowerCase()).filter(Boolean),
        ),
      ).sort();
      const alreadyNotifiedSet = new Set(storedInvitedEmails);

      const summary = `[${session.onlineClass.title}] ${session.title}`;
      const description =
        session.description ||
        `Buổi học môn ${session.onlineClass.subjectName} — Giáo viên: ${session.onlineClass.teacherName}`;
      const baseEventBody = {
        summary,
        description,
        start: { dateTime: session.startsAt.toISOString(), timeZone: 'Asia/Ho_Chi_Minh' },
        end: { dateTime: session.endsAt.toISOString(), timeZone: 'Asia/Ho_Chi_Minh' },
        attendees: desiredEmails.map((email) => ({ email })),
        guestsCanInviteOthers: false,
        guestsCanModify: false,
        guestsCanSeeOtherGuests: false,
      };

      type CalAttendee = {
        email?: string;
        displayName?: string;
        optional?: boolean;
        organizer?: boolean;
        self?: boolean;
        responseStatus?: string;
        comment?: string;
        additionalGuests?: number;
      };
      type CalRes = {
        id?: string;
        status?: string;
        summary?: string;
        description?: string;
        start?: { dateTime?: string };
        end?: { dateTime?: string };
        attendees?: CalAttendee[];
        guestsCanInviteOthers?: boolean;
        guestsCanModify?: boolean;
        guestsCanSeeOtherGuests?: boolean;
        hangoutLink?: string;
        conferenceData?: { entryPoints?: Array<{ entryPointType?: string; uri?: string }> };
        error?: { message?: string };
      };

      const createCalendarEvent = async () => {
        const sendUpdates = desiredEmails.length > 0 ? 'all' : 'none';
        return googleFetchJson<CalRes>(
          `https://www.googleapis.com/calendar/v3/calendars/primary/events?conferenceDataVersion=1&sendUpdates=${sendUpdates}`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              ...baseEventBody,
              conferenceData: {
                createRequest: {
                  requestId: randomUUID(),
                  conferenceSolutionKey: { type: 'hangoutsMeet' },
                },
              },
            }),
          },
        );
      };

      let finalEventData: CalRes;
      let createdNewEvent = false;
      let skippedNoChange = false;
      let newlyInvitedEmails: string[] = [];
      let removedEmails: string[] = [];
      let nextInvitedEmails: string[] = storedInvitedEmails;

      if (session.googleEventId) {
        const eventUrl = `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(session.googleEventId)}`;
        const liveRes = await googleFetchJson<CalRes>(eventUrl, {
          method: 'GET',
          headers: { Authorization: `Bearer ${accessToken}` },
        });

        if (
          liveRes.status === 404 ||
          liveRes.status === 410 ||
          liveRes.data.status === 'cancelled'
        ) {
          const recreated = await createCalendarEvent();
          if (!recreated.ok || !recreated.data.id) {
            throw new BadRequestException(
              `Không tạo/đồng bộ được Google Meet: ${recreated.data.error?.message ?? 'Lỗi từ Google Calendar API.'}`,
            );
          }
          finalEventData = recreated.data;
          createdNewEvent = true;
          newlyInvitedEmails = [...desiredEmails];
          nextInvitedEmails = [...desiredEmails];
        } else if (!liveRes.ok || !liveRes.data.id) {
          throw new BadRequestException(
            `Không đọc được trạng thái Google Meet hiện tại: ${liveRes.data.error?.message ?? 'Lỗi từ Google Calendar API.'}`,
          );
        } else {
          const liveEvent = liveRes.data;
          const preservedSpecialAttendees: CalAttendee[] = [];
          const existingGuestMap = new Map<string, CalAttendee>();
          const existingCalEmails = new Set<string>();

          for (const rawAtt of liveEvent.attendees ?? []) {
            const norm = rawAtt.email?.trim().toLowerCase();
            if (!norm) continue;
            existingCalEmails.add(norm);
            const cleaned: CalAttendee = {
              email: rawAtt.email!.trim(),
              ...(rawAtt.displayName !== undefined ? { displayName: rawAtt.displayName } : {}),
              ...(rawAtt.optional !== undefined ? { optional: rawAtt.optional } : {}),
              ...(rawAtt.responseStatus !== undefined
                ? { responseStatus: rawAtt.responseStatus }
                : {}),
              ...(rawAtt.comment !== undefined ? { comment: rawAtt.comment } : {}),
              ...(rawAtt.additionalGuests !== undefined
                ? { additionalGuests: rawAtt.additionalGuests }
                : {}),
            };
            if (rawAtt.organizer || rawAtt.self) {
              preservedSpecialAttendees.push(cleaned);
            }
            if (!existingGuestMap.has(norm)) {
              existingGuestMap.set(norm, cleaned);
            }
          }

          const organizerOrSelfSet = new Set(
            preservedSpecialAttendees.map((a) => a.email!.trim().toLowerCase()),
          );
          const addedToCal = desiredEmails.filter((e) => !existingCalEmails.has(e));
          removedEmails = Array.from(existingCalEmails).filter(
            (e) => !desiredSet.has(e) && !organizerOrSelfSet.has(e),
          );
          // Strictly once per (session, email): an email already on Calendar or in DB history is NEVER re-invited
          const effectiveAlreadyInvitedSet = new Set<string>([
            ...alreadyNotifiedSet,
            ...existingCalEmails,
          ]);
          newlyInvitedEmails = addedToCal.filter((e) => !effectiveAlreadyInvitedSet.has(e));

          const summaryChanged =
            typeof liveEvent.summary === 'string' && liveEvent.summary !== summary;
          const descriptionChanged =
            typeof liveEvent.description === 'string' && liveEvent.description !== description;
          const liveStartMs = liveEvent.start?.dateTime
            ? Date.parse(liveEvent.start.dateTime)
            : NaN;
          const liveEndMs = liveEvent.end?.dateTime ? Date.parse(liveEvent.end.dateTime) : NaN;
          const startChanged =
            Number.isFinite(liveStartMs) &&
            Math.abs(liveStartMs - session.startsAt.getTime()) > 1000;
          const endChanged =
            Number.isFinite(liveEndMs) && Math.abs(liveEndMs - session.endsAt.getTime()) > 1000;
          const detailsChanged = summaryChanged || descriptionChanged || startChanged || endChanged;
          const guestPermsNeedHardening =
            liveEvent.guestsCanInviteOthers !== false ||
            liveEvent.guestsCanModify !== false ||
            liveEvent.guestsCanSeeOtherGuests !== false;
          const attendeesChanged = addedToCal.length > 0 || removedEmails.length > 0;

          finalEventData = liveEvent;

          if (!detailsChanged && !attendeesChanged && !guestPermsNeedHardening) {
            skippedNoChange = true;
          } else {
            // Patch schedule/title/description silently (sendUpdates=none) so existing guests NEVER get duplicate emails
            if (detailsChanged) {
              const detailRes = await googleFetchJson<CalRes>(`${eventUrl}?sendUpdates=none`, {
                method: 'PATCH',
                headers: {
                  Authorization: `Bearer ${accessToken}`,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                  summary,
                  description,
                  start: baseEventBody.start,
                  end: baseEventBody.end,
                }),
              });
              if (!detailRes.ok || !detailRes.data.id) {
                throw new BadRequestException(
                  `Không cập nhật được thông tin buổi học Google Meet: ${detailRes.data.error?.message ?? 'Lỗi từ Google Calendar API.'}`,
                );
              }
              finalEventData = detailRes.data;
            }

            // Patch attendees (and guest restrictions if needed):
            // - Preserves existing attendee objects (responseStatus, etc.) untouched
            // - Uses sendUpdates=all ONLY when at least one brand-new email has NEVER been invited
            // - Uses sendUpdates=none for removals, re-syncs, or permission hardening (0 spam emails!)
            if (attendeesChanged || guestPermsNeedHardening) {
              const mergedAttendees: CalAttendee[] = [];
              const mergedSeen = new Set<string>();
              for (const special of preservedSpecialAttendees) {
                const norm = special.email!.trim().toLowerCase();
                if (!mergedSeen.has(norm)) {
                  mergedSeen.add(norm);
                  mergedAttendees.push(special);
                }
              }
              for (const email of desiredEmails) {
                if (mergedSeen.has(email)) continue;
                mergedSeen.add(email);
                const existingEntry = existingGuestMap.get(email);
                mergedAttendees.push(existingEntry ?? { email });
              }

              const sendUpdates = newlyInvitedEmails.length > 0 ? 'all' : 'none';
              const attendeePatchBody: Record<string, unknown> = {
                ...(attendeesChanged ? { attendees: mergedAttendees } : {}),
                ...(guestPermsNeedHardening
                  ? {
                      guestsCanInviteOthers: false,
                      guestsCanModify: false,
                      guestsCanSeeOtherGuests: false,
                    }
                  : {}),
              };
              const attRes = await googleFetchJson<CalRes>(
                `${eventUrl}?sendUpdates=${sendUpdates}`,
                {
                  method: 'PATCH',
                  headers: {
                    Authorization: `Bearer ${accessToken}`,
                    'Content-Type': 'application/json',
                  },
                  body: JSON.stringify(attendeePatchBody),
                },
              );
              if (!attRes.ok || !attRes.data.id) {
                throw new BadRequestException(
                  `Không tạo/đồng bộ được Google Meet: ${attRes.data.error?.message ?? 'Lỗi từ Google Calendar API.'}`,
                );
              }
              finalEventData = attRes.data;
            }
          }

          nextInvitedEmails = Array.from(
            new Set([...effectiveAlreadyInvitedSet, ...desiredEmails]),
          ).sort();
        }
      } else {
        const created = await createCalendarEvent();
        if (!created.ok || !created.data.id) {
          throw new BadRequestException(
            `Không tạo/đồng bộ được Google Meet: ${created.data.error?.message ?? 'Lỗi từ Google Calendar API.'}`,
          );
        }
        finalEventData = created.data;
        createdNewEvent = true;
        newlyInvitedEmails = [...desiredEmails];
        nextInvitedEmails = [...desiredEmails];
      }

      const meetUrl =
        finalEventData.hangoutLink ||
        finalEventData.conferenceData?.entryPoints?.find((e) => e.entryPointType === 'video')
          ?.uri ||
        session.meetUrl;

      // Best-effort: enable auto-recording + RESTRICTED accessType on newly created events or manual sync
      const shouldCheckSpaceSettings = createdNewEvent || (!skippedNoChange && actorId !== null);
      const { autoRecordingEnabled, accessTypeRestricted } = shouldCheckSpaceSettings
        ? await this.tryEnableMeetAutoRecording(accessToken, meetUrl)
        : { autoRecordingEnabled: false, accessTypeRestricted: false };

      const invitedListChanged =
        nextInvitedEmails.length !== storedInvitedEmails.length ||
        nextInvitedEmails.some((e, i) => e !== storedInvitedEmails[i]);

      if (!skippedNoChange || invitedListChanged || Boolean(session.googleSyncError)) {
        await this.db.$transaction(async (tx) => {
          await tx.onlineClassSession.update({
            where: { id: sessionId },
            data: {
              meetUrl,
              googleEventId: finalEventData.id!,
              googleInvitedEmails: nextInvitedEmails,
              googleSyncAttempts: 0,
              googleSyncNextAt: null,
              googleSyncError: null,
            },
          });
          if (!skippedNoChange || actorId !== null) {
            await tx.auditLog.create({
              data: {
                userId: actorId,
                event: 'ADMIN_GOOGLE_MEET_SYNCED',
                resourceId: sessionId,
                metadata: {
                  classId,
                  googleEventId: finalEventData.id,
                  invitedCount: desiredEmails.length,
                  newlyInvitedCount: newlyInvitedEmails.length,
                  removedCount: removedEmails.length,
                  skippedNoChange,
                  autoRecordingEnabled,
                  accessTypeRestricted,
                  automated: actorId === null,
                },
              },
            });
          }
        });
      }

      return {
        meetUrl,
        googleEventId: finalEventData.id!,
        invitedCount: desiredEmails.length,
        newlyInvitedCount: newlyInvitedEmails.length,
        removedCount: removedEmails.length,
        skippedNoChange,
        missingEmailCount,
        autoRecordingEnabled,
        accessTypeRestricted,
      };
    });
  }

  /**
   * Best-effort Google Meet space security hardening (Mục 032):
   * Attempts to set `config.accessType = 'RESTRICTED'` so only explicitly invited guests
   * can join without knocking. Fails silently on consumer Gmail / AI Pro accounts that do not
   * support RESTRICTED spaces so Meet creation is never disrupted.
   */
  private async tryConfigureMeetSpaceSecurity(
    accessToken: string,
    spaceName: string,
  ): Promise<boolean> {
    if (!/^spaces\/[a-zA-Z0-9_-]+$/.test(spaceName)) return false;
    try {
      const patchRes = await googleFetchJson(
        `https://meet.googleapis.com/v2/${spaceName}?updateMask=config.accessType`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            config: {
              accessType: 'RESTRICTED',
            },
          }),
        },
      );
      return patchRes.ok;
    } catch {
      return false;
    }
  }

  private async tryEnableMeetAutoRecording(
    accessToken: string,
    meetUrl: string,
  ): Promise<{ autoRecordingEnabled: boolean; accessTypeRestricted: boolean }> {
    try {
      const meetingCode = extractMeetCode(meetUrl);
      if (!meetingCode) return { autoRecordingEnabled: false, accessTypeRestricted: false };
      const getRes = await googleFetchJson<{ name?: string }>(
        `https://meet.googleapis.com/v2/spaces/${encodeURIComponent(meetingCode)}`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      if (!getRes.ok || !getRes.data.name || !/^spaces\/[a-zA-Z0-9_-]+$/.test(getRes.data.name)) {
        return { autoRecordingEnabled: false, accessTypeRestricted: false };
      }
      const spaceName = getRes.data.name;
      const [recPatchRes, accessTypeRestricted] = await Promise.all([
        googleFetchJson(
          `https://meet.googleapis.com/v2/${spaceName}?updateMask=config.artifactConfig.recordingConfig.autoRecordingGeneration`,
          {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              config: {
                artifactConfig: {
                  recordingConfig: {
                    autoRecordingGeneration: 'ON',
                  },
                },
              },
            }),
          },
        ).catch(() => ({ ok: false })),
        this.tryConfigureMeetSpaceSecurity(accessToken, spaceName),
      ]);
      return {
        autoRecordingEnabled: recPatchRes.ok,
        accessTypeRestricted,
      };
    } catch {
      return { autoRecordingEnabled: false, accessTypeRestricted: false };
    }
  }

  private async findMeetRecordingDriveFileId(
    accessToken: string,
    meetUrl: string,
    windowStartMs: number,
    windowEndMs: number,
  ): Promise<string | null> {
    const meetingCode = extractMeetCode(meetUrl);
    if (!meetingCode) return null;
    type ConfRecord = { name?: string; startTime?: string; endTime?: string };
    const allRecords: ConfRecord[] = [];
    let pageToken = '';
    const filter = `space.meeting_code="${meetingCode}"`;
    for (let page = 0; page < 5; page++) {
      const qs = new URLSearchParams({ filter, pageSize: '50' });
      if (pageToken) qs.set('pageToken', pageToken);
      const recordsRes = await googleFetchJson<{
        conferenceRecords?: ConfRecord[];
        nextPageToken?: string;
        error?: { message?: string };
      }>(`https://meet.googleapis.com/v2/conferenceRecords?${qs.toString()}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!recordsRes.ok) {
        if (recordsRes.status === 403 || recordsRes.status === 404) {
          throw new BadRequestException(
            `Không thể truy vấn bản ghi Google Meet (HTTP ${recordsRes.status}): ${recordsRes.data.error?.message ?? 'Lỗi Google Meet API.'}`,
          );
        }
        return null;
      }
      if (recordsRes.data.conferenceRecords?.length) {
        allRecords.push(...recordsRes.data.conferenceRecords);
      }
      if (!recordsRes.data.nextPageToken) break;
      pageToken = recordsRes.data.nextPageToken;
    }

    if (allRecords.length === 0) return null;

    // Filter conferenceRecords strictly to the session's [startsAt - 2h, effectiveEnd + 4h] window
    const nowMs = Date.now();
    const matchingRecords = allRecords
      .filter((rec) => {
        const st = rec.startTime ? Date.parse(rec.startTime) : NaN;
        const en = rec.endTime ? Date.parse(rec.endTime) : nowMs;
        return Number.isFinite(st) && st <= windowEndMs && en >= windowStartMs;
      })
      .sort((a, b) => (b.startTime ?? '').localeCompare(a.startTime ?? ''));

    for (const rec of matchingRecords) {
      if (!rec.name || !/^conferenceRecords\/[a-zA-Z0-9_-]+$/.test(rec.name)) continue;
      const recRes = await googleFetchJson<{
        recordings?: Array<{
          state?: string;
          driveDestination?: { file?: string };
        }>;
      }>(`https://meet.googleapis.com/v2/${rec.name}/recordings`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!recRes.ok || !recRes.data.recordings?.length) continue;
      const ready = recRes.data.recordings.find(
        (r) => r.state === 'FILE_GENERATED' && r.driveDestination?.file,
      );
      if (ready?.driveDestination?.file) {
        return ready.driveDestination.file;
      }
    }
    return null;
  }

  async syncDriveRecordingForSession(
    actorId: string | null,
    actorRoles: string[],
    classId: string,
    sessionId: string,
    manualDriveLinkOrId?: string,
  ) {
    await this.assertCanManageClass(actorId, classId);
    const isAdmin = actorId === null || actorRoles.includes('ADMIN');
    if (manualDriveLinkOrId?.trim() && !isAdmin) {
      throw new ForbiddenException(
        'Chỉ quản trị viên mới có quyền gắn trực tiếp link/ID tệp Google Drive thủ công.',
      );
    }

    const owns = await this.db.onlineClassSession.findFirst({
      where: { id: sessionId, classId },
      select: { id: true },
    });
    if (!owns) throw new NotFoundException('Không tìm thấy buổi học trong lớp này.');

    return this.withSessionLock(
      `rec:${classId}:${sessionId}`,
      !manualDriveLinkOrId?.trim(),
      async () => {
        const session = await this.db.onlineClassSession.findFirst({
          where: { id: sessionId, classId },
        });
        if (!session) throw new NotFoundException('Không tìm thấy buổi học trong lớp này.');

        const accessToken = await this.getValidAccessToken();
        const integration = await this.db.googleIntegration.findUnique({
          where: { id: 'default' },
        });
        const ownerEmail = integration?.email?.toLowerCase() ?? '';
        const { emails, missingEmailCount } = await this.getClassMemberEmails(classId);

        let fileId = extractDriveFileId(manualDriveLinkOrId) || session.googleDriveFileId || null;
        if (manualDriveLinkOrId?.trim() && !fileId) {
          throw new BadRequestException('Link hoặc ID tệp Google Drive không hợp lệ.');
        }

        if (!fileId) {
          // Strictly resolve recording from THIS session's own Google Meet conferenceRecords
          // within [startsAt - 2h, effectiveEnd + 4h] (never blind Drive search or other sessions!)
          const nowMs = Date.now();
          const effectiveEndMs = this.computeSafeEffectiveEndMs(session, nowMs);
          const windowStartMs = session.startsAt.getTime() - 2 * 3600_000;
          const windowEndMs = effectiveEndMs + 4 * 3600_000;
          fileId = await this.findMeetRecordingDriveFileId(
            accessToken,
            session.meetUrl,
            windowStartMs,
            windowEndMs,
          );
          if (!fileId) {
            throw new NotFoundException(
              'Chưa tìm thấy bản ghi hình tương ứng với phòng Google Meet của buổi học này. Hãy chờ Google hoàn tất xử lý video hoặc quản trị viên dán trực tiếp link Google Drive.',
            );
          }
        }

        // Ensure the recording isn't already bound to a different session
        const duplicate = await this.db.onlineClassSession.findFirst({
          where: { googleDriveFileId: fileId, id: { not: sessionId } },
          select: { id: true, title: true },
        });
        if (duplicate) {
          throw new ConflictException(
            `Tệp Google Drive này đã được gắn cho buổi học khác ("${duplicate.title}").`,
          );
        }

        // Verify metadata: must be a non-trashed video file
        const metaRes = await googleFetchJson<{
          id?: string;
          name?: string;
          mimeType?: string;
          trashed?: boolean;
          error?: { message?: string };
        }>(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,trashed&supportsAllDrives=true`,
          { headers: { Authorization: `Bearer ${accessToken}` } },
        );
        if (!metaRes.ok || !metaRes.data.id || metaRes.data.trashed) {
          throw new BadRequestException(
            `Không tìm thấy hoặc không có quyền truy cập tệp Google Drive (${metaRes.data.error?.message ?? '404'}).`,
          );
        }
        if (!metaRes.data.mimeType?.startsWith('video/')) {
          throw new BadRequestException(
            'Tệp Google Drive được chọn không phải định dạng video hợp lệ.',
          );
        }
        const fileName = metaRes.data.name ?? '';

        // 1. Lock file against downloading/copying and re-sharing BEFORE granting access (Mục 044 + 045)
        //    Fail closed if lock fails!
        const lockRes = await googleFetchJson<{ error?: { message?: string } }>(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`,
          {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              copyRequiresWriterPermission: true,
              writersCanShare: false,
            }),
          },
        );
        if (!lockRes.ok) {
          throw new BadRequestException(
            `Không thể khóa quyền tải xuống/sao chép trên tệp Drive: ${lockRes.data.error?.message ?? 'Lỗi Drive API.'}`,
          );
        }

        // 2. Paginate existing Drive permissions completely including inherited permissionDetails (Mục 043)
        //    FAIL CLOSED if listing fails!
        type DrivePerm = {
          id?: string;
          emailAddress?: string;
          role?: string;
          type?: string;
          permissionDetails?: Array<{
            inherited?: boolean;
            inheritedFrom?: string;
          }>;
        };
        const existingPerms: DrivePerm[] = [];
        let permPageToken = '';
        for (let page = 0; page < 20; page++) {
          const pqs = new URLSearchParams({
            fields:
              'nextPageToken,permissions(id,emailAddress,role,type,permissionDetails(inherited,inheritedFrom))',
            pageSize: '100',
            supportsAllDrives: 'true',
          });
          if (permPageToken) pqs.set('pageToken', permPageToken);
          const existingPermsRes = await googleFetchJson<{
            permissions?: DrivePerm[];
            nextPageToken?: string;
            error?: { message?: string };
          }>(
            `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions?${pqs.toString()}`,
            { headers: { Authorization: `Bearer ${accessToken}` } },
          );
          if (!existingPermsRes.ok) {
            throw new BadRequestException(
              `Không thể đọc danh sách quyền truy cập tệp Google Drive: ${existingPermsRes.data.error?.message ?? 'Lỗi Drive API.'}`,
            );
          }
          if (existingPermsRes.data.permissions?.length) {
            existingPerms.push(...existingPermsRes.data.permissions);
          }
          if (!existingPermsRes.data.nextPageToken) break;
          permPageToken = existingPermsRes.data.nextPageToken;
        }

        const desiredSet = new Set(emails.map((e) => e.toLowerCase()));
        const existingByEmail = new Map<string, { id: string; role: string }>();
        const permIdsToRevoke: string[] = [];
        const publicPermIds = new Set<string>();
        const inheritedPublicSources = new Set<string>();
        let unrevocablePublicCount = 0;

        for (const p of existingPerms) {
          if (p.role === 'owner') continue;
          // Always revoke public ('anyone') or org-wide ('domain') shares (Mục 043 + 047)!
          if (p.type === 'anyone' || p.type === 'domain') {
            const inheritedDetails = (p.permissionDetails ?? []).filter((d) => d.inherited);
            if (inheritedDetails.length > 0) {
              for (const d of inheritedDetails) {
                inheritedPublicSources.add(d.inheritedFrom?.trim() || 'parent-folder');
              }
            }
            if (!p.id) {
              unrevocablePublicCount++;
              continue;
            }
            publicPermIds.add(p.id);
            permIdsToRevoke.push(p.id);
            continue;
          }
          if (!p.id) continue;
          if (p.emailAddress) {
            const lowerEmail = p.emailAddress.toLowerCase();
            existingByEmail.set(lowerEmail, { id: p.id, role: p.role ?? '' });
            if (lowerEmail !== ownerEmail && !desiredSet.has(lowerEmail)) {
              permIdsToRevoke.push(p.id);
            }
          }
        }

        const retryDelayMs = process.env.NODE_ENV === 'test' ? 1 : 800;

        // Revoke unauthorized / public / domain shares with bounded concurrency (4)
        let revokedCount = 0;
        let revokeFailedCount = unrevocablePublicCount;
        let publicRevokeFailedCount = unrevocablePublicCount;
        await runWithConcurrency(permIdsToRevoke, GOOGLE_CONCURRENCY, async (permId) => {
          let ok = false;
          for (let attempt = 0; attempt < 2; attempt++) {
            const delRes = await googleFetchJson(
              `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions/${encodeURIComponent(permId)}?supportsAllDrives=true`,
              {
                method: 'DELETE',
                headers: { Authorization: `Bearer ${accessToken}` },
              },
            );
            if (delRes.ok || delRes.status === 404) {
              ok = true;
              break;
            }
            if (delRes.status === 429 || delRes.status === 403) {
              await sleep(retryDelayMs);
            } else {
              break;
            }
          }
          if (ok) {
            revokedCount++;
          } else {
            revokeFailedCount++;
            if (publicPermIds.has(permId)) {
              publicRevokeFailedCount++;
            }
          }
        });

        const publicShareBlocked = publicRevokeFailedCount > 0;
        const inheritedPublicShareDetected = inheritedPublicSources.size > 0;

        // Grant viewer ('reader') access only when public/domain leak is fully eliminated (Mục 047 fail-closed)
        let grantedEmailsCount = 0;
        const failedEmails: string[] = [];
        if (!publicShareBlocked) {
          const missingEmailsToGrant: string[] = [];
          for (const email of emails) {
            if (email === ownerEmail || existingByEmail.has(email)) {
              grantedEmailsCount++;
            } else {
              missingEmailsToGrant.push(email);
            }
          }
          await runWithConcurrency(missingEmailsToGrant, GOOGLE_CONCURRENCY, async (email) => {
            let ok = false;
            for (let attempt = 0; attempt < 2; attempt++) {
              const permRes = await googleFetchJson(
                `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions?sendNotificationEmail=false&supportsAllDrives=true`,
                {
                  method: 'POST',
                  headers: {
                    Authorization: `Bearer ${accessToken}`,
                    'Content-Type': 'application/json',
                  },
                  body: JSON.stringify({ role: 'reader', type: 'user', emailAddress: email }),
                },
              );
              if (permRes.ok) {
                ok = true;
                break;
              }
              if (permRes.status === 429 || permRes.status === 403) {
                await sleep(retryDelayMs);
              } else {
                break;
              }
            }
            if (ok) grantedEmailsCount++;
            else failedEmails.push(email);
          });
        }

        const hasPartialFailure =
          publicShareBlocked || failedEmails.length > 0 || revokeFailedCount > 0;
        const isNewlyAttached = session.googleDriveFileId === null;
        const nextRetryAttempts = hasPartialFailure
          ? isNewlyAttached
            ? 1
            : session.googleSyncAttempts + 1
          : 0;
        const nextSyncAt = hasPartialFailure
          ? new Date(Date.now() + backoffDelayMs(nextRetryAttempts))
          : null;
        const syncErrorMsg = publicShareBlocked
          ? inheritedPublicShareDetected
            ? 'Đã chặn công bố video vì không thể thu hồi quyền chia sẻ công khai/miền kế thừa từ thư mục cha Google Drive. Vui lòng tắt chia sẻ công khai ở thư mục cha rồi đồng bộ lại.'
            : 'Đã chặn công bố video vì không thể thu hồi quyền chia sẻ công khai/miền trên tệp Google Drive. Vui lòng kiểm tra quyền tệp rồi đồng bộ lại.'
          : hasPartialFailure
            ? [
                failedEmails.length > 0
                  ? `Chưa cấp quyền được cho ${failedEmails.length} email.`
                  : '',
                revokeFailedCount > 0 ? `Chưa thu hồi được ${revokeFailedCount} quyền cũ.` : '',
              ]
                .filter(Boolean)
                .join(' ')
            : null;

        // Mục 047: Fail closed — NEVER publish youtubeUrl when public/domain share could not be revoked!
        const previewUrl = publicShareBlocked
          ? null
          : `https://drive.google.com/file/d/${fileId}/preview`;
        await this.db.$transaction(async (tx) => {
          await tx.onlineClassSession.update({
            where: { id: sessionId },
            data: {
              googleDriveFileId: fileId,
              youtubeUrl: previewUrl,
              googleSyncAttempts: nextRetryAttempts,
              googleSyncNextAt: nextSyncAt,
              googleSyncError: syncErrorMsg,
            },
          });
          await tx.auditLog.create({
            data: {
              userId: actorId,
              event: publicShareBlocked
                ? 'ADMIN_GOOGLE_DRIVE_PUBLIC_SHARE_BLOCKED'
                : 'ADMIN_GOOGLE_DRIVE_RECORDING_SYNCED',
              resourceId: sessionId,
              metadata: {
                classId,
                fileId,
                grantedEmailsCount,
                revokedCount,
                revokeFailedCount,
                publicRevokeFailedCount,
                publicShareBlocked,
                inheritedPublicShareDetected,
                ...(inheritedPublicShareDetected
                  ? { inheritedPublicSources: Array.from(inheritedPublicSources) }
                  : {}),
                failedCount: failedEmails.length,
                automated: actorId === null,
              },
            },
          });
        });

        return {
          fileId,
          fileName,
          previewUrl,
          publicShareBlocked,
          inheritedPublicShareDetected,
          publicRevokeFailedCount,
          grantedEmailsCount,
          revokedCount,
          revokeFailedCount,
          failedCount: failedEmails.length,
          missingEmailCount,
          googleSyncError: syncErrorMsg,
        };
      },
    );
  }

  private async getClassRosterForAttendance(classId: string): Promise<{
    students: ClassStudentCandidate[];
    teachers: ClassStudentCandidate[];
  }> {
    const cls = await this.db.onlineClass.findUnique({
      where: { id: classId },
      select: { accessMode: true, allowedGrades: true, allowedClasses: true },
    });
    const toCandidate = (u: {
      id: string;
      username: string;
      fullName: string;
      email: string | null;
      googleEmail: string | null;
      googleAccountId: string | null;
      googleMeetUserId: string | null;
    }): ClassStudentCandidate => ({
      id: u.id,
      username: u.username,
      fullName: u.fullName,
      email:
        [u.email, u.googleEmail].filter((v): v is string => Boolean(v?.trim())).join(', ') || null,
      googleMeetUserId:
        u.googleMeetUserId || (u.googleAccountId ? `users/${u.googleAccountId}` : null),
    });

    const userSelect = {
      id: true,
      username: true,
      fullName: true,
      email: true,
      googleEmail: true,
      googleAccountId: true,
      googleMeetUserId: true,
    } as const;

    const [members, teachers] = await Promise.all([
      this.db.onlineClassMember.findMany({
        where: { classId },
        include: {
          user: {
            select: {
              ...userSelect,
              active: true,
              roles: true,
            },
          },
        },
      }),
      this.db.onlineClassTeacher.findMany({
        where: { classId },
        include: {
          user: {
            select: {
              ...userSelect,
              active: true,
            },
          },
        },
      }),
    ]);

    const studentMap = new Map<string, ClassStudentCandidate>();
    for (const m of members) {
      if (m.user.active && !m.user.roles.includes('ADMIN') && !m.user.roles.includes('TEACHER')) {
        studentMap.set(m.user.id, toCandidate(m.user));
      }
    }

    if (cls) {
      if (
        cls.accessMode === 'RESTRICTED' &&
        (cls.allowedGrades.length > 0 || cls.allowedClasses.length > 0)
      ) {
        const extra = await this.db.user.findMany({
          where: {
            active: true,
            examAccess: true,
            roles: { has: 'STUDENT' },
            NOT: { roles: { hasSome: ['ADMIN', 'TEACHER'] } },
            OR: [
              ...(cls.allowedGrades.length > 0 ? [{ grade: { in: cls.allowedGrades } }] : []),
              ...(cls.allowedClasses.length > 0
                ? cls.allowedClasses.map((c) => ({
                    className: { equals: c.trim(), mode: 'insensitive' as const },
                  }))
                : []),
            ],
          },
          select: userSelect,
        });
        for (const u of extra) studentMap.set(u.id, toCandidate(u));
      } else if (cls.accessMode === 'OPEN_TO_ALLOWED') {
        const extra = await this.db.user.findMany({
          where: {
            active: true,
            examAccess: true,
            roles: { has: 'STUDENT' },
            NOT: { roles: { hasSome: ['ADMIN', 'TEACHER'] } },
          },
          select: userSelect,
        });
        for (const u of extra) studentMap.set(u.id, toCandidate(u));
      }
    }

    let teacherList: ClassStudentCandidate[] = teachers
      .filter((t) => t.user.active)
      .map((t) => toCandidate(t.user));

    if (teacherList.length === 0) {
      const staffFallback = await this.db.user.findMany({
        where: {
          active: true,
          OR: [{ roles: { has: 'TEACHER' } }, { roles: { has: 'ADMIN' } }],
        },
        select: userSelect,
      });
      teacherList = staffFallback.map(toCandidate);
    }

    return { students: Array.from(studentMap.values()), teachers: teacherList };
  }

  async syncMeetAttendanceForSession(
    actorId: string | null,
    classId: string,
    sessionId: string,
    overrideMinMinutes?: number,
  ) {
    await this.assertCanManageClass(actorId, classId);
    const owns = await this.db.onlineClassSession.findFirst({
      where: { id: sessionId, classId },
      select: { id: true },
    });
    if (!owns) throw new NotFoundException('Không tìm thấy buổi học trong lớp này.');
    return this.withSessionLock(
      `att:${classId}:${sessionId}`,
      overrideMinMinutes === undefined,
      async () => {
        const session = await this.db.onlineClassSession.findFirst({
          where: { id: sessionId, classId },
        });
        if (!session) throw new NotFoundException('Không tìm thấy buổi học trong lớp này.');

        const meetingCode = extractMeetCode(session.meetUrl);
        if (!meetingCode) {
          throw new BadRequestException(
            'Buổi học chưa có liên kết Google Meet hợp lệ (dạng meet.google.com/xxx-xxxx-xxx).',
          );
        }

        const minMinutes = overrideMinMinutes ?? session.minAttendanceMinutes ?? 30;
        const accessToken = await this.getValidAccessToken();

        // 1. Fetch conferenceRecords for this session's Meet room (paginated up to 5 pages)
        type ConfRecord = { name?: string; startTime?: string; endTime?: string };
        const allRecords: ConfRecord[] = [];
        let recToken = '';
        const filter = `space.meeting_code="${meetingCode}"`;
        for (let page = 0; page < 5; page++) {
          const qs = new URLSearchParams({ filter, pageSize: '50' });
          if (recToken) qs.set('pageToken', recToken);
          const recRes = await googleFetchJson<{
            conferenceRecords?: ConfRecord[];
            nextPageToken?: string;
            error?: { message?: string };
          }>(`https://meet.googleapis.com/v2/conferenceRecords?${qs.toString()}`, {
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          if (!recRes.ok) {
            const msg = recRes.data.error?.message ?? 'Lỗi Google Meet REST API.';
            if (recRes.status === 403) {
              throw new BadRequestException(
                `Tài khoản Google chưa cấp đủ quyền đọc danh sách người tham gia Meet (meetings.space.readonly). Vui lòng ngắt kết nối và kết nối lại tài khoản Google. (${msg})`,
              );
            }
            throw new BadRequestException(`Không truy vấn được dữ liệu Google Meet: ${msg}`);
          }
          if (recRes.data.conferenceRecords?.length) {
            allRecords.push(...recRes.data.conferenceRecords);
          }
          if (!recRes.data.nextPageToken) break;
          recToken = recRes.data.nextPageToken;
        }

        if (allRecords.length === 0) {
          throw new NotFoundException(
            'Chưa có phiên cuộc họp Google Meet nào cho phòng học này. Hãy thử đồng bộ lại khi buổi học đang diễn ra hoặc sau khi kết thúc.',
          );
        }

        // Strictly require records overlapping [startsAt - 2h, effectiveEnd + 4h] (NO allRecords fallback -> zero ghost attendance!)
        const nowMs = Date.now();
        const effectiveEndMs = this.computeSafeEffectiveEndMs(session, nowMs);
        const windowStart = session.startsAt.getTime() - 2 * 3600_000;
        const windowEnd = effectiveEndMs + 4 * 3600_000;
        const overlappingRecords = allRecords.filter((r) => {
          const st = r.startTime ? Date.parse(r.startTime) : NaN;
          const en = r.endTime ? Date.parse(r.endTime) : nowMs;
          return Number.isFinite(st) && st <= windowEnd && en >= windowStart;
        });
        if (overlappingRecords.length === 0) {
          throw new NotFoundException('Chưa có phiên cuộc họp trong khung giờ buổi học này.');
        }
        const targetRecords = overlappingRecords;

        // 2. Collect all participants & their granular participantSessions across target conferenceRecords
        type MeetParticipant = {
          name?: string;
          earliestStartTime?: string;
          latestEndTime?: string;
          signedinUser?: { user?: string; displayName?: string };
          anonymousUser?: { displayName?: string };
          phoneUser?: { displayName?: string };
        };
        type ParticipantSession = { startTime?: string; endTime?: string };

        const aggregated = new Map<
          string,
          {
            googleUserId: string | null;
            displayName: string;
            intervals: TimeInterval[];
            joinCount: number;
            stillActive: boolean;
            latestEndMs: number | null;
          }
        >();

        const fallbackOpenEndMs = Math.min(nowMs, effectiveEndMs + 30 * 60_000);

        for (const rec of targetRecords) {
          if (!rec.name || !/^conferenceRecords\/[a-zA-Z0-9_-]+$/.test(rec.name)) continue;
          const recEndMs = rec.endTime ? Date.parse(rec.endTime) : NaN;
          const recFallbackOpenEndMs = Number.isFinite(recEndMs)
            ? Math.min(fallbackOpenEndMs, recEndMs)
            : fallbackOpenEndMs;
          let pToken = '';
          for (let page = 0; page < 10; page++) {
            const qs = new URLSearchParams({ pageSize: '100' });
            if (pToken) qs.set('pageToken', pToken);
            const pRes = await googleFetchJson<{
              participants?: MeetParticipant[];
              nextPageToken?: string;
            }>(`https://meet.googleapis.com/v2/${rec.name}/participants?${qs.toString()}`, {
              headers: { Authorization: `Bearer ${accessToken}` },
            });
            if (!pRes.ok) {
              throw new BadGatewayException(
                'Google Meet API tạm thời không phản hồi danh sách người tham gia. Vui lòng thử lại sau.',
              );
            }
            const pageParticipants = pRes.data.participants ?? [];
            if (!pageParticipants.length) break;

            // Fetch participantSessions with bounded concurrency (4)
            const intervalsPerParticipant: TimeInterval[][] = pageParticipants.map(() => []);
            await runWithConcurrency(pageParticipants, GOOGLE_CONCURRENCY, async (p, idx) => {
              const pIntervals: TimeInterval[] = [];
              if (
                p.name &&
                /^conferenceRecords\/[a-zA-Z0-9_-]+\/participants\/[a-zA-Z0-9_-]+$/.test(p.name)
              ) {
                let sToken = '';
                for (let sp = 0; sp < 5; sp++) {
                  const sqs = new URLSearchParams({ pageSize: '100' });
                  if (sToken) sqs.set('pageToken', sToken);
                  const sRes = await googleFetchJson<{
                    participantSessions?: ParticipantSession[];
                    nextPageToken?: string;
                  }>(
                    `https://meet.googleapis.com/v2/${p.name}/participantSessions?${sqs.toString()}`,
                    {
                      headers: { Authorization: `Bearer ${accessToken}` },
                    },
                  );
                  if (!sRes.ok || !sRes.data.participantSessions?.length) break;
                  for (const ps of sRes.data.participantSessions) {
                    const startMs = ps.startTime ? Date.parse(ps.startTime) : NaN;
                    const endMs = ps.endTime
                      ? Date.parse(ps.endTime)
                      : Number.isFinite(startMs)
                        ? Math.max(startMs, recFallbackOpenEndMs)
                        : NaN;
                    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
                      pIntervals.push({ startMs, endMs });
                    }
                  }
                  if (!sRes.data.nextPageToken) break;
                  sToken = sRes.data.nextPageToken;
                }
              }

              // Fallback to participant earliestStartTime / latestEndTime when participantSessions is empty
              if (pIntervals.length === 0 && p.earliestStartTime) {
                const startMs = Date.parse(p.earliestStartTime);
                const endMs = p.latestEndTime
                  ? Date.parse(p.latestEndTime)
                  : Math.max(startMs, recFallbackOpenEndMs);
                if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
                  pIntervals.push({ startMs, endMs });
                }
              }
              intervalsPerParticipant[idx] = pIntervals;
            });

            for (let idx = 0; idx < pageParticipants.length; idx++) {
              const p = pageParticipants[idx]!;
              const pIntervals = intervalsPerParticipant[idx] ?? [];
              const googleUserId = p.signedinUser?.user?.trim() || null;
              const displayName = (
                p.signedinUser?.displayName ||
                p.anonymousUser?.displayName ||
                p.phoneUser?.displayName ||
                'Người tham gia ẩn danh'
              ).trim();
              const key = googleUserId
                ? `uid:${googleUserId}`
                : `anon:${normalizeVietnameseName(displayName) || p.name || randomUUID()}`;

              const participantStillActive = !rec.endTime && !p.latestEndTime;
              const parsedLatestEnd = p.latestEndTime ? Date.parse(p.latestEndTime) : NaN;
              const existing = aggregated.get(key);
              if (existing) {
                existing.intervals.push(...pIntervals);
                existing.joinCount += Math.max(1, pIntervals.length);
                if (!existing.displayName && displayName) existing.displayName = displayName;
                if (participantStillActive) existing.stillActive = true;
                if (Number.isFinite(parsedLatestEnd)) {
                  existing.latestEndMs =
                    existing.latestEndMs === null
                      ? parsedLatestEnd
                      : Math.max(existing.latestEndMs, parsedLatestEnd);
                }
              } else {
                aggregated.set(key, {
                  googleUserId,
                  displayName,
                  intervals: pIntervals,
                  joinCount: Math.max(1, pIntervals.length),
                  stillActive: participantStillActive,
                  latestEndMs: Number.isFinite(parsedLatestEnd) ? parsedLatestEnd : null,
                });
              }
            }

            if (!pRes.data.nextPageToken) break;
            pToken = pRes.data.nextPageToken;
          }
        }

        // 3. Match Meet participants STRICTLY by verified email or pre-bound googleMeetUserId
        //    (display-name-only / unknown participants remain in `unmatched` for manual teacher review!)
        const { students, teachers } = await this.getClassRosterForAttendance(classId);
        const teacherIdSet = new Set(teachers.map((t) => t.id));
        const combinedRoster: ClassStudentCandidate[] = [
          ...teachers,
          ...students.filter((s) => !teacherIdSet.has(s.id)),
        ];

        const knownBoundIds = new Set(
          combinedRoster.map((c) => c.googleMeetUserId).filter((v): v is string => Boolean(v)),
        );
        const allGoogleUserIds = Array.from(
          new Set(
            Array.from(aggregated.values())
              .map((e) => e.googleUserId)
              .filter((id): id is string => Boolean(id)),
          ),
        );
        const hasUnboundGoogleUser = allGoogleUserIds.some((id) => !knownBoundIds.has(id));
        const { emailsByGoogleUserId, peopleApiAvailable } =
          actorId === null && !hasUnboundGoogleUser
            ? { emailsByGoogleUserId: new Map<string, string[]>(), peopleApiAvailable: true }
            : await this.resolveMeetUserEmails(accessToken, allGoogleUserIds, combinedRoster);

        const matchedByStudentId = new Map<
          string,
          {
            googleUserId: string | null;
            displayName: string;
            intervals: TimeInterval[];
            joinCount: number;
          }
        >();
        const unmatchedList: Array<{
          googleUserId: string | null;
          displayName: string;
          intervals: TimeInterval[];
          joinCount: number;
        }> = [];
        const newGoogleUserBindings = new Map<string, string>();
        let teachersJoinedCount = 0;
        let teacherStillInMeet = false;
        let latestTeacherLeftMs: number | null = null;

        for (const entry of aggregated.values()) {
          const resolvedEmails = entry.googleUserId
            ? (emailsByGoogleUserId.get(entry.googleUserId) ?? [])
            : [];
          const matchResult = matchMeetParticipantDetailed(
            entry.googleUserId,
            entry.displayName,
            combinedRoster,
            resolvedEmails,
            { allowDisplayNameFallback: false },
          );
          const matched = matchResult?.candidate ?? null;
          if (matched && teacherIdSet.has(matched.id)) {
            teachersJoinedCount++;
            if (entry.stillActive) teacherStillInMeet = true;
            if (entry.latestEndMs !== null) {
              latestTeacherLeftMs =
                latestTeacherLeftMs === null
                  ? entry.latestEndMs
                  : Math.max(latestTeacherLeftMs, entry.latestEndMs);
            }
            // ONLY auto-bind googleMeetUserId when matched via verified email (Step 1)
            if (
              matchResult?.source === 'EMAIL' &&
              entry.googleUserId &&
              !matched.googleMeetUserId
            ) {
              newGoogleUserBindings.set(matched.id, entry.googleUserId);
            }
            continue;
          }

          if (matched) {
            // ONLY auto-bind googleMeetUserId when matched via verified email (Step 1)
            if (
              matchResult?.source === 'EMAIL' &&
              entry.googleUserId &&
              !matched.googleMeetUserId
            ) {
              newGoogleUserBindings.set(matched.id, entry.googleUserId);
            }
            const prev = matchedByStudentId.get(matched.id);
            if (prev) {
              prev.intervals.push(...entry.intervals);
              prev.joinCount += entry.joinCount;
              if (!prev.googleUserId && entry.googleUserId) prev.googleUserId = entry.googleUserId;
            } else {
              matchedByStudentId.set(matched.id, {
                googleUserId: entry.googleUserId,
                displayName: entry.displayName,
                intervals: [...entry.intervals],
                joinCount: entry.joinCount,
              });
            }
          } else {
            const displayWithEmail =
              resolvedEmails.length > 0 &&
              !entry.displayName.toLowerCase().includes(resolvedEmails[0]!.toLowerCase())
                ? `${entry.displayName} (${resolvedEmails[0]!})`
                : entry.displayName;
            unmatchedList.push({
              ...entry,
              displayName: displayWithEmail,
            });
          }
        }

        // Safely persist email-verified googleMeetUserId bindings outside the attendance tx
        // (checks uniqueness + catches P2002 safely so attendance transaction can never be aborted)
        for (const [uid, gUid] of newGoogleUserBindings) {
          await this.safeBindGoogleMeetUserId(uid, gUid);
        }

        // 4. Persist attendance records transactionally (row-locked, batched createMany, 20s timeout)
        const syncedAt = new Date();
        const stats = await this.db.$transaction(
          async (tx) => {
            await tx.$queryRaw`SELECT "id" FROM "OnlineClassSession" WHERE "id" = ${sessionId} FOR NO KEY UPDATE`;

            const freshSession = await tx.onlineClassSession.findUnique({
              where: { id: sessionId },
              select: {
                endsAt: true,
                actualEndedAt: true,
                endedManually: true,
                attendanceSyncedAt: true,
              },
            });
            if (!freshSession) {
              throw new NotFoundException('Không tìm thấy buổi học trong lớp này.');
            }

            const existingRows = await tx.onlineClassAttendance.findMany({
              where: { sessionId },
            });
            const existingByUserId = new Map(
              existingRows.filter((r) => r.userId).map((r) => [r.userId!, r]),
            );

            // Clear old unmatched placeholders before re-inserting latest unmatched participants
            await tx.onlineClassAttendance.deleteMany({
              where: { sessionId, userId: null },
            });

            let presentCount = 0;
            let partialCount = 0;
            let absentCount = 0;
            let excusedCount = 0;

            const studentRowsToCreate: Prisma.OnlineClassAttendanceCreateManyInput[] = [];
            const studentRowsToUpdate: Array<{
              id: string;
              data: Prisma.OnlineClassAttendanceUpdateInput;
            }> = [];

            for (const st of students) {
              const meet = matchedByStudentId.get(st.id);
              const computed = meet
                ? computeMergedDurationSeconds(meet.intervals)
                : { durationSeconds: 0, firstJoinedMs: null, lastLeftMs: null };
              const autoStatus = computeAttendanceStatus(computed.durationSeconds, minMinutes);
              const prev = existingByUserId.get(st.id);
              const keepManual = prev?.source === 'MANUAL';
              const finalStatus = keepManual ? prev!.status : autoStatus;

              if (finalStatus === 'PRESENT') presentCount++;
              else if (finalStatus === 'PARTIAL') partialCount++;
              else if (finalStatus === 'EXCUSED') excusedCount++;
              else absentCount++;

              const preserveManualTelemetry = !meet && keepManual && Boolean(prev);
              const nextGoogleUserId =
                meet?.googleUserId ?? prev?.googleUserId ?? st.googleMeetUserId ?? null;
              const nextMeetDisplayName = meet?.displayName ?? prev?.meetDisplayName ?? '';
              const nextDurationSeconds = preserveManualTelemetry
                ? prev!.durationSeconds
                : computed.durationSeconds;
              const nextFirstJoinedAt = preserveManualTelemetry
                ? prev!.firstJoinedAt
                : computed.firstJoinedMs
                  ? new Date(computed.firstJoinedMs)
                  : null;
              const nextLastLeftAt = preserveManualTelemetry
                ? prev!.lastLeftAt
                : computed.lastLeftMs
                  ? new Date(computed.lastLeftMs)
                  : null;
              const nextJoinCount = preserveManualTelemetry
                ? prev!.joinCount
                : (meet?.joinCount ?? 0);
              const nextSource = keepManual ? 'MANUAL' : 'GOOGLE_MEET';

              if (prev) {
                const unchanged =
                  prev.googleUserId === nextGoogleUserId &&
                  prev.meetDisplayName === nextMeetDisplayName &&
                  prev.durationSeconds === nextDurationSeconds &&
                  (prev.firstJoinedAt?.getTime() ?? null) ===
                    (nextFirstJoinedAt?.getTime() ?? null) &&
                  (prev.lastLeftAt?.getTime() ?? null) === (nextLastLeftAt?.getTime() ?? null) &&
                  prev.joinCount === nextJoinCount &&
                  prev.status === finalStatus &&
                  prev.source === nextSource;
                if (!unchanged) {
                  studentRowsToUpdate.push({
                    id: prev.id,
                    data: {
                      googleUserId: nextGoogleUserId,
                      meetDisplayName: nextMeetDisplayName,
                      durationSeconds: nextDurationSeconds,
                      firstJoinedAt: nextFirstJoinedAt,
                      lastLeftAt: nextLastLeftAt,
                      joinCount: nextJoinCount,
                      status: finalStatus,
                      source: nextSource,
                    },
                  });
                }
              } else {
                studentRowsToCreate.push({
                  sessionId,
                  userId: st.id,
                  googleUserId: nextGoogleUserId,
                  meetDisplayName: nextMeetDisplayName,
                  durationSeconds: nextDurationSeconds,
                  firstJoinedAt: nextFirstJoinedAt,
                  lastLeftAt: nextLastLeftAt,
                  joinCount: nextJoinCount,
                  status: finalStatus,
                  source: nextSource,
                });
              }
            }

            if (studentRowsToCreate.length > 0) {
              await tx.onlineClassAttendance.createMany({
                data: studentRowsToCreate,
                skipDuplicates: true,
              });
            }

            for (const u of studentRowsToUpdate) {
              await tx.onlineClassAttendance.update({
                where: { id: u.id },
                data: u.data,
              });
            }

            if (unmatchedList.length > 0) {
              const unmatchedCreateData: Prisma.OnlineClassAttendanceCreateManyInput[] =
                unmatchedList.map((un) => {
                  const computed = computeMergedDurationSeconds(un.intervals);
                  const status = computeAttendanceStatus(computed.durationSeconds, minMinutes);
                  return {
                    sessionId,
                    userId: null,
                    googleUserId: un.googleUserId,
                    meetDisplayName: un.displayName,
                    durationSeconds: computed.durationSeconds,
                    firstJoinedAt: computed.firstJoinedMs ? new Date(computed.firstJoinedMs) : null,
                    lastLeftAt: computed.lastLeftMs ? new Date(computed.lastLeftMs) : null,
                    joinCount: un.joinCount,
                    status,
                    source: 'GOOGLE_MEET',
                  };
                });
              await tx.onlineClassAttendance.createMany({ data: unmatchedCreateData });
            }

            // Always persist attendance metadata
            await tx.onlineClassSession.update({
              where: { id: sessionId },
              data: {
                minAttendanceMinutes: minMinutes,
                attendanceSyncedAt: syncedAt,
              },
            });

            // Guard live presence / actualEndedAt updates with endedManually: false
            // so background syncs can NEVER resurrect a manually ended session!
            const pastScheduledEnd = nowMs > freshSession.endsAt.getTime();
            const withinOvertimeWindow = nowMs <= freshSession.endsAt.getTime() + MAX_OVERTIME_MS;
            const anyRecordStillOpen = targetRecords.some((r) => !r.endTime);
            const withinTeacherReconnectGrace =
              !freshSession.actualEndedAt &&
              anyRecordStillOpen &&
              latestTeacherLeftMs !== null &&
              nowMs - latestTeacherLeftMs < 2 * 60_000;

            let computedActualEnd: Date | null = freshSession.actualEndedAt;
            if (!freshSession.endedManually) {
              if (teacherStillInMeet && withinOvertimeWindow) {
                computedActualEnd = null;
                await tx.onlineClassSession.updateMany({
                  where: { id: sessionId, endedManually: false },
                  data: {
                    teacherInMeet: true,
                    actualEndedAt: null,
                    meetCheckedAt: syncedAt,
                  },
                });
              } else if (withinTeacherReconnectGrace) {
                await tx.onlineClassSession.updateMany({
                  where: { id: sessionId, endedManually: false },
                  data: { meetCheckedAt: syncedAt },
                });
              } else {
                computedActualEnd = freshSession.actualEndedAt
                  ? freshSession.actualEndedAt
                  : pastScheduledEnd
                    ? new Date(
                        Math.max(freshSession.endsAt.getTime(), latestTeacherLeftMs ?? nowMs),
                      )
                    : null;
                await tx.onlineClassSession.updateMany({
                  where: { id: sessionId, endedManually: false },
                  data: {
                    teacherInMeet: false,
                    meetCheckedAt: syncedAt,
                    actualEndedAt: computedActualEnd,
                  },
                });
              }
            }

            // Avoid flooding AuditLog on routine 5-minute automated live ticks; always log manual clicks,
            // the initial automated sync, and the final post-end sync.
            const shouldAuditSync =
              actorId !== null || !freshSession.attendanceSyncedAt || computedActualEnd !== null;
            if (shouldAuditSync) {
              await tx.auditLog.create({
                data: {
                  userId: actorId,
                  event: 'ADMIN_GOOGLE_MEET_ATTENDANCE_SYNCED',
                  resourceId: sessionId,
                  metadata: {
                    classId,
                    minAttendanceMinutes: minMinutes,
                    totalStudents: students.length,
                    presentCount,
                    partialCount,
                    absentCount,
                    excusedCount,
                    unmatchedCount: unmatchedList.length,
                    teachersJoinedCount,
                    automated: actorId === null,
                  },
                },
              });
            }

            return {
              totalStudents: students.length,
              presentCount,
              partialCount,
              absentCount,
              excusedCount,
              unmatchedCount: unmatchedList.length,
              teachersJoinedCount,
            };
          },
          { timeout: 20_000 },
        );

        return {
          sessionId,
          minAttendanceMinutes: minMinutes,
          attendanceSyncedAt: syncedAt.toISOString(),
          peopleApiAvailable,
          ...stats,
        };
      },
    );
  }

  /**
   * Resolves Google Meet `users/{gaiaId}` identifiers to verified email addresses using Google People API:
   * 1) Reads Contacts (`people/me/connections`) & Other Contacts (`otherContacts`) with `READ_SOURCE_TYPE_PROFILE`
   *    so Google returns each consumer Gmail account's `PROFILE` Gaia ID alongside its email.
   * 2) Syncs any missing roster emails into Google Contacts (`batchCreateContacts`) so future & current
   *    Meet participants resolve cleanly by email regardless of their Google display name.
   * 3) Falls back to `people/{gaiaId}?personFields=emailAddresses` for any still-unresolved Gaia IDs.
   */
  private async resolveMeetUserEmails(
    accessToken: string,
    googleUserIds: string[],
    roster: ClassStudentCandidate[],
  ): Promise<{ emailsByGoogleUserId: Map<string, string[]>; peopleApiAvailable: boolean }> {
    const emailsByGoogleUserId = new Map<string, string[]>();
    if (googleUserIds.length === 0) {
      return { emailsByGoogleUserId, peopleApiAvailable: true };
    }

    type PersonObj = {
      resourceName?: string;
      metadata?: { sources?: Array<{ type?: string; id?: string }> };
      emailAddresses?: Array<{
        value?: string;
        metadata?: { source?: { type?: string; id?: string } };
      }>;
    };

    const myContactEmails = new Set<string>();
    const resolvedEmailSet = new Set<string>();

    const indexPerson = (p: PersonObj, fromMyContacts = false) => {
      const emails = (p.emailAddresses ?? [])
        .map((e) => e.value?.trim().toLowerCase())
        .filter((v): v is string => Boolean(v && v.includes('@')));
      if (fromMyContacts) {
        for (const em of emails) myContactEmails.add(em);
      }

      const gaiaIds = new Set<string>();
      for (const s of p.metadata?.sources ?? []) {
        if ((s.type === 'PROFILE' || s.type === 'DOMAIN_PROFILE') && s.id) {
          gaiaIds.add(s.id.trim());
        }
      }
      for (const e of p.emailAddresses ?? []) {
        const src = e.metadata?.source;
        if ((src?.type === 'PROFILE' || src?.type === 'DOMAIN_PROFILE') && src.id) {
          gaiaIds.add(src.id.trim());
        }
      }
      if (p.resourceName?.startsWith('people/')) {
        const rawId = p.resourceName.slice('people/'.length);
        if (/^\d{15,}$/.test(rawId)) gaiaIds.add(rawId);
      }

      if (emails.length === 0 || gaiaIds.size === 0) return;
      for (const em of emails) resolvedEmailSet.add(em);
      for (const gid of gaiaIds) {
        const key = `users/${gid}`;
        const prev = emailsByGoogleUserId.get(key) ?? [];
        emailsByGoogleUserId.set(key, Array.from(new Set([...prev, ...emails])));
      }
    };

    let contactsApiOk = false;
    let otherContactsApiOk = false;
    let peopleServiceDisabled = false;

    const isServiceDisabledErr = (data: unknown): boolean => {
      const msg = (data as { error?: { message?: string } })?.error?.message ?? '';
      return /has not been used|is disabled/i.test(msg);
    };

    // Step 1: Read main Google Contacts with PROFILE sources
    let connToken = '';
    for (let page = 0; page < 5; page++) {
      const qs = new URLSearchParams({
        personFields: 'emailAddresses,metadata',
        pageSize: '500',
      });
      qs.append('sources', 'READ_SOURCE_TYPE_CONTACT');
      qs.append('sources', 'READ_SOURCE_TYPE_PROFILE');
      if (connToken) qs.set('pageToken', connToken);
      const res = await googleFetchJson<{
        connections?: PersonObj[];
        nextPageToken?: string;
        error?: { message?: string };
      }>(`https://people.googleapis.com/v1/people/me/connections?${qs.toString()}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) {
        if (res.status === 403 && isServiceDisabledErr(res.data)) peopleServiceDisabled = true;
        break;
      }
      contactsApiOk = true;
      for (const p of res.data.connections ?? []) indexPerson(p, true);
      if (!res.data.nextPageToken) break;
      connToken = res.data.nextPageToken;
    }

    // Step 2: Read Other Contacts (automatically populated from Gmail / Calendar invites)
    if (!peopleServiceDisabled) {
      let otherToken = '';
      for (let page = 0; page < 5; page++) {
        const qs = new URLSearchParams({
          readMask: 'emailAddresses,metadata',
          pageSize: '500',
        });
        qs.append('sources', 'READ_SOURCE_TYPE_CONTACT');
        qs.append('sources', 'READ_SOURCE_TYPE_PROFILE');
        if (otherToken) qs.set('pageToken', otherToken);
        const res = await googleFetchJson<{
          otherContacts?: PersonObj[];
          nextPageToken?: string;
          error?: { message?: string };
        }>(`https://people.googleapis.com/v1/otherContacts?${qs.toString()}`, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (!res.ok) {
          if (res.status === 403 && isServiceDisabledErr(res.data)) peopleServiceDisabled = true;
          break;
        }
        otherContactsApiOk = true;
        for (const p of res.data.otherContacts ?? []) indexPerson(p, false);
        if (!res.data.nextPageToken) break;
        otherToken = res.data.nextPageToken;
      }
    }

    // Step 3: If Contacts write scope is active and any roster email is neither in Contacts
    // nor yet linked to a Gaia ID, batch-create contacts so Google resolves their Gmail PROFILE Gaia ID.
    // Skip students/teachers who already have a permanent googleMeetUserId!
    if (contactsApiOk) {
      const missingContacts: Array<{ fullName: string; email: string }> = [];
      const queuedEmails = new Set<string>();
      for (const person of roster) {
        if (person.googleMeetUserId) continue;
        const emails = (person.email ?? '')
          .split(/[,;\s]+/)
          .map((e) => e.trim().toLowerCase())
          .filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
        for (const email of emails) {
          if (
            !myContactEmails.has(email) &&
            !resolvedEmailSet.has(email) &&
            !queuedEmails.has(email)
          ) {
            queuedEmails.add(email);
            missingContacts.push({ fullName: person.fullName, email });
          }
        }
      }

      // Google People API batchCreateContacts supports max 200 contacts per call (cap at 400 per sync)
      for (let offset = 0; offset < Math.min(missingContacts.length, 400); offset += 200) {
        const chunk = missingContacts.slice(offset, offset + 200);
        const batchRes = await googleFetchJson<{
          createdPeople?: Array<{ person?: PersonObj }>;
        }>('https://people.googleapis.com/v1/people:batchCreateContacts', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            readMask: 'emailAddresses,metadata',
            sources: ['READ_SOURCE_TYPE_CONTACT', 'READ_SOURCE_TYPE_PROFILE'],
            contacts: chunk.map((c) => ({
              contactPerson: {
                names: [{ givenName: c.fullName }],
                emailAddresses: [{ value: c.email }],
              },
            })),
          }),
        });
        if (batchRes.ok && batchRes.data.createdPeople?.length) {
          for (const cp of batchRes.data.createdPeople) {
            if (cp.person) indexPerson(cp.person, true);
          }
        }
      }
    }

    // Step 4: Fast batch lookup (`people:batchGet`) for connected account (`people/me`) + unresolved Meet Gaia IDs
    if (!peopleServiceDisabled) {
      const unresolvedResourceNames: string[] = ['people/me'];
      for (const gUid of googleUserIds) {
        if (emailsByGoogleUserId.has(gUid)) continue;
        const numericId = gUid.replace(/^users\//, '');
        if (/^\d{10,}$/.test(numericId)) {
          unresolvedResourceNames.push(`people/${numericId}`);
        }
      }

      for (let offset = 0; offset < unresolvedResourceNames.length; offset += 50) {
        const chunk = unresolvedResourceNames.slice(offset, offset + 50);
        const qs = new URLSearchParams({ personFields: 'emailAddresses,metadata' });
        qs.append('sources', 'READ_SOURCE_TYPE_CONTACT');
        qs.append('sources', 'READ_SOURCE_TYPE_PROFILE');
        for (const rn of chunk) qs.append('resourceNames', rn);
        const bRes = await googleFetchJson<{
          responses?: Array<{
            requestedResourceName?: string;
            httpStatusCode?: number;
            person?: PersonObj;
          }>;
          error?: { message?: string };
        }>(`https://people.googleapis.com/v1/people:batchGet?${qs.toString()}`, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (!bRes.ok) {
          if (bRes.status === 403 && isServiceDisabledErr(bRes.data)) peopleServiceDisabled = true;
          break;
        }
        for (const item of bRes.data.responses ?? []) {
          if (item.httpStatusCode === 200 && item.person) {
            const rn = item.person.resourceName || item.requestedResourceName;
            indexPerson({ ...item.person, resourceName: rn }, false);
          }
        }
      }
    }

    return {
      emailsByGoogleUserId,
      peopleApiAvailable: contactsApiOk || otherContactsApiOk,
    };
  }
}
