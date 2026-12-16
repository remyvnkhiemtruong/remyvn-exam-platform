import { randomInt, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { DbService } from '../common/db.service.ts';
import { digest, hashPassword, token, verifyPassword } from '../common/security.ts';
import type { User } from '../../../../packages/types/src/index.ts';

export type AuthRequest = Request & { user: User; sessionId: string; csrfToken: string };

const MAX_SESSION_AGE_MS = 7 * 24 * 3600 * 1000;
const LOGIN_LOCK_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 8;
const MAX_TRACKED_ACCOUNTS = 10_000;

function isGoogleOAuthConfigured(): boolean {
  return Boolean(process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim());
}

export function publicUser(u: {
  id: string;
  username: string;
  fullName: string;
  roles: string[];
  examAccess?: boolean;
  accessScope?: 'FULL' | 'CLASS_ONLY' | 'NONE';
  enrolledClassCount?: number;
  mustChangePassword?: boolean;
  mustLinkGoogle?: boolean;
  googleLinked?: boolean;
  googleEmail?: string | null;
  googleAccountId?: string | null;
  grade?: number | null;
  className?: string | null;
  dateOfBirth?: string | null;
  phone?: string | null;
  email?: string | null;
  schoolName?: string | null;
}): User {
  const isStaff = u.roles.includes('ADMIN') || u.roles.includes('TEACHER');
  const linked = u.googleLinked ?? Boolean(u.googleAccountId);
  const mustLink =
    u.mustLinkGoogle ?? (!isStaff && !linked && isGoogleOAuthConfigured());
  return {
    id: u.id,
    username: u.username,
    fullName: u.fullName,
    roles: u.roles,
    examAccess: u.examAccess ?? false,
    ...(u.accessScope !== undefined ? { accessScope: u.accessScope } : {}),
    ...(u.enrolledClassCount !== undefined ? { enrolledClassCount: u.enrolledClassCount } : {}),
    mustChangePassword: u.mustChangePassword ?? false,
    mustLinkGoogle: mustLink,
    googleLinked: linked,
    googleEmail: u.googleEmail ?? null,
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
  private failedLogins = new Map<string, { count: number; lockedUntil: number; lastAt: number }>();

  constructor(@Inject(DbService) private db: DbService) {}

  private cookieBaseOptions(path = '/') {
    return {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax' as const,
      path,
    };
  }

  private async enrichUser(u: {
    id: string;
    username: string;
    fullName: string;
    roles: string[];
    examAccess: boolean;
    mustChangePassword: boolean;
    googleAccountId?: string | null;
    googleEmail?: string | null;
    grade: number | null;
    className: string | null;
    dateOfBirth: string | null;
    phone: string | null;
    email: string | null;
    schoolName: string | null;
  }): Promise<User> {
    const isStaff = u.roles.includes('ADMIN') || u.roles.includes('TEACHER');
    if (isStaff) {
      return publicUser({ ...u, accessScope: 'FULL', enrolledClassCount: 0 });
    }
    const enrolledClassCount = await this.db.onlineClassMember.count({
      where: { userId: u.id, onlineClass: { published: true } },
    });
    let accessScope: 'FULL' | 'CLASS_ONLY' | 'NONE' = 'NONE';
    if (u.examAccess) {
      accessScope = 'FULL';
    } else if (enrolledClassCount > 0) {
      accessScope = 'CLASS_ONLY';
    } else {
      const grantOr: Array<Record<string, unknown>> = [{ userId: u.id }];
      if (u.grade != null) grantOr.push({ grade: u.grade });
      if (u.className?.trim()) {
        grantOr.push({ className: { equals: u.className.trim(), mode: 'insensitive' } });
      }
      const directGrant = await this.db.examAccessGrant.findFirst({
        where: { OR: grantOr },
        select: { id: true },
      });
      if (directGrant) accessScope = 'CLASS_ONLY';
    }
    return publicUser({ ...u, accessScope, enrolledClassCount });
  }

  private checkAccountLockout(key: string) {
    const now = Date.now();
    const rec = this.failedLogins.get(key);
    if (!rec) return;
    if (rec.lockedUntil > now) {
      const mins = Math.max(1, Math.ceil((rec.lockedUntil - now) / 60000));
      throw new HttpException(
        `Tài khoản tạm khóa do nhập sai mật khẩu nhiều lần. Vui lòng thử lại sau ${mins} phút.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (now - rec.lastAt > LOGIN_LOCK_WINDOW_MS) {
      this.failedLogins.delete(key);
    }
  }

  private recordLoginFailure(key: string) {
    const now = Date.now();
    if (this.failedLogins.size >= MAX_TRACKED_ACCOUNTS) {
      // Evict stale entries to keep memory strictly bounded
      for (const [k, v] of this.failedLogins) {
        if (now - v.lastAt > LOGIN_LOCK_WINDOW_MS && v.lockedUntil <= now) {
          this.failedLogins.delete(k);
        }
      }
      if (this.failedLogins.size >= MAX_TRACKED_ACCOUNTS) {
        const firstKey = this.failedLogins.keys().next().value;
        if (firstKey !== undefined) this.failedLogins.delete(firstKey);
      }
    }
    const prev = this.failedLogins.get(key);
    const nextCount = prev && now - prev.lastAt <= LOGIN_LOCK_WINDOW_MS ? prev.count + 1 : 1;
    this.failedLogins.set(key, {
      count: nextCount,
      lockedUntil: nextCount >= LOGIN_MAX_FAILURES ? now + LOGIN_LOCK_WINDOW_MS : 0,
      lastAt: now,
    });
  }

  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
    res: Response,
  ) {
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
    const raw = token();
    const csrf = token();
    const updated = await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
      const row = await tx.user.update({
        where: { id: userId },
        data: { passwordHash: nextHash, mustChangePassword: false },
      });
      // Revoke all pre-existing sessions and issue a fresh rotated session + CSRF token
      await tx.session.deleteMany({ where: { userId } });
      await tx.session.create({
        data: {
          userId,
          tokenHash: digest(raw),
          csrfToken: csrf,
          expiresAt: new Date(Date.now() + 12 * 3600000),
        },
      });
      await tx.auditLog.create({
        data: { userId, event: 'PASSWORD_CHANGED', resourceId: userId },
      });
      return row;
    });
    this.cookie(res, raw);
    return { user: await this.enrichUser(updated), csrfToken: csrf };
  }

  async login(username: string, password: string, req: Request, res: Response) {
    const lockKey = username.trim().toLowerCase();
    this.checkAccountLockout(lockKey);

    const user = await this.db.user.findUnique({ where: { username } });
    const valid = await verifyPassword(password, user?.passwordHash ?? (await this.dummyHash));
    if (!user?.active || !valid) {
      this.recordLoginFailure(lockKey);
      if (user) {
        await this.db.auditLog
          .create({ data: { userId: user.id, event: 'LOGIN_FAILED' } })
          .catch(() => {});
      }
      throw new UnauthorizedException('Tên đăng nhập hoặc mật khẩu chưa đúng.');
    }
    this.failedLogins.delete(lockKey);

    const priorCookie = typeof req.cookies?.exam_session === 'string' ? req.cookies.exam_session : '';
    const raw = token();
    const csrf = token();
    await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${user.id} FOR UPDATE`;
      if (priorCookie) {
        await tx.session.deleteMany({ where: { tokenHash: digest(priorCookie) } });
      }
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
    return { user: await this.enrichUser(user), csrfToken: csrf };
  }

  private cookie(res: Response, raw: string) {
    res.clearCookie('exam_session', this.cookieBaseOptions('/api'));
    res.cookie('exam_session', raw, {
      ...this.cookieBaseOptions('/'),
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
    ]);
    const normalizedPath = req.path.replace(/\/+$/, '').toLowerCase();
    if (session.user.mustChangePassword) {
      if (!allowedWhileMustChange.has(normalizedPath)) {
        throw new ForbiddenException(
          'Bạn bắt buộc phải đổi mật khẩu lần đầu trước khi sử dụng hệ thống.',
        );
      }
      return true;
    }
    const allowedWhileMustLinkGoogle = new Set([
      '/api/v1/auth/me',
      '/api/v1/auth/change-password',
      '/api/v1/auth/logout',
      '/api/v1/auth/refresh',
      '/api/v1/auth/google/link-url',
    ]);
    if (req.user.mustLinkGoogle && !allowedWhileMustLinkGoogle.has(normalizedPath)) {
      throw new ForbiddenException(
        'Bạn bắt buộc phải liên kết tài khoản Google trước khi sử dụng hệ thống.',
      );
    }
    return true;
  }

  async logout(req: AuthRequest, res: Response) {
    await this.db.session.deleteMany({ where: { id: req.sessionId } });
    res.clearCookie('exam_session', this.cookieBaseOptions('/'));
    res.clearCookie('exam_session', this.cookieBaseOptions('/api'));
    return { loggedOut: true };
  }

  async getEnrichedUser(userId: string): Promise<User> {
    const u = await this.db.user.findUnique({ where: { id: userId } });
    if (!u || !u.active) throw new UnauthorizedException('Phiên đăng nhập đã hết hạn.');
    return this.enrichUser(u);
  }

  async refresh(req: AuthRequest, res: Response) {
    const existing = await this.db.session.findUnique({
      where: { id: req.sessionId },
      select: { id: true, createdAt: true, expiresAt: true },
    });
    if (
      !existing ||
      existing.expiresAt.getTime() <= Date.now() ||
      Date.now() - existing.createdAt.getTime() > MAX_SESSION_AGE_MS
    ) {
      await this.db.session.deleteMany({ where: { id: req.sessionId } }).catch(() => {});
      res.clearCookie('exam_session', this.cookieBaseOptions('/'));
      throw new UnauthorizedException('Phiên đăng nhập đã hết hạn tối đa. Vui lòng đăng nhập lại.');
    }
    const raw = token();
    const csrf = token();
    const nextExpires = new Date(
      Math.min(Date.now() + 12 * 3600000, existing.createdAt.getTime() + MAX_SESSION_AGE_MS),
    );
    const updated = await this.db.session.updateMany({
      where: { id: req.sessionId, expiresAt: { gt: new Date() } },
      data: {
        tokenHash: digest(raw),
        csrfToken: csrf,
        expiresAt: nextExpires,
      },
    });
    if (updated.count === 0) {
      throw new UnauthorizedException('Phiên đăng nhập không còn hiệu lực.');
    }
    this.cookie(res, raw);
    const enriched = await this.getEnrichedUser(req.user.id);
    return { user: enriched, csrfToken: csrf };
  }

  async listPublicClasses() {
    const items = await this.db.onlineClass.findMany({
      where: { published: true },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        title: true,
        subjectName: true,
        teacherName: true,
      },
    });
    return { items };
  }

  async registerTempStudent(input: {
    fullName: string;
    className: string;
    onlineClassId: string;
  }) {
    const normalizeName = (s: string) =>
      s
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/gi, 'd')
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const normalizeClass = (s: string) =>
      s
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/gi, 'd')
        .trim()
        .toUpperCase()
        .replace(/^LOP\s*/i, '')
        .replace(/[\s-]+/g, '');

    const inputNameNorm = normalizeName(input.fullName);
    const inputClassNorm = normalizeClass(input.className);
    if (inputNameNorm.length < 2) {
      throw new BadRequestException('Vui lòng nhập họ và tên hợp lệ.');
    }
    if (inputClassNorm.length < 2) {
      throw new BadRequestException('Vui lòng nhập tên lớp hợp lệ (VD: 12A1).');
    }

    const onlineClass = await this.db.onlineClass.findFirst({
      where: { id: input.onlineClassId, published: true },
      select: { id: true, title: true, subjectName: true, teacherName: true },
    });
    if (!onlineClass) {
      throw new NotFoundException('Lớp học bạn chọn không tồn tại hoặc đang đóng.');
    }

    const parseGradeFromClass = (cls: string): number | null => {
      const m = /^(10|11|12)/.exec(cls);
      return m ? Number(m[1]) : null;
    };
    const buildUsernameBase = (fullName: string, cls: string) => {
      const clsSlug = cls.toLowerCase().replace(/[^a-z0-9]/g, '');
      const nameSlug = normalizeName(fullName).replace(/\s+/g, '');
      return `${clsSlug}.${nameSlug}`.slice(0, 40);
    };
    const generateTempPassword = () => {
      const letters = 'abcdefghjkmnpqrstuvwxyz';
      const uppers = 'ABCDEFGHJKMNPQRSTUVWXYZ';
      const digits = '23456789';
      let pw = uppers[randomInt(uppers.length)]!;
      for (let i = 0; i < 3; i++) pw += letters[randomInt(letters.length)]!;
      for (let i = 0; i < 4; i++) pw += digits[randomInt(digits.length)]!;
      return pw;
    };

    // 1. Primary lookup: StudentRoster table (stores ONLY Tên + Lớp for lookup)
    const rosterEntry = await this.db.studentRoster.findUnique({
      where: {
        normalizedName_normalizedClass: {
          normalizedName: inputNameNorm,
          normalizedClass: inputClassNorm,
        },
      },
    });

    const plainPassword = generateTempPassword();
    const passwordHash = await hashPassword(plainPassword);

    if (rosterEntry) {
      if (rosterEntry.claimedUserId) {
        const existingUser = await this.db.user.findUnique({
          where: { id: rosterEntry.claimedUserId },
          select: {
            id: true,
            username: true,
            fullName: true,
            className: true,
            grade: true,
            active: true,
            mustChangePassword: true,
            googleAccountId: true,
          },
        });
        if (!existingUser || !existingUser.active) {
          throw new NotFoundException('Không tìm thấy tài khoản tương ứng. Vui lòng liên hệ giáo viên.');
        }
        if (!existingUser.mustChangePassword || existingUser.googleAccountId) {
          throw new ConflictException(
            'Tài khoản của bạn đã được kích hoạt trước đó. Vui lòng đăng nhập bằng mật khẩu của bạn hoặc liên hệ giáo viên nếu quên mật khẩu.',
          );
        }
        await this.db.$transaction(async (tx) => {
          const updated = await tx.user.updateMany({
            where: { id: existingUser.id, active: true, mustChangePassword: true, googleAccountId: null },
            data: { passwordHash, mustChangePassword: true },
          });
          if (updated.count === 0) {
            throw new ConflictException(
              'Tài khoản của bạn đã được kích hoạt trước đó. Vui lòng đăng nhập bằng mật khẩu của bạn hoặc liên hệ giáo viên nếu quên mật khẩu.',
            );
          }
          const alreadyMember = await tx.onlineClassMember.findUnique({
            where: { classId_userId: { classId: onlineClass.id, userId: existingUser.id } },
            select: { id: true },
          });
          if (!alreadyMember) {
            await tx.classEnrollmentRequest.upsert({
              where: { userId_classId: { userId: existingUser.id, classId: onlineClass.id } },
              create: { userId: existingUser.id, classId: onlineClass.id, status: 'PENDING' },
              update: { status: 'PENDING', reviewedById: null, reviewedAt: null },
            });
          }
          await tx.session.deleteMany({ where: { userId: existingUser.id } });
          await tx.auditLog.create({
            data: {
              userId: existingUser.id,
              event: 'TEMP_PASSWORD_ISSUED',
              resourceId: onlineClass.id,
              metadata: {
                username: existingUser.username,
                fullName: existingUser.fullName,
                className: existingUser.className,
                classTitle: onlineClass.title,
              },
            },
          });
        });
        return {
          username: existingUser.username,
          password: plainPassword,
          fullName: existingUser.fullName,
          className: existingUser.className ?? inputClassNorm,
          grade: existingUser.grade,
          onlineClass,
          enrollmentPending: true,
        };
      }

      // Unclaimed roster entry -> auto-create username + password + PENDING enrollment request (requires Admin approval)
      const baseUsername = buildUsernameBase(rosterEntry.fullName, rosterEntry.className);
      let candidateUsername = baseUsername;
      let suffix = 2;
      while (
        await this.db.user.findUnique({ where: { username: candidateUsername }, select: { id: true } })
      ) {
        candidateUsername = `${baseUsername}${suffix++}`;
      }
      const resolvedGrade = rosterEntry.grade ?? parseGradeFromClass(rosterEntry.className);

      const created = await this.db.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            username: candidateUsername,
            fullName: rosterEntry.fullName,
            passwordHash,
            roles: ['STUDENT'],
            active: true,
            mustChangePassword: true,
            examAccess: false,
            className: rosterEntry.className,
            grade: resolvedGrade,
          },
        });
        const claimed = await tx.studentRoster.updateMany({
          where: { id: rosterEntry.id, claimedUserId: null },
          data: { claimedUserId: user.id },
        });
        if (claimed.count === 0) {
          throw new ConflictException('Tài khoản của bạn đã được đăng ký trước đó.');
        }
        await tx.classEnrollmentRequest.create({
          data: {
            userId: user.id,
            classId: onlineClass.id,
            status: 'PENDING',
          },
        });
        const admins = await tx.user.findMany({
          where: { active: true, roles: { has: 'ADMIN' } },
          select: { id: true },
        });
        if (admins.length > 0) {
          await tx.notification.createMany({
            data: admins.map((a) => ({
              userId: a.id,
              type: 'SYSTEM',
              title: `Yêu cầu duyệt vào lớp: ${user.fullName} (${user.className ?? ''})`,
              body: `Tài khoản ${user.username} vừa đăng ký vào ${onlineClass.title}. Chờ học sinh liên kết Google và quản trị viên duyệt.`,
              href: '/admin',
            })),
          });
        }
        await tx.auditLog.create({
          data: {
            userId: user.id,
            event: 'SELF_REGISTER_ROSTER',
            resourceId: onlineClass.id,
            metadata: {
              username: user.username,
              fullName: user.fullName,
              className: user.className,
              classTitle: onlineClass.title,
            },
          },
        });
        return user;
      });

      return {
        username: created.username,
        password: plainPassword,
        fullName: created.fullName,
        className: created.className ?? inputClassNorm,
        grade: created.grade,
        onlineClass,
        enrollmentPending: true,
      };
    }

    // 2. Fallback: existing unclaimed student already in User table (e.g., pre-enrolled class students)
    const students = await this.db.user.findMany({
      where: {
        active: true,
        roles: { has: 'STUDENT' },
        NOT: { roles: { hasSome: ['ADMIN', 'TEACHER'] } },
      },
      select: {
        id: true,
        username: true,
        fullName: true,
        className: true,
        grade: true,
        active: true,
        roles: true,
        mustChangePassword: true,
        googleAccountId: true,
      },
    });

    const matches = students.filter((u) => {
      const uName = normalizeName(u.fullName);
      const uClass = normalizeClass(u.className ?? '');
      return uName === inputNameNorm && uClass === inputClassNorm;
    });

    if (matches.length === 0) {
      throw new NotFoundException(
        `Không tìm thấy học sinh "${input.fullName.trim()}" lớp ${inputClassNorm} trong danh sách tra cứu. Vui lòng kiểm tra lại họ tên, lớp hoặc liên hệ giáo viên.`,
      );
    }

    if (matches.length > 1) {
      throw new ConflictException(
        'Có nhiều hơn một học sinh trùng họ tên và lớp trong danh sách. Vui lòng liên hệ giáo viên để được cấp tài khoản trực tiếp.',
      );
    }

    const target = matches[0]!;

    if (!target.mustChangePassword || target.googleAccountId) {
      throw new ConflictException(
        'Tài khoản của bạn đã được kích hoạt trước đó. Vui lòng đăng nhập bằng mật khẩu của bạn hoặc liên hệ giáo viên nếu quên mật khẩu.',
      );
    }

    await this.db.$transaction(async (tx) => {
      const updated = await tx.user.updateMany({
        where: { id: target.id, active: true, mustChangePassword: true, googleAccountId: null },
        data: { passwordHash, mustChangePassword: true },
      });
      if (updated.count === 0) {
        throw new ConflictException(
          'Tài khoản của bạn đã được kích hoạt trước đó. Vui lòng đăng nhập bằng mật khẩu của bạn hoặc liên hệ giáo viên nếu quên mật khẩu.',
        );
      }
      const alreadyMember = await tx.onlineClassMember.findUnique({
        where: { classId_userId: { classId: onlineClass.id, userId: target.id } },
        select: { id: true },
      });
      if (!alreadyMember) {
        await tx.classEnrollmentRequest.upsert({
          where: { userId_classId: { userId: target.id, classId: onlineClass.id } },
          create: { userId: target.id, classId: onlineClass.id, status: 'PENDING' },
          update: { status: 'PENDING', reviewedById: null, reviewedAt: null },
        });
      }
      await tx.session.deleteMany({ where: { userId: target.id } });
      await tx.auditLog.create({
        data: {
          userId: target.id,
          event: 'TEMP_PASSWORD_ISSUED',
          resourceId: onlineClass.id,
          metadata: {
            username: target.username,
            fullName: target.fullName,
            className: target.className,
            classTitle: onlineClass.title,
          },
        },
      });
    });

    return {
      username: target.username,
      password: plainPassword,
      fullName: target.fullName,
      className: target.className ?? inputClassNorm,
      grade: target.grade,
      onlineClass,
    };
  }
}
