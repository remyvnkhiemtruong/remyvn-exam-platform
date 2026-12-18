import {
  Body,
  Controller,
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
import { AuthGuard } from '../auth/auth.guard.ts';
import type { AuthRequest } from '../auth/auth.service.ts';
import { SecurityMonitoringService } from './security-monitoring.service.ts';
import { SecurityStoreService } from './security-store.service.ts';
import { SecurityTransferService } from './security-transfer.service.ts';
import { WatermarkService } from './watermark.service.ts';

export type SecurityAuthRequest = AuthRequest & {
  stepUpVerifiedAt?: Date | string | null;
  mfaVerifiedAt?: Date | string | null;
  deviceId?: string | null;
  currentDeviceId?: string | null;
  sharedDevice?: boolean;
};

@ApiTags('Security')
@ApiCookieAuth('exam_session')
@UseGuards(AuthGuard)
@Controller('security')
export class SecurityStudentController {
  constructor(
    @Inject(SecurityMonitoringService) private readonly monitoring: SecurityMonitoringService,
    @Inject(SecurityTransferService) private readonly transfers: SecurityTransferService,
    @Inject(WatermarkService) private readonly watermarks: WatermarkService,
    @Inject(SecurityStoreService) private readonly securityStore: SecurityStoreService,
  ) {}

  @Get('overview')
  async overview(@Req() req: SecurityAuthRequest) {
    let currentDeviceId =
      req.currentDeviceId !== undefined
        ? req.currentDeviceId
        : req.deviceId !== undefined
          ? req.deviceId
          : req.user.currentDeviceId;
    let sharedDevice =
      req.sharedDevice !== undefined ? req.sharedDevice : req.user.sharedDevice;

    if ((currentDeviceId === undefined || sharedDevice === undefined) && req.sessionId) {
      const session = await this.securityStore.findSessionById(req.sessionId);
      if (currentDeviceId === undefined) {
        currentDeviceId = session?.deviceId ?? null;
      }
      if (sharedDevice === undefined) {
        sharedDevice = Boolean(session?.isSharedDevice);
      }
    }

    return this.monitoring.getStudentSecurityOverview(
      req.user.id,
      req.sessionId,
      currentDeviceId ?? null,
      Boolean(sharedDevice),
    );
  }

  @Patch('devices/:deviceId')
  renameDevice(
    @Req() req: SecurityAuthRequest,
    @Param('deviceId') deviceId: string,
    @Body() body: unknown,
  ) {
    const input = z
      .object({
        label: z
          .string()
          .trim()
          .min(2, 'Tên thiết bị cần tối thiểu 2 ký tự.')
          .max(120, 'Tên thiết bị tối đa 120 ký tự.'),
      })
      .strict()
      .parse(body);
    return this.monitoring.renameStudentDevice(req.user.id, deviceId, input.label);
  }

  @Post('devices/:deviceId/revoke')
  revokeDevice(
    @Req() req: SecurityAuthRequest,
    @Param('deviceId') deviceId: string,
    @Body() body: unknown,
  ) {
    const input = z
      .object({
        reason: z.string().trim().max(300).optional(),
        lostDevice: z.boolean().optional(),
      })
      .strict()
      .parse(body ?? {});
    return this.monitoring.revokeStudentDevice(req.user.id, deviceId, {
      reason: input.reason,
      lostDevice: input.lostDevice,
      ip: req.ip,
    });
  }

  @Post('sessions/revoke-others')
  revokeOtherSessions(@Req() req: SecurityAuthRequest) {
    return this.monitoring.revokeOtherStudentSessions(req.user.id, req.sessionId, req.ip);
  }

  @Post('sessions/:sessionId/revoke')
  revokeSession(@Req() req: SecurityAuthRequest, @Param('sessionId') sessionId: string) {
    return this.monitoring.revokeStudentSession(req.user.id, sessionId, req.ip);
  }

  @Get('history')
  history(@Req() req: SecurityAuthRequest, @Query() rawQuery: unknown) {
    const query = z
      .object({
        page: z.coerce.number().int().min(1).max(10000).default(1),
        pageSize: z.coerce.number().int().min(1).max(50).default(20),
      })
      .parse(rawQuery);
    return this.monitoring.listStudentSecurityHistory(req.user.id, query.page, query.pageSize);
  }

  @Get('transfer-requests')
  transferRequests(@Req() req: SecurityAuthRequest) {
    return this.transfers.listStudentTransferRequests(req.user.id);
  }

  @Get('watermark')
  watermark(@Req() req: SecurityAuthRequest, @Query() rawQuery: unknown) {
    const query = z
      .object({
        attemptId: z
          .string()
          .trim()
          .max(120)
          .optional()
          .transform((v) => v || undefined),
        resourceType: z
          .string()
          .trim()
          .max(40)
          .optional()
          .transform((v) => v || undefined),
        resourceId: z
          .string()
          .trim()
          .max(120)
          .optional()
          .transform((v) => v || undefined),
      })
      .parse(rawQuery);

    return this.watermarks.issueWatermarkForUser(req.user.id, req.user.roles, {
      attemptId: query.attemptId,
      resourceType: query.resourceType,
      resourceId: query.resourceId,
      sessionId: req.sessionId,
      ip: req.ip,
    });
  }
}
