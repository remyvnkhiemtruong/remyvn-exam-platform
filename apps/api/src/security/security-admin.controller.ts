import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AdminGuard } from '../admin/admin.guard.ts';
import { AuthGuard } from '../auth/auth.guard.ts';
import { DbService } from '../common/db.service.ts';
import {
  buildGoogleEmailAuditResponse,
  type GoogleEmailAuditIssue,
} from '../google/email-policy.util.ts';
import { SecurityMonitoringService } from './security-monitoring.service.ts';
import {
  SECURITY_POLICY_BOUNDS,
  SecurityPolicyService,
  type RuntimePolicyOverrides,
} from './security-policy.service.ts';
import { SecurityRetentionService } from './security-retention.service.ts';
import { SecurityStoreService } from './security-store.service.ts';
import type { SecurityAuthRequest } from './security-student.controller.ts';
import { SecurityTransferService } from './security-transfer.service.ts';
import { WatermarkService } from './watermark.service.ts';

const policyPatchSchema = z
  .object({
    monitoringEnabled: z.boolean().optional(),
    devicePolicyEnabled: z.boolean().optional(),
    examLockEnabled: z.boolean().optional(),
    adminMfaEnabled: z.boolean().optional(),
    watermarkEnabled: z.boolean().optional(),
    enforceRiskActions: z.boolean().optional(),
    requireDevicePop: z.boolean().optional(),
    strictVerifiedGoogleEmailOnly: z.boolean().optional(),
    maxTrustedDevices: z
      .number()
      .int()
      .min(SECURITY_POLICY_BOUNDS.maxTrustedDevices.min)
      .max(SECURITY_POLICY_BOUNDS.maxTrustedDevices.max)
      .optional(),
    maxSelfReplacements30d: z
      .number()
      .int()
      .min(SECURITY_POLICY_BOUNDS.maxSelfReplacements30d.min)
      .max(SECURITY_POLICY_BOUNDS.maxSelfReplacements30d.max)
      .optional(),
    challengeTtlSeconds: z
      .number()
      .int()
      .min(SECURITY_POLICY_BOUNDS.challengeTtlSeconds.min)
      .max(SECURITY_POLICY_BOUNDS.challengeTtlSeconds.max)
      .optional(),
    transferTtlSeconds: z
      .number()
      .int()
      .min(SECURITY_POLICY_BOUNDS.transferTtlSeconds.min)
      .max(SECURITY_POLICY_BOUNDS.transferTtlSeconds.max)
      .optional(),
    stepUpTtlSeconds: z
      .number()
      .int()
      .min(SECURITY_POLICY_BOUNDS.stepUpTtlSeconds.min)
      .max(SECURITY_POLICY_BOUNDS.stepUpTtlSeconds.max)
      .optional(),
    monitoringRetentionDays: z
      .number()
      .int()
      .min(SECURITY_POLICY_BOUNDS.monitoringRetentionDays.min)
      .max(SECURITY_POLICY_BOUNDS.monitoringRetentionDays.max)
      .optional(),
    labIpPrefixes: z.array(z.string().trim().min(1).max(64)).max(100).optional(),
  })
  .strict();

function parseOptionalDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value : null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

@ApiTags('Admin Security')
@ApiCookieAuth('exam_session')
@UseGuards(AuthGuard, AdminGuard)
@Controller('admin/security')
export class SecurityAdminController {
  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(SecurityStoreService) private readonly securityStore: SecurityStoreService,
    @Inject(SecurityPolicyService) private readonly policy: SecurityPolicyService,
    @Inject(SecurityMonitoringService) private readonly monitoring: SecurityMonitoringService,
    @Inject(SecurityTransferService) private readonly transfers: SecurityTransferService,
    @Inject(WatermarkService) private readonly watermarks: WatermarkService,
    @Inject(SecurityRetentionService) private readonly retention: SecurityRetentionService,
  ) {}

  private assertAdminOnly(req: SecurityAuthRequest): void {
    if (!req.user?.roles?.includes('ADMIN')) {
      throw new ForbiddenException('Chỉ quản trị viên mới có quyền thực hiện thao tác bảo mật này.');
    }
  }

  private async resolveStepUpVerifiedAt(req: SecurityAuthRequest): Promise<Date | null> {
    if (req.stepUpVerifiedAt !== undefined) {
      return parseOptionalDate(req.stepUpVerifiedAt);
    }
    if (!req.sessionId) return null;
    const session = await this.securityStore.findSessionById(req.sessionId);
    return session?.stepUpVerifiedAt ?? null;
  }

  private async computeStepUpValidUntil(req: SecurityAuthRequest): Promise<string | null> {
    const verifiedAt = await this.resolveStepUpVerifiedAt(req);
    if (!verifiedAt) return null;
    const expiresMs = verifiedAt.getTime() + this.policy.getStepUpTtlSeconds() * 1000;
    return expiresMs > Date.now() ? new Date(expiresMs).toISOString() : null;
  }

  private async assertAdminStepUpIfRequired(req: SecurityAuthRequest): Promise<void> {
    if (!this.policy.isAdminMfaEnabled()) return;
    const verifiedAt = await this.resolveStepUpVerifiedAt(req);
    const ttlMs = this.policy.getStepUpTtlSeconds() * 1000;
    const nowMs = Date.now();
    if (!verifiedAt || nowMs - verifiedAt.getTime() > ttlMs || verifiedAt.getTime() > nowMs + 60_000) {
      throw new ForbiddenException({
        code: 'STEP_UP_REQUIRED',
        message:
          'Thao tác nhạy cảm yêu cầu xác thực lại (Step-up). Vui lòng xác nhận lại danh tính.',
      });
    }
  }

  // ==========================================================================
  // ADMIN + TEACHER (strict class scope for TEACHER via OnlineClassTeacher)
  // ==========================================================================

  @Get('overview')
  async overview(@Req() req: SecurityAuthRequest) {
    const stepUpValidUntil = await this.computeStepUpValidUntil(req);
    return this.monitoring.getAdminOverview(req.user.id, req.user.roles, stepUpValidUntil);
  }

  @Get('transfer-requests')
  listTransferRequests(@Req() req: SecurityAuthRequest, @Query() rawQuery: unknown) {
    const query = z
      .object({
        status: z
          .enum(['PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'CONSUMED', 'ALL', ''])
          .optional()
          .transform((v) => (v ? v : 'ALL')),
        q: z
          .string()
          .trim()
          .max(120)
          .optional()
          .transform((v) => v || undefined),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(25),
      })
      .parse(rawQuery);

    return this.transfers.listTransferRequests(req.user.id, req.user.roles, {
      status: query.status as 'PENDING' | 'APPROVED' | 'REJECTED' | 'EXPIRED' | 'CONSUMED' | 'ALL',
      q: query.q,
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Post('transfer-requests/:id/approve')
  approveTransfer(
    @Req() req: SecurityAuthRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const input = z
      .object({ note: z.string().trim().max(400).optional() })
      .strict()
      .parse(body ?? {});
    return this.transfers.approveTransferRequest(req.user.id, req.user.roles, id, input.note);
  }

  @Post('transfer-requests/:id/reject')
  rejectTransfer(
    @Req() req: SecurityAuthRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const input = z
      .object({ note: z.string().trim().max(400).optional() })
      .strict()
      .parse(body ?? {});
    return this.transfers.rejectTransferRequest(req.user.id, req.user.roles, id, input.note);
  }

  // ==========================================================================
  // ADMIN ONLY (403 for TEACHER; step-up MFA on sensitive writes/lookups)
  // ==========================================================================

  @Get('sessions')
  listSessions(@Req() req: SecurityAuthRequest, @Query() rawQuery: unknown) {
    this.assertAdminOnly(req);
    const query = z
      .object({
        q: z
          .string()
          .trim()
          .max(120)
          .optional()
          .transform((v) => v || undefined),
        onlyMultiDevice: z
          .enum(['true', 'false', ''])
          .optional()
          .transform((v) => v === 'true'),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(25),
      })
      .parse(rawQuery);
    return this.monitoring.listAdminSessions({
      q: query.q,
      onlyMultiDevice: Boolean(query.onlyMultiDevice),
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Post('sessions/:sessionId/revoke')
  async revokeSession(
    @Req() req: SecurityAuthRequest,
    @Param('sessionId') sessionId: string,
    @Body() body: unknown,
  ) {
    this.assertAdminOnly(req);
    await this.assertAdminStepUpIfRequired(req);
    const input = z
      .object({
        reason: z
          .string()
          .trim()
          .min(3, 'Vui lòng nhập lý do thu hồi phiên (tối thiểu 3 ký tự).')
          .max(400),
      })
      .strict()
      .parse(body);
    return this.monitoring.adminRevokeSession(req.user.id, sessionId, input.reason);
  }

  @Post('users/:userId/revoke-sessions')
  async revokeUserSessions(
    @Req() req: SecurityAuthRequest,
    @Param('userId') userId: string,
    @Body() body: unknown,
  ) {
    this.assertAdminOnly(req);
    await this.assertAdminStepUpIfRequired(req);
    const input = z
      .object({
        reason: z
          .string()
          .trim()
          .min(3, 'Vui lòng nhập lý do đăng xuất tài khoản (tối thiểu 3 ký tự).')
          .max(400),
      })
      .strict()
      .parse(body);
    return this.monitoring.adminRevokeUserSessions(req.user.id, userId, input.reason);
  }

  @Get('users/:userId/devices')
  listUserDevices(@Req() req: SecurityAuthRequest, @Param('userId') userId: string) {
    this.assertAdminOnly(req);
    return this.monitoring.adminListUserDevices(userId);
  }

  @Post('users/:userId/device-recovery')
  async recoverUserDevices(
    @Req() req: SecurityAuthRequest,
    @Param('userId') userId: string,
    @Body() body: unknown,
  ) {
    this.assertAdminOnly(req);
    await this.assertAdminStepUpIfRequired(req);
    const input = z
      .object({
        action: z.enum(['REVOKE_LOST_DEVICE', 'RESET_ALL_DEVICES', 'GRANT_RECOVERY_BYPASS']),
        deviceId: z
          .string()
          .trim()
          .max(120)
          .optional()
          .transform((v) => v || undefined),
        reason: z
          .string()
          .trim()
          .min(3, 'Vui lòng nhập lý do hỗ trợ khôi phục thiết bị (tối thiểu 3 ký tự).')
          .max(400),
      })
      .strict()
      .parse(body);
    return this.monitoring.adminRecoverUserDevices(req.user.id, userId, input);
  }

  @Get('alerts')
  listAlerts(@Req() req: SecurityAuthRequest, @Query() rawQuery: unknown) {
    this.assertAdminOnly(req);
    const query = z
      .object({
        status: z
          .enum(['OPEN', 'ACKNOWLEDGED', 'RESOLVED', 'FALSE_POSITIVE', 'ALL', ''])
          .optional()
          .transform((v) => (v ? v : 'ALL')),
        severity: z
          .enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL', 'ALL', ''])
          .optional()
          .transform((v) => (v ? v : 'ALL')),
        q: z
          .string()
          .trim()
          .max(120)
          .optional()
          .transform((v) => v || undefined),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(25),
      })
      .parse(rawQuery);
    return this.monitoring.listAdminAlerts({
      status: query.status as 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED' | 'FALSE_POSITIVE' | 'ALL',
      severity: query.severity as 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' | 'ALL',
      q: query.q,
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Get('alerts/:alertId')
  getAlertDetail(@Req() req: SecurityAuthRequest, @Param('alertId') alertId: string) {
    this.assertAdminOnly(req);
    return this.monitoring.getAdminAlertDetail(alertId);
  }

  @Patch('alerts/:alertId')
  async reviewAlert(
    @Req() req: SecurityAuthRequest,
    @Param('alertId') alertId: string,
    @Body() body: unknown,
  ) {
    this.assertAdminOnly(req);
    await this.assertAdminStepUpIfRequired(req);
    const input = z
      .object({
        status: z.enum(['ACKNOWLEDGED', 'RESOLVED', 'FALSE_POSITIVE']),
        note: z.string().trim().max(500).optional(),
      })
      .strict()
      .parse(body);
    return this.monitoring.reviewAdminAlert(req.user.id, alertId, input);
  }

  @Get('policy')
  getPolicy(@Req() req: SecurityAuthRequest) {
    this.assertAdminOnly(req);
    return this.policy.getPolicy();
  }

  @Patch('policy')
  async updatePolicy(@Req() req: SecurityAuthRequest, @Body() body: unknown) {
    this.assertAdminOnly(req);
    await this.assertAdminStepUpIfRequired(req);
    const input = policyPatchSchema.parse(body);
    if (Object.keys(input).length === 0) {
      throw new BadRequestException('Cần cung cấp ít nhất một thiết lập chính sách để cập nhật.');
    }

    const before = this.policy.getPolicy();
    let updated;
    try {
      updated = this.policy.setRuntimeOverrides(input as RuntimePolicyOverrides);
    } catch (err) {
      throw new BadRequestException(
        err instanceof Error ? err.message : 'Thiết lập chính sách bảo mật không hợp lệ.',
      );
    }

    await this.db.auditLog.create({
      data: {
        userId: req.user.id,
        event: 'SECURITY_POLICY_UPDATED',
        resourceId: 'security-policy',
        metadata: {
          changedKeys: Object.keys(input),
          beforeFlags: {
            monitoringEnabled: before.monitoringEnabled,
            devicePolicyEnabled: before.devicePolicyEnabled,
            examLockEnabled: before.examLockEnabled,
            adminMfaEnabled: before.adminMfaEnabled,
            watermarkEnabled: before.watermarkEnabled,
            enforceRiskActions: before.enforceRiskActions,
            requireDevicePop: before.requireDevicePop,
            strictVerifiedGoogleEmailOnly: before.strictVerifiedGoogleEmailOnly,
          },
          afterFlags: {
            monitoringEnabled: updated.monitoringEnabled,
            devicePolicyEnabled: updated.devicePolicyEnabled,
            examLockEnabled: updated.examLockEnabled,
            adminMfaEnabled: updated.adminMfaEnabled,
            watermarkEnabled: updated.watermarkEnabled,
            enforceRiskActions: updated.enforceRiskActions,
            requireDevicePop: updated.requireDevicePop,
            strictVerifiedGoogleEmailOnly: updated.strictVerifiedGoogleEmailOnly,
          },
        },
      },
    });

    return updated;
  }

  @Post('watermark/lookup')
  async lookupWatermark(@Req() req: SecurityAuthRequest, @Body() body: unknown) {
    this.assertAdminOnly(req);
    await this.assertAdminStepUpIfRequired(req);
    const input = z
      .object({
        traceCode: z.string().trim().min(4, 'Mã truy vết không hợp lệ.').max(32),
        reason: z
          .string()
          .trim()
          .min(5, 'Vui lòng nhập lý do tra cứu mã truy vết (tối thiểu 5 ký tự).')
          .max(400),
      })
      .strict()
      .parse(body);
    return this.watermarks.lookupWatermarkByAdmin(
      req.user.id,
      input.traceCode,
      input.reason,
      req.ip,
    );
  }

  @Get('google-email-audit')
  async googleEmailAudit(@Req() req: SecurityAuthRequest, @Query() rawQuery: unknown) {
    this.assertAdminOnly(req);
    const issueEnum = z.enum([
      'MISMATCH',
      'MULTI_EMAIL_PROFILE',
      'UNVERIFIED_ONLY',
      'MISSING_BOTH',
      'ALL',
      '',
    ]);
    const query = z
      .object({
        filter: issueEnum.optional(),
        issue: issueEnum.optional(),
        q: z
          .string()
          .trim()
          .max(120)
          .optional()
          .transform((v) => v || undefined),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(25),
      })
      .parse(rawQuery);

    const rawIssue = query.filter || query.issue;
    const issueFilter: GoogleEmailAuditIssue | undefined =
      rawIssue && rawIssue !== 'ALL' ? (rawIssue as GoogleEmailAuditIssue) : undefined;

    const users = await this.db.user.findMany({
      where: { active: true },
      select: {
        id: true,
        username: true,
        fullName: true,
        className: true,
        roles: true,
        email: true,
        googleEmail: true,
        googleAccountId: true,
        googleLinkedAt: true,
      },
      orderBy: [{ className: 'asc' }, { fullName: 'asc' }],
    });

    return buildGoogleEmailAuditResponse(users, {
      strictVerifiedEmailOnly: this.policy.isStrictVerifiedGoogleEmailOnly(),
      query: {
        issue: issueFilter,
        q: query.q,
        page: query.page,
        pageSize: query.pageSize,
      },
    });
  }

  @Post('retention/run')
  async runRetention(@Req() req: SecurityAuthRequest) {
    this.assertAdminOnly(req);
    await this.assertAdminStepUpIfRequired(req);
    return this.retention.runManualPurge(req.user.id);
  }
}
