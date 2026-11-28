import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { AuthService, type AuthRequest } from './auth.service.ts';
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(@Inject(AuthService) private auth: AuthService) {}
  canActivate(context: ExecutionContext) {
    return this.auth.authenticate(context.switchToHttp().getRequest<AuthRequest>());
  }
}
