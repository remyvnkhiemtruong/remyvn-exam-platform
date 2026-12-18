import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { DbService } from '../common/db.service.ts';
import { SecurityPolicyService } from './security-policy.service.ts';
import {
  RISK_SIGNAL_RULES,
  RISK_SIGNAL_TYPES,
  RiskEngineService,
  type RiskEvaluationResult,
  type RiskSignalInput,
  type RiskSignalType,
} from './risk-engine.service.ts';
import { SecurityRateLimitService } from './security-rate-limit.service.ts';
import { SecurityStoreService } from './security-store.service.ts';
import type {
  ActiveSessionSummary,
  AdminSecurityOverview,
  DeviceChangeEventType,
  ExamTransferRequestSummary,
  ExamTransferStatus,
  Mode,
  SecurityAlertStatus,
  SecurityRiskAlertSummary,
  SecurityRiskReason,
  SecurityRiskSeverity,
  StudentSecurityHistoryItem,
  StudentSecurityOverview,
  TrustedDeviceStatus,
  TrustedDeviceSummary,
  TrustedDeviceVerifyMethod,
} from '../../../../packages/types/src/index.ts';

const SIGNAL_TYPE_SET = new Set<string>(RISK_SIGNAL_TYPES);
const LOOKBACK_24H_MS = 24 * 60 * 60 * 1000;
const ALERT_WINDOW_BUCKET_MS = 6 * 60 * 60 * 1000;
const BULK_ACCESS_WINDOW_SECONDS = 15 * 60;
const BULK_ACCESS_SIGNAL_THRESHOLD = 35;

/**
 * Student-facing security history allowlist.
 * Deliberately excludes internal admin risk notes, raw scores, or unrelated grading audit events.
 */
const STUDENT_HISTORY_EVENTS: Record<string, { titleVi: string; defaultDetailVi: string }> = {
  LOGIN: {
    titleVi: 'Đăng nhập tài khoản',
    defaultDetailVi: 'Đăng nhập thành công vào hệ thống.',
  },
  LOGIN_SUCCESS: {
    titleVi: 'Đăng nhập tài khoản',
    defaultDetailVi: 'Đăng nhập thành công vào hệ thống.',
  },
  LOGOUT: {
    titleVi: 'Đăng xuất',
    defaultDetailVi: 'Phiên đăng nhập đã được kết thúc.',
  },
  PASSWORD_CHANGED: {
    titleVi: 'Đổi mật khẩu',
    defaultDetailVi: 'Mật khẩu tài khoản đã được cập nhật.',
  },
  USER_GOOGLE_LINKED: {
    titleVi: 'Liên kết tài khoản Google',
    defaultDetailVi: 'Tài khoản đã được liên kết với tài khoản Google.',
  },
  USER_GOOGLE_UNLINKED: {
    titleVi: 'Gỡ liên kết tài khoản Google',
    defaultDetailVi: 'Liên kết Google của tài khoản đã được gỡ bỏ bởi quản trị viên.',
  },
  ADMIN_USER_GOOGLE_UNLINKED: {
    titleVi: 'Gỡ liên kết tài khoản Google',
    defaultDetailVi: 'Liên kết Google của tài khoản đã được gỡ bỏ bởi quản trị viên.',
  },
  GOOGLE_REVERIFY_SUCCESS: {
    titleVi: 'Xác minh lại Google thành công',
    defaultDetailVi: 'Đã xác minh khớp đúng tài khoản Google đã liên kết.',
  },
  GOOGLE_REVERIFY_MISMATCH: {
    titleVi: 'Xác minh Google không khớp tài khoản',
    defaultDetailVi: 'Tài khoản Google vừa chọn không khớp với tài khoản đã liên kết trước đó.',
  },
  TRUSTED_DEVICE_REGISTERED: {
    titleVi: 'Đăng ký thiết bị tin cậy mới',
    defaultDetailVi: 'Một thiết bị mới đã được xác minh và đánh dấu tin cậy.',
  },
  TRUSTED_DEVICE_SELF_REPLACED: {
    titleVi: 'Tự thay thế thiết bị tin cậy',
    defaultDetailVi: 'Một thiết bị tin cậy cũ đã được thay bằng thiết bị mới.',
  },
  DEVICE_TRUSTED: {
    titleVi: 'Thêm thiết bị tin cậy',
    defaultDetailVi: 'Một thiết bị mới đã được xác minh và đánh dấu tin cậy.',
  },
  DEVICE_VERIFIED: {
    titleVi: 'Xác minh thiết bị mới',
    defaultDetailVi: 'Hoàn tất xác minh thiết bị qua Google.',
  },
  DEVICE_RENAMED: {
    titleVi: 'Đổi tên thiết bị',
    defaultDetailVi: 'Tên hiển thị của thiết bị đã được cập nhật.',
  },
  DEVICE_REPLACED: {
    titleVi: 'Thay thế thiết bị tin cậy',
    defaultDetailVi: 'Một thiết bị tin cậy cũ đã được thay bằng thiết bị mới.',
  },
  DEVICE_REVOKED: {
    titleVi: 'Thu hồi thiết bị từ xa',
    defaultDetailVi: 'Thiết bị và các phiên liên quan đã bị thu hồi.',
  },
  DEVICE_LOST_REPORTED: {
    titleVi: 'Báo mất/hỏng thiết bị',
    defaultDetailVi: 'Thiết bị đã được thu hồi khẩn cấp theo yêu cầu báo mất/hỏng.',
  },
  DEVICE_RECOVERY_ADMIN: {
    titleVi: 'Quản trị viên hỗ trợ khôi phục thiết bị',
    defaultDetailVi: 'Quản trị viên đã xử lý yêu cầu khôi phục thiết bị cho tài khoản của bạn.',
  },
  LOGIN_CHALLENGE_CANCELLED: {
    titleVi: 'Hủy bước xác minh đăng nhập',
    defaultDetailVi: 'Yêu cầu xác minh đăng nhập trên máy mới đã được hủy.',
  },
  SESSION_REVOKED: {
    titleVi: 'Đăng xuất phiên từ xa',
    defaultDetailVi: 'Một hoặc nhiều phiên đăng nhập khác đã được thu hồi.',
  },
  SESSION_TAKEOVER_CONFIRMED: {
    titleVi: 'Chuyển phiên sang thiết bị mới',
    defaultDetailVi: 'Phiên cũ đã kết thúc do tài khoản xác nhận chuyển sang phiên mới.',
  },
  SESSION_TAKEN_OVER: {
    titleVi: 'Chuyển phiên đăng nhập',
    defaultDetailVi: 'Phiên cũ đã kết thúc do tài khoản đăng nhập trên phiên mới.',
  },
  ADMIN_SESSION_REVOKED: {
    titleVi: 'Quản trị viên thu hồi phiên đăng nhập',
    defaultDetailVi: 'Một phiên đăng nhập đã bị thu hồi bởi quản trị viên.',
  },
  ADMIN_USER_SESSIONS_REVOKED: {
    titleVi: 'Quản trị viên đăng xuất toàn bộ phiên',
    defaultDetailVi: 'Toàn bộ phiên đăng nhập đã bị đăng xuất bởi quản trị viên.',
  },
  EXAM_TRANSFER_REQUESTED: {
    titleVi: 'Gửi yêu cầu chuyển máy thi',
    defaultDetailVi: 'Đã gửi yêu cầu chuyển thiết bị cho lượt thi đang thực hiện.',
  },
  EXAM_TRANSFER_APPROVED: {
    titleVi: 'Yêu cầu chuyển máy thi được duyệt',
    defaultDetailVi: 'Giáo viên hoặc quản trị viên đã chấp thuận chuyển máy thi.',
  },
  EXAM_TRANSFER_REJECTED: {
    titleVi: 'Yêu cầu chuyển máy thi bị từ chối',
    defaultDetailVi: 'Yêu cầu chuyển thiết bị trong giờ thi chưa được chấp thuận.',
  },
  EXAM_TRANSFER_CONSUMED: {
    titleVi: 'Hoàn tất chuyển quyền làm bài',
    defaultDetailVi: 'Quyền làm bài đã được chuyển sang thiết bị mới thành công.',
  },
  ATTEMPT_CONTROL_TRANSFERRED: {
    titleVi: 'Chuyển quyền làm bài sang thiết bị mới',
    defaultDetailVi: 'Quyền điều khiển bài thi đã được chuyển sang thiết bị mới.',
  },
  EXAM_CONTROL_TRANSFERRED: {
    titleVi: 'Hoàn tất chuyển quyền phòng thi',
    defaultDetailVi: 'Quyền làm bài đã được chuyển sang thiết bị mới thành công.',
  },
  ADMIN_MFA_TOTP_ENABLED: {
    titleVi: 'Bật xác thực hai bước (TOTP)',
    defaultDetailVi: 'Xác thực hai bước đã được kích hoạt cho tài khoản.',
  },
  ADMIN_MFA_DISABLED: {
    titleVi: 'Tắt xác thực hai bước (MFA)',
    defaultDetailVi: 'Xác thực hai bước đã được tắt cho tài khoản.',
  },
  ADMIN_PASSKEY_REGISTERED: {
    titleVi: 'Đăng ký khóa truy cập (Passkey)',
    defaultDetailVi: 'Đã thêm khóa xác thực truy cập cho tài khoản.',
  },
  ADMIN_PASSKEY_REVOKED: {
    titleVi: 'Gỡ khóa truy cập (Passkey)',
    defaultDetailVi: 'Một khóa xác thực truy cập đã bị gỡ bỏ.',
  },
  MFA_ENABLED: {
    titleVi: 'Bật xác thực hai bước (MFA)',
    defaultDetailVi: 'Xác thực hai bước đã được kích hoạt cho tài khoản.',
  },
  MFA_DISABLED: {
    titleVi: 'Tắt xác thực hai bước (MFA)',
    defaultDetailVi: 'Xác thực hai bước đã được tắt cho tài khoản.',
  },
  PASSKEY_REGISTERED: {
    titleVi: 'Đăng ký khóa truy cập (Passkey)',
    defaultDetailVi: 'Đã thêm khóa xác thực truy cập cho tài khoản.',
  },
  PASSKEY_REVOKED: {
    titleVi: 'Gỡ khóa truy cập (Passkey)',
    defaultDetailVi: 'Một khóa xác thực truy cập đã bị gỡ bỏ.',
  },
};

export interface RecordAndEvaluateSignalInput {
  userId: string;
  signalType: RiskSignalType;
  deviceId?: string | null;
  deviceLabel?: string | null;
  attemptId?: string | null;
  sessionId?: string | null;
  ip?: string | null;
  ipPrefix?: string | null;
  windowKey?: string;
  sameDevice?: boolean;
  ipChangedOnly?: boolean;
  sharedIpTrigger?: boolean;
  accountScopedOnly?: boolean;
  count?: number;
  note?: string;
  metadata?: Record<string, unknown>;
  now?: Date;
}

export interface RecordAndEvaluateSignalResult {
  monitoringEnabled: boolean;
  deduplicated: boolean;
  eventId: string | null;
  alertId: string | null;
  notifiedAdminCount: number;
  evaluation: RiskEvaluationResult;
}

const SENSITIVE_METADATA_KEY_RE =
  /(cookie|token|secret|password|hash|otp|private|jwk|answer|solution|rawip|authorization)/i;

function sanitizeMetadata(input: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!input) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (SENSITIVE_METADATA_KEY_RE.test(key)) continue;
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      value === null
    ) {
      out[key] = typeof value === 'string' ? value.slice(0, 300) : value;
    }
  }
  return out;
}

function mapScoreToSeverity(score: number): SecurityRiskSeverity {
  if (score >= 85) return 'CRITICAL';
  if (score >= 70) return 'HIGH';
  if (score >= 35) return 'MEDIUM';
  return 'LOW';
}

function asRiskReasons(raw: Prisma.JsonValue | null | undefined): SecurityRiskReason[] {
  if (!Array.isArray(raw)) return [];
  const out: SecurityRiskReason[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.signalType !== 'string' || typeof obj.labelVi !== 'string') continue;
    out.push({
      signalType: obj.signalType,
      labelVi: obj.labelVi,
      detailVi: typeof obj.detailVi === 'string' ? obj.detailVi : '',
      scoreContribution: typeof obj.scoreContribution === 'number' ? obj.scoreContribution : 0,
      occurrences: typeof obj.occurrences === 'number' ? obj.occurrences : 1,
      windowMinutes: typeof obj.windowMinutes === 'number' ? obj.windowMinutes : 60,
      lastObservedAt:
        typeof obj.lastObservedAt === 'string' ? obj.lastObservedAt : new Date().toISOString(),
    });
  }
  return out;
}

function formatDeviceLabel(
  device:
    | {
        label?: string | null;
        browserName?: string | null;
        osName?: string | null;
      }
    | null
    | undefined,
): string {
  if (!device) return 'Thiết bị chưa xác định';
  if (device.label?.trim()) return device.label.trim();
  const parts = [device.browserName?.trim(), device.osName?.trim()].filter(Boolean);
  return parts.length > 0 ? parts.join(' trên ') : 'Trình duyệt web';
}

export function mapTrustedDeviceSummary(
  d: {
    id: string;
    label: string;
    browserName: string;
    osName: string;
    status: string;
    verifiedVia: string;
    isSharedDevice: boolean;
    publicKeyJwk: Prisma.JsonValue | null;
    keyFingerprint: string | null;
    lastIpPrefix: string | null;
    lastSeenAt: Date;
    createdAt: Date;
    revokedAt: Date | null;
    revokedReason: string | null;
  },
  opts?: { currentDeviceId?: string | null; activeDeviceIds?: Set<string> },
): TrustedDeviceSummary {
  return {
    id: d.id,
    label: formatDeviceLabel(d),
    browserName: d.browserName,
    osName: d.osName,
    status: d.status as TrustedDeviceStatus,
    verifiedVia: d.verifiedVia as TrustedDeviceVerifyMethod,
    isSharedDevice: d.isSharedDevice,
    hasPopKey: Boolean(d.publicKeyJwk || d.keyFingerprint),
    ...(opts?.currentDeviceId !== undefined
      ? { isCurrentDevice: d.id === opts.currentDeviceId }
      : {}),
    ...(opts?.activeDeviceIds !== undefined
      ? { hasActiveSession: opts.activeDeviceIds.has(d.id) }
      : {}),
    lastIpPrefix: d.lastIpPrefix ?? null,
    lastSeenAt: d.lastSeenAt.toISOString(),
    createdAt: d.createdAt.toISOString(),
    revokedAt: d.revokedAt?.toISOString() ?? null,
    revokedReason: d.revokedReason ?? null,
  };
}

export function mapExamTransferSummary(r: {
  id: string;
  attemptId: string;
  targetClassId: string | null;
  status: string;
  reason: string;
  reviewNote: string;
  ipPrefix: string | null;
  approvedAt: Date | null;
  consumedAt: Date | null;
  expiresAt: Date;
  createdAt: Date;
  user: { id: string; username: string; fullName: string; className: string | null };
  approvedBy?: { id: string; fullName: string; username: string } | null;
  targetClass?: { id: string; title: string } | null;
  attempt: {
    id: string;
    mode: string;
    deadline: Date;
    hardDeadline?: Date | null;
    version: { exam: { id: string; title: string; typeCode: string } };
  };
}): ExamTransferRequestSummary {
  const effectiveDeadline =
    r.attempt.hardDeadline && r.attempt.hardDeadline < r.attempt.deadline
      ? r.attempt.hardDeadline
      : r.attempt.deadline;
  return {
    id: r.id,
    attemptId: r.attemptId,
    examTitle: r.attempt.version.exam.title,
    examTypeCode: r.attempt.version.exam.typeCode,
    mode: r.attempt.mode as Mode,
    attemptDeadline: effectiveDeadline.toISOString(),
    student: {
      id: r.user.id,
      username: r.user.username,
      fullName: r.user.fullName,
      className: r.user.className ?? null,
    },
    targetClassId: r.targetClassId ?? null,
    targetClassName: r.targetClass?.title ?? null,
    status: r.status as ExamTransferStatus,
    reason: r.reason,
    reviewNote: r.reviewNote,
    ipPrefix: r.ipPrefix ?? null,
    approvedByName: r.approvedBy?.fullName ?? null,
    approvedAt: r.approvedAt?.toISOString() ?? null,
    consumedAt: r.consumedAt?.toISOString() ?? null,
    expiresAt: r.expiresAt.toISOString(),
    createdAt: r.createdAt.toISOString(),
  };
}

export function mapSecurityAlertSummary(a: {
  id: string;
  userId: string;
  severity: string;
  signalType: string;
  scoreDelta: number;
  confidence: string;
  status: string;
  explanation: string;
  reasons: Prisma.JsonValue;
  reviewNote: string;
  reviewedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  user: { id: string; username: string; fullName: string; className: string | null };
  reviewedBy?: { id: string; fullName: string; username: string } | null;
}): SecurityRiskAlertSummary {
  return {
    id: a.id,
    userId: a.userId,
    student: {
      id: a.user.id,
      username: a.user.username,
      fullName: a.user.fullName,
      className: a.user.className ?? null,
    },
    severity: a.severity as SecurityRiskSeverity,
    signalType: a.signalType,
    scoreDelta: a.scoreDelta,
    confidence: a.confidence === 'HIGH' || a.confidence === 'LOW' ? a.confidence : 'MEDIUM',
    status: a.status as SecurityAlertStatus,
    explanation: a.explanation,
    reasons: asRiskReasons(a.reasons),
    reviewNote: a.reviewNote,
    reviewedByName: a.reviewedBy?.fullName ?? null,
    reviewedAt: a.reviewedAt?.toISOString() ?? null,
    createdAt: a.createdAt.toISOString(),
    updatedAt: a.updatedAt.toISOString(),
  };
}

@Injectable()
export class SecurityMonitoringService {
  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(SecurityStoreService) private readonly securityStore: SecurityStoreService,
    @Inject(SecurityPolicyService) private readonly policy: SecurityPolicyService,
    @Inject(RiskEngineService) private readonly riskEngine: RiskEngineService,
    @Inject(SecurityRateLimitService) private readonly rateLimit: SecurityRateLimitService,
  ) {}

  /**
   * Records a security risk signal, evaluates the user's recent rolling window via RiskEngineService,
   * upserts an explainable SecurityAlert when the threshold is reached, and notifies active ADMINs
   * on new HIGH/CRITICAL alerts (deduplicated to prevent notification spam).
   */
  async recordAndEvaluateSignal(
    input: RecordAndEvaluateSignalInput,
  ): Promise<RecordAndEvaluateSignalResult> {
    const now = input.now ?? new Date();
    const nowMs = now.getTime();
    const safeIpPrefix = input.ip
      ? this.policy.redactIpPrefix(input.ip)
      : input.ipPrefix
        ? this.policy.redactIpPrefix(input.ipPrefix.replace(/\/\d+$/, ''))
        : null;

    const incomingRule = RISK_SIGNAL_RULES[input.signalType];
    const eventWindowKey =
      input.windowKey?.trim() ||
      `b${Math.floor(nowMs / incomingRule.dedupeBucketMs)}${
        input.attemptId ? `:att:${input.attemptId}` : input.deviceId ? `:dev:${input.deviceId}` : ''
      }`;

    const incomingSignal: RiskSignalInput = {
      userId: input.userId,
      signalType: input.signalType,
      occurredAt: now,
      windowKey: eventWindowKey,
      ip: input.ip,
      ipPrefix: safeIpPrefix,
      deviceId: input.deviceId ?? null,
      deviceLabel: input.deviceLabel ?? null,
      resourceId: input.attemptId ?? null,
      sameDevice: input.sameDevice,
      ipChangedOnly: input.ipChangedOnly,
      sharedIpTrigger: input.sharedIpTrigger,
      accountScopedOnly: input.accountScopedOnly,
      count: input.count,
      note: input.note,
    };

    if (!this.policy.isMonitoringEnabled()) {
      const evaluation = this.riskEngine.evaluate(input.userId, [incomingSignal], now);
      return {
        monitoringEnabled: false,
        deduplicated: false,
        eventId: null,
        alertId: null,
        notifiedAdminCount: 0,
        evaluation,
      };
    }

    const recentRows = await this.securityStore.listUserRiskEvents(input.userId, {
      since: new Date(nowMs - LOOKBACK_24H_MS),
      limit: 100,
    });

    const historicalSignals: RiskSignalInput[] = [];
    for (const row of recentRows) {
      if (!SIGNAL_TYPE_SET.has(row.signalType)) continue;
      const meta =
        row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
          ? (row.metadata as Record<string, unknown>)
          : {};
      historicalSignals.push({
        userId: row.userId,
        signalType: row.signalType as RiskSignalType,
        occurredAt: row.createdAt,
        windowKey: row.windowKey,
        ipPrefix: row.ipPrefix,
        deviceId: row.deviceId,
        deviceLabel: typeof meta.deviceLabel === 'string' ? meta.deviceLabel : null,
        resourceId: row.attemptId,
        sameDevice: meta.sameDevice === true,
        ipChangedOnly: meta.ipChangedOnly === true,
        sharedIpTrigger: meta.sharedIpTrigger === true,
        accountScopedOnly: meta.accountScopedOnly === true,
        count: typeof meta.count === 'number' ? meta.count : undefined,
      });
    }

    const evaluation = this.riskEngine.evaluate(
      input.userId,
      [...historicalSignals, incomingSignal],
      now,
    );

    const matchedTriggered = evaluation.triggeredSignals.find(
      (s) => s.signalType === input.signalType && s.windowKey === eventWindowKey,
    );
    const matchedSuppressed = evaluation.suppressedSignals.find(
      (s) => s.signalType === input.signalType,
    );

    const eventScoreDelta = matchedTriggered ? Math.round(matchedTriggered.effectiveWeight) : 0;
    const eventSeverity = mapScoreToSeverity(matchedTriggered ? matchedTriggered.baseWeight : 0);
    const eventExplanation =
      matchedTriggered?.explanationVi ?? matchedSuppressed?.explanationVi ?? incomingRule.labelVi;

    const reasons: SecurityRiskReason[] = evaluation.triggeredSignals.map((s) => ({
      signalType: s.signalType,
      labelVi: s.labelVi,
      detailVi: s.explanationVi,
      scoreContribution: s.effectiveWeight,
      occurrences: s.occurrenceCount,
      windowMinutes: Math.round(RISK_SIGNAL_RULES[s.signalType].windowMs / 60_000),
      lastObservedAt: s.occurredAt,
    }));

    const alertSeverity = mapScoreToSeverity(evaluation.score);
    const primaryAlertSignal = evaluation.triggeredSignals[0]?.signalType ?? input.signalType;
    const alertWindowKey = `alert:${Math.floor(nowMs / ALERT_WINDOW_BUCKET_MS)}`;

    const safeMeta = sanitizeMetadata({
      ...(input.metadata ?? {}),
      ...(input.deviceLabel ? { deviceLabel: input.deviceLabel } : {}),
      ...(input.sameDevice ? { sameDevice: true } : {}),
      ...(input.ipChangedOnly ? { ipChangedOnly: true } : {}),
      ...(input.sharedIpTrigger ? { sharedIpTrigger: true } : {}),
      ...(input.accountScopedOnly ? { accountScopedOnly: true } : {}),
      ...(input.count !== undefined ? { count: input.count } : {}),
      mode: evaluation.mode,
      recommendedAction: evaluation.recommendedAction,
      effectiveAction: evaluation.effectiveAction,
    });

    const recorded = await this.securityStore.recordRiskSignal({
      userId: input.userId,
      deviceId: input.deviceId ?? null,
      attemptId: input.attemptId ?? null,
      sessionId: input.sessionId ?? null,
      ipPrefix: safeIpPrefix,
      severity: eventSeverity,
      signalType: input.signalType,
      scoreDelta: eventScoreDelta,
      windowKey: eventWindowKey,
      explanation: eventExplanation,
      metadata: safeMeta,
      dedupeInWindow: true,
      retentionDays: this.policy.getMonitoringRetentionDays(),
      now,
      ...(evaluation.shouldCreateAlert
        ? {
            upsertAlert: {
              signalType: primaryAlertSignal,
              severity: alertSeverity,
              confidence: evaluation.confidence,
              explanation: evaluation.summaryVi,
              reasons,
              scoreMode: 'SET',
              scoreValue: Math.round(evaluation.score),
              metadata: {
                alertWindowKey,
                mode: evaluation.mode,
                recommendedAction: evaluation.recommendedAction,
                effectiveAction: evaluation.effectiveAction,
                distinctSignalTypes: evaluation.distinctSignalTypes,
                windowSpanMinutes: evaluation.windowSpanMinutes,
              },
            },
          }
        : {}),
    });

    let notifiedAdminCount = 0;
    if (
      evaluation.shouldCreateAlert &&
      recorded.alert &&
      (alertSeverity === 'HIGH' || alertSeverity === 'CRITICAL')
    ) {
      const notifyKey = `alert_notify:user:${input.userId}:${alertSeverity}`;
      const notifyCounter = await this.rateLimit.incrementCounter(notifyKey, 3600, 1);
      if (notifyCounter.count === 1) {
        const [subjectUser, admins] = await Promise.all([
          this.db.user.findUnique({
            where: { id: input.userId },
            select: { username: true, fullName: true, className: true },
          }),
          this.db.user.findMany({
            where: { active: true, roles: { has: 'ADMIN' } },
            select: { id: true },
          }),
        ]);
        if (admins.length > 0) {
          const subjectLabel = subjectUser
            ? `${subjectUser.fullName} (${subjectUser.username})`
            : input.userId;
          const res = await this.db.notification.createMany({
            data: admins.map((a) => ({
              userId: a.id,
              type: 'SYSTEM',
              title: `Cảnh báo rủi ro bảo mật (${alertSeverity}): ${subjectLabel}`.slice(0, 200),
              body: evaluation.summaryVi.slice(0, 500),
              href: '/admin?tab=security',
            })),
          });
          notifiedAdminCount = res.count;
        }
      }
    }

    return {
      monitoringEnabled: true,
      deduplicated: recorded.deduplicated,
      eventId: recorded.event.id,
      alertId: recorded.alert?.id ?? null,
      notifiedAdminCount,
      evaluation,
    };
  }

  /**
   * Tracks bulk exam/content access frequency per account via Redis/memory fallback and emits
   * `BULK_CONTENT_ACCESS` when an individual account exceeds the 15-minute learning threshold.
   */
  async trackContentAccess(params: {
    userId: string;
    resourceType: string;
    resourceId: string;
    ip?: string | null;
    sessionId?: string | null;
    deviceId?: string | null;
  }): Promise<{ count: number; triggeredRiskSignal: boolean }> {
    const counter = await this.rateLimit.incrementCounter(
      `bulk_content:${params.userId}`,
      BULK_ACCESS_WINDOW_SECONDS,
      1,
    );
    if (counter.count === BULK_ACCESS_SIGNAL_THRESHOLD) {
      await this.recordAndEvaluateSignal({
        userId: params.userId,
        signalType: 'BULK_CONTENT_ACCESS',
        ip: params.ip,
        sessionId: params.sessionId ?? null,
        deviceId: params.deviceId ?? null,
        accountScopedOnly: true,
        count: counter.count,
        metadata: {
          resourceType: params.resourceType,
          resourceId: params.resourceId,
          windowSeconds: BULK_ACCESS_WINDOW_SECONDS,
        },
      });
      return { count: counter.count, triggeredRiskSignal: true };
    }
    return { count: counter.count, triggeredRiskSignal: false };
  }

  async getStudentSecurityOverview(
    userId: string,
    currentSessionId: string,
    currentDeviceId: string | null,
    sharedDevice: boolean,
  ): Promise<StudentSecurityOverview> {
    const [devices, sessions, quota, transfers, activeAttempts] = await Promise.all([
      this.securityStore.listUserDevices(userId, { includeRevoked: true }),
      this.securityStore.listActiveSessions({ userId }),
      this.securityStore.getDeviceChangeQuotaStatus(userId, {
        limit: this.policy.getMaxSelfReplacements30d(),
      }),
      this.securityStore.listExamTransferRequests({ userId, limit: 20 }),
      this.securityStore.listActiveAttemptsForUser(userId),
    ]);

    const activeDeviceIds = new Set(
      sessions.map((s) => s.deviceId).filter((id): id is string => Boolean(id)),
    );
    const activeAttemptBySession = new Map<string, string>();
    for (const att of activeAttempts) {
      if (att.boundSessionId) {
        activeAttemptBySession.set(att.boundSessionId, att.version.exam.title);
      }
    }

    return {
      devicePolicyEnabled: this.policy.isAntiShareDevicePolicyEnabled(),
      examLockEnabled: this.policy.isExamLockEnabled(),
      maxTrustedDevices: this.policy.getMaxTrustedDevices(),
      quota: {
        used: quota.used,
        limit: quota.limit,
        windowDays: quota.windowDays,
        remaining: quota.remaining,
        nextAvailableAt: quota.nextAvailableAt?.toISOString() ?? null,
      },
      currentSessionId,
      currentDeviceId,
      sharedDevice,
      devices: devices.map((d) => mapTrustedDeviceSummary(d, { currentDeviceId, activeDeviceIds })),
      sessions: sessions.map((s) => {
        const activeExamTitle = activeAttemptBySession.get(s.id) ?? null;
        return {
          id: s.id,
          deviceId: s.deviceId ?? null,
          deviceLabel: formatDeviceLabel(s.device),
          isSharedDevice: s.isSharedDevice,
          isCurrentSession: s.id === currentSessionId,
          ipPrefix: s.ipPrefix ?? null,
          hasActiveExam: Boolean(activeExamTitle),
          activeExamTitle,
          mfaVerifiedAt: s.mfaVerifiedAt?.toISOString() ?? null,
          stepUpVerifiedAt: s.stepUpVerifiedAt?.toISOString() ?? null,
          lastSeenAt: s.lastSeenAt?.toISOString() ?? null,
          createdAt: s.createdAt.toISOString(),
          expiresAt: s.expiresAt.toISOString(),
        };
      }),
      transferRequests: transfers.map(mapExamTransferSummary),
    };
  }

  async listStudentSecurityHistory(
    userId: string,
    page = 1,
    pageSize = 20,
  ): Promise<{
    items: StudentSecurityHistoryItem[];
    total: number;
    page: number;
    pageSize: number;
  }> {
    const safePage = Math.max(1, Math.trunc(page));
    const safePageSize = Math.max(1, Math.min(50, Math.trunc(pageSize)));
    const allowedEvents = Object.keys(STUDENT_HISTORY_EVENTS);

    const where: Prisma.AuditLogWhereInput = {
      userId,
      event: { in: allowedEvents },
    };

    const [rows, total] = await Promise.all([
      this.db.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (safePage - 1) * safePageSize,
        take: safePageSize,
        select: {
          id: true,
          event: true,
          metadata: true,
          createdAt: true,
        },
      }),
      this.db.auditLog.count({ where }),
    ]);

    const items: StudentSecurityHistoryItem[] = rows.map((row) => {
      const mapping = STUDENT_HISTORY_EVENTS[row.event] ?? {
        titleVi: 'Hoạt động bảo mật',
        defaultDetailVi: 'Ghi nhận thao tác bảo mật trên tài khoản.',
      };
      const meta =
        row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
          ? (row.metadata as Record<string, unknown>)
          : {};
      const ipPrefix =
        typeof meta.ipPrefix === 'string'
          ? this.policy.redactIpPrefix(meta.ipPrefix.replace(/\/\d+$/, ''))
          : null;
      const deviceLabel =
        typeof meta.deviceLabel === 'string' && meta.deviceLabel.trim()
          ? meta.deviceLabel.trim().slice(0, 80)
          : null;
      const detailVi = deviceLabel
        ? `${mapping.defaultDetailVi} (Thiết bị: ${deviceLabel})`
        : mapping.defaultDetailVi;

      return {
        id: row.id,
        event: row.event,
        titleVi: mapping.titleVi,
        detailVi,
        ipPrefix,
        createdAt: row.createdAt.toISOString(),
      };
    });

    return { items, total, page: safePage, pageSize: safePageSize };
  }

  async renameStudentDevice(userId: string, deviceId: string, label: string) {
    const cleaned = label.trim().slice(0, 120);
    if (cleaned.length < 2) {
      throw new BadRequestException('Tên thiết bị cần tối thiểu 2 ký tự.');
    }
    const device = await this.securityStore.findDeviceById(deviceId);
    if (!device || device.userId !== userId) {
      throw new NotFoundException('Không tìm thấy thiết bị.');
    }
    if (device.status !== 'ACTIVE') {
      throw new BadRequestException('Không thể đổi tên thiết bị đã bị thu hồi.');
    }

    await this.securityStore.touchTrustedDevice(device.id, { label: cleaned });
    await this.db.auditLog.create({
      data: {
        userId,
        event: 'DEVICE_RENAMED',
        resourceId: device.id,
        metadata: { deviceId: device.id, deviceLabel: cleaned },
      },
    });
    return { id: device.id, label: cleaned };
  }

  /**
   * Student remote device revoke.
   * When `lostDevice === true`, records LOST_DEVICE_REVOKE with `countsTowardQuota: false`
   * so students can ALWAYS immediately secure a lost/stolen device regardless of 30-day quota!
   */
  async revokeStudentDevice(
    userId: string,
    deviceId: string,
    opts: { reason?: string; lostDevice?: boolean; ip?: string | null },
  ) {
    const isLost = Boolean(opts.lostDevice);
    const eventType: DeviceChangeEventType = isLost ? 'LOST_DEVICE_REVOKE' : 'USER_REVOKE';
    const revokedReason =
      opts.reason?.trim() ||
      (isLost ? 'Học sinh báo mất hoặc hỏng thiết bị' : 'Học sinh tự thu hồi thiết bị từ xa');

    const result = await this.securityStore.revokeTrustedDevice({
      userId,
      deviceId,
      revokedById: userId,
      revokedReason,
      sessionRevokeReason: 'DEVICE_REVOKED',
      eventType,
      countsTowardQuota: false,
      metadata: { lostDevice: isLost },
    });

    if (!result.found) {
      throw new NotFoundException('Không tìm thấy thiết bị.');
    }

    const ipPrefix = this.policy.redactIpPrefix(opts.ip);
    await this.db.auditLog.create({
      data: {
        userId,
        event: isLost ? 'DEVICE_LOST_REPORTED' : 'DEVICE_REVOKED',
        resourceId: deviceId,
        metadata: {
          deviceId,
          lostDevice: isLost,
          revokedSessionCount: result.revokedSessionCount,
          ...(ipPrefix ? { ipPrefix } : {}),
        },
      },
    });

    return {
      ok: true,
      deviceId: result.deviceId,
      alreadyRevoked: result.alreadyRevoked,
      revokedSessionCount: result.revokedSessionCount,
      lostDevice: isLost,
      countsTowardQuota: false,
    };
  }

  async revokeStudentSession(userId: string, sessionId: string, ip?: string | null) {
    const count = await this.securityStore.revokeSession(sessionId, 'LOGOUT', { userId });
    if (count === 0) {
      throw new NotFoundException('Không tìm thấy phiên đăng nhập đang hoạt động.');
    }
    const ipPrefix = this.policy.redactIpPrefix(ip);
    await this.db.auditLog.create({
      data: {
        userId,
        event: 'SESSION_REVOKED',
        resourceId: sessionId,
        metadata: {
          scope: 'SINGLE',
          ...(ipPrefix ? { ipPrefix } : {}),
        },
      },
    });
    return { ok: true, revokedCount: count };
  }

  async revokeOtherStudentSessions(userId: string, currentSessionId: string, ip?: string | null) {
    const revokedCount = await this.securityStore.revokeAllUserSessions(userId, 'LOGOUT', {
      exceptSessionId: currentSessionId,
    });
    const ipPrefix = this.policy.redactIpPrefix(ip);
    await this.db.auditLog.create({
      data: {
        userId,
        event: 'SESSION_REVOKED',
        resourceId: userId,
        metadata: {
          scope: 'ALL_OTHERS',
          revokedCount,
          ...(ipPrefix ? { ipPrefix } : {}),
        },
      },
    });
    return { ok: true, revokedCount };
  }

  async getAdminOverview(
    actorId: string,
    actorRoles: string[],
    stepUpValidUntil: string | null,
  ): Promise<AdminSecurityOverview> {
    const isAdmin = actorRoles.includes('ADMIN');
    const mfaCred = await this.securityStore.getMfaCredential(actorId);
    const mfaEnabled = mfaCred?.status === 'ACTIVE';

    if (isAdmin) {
      const metrics = await this.securityStore.getSecurityMetricsSnapshot();
      return {
        isAdmin: true,
        pendingTransferCount: metrics.pendingTransferCount,
        activeSessionCount: metrics.activeSessionCount,
        distinctActiveUsers: metrics.distinctActiveUsers,
        multiDeviceUserCount: metrics.multiDeviceUserCount,
        openAlertCounts: {
          high: metrics.openAlertCounts.high,
          medium: metrics.openAlertCounts.medium,
          low: metrics.openAlertCounts.low,
          total: metrics.openAlertCounts.total,
        },
        mfaEnabled,
        stepUpValidUntil,
        policy: this.policy.getPolicy(),
      };
    }

    // TEACHER scope: metrics strictly scoped to assigned classes & students in OnlineClassTeacher
    const teacherClasses = await this.db.onlineClassTeacher.findMany({
      where: { userId: actorId },
      select: { classId: true },
    });
    const classIds = teacherClasses.map((c) => c.classId);
    if (classIds.length === 0) {
      return {
        isAdmin: false,
        pendingTransferCount: 0,
        activeSessionCount: 0,
        distinctActiveUsers: 0,
        multiDeviceUserCount: 0,
        openAlertCounts: { high: 0, medium: 0, low: 0, total: 0 },
        mfaEnabled,
        stepUpValidUntil,
        policy: this.policy.getPolicy(),
      };
    }

    const memberships = await this.db.onlineClassMember.findMany({
      where: {
        classId: { in: classIds },
        user: { NOT: { roles: { hasSome: ['ADMIN', 'TEACHER'] } } },
      },
      select: { userId: true },
    });
    const studentIds = Array.from(new Set(memberships.map((m) => m.userId)));
    if (studentIds.length === 0) {
      return {
        isAdmin: false,
        pendingTransferCount: 0,
        activeSessionCount: 0,
        distinctActiveUsers: 0,
        multiDeviceUserCount: 0,
        openAlertCounts: { high: 0, medium: 0, low: 0, total: 0 },
        mfaEnabled,
        stepUpValidUntil,
        policy: this.policy.getPolicy(),
      };
    }

    const now = new Date();
    const [pendingTransferCount, scopedMetrics] = await Promise.all([
      this.db.examTransferRequest.count({
        where: {
          status: 'PENDING',
          expiresAt: { gt: now },
          userId: { in: studentIds },
          OR: [{ targetClassId: null }, { targetClassId: { in: classIds } }],
        },
      }),
      this.securityStore.getSecurityMetricsSnapshot({ userIds: studentIds, now }),
    ]);

    return {
      isAdmin: false,
      pendingTransferCount,
      activeSessionCount: scopedMetrics.activeSessionCount,
      distinctActiveUsers: scopedMetrics.distinctActiveUsers,
      multiDeviceUserCount: scopedMetrics.multiDeviceUserCount,
      // Alerts remain ADMIN-only
      openAlertCounts: { high: 0, medium: 0, low: 0, total: 0 },
      mfaEnabled,
      stepUpValidUntil,
      policy: this.policy.getPolicy(),
    };
  }

  async listAdminSessions(query: {
    q?: string;
    onlyMultiDevice?: boolean;
    page: number;
    pageSize: number;
  }): Promise<{
    items: ActiveSessionSummary[];
    total: number;
    page: number;
    pageSize: number;
  }> {
    const now = new Date();
    const safePage = Math.max(1, Math.trunc(query.page));
    const safePageSize = Math.max(1, Math.min(100, Math.trunc(query.pageSize)));
    const q = query.q?.trim();

    let multiDeviceUserIds: string[] | undefined;
    if (query.onlyMultiDevice) {
      const [activeDevices, activeSessions] = await Promise.all([
        this.db.trustedDevice.findMany({
          where: { status: 'ACTIVE', isSharedDevice: false },
          select: { userId: true },
        }),
        this.db.session.findMany({
          where: { revokedAt: null, expiresAt: { gt: now } },
          select: { userId: true },
        }),
      ]);
      const devCounts = new Map<string, number>();
      for (const d of activeDevices) {
        devCounts.set(d.userId, (devCounts.get(d.userId) ?? 0) + 1);
      }
      const sessCounts = new Map<string, number>();
      for (const s of activeSessions) {
        sessCounts.set(s.userId, (sessCounts.get(s.userId) ?? 0) + 1);
      }
      const multiSet = new Set<string>();
      for (const [uid, cnt] of devCounts.entries()) {
        if (cnt > 1) multiSet.add(uid);
      }
      for (const [uid, cnt] of sessCounts.entries()) {
        if (cnt > 1) multiSet.add(uid);
      }
      multiDeviceUserIds = Array.from(multiSet);
      if (multiDeviceUserIds.length === 0) {
        return { items: [], total: 0, page: safePage, pageSize: safePageSize };
      }
    }

    const where: Prisma.SessionWhereInput = {
      revokedAt: null,
      expiresAt: { gt: now },
      ...(multiDeviceUserIds ? { userId: { in: multiDeviceUserIds } } : {}),
      ...(q
        ? {
            OR: [
              { ipPrefix: { contains: q, mode: 'insensitive' } },
              { user: { username: { contains: q, mode: 'insensitive' } } },
              { user: { fullName: { contains: q, mode: 'insensitive' } } },
              { user: { className: { contains: q, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };

    const [rows, total] = await Promise.all([
      this.db.session.findMany({
        where,
        include: {
          device: true,
          user: {
            select: { id: true, username: true, fullName: true, className: true },
          },
        },
        orderBy: [{ lastSeenAt: 'desc' }, { createdAt: 'desc' }],
        skip: (safePage - 1) * safePageSize,
        take: safePageSize,
      }),
      this.db.session.count({ where }),
    ]);

    const sessionIds = rows.map((r) => r.id);
    const activeAttempts =
      sessionIds.length > 0
        ? await this.db.examAttempt.findMany({
            where: {
              status: 'IN_PROGRESS',
              boundSessionId: { in: sessionIds },
              deadline: { gt: now },
            },
            select: {
              boundSessionId: true,
              version: { select: { exam: { select: { title: true } } } },
            },
          })
        : [];
    const examTitleBySession = new Map<string, string>();
    for (const a of activeAttempts) {
      if (a.boundSessionId) {
        examTitleBySession.set(a.boundSessionId, a.version.exam.title);
      }
    }

    const items: ActiveSessionSummary[] = rows.map((s) => {
      const activeExamTitle = examTitleBySession.get(s.id) ?? null;
      return {
        id: s.id,
        userId: s.user.id,
        username: s.user.username,
        fullName: s.user.fullName,
        className: s.user.className ?? null,
        deviceId: s.deviceId ?? null,
        deviceLabel: formatDeviceLabel(s.device),
        isSharedDevice: s.isSharedDevice,
        ipPrefix: s.ipPrefix ?? null,
        hasActiveExam: Boolean(activeExamTitle),
        activeExamTitle,
        mfaVerifiedAt: s.mfaVerifiedAt?.toISOString() ?? null,
        stepUpVerifiedAt: s.stepUpVerifiedAt?.toISOString() ?? null,
        lastSeenAt: s.lastSeenAt?.toISOString() ?? null,
        createdAt: s.createdAt.toISOString(),
        expiresAt: s.expiresAt.toISOString(),
      };
    });

    return { items, total, page: safePage, pageSize: safePageSize };
  }

  async adminRevokeSession(actorId: string, sessionId: string, reason: string) {
    const trimmedReason = reason.trim().slice(0, 400);
    const session = await this.securityStore.findSessionById(sessionId);
    if (!session || session.revokedAt) {
      throw new NotFoundException('Không tìm thấy phiên đăng nhập đang hoạt động.');
    }

    const count = await this.securityStore.revokeSession(sessionId, 'ADMIN_FORCE_LOGOUT');
    if (count === 0) {
      throw new NotFoundException('Phiên đăng nhập đã kết thúc trước đó.');
    }

    await Promise.all([
      this.db.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_SESSION_REVOKED',
          resourceId: sessionId,
          metadata: {
            targetUserId: session.userId,
            deviceId: session.deviceId ?? null,
            reason: trimmedReason,
          },
        },
      }),
      this.db.notification.create({
        data: {
          userId: session.userId,
          type: 'SYSTEM',
          title: 'Một phiên đăng nhập của bạn đã bị thu hồi',
          body: trimmedReason || 'Quản trị viên đã thu hồi phiên đăng nhập vì lý do bảo mật.',
          href: '/student',
        },
      }),
    ]);

    return { ok: true, sessionId, targetUserId: session.userId, revokedCount: count };
  }

  async adminRevokeUserSessions(actorId: string, targetUserId: string, reason: string) {
    const trimmedReason = reason.trim().slice(0, 400);
    const user = await this.db.user.findUnique({
      where: { id: targetUserId },
      select: { id: true, username: true, fullName: true },
    });
    if (!user) throw new NotFoundException('Không tìm thấy tài khoản.');

    const revokedCount = await this.securityStore.revokeAllUserSessions(
      targetUserId,
      'ADMIN_FORCE_LOGOUT',
    );

    await Promise.all([
      this.db.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_USER_SESSIONS_REVOKED',
          resourceId: targetUserId,
          metadata: {
            targetUserId,
            username: user.username,
            revokedCount,
            reason: trimmedReason,
          },
        },
      }),
      this.db.notification.create({
        data: {
          userId: targetUserId,
          type: 'SYSTEM',
          title: 'Toàn bộ phiên đăng nhập của bạn đã bị đăng xuất',
          body: trimmedReason || 'Quản trị viên đã đăng xuất các phiên của bạn vì lý do bảo mật.',
          href: '/student',
        },
      }),
    ]);

    return { ok: true, userId: targetUserId, revokedCount };
  }

  async adminListUserDevices(targetUserId: string) {
    const user = await this.db.user.findUnique({
      where: { id: targetUserId },
      select: {
        id: true,
        username: true,
        fullName: true,
        className: true,
        roles: true,
        googleEmail: true,
        googleLinkedAt: true,
      },
    });
    if (!user) throw new NotFoundException('Không tìm thấy tài khoản.');

    const [devices, sessions, quota, changes] = await Promise.all([
      this.securityStore.listUserDevices(targetUserId, { includeRevoked: true }),
      this.securityStore.listActiveSessions({ userId: targetUserId }),
      this.securityStore.getDeviceChangeQuotaStatus(targetUserId, {
        limit: this.policy.getMaxSelfReplacements30d(),
      }),
      this.securityStore.listDeviceChangeEvents(targetUserId, { limit: 20 }),
    ]);

    const activeDeviceIds = new Set(
      sessions.map((s) => s.deviceId).filter((id): id is string => Boolean(id)),
    );

    return {
      user: {
        id: user.id,
        username: user.username,
        fullName: user.fullName,
        className: user.className ?? null,
        roles: user.roles,
        googleLinked: Boolean(user.googleEmail),
        googleEmail: user.googleEmail ?? null,
      },
      quota: {
        used: quota.used,
        limit: quota.limit,
        windowDays: quota.windowDays,
        remaining: quota.remaining,
        nextAvailableAt: quota.nextAvailableAt?.toISOString() ?? null,
      },
      devices: devices.map((d) => mapTrustedDeviceSummary(d, { activeDeviceIds })),
      recentChanges: changes.map((c) => ({
        id: c.id,
        eventType: c.eventType,
        oldDeviceId: c.oldDeviceId,
        newDeviceId: c.newDeviceId,
        countsTowardQuota: c.countsTowardQuota,
        reason: c.reason,
        createdAt: c.createdAt.toISOString(),
      })),
    };
  }

  async adminRecoverUserDevices(
    actorId: string,
    targetUserId: string,
    input: {
      action: 'REVOKE_LOST_DEVICE' | 'RESET_ALL_DEVICES' | 'GRANT_RECOVERY_BYPASS';
      deviceId?: string;
      reason: string;
    },
  ) {
    const trimmedReason = input.reason.trim().slice(0, 400);
    const user = await this.db.user.findUnique({
      where: { id: targetUserId },
      select: { id: true, username: true, fullName: true },
    });
    if (!user) throw new NotFoundException('Không tìm thấy tài khoản.');

    let revokedDeviceCount = 0;
    let revokedSessionCount = 0;
    let clearedQuotaEvents = 0;

    if (input.action === 'REVOKE_LOST_DEVICE') {
      if (!input.deviceId) {
        throw new BadRequestException('Cần chọn thiết bị cụ thể khi thu hồi máy hỏng/mất.');
      }
      const res = await this.securityStore.revokeTrustedDevice({
        userId: targetUserId,
        deviceId: input.deviceId,
        revokedById: actorId,
        revokedReason: trimmedReason,
        sessionRevokeReason: 'ADMIN_FORCE_LOGOUT',
        eventType: 'ADMIN_RECOVERY',
        countsTowardQuota: false,
        metadata: { action: input.action },
      });
      if (!res.found) {
        throw new NotFoundException('Không tìm thấy thiết bị của tài khoản này.');
      }
      revokedDeviceCount = res.alreadyRevoked ? 0 : 1;
      revokedSessionCount = res.revokedSessionCount;
    } else if (input.action === 'RESET_ALL_DEVICES') {
      const now = new Date();
      const quotaCutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      await this.securityStore.withUserLock(targetUserId, async (tx) => {
        const revDevs = await tx.trustedDevice.updateMany({
          where: { userId: targetUserId, status: 'ACTIVE' },
          data: {
            status: 'REVOKED',
            revokedAt: now,
            revokedReason: trimmedReason,
            revokedById: actorId,
          },
        });
        const revSess = await tx.session.updateMany({
          where: { userId: targetUserId, revokedAt: null },
          data: {
            revokedAt: now,
            revokedReason: 'ADMIN_FORCE_LOGOUT',
          },
        });
        const cleared = await tx.deviceChangeEvent.updateMany({
          where: {
            userId: targetUserId,
            countsTowardQuota: true,
            createdAt: { gte: quotaCutoff },
          },
          data: { countsTowardQuota: false },
        });
        await tx.deviceChangeEvent.create({
          data: {
            userId: targetUserId,
            eventType: 'ADMIN_RECOVERY',
            actorId,
            countsTowardQuota: false,
            reason: trimmedReason,
            metadata: { action: input.action, revokedDeviceCount: revDevs.count },
            createdAt: now,
          },
        });
        revokedDeviceCount = revDevs.count;
        revokedSessionCount = revSess.count;
        clearedQuotaEvents = cleared.count;
      });
    } else {
      // GRANT_RECOVERY_BYPASS: reset 30-day self-replacement quota without disconnecting current active devices
      const now = new Date();
      const quotaCutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      await this.securityStore.withUserLock(targetUserId, async (tx) => {
        const cleared = await tx.deviceChangeEvent.updateMany({
          where: {
            userId: targetUserId,
            countsTowardQuota: true,
            createdAt: { gte: quotaCutoff },
          },
          data: { countsTowardQuota: false },
        });
        await tx.deviceChangeEvent.create({
          data: {
            userId: targetUserId,
            eventType: 'ADMIN_RECOVERY',
            actorId,
            countsTowardQuota: false,
            reason: trimmedReason,
            metadata: { action: input.action, clearedQuotaEvents: cleared.count },
            createdAt: now,
          },
        });
        clearedQuotaEvents = cleared.count;
      });
    }

    const notifTitle =
      input.action === 'REVOKE_LOST_DEVICE'
        ? 'Quản trị viên đã thu hồi thiết bị mất/hỏng của bạn'
        : input.action === 'RESET_ALL_DEVICES'
          ? 'Quản trị viên đã đặt lại toàn bộ thiết bị tin cậy'
          : 'Quản trị viên đã mở thêm lượt đổi thiết bị cho bạn';

    await Promise.all([
      this.db.auditLog.create({
        data: {
          userId: actorId,
          event: 'DEVICE_RECOVERY_ADMIN',
          resourceId: targetUserId,
          metadata: {
            targetUserId,
            username: user.username,
            action: input.action,
            ...(input.deviceId ? { deviceId: input.deviceId } : {}),
            reason: trimmedReason,
            revokedDeviceCount,
            revokedSessionCount,
            clearedQuotaEvents,
          },
        },
      }),
      this.db.notification.create({
        data: {
          userId: targetUserId,
          type: 'SYSTEM',
          title: notifTitle,
          body: trimmedReason || 'Bạn có thể đăng nhập và xác minh thiết bị mới bằng Google.',
          href: '/student',
        },
      }),
    ]);

    return {
      ok: true,
      userId: targetUserId,
      action: input.action,
      revokedDeviceCount,
      revokedSessionCount,
      clearedQuotaEvents,
    };
  }

  async listAdminAlerts(query: {
    status?: SecurityAlertStatus | 'ALL';
    severity?: SecurityRiskSeverity | 'ALL';
    q?: string;
    page: number;
    pageSize: number;
  }) {
    const safePage = Math.max(1, Math.trunc(query.page));
    const safePageSize = Math.max(1, Math.min(100, Math.trunc(query.pageSize)));
    const q = query.q?.trim();

    const where: Prisma.SecurityAlertWhereInput = {
      ...(query.status && query.status !== 'ALL' ? { status: query.status } : {}),
      ...(query.severity && query.severity !== 'ALL' ? { severity: query.severity } : {}),
      ...(q
        ? {
            OR: [
              { explanation: { contains: q, mode: 'insensitive' } },
              { signalType: { contains: q, mode: 'insensitive' } },
              { user: { username: { contains: q, mode: 'insensitive' } } },
              { user: { fullName: { contains: q, mode: 'insensitive' } } },
              { user: { className: { contains: q, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };

    const [rows, total, openCounts] = await Promise.all([
      this.db.securityAlert.findMany({
        where,
        include: {
          user: { select: { id: true, username: true, fullName: true, className: true } },
          reviewedBy: { select: { id: true, fullName: true, username: true } },
        },
        orderBy: [{ createdAt: 'desc' }],
        skip: (safePage - 1) * safePageSize,
        take: safePageSize,
      }),
      this.db.securityAlert.count({ where }),
      this.securityStore.countOpenAlertsBySeverity(),
    ]);

    return {
      items: rows.map(mapSecurityAlertSummary),
      total,
      page: safePage,
      pageSize: safePageSize,
      openCounts,
    };
  }

  async getAdminAlertDetail(alertId: string) {
    const alert = await this.db.securityAlert.findUnique({
      where: { id: alertId },
      include: {
        user: { select: { id: true, username: true, fullName: true, className: true } },
        reviewedBy: { select: { id: true, fullName: true, username: true } },
        events: {
          orderBy: { createdAt: 'desc' },
          take: 50,
          select: {
            id: true,
            signalType: true,
            severity: true,
            scoreDelta: true,
            windowKey: true,
            ipPrefix: true,
            deviceId: true,
            attemptId: true,
            explanation: true,
            createdAt: true,
          },
        },
      },
    });
    if (!alert) throw new NotFoundException('Không tìm thấy cảnh báo bảo mật.');

    return {
      alert: mapSecurityAlertSummary(alert),
      events: alert.events.map((e) => ({
        id: e.id,
        signalType: e.signalType,
        severity: e.severity as SecurityRiskSeverity,
        scoreDelta: e.scoreDelta,
        windowKey: e.windowKey,
        ipPrefix: e.ipPrefix ?? null,
        deviceId: e.deviceId ?? null,
        attemptId: e.attemptId ?? null,
        explanation: e.explanation,
        createdAt: e.createdAt.toISOString(),
      })),
    };
  }

  async reviewAdminAlert(
    actorId: string,
    alertId: string,
    input: { status: 'ACKNOWLEDGED' | 'RESOLVED' | 'FALSE_POSITIVE'; note?: string },
  ) {
    const updated = await this.securityStore.reviewSecurityAlert({
      alertId,
      reviewerId: actorId,
      status: input.status,
      reviewNote: input.note,
    });
    if (!updated) throw new NotFoundException('Không tìm thấy cảnh báo bảo mật.');

    await this.db.auditLog.create({
      data: {
        userId: actorId,
        event: 'SECURITY_ALERT_REVIEWED',
        resourceId: alertId,
        metadata: {
          alertId,
          targetUserId: updated.userId,
          status: input.status,
          ...(input.note?.trim() ? { reviewNote: input.note.trim().slice(0, 400) } : {}),
        },
      },
    });

    const full = await this.db.securityAlert.findUnique({
      where: { id: alertId },
      include: {
        user: { select: { id: true, username: true, fullName: true, className: true } },
        reviewedBy: { select: { id: true, fullName: true, username: true } },
      },
    });
    return full
      ? mapSecurityAlertSummary(full)
      : { id: updated.id, status: updated.status, reviewNote: updated.reviewNote };
  }
}
