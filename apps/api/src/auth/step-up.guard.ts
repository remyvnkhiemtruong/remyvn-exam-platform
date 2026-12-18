import {
  ForbiddenException,
  Inject,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { AuthService, type AuthRequest } from './auth.service.ts';

/**
 * Guard protecting sensitive administrative actions (data export, policy changes,
 * device/MFA resets, exam transfer approvals). Verifies authenticated staff access
 * and enforces a fresh MFA step-up verification window for ADMIN accounts when
 * `ANTI_SHARE_ADMIN_MFA_ENABLED` is active or MFA is enrolled.
 */
@Injectable()
export class AdminStepUpGuard implements CanActivate {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthRequest>();
    if (!req.sessionId || !req.user) {
      await this.auth.authenticate(req);
    }
    const roles = req.user?.roles ?? [];
    if (!roles.includes('ADMIN') && !roles.includes('TEACHER')) {
      throw new ForbiddenException('Chỉ quản trị viên hoặc giáo viên mới có quyền truy cập.');
    }
    await this.auth.assertAdminStepUp(req);
    return true;
  }
}
