import { describe, expect, it } from 'vitest';
import type { ArgumentsHost } from '@nestjs/common';
import { ApiErrorFilter } from '../../apps/api/src/common/errors';
import { RedisThrottlerStorage } from '../../apps/api/src/common/redis-throttler.storage';

describe('RedisThrottlerStorage in-memory fallback', () => {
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
});

describe('ApiErrorFilter Prisma error mapping', () => {
  const filter = new ApiErrorFilter();

  function runFilter(error: unknown) {
    let statusCode = 0;
    let payload: unknown = null;
    const host = {
      switchToHttp: () => ({
        getRequest: () => ({ method: 'POST', originalUrl: '/api/v1/test', requestId: 'req-1' }),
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
    expect(runFilter({ code: 'P2023' }).statusCode).toBe(400);
    expect(runFilter({ code: 'P2034' }).statusCode).toBe(409);
    expect(runFilter({ code: 'P2024' }).statusCode).toBe(503);
  });
});
