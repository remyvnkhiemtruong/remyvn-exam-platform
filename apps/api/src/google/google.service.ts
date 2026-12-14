import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { DbService } from '../common/db.service.ts';
import {
  computeAttendanceStatus,
  computeMergedDurationSeconds,
  matchMeetParticipantToStudent,
  normalizeVietnameseName,
  type ClassStudentCandidate,
  type TimeInterval,
} from './attendance-utils.ts';

const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/meetings.space.created',
  'https://www.googleapis.com/auth/meetings.space.settings',
  'https://www.googleapis.com/auth/meetings.space.readonly',
].join(' ');

const OAUTH_STATE_COOKIE = 'google_oauth_nonce';
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 200;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_AUTO_MEET_ATTEMPTS = 6;
const MAX_AUTO_DRIVE_ATTEMPTS = 8;

function getGoogleConfig() {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim() || '';
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim() || '';
  const redirectUri =
    process.env.GOOGLE_REDIRECT_URI?.trim() ||
    'https://thi.tmkhiem.id.vn/api/v1/admin/google/callback';
  const webOrigin = (process.env.WEB_ORIGIN || 'https://thi.tmkhiem.id.vn')
    .split(',')[0]!
    .trim();
  const stateSecret = process.env.GOOGLE_STATE_SECRET?.trim() || clientSecret;
  return {
    configured: Boolean(clientId && clientSecret && stateSecret),
    clientId,
    clientSecret,
    redirectUri,
    webOrigin,
    stateSecret,
  };
}

function signState(actorId: string, nonce: string, secret: string): string {
  const payload = Buffer.from(
    JSON.stringify({ actorId, nonce, exp: Date.now() + OAUTH_STATE_TTL_MS }),
  ).toString('base64url');
  const sig = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyState(state: string, secret: string): { actorId: string; nonce: string } {
  const parts = state.split('.');
  if (parts.length !== 2) throw new UnauthorizedException('Tham số xác thực Google không hợp lệ.');
  const [payload, sig] = parts as [string, string];
  const expected = createHmac('sha256', secret).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new UnauthorizedException('Chữ ký xác thực Google không hợp lệ.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw new UnauthorizedException('Dữ liệu xác thực Google không hợp lệ.');
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    typeof (parsed as { actorId?: unknown }).actorId !== 'string' ||
    typeof (parsed as { nonce?: unknown }).nonce !== 'string' ||
    typeof (parsed as { exp?: unknown }).exp !== 'number' ||
    !Number.isFinite((parsed as { exp: number }).exp)
  ) {
    throw new UnauthorizedException('Dữ liệu xác thực Google không hợp lệ.');
  }
  const { actorId, nonce, exp } = parsed as { actorId: string; nonce: string; exp: number };
  if (!actorId || !nonce || exp < Date.now()) {
    throw new UnauthorizedException('Phiên kết nối Google đã hết hạn, vui lòng thử lại.');
  }
  return { actorId, nonce };
}

function extractDriveFileId(input?: string): string | null {
  if (!input?.trim()) return null;
  const s = input.trim();
  const urlMatch = /\/d\/([a-zA-Z0-9_-]{15,})/.exec(s) ?? /[?&]id=([a-zA-Z0-9_-]{15,})/.exec(s);
  if (urlMatch) return urlMatch[1]!;
  if (/^[a-zA-Z0-9_-]{15,}$/.test(s)) return s;
  return null;
}

function extractMeetCode(meetUrl: string): string | null {
  const m = /meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})/i.exec(meetUrl);
  return m ? m[1]!.toLowerCase() : null;
}

function backoffDelayMs(attemptNumber: number): number {
  const minutes = Math.min(120, Math.round(2 * Math.pow(3, Math.max(0, attemptNumber - 1))));
  return minutes * 60_000;
}

async function sleep(ms: number) {
  await new Promise((r) => setTimeout(r, ms));
}

async function googleFetchJson<T>(
  url: string,
  init: RequestInit = {},
  timeoutMs = FETCH_TIMEOUT_MS,
): Promise<{ ok: boolean; status: number; data: T }> {
  const res = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let data: unknown = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: { message: text.slice(0, 200) } };
    }
  }
  return { ok: res.ok, status: res.status, data: data as T };
}

@Injectable()
export class GoogleService implements OnModuleInit, OnModuleDestroy {
  private autoTimer: ReturnType<typeof setInterval> | null = null;
  private autoRunning = false;
  private refreshInFlight: Promise<string> | null = null;
  private pendingStates = new Map<string, { actorId: string; exp: number }>();
  private logger = new Logger(GoogleService.name);

  constructor(@Inject(DbService) private db: DbService) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    // Lightweight Zero-RAM automation ticker every 2 minutes:
    // 1) Auto-create Google Meet 30 minutes before session start (for autoMeetEnabled sessions)
    // 2) Auto-scan Google Meet REST v2 conference recordings 2 hours after session end
    this.autoTimer = setInterval(() => {
      void this.runAutoSyncCycle();
    }, 2 * 60_000);
    this.autoTimer.unref?.();
  }

  onModuleDestroy() {
    if (this.autoTimer) {
      clearInterval(this.autoTimer);
      this.autoTimer = null;
    }
  }

  private async runAutoSyncCycle() {
    if (this.autoRunning) return;
    const cfg = getGoogleConfig();
    if (!cfg.configured) return;
    this.autoRunning = true;
    try {
      const integration = await this.db.googleIntegration.findUnique({ where: { id: 'default' } });
      if (!integration?.refreshToken) return;

      // Verify token once up front so revoked refresh tokens short-circuit immediately
      try {
        await this.getValidAccessToken();
      } catch (err) {
        this.logger.warn(
          `Google auto-sync skipped (invalid token): ${err instanceof Error ? err.message : String(err)}`,
        );
        return;
      }

      const now = Date.now();
      const nowDate = new Date(now);

      // 1. Auto-create Google Meet + invite emails 30 minutes before session starts
      const thirtyMinAhead = new Date(now + 30 * 60_000);
      const upcomingSessions = await this.db.onlineClassSession.findMany({
        where: {
          autoMeetEnabled: true,
          googleEventId: null,
          startsAt: { lte: thirtyMinAhead },
          endsAt: { gt: nowDate },
          googleSyncAttempts: { lt: MAX_AUTO_MEET_ATTEMPTS },
          OR: [{ googleSyncNextAt: null }, { googleSyncNextAt: { lte: nowDate } }],
        },
        orderBy: { startsAt: 'asc' },
        take: 5,
        select: { id: true, classId: true, googleSyncAttempts: true },
      });
      for (const s of upcomingSessions) {
        try {
          await this.createOrSyncMeetForSession(null, s.classId, s.id);
        } catch (err) {
          const nextAttempts = s.googleSyncAttempts + 1;
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.warn(`Auto Meet sync failed for session ${s.id}: ${msg}`);
          await this.db.onlineClassSession
            .update({
              where: { id: s.id },
              data: {
                googleSyncAttempts: nextAttempts,
                googleSyncNextAt: new Date(Date.now() + backoffDelayMs(nextAttempts)),
                googleSyncError: msg.slice(0, 400),
              },
            })
            .catch(() => {});
        }
      }

      // 2. Auto-scan Google Meet recordings 2 hours after session ends (up to 48 hours window)
      const twoHoursAgo = new Date(now - 2 * 3600_000);
      const fortyEightHoursAgo = new Date(now - 48 * 3600_000);
      const endedSessions = await this.db.onlineClassSession.findMany({
        where: {
          googleEventId: { not: null },
          googleDriveFileId: null,
          youtubeUrl: null,
          endsAt: { lte: twoHoursAgo, gte: fortyEightHoursAgo },
          googleSyncAttempts: { lt: MAX_AUTO_DRIVE_ATTEMPTS },
          OR: [{ googleSyncNextAt: null }, { googleSyncNextAt: { lte: nowDate } }],
        },
        orderBy: [{ googleSyncAttempts: 'asc' }, { endsAt: 'desc' }],
        take: 5,
        select: { id: true, classId: true, googleSyncAttempts: true },
      });
      for (const s of endedSessions) {
        try {
          await this.syncDriveRecordingForSession(null, ['ADMIN'], s.classId, s.id);
        } catch (err) {
          const nextAttempts = s.googleSyncAttempts + 1;
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.debug(`Auto recording sync pending for session ${s.id}: ${msg}`);
          await this.db.onlineClassSession
            .update({
              where: { id: s.id },
              data: {
                googleSyncAttempts: nextAttempts,
                googleSyncNextAt: new Date(Date.now() + backoffDelayMs(nextAttempts)),
                googleSyncError: msg.slice(0, 400),
              },
            })
            .catch(() => {});
        }
      }

      // 3. Auto-sync Google Meet attendance 15 minutes after session ends (up to 24 hours window)
      const fifteenMinAgo = new Date(now - 15 * 60_000);
      const twentyFourHoursAgo = new Date(now - 24 * 3600_000);
      const attendanceDueSessions = await this.db.onlineClassSession.findMany({
        where: {
          googleEventId: { not: null },
          attendanceSyncedAt: null,
          endsAt: { lte: fifteenMinAgo, gte: twentyFourHoursAgo },
        },
        orderBy: { endsAt: 'desc' },
        take: 3,
        select: { id: true, classId: true },
      });
      for (const s of attendanceDueSessions) {
        try {
          await this.syncMeetAttendanceForSession(null, s.classId, s.id);
        } catch (err) {
          this.logger.debug(
            `Auto attendance sync skipped for session ${s.id}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    } catch (err) {
      this.logger.error(
        `Google auto-sync cycle error: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      this.autoRunning = false;
    }
  }

  private async assertCanManageClass(actorId: string | null, classId: string) {
    if (!actorId) return; // Internal automated scheduler
    const actor = await this.db.user.findUnique({
      where: { id: actorId },
      select: { roles: true },
    });
    if (actor?.roles.includes('ADMIN')) return;
    const assigned = await this.db.onlineClassTeacher.findUnique({
      where: { classId_userId: { classId, userId: actorId } },
      select: { id: true },
    });
    if (!assigned) {
      throw new ForbiddenException('Bạn không được phân công giảng dạy lớp học này.');
    }
  }

  async getStatus() {
    const cfg = getGoogleConfig();
    const row = await this.db.googleIntegration.findUnique({ where: { id: 'default' } });
    return {
      configured: cfg.configured,
      connected: Boolean(row?.refreshToken),
      email: row?.email ?? null,
      redirectUri: cfg.redirectUri,
      updatedAt: row?.updatedAt.toISOString() ?? null,
    };
  }

  buildAuthUrl(actorId: string, res: Response) {
    const cfg = getGoogleConfig();
    if (!cfg.configured) {
      throw new BadRequestException(
        'Máy chủ chưa cấu hình GOOGLE_CLIENT_ID và GOOGLE_CLIENT_SECRET.',
      );
    }
    const now = Date.now();
    for (const [k, v] of this.pendingStates) {
      if (v.exp < now) this.pendingStates.delete(k);
    }
    if (this.pendingStates.size >= MAX_PENDING_STATES) {
      const oldest = this.pendingStates.keys().next().value;
      if (oldest) this.pendingStates.delete(oldest);
    }

    const nonce = randomBytes(24).toString('base64url');
    this.pendingStates.set(nonce, { actorId, exp: now + OAUTH_STATE_TTL_MS });
    res.cookie(OAUTH_STATE_COOKIE, nonce, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/api/v1/admin/google/callback',
      maxAge: OAUTH_STATE_TTL_MS,
    });

    const state = signState(actorId, nonce, cfg.stateSecret);
    const params = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: cfg.redirectUri,
      response_type: 'code',
      scope: GOOGLE_SCOPES,
      access_type: 'offline',
      prompt: 'consent',
      state,
    });
    return { url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}` };
  }

  async handleCallback(
    code: string,
    state: string,
    req: Request,
    res: Response,
  ): Promise<{ redirectTo: string }> {
    const cfg = getGoogleConfig();
    res.clearCookie(OAUTH_STATE_COOKIE, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/api/v1/admin/google/callback',
    });
    if (!cfg.configured) {
      return { redirectTo: `${cfg.webOrigin}/admin?google=not_configured` };
    }

    const { actorId, nonce } = verifyState(state, cfg.stateSecret);
    const cookieNonce =
      typeof req.cookies?.[OAUTH_STATE_COOKIE] === 'string'
        ? req.cookies[OAUTH_STATE_COOKIE]
        : '';
    const stored = this.pendingStates.get(nonce);
    // Atomically consume single-use nonce before any external calls
    this.pendingStates.delete(nonce);
    if (
      !stored ||
      stored.actorId !== actorId ||
      stored.exp < Date.now() ||
      !cookieNonce ||
      cookieNonce.length !== nonce.length ||
      !timingSafeEqual(Buffer.from(cookieNonce), Buffer.from(nonce))
    ) {
      throw new UnauthorizedException('Phiên xác thực Google không hợp lệ hoặc đã được sử dụng.');
    }

    // Re-verify actor is still an active ADMIN
    const actor = await this.db.user.findUnique({
      where: { id: actorId },
      select: { active: true, roles: true },
    });
    if (!actor?.active || !actor.roles.includes('ADMIN')) {
      throw new ForbiddenException('Tài khoản không còn quyền quản trị viên.');
    }

    const tokenRes = await googleFetchJson<{
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error?: string;
    }>('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        redirect_uri: cfg.redirectUri,
        grant_type: 'authorization_code',
      }),
    });
    if (!tokenRes.ok || !tokenRes.data.access_token) {
      return { redirectTo: `${cfg.webOrigin}/admin?google=error` };
    }

    const userInfoRes = await googleFetchJson<{ email?: string }>(
      'https://www.googleapis.com/oauth2/v2/userinfo',
      { headers: { Authorization: `Bearer ${tokenRes.data.access_token}` } },
    );
    const email = userInfoRes.ok ? userInfoRes.data.email?.trim().toLowerCase() : undefined;
    if (!email) {
      return { redirectTo: `${cfg.webOrigin}/admin?google=error` };
    }

    const existing = await this.db.googleIntegration.findUnique({ where: { id: 'default' } });
    // Never pair an old Google account's refreshToken with a different email!
    const refreshToken =
      tokenRes.data.refresh_token ||
      (existing?.email.toLowerCase() === email ? existing.refreshToken : undefined);
    if (!refreshToken) {
      return { redirectTo: `${cfg.webOrigin}/admin?google=no_refresh_token` };
    }

    const tokenExpiresAt = new Date(Date.now() + (tokenRes.data.expires_in ?? 3500) * 1000);
    await this.db.$transaction(async (tx) => {
      await tx.googleIntegration.upsert({
        where: { id: 'default' },
        create: {
          id: 'default',
          email,
          refreshToken,
          accessToken: tokenRes.data.access_token!,
          tokenExpiresAt,
          connectedById: actorId,
        },
        update: {
          email,
          refreshToken,
          accessToken: tokenRes.data.access_token!,
          tokenExpiresAt,
          connectedById: actorId,
        },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_GOOGLE_CONNECTED',
          resourceId: 'default',
          metadata: { email },
        },
      });
    });

    return { redirectTo: `${cfg.webOrigin}/admin?google=connected` };
  }

  async disconnect(actorId: string) {
    const existing = await this.db.googleIntegration.findUnique({ where: { id: 'default' } });
    if (existing?.refreshToken) {
      // Best-effort revoke at Google before deleting locally
      await googleFetchJson(
        'https://oauth2.googleapis.com/revoke',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: existing.refreshToken }),
        },
        8_000,
      ).catch(() => {});
    }
    await this.db.$transaction(async (tx) => {
      await tx.googleIntegration.deleteMany({ where: { id: 'default' } });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_GOOGLE_DISCONNECTED',
          resourceId: 'default',
        },
      });
    });
    return { disconnected: true };
  }

  private async getValidAccessToken(): Promise<string> {
    const cfg = getGoogleConfig();
    if (!cfg.configured) {
      throw new BadRequestException(
        'Máy chủ chưa cấu hình GOOGLE_CLIENT_ID và GOOGLE_CLIENT_SECRET.',
      );
    }
    const row = await this.db.googleIntegration.findUnique({ where: { id: 'default' } });
    if (!row?.refreshToken) {
      throw new BadRequestException(
        'Chưa kết nối tài khoản Google. Vui lòng bấm "Kết nối tài khoản Google" trước.',
      );
    }
    if (
      row.accessToken &&
      row.tokenExpiresAt &&
      row.tokenExpiresAt.getTime() > Date.now() + 60_000
    ) {
      return row.accessToken;
    }

    if (this.refreshInFlight) return this.refreshInFlight;

    this.refreshInFlight = (async () => {
      const res = await googleFetchJson<{
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
      }>('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          refresh_token: row.refreshToken,
          grant_type: 'refresh_token',
        }),
      });
      if (!res.ok || !res.data.access_token) {
        throw new BadRequestException(
          'Token Google đã hết hạn hoặc bị thu hồi. Vui lòng kết nối lại tài khoản Google.',
        );
      }
      await this.db.googleIntegration.updateMany({
        where: { id: 'default' },
        data: {
          accessToken: res.data.access_token,
          ...(res.data.refresh_token ? { refreshToken: res.data.refresh_token } : {}),
          tokenExpiresAt: new Date(Date.now() + (res.data.expires_in ?? 3500) * 1000),
        },
      });
      return res.data.access_token;
    })().finally(() => {
      this.refreshInFlight = null;
    });

    return this.refreshInFlight;
  }

  private async getClassMemberEmails(classId: string) {
    const cls = await this.db.onlineClass.findUnique({
      where: { id: classId },
      select: { accessMode: true, allowedGrades: true, allowedClasses: true },
    });
    const members = await this.db.onlineClassMember.findMany({
      where: { classId },
      include: { user: { select: { id: true, email: true, active: true } } },
    });
    const teachers = await this.db.onlineClassTeacher.findMany({
      where: { classId },
      include: { user: { select: { id: true, email: true, active: true } } },
    });

    const userMap = new Map<string, { email: string | null; active: boolean }>();
    for (const m of members) {
      userMap.set(m.user.id, { email: m.user.email, active: m.user.active });
    }
    for (const t of teachers) {
      userMap.set(t.user.id, { email: t.user.email, active: t.user.active });
    }

    if (cls) {
      if (
        cls.accessMode === 'RESTRICTED' &&
        (cls.allowedGrades.length > 0 || cls.allowedClasses.length > 0)
      ) {
        const extra = await this.db.user.findMany({
          where: {
            active: true,
            examAccess: true,
            roles: { has: 'STUDENT' },
            OR: [
              ...(cls.allowedGrades.length > 0 ? [{ grade: { in: cls.allowedGrades } }] : []),
              ...(cls.allowedClasses.length > 0
                ? cls.allowedClasses.map((c) => ({
                    className: { equals: c.trim(), mode: 'insensitive' as const },
                  }))
                : []),
            ],
          },
          select: { id: true, email: true, active: true },
        });
        for (const u of extra) userMap.set(u.id, { email: u.email, active: u.active });
      } else if (cls.accessMode === 'OPEN_TO_ALLOWED') {
        const extra = await this.db.user.findMany({
          where: { active: true, examAccess: true, roles: { has: 'STUDENT' } },
          select: { id: true, email: true, active: true },
        });
        for (const u of extra) userMap.set(u.id, { email: u.email, active: u.active });
      }
    }

    const activeUsers = Array.from(userMap.values()).filter((u) => u.active);
    const extractEmails = (raw?: string | null) =>
      (raw ?? '')
        .split(/[,;\s]+/)
        .map((e) => e.trim().toLowerCase())
        .filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
    const emails = Array.from(new Set(activeUsers.flatMap((u) => extractEmails(u.email))));
    const missingEmailCount = activeUsers.filter((u) => extractEmails(u.email).length === 0).length;
    return { emails, missingEmailCount, totalMembers: activeUsers.length };
  }

  async createOrSyncMeetForSession(actorId: string | null, classId: string, sessionId: string) {
    await this.assertCanManageClass(actorId, classId);
    const session = await this.db.onlineClassSession.findFirst({
      where: { id: sessionId, classId },
      include: { onlineClass: { select: { title: true, subjectName: true, teacherName: true } } },
    });
    if (!session) throw new NotFoundException('Không tìm thấy buổi học trong lớp này.');

    const accessToken = await this.getValidAccessToken();
    const { emails, missingEmailCount } = await this.getClassMemberEmails(classId);

    const summary = `[${session.onlineClass.title}] ${session.title}`;
    const baseEventBody = {
      summary,
      description:
        session.description ||
        `Buổi học môn ${session.onlineClass.subjectName} — Giáo viên: ${session.onlineClass.teacherName}`,
      start: { dateTime: session.startsAt.toISOString(), timeZone: 'Asia/Ho_Chi_Minh' },
      end: { dateTime: session.endsAt.toISOString(), timeZone: 'Asia/Ho_Chi_Minh' },
      attendees: emails.map((email) => ({ email })),
      guestsCanInviteOthers: false,
      guestsCanModify: false,
      guestsCanSeeOtherGuests: false,
    };

    type CalRes = {
      id?: string;
      hangoutLink?: string;
      conferenceData?: { entryPoints?: Array<{ entryPointType?: string; uri?: string }> };
      error?: { message?: string };
    };

    let res: { ok: boolean; status: number; data: CalRes };
    if (session.googleEventId) {
      res = await googleFetchJson<CalRes>(
        `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(session.googleEventId)}?sendUpdates=all`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(baseEventBody),
        },
      );
      // If event was deleted externally (404/410), recreate cleanly via POST
      if (res.status === 404 || res.status === 410) {
        res = await googleFetchJson<CalRes>(
          `https://www.googleapis.com/calendar/v3/calendars/primary/events?conferenceDataVersion=1&sendUpdates=all`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              ...baseEventBody,
              conferenceData: {
                createRequest: {
                  requestId: randomUUID(),
                  conferenceSolutionKey: { type: 'hangoutsMeet' },
                },
              },
            }),
          },
        );
      }
    } else {
      res = await googleFetchJson<CalRes>(
        `https://www.googleapis.com/calendar/v3/calendars/primary/events?conferenceDataVersion=1&sendUpdates=all`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            ...baseEventBody,
            conferenceData: {
              createRequest: {
                requestId: randomUUID(),
                conferenceSolutionKey: { type: 'hangoutsMeet' },
              },
            },
          }),
        },
      );
    }

    if (!res.ok || !res.data.id) {
      throw new BadRequestException(
        `Không tạo/đồng bộ được Google Meet: ${res.data.error?.message ?? 'Lỗi từ Google Calendar API.'}`,
      );
    }

    const meetUrl =
      res.data.hangoutLink ||
      res.data.conferenceData?.entryPoints?.find((e) => e.entryPointType === 'video')?.uri ||
      session.meetUrl;

    // Best-effort: try enabling auto-recording via Google Meet REST API v2
    const autoRecordingEnabled = await this.tryEnableMeetAutoRecording(accessToken, meetUrl);

    await this.db.$transaction(async (tx) => {
      await tx.onlineClassSession.update({
        where: { id: sessionId },
        data: {
          meetUrl,
          googleEventId: res.data.id!,
          googleSyncAttempts: 0,
          googleSyncNextAt: null,
          googleSyncError: null,
        },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_GOOGLE_MEET_SYNCED',
          resourceId: sessionId,
          metadata: {
            classId,
            googleEventId: res.data.id,
            invitedCount: emails.length,
            autoRecordingEnabled,
            automated: actorId === null,
          },
        },
      });
    });

    return {
      meetUrl,
      googleEventId: res.data.id,
      invitedCount: emails.length,
      missingEmailCount,
      autoRecordingEnabled,
    };
  }

  private async tryEnableMeetAutoRecording(accessToken: string, meetUrl: string): Promise<boolean> {
    try {
      const meetingCode = extractMeetCode(meetUrl);
      if (!meetingCode) return false;
      const getRes = await googleFetchJson<{ name?: string }>(
        `https://meet.googleapis.com/v2/spaces/${encodeURIComponent(meetingCode)}`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      if (!getRes.ok || !getRes.data.name || !/^spaces\/[a-zA-Z0-9_-]+$/.test(getRes.data.name)) {
        return false;
      }
      const patchRes = await googleFetchJson(
        `https://meet.googleapis.com/v2/${getRes.data.name}?updateMask=config.artifactConfig.recordingConfig.autoRecordingGeneration`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            config: {
              artifactConfig: {
                recordingConfig: {
                  autoRecordingGeneration: 'ON',
                },
              },
            },
          }),
        },
      );
      return patchRes.ok;
    } catch {
      return false;
    }
  }

  private async findMeetRecordingDriveFileId(
    accessToken: string,
    meetUrl: string,
  ): Promise<string | null> {
    const meetingCode = extractMeetCode(meetUrl);
    if (!meetingCode) return null;
    const filter = `space.meeting_code="${meetingCode}"`;
    const recordsRes = await googleFetchJson<{
      conferenceRecords?: Array<{ name?: string; startTime?: string }>;
    }>(
      `https://meet.googleapis.com/v2/conferenceRecords?filter=${encodeURIComponent(filter)}`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!recordsRes.ok || !recordsRes.data.conferenceRecords?.length) {
      return null;
    }
    const sortedRecords = [...recordsRes.data.conferenceRecords].sort((a, b) =>
      (b.startTime ?? '').localeCompare(a.startTime ?? ''),
    );
    for (const rec of sortedRecords) {
      if (!rec.name || !/^conferenceRecords\/[a-zA-Z0-9_-]+$/.test(rec.name)) continue;
      const recRes = await googleFetchJson<{
        recordings?: Array<{
          state?: string;
          driveDestination?: { file?: string };
        }>;
      }>(`https://meet.googleapis.com/v2/${rec.name}/recordings`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!recRes.ok || !recRes.data.recordings?.length) continue;
      const ready = recRes.data.recordings.find(
        (r) => r.state === 'FILE_GENERATED' && r.driveDestination?.file,
      );
      if (ready?.driveDestination?.file) {
        return ready.driveDestination.file;
      }
    }
    return null;
  }

  async syncDriveRecordingForSession(
    actorId: string | null,
    actorRoles: string[],
    classId: string,
    sessionId: string,
    manualDriveLinkOrId?: string,
  ) {
    await this.assertCanManageClass(actorId, classId);
    const isAdmin = actorId === null || actorRoles.includes('ADMIN');
    if (manualDriveLinkOrId?.trim() && !isAdmin) {
      throw new ForbiddenException(
        'Chỉ quản trị viên mới có quyền gắn trực tiếp link/ID tệp Google Drive thủ công.',
      );
    }

    const session = await this.db.onlineClassSession.findFirst({
      where: { id: sessionId, classId },
    });
    if (!session) throw new NotFoundException('Không tìm thấy buổi học trong lớp này.');

    const accessToken = await this.getValidAccessToken();
    const integration = await this.db.googleIntegration.findUnique({ where: { id: 'default' } });
    const ownerEmail = integration?.email?.toLowerCase() ?? '';
    const { emails, missingEmailCount } = await this.getClassMemberEmails(classId);

    let fileId = extractDriveFileId(manualDriveLinkOrId) || session.googleDriveFileId || null;
    if (manualDriveLinkOrId?.trim() && !fileId) {
      throw new BadRequestException('Link hoặc ID tệp Google Drive không hợp lệ.');
    }

    if (!fileId) {
      // Strictly resolve recording from THIS session's own Google Meet conferenceRecords (never blind Drive search)
      fileId = await this.findMeetRecordingDriveFileId(accessToken, session.meetUrl);
      if (!fileId) {
        throw new NotFoundException(
          'Chưa tìm thấy bản ghi hình tương ứng với phòng Google Meet của buổi học này. Hãy chờ Google hoàn tất xử lý video hoặc quản trị viên dán trực tiếp link Google Drive.',
        );
      }
    }

    // Ensure the recording isn't already bound to a different session
    const duplicate = await this.db.onlineClassSession.findFirst({
      where: { googleDriveFileId: fileId, id: { not: sessionId } },
      select: { id: true, title: true },
    });
    if (duplicate) {
      throw new ConflictException(
        `Tệp Google Drive này đã được gắn cho buổi học khác ("${duplicate.title}").`,
      );
    }

    // Verify metadata: must be a non-trashed video file
    const metaRes = await googleFetchJson<{
      id?: string;
      name?: string;
      mimeType?: string;
      trashed?: boolean;
      error?: { message?: string };
    }>(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,trashed&supportsAllDrives=true`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!metaRes.ok || !metaRes.data.id || metaRes.data.trashed) {
      throw new BadRequestException(
        `Không tìm thấy hoặc không có quyền truy cập tệp Google Drive (${metaRes.data.error?.message ?? '404'}).`,
      );
    }
    if (!metaRes.data.mimeType?.startsWith('video/')) {
      throw new BadRequestException(
        'Tệp Google Drive được chọn không phải định dạng video hợp lệ.',
      );
    }
    const fileName = metaRes.data.name ?? '';

    // 1. Lock file against downloading/copying by viewers BEFORE sharing — fail closed if lock fails!
    const lockRes = await googleFetchJson<{ error?: { message?: string } }>(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ copyRequiresWriterPermission: true }),
      },
    );
    if (!lockRes.ok) {
      throw new BadRequestException(
        `Không thể khóa quyền tải xuống/sao chép trên tệp Drive: ${lockRes.data.error?.message ?? 'Lỗi Drive API.'}`,
      );
    }

    // 2. Reconcile Drive permissions: fetch existing, add missing readers, revoke removed/inactive emails
    const existingPermsRes = await googleFetchJson<{
      permissions?: Array<{ id?: string; emailAddress?: string; role?: string; type?: string }>;
    }>(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions?fields=permissions(id,emailAddress,role,type)&supportsAllDrives=true`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    const existingPerms = existingPermsRes.ok ? (existingPermsRes.data.permissions ?? []) : [];
    const desiredSet = new Set(emails.map((e) => e.toLowerCase()));
    const existingByEmail = new Map<string, { id: string; role: string }>();
    for (const p of existingPerms) {
      if (p.id && p.emailAddress) {
        existingByEmail.set(p.emailAddress.toLowerCase(), { id: p.id, role: p.role ?? '' });
      }
    }

    // Revoke reader permissions for users no longer in the class (never touch owner or central admin email)
    let revokedCount = 0;
    for (const [email, perm] of existingByEmail) {
      if (perm.role === 'owner' || email === ownerEmail) continue;
      if (!desiredSet.has(email) && perm.role === 'reader') {
        const delRes = await googleFetchJson(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions/${encodeURIComponent(perm.id)}?supportsAllDrives=true`,
          {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${accessToken}` },
          },
        );
        if (delRes.ok) revokedCount++;
        await sleep(150);
      }
    }

    // Grant viewer ('reader') access to every missing email with gentle pacing + 1 retry on 429
    let grantedEmailsCount = 0;
    const failedEmails: string[] = [];
    for (const email of emails) {
      if (email === ownerEmail || existingByEmail.has(email)) {
        grantedEmailsCount++;
        continue;
      }
      let ok = false;
      for (let attempt = 0; attempt < 2; attempt++) {
        const permRes = await googleFetchJson(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions?sendNotificationEmail=false&supportsAllDrives=true`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ role: 'reader', type: 'user', emailAddress: email }),
          },
        );
        if (permRes.ok) {
          ok = true;
          break;
        }
        if (permRes.status === 429 || permRes.status === 403) {
          await sleep(800);
        } else {
          break;
        }
      }
      if (ok) grantedEmailsCount++;
      else failedEmails.push(email);
      await sleep(200);
    }

    const previewUrl = `https://drive.google.com/file/d/${fileId}/preview`;
    await this.db.$transaction(async (tx) => {
      await tx.onlineClassSession.update({
        where: { id: sessionId },
        data: {
          googleDriveFileId: fileId,
          youtubeUrl: previewUrl,
          googleSyncAttempts: 0,
          googleSyncNextAt: null,
          googleSyncError: failedEmails.length
            ? `Chưa cấp quyền được cho ${failedEmails.length} email.`
            : null,
        },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_GOOGLE_DRIVE_RECORDING_SYNCED',
          resourceId: sessionId,
          metadata: {
            classId,
            fileId,
            grantedEmailsCount,
            revokedCount,
            failedCount: failedEmails.length,
            automated: actorId === null,
          },
        },
      });
    });

    return {
      fileId,
      fileName,
      previewUrl,
      grantedEmailsCount,
      revokedCount,
      failedCount: failedEmails.length,
      missingEmailCount,
    };
  }

  private async getClassRosterForAttendance(classId: string): Promise<{
    students: ClassStudentCandidate[];
    teachers: ClassStudentCandidate[];
  }> {
    const cls = await this.db.onlineClass.findUnique({
      where: { id: classId },
      select: { accessMode: true, allowedGrades: true, allowedClasses: true },
    });
    const [members, teachers] = await Promise.all([
      this.db.onlineClassMember.findMany({
        where: { classId },
        include: {
          user: {
            select: {
              id: true,
              username: true,
              fullName: true,
              email: true,
              googleMeetUserId: true,
              active: true,
              roles: true,
            },
          },
        },
      }),
      this.db.onlineClassTeacher.findMany({
        where: { classId },
        include: {
          user: {
            select: {
              id: true,
              username: true,
              fullName: true,
              email: true,
              googleMeetUserId: true,
              active: true,
            },
          },
        },
      }),
    ]);

    const studentMap = new Map<string, ClassStudentCandidate>();
    for (const m of members) {
      if (
        m.user.active &&
        !m.user.roles.includes('ADMIN') &&
        !m.user.roles.includes('TEACHER')
      ) {
        studentMap.set(m.user.id, {
          id: m.user.id,
          username: m.user.username,
          fullName: m.user.fullName,
          email: m.user.email,
          googleMeetUserId: m.user.googleMeetUserId,
        });
      }
    }

    if (cls) {
      if (
        cls.accessMode === 'RESTRICTED' &&
        (cls.allowedGrades.length > 0 || cls.allowedClasses.length > 0)
      ) {
        const extra = await this.db.user.findMany({
          where: {
            active: true,
            examAccess: true,
            roles: { has: 'STUDENT' },
            NOT: { roles: { hasSome: ['ADMIN', 'TEACHER'] } },
            OR: [
              ...(cls.allowedGrades.length > 0 ? [{ grade: { in: cls.allowedGrades } }] : []),
              ...(cls.allowedClasses.length > 0
                ? cls.allowedClasses.map((c) => ({
                    className: { equals: c.trim(), mode: 'insensitive' as const },
                  }))
                : []),
            ],
          },
          select: {
            id: true,
            username: true,
            fullName: true,
            email: true,
            googleMeetUserId: true,
          },
        });
        for (const u of extra) studentMap.set(u.id, u);
      } else if (cls.accessMode === 'OPEN_TO_ALLOWED' && studentMap.size === 0) {
        const extra = await this.db.user.findMany({
          where: {
            active: true,
            examAccess: true,
            roles: { has: 'STUDENT' },
            NOT: { roles: { hasSome: ['ADMIN', 'TEACHER'] } },
          },
          select: {
            id: true,
            username: true,
            fullName: true,
            email: true,
            googleMeetUserId: true,
          },
        });
        for (const u of extra) studentMap.set(u.id, u);
      }
    }

    const teacherList: ClassStudentCandidate[] = teachers
      .filter((t) => t.user.active)
      .map((t) => ({
        id: t.user.id,
        username: t.user.username,
        fullName: t.user.fullName,
        email: t.user.email,
        googleMeetUserId: t.user.googleMeetUserId,
      }));

    return { students: Array.from(studentMap.values()), teachers: teacherList };
  }

  async syncMeetAttendanceForSession(
    actorId: string | null,
    classId: string,
    sessionId: string,
    overrideMinMinutes?: number,
  ) {
    await this.assertCanManageClass(actorId, classId);
    const session = await this.db.onlineClassSession.findFirst({
      where: { id: sessionId, classId },
    });
    if (!session) throw new NotFoundException('Không tìm thấy buổi học trong lớp này.');

    const meetingCode = extractMeetCode(session.meetUrl);
    if (!meetingCode) {
      throw new BadRequestException(
        'Buổi học chưa có liên kết Google Meet hợp lệ (dạng meet.google.com/xxx-xxxx-xxx).',
      );
    }

    const minMinutes = overrideMinMinutes ?? session.minAttendanceMinutes ?? 30;
    const accessToken = await this.getValidAccessToken();

    // 1. Fetch conferenceRecords for this session's Meet room (paginated up to 5 pages)
    type ConfRecord = { name?: string; startTime?: string; endTime?: string };
    const allRecords: ConfRecord[] = [];
    let recToken = '';
    const filter = `space.meeting_code="${meetingCode}"`;
    for (let page = 0; page < 5; page++) {
      const qs = new URLSearchParams({ filter, pageSize: '50' });
      if (recToken) qs.set('pageToken', recToken);
      const recRes = await googleFetchJson<{
        conferenceRecords?: ConfRecord[];
        nextPageToken?: string;
        error?: { message?: string };
      }>(`https://meet.googleapis.com/v2/conferenceRecords?${qs.toString()}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!recRes.ok) {
        const msg = recRes.data.error?.message ?? 'Lỗi Google Meet REST API.';
        if (recRes.status === 403) {
          throw new BadRequestException(
            `Tài khoản Google chưa cấp đủ quyền đọc danh sách người tham gia Meet (meetings.space.readonly). Vui lòng ngắt kết nối và kết nối lại tài khoản Google. (${msg})`,
          );
        }
        throw new BadRequestException(`Không truy vấn được dữ liệu Google Meet: ${msg}`);
      }
      if (recRes.data.conferenceRecords?.length) {
        allRecords.push(...recRes.data.conferenceRecords);
      }
      if (!recRes.data.nextPageToken) break;
      recToken = recRes.data.nextPageToken;
    }

    if (allRecords.length === 0) {
      throw new NotFoundException(
        'Chưa có phiên cuộc họp Google Meet nào cho phòng học này. Hãy thử đồng bộ lại khi buổi học đang diễn ra hoặc sau khi kết thúc.',
      );
    }

    // Prefer records overlapping [startsAt - 2h, endsAt + 4h]; if none overlap, use all records of this room
    const windowStart = session.startsAt.getTime() - 2 * 3600_000;
    const windowEnd = session.endsAt.getTime() + 4 * 3600_000;
    const overlappingRecords = allRecords.filter((r) => {
      const st = r.startTime ? Date.parse(r.startTime) : NaN;
      const en = r.endTime ? Date.parse(r.endTime) : Date.now();
      return Number.isFinite(st) && st <= windowEnd && en >= windowStart;
    });
    const targetRecords = overlappingRecords.length > 0 ? overlappingRecords : allRecords;

    // 2. Collect all participants & their granular participantSessions across target conferenceRecords
    type MeetParticipant = {
      name?: string;
      earliestStartTime?: string;
      latestEndTime?: string;
      signedinUser?: { user?: string; displayName?: string };
      anonymousUser?: { displayName?: string };
      phoneUser?: { displayName?: string };
    };
    type ParticipantSession = { startTime?: string; endTime?: string };

    const aggregated = new Map<
      string,
      {
        googleUserId: string | null;
        displayName: string;
        intervals: TimeInterval[];
        joinCount: number;
      }
    >();

    const nowMs = Date.now();
    const fallbackOpenEndMs = Math.min(nowMs, session.endsAt.getTime() + 30 * 60_000);

    for (const rec of targetRecords) {
      if (!rec.name || !/^conferenceRecords\/[a-zA-Z0-9_-]+$/.test(rec.name)) continue;
      let pToken = '';
      for (let page = 0; page < 10; page++) {
        const qs = new URLSearchParams({ pageSize: '100' });
        if (pToken) qs.set('pageToken', pToken);
        const pRes = await googleFetchJson<{
          participants?: MeetParticipant[];
          nextPageToken?: string;
        }>(`https://meet.googleapis.com/v2/${rec.name}/participants?${qs.toString()}`, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (!pRes.ok || !pRes.data.participants?.length) break;

        for (const p of pRes.data.participants) {
          const googleUserId = p.signedinUser?.user?.trim() || null;
          const displayName = (
            p.signedinUser?.displayName ||
            p.anonymousUser?.displayName ||
            p.phoneUser?.displayName ||
            'Người tham gia ẩn danh'
          ).trim();
          const key = googleUserId
            ? `uid:${googleUserId}`
            : `anon:${normalizeVietnameseName(displayName) || p.name || randomUUID()}`;

          const pIntervals: TimeInterval[] = [];
          if (
            p.name &&
            /^conferenceRecords\/[a-zA-Z0-9_-]+\/participants\/[a-zA-Z0-9_-]+$/.test(p.name)
          ) {
            let sToken = '';
            for (let sp = 0; sp < 5; sp++) {
              const sqs = new URLSearchParams({ pageSize: '100' });
              if (sToken) sqs.set('pageToken', sToken);
              const sRes = await googleFetchJson<{
                participantSessions?: ParticipantSession[];
                nextPageToken?: string;
              }>(`https://meet.googleapis.com/v2/${p.name}/participantSessions?${sqs.toString()}`, {
                headers: { Authorization: `Bearer ${accessToken}` },
              });
              if (!sRes.ok || !sRes.data.participantSessions?.length) break;
              for (const ps of sRes.data.participantSessions) {
                const startMs = ps.startTime ? Date.parse(ps.startTime) : NaN;
                const endMs = ps.endTime
                  ? Date.parse(ps.endTime)
                  : Number.isFinite(startMs)
                    ? Math.max(startMs, fallbackOpenEndMs)
                    : NaN;
                if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
                  pIntervals.push({ startMs, endMs });
                }
              }
              if (!sRes.data.nextPageToken) break;
              sToken = sRes.data.nextPageToken;
            }
          }

          // Fallback to participant earliestStartTime / latestEndTime when participantSessions is empty
          if (pIntervals.length === 0 && p.earliestStartTime) {
            const startMs = Date.parse(p.earliestStartTime);
            const endMs = p.latestEndTime
              ? Date.parse(p.latestEndTime)
              : Math.max(startMs, fallbackOpenEndMs);
            if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
              pIntervals.push({ startMs, endMs });
            }
          }

          const existing = aggregated.get(key);
          if (existing) {
            existing.intervals.push(...pIntervals);
            existing.joinCount += Math.max(1, pIntervals.length);
            if (!existing.displayName && displayName) existing.displayName = displayName;
          } else {
            aggregated.set(key, {
              googleUserId,
              displayName,
              intervals: pIntervals,
              joinCount: Math.max(1, pIntervals.length),
            });
          }
        }

        if (!pRes.data.nextPageToken) break;
        pToken = pRes.data.nextPageToken;
      }
    }

    // 3. Match Meet participants to class students (skipping class teachers/admin hosts)
    const { students, teachers } = await this.getClassRosterForAttendance(classId);
    const matchedByStudentId = new Map<
      string,
      {
        googleUserId: string | null;
        displayName: string;
        intervals: TimeInterval[];
        joinCount: number;
      }
    >();
    const unmatchedList: Array<{
      googleUserId: string | null;
      displayName: string;
      intervals: TimeInterval[];
      joinCount: number;
    }> = [];
    const newGoogleUserBindings = new Map<string, string>();
    let teachersJoinedCount = 0;

    for (const entry of aggregated.values()) {
      const matchedTeacher = matchMeetParticipantToStudent(
        entry.googleUserId,
        entry.displayName,
        teachers,
      );
      if (matchedTeacher) {
        teachersJoinedCount++;
        if (entry.googleUserId && !matchedTeacher.googleMeetUserId) {
          newGoogleUserBindings.set(matchedTeacher.id, entry.googleUserId);
        }
        continue;
      }

      const matchedStudent = matchMeetParticipantToStudent(
        entry.googleUserId,
        entry.displayName,
        students,
      );
      if (matchedStudent) {
        if (entry.googleUserId && !matchedStudent.googleMeetUserId) {
          newGoogleUserBindings.set(matchedStudent.id, entry.googleUserId);
        }
        const prev = matchedByStudentId.get(matchedStudent.id);
        if (prev) {
          prev.intervals.push(...entry.intervals);
          prev.joinCount += entry.joinCount;
          if (!prev.googleUserId && entry.googleUserId) prev.googleUserId = entry.googleUserId;
        } else {
          matchedByStudentId.set(matchedStudent.id, {
            googleUserId: entry.googleUserId,
            displayName: entry.displayName,
            intervals: [...entry.intervals],
            joinCount: entry.joinCount,
          });
        }
      } else {
        unmatchedList.push(entry);
      }
    }

    // 4. Persist attendance records transactionally (preserving teacher MANUAL overrides)
    const syncedAt = new Date();
    const stats = await this.db.$transaction(async (tx) => {
      for (const [uid, gUid] of newGoogleUserBindings) {
        await tx.user.update({
          where: { id: uid },
          data: { googleMeetUserId: gUid },
        });
      }

      const existingRows = await tx.onlineClassAttendance.findMany({
        where: { sessionId },
      });
      const existingByUserId = new Map(
        existingRows.filter((r) => r.userId).map((r) => [r.userId!, r]),
      );

      // Clear old unmatched placeholders before re-inserting latest unmatched participants
      await tx.onlineClassAttendance.deleteMany({
        where: { sessionId, userId: null },
      });

      let presentCount = 0;
      let partialCount = 0;
      let absentCount = 0;
      let excusedCount = 0;

      for (const st of students) {
        const meet = matchedByStudentId.get(st.id);
        const computed = meet
          ? computeMergedDurationSeconds(meet.intervals)
          : { durationSeconds: 0, firstJoinedMs: null, lastLeftMs: null };
        const autoStatus = computeAttendanceStatus(computed.durationSeconds, minMinutes);
        const prev = existingByUserId.get(st.id);
        const keepManual = prev?.source === 'MANUAL';
        const finalStatus = keepManual ? prev!.status : autoStatus;

        if (finalStatus === 'PRESENT') presentCount++;
        else if (finalStatus === 'PARTIAL') partialCount++;
        else if (finalStatus === 'EXCUSED') excusedCount++;
        else absentCount++;

        const payload = {
          googleUserId: meet?.googleUserId ?? prev?.googleUserId ?? st.googleMeetUserId ?? null,
          meetDisplayName: meet?.displayName ?? prev?.meetDisplayName ?? '',
          durationSeconds: computed.durationSeconds,
          firstJoinedAt: computed.firstJoinedMs ? new Date(computed.firstJoinedMs) : null,
          lastLeftAt: computed.lastLeftMs ? new Date(computed.lastLeftMs) : null,
          joinCount: meet?.joinCount ?? 0,
          status: finalStatus,
          source: keepManual ? 'MANUAL' : 'GOOGLE_MEET',
        };

        if (prev) {
          await tx.onlineClassAttendance.update({
            where: { id: prev.id },
            data: payload,
          });
        } else {
          await tx.onlineClassAttendance.create({
            data: {
              sessionId,
              userId: st.id,
              ...payload,
            },
          });
        }
      }

      for (const un of unmatchedList) {
        const computed = computeMergedDurationSeconds(un.intervals);
        const status = computeAttendanceStatus(computed.durationSeconds, minMinutes);
        await tx.onlineClassAttendance.create({
          data: {
            sessionId,
            userId: null,
            googleUserId: un.googleUserId,
            meetDisplayName: un.displayName,
            durationSeconds: computed.durationSeconds,
            firstJoinedAt: computed.firstJoinedMs ? new Date(computed.firstJoinedMs) : null,
            lastLeftAt: computed.lastLeftMs ? new Date(computed.lastLeftMs) : null,
            joinCount: un.joinCount,
            status,
            source: 'GOOGLE_MEET',
          },
        });
      }

      await tx.onlineClassSession.update({
        where: { id: sessionId },
        data: {
          minAttendanceMinutes: minMinutes,
          attendanceSyncedAt: syncedAt,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_GOOGLE_MEET_ATTENDANCE_SYNCED',
          resourceId: sessionId,
          metadata: {
            classId,
            minAttendanceMinutes: minMinutes,
            totalStudents: students.length,
            presentCount,
            partialCount,
            absentCount,
            excusedCount,
            unmatchedCount: unmatchedList.length,
            teachersJoinedCount,
            automated: actorId === null,
          },
        },
      });

      return {
        totalStudents: students.length,
        presentCount,
        partialCount,
        absentCount,
        excusedCount,
        unmatchedCount: unmatchedList.length,
        teachersJoinedCount,
      };
    });

    return {
      sessionId,
      minAttendanceMinutes: minMinutes,
      attendanceSyncedAt: syncedAt.toISOString(),
      ...stats,
    };
  }
}
