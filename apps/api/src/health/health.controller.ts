import {
  Controller,
  Get,
  Inject,
  Logger,
  ServiceUnavailableException,
  type OnModuleDestroy,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { Redis } from 'ioredis';
import { DbService } from '../common/db.service.ts';

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timeout after ${ms}ms`)), ms);
    timer.unref?.();
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

@SkipThrottle()
@Controller()
export class HealthController implements OnModuleDestroy {
  private readonly logger = new Logger(HealthController.name);
  private readonly startedAt = Date.now();
  private redis: Redis | null = process.env.REDIS_URL
    ? new Redis(process.env.REDIS_URL, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        connectTimeout: 2000,
        enableOfflineQueue: false,
        retryStrategy: (times) => Math.min(times * 500, 10_000),
      })
    : null;
  constructor(@Inject(DbService) private db: DbService) {
    this.redis?.on('error', () => undefined);
  }
  async onModuleDestroy() {
    if (this.redis) {
      await this.redis.quit().catch(() => {
        this.redis?.disconnect();
      });
    }
  }
  @Get('health') health() {
    return {
      status: 'ok',
      version: '0.1.0',
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
    };
  }
  @Get('system/time') time() {
    return { serverTime: new Date().toISOString() };
  }
  @Get('ready') async ready() {
    try {
      await withTimeout(this.db.$queryRaw`SELECT 1`, 2500, 'database');
    } catch (err) {
      this.logger.warn(
        `Readiness database check failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new ServiceUnavailableException('Hệ thống cơ sở dữ liệu chưa sẵn sàng.');
    }
    if (this.redis) {
      try {
        if (this.redis.status === 'wait') {
          await withTimeout(this.redis.connect(), 2000, 'redis-connect');
        }
        await withTimeout(this.redis.ping(), 2000, 'redis-ping');
      } catch (err) {
        this.logger.warn(
          `Readiness Redis check failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        throw new ServiceUnavailableException('Hệ thống bộ nhớ đệm chưa sẵn sàng.');
      }
    }
    return { status: 'ready', database: 'ok', redis: this.redis ? 'ok' : 'not-configured' };
  }
}
