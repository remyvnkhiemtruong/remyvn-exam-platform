import {
  ForbiddenException,
  Inject,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { AuthService, type AuthRequest } from '../auth/auth.service.ts';

@Injectable()
export class AdminGuard implements CanActivate {
  constructor(@Inject(AuthService) private auth: AuthService) {}

  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<AuthRequest>();
    await this.auth.authenticate(req);
    const roles = req.user?.roles ?? [];
    if (!roles.includes('ADMIN') && !roles.includes('TEACHER')) {
      throw new ForbiddenException('Chỉ quản trị viên hoặc giáo viên mới có quyền truy cập.');
    }
    return true;
  }
}
