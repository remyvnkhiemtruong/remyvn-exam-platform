import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { DbService } from '../common/db.service.ts';

const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/meetings.space.created',
  'https://www.googleapis.com/auth/meetings.space.settings',
].join(' ');

function getGoogleConfig() {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim() || '';
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim() || '';
  const redirectUri =
    process.env.GOOGLE_REDIRECT_URI?.trim() ||
    'https://thi.tmkhiem.id.vn/api/v1/admin/google/callback';
  const webOrigin = (process.env.WEB_ORIGIN || 'https://thi.tmkhiem.id.vn')
    .split(',')[0]!
    .trim();
  const stateSecret =
    process.env.GOOGLE_STATE_SECRET?.trim() ||
    clientSecret ||
    process.env.DATABASE_URL ||
    'google-oauth-fallback-secret';
  return {
    configured: Boolean(clientId && clientSecret),
    clientId,
    clientSecret,
    redirectUri,
    webOrigin,
    stateSecret,
  };
}

function signState(actorId: string, secret: string): string {
  const payload = Buffer.from(
    JSON.stringify({ actorId, exp: Date.now() + 10 * 60 * 1000 }),
  ).toString('base64url');
  const sig = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyState(state: string, secret: string): { actorId: string } {
  const parts = state.split('.');
  if (parts.length !== 2) throw new UnauthorizedException('Tham số xác thực Google không hợp lệ.');
  const [payload, sig] = parts as [string, string];
  const expected = createHmac('sha256', secret).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new UnauthorizedException('Chữ ký xác thực Google không hợp lệ.');
  }
  const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
    actorId: string;
    exp: number;
  };
  if (!parsed.actorId || parsed.exp < Date.now()) {
    throw new UnauthorizedException('Phiên kết nối Google đã hết hạn, vui lòng thử lại.');
  }
  return { actorId: parsed.actorId };
}

function extractDriveFileId(input?: string): string | null {
  if (!input?.trim()) return null;
  const s = input.trim();
  const urlMatch = /\/d\/([a-zA-Z0-9_-]{15,})/.exec(s) ?? /[?&]id=([a-zA-Z0-9_-]{15,})/.exec(s);
  if (urlMatch) return urlMatch[1]!;
  if (/^[a-zA-Z0-9_-]{15,}$/.test(s)) return s;
  return null;
}

@Injectable()
export class GoogleService implements OnModuleInit, OnModuleDestroy {
  private autoTimer: ReturnType<typeof setInterval> | null = null;
  private autoRunning = false;

  constructor(@Inject(DbService) private db: DbService) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    // Lightweight Zero-RAM automation ticker every 2 minutes:
    // 1) Auto-create Google Meet 30 minutes before session start
    // 2) Auto-scan Google Drive 2 hours after session end and embed replay video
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

      const now = Date.now();

      // 1. Auto-create Google Meet + invite emails 30 minutes before session starts
      const thirtyMinAhead = new Date(now + 30 * 60_000);
      const upcomingSessions = await this.db.onlineClassSession.findMany({
        where: {
          googleEventId: null,
          startsAt: { lte: thirtyMinAhead },
          endsAt: { gt: new Date(now) },
        },
        orderBy: { startsAt: 'asc' },
        take: 5,
        select: { id: true, classId: true },
      });
      for (const s of upcomingSessions) {
        try {
          await this.createOrSyncMeetForSession(null, s.classId, s.id);
        } catch {
          // Keep ticker resilient; will retry next cycle if transient
        }
      }

      // 2. Auto-scan Google Drive 2 hours after session ends (up to 48 hours window)
      const twoHoursAgo = new Date(now - 2 * 3600_000);
      const fortyEightHoursAgo = new Date(now - 48 * 3600_000);
      const endedSessions = await this.db.onlineClassSession.findMany({
        where: {
          googleDriveFileId: null,
          youtubeUrl: null,
          endsAt: { lte: twoHoursAgo, gte: fortyEightHoursAgo },
        },
        orderBy: { endsAt: 'desc' },
        take: 5,
        select: { id: true, classId: true },
      });
      for (const s of endedSessions) {
        try {
          await this.syncDriveRecordingForSession(null, s.classId, s.id);
        } catch {
          // Recording may not be uploaded/ready yet; retry next cycle
        }
      }
    } catch {
      // Never crash background ticker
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

  buildAuthUrl(actorId: string) {
    const cfg = getGoogleConfig();
    if (!cfg.configured) {
      throw new BadRequestException(
        'Máy chủ chưa cấu hình GOOGLE_CLIENT_ID và GOOGLE_CLIENT_SECRET.',
      );
    }
    const state = signState(actorId, cfg.stateSecret);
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

  async handleCallback(code: string, state: string): Promise<{ redirectTo: string }> {
    const cfg = getGoogleConfig();
    if (!cfg.configured) {
      return { redirectTo: `${cfg.webOrigin}/admin?google=not_configured` };
    }
    const { actorId } = verifyState(state, cfg.stateSecret);

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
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
    const tokenJson = (await tokenRes.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error?: string;
    };
    if (!tokenRes.ok || !tokenJson.access_token) {
      return { redirectTo: `${cfg.webOrigin}/admin?google=error` };
    }

    const userInfoRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: { Authorization: `Bearer ${tokenJson.access_token}` },
    });
    const userInfo = (await userInfoRes.json()) as { email?: string };
    const email = userInfo.email || 'google-account';

    const existing = await this.db.googleIntegration.findUnique({ where: { id: 'default' } });
    const refreshToken = tokenJson.refresh_token || existing?.refreshToken;
    if (!refreshToken) {
      return { redirectTo: `${cfg.webOrigin}/admin?google=no_refresh_token` };
    }

    const tokenExpiresAt = new Date(Date.now() + (tokenJson.expires_in ?? 3500) * 1000);
    await this.db.$transaction(async (tx) => {
      await tx.googleIntegration.upsert({
        where: { id: 'default' },
        create: {
          id: 'default',
          email,
          refreshToken,
          accessToken: tokenJson.access_token!,
          tokenExpiresAt,
          connectedById: actorId,
        },
        update: {
          email,
          refreshToken,
          accessToken: tokenJson.access_token!,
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

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        refresh_token: row.refreshToken,
        grant_type: 'refresh_token',
      }),
    });
    const data = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!res.ok || !data.access_token) {
      throw new BadRequestException(
        'Token Google đã hết hạn hoặc bị thu hồi. Vui lòng kết nối lại tài khoản Google.',
      );
    }
    await this.db.googleIntegration.update({
      where: { id: 'default' },
      data: {
        accessToken: data.access_token,
        tokenExpiresAt: new Date(Date.now() + (data.expires_in ?? 3500) * 1000),
      },
    });
    return data.access_token;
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
                    className: { equals: c, mode: 'insensitive' as const },
                  }))
                : []),
            ],
          },
          select: { id: true, email: true, active: true },
        });
        for (const u of extra) userMap.set(u.id, { email: u.email, active: u.active });
      } else if (cls.accessMode === 'OPEN_TO_ALLOWED' && members.length === 0) {
        const extra = await this.db.user.findMany({
          where: { active: true, examAccess: true, roles: { has: 'STUDENT' } },
          select: { id: true, email: true, active: true },
        });
        for (const u of extra) userMap.set(u.id, { email: u.email, active: u.active });
      }
    }

    const activeUsers = Array.from(userMap.values()).filter((u) => u.active);
    const emails = Array.from(
      new Set(
        activeUsers
          .filter((u) => u.email && u.email.includes('@'))
          .map((u) => u.email!.trim().toLowerCase()),
      ),
    );
    const missingEmailCount = activeUsers.filter((u) => !u.email || !u.email.includes('@')).length;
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
    const eventBody = {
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
      ...(!session.googleEventId
        ? {
            conferenceData: {
              createRequest: {
                requestId: randomUUID(),
                conferenceSolutionKey: { type: 'hangoutsMeet' },
              },
            },
          }
        : {}),
    };

    const url = session.googleEventId
      ? `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(session.googleEventId)}?sendUpdates=all`
      : `https://www.googleapis.com/calendar/v3/calendars/primary/events?conferenceDataVersion=1&sendUpdates=all`;

    const res = await fetch(url, {
      method: session.googleEventId ? 'PATCH' : 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(eventBody),
    });
    const data = (await res.json()) as {
      id?: string;
      hangoutLink?: string;
      conferenceData?: { entryPoints?: Array<{ entryPointType?: string; uri?: string }> };
      error?: { message?: string };
    };
    if (!res.ok || !data.id) {
      throw new BadRequestException(
        `Không tạo/đồng bộ được Google Meet: ${data.error?.message ?? 'Lỗi từ Google Calendar API.'}`,
      );
    }

    const meetUrl =
      data.hangoutLink ||
      data.conferenceData?.entryPoints?.find((e) => e.entryPointType === 'video')?.uri ||
      session.meetUrl;

    // Best-effort: try enabling auto-recording via Google Meet REST API v2
    const autoRecordingEnabled = await this.tryEnableMeetAutoRecording(accessToken, meetUrl);

    await this.db.$transaction(async (tx) => {
      await tx.onlineClassSession.update({
        where: { id: sessionId },
        data: { meetUrl, googleEventId: data.id! },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_GOOGLE_MEET_SYNCED',
          resourceId: sessionId,
          metadata: {
            classId,
            googleEventId: data.id,
            invitedCount: emails.length,
            autoRecordingEnabled,
            automated: actorId === null,
          },
        },
      });
    });

    return {
      meetUrl,
      googleEventId: data.id,
      invitedCount: emails.length,
      missingEmailCount,
      autoRecordingEnabled,
    };
  }

  private async tryEnableMeetAutoRecording(accessToken: string, meetUrl: string): Promise<boolean> {
    try {
      const codeMatch = /meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})/i.exec(meetUrl);
      if (!codeMatch) return false;
      const meetingCode = codeMatch[1]!.toLowerCase();
      const getRes = await fetch(
        `https://meet.googleapis.com/v2/spaces/${encodeURIComponent(meetingCode)}`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      if (!getRes.ok) return false;
      const space = (await getRes.json()) as { name?: string };
      if (!space.name) return false;

      const patchRes = await fetch(
        `https://meet.googleapis.com/v2/${space.name}?updateMask=config.artifactConfig.recordingConfig.autoRecordingGeneration`,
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

  async syncDriveRecordingForSession(
    actorId: string | null,
    classId: string,
    sessionId: string,
    manualDriveLinkOrId?: string,
  ) {
    await this.assertCanManageClass(actorId, classId);
    const session = await this.db.onlineClassSession.findFirst({
      where: { id: sessionId, classId },
    });
    if (!session) throw new NotFoundException('Không tìm thấy buổi học trong lớp này.');

    const accessToken = await this.getValidAccessToken();
    const { emails, missingEmailCount } = await this.getClassMemberEmails(classId);

    let fileId = extractDriveFileId(manualDriveLinkOrId) || session.googleDriveFileId || null;
    let fileName = '';

    if (!fileId) {
      // Search Google Drive for recent video recordings created near this session
      const fromIso = new Date(session.startsAt.getTime() - 30 * 60_000).toISOString();
      const toIso = new Date(session.endsAt.getTime() + 6 * 3600_000).toISOString();
      const q = `mimeType contains 'video/' and trashed = false and createdTime >= '${fromIso}' and createdTime <= '${toIso}'`;
      const searchRes = await fetch(
        `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&orderBy=createdTime%20desc&pageSize=10&fields=files(id,name,createdTime)`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      const searchData = (await searchRes.json()) as {
        files?: Array<{ id: string; name: string; createdTime: string }>;
        error?: { message?: string };
      };
      if (!searchRes.ok) {
        throw new BadRequestException(
          `Không truy vấn được Google Drive: ${searchData.error?.message ?? 'Lỗi Drive API.'}`,
        );
      }
      const match = searchData.files?.[0];
      if (!match) {
        throw new NotFoundException(
          'Chưa tìm thấy video ghi hình mới nào trên Google Drive trong khung giờ buổi học này. Hãy chờ Google xử lý bản ghi vài phút hoặc dán trực tiếp link Google Drive của video.',
        );
      }
      fileId = match.id;
      fileName = match.name;
    }

    // 1. Lock file against downloading/copying by viewers
    await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ copyRequiresWriterPermission: true }),
    });

    // 2. Grant strictly viewer ('reader') access to every student email in the class
    let grantedEmailsCount = 0;
    for (const email of emails) {
      const permRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions?sendNotificationEmail=false`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ role: 'reader', type: 'user', emailAddress: email }),
        },
      );
      if (permRes.ok) grantedEmailsCount++;
    }

    const previewUrl = `https://drive.google.com/file/d/${fileId}/preview`;
    await this.db.$transaction(async (tx) => {
      await tx.onlineClassSession.update({
        where: { id: sessionId },
        data: { googleDriveFileId: fileId, youtubeUrl: previewUrl },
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
      missingEmailCount,
    };
  }
}
