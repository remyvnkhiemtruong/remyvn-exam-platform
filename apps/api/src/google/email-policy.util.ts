import type {
  GoogleEmailAuditItem,
  GoogleEmailAuditResponse,
} from '../../../../packages/types/src/index.ts';

const VALID_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface UserEmailCandidate {
  id: string;
  username?: string;
  fullName?: string;
  className?: string | null;
  roles?: readonly string[];
  email: string | null;
  googleEmail: string | null;
  googleAccountId?: string | null;
  googleLinkedAt?: Date | string | null;
}

export type GoogleEmailAuditIssue = GoogleEmailAuditItem['issue'];

export interface GoogleEmailAuditQuery {
  issue?: GoogleEmailAuditIssue;
  q?: string;
  page?: number;
  pageSize?: number;
}

const ISSUE_LABEL_VI: Record<GoogleEmailAuditIssue, string> = {
  MISMATCH: 'Email hồ sơ khác email Google đã xác minh',
  MULTI_EMAIL_PROFILE: 'Hồ sơ chứa nhiều địa chỉ email',
  UNVERIFIED_ONLY: 'Chỉ có email hồ sơ, chưa liên kết Google OAuth',
  MISSING_BOTH: 'Chưa có cả email hồ sơ lẫn email Google',
};

export function isGoogleStrictVerifiedEmailOnlyEnabled(): boolean {
  return process.env.GOOGLE_STRICT_VERIFIED_EMAIL_ONLY?.trim().toLowerCase() === 'true';
}

export function parseNormalizedEmails(raw?: string | null): string[] {
  if (!raw) return [];
  return Array.from(
    new Set(
      raw
        .split(/[,;\s]+/)
        .map((e) => e.trim().toLowerCase())
        .filter((e) => VALID_EMAIL_RE.test(e)),
    ),
  );
}

function isStaffRoles(roles?: readonly string[]): boolean {
  if (!roles?.length) return false;
  return roles.includes('ADMIN') || roles.includes('TEACHER');
}

/**
 * Resolves the effective Google Meet invite & Drive recording viewer email(s) for a user.
 *
 * - When `strictVerifiedOnly === false` (default backward-compatible mode):
 *   merges both profile `email` and OAuth-verified `googleEmail` (matches legacy behavior).
 * - When `strictVerifiedOnly === true` (Mục 003 anti-share hardening):
 *   - For STUDENTS: uses ONLY the OAuth-verified `googleEmail` (prevents sharing Meet/Drive
 *     access by adding a second friend's email in the editable profile `email` field).
 *   - For STAFF (ADMIN/TEACHER, who are exempt from mandatory Google linking): prefers
 *     `googleEmail` if linked, otherwise falls back to profile `email`.
 */
export function selectEffectiveGoogleEmails(
  user: Pick<UserEmailCandidate, 'email' | 'googleEmail' | 'roles'>,
  strictVerifiedOnly = isGoogleStrictVerifiedEmailOnlyEnabled(),
): string[] {
  const verifiedEmails = parseNormalizedEmails(user.googleEmail);
  const profileEmails = parseNormalizedEmails(user.email);

  if (!strictVerifiedOnly) {
    return Array.from(new Set([...profileEmails, ...verifiedEmails]));
  }

  if (isStaffRoles(user.roles)) {
    return verifiedEmails.length > 0 ? [verifiedEmails[0]!] : profileEmails;
  }

  // Student in strict mode: strictly single verified Google OAuth email only
  return verifiedEmails.length > 0 ? [verifiedEmails[0]!] : [];
}

/**
 * Pure read-only audit helper (zero live Google API calls) that builds the exact
 * `GoogleEmailAuditResponse` contract so admins can inspect student email discrepancies
 * BEFORE turning on `GOOGLE_STRICT_VERIFIED_EMAIL_ONLY=true`.
 */
export function buildGoogleEmailAuditResponse(
  users: readonly UserEmailCandidate[],
  options: {
    strictVerifiedEmailOnly?: boolean;
    query?: GoogleEmailAuditQuery;
  } = {},
): GoogleEmailAuditResponse {
  const strictVerifiedEmailOnly =
    options.strictVerifiedEmailOnly ?? isGoogleStrictVerifiedEmailOnlyEnabled();
  const page = Math.max(1, Math.trunc(options.query?.page ?? 1));
  const pageSize = Math.max(1, Math.min(100, Math.trunc(options.query?.pageSize ?? 25)));
  const issueFilter = options.query?.issue;
  const searchTerm = options.query?.q?.trim().toLowerCase() ?? '';

  let totalStudents = 0;
  let verifiedLinkedCount = 0;
  let mismatchCount = 0;
  let multiEmailProfileCount = 0;
  let unverifiedOnlyCount = 0;
  let missingBothCount = 0;

  const flagged: GoogleEmailAuditItem[] = [];

  for (const u of users) {
    if (isStaffRoles(u.roles)) continue;
    totalStudents++;

    const profileEmails = parseNormalizedEmails(u.email);
    const verifiedList = parseNormalizedEmails(u.googleEmail);
    const verifiedGoogleEmail = verifiedList[0] ?? null;

    if (verifiedGoogleEmail) {
      verifiedLinkedCount++;
    }

    let issue: GoogleEmailAuditIssue | null = null;
    if (!verifiedGoogleEmail && profileEmails.length === 0) {
      missingBothCount++;
      issue = 'MISSING_BOTH';
    } else if (!verifiedGoogleEmail && profileEmails.length > 0) {
      unverifiedOnlyCount++;
      issue = 'UNVERIFIED_ONLY';
    } else if (profileEmails.length > 1) {
      multiEmailProfileCount++;
      issue = 'MULTI_EMAIL_PROFILE';
    } else if (profileEmails.some((e) => e !== verifiedGoogleEmail)) {
      mismatchCount++;
      issue = 'MISMATCH';
    }

    if (issue) {
      const linkedIso =
        u.googleLinkedAt instanceof Date
          ? u.googleLinkedAt.toISOString()
          : typeof u.googleLinkedAt === 'string'
            ? u.googleLinkedAt
            : null;
      flagged.push({
        userId: u.id,
        username: u.username ?? '',
        fullName: u.fullName ?? '',
        className: u.className ?? null,
        roles: [...(u.roles ?? ['STUDENT'])],
        profileEmail: u.email?.trim() || null,
        googleEmail: verifiedGoogleEmail,
        googleLinkedAt: linkedIso,
        issue,
        issueLabelVi: ISSUE_LABEL_VI[issue],
      });
    }
  }

  const filtered = flagged.filter((item) => {
    if (issueFilter && item.issue !== issueFilter) return false;
    if (!searchTerm) return true;
    return (
      item.username.toLowerCase().includes(searchTerm) ||
      item.fullName.toLowerCase().includes(searchTerm) ||
      (item.className ?? '').toLowerCase().includes(searchTerm) ||
      (item.profileEmail ?? '').toLowerCase().includes(searchTerm) ||
      (item.googleEmail ?? '').toLowerCase().includes(searchTerm)
    );
  });

  const total = filtered.length;
  const start = (page - 1) * pageSize;
  const items = filtered.slice(start, start + pageSize);

  return {
    strictVerifiedEmailOnly,
    summary: {
      totalStudents,
      verifiedLinkedCount,
      mismatchCount,
      multiEmailProfileCount,
      unverifiedOnlyCount,
      missingBothCount,
    },
    items,
    total,
    page,
    pageSize,
  };
}
