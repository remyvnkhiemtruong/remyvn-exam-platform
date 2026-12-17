import {
  Controller,
  Get,
  Inject,
  Logger,
  ServiceUnavailableException,
  type OnModuleDestroy,
} from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { Redis } from 'ioredis';
import { DbService } from '../common/db.service.ts';
import { redactLogText } from '../common/redact.ts';

const READY_CACHE_TTL_MS = 3_000;

type ReadyProbeResult = {
  ok: boolean;
  errorMessage?: string;
};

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

@Controller()
export class HealthController implements OnModuleDestroy {
  private readonly logger = new Logger(HealthController.name);
  private readonly startedAt = Date.now();
  private readyCache: (ReadyProbeResult & { expiresAt: number }) | null = null;
  private readyInFlight: Promise<ReadyProbeResult> | null = null;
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
  @SkipThrottle()
  @Get('health')
  health() {
    return {
      status: 'ok',
      version: '0.1.0',
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
    };
  }
  @SkipThrottle()
  @Get('system/time')
  time() {
    return { serverTime: new Date().toISOString() };
  }

  private async runReadinessProbe(): Promise<ReadyProbeResult> {
    try {
      await withTimeout(this.db.$queryRaw`SELECT 1`, 2500, 'database');
    } catch (err) {
      this.logger.warn(
        redactLogText(
          `Readiness database check failed: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
      const result: ReadyProbeResult = {
        ok: false,
        errorMessage: 'Hệ thống cơ sở dữ liệu chưa sẵn sàng.',
      };
      this.readyCache = { ...result, expiresAt: Date.now() + READY_CACHE_TTL_MS };
      return result;
    }
    if (this.redis) {
      try {
        if (this.redis.status === 'wait') {
          await withTimeout(this.redis.connect(), 2000, 'redis-connect');
        }
        await withTimeout(this.redis.ping(), 2000, 'redis-ping');
      } catch (err) {
        this.logger.warn(
          redactLogText(
            `Readiness Redis check failed: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
        const result: ReadyProbeResult = {
          ok: false,
          errorMessage: 'Hệ thống bộ nhớ đệm chưa sẵn sàng.',
        };
        this.readyCache = { ...result, expiresAt: Date.now() + READY_CACHE_TTL_MS };
        return result;
      }
    }
    const result: ReadyProbeResult = { ok: true };
    this.readyCache = { ...result, expiresAt: Date.now() + READY_CACHE_TTL_MS };
    return result;
  }

  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('ready')
  async ready() {
    const now = Date.now();
    if (this.readyCache && now < this.readyCache.expiresAt) {
      if (!this.readyCache.ok) {
        throw new ServiceUnavailableException(
          this.readyCache.errorMessage ?? 'Hệ thống chưa sẵn sàng.',
        );
      }
      return { status: 'ready', serverTime: new Date().toISOString() };
    }

    if (!this.readyInFlight) {
      this.readyInFlight = this.runReadinessProbe().finally(() => {
        this.readyInFlight = null;
      });
    }
    const result = await this.readyInFlight;
    if (!result.ok) {
      throw new ServiceUnavailableException(result.errorMessage ?? 'Hệ thống chưa sẵn sàng.');
    }
    return { status: 'ready', serverTime: new Date().toISOString() };
  }
}
