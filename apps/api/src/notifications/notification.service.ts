import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { DbService } from '../common/db.service.ts';

export type NotificationType =
  'ESSAY_GRADED' | 'DISCUSSION_REPLY' | 'CLASS_ENROLLED' | 'CONTEST_ASSIGNED' | 'SYSTEM';

const CLEANUP_INTERVAL_MS = 60 * 60_000; // Hourly cleanup
const CLEANUP_BOOT_DELAY_MS = 5 * 60_000;
const CLEANUP_BATCH_SIZE = 500;
const CLEANUP_MAX_BATCHES_PER_RUN = 20;
const READ_RETENTION_MS = 30 * 24 * 3600_000;
const UNREAD_RETENTION_MS = 90 * 24 * 3600_000;

@Injectable()
export class NotificationService implements OnModuleInit, OnModuleDestroy {
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;
  private bootTimer: ReturnType<typeof setTimeout> | null = null;
  private cleanupRunning = false;
  private logger = new Logger(NotificationService.name);

  constructor(@Inject(DbService) private db: DbService) {}

  onModuleInit() {
    if (
      process.env.NODE_ENV === 'test' ||
      process.env.DISABLE_BACKGROUND_SCHEDULERS?.trim().toLowerCase() === 'true'
    ) {
      return;
    }
    this.bootTimer = setTimeout(() => {
      void this.cleanupOldNotifications();
    }, CLEANUP_BOOT_DELAY_MS);
    this.bootTimer.unref?.();
    this.cleanupTimer = setInterval(() => {
      void this.cleanupOldNotifications();
    }, CLEANUP_INTERVAL_MS);
    this.cleanupTimer.unref?.();
  }

  onModuleDestroy() {
    if (this.bootTimer) {
      clearTimeout(this.bootTimer);
      this.bootTimer = null;
    }
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  private async deleteInBatches(where: Prisma.NotificationWhereInput): Promise<number> {
    let deletedTotal = 0;
    for (let batch = 0; batch < CLEANUP_MAX_BATCHES_PER_RUN; batch++) {
      const stale = await this.db.notification.findMany({
        where,
        orderBy: { createdAt: 'asc' },
        take: CLEANUP_BATCH_SIZE,
        select: { id: true },
      });
      if (stale.length === 0) break;
      const res = await this.db.notification.deleteMany({
        where: { id: { in: stale.map((n) => n.id) } },
      });
      deletedTotal += res.count;
      if (stale.length < CLEANUP_BATCH_SIZE) break;
    }
    return deletedTotal;
  }

  async cleanupOldNotifications() {
    if (this.cleanupRunning) return;
    this.cleanupRunning = true;
    try {
      const now = Date.now();
      const readCutoff = new Date(now - READ_RETENTION_MS);
      const unreadCutoff = new Date(now - UNREAD_RETENTION_MS);
      const deletedRead = await this.deleteInBatches({
        readAt: { not: null },
        createdAt: { lt: readCutoff },
      });
      const deletedUnread = await this.deleteInBatches({
        readAt: null,
        createdAt: { lt: unreadCutoff },
      });
      if (deletedRead > 0 || deletedUnread > 0) {
        this.logger.log(
          `Notification cleanup removed ${deletedRead} read (>30d) and ${deletedUnread} unread (>90d) rows.`,
        );
      }
    } catch (err) {
      this.logger.warn(
        `Notification cleanup error: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      this.cleanupRunning = false;
    }
  }

  async createForUser(
    input: {
      userId: string;
      type: NotificationType;
      title: string;
      body?: string;
      href?: string;
    },
    tx?: Prisma.TransactionClient,
  ) {
    const client = tx ?? this.db;
    return client.notification.create({
      data: {
        userId: input.userId,
        type: input.type,
        title: input.title.slice(0, 200),
        body: (input.body ?? '').slice(0, 500),
        href: (input.href ?? '').slice(0, 200),
      },
    });
  }

  async createForUsers(
    userIds: string[],
    input: { type: NotificationType; title: string; body?: string; href?: string },
    tx?: Prisma.TransactionClient,
  ) {
    const unique = Array.from(new Set(userIds.filter(Boolean)));
    if (!unique.length) return { count: 0 };
    const client = tx ?? this.db;
    return client.notification.createMany({
      data: unique.map((userId) => ({
        userId,
        type: input.type,
        title: input.title.slice(0, 200),
        body: (input.body ?? '').slice(0, 500),
        href: (input.href ?? '').slice(0, 200),
      })),
    });
  }

  async listForUser(userId: string, limit = 20, unreadOnly = false) {
    const safeLimit = Math.max(1, Math.min(50, limit));
    const [items, unreadCount] = await Promise.all([
      this.db.notification.findMany({
        where: { userId, ...(unreadOnly ? { readAt: null } : {}) },
        orderBy: { createdAt: 'desc' },
        take: safeLimit,
      }),
      this.db.notification.count({ where: { userId, readAt: null } }),
    ]);
    return {
      unreadCount,
      items: items.map((n) => ({
        id: n.id,
        type: n.type,
        title: n.title,
        body: n.body,
        href: n.href,
        readAt: n.readAt?.toISOString() ?? null,
        createdAt: n.createdAt.toISOString(),
      })),
    };
  }

  async markRead(userId: string, id: string) {
    const existing = await this.db.notification.findFirst({
      where: { id, userId },
      select: { id: true, readAt: true },
    });
    if (!existing) throw new NotFoundException('Không tìm thấy thông báo.');
    if (!existing.readAt) {
      await this.db.notification.update({
        where: { id },
        data: { readAt: new Date() },
      });
    }
    return { ok: true };
  }

  async markAllRead(userId: string) {
    const res = await this.db.notification.updateMany({
      where: { userId, readAt: null },
      data: { readAt: new Date() },
    });
    return { ok: true, count: res.count };
  }
}
