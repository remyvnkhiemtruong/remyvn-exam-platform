import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DbService } from '../common/db.service.ts';

export interface CreateContestInput {
  code: string;
  title: string;
  description?: string;
  examId?: string | null;
  startsAt: string;
  endsAt: string;
  timeLimitMinutes?: number | null;
  isPrivate?: boolean;
  accessCode?: string | null;
  scoreboardVisibility?: 'VISIBLE' | 'FROZEN' | 'HIDDEN';
  freezeBeforeEndMinutes?: number;
  allowVirtualAfterEnd?: boolean;
  published?: boolean;
}

function contestStatus(startsAt: Date, endsAt: Date, now: number): 'UPCOMING' | 'RUNNING' | 'ENDED' {
  if (now < startsAt.getTime()) return 'UPCOMING';
  if (now <= endsAt.getTime()) return 'RUNNING';
  return 'ENDED';
}

@Injectable()
export class ContestService {
  constructor(@Inject(DbService) private db: DbService) {}

  async listForAdmin() {
    const rows = await this.db.contest.findMany({ orderBy: { startsAt: 'desc' } });
    const now = Date.now();
    return {
      items: rows.map((c) => {
        const status = contestStatus(c.startsAt, c.endsAt, now);
        const freezeAt = new Date(c.endsAt.getTime() - c.freezeBeforeEndMinutes * 60000);
        const scoreboardFrozen =
          status === 'RUNNING' &&
          (c.scoreboardVisibility === 'HIDDEN' ||
            (c.scoreboardVisibility === 'FROZEN' && now >= freezeAt.getTime()));
        return {
          ...c,
          startsAt: c.startsAt.toISOString(),
          endsAt: c.endsAt.toISOString(),
          status,
          scoreboardFrozen,
          virtualAvailable: status === 'ENDED' && c.allowVirtualAfterEnd,
        };
      }),
    };
  }

  async listPublic() {
    const rows = await this.db.contest.findMany({
      where: { published: true },
      orderBy: { startsAt: 'desc' },
    });
    const now = Date.now();
    return {
      serverTime: new Date(now).toISOString(),
      items: rows.map((c) => {
        const status = contestStatus(c.startsAt, c.endsAt, now);
        return {
          id: c.id,
          code: c.code,
          title: c.title,
          description: c.description,
          examId: c.examId,
          startsAt: c.startsAt.toISOString(),
          endsAt: c.endsAt.toISOString(),
          timeLimitMinutes: c.timeLimitMinutes,
          isPrivate: c.isPrivate,
          requiresAccessCode: Boolean(c.accessCode?.trim()),
          scoreboardVisibility: c.scoreboardVisibility,
          freezeBeforeEndMinutes: c.freezeBeforeEndMinutes,
          allowVirtualAfterEnd: c.allowVirtualAfterEnd,
          status,
          virtualAvailable: status === 'ENDED' && c.allowVirtualAfterEnd,
        };
      }),
    };
  }

  async create(actorId: string, input: CreateContestInput) {
    const code = input.code.trim().toUpperCase();
    const existing = await this.db.contest.findUnique({ where: { code } });
    if (existing) throw new ConflictException(`Mã kỳ thi "${code}" đã tồn tại.`);
    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);
    if (endsAt.getTime() <= startsAt.getTime()) {
      throw new BadRequestException('Thời điểm kết thúc kỳ thi phải sau thời điểm bắt đầu.');
    }
    const created = await this.db.$transaction(async (tx) => {
      const row = await tx.contest.create({
        data: {
          code,
          title: input.title.trim(),
          description: input.description?.trim() ?? '',
          examId: input.examId?.trim() || null,
          startsAt,
          endsAt,
          timeLimitMinutes: input.timeLimitMinutes ?? null,
          isPrivate: input.isPrivate ?? true,
          accessCode: input.accessCode?.trim() ? input.accessCode.trim().toUpperCase() : null,
          scoreboardVisibility: input.scoreboardVisibility ?? 'FROZEN',
          freezeBeforeEndMinutes: input.freezeBeforeEndMinutes ?? 30,
          allowVirtualAfterEnd: input.allowVirtualAfterEnd ?? true,
          published: input.published ?? true,
        },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_CONTEST_CREATED',
          resourceId: row.id,
          metadata: { code: row.code, title: row.title },
        },
      });
      return row;
    });
    return created;
  }

  async update(actorId: string, id: string, input: Partial<CreateContestInput>) {
    const existing = await this.db.contest.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Không tìm thấy kỳ thi.');
    const startsAt = input.startsAt ? new Date(input.startsAt) : existing.startsAt;
    const endsAt = input.endsAt ? new Date(input.endsAt) : existing.endsAt;
    if (endsAt.getTime() <= startsAt.getTime()) {
      throw new BadRequestException('Thời điểm kết thúc kỳ thi phải sau thời điểm bắt đầu.');
    }
    const updated = await this.db.$transaction(async (tx) => {
      const row = await tx.contest.update({
        where: { id },
        data: {
          ...(input.title !== undefined ? { title: input.title.trim() } : {}),
          ...(input.description !== undefined ? { description: input.description.trim() } : {}),
          ...(input.examId !== undefined ? { examId: input.examId?.trim() || null } : {}),
          ...(input.startsAt !== undefined ? { startsAt } : {}),
          ...(input.endsAt !== undefined ? { endsAt } : {}),
          ...(input.timeLimitMinutes !== undefined ? { timeLimitMinutes: input.timeLimitMinutes } : {}),
          ...(input.isPrivate !== undefined ? { isPrivate: input.isPrivate } : {}),
          ...(input.accessCode !== undefined
            ? { accessCode: input.accessCode?.trim() ? input.accessCode.trim().toUpperCase() : null }
            : {}),
          ...(input.scoreboardVisibility !== undefined
            ? { scoreboardVisibility: input.scoreboardVisibility }
            : {}),
          ...(input.freezeBeforeEndMinutes !== undefined
            ? { freezeBeforeEndMinutes: input.freezeBeforeEndMinutes }
            : {}),
          ...(input.allowVirtualAfterEnd !== undefined
            ? { allowVirtualAfterEnd: input.allowVirtualAfterEnd }
            : {}),
          ...(input.published !== undefined ? { published: input.published } : {}),
        },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_CONTEST_UPDATED',
          resourceId: id,
          metadata: { code: row.code, endsAt: row.endsAt.toISOString() },
        },
      });
      return row;
    });
    return updated;
  }

  async remove(actorId: string, id: string) {
    const existing = await this.db.contest.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Không tìm thấy kỳ thi.');
    await this.db.$transaction(async (tx) => {
      await tx.contest.delete({ where: { id } });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_CONTEST_DELETED',
          resourceId: id,
          metadata: { code: existing.code, title: existing.title },
        },
      });
    });
    return { deleted: true };
  }
}
