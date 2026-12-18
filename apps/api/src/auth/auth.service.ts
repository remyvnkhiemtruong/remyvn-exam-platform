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
import type { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';
import { DbService } from '../common/db.service.ts';
import {
  normalizeRosterClass,
  normalizeRosterName,
  parseGradeFromClass,
} from '../common/roster-normalize.ts';
import { digest, hashPassword, token, verifyPassword } from '../common/security.ts';
import type {
  StudentEnrollmentRequestSummary,
  User,
} from '../../../../packages/types/src/index.ts';

export type AuthRequest = Request & { user: User; sessionId: string; csrfToken: string };

const MAX_SESSION_AGE_MS = 7 * 24 * 3600 * 1000;
const LOGIN_LOCK_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 8;
const MAX_TRACKED_ACCOUNTS = 10_000;

function isGoogleOAuthConfigured(): boolean {
  return Boolean(process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim());
}

function isMaintenanceMode(): boolean {
  return process.env.MAINTENANCE_MODE?.trim().toLowerCase() === 'true';
}

function isUsernameUniqueConflict(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; meta?: { target?: unknown } };
  if (e.code !== 'P2002') return false;
  const target = e.meta?.target;
  if (Array.isArray(target)) return target.includes('username');
  if (typeof target === 'string') return target.toLowerCase().includes('username');
  return false;
}

export function publicUser(u: {
  id: string;
  username: string;
  fullName: string;
  roles: string[];
  examAccess?: boolean;
  accessScope?: 'FULL' | 'CLASS_ONLY' | 'NONE';
  enrolledClassCount?: number;
  hasOnlineClassAccess?: boolean;
  enrollmentRequests?: StudentEnrollmentRequestSummary[];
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
    ...(u.hasOnlineClassAccess !== undefined
      ? { hasOnlineClassAccess: u.hasOnlineClassAccess }
      : {}),
    ...(u.enrollmentRequests !== undefined ? { enrollmentRequests: u.enrollmentRequests } : {}),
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
      return publicUser({
        ...u,
        accessScope: 'FULL',
        enrolledClassCount: 0,
        hasOnlineClassAccess: true,
        enrollmentRequests: [],
      });
    }
    const [enrolledClassCount, rawRequests] = await Promise.all([
      this.db.onlineClassMember.count({
        where: { userId: u.id, onlineClass: { published: true } },
      }),
      this.db.classEnrollmentRequest.findMany({
        where: { userId: u.id },
        orderBy: { updatedAt: 'desc' },
        take: 10,
        select: {
          id: true,
          classId: true,
          status: true,
          note: true,
          createdAt: true,
          reviewedAt: true,
          onlineClass: {
            select: { id: true, title: true, subjectName: true, teacherName: true },
          },
        },
      }),
    ]);
    const enrollmentRequests: StudentEnrollmentRequestSummary[] = rawRequests.map((r) => ({
      id: r.id,
      classId: r.classId,
      status: r.status as 'PENDING' | 'APPROVED' | 'REJECTED',
      note: r.note,
      createdAt: r.createdAt.toISOString(),
      reviewedAt: r.reviewedAt?.toISOString() ?? null,
      onlineClass: r.onlineClass,
    }));

    let accessScope: 'FULL' | 'CLASS_ONLY' | 'NONE' = 'NONE';
    if (u.examAccess) {
      accessScope = 'FULL';
    } else if (enrolledClassCount > 0) {
      accessScope = 'CLASS_ONLY';
    } else {
      // Only honor explicit userId grants when student has neither examAccess nor any enrolled class.
      // Grade/className-level grants require u.examAccess || enrolledClassCount > 0.
      const directGrant = await this.db.examAccessGrant.findFirst({
        where: { userId: u.id },
        select: { id: true },
      });
      if (directGrant) accessScope = 'CLASS_ONLY';
    }

    let hasOnlineClassAccess = enrolledClassCount > 0;
    if (!hasOnlineClassAccess && u.examAccess) {
      const classOr: Prisma.OnlineClassWhereInput[] = [{ accessMode: { not: 'RESTRICTED' } }];
      if (u.grade != null) {
        classOr.push({ accessMode: 'RESTRICTED', allowedGrades: { has: u.grade } });
      }
      const trimmedClass = u.className?.trim();
      if (trimmedClass) {
        const upperClass = trimmedClass.toUpperCase();
        classOr.push({ accessMode: 'RESTRICTED', allowedClasses: { has: upperClass } });
        if (upperClass !== trimmedClass) {
          classOr.push({ accessMode: 'RESTRICTED', allowedClasses: { has: trimmedClass } });
        }
      }
      const accessibleClassCount = await this.db.onlineClass.count({
        where: { published: true, OR: classOr },
      });
      hasOnlineClassAccess = accessibleClassCount > 0;
    }

    return publicUser({
      ...u,
      accessScope,
      enrolledClassCount,
      hasOnlineClassAccess,
      enrollmentRequests,
    });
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
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('user:' || ${userId}, 0))`;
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
    const trimmed = username.trim();
    const clientIp = (req.ip || req.socket?.remoteAddress || 'unknown').trim();
    const lockKey = `${clientIp}:${trimmed.toLowerCase()}`;
    this.checkAccountLockout(lockKey);

    const user = await this.db.user.findFirst({
      where: { username: { equals: trimmed, mode: 'insensitive' } },
    });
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

    const isStaff = user.roles.includes('ADMIN') || user.roles.includes('TEACHER');
    if (isMaintenanceMode() && !isStaff) {
      throw new HttpException(
        'Hệ thống đang thực hiện cập nhật. Tạm thời khóa đăng nhập dành cho học sinh, vui lòng quay lại sau.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    const priorCookie = typeof req.cookies?.exam_session === 'string' ? req.cookies.exam_session : '';
    const raw = token();
    const csrf = token();
    await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('user:' || ${user.id}, 0))`;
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
    const normalizedPath = req.path.replace(/\/+$/, '').toLowerCase();
    const isStaff =
      session.user.roles.includes('ADMIN') || session.user.roles.includes('TEACHER');
    if (isMaintenanceMode() && !isStaff && normalizedPath !== '/api/v1/auth/logout') {
      throw new HttpException(
        'Hệ thống đang thực hiện cập nhật. Tạm thời tạm ngưng truy cập dành cho học sinh, vui lòng quay lại sau.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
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
    res.clearCookie('google_oauth_nonce', this.cookieBaseOptions('/api/v1/admin/google/callback'));
    res.clearCookie('google_oauth_nonce', this.cookieBaseOptions('/'));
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
      res.clearCookie('exam_session', this.cookieBaseOptions('/api'));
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
      res.clearCookie('exam_session', this.cookieBaseOptions('/'));
      res.clearCookie('exam_session', this.cookieBaseOptions('/api'));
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

  private async notifyEnrollmentReviewers(
    tx: Prisma.TransactionClient,
    params: {
      classId: string;
      studentFullName: string;
      studentClassName: string | null | undefined;
      body: string;
    },
  ) {
    const [admins, classTeachers] = await Promise.all([
      tx.user.findMany({
        where: { active: true, roles: { has: 'ADMIN' } },
        select: { id: true },
      }),
      tx.onlineClassTeacher.findMany({
        where: { classId: params.classId, user: { active: true } },
        select: { userId: true },
      }),
    ]);
    const recipientIds = Array.from(
      new Set([...admins.map((a) => a.id), ...classTeachers.map((t) => t.userId)]),
    );
    if (recipientIds.length > 0) {
      await tx.notification.createMany({
        data: recipientIds.map((recipientId) => ({
          userId: recipientId,
          type: 'SYSTEM',
          title: `Yêu cầu duyệt vào lớp: ${params.studentFullName} (${params.studentClassName ?? ''})`,
          body: params.body,
          href: '/admin?tab=users',
        })),
      });
    }
  }

  async requestClassEnrollment(userId: string, onlineClassId: string) {
    const user = await this.db.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        username: true,
        fullName: true,
        className: true,
        active: true,
        roles: true,
      },
    });
    if (!user || !user.active) {
      throw new UnauthorizedException('Phiên đăng nhập đã hết hạn.');
    }
    if (user.roles.includes('ADMIN') || user.roles.includes('TEACHER')) {
      throw new ForbiddenException(
        'Tài khoản quản trị hoặc giáo viên không cần gửi yêu cầu tham gia lớp.',
      );
    }
    const onlineClass = await this.db.onlineClass.findFirst({
      where: { id: onlineClassId, published: true },
      select: { id: true, title: true, subjectName: true, teacherName: true },
    });
    if (!onlineClass) {
      throw new NotFoundException('Lớp học bạn chọn không tồn tại hoặc đang đóng.');
    }

    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('user:' || ${userId}, 0))`;

      const existingMember = await tx.onlineClassMember.findUnique({
        where: { classId_userId: { classId: onlineClass.id, userId: user.id } },
        select: { id: true },
      });
      if (existingMember) {
        return {
          status: 'ALREADY_MEMBER' as const,
          alreadyMember: true,
          alreadyPending: false,
          onlineClass,
        };
      }

      const existingRequest = await tx.classEnrollmentRequest.findUnique({
        where: { userId_classId: { userId: user.id, classId: onlineClass.id } },
        select: {
          id: true,
          classId: true,
          status: true,
          note: true,
          createdAt: true,
          reviewedAt: true,
        },
      });
      if (existingRequest?.status === 'PENDING') {
        return {
          status: 'PENDING' as const,
          alreadyMember: false,
          alreadyPending: true,
          onlineClass,
          request: {
            id: existingRequest.id,
            classId: existingRequest.classId,
            status: 'PENDING' as const,
            note: existingRequest.note,
            createdAt: existingRequest.createdAt.toISOString(),
            reviewedAt: existingRequest.reviewedAt?.toISOString() ?? null,
            onlineClass,
          },
        };
      }

      const now = new Date();
      const reqRow = await tx.classEnrollmentRequest.upsert({
        where: { userId_classId: { userId: user.id, classId: onlineClass.id } },
        create: { userId: user.id, classId: onlineClass.id, status: 'PENDING', createdAt: now },
        update: {
          status: 'PENDING',
          note: '',
          reviewedById: null,
          reviewedAt: null,
          createdAt: now,
        },
      });

      await this.notifyEnrollmentReviewers(tx, {
        classId: onlineClass.id,
        studentFullName: user.fullName,
        studentClassName: user.className,
        body: `Tài khoản ${user.username} vừa gửi yêu cầu tham gia ${onlineClass.title}.`,
      });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          event: 'STUDENT_ENROLLMENT_REQUESTED',
          resourceId: onlineClass.id,
          metadata: {
            requestId: reqRow.id,
            username: user.username,
            fullName: user.fullName,
            className: user.className,
            classTitle: onlineClass.title,
          },
        },
      });

      return {
        status: 'PENDING' as const,
        alreadyMember: false,
        alreadyPending: false,
        onlineClass,
        request: {
          id: reqRow.id,
          classId: reqRow.classId,
          status: 'PENDING' as const,
          note: reqRow.note,
          createdAt: reqRow.createdAt.toISOString(),
          reviewedAt: reqRow.reviewedAt?.toISOString() ?? null,
          onlineClass,
        },
      };
    });
  }

  async registerTempStudent(input: {
    fullName: string;
    className: string;
    onlineClassId: string;
  }) {
    if (isMaintenanceMode()) {
      throw new HttpException(
        'Hệ thống đang thực hiện cập nhật. Tạm thời tạm ngưng cấp tài khoản học sinh, vui lòng quay lại sau.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    const inputNameNorm = normalizeRosterName(input.fullName);
    const inputClassNorm = normalizeRosterClass(input.className);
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

    const buildUsernameBase = (fullName: string, cls: string) => {
      const clsSlug = normalizeRosterClass(cls).toLowerCase();
      const nameSlug = normalizeRosterName(fullName).replace(/\s+/g, '');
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

    // Authoritative lookup: StudentRoster table (stores Tên + Lớp for lookup)
    const rosterEntry = await this.db.studentRoster.findUnique({
      where: {
        normalizedName_normalizedClass: {
          normalizedName: inputNameNorm,
          normalizedClass: inputClassNorm,
        },
      },
    });
    if (!rosterEntry) {
      throw new NotFoundException(
        `Không tìm thấy học sinh "${input.fullName.trim()}" lớp ${inputClassNorm} trong danh sách tra cứu. Vui lòng kiểm tra lại họ tên, lớp hoặc liên hệ giáo viên.`,
      );
    }

    // Branch B: Claimed roster entry -> allow re-issue ONLY if still strictly unactivated & un-enrolled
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
          examAccess: true,
          _count: { select: { classMemberships: true } },
        },
      });
      if (!existingUser || !existingUser.active) {
        throw new NotFoundException('Không tìm thấy tài khoản tương ứng. Vui lòng liên hệ giáo viên.');
      }
      if (
        !existingUser.mustChangePassword ||
        existingUser.googleAccountId ||
        existingUser.examAccess ||
        existingUser._count.classMemberships > 0
      ) {
        throw new ConflictException(
          'Tài khoản của bạn đã được kích hoạt trước đó. Vui lòng đăng nhập bằng mật khẩu của bạn hoặc liên hệ giáo viên nếu quên mật khẩu.',
        );
      }

      const existingRequest = await this.db.classEnrollmentRequest.findUnique({
        where: { userId_classId: { userId: existingUser.id, classId: onlineClass.id } },
        select: { id: true, status: true },
      });
      if (existingRequest?.status === 'REJECTED') {
        throw new ConflictException(
          'Yêu cầu vào lớp này của bạn đã bị từ chối trước đó. Vui lòng liên hệ giáo viên hoặc quản trị viên để được hỗ trợ.',
        );
      }

      // Generate & hash temp password strictly AFTER eligibility checks succeed
      const plainPassword = generateTempPassword();
      const passwordHash = await hashPassword(plainPassword);

      const { alreadyMember } = await this.db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('user:' || ${existingUser.id}, 0))`;
        const memberCount = await tx.onlineClassMember.count({
          where: { userId: existingUser.id },
        });
        if (memberCount > 0) {
          throw new ConflictException(
            'Tài khoản của bạn đã được kích hoạt trước đó. Vui lòng đăng nhập bằng mật khẩu của bạn hoặc liên hệ giáo viên nếu quên mật khẩu.',
          );
        }
        const updated = await tx.user.updateMany({
          where: {
            id: existingUser.id,
            active: true,
            mustChangePassword: true,
            googleAccountId: null,
            examAccess: false,
          },
          data: { passwordHash, mustChangePassword: true },
        });
        if (updated.count === 0) {
          throw new ConflictException(
            'Tài khoản của bạn đã được kích hoạt trước đó. Vui lòng đăng nhập bằng mật khẩu của bạn hoặc liên hệ giáo viên nếu quên mật khẩu.',
          );
        }
        const membership = await tx.onlineClassMember.findUnique({
          where: { classId_userId: { classId: onlineClass.id, userId: existingUser.id } },
          select: { id: true },
        });
        if (!membership) {
          const currentReq = await tx.classEnrollmentRequest.findUnique({
            where: { userId_classId: { userId: existingUser.id, classId: onlineClass.id } },
            select: { id: true, status: true },
          });
          if (currentReq?.status === 'REJECTED') {
            throw new ConflictException(
              'Yêu cầu vào lớp này của bạn đã bị từ chối trước đó. Vui lòng liên hệ giáo viên hoặc quản trị viên để được hỗ trợ.',
            );
          }
          if (!currentReq) {
            await tx.classEnrollmentRequest.create({
              data: { userId: existingUser.id, classId: onlineClass.id, status: 'PENDING' },
            });
            await this.notifyEnrollmentReviewers(tx, {
              classId: onlineClass.id,
              studentFullName: existingUser.fullName,
              studentClassName: existingUser.className,
              body: `Tài khoản ${existingUser.username} vừa đăng ký vào ${onlineClass.title}. Chờ học sinh liên kết Google và quản trị viên duyệt.`,
            });
          } else if (currentReq.status === 'APPROVED') {
            await tx.classEnrollmentRequest.update({
              where: { id: currentReq.id },
              data: {
                status: 'PENDING',
                note: '',
                reviewedById: null,
                reviewedAt: null,
                createdAt: new Date(),
              },
            });
            await this.notifyEnrollmentReviewers(tx, {
              classId: onlineClass.id,
              studentFullName: existingUser.fullName,
              studentClassName: existingUser.className,
              body: `Tài khoản ${existingUser.username} vừa đăng ký vào ${onlineClass.title}. Chờ học sinh liên kết Google và quản trị viên duyệt.`,
            });
          }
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
        return { alreadyMember: Boolean(membership) };
      });

      return {
        username: existingUser.username,
        password: plainPassword,
        fullName: existingUser.fullName,
        className: existingUser.className ?? inputClassNorm,
        grade: existingUser.grade,
        onlineClass,
        enrollmentPending: !alreadyMember,
      };
    }

    // Branch A: Unclaimed roster entry -> hash password after lookup, then resolve username atomically in tx
    const plainPassword = generateTempPassword();
    const passwordHash = await hashPassword(plainPassword);
    const baseUsername = buildUsernameBase(rosterEntry.fullName, rosterEntry.className);
    const resolvedGrade = rosterEntry.grade ?? parseGradeFromClass(rosterEntry.className);

    let created: {
      username: string;
      fullName: string;
      className: string | null;
      grade: number | null;
    } | null = null;
    let lastAttemptedUsername = '';
    const maxAttempts = 5;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        created = await this.db.$transaction(async (tx) => {
          let candidateUsername = baseUsername;
          let suffix = 2;
          while (
            candidateUsername === lastAttemptedUsername ||
            (await tx.user.findFirst({
              where: { username: { equals: candidateUsername, mode: 'insensitive' } },
              select: { id: true },
            }))
          ) {
            candidateUsername = `${baseUsername}${suffix++}`;
          }
          lastAttemptedUsername = candidateUsername;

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
          await this.notifyEnrollmentReviewers(tx, {
            classId: onlineClass.id,
            studentFullName: user.fullName,
            studentClassName: user.className,
            body: `Tài khoản ${user.username} vừa đăng ký vào ${onlineClass.title}. Chờ học sinh liên kết Google và quản trị viên duyệt.`,
          });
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
        break;
      } catch (err) {
        if (isUsernameUniqueConflict(err) && attempt < maxAttempts - 1) {
          continue;
        }
        throw err;
      }
    }

    if (!created) {
      throw new ConflictException('Không thể khởi tạo tên đăng nhập duy nhất. Vui lòng thử lại.');
    }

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
}
