import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../common/db.service.ts';

const EARLY_JOIN_MS = 10 * 60 * 1000; // Allow joining Google Meet 10 minutes before start

export interface CreateOnlineClassInput {
  title: string;
  subjectName: string;
  teacherName: string;
  description?: string;
  startsAt: string;
  endsAt: string;
  meetUrl: string;
  youtubeUrl?: string | null;
  accessMode: 'OPEN_TO_ALLOWED' | 'RESTRICTED';
  allowedGrades?: number[];
  allowedClasses?: string[];
  published?: boolean;
}

@Injectable()
export class OnlineClassService {
  constructor(@Inject(DbService) private db: DbService) {}

  async listForStudent(userId: string) {
    const actor = await this.db.user.findUnique({
      where: { id: userId },
      select: { id: true, active: true, roles: true, examAccess: true, grade: true, className: true },
    });
    if (!actor || !actor.active) {
      return { permitted: false, reason: 'Tài khoản không hợp lệ hoặc đã bị khóa.', items: [] };
    }
    const isStaff = actor.roles.includes('ADMIN') || actor.roles.includes('TEACHER');
    if (!isStaff && !actor.examAccess) {
      return {
        permitted: false,
        reason:
          'Tài khoản của bạn chưa được cấp quyền tham gia lớp học online. Vui lòng liên hệ giáo viên hoặc quản trị viên.',
        items: [],
      };
    }

    const rows = await this.db.onlineClass.findMany({
      where: { published: true },
      orderBy: { startsAt: 'asc' },
    });

    const now = Date.now();
    const visible = rows.filter((c) => {
      if (isStaff) return true;
      if (c.accessMode !== 'RESTRICTED') return true;
      const gradeOk = actor.grade !== null && c.allowedGrades.includes(actor.grade);
      const classOk =
        Boolean(actor.className) &&
        c.allowedClasses.some((cls) => cls.toUpperCase() === actor.className!.toUpperCase());
      return gradeOk || classOk;
    });

    return {
      permitted: true,
      serverTime: new Date(now).toISOString(),
      items: visible.map((c) => {
        const startMs = c.startsAt.getTime();
        const endMs = c.endsAt.getTime();
        const status: 'UPCOMING' | 'LIVE' | 'ENDED' =
          now > endMs ? 'ENDED' : now >= startMs - EARLY_JOIN_MS ? 'LIVE' : 'UPCOMING';
        return {
          id: c.id,
          title: c.title,
          subjectName: c.subjectName,
          teacherName: c.teacherName,
          description: c.description,
          startsAt: c.startsAt.toISOString(),
          endsAt: c.endsAt.toISOString(),
          status,
          // Strictly time-gated on server: Google Meet only when LIVE, YouTube only when ENDED
          meetUrl: status === 'LIVE' ? c.meetUrl : null,
          youtubeUrl: status === 'ENDED' ? (c.youtubeUrl ?? null) : null,
        };
      }),
    };
  }

  async listForAdmin() {
    const rows = await this.db.onlineClass.findMany({
      orderBy: { startsAt: 'desc' },
    });
    const now = Date.now();
    return {
      items: rows.map((c) => {
        const startMs = c.startsAt.getTime();
        const endMs = c.endsAt.getTime();
        const status: 'UPCOMING' | 'LIVE' | 'ENDED' =
          now > endMs ? 'ENDED' : now >= startMs - EARLY_JOIN_MS ? 'LIVE' : 'UPCOMING';
        return {
          id: c.id,
          title: c.title,
          subjectName: c.subjectName,
          teacherName: c.teacherName,
          description: c.description,
          startsAt: c.startsAt.toISOString(),
          endsAt: c.endsAt.toISOString(),
          meetUrl: c.meetUrl,
          youtubeUrl: c.youtubeUrl ?? null,
          accessMode: c.accessMode,
          allowedGrades: c.allowedGrades,
          allowedClasses: c.allowedClasses,
          published: c.published,
          status,
        };
      }),
    };
  }

  async create(actorId: string, input: CreateOnlineClassInput) {
    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);
    if (endsAt.getTime() <= startsAt.getTime()) {
      throw new BadRequestException('Thời gian kết thúc phải sau thời gian bắt đầu.');
    }
    const created = await this.db.$transaction(async (tx) => {
      const row = await tx.onlineClass.create({
        data: {
          title: input.title,
          subjectName: input.subjectName,
          teacherName: input.teacherName,
          description: input.description ?? '',
          startsAt,
          endsAt,
          meetUrl: input.meetUrl,
          youtubeUrl: input.youtubeUrl?.trim() || null,
          accessMode: input.accessMode,
          allowedGrades: input.allowedGrades ?? [],
          allowedClasses: (input.allowedClasses ?? []).map((c) => c.trim().toUpperCase()).filter(Boolean),
          published: input.published ?? true,
        },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_ONLINE_CLASS_CREATED',
          resourceId: row.id,
          metadata: { title: row.title, accessMode: row.accessMode },
        },
      });
      return row;
    });
    return created;
  }

  async update(
    actorId: string,
    id: string,
    input: Partial<CreateOnlineClassInput>,
  ) {
    const existing = await this.db.onlineClass.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Không tìm thấy lớp học online.');
    const startsAt = input.startsAt ? new Date(input.startsAt) : existing.startsAt;
    const endsAt = input.endsAt ? new Date(input.endsAt) : existing.endsAt;
    if (endsAt.getTime() <= startsAt.getTime()) {
      throw new BadRequestException('Thời gian kết thúc phải sau thời gian bắt đầu.');
    }
    const updated = await this.db.$transaction(async (tx) => {
      const row = await tx.onlineClass.update({
        where: { id },
        data: {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.subjectName !== undefined ? { subjectName: input.subjectName } : {}),
          ...(input.teacherName !== undefined ? { teacherName: input.teacherName } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.startsAt !== undefined ? { startsAt } : {}),
          ...(input.endsAt !== undefined ? { endsAt } : {}),
          ...(input.meetUrl !== undefined ? { meetUrl: input.meetUrl } : {}),
          ...(input.youtubeUrl !== undefined
            ? { youtubeUrl: input.youtubeUrl?.trim() || null }
            : {}),
          ...(input.accessMode !== undefined ? { accessMode: input.accessMode } : {}),
          ...(input.allowedGrades !== undefined ? { allowedGrades: input.allowedGrades } : {}),
          ...(input.allowedClasses !== undefined
            ? { allowedClasses: input.allowedClasses.map((c) => c.trim().toUpperCase()).filter(Boolean) }
            : {}),
          ...(input.published !== undefined ? { published: input.published } : {}),
        },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_ONLINE_CLASS_UPDATED',
          resourceId: id,
          metadata: { youtubeImported: Boolean(input.youtubeUrl), published: row.published },
        },
      });
      return row;
    });
    return updated;
  }

  async remove(actorId: string, id: string) {
    const existing = await this.db.onlineClass.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Không tìm thấy lớp học online.');
    await this.db.$transaction(async (tx) => {
      await tx.onlineClass.delete({ where: { id } });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_ONLINE_CLASS_DELETED',
          resourceId: id,
          metadata: { title: existing.title },
        },
      });
    });
    return { deleted: true };
  }
}
