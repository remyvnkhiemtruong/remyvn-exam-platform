import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ArgumentsHost } from '@nestjs/common';
import type { Redis } from 'ioredis';
import type { DbService } from '../../apps/api/src/common/db.service';
import { ApiErrorFilter } from '../../apps/api/src/common/errors';
import { RedisThrottlerStorage } from '../../apps/api/src/common/redis-throttler.storage';
import { HealthController } from '../../apps/api/src/health/health.controller';

const requireApi = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { BadRequestException, HttpException, ServiceUnavailableException } = requireApi(
  '@nestjs/common',
) as typeof import('@nestjs/common');

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('RedisThrottlerStorage in-memory fallback and Redis failover', () => {
  it('tracks hits and blocks when limit exceeded without Redis configured', async () => {
    const storage = new RedisThrottlerStorage('');
    const r1 = await storage.increment('client-1', 60_000, 2, 10_000, 'default');
    const r2 = await storage.increment('client-1', 60_000, 2, 10_000, 'default');
    const r3 = await storage.increment('client-1', 60_000, 2, 10_000, 'default');
    expect(r1.totalHits).toBe(1);
    expect(r1.isBlocked).toBe(false);
    expect(r2.totalHits).toBe(2);
    expect(r2.isBlocked).toBe(false);
    expect(r3.totalHits).toBe(3);
    expect(r3.isBlocked).toBe(true);
    expect(r3.timeToBlockExpire).toBeGreaterThan(0);
    await storage.onModuleDestroy();
  });

  it('persists an active block across hit-window TTL rollover when blockDuration > ttl', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-17T00:00:00.000Z'));
    const storage = new RedisThrottlerStorage('', null);

    await storage.increment('client-rollover', 1_000, 2, 10_000, 'auth');
    await storage.increment('client-rollover', 1_000, 2, 10_000, 'auth');
    const blocked = await storage.increment('client-rollover', 1_000, 2, 10_000, 'auth');
    expect(blocked.isBlocked).toBe(true);
    expect(blocked.timeToBlockExpire).toBe(10);

    // Advance past hit TTL (1s) while blockDuration (10s) is still active
    vi.advanceTimersByTime(2_500);
    const afterTtl = await storage.increment('client-rollover', 1_000, 2, 10_000, 'auth');
    expect(afterTtl.totalHits).toBe(1);
    expect(afterTtl.isBlocked).toBe(true);
    expect(afterTtl.timeToBlockExpire).toBe(8);

    // Advance past blockDuration expiration
    vi.advanceTimersByTime(8_000);
    const unblocked = await storage.increment('client-rollover', 1_000, 2, 10_000, 'auth');
    expect(unblocked.isBlocked).toBe(false);
    expect(unblocked.timeToBlockExpire).toBe(0);
    await storage.onModuleDestroy();
  });

  it('enforces FIFO cap eviction at 10,000 keys under high-cardinality traffic', async () => {
    const storage = new RedisThrottlerStorage('', null);

    // Seed oldest key with 2 hits so we can detect eviction when hits resets to 1
    await storage.increment('flood-0', 60_000, 10, 10_000, 'default');
    const secondHitOldest = await storage.increment('flood-0', 60_000, 10, 10_000, 'default');
    expect(secondHitOldest.totalHits).toBe(2);

    for (let i = 1; i < 10_000; i++) {
      await storage.increment(`flood-${i}`, 60_000, 10, 10_000, 'default');
    }

    // 10,001st distinct key triggers hard FIFO eviction of oldest key ('flood-0')
    await storage.increment('flood-10000', 60_000, 10, 10_000, 'default');

    // Recent key is still retained
    const recent = await storage.increment('flood-9999', 60_000, 10, 10_000, 'default');
    expect(recent.totalHits).toBe(2);

    // Oldest key was evicted, so its counter starts fresh at 1
    const evicted = await storage.increment('flood-0', 60_000, 10, 10_000, 'default');
    expect(evicted.totalHits).toBe(1);
    await storage.onModuleDestroy();
  });

  it('uses Redis Lua eval when healthy and fails over to in-memory storage on Redis errors', async () => {
    const mockRedis = {
      status: 'wait',
      connect: vi.fn().mockImplementation(async () => {
        mockRedis.status = 'ready';
      }),
      eval: vi.fn().mockResolvedValueOnce([3, 45_000, 12_000]),
      quit: vi.fn().mockRejectedValueOnce(new Error('already closed')),
      disconnect: vi.fn(),
    };
    const storage = new RedisThrottlerStorage(undefined, mockRedis as unknown as Redis);

    const ok = await storage.increment('user-42', 60_000, 2, 12_000, 'default');
    expect(mockRedis.connect).toHaveBeenCalledTimes(1);
    expect(mockRedis.eval).toHaveBeenCalledWith(
      expect.stringContaining("redis.call('INCR', KEYS[1])"),
      2,
      'throttle:default:user-42',
      'throttle:default:user-42:blocked',
      '60000',
      '2',
      '12000',
    );
    expect(ok).toEqual({
      totalHits: 3,
      timeToExpire: 45,
      isBlocked: true,
      timeToBlockExpire: 12,
    });

    // Runtime Redis failure falls back transparently to memory
    mockRedis.eval.mockRejectedValue(new Error('ECONNREFUSED'));
    const fb1 = await storage.increment('user-42', 60_000, 1, 5_000, 'default');
    const fb2 = await storage.increment('user-42', 60_000, 1, 5_000, 'default');
    expect(fb1.totalHits).toBe(1);
    expect(fb1.isBlocked).toBe(false);
    expect(fb2.totalHits).toBe(2);
    expect(fb2.isBlocked).toBe(true);

    await storage.onModuleDestroy();
    expect(mockRedis.quit).toHaveBeenCalledTimes(1);
    expect(mockRedis.disconnect).toHaveBeenCalledTimes(1);
  });
});

describe('HealthController (/health, /system/time, /ready)', () => {
  function createController(
    queryRawImpl: () => Promise<unknown>,
    mockRedis?: {
      status: string;
      connect?: () => Promise<void>;
      ping: () => Promise<string>;
      quit?: () => Promise<string>;
      disconnect?: () => void;
    } | null,
  ) {
    const prevRedisUrl = process.env.REDIS_URL;
    delete process.env.REDIS_URL;
    const db = {
      $queryRaw: vi.fn(queryRawImpl),
    };
    let controller: HealthController;
    try {
      controller = new HealthController(db as unknown as DbService);
    } finally {
      if (prevRedisUrl !== undefined) process.env.REDIS_URL = prevRedisUrl;
    }
    if (mockRedis !== undefined) {
      (controller as unknown as { redis: unknown }).redis = mockRedis;
    }
    return { controller, db };
  }

  it('serves /health and /system/time metadata', async () => {
    const { controller } = createController(async () => [{ '?column?': 1 }]);
    const health = controller.health();
    expect(health.status).toBe('ok');
    expect(health.version).toBe('0.1.0');
    expect(health.uptimeSeconds).toBeGreaterThanOrEqual(0);

    const time = controller.time();
    expect(Number.isNaN(Date.parse(time.serverTime))).toBe(false);
    await controller.onModuleDestroy();
  });

  it('coalesces concurrent /ready probes and caches healthy status for 3 seconds', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-17T01:00:00.000Z'));

    let resolveQuery!: () => void;
    let callCount = 0;
    const { controller, db } = createController(() => {
      callCount++;
      if (callCount === 1) {
        return new Promise((resolve) => {
          resolveQuery = () => resolve([{ '?column?': 1 }]);
        });
      }
      return Promise.resolve([{ '?column?': 1 }]);
    });

    // Three concurrent calls share a single in-flight probe
    const p1 = controller.ready();
    const p2 = controller.ready();
    const p3 = controller.ready();
    expect(db.$queryRaw).toHaveBeenCalledTimes(1);
    resolveQuery();
    const results = await Promise.all([p1, p2, p3]);
    expect(results.every((r) => r.status === 'ready')).toBe(true);
    expect(db.$queryRaw).toHaveBeenCalledTimes(1);

    // Subsequent call within 3s TTL uses cached readiness result
    vi.advanceTimersByTime(2_000);
    const cached = await controller.ready();
    expect(cached.status).toBe('ready');
    expect(db.$queryRaw).toHaveBeenCalledTimes(1);

    // After 3s TTL expires, probe runs again
    vi.advanceTimersByTime(1_500);
    const refreshed = await controller.ready();
    expect(refreshed.status).toBe('ready');
    expect(db.$queryRaw).toHaveBeenCalledTimes(2);
    await controller.onModuleDestroy();
  });

  it('returns 503 ServiceUnavailableException when DB is down and caches the failure for 3s', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-17T02:00:00.000Z'));
    const { controller, db } = createController(async () => {
      throw new Error('postgresql://exam:secretPass@127.0.0.1:5432/exam connection refused');
    });

    await expect(controller.ready()).rejects.toThrow(ServiceUnavailableException);
    await expect(controller.ready()).rejects.toThrow(/cơ sở dữ liệu chưa sẵn sàng/);
    // Second call served from 3s negative cache
    expect(db.$queryRaw).toHaveBeenCalledTimes(1);
    await controller.onModuleDestroy();
  });

  it('returns 503 ServiceUnavailableException when Redis is down and succeeds when Redis responds to ping', async () => {
    const failingRedis = {
      status: 'wait',
      connect: vi.fn().mockRejectedValue(new Error('redis://default:pwd@127.0.0.1:6379 timeout')),
      ping: vi.fn().mockResolvedValue('PONG'),
      quit: vi.fn().mockResolvedValue('OK'),
      disconnect: vi.fn(),
    };
    const { controller: downCtrl } = createController(
      async () => [{ '?column?': 1 }],
      failingRedis,
    );
    await expect(downCtrl.ready()).rejects.toThrow(ServiceUnavailableException);
    await expect(downCtrl.ready()).rejects.toThrow(/bộ nhớ đệm chưa sẵn sàng/);
    await downCtrl.onModuleDestroy();

    const healthyRedis = {
      status: 'ready',
      ping: vi.fn().mockResolvedValue('PONG'),
      quit: vi.fn().mockResolvedValue('OK'),
      disconnect: vi.fn(),
    };
    const { controller: okCtrl } = createController(async () => [{ '?column?': 1 }], healthyRedis);
    const readyRes = await okCtrl.ready();
    expect(readyRes.status).toBe('ready');
    expect(healthyRedis.ping).toHaveBeenCalledTimes(1);
    await okCtrl.onModuleDestroy();
  });
});

describe('ApiErrorFilter normalization, Prisma mapping, and redacted 5xx logs', () => {
  const filter = new ApiErrorFilter();

  function runFilter(error: unknown, originalUrl = '/api/v1/test') {
    let statusCode = 0;
    let payload: unknown = null;
    const host = {
      switchToHttp: () => ({
        getRequest: () => ({ method: 'POST', originalUrl, requestId: 'req-1' }),
        getResponse: () => ({
          headersSent: false,
          status: (code: number) => {
            statusCode = code;
            return {
              json: (body: unknown) => {
                payload = body;
              },
            };
          },
        }),
      }),
    } as unknown as ArgumentsHost;
    filter.catch(error, host);
    return { statusCode, payload: payload as { error: { status: number; message: string } } };
  }

  it('maps P2023 to 400, P2034 to 409, and P2024 to 503', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(runFilter({ code: 'P2023' }).statusCode).toBe(400);
    expect(runFilter({ code: 'P2034' }).statusCode).toBe(409);
    expect(runFilter({ code: 'P2024' }).statusCode).toBe(503);
    expect(errSpy).toHaveBeenCalledTimes(1);
  });

  it('normalizes 429 throttler exceptions to Vietnamese while preserving custom messages', () => {
    const rawStr = runFilter(new HttpException('ThrottlerException: Too Many Requests', 429));
    expect(rawStr.statusCode).toBe(429);
    expect(rawStr.payload.error.message).toBe(
      'Bạn thao tác quá nhanh. Vui lòng chờ giây lát rồi thử lại.',
    );

    const rawObj = runFilter(
      new HttpException({ statusCode: 429, message: 'Too Many Requests' }, 429),
    );
    expect(rawObj.statusCode).toBe(429);
    expect(rawObj.payload.error.message).toBe(
      'Bạn thao tác quá nhanh. Vui lòng chờ giây lát rồi thử lại.',
    );

    const custom = runFilter(new HttpException('Tài khoản tạm khóa trong 15 phút.', 429));
    expect(custom.statusCode).toBe(429);
    expect(custom.payload.error.message).toBe('Tài khoản tạm khóa trong 15 phút.');
  });

  it('joins array detail.message values cleanly', () => {
    const res = runFilter(new BadRequestException(['Thiếu họ tên', '  ', 'Tên lớp không hợp lệ']));
    expect(res.statusCode).toBe(400);
    expect(res.payload.error.message).toBe('Thiếu họ tên; Tên lớp không hợp lệ');
  });

  it('emits structured redacted JSON logs for 5xx errors without leaking secrets to clients', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = runFilter(
      new Error(
        'Query failed on postgresql://exam:UltraSecret99@10.0.0.1:5432/exam with Bearer eyJhbGciOiJIUzI1NiJ9.payloadSig for student@school.edu.vn',
      ),
      '/api/v1/attempts?token=shouldStripQuery',
    );
    expect(res.statusCode).toBe(500);
    expect(res.payload.error.message).toBe('Có lỗi máy chủ. Vui lòng thử lại.');
    expect(errSpy).toHaveBeenCalledTimes(1);

    const logged = JSON.parse(String(errSpy.mock.calls[0]?.[0])) as {
      level: string;
      component: string;
      status: number;
      requestId: string;
      method: string;
      path: string;
      name: string;
      message: string;
    };
    expect(logged.level).toBe('error');
    expect(logged.component).toBe('ApiErrorFilter');
    expect(logged.status).toBe(500);
    expect(logged.requestId).toBe('req-1');
    expect(logged.method).toBe('POST');
    expect(logged.path).toBe('/api/v1/attempts');
    expect(logged.message).not.toContain('UltraSecret99');
    expect(logged.message).not.toContain('eyJhbGciOiJIUzI1NiJ9.payloadSig');
    expect(logged.message).not.toContain('student@school.edu.vn');
    expect(logged.message).toContain('postgresql://exam:***@10.0.0.1:5432/exam');
    expect(logged.message).toContain('Bearer ***');
    expect(logged.message).toContain('***@***');
  });
});
