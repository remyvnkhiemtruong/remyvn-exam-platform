import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AdminGuard } from '../admin/admin.guard.ts';
import { AuthGuard } from '../auth/auth.guard.ts';
import type { AuthRequest } from '../auth/auth.service.ts';
import { GoogleService } from './google.service.ts';

@ApiTags('GoogleIntegration')
@Controller()
export class GoogleController {
  constructor(@Inject(GoogleService) private google: GoogleService) {}

  @ApiCookieAuth('exam_session')
  @UseGuards(AdminGuard)
  @Get('admin/google/status')
  status() {
    return this.google.getStatus();
  }

  @ApiCookieAuth('exam_session')
  @UseGuards(AdminGuard)
  @Get('admin/google/email-audit')
  emailAudit(
    @Req() req: AuthRequest,
    @Query('issue') issue?: string,
    @Query('q') q?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    if (!req.user.roles.includes('ADMIN')) {
      throw new ForbiddenException(
        'Chỉ quản trị viên mới có quyền xem báo cáo rà soát email Google.',
      );
    }
    const parsed = z
      .object({
        issue: z
          .enum(['MISMATCH', 'MULTI_EMAIL_PROFILE', 'UNVERIFIED_ONLY', 'MISSING_BOTH'])
          .optional(),
        q: z.string().trim().max(120).optional(),
        page: z.coerce.number().int().min(1).max(10_000).optional(),
        pageSize: z.coerce.number().int().min(1).max(100).optional(),
      })
      .parse({
        ...(issue?.trim() ? { issue: issue.trim().toUpperCase() } : {}),
        ...(q?.trim() ? { q: q.trim() } : {}),
        ...(page !== undefined && page !== '' ? { page } : {}),
        ...(pageSize !== undefined && pageSize !== '' ? { pageSize } : {}),
      });
    return this.google.getGoogleEmailAudit(parsed);
  }

  @ApiCookieAuth('exam_session')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @UseGuards(AdminGuard)
  @Post('admin/google/auth-url')
  authUrlPost(@Req() req: AuthRequest, @Res({ passthrough: true }) res: Response) {
    if (!req.user.roles.includes('ADMIN')) {
      throw new ForbiddenException('Chỉ quản trị viên mới có quyền kết nối tài khoản Google hệ thống.');
    }
    return this.google.buildAuthUrl(req.user.id, res);
  }

  @ApiCookieAuth('exam_session')
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  @UseGuards(AuthGuard)
  @Post('auth/google/link-url')
  userLinkUrlPost(
    @Req() req: AuthRequest,
    @Query('next') queryNext: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const parsed = z
      .object({
        next: z.string().trim().max(200).optional(),
      })
      .strict()
      .parse(body ?? {});
    return this.google.buildUserLinkAuthUrl(req.user.id, queryNext ?? parsed.next, res);
  }

  @Get('admin/google/callback')
  async callback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (!code || !state) {
      return res.redirect(this.google.resolveCallbackErrorRedirect(state, 'cancelled'));
    }
    try {
      const { redirectTo } = await this.google.handleCallback(code, state, req, res);
      return res.redirect(redirectTo);
    } catch {
      return res.redirect(this.google.resolveCallbackErrorRedirect(state, 'error'));
    }
  }

  @ApiCookieAuth('exam_session')
  @UseGuards(AdminGuard)
  @Delete('admin/google/disconnect')
  disconnect(@Req() req: AuthRequest) {
    if (!req.user.roles.includes('ADMIN')) {
      throw new ForbiddenException('Chỉ quản trị viên mới có quyền ngắt kết nối tài khoản Google hệ thống.');
    }
    return this.google.disconnect(req.user.id);
  }

  @ApiCookieAuth('exam_session')
  @UseGuards(AdminGuard)
  @Post('admin/online-classes/:id/sessions/:sessionId/google-meet')
  createOrSyncMeet(
    @Req() req: AuthRequest,
    @Param('id') classId: string,
    @Param('sessionId') sessionId: string,
  ) {
    return this.google.createOrSyncMeetForSession(req.user.id, classId, sessionId);
  }

  @ApiCookieAuth('exam_session')
  @UseGuards(AdminGuard)
  @Post('admin/online-classes/:id/sessions/:sessionId/google-sync-recording')
  syncDriveRecording(
    @Req() req: AuthRequest,
    @Param('id') classId: string,
    @Param('sessionId') sessionId: string,
    @Body() body: unknown,
  ) {
    const input = z
      .object({
        driveLinkOrId: z.string().trim().max(500).optional(),
      })
      .strict()
      .parse(body ?? {});
    return this.google.syncDriveRecordingForSession(
      req.user.id,
      req.user.roles,
      classId,
      sessionId,
      input.driveLinkOrId,
    );
  }

  @ApiCookieAuth('exam_session')
  @UseGuards(AdminGuard)
  @Post('admin/online-classes/:id/sessions/:sessionId/google-sync-attendance')
  syncMeetAttendance(
    @Req() req: AuthRequest,
    @Param('id') classId: string,
    @Param('sessionId') sessionId: string,
    @Body() body: unknown,
  ) {
    const input = z
      .object({
        minAttendanceMinutes: z.number().int().min(1).max(240).optional(),
      })
      .strict()
      .parse(body ?? {});
    return this.google.syncMeetAttendanceForSession(
      req.user.id,
      classId,
      sessionId,
      input.minAttendanceMinutes,
    );
  }
}
