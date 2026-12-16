import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../common/db.service.ts';

export type NotificationType =
  | 'ESSAY_GRADED'
  | 'DISCUSSION_REPLY'
  | 'CLASS_ENROLLED'
  | 'CONTEST_ASSIGNED'
  | 'SYSTEM';

@Injectable()
export class NotificationService {
  constructor(@Inject(DbService) private db: DbService) {}

  async createForUser(input: {
    userId: string;
    type: NotificationType;
    title: string;
    body?: string;
    href?: string;
  }) {
    return this.db.notification.create({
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
  ) {
    const unique = Array.from(new Set(userIds.filter(Boolean)));
    if (!unique.length) return { count: 0 };
    return this.db.notification.createMany({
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
