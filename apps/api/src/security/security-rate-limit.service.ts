import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Redis } from 'ioredis';
import { SecurityPolicyService } from './security-policy.service.ts';

export const SECURITY_RATE_LIMIT_OPTIONS = Symbol('SECURITY_RATE_LIMIT_OPTIONS');

export interface SecurityRateLimitOptions {
  redisUrl?: string | null;
  redis?: Redis | null;
  commandTimeoutMs?: number;
}

export interface SecurityRateLimitParams {
  /** Logical endpoint or action bucket, e.g. `transfer_request`, `watermark_lookup`, `bulk_content`. */
  scope: string;
  /** Account identifier (per-account bucket is always enforced, even inside school labs). */
  userId?: string | null;
  /** Raw client IP (redacted internally to /24 or /48 prefix; never stored raw in Redis keys or logs). */
  ip?: string | null;
  /** Optional pre-redacted IP prefix if raw IP is unavailable. */
  ipPrefix?: string | null;
  /** Maximum hits per window for this single account. */
  accountLimit?: number;
  /** Maximum hits per window for this IP prefix (automatically bypassed for configured lab IP prefixes). */
  prefixLimit?: number;
  /** Window duration in seconds (clamped to >= 1). */
  windowSeconds: number;
  /** Cost per hit (default 1). */
  cost?: number;
}

export interface SecurityRateLimitResult {
  allowed: boolean;
  limitedBy: 'NONE' | 'ACCOUNT' | 'IP_PREFIX';
  accountHits: number;
  accountLimit: number | null;
  accountRemaining: number | null;
  prefixHits: number;
  prefixLimit: number | null;
  prefixRemaining: number | null;
  retryAfterSeconds: number;
  labIpExempt: boolean;
  ipPrefix: string | null;
  backend: 'redis' | 'memory';
}

export interface CounterIncrementResult {
  count: number;
  ttlSeconds: number;
  backend: 'redis' | 'memory';
}

type MemoryCounterBucket = {
  hits: number;
  expiresAt: number;
};

const MAX_FALLBACK_KEYS = 20_000;
const DEFAULT_REDIS_COMMAND_TIMEOUT_MS = 1500;
const REDIS_SHUTDOWN_QUIT_TIMEOUT_MS = 500;

async function withTimeout<T>(op: () => Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const opPromise = Promise.resolve().then(op);
    // Avoid unhandled rejection if the underlying Redis call rejects after timeout wins
    opPromise.catch(() => {});
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('REDIS_COMMAND_TIMEOUT')), timeoutMs);
      timer.unref?.();
    });
    return await Promise.race([opPromise, timeoutPromise]);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

/**
 * Atomic Lua script: increments counter by ARGV[2], sets PEXPIRE ARGV[1] on first hit
 * or when missing TTL, and returns { hits, pttlMs }.
 */
const INCR_WINDOW_LUA = `
local cost = tonumber(ARGV[2])
local hits = redis.call('INCRBY', KEYS[1], cost)
local pttl = redis.call('PTTL', KEYS[1])
if hits == cost or pttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  pttl = tonumber(ARGV[1])
end
return { hits, pttl }
`;

function sanitizeKeySegment(raw: string): string {
  return raw.trim().replace(/[^a-zA-Z0-9._:/-]/g, '_').slice(0, 120);
}

/**
 * Distributed Redis-backed per-account + per-IP-prefix rate limiter with bounded
 * in-memory fallback when Redis is unset or unreachable.
 *
 * Design guarantees:
 * - Connects to Redis whenever REDIS_URL is configured (including in NODE_ENV=test).
 * - Never stores raw client IPs in Redis keys or logs (redacts to /24 IPv4 or /48 IPv6 prefix).
 * - Never locks an entire school computer lab sharing an IP: configured lab IPs bypass
 *   the per-prefix bucket while still enforcing per-account limits individually.
 * - Checks per-account bucket BEFORE incrementing the per-prefix bucket so a single abusive
 *   account cannot exhaust the shared subnet budget for other users.
 */
@Injectable()
export class SecurityRateLimitService implements OnModuleDestroy {
  private readonly logger = new Logger(SecurityRateLimitService.name);
  private readonly redis: Redis | null;
  private readonly commandTimeoutMs: number;
  private readonly fallback = new Map<string, MemoryCounterBucket>();

  constructor(
    @Inject(SecurityPolicyService) private readonly policy: SecurityPolicyService,
    @Optional() @Inject(SECURITY_RATE_LIMIT_OPTIONS) options?: SecurityRateLimitOptions,
  ) {
    this.commandTimeoutMs = Math.max(
      20,
      Math.floor(options?.commandTimeoutMs ?? DEFAULT_REDIS_COMMAND_TIMEOUT_MS),
    );
    if (options && options.redis !== undefined) {
      this.redis = options.redis;
    } else {
      const redisUrl =
        options && options.redisUrl !== undefined
          ? options.redisUrl?.trim()
          : process.env.REDIS_URL?.trim();
      if (redisUrl) {
        this.redis = new Redis(redisUrl, {
          lazyConnect: true,
          maxRetriesPerRequest: 0,
          connectTimeout: this.commandTimeoutMs,
          commandTimeout: this.commandTimeoutMs,
          enableOfflineQueue: false,
          retryStrategy: (times) => Math.min(times * 500, 10_000),
        });
        this.redis.on('error', () => {
          // Gracefully handled by in-memory fallback on each increment
        });
      } else {
        this.redis = null;
      }
    }
  }

  async onModuleDestroy() {
    if (!this.redis) return;
    if (this.redis.status === 'wait' || this.redis.status === 'end') {
      this.redis.disconnect();
      return;
    }
    await withTimeout(() => this.redis!.quit(), REDIS_SHUTDOWN_QUIT_TIMEOUT_MS).catch(() => {
      this.redis?.disconnect();
    });
  }

  isRedisConfigured(): boolean {
    return this.redis !== null;
  }

  resetMemoryFallback(): void {
    this.fallback.clear();
  }

  private incrementMemory(key: string, windowMs: number, cost: number): CounterIncrementResult {
    const now = Date.now();
    if (this.fallback.size >= MAX_FALLBACK_KEYS) {
      for (const [k, bucket] of this.fallback.entries()) {
        if (bucket.expiresAt <= now) {
          this.fallback.delete(k);
        }
      }
      while (this.fallback.size >= MAX_FALLBACK_KEYS) {
        const oldestKey = this.fallback.keys().next().value;
        if (oldestKey === undefined) break;
        this.fallback.delete(oldestKey);
      }
    }

    const existing = this.fallback.get(key);
    let bucket: MemoryCounterBucket;
    if (!existing || existing.expiresAt <= now) {
      bucket = { hits: cost, expiresAt: now + windowMs };
    } else {
      bucket = { hits: existing.hits + cost, expiresAt: existing.expiresAt };
    }

    // Refresh insertion order for FIFO eviction fairness
    this.fallback.delete(key);
    this.fallback.set(key, bucket);

    return {
      count: bucket.hits,
      ttlSeconds: Math.max(1, Math.ceil((bucket.expiresAt - now) / 1000)),
      backend: 'memory',
    };
  }

  /**
   * Increments a windowed counter in Redis with automatic in-memory fallback.
   * Safe for frequency/burst detection (verify failures, transfer bursts, bulk content access).
   */
  async incrementCounter(
    rawKey: string,
    windowSeconds: number,
    cost = 1,
  ): Promise<CounterIncrementResult> {
    const safeWindowSec = Math.max(1, Math.floor(windowSeconds));
    const windowMs = safeWindowSec * 1000;
    const safeCost = Math.max(1, Math.floor(cost));
    const key = `secrl:${sanitizeKeySegment(rawKey)}`;

    if (!this.redis || this.redis.status === 'end') {
      return this.incrementMemory(key, windowMs, safeCost);
    }

    try {
      const redisClient = this.redis;
      if (redisClient.status === 'wait') {
        await withTimeout(() => redisClient.connect(), this.commandTimeoutMs);
      }
      const res = (await withTimeout(
        () =>
          redisClient.eval(
            INCR_WINDOW_LUA,
            1,
            key,
            String(windowMs),
            String(safeCost),
          ),
        this.commandTimeoutMs,
      )) as [number, number];
      const count = Number(res?.[0] ?? safeCost);
      const pttl = Number(res?.[1] ?? windowMs);
      return {
        count,
        ttlSeconds: Math.max(1, Math.ceil(pttl / 1000)),
        backend: 'redis',
      };
    } catch (err) {
      this.logger.debug(
        `Security rate limiter fallback to memory: ${err instanceof Error ? err.message : String(err)}`,
      );
      return this.incrementMemory(key, windowMs, safeCost);
    }
  }

  /**
   * Evaluates and consumes per-account and (non-lab) per-IP-prefix rate limit quotas.
   */
  async consume(params: SecurityRateLimitParams): Promise<SecurityRateLimitResult> {
    const scope = sanitizeKeySegment(params.scope || 'default');
    const windowSeconds = Math.max(1, Math.floor(params.windowSeconds));
    const cost = Math.max(1, Math.floor(params.cost ?? 1));

    const ipPrefix = params.ip
      ? this.policy.redactIpPrefix(params.ip)
      : params.ipPrefix
        ? this.policy.redactIpPrefix(params.ipPrefix.replace(/\/\d+$/, ''))
        : null;

    const labIpExempt =
      (params.ip ? this.policy.isLabExemptIp(params.ip) : false) ||
      (!params.ip && params.ipPrefix
        ? this.policy.isLabExemptIp(params.ipPrefix.replace(/\/\d+$/, ''))
        : false);

    const accountLimit =
      params.accountLimit !== undefined && params.accountLimit > 0
        ? Math.floor(params.accountLimit)
        : null;
    const prefixLimit =
      params.prefixLimit !== undefined && params.prefixLimit > 0
        ? Math.floor(params.prefixLimit)
        : null;

    let backend: 'redis' | 'memory' = this.redis ? 'redis' : 'memory';
    let accountHits = 0;
    let accountRemaining: number | null = accountLimit;
    let prefixHits = 0;
    let prefixRemaining: number | null = labIpExempt ? null : prefixLimit;

    // 1. Always enforce per-account limit first so an abusive account does not burn shared prefix quota
    if (params.userId?.trim() && accountLimit !== null) {
      const acc = await this.incrementCounter(
        `${scope}:acc:${params.userId.trim()}`,
        windowSeconds,
        cost,
      );
      backend = acc.backend;
      accountHits = acc.count;
      accountRemaining = Math.max(0, accountLimit - acc.count);
      if (acc.count > accountLimit) {
        return {
          allowed: false,
          limitedBy: 'ACCOUNT',
          accountHits,
          accountLimit,
          accountRemaining: 0,
          prefixHits: 0,
          prefixLimit: labIpExempt ? null : prefixLimit,
          prefixRemaining: labIpExempt ? null : prefixLimit,
          retryAfterSeconds: acc.ttlSeconds,
          labIpExempt,
          ipPrefix,
          backend,
        };
      }
    }

    // 2. Enforce per-prefix limit ONLY when client is NOT on an exempt school lab IP prefix
    if (ipPrefix && prefixLimit !== null && !labIpExempt) {
      const pref = await this.incrementCounter(
        `${scope}:pfx:${ipPrefix}`,
        windowSeconds,
        cost,
      );
      backend = pref.backend;
      prefixHits = pref.count;
      prefixRemaining = Math.max(0, prefixLimit - pref.count);
      if (pref.count > prefixLimit) {
        return {
          allowed: false,
          limitedBy: 'IP_PREFIX',
          accountHits,
          accountLimit,
          accountRemaining,
          prefixHits,
          prefixLimit,
          prefixRemaining: 0,
          retryAfterSeconds: pref.ttlSeconds,
          labIpExempt,
          ipPrefix,
          backend,
        };
      }
    }

    return {
      allowed: true,
      limitedBy: 'NONE',
      accountHits,
      accountLimit,
      accountRemaining,
      prefixHits,
      prefixLimit: labIpExempt ? null : prefixLimit,
      prefixRemaining,
      retryAfterSeconds: 0,
      labIpExempt,
      ipPrefix,
      backend,
    };
  }

  /**
   * Consumes rate-limit quota and throws HTTP 429 Too Many Requests with Vietnamese copy when exceeded.
   */
  async enforce(
    params: SecurityRateLimitParams & { messageVi?: string },
  ): Promise<SecurityRateLimitResult> {
    const result = await this.consume(params);
    if (!result.allowed) {
      const message =
        params.messageVi ??
        `Bạn thao tác quá nhanh. Vui lòng thử lại sau ${result.retryAfterSeconds} giây.`;
      throw new HttpException(
        {
          message,
          details: {
            limitedBy: result.limitedBy,
            retryAfterSeconds: result.retryAfterSeconds,
          },
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return result;
  }
}
