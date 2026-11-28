import {
  Controller,
  Get,
  Inject,
  ServiceUnavailableException,
  type OnModuleDestroy,
} from '@nestjs/common';
import Redis from 'ioredis';
import { DbService } from '../common/db.service.ts';
@Controller()
export class HealthController implements OnModuleDestroy {
  private redis: Redis | null = process.env.REDIS_URL
    ? new Redis(process.env.REDIS_URL, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        connectTimeout: 2000,
        retryStrategy: () => null,
      })
    : null;
  constructor(@Inject(DbService) private db: DbService) {
    this.redis?.on('error', () => undefined);
  }
  onModuleDestroy() {
    this.redis?.disconnect();
  }
  @Get('health') health() {
    return { status: 'ok', version: '0.1.0' };
  }
  @Get('system/time') time() {
    return { serverTime: new Date().toISOString() };
  }
  @Get('ready') async ready() {
    try {
      await this.db.$queryRaw`SELECT 1`;
      if (this.redis) await this.redis.ping();
      return { status: 'ready', database: 'ok', redis: this.redis ? 'ok' : 'not-configured' };
    } catch {
      throw new ServiceUnavailableException('Hệ thống chưa sẵn sàng.');
    }
  }
}
