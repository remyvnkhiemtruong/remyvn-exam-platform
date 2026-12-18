import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import { Redis } from 'ioredis';

type ThrottlerRecord = {
  totalHits: number;
  timeToExpire: number;
  isBlocked: boolean;
  timeToBlockExpire: number;
};

type MemoryBucket = {
  hits: number;
  expiresAt: number;
  blockedUntil: number;
};

const MAX_FALLBACK_KEYS = 10_000;

/**
 * Atomic Lua script: increments hit counter, ensures TTL is set, and sets block key
 * when totalHits > limit and blockDuration > 0. Returns { totalHits, pttl, blockPttl }.
 */
const THROTTLE_LUA = `
local hits = redis.call('INCR', KEYS[1])
local pttl = redis.call('PTTL', KEYS[1])
if hits == 1 or pttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  pttl = tonumber(ARGV[1])
end
local blockPttl = redis.call('PTTL', KEYS[2])
if hits > tonumber(ARGV[2]) and tonumber(ARGV[3]) > 0 and blockPttl < 0 then
  redis.call('SET', KEYS[2], '1', 'PX', ARGV[3])
  blockPttl = tonumber(ARGV[3])
end
return { hits, pttl, blockPttl }
`;

/**
 * Distributed Redis-backed ThrottlerStorage with automatic bounded in-memory fallback
 * when REDIS_URL is unset or Redis is temporarily unreachable.
 */
@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage, OnModuleDestroy {
  private readonly logger = new Logger(RedisThrottlerStorage.name);
  private readonly redis: Redis | null;
  private readonly fallback = new Map<string, MemoryBucket>();

  constructor(redisUrl = process.env.REDIS_URL, injectedRedis?: Redis | null) {
    if (injectedRedis !== undefined) {
      this.redis = injectedRedis;
    } else if (redisUrl && process.env.NODE_ENV !== 'test') {
      this.redis = new Redis(redisUrl, {
        lazyConnect: true,
        maxRetriesPerRequest: 0,
        connectTimeout: 1500,
        commandTimeout: 1500,
        enableOfflineQueue: false,
        retryStrategy: (times) => Math.min(times * 500, 10_000),
      });
      this.redis.on('error', () => {
        // Handled gracefully via in-memory fallback on increment
      });
    } else {
      this.redis = null;
    }
  }

  async onModuleDestroy() {
    if (this.redis) {
      await this.redis.quit().catch(() => {
        this.redis?.disconnect();
      });
    }
  }

  private incrementMemory(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
  ): ThrottlerRecord {
    const now = Date.now();
    if (this.fallback.size >= MAX_FALLBACK_KEYS) {
      for (const [k, b] of this.fallback.entries()) {
        if (b.expiresAt <= now && b.blockedUntil <= now) this.fallback.delete(k);
      }
      // Hard FIFO cap eviction if still >= MAX_FALLBACK_KEYS under high-cardinality flood
      while (this.fallback.size >= MAX_FALLBACK_KEYS) {
        const oldestKey = this.fallback.keys().next().value;
        if (oldestKey === undefined) break;
        this.fallback.delete(oldestKey);
      }
    }
    const existing = this.fallback.get(key);
    // Preserve active block even if the shorter hit TTL window rolled over
    const activeBlockUntil = existing && existing.blockedUntil > now ? existing.blockedUntil : 0;
    let bucket: MemoryBucket;
    if (!existing || existing.expiresAt <= now) {
      bucket = { hits: 1, expiresAt: now + ttl, blockedUntil: activeBlockUntil };
    } else {
      bucket = { ...existing, hits: existing.hits + 1, blockedUntil: activeBlockUntil };
    }
    if (bucket.hits > limit && blockDuration > 0 && bucket.blockedUntil <= now) {
      bucket.blockedUntil = now + blockDuration;
    }
    // Refresh insertion order for FIFO eviction fairness
    this.fallback.delete(key);
    this.fallback.set(key, bucket);
    const isBlocked = bucket.blockedUntil > now;
    return {
      totalHits: bucket.hits,
      timeToExpire: Math.max(0, Math.ceil((bucket.expiresAt - now) / 1000)),
      isBlocked,
      timeToBlockExpire: isBlocked ? Math.max(0, Math.ceil((bucket.blockedUntil - now) / 1000)) : 0,
    };
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerRecord> {
    const scopedKey = `throttle:${throttlerName}:${key}`;
    if (!this.redis) {
      return this.incrementMemory(scopedKey, ttl, limit, blockDuration);
    }
    try {
      if (this.redis.status === 'wait') {
        await this.redis.connect();
      }
      const blockKey = `${scopedKey}:blocked`;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const result = (await Promise.race([
        this.redis.eval(
          THROTTLE_LUA,
          2,
          scopedKey,
          blockKey,
          String(ttl),
          String(limit),
          String(blockDuration),
        ),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Redis throttler command timeout')), 1500);
          timer.unref?.();
        }),
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      })) as [number, number, number];
      const totalHits = Number(result?.[0] ?? 1);
      const pttl = Number(result?.[1] ?? ttl);
      const blockPttl = Number(result?.[2] ?? -1);
      const isBlocked = blockPttl > 0;
      return {
        totalHits,
        timeToExpire: Math.max(0, Math.ceil(pttl / 1000)),
        isBlocked,
        timeToBlockExpire: isBlocked ? Math.max(0, Math.ceil(blockPttl / 1000)) : 0,
      };
    } catch (err) {
      this.logger.debug(
        `Redis throttler fallback to memory: ${err instanceof Error ? err.message : String(err)}`,
      );
      return this.incrementMemory(scopedKey, ttl, limit, blockDuration);
    }
  }
}
