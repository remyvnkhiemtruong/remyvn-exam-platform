import {
  Body,
  Controller,
  Delete,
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
import type { Response } from 'express';
import { z } from 'zod';
import { AdminGuard } from '../admin/admin.guard.ts';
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
  @Get('admin/google/auth-url')
  authUrl(@Req() req: AuthRequest) {
    return this.google.buildAuthUrl(req.user.id);
  }

  @Get('admin/google/callback')
  async callback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Res() res: Response,
  ) {
    const webOrigin = (process.env.WEB_ORIGIN || 'https://thi.tmkhiem.id.vn').split(',')[0]!.trim();
    if (!code || !state) {
      return res.redirect(`${webOrigin}/admin?google=cancelled`);
    }
    try {
      const { redirectTo } = await this.google.handleCallback(code, state);
      return res.redirect(redirectTo);
    } catch {
      return res.redirect(`${webOrigin}/admin?google=error`);
    }
  }

  @ApiCookieAuth('exam_session')
  @UseGuards(AdminGuard)
  @Delete('admin/google/disconnect')
  disconnect(@Req() req: AuthRequest) {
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
      classId,
      sessionId,
      input.driveLinkOrId,
    );
  }
}
