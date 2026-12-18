import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Redis } from 'ioredis';
import {
  RISK_SIGNAL_RULES,
  RISK_SIGNAL_TYPES,
  RiskEngineService,
  type RiskSignalInput,
} from '../../apps/api/src/security/risk-engine.service';
import {
  SecurityPolicyService,
  normalizeIp,
  redactIpToPrefix,
} from '../../apps/api/src/security/security-policy.service';
import { SecurityRateLimitService } from '../../apps/api/src/security/security-rate-limit.service';

const requireApi = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { HttpException } = requireApi('@nestjs/common') as typeof import('@nestjs/common');

const NOW = new Date('2026-12-18T08:00:00.000Z');
const minsAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 60 * 60_000);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('SecurityPolicyService — defaults, validation, runtime overrides, IP helpers', () => {
  it('uses safe backward-compatible defaults matching SecurityPolicySnapshot when env vars are unset', () => {
    const policy = new SecurityPolicyService({});
    const snap = policy.getPolicy();
    const diag = policy.getPolicyDiagnostics();

    expect(snap).toEqual({
      monitoringEnabled: true,
      devicePolicyEnabled: false,
      examLockEnabled: false,
      adminMfaEnabled: false,
      watermarkEnabled: false,
      enforceRiskActions: false,
      requireDevicePop: false,
      strictVerifiedGoogleEmailOnly: false,
      maxTrustedDevices: 2,
      maxSelfReplacements30d: 2,
      challengeTtlSeconds: 600,
      transferTtlSeconds: 900,
      stepUpTtlSeconds: 900,
      monitoringRetentionDays: 90,
      labIpPrefixes: [],
    });
    expect(diag).toEqual({
      enforcementMode: 'WARN_ONLY',
      hasRuntimeOverrides: false,
      runtimeOverrideKeys: [],
      validationWarnings: [],
    });
    expect(policy.isAntiShareDevicePolicyEnabled()).toBe(false);
    expect(policy.isExamLockEnabled()).toBe(false);
    expect(policy.isAdminMfaEnabled()).toBe(false);
    expect(policy.isWatermarkEnabled()).toBe(false);
    expect(policy.isRequireDevicePopEnabled()).toBe(false);
    expect(policy.isStrictVerifiedGoogleEmailOnly()).toBe(false);
    expect(policy.getStepUpTtlSeconds()).toBe(900);
  });

  it('parses valid env overrides, clamps out-of-range integers (incl. stepUpTtlSeconds), and warns on malformed values', () => {
    const policy = new SecurityPolicyService({
      ANTI_SHARE_MONITORING_ENABLED: 'true',
      ANTI_SHARE_DEVICE_POLICY_ENABLED: '1',
      ANTI_SHARE_EXAM_LOCK_ENABLED: 'yes',
      ANTI_SHARE_ADMIN_MFA_ENABLED: 'on',
      ANTI_SHARE_WATERMARK_ENABLED: 'TRUE',
      ANTI_SHARE_REQUIRE_DEVICE_POP: 'true',
      ANTI_SHARE_ENFORCE_RISK_ACTIONS: 'not-a-bool',
      ANTI_SHARE_MAX_TRUSTED_DEVICES: '99',
      ANTI_SHARE_MAX_SELF_REPLACEMENTS_30D: '0',
      ANTI_SHARE_CHALLENGE_TTL_SECONDS: 'abc',
      ANTI_SHARE_TRANSFER_TTL_SECONDS: '1200',
      ANTI_SHARE_STEP_UP_TTL_SECONDS: '99999',
      ANTI_SHARE_MONITORING_RETENTION_DAYS: '500',
      GOOGLE_STRICT_VERIFIED_EMAIL_ONLY: 'true',
    });

    const snap = policy.getPolicy();
    const diag = policy.getPolicyDiagnostics();
    expect(snap.monitoringEnabled).toBe(true);
    expect(snap.devicePolicyEnabled).toBe(true);
    expect(policy.isAntiShareDevicePolicyEnabled()).toBe(true);
    expect(snap.examLockEnabled).toBe(true);
    expect(snap.adminMfaEnabled).toBe(true);
    expect(snap.watermarkEnabled).toBe(true);
    expect(snap.requireDevicePop).toBe(true);
    expect(policy.isRequireDevicePopEnabled()).toBe(true);
    // Invalid boolean falls back safely to false (warn-only)
    expect(snap.enforceRiskActions).toBe(false);
    expect(diag.enforcementMode).toBe('WARN_ONLY');
    // Numeric clamping & fallback
    expect(snap.maxTrustedDevices).toBe(10);
    expect(snap.maxSelfReplacements30d).toBe(1);
    expect(snap.challengeTtlSeconds).toBe(600);
    expect(snap.transferTtlSeconds).toBe(1200);
    expect(snap.stepUpTtlSeconds).toBe(7200);
    expect(snap.monitoringRetentionDays).toBe(365);
    expect(snap.strictVerifiedGoogleEmailOnly).toBe(true);
    expect(diag.validationWarnings.length).toBeGreaterThanOrEqual(6);

    // Lower bound clamp for stepUpTtlSeconds (60..7200)
    const lowStepUp = new SecurityPolicyService({ ANTI_SHARE_STEP_UP_TTL_SECONDS: '15' });
    expect(lowStepUp.getStepUpTtlSeconds()).toBe(60);
  });

  it('matches school lab IPv4/IPv6 prefixes, CIDRs, exact IPs, and rejects overly broad CIDRs', () => {
    const policy = new SecurityPolicyService({
      ANTI_SHARE_LAB_IP_PREFIXES:
        '192.168.10.0/24, 10.20., 203.113.152.10, 2001:db8:abcd::/48, 0.0.0.0/0, 10.0.0.0/4, ::/0, invalid-ip, 10.',
    });

    const snap = policy.getPolicy();
    const diag = policy.getPolicyDiagnostics();
    expect(snap.labIpPrefixes).toEqual([
      '192.168.10.0/24',
      '10.20.',
      '203.113.152.10',
      '2001:db8:abcd::/48',
    ]);
    expect(diag.validationWarnings.length).toBe(5);

    expect(policy.isLabExemptIp('192.168.10.42')).toBe(true);
    expect(policy.isLabExemptIp('::ffff:192.168.10.99')).toBe(true);
    expect(policy.isLabExemptIp('192.168.11.42')).toBe(false);
    expect(policy.isLabExemptIp('10.20.5.7')).toBe(true);
    expect(policy.isLabExemptIp('10.21.5.7')).toBe(false);
    expect(policy.isLabExemptIp('203.113.152.10')).toBe(true);
    expect(policy.isLabExemptIp('203.113.152.11')).toBe(false);
    expect(policy.isLabExemptIp('2001:db8:abcd:0001::5')).toBe(true);
    expect(policy.isLabExemptIp('2001:db8:abce::5')).toBe(false);
    expect(policy.isLabExemptIp(null)).toBe(false);
    expect(policy.isLabExemptIp('not-an-ip')).toBe(false);
  });

  it('redacts raw IPv4, IPv4-mapped IPv6, and IPv6 addresses to subnet prefixes', () => {
    expect(normalizeIp('::ffff:203.113.152.77')).toBe('203.113.152.77');
    expect(normalizeIp('203.113.152.77:54321')).toBe('203.113.152.77');
    expect(redactIpToPrefix('203.113.152.77')).toBe('203.113.152.0/24');
    expect(redactIpToPrefix('::ffff:192.168.10.55')).toBe('192.168.10.0/24');
    expect(redactIpToPrefix('2001:0db8:abcd:0012::99')).toBe('2001:db8:abcd::/48');
    expect(redactIpToPrefix('')).toBeNull();
    expect(redactIpToPrefix('invalid')).toBeNull();
  });

  it('supports validated runtime overrides including requireDevicePop & stepUpTtlSeconds and clean reset', () => {
    const policy = new SecurityPolicyService({});
    const updated = policy.setRuntimeOverrides({
      devicePolicyEnabled: true,
      requireDevicePop: true,
      stepUpTtlSeconds: 1800,
      maxTrustedDevices: 3,
      labIpPrefixes: ['172.16.5.0/24'],
    });
    expect(updated.devicePolicyEnabled).toBe(true);
    expect(updated.requireDevicePop).toBe(true);
    expect(updated.stepUpTtlSeconds).toBe(1800);
    expect(updated.maxTrustedDevices).toBe(3);
    expect(policy.getPolicyDiagnostics().hasRuntimeOverrides).toBe(true);
    expect(policy.isLabExemptIp('172.16.5.12')).toBe(true);

    expect(() => policy.setRuntimeOverrides({ maxTrustedDevices: 50 })).toThrow(/khoảng từ 1 đến 10/);
    expect(() => policy.setRuntimeOverrides({ stepUpTtlSeconds: 30 })).toThrow(/khoảng từ 60 đến 7200/);
    expect(() => policy.setRuntimeOverrides({ labIpPrefixes: ['0.0.0.0/0'] })).toThrow(/quá rộng/);

    const reset = policy.clearRuntimeOverrides();
    expect(reset.devicePolicyEnabled).toBe(false);
    expect(reset.requireDevicePop).toBe(false);
    expect(reset.stepUpTtlSeconds).toBe(900);
    expect(reset.maxTrustedDevices).toBe(2);
    expect(policy.getPolicyDiagnostics().hasRuntimeOverrides).toBe(false);
    expect(policy.isLabExemptIp('172.16.5.12')).toBe(false);
  });
});

describe('RiskEngineService — scoring, decay, dedupe, lab exemption, anti-false-positive, warn-only', () => {
  it('supports all 7 required signal types with Vietnamese explanations', () => {
    const policy = new SecurityPolicyService({});
    const engine = new RiskEngineService(policy);

    for (const signalType of RISK_SIGNAL_TYPES) {
      const result = engine.evaluate(
        'stu-1',
        [
          {
            userId: 'stu-1',
            signalType,
            occurredAt: minsAgo(2),
            ip: '118.70.12.88',
            deviceLabel: 'Chrome trên Windows',
          },
        ],
        NOW,
      );
      expect(result.triggeredSignals).toHaveLength(1);
      expect(result.triggeredSignals[0]?.signalType).toBe(signalType);
      expect(result.triggeredSignals[0]?.labelVi).toBe(RISK_SIGNAL_RULES[signalType].labelVi);
      expect(result.triggeredSignals[0]?.explanationVi).toContain(RISK_SIGNAL_RULES[signalType].labelVi);
      // Privacy: raw IP must never appear; only /24 prefix
      expect(JSON.stringify(result)).not.toContain('118.70.12.88');
      expect(result.triggeredSignals[0]?.ipPrefix).toBe('118.70.12.0/24');
    }
  });

  it('does NOT penalize IP change alone (Wi-Fi -> 4G) or a single benign device/tab event', () => {
    const policy = new SecurityPolicyService({});
    const engine = new RiskEngineService(policy);

    expect(
      engine.shouldIgnoreNetworkSwitch({
        previousDeviceId: 'dev-phone-1',
        currentDeviceId: 'dev-phone-1',
        previousIp: '14.232.10.5',
        currentIp: '171.255.80.12',
      }),
    ).toBe(true);
    expect(
      engine.shouldIgnoreNetworkSwitch({
        previousDeviceId: 'dev-phone-1',
        currentDeviceId: 'dev-laptop-2',
        previousIp: '14.232.10.5',
        currentIp: '171.255.80.12',
      }),
    ).toBe(false);

    const benign = engine.evaluate(
      'stu-1',
      [
        {
          userId: 'stu-1',
          signalType: 'NEW_DEVICE_LOGIN',
          occurredAt: minsAgo(1),
          ip: '171.255.80.12',
          ipChangedOnly: true,
        },
        {
          userId: 'stu-1',
          signalType: 'SESSION_CONFLICT',
          occurredAt: minsAgo(1),
          ip: '171.255.80.12',
          sameDevice: true,
        },
        {
          userId: 'stu-1',
          signalType: 'EXAM_LOCK_VIOLATION',
          occurredAt: minsAgo(1),
          ip: '171.255.80.12',
          sameDevice: true,
        },
      ],
      NOW,
    );
    expect(benign.score).toBe(0);
    expect(benign.shouldCreateAlert).toBe(false);
    expect(benign.riskLevel).toBe('LOW');
    expect(benign.confidence).toBe('LOW');
    expect(benign.effectiveAction).toBe('NONE');
    expect(benign.suppressedSignals.map((s) => s.reason)).toEqual([
      'BENIGN_IP_CHANGE',
      'SAME_DEVICE_BENIGN',
      'SAME_DEVICE_BENIGN',
    ]);

    const singleNewDevice = engine.evaluate(
      'stu-1',
      [
        {
          userId: 'stu-1',
          signalType: 'NEW_DEVICE_LOGIN',
          occurredAt: minsAgo(3),
          ip: '113.160.12.44',
          deviceId: 'dev-2',
        },
      ],
      NOW,
    );
    expect(singleNewDevice.score).toBeLessThan(35);
    expect(singleNewDevice.riskLevel).toBe('LOW');
    expect(singleNewDevice.confidence).toBe('LOW');
    expect(singleNewDevice.shouldCreateAlert).toBe(false);
    expect(singleNewDevice.effectiveAction).toBe('NONE');
  });

  it('applies exponential time-window decay and expires signals outside their lookback window', () => {
    const policy = new SecurityPolicyService({});
    const engine = new RiskEngineService(policy);

    const fresh = engine.evaluate(
      'stu-1',
      [{ userId: 'stu-1', signalType: 'EXAM_LOCK_VIOLATION', occurredAt: NOW }],
      NOW,
    );
    expect(fresh.score).toBe(42);
    expect(fresh.shouldCreateAlert).toBe(true);
    expect(fresh.triggeredSignals[0]?.decayFactor).toBe(1);

    const halfDecayed = engine.evaluate(
      'stu-1',
      [{ userId: 'stu-1', signalType: 'EXAM_LOCK_VIOLATION', occurredAt: hoursAgo(2) }],
      NOW,
    );
    expect(halfDecayed.triggeredSignals[0]?.decayFactor).toBe(0.5);
    expect(halfDecayed.score).toBe(21);
    expect(halfDecayed.shouldCreateAlert).toBe(false);
    expect(halfDecayed.riskLevel).toBe('LOW');

    const expired = engine.evaluate(
      'stu-1',
      [{ userId: 'stu-1', signalType: 'EXAM_LOCK_VIOLATION', occurredAt: hoursAgo(4.5) }],
      NOW,
    );
    expect(expired.score).toBe(0);
    expect(expired.triggeredSignals).toHaveLength(0);
    expect(expired.suppressedSignals).toHaveLength(1);
    expect(expired.suppressedSignals[0]?.reason).toBe('EXPIRED');

    const future = engine.evaluate(
      'stu-1',
      [
        {
          userId: 'stu-1',
          signalType: 'NEW_DEVICE_LOGIN',
          occurredAt: new Date(NOW.getTime() + 5 * 60_000),
        },
      ],
      NOW,
    );
    expect(future.triggeredSignals[0]?.decayFactor).toBe(1);
    expect(future.score).toBe(RISK_SIGNAL_RULES.NEW_DEVICE_LOGIN.baseWeight);
  });

  it('deduplicates repeated signals by (userId, signalType, windowKey) and respects per-signal caps', () => {
    const policy = new SecurityPolicyService({});
    const engine = new RiskEngineService(policy);

    const duplicateSignals: RiskSignalInput[] = Array.from({ length: 5 }, (_, idx) => ({
      userId: 'stu-1',
      signalType: 'EXAM_LOCK_VIOLATION',
      occurredAt: minsAgo(5 - idx),
      windowKey: 'attempt-99:bucket-1',
      resourceId: 'attempt-99',
    }));

    const dedupResult = engine.evaluate('stu-1', duplicateSignals, NOW);
    expect(dedupResult.triggeredSignals).toHaveLength(1);
    expect(dedupResult.triggeredSignals[0]?.occurrenceCount).toBe(5);
    expect(dedupResult.deduplicatedCount).toBe(4);
    expect(dedupResult.triggeredSignals[0]?.dedupeKey).toBe('stu-1:EXAM_LOCK_VIOLATION:attempt-99:bucket-1');
    expect(dedupResult.score).toBeLessThanOrEqual(42);
    expect(dedupResult.triggeredSignals[0]?.explanationVi).toContain('gộp 5 sự kiện trùng cửa sổ');

    const multiWindowSignals: RiskSignalInput[] = [
      { userId: 'stu-1', signalType: 'EXAM_LOCK_VIOLATION', occurredAt: minsAgo(1), windowKey: 'w1' },
      { userId: 'stu-1', signalType: 'EXAM_LOCK_VIOLATION', occurredAt: minsAgo(2), windowKey: 'w2' },
      { userId: 'stu-1', signalType: 'EXAM_LOCK_VIOLATION', occurredAt: minsAgo(3), windowKey: 'w3' },
    ];
    const cappedResult = engine.evaluate('stu-1', multiWindowSignals, NOW);
    expect(cappedResult.score).toBe(RISK_SIGNAL_RULES.EXAM_LOCK_VIOLATION.maxContribution);
    expect(cappedResult.triggeredSignals.some((s) => s.capped)).toBe(true);
  });

  it('exempts school lab IP prefixes from shared-IP / lab-PC rotation alerts while preserving account-level violations', () => {
    const policy = new SecurityPolicyService({
      ANTI_SHARE_LAB_IP_PREFIXES: '192.168.50.0/24, 10.99.',
    });
    const engine = new RiskEngineService(policy);

    const labNormal = engine.evaluate(
      'stu-lab',
      [
        {
          userId: 'stu-lab',
          signalType: 'NEW_DEVICE_LOGIN',
          occurredAt: minsAgo(10),
          ip: '192.168.50.14',
        },
        {
          userId: 'stu-lab',
          signalType: 'RAPID_DEVICE_CHANGE',
          occurredAt: minsAgo(5),
          ip: '::ffff:192.168.50.22',
        },
        {
          userId: 'stu-lab',
          signalType: 'BULK_CONTENT_ACCESS',
          occurredAt: minsAgo(2),
          ipPrefix: '10.99.4.0/24',
        },
      ],
      NOW,
    );
    expect(labNormal.score).toBe(0);
    expect(labNormal.labExemptCount).toBe(3);
    expect(labNormal.shouldCreateAlert).toBe(false);
    expect(labNormal.suppressedSignals.every((s) => s.reason === 'LAB_IP_EXEMPT')).toBe(true);
    expect(labNormal.summaryVi).toContain('miễn trừ 3 tín hiệu');

    const labAccountViolation = engine.evaluate(
      'stu-lab',
      [
        {
          userId: 'stu-lab',
          signalType: 'EXAM_LOCK_VIOLATION',
          occurredAt: minsAgo(1),
          ip: '192.168.50.18',
        },
        {
          userId: 'stu-lab',
          signalType: 'BULK_CONTENT_ACCESS',
          occurredAt: minsAgo(1),
          ip: '192.168.50.18',
          accountScopedOnly: true,
        },
      ],
      NOW,
    );
    expect(labAccountViolation.triggeredSignals).toHaveLength(2);
    expect(labAccountViolation.triggeredSignals[0]?.fromLabNetwork).toBe(true);
    expect(labAccountViolation.triggeredSignals[0]?.ipPrefix).toBe('192.168.50.0/24');
    expect(labAccountViolation.score).toBeGreaterThanOrEqual(65);
    expect(labAccountViolation.shouldCreateAlert).toBe(true);
  });

  it('defaults to WARN_ONLY (never auto-locks students) even on HIGH risk until ANTI_SHARE_ENFORCE_RISK_ACTIONS=true', () => {
    const highRiskSignals: RiskSignalInput[] = [
      {
        userId: 'stu-share',
        signalType: 'EXAM_LOCK_VIOLATION',
        occurredAt: minsAgo(2),
        ip: '118.70.40.12',
        windowKey: 'att-1',
      },
      {
        userId: 'stu-share',
        signalType: 'SESSION_CONFLICT',
        occurredAt: minsAgo(4),
        ip: '14.232.99.21',
        windowKey: 'sess-1',
      },
      {
        userId: 'stu-share',
        signalType: 'RAPID_DEVICE_CHANGE',
        occurredAt: minsAgo(15),
        ip: '14.232.99.21',
        windowKey: 'dev-chg-1',
      },
    ];

    const warnPolicy = new SecurityPolicyService({});
    const warnEngine = new RiskEngineService(warnPolicy);
    const warnRes = warnEngine.evaluate('stu-share', highRiskSignals, NOW);

    expect(warnRes.score).toBeGreaterThanOrEqual(85);
    expect(warnRes.riskLevel).toBe('HIGH');
    expect(warnRes.confidence).toBe('HIGH');
    expect(warnRes.shouldCreateAlert).toBe(true);
    expect(warnRes.mode).toBe('WARN_ONLY');
    expect(warnRes.recommendedAction).toBe('ADMIN_REVIEW');
    expect(warnRes.effectiveAction).toBe('WARN_ONLY');
    expect(warnRes.distinctSignalTypes).toHaveLength(3);
    expect(warnRes.windowSpanMinutes).toBe(13);
    expect(warnRes.windowStartAt).toBe(minsAgo(15).toISOString());
    expect(warnRes.windowEndAt).toBe(minsAgo(2).toISOString());
    expect(warnRes.summaryVi).toContain('không tự động khóa tài khoản học sinh');

    const enforcePolicy = new SecurityPolicyService({
      ANTI_SHARE_ENFORCE_RISK_ACTIONS: 'true',
    });
    const enforceEngine = new RiskEngineService(enforcePolicy);
    const enforceRes = enforceEngine.evaluate('stu-share', highRiskSignals, NOW);

    expect(enforceRes.mode).toBe('ENFORCED');
    expect(enforceRes.effectiveAction).toBe('ADMIN_REVIEW');

    const offPolicy = new SecurityPolicyService({
      ANTI_SHARE_MONITORING_ENABLED: 'false',
      ANTI_SHARE_ENFORCE_RISK_ACTIONS: 'true',
    });
    const offEngine = new RiskEngineService(offPolicy);
    const offRes = offEngine.evaluate('stu-share', highRiskSignals, NOW);

    expect(offRes.mode).toBe('DISABLED');
    expect(offRes.shouldCreateAlert).toBe(false);
    expect(offRes.effectiveAction).toBe('NONE');
  });

  it('ignores foreign user signals and invalid timestamps cleanly', () => {
    const policy = new SecurityPolicyService({});
    const engine = new RiskEngineService(policy);

    const res = engine.evaluate(
      'stu-target',
      [
        {
          userId: 'stu-other',
          signalType: 'EXAM_LOCK_VIOLATION',
          occurredAt: minsAgo(1),
        },
        {
          userId: 'stu-target',
          signalType: 'SESSION_CONFLICT',
          occurredAt: 'not-a-valid-date',
        },
      ],
      NOW,
    );

    expect(res.score).toBe(0);
    expect(res.triggeredSignals).toHaveLength(0);
    expect(res.suppressedSignals.map((s) => s.reason)).toEqual([
      'FOREIGN_USER',
      'INVALID_TIMESTAMP',
    ]);
  });
});

describe('SecurityRateLimitService — Redis + memory fallback & lab-safe per-account/per-prefix limits', () => {
  it('exempts school lab IP from per-prefix limit so classmates are never locked out, while still limiting abusive individual accounts', async () => {
    const policy = new SecurityPolicyService({
      ANTI_SHARE_LAB_IP_PREFIXES: '203.113.152.0/24',
    });
    const limiter = new SecurityRateLimitService(policy, { redisUrl: '' });

    // 15 distinct students behind the same school lab NAT IP with prefixLimit=5 must ALL pass
    for (let i = 1; i <= 15; i++) {
      const res = await limiter.consume({
        scope: 'transfer_request',
        userId: `lab-stu-${i}`,
        ip: '203.113.152.88',
        accountLimit: 3,
        prefixLimit: 5,
        windowSeconds: 60,
      });
      expect(res.allowed).toBe(true);
      expect(res.labIpExempt).toBe(true);
      expect(res.prefixLimit).toBeNull();
      expect(res.ipPrefix).toBe('203.113.152.0/24');
    }

    // One abusive student inside the lab still hits their individual per-account limit (3)
    await limiter.consume({
      scope: 'transfer_request',
      userId: 'lab-stu-1',
      ip: '203.113.152.88',
      accountLimit: 3,
      prefixLimit: 5,
      windowSeconds: 60,
    });
    await limiter.consume({
      scope: 'transfer_request',
      userId: 'lab-stu-1',
      ip: '203.113.152.88',
      accountLimit: 3,
      prefixLimit: 5,
      windowSeconds: 60,
    });
    const blocked = await limiter.consume({
      scope: 'transfer_request',
      userId: 'lab-stu-1',
      ip: '203.113.152.88',
      accountLimit: 3,
      prefixLimit: 5,
      windowSeconds: 60,
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.limitedBy).toBe('ACCOUNT');
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);

    // Another classmate in the lab is completely unaffected
    const classmate = await limiter.consume({
      scope: 'transfer_request',
      userId: 'lab-stu-16',
      ip: '203.113.152.88',
      accountLimit: 3,
      prefixLimit: 5,
      windowSeconds: 60,
    });
    expect(classmate.allowed).toBe(true);

    await limiter.onModuleDestroy();
  });

  it('enforces per-account limit before burning shared prefix quota on non-lab IPs and blocks prefix flood', async () => {
    const policy = new SecurityPolicyService({});
    const limiter = new SecurityRateLimitService(policy, { redisUrl: '' });

    // User A makes 5 hits with accountLimit=2, prefixLimit=3:
    // Hits 1 & 2 count toward both account & prefix; hits 3..5 stop at ACCOUNT before consuming prefix!
    for (let i = 1; i <= 5; i++) {
      const r = await limiter.consume({
        scope: 'verify_device',
        userId: 'stu-a',
        ip: '118.70.44.19',
        accountLimit: 2,
        prefixLimit: 3,
        windowSeconds: 60,
      });
      if (i <= 2) {
        expect(r.allowed).toBe(true);
      } else {
        expect(r.allowed).toBe(false);
        expect(r.limitedBy).toBe('ACCOUNT');
      }
    }

    // User B on the same /24 subnet still gets 1 remaining prefix slot (total prefix hits = 3)
    const userB1 = await limiter.consume({
      scope: 'verify_device',
      userId: 'stu-b',
      ip: '118.70.44.99',
      accountLimit: 2,
      prefixLimit: 3,
      windowSeconds: 60,
    });
    expect(userB1.allowed).toBe(true);
    expect(userB1.prefixHits).toBe(3);

    // Next distinct user C on same non-lab /24 subnet hits prefixLimit
    const userC = await limiter.consume({
      scope: 'verify_device',
      userId: 'stu-c',
      ip: '118.70.44.101',
      accountLimit: 2,
      prefixLimit: 3,
      windowSeconds: 60,
    });
    expect(userC.allowed).toBe(false);
    expect(userC.limitedBy).toBe('IP_PREFIX');

    // enforce() throws HTTP 429 with Vietnamese message
    const err = await limiter
      .enforce({
        scope: 'verify_device',
        userId: 'stu-c',
        ip: '118.70.44.101',
        accountLimit: 2,
        prefixLimit: 3,
        windowSeconds: 60,
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as { getStatus: () => number }).getStatus()).toBe(429);

    await limiter.onModuleDestroy();
  });

  it('uses Redis Lua eval with redacted prefix keys when healthy and fails over cleanly to memory on Redis errors', async () => {
    const policy = new SecurityPolicyService({});
    const mockRedis = {
      status: 'wait',
      connect: vi.fn().mockImplementation(async () => {
        mockRedis.status = 'ready';
      }),
      eval: vi
        .fn()
        .mockResolvedValueOnce([1, 59_000]) // account key
        .mockResolvedValueOnce([1, 59_000]), // prefix key
      quit: vi.fn().mockRejectedValueOnce(new Error('already closed')),
      disconnect: vi.fn(),
    };
    const limiter = new SecurityRateLimitService(policy, {
      redis: mockRedis as unknown as Redis,
    });

    const ok = await limiter.consume({
      scope: 'watermark_lookup',
      userId: 'admin-1',
      ip: '113.160.22.77',
      accountLimit: 10,
      prefixLimit: 20,
      windowSeconds: 60,
    });
    expect(ok.allowed).toBe(true);
    expect(ok.backend).toBe('redis');
    expect(mockRedis.connect).toHaveBeenCalledTimes(1);
    // Privacy: raw IP 113.160.22.77 must NEVER be used as Redis key — only redacted /24 prefix
    expect(mockRedis.eval).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining("redis.call('INCRBY', KEYS[1], cost)"),
      1,
      'secrl:watermark_lookup:acc:admin-1',
      '60000',
      '1',
    );
    expect(mockRedis.eval).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining("redis.call('INCRBY', KEYS[1], cost)"),
      1,
      'secrl:watermark_lookup:pfx:113.160.22.0/24',
      '60000',
      '1',
    );

    // Runtime Redis failure degrades cleanly to bounded in-memory fallback without crashing
    mockRedis.eval.mockRejectedValue(new Error('ECONNREFUSED'));
    const fb1 = await limiter.consume({
      scope: 'watermark_lookup',
      userId: 'admin-1',
      accountLimit: 1,
      windowSeconds: 60,
    });
    const fb2 = await limiter.consume({
      scope: 'watermark_lookup',
      userId: 'admin-1',
      accountLimit: 1,
      windowSeconds: 60,
    });
    expect(fb1.backend).toBe('memory');
    expect(fb1.allowed).toBe(true);
    expect(fb2.backend).toBe('memory');
    expect(fb2.allowed).toBe(false);
    expect(fb2.limitedBy).toBe('ACCOUNT');

    await limiter.onModuleDestroy();
    expect(mockRedis.quit).toHaveBeenCalledTimes(1);
    expect(mockRedis.disconnect).toHaveBeenCalledTimes(1);
  });

  it('connects to Redis even when NODE_ENV=test if redisUrl is explicitly provided, and resets expired fallback windows', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-18T08:00:00.000Z'));

    const policy = new SecurityPolicyService({});
    // Verify Redis client is initialized even under NODE_ENV=test when REDIS_URL is configured
    const configuredLimiter = new SecurityRateLimitService(policy, {
      redisUrl: 'redis://127.0.0.1:56379',
    });
    expect(configuredLimiter.isRedisConfigured()).toBe(true);
    await configuredLimiter.onModuleDestroy();

    // Verify in-memory window expiration resets counters
    const memLimiter = new SecurityRateLimitService(policy, { redisUrl: '' });
    const first = await memLimiter.incrementCounter('bulk:stu-1', 10, 1);
    const second = await memLimiter.incrementCounter('bulk:stu-1', 10, 1);
    expect(first.count).toBe(1);
    expect(second.count).toBe(2);

    vi.advanceTimersByTime(11_000);
    const afterExpiry = await memLimiter.incrementCounter('bulk:stu-1', 10, 1);
    expect(afterExpiry.count).toBe(1);
    await memLimiter.onModuleDestroy();
  });

  it('fails fast to in-memory fallback when Redis eval/connect hangs (TCP BLACKHOLE / dropped proxy)', async () => {
    const policy = new SecurityPolicyService({});

    // Verify ioredis client is configured with commandTimeout & maxRetriesPerRequest: 0
    const realClientLimiter = new SecurityRateLimitService(policy, {
      redisUrl: 'redis://127.0.0.1:56379',
    });
    const opts = (
      realClientLimiter as unknown as {
        redis: { options: { commandTimeout?: number; maxRetriesPerRequest?: number; enableOfflineQueue?: boolean } };
      }
    ).redis.options;
    expect(opts.commandTimeout).toBe(1500);
    expect(opts.maxRetriesPerRequest).toBe(0);
    expect(opts.enableOfflineQueue).toBe(false);
    await realClientLimiter.onModuleDestroy();

    // Simulate a blackholed/stalled Redis connection where eval() and quit() never resolve
    const hangingRedis = {
      status: 'ready',
      connect: vi.fn(() => new Promise<void>(() => {})),
      eval: vi.fn(() => new Promise<unknown>(() => {})),
      quit: vi.fn(() => new Promise<string>(() => {})),
      disconnect: vi.fn(),
    };
    const limiter = new SecurityRateLimitService(policy, {
      redis: hangingRedis as unknown as Redis,
      commandTimeoutMs: 40,
    });

    const t0 = Date.now();
    const res1 = await limiter.consume({
      scope: 'transfer_request',
      userId: 'stu-blackhole',
      ip: '118.70.44.19',
      accountLimit: 1,
      windowSeconds: 60,
    });
    const elapsedMs = Date.now() - t0;

    expect(elapsedMs).toBeLessThan(500);
    expect(res1.backend).toBe('memory');
    expect(res1.allowed).toBe(true);
    expect(res1.accountHits).toBe(1);

    // Second call still fails fast and enforces in-memory account limit cleanly
    const res2 = await limiter.consume({
      scope: 'transfer_request',
      userId: 'stu-blackhole',
      ip: '118.70.44.19',
      accountLimit: 1,
      windowSeconds: 60,
    });
    expect(res2.backend).toBe('memory');
    expect(res2.allowed).toBe(false);
    expect(res2.limitedBy).toBe('ACCOUNT');

    // Hanging quit() on shutdown also times out cleanly and calls disconnect()
    await limiter.onModuleDestroy();
    expect(hangingRedis.disconnect).toHaveBeenCalledTimes(1);
  });
});
