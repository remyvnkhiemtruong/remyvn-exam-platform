import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Inject,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AuthService, type AuthRequest } from './auth.service.ts';
import { AuthGuard } from './auth.guard.ts';

const devicePublicKeyJwkSchema = z
  .object({
    kty: z.literal('EC'),
    crv: z.literal('P-256'),
    x: z.string().min(1).max(128),
    y: z.string().min(1).max(128),
    ext: z.boolean().optional(),
    key_ops: z.array(z.string().max(32)).max(6).optional(),
  })
  .strict();

@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  constructor(@Inject(AuthService) private auth: AuthService) {}

  @Post('login')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  login(@Req() req: Request, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const input = z
      .object({
        username: z.string().trim().min(1).max(80),
        password: z.string().min(1).max(200),
        sharedDevice: z.boolean().optional(),
        deviceLabel: z.string().trim().max(120).optional(),
        devicePublicKeyJwk: devicePublicKeyJwkSchema.optional(),
      })
      .strict()
      .parse(body);
    return this.auth.login(input.username, input.password, req, res, {
      sharedDevice: input.sharedDevice,
      deviceLabel: input.deviceLabel,
      devicePublicKeyJwk: input.devicePublicKeyJwk,
    });
  }

  @Get('me')
  @UseGuards(AuthGuard)
  async me(@Req() req: AuthRequest) {
    const user = await this.auth.getEnrichedUser(req.user.id, {
      sessionId: req.sessionId,
      deviceId: req.deviceId ?? null,
      isSharedDevice: Boolean(req.isSharedDevice),
    });
    return { user, csrfToken: req.csrfToken };
  }

  @Post('logout')
  @UseGuards(AuthGuard)
  logout(@Req() req: AuthRequest, @Res({ passthrough: true }) res: Response) {
    return this.auth.logout(req, res);
  }

  @Post('refresh')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @UseGuards(AuthGuard)
  refresh(@Req() req: AuthRequest, @Res({ passthrough: true }) res: Response) {
    return this.auth.refresh(req, res);
  }

  @Post('change-password')
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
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
    return this.auth.changePassword(req.user.id, input.currentPassword, input.newPassword, res, {
      sessionId: req.sessionId,
      deviceId: req.deviceId ?? null,
      isSharedDevice: Boolean(req.isSharedDevice),
      stepUpVerifiedAt: req.stepUpVerifiedAt ?? null,
    });
  }

  @Get('public-classes')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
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

  @Post('lookup-roster')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  lookupRoster(@Body() body: unknown) {
    const input = z
      .object({
        fullName: z.string().trim().min(2, 'Vui lòng nhập họ và tên.').max(120),
        className: z.string().trim().min(2, 'Vui lòng nhập tên lớp (VD: 12A1).').max(40),
        phone: z.string().trim().min(9, 'Vui lòng nhập số điện thoại hợp lệ.').max(20),
        onlineClassId: z.string().uuid('Vui lòng chọn lớp học.'),
      })
      .strict()
      .parse(body);
    return this.auth.lookupRosterForRegistration(input);
  }

  @Post('register-complete')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  registerComplete(
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const input = z
      .object({
        fullName: z.string().trim().min(2, 'Vui lòng nhập họ và tên.').max(120),
        className: z.string().trim().min(2, 'Vui lòng nhập tên lớp (VD: 12A1).').max(40),
        phone: z.string().trim().min(9, 'Vui lòng nhập số điện thoại hợp lệ.').max(20),
        onlineClassId: z.string().uuid('Vui lòng chọn lớp học.'),
        password: z.string().min(8, 'Mật khẩu mới phải có ít nhất 8 ký tự.').max(128),
        confirmPassword: z.string().min(1, 'Vui lòng xác nhận mật khẩu mới.').max(128),
        deviceLabel: z.string().trim().max(120).optional(),
      })
      .strict()
      .parse(body);
    return this.auth.completeRosterRegistration(input, req, res);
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

  // =========================================================================
  // Anti-Account-Sharing Login Challenge Endpoints
  // =========================================================================

  @Get('challenges/:challengeId')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  getChallenge(
    @Param('challengeId') challengeId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const id = z.string().uuid('Mã phiên xác minh không hợp lệ.').parse(challengeId);
    return this.auth.getChallengeStatus(id, req, res);
  }

  @Post('google/verify-url')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  googleVerifyUrl(
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const input = z
      .object({
        challengeId: z.string().uuid('Mã phiên xác minh không hợp lệ.'),
        next: z.string().trim().max(200).optional(),
      })
      .strict()
      .parse(body);
    return this.auth.buildGoogleChallengeVerifyUrl(input.challengeId, req, res, input.next);
  }

  @Post('challenges/:challengeId/device-pop')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  submitDevicePop(
    @Param('challengeId') challengeId: string,
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const id = z.string().uuid('Mã phiên xác minh không hợp lệ.').parse(challengeId);
    const input = z
      .object({
        signature: z.string().trim().min(16).max(256),
        publicKeyJwk: devicePublicKeyJwkSchema.optional(),
      })
      .strict()
      .parse(body);
    return this.auth.submitChallengeDevicePop(id, input, req, res);
  }

  @Post('challenges/:challengeId/replace-device')
  @Throttle({ default: { limit: 15, ttl: 60_000 } })
  replaceDevice(
    @Param('challengeId') challengeId: string,
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const id = z.string().uuid('Mã phiên xác minh không hợp lệ.').parse(challengeId);
    const input = z
      .object({
        revokeDeviceId: z.string().uuid('Vui lòng chọn thiết bị cần thay thế.'),
      })
      .strict()
      .parse(body);
    return this.auth.replaceDeviceInChallenge(id, input.revokeDeviceId, req, res);
  }

  @Post('challenges/:challengeId/confirm-takeover')
  @Throttle({ default: { limit: 15, ttl: 60_000 } })
  confirmTakeover(
    @Param('challengeId') challengeId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const id = z.string().uuid('Mã phiên xác minh không hợp lệ.').parse(challengeId);
    return this.auth.confirmTakeoverInChallenge(id, req, res);
  }

  @Post('challenges/:challengeId/request-exam-transfer')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  requestExamTransfer(
    @Param('challengeId') challengeId: string,
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const id = z.string().uuid('Mã phiên xác minh không hợp lệ.').parse(challengeId);
    const input = z
      .object({
        reason: z.string().trim().max(400).optional(),
      })
      .strict()
      .parse(body ?? {});
    return this.auth.requestExamTransferInChallenge(id, input.reason ?? '', req, res);
  }

  @Post('challenges/:challengeId/mfa')
  @Throttle({ default: { limit: 15, ttl: 60_000 } })
  verifyChallengeMfa(
    @Param('challengeId') challengeId: string,
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const id = z.string().uuid('Mã phiên xác minh không hợp lệ.').parse(challengeId);
    const input = z
      .object({
        method: z.enum(['TOTP', 'RECOVERY_CODE', 'WEBAUTHN']),
        code: z.string().trim().max(64).optional(),
        credentialId: z.string().trim().max(512).optional(),
        clientDataJSON: z.string().trim().max(4096).optional(),
        authenticatorData: z.string().trim().max(4096).optional(),
        signature: z.string().trim().max(1024).optional(),
      })
      .strict()
      .parse(body);
    return this.auth.verifyChallengeMfa(id, input, req, res);
  }

  @Post('challenges/:challengeId/complete')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  completeChallenge(
    @Param('challengeId') challengeId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const id = z.string().uuid('Mã phiên xác minh không hợp lệ.').parse(challengeId);
    return this.auth.completeChallenge(id, req, res);
  }

  @Post('challenges/:challengeId/cancel')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  cancelChallenge(
    @Param('challengeId') challengeId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const id = z.string().uuid('Mã phiên xác minh không hợp lệ.').parse(challengeId);
    return this.auth.cancelChallenge(id, req, res);
  }

  // =========================================================================
  // Admin / Staff MFA, Passkeys & Step-Up Authentication
  // =========================================================================

  @Get('mfa/status')
  @UseGuards(AuthGuard)
  mfaStatus(@Req() req: AuthRequest) {
    return this.auth.getMfaStatus(req);
  }

  @Post('mfa/totp/setup')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseGuards(AuthGuard)
  mfaTotpSetup(@Req() req: AuthRequest) {
    return this.auth.setupTotp(req);
  }

  @Post('mfa/totp/confirm')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseGuards(AuthGuard)
  mfaTotpConfirm(@Req() req: AuthRequest, @Body() body: unknown) {
    const input = z
      .object({
        code: z.string().trim().min(6, 'Nhập mã xác thực 6 chữ số.').max(12),
      })
      .strict()
      .parse(body);
    return this.auth.confirmTotp(req, input.code);
  }

  @Post('mfa/disable')
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @UseGuards(AuthGuard)
  mfaDisable(@Req() req: AuthRequest, @Body() body: unknown) {
    const input = z
      .object({
        currentPassword: z.string().min(1).max(200),
        code: z.string().trim().min(6).max(32),
      })
      .strict()
      .parse(body);
    return this.auth.disableMfa(req, input.currentPassword, input.code);
  }

  @Post('mfa/recovery-codes/regenerate')
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @UseGuards(AuthGuard)
  mfaRegenerateRecoveryCodes(@Req() req: AuthRequest) {
    return this.auth.regenerateRecoveryCodes(req);
  }

  @Post('mfa/webauthn/register-options')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseGuards(AuthGuard)
  webauthnRegisterOptions(@Req() req: AuthRequest) {
    return this.auth.createWebAuthnRegistrationOptions(req);
  }

  @Post('mfa/webauthn/register-verify')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseGuards(AuthGuard)
  webauthnRegisterVerify(@Req() req: AuthRequest, @Body() body: unknown) {
    const input = z
      .object({
        clientDataJSON: z.string().trim().min(16).max(4096),
        attestationObject: z.string().trim().min(16).max(16_384),
        label: z.string().trim().max(120).optional(),
        transports: z.array(z.string().trim().max(32)).max(8).optional(),
      })
      .strict()
      .parse(body);
    return this.auth.verifyWebAuthnRegistrationForUser(req, input);
  }

  @Delete('mfa/webauthn/:credentialId')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseGuards(AuthGuard)
  deleteWebAuthnPasskey(@Req() req: AuthRequest, @Param('credentialId') credentialId: string) {
    const safeId = z.string().trim().min(1).max(512).parse(credentialId);
    return this.auth.deleteWebAuthnPasskey(req, safeId);
  }

  @Post('mfa/step-up/webauthn-options')
  @Throttle({ default: { limit: 15, ttl: 60_000 } })
  @UseGuards(AuthGuard)
  stepUpWebAuthnOptions(@Req() req: AuthRequest) {
    return this.auth.createStepUpWebAuthnOptions(req);
  }

  @Post('mfa/step-up')
  @Throttle({ default: { limit: 12, ttl: 60_000 } })
  @UseGuards(AuthGuard)
  stepUp(@Req() req: AuthRequest, @Body() body: unknown) {
    const input = z
      .object({
        method: z.enum(['TOTP', 'RECOVERY_CODE', 'WEBAUTHN', 'PASSWORD']),
        code: z.string().trim().max(64).optional(),
        password: z.string().max(200).optional(),
        credentialId: z.string().trim().max(512).optional(),
        clientDataJSON: z.string().trim().max(4096).optional(),
        authenticatorData: z.string().trim().max(4096).optional(),
        signature: z.string().trim().max(1024).optional(),
      })
      .strict()
      .parse(body);
    return this.auth.verifyStepUp(req, input);
  }

  @Get('maintenance')
  async getMaintenance() {
    const enabled = await this.auth.getMaintenanceMode();
    return { enabled };
  }

  @Post('maintenance')
  @UseGuards(AuthGuard)
  async setMaintenance(@Req() req: AuthRequest, @Body() body: unknown) {
    if (!req.user.roles.includes('ADMIN')) {
      throw new ForbiddenException('Chỉ Quản trị viên mới có quyền bật/tắt chế độ bảo trì.');
    }
    const input = z.object({ enabled: z.boolean() }).strict().parse(body);
    return this.auth.setMaintenanceMode(input.enabled, {
      id: req.user.id,
      fullName: req.user.fullName,
      username: req.user.username,
    });
  }
}
