import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DbService } from '../common/db.service.ts';
import { SecurityPolicyService } from './security-policy.service.ts';
import { SecurityRateLimitService } from './security-rate-limit.service.ts';
import { SecurityStoreService, normalizeTraceCode } from './security-store.service.ts';
import type { AttemptWatermark, WatermarkLookupResult } from '../../../../packages/types/src/index.ts';

const ALLOWED_RESOURCE_TYPES = new Set([
  'EXAM',
  'EXAM_ATTEMPT',
  'ONLINE_CLASS',
  'ONLINE_CLASS_SESSION',
]);

@Injectable()
export class WatermarkService {
  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(SecurityStoreService) private readonly securityStore: SecurityStoreService,
    @Inject(SecurityPolicyService) private readonly policy: SecurityPolicyService,
    @Inject(SecurityRateLimitService) private readonly rateLimit: SecurityRateLimitService,
  ) {}

  /**
   * Issues or reuses a short pseudonymous watermark trace code for an authorized user.
   * Returns `{ enabled: false, traceCode: '' }` when `ANTI_SHARE_WATERMARK_ENABLED=false`.
   */
  async issueWatermarkForUser(
    userId: string,
    userRoles: string[],
    input: {
      attemptId?: string;
      resourceType?: string;
      resourceId?: string;
      sessionId?: string | null;
      ip?: string | null;
    },
  ): Promise<AttemptWatermark> {
    if (!this.policy.isWatermarkEnabled()) {
      return { enabled: false, traceCode: '' };
    }

    await this.rateLimit.enforce({
      scope: 'watermark_issue',
      userId,
      ip: input.ip,
      accountLimit: 60,
      prefixLimit: 300,
      windowSeconds: 60,
      messageVi: 'Bạn yêu cầu cấp mã hiển thị quá nhanh. Vui lòng thử lại sau giây lát.',
    });

    const isStaff = userRoles.includes('ADMIN') || userRoles.includes('TEACHER');
    const retentionDays = this.policy.getMonitoringRetentionDays();

    if (input.attemptId) {
      return this.issueForAttempt(userId, input.attemptId, input.sessionId ?? null, retentionDays);
    }

    const resourceType = input.resourceType?.trim().toUpperCase();
    const resourceId = input.resourceId?.trim();
    if (!resourceType || !resourceId) {
      throw new BadRequestException('Cần cung cấp attemptId hoặc resourceType và resourceId.');
    }
    if (!ALLOWED_RESOURCE_TYPES.has(resourceType)) {
      throw new BadRequestException('Loại tài nguyên watermark không hợp lệ.');
    }

    if (resourceType === 'EXAM_ATTEMPT') {
      return this.issueForAttempt(userId, resourceId, input.sessionId ?? null, retentionDays);
    }

    let classId: string | null = null;
    if (resourceType === 'ONLINE_CLASS') {
      const cls = await this.db.onlineClass.findUnique({
        where: { id: resourceId },
        select: { id: true },
      });
      if (!cls) throw new NotFoundException('Không tìm thấy lớp học trực tuyến.');
      if (!isStaff) {
        const member = await this.db.onlineClassMember.findUnique({
          where: { classId_userId: { classId: resourceId, userId } },
          select: { id: true },
        });
        if (!member) {
          throw new ForbiddenException('Bạn không thuộc lớp học trực tuyến này.');
        }
      }
      classId = resourceId;
    } else if (resourceType === 'ONLINE_CLASS_SESSION') {
      const session = await this.db.onlineClassSession.findUnique({
        where: { id: resourceId },
        select: { id: true, classId: true },
      });
      if (!session) throw new NotFoundException('Không tìm thấy buổi học trực tuyến.');
      if (!isStaff) {
        const member = await this.db.onlineClassMember.findUnique({
          where: { classId_userId: { classId: session.classId, userId } },
          select: { id: true },
        });
        if (!member) {
          throw new ForbiddenException('Bạn không có quyền truy cập buổi học này.');
        }
      }
      classId = session.classId;
    } else if (resourceType === 'EXAM') {
      const exam = await this.db.exam.findUnique({
        where: { id: resourceId },
        select: { id: true, published: true },
      });
      if (!exam || (!exam.published && !isStaff)) {
        throw new NotFoundException('Không tìm thấy đề thi.');
      }
    }

    const grant = await this.securityStore.issueWatermarkGrant({
      userId,
      resourceType,
      resourceId,
      classId,
      sessionId: input.sessionId ?? null,
      retentionDays,
      reuseExisting: true,
    });

    return {
      enabled: true,
      traceCode: grant.traceCode,
    };
  }

  private async issueForAttempt(
    userId: string,
    attemptId: string,
    sessionId: string | null,
    retentionDays: number,
  ): Promise<AttemptWatermark> {
    const attempt = await this.db.examAttempt.findFirst({
      where: { id: attemptId, userId },
      select: { id: true, contestId: true },
    });
    if (!attempt) {
      throw new ForbiddenException('Bạn không có quyền truy cập lượt thi này.');
    }

    let classId: string | null = null;
    if (attempt.contestId) {
      const contest = await this.db.contest.findUnique({
        where: { id: attempt.contestId },
        select: { onlineClassId: true },
      });
      classId = contest?.onlineClassId ?? null;
    }

    const res = await this.securityStore.ensureAttemptTraceCode({
      attemptId: attempt.id,
      userId,
      classId,
      sessionId,
      retentionDays,
    });
    return {
      enabled: true,
      traceCode: res.traceCode,
    };
  }

  /**
   * Admin-only trace code lookup with strict rate limit (10/min/admin), mandatory reason (>= 5 chars),
   * and unconditional `AuditLog` (`WATERMARK_LOOKUP`) on every lookup attempt.
   */
  async lookupWatermarkByAdmin(
    actorId: string,
    traceCode: string,
    reason: string,
    ip?: string | null,
  ): Promise<WatermarkLookupResult> {
    const trimmedReason = reason.trim();
    if (trimmedReason.length < 5) {
      throw new BadRequestException(
        'Vui lòng nhập lý do tra cứu mã truy vết (tối thiểu 5 ký tự).',
      );
    }
    const normalizedCode = normalizeTraceCode(traceCode);
    if (normalizedCode.length < 4 || normalizedCode.length > 32) {
      throw new BadRequestException('Mã truy vết không hợp lệ.');
    }

    await this.rateLimit.enforce({
      scope: 'watermark_lookup',
      userId: actorId,
      ip,
      accountLimit: 10,
      prefixLimit: 30,
      windowSeconds: 60,
      messageVi:
        'Bạn tra cứu mã truy vết quá nhanh (tối đa 10 lần/phút). Vui lòng chờ giây lát rồi thử lại.',
    });

    const grant = await this.securityStore.lookupWatermarkGrant(normalizedCode);

    let examTitle: string | null = null;
    if (grant?.attemptId) {
      const attempt = await this.db.examAttempt.findUnique({
        where: { id: grant.attemptId },
        select: { version: { select: { exam: { select: { title: true } } } } },
      });
      examTitle = attempt?.version.exam.title ?? null;
    } else if (grant && grant.resourceType === 'EXAM') {
      const exam = await this.db.exam.findUnique({
        where: { id: grant.resourceId },
        select: { title: true },
      });
      examTitle = exam?.title ?? null;
    } else if (grant?.onlineClass?.title) {
      examTitle = grant.onlineClass.title;
    }

    await this.db.auditLog.create({
      data: {
        userId: actorId,
        event: 'WATERMARK_LOOKUP',
        resourceId: grant?.id ?? normalizedCode,
        metadata: {
          traceCode: normalizedCode,
          reason: trimmedReason.slice(0, 400),
          found: Boolean(grant),
          ...(grant
            ? {
                targetUserId: grant.userId,
                resourceType: grant.resourceType,
                resourceId: grant.resourceId,
              }
            : {}),
        },
      },
    });

    if (!grant) {
      return { found: false };
    }

    return {
      found: true,
      match: {
        traceCode: grant.traceCode,
        resourceType: grant.resourceType,
        resourceId: grant.resourceId,
        attemptId: grant.attemptId ?? null,
        examTitle,
        student: {
          id: grant.user.id,
          username: grant.user.username,
          fullName: grant.user.fullName,
          className: grant.user.className ?? null,
        },
        sessionId: grant.sessionId ?? null,
        issuedAt: grant.issuedAt.toISOString(),
        expiresAt: grant.expiresAt.toISOString(),
      },
    };
  }
}
