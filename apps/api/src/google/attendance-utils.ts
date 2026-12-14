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

function emailLocalParts(rawEmail: string | null): string[] {
  if (!rawEmail) return [];
  return rawEmail
    .split(/[,;\s]+/)
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.includes('@'))
    .map((e) => e.split('@')[0]!.replace(/[^a-z0-9]/g, ''));
}

/**
 * Unambiguously matches a Google Meet participant to a student in the class roster:
 * 1) Exact permanent googleMeetUserId match (previously verified or auto-bound)
 * 2) Exact normalized fullName match
 * 3) Exact token-set match (handles "Vy Trần Phạm Tường" vs "Trần Phạm Tường Vy")
 * 4) Compact email local-part or username match (when displayName is an email/handle)
 */
export function matchMeetParticipantToStudent(
  googleUserId: string | null,
  displayName: string,
  candidates: ClassStudentCandidate[],
): ClassStudentCandidate | null {
  if (googleUserId) {
    const byId = candidates.filter((c) => c.googleMeetUserId === googleUserId);
    if (byId.length === 1) return byId[0]!;
  }

  const norm = normalizeVietnameseName(displayName);
  if (!norm) return null;

  // Strip optional class prefix like "12A6 - Trần Phạm Tường Vy" or "12C4 Trương Trúc Quỳnh"
  const normNoClass = norm.replace(/^(?:10|11|12)[a-z]\d+\s+/, '').trim();
  const forms = normNoClass && normNoClass !== norm ? [norm, normNoClass] : [norm];

  for (const f of forms) {
    const exact = candidates.filter((c) => normalizeVietnameseName(c.fullName) === f);
    if (exact.length === 1) return exact[0]!;
  }

  for (const f of forms) {
    const tk = tokenKey(f);
    if (tk.split(' ').length >= 2) {
      const tokenMatches = candidates.filter(
        (c) => tokenKey(normalizeVietnameseName(c.fullName)) === tk,
      );
      if (tokenMatches.length === 1) return tokenMatches[0]!;
    }
  }

  // Match if displayName contains an email address or matches a unique email local-part / username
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
