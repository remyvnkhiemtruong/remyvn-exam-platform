import { randomInt, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';
import { DbService } from '../common/db.service.ts';
import {
  normalizeRosterClass,
  normalizeRosterName,
  parseGradeFromClass,
} from '../common/roster-normalize.ts';
import { digest, hashPassword, token, verifyPassword } from '../common/security.ts';
import { GoogleService } from '../google/google.service.ts';
import { SecurityMonitoringService } from '../security/security-monitoring.service.ts';
import { SecurityPolicyService } from '../security/security-policy.service.ts';
import { SecurityRateLimitService } from '../security/security-rate-limit.service.ts';
import { SecurityStoreService, type SecurityDbOrTx } from '../security/security-store.service.ts';
import {
  DEVICE_COOKIE_NAME,
  clearChallengeCookie,
  generateChallengeCookieToken,
  generateDeviceToken,
  hashChallengeCookieToken,
  hashDeviceTokenForUser,
  parseBrowserAndOsFromUserAgent,
  readChallengeTokenCookie,
  readDeviceTokenCookie,
  sanitizeDeviceLabel,
  setChallengeCookie,
  setDeviceCookie,
  verifyChallengeCookieToken,
} from './device-cookie.util.ts';
import {
  buildDevicePopMessage,
  computeJwkThumbprint,
  generateDevicePopNonce,
  normalizeAndValidateDevicePublicKeyJwk,
  verifyDevicePopSignature,
  type DevicePublicKeyJwk as ValidatedDevicePublicKeyJwk,
} from './device-pop.util.ts';
import {
  buildOtpAuthUri,
  decryptTotpSecret,
  encryptTotpSecret,
  findMatchingRecoveryCodeIndex,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  verifyTotpCode,
} from './totp.util.ts';
import {
  WEBAUTHN_ALG_ES256,
  WEBAUTHN_ALG_RS256,
  WebAuthnVerificationError,
  generateWebAuthnChallenge,
  verifyWebAuthnAssertion,
  verifyWebAuthnRegistration,
  type SupportedWebAuthnAlg,
  type WebAuthnPublicKeyJwk,
} from './webauthn.util.ts';
import type {
  AuthChallengePurpose,
  AuthChallengeResponse,
  AuthLoginResponse,
  DeviceChangeQuotaSummary,
  DevicePublicKeyJwk,
  ExamTransferStatus,
  LoginNextAction,
  MfaStatusSummary,
  Mode,
  SecurityErrorCode,
  StudentEnrollmentRequestSummary,
  TrustedDeviceStatus,
  TrustedDeviceSummary,
  TrustedDeviceVerifyMethod,
  User,
} from '../../../../packages/types/src/index.ts';

export type AuthRequest = Request & {
  user: User;
  sessionId: string;
  csrfToken: string;
  deviceId?: string | null;
  isSharedDevice?: boolean;
  sessionCreatedAt?: Date;
  stepUpVerifiedAt?: Date | null;
};

export interface LoginOptions {
  sharedDevice?: boolean;
  deviceLabel?: string;
  devicePublicKeyJwk?: DevicePublicKeyJwk;
}

const MAX_SESSION_AGE_MS = 7 * 24 * 3600 * 1000;
const TRUSTED_SESSION_TTL_MS = 12 * 3600 * 1000;
const SHARED_SESSION_TTL_MS = 4 * 3600 * 1000;
const LOGIN_LOCK_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 8;
const MAX_TRACKED_ACCOUNTS = 10_000;
const WEBAUTHN_REG_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MAX_WEBAUTHN_REG_CHALLENGES = 500;

function isGoogleOAuthConfigured(): boolean {
  return Boolean(process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim());
}

function isMaintenanceMode(): boolean {
  return process.env.MAINTENANCE_MODE?.trim().toLowerCase() === 'true';
}

function isUsernameUniqueConflict(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; meta?: { target?: unknown } };
  if (e.code !== 'P2002') return false;
  const target = e.meta?.target;
  if (Array.isArray(target)) return target.includes('username');
  if (typeof target === 'string') return target.toLowerCase().includes('username');
  return false;
}

function effectiveDeadlineMs(attempt: { deadline: Date; hardDeadline?: Date | null }): number {
  return attempt.hardDeadline
    ? Math.min(attempt.deadline.getTime(), attempt.hardDeadline.getTime())
    : attempt.deadline.getTime();
}

function mapRevokedReasonToErrorCode(reason: string | null | undefined): SecurityErrorCode {
  switch (reason) {
    case 'EXAM_CONTROL_TRANSFERRED':
      return 'EXAM_CONTROL_TRANSFERRED';
    case 'DEVICE_REVOKED':
    case 'DEVICE_REPLACED':
      return 'DEVICE_REVOKED';
    case 'SESSION_TAKEOVER':
    case 'ADMIN_FORCE_LOGOUT':
    default:
      return 'SESSION_TAKEN_OVER';
  }
}

function revokedSessionMessageVi(reason: string | null | undefined): string {
  switch (reason) {
    case 'EXAM_CONTROL_TRANSFERRED':
      return 'Quyền làm bài thi đã được chuyển sang thiết bị khác theo phê duyệt của giáo viên/quản trị viên.';
    case 'SESSION_TAKEOVER':
      return 'Phiên đăng nhập này đã kết thúc do tài khoản đăng nhập và xác nhận chuyển phiên ở thiết bị khác.';
    case 'DEVICE_REVOKED':
      return 'Thiết bị này đã bị thu hồi quyền truy cập. Vui lòng đăng nhập lại.';
    case 'DEVICE_REPLACED':
      return 'Thiết bị này đã được thay thế bởi thiết bị tin cậy khác. Vui lòng đăng nhập lại.';
    case 'ADMIN_FORCE_LOGOUT':
      return 'Phiên đăng nhập đã được quản trị viên thu hồi. Vui lòng đăng nhập lại.';
    case 'PASSWORD_CHANGED':
      return 'Mật khẩu tài khoản đã được thay đổi. Vui lòng đăng nhập lại.';
    case 'LOGOUT':
      return 'Phiên đăng nhập đã kết thúc.';
    default:
      return 'Phiên đăng nhập đã kết thúc. Vui lòng đăng nhập lại.';
  }
}

function resolveWebAuthnConfig(): {
  rpId: string;
  rpName: string;
  allowedOrigins: string[];
} {
  const allowedOrigins = (process.env.WEB_ORIGIN ?? 'http://localhost:3000')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const firstOrigin = allowedOrigins[0] ?? 'http://localhost:3000';
  let derivedRpId = 'localhost';
  try {
    derivedRpId = new URL(firstOrigin).hostname;
  } catch {
    derivedRpId = 'localhost';
  }
  const rpId = process.env.WEBAUTHN_RP_ID?.trim() || derivedRpId;
  const rpName =
    process.env.WEBAUTHN_RP_NAME?.trim() ||
    process.env.NEXT_PUBLIC_PLATFORM_NAME?.trim() ||
    'Lớp Văn thầy Bảo';
  return { rpId, rpName, allowedOrigins };
}

function asMetadataObject(meta: unknown): Record<string, unknown> {
  if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
    return meta as Record<string, unknown>;
  }
  return {};
}

function toTrustedDeviceSummary(
  d: {
    id: string;
    label: string;
    browserName: string;
    osName: string;
    status: string;
    verifiedVia: string;
    isSharedDevice: boolean;
    publicKeyJwk?: unknown;
    lastIpPrefix?: string | null;
    lastSeenAt: Date;
    createdAt: Date;
    revokedAt: Date | null;
    revokedReason: string | null;
  },
  opts: { isCurrentDevice?: boolean; hasActiveSession?: boolean } = {},
): TrustedDeviceSummary {
  return {
    id: d.id,
    label: d.label || `${d.browserName || 'Trình duyệt'} trên ${d.osName || 'thiết bị'}`,
    browserName: d.browserName,
    osName: d.osName,
    status: d.status as TrustedDeviceStatus,
    verifiedVia: d.verifiedVia as TrustedDeviceVerifyMethod,
    isSharedDevice: d.isSharedDevice,
    hasPopKey: Boolean(d.publicKeyJwk),
    ...(opts.isCurrentDevice !== undefined ? { isCurrentDevice: opts.isCurrentDevice } : {}),
    ...(opts.hasActiveSession !== undefined ? { hasActiveSession: opts.hasActiveSession } : {}),
    lastIpPrefix: d.lastIpPrefix ?? null,
    lastSeenAt: d.lastSeenAt.toISOString(),
    createdAt: d.createdAt.toISOString(),
    revokedAt: d.revokedAt?.toISOString() ?? null,
    revokedReason: d.revokedReason ?? null,
  };
}

export function publicUser(u: {
  id: string;
  username: string;
  fullName: string;
  roles: string[];
  examAccess?: boolean;
  accessScope?: 'FULL' | 'CLASS_ONLY' | 'NONE';
  enrolledClassCount?: number;
  hasOnlineClassAccess?: boolean;
  enrollmentRequests?: StudentEnrollmentRequestSummary[];
  mustChangePassword?: boolean;
  mustLinkGoogle?: boolean;
  googleLinked?: boolean;
  googleEmail?: string | null;
  googleAccountId?: string | null;
  grade?: number | null;
  className?: string | null;
  dateOfBirth?: string | null;
  phone?: string | null;
  email?: string | null;
  schoolName?: string | null;
  mfaEnabled?: boolean;
  mustEnrollMfa?: boolean;
  sharedDevice?: boolean;
  currentSessionId?: string;
  currentDeviceId?: string | null;
}): User {
  const isAdmin = u.roles.includes('ADMIN');
  const linked = u.googleLinked ?? Boolean(u.googleAccountId);
  const mustLink = u.mustLinkGoogle ?? (!isAdmin && !linked && isGoogleOAuthConfigured());
  return {
    id: u.id,
    username: u.username,
    fullName: u.fullName,
    roles: u.roles,
    examAccess: u.examAccess ?? false,
    ...(u.accessScope !== undefined ? { accessScope: u.accessScope } : {}),
    ...(u.enrolledClassCount !== undefined ? { enrolledClassCount: u.enrolledClassCount } : {}),
    ...(u.hasOnlineClassAccess !== undefined
      ? { hasOnlineClassAccess: u.hasOnlineClassAccess }
      : {}),
    ...(u.enrollmentRequests !== undefined ? { enrollmentRequests: u.enrollmentRequests } : {}),
    mustChangePassword: u.mustChangePassword ?? false,
    mustLinkGoogle: mustLink,
    googleLinked: linked,
    googleEmail: u.googleEmail ?? null,
    grade: u.grade ?? null,
    className: u.className ?? null,
    dateOfBirth: u.dateOfBirth ?? null,
    phone: u.phone ?? null,
    email: u.email ?? null,
    schoolName: u.schoolName ?? null,
    ...(u.mfaEnabled !== undefined ? { mfaEnabled: u.mfaEnabled } : {}),
    ...(u.mustEnrollMfa !== undefined ? { mustEnrollMfa: u.mustEnrollMfa } : {}),
    ...(u.sharedDevice !== undefined ? { sharedDevice: u.sharedDevice } : {}),
    ...(u.currentSessionId !== undefined ? { currentSessionId: u.currentSessionId } : {}),
    ...(u.currentDeviceId !== undefined ? { currentDeviceId: u.currentDeviceId } : {}),
  };
}

type FullUserRow = Prisma.UserGetPayload<Record<string, never>>;
type ChallengeRow = Prisma.AuthChallengeGetPayload<Record<string, never>>;
type TrustedDeviceRow = Prisma.TrustedDeviceGetPayload<Record<string, never>>;

interface ProtectedActiveAttempt {
  id: string;
  mode: Mode;
  contestId: string | null;
  deadline: Date;
  hardDeadline: Date | null;
  boundDeviceId: string | null;
  boundSessionId: string | null;
  controlVersion: number;
  examTitle: string;
}

@Injectable()
export class AuthService {
  private dummyHash: Promise<string> = hashPassword(token());
  private failedLogins = new Map<string, { count: number; lockedUntil: number; lastAt: number }>();
  private webauthnRegChallenges = new Map<string, { challenge: string; exp: number }>();
  private webauthnStepUpChallenges = new Map<string, { challenge: string; exp: number }>();

  constructor(
    @Inject(DbService) private db: DbService,
    @Optional() @Inject(SecurityStoreService) private securityStore?: SecurityStoreService,
    @Optional() @Inject(SecurityPolicyService) private securityPolicy?: SecurityPolicyService,
    @Optional() @Inject(SecurityRateLimitService) private rateLimiter?: SecurityRateLimitService,
    @Optional() @Inject(GoogleService) private googleService?: GoogleService,
    @Optional()
    @Inject(SecurityMonitoringService)
    private securityMonitoring?: SecurityMonitoringService,
  ) {}

  private emitRiskSignal(params: {
    userId: string;
    signalType:
      | 'NEW_DEVICE_LOGIN'
      | 'VERIFY_FAILURE_BURST'
      | 'RAPID_DEVICE_CHANGE'
      | 'SESSION_CONFLICT'
      | 'TRANSFER_REQUEST_BURST';
    req: Pick<Request, 'ip' | 'socket'>;
    deviceId?: string | null;
    deviceLabel?: string | null;
    attemptId?: string | null;
    sessionId?: string | null;
    note?: string;
    metadata?: Record<string, unknown>;
  }) {
    if (!this.securityMonitoring) return;
    void this.securityMonitoring
      .recordAndEvaluateSignal({
        userId: params.userId,
        signalType: params.signalType,
        ip: this.getClientIp(params.req),
        ...(params.deviceId !== undefined ? { deviceId: params.deviceId } : {}),
        ...(params.deviceLabel !== undefined ? { deviceLabel: params.deviceLabel } : {}),
        ...(params.attemptId !== undefined ? { attemptId: params.attemptId } : {}),
        ...(params.sessionId !== undefined ? { sessionId: params.sessionId } : {}),
        ...(params.note ? { note: params.note } : {}),
        ...(params.metadata ? { metadata: params.metadata } : {}),
      })
      .catch(() => {});
  }

  private cookieBaseOptions(path = '/') {
    return {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax' as const,
      path,
    };
  }

  private getClientIp(req: Pick<Request, 'ip' | 'socket'>): string {
    return (req.ip || req.socket?.remoteAddress || 'unknown').trim();
  }

  private getClientIpPrefix(req: Pick<Request, 'ip' | 'socket'>): string | null {
    return this.securityPolicy?.redactIpPrefix(this.getClientIp(req)) ?? null;
  }

  private getRequestUserAgent(req: Request): string | null {
    if (typeof req.header === 'function') {
      return req.header('user-agent') ?? null;
    }
    const raw = req.headers?.['user-agent'];
    return typeof raw === 'string' ? raw : null;
  }

  private getPrimaryOrigin(req?: Request): string {
    const reqOrigin =
      req && typeof req.header === 'function' ? req.header('origin')?.trim() : undefined;
    if (reqOrigin) return reqOrigin;
    return resolveWebAuthnConfig().allowedOrigins[0] ?? 'http://localhost:3000';
  }

  private isDevicePolicyEnabled(): boolean {
    return Boolean(this.securityPolicy?.isAntiShareDevicePolicyEnabled());
  }

  private isExamLockEnabled(): boolean {
    return Boolean(this.securityPolicy?.isExamLockEnabled());
  }

  private isAdminMfaPolicyEnabled(): boolean {
    return Boolean(this.securityPolicy?.isAdminMfaEnabled());
  }

  private isRequireDevicePopEnabled(): boolean {
    return Boolean(this.securityPolicy?.isRequireDevicePopEnabled());
  }

  private getChallengeTtlMs(): number {
    return (this.securityPolicy?.getChallengeTtlSeconds() ?? 600) * 1000;
  }

  private getTransferTtlMs(): number {
    return (this.securityPolicy?.getTransferTtlSeconds() ?? 900) * 1000;
  }

  private getStepUpTtlSeconds(): number {
    return this.securityPolicy?.getStepUpTtlSeconds() ?? 900;
  }

  private async getUserMfaFlags(user: { id: string; roles: string[] }): Promise<{
    totpEnabled: boolean;
    passkeyEnabled: boolean;
    mfaEnabled: boolean;
    mustEnrollMfa: boolean;
  }> {
    if (!this.securityStore) {
      return {
        totpEnabled: false,
        passkeyEnabled: false,
        mfaEnabled: false,
        mustEnrollMfa: false,
      };
    }
    const [mfaCred, passkeys] = await Promise.all([
      this.securityStore.getMfaCredential(user.id),
      this.securityStore.listUserPasskeys(user.id),
    ]);
    const totpEnabled = mfaCred?.status === 'ACTIVE';
    const passkeyEnabled = passkeys.length > 0;
    const mfaEnabled = totpEnabled || passkeyEnabled;
    const mustEnrollMfa =
      user.roles.includes('ADMIN') && this.isAdminMfaPolicyEnabled() && !mfaEnabled;
    return { totpEnabled, passkeyEnabled, mfaEnabled, mustEnrollMfa };
  }

  private async enrichUser(
    u: {
      id: string;
      username: string;
      fullName: string;
      roles: string[];
      examAccess: boolean;
      mustChangePassword: boolean;
      googleAccountId?: string | null;
      googleEmail?: string | null;
      grade: number | null;
      className: string | null;
      dateOfBirth: string | null;
      phone: string | null;
      email: string | null;
      schoolName: string | null;
    },
    sessionContext?: {
      sessionId?: string;
      deviceId?: string | null;
      isSharedDevice?: boolean;
    },
  ): Promise<User> {
    const isStaff = u.roles.includes('ADMIN') || u.roles.includes('TEACHER');
    const securityExtras = this.securityStore
      ? await (async () => {
          const mfa = await this.getUserMfaFlags(u);
          return {
            mfaEnabled: mfa.mfaEnabled,
            mustEnrollMfa: mfa.mustEnrollMfa,
            ...(sessionContext?.isSharedDevice !== undefined
              ? { sharedDevice: sessionContext.isSharedDevice }
              : {}),
            ...(sessionContext?.sessionId !== undefined
              ? { currentSessionId: sessionContext.sessionId }
              : {}),
            ...(sessionContext?.deviceId !== undefined
              ? { currentDeviceId: sessionContext.deviceId }
              : {}),
          };
        })()
      : {};

    if (isStaff) {
      return publicUser({
        ...u,
        ...securityExtras,
        accessScope: 'FULL',
        enrolledClassCount: 0,
        hasOnlineClassAccess: true,
        enrollmentRequests: [],
      });
    }
    const [enrolledClassCount, rawRequests] = await Promise.all([
      this.db.onlineClassMember.count({
        where: { userId: u.id, onlineClass: { published: true } },
      }),
      this.db.classEnrollmentRequest.findMany({
        where: { userId: u.id },
        orderBy: { updatedAt: 'desc' },
        take: 10,
        select: {
          id: true,
          classId: true,
          status: true,
          note: true,
          createdAt: true,
          reviewedAt: true,
          onlineClass: {
            select: { id: true, title: true, subjectName: true, teacherName: true },
          },
        },
      }),
    ]);
    const enrollmentRequests: StudentEnrollmentRequestSummary[] = rawRequests.map((r) => ({
      id: r.id,
      classId: r.classId,
      status: r.status as 'PENDING' | 'APPROVED' | 'REJECTED',
      note: r.note,
      createdAt: r.createdAt.toISOString(),
      reviewedAt: r.reviewedAt?.toISOString() ?? null,
      onlineClass: r.onlineClass,
    }));

    let accessScope: 'FULL' | 'CLASS_ONLY' | 'NONE' = 'NONE';
    if (u.examAccess) {
      accessScope = 'FULL';
    } else if (enrolledClassCount > 0) {
      accessScope = 'CLASS_ONLY';
    } else {
      // Only honor explicit userId grants when student has neither examAccess nor any enrolled class.
      // Grade/className-level grants require u.examAccess || enrolledClassCount > 0.
      const directGrant = await this.db.examAccessGrant.findFirst({
        where: { userId: u.id },
        select: { id: true },
      });
      if (directGrant) accessScope = 'CLASS_ONLY';
    }

    let hasOnlineClassAccess = enrolledClassCount > 0;
    if (!hasOnlineClassAccess && u.examAccess) {
      const classOr: Prisma.OnlineClassWhereInput[] = [{ accessMode: { not: 'RESTRICTED' } }];
      if (u.grade != null) {
        classOr.push({ accessMode: 'RESTRICTED', allowedGrades: { has: u.grade } });
      }
      const trimmedClass = u.className?.trim();
      if (trimmedClass) {
        const upperClass = trimmedClass.toUpperCase();
        classOr.push({ accessMode: 'RESTRICTED', allowedClasses: { has: upperClass } });
        if (upperClass !== trimmedClass) {
          classOr.push({ accessMode: 'RESTRICTED', allowedClasses: { has: trimmedClass } });
        }
      }
      const accessibleClassCount = await this.db.onlineClass.count({
        where: { published: true, OR: classOr },
      });
      hasOnlineClassAccess = accessibleClassCount > 0;
    }

    return publicUser({
      ...u,
      ...securityExtras,
      accessScope,
      enrolledClassCount,
      hasOnlineClassAccess,
      enrollmentRequests,
    });
  }

  private checkAccountLockout(key: string) {
    const now = Date.now();
    const rec = this.failedLogins.get(key);
    if (!rec) return;
    if (rec.lockedUntil > now) {
      const mins = Math.max(1, Math.ceil((rec.lockedUntil - now) / 60000));
      throw new HttpException(
        `Tài khoản tạm khóa do nhập sai mật khẩu nhiều lần. Vui lòng thử lại sau ${mins} phút.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (now - rec.lastAt > LOGIN_LOCK_WINDOW_MS) {
      this.failedLogins.delete(key);
    }
  }

  private recordLoginFailure(key: string) {
    const now = Date.now();
    if (this.failedLogins.size >= MAX_TRACKED_ACCOUNTS) {
      // Evict stale entries to keep memory strictly bounded
      for (const [k, v] of this.failedLogins) {
        if (now - v.lastAt > LOGIN_LOCK_WINDOW_MS && v.lockedUntil <= now) {
          this.failedLogins.delete(k);
        }
      }
      if (this.failedLogins.size >= MAX_TRACKED_ACCOUNTS) {
        const firstKey = this.failedLogins.keys().next().value;
        if (firstKey !== undefined) this.failedLogins.delete(firstKey);
      }
    }
    const prev = this.failedLogins.get(key);
    const nextCount = prev && now - prev.lastAt <= LOGIN_LOCK_WINDOW_MS ? prev.count + 1 : 1;
    this.failedLogins.set(key, {
      count: nextCount,
      lockedUntil: nextCount >= LOGIN_MAX_FAILURES ? now + LOGIN_LOCK_WINDOW_MS : 0,
      lastAt: now,
    });
  }

  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
    res: Response,
    sessionContext?: {
      sessionId?: string;
      deviceId?: string | null;
      isSharedDevice?: boolean;
      stepUpVerifiedAt?: Date | null;
    },
  ) {
    if (currentPassword === newPassword) {
      throw new BadRequestException('Mật khẩu mới phải khác mật khẩu hiện tại.');
    }
    const user = await this.db.user.findUnique({ where: { id: userId } });
    if (!user || !user.active) {
      throw new UnauthorizedException('Tài khoản không hợp lệ.');
    }
    const valid = await verifyPassword(currentPassword, user.passwordHash);
    if (!valid) {
      throw new BadRequestException('Mật khẩu hiện tại không chính xác.');
    }
    const nextHash = await hashPassword(newPassword);
    const raw = token();
    const csrf = token();
    const now = new Date();
    const ttlMs = sessionContext?.isSharedDevice ? SHARED_SESSION_TTL_MS : TRUSTED_SESSION_TTL_MS;
    const updated = await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('user:' || ${userId}, 0))`;
      const row = await tx.user.update({
        where: { id: userId },
        data: { passwordHash: nextHash, mustChangePassword: false },
      });
      if (this.securityStore) {
        await tx.session.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: now, revokedReason: 'PASSWORD_CHANGED' },
        });
        await tx.authChallenge.updateMany({
          where: { userId, status: 'PENDING' },
          data: { status: 'CANCELLED' },
        });
        await tx.session.create({
          data: {
            userId,
            tokenHash: digest(raw),
            csrfToken: csrf,
            expiresAt: new Date(now.getTime() + ttlMs),
            deviceId: sessionContext?.deviceId ?? null,
            isSharedDevice: Boolean(sessionContext?.isSharedDevice),
            stepUpVerifiedAt: sessionContext?.stepUpVerifiedAt ?? null,
            lastSeenAt: now,
          },
        });
      } else {
        // Legacy path preserved 100% when SecurityStoreService is not present
        await tx.session.deleteMany({ where: { userId } });
        await tx.session.create({
          data: {
            userId,
            tokenHash: digest(raw),
            csrfToken: csrf,
            expiresAt: new Date(now.getTime() + TRUSTED_SESSION_TTL_MS),
          },
        });
      }
      await tx.auditLog.create({
        data: { userId, event: 'PASSWORD_CHANGED', resourceId: userId },
      });
      return row;
    });
    this.cookie(res, raw, ttlMs);
    return { user: await this.enrichUser(updated, sessionContext), csrfToken: csrf };
  }

  private async findProtectedActiveAttempt(
    client: SecurityDbOrTx,
    userId: string,
    opts: {
      currentDeviceId?: string | null;
      priorSessionId?: string | null;
      now?: Date;
    } = {},
  ): Promise<ProtectedActiveAttempt | null> {
    const now = opts.now ?? new Date();
    const rows = await client.examAttempt.findMany({
      where: {
        userId,
        status: 'IN_PROGRESS',
        isPreview: false,
        OR: [{ mode: 'SIMULATION' }, { contestId: { not: null } }],
      },
      include: {
        version: {
          select: {
            exam: { select: { id: true, title: true } },
          },
        },
      },
      orderBy: { startedAt: 'desc' },
    });

    for (const a of rows) {
      if (effectiveDeadlineMs(a) <= now.getTime()) continue;
      if (opts.priorSessionId && a.boundSessionId && a.boundSessionId === opts.priorSessionId) {
        continue;
      }
      if (opts.currentDeviceId && a.boundDeviceId && a.boundDeviceId === opts.currentDeviceId) {
        continue;
      }
      return {
        id: a.id,
        mode: a.mode as Mode,
        contestId: a.contestId ?? null,
        deadline: a.deadline,
        hardDeadline: a.hardDeadline ?? null,
        boundDeviceId: a.boundDeviceId ?? null,
        boundSessionId: a.boundSessionId ?? null,
        controlVersion: a.controlVersion,
        examTitle: a.version?.exam?.title ?? 'Bài thi đang diễn ra',
      };
    }
    return null;
  }

  private async hasActivePracticeAttempt(
    client: SecurityDbOrTx,
    userId: string,
    now = new Date(),
  ): Promise<boolean> {
    const rows = await client.examAttempt.findMany({
      where: {
        userId,
        status: 'IN_PROGRESS',
        isPreview: false,
        mode: 'PRACTICE',
        contestId: null,
      },
      select: { deadline: true, hardDeadline: true },
      take: 5,
    });
    return rows.some((a) => effectiveDeadlineMs(a) > now.getTime());
  }

  private async findLatestTransferForAttempt(
    challenge: ChallengeRow,
    attemptId: string,
    now = new Date(),
  ) {
    if (!this.securityStore) return null;
    if (challenge.transferRequestId) {
      const byId = await this.securityStore.getExamTransferRequestById(challenge.transferRequestId);
      if (byId && byId.userId === challenge.userId && byId.attemptId === attemptId) {
        if ((byId.status === 'PENDING' || byId.status === 'APPROVED') && byId.expiresAt <= now) {
          return { ...byId, status: 'EXPIRED' as ExamTransferStatus };
        }
        return byId;
      }
    }
    const list = await this.securityStore.listExamTransferRequests({
      userId: challenge.userId,
      attemptId,
      limit: 3,
    });
    const latest = list.find((r) => r.status !== 'CONSUMED') ?? null;
    if (
      latest &&
      (latest.status === 'PENDING' || latest.status === 'APPROVED') &&
      latest.expiresAt <= now
    ) {
      return { ...latest, status: 'EXPIRED' as ExamTransferStatus };
    }
    return latest;
  }

  private async buildAdminMfaOptions(
    userId: string,
    challenge: ChallengeRow,
  ): Promise<{
    mfaOptions: NonNullable<AuthChallengeResponse['mfaOptions']>;
    webauthnChallengeToPersist?: string;
  }> {
    if (!this.securityStore) {
      return {
        mfaOptions: { totpEnabled: false, passkeyEnabled: false, recoveryCodesRemaining: 0 },
      };
    }
    const [mfaCred, recoveryCodesRemaining, passkeys] = await Promise.all([
      this.securityStore.getMfaCredential(userId),
      this.securityStore.countRemainingRecoveryCodes(userId),
      this.securityStore.listUserPasskeys(userId),
    ]);
    const totpEnabled = mfaCred?.status === 'ACTIVE';
    const passkeyEnabled = passkeys.length > 0;
    const meta = asMetadataObject(challenge.metadata);
    let webauthnChallenge =
      typeof meta.webauthnChallenge === 'string' && meta.webauthnChallenge
        ? meta.webauthnChallenge
        : undefined;
    let webauthnChallengeToPersist: string | undefined;
    if (passkeyEnabled && !webauthnChallenge) {
      webauthnChallenge = generateWebAuthnChallenge();
      webauthnChallengeToPersist = webauthnChallenge;
    }
    const { rpId } = resolveWebAuthnConfig();
    return {
      mfaOptions: {
        totpEnabled,
        passkeyEnabled,
        recoveryCodesRemaining,
        ...(passkeyEnabled
          ? {
              webauthnChallenge,
              allowCredentials: passkeys.map((p) => ({
                id: p.credentialId,
                transports: p.transports,
              })),
              rpId,
            }
          : {}),
      },
      ...(webauthnChallengeToPersist ? { webauthnChallengeToPersist } : {}),
    };
  }

  private async evaluateChallengeStep(params: {
    user: FullUserRow;
    challenge: ChallengeRow;
    req: Request;
    res: Response;
    allowIssueSession: boolean;
  }): Promise<AuthLoginResponse> {
    if (!this.securityStore) {
      throw new BadRequestException('Hệ thống bảo mật thiết bị chưa được kích hoạt.');
    }
    const { user, req, res } = params;
    let challenge = params.challenge;
    const now = new Date();
    const isAdmin = user.roles.includes('ADMIN');
    const isStaff = isAdmin || user.roles.includes('TEACHER');
    const isStudent = !isStaff;
    const devicePolicyEnabled = this.isDevicePolicyEnabled();
    const examLockEnabled = this.isExamLockEnabled();
    const requireDevicePop = this.isRequireDevicePopEnabled();
    const meta = asMetadataObject(challenge.metadata);

    const priorCookie =
      typeof req.cookies?.exam_session === 'string' ? req.cookies.exam_session : '';
    let priorSessionId: string | null = null;
    if (priorCookie) {
      const ps = await this.db.session.findUnique({
        where: { tokenHash: digest(priorCookie) },
        select: { id: true, userId: true, revokedAt: true, expiresAt: true },
      });
      if (ps && ps.userId === user.id && ps.revokedAt === null && ps.expiresAt > now) {
        priorSessionId = ps.id;
      }
    }

    let matchedDevice: TrustedDeviceRow | null = null;
    if (challenge.matchedDeviceId) {
      const found = await this.securityStore.findDeviceById(challenge.matchedDeviceId);
      if (found && found.userId === user.id && found.status === 'ACTIVE') {
        matchedDevice = found;
      }
    } else if (!challenge.sharedDevice && challenge.deviceTokenHash) {
      const found = await this.securityStore.findDeviceByTokenHash(challenge.deviceTokenHash);
      if (found && found.userId === user.id && found.status === 'ACTIVE' && !found.isSharedDevice) {
        matchedDevice = found;
      }
    }

    const baseResponse = (
      nextAction: Exclude<LoginNextAction, 'AUTHENTICATED'>,
      extra: Partial<AuthChallengeResponse> = {},
    ): AuthChallengeResponse => ({
      status: 'CHALLENGE_REQUIRED',
      nextAction,
      challengeId: challenge.id,
      expiresAt: challenge.expiresAt.toISOString(),
      sharedDevice: challenge.sharedDevice,
      ...extra,
    });

    // -----------------------------------------------------------------------
    // Step 1: ADMIN MFA requirement (when ADMIN has active TOTP or Passkey)
    // -----------------------------------------------------------------------
    if (isAdmin && !challenge.mfaVerifiedAt) {
      const mfaFlags = await this.getUserMfaFlags(user);
      if (mfaFlags.mfaEnabled) {
        const { mfaOptions, webauthnChallengeToPersist } = await this.buildAdminMfaOptions(
          user.id,
          challenge,
        );
        if (challenge.nextAction !== 'REQUIRE_ADMIN_MFA' || webauthnChallengeToPersist) {
          const updated = await this.securityStore.updateAuthChallengeProgress({
            challengeId: challenge.id,
            userId: user.id,
            nextAction: 'REQUIRE_ADMIN_MFA',
            ...(webauthnChallengeToPersist
              ? { metadataMerge: { webauthnChallenge: webauthnChallengeToPersist } }
              : {}),
          });
          if (updated) challenge = updated;
        }
        return baseResponse('REQUIRE_ADMIN_MFA', {
          message:
            'Vui lòng nhập mã xác thực 2 bước (TOTP, Passkey hoặc mã khôi phục) để đăng nhập.',
          mfaOptions,
        });
      }
    }

    // -----------------------------------------------------------------------
    // Step 2: Trusted device recognition / Google OIDC re-verification / Device PoP
    //         (Applies to STUDENT accounts under devicePolicyEnabled)
    // -----------------------------------------------------------------------
    if (isStudent && devicePolicyEnabled) {
      if (!matchedDevice) {
        // Untrusted browser (including sharedDevice: true on a new browser) -> require Google OIDC verify
        if (!challenge.googleVerifiedAt) {
          if (!user.googleAccountId) {
            await this.securityStore.updateAuthChallengeProgress({
              challengeId: challenge.id,
              userId: user.id,
              nextAction: 'REQUIRE_ADMIN_RECOVERY',
            });
            return baseResponse('REQUIRE_ADMIN_RECOVERY', {
              errorCode: 'GOOGLE_NOT_LINKED',
              message:
                'Tài khoản chưa liên kết Google nên không thể tự xác minh thiết bị mới. Vui lòng liên hệ quản trị viên hoặc giáo viên để hỗ trợ khôi phục.',
            });
          }
          if (!isGoogleOAuthConfigured()) {
            await this.securityStore.updateAuthChallengeProgress({
              challengeId: challenge.id,
              userId: user.id,
              nextAction: 'REQUIRE_ADMIN_RECOVERY',
            });
            return baseResponse('REQUIRE_ADMIN_RECOVERY', {
              errorCode: 'GOOGLE_NOT_CONFIGURED',
              message:
                'Hệ thống xác minh Google tạm thời chưa sẵn sàng. Không thể tự tin cậy thiết bị mới; vui lòng liên hệ quản trị viên.',
            });
          }
          if (challenge.nextAction !== 'REQUIRE_GOOGLE_VERIFY') {
            const updated = await this.securityStore.updateAuthChallengeProgress({
              challengeId: challenge.id,
              userId: user.id,
              nextAction: 'REQUIRE_GOOGLE_VERIFY',
            });
            if (updated) challenge = updated;
          }
          const lastErr =
            meta.lastErrorCode === 'GOOGLE_ACCOUNT_MISMATCH'
              ? ('GOOGLE_ACCOUNT_MISMATCH' as const)
              : undefined;
          return baseResponse('REQUIRE_GOOGLE_VERIFY', {
            ...(lastErr ? { errorCode: lastErr } : {}),
            message:
              lastErr === 'GOOGLE_ACCOUNT_MISMATCH'
                ? 'Tài khoản Google bạn vừa chọn không khớp với tài khoản đã liên kết. Vui lòng chọn đúng Gmail của bạn.'
                : 'Đây là trình duyệt mới. Vui lòng xác minh lại đúng tài khoản Google đã liên kết để tiếp tục.',
          });
        }

        // Optional Device PoP check for new device submitting a public key
        if (
          requireDevicePop &&
          !challenge.sharedDevice &&
          challenge.requestedPublicKeyJwk &&
          !challenge.popVerifiedAt
        ) {
          const popNonce = challenge.popNonce || generateDevicePopNonce();
          if (challenge.popNonce !== popNonce || challenge.nextAction !== 'REQUIRE_DEVICE_POP') {
            const updated = await this.securityStore.updateAuthChallengeProgress({
              challengeId: challenge.id,
              userId: user.id,
              nextAction: 'REQUIRE_DEVICE_POP',
              popNonce,
            });
            if (updated) challenge = updated;
          }
          const popChallenge = buildDevicePopMessage({
            purpose: 'CHALLENGE_COMPLETE',
            nonce: popNonce,
            userId: user.id,
            challengeId: challenge.id,
            deviceId: '',
            origin: this.getPrimaryOrigin(req),
          });
          return baseResponse('REQUIRE_DEVICE_POP', {
            popChallenge,
            message: 'Đang xác thực khóa thiết bị an toàn...',
          });
        }
      } else if (requireDevicePop && matchedDevice.publicKeyJwk && !challenge.popVerifiedAt) {
        const popNonce = challenge.popNonce || generateDevicePopNonce();
        if (challenge.popNonce !== popNonce || challenge.nextAction !== 'REQUIRE_DEVICE_POP') {
          const updated = await this.securityStore.updateAuthChallengeProgress({
            challengeId: challenge.id,
            userId: user.id,
            nextAction: 'REQUIRE_DEVICE_POP',
            popNonce,
            matchedDeviceId: matchedDevice.id,
          });
          if (updated) challenge = updated;
        }
        const popChallenge = buildDevicePopMessage({
          purpose: 'LOGIN',
          nonce: popNonce,
          userId: user.id,
          challengeId: challenge.id,
          deviceId: matchedDevice.id,
          origin: this.getPrimaryOrigin(req),
        });
        return baseResponse('REQUIRE_DEVICE_POP', {
          popChallenge,
          message: 'Đang xác thực chữ ký khóa thiết bị...',
        });
      }
    }

    // -----------------------------------------------------------------------
    // Step 3: Active protected exam check (SIMULATION or contest IN_PROGRESS)
    //         BEFORE device replacement or session takeover -> NEVER interrupt Device A!
    // -----------------------------------------------------------------------
    let approvedTransfer: { requestId: string; attemptId: string } | null = null;
    if (examLockEnabled) {
      const protectedExam = await this.findProtectedActiveAttempt(this.db, user.id, {
        currentDeviceId: matchedDevice?.id ?? null,
        priorSessionId,
        now,
      });
      if (protectedExam) {
        const latestTransfer = await this.findLatestTransferForAttempt(
          challenge,
          protectedExam.id,
          now,
        );
        if (
          latestTransfer &&
          latestTransfer.status === 'APPROVED' &&
          latestTransfer.expiresAt > now
        ) {
          approvedTransfer = {
            requestId: latestTransfer.id,
            attemptId: protectedExam.id,
          };
        } else {
          const transferStatus: 'NONE' | ExamTransferStatus = latestTransfer
            ? (latestTransfer.status as ExamTransferStatus)
            : 'NONE';
          const errorCode: SecurityErrorCode | undefined =
            transferStatus === 'REJECTED'
              ? 'EXAM_TRANSFER_REJECTED'
              : transferStatus === 'EXPIRED'
                ? 'EXAM_TRANSFER_EXPIRED'
                : undefined;

          if (
            challenge.nextAction !== 'REQUIRE_EXAM_TRANSFER_APPROVAL' ||
            challenge.targetAttemptId !== protectedExam.id ||
            (latestTransfer && challenge.transferRequestId !== latestTransfer.id)
          ) {
            const updated = await this.securityStore.updateAuthChallengeProgress({
              challengeId: challenge.id,
              userId: user.id,
              nextAction: 'REQUIRE_EXAM_TRANSFER_APPROVAL',
              targetAttemptId: protectedExam.id,
              ...(latestTransfer ? { transferRequestId: latestTransfer.id } : {}),
            });
            if (updated) challenge = updated;
          }

          return baseResponse('REQUIRE_EXAM_TRANSFER_APPROVAL', {
            ...(errorCode ? { errorCode } : {}),
            message:
              transferStatus === 'PENDING'
                ? 'Yêu cầu chuyển máy đang chờ giáo viên lớp hoặc quản trị viên duyệt. Phiên làm bài trên máy cũ vẫn được giữ nguyên.'
                : transferStatus === 'REJECTED'
                  ? 'Yêu cầu chuyển máy trước đó đã bị từ chối. Bạn có thể gửi lại yêu cầu kèm lý do rõ ràng.'
                  : 'Tài khoản đang làm bài thi trên một thiết bị khác. Phiên làm bài cũ vẫn được bảo toàn; vui lòng gửi yêu cầu chuyển máy để giáo viên/quản trị viên duyệt.',
            activeExamTransfer: {
              attemptId: protectedExam.id,
              examTitle: protectedExam.examTitle,
              mode: protectedExam.mode,
              contestId: protectedExam.contestId,
              deadline: new Date(effectiveDeadlineMs(protectedExam)).toISOString(),
              transferRequestId: latestTransfer?.id ?? null,
              transferStatus,
              reviewNote: latestTransfer?.reviewNote || null,
              expiresAt: latestTransfer?.expiresAt?.toISOString() ?? null,
            },
          });
        }
      }
    }

    // -----------------------------------------------------------------------
    // Step 4: Trusted device limit check (maxTrustedDevices, default 2) + 2/30d quota
    //         (Applies to STUDENT new non-shared device)
    // -----------------------------------------------------------------------
    if (isStudent && devicePolicyEnabled && !challenge.sharedDevice && !matchedDevice) {
      const [activeDevices, activeSessions] = await Promise.all([
        this.securityStore.listUserDevices(user.id),
        this.securityStore.listActiveSessions({ userId: user.id, now }),
      ]);
      const activePrimary = activeDevices.filter((d) => !d.isSharedDevice);
      const maxTrusted = this.securityPolicy?.getMaxTrustedDevices() ?? 2;
      if (activePrimary.length >= maxTrusted) {
        const quotaLimit = this.securityPolicy?.getMaxSelfReplacements30d() ?? 2;
        const quotaRaw = await this.securityStore.getDeviceChangeQuotaStatus(user.id, {
          limit: quotaLimit,
          now,
        });
        const quota: DeviceChangeQuotaSummary = {
          used: quotaRaw.used,
          limit: quotaRaw.limit,
          windowDays: quotaRaw.windowDays,
          remaining: quotaRaw.remaining,
          nextAvailableAt: quotaRaw.nextAvailableAt?.toISOString() ?? null,
        };
        const activeDeviceIdsWithSession = new Set(
          activeSessions.map((s) => s.deviceId).filter((id): id is string => Boolean(id)),
        );
        const deviceSummaries = activePrimary.map((d) =>
          toTrustedDeviceSummary(d, {
            hasActiveSession: activeDeviceIdsWithSession.has(d.id),
          }),
        );

        if (quota.remaining <= 0) {
          await this.securityStore.updateAuthChallengeProgress({
            challengeId: challenge.id,
            userId: user.id,
            nextAction: 'REQUIRE_ADMIN_RECOVERY',
          });
          return baseResponse('REQUIRE_ADMIN_RECOVERY', {
            errorCode: 'DEVICE_CHANGE_QUOTA_EXCEEDED',
            message: `Bạn đã dùng hết hạn mức tự thay thế thiết bị (${quota.limit} lần trong ${quota.windowDays} ngày). Vui lòng liên hệ giáo viên hoặc quản trị viên để được hỗ trợ đặt lại thiết bị.`,
            trustedDevices: deviceSummaries,
            deviceChangeQuota: quota,
          });
        }

        if (challenge.nextAction !== 'REQUIRE_DEVICE_REPLACE') {
          const updated = await this.securityStore.updateAuthChallengeProgress({
            challengeId: challenge.id,
            userId: user.id,
            nextAction: 'REQUIRE_DEVICE_REPLACE',
          });
          if (updated) challenge = updated;
        }
        return baseResponse('REQUIRE_DEVICE_REPLACE', {
          message: `Tài khoản đã đạt giới hạn ${maxTrusted} thiết bị tin cậy. Vui lòng chọn 1 thiết bị cũ để thu hồi và thay bằng thiết bị này.`,
          trustedDevices: deviceSummaries,
          deviceChangeQuota: quota,
        });
      }
    }

    // -----------------------------------------------------------------------
    // Step 5: Active other session confirmation (when NOT in SIMULATION/contest)
    // -----------------------------------------------------------------------
    const takeoverConfirmed = meta.takeoverConfirmed === true || Boolean(approvedTransfer);
    if (!takeoverConfirmed && (devicePolicyEnabled || examLockEnabled)) {
      const activeSessions = await this.securityStore.listActiveSessions({ userId: user.id, now });
      const otherSessions = activeSessions.filter((s) => {
        if (priorSessionId && s.id === priorSessionId) return false;
        if (matchedDevice && s.deviceId === matchedDevice.id) return false;
        return true;
      });
      if (otherSessions.length > 0) {
        const latestOther = otherSessions[0]!;
        const hasPracticeAttempt = await this.hasActivePracticeAttempt(this.db, user.id, now);
        if (challenge.nextAction !== 'REQUIRE_SESSION_TAKEOVER_CONFIRM') {
          const updated = await this.securityStore.updateAuthChallengeProgress({
            challengeId: challenge.id,
            userId: user.id,
            nextAction: 'REQUIRE_SESSION_TAKEOVER_CONFIRM',
          });
          if (updated) challenge = updated;
        }
        return baseResponse('REQUIRE_SESSION_TAKEOVER_CONFIRM', {
          message:
            'Tài khoản hiện đang đăng nhập ở một thiết bị khác. Xác nhận nếu bạn muốn đăng xuất thiết bị kia và chuyển phiên sang máy này.',
          activeSessionSummary: {
            deviceLabel:
              latestOther.device?.label ||
              parseBrowserAndOsFromUserAgent(latestOther.userAgent).label,
            lastSeenAt: (latestOther.lastSeenAt ?? latestOther.createdAt).toISOString(),
            hasPracticeAttempt,
          },
        });
      }
    }

    // If caller only polled GET /challenges/:id, report ready state without issuing cookies on GET
    if (!params.allowIssueSession) {
      if (approvedTransfer) {
        const protectedExam = await this.findProtectedActiveAttempt(this.db, user.id, {
          currentDeviceId: matchedDevice?.id ?? null,
          priorSessionId,
          now,
        });
        if (protectedExam) {
          const latestTransfer = await this.findLatestTransferForAttempt(
            challenge,
            protectedExam.id,
            now,
          );
          return baseResponse('REQUIRE_EXAM_TRANSFER_APPROVAL', {
            message: 'Yêu cầu chuyển máy đã được duyệt. Nhấn tiếp tục để nhận quyền làm bài.',
            activeExamTransfer: {
              attemptId: protectedExam.id,
              examTitle: protectedExam.examTitle,
              mode: protectedExam.mode,
              contestId: protectedExam.contestId,
              deadline: new Date(effectiveDeadlineMs(protectedExam)).toISOString(),
              transferRequestId: approvedTransfer.requestId,
              transferStatus: 'APPROVED',
              reviewNote: latestTransfer?.reviewNote || null,
              expiresAt: latestTransfer?.expiresAt?.toISOString() ?? null,
            },
          });
        }
      }
      return baseResponse(
        (challenge.nextAction as Exclude<LoginNextAction, 'AUTHENTICATED'>) ||
          'REQUIRE_SESSION_TAKEOVER_CONFIRM',
        {
          message: 'Đã hoàn tất bước xác minh. Nhấn tiếp tục để hoàn tất đăng nhập.',
        },
      );
    }

    // -----------------------------------------------------------------------
    // Step 6: Atomic Session Issuance (with TOCTOU Case 3 re-check inside lock!)
    // -----------------------------------------------------------------------
    return this.finalizeChallengeAndIssueSession({
      user,
      challenge,
      matchedDevice,
      approvedTransfer,
      priorSessionId,
      priorCookie,
      req,
      res,
    });
  }

  private async finalizeChallengeAndIssueSession(params: {
    user: FullUserRow;
    challenge: ChallengeRow;
    matchedDevice: TrustedDeviceRow | null;
    approvedTransfer: { requestId: string; attemptId: string } | null;
    priorSessionId: string | null;
    priorCookie: string;
    req: Request;
    res: Response;
  }): Promise<AuthLoginResponse> {
    if (!this.securityStore) {
      throw new BadRequestException('Hệ thống bảo mật thiết bị chưa sẵn sàng.');
    }
    const { user, challenge, approvedTransfer, priorSessionId, priorCookie, req, res } = params;
    const now = new Date();
    const isAdmin = user.roles.includes('ADMIN');
    const isStaff = isAdmin || user.roles.includes('TEACHER');
    const isStudent = !isStaff;
    const devicePolicyEnabled = this.isDevicePolicyEnabled();
    const examLockEnabled = this.isExamLockEnabled();
    const maxTrustedDevices = this.securityPolicy?.getMaxTrustedDevices() ?? 2;
    const ipPrefix = this.getClientIpPrefix(req);
    const userAgent = this.getRequestUserAgent(req);
    const uaInfo = parseBrowserAndOsFromUserAgent(userAgent);
    const label = sanitizeDeviceLabel(challenge.deviceLabel) ?? uaInfo.label;

    const existingRawCookie = readDeviceTokenCookie(req);
    const candidateRawDeviceToken = existingRawCookie ?? generateDeviceToken();
    const candidateDeviceTokenHash = hashDeviceTokenForUser(user.id, candidateRawDeviceToken);

    let validatedJwk: ValidatedDevicePublicKeyJwk | null = null;
    let keyFingerprint: string | null = null;
    if (challenge.requestedPublicKeyJwk) {
      try {
        validatedJwk = normalizeAndValidateDevicePublicKeyJwk(challenge.requestedPublicKeyJwk);
        keyFingerprint = computeJwkThumbprint(validatedJwk);
      } catch {
        validatedJwk = null;
        keyFingerprint = null;
      }
    }

    const rawSession = token();
    const csrf = token();
    const sessionTtlMs = challenge.sharedDevice ? SHARED_SESSION_TTL_MS : TRUSTED_SESSION_TTL_MS;
    const expiresAt = new Date(now.getTime() + sessionTtlMs);
    const mfaVerifiedAt = challenge.mfaVerifiedAt ?? null;
    const stepUpVerifiedAt = challenge.mfaVerifiedAt ?? null;

    type DevicePlan =
      | { kind: 'EXISTING'; device: TrustedDeviceRow; cookieTokenToSet: string | null }
      | { kind: 'CREATE_NEW' }
      | { kind: 'NONE' }
      | { kind: 'LIMIT_REACHED' };

    // Step 1 helper: re-verify AuthChallenge inside the locked tx BEFORE any device or transfer write
    const assertChallengePendingInTx = async (
      tx: Prisma.TransactionClient,
    ): Promise<ChallengeRow> => {
      const fresh = await tx.authChallenge.findUnique({ where: { id: challenge.id } });
      if (
        !fresh ||
        fresh.userId !== user.id ||
        fresh.cookieTokenHash !== challenge.cookieTokenHash ||
        fresh.status !== 'PENDING' ||
        fresh.consumedAt != null ||
        fresh.expiresAt <= now ||
        fresh.attemptCount >= fresh.maxAttempts
      ) {
        throw new UnauthorizedException({
          code: 'CHALLENGE_EXPIRED',
          message:
            'Phiên xác minh đăng nhập đã hết hạn hoặc đã được sử dụng. Vui lòng đăng nhập lại.',
        });
      }
      return fresh;
    };

    // Step 2 helper: read-only device resolution & slot check inside tx (NEVER creates a device!)
    const inspectDevicePlanInTx = async (
      tx: Prisma.TransactionClient,
      freshChallenge: ChallengeRow,
    ): Promise<DevicePlan> => {
      const candidateExistingId =
        freshChallenge.matchedDeviceId ?? params.matchedDevice?.id ?? null;
      if (candidateExistingId) {
        const existing = await tx.trustedDevice.findUnique({ where: { id: candidateExistingId } });
        if (existing && existing.userId === user.id && existing.status === 'ACTIVE') {
          return { kind: 'EXISTING', device: existing, cookieTokenToSet: null };
        }
      }
      if (!isStudent || !devicePolicyEnabled || freshChallenge.sharedDevice) {
        return { kind: 'NONE' };
      }
      const byHash = await tx.trustedDevice.findUnique({
        where: { tokenHash: candidateDeviceTokenHash },
      });
      if (
        byHash &&
        byHash.userId === user.id &&
        byHash.status === 'ACTIVE' &&
        !byHash.isSharedDevice
      ) {
        return { kind: 'EXISTING', device: byHash, cookieTokenToSet: candidateRawDeviceToken };
      }
      const activePrimary = await tx.trustedDevice.findMany({
        where: { userId: user.id, status: 'ACTIVE', isSharedDevice: false },
        select: { id: true },
      });
      if (activePrimary.length >= maxTrustedDevices) {
        return { kind: 'LIMIT_REACHED' };
      }
      return { kind: 'CREATE_NEW' };
    };

    // Step 5 helper: materialize/touch TrustedDevice STRICTLY AFTER challenge & transfer CAS succeed!
    const materializeDeviceInTx = async (
      tx: Prisma.TransactionClient,
      plan: Exclude<DevicePlan, { kind: 'LIMIT_REACHED' }>,
    ): Promise<{
      device: TrustedDeviceRow | null;
      newlyCreated: boolean;
      rawDeviceTokenToSet: string | null;
    }> => {
      if (plan.kind === 'NONE') {
        return { device: null, newlyCreated: false, rawDeviceTokenToSet: null };
      }
      if (plan.kind === 'EXISTING') {
        const shouldBindJwk = !plan.device.publicKeyJwk && validatedJwk !== null;
        await tx.trustedDevice.updateMany({
          where: { id: plan.device.id, status: 'ACTIVE' },
          data: {
            lastSeenAt: now,
            ...(ipPrefix !== null ? { lastIpPrefix: ipPrefix } : {}),
            ...(shouldBindJwk
              ? {
                  publicKeyJwk: validatedJwk as unknown as Prisma.InputJsonValue,
                  keyFingerprint,
                }
              : {}),
          },
        });
        return {
          device: plan.device,
          newlyCreated: false,
          rawDeviceTokenToSet: plan.cookieTokenToSet,
        };
      }
      const created = await tx.trustedDevice.create({
        data: {
          userId: user.id,
          tokenHash: candidateDeviceTokenHash,
          label: label.slice(0, 120),
          browserName: uaInfo.browserName.slice(0, 64),
          osName: uaInfo.osName.slice(0, 64),
          ...(validatedJwk
            ? { publicKeyJwk: validatedJwk as unknown as Prisma.InputJsonValue }
            : {}),
          keyFingerprint,
          isSharedDevice: false,
          status: 'ACTIVE',
          verifiedVia: 'GOOGLE',
          lastIpPrefix: ipPrefix,
          lastSeenAt: now,
        },
      });
      await tx.auditLog.create({
        data: {
          userId: user.id,
          event: 'TRUSTED_DEVICE_REGISTERED',
          resourceId: created.id,
          metadata: { label: created.label, verifiedVia: 'GOOGLE', ipPrefix },
        },
      });
      return {
        device: created,
        newlyCreated: true,
        rawDeviceTokenToSet: candidateRawDeviceToken,
      };
    };

    // -----------------------------------------------------------------------
    // Branch A: Consuming an APPROVED ExamTransferRequest in ONE atomic transaction
    //           (Lock DAG: user -> attempt -> FOR UPDATE). Any throw rolls back 100%!
    // -----------------------------------------------------------------------
    if (approvedTransfer) {
      const transferOutcome = await this.securityStore.withUserAndAttemptLock(
        user.id,
        approvedTransfer.attemptId,
        async (tx) => {
          // 1. Validate AuthChallenge FIRST so losing concurrent requests get 401 CHALLENGE_EXPIRED
          const freshChallenge = await assertChallengePendingInTx(tx);

          // 2. Re-check ExamTransferRequest state under lock
          const transferReq = await tx.examTransferRequest.findUnique({
            where: { id: approvedTransfer.requestId },
          });
          if (
            !transferReq ||
            transferReq.userId !== user.id ||
            transferReq.attemptId !== approvedTransfer.attemptId
          ) {
            return { kind: 'REEVALUATE' as const };
          }
          if (transferReq.status === 'CONSUMED' || transferReq.consumedAt != null) {
            throw new ConflictException({
              code: 'EXAM_TRANSFER_ALREADY_USED',
              message: 'Yêu cầu chuyển máy này đã được sử dụng trước đó.',
            });
          }
          if (transferReq.status === 'REJECTED') {
            return { kind: 'REEVALUATE' as const };
          }
          if (transferReq.status === 'EXPIRED' || transferReq.expiresAt <= now) {
            if (transferReq.status === 'PENDING' || transferReq.status === 'APPROVED') {
              await tx.examTransferRequest.updateMany({
                where: { id: transferReq.id, status: { in: ['PENDING', 'APPROVED'] } },
                data: { status: 'EXPIRED' },
              });
            }
            return { kind: 'REEVALUATE' as const };
          }
          if (transferReq.status !== 'APPROVED') {
            return { kind: 'REEVALUATE' as const };
          }

          // 3. Re-check ExamAttempt (row is locked FOR UPDATE)
          const attempt = await tx.examAttempt.findFirst({
            where: { id: approvedTransfer.attemptId, userId: user.id },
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
            return { kind: 'ATTEMPT_CLOSED_FALLTHROUGH' as const };
          }

          // 4. Read-only trusted device check (does NOT write yet!)
          const devicePlan = await inspectDevicePlanInTx(tx, freshChallenge);
          if (devicePlan.kind === 'LIMIT_REACHED') {
            return { kind: 'REEVALUATE' as const };
          }

          // 5. Atomic CAS on ExamTransferRequest: APPROVED -> CONSUMED
          const casTransfer = await tx.examTransferRequest.updateMany({
            where: {
              id: transferReq.id,
              status: 'APPROVED',
              consumedAt: null,
              expiresAt: { gt: now },
            },
            data: { status: 'CONSUMED', consumedAt: now },
          });
          if (casTransfer.count === 0) {
            throw new ConflictException({
              code: 'EXAM_TRANSFER_ALREADY_USED',
              message: 'Yêu cầu chuyển máy này đã được sử dụng trước đó.',
            });
          }

          // 6. Atomic CAS on AuthChallenge: PENDING -> CONSUMED (throws & rolls back CAS #5 on race!)
          const consumed = await this.securityStore!.consumeAuthChallenge(
            {
              challengeId: freshChallenge.id,
              userId: user.id,
              expectedCookieTokenHash: challenge.cookieTokenHash,
              now,
            },
            tx,
          );
          if (!consumed.ok) {
            throw new UnauthorizedException({
              code: 'CHALLENGE_EXPIRED',
              message:
                'Phiên xác minh đăng nhập đã hết hạn hoặc đã được sử dụng. Vui lòng đăng nhập lại.',
            });
          }

          // 7. ONLY AFTER BOTH CAS SUCCEED: create/touch TrustedDevice inside the SAME tx!
          const { device, newlyCreated, rawDeviceTokenToSet } = await materializeDeviceInTx(
            tx,
            devicePlan,
          );
          const boundDeviceId = device?.id ?? null;

          if (boundDeviceId) {
            await tx.examTransferRequest.updateMany({
              where: { id: transferReq.id },
              data: { targetDeviceId: boundDeviceId },
            });
            await tx.authChallenge.updateMany({
              where: { id: freshChallenge.id },
              data: { matchedDeviceId: boundDeviceId },
            });
          }

          // 8. Soft-revoke old exam session(s), issue new session, and transfer ExamAttempt control atomically
          if (priorCookie) {
            await tx.session.updateMany({
              where: { tokenHash: digest(priorCookie), revokedAt: null },
              data: { revokedAt: now, revokedReason: 'EXAM_CONTROL_TRANSFERRED' },
            });
          }
          await tx.session.updateMany({
            where: { userId: user.id, revokedAt: null },
            data: { revokedAt: now, revokedReason: 'EXAM_CONTROL_TRANSFERRED' },
          });

          const createdSession = await tx.session.create({
            data: {
              userId: user.id,
              tokenHash: digest(rawSession),
              csrfToken: csrf,
              expiresAt,
              deviceId: boundDeviceId,
              isSharedDevice: freshChallenge.sharedDevice,
              mfaVerifiedAt,
              stepUpVerifiedAt,
              lastSeenAt: now,
              ipPrefix,
              userAgent: userAgent ? userAgent.slice(0, 200) : null,
            },
          });

          const updatedAttempt = await tx.examAttempt.update({
            where: { id: attempt.id },
            data: {
              boundDeviceId,
              boundSessionId: createdSession.id,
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
            },
          });

          await tx.auditLog.create({
            data: {
              userId: user.id,
              event: 'EXAM_CONTROL_TRANSFERRED',
              resourceId: attempt.id,
              metadata: {
                requestId: transferReq.id,
                previousSessionId: attempt.boundSessionId ?? transferReq.fromSessionId ?? null,
                previousDeviceId: attempt.boundDeviceId ?? transferReq.fromDeviceId ?? null,
                boundSessionId: updatedAttempt.boundSessionId,
                boundDeviceId: updatedAttempt.boundDeviceId,
                controlVersion: updatedAttempt.controlVersion,
                transferCount: updatedAttempt.transferCount,
                sharedDevice: freshChallenge.sharedDevice,
                ipPrefix,
              },
            },
          });

          return {
            kind: 'TRANSFERRED' as const,
            session: createdSession,
            device,
            newlyCreatedDevice: newlyCreated,
            rawDeviceTokenToSet,
          };
        },
        { lockAttemptRow: true },
      );

      if (transferOutcome.kind === 'REEVALUATE') {
        const latestChallenge =
          (await this.securityStore.findAuthChallengeById(challenge.id)) ?? challenge;
        return this.evaluateChallengeStep({
          user,
          challenge: latestChallenge,
          req,
          res,
          allowIssueSession: false,
        });
      }

      if (transferOutcome.kind === 'TRANSFERRED') {
        if (transferOutcome.newlyCreatedDevice && transferOutcome.device) {
          this.emitRiskSignal({
            userId: user.id,
            signalType: 'NEW_DEVICE_LOGIN',
            req,
            deviceId: transferOutcome.device.id,
            deviceLabel: transferOutcome.device.label,
            metadata: { verifiedVia: 'GOOGLE' },
          });
        }
        this.cookie(res, rawSession, sessionTtlMs);
        if (!challenge.sharedDevice && transferOutcome.rawDeviceTokenToSet) {
          setDeviceCookie(res, transferOutcome.rawDeviceTokenToSet);
        }
        clearChallengeCookie(res);
        const enriched = await this.enrichUser(user, {
          sessionId: transferOutcome.session.id,
          deviceId: transferOutcome.device?.id ?? null,
          isSharedDevice: challenge.sharedDevice,
        });
        return {
          status: 'AUTHENTICATED',
          nextAction: 'AUTHENTICATED',
          user: enriched,
          csrfToken: csrf,
          sessionId: transferOutcome.session.id,
          deviceId: transferOutcome.device?.id ?? null,
          sharedDevice: challenge.sharedDevice,
          mustEnrollMfa: enriched.mustEnrollMfa ?? false,
        };
      }
      // ATTEMPT_CLOSED_FALLTHROUGH -> exam finished right before transfer -> proceed to Branch B
    }

    // -----------------------------------------------------------------------
    // Branch B: Standard / Takeover atomic session issuance in ONE transaction
    //           (Challenge check + TOCTOU Case 3 + slot check + Challenge CAS + TrustedDevice + Session)
    // -----------------------------------------------------------------------
    const atomicOutcome = await this.securityStore.withUserLock(user.id, async (tx) => {
      // 1. Validate AuthChallenge FIRST so losing concurrent requests immediately get 401 CHALLENGE_EXPIRED
      const freshChallenge = await assertChallengePendingInTx(tx);

      // 2. Read-only device plan & slot check (NO DB writes yet!)
      const devicePlan = await inspectDevicePlanInTx(tx, freshChallenge);
      const existingDeviceId = devicePlan.kind === 'EXISTING' ? devicePlan.device.id : null;

      // 3. CRITICAL CASE 3 TOCTOU GUARD:
      // Re-check inside user advisory lock that Device A did NOT start a SIMULATION/contest
      // while Device B was completing Google OIDC / takeover confirmation!
      if (examLockEnabled) {
        const raceProtectedExam = await this.findProtectedActiveAttempt(tx, user.id, {
          currentDeviceId: existingDeviceId,
          priorSessionId,
          now,
        });
        if (raceProtectedExam) {
          await tx.authChallenge.updateMany({
            where: { id: freshChallenge.id, userId: user.id, status: 'PENDING' },
            data: {
              nextAction: 'REQUIRE_EXAM_TRANSFER_APPROVAL',
              targetAttemptId: raceProtectedExam.id,
            },
          });
          return {
            kind: 'EXAM_STARTED_RACE' as const,
            activeExam: raceProtectedExam,
          };
        }
      }

      if (devicePlan.kind === 'LIMIT_REACHED') {
        return { kind: 'DEVICE_LIMIT_REACHED' as const };
      }

      // 4. Single-use atomic CAS on AuthChallenge: PENDING -> CONSUMED (throws on race!)
      const consumed = await this.securityStore!.consumeAuthChallenge(
        {
          challengeId: freshChallenge.id,
          userId: user.id,
          expectedCookieTokenHash: challenge.cookieTokenHash,
          now,
        },
        tx,
      );
      if (!consumed.ok) {
        throw new UnauthorizedException({
          code: 'CHALLENGE_EXPIRED',
          message:
            'Phiên xác minh đăng nhập đã hết hạn hoặc đã được sử dụng. Vui lòng đăng nhập lại.',
        });
      }

      // 5. ONLY AFTER CHALLENGE CAS SUCCEEDS: create/touch TrustedDevice inside the SAME tx!
      const { device, newlyCreated, rawDeviceTokenToSet } = await materializeDeviceInTx(
        tx,
        devicePlan,
      );
      if (device) {
        await tx.authChallenge.updateMany({
          where: { id: freshChallenge.id },
          data: { matchedDeviceId: device.id },
        });
      }

      // 6. Soft-revoke prior & other active sessions and create new Session atomically
      if (priorCookie) {
        await tx.session.updateMany({
          where: { tokenHash: digest(priorCookie), revokedAt: null },
          data: { revokedAt: now, revokedReason: 'SESSION_TAKEOVER' },
        });
      }
      const revoked = await tx.session.updateMany({
        where: { userId: user.id, revokedAt: null, expiresAt: { gt: now } },
        data: { revokedAt: now, revokedReason: 'SESSION_TAKEOVER' },
      });

      const createdSession = await tx.session.create({
        data: {
          userId: user.id,
          tokenHash: digest(rawSession),
          csrfToken: csrf,
          expiresAt,
          deviceId: device?.id ?? null,
          isSharedDevice: freshChallenge.sharedDevice,
          mfaVerifiedAt,
          stepUpVerifiedAt,
          lastSeenAt: now,
          ipPrefix,
          userAgent: userAgent ? userAgent.slice(0, 200) : null,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          event: revoked.count > 0 ? 'SESSION_TAKEOVER_CONFIRMED' : 'LOGIN',
          resourceId: createdSession.id,
          metadata: {
            deviceId: device?.id ?? null,
            sharedDevice: freshChallenge.sharedDevice,
            revokedSessionCount: revoked.count,
            ipPrefix,
          },
        },
      });

      return {
        kind: 'CREATED' as const,
        session: createdSession,
        device,
        newlyCreatedDevice: newlyCreated,
        rawDeviceTokenToSet,
      };
    });

    if (atomicOutcome.kind === 'DEVICE_LIMIT_REACHED') {
      const latestChallenge =
        (await this.securityStore.findAuthChallengeById(challenge.id)) ?? challenge;
      return this.evaluateChallengeStep({
        user,
        challenge: latestChallenge,
        req,
        res,
        allowIssueSession: false,
      });
    }

    if (atomicOutcome.kind === 'EXAM_STARTED_RACE') {
      // Device A just started a protected exam -> keep Device A alive, transition Device B to transfer approval!
      const freshChallenge =
        (await this.securityStore.findAuthChallengeById(challenge.id)) ?? challenge;
      return {
        status: 'CHALLENGE_REQUIRED',
        nextAction: 'REQUIRE_EXAM_TRANSFER_APPROVAL',
        challengeId: freshChallenge.id,
        expiresAt: freshChallenge.expiresAt.toISOString(),
        sharedDevice: freshChallenge.sharedDevice,
        message:
          'Tài khoản vừa bắt đầu bài thi trên thiết bị khác. Phiên làm bài trên máy cũ vẫn được bảo toàn; vui lòng gửi yêu cầu chuyển máy để giáo viên/quản trị viên duyệt.',
        activeExamTransfer: {
          attemptId: atomicOutcome.activeExam.id,
          examTitle: atomicOutcome.activeExam.examTitle,
          mode: atomicOutcome.activeExam.mode,
          contestId: atomicOutcome.activeExam.contestId,
          deadline: new Date(effectiveDeadlineMs(atomicOutcome.activeExam)).toISOString(),
          transferRequestId: null,
          transferStatus: 'NONE',
          reviewNote: null,
          expiresAt: null,
        },
      };
    }

    if (atomicOutcome.newlyCreatedDevice && atomicOutcome.device) {
      this.emitRiskSignal({
        userId: user.id,
        signalType: 'NEW_DEVICE_LOGIN',
        req,
        deviceId: atomicOutcome.device.id,
        deviceLabel: atomicOutcome.device.label,
        metadata: { verifiedVia: 'GOOGLE' },
      });
    }
    this.cookie(res, rawSession, sessionTtlMs);
    if (!challenge.sharedDevice && atomicOutcome.rawDeviceTokenToSet) {
      setDeviceCookie(res, atomicOutcome.rawDeviceTokenToSet);
    }
    clearChallengeCookie(res);
    const enriched = await this.enrichUser(user, {
      sessionId: atomicOutcome.session.id,
      deviceId: atomicOutcome.device?.id ?? null,
      isSharedDevice: challenge.sharedDevice,
    });
    return {
      status: 'AUTHENTICATED',
      nextAction: 'AUTHENTICATED',
      user: enriched,
      csrfToken: csrf,
      sessionId: atomicOutcome.session.id,
      deviceId: atomicOutcome.device?.id ?? null,
      sharedDevice: challenge.sharedDevice,
      mustEnrollMfa: enriched.mustEnrollMfa ?? false,
    };
  }

  async login(
    username: string,
    password: string,
    req: Request,
    res: Response,
    options: LoginOptions = {},
  ): Promise<AuthLoginResponse> {
    const trimmed = username.trim();
    const clientIp = this.getClientIp(req);
    const lockKey = `${clientIp}:${trimmed.toLowerCase()}`;
    this.checkAccountLockout(lockKey);

    const user = await this.db.user.findFirst({
      where: { username: { equals: trimmed, mode: 'insensitive' } },
    });
    const valid = await verifyPassword(password, user?.passwordHash ?? (await this.dummyHash));
    if (!user?.active || !valid) {
      this.recordLoginFailure(lockKey);
      if (user) {
        await this.db.auditLog
          .create({ data: { userId: user.id, event: 'LOGIN_FAILED' } })
          .catch(() => {});
      }
      throw new UnauthorizedException('Tên đăng nhập hoặc mật khẩu chưa đúng.');
    }
    this.failedLogins.delete(lockKey);

    const isAdmin = user.roles.includes('ADMIN');
    const isStaff = isAdmin || user.roles.includes('TEACHER');
    if ((await this.getMaintenanceMode()) && !isStaff) {
      throw new HttpException(
        'Hệ thống đang thực hiện cập nhật. Tạm thời khóa đăng nhập dành cho học sinh, vui lòng quay lại sau.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    const devicePolicyEnabled = this.isDevicePolicyEnabled();
    const examLockEnabled = this.isExamLockEnabled();
    const adminMfaEnabled = this.isAdminMfaPolicyEnabled();

    let adminHasEnrolledMfa = false;
    if (this.securityStore && isAdmin) {
      const flags = await this.getUserMfaFlags(user);
      adminHasEnrolledMfa = flags.mfaEnabled;
    }

    const anySecurityFlowEnabled =
      Boolean(this.securityStore) &&
      (devicePolicyEnabled || examLockEnabled || adminMfaEnabled || adminHasEnrolledMfa);

    // 100% backward-compatible legacy login path when all anti-share flags are OFF
    if (!anySecurityFlowEnabled || !this.securityStore) {
      const priorCookie =
        typeof req.cookies?.exam_session === 'string' ? req.cookies.exam_session : '';
      const raw = token();
      const csrf = token();
      let createdSessionId: string | undefined;
      await this.db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('user:' || ${user.id}, 0))`;
        if (priorCookie) {
          await tx.session.deleteMany({ where: { tokenHash: digest(priorCookie) } });
        }
        await tx.session.deleteMany({ where: { userId: user.id } });
        const created = await tx.session.create({
          data: {
            userId: user.id,
            tokenHash: digest(raw),
            csrfToken: csrf,
            expiresAt: new Date(Date.now() + TRUSTED_SESSION_TTL_MS),
          },
        });
        createdSessionId = created?.id;
        await tx.auditLog.create({ data: { userId: user.id, event: 'LOGIN' } });
      });
      this.cookie(res, raw);
      return {
        status: 'AUTHENTICATED',
        nextAction: 'AUTHENTICATED',
        user: await this.enrichUser(user),
        csrfToken: csrf,
        ...(createdSessionId ? { sessionId: createdSessionId } : {}),
        deviceId: null,
        sharedDevice: false,
      };
    }

    // Validate optional devicePublicKeyJwk upfront
    let validatedPublicKeyJwk: ValidatedDevicePublicKeyJwk | null = null;
    if (options.devicePublicKeyJwk) {
      try {
        validatedPublicKeyJwk = normalizeAndValidateDevicePublicKeyJwk(options.devicePublicKeyJwk);
      } catch (err) {
        throw new BadRequestException(
          err instanceof Error ? err.message : 'Khóa công khai thiết bị không hợp lệ.',
        );
      }
    }

    const now = new Date();
    const sharedDevice = Boolean(options.sharedDevice);
    const userAgent = this.getRequestUserAgent(req);
    const uaInfo = parseBrowserAndOsFromUserAgent(userAgent);
    const deviceLabel = sanitizeDeviceLabel(options.deviceLabel) ?? uaInfo.label;
    const ipPrefix = this.getClientIpPrefix(req);
    const priorCookie =
      typeof req.cookies?.exam_session === 'string' ? req.cookies.exam_session : '';

    // Resolve prior session on same browser (if any)
    let priorSessionId: string | null = null;
    if (priorCookie) {
      const ps = await this.db.session.findUnique({
        where: { tokenHash: digest(priorCookie) },
        select: { id: true, userId: true, revokedAt: true, expiresAt: true },
      });
      if (ps && ps.userId === user.id && ps.revokedAt === null && ps.expiresAt > now) {
        priorSessionId = ps.id;
      }
    }

    // Onboarding exception: account that must change password or link Google for first time
    // (ONLY if they have zero active protected exams, zero other active sessions, and zero primary trusted devices!)
    if (user.mustChangePassword || (!isAdmin && !user.googleAccountId)) {
      const [activeExam, otherSessions, existingDevices] = await Promise.all([
        examLockEnabled
          ? this.findProtectedActiveAttempt(this.db, user.id, { priorSessionId, now })
          : Promise.resolve(null),
        this.securityStore.listActiveSessions({ userId: user.id, now }),
        this.securityStore.listUserDevices(user.id),
      ]);
      const hasOtherActiveSession = otherSessions.some((s) => s.id !== priorSessionId);
      const hasPrimaryDevice = existingDevices.some((d) => !d.isSharedDevice);
      if (!activeExam && !hasOtherActiveSession && !hasPrimaryDevice) {
        const raw = token();
        const csrf = token();
        const ttlMs = sharedDevice ? SHARED_SESSION_TTL_MS : TRUSTED_SESSION_TTL_MS;
        const created = await this.securityStore.createSessionAtomic({
          userId: user.id,
          tokenHash: digest(raw),
          csrfToken: csrf,
          expiresAt: new Date(now.getTime() + ttlMs),
          deviceId: null,
          isSharedDevice: sharedDevice,
          ipPrefix,
          userAgent,
          priorCookieTokenHash: priorCookie ? digest(priorCookie) : null,
          revokeOtherSessions: true,
          revokeReason: 'SESSION_TAKEOVER',
          blockIfActiveExam: false,
          now,
        });
        if (created.status === 'CREATED') {
          await this.db.auditLog
            .create({
              data: {
                userId: user.id,
                event: 'LOGIN',
                resourceId: created.session.id,
                metadata: { onboarding: true, sharedDevice, ipPrefix },
              },
            })
            .catch(() => {});
          this.cookie(res, raw, ttlMs);
          const enriched = await this.enrichUser(user, {
            sessionId: created.session.id,
            deviceId: null,
            isSharedDevice: sharedDevice,
          });
          return {
            status: 'AUTHENTICATED',
            nextAction: 'AUTHENTICATED',
            user: enriched,
            csrfToken: csrf,
            sessionId: created.session.id,
            deviceId: null,
            sharedDevice,
            mustEnrollMfa: enriched.mustEnrollMfa ?? false,
          };
        }
      }
    }

    // Lookup trusted device from HTTP-only exam_device cookie (per-user SHA-256 hash)
    const rawDeviceCookie = readDeviceTokenCookie(req);
    const deviceTokenHash =
      !sharedDevice && rawDeviceCookie ? hashDeviceTokenForUser(user.id, rawDeviceCookie) : null;
    let matchedDevice: TrustedDeviceRow | null = null;
    if (deviceTokenHash) {
      const found = await this.securityStore.findDeviceByTokenHash(deviceTokenHash);
      if (found && found.userId === user.id && found.status === 'ACTIVE' && !found.isSharedDevice) {
        matchedDevice = found;
      }
    }

    // Fast-path check: can we authenticate directly without leaving an open AuthChallenge?
    const needsAdminMfa = isAdmin && adminHasEnrolledMfa;
    const needsStudentGoogleVerify = !isStaff && devicePolicyEnabled && !matchedDevice;
    const needsPop =
      !isStaff &&
      devicePolicyEnabled &&
      this.isRequireDevicePopEnabled() &&
      Boolean(matchedDevice?.publicKeyJwk);

    if (!needsAdminMfa && !needsStudentGoogleVerify && !needsPop) {
      const rawSession = token();
      const csrf = token();
      const ttlMs = sharedDevice ? SHARED_SESSION_TTL_MS : TRUSTED_SESSION_TTL_MS;
      const fastPath = await this.securityStore.withUserLock(user.id, async (tx) => {
        if (examLockEnabled) {
          const activeExam = await this.findProtectedActiveAttempt(tx, user.id, {
            currentDeviceId: matchedDevice?.id ?? null,
            priorSessionId,
            now,
          });
          if (activeExam) {
            return {
              kind: 'NEEDS_CHALLENGE' as const,
              purpose: 'EXAM_TRANSFER' as AuthChallengePurpose,
            };
          }
        }
        const activeSessions = await this.securityStore!.listActiveSessions(
          { userId: user.id, now },
          tx,
        );
        const otherSessions = activeSessions.filter((s) => {
          if (priorSessionId && s.id === priorSessionId) return false;
          if (matchedDevice && s.deviceId === matchedDevice.id) return false;
          return true;
        });
        if (otherSessions.length > 0 && (devicePolicyEnabled || examLockEnabled)) {
          return {
            kind: 'NEEDS_CHALLENGE' as const,
            purpose: 'SESSION_TAKEOVER' as AuthChallengePurpose,
          };
        }

        if (priorCookie) {
          await tx.session.updateMany({
            where: { tokenHash: digest(priorCookie), revokedAt: null },
            data: { revokedAt: now, revokedReason: 'SESSION_TAKEOVER' },
          });
        }
        await tx.session.updateMany({
          where: { userId: user.id, revokedAt: null, expiresAt: { gt: now } },
          data: { revokedAt: now, revokedReason: 'SESSION_TAKEOVER' },
        });
        const session = await tx.session.create({
          data: {
            userId: user.id,
            tokenHash: digest(rawSession),
            csrfToken: csrf,
            expiresAt: new Date(now.getTime() + ttlMs),
            deviceId: matchedDevice?.id ?? null,
            isSharedDevice: sharedDevice,
            lastSeenAt: now,
            ipPrefix,
            userAgent: userAgent ? userAgent.slice(0, 200) : null,
          },
        });
        if (matchedDevice && examLockEnabled) {
          await tx.examAttempt.updateMany({
            where: {
              userId: user.id,
              status: 'IN_PROGRESS',
              boundDeviceId: matchedDevice.id,
            },
            data: { boundSessionId: session.id, lastHeartbeatAt: now },
          });
        }
        await tx.auditLog.create({
          data: {
            userId: user.id,
            event: 'LOGIN',
            resourceId: session.id,
            metadata: { deviceId: matchedDevice?.id ?? null, sharedDevice, ipPrefix },
          },
        });
        return { kind: 'AUTHENTICATED' as const, session };
      });

      if (fastPath.kind === 'AUTHENTICATED') {
        if (matchedDevice) {
          let jwkPatch: {
            publicKeyJwk?: ValidatedDevicePublicKeyJwk;
            keyFingerprint?: string;
          } = {};
          if (!matchedDevice.publicKeyJwk && validatedPublicKeyJwk) {
            jwkPatch = {
              publicKeyJwk: validatedPublicKeyJwk,
              keyFingerprint: computeJwkThumbprint(validatedPublicKeyJwk),
            };
          }
          await this.securityStore
            .touchTrustedDevice(matchedDevice.id, { now, ipPrefix, ...jwkPatch })
            .catch(() => {});
        }
        this.cookie(res, rawSession, ttlMs);
        const enriched = await this.enrichUser(user, {
          sessionId: fastPath.session.id,
          deviceId: matchedDevice?.id ?? null,
          isSharedDevice: sharedDevice,
        });
        return {
          status: 'AUTHENTICATED',
          nextAction: 'AUTHENTICATED',
          user: enriched,
          csrfToken: csrf,
          sessionId: fastPath.session.id,
          deviceId: matchedDevice?.id ?? null,
          sharedDevice,
          mustEnrollMfa: enriched.mustEnrollMfa ?? false,
        };
      }
    }

    // Create a pending AuthChallenge (DO NOT issue exam_session cookie yet!)
    const rawChallengeCookie = generateChallengeCookieToken();
    const cookieTokenHash = hashChallengeCookieToken(rawChallengeCookie);
    const purpose: AuthChallengePurpose = needsAdminMfa
      ? 'ADMIN_MFA'
      : needsStudentGoogleVerify || needsPop
        ? 'DEVICE_VERIFY'
        : 'SESSION_TAKEOVER';
    const ttlMs = this.getChallengeTtlMs();

    const challenge = await this.securityStore.createAuthChallenge({
      userId: user.id,
      purpose,
      cookieTokenHash,
      deviceTokenHash,
      deviceLabel,
      sharedDevice,
      requestedPublicKeyJwk: validatedPublicKeyJwk,
      matchedDeviceId: matchedDevice?.id ?? null,
      ipPrefix,
      ttlMs,
      cancelExistingSamePurpose: false,
      now,
    });

    setChallengeCookie(res, rawChallengeCookie, ttlMs);

    if (purpose === 'DEVICE_VERIFY' && !matchedDevice) {
      this.emitRiskSignal({
        userId: user.id,
        signalType: 'NEW_DEVICE_LOGIN',
        req,
        deviceLabel,
        metadata: { sharedDevice, challengeId: challenge.id },
      });
    }

    return this.evaluateChallengeStep({
      user,
      challenge,
      req,
      res,
      allowIssueSession: true,
    });
  }

  // =========================================================================
  // Auth Challenge Endpoints Logic
  // =========================================================================

  private async loadValidatedChallenge(
    challengeId: string,
    req: Request,
  ): Promise<{ challenge: ChallengeRow; user: FullUserRow }> {
    if (!this.securityStore) {
      throw new BadRequestException('Hệ thống xác minh thiết bị chưa được kích hoạt.');
    }
    const rawCookie = readChallengeTokenCookie(req);
    const challenge = await this.securityStore.findAuthChallengeById(challengeId);
    if (!challenge || !verifyChallengeCookieToken(rawCookie, challenge.cookieTokenHash)) {
      throw new UnauthorizedException({
        code: 'CHALLENGE_EXPIRED',
        message: 'Phiên xác minh đăng nhập không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.',
      });
    }
    if (challenge.status === 'LOCKED' || challenge.attemptCount >= challenge.maxAttempts) {
      throw new HttpException(
        {
          code: 'CHALLENGE_EXPIRED',
          message: 'Phiên xác minh đã bị khóa do thử sai quá nhiều lần. Vui lòng đăng nhập lại.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (challenge.status !== 'PENDING' || challenge.expiresAt.getTime() <= Date.now()) {
      throw new UnauthorizedException({
        code: 'CHALLENGE_EXPIRED',
        message:
          'Phiên xác minh đăng nhập đã hết hạn hoặc đã được sử dụng. Vui lòng đăng nhập lại.',
      });
    }
    const user = await this.db.user.findUnique({ where: { id: challenge.userId } });
    if (!user || !user.active) {
      throw new UnauthorizedException('Tài khoản không hợp lệ hoặc đã bị khóa.');
    }
    const isStaff = user.roles.includes('ADMIN') || user.roles.includes('TEACHER');
    if ((await this.getMaintenanceMode()) && !isStaff) {
      throw new HttpException(
        'Hệ thống đang thực hiện cập nhật. Tạm thời khóa đăng nhập dành cho học sinh, vui lòng quay lại sau.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return { challenge, user };
  }

  async getChallengeStatus(
    challengeId: string,
    req: Request,
    res: Response,
  ): Promise<AuthLoginResponse> {
    const { challenge, user } = await this.loadValidatedChallenge(challengeId, req);
    return this.evaluateChallengeStep({
      user,
      challenge,
      req,
      res,
      allowIssueSession: false,
    });
  }

  async buildGoogleChallengeVerifyUrl(
    challengeId: string,
    req: Request,
    res: Response,
    nextPath?: string,
  ): Promise<{ url: string }> {
    const { challenge, user } = await this.loadValidatedChallenge(challengeId, req);
    await this.rateLimiter?.enforce({
      scope: 'auth_google_verify_url',
      userId: user.id,
      ip: this.getClientIp(req),
      accountLimit: 12,
      prefixLimit: 60,
      windowSeconds: 300,
    });
    if (!this.googleService) {
      throw new BadRequestException({
        code: 'GOOGLE_NOT_CONFIGURED',
        message: 'Dịch vụ xác minh Google hiện không khả dụng.',
      });
    }
    const { url } = await this.googleService.buildChallengeVerifyUrl({
      userId: user.id,
      challengeId: challenge.id,
      challengeCookieHash: challenge.cookieTokenHash,
      nextPath,
      res,
    });
    return { url };
  }

  async submitChallengeDevicePop(
    challengeId: string,
    input: { signature: string; publicKeyJwk?: DevicePublicKeyJwk },
    req: Request,
    res: Response,
  ): Promise<AuthLoginResponse> {
    const { challenge, user } = await this.loadValidatedChallenge(challengeId, req);
    await this.rateLimiter?.enforce({
      scope: 'auth_device_pop',
      userId: user.id,
      ip: this.getClientIp(req),
      accountLimit: 15,
      prefixLimit: 80,
      windowSeconds: 300,
    });

    if (!challenge.popNonce) {
      throw new BadRequestException({
        code: 'DEVICE_POP_INVALID',
        message: 'Phiên xác minh chưa phát hành thử thách khóa thiết bị.',
      });
    }

    let publicKeyJwk: ValidatedDevicePublicKeyJwk;
    let purpose: 'LOGIN' | 'CHALLENGE_COMPLETE' = 'CHALLENGE_COMPLETE';
    let deviceIdForMsg = '';

    if (challenge.matchedDeviceId) {
      const dev = await this.securityStore!.findDeviceById(challenge.matchedDeviceId);
      if (!dev || dev.userId !== user.id || dev.status !== 'ACTIVE' || !dev.publicKeyJwk) {
        throw new BadRequestException({
          code: 'DEVICE_POP_INVALID',
          message: 'Không tìm thấy khóa công khai của thiết bị tin cậy.',
        });
      }
      publicKeyJwk = normalizeAndValidateDevicePublicKeyJwk(dev.publicKeyJwk);
      purpose = 'LOGIN';
      deviceIdForMsg = dev.id;
    } else {
      const candidateJwk = input.publicKeyJwk ?? challenge.requestedPublicKeyJwk;
      try {
        publicKeyJwk = normalizeAndValidateDevicePublicKeyJwk(candidateJwk);
      } catch {
        throw new BadRequestException({
          code: 'DEVICE_POP_INVALID',
          message: 'Khóa công khai thiết bị không hợp lệ.',
        });
      }
    }

    const message = buildDevicePopMessage({
      purpose,
      nonce: challenge.popNonce,
      userId: user.id,
      challengeId: challenge.id,
      deviceId: deviceIdForMsg,
      origin: this.getPrimaryOrigin(req),
    });

    const valid = verifyDevicePopSignature({
      publicKeyJwk,
      message,
      signatureBase64Url: input.signature,
    });
    if (!valid) {
      await this.securityStore!.recordAuthChallengeFailure(challenge.id, user.id);
      await this.db.auditLog
        .create({
          data: {
            userId: user.id,
            event: 'DEVICE_POP_FAILED',
            resourceId: challenge.id,
            metadata: { deviceId: deviceIdForMsg || null, ipPrefix: this.getClientIpPrefix(req) },
          },
        })
        .catch(() => {});
      this.emitRiskSignal({
        userId: user.id,
        signalType: 'VERIFY_FAILURE_BURST',
        req,
        deviceId: deviceIdForMsg || null,
        deviceLabel: challenge.deviceLabel,
        metadata: { source: 'DEVICE_POP', challengeId: challenge.id },
      });
      throw new UnauthorizedException({
        code: 'DEVICE_POP_INVALID',
        message: 'Xác thực chữ ký khóa thiết bị không hợp lệ.',
      });
    }

    const updated = await this.securityStore!.updateAuthChallengeProgress({
      challengeId: challenge.id,
      userId: user.id,
      popVerifiedAt: new Date(),
      ...(deviceIdForMsg ? {} : { requestedPublicKeyJwk: publicKeyJwk }),
    });
    return this.evaluateChallengeStep({
      user,
      challenge: updated ?? challenge,
      req,
      res,
      allowIssueSession: true,
    });
  }

  async replaceDeviceInChallenge(
    challengeId: string,
    revokeDeviceId: string,
    req: Request,
    res: Response,
  ): Promise<AuthLoginResponse> {
    const { challenge, user } = await this.loadValidatedChallenge(challengeId, req);
    await this.rateLimiter?.enforce({
      scope: 'auth_replace_device',
      userId: user.id,
      ip: this.getClientIp(req),
      accountLimit: 10,
      prefixLimit: 40,
      windowSeconds: 300,
    });

    if (challenge.sharedDevice) {
      throw new BadRequestException('Chế độ máy dùng chung không cần thay thế thiết bị tin cậy.');
    }
    if (!challenge.googleVerifiedAt && !challenge.matchedDeviceId) {
      throw new ForbiddenException(
        'Vui lòng hoàn tất xác minh Google trước khi thay thế thiết bị tin cậy.',
      );
    }

    const now = new Date();
    // Do NOT allow self-replacing a device currently holding an unapproved protected exam!
    if (this.isExamLockEnabled()) {
      const protectedExam = await this.findProtectedActiveAttempt(this.db, user.id, { now });
      if (protectedExam && protectedExam.boundDeviceId === revokeDeviceId) {
        const latestTransfer = await this.findLatestTransferForAttempt(
          challenge,
          protectedExam.id,
          now,
        );
        if (
          !latestTransfer ||
          latestTransfer.status !== 'APPROVED' ||
          latestTransfer.expiresAt <= now
        ) {
          return this.evaluateChallengeStep({
            user,
            challenge,
            req,
            res,
            allowIssueSession: false,
          });
        }
      }
    }

    const rawDeviceToken = readDeviceTokenCookie(req) ?? generateDeviceToken();
    const newTokenHash = hashDeviceTokenForUser(user.id, rawDeviceToken);
    const uaInfo = parseBrowserAndOsFromUserAgent(this.getRequestUserAgent(req));
    const label = sanitizeDeviceLabel(challenge.deviceLabel) ?? uaInfo.label;
    const ipPrefix = this.getClientIpPrefix(req);

    let validatedJwk: ValidatedDevicePublicKeyJwk | null = null;
    let keyFingerprint: string | null = null;
    if (challenge.requestedPublicKeyJwk) {
      try {
        validatedJwk = normalizeAndValidateDevicePublicKeyJwk(challenge.requestedPublicKeyJwk);
        keyFingerprint = computeJwkThumbprint(validatedJwk);
      } catch {
        validatedJwk = null;
      }
    }

    const quotaLimit = this.securityPolicy?.getMaxSelfReplacements30d() ?? 2;
    const replaceOutcome = await this.securityStore!.withUserLock(user.id, async (tx) => {
      // Re-verify AuthChallenge inside lock to prevent concurrent duplicate replace-device calls
      const freshChallenge = await tx.authChallenge.findUnique({ where: { id: challenge.id } });
      if (
        !freshChallenge ||
        freshChallenge.userId !== user.id ||
        freshChallenge.cookieTokenHash !== challenge.cookieTokenHash ||
        freshChallenge.status !== 'PENDING' ||
        freshChallenge.consumedAt != null ||
        freshChallenge.expiresAt <= now ||
        freshChallenge.attemptCount >= freshChallenge.maxAttempts
      ) {
        throw new UnauthorizedException({
          code: 'CHALLENGE_EXPIRED',
          message:
            'Phiên xác minh đăng nhập đã hết hạn hoặc đã được sử dụng. Vui lòng đăng nhập lại.',
        });
      }
      if (freshChallenge.matchedDeviceId) {
        return { kind: 'ALREADY_REPLACED' as const, challenge: freshChallenge };
      }

      const quota = await this.securityStore!.getDeviceChangeQuotaStatus(
        user.id,
        { windowDays: 30, limit: quotaLimit, now },
        tx,
      );
      if (quota.remaining <= 0) {
        await tx.authChallenge.updateMany({
          where: { id: freshChallenge.id, userId: user.id, status: 'PENDING' },
          data: { nextAction: 'REQUIRE_ADMIN_RECOVERY' },
        });
        return {
          kind: 'QUOTA_EXCEEDED' as const,
          quotaUsedInWindow: quota.used,
          quotaLimit,
          nextAvailableAt: quota.nextAvailableAt,
        };
      }

      const targetOld = await tx.trustedDevice.findFirst({
        where: { id: revokeDeviceId, userId: user.id, status: 'ACTIVE' },
        select: { id: true },
      });
      if (!targetOld) {
        throw new BadRequestException('Thiết bị bạn chọn không tồn tại hoặc đã bị thu hồi.');
      }

      const newDevice = await tx.trustedDevice.create({
        data: {
          userId: user.id,
          tokenHash: newTokenHash,
          label: label.slice(0, 120),
          browserName: uaInfo.browserName.slice(0, 64),
          osName: uaInfo.osName.slice(0, 64),
          ...(validatedJwk
            ? { publicKeyJwk: validatedJwk as unknown as Prisma.InputJsonValue }
            : {}),
          keyFingerprint,
          isSharedDevice: false,
          status: 'ACTIVE',
          verifiedVia: 'GOOGLE',
          lastIpPrefix: ipPrefix,
          lastSeenAt: now,
        },
      });

      await tx.trustedDevice.updateMany({
        where: { id: targetOld.id, userId: user.id, status: 'ACTIVE' },
        data: {
          status: 'REVOKED',
          revokedAt: now,
          revokedReason: 'DEVICE_REPLACED',
          revokedById: user.id,
          replacedByDeviceId: newDevice.id,
        },
      });
      const revokedSessions = await tx.session.updateMany({
        where: { userId: user.id, deviceId: targetOld.id, revokedAt: null },
        data: { revokedAt: now, revokedReason: 'DEVICE_REPLACED' },
      });

      await tx.deviceChangeEvent.create({
        data: {
          userId: user.id,
          eventType: 'SELF_REPLACE',
          oldDeviceId: targetOld.id,
          newDeviceId: newDevice.id,
          actorId: user.id,
          countsTowardQuota: true,
          reason: 'Học sinh tự thay thế thiết bị tin cậy khi đăng nhập',
          metadata: {},
          createdAt: now,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          event: 'TRUSTED_DEVICE_SELF_REPLACED',
          resourceId: newDevice.id,
          metadata: {
            revokedDeviceIds: [targetOld.id],
            revokedSessionCount: revokedSessions.count,
            quotaUsedInWindow: quota.used + 1,
            ipPrefix,
          },
        },
      });

      const updatedChallenge = await tx.authChallenge.update({
        where: { id: freshChallenge.id },
        data: {
          matchedDeviceId: newDevice.id,
          deviceTokenHash: newTokenHash,
          metadata: { ...asMetadataObject(freshChallenge.metadata), deviceReplaced: true },
        },
      });

      return {
        kind: 'REPLACED' as const,
        device: newDevice,
        challenge: updatedChallenge,
        quotaUsedInWindow: quota.used + 1,
      };
    });

    if (replaceOutcome.kind === 'QUOTA_EXCEEDED') {
      return {
        status: 'CHALLENGE_REQUIRED',
        nextAction: 'REQUIRE_ADMIN_RECOVERY',
        challengeId: challenge.id,
        expiresAt: challenge.expiresAt.toISOString(),
        sharedDevice: challenge.sharedDevice,
        errorCode: 'DEVICE_CHANGE_QUOTA_EXCEEDED',
        message: `Bạn đã dùng hết hạn mức tự thay thế thiết bị (${replaceOutcome.quotaLimit} lần trong 30 ngày). Vui lòng liên hệ giáo viên hoặc quản trị viên để được hỗ trợ.`,
        deviceChangeQuota: {
          used: replaceOutcome.quotaUsedInWindow,
          limit: replaceOutcome.quotaLimit,
          windowDays: 30,
          remaining: 0,
          nextAvailableAt: replaceOutcome.nextAvailableAt?.toISOString() ?? null,
        },
      };
    }

    if (replaceOutcome.kind === 'REPLACED') {
      setDeviceCookie(res, rawDeviceToken);
      this.emitRiskSignal({
        userId: user.id,
        signalType: 'RAPID_DEVICE_CHANGE',
        req,
        deviceId: replaceOutcome.device.id,
        deviceLabel: replaceOutcome.device.label,
        metadata: {
          replacedCount: 1,
          quotaUsedInWindow: replaceOutcome.quotaUsedInWindow,
        },
      });
    }

    return this.evaluateChallengeStep({
      user,
      challenge: replaceOutcome.challenge,
      req,
      res,
      allowIssueSession: true,
    });
  }

  async confirmTakeoverInChallenge(
    challengeId: string,
    req: Request,
    res: Response,
  ): Promise<AuthLoginResponse> {
    const { challenge, user } = await this.loadValidatedChallenge(challengeId, req);
    await this.rateLimiter?.enforce({
      scope: 'auth_confirm_takeover',
      userId: user.id,
      ip: this.getClientIp(req),
      accountLimit: 10,
      prefixLimit: 50,
      windowSeconds: 300,
    });

    const updated = await this.securityStore!.updateAuthChallengeProgress({
      challengeId: challenge.id,
      userId: user.id,
      metadataMerge: { takeoverConfirmed: true },
    });

    this.emitRiskSignal({
      userId: user.id,
      signalType: 'SESSION_CONFLICT',
      req,
      deviceId: challenge.matchedDeviceId ?? null,
      deviceLabel: challenge.deviceLabel,
      metadata: { challengeId: challenge.id, sharedDevice: challenge.sharedDevice },
    });

    return this.evaluateChallengeStep({
      user,
      challenge: updated ?? challenge,
      req,
      res,
      allowIssueSession: true,
    });
  }

  async requestExamTransferInChallenge(
    challengeId: string,
    reason: string,
    req: Request,
    res: Response,
  ): Promise<AuthLoginResponse> {
    const { challenge, user } = await this.loadValidatedChallenge(challengeId, req);
    await this.rateLimiter?.enforce({
      scope: 'auth_exam_transfer_request',
      userId: user.id,
      ip: this.getClientIp(req),
      accountLimit: 6,
      prefixLimit: 30,
      windowSeconds: 300,
    });

    const isStaff = user.roles.includes('ADMIN') || user.roles.includes('TEACHER');
    if (
      !isStaff &&
      this.isDevicePolicyEnabled() &&
      !challenge.matchedDeviceId &&
      !challenge.googleVerifiedAt
    ) {
      throw new ForbiddenException(
        'Vui lòng hoàn tất xác minh Google trước khi gửi yêu cầu chuyển máy đang thi.',
      );
    }

    const now = new Date();
    const activeExam = await this.findProtectedActiveAttempt(this.db, user.id, {
      currentDeviceId: challenge.matchedDeviceId ?? null,
      now,
    });
    if (!activeExam) {
      // Exam finished in the meantime -> proceed directly to complete challenge!
      return this.evaluateChallengeStep({
        user,
        challenge,
        req,
        res,
        allowIssueSession: true,
      });
    }

    // Resolve targetClassId & notify assigned class teachers + ADMINs
    let targetClassId: string | null = null;
    let contestCreatorId: string | null = null;
    if (activeExam.contestId) {
      const contest = await this.db.contest.findUnique({
        where: { id: activeExam.contestId },
        select: { onlineClassId: true, createdById: true },
      });
      targetClassId = contest?.onlineClassId ?? null;
      contestCreatorId = contest?.createdById ?? null;
    }
    if (!targetClassId) {
      const membership = await this.db.onlineClassMember.findFirst({
        where: { userId: user.id, onlineClass: { published: true } },
        orderBy: { addedAt: 'desc' },
        select: { classId: true },
      });
      targetClassId = membership?.classId ?? null;
    }

    const ipPrefix = this.getClientIpPrefix(req);
    const transferRes = await this.securityStore!.createExamTransferRequest({
      attemptId: activeExam.id,
      userId: user.id,
      fromDeviceId: activeExam.boundDeviceId,
      targetDeviceId: challenge.matchedDeviceId ?? null,
      targetChallengeId: challenge.id,
      targetClassId,
      reason: reason.trim(),
      ipPrefix,
      ttlMs: this.getTransferTtlMs(),
      now,
    });

    if (!transferRes.ok) {
      return this.evaluateChallengeStep({
        user,
        challenge,
        req,
        res,
        allowIssueSession: true,
      });
    }

    const updatedChallenge = await this.securityStore!.updateAuthChallengeProgress({
      challengeId: challenge.id,
      userId: user.id,
      nextAction: 'REQUIRE_EXAM_TRANSFER_APPROVAL',
      targetAttemptId: activeExam.id,
      transferRequestId: transferRes.request.id,
    });

    if (transferRes.created) {
      const [admins, classTeachers] = await Promise.all([
        this.db.user.findMany({
          where: { active: true, roles: { has: 'ADMIN' } },
          select: { id: true },
        }),
        targetClassId
          ? this.db.onlineClassTeacher.findMany({
              where: { classId: targetClassId, user: { active: true } },
              select: { userId: true },
            })
          : Promise.resolve([]),
      ]);
      const recipientIds = Array.from(
        new Set([
          ...admins.map((a) => a.id),
          ...classTeachers.map((t) => t.userId),
          ...(contestCreatorId ? [contestCreatorId] : []),
        ]),
      );
      if (recipientIds.length > 0) {
        await this.db.notification
          .createMany({
            data: recipientIds.map((uid) => ({
              userId: uid,
              type: 'SYSTEM',
              title:
                `Yêu cầu chuyển máy đang thi: ${user.fullName} (${user.className ?? ''})`.slice(
                  0,
                  200,
                ),
              body: `Tài khoản ${user.username} xin chuyển phiên thi "${activeExam.examTitle}". Lý do: ${reason.trim() || 'Không nêu lý do'}.`.slice(
                0,
                500,
              ),
              href: '/admin?tab=security',
            })),
          })
          .catch(() => {});
      }
      await this.db.auditLog
        .create({
          data: {
            userId: user.id,
            event: 'EXAM_TRANSFER_REQUESTED',
            resourceId: transferRes.request.id,
            metadata: {
              attemptId: activeExam.id,
              targetClassId,
              challengeId: challenge.id,
              reason: reason.trim().slice(0, 300),
              ipPrefix,
            },
          },
        })
        .catch(() => {});
      this.emitRiskSignal({
        userId: user.id,
        signalType: 'TRANSFER_REQUEST_BURST',
        req,
        deviceId: challenge.matchedDeviceId ?? null,
        deviceLabel: challenge.deviceLabel,
        attemptId: activeExam.id,
        metadata: { requestId: transferRes.request.id, challengeId: challenge.id },
      });
    }

    return this.evaluateChallengeStep({
      user,
      challenge: updatedChallenge ?? challenge,
      req,
      res,
      allowIssueSession: false,
    });
  }

  async verifyChallengeMfa(
    challengeId: string,
    input: {
      method: 'TOTP' | 'RECOVERY_CODE' | 'WEBAUTHN';
      code?: string;
      credentialId?: string;
      clientDataJSON?: string;
      authenticatorData?: string;
      signature?: string;
    },
    req: Request,
    res: Response,
  ): Promise<AuthLoginResponse> {
    const { challenge, user } = await this.loadValidatedChallenge(challengeId, req);
    await this.rateLimiter?.enforce({
      scope: 'auth_challenge_mfa',
      userId: user.id,
      ip: this.getClientIp(req),
      accountLimit: 10,
      prefixLimit: 40,
      windowSeconds: 300,
    });

    const meta = asMetadataObject(challenge.metadata);
    const expectedWebAuthnChallenge =
      typeof meta.webauthnChallenge === 'string' ? meta.webauthnChallenge : undefined;

    await this.verifyMfaFactorForUser({
      user,
      input,
      expectedWebAuthnChallenge,
      challengeId: challenge.id,
      req,
    });

    const now = new Date();
    const updated = await this.securityStore!.updateAuthChallengeProgress({
      challengeId: challenge.id,
      userId: user.id,
      mfaVerifiedAt: now,
      metadataMerge: { mfaMethod: input.method, webauthnChallenge: null },
    });

    return this.evaluateChallengeStep({
      user,
      challenge: updated ?? challenge,
      req,
      res,
      allowIssueSession: true,
    });
  }

  async completeChallenge(
    challengeId: string,
    req: Request,
    res: Response,
  ): Promise<AuthLoginResponse> {
    const { challenge, user } = await this.loadValidatedChallenge(challengeId, req);
    return this.evaluateChallengeStep({
      user,
      challenge,
      req,
      res,
      allowIssueSession: true,
    });
  }

  async cancelChallenge(challengeId: string, req: Request, res: Response) {
    if (!this.securityStore) {
      clearChallengeCookie(res);
      return { cancelled: true };
    }
    const rawCookie = readChallengeTokenCookie(req);
    const challenge = await this.securityStore.findAuthChallengeById(challengeId);
    if (challenge && verifyChallengeCookieToken(rawCookie, challenge.cookieTokenHash)) {
      await this.securityStore.cancelAuthChallenge(challenge.id, challenge.userId);
      await this.db.auditLog
        .create({
          data: {
            userId: challenge.userId,
            event: 'LOGIN_CHALLENGE_CANCELLED',
            resourceId: challenge.id,
            metadata: { ipPrefix: this.getClientIpPrefix(req) },
          },
        })
        .catch(() => {});
    }
    clearChallengeCookie(res);
    return { cancelled: true };
  }

  // =========================================================================
  // Admin MFA, Passkey & Step-Up Authentication
  // =========================================================================

  private assertStaffCanManageMfa(req: AuthRequest) {
    if (!req.user.roles.includes('ADMIN') && !req.user.roles.includes('TEACHER')) {
      throw new ForbiddenException('Chỉ quản trị viên hoặc giáo viên mới có thể quản lý MFA.');
    }
    if (!this.securityStore) {
      throw new BadRequestException('Hệ thống lưu trữ bảo mật chưa sẵn sàng.');
    }
  }

  async assertAdminStepUp(req: AuthRequest, maxAgeSeconds?: number): Promise<boolean> {
    if (!req.user.roles.includes('ADMIN')) {
      return true;
    }
    if (!this.securityStore) {
      return true;
    }
    const flags = await this.getUserMfaFlags(req.user);
    const mustEnforce = this.isAdminMfaPolicyEnabled() || flags.mfaEnabled;
    if (!mustEnforce) {
      return true;
    }
    const ttlSec = maxAgeSeconds ?? this.getStepUpTtlSeconds();
    if (req.stepUpVerifiedAt && Date.now() - req.stepUpVerifiedAt.getTime() <= ttlSec * 1000) {
      return true;
    }
    throw new ForbiddenException({
      code: 'STEP_UP_REQUIRED',
      message:
        'Cần xác thực lại danh tính (MFA/Step-up) trước khi thực hiện thao tác quản trị nhạy cảm.',
    });
  }

  private async verifyMfaFactorForUser(params: {
    user: { id: string; passwordHash: string };
    input: {
      method: 'TOTP' | 'RECOVERY_CODE' | 'WEBAUTHN' | 'PASSWORD';
      code?: string;
      password?: string;
      credentialId?: string;
      clientDataJSON?: string;
      authenticatorData?: string;
      signature?: string;
    };
    expectedWebAuthnChallenge?: string;
    challengeId?: string;
    req: Request;
  }): Promise<void> {
    const { user, input, expectedWebAuthnChallenge, challengeId, req } = params;
    if (!this.securityStore) {
      throw new BadRequestException('Hệ thống MFA chưa sẵn sàng.');
    }
    const now = new Date();
    const failMfa = async (message: string) => {
      if (challengeId) {
        await this.securityStore!.recordAuthChallengeFailure(challengeId, user.id).catch(() => {});
      }
      await this.securityStore!.recordMfaFailure(user.id, { now }).catch(() => {});
      await this.db.auditLog
        .create({
          data: {
            userId: user.id,
            event: 'ADMIN_MFA_FAILED',
            resourceId: challengeId ?? user.id,
            metadata: { method: input.method, ipPrefix: this.getClientIpPrefix(req) },
          },
        })
        .catch(() => {});
      this.emitRiskSignal({
        userId: user.id,
        signalType: 'VERIFY_FAILURE_BURST',
        req,
        metadata: { source: 'MFA', method: input.method, ...(challengeId ? { challengeId } : {}) },
      });
      throw new UnauthorizedException({ code: 'MFA_INVALID_CODE', message });
    };

    if (input.method === 'TOTP') {
      const cred = await this.securityStore.getMfaCredential(user.id);
      if (!cred || cred.status !== 'ACTIVE' || !cred.secretEncrypted) {
        throw new BadRequestException({
          code: 'MFA_INVALID_CODE',
          message: 'Tài khoản chưa kích hoạt xác thực 2 bước TOTP.',
        });
      }
      if (cred.lockedUntil && cred.lockedUntil > now) {
        const mins = Math.max(1, Math.ceil((cred.lockedUntil.getTime() - now.getTime()) / 60_000));
        throw new HttpException(
          {
            code: 'MFA_INVALID_CODE',
            message: `MFA tạm khóa do nhập sai nhiều lần. Vui lòng thử lại sau ${mins} phút.`,
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      const secret = decryptTotpSecret(cred.secretEncrypted);
      const check = verifyTotpCode(secret, input.code ?? '', {
        nowMs: now.getTime(),
        lastUsedStep: cred.lastUsedStep,
      });
      if (!check.valid || check.matchedStep === null) {
        await failMfa('Mã TOTP 6 chữ số không chính xác hoặc đã được sử dụng.');
      }
      const recorded = await this.securityStore.verifyAndRecordTotpStep(
        user.id,
        check.matchedStep!,
        { now },
      );
      if (!recorded.ok) {
        await failMfa(
          recorded.reason === 'STEP_REPLAY'
            ? 'Mã TOTP này đã được sử dụng. Vui lòng chờ mã kế tiếp.'
            : 'Không thể xác minh mã TOTP.',
        );
      }
      return;
    }

    if (input.method === 'RECOVERY_CODE') {
      const code = (input.code ?? '').trim();
      if (!code) {
        await failMfa('Vui lòng nhập mã khôi phục.');
      }
      const unusedRows = await this.db.userMfaRecoveryCode.findMany({
        where: { userId: user.id, usedAt: null },
        select: { codeHash: true },
      });
      const idx = findMatchingRecoveryCodeIndex(
        code,
        user.id,
        unusedRows.map((r) => r.codeHash),
      );
      if (idx === -1) {
        await failMfa('Mã khôi phục không hợp lệ hoặc đã được sử dụng.');
      }
      const consumed = await this.securityStore.consumeMfaRecoveryCode(
        user.id,
        unusedRows[idx]!.codeHash,
        { now },
      );
      if (!consumed.ok) {
        await failMfa('Mã khôi phục đã được sử dụng.');
      }
      await this.db.auditLog
        .create({
          data: {
            userId: user.id,
            event: 'ADMIN_MFA_RECOVERY_CODE_USED',
            resourceId: user.id,
            metadata: { remainingCount: consumed.remainingCount },
          },
        })
        .catch(() => {});
      return;
    }

    if (input.method === 'WEBAUTHN') {
      if (
        !expectedWebAuthnChallenge ||
        !input.credentialId ||
        !input.clientDataJSON ||
        !input.authenticatorData ||
        !input.signature
      ) {
        await failMfa('Dữ liệu xác thực Passkey không đầy đủ.');
      }
      const passkey = await this.securityStore.findPasskeyByCredentialId(input.credentialId!);
      if (
        !passkey ||
        passkey.userId !== user.id ||
        passkey.status !== 'ACTIVE' ||
        !passkey.publicKeyJwk
      ) {
        await failMfa('Passkey không tồn tại hoặc đã bị thu hồi.');
      }
      const { rpId, allowedOrigins } = resolveWebAuthnConfig();
      const coseAlg: SupportedWebAuthnAlg =
        passkey!.coseAlg === WEBAUTHN_ALG_RS256 ? WEBAUTHN_ALG_RS256 : WEBAUTHN_ALG_ES256;
      let verified: ReturnType<typeof verifyWebAuthnAssertion>;
      try {
        verified = verifyWebAuthnAssertion({
          clientDataJSONBase64Url: input.clientDataJSON!,
          authenticatorDataBase64Url: input.authenticatorData!,
          signatureBase64Url: input.signature!,
          expectedChallenge: expectedWebAuthnChallenge!,
          expectedOrigins: allowedOrigins,
          expectedRpId: rpId,
          storedPublicKeyJwk: passkey!.publicKeyJwk as unknown as WebAuthnPublicKeyJwk,
          storedCoseAlg: coseAlg,
          storedSignCount: passkey!.counterNumber,
          requireUserVerification: true,
        });
      } catch (err) {
        const msg =
          err instanceof WebAuthnVerificationError && err.code === 'SIGN_COUNT_ROLLBACK'
            ? 'Phát hiện bất thường bộ đếm Passkey. Vui lòng dùng phương thức xác thực khác.'
            : 'Xác thực Passkey không hợp lệ.';
        await failMfa(msg);
        return;
      }
      const counterUpdate = await this.securityStore.verifyAndUpdatePasskeyCounter(
        passkey!.credentialId,
        user.id,
        verified.newSignCount,
        { now },
      );
      if (!counterUpdate.ok) {
        await failMfa('Bộ đếm Passkey không hợp lệ.');
      }
      await this.db.auditLog
        .create({
          data: {
            userId: user.id,
            event: 'ADMIN_MFA_PASSKEY_VERIFIED',
            resourceId: passkey!.id,
            metadata: { credentialId: passkey!.credentialId },
          },
        })
        .catch(() => {});
      return;
    }

    if (input.method === 'PASSWORD') {
      const mfaFlags = await this.getUserMfaFlags({ id: user.id, roles: ['ADMIN'] });
      if (mfaFlags.mfaEnabled) {
        throw new BadRequestException({
          code: 'MFA_INVALID_CODE',
          message:
            'Tài khoản đã bật MFA. Vui lòng xác thực bằng mã TOTP, Passkey hoặc mã khôi phục.',
        });
      }
      const ok = await verifyPassword(input.password ?? '', user.passwordHash);
      if (!ok) {
        throw new UnauthorizedException({
          code: 'MFA_INVALID_CODE',
          message: 'Mật khẩu xác nhận không chính xác.',
        });
      }
      return;
    }

    await failMfa('Phương thức xác thực không được hỗ trợ.');
  }

  async getMfaStatus(req: AuthRequest): Promise<MfaStatusSummary> {
    this.assertStaffCanManageMfa(req);
    const [mfaCred, recoveryCodesRemaining, passkeys] = await Promise.all([
      this.securityStore!.getMfaCredential(req.user.id),
      this.securityStore!.countRemainingRecoveryCodes(req.user.id),
      this.securityStore!.listUserPasskeys(req.user.id),
    ]);
    const enabled = mfaCred?.status === 'ACTIVE' || passkeys.length > 0;
    const ttlMs = this.getStepUpTtlSeconds() * 1000;
    const validUntilMs = req.stepUpVerifiedAt ? req.stepUpVerifiedAt.getTime() + ttlMs : 0;
    const stepUpValidUntil =
      validUntilMs > Date.now() ? new Date(validUntilMs).toISOString() : null;
    return {
      enabled,
      requiredForRole: req.user.roles.includes('ADMIN') && this.isAdminMfaPolicyEnabled(),
      verifiedAt: mfaCred?.verifiedAt?.toISOString() ?? null,
      recoveryCodesRemaining,
      passkeys: passkeys.map((p) => ({
        id: p.id,
        credentialId: p.credentialId,
        label: p.label,
        deviceType: p.deviceType,
        backedUp: p.backedUp,
        lastUsedAt: p.lastUsedAt?.toISOString() ?? null,
        createdAt: p.createdAt.toISOString(),
      })),
      stepUpValidUntil,
    };
  }

  async setupTotp(req: AuthRequest): Promise<{ secret: string; otpauthUrl: string }> {
    this.assertStaffCanManageMfa(req);
    const secret = generateTotpSecret(20);
    const encrypted = encryptTotpSecret(secret);
    await this.securityStore!.upsertPendingMfaCredential(req.user.id, encrypted);
    const issuer = process.env.NEXT_PUBLIC_PLATFORM_NAME?.trim() || 'Lớp Văn thầy Bảo';
    const otpauthUrl = buildOtpAuthUri({
      issuer,
      accountName: req.user.username,
      secret,
    });
    return { secret, otpauthUrl };
  }

  async confirmTotp(
    req: AuthRequest,
    code: string,
  ): Promise<{ enabled: true; recoveryCodes: string[] }> {
    this.assertStaffCanManageMfa(req);
    const cred = await this.securityStore!.getMfaCredential(req.user.id);
    if (!cred?.pendingSecretEncrypted) {
      throw new BadRequestException(
        'Chưa khởi tạo mã bí mật TOTP. Vui lòng tạo mã QR trước khi xác nhận.',
      );
    }
    const secret = decryptTotpSecret(cred.pendingSecretEncrypted);
    const check = verifyTotpCode(secret, code);
    if (!check.valid || check.matchedStep === null) {
      throw new BadRequestException({
        code: 'MFA_INVALID_CODE',
        message: 'Mã xác thực 6 chữ số không chính xác hoặc đã hết hạn.',
      });
    }
    const recoveryCodes = generateRecoveryCodes(10);
    const recoveryCodeHashes = recoveryCodes.map((c) => hashRecoveryCode(c, req.user.id));
    await this.securityStore!.activateMfaCredential(req.user.id, {
      verifiedStep: check.matchedStep,
      recoveryCodeHashes,
    });
    await this.securityStore!.markSessionMfaVerified(req.sessionId, req.user.id, {
      mfaVerified: true,
      stepUpVerified: true,
    });
    await this.db.auditLog
      .create({
        data: {
          userId: req.user.id,
          event: 'ADMIN_MFA_TOTP_ENABLED',
          resourceId: req.user.id,
          metadata: { ipPrefix: this.getClientIpPrefix(req) },
        },
      })
      .catch(() => {});
    return { enabled: true, recoveryCodes };
  }

  async disableMfa(
    req: AuthRequest,
    currentPassword: string,
    code: string,
  ): Promise<{ enabled: false }> {
    this.assertStaffCanManageMfa(req);
    const user = await this.db.user.findUnique({ where: { id: req.user.id } });
    if (!user || !user.active) {
      throw new UnauthorizedException('Tài khoản không hợp lệ.');
    }
    const pwOk = await verifyPassword(currentPassword, user.passwordHash);
    if (!pwOk) {
      throw new BadRequestException('Mật khẩu hiện tại không chính xác.');
    }
    const cred = await this.securityStore!.getMfaCredential(req.user.id);
    if (cred?.status === 'ACTIVE') {
      const cleaned = code.replace(/[\s-]+/g, '');
      const method = /^\d{6}$/.test(cleaned) ? 'TOTP' : 'RECOVERY_CODE';
      await this.verifyMfaFactorForUser({
        user,
        input: { method, code },
        req,
      });
    }
    await this.securityStore!.disableMfaCredential(req.user.id);
    await this.db.auditLog
      .create({
        data: {
          userId: req.user.id,
          event: 'ADMIN_MFA_DISABLED',
          resourceId: req.user.id,
          metadata: { ipPrefix: this.getClientIpPrefix(req) },
        },
      })
      .catch(() => {});
    return { enabled: false };
  }

  async regenerateRecoveryCodes(req: AuthRequest): Promise<{ recoveryCodes: string[] }> {
    this.assertStaffCanManageMfa(req);
    await this.assertAdminStepUp(req);
    const cred = await this.securityStore!.getMfaCredential(req.user.id);
    if (!cred || cred.status !== 'ACTIVE') {
      throw new BadRequestException('Tài khoản chưa kích hoạt TOTP để cấp mã khôi phục.');
    }
    const recoveryCodes = generateRecoveryCodes(10);
    const hashes = recoveryCodes.map((c) => hashRecoveryCode(c, req.user.id));
    await this.securityStore!.replaceMfaRecoveryCodes(req.user.id, hashes);
    await this.db.auditLog
      .create({
        data: {
          userId: req.user.id,
          event: 'ADMIN_MFA_RECOVERY_REGENERATED',
          resourceId: req.user.id,
          metadata: { ipPrefix: this.getClientIpPrefix(req) },
        },
      })
      .catch(() => {});
    return { recoveryCodes };
  }

  private pruneChallengeMap(map: Map<string, { challenge: string; exp: number }>) {
    const now = Date.now();
    for (const [k, v] of map) {
      if (v.exp <= now) map.delete(k);
    }
    while (map.size >= MAX_WEBAUTHN_REG_CHALLENGES) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  async createWebAuthnRegistrationOptions(req: AuthRequest) {
    this.assertStaffCanManageMfa(req);
    const { rpId, rpName } = resolveWebAuthnConfig();
    const existing = await this.securityStore!.listUserPasskeys(req.user.id);
    const challenge = generateWebAuthnChallenge();
    this.pruneChallengeMap(this.webauthnRegChallenges);
    this.webauthnRegChallenges.set(req.user.id, {
      challenge,
      exp: Date.now() + WEBAUTHN_REG_CHALLENGE_TTL_MS,
    });
    return {
      challenge,
      rp: { id: rpId, name: rpName },
      user: {
        id: Buffer.from(req.user.id, 'utf8').toString('base64url'),
        name: req.user.username,
        displayName: req.user.fullName,
      },
      pubKeyCredParams: [
        { type: 'public-key' as const, alg: WEBAUTHN_ALG_ES256 },
        { type: 'public-key' as const, alg: WEBAUTHN_ALG_RS256 },
      ],
      excludeCredentials: existing.map((p) => ({
        id: p.credentialId,
        type: 'public-key' as const,
        transports: p.transports,
      })),
      authenticatorSelection: {
        userVerification: 'required' as const,
        residentKey: 'preferred' as const,
      },
      timeout: WEBAUTHN_REG_CHALLENGE_TTL_MS,
      attestation: 'none' as const,
    };
  }

  async verifyWebAuthnRegistrationForUser(
    req: AuthRequest,
    input: {
      clientDataJSON: string;
      attestationObject: string;
      label?: string;
      transports?: string[];
    },
  ) {
    this.assertStaffCanManageMfa(req);
    const pending = this.webauthnRegChallenges.get(req.user.id);
    this.webauthnRegChallenges.delete(req.user.id);
    if (!pending || pending.exp <= Date.now()) {
      throw new BadRequestException('Phiên đăng ký Passkey đã hết hạn. Vui lòng thử lại.');
    }
    const { rpId, allowedOrigins } = resolveWebAuthnConfig();
    let reg: ReturnType<typeof verifyWebAuthnRegistration>;
    try {
      reg = verifyWebAuthnRegistration({
        clientDataJSONBase64Url: input.clientDataJSON,
        attestationObjectBase64Url: input.attestationObject,
        expectedChallenge: pending.challenge,
        expectedOrigins: allowedOrigins,
        expectedRpId: rpId,
        requireUserVerification: true,
      });
    } catch (err) {
      throw new BadRequestException(
        err instanceof WebAuthnVerificationError
          ? `Không thể xác minh Passkey (${err.code}).`
          : 'Dữ liệu đăng ký Passkey không hợp lệ.',
      );
    }

    const label = sanitizeDeviceLabel(input.label) ?? 'Passkey';
    const created = await this.securityStore!.createPasskeyCredential({
      userId: req.user.id,
      credentialId: reg.credentialId,
      publicKey: JSON.stringify(reg.publicKeyJwk),
      publicKeyJwk: reg.publicKeyJwk as unknown as Record<string, unknown>,
      coseAlg: reg.coseAlg,
      counter: reg.signCount,
      transports: input.transports ?? [],
      deviceType: reg.backupEligible ? 'multiDevice' : 'singleDevice',
      backedUp: reg.backupState,
      aaguid: reg.aaguid,
      label,
    });
    await this.securityStore!.markSessionMfaVerified(req.sessionId, req.user.id, {
      mfaVerified: true,
      stepUpVerified: true,
    });
    await this.db.auditLog
      .create({
        data: {
          userId: req.user.id,
          event: 'ADMIN_PASSKEY_REGISTERED',
          resourceId: created.id,
          metadata: { label, aaguid: reg.aaguid },
        },
      })
      .catch(() => {});

    return {
      id: created.id,
      credentialId: created.credentialId,
      label: created.label,
      deviceType: created.deviceType,
      backedUp: created.backedUp,
      createdAt: created.createdAt.toISOString(),
    };
  }

  async deleteWebAuthnPasskey(req: AuthRequest, credentialId: string) {
    this.assertStaffCanManageMfa(req);
    await this.assertAdminStepUp(req);
    const revoked = await this.securityStore!.revokePasskeyCredential(credentialId, req.user.id);
    if (!revoked) {
      throw new NotFoundException('Không tìm thấy Passkey tương ứng.');
    }
    await this.db.auditLog
      .create({
        data: {
          userId: req.user.id,
          event: 'ADMIN_PASSKEY_REVOKED',
          resourceId: credentialId,
        },
      })
      .catch(() => {});
    return { revoked: true };
  }

  async createStepUpWebAuthnOptions(req: AuthRequest) {
    this.assertStaffCanManageMfa(req);
    const passkeys = await this.securityStore!.listUserPasskeys(req.user.id);
    if (passkeys.length === 0) {
      throw new BadRequestException('Tài khoản chưa đăng ký Passkey nào.');
    }
    const { rpId } = resolveWebAuthnConfig();
    const challenge = generateWebAuthnChallenge();
    this.pruneChallengeMap(this.webauthnStepUpChallenges);
    this.webauthnStepUpChallenges.set(req.sessionId, {
      challenge,
      exp: Date.now() + WEBAUTHN_REG_CHALLENGE_TTL_MS,
    });
    return {
      challenge,
      rpId,
      allowCredentials: passkeys.map((p) => ({
        id: p.credentialId,
        type: 'public-key' as const,
        transports: p.transports,
      })),
      userVerification: 'required' as const,
      timeout: WEBAUTHN_REG_CHALLENGE_TTL_MS,
    };
  }

  async verifyStepUp(
    req: AuthRequest,
    input: {
      method: 'TOTP' | 'RECOVERY_CODE' | 'WEBAUTHN' | 'PASSWORD';
      code?: string;
      password?: string;
      credentialId?: string;
      clientDataJSON?: string;
      authenticatorData?: string;
      signature?: string;
    },
  ): Promise<{ stepUpValidUntil: string }> {
    this.assertStaffCanManageMfa(req);
    await this.rateLimiter?.enforce({
      scope: 'auth_step_up',
      userId: req.user.id,
      ip: this.getClientIp(req),
      accountLimit: 10,
      prefixLimit: 40,
      windowSeconds: 300,
    });

    const user = await this.db.user.findUnique({ where: { id: req.user.id } });
    if (!user || !user.active) {
      throw new UnauthorizedException('Tài khoản không hợp lệ.');
    }

    let expectedWebAuthnChallenge: string | undefined;
    if (input.method === 'WEBAUTHN') {
      const pending = this.webauthnStepUpChallenges.get(req.sessionId);
      this.webauthnStepUpChallenges.delete(req.sessionId);
      if (pending && pending.exp > Date.now()) {
        expectedWebAuthnChallenge = pending.challenge;
      }
    }

    await this.verifyMfaFactorForUser({
      user,
      input,
      expectedWebAuthnChallenge,
      req,
    });

    const now = new Date();
    await this.securityStore!.markSessionMfaVerified(req.sessionId, req.user.id, {
      mfaVerified: true,
      stepUpVerified: true,
      now,
    });
    req.stepUpVerifiedAt = now;
    await this.db.auditLog
      .create({
        data: {
          userId: req.user.id,
          event: 'ADMIN_STEP_UP_VERIFIED',
          resourceId: req.sessionId,
          metadata: { method: input.method, ipPrefix: this.getClientIpPrefix(req) },
        },
      })
      .catch(() => {});

    const stepUpValidUntil = new Date(
      now.getTime() + this.getStepUpTtlSeconds() * 1000,
    ).toISOString();
    return { stepUpValidUntil };
  }

  private cookie(res: Response, raw: string, maxAgeMs = TRUSTED_SESSION_TTL_MS) {
    res.clearCookie('exam_session', this.cookieBaseOptions('/api'));
    res.cookie('exam_session', raw, {
      ...this.cookieBaseOptions('/'),
      maxAge: maxAgeMs,
    });
  }

  async authenticate(req: AuthRequest) {
    const raw = typeof req.cookies?.exam_session === 'string' ? req.cookies.exam_session : '';
    if (!raw) throw new UnauthorizedException('Vui lòng đăng nhập bằng tài khoản được cấp.');

    // Use SecurityStoreService when available (loads device relation); keep legacy exact call shape when absent
    const session = this.securityStore
      ? await this.securityStore.findSessionByTokenHash(digest(raw))
      : await this.db.session.findUnique({
          where: { tokenHash: digest(raw) },
          include: { user: true },
        });

    if (!session) {
      throw new UnauthorizedException('Phiên đăng nhập đã hết hạn.');
    }

    const sessionWithMeta = session as typeof session & {
      revokedAt?: Date | null;
      revokedReason?: string | null;
      deviceId?: string | null;
      isSharedDevice?: boolean;
      stepUpVerifiedAt?: Date | null;
      lastSeenAt?: Date | null;
      createdAt?: Date;
      device?: { status?: string } | null;
    };

    if (sessionWithMeta.revokedAt != null) {
      throw new UnauthorizedException({
        code: mapRevokedReasonToErrorCode(sessionWithMeta.revokedReason),
        message: revokedSessionMessageVi(sessionWithMeta.revokedReason),
      });
    }

    if (session.expiresAt.getTime() <= Date.now() || !session.user.active) {
      throw new UnauthorizedException('Phiên đăng nhập đã hết hạn.');
    }

    if (sessionWithMeta.device && sessionWithMeta.device.status === 'REVOKED') {
      throw new UnauthorizedException({
        code: 'DEVICE_REVOKED',
        message: 'Thiết bị này đã bị thu hồi quyền truy cập. Vui lòng đăng nhập lại.',
      });
    }

    const normalizedPath = req.path.replace(/\/+$/, '').toLowerCase();
    const isStaff = session.user.roles.includes('ADMIN') || session.user.roles.includes('TEACHER');
    if ((await this.getMaintenanceMode()) && !isStaff && normalizedPath !== '/api/v1/auth/logout') {
      throw new HttpException(
        'Hệ thống đang thực hiện cập nhật. Tạm thời tạm ngưng truy cập dành cho học sinh, vui lòng quay lại sau.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    req.user = publicUser(session.user);
    req.sessionId = session.id;
    req.csrfToken = session.csrfToken;
    req.deviceId = sessionWithMeta.deviceId ?? null;
    req.isSharedDevice = Boolean(sessionWithMeta.isSharedDevice);
    req.sessionCreatedAt = sessionWithMeta.createdAt;
    req.stepUpVerifiedAt = sessionWithMeta.stepUpVerifiedAt ?? null;

    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const provided = req.header('x-csrf-token') ?? '';
      const a = Buffer.from(provided);
      const b = Buffer.from(session.csrfToken);
      if (a.length !== b.length || !timingSafeEqual(a, b))
        throw new ForbiddenException('Phiên xác thực thao tác không hợp lệ.');
    }
    const allowedWhileMustChange = new Set([
      '/api/v1/auth/me',
      '/api/v1/auth/change-password',
      '/api/v1/auth/logout',
    ]);
    if (session.user.mustChangePassword) {
      if (!allowedWhileMustChange.has(normalizedPath)) {
        throw new ForbiddenException(
          'Bạn bắt buộc phải đổi mật khẩu lần đầu trước khi sử dụng hệ thống.',
        );
      }
      return true;
    }
    const allowedWhileMustLinkGoogle = new Set([
      '/api/v1/auth/me',
      '/api/v1/auth/change-password',
      '/api/v1/auth/logout',
      '/api/v1/auth/refresh',
      '/api/v1/auth/google/link-url',
    ]);
    if (req.user.mustLinkGoogle && !allowedWhileMustLinkGoogle.has(normalizedPath)) {
      throw new ForbiddenException(
        'Bạn bắt buộc phải liên kết tài khoản Google trước khi sử dụng hệ thống.',
      );
    }

    // Throttled (>= 60s) fire-and-forget session & trusted device heartbeat touch
    if (this.securityStore) {
      const lastSeenMs = sessionWithMeta.lastSeenAt?.getTime() ?? 0;
      if (Date.now() - lastSeenMs >= 60_000) {
        const ipPrefix = this.getClientIpPrefix(req);
        void this.securityStore
          .touchSession(session.id, { ipPrefix, minIntervalMs: 60_000 })
          .catch(() => {});
        if (sessionWithMeta.deviceId) {
          void this.securityStore
            .touchTrustedDevice(sessionWithMeta.deviceId, { minIntervalMs: 60_000 })
            .catch(() => {});
        }
      }
    }

    return true;
  }

  async logout(req: AuthRequest, res: Response) {
    if (this.securityStore) {
      await this.securityStore
        .revokeSession(req.sessionId, 'LOGOUT', { userId: req.user.id })
        .catch(() => {});
    } else {
      await this.db.session.deleteMany({ where: { id: req.sessionId } });
    }
    res.clearCookie('exam_session', this.cookieBaseOptions('/'));
    res.clearCookie('exam_session', this.cookieBaseOptions('/api'));
    res.clearCookie('google_oauth_nonce', this.cookieBaseOptions('/api/v1/admin/google/callback'));
    res.clearCookie('google_oauth_nonce', this.cookieBaseOptions('/'));
    clearChallengeCookie(res);
    if (req.isSharedDevice) {
      res.clearCookie(DEVICE_COOKIE_NAME, this.cookieBaseOptions('/'));
    }
    return { loggedOut: true };
  }

  async getEnrichedUser(
    userId: string,
    sessionContext?: {
      sessionId?: string;
      deviceId?: string | null;
      isSharedDevice?: boolean;
    },
  ): Promise<User> {
    const u = await this.db.user.findUnique({ where: { id: userId } });
    if (!u || !u.active) throw new UnauthorizedException('Phiên đăng nhập đã hết hạn.');
    return this.enrichUser(u, sessionContext);
  }

  async refresh(req: AuthRequest, res: Response) {
    const existing = this.securityStore
      ? await this.securityStore.findSessionById(req.sessionId)
      : await this.db.session.findUnique({
          where: { id: req.sessionId },
          select: { id: true, createdAt: true, expiresAt: true },
        });
    const existingMeta = existing as
      | (typeof existing & {
          revokedAt?: Date | null;
          revokedReason?: string | null;
          isSharedDevice?: boolean;
          deviceId?: string | null;
          device?: { status?: string } | null;
        })
      | null;

    if (existingMeta?.revokedAt != null) {
      res.clearCookie('exam_session', this.cookieBaseOptions('/'));
      res.clearCookie('exam_session', this.cookieBaseOptions('/api'));
      throw new UnauthorizedException({
        code: mapRevokedReasonToErrorCode(existingMeta.revokedReason),
        message: revokedSessionMessageVi(existingMeta.revokedReason),
      });
    }
    if (existingMeta?.device && existingMeta.device.status === 'REVOKED') {
      res.clearCookie('exam_session', this.cookieBaseOptions('/'));
      res.clearCookie('exam_session', this.cookieBaseOptions('/api'));
      throw new UnauthorizedException({
        code: 'DEVICE_REVOKED',
        message: 'Thiết bị này đã bị thu hồi quyền truy cập. Vui lòng đăng nhập lại.',
      });
    }
    if (
      !existing ||
      existing.expiresAt.getTime() <= Date.now() ||
      Date.now() - existing.createdAt.getTime() > MAX_SESSION_AGE_MS
    ) {
      await this.db.session.deleteMany({ where: { id: req.sessionId } }).catch(() => {});
      res.clearCookie('exam_session', this.cookieBaseOptions('/'));
      res.clearCookie('exam_session', this.cookieBaseOptions('/api'));
      throw new UnauthorizedException('Phiên đăng nhập đã hết hạn tối đa. Vui lòng đăng nhập lại.');
    }
    const raw = token();
    const csrf = token();
    const ttlMs = existingMeta?.isSharedDevice ? SHARED_SESSION_TTL_MS : TRUSTED_SESSION_TTL_MS;
    const nextExpires = new Date(
      Math.min(Date.now() + ttlMs, existing.createdAt.getTime() + MAX_SESSION_AGE_MS),
    );
    const updated = await this.db.session.updateMany({
      where: {
        id: req.sessionId,
        expiresAt: { gt: new Date() },
        ...(this.securityStore ? { revokedAt: null } : {}),
      },
      data: {
        tokenHash: digest(raw),
        csrfToken: csrf,
        expiresAt: nextExpires,
        ...(this.securityStore ? { lastSeenAt: new Date() } : {}),
      },
    });
    if (updated.count === 0) {
      res.clearCookie('exam_session', this.cookieBaseOptions('/'));
      res.clearCookie('exam_session', this.cookieBaseOptions('/api'));
      throw new UnauthorizedException('Phiên đăng nhập không còn hiệu lực.');
    }
    this.cookie(res, raw, ttlMs);
    const enriched = await this.getEnrichedUser(req.user.id, {
      sessionId: req.sessionId,
      deviceId: existingMeta?.deviceId ?? req.deviceId ?? null,
      isSharedDevice: Boolean(existingMeta?.isSharedDevice ?? req.isSharedDevice),
    });
    return { user: enriched, csrfToken: csrf };
  }

  async listPublicClasses() {
    const items = await this.db.onlineClass.findMany({
      where: { published: true },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        title: true,
        subjectName: true,
        teacherName: true,
      },
    });
    return { items };
  }

  private async notifyEnrollmentReviewers(
    tx: Prisma.TransactionClient,
    params: {
      classId: string;
      studentFullName: string;
      studentClassName: string | null | undefined;
      body: string;
    },
  ) {
    const [admins, classTeachers] = await Promise.all([
      tx.user.findMany({
        where: { active: true, roles: { has: 'ADMIN' } },
        select: { id: true },
      }),
      tx.onlineClassTeacher.findMany({
        where: { classId: params.classId, user: { active: true } },
        select: { userId: true },
      }),
    ]);
    const recipientIds = Array.from(
      new Set([...admins.map((a) => a.id), ...classTeachers.map((t) => t.userId)]),
    );
    if (recipientIds.length > 0) {
      await tx.notification.createMany({
        data: recipientIds.map((recipientId) => ({
          userId: recipientId,
          type: 'SYSTEM',
          title: `Yêu cầu duyệt vào lớp: ${params.studentFullName} (${params.studentClassName ?? ''})`,
          body: params.body,
          href: '/admin?tab=users',
        })),
      });
    }
  }

  async requestClassEnrollment(userId: string, onlineClassId: string) {
    const user = await this.db.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        username: true,
        fullName: true,
        className: true,
        active: true,
        roles: true,
      },
    });
    if (!user || !user.active) {
      throw new UnauthorizedException('Phiên đăng nhập đã hết hạn.');
    }
    if (user.roles.includes('ADMIN') || user.roles.includes('TEACHER')) {
      throw new ForbiddenException(
        'Tài khoản quản trị hoặc giáo viên không cần gửi yêu cầu tham gia lớp.',
      );
    }
    const onlineClass = await this.db.onlineClass.findFirst({
      where: { id: onlineClassId, published: true },
      select: { id: true, title: true, subjectName: true, teacherName: true },
    });
    if (!onlineClass) {
      throw new NotFoundException('Lớp học bạn chọn không tồn tại hoặc đang đóng.');
    }

    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('user:' || ${userId}, 0))`;

      const existingMember = await tx.onlineClassMember.findUnique({
        where: { classId_userId: { classId: onlineClass.id, userId: user.id } },
        select: { id: true },
      });
      if (existingMember) {
        return {
          status: 'ALREADY_MEMBER' as const,
          alreadyMember: true,
          alreadyPending: false,
          onlineClass,
        };
      }

      const existingRequest = await tx.classEnrollmentRequest.findUnique({
        where: { userId_classId: { userId: user.id, classId: onlineClass.id } },
        select: {
          id: true,
          classId: true,
          status: true,
          note: true,
          createdAt: true,
          reviewedAt: true,
        },
      });
      if (existingRequest?.status === 'PENDING') {
        return {
          status: 'PENDING' as const,
          alreadyMember: false,
          alreadyPending: true,
          onlineClass,
          request: {
            id: existingRequest.id,
            classId: existingRequest.classId,
            status: 'PENDING' as const,
            note: existingRequest.note,
            createdAt: existingRequest.createdAt.toISOString(),
            reviewedAt: existingRequest.reviewedAt?.toISOString() ?? null,
            onlineClass,
          },
        };
      }

      const now = new Date();
      const reqRow = await tx.classEnrollmentRequest.upsert({
        where: { userId_classId: { userId: user.id, classId: onlineClass.id } },
        create: { userId: user.id, classId: onlineClass.id, status: 'PENDING', createdAt: now },
        update: {
          status: 'PENDING',
          note: '',
          reviewedById: null,
          reviewedAt: null,
          createdAt: now,
        },
      });

      await this.notifyEnrollmentReviewers(tx, {
        classId: onlineClass.id,
        studentFullName: user.fullName,
        studentClassName: user.className,
        body: `Tài khoản ${user.username} vừa gửi yêu cầu tham gia ${onlineClass.title}.`,
      });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          event: 'STUDENT_ENROLLMENT_REQUESTED',
          resourceId: onlineClass.id,
          metadata: {
            requestId: reqRow.id,
            username: user.username,
            fullName: user.fullName,
            className: user.className,
            classTitle: onlineClass.title,
          },
        },
      });

      return {
        status: 'PENDING' as const,
        alreadyMember: false,
        alreadyPending: false,
        onlineClass,
        request: {
          id: reqRow.id,
          classId: reqRow.classId,
          status: 'PENDING' as const,
          note: reqRow.note,
          createdAt: reqRow.createdAt.toISOString(),
          reviewedAt: reqRow.reviewedAt?.toISOString() ?? null,
          onlineClass,
        },
      };
    });
  }

  private maintenanceCache: { enabled: boolean; expiresAt: number } | null = null;

  async getMaintenanceMode(): Promise<boolean> {
    const now = Date.now();
    if (this.maintenanceCache && now < this.maintenanceCache.expiresAt) {
      return this.maintenanceCache.enabled;
    }
    let enabled = isMaintenanceMode();
    if (this.db.auditLog?.findFirst) {
      try {
        const latest = await this.db.auditLog.findFirst({
          where: { event: 'SYSTEM_MAINTENANCE_MODE' },
          orderBy: { createdAt: 'desc' },
          select: { metadata: true },
        });
        if (latest && latest.metadata && typeof (latest.metadata as Record<string, unknown>).enabled === 'boolean') {
          enabled = Boolean((latest.metadata as Record<string, unknown>).enabled);
        }
      } catch {
        // fallback to env
      }
    }
    this.maintenanceCache = { enabled, expiresAt: now + 3000 };
    return enabled;
  }

  async setMaintenanceMode(enabled: boolean, actor: { id: string; fullName?: string; username?: string }) {
    await this.db.auditLog.create({
      data: {
        userId: actor.id,
        event: 'SYSTEM_MAINTENANCE_MODE',
        resourceId: 'system:maintenance',
        metadata: {
          enabled,
          updatedByName: actor.fullName || actor.username || 'Quản trị viên',
          updatedAt: new Date().toISOString(),
        },
      },
    });
    this.maintenanceCache = { enabled, expiresAt: Date.now() + 3000 };
    return { enabled };
  }

  async registerTempStudent(input: { fullName: string; className: string; onlineClassId: string }) {
    if (await this.getMaintenanceMode()) {
      throw new HttpException(
        'Hệ thống đang thực hiện cập nhật. Tạm thời tạm ngưng cấp tài khoản học sinh, vui lòng quay lại sau.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    const inputNameNorm = normalizeRosterName(input.fullName);
    const inputClassNorm = normalizeRosterClass(input.className);
    if (inputNameNorm.length < 2) {
      throw new BadRequestException('Vui lòng nhập họ và tên hợp lệ.');
    }
    if (inputClassNorm.length < 2) {
      throw new BadRequestException('Vui lòng nhập tên lớp hợp lệ (VD: 12A1).');
    }

    const onlineClass = await this.db.onlineClass.findFirst({
      where: { id: input.onlineClassId, published: true },
      select: { id: true, title: true, subjectName: true, teacherName: true },
    });
    if (!onlineClass) {
      throw new NotFoundException('Lớp học bạn chọn không tồn tại hoặc đang đóng.');
    }

    const buildUsernameBase = (fullName: string, cls: string) => {
      const clsSlug = normalizeRosterClass(cls).toLowerCase();
      const nameSlug = normalizeRosterName(fullName).replace(/\s+/g, '');
      return `${clsSlug}.${nameSlug}`.slice(0, 40);
    };
    const generateTempPassword = () => {
      const letters = 'abcdefghjkmnpqrstuvwxyz';
      const uppers = 'ABCDEFGHJKMNPQRSTUVWXYZ';
      const digits = '23456789';
      let pw = uppers[randomInt(uppers.length)]!;
      for (let i = 0; i < 3; i++) pw += letters[randomInt(letters.length)]!;
      for (let i = 0; i < 4; i++) pw += digits[randomInt(digits.length)]!;
      return pw;
    };

    // Authoritative lookup: StudentRoster table (stores Tên + Lớp for lookup)
    const rosterEntry = await this.db.studentRoster.findUnique({
      where: {
        normalizedName_normalizedClass: {
          normalizedName: inputNameNorm,
          normalizedClass: inputClassNorm,
        },
      },
    });
    if (!rosterEntry) {
      throw new NotFoundException(
        `Không tìm thấy học sinh "${input.fullName.trim()}" lớp ${inputClassNorm} trong danh sách tra cứu. Vui lòng kiểm tra lại họ tên, lớp hoặc liên hệ giáo viên.`,
      );
    }

    // Branch B: Claimed roster entry -> allow re-issue ONLY if still strictly unactivated & un-enrolled
    if (rosterEntry.claimedUserId) {
      const existingUser = await this.db.user.findUnique({
        where: { id: rosterEntry.claimedUserId },
        select: {
          id: true,
          username: true,
          fullName: true,
          className: true,
          grade: true,
          active: true,
          mustChangePassword: true,
          googleAccountId: true,
          examAccess: true,
          _count: { select: { classMemberships: true } },
        },
      });
      if (!existingUser || !existingUser.active) {
        throw new NotFoundException(
          'Không tìm thấy tài khoản tương ứng. Vui lòng liên hệ giáo viên.',
        );
      }
      if (
        !existingUser.mustChangePassword ||
        existingUser.googleAccountId ||
        existingUser.examAccess ||
        existingUser._count.classMemberships > 0
      ) {
        throw new ConflictException(
          'Tài khoản của bạn đã được kích hoạt trước đó. Vui lòng đăng nhập bằng mật khẩu của bạn hoặc liên hệ giáo viên nếu quên mật khẩu.',
        );
      }

      const existingRequest = await this.db.classEnrollmentRequest.findUnique({
        where: { userId_classId: { userId: existingUser.id, classId: onlineClass.id } },
        select: { id: true, status: true },
      });
      if (existingRequest?.status === 'REJECTED') {
        throw new ConflictException(
          'Yêu cầu vào lớp này của bạn đã bị từ chối trước đó. Vui lòng liên hệ giáo viên hoặc quản trị viên để được hỗ trợ.',
        );
      }

      // Generate & hash temp password strictly AFTER eligibility checks succeed
      const plainPassword = generateTempPassword();
      const passwordHash = await hashPassword(plainPassword);

      const { alreadyMember } = await this.db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('user:' || ${existingUser.id}, 0))`;
        const memberCount = await tx.onlineClassMember.count({
          where: { userId: existingUser.id },
        });
        if (memberCount > 0) {
          throw new ConflictException(
            'Tài khoản của bạn đã được kích hoạt trước đó. Vui lòng đăng nhập bằng mật khẩu của bạn hoặc liên hệ giáo viên nếu quên mật khẩu.',
          );
        }
        const updated = await tx.user.updateMany({
          where: {
            id: existingUser.id,
            active: true,
            mustChangePassword: true,
            googleAccountId: null,
            examAccess: false,
          },
          data: { passwordHash, mustChangePassword: true },
        });
        if (updated.count === 0) {
          throw new ConflictException(
            'Tài khoản của bạn đã được kích hoạt trước đó. Vui lòng đăng nhập bằng mật khẩu của bạn hoặc liên hệ giáo viên nếu quên mật khẩu.',
          );
        }
        const membership = await tx.onlineClassMember.findUnique({
          where: { classId_userId: { classId: onlineClass.id, userId: existingUser.id } },
          select: { id: true },
        });
        if (!membership) {
          const currentReq = await tx.classEnrollmentRequest.findUnique({
            where: { userId_classId: { userId: existingUser.id, classId: onlineClass.id } },
            select: { id: true, status: true },
          });
          if (currentReq?.status === 'REJECTED') {
            throw new ConflictException(
              'Yêu cầu vào lớp này của bạn đã bị từ chối trước đó. Vui lòng liên hệ giáo viên hoặc quản trị viên để được hỗ trợ.',
            );
          }
          if (!currentReq) {
            await tx.classEnrollmentRequest.create({
              data: { userId: existingUser.id, classId: onlineClass.id, status: 'PENDING' },
            });
            await this.notifyEnrollmentReviewers(tx, {
              classId: onlineClass.id,
              studentFullName: existingUser.fullName,
              studentClassName: existingUser.className,
              body: `Tài khoản ${existingUser.username} vừa đăng ký vào ${onlineClass.title}. Chờ học sinh liên kết Google và quản trị viên duyệt.`,
            });
          } else if (currentReq.status === 'APPROVED') {
            await tx.classEnrollmentRequest.update({
              where: { id: currentReq.id },
              data: {
                status: 'PENDING',
                note: '',
                reviewedById: null,
                reviewedAt: null,
                createdAt: new Date(),
              },
            });
            await this.notifyEnrollmentReviewers(tx, {
              classId: onlineClass.id,
              studentFullName: existingUser.fullName,
              studentClassName: existingUser.className,
              body: `Tài khoản ${existingUser.username} vừa đăng ký vào ${onlineClass.title}. Chờ học sinh liên kết Google và quản trị viên duyệt.`,
            });
          }
        }
        await tx.session.deleteMany({ where: { userId: existingUser.id } });
        await tx.auditLog.create({
          data: {
            userId: existingUser.id,
            event: 'TEMP_PASSWORD_ISSUED',
            resourceId: onlineClass.id,
            metadata: {
              username: existingUser.username,
              fullName: existingUser.fullName,
              className: existingUser.className,
              classTitle: onlineClass.title,
            },
          },
        });
        return { alreadyMember: Boolean(membership) };
      });

      return {
        username: existingUser.username,
        password: plainPassword,
        fullName: existingUser.fullName,
        className: existingUser.className ?? inputClassNorm,
        grade: existingUser.grade,
        onlineClass,
        enrollmentPending: !alreadyMember,
      };
    }

    // Branch A: Unclaimed roster entry -> hash password after lookup, then resolve username atomically in tx
    const plainPassword = generateTempPassword();
    const passwordHash = await hashPassword(plainPassword);
    const baseUsername = buildUsernameBase(rosterEntry.fullName, rosterEntry.className);
    const resolvedGrade = rosterEntry.grade ?? parseGradeFromClass(rosterEntry.className);

    let created: {
      username: string;
      fullName: string;
      className: string | null;
      grade: number | null;
    } | null = null;
    let lastAttemptedUsername = '';
    const maxAttempts = 5;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        created = await this.db.$transaction(async (tx) => {
          let candidateUsername = baseUsername;
          let suffix = 2;
          while (
            candidateUsername === lastAttemptedUsername ||
            (await tx.user.findFirst({
              where: { username: { equals: candidateUsername, mode: 'insensitive' } },
              select: { id: true },
            }))
          ) {
            candidateUsername = `${baseUsername}${suffix++}`;
          }
          lastAttemptedUsername = candidateUsername;

          const user = await tx.user.create({
            data: {
              username: candidateUsername,
              fullName: rosterEntry.fullName,
              passwordHash,
              roles: ['STUDENT'],
              active: true,
              mustChangePassword: true,
              examAccess: false,
              className: rosterEntry.className,
              grade: resolvedGrade,
            },
          });
          const claimed = await tx.studentRoster.updateMany({
            where: { id: rosterEntry.id, claimedUserId: null },
            data: { claimedUserId: user.id },
          });
          if (claimed.count === 0) {
            throw new ConflictException('Tài khoản của bạn đã được đăng ký trước đó.');
          }
          await tx.classEnrollmentRequest.create({
            data: {
              userId: user.id,
              classId: onlineClass.id,
              status: 'PENDING',
            },
          });
          await this.notifyEnrollmentReviewers(tx, {
            classId: onlineClass.id,
            studentFullName: user.fullName,
            studentClassName: user.className,
            body: `Tài khoản ${user.username} vừa đăng ký vào ${onlineClass.title}. Chờ học sinh liên kết Google và quản trị viên duyệt.`,
          });
          await tx.auditLog.create({
            data: {
              userId: user.id,
              event: 'SELF_REGISTER_ROSTER',
              resourceId: onlineClass.id,
              metadata: {
                username: user.username,
                fullName: user.fullName,
                className: user.className,
                classTitle: onlineClass.title,
              },
            },
          });
          return user;
        });
        break;
      } catch (err) {
        if (isUsernameUniqueConflict(err) && attempt < maxAttempts - 1) {
          continue;
        }
        throw err;
      }
    }

    if (!created) {
      throw new ConflictException('Không thể khởi tạo tên đăng nhập duy nhất. Vui lòng thử lại.');
    }

    return {
      username: created.username,
      password: plainPassword,
      fullName: created.fullName,
      className: created.className ?? inputClassNorm,
      grade: created.grade,
      onlineClass,
      enrollmentPending: true,
    };
  }

  private normalizeVnPhone(raw: string): string {
    let cleaned = raw.trim().replace(/[\s.\-()]/g, '');
    if (cleaned.startsWith('+84')) {
      cleaned = `0${cleaned.slice(3)}`;
    } else if (cleaned.startsWith('84') && cleaned.length === 11) {
      cleaned = `0${cleaned.slice(2)}`;
    }
    if (!/^0[35789]\d{8}$/.test(cleaned)) {
      throw new BadRequestException(
        'Số điện thoại không hợp lệ. Vui lòng nhập số di động Việt Nam gồm 10 chữ số (VD: 0912345678).',
      );
    }
    return cleaned;
  }

  private buildRosterUsernameBase(fullName: string, cls: string): string {
    const clsSlug = normalizeRosterClass(cls).toLowerCase();
    const nameSlug = normalizeRosterName(fullName).replace(/\s+/g, '');
    return `${clsSlug}.${nameSlug}`.slice(0, 40);
  }

  async lookupRosterForRegistration(input: {
    fullName: string;
    className: string;
    phone: string;
    onlineClassId: string;
  }) {
    if (await this.getMaintenanceMode()) {
      throw new HttpException(
        'Hệ thống đang thực hiện cập nhật. Tạm thời tạm ngưng đăng ký học sinh, vui lòng quay lại sau.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    const inputNameNorm = normalizeRosterName(input.fullName);
    const inputClassNorm = normalizeRosterClass(input.className);
    if (inputNameNorm.length < 2) {
      throw new BadRequestException('Vui lòng nhập họ và tên hợp lệ.');
    }
    if (inputClassNorm.length < 2) {
      throw new BadRequestException('Vui lòng nhập tên lớp hợp lệ (VD: 12A1).');
    }
    const normalizedPhone = this.normalizeVnPhone(input.phone);

    const onlineClass = await this.db.onlineClass.findFirst({
      where: { id: input.onlineClassId, published: true },
      select: { id: true, title: true, subjectName: true, teacherName: true },
    });
    if (!onlineClass) {
      throw new NotFoundException('Lớp học bạn chọn không tồn tại hoặc đang đóng.');
    }

    const rosterEntry = await this.db.studentRoster.findUnique({
      where: {
        normalizedName_normalizedClass: {
          normalizedName: inputNameNorm,
          normalizedClass: inputClassNorm,
        },
      },
    });
    if (!rosterEntry) {
      throw new NotFoundException(
        `Không tìm thấy học sinh "${input.fullName.trim()}" lớp ${inputClassNorm} trong danh sách tra cứu. Vui lòng kiểm tra lại họ tên, lớp hoặc liên hệ giáo viên.`,
      );
    }

    let suggestedUsername: string;
    if (rosterEntry.claimedUserId) {
      const existingUser = await this.db.user.findUnique({
        where: { id: rosterEntry.claimedUserId },
        select: {
          id: true,
          username: true,
          active: true,
          mustChangePassword: true,
          googleAccountId: true,
          examAccess: true,
          _count: { select: { classMemberships: true } },
        },
      });
      if (!existingUser || !existingUser.active) {
        throw new NotFoundException(
          'Không tìm thấy tài khoản tương ứng. Vui lòng liên hệ giáo viên.',
        );
      }
      if (
        !existingUser.mustChangePassword ||
        existingUser.googleAccountId ||
        existingUser.examAccess ||
        existingUser._count.classMemberships > 0
      ) {
        throw new ConflictException(
          `Tài khoản (${existingUser.username}) đã được đăng ký trước đó. Vui lòng quay lại trang đăng nhập hoặc liên hệ giáo viên nếu quên mật khẩu.`,
        );
      }
      const existingRequest = await this.db.classEnrollmentRequest.findUnique({
        where: { userId_classId: { userId: existingUser.id, classId: onlineClass.id } },
        select: { id: true, status: true },
      });
      if (existingRequest?.status === 'REJECTED') {
        throw new ConflictException(
          'Yêu cầu vào lớp này của bạn đã bị từ chối trước đó. Vui lòng liên hệ giáo viên hoặc quản trị viên để được hỗ trợ.',
        );
      }
      suggestedUsername = existingUser.username;
    } else {
      const base = this.buildRosterUsernameBase(rosterEntry.fullName, rosterEntry.className);
      suggestedUsername = base;
      let suffix = 2;
      while (
        await this.db.user.findFirst({
          where: { username: { equals: suggestedUsername, mode: 'insensitive' } },
          select: { id: true },
        })
      ) {
        suggestedUsername = `${base}${suffix++}`;
      }
    }

    return {
      rosterId: rosterEntry.id,
      fullName: rosterEntry.fullName,
      className: rosterEntry.className,
      grade: rosterEntry.grade ?? parseGradeFromClass(rosterEntry.className),
      phone: normalizedPhone,
      suggestedUsername,
      onlineClass,
    };
  }

  async completeRosterRegistration(
    input: {
      fullName: string;
      className: string;
      phone: string;
      onlineClassId: string;
      password: string;
      confirmPassword: string;
      deviceLabel?: string;
    },
    req: Request,
    res: Response,
  ) {
    if (await this.getMaintenanceMode()) {
      throw new HttpException(
        'Hệ thống đang thực hiện cập nhật. Tạm thời tạm ngưng đăng ký học sinh, vui lòng quay lại sau.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    const inputNameNorm = normalizeRosterName(input.fullName);
    const inputClassNorm = normalizeRosterClass(input.className);
    if (inputNameNorm.length < 2) {
      throw new BadRequestException('Vui lòng nhập họ và tên hợp lệ.');
    }
    if (inputClassNorm.length < 2) {
      throw new BadRequestException('Vui lòng nhập tên lớp hợp lệ (VD: 12A1).');
    }
    const normalizedPhone = this.normalizeVnPhone(input.phone);
    if (input.password.length < 8) {
      throw new BadRequestException('Mật khẩu mới phải có ít nhất 8 ký tự.');
    }
    if (input.password !== input.confirmPassword) {
      throw new BadRequestException('Mật khẩu xác nhận không khớp với mật khẩu mới.');
    }

    const onlineClass = await this.db.onlineClass.findFirst({
      where: { id: input.onlineClassId, published: true },
      select: { id: true, title: true, subjectName: true, teacherName: true },
    });
    if (!onlineClass) {
      throw new NotFoundException('Lớp học bạn chọn không tồn tại hoặc đang đóng.');
    }

    const rosterEntry = await this.db.studentRoster.findUnique({
      where: {
        normalizedName_normalizedClass: {
          normalizedName: inputNameNorm,
          normalizedClass: inputClassNorm,
        },
      },
    });
    if (!rosterEntry) {
      throw new NotFoundException(
        `Không tìm thấy học sinh "${input.fullName.trim()}" lớp ${inputClassNorm} trong danh sách tra cứu. Vui lòng kiểm tra lại họ tên, lớp hoặc liên hệ giáo viên.`,
      );
    }

    const passwordHash = await hashPassword(input.password);
    const rawSessionToken = token();
    const csrfToken = token();
    const now = new Date();
    const ipPrefix = this.getClientIpPrefix(req);
    const uaSummary = (req.header?.('user-agent') ?? '').trim().slice(0, 200) || null;
    const googleConfigured = isGoogleOAuthConfigured();

    let finalUser: FullUserRow | null = null;
    let sessionId = '';

    if (rosterEntry.claimedUserId) {
      const existingUser = await this.db.user.findUnique({
        where: { id: rosterEntry.claimedUserId },
        include: { _count: { select: { classMemberships: true } } },
      });
      if (!existingUser || !existingUser.active) {
        throw new NotFoundException(
          'Không tìm thấy tài khoản tương ứng. Vui lòng liên hệ giáo viên.',
        );
      }
      if (
        !existingUser.mustChangePassword ||
        existingUser.googleAccountId ||
        existingUser.examAccess ||
        existingUser._count.classMemberships > 0
      ) {
        throw new ConflictException(
          'Tài khoản của bạn đã được đăng ký và kích hoạt trước đó. Vui lòng đăng nhập bằng mật khẩu đã đặt.',
        );
      }

      const txResult = await this.db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('user:' || ${existingUser.id}, 0))`;
        const updated = await tx.user.updateMany({
          where: {
            id: existingUser.id,
            active: true,
            mustChangePassword: true,
            googleAccountId: null,
            examAccess: false,
          },
          data: {
            passwordHash,
            mustChangePassword: false,
            phone: normalizedPhone,
          },
        });
        if (updated.count === 0) {
          throw new ConflictException(
            'Tài khoản của bạn đã được đăng ký trước đó. Vui lòng đăng nhập bằng mật khẩu đã đặt.',
          );
        }
        const currentReq = await tx.classEnrollmentRequest.findUnique({
          where: { userId_classId: { userId: existingUser.id, classId: onlineClass.id } },
          select: { id: true, status: true },
        });
        if (currentReq?.status === 'REJECTED') {
          throw new ConflictException(
            'Yêu cầu vào lớp này của bạn đã bị từ chối trước đó. Vui lòng liên hệ giáo viên hoặc quản trị viên.',
          );
        }
        if (!currentReq) {
          await tx.classEnrollmentRequest.create({
            data: { userId: existingUser.id, classId: onlineClass.id, status: 'PENDING' },
          });
          if (!googleConfigured) {
            await this.notifyEnrollmentReviewers(tx, {
              classId: onlineClass.id,
              studentFullName: existingUser.fullName,
              studentClassName: existingUser.className,
              body: `Tài khoản ${existingUser.username} (SĐT: ${normalizedPhone}) vừa đăng ký vào ${onlineClass.title}.`,
            });
          }
        }
        await tx.session.deleteMany({ where: { userId: existingUser.id } });
        const createdSession = await tx.session.create({
          data: {
            userId: existingUser.id,
            tokenHash: digest(rawSessionToken),
            csrfToken,
            expiresAt: new Date(now.getTime() + TRUSTED_SESSION_TTL_MS),
            isSharedDevice: false,
            lastSeenAt: now,
            ipPrefix,
            userAgent: uaSummary,
          },
          select: { id: true },
        });
        await tx.auditLog.create({
          data: {
            userId: existingUser.id,
            event: 'SELF_REGISTER_ROSTER',
            resourceId: onlineClass.id,
            metadata: {
              username: existingUser.username,
              fullName: existingUser.fullName,
              className: existingUser.className,
              phoneProvided: true,
              classTitle: onlineClass.title,
            },
          },
        });
        const reloaded = await tx.user.findUnique({ where: { id: existingUser.id } });
        return { user: reloaded, sessionId: createdSession.id };
      });
      finalUser = txResult.user;
      sessionId = txResult.sessionId;
    } else {
      const baseUsername = this.buildRosterUsernameBase(
        rosterEntry.fullName,
        rosterEntry.className,
      );
      const resolvedGrade = rosterEntry.grade ?? parseGradeFromClass(rosterEntry.className);
      let lastAttemptedUsername = '';
      const maxAttempts = 5;

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
          const txResult = await this.db.$transaction(async (tx) => {
            let candidateUsername = baseUsername;
            let suffix = 2;
            while (
              candidateUsername === lastAttemptedUsername ||
              (await tx.user.findFirst({
                where: { username: { equals: candidateUsername, mode: 'insensitive' } },
                select: { id: true },
              }))
            ) {
              candidateUsername = `${baseUsername}${suffix++}`;
            }
            lastAttemptedUsername = candidateUsername;

            const user = await tx.user.create({
              data: {
                username: candidateUsername,
                fullName: rosterEntry.fullName,
                passwordHash,
                roles: ['STUDENT'],
                active: true,
                mustChangePassword: false,
                examAccess: false,
                className: rosterEntry.className,
                grade: resolvedGrade,
                phone: normalizedPhone,
              },
            });
            const claimed = await tx.studentRoster.updateMany({
              where: { id: rosterEntry.id, claimedUserId: null },
              data: { claimedUserId: user.id },
            });
            if (claimed.count === 0) {
              throw new ConflictException('Tài khoản của bạn đã được đăng ký trước đó.');
            }
            await tx.classEnrollmentRequest.create({
              data: {
                userId: user.id,
                classId: onlineClass.id,
                status: 'PENDING',
              },
            });
            if (!googleConfigured) {
              await this.notifyEnrollmentReviewers(tx, {
                classId: onlineClass.id,
                studentFullName: user.fullName,
                studentClassName: user.className,
                body: `Tài khoản ${user.username} (SĐT: ${normalizedPhone}) vừa đăng ký vào ${onlineClass.title}.`,
              });
            }
            const createdSession = await tx.session.create({
              data: {
                userId: user.id,
                tokenHash: digest(rawSessionToken),
                csrfToken,
                expiresAt: new Date(now.getTime() + TRUSTED_SESSION_TTL_MS),
                isSharedDevice: false,
                lastSeenAt: now,
                ipPrefix,
                userAgent: uaSummary,
              },
              select: { id: true },
            });
            await tx.auditLog.create({
              data: {
                userId: user.id,
                event: 'SELF_REGISTER_ROSTER',
                resourceId: onlineClass.id,
                metadata: {
                  username: user.username,
                  fullName: user.fullName,
                  className: user.className,
                  phoneProvided: true,
                  classTitle: onlineClass.title,
                },
              },
            });
            return { user, sessionId: createdSession.id };
          });
          finalUser = txResult.user;
          sessionId = txResult.sessionId;
          break;
        } catch (err) {
          if (isUsernameUniqueConflict(err) && attempt < maxAttempts - 1) {
            continue;
          }
          throw err;
        }
      }
    }

    if (!finalUser) {
      throw new ConflictException('Không thể khởi tạo tài khoản lúc này. Vui lòng thử lại.');
    }

    // Set session cookie + device cookie placeholder so Google USER_LINK binds this browser cleanly
    this.cookie(res, rawSessionToken, TRUSTED_SESSION_TTL_MS);
    if (!readDeviceTokenCookie(req)) {
      setDeviceCookie(res, generateDeviceToken());
    }

    const enriched = await this.enrichUser(finalUser, {
      sessionId,
      deviceId: null,
      isSharedDevice: false,
    });

    return {
      status: 'AUTHENTICATED' as const,
      user: enriched,
      csrfToken,
      username: finalUser.username,
      fullName: finalUser.fullName,
      className: finalUser.className ?? inputClassNorm,
      grade: finalUser.grade,
      phone: normalizedPhone,
      onlineClass,
      enrollmentPending: true,
    };
  }
}
