export interface TimeInterval {
  startMs: number;
  endMs: number;
}

export interface ClassStudentCandidate {
  id: string;
  username: string;
  fullName: string;
  email: string | null;
  googleMeetUserId: string | null;
}

/**
 * Merges overlapping join/leave intervals (e.g., laptop + phone simultaneously)
 * and computes exact non-overlapping active duration in seconds.
 */
export function computeMergedDurationSeconds(intervals: TimeInterval[]): {
  durationSeconds: number;
  firstJoinedMs: number | null;
  lastLeftMs: number | null;
} {
  const valid = intervals
    .filter((iv) => Number.isFinite(iv.startMs) && Number.isFinite(iv.endMs) && iv.endMs > iv.startMs)
    .sort((a, b) => a.startMs - b.startMs);

  if (valid.length === 0) {
    return { durationSeconds: 0, firstJoinedMs: null, lastLeftMs: null };
  }

  const merged: TimeInterval[] = [{ ...valid[0]! }];
  for (let i = 1; i < valid.length; i++) {
    const cur = valid[i]!;
    const last = merged[merged.length - 1]!;
    if (cur.startMs <= last.endMs) {
      last.endMs = Math.max(last.endMs, cur.endMs);
    } else {
      merged.push({ ...cur });
    }
  }

  let totalMs = 0;
  for (const iv of merged) {
    totalMs += iv.endMs - iv.startMs;
  }

  return {
    durationSeconds: Math.max(0, Math.round(totalMs / 1000)),
    firstJoinedMs: merged[0]!.startMs,
    lastLeftMs: merged[merged.length - 1]!.endMs,
  };
}

/**
 * Strips Vietnamese diacritics and punctuation for fuzzy-safe name matching.
 */
export function normalizeVietnameseName(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenKey(norm: string): string {
  return norm
    .split(' ')
    .filter(Boolean)
    .sort()
    .join(' ');
}

function extractAllEmails(rawEmail: string | null): string[] {
  if (!rawEmail) return [];
  return rawEmail
    .split(/[,;\s]+/)
    .map((e) => e.trim().toLowerCase())
    .filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
}

function emailLocalParts(rawEmail: string | null): string[] {
  return extractAllEmails(rawEmail).map((e) => e.split('@')[0]!.replace(/[^a-z0-9]/g, ''));
}

function candidateNameForms(fullName: string): string[] {
  const norm = normalizeVietnameseName(fullName);
  if (!norm) return [];
  const noHonorific = norm.replace(/^(?:pgs\s+ts|pgs|gs|ths|ts|thay|co)\s+/, '').trim();
  return noHonorific && noHonorific !== norm ? [norm, noHonorific] : [norm];
}

/**
 * Unambiguously matches a Google Meet participant to a person in the class roster:
 * 1) Exact email match (resolved via Google People API) — ignores Google display name completely!
 * 2) Exact permanent googleMeetUserId match (previously verified or auto-bound)
 * 3) Exact normalized fullName match (ignoring optional class prefix or academic honorific)
 * 4) Exact token-set match (handles "Vy Trần Phạm Tường" vs "Trần Phạm Tường Vy")
 * 5) Unambiguous >=2-token subset match (handles "Trình Nguyễn" -> "Nguyễn Đăng Trình", "Duyen Ngoc" -> "Nguyễn Ngô Ngọc Duyên")
 * 6) Compact email local-part or username match
 */
export function matchMeetParticipantToStudent(
  googleUserId: string | null,
  displayName: string,
  candidates: ClassStudentCandidate[],
  resolvedEmails: string[] = [],
): ClassStudentCandidate | null {
  // 1. Primary: match strictly by verified email address (independent of Google display name)
  if (resolvedEmails.length > 0) {
    const emailSet = new Set(resolvedEmails.map((e) => e.trim().toLowerCase()).filter(Boolean));
    const byEmail = candidates.filter((c) =>
      extractAllEmails(c.email).some((em) => emailSet.has(em)),
    );
    if (byEmail.length === 1) return byEmail[0]!;
  }

  // 2. Permanent Google Meet user ID binding
  if (googleUserId) {
    const byId = candidates.filter((c) => c.googleMeetUserId === googleUserId);
    if (byId.length === 1) return byId[0]!;
  }

  const norm = normalizeVietnameseName(displayName);
  if (!norm) return null;

  // Strip optional class prefix ("12A6 - ...") or honorific ("ThS. ...")
  const normNoClass = norm.replace(/^(?:10|11|12)[a-z]\d+\s+/, '').trim();
  const normNoHonorific = normNoClass
    .replace(/^(?:pgs\s+ts|pgs|gs|ths|ts|thay|co)\s+/, '')
    .trim();
  const forms = Array.from(new Set([norm, normNoClass, normNoHonorific].filter(Boolean)));

  // 3. Exact full name
  for (const f of forms) {
    const exact = candidates.filter((c) => candidateNameForms(c.fullName).includes(f));
    if (exact.length === 1) return exact[0]!;
  }

  // 4. Exact token set (reordered full name)
  for (const f of forms) {
    const tk = tokenKey(f);
    if (tk.split(' ').length >= 2) {
      const tokenMatches = candidates.filter((c) =>
        candidateNameForms(c.fullName).some((cf) => tokenKey(cf) === tk),
      );
      if (tokenMatches.length === 1) return tokenMatches[0]!;
    }
  }

  // 5. Unambiguous >=2-token subset (e.g., "Trình Nguyễn" ⊂ "Nguyễn Đăng Trình")
  for (const f of forms) {
    const tokens = f.split(' ').filter((t) => t.length >= 2);
    if (tokens.length >= 2) {
      const subsetMatches = candidates.filter((c) =>
        candidateNameForms(c.fullName).some((cf) => {
          const cTokens = new Set(cf.split(' ').filter(Boolean));
          return tokens.every((t) => cTokens.has(t));
        }),
      );
      if (subsetMatches.length === 1) return subsetMatches[0]!;
    }
  }

  // 6. Match if displayName contains an email address or matches a unique email local-part / username
  const compact = norm.replace(/\s+/g, '');
  if (compact.length >= 5) {
    const emailMatches = candidates.filter((c) => {
      const locals = emailLocalParts(c.email);
      const userCompact = c.username.toLowerCase().replace(/[^a-z0-9]/g, '');
      return locals.includes(compact) || userCompact === compact;
    });
    if (emailMatches.length === 1) return emailMatches[0]!;
  }

  return null;
}

export const EARLY_JOIN_MS = 10 * 60 * 1000; // Allow joining Google Meet 10 minutes before start
const MAX_OVERTIME_MS = 6 * 3600_000; // Safety cap: max 6 hours past scheduled end
const STALE_MEET_CHECK_MS = 15 * 60_000; // Fail-safe if monitor stops refreshing for >15m
const POST_END_GRACE_MS = 3 * 60_000; // Brief grace right after endsAt awaiting first Meet check

export interface SessionLifecycleInput {
  startsAt: Date;
  endsAt: Date;
  googleEventId?: string | null;
  meetUrl?: string | null;
  teacherInMeet?: boolean;
  actualEndedAt?: Date | null;
  meetCheckedAt?: Date | null;
}

/**
 * Determines whether an online class session is UPCOMING, LIVE, or ENDED.
 * A session with Google Meet only ends once BOTH conditions are satisfied:
 * 1) Scheduled time has ended (`now > endsAt`), AND
 * 2) Teachers have left the Google Meet room (`actualEndedAt` recorded or `!teacherInMeet`).
 * If a teacher teaches past `endsAt`, the session stays LIVE (`isOvertime: true`) until they leave.
 */
export function computeEffectiveSessionStatus(
  session: SessionLifecycleInput,
  now: number,
): { status: 'UPCOMING' | 'LIVE' | 'ENDED'; isOvertime: boolean } {
  const startMs = session.startsAt.getTime();
  const endMs = session.endsAt.getTime();

  if (now < startMs - EARLY_JOIN_MS) {
    return { status: 'UPCOMING', isOvertime: false };
  }
  if (now <= endMs) {
    return { status: 'LIVE', isOvertime: false };
  }

  // Past scheduled end time (now > endsAt):
  if (session.actualEndedAt && session.actualEndedAt.getTime() >= endMs) {
    return { status: 'ENDED', isOvertime: false };
  }

  const hasManagedMeet = Boolean(
    session.googleEventId ||
      (session.meetUrl && /meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}/i.test(session.meetUrl)),
  );
  if (!hasManagedMeet) {
    return { status: 'ENDED', isOvertime: false };
  }

  // Teacher is actively teaching overtime in Google Meet
  const withinSafetyCap = now <= endMs + MAX_OVERTIME_MS;
  const checkIsFresh =
    !session.meetCheckedAt || now - session.meetCheckedAt.getTime() <= STALE_MEET_CHECK_MS;
  if (session.teacherInMeet && withinSafetyCap && checkIsFresh) {
    return { status: 'LIVE', isOvertime: true };
  }

  // Brief grace right after scheduled endsAt until the first post-endsAt Meet check completes
  const checkedAfterEnd =
    Boolean(session.meetCheckedAt) && session.meetCheckedAt!.getTime() >= endMs;
  if (!checkedAfterEnd && now <= endMs + POST_END_GRACE_MS) {
    return { status: 'LIVE', isOvertime: true };
  }

  return { status: 'ENDED', isOvertime: false };
}

export type AttendanceStatus = 'PRESENT' | 'PARTIAL' | 'ABSENT' | 'EXCUSED';

export function computeAttendanceStatus(
  durationSeconds: number,
  minAttendanceMinutes = 30,
): Exclude<AttendanceStatus, 'EXCUSED'> {
  const thresholdSeconds = Math.max(1, minAttendanceMinutes) * 60;
  if (durationSeconds >= thresholdSeconds) return 'PRESENT';
  if (durationSeconds > 0) return 'PARTIAL';
  return 'ABSENT';
}
