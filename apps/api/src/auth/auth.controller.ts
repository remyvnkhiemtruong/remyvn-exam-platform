import { Body, Controller, Get, Inject, Post, Req, Res, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AuthService, type AuthRequest } from './auth.service.ts';
import { AuthGuard } from './auth.guard.ts';
@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  constructor(@Inject(AuthService) private auth: AuthService) {}
  @Post('login')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  login(@Req() req: Request, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const input = z
      .object({ username: z.string().trim().min(1).max(80), password: z.string().min(1).max(200) })
      .strict()
      .parse(body);
    return this.auth.login(input.username, input.password, req, res);
  }
  @Get('me') @UseGuards(AuthGuard) async me(@Req() req: AuthRequest) {
    const user = await this.auth.getEnrichedUser(req.user.id);
    return { user, csrfToken: req.csrfToken };
  }
  @Post('logout') @UseGuards(AuthGuard) logout(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.auth.logout(req, res);
  }
  @Post('refresh')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @UseGuards(AuthGuard)
  refresh(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.auth.refresh(req, res);
  }
  @Post('change-password')
  @Throttle({ default: { limit: 6, ttl: 60000 } })
  @UseGuards(AuthGuard)
  changePassword(
    @Req() req: AuthRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const input = z
      .object({
        currentPassword: z.string().min(1).max(200),
        newPassword: z.string().min(8, 'Mật khẩu mới phải có ít nhất 8 ký tự.').max(128),
      })
      .strict()
      .parse(body);
    return this.auth.changePassword(req.user.id, input.currentPassword, input.newPassword, res);
  }
  @Get('public-classes')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  publicClasses() {
    return this.auth.listPublicClasses();
  }
  @Post('register-temp')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  registerTemp(@Body() body: unknown) {
    const input = z
      .object({
        fullName: z.string().trim().min(2, 'Nhập họ và tên.').max(120),
        className: z.string().trim().min(2, 'Nhập tên lớp (VD: 12A1).').max(40),
        onlineClassId: z.string().uuid('Vui lòng chọn lớp học.'),
      })
      .strict()
      .parse(body);
    return this.auth.registerTempStudent(input);
  }
  @Post('enrollment-requests')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseGuards(AuthGuard)
  requestEnrollment(@Req() req: AuthRequest, @Body() body: unknown) {
    const input = z
      .object({
        onlineClassId: z.string().uuid('Vui lòng chọn lớp học.'),
      })
      .strict()
      .parse(body);
    return this.auth.requestClassEnrollment(req.user.id, input.onlineClassId);
  }
}
