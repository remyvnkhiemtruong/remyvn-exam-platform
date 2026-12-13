import { timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  Inject,
  Injectable,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { DbService } from '../common/db.service.ts';
import { digest, hashPassword, token, verifyPassword } from '../common/security.ts';
import type { User } from '../../../../packages/types/src/index.ts';
export type AuthRequest = Request & { user: User; sessionId: string; csrfToken: string };
export function publicUser(u: {
  id: string;
  username: string;
  fullName: string;
  roles: string[];
  examAccess?: boolean;
  mustChangePassword?: boolean;
  grade?: number | null;
  className?: string | null;
  dateOfBirth?: string | null;
  phone?: string | null;
  email?: string | null;
  schoolName?: string | null;
}): User {
  return {
    id: u.id,
    username: u.username,
    fullName: u.fullName,
    roles: u.roles,
    examAccess: u.examAccess ?? false,
    mustChangePassword: u.mustChangePassword ?? false,
    grade: u.grade ?? null,
    className: u.className ?? null,
    dateOfBirth: u.dateOfBirth ?? null,
    phone: u.phone ?? null,
    email: u.email ?? null,
    schoolName: u.schoolName ?? null,
  };
}
@Injectable()
export class AuthService {
  private dummyHash: Promise<string> = hashPassword(token());
  constructor(@Inject(DbService) private db: DbService) {}
  async changePassword(userId: string, currentPassword: string, newPassword: string) {
    if (currentPassword === newPassword) {
      throw new BadRequestException('Mật khẩu mới phải khác mật khẩu hiện tại.');
    }
    const user = await this.db.user.findUnique({ where: { id: userId } });
    if (!user || !user.active) {
      throw new UnauthorizedException('Tài khoản không hợp lệ.');
    }
    const valid = await verifyPassword(currentPassword, user.passwordHash);
    if (!valid) {
      throw new BadRequestException('Mật khẩu hiện tại không chính xác.');
    }
    const nextHash = await hashPassword(newPassword);
    const updated = await this.db.$transaction(async (tx) => {
      const row = await tx.user.update({
        where: { id: userId },
        data: { passwordHash: nextHash, mustChangePassword: false },
      });
      await tx.auditLog.create({
        data: { userId, event: 'PASSWORD_CHANGED', resourceId: userId },
      });
      return row;
    });
    return { user: publicUser(updated) };
  }
  async login(username: string, password: string, res: Response) {
    const user = await this.db.user.findUnique({ where: { username } });
    const valid = await verifyPassword(password, user?.passwordHash ?? (await this.dummyHash));
    if (!user?.active || !valid)
      throw new UnauthorizedException('Tên đăng nhập hoặc mật khẩu chưa đúng.');
    const raw = token(),
      csrf = token();
    await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${user.id} FOR UPDATE`;
      await tx.session.deleteMany({ where: { userId: user.id } });
      await tx.session.create({
        data: {
          userId: user.id,
          tokenHash: digest(raw),
          csrfToken: csrf,
          expiresAt: new Date(Date.now() + 12 * 3600000),
        },
      });
      await tx.auditLog.create({ data: { userId: user.id, event: 'LOGIN' } });
    });
    this.cookie(res, raw);
    return { user: publicUser(user), csrfToken: csrf };
  }
  private cookie(res: Response, raw: string) {
    res.clearCookie('exam_session', { path: '/api' });
    res.cookie('exam_session', raw, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 12 * 3600000,
    });
  }
  async authenticate(req: AuthRequest) {
    const raw = typeof req.cookies?.exam_session === 'string' ? req.cookies.exam_session : '';
    if (!raw) throw new UnauthorizedException('Vui lòng đăng nhập bằng tài khoản được cấp.');
    const session = await this.db.session.findUnique({
      where: { tokenHash: digest(raw) },
      include: { user: true },
    });
    if (!session || session.expiresAt.getTime() <= Date.now() || !session.user.active)
      throw new UnauthorizedException('Phiên đăng nhập đã hết hạn.');
    req.user = publicUser(session.user);
    req.sessionId = session.id;
    req.csrfToken = session.csrfToken;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const provided = req.header('x-csrf-token') ?? '';
      const a = Buffer.from(provided);
      const b = Buffer.from(session.csrfToken);
      if (a.length !== b.length || !timingSafeEqual(a, b))
        throw new ForbiddenException('Phiên xác thực thao tác không hợp lệ.');
    }
    const allowedWhileMustChange = new Set([
      '/api/v1/auth/me',
      '/api/v1/auth/change-password',
      '/api/v1/auth/logout',
      '/api/v1/auth/refresh',
    ]);
    if (session.user.mustChangePassword && !allowedWhileMustChange.has(req.path)) {
      throw new ForbiddenException(
        'Bạn bắt buộc phải đổi mật khẩu lần đầu trước khi sử dụng hệ thống.',
      );
    }
    return true;
  }
  async logout(req: AuthRequest, res: Response) {
    await this.db.session.deleteMany({ where: { id: req.sessionId } });
    res.clearCookie('exam_session', { path: '/' });
    res.clearCookie('exam_session', { path: '/api' });
    return { loggedOut: true };
  }
  async refresh(req: AuthRequest, res: Response) {
    const raw = token(),
      csrf = token();
    await this.db.session.update({
      where: { id: req.sessionId },
      data: {
        tokenHash: digest(raw),
        csrfToken: csrf,
        expiresAt: new Date(Date.now() + 12 * 3600000),
      },
    });
    this.cookie(res, raw);
    return { user: req.user, csrfToken: csrf };
  }
}
