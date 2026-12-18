import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { DbService } from '../common/db.service.ts';
import { SecurityPolicyService } from './security-policy.service.ts';
import { SecurityStoreService } from './security-store.service.ts';
import { mapExamTransferSummary } from './security-monitoring.service.ts';
import type {
  ExamTransferRequestSummary,
  ExamTransferStatus,
} from '../../../../packages/types/src/index.ts';

export interface TransferScopeTarget {
  id: string;
  attemptId: string;
  userId: string;
  targetClassId: string | null;
  attempt?: { contestId?: string | null } | null;
}

@Injectable()
export class SecurityTransferService {
  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(SecurityStoreService) private readonly securityStore: SecurityStoreService,
    @Inject(SecurityPolicyService) private readonly policy: SecurityPolicyService,
  ) {}

  async getTeacherScopedClassIds(teacherId: string): Promise<string[]> {
    const rows = await this.db.onlineClassTeacher.findMany({
      where: { userId: teacherId },
      select: { classId: true },
    });
    return rows.map((r) => r.classId);
  }

  /**
   * Dual-check scope enforcement for reviewing ExamTransferRequest:
   * 1. ADMIN: system-wide access.
   * 2. TEACHER:
   *    (a) Target student must belong to at least one OnlineClass assigned to the teacher via OnlineClassTeacher
   *        AND must NOT hold ADMIN/TEACHER roles.
   *    (b) If the transfer request targets a specific class (targetClassId or contest.onlineClassId),
   *        that class MUST be in the teacher's assigned classes.
   * Violations write `AuditLog` (`EXAM_TRANSFER_DENIED_SCOPE`) and throw 403 Forbidden.
   */
  async assertCanReviewTransfer(
    actorId: string,
    actorRoles: string[],
    req: TransferScopeTarget,
  ): Promise<void> {
    if (actorRoles.includes('ADMIN')) return;

    const teacherClassIds = await this.getTeacherScopedClassIds(actorId);
    let effectiveTargetClassId = req.targetClassId ?? null;
    if (!effectiveTargetClassId && req.attempt?.contestId) {
      const contest = await this.db.contest.findUnique({
        where: { id: req.attempt.contestId },
        select: { onlineClassId: true },
      });
      effectiveTargetClassId = contest?.onlineClassId ?? null;
    }

    let allowed = false;
    if (teacherClassIds.length > 0) {
      const targetClassMatches =
        !effectiveTargetClassId || teacherClassIds.includes(effectiveTargetClassId);
      if (targetClassMatches) {
        const [student, membership] = await Promise.all([
          this.db.user.findUnique({
            where: { id: req.userId },
            select: { roles: true },
          }),
          this.db.onlineClassMember.findFirst({
            where: {
              userId: req.userId,
              classId: { in: teacherClassIds },
            },
            select: { id: true },
          }),
        ]);
        const isStudentOnly =
          Boolean(student) &&
          !student!.roles.includes('ADMIN') &&
          !student!.roles.includes('TEACHER');
        allowed = isStudentOnly && Boolean(membership);
      }
    }

    if (!allowed) {
      await this.db.auditLog.create({
        data: {
          userId: actorId,
          event: 'EXAM_TRANSFER_DENIED_SCOPE',
          resourceId: req.id,
          metadata: {
            requestId: req.id,
            attemptId: req.attemptId,
            studentId: req.userId,
            targetClassId: effectiveTargetClassId,
          },
        },
      });
      throw new ForbiddenException(
        'Bạn không có quyền duyệt yêu cầu chuyển máy cho học sinh ngoài lớp phụ trách.',
      );
    }
  }

  async approveTransferRequest(
    actorId: string,
    actorRoles: string[],
    requestId: string,
    note?: string,
  ): Promise<ExamTransferRequestSummary> {
    const reqRow = await this.securityStore.getExamTransferRequestById(requestId);
    if (!reqRow) {
      throw new NotFoundException('Không tìm thấy yêu cầu chuyển máy thi.');
    }

    await this.assertCanReviewTransfer(actorId, actorRoles, reqRow);

    const trimmedNote = note?.trim().slice(0, 400) ?? '';
    const res = await this.securityStore.reviewExamTransferRequest({
      requestId,
      reviewerId: actorId,
      decision: 'APPROVE',
      reviewNote: trimmedNote,
      approvedConsumeTtlMs: this.policy.getTransferTtlSeconds() * 1000,
    });

    if (!res.ok) {
      await this.handleReviewFailure(actorId, reqRow, res);
    }

    const examTitle = reqRow.attempt.version.exam.title;
    await Promise.all([
      this.db.auditLog.create({
        data: {
          userId: actorId,
          event: 'EXAM_TRANSFER_APPROVED',
          resourceId: requestId,
          metadata: {
            requestId,
            attemptId: reqRow.attemptId,
            studentId: reqRow.userId,
            studentUsername: reqRow.user.username,
            targetClassId: reqRow.targetClassId ?? null,
            ...(trimmedNote ? { reviewNote: trimmedNote } : {}),
          },
        },
      }),
      this.db.notification.create({
        data: {
          userId: reqRow.userId,
          type: 'SYSTEM',
          title: `Yêu cầu chuyển máy thi "${examTitle}" đã được duyệt`.slice(0, 200),
          body: (
            trimmedNote ||
            'Giáo viên/quản trị viên đã chấp thuận chuyển thiết bị. Bạn hãy quay lại máy mới để tiếp tục làm bài.'
          ).slice(0, 500),
          href: '/student',
        },
      }),
    ]);

    const updated = await this.securityStore.getExamTransferRequestById(requestId);
    if (!updated) {
      throw new NotFoundException('Không tìm thấy yêu cầu chuyển máy thi sau khi cập nhật.');
    }
    return mapExamTransferSummary(updated);
  }

  async rejectTransferRequest(
    actorId: string,
    actorRoles: string[],
    requestId: string,
    note?: string,
  ): Promise<ExamTransferRequestSummary> {
    const reqRow = await this.securityStore.getExamTransferRequestById(requestId);
    if (!reqRow) {
      throw new NotFoundException('Không tìm thấy yêu cầu chuyển máy thi.');
    }

    await this.assertCanReviewTransfer(actorId, actorRoles, reqRow);

    const trimmedNote = note?.trim().slice(0, 400) ?? '';
    const res = await this.securityStore.reviewExamTransferRequest({
      requestId,
      reviewerId: actorId,
      decision: 'REJECT',
      reviewNote: trimmedNote,
    });

    if (!res.ok) {
      await this.handleReviewFailure(actorId, reqRow, res);
    }

    const examTitle = reqRow.attempt.version.exam.title;
    await Promise.all([
      this.db.auditLog.create({
        data: {
          userId: actorId,
          event: 'EXAM_TRANSFER_REJECTED',
          resourceId: requestId,
          metadata: {
            requestId,
            attemptId: reqRow.attemptId,
            studentId: reqRow.userId,
            studentUsername: reqRow.user.username,
            targetClassId: reqRow.targetClassId ?? null,
            ...(trimmedNote ? { reviewNote: trimmedNote } : {}),
          },
        },
      }),
      this.db.notification.create({
        data: {
          userId: reqRow.userId,
          type: 'SYSTEM',
          title: `Yêu cầu chuyển máy thi "${examTitle}" chưa được duyệt`.slice(0, 200),
          body: (
            trimmedNote ||
            'Vui lòng tiếp tục làm bài trên thiết bị ban đầu hoặc liên hệ giám thị/giáo viên phụ trách.'
          ).slice(0, 500),
          href: '/student',
        },
      }),
    ]);

    const updated = await this.securityStore.getExamTransferRequestById(requestId);
    if (!updated) {
      throw new NotFoundException('Không tìm thấy yêu cầu chuyển máy thi sau khi cập nhật.');
    }
    return mapExamTransferSummary(updated);
  }

  private async handleReviewFailure(
    actorId: string,
    reqRow: TransferScopeTarget,
    failure: {
      reason: 'NOT_FOUND' | 'NOT_PENDING' | 'EXPIRED' | 'ATTEMPT_CLOSED';
      currentStatus?: ExamTransferStatus;
    },
  ): Promise<never> {
    if (failure.reason === 'NOT_FOUND') {
      throw new NotFoundException('Không tìm thấy yêu cầu chuyển máy thi.');
    }

    if (failure.reason === 'ATTEMPT_CLOSED') {
      await this.db.auditLog.create({
        data: {
          userId: actorId,
          event: 'EXAM_TRANSFER_DENIED_EXPIRED',
          resourceId: reqRow.id,
          metadata: {
            requestId: reqRow.id,
            attemptId: reqRow.attemptId,
            studentId: reqRow.userId,
            reason: 'ATTEMPT_CLOSED',
          },
        },
      });
      throw new ConflictException({
        code: 'ATTEMPT_CLOSED',
        message: 'Lượt thi đã kết thúc hoặc quá hạn, không thể duyệt chuyển máy.',
      });
    }

    if (failure.reason === 'EXPIRED' || failure.currentStatus === 'EXPIRED') {
      await this.db.auditLog.create({
        data: {
          userId: actorId,
          event: 'EXAM_TRANSFER_DENIED_EXPIRED',
          resourceId: reqRow.id,
          metadata: {
            requestId: reqRow.id,
            attemptId: reqRow.attemptId,
            studentId: reqRow.userId,
            currentStatus: failure.currentStatus ?? 'EXPIRED',
          },
        },
      });
      throw new ConflictException({
        code: 'EXAM_TRANSFER_EXPIRED',
        message: 'Yêu cầu chuyển máy đã hết hạn.',
      });
    }

    // NOT_PENDING (APPROVED / CONSUMED / REJECTED)
    await this.db.auditLog.create({
      data: {
        userId: actorId,
        event: 'EXAM_TRANSFER_DENIED_REUSED',
        resourceId: reqRow.id,
        metadata: {
          requestId: reqRow.id,
          attemptId: reqRow.attemptId,
          studentId: reqRow.userId,
          currentStatus: failure.currentStatus ?? 'UNKNOWN',
        },
      },
    });
    throw new ConflictException({
      code: 'EXAM_TRANSFER_ALREADY_USED',
      message: 'Yêu cầu chuyển máy đã được xử lý trước đó.',
    });
  }

  async listTransferRequests(
    actorId: string,
    actorRoles: string[],
    filter: {
      status?: ExamTransferStatus | 'ALL';
      q?: string;
      page: number;
      pageSize: number;
    },
  ): Promise<{
    items: ExamTransferRequestSummary[];
    total: number;
    page: number;
    pageSize: number;
    pendingCount: number;
  }> {
    const isAdmin = actorRoles.includes('ADMIN');
    const safePage = Math.max(1, Math.trunc(filter.page));
    const safePageSize = Math.max(1, Math.min(100, Math.trunc(filter.pageSize)));
    const q = filter.q?.trim();
    const now = new Date();

    let scopeWhere: Prisma.ExamTransferRequestWhereInput = {};
    if (!isAdmin) {
      const classIds = await this.getTeacherScopedClassIds(actorId);
      if (classIds.length === 0) {
        return {
          items: [],
          total: 0,
          page: safePage,
          pageSize: safePageSize,
          pendingCount: 0,
        };
      }
      scopeWhere = {
        user: {
          NOT: { roles: { hasSome: ['ADMIN', 'TEACHER'] } },
          classMemberships: { some: { classId: { in: classIds } } },
        },
        OR: [{ targetClassId: null }, { targetClassId: { in: classIds } }],
      };
    }

    const searchWhere: Prisma.ExamTransferRequestWhereInput = q
      ? {
          OR: [
            { reason: { contains: q, mode: 'insensitive' } },
            { user: { username: { contains: q, mode: 'insensitive' } } },
            { user: { fullName: { contains: q, mode: 'insensitive' } } },
            { user: { className: { contains: q, mode: 'insensitive' } } },
            { attempt: { version: { exam: { title: { contains: q, mode: 'insensitive' } } } } },
          ],
        }
      : {};

    const statusWhere: Prisma.ExamTransferRequestWhereInput =
      filter.status && filter.status !== 'ALL' ? { status: filter.status } : {};

    const where: Prisma.ExamTransferRequestWhereInput = {
      AND: [scopeWhere, statusWhere, searchWhere],
    };

    const [rows, total, pendingCount] = await Promise.all([
      this.db.examTransferRequest.findMany({
        where,
        include: {
          user: { select: { id: true, username: true, fullName: true, className: true } },
          approvedBy: { select: { id: true, fullName: true, username: true } },
          targetClass: { select: { id: true, title: true } },
          attempt: {
            select: {
              id: true,
              mode: true,
              deadline: true,
              hardDeadline: true,
              version: {
                select: {
                  exam: { select: { id: true, title: true, typeCode: true } },
                },
              },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: (safePage - 1) * safePageSize,
        take: safePageSize,
      }),
      this.db.examTransferRequest.count({ where }),
      this.db.examTransferRequest.count({
        where: {
          AND: [scopeWhere, { status: 'PENDING', expiresAt: { gt: now } }],
        },
      }),
    ]);

    return {
      items: rows.map(mapExamTransferSummary),
      total,
      page: safePage,
      pageSize: safePageSize,
      pendingCount,
    };
  }

  async listStudentTransferRequests(userId: string): Promise<ExamTransferRequestSummary[]> {
    const rows = await this.securityStore.listExamTransferRequests({ userId, limit: 30 });
    return rows.map(mapExamTransferSummary);
  }
}
