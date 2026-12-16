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

/**
 * Distributed Redis-backed ThrottlerStorage with automatic in-memory fallback
 * when REDIS_URL is unset or Redis is temporarily unreachable.
 */
@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage, OnModuleDestroy {
  private readonly logger = new Logger(RedisThrottlerStorage.name);
  private readonly redis: Redis | null;
  private readonly fallback = new Map<string, MemoryBucket>();

  constructor(redisUrl = process.env.REDIS_URL) {
    if (redisUrl && process.env.NODE_ENV !== 'test') {
      this.redis = new Redis(redisUrl, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        connectTimeout: 2000,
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
    if (this.fallback.size > 10_000) {
      for (const [k, b] of this.fallback.entries()) {
        if (b.expiresAt <= now && b.blockedUntil <= now) this.fallback.delete(k);
      }
    }
    const existing = this.fallback.get(key);
    let bucket: MemoryBucket;
    if (!existing || existing.expiresAt <= now) {
      bucket = { hits: 1, expiresAt: now + ttl, blockedUntil: 0 };
    } else {
      bucket = { ...existing, hits: existing.hits + 1 };
    }
    if (bucket.hits > limit && blockDuration > 0 && bucket.blockedUntil <= now) {
      bucket.blockedUntil = now + blockDuration;
    }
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
      const totalHits = await this.redis.incr(scopedKey);
      let pttl = await this.redis.pttl(scopedKey);
      if (totalHits === 1 || pttl < 0) {
        await this.redis.pexpire(scopedKey, ttl);
        pttl = ttl;
      }
      const blockKey = `${scopedKey}:blocked`;
      let blockPttl = await this.redis.pttl(blockKey);
      if (totalHits > limit && blockDuration > 0 && blockPttl < 0) {
        await this.redis.set(blockKey, '1', 'PX', blockDuration);
        blockPttl = blockDuration;
      }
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
