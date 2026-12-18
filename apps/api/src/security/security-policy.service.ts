import { isIP } from 'node:net';
import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { Redis } from 'ioredis';
import type { SecurityPolicySnapshot } from '../../../../packages/types/src/index.ts';

const REDIS_RUNTIME_POLICY_KEY = 'security:runtime_policy_overrides';
const REDIS_POLICY_SYNC_INTERVAL_MS = 15_000;

export type { SecurityPolicySnapshot };

export const SECURITY_POLICY_ENV = Symbol('SECURITY_POLICY_ENV');

export interface SecurityPolicyDiagnostics {
  enforcementMode: 'WARN_ONLY' | 'ENFORCED';
  hasRuntimeOverrides: boolean;
  runtimeOverrideKeys: string[];
  validationWarnings: string[];
}

export type RuntimePolicyOverrides = Partial<SecurityPolicySnapshot>;

export const SECURITY_POLICY_BOUNDS = {
  maxTrustedDevices: { default: 2, min: 1, max: 10 },
  maxSelfReplacements30d: { default: 2, min: 1, max: 20 },
  challengeTtlSeconds: { default: 600, min: 60, max: 3600 },
  transferTtlSeconds: { default: 900, min: 60, max: 3600 },
  stepUpTtlSeconds: { default: 900, min: 60, max: 7200 },
  monitoringRetentionDays: { default: 90, min: 7, max: 365 },
} as const;

type ParsedLabIpRule =
  | { raw: string; kind: 'ipv4_cidr'; net: bigint; bits: number }
  | { raw: string; kind: 'ipv6_cidr'; net: bigint; bits: number }
  | { raw: string; kind: 'ipv4_exact'; value: string }
  | { raw: string; kind: 'ipv6_exact'; value: bigint }
  | { raw: string; kind: 'ipv4_prefix'; prefix: string }
  | { raw: string; kind: 'ipv6_prefix'; groups: number[] };

const TRUE_VALUES = new Set(['true', '1', 'yes', 'on']);
const FALSE_VALUES = new Set(['false', '0', 'no', 'off']);

export function normalizeIp(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  let value = raw.trim();
  if (!value) return null;

  // Strip bracketed IPv6 with optional port: [2001:db8::1]:443
  if (value.startsWith('[')) {
    const closeIdx = value.indexOf(']');
    if (closeIdx > 1) {
      value = value.slice(1, closeIdx);
    }
  } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(value)) {
    // Strip IPv4 port: 203.113.152.10:54321
    value = value.slice(0, value.lastIndexOf(':'));
  }

  // Strip IPv6 zone identifier (e.g. fe80::1%eth0)
  const zoneIdx = value.indexOf('%');
  if (zoneIdx > 0) {
    value = value.slice(0, zoneIdx);
  }

  // Normalize IPv4-mapped IPv6 addresses (::ffff:192.168.1.5)
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(value);
  const mappedV4 = mapped?.[1];
  if (mappedV4 && isIP(mappedV4) === 4) {
    return mappedV4;
  }

  const family = isIP(value);
  if (family === 4) return value;
  if (family === 6) return value.toLowerCase();
  return null;
}

function ipv4ToBigInt(ip: string): bigint | null {
  if (isIP(ip) !== 4) return null;
  const parts = ip.split('.').map((p) => Number(p));
  const [p0, p1, p2, p3] = parts;
  if (
    parts.length !== 4 ||
    p0 === undefined ||
    p1 === undefined ||
    p2 === undefined ||
    p3 === undefined ||
    parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
  ) {
    return null;
  }
  return (BigInt(p0) << 24n) | (BigInt(p1) << 16n) | (BigInt(p2) << 8n) | BigInt(p3);
}

function parseIpv6Groups(ip: string): number[] | null {
  if (isIP(ip) !== 6) return null;
  const lower = ip.toLowerCase();
  const doubleColonParts = lower.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSegment = (segment: string): number[] | null => {
    if (!segment) return [];
    const tokens = segment.split(':');
    const out: number[] = [];
    for (const token of tokens) {
      if (token.includes('.')) {
        const v4 = ipv4ToBigInt(token);
        if (v4 === null) return null;
        out.push(Number((v4 >> 16n) & 0xffffn), Number(v4 & 0xffffn));
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        out.push(parseInt(token, 16));
      }
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSegment(doubleColonParts[0] ?? '');
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSegment(doubleColonParts[0] ?? '');
  const right = parseSegment(doubleColonParts[1] ?? '');
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

function ipv6ToBigInt(ip: string): bigint | null {
  const groups = parseIpv6Groups(ip);
  if (!groups) return null;
  let value = 0n;
  for (const g of groups) {
    value = (value << 16n) | BigInt(g);
  }
  return value;
}

/**
 * Redacts a raw client IP to a privacy-preserving subnet prefix (/24 for IPv4, /48 for IPv6).
 * Never returns the raw client IP address.
 */
export function redactIpToPrefix(raw: string | null | undefined): string | null {
  const ip = normalizeIp(raw);
  if (!ip) return null;
  const family = isIP(ip);
  if (family === 4) {
    const octets = ip.split('.');
    return `${octets[0]}.${octets[1]}.${octets[2]}.0/24`;
  }
  if (family === 6) {
    const groups = parseIpv6Groups(ip);
    if (!groups) return null;
    const [g0, g1, g2] = groups;
    if (g0 === undefined || g1 === undefined || g2 === undefined) return null;
    return `${g0.toString(16)}:${g1.toString(16)}:${g2.toString(16)}::/48`;
  }
  return null;
}

function parseLabIpRule(rawEntry: string): ParsedLabIpRule | null {
  const entry = rawEntry.trim();
  if (!entry) return null;

  // CIDR form: e.g. 192.168.10.0/24 or 2001:db8:abcd::/48
  if (entry.includes('/')) {
    const parts = entry.split('/');
    const [rawNet, rawBits] = parts;
    if (parts.length !== 2 || rawNet === undefined || rawBits === undefined) return null;
    const netIp = normalizeIp(rawNet);
    if (!netIp) return null;
    const bitsStr = rawBits.trim();
    if (!/^\d{1,3}$/.test(bitsStr)) return null;
    const bits = Number(bitsStr);
    const family = isIP(netIp);
    if (family === 4) {
      // Disallow overly broad IPv4 CIDRs (< /8) to prevent accidentally exempting the whole Internet
      if (bits < 8 || bits > 32) return null;
      const net = ipv4ToBigInt(netIp);
      if (net === null) return null;
      return { raw: `${netIp}/${bits}`, kind: 'ipv4_cidr', net, bits };
    }
    if (family === 6) {
      // Disallow overly broad IPv6 CIDRs (< /16)
      if (bits < 16 || bits > 128) return null;
      const net = ipv6ToBigInt(netIp);
      if (net === null) return null;
      return { raw: `${netIp}/${bits}`, kind: 'ipv6_cidr', net, bits };
    }
    return null;
  }

  // Exact IPv4 or IPv6
  const exact = normalizeIp(entry);
  if (exact) {
    const family = isIP(exact);
    if (family === 4) {
      return { raw: exact, kind: 'ipv4_exact', value: exact };
    }
    if (family === 6) {
      const value = ipv6ToBigInt(exact);
      if (value === null) return null;
      return { raw: exact, kind: 'ipv6_exact', value };
    }
  }

  // IPv4 dotted prefix with trailing dot, e.g. "10.20." or "192.168.10." (require >= 2 octets)
  if (entry.endsWith('.')) {
    const octets = entry.slice(0, -1).split('.');
    if (
      octets.length >= 2 &&
      octets.length <= 3 &&
      octets.every((o) => /^\d{1,3}$/.test(o) && Number(o) >= 0 && Number(o) <= 255)
    ) {
      const normalized = `${octets.map((o) => Number(o)).join('.')}.`;
      return { raw: normalized, kind: 'ipv4_prefix', prefix: normalized };
    }
    return null;
  }

  // IPv6 colon prefix with trailing colon, e.g. "2001:db8:abcd:" (require >= 2 groups)
  if (entry.endsWith(':') && !entry.includes('::')) {
    const groupsRaw = entry.slice(0, -1).split(':');
    if (
      groupsRaw.length >= 2 &&
      groupsRaw.length <= 7 &&
      groupsRaw.every((g) => /^[0-9a-fA-F]{1,4}$/.test(g))
    ) {
      const groups = groupsRaw.map((g) => parseInt(g, 16));
      const normalized = `${groups.map((g) => g.toString(16)).join(':')}:`;
      return { raw: normalized, kind: 'ipv6_prefix', groups };
    }
    return null;
  }

  return null;
}

function matchesLabIpRule(normalizedIp: string, rule: ParsedLabIpRule): boolean {
  const family = isIP(normalizedIp);
  if (family === 4) {
    if (rule.kind === 'ipv4_exact') return normalizedIp === rule.value;
    if (rule.kind === 'ipv4_prefix') return normalizedIp.startsWith(rule.prefix);
    if (rule.kind === 'ipv4_cidr') {
      const ipInt = ipv4ToBigInt(normalizedIp);
      if (ipInt === null) return false;
      const shift = BigInt(32 - rule.bits);
      return ipInt >> shift === rule.net >> shift;
    }
    return false;
  }
  if (family === 6) {
    if (rule.kind === 'ipv6_exact') {
      const ipInt = ipv6ToBigInt(normalizedIp);
      return ipInt !== null && ipInt === rule.value;
    }
    if (rule.kind === 'ipv6_cidr') {
      const ipInt = ipv6ToBigInt(normalizedIp);
      if (ipInt === null) return false;
      const shift = BigInt(128 - rule.bits);
      return ipInt >> shift === rule.net >> shift;
    }
    if (rule.kind === 'ipv6_prefix') {
      const groups = parseIpv6Groups(normalizedIp);
      if (!groups) return false;
      return rule.groups.every((g, idx) => groups[idx] === g);
    }
    return false;
  }
  return false;
}

@Injectable()
export class SecurityPolicyService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SecurityPolicyService.name);
  private baseConfig!: SecurityPolicySnapshot;
  private runtimeOverrides: RuntimePolicyOverrides = {};
  private compiledLabRules: ParsedLabIpRule[] = [];
  private validationWarnings: string[] = [];
  private redis: Redis | null = null;
  private syncTimer: ReturnType<typeof setInterval> | null = null;

  constructor(@Optional() @Inject(SECURITY_POLICY_ENV) env: NodeJS.ProcessEnv = process.env) {
    this.reloadFromEnv(env);
    if (env.NODE_ENV !== 'test' && env.REDIS_URL?.trim()) {
      this.redis = new Redis(env.REDIS_URL.trim(), {
        lazyConnect: true,
        maxRetriesPerRequest: 0,
        connectTimeout: 1500,
        commandTimeout: 1500,
        enableOfflineQueue: false,
        retryStrategy: (times) => Math.min(times * 500, 10_000),
      });
      this.redis.on('error', () => undefined);
    }
  }

  onModuleInit() {
    if (!this.redis) return;
    void this.syncRuntimeOverridesFromRedis();
    this.syncTimer = setInterval(() => {
      void this.syncRuntimeOverridesFromRedis();
    }, REDIS_POLICY_SYNC_INTERVAL_MS);
    this.syncTimer.unref?.();
  }

  onModuleDestroy() {
    if (this.syncTimer) {
      clearInterval(this.syncTimer);
      this.syncTimer = null;
    }
    if (this.redis) {
      const r = this.redis;
      this.redis = null;
      if (r.status === 'wait' || r.status === 'end') {
        r.disconnect();
      } else {
        void r.quit().catch(() => r.disconnect());
      }
    }
  }

  private async syncRuntimeOverridesFromRedis(): Promise<void> {
    if (!this.redis) return;
    try {
      if (this.redis.status === 'wait') {
        await this.redis.connect();
      }
      const raw = await this.redis.get(REDIS_RUNTIME_POLICY_KEY);
      if (!raw) {
        if (Object.keys(this.runtimeOverrides).length > 0) {
          this.runtimeOverrides = {};
          this.rebuildCompiledLabRules();
        }
        return;
      }
      const parsed = JSON.parse(raw) as RuntimePolicyOverrides;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        this.runtimeOverrides = parsed;
        this.rebuildCompiledLabRules();
      }
    } catch {
      // Ignore transient Redis read failure; keep current policy snapshot
    }
  }

  private persistRuntimeOverridesToRedis(overrides: RuntimePolicyOverrides | null): void {
    if (!this.redis) return;
    void (async () => {
      try {
        if (!this.redis) return;
        if (this.redis.status === 'wait') {
          await this.redis.connect();
        }
        if (!overrides || Object.keys(overrides).length === 0) {
          await this.redis.del(REDIS_RUNTIME_POLICY_KEY);
        } else {
          await this.redis.set(REDIS_RUNTIME_POLICY_KEY, JSON.stringify(overrides));
        }
      } catch {
        // Best-effort cross-node sync
      }
    })();
  }

  private parseBooleanEnv(
    env: NodeJS.ProcessEnv,
    name: string,
    defaultValue: boolean,
    warnings: string[],
  ): boolean {
    const raw = env[name];
    if (raw === undefined || raw.trim() === '') return defaultValue;
    const normalized = raw.trim().toLowerCase();
    if (TRUE_VALUES.has(normalized)) return true;
    if (FALSE_VALUES.has(normalized)) return false;
    warnings.push(
      `Biến môi trường ${name} có giá trị không hợp lệ; đã dùng mặc định an toàn (${String(defaultValue)}).`,
    );
    return defaultValue;
  }

  private parseIntEnv(
    env: NodeJS.ProcessEnv,
    name: string,
    bounds: { default: number; min: number; max: number },
    warnings: string[],
  ): number {
    const raw = env[name];
    if (raw === undefined || raw.trim() === '') return bounds.default;
    const trimmed = raw.trim();
    if (!/^-?\d+$/.test(trimmed)) {
      warnings.push(
        `Biến môi trường ${name} phải là số nguyên trong khoảng [${bounds.min}, ${bounds.max}]; đã dùng mặc định (${bounds.default}).`,
      );
      return bounds.default;
    }
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isSafeInteger(parsed)) {
      warnings.push(
        `Biến môi trường ${name} vượt giới hạn số nguyên an toàn; đã dùng mặc định (${bounds.default}).`,
      );
      return bounds.default;
    }
    if (parsed < bounds.min) {
      warnings.push(
        `Biến môi trường ${name}=${parsed} nhỏ hơn mức tối thiểu ${bounds.min}; đã giới hạn về ${bounds.min}.`,
      );
      return bounds.min;
    }
    if (parsed > bounds.max) {
      warnings.push(
        `Biến môi trường ${name}=${parsed} lớn hơn mức tối đa ${bounds.max}; đã giới hạn về ${bounds.max}.`,
      );
      return bounds.max;
    }
    return parsed;
  }

  private parseLabPrefixesList(
    rawItems: string[],
    warnings: string[],
    sourceName: string,
  ): { rules: ParsedLabIpRule[]; canonical: string[] } {
    const rules: ParsedLabIpRule[] = [];
    const seen = new Set<string>();
    const canonical: string[] = [];

    for (const item of rawItems) {
      const trimmed = item.trim();
      if (!trimmed) continue;
      const parsed = parseLabIpRule(trimmed);
      if (!parsed) {
        warnings.push(
          `Mục dải IP phòng máy trong ${sourceName} không hợp lệ hoặc quá rộng và đã bị bỏ qua.`,
        );
        continue;
      }
      if (!seen.has(parsed.raw)) {
        seen.add(parsed.raw);
        rules.push(parsed);
        canonical.push(parsed.raw);
      }
    }
    return { rules, canonical };
  }

  reloadFromEnv(env: NodeJS.ProcessEnv = process.env): SecurityPolicySnapshot {
    const warnings: string[] = [];

    const monitoringEnabled = this.parseBooleanEnv(
      env,
      'ANTI_SHARE_MONITORING_ENABLED',
      true,
      warnings,
    );
    const devicePolicyEnabled = this.parseBooleanEnv(
      env,
      'ANTI_SHARE_DEVICE_POLICY_ENABLED',
      false,
      warnings,
    );
    const examLockEnabled = this.parseBooleanEnv(
      env,
      'ANTI_SHARE_EXAM_LOCK_ENABLED',
      false,
      warnings,
    );
    const adminMfaEnabled = this.parseBooleanEnv(
      env,
      'ANTI_SHARE_ADMIN_MFA_ENABLED',
      false,
      warnings,
    );
    const watermarkEnabled = this.parseBooleanEnv(
      env,
      'ANTI_SHARE_WATERMARK_ENABLED',
      false,
      warnings,
    );
    const enforceRiskActions = this.parseBooleanEnv(
      env,
      'ANTI_SHARE_ENFORCE_RISK_ACTIONS',
      false,
      warnings,
    );
    const requireDevicePop = this.parseBooleanEnv(
      env,
      'ANTI_SHARE_REQUIRE_DEVICE_POP',
      false,
      warnings,
    );
    const strictVerifiedGoogleEmailOnly = this.parseBooleanEnv(
      env,
      'GOOGLE_STRICT_VERIFIED_EMAIL_ONLY',
      false,
      warnings,
    );
    const maxTrustedDevices = this.parseIntEnv(
      env,
      'ANTI_SHARE_MAX_TRUSTED_DEVICES',
      SECURITY_POLICY_BOUNDS.maxTrustedDevices,
      warnings,
    );
    const maxSelfReplacements30d = this.parseIntEnv(
      env,
      'ANTI_SHARE_MAX_SELF_REPLACEMENTS_30D',
      SECURITY_POLICY_BOUNDS.maxSelfReplacements30d,
      warnings,
    );
    const challengeTtlSeconds = this.parseIntEnv(
      env,
      'ANTI_SHARE_CHALLENGE_TTL_SECONDS',
      SECURITY_POLICY_BOUNDS.challengeTtlSeconds,
      warnings,
    );
    const transferTtlSeconds = this.parseIntEnv(
      env,
      'ANTI_SHARE_TRANSFER_TTL_SECONDS',
      SECURITY_POLICY_BOUNDS.transferTtlSeconds,
      warnings,
    );
    const stepUpTtlSeconds = this.parseIntEnv(
      env,
      'ANTI_SHARE_STEP_UP_TTL_SECONDS',
      SECURITY_POLICY_BOUNDS.stepUpTtlSeconds,
      warnings,
    );
    const monitoringRetentionDays = this.parseIntEnv(
      env,
      'ANTI_SHARE_MONITORING_RETENTION_DAYS',
      SECURITY_POLICY_BOUNDS.monitoringRetentionDays,
      warnings,
    );

    const rawLabEntries = (env.ANTI_SHARE_LAB_IP_PREFIXES ?? '')
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const { canonical } = this.parseLabPrefixesList(
      rawLabEntries,
      warnings,
      'ANTI_SHARE_LAB_IP_PREFIXES',
    );

    this.baseConfig = {
      monitoringEnabled,
      devicePolicyEnabled,
      examLockEnabled,
      adminMfaEnabled,
      watermarkEnabled,
      enforceRiskActions,
      requireDevicePop,
      strictVerifiedGoogleEmailOnly,
      maxTrustedDevices,
      maxSelfReplacements30d,
      challengeTtlSeconds,
      transferTtlSeconds,
      stepUpTtlSeconds,
      monitoringRetentionDays,
      labIpPrefixes: canonical,
    };
    this.validationWarnings = warnings;
    this.rebuildCompiledLabRules();

    if (warnings.length > 0 && process.env.NODE_ENV !== 'test') {
      for (const w of warnings) {
        this.logger.warn(w);
      }
    }

    return this.getPolicy();
  }

  private validateNumericOverride(
    value: number,
    bounds: { min: number; max: number },
    label: string,
  ): number {
    if (!Number.isInteger(value) || value < bounds.min || value > bounds.max) {
      throw new Error(
        `Giá trị ${label} phải là số nguyên nằm trong khoảng từ ${bounds.min} đến ${bounds.max}.`,
      );
    }
    return value;
  }

  /**
   * Applies validated in-memory runtime policy overrides (reset cleanly on process restart).
   * Throws Error on invalid bounds or invalid/overly broad lab IP prefixes so controller returns 400.
   */
  setRuntimeOverrides(overrides: RuntimePolicyOverrides): SecurityPolicySnapshot {
    const next: RuntimePolicyOverrides = { ...this.runtimeOverrides };

    if (overrides.monitoringEnabled !== undefined) {
      next.monitoringEnabled = Boolean(overrides.monitoringEnabled);
    }
    if (overrides.devicePolicyEnabled !== undefined) {
      next.devicePolicyEnabled = Boolean(overrides.devicePolicyEnabled);
    }
    if (overrides.examLockEnabled !== undefined) {
      next.examLockEnabled = Boolean(overrides.examLockEnabled);
    }
    if (overrides.adminMfaEnabled !== undefined) {
      next.adminMfaEnabled = Boolean(overrides.adminMfaEnabled);
    }
    if (overrides.watermarkEnabled !== undefined) {
      next.watermarkEnabled = Boolean(overrides.watermarkEnabled);
    }
    if (overrides.enforceRiskActions !== undefined) {
      next.enforceRiskActions = Boolean(overrides.enforceRiskActions);
    }
    if (overrides.requireDevicePop !== undefined) {
      next.requireDevicePop = Boolean(overrides.requireDevicePop);
    }
    if (overrides.strictVerifiedGoogleEmailOnly !== undefined) {
      next.strictVerifiedGoogleEmailOnly = Boolean(overrides.strictVerifiedGoogleEmailOnly);
    }
    if (overrides.maxTrustedDevices !== undefined) {
      next.maxTrustedDevices = this.validateNumericOverride(
        overrides.maxTrustedDevices,
        SECURITY_POLICY_BOUNDS.maxTrustedDevices,
        'ANTI_SHARE_MAX_TRUSTED_DEVICES',
      );
    }
    if (overrides.maxSelfReplacements30d !== undefined) {
      next.maxSelfReplacements30d = this.validateNumericOverride(
        overrides.maxSelfReplacements30d,
        SECURITY_POLICY_BOUNDS.maxSelfReplacements30d,
        'ANTI_SHARE_MAX_SELF_REPLACEMENTS_30D',
      );
    }
    if (overrides.challengeTtlSeconds !== undefined) {
      next.challengeTtlSeconds = this.validateNumericOverride(
        overrides.challengeTtlSeconds,
        SECURITY_POLICY_BOUNDS.challengeTtlSeconds,
        'ANTI_SHARE_CHALLENGE_TTL_SECONDS',
      );
    }
    if (overrides.transferTtlSeconds !== undefined) {
      next.transferTtlSeconds = this.validateNumericOverride(
        overrides.transferTtlSeconds,
        SECURITY_POLICY_BOUNDS.transferTtlSeconds,
        'ANTI_SHARE_TRANSFER_TTL_SECONDS',
      );
    }
    if (overrides.stepUpTtlSeconds !== undefined) {
      next.stepUpTtlSeconds = this.validateNumericOverride(
        overrides.stepUpTtlSeconds,
        SECURITY_POLICY_BOUNDS.stepUpTtlSeconds,
        'ANTI_SHARE_STEP_UP_TTL_SECONDS',
      );
    }
    if (overrides.monitoringRetentionDays !== undefined) {
      next.monitoringRetentionDays = this.validateNumericOverride(
        overrides.monitoringRetentionDays,
        SECURITY_POLICY_BOUNDS.monitoringRetentionDays,
        'ANTI_SHARE_MONITORING_RETENTION_DAYS',
      );
    }
    if (overrides.labIpPrefixes !== undefined) {
      if (!Array.isArray(overrides.labIpPrefixes) || overrides.labIpPrefixes.length > 100) {
        throw new Error('Danh sách dải IP phòng máy tối đa 100 mục.');
      }
      const overrideWarnings: string[] = [];
      const { canonical } = this.parseLabPrefixesList(
        overrides.labIpPrefixes,
        overrideWarnings,
        'runtimeOverride.labIpPrefixes',
      );
      if (overrideWarnings.length > 0) {
        throw new Error(
          'Một hoặc nhiều dải IP phòng máy không hợp lệ hoặc có phạm vi quá rộng (yêu cầu IPv4 >= /8, IPv6 >= /16 hoặc tiền tố hợp lệ).',
        );
      }
      next.labIpPrefixes = canonical;
    }

    this.runtimeOverrides = next;
    this.rebuildCompiledLabRules();
    this.persistRuntimeOverridesToRedis(next);
    return this.getPolicy();
  }

  clearRuntimeOverrides(): SecurityPolicySnapshot {
    this.runtimeOverrides = {};
    this.rebuildCompiledLabRules();
    this.persistRuntimeOverridesToRedis(null);
    return this.getPolicy();
  }

  private rebuildCompiledLabRules() {
    const activePrefixes = this.runtimeOverrides.labIpPrefixes ?? this.baseConfig.labIpPrefixes;
    const dummyWarnings: string[] = [];
    this.compiledLabRules = this.parseLabPrefixesList(
      activePrefixes,
      dummyWarnings,
      'active',
    ).rules;
  }

  getPolicy(): SecurityPolicySnapshot {
    return {
      ...this.baseConfig,
      ...this.runtimeOverrides,
      labIpPrefixes: [...(this.runtimeOverrides.labIpPrefixes ?? this.baseConfig.labIpPrefixes)],
    };
  }

  getPolicyDiagnostics(): SecurityPolicyDiagnostics {
    const cfg = this.getPolicy();
    const overrideKeys = Object.keys(this.runtimeOverrides);
    return {
      enforcementMode: cfg.enforceRiskActions ? 'ENFORCED' : 'WARN_ONLY',
      hasRuntimeOverrides: overrideKeys.length > 0,
      runtimeOverrideKeys: overrideKeys,
      validationWarnings: [...this.validationWarnings],
    };
  }

  isMonitoringEnabled(): boolean {
    return this.getPolicy().monitoringEnabled;
  }

  isAntiShareDevicePolicyEnabled(): boolean {
    return this.getPolicy().devicePolicyEnabled;
  }

  isDevicePolicyEnabled(): boolean {
    return this.isAntiShareDevicePolicyEnabled();
  }

  isExamLockEnabled(): boolean {
    return this.getPolicy().examLockEnabled;
  }

  isAdminMfaEnabled(): boolean {
    return this.getPolicy().adminMfaEnabled;
  }

  isWatermarkEnabled(): boolean {
    return this.getPolicy().watermarkEnabled;
  }

  isRiskActionEnforcementEnabled(): boolean {
    return this.getPolicy().enforceRiskActions;
  }

  isRequireDevicePopEnabled(): boolean {
    return this.getPolicy().requireDevicePop;
  }

  isStrictVerifiedGoogleEmailOnly(): boolean {
    return this.getPolicy().strictVerifiedGoogleEmailOnly;
  }

  getMaxTrustedDevices(): number {
    return this.getPolicy().maxTrustedDevices;
  }

  getMaxSelfReplacements30d(): number {
    return this.getPolicy().maxSelfReplacements30d;
  }

  getChallengeTtlSeconds(): number {
    return this.getPolicy().challengeTtlSeconds;
  }

  getTransferTtlSeconds(): number {
    return this.getPolicy().transferTtlSeconds;
  }

  getStepUpTtlSeconds(): number {
    return this.getPolicy().stepUpTtlSeconds;
  }

  getMonitoringRetentionDays(): number {
    return this.getPolicy().monitoringRetentionDays;
  }

  getLabIpPrefixes(): string[] {
    return this.getPolicy().labIpPrefixes;
  }

  /**
   * Returns true if the given IP matches any configured school lab IP prefix/CIDR.
   * Supports IPv4 exact/prefix/CIDR, IPv4-mapped IPv6 (::ffff:a.b.c.d), and IPv6 exact/prefix/CIDR.
   */
  isLabExemptIp(ip: string | null | undefined): boolean {
    if (this.compiledLabRules.length === 0) return false;
    const normalized = normalizeIp(ip);
    if (!normalized) return false;
    return this.compiledLabRules.some((rule) => matchesLabIpRule(normalized, rule));
  }

  /**
   * Privacy-safe IP prefix formatter (/24 for IPv4, /48 for IPv6).
   */
  redactIpPrefix(ip: string | null | undefined): string | null {
    return redactIpToPrefix(ip);
  }
}
