import { Inject, Injectable } from '@nestjs/common';
import { SecurityPolicyService, redactIpToPrefix } from './security-policy.service.ts';

export const RISK_SIGNAL_TYPES = [
  'NEW_DEVICE_LOGIN',
  'VERIFY_FAILURE_BURST',
  'RAPID_DEVICE_CHANGE',
  'SESSION_CONFLICT',
  'EXAM_LOCK_VIOLATION',
  'TRANSFER_REQUEST_BURST',
  'BULK_CONTENT_ACCESS',
] as const;

export type RiskSignalType = (typeof RISK_SIGNAL_TYPES)[number];
export type RiskConfidence = 'LOW' | 'MEDIUM' | 'HIGH';
export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH';
export type RiskAction = 'NONE' | 'WARN_ONLY' | 'REQUIRE_REVERIFY' | 'ADMIN_REVIEW';
export type RiskEvaluationMode = 'DISABLED' | 'WARN_ONLY' | 'ENFORCED';

export type SuppressionReason =
  | 'EXPIRED'
  | 'LAB_IP_EXEMPT'
  | 'BENIGN_IP_CHANGE'
  | 'SAME_DEVICE_BENIGN'
  | 'FOREIGN_USER'
  | 'INVALID_TIMESTAMP';

export interface RiskSignalRule {
  signalType: RiskSignalType;
  labelVi: string;
  descriptionVi: string;
  baseWeight: number;
  maxContribution: number;
  windowMs: number;
  halfLifeMs: number;
  dedupeBucketMs: number;
  labIpExemptDefault: boolean;
  highSeverity: boolean;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

export const RISK_SIGNAL_RULES: Record<RiskSignalType, RiskSignalRule> = {
  NEW_DEVICE_LOGIN: {
    signalType: 'NEW_DEVICE_LOGIN',
    labelVi: 'Đăng nhập từ thiết bị mới',
    descriptionVi: 'Tài khoản đăng nhập trên một thiết bị chưa được đánh dấu tin cậy trước đó.',
    baseWeight: 12,
    maxContribution: 24,
    windowMs: 24 * HOUR_MS,
    halfLifeMs: 12 * HOUR_MS,
    dedupeBucketMs: 30 * MINUTE_MS,
    labIpExemptDefault: true,
    highSeverity: false,
  },
  VERIFY_FAILURE_BURST: {
    signalType: 'VERIFY_FAILURE_BURST',
    labelVi: 'Xác minh thiết bị thất bại nhiều lần',
    descriptionVi: 'Phát hiện nhiều lần xác minh danh tính/Google cho thiết bị mới không thành công liên tiếp.',
    baseWeight: 24,
    maxContribution: 36,
    windowMs: 6 * HOUR_MS,
    halfLifeMs: 2 * HOUR_MS,
    dedupeBucketMs: 15 * MINUTE_MS,
    labIpExemptDefault: false,
    highSeverity: false,
  },
  RAPID_DEVICE_CHANGE: {
    signalType: 'RAPID_DEVICE_CHANGE',
    labelVi: 'Thay đổi thiết bị liên tục trong thời gian ngắn',
    descriptionVi: 'Tài khoản chuyển đổi qua lại giữa nhiều thiết bị khác nhau với tần suất bất thường.',
    baseWeight: 26,
    maxContribution: 40,
    windowMs: 12 * HOUR_MS,
    halfLifeMs: 4 * HOUR_MS,
    dedupeBucketMs: 30 * MINUTE_MS,
    labIpExemptDefault: true,
    highSeverity: false,
  },
  SESSION_CONFLICT: {
    signalType: 'SESSION_CONFLICT',
    labelVi: 'Phiên đăng nhập xung đột trên nhiều thiết bị',
    descriptionVi: 'Cùng một tài khoản hoạt động đồng thời trên hai thiết bị khác nhau.',
    baseWeight: 34,
    maxContribution: 55,
    windowMs: 6 * HOUR_MS,
    halfLifeMs: 2 * HOUR_MS,
    dedupeBucketMs: 10 * MINUTE_MS,
    labIpExemptDefault: false,
    highSeverity: true,
  },
  EXAM_LOCK_VIOLATION: {
    signalType: 'EXAM_LOCK_VIOLATION',
    labelVi: 'Truy cập lượt thi đang khóa từ thiết bị khác',
    descriptionVi: 'Có nỗ lực mở hoặc thao tác trên một lượt thi đang gắn khóa thiết bị từ một thiết bị/phiên khác.',
    baseWeight: 42,
    maxContribution: 65,
    windowMs: 4 * HOUR_MS,
    halfLifeMs: 2 * HOUR_MS,
    dedupeBucketMs: 10 * MINUTE_MS,
    labIpExemptDefault: false,
    highSeverity: true,
  },
  TRANSFER_REQUEST_BURST: {
    signalType: 'TRANSFER_REQUEST_BURST',
    labelVi: 'Gửi yêu cầu chuyển máy thi bất thường',
    descriptionVi: 'Tài khoản gửi nhiều yêu cầu chuyển thiết bị trong lúc làm bài trong khoảng thời gian ngắn.',
    baseWeight: 25,
    maxContribution: 40,
    windowMs: 24 * HOUR_MS,
    halfLifeMs: 8 * HOUR_MS,
    dedupeBucketMs: 30 * MINUTE_MS,
    labIpExemptDefault: false,
    highSeverity: false,
  },
  BULK_CONTENT_ACCESS: {
    signalType: 'BULK_CONTENT_ACCESS',
    labelVi: 'Truy cập lượng lớn nội dung đề thi bất thường',
    descriptionVi: 'Phát hiện tần suất tải hoặc mở hàng loạt đề thi/câu hỏi vượt ngưỡng học tập bình thường.',
    baseWeight: 28,
    maxContribution: 45,
    windowMs: 12 * HOUR_MS,
    halfLifeMs: 4 * HOUR_MS,
    dedupeBucketMs: 15 * MINUTE_MS,
    labIpExemptDefault: true,
    highSeverity: false,
  },
};

export const RISK_THRESHOLDS = {
  mediumAlert: 35,
  highAlert: 70,
  adminReview: 85,
} as const;

export interface RiskSignalInput {
  userId: string;
  signalType: RiskSignalType;
  occurredAt: Date | string | number;
  /** Optional explicit dedupe key for `(userId, signalType, windowKey)`. */
  windowKey?: string;
  /** Raw client IP used ONLY for lab-IP exemption and prefix redaction; never returned raw. */
  ip?: string | null;
  /** Pre-redacted IP prefix (e.g. `203.113.152.0/24`). */
  ipPrefix?: string | null;
  deviceId?: string | null;
  deviceLabel?: string | null;
  resourceId?: string | null;
  /** True when the event involves multiple tabs/windows on the same trusted device. */
  sameDevice?: boolean;
  /** True when the event reflects only a network/IP switch (e.g. Wi-Fi <-> 4G). */
  ipChangedOnly?: boolean;
  /** True when the signal originated from a shared-IP correlation rule. */
  sharedIpTrigger?: boolean;
  /** For BULK_CONTENT_ACCESS: true when scoped strictly to one student account (not shared IP). */
  accountScopedOnly?: boolean;
  /** Optional burst count (e.g. failed attempts or documents fetched). */
  count?: number;
  /** Optional safe contextual note (must never contain cookies, tokens, OTPs, or answers). */
  note?: string;
}

export interface ExplainedRiskSignal {
  signalType: RiskSignalType;
  labelVi: string;
  explanationVi: string;
  windowKey: string;
  dedupeKey: string;
  occurredAt: string;
  ageMinutes: number;
  baseWeight: number;
  decayFactor: number;
  rawEffectiveWeight: number;
  effectiveWeight: number;
  capped: boolean;
  occurrenceCount: number;
  ipPrefix: string | null;
  fromLabNetwork: boolean;
  deviceLabel: string | null;
  resourceId: string | null;
}

export interface SuppressedRiskSignal {
  signalType: RiskSignalType;
  labelVi: string;
  reason: SuppressionReason;
  explanationVi: string;
  occurredAt: string | null;
  ipPrefix: string | null;
}

export interface RiskEvaluationResult {
  userId: string;
  evaluatedAt: string;
  score: number;
  riskLevel: RiskLevel;
  confidence: RiskConfidence;
  shouldCreateAlert: boolean;
  mode: RiskEvaluationMode;
  recommendedAction: RiskAction;
  effectiveAction: RiskAction;
  windowStartAt: string | null;
  windowEndAt: string | null;
  windowSpanMinutes: number;
  windowDescriptionVi: string;
  summaryVi: string;
  triggeredSignals: ExplainedRiskSignal[];
  suppressedSignals: SuppressedRiskSignal[];
  distinctSignalTypes: RiskSignalType[];
  deduplicatedCount: number;
  labExemptCount: number;
}

const round1 = (n: number) => Math.round((n + Number.EPSILON) * 10) / 10;
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const round4 = (n: number) => Math.round((n + Number.EPSILON) * 10_000) / 10_000;

function toTimestampMs(value: Date | string | number): number | null {
  const ms =
    value instanceof Date
      ? value.getTime()
      : typeof value === 'number'
        ? value
        : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function formatDurationVi(minutes: number): string {
  if (minutes < 1) return 'vừa xảy ra (< 1 phút trước)';
  const rounded = Math.round(minutes);
  if (rounded < 60) return `${rounded} phút trước`;
  const hours = Math.floor(rounded / 60);
  const rem = rounded % 60;
  if (rem === 0) return `${hours} giờ trước`;
  return `${hours} giờ ${rem} phút trước`;
}

function formatSpanVi(minutes: number): string {
  const rounded = Math.max(0, Math.round(minutes));
  if (rounded < 1) return 'cùng thời điểm';
  if (rounded < 60) return `${rounded} phút`;
  const hours = Math.floor(rounded / 60);
  const rem = rounded % 60;
  return rem === 0 ? `${hours} giờ` : `${hours} giờ ${rem} phút`;
}

function levelLabelVi(level: RiskLevel): string {
  if (level === 'HIGH') return 'CAO';
  if (level === 'MEDIUM') return 'TRUNG BÌNH';
  return 'THẤP';
}

function confidenceLabelVi(confidence: RiskConfidence): string {
  if (confidence === 'HIGH') return 'CAO';
  if (confidence === 'MEDIUM') return 'TRUNG BÌNH';
  return 'THẤP';
}

function safeDeviceLabel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().slice(0, 80);
  return cleaned || null;
}

@Injectable()
export class RiskEngineService {
  constructor(
    @Inject(SecurityPolicyService) private readonly policy: SecurityPolicyService,
  ) {}

  /**
   * Returns true if a request transition represents only an IP/network change on the same
   * trusted device (e.g., Wi-Fi <-> 4G/5G roaming), which must NEVER be penalized.
   */
  shouldIgnoreNetworkSwitch(params: {
    previousDeviceId?: string | null;
    currentDeviceId?: string | null;
    previousIp?: string | null;
    currentIp?: string | null;
  }): boolean {
    if (!params.previousDeviceId || !params.currentDeviceId) return false;
    return params.previousDeviceId === params.currentDeviceId;
  }

  /**
   * Builds the canonical deduplication key `(userId, signalType, windowKey)`.
   */
  buildDedupeKey(userId: string, signalType: RiskSignalType, windowKey: string): string {
    return `${userId}:${signalType}:${windowKey}`;
  }

  private resolveWindowKey(signal: RiskSignalInput, occurredAtMs: number, rule: RiskSignalRule): string {
    const explicit = signal.windowKey?.trim();
    if (explicit) return explicit;
    const bucket = Math.floor(occurredAtMs / rule.dedupeBucketMs);
    if (signal.resourceId?.trim()) {
      return `b${bucket}:res:${signal.resourceId.trim()}`;
    }
    if (signal.signalType === 'NEW_DEVICE_LOGIN' && signal.deviceId?.trim()) {
      return `b${bucket}:dev:${signal.deviceId.trim()}`;
    }
    return `b${bucket}`;
  }

  private resolveSafeIpPrefix(signal: RiskSignalInput): string | null {
    if (signal.ip) {
      return this.policy.redactIpPrefix(signal.ip);
    }
    if (signal.ipPrefix) {
      const stripped = signal.ipPrefix.trim().replace(/\/\d+$/, '');
      return redactIpToPrefix(stripped) ?? null;
    }
    return null;
  }

  private checkLabNetwork(signal: RiskSignalInput): boolean {
    if (signal.ip && this.policy.isLabExemptIp(signal.ip)) {
      return true;
    }
    if (signal.ipPrefix) {
      const stripped = signal.ipPrefix.trim().replace(/\/\d+$/, '');
      if (this.policy.isLabExemptIp(stripped)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Evaluates a user's recent security signals with time-window decay,
   * `(userId, signalType, windowKey)` deduplication, school-lab IP exemption,
   * anti-false-positive safeguards, and full Vietnamese explanations.
   */
  evaluate(
    userId: string,
    signals: RiskSignalInput[],
    now: Date | number = new Date(),
  ): RiskEvaluationResult {
    const nowMs = now instanceof Date ? now.getTime() : now;
    const evaluatedAt = new Date(nowMs).toISOString();
    const monitoringEnabled = this.policy.isMonitoringEnabled();
    const enforceActions = this.policy.isRiskActionEnforcementEnabled();

    const suppressedSignals: SuppressedRiskSignal[] = [];
    let deduplicatedCount = 0;
    let labExemptCount = 0;

    type DedupCandidate = {
      signal: RiskSignalInput;
      rule: RiskSignalRule;
      occurredAtMs: number;
      ageMs: number;
      decayFactor: number;
      rawEffectiveWeight: number;
      windowKey: string;
      dedupeKey: string;
      occurrenceCount: number;
      ipPrefix: string | null;
      fromLabNetwork: boolean;
    };

    const deduped = new Map<string, DedupCandidate>();

    for (const signal of signals) {
      const rule = RISK_SIGNAL_RULES[signal.signalType];
      if (!rule) continue;

      const safeIpPrefix = this.resolveSafeIpPrefix(signal);

      if (signal.userId !== userId) {
        suppressedSignals.push({
          signalType: signal.signalType,
          labelVi: rule.labelVi,
          reason: 'FOREIGN_USER',
          explanationVi: 'Bỏ qua tín hiệu không thuộc tài khoản đang đánh giá.',
          occurredAt: null,
          ipPrefix: safeIpPrefix,
        });
        continue;
      }

      const occurredAtMs = toTimestampMs(signal.occurredAt);
      if (occurredAtMs === null) {
        suppressedSignals.push({
          signalType: signal.signalType,
          labelVi: rule.labelVi,
          reason: 'INVALID_TIMESTAMP',
          explanationVi: 'Bỏ qua tín hiệu do mốc thời gian không hợp lệ.',
          occurredAt: null,
          ipPrefix: safeIpPrefix,
        });
        continue;
      }

      const occurredAtIso = new Date(occurredAtMs).toISOString();

      // Anti-false-positive: IP/network change alone (Wi-Fi <-> 4G) is never penalized
      if (signal.ipChangedOnly === true) {
        suppressedSignals.push({
          signalType: signal.signalType,
          labelVi: rule.labelVi,
          reason: 'BENIGN_IP_CHANGE',
          explanationVi:
            'Đổi mạng/IP đơn lẻ (ví dụ chuyển từ Wi-Fi sang 4G/5G) không bị tính điểm rủi ro.',
          occurredAt: occurredAtIso,
          ipPrefix: safeIpPrefix,
        });
        continue;
      }

      // Anti-false-positive: multiple tabs on the same trusted device are not account sharing
      if (
        signal.sameDevice === true &&
        (signal.signalType === 'SESSION_CONFLICT' || signal.signalType === 'EXAM_LOCK_VIOLATION')
      ) {
        suppressedSignals.push({
          signalType: signal.signalType,
          labelVi: rule.labelVi,
          reason: 'SAME_DEVICE_BENIGN',
          explanationVi:
            'Hoạt động diễn ra trên cùng một thiết bị tin cậy (ví dụ mở nhiều tab), không tính là dùng chung tài khoản.',
          occurredAt: occurredAtIso,
          ipPrefix: safeIpPrefix,
        });
        continue;
      }

      // Time-window check (clamp negative skew to 0)
      const ageMs = Math.max(0, nowMs - occurredAtMs);
      if (ageMs > rule.windowMs) {
        const windowHours = round1(rule.windowMs / HOUR_MS);
        suppressedSignals.push({
          signalType: signal.signalType,
          labelVi: rule.labelVi,
          reason: 'EXPIRED',
          explanationVi: `Tín hiệu đã vượt quá cửa sổ hiệu lực ${windowHours} giờ (${formatDurationVi(ageMs / MINUTE_MS)}) nên không còn được cộng điểm.`,
          occurredAt: occurredAtIso,
          ipPrefix: safeIpPrefix,
        });
        continue;
      }

      // School computer lab IP exemption
      const fromLabNetwork = this.checkLabNetwork(signal);
      const isBulkAccountOnly =
        signal.signalType === 'BULK_CONTENT_ACCESS' && signal.accountScopedOnly === true;
      const shouldExemptForLab =
        fromLabNetwork &&
        (signal.sharedIpTrigger === true || (rule.labIpExemptDefault && !isBulkAccountOnly));

      if (shouldExemptForLab) {
        labExemptCount += 1;
        suppressedSignals.push({
          signalType: signal.signalType,
          labelVi: rule.labelVi,
          reason: 'LAB_IP_EXEMPT',
          explanationVi: safeIpPrefix
            ? `Đã miễn trừ do phát sinh từ dải IP phòng máy trường học (${safeIpPrefix}).`
            : 'Đã miễn trừ do phát sinh từ dải IP phòng máy trường học.',
          occurredAt: occurredAtIso,
          ipPrefix: safeIpPrefix,
        });
        continue;
      }

      // Exponential half-life decay within the active window
      const decayFactor = round4(Math.pow(0.5, ageMs / rule.halfLifeMs));
      const rawEffectiveWeight = round2(rule.baseWeight * decayFactor);
      const windowKey = this.resolveWindowKey(signal, occurredAtMs, rule);
      const dedupeKey = this.buildDedupeKey(userId, signal.signalType, windowKey);

      const existing = deduped.get(dedupeKey);
      if (existing) {
        deduplicatedCount += 1;
        existing.occurrenceCount += 1;
        // Keep the most impactful / freshest instance within the same dedupe window without double-counting
        if (
          rawEffectiveWeight > existing.rawEffectiveWeight ||
          (rawEffectiveWeight === existing.rawEffectiveWeight && occurredAtMs > existing.occurredAtMs)
        ) {
          existing.signal = signal;
          existing.occurredAtMs = occurredAtMs;
          existing.ageMs = ageMs;
          existing.decayFactor = decayFactor;
          existing.rawEffectiveWeight = rawEffectiveWeight;
          existing.ipPrefix = safeIpPrefix;
          existing.fromLabNetwork = fromLabNetwork;
        }
      } else {
        deduped.set(dedupeKey, {
          signal,
          rule,
          occurredAtMs,
          ageMs,
          decayFactor,
          rawEffectiveWeight,
          windowKey,
          dedupeKey,
          occurrenceCount: 1,
          ipPrefix: safeIpPrefix,
          fromLabNetwork,
        });
      }
    }

    // Apply per-signal-type cap in descending effective-weight order (freshest events get full budget first)
    const candidatesByType = new Map<RiskSignalType, DedupCandidate[]>();
    for (const candidate of deduped.values()) {
      const list = candidatesByType.get(candidate.signal.signalType) ?? [];
      list.push(candidate);
      candidatesByType.set(candidate.signal.signalType, list);
    }

    const triggeredSignals: ExplainedRiskSignal[] = [];
    let totalScoreRaw = 0;

    for (const [signalType, list] of candidatesByType.entries()) {
      const rule = RISK_SIGNAL_RULES[signalType];
      list.sort((a, b) => b.rawEffectiveWeight - a.rawEffectiveWeight || b.occurredAtMs - a.occurredAtMs);

      let remainingBudget = rule.maxContribution;
      for (const item of list) {
        const effectiveWeight = round2(Math.min(item.rawEffectiveWeight, remainingBudget));
        const capped = effectiveWeight < item.rawEffectiveWeight;
        remainingBudget = round2(Math.max(0, remainingBudget - effectiveWeight));
        totalScoreRaw += effectiveWeight;

        const ageMinutes = round1(item.ageMs / MINUTE_MS);
        const deviceLabel = safeDeviceLabel(item.signal.deviceLabel);
        const parts: string[] = [
          `${rule.labelVi} (${formatDurationVi(ageMinutes)})`,
        ];
        if (item.signal.count && item.signal.count > 1) {
          parts.push(`tần suất ghi nhận ${item.signal.count} lần`);
        }
        if (deviceLabel) {
          parts.push(`thiết bị "${deviceLabel}"`);
        }
        if (item.ipPrefix) {
          parts.push(
            item.fromLabNetwork
              ? `mạng phòng máy (${item.ipPrefix})`
              : `vùng mạng ${item.ipPrefix}`,
          );
        }
        if (item.occurrenceCount > 1) {
          parts.push(
            `gộp ${item.occurrenceCount} sự kiện trùng cửa sổ (chống đếm trùng)`,
          );
        }
        const weightNote = capped
          ? `+${effectiveWeight} điểm (đã áp trần tối đa ${rule.maxContribution} điểm cho nhóm tín hiệu này; gốc ${rule.baseWeight}, hệ số suy giảm ${item.decayFactor})`
          : `+${effectiveWeight} điểm (gốc ${rule.baseWeight}, hệ số suy giảm ${item.decayFactor})`;
        parts.push(weightNote);

        triggeredSignals.push({
          signalType,
          labelVi: rule.labelVi,
          explanationVi: `${parts.join('; ')}.`,
          windowKey: item.windowKey,
          dedupeKey: item.dedupeKey,
          occurredAt: new Date(item.occurredAtMs).toISOString(),
          ageMinutes,
          baseWeight: rule.baseWeight,
          decayFactor: item.decayFactor,
          rawEffectiveWeight: item.rawEffectiveWeight,
          effectiveWeight,
          capped,
          occurrenceCount: item.occurrenceCount,
          ipPrefix: item.ipPrefix,
          fromLabNetwork: item.fromLabNetwork,
          deviceLabel,
          resourceId: item.signal.resourceId?.trim() || null,
        });
      }
    }

    triggeredSignals.sort(
      (a, b) => b.effectiveWeight - a.effectiveWeight || b.occurredAt.localeCompare(a.occurredAt),
    );

    const score = Math.min(100, round1(totalScoreRaw));
    const distinctSignalTypes = Array.from(new Set(triggeredSignals.map((s) => s.signalType)));
    const highSeverityCount = triggeredSignals.filter(
      (s) => RISK_SIGNAL_RULES[s.signalType].highSeverity && s.effectiveWeight > 0,
    ).length;

    const riskLevel: RiskLevel =
      score >= RISK_THRESHOLDS.highAlert
        ? 'HIGH'
        : score >= RISK_THRESHOLDS.mediumAlert
          ? 'MEDIUM'
          : 'LOW';

    const confidence: RiskConfidence =
      (score >= 65 && (distinctSignalTypes.length >= 2 || highSeverityCount >= 2)) ||
      (score >= 75 && triggeredSignals.length >= 2)
        ? 'HIGH'
        : (score >= RISK_THRESHOLDS.mediumAlert && triggeredSignals.length >= 1) ||
            (distinctSignalTypes.length >= 2 && score >= 25)
          ? 'MEDIUM'
          : 'LOW';

    const shouldCreateAlert = monitoringEnabled && score >= RISK_THRESHOLDS.mediumAlert;

    let recommendedAction: RiskAction = 'NONE';
    if (score >= RISK_THRESHOLDS.adminReview) {
      recommendedAction = 'ADMIN_REVIEW';
    } else if (score >= RISK_THRESHOLDS.highAlert) {
      recommendedAction = 'REQUIRE_REVERIFY';
    } else if (score >= RISK_THRESHOLDS.mediumAlert) {
      recommendedAction = 'WARN_ONLY';
    }

    const mode: RiskEvaluationMode = !monitoringEnabled
      ? 'DISABLED'
      : enforceActions
        ? 'ENFORCED'
        : 'WARN_ONLY';

    // Default safe invariant: warn-only mode NEVER auto-locks or blocks students.
    const effectiveAction: RiskAction = !monitoringEnabled
      ? 'NONE'
      : !enforceActions
        ? shouldCreateAlert
          ? 'WARN_ONLY'
          : 'NONE'
        : recommendedAction;

    // Calculate active signal time window
    let windowStartAt: string | null = null;
    let windowEndAt: string | null = null;
    let windowSpanMinutes = 0;
    let windowDescriptionVi = 'Không có tín hiệu rủi ro nào đang còn hiệu lực.';

    if (triggeredSignals.length > 0) {
      const timestamps = triggeredSignals.map((s) => Date.parse(s.occurredAt));
      const minTs = Math.min(...timestamps);
      const maxTs = Math.max(...timestamps);
      windowStartAt = new Date(minTs).toISOString();
      windowEndAt = new Date(maxTs).toISOString();
      windowSpanMinutes = round1((maxTs - minTs) / MINUTE_MS);

      const oldestAgeMin = round1(Math.max(0, nowMs - minTs) / MINUTE_MS);
      const newestAgeMin = round1(Math.max(0, nowMs - maxTs) / MINUTE_MS);
      windowDescriptionVi =
        triggeredSignals.length === 1
          ? `1 tín hiệu hiệu lực ghi nhận ${formatDurationVi(newestAgeMin)}.`
          : `${triggeredSignals.length} tín hiệu hiệu lực trong khoảng trải dài ${formatSpanVi(windowSpanMinutes)} (cũ nhất ${formatDurationVi(oldestAgeMin)}, mới nhất ${formatDurationVi(newestAgeMin)}).`;
    }

    const summaryParts: string[] = [];
    if (!monitoringEnabled) {
      summaryParts.push(
        `Giám sát chống dùng chung đang tắt; điểm tham chiếu ${score}/100 (không phát cảnh báo).`,
      );
    } else if (triggeredSignals.length === 0) {
      summaryParts.push('Không phát hiện tín hiệu rủi ro dùng chung tài khoản đang hiệu lực (0/100 điểm).');
    } else {
      summaryParts.push(
        `Điểm rủi ro ${score}/100 — Mức ${levelLabelVi(riskLevel)} (độ tin cậy ${confidenceLabelVi(confidence)}) từ ${distinctSignalTypes.length} nhóm tín hiệu.`,
      );
      summaryParts.push(windowDescriptionVi);
      if (mode === 'WARN_ONLY') {
        summaryParts.push(
          shouldCreateAlert
            ? 'Chế độ hiện tại chỉ cảnh báo để giáo viên/quản trị viên xem xét, không tự động khóa tài khoản học sinh.'
            : 'Điểm rủi ro chưa đạt ngưỡng cảnh báo.',
        );
      } else {
        summaryParts.push(
          effectiveAction === 'ADMIN_REVIEW'
            ? 'Khuyến nghị quản trị viên kiểm tra và yêu cầu xác minh lại.'
            : effectiveAction === 'REQUIRE_REVERIFY'
              ? 'Đang ở chế độ cưỡng chế: yêu cầu xác minh lại thiết bị bằng Google.'
              : effectiveAction === 'WARN_ONLY'
                ? 'Ghi nhận cảnh báo theo dõi.'
                : 'Không cần hành động bổ sung.',
        );
      }
    }

    if (labExemptCount > 0) {
      summaryParts.push(`Đã miễn trừ ${labExemptCount} tín hiệu thuộc dải IP phòng máy.`);
    }
    if (deduplicatedCount > 0) {
      summaryParts.push(`Đã gộp ${deduplicatedCount} sự kiện trùng cửa sổ thời gian.`);
    }

    return {
      userId,
      evaluatedAt,
      score,
      riskLevel,
      confidence,
      shouldCreateAlert,
      mode,
      recommendedAction,
      effectiveAction,
      windowStartAt,
      windowEndAt,
      windowSpanMinutes,
      windowDescriptionVi,
      summaryVi: summaryParts.join(' '),
      triggeredSignals,
      suppressedSignals,
      distinctSignalTypes,
      deduplicatedCount,
      labExemptCount,
    };
  }
}
