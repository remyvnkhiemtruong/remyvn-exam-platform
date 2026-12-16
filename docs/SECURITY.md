# Security Implementation and Posture

## Authentication, Sessions & Cookies

- Passwords use Node `scrypt` (`N=32768`, `r=8`, `p=1`, 16-byte random salt, 64-byte derived key) compared with `timingSafeEqual`. Unknown usernames still execute a dummy `scrypt` derivation to reduce timing side channels.
- Session secrets are 32-byte cryptographically random values; only SHA-256 digests are stored in PostgreSQL (`Session.tokenHash`).
- Session cookies (`exam_session`) are set with `HttpOnly`, **`SameSite=Lax`** (required to preserve authentication across Google OAuth redirect callbacks), and `Secure` in production.
- Idle session TTL is **12 hours**; rolling refresh (`/api/v1/auth/refresh`) extends sessions up to a hard maximum lifetime of **7 days** (`MAX_SESSION_AGE_MS`). Login and password changes rotate tokens and revoke prior sessions for that user.
- Production startup requires HTTPS `WEB_ORIGIN` and `DATABASE_URL`.

## CSRF, Origin & Rate Limiting

- All non-`GET/HEAD/OPTIONS` API requests are validated against an exact `Origin` allowlist **before** JSON body parsing, plus a constant-time (`timingSafeEqual`) per-session `X-CSRF-Token` header check on authenticated writes.
- Global rate limiting (`@nestjs/throttler`) uses a **Redis-backed `RedisThrottlerStorage`** when `REDIS_URL` is configured, with automatic in-memory fallback when Redis is unset or transiently unavailable. Stricter per-route throttles protect `/auth/login`, `/auth/change-password`, `/auth/register-temp`, `/auth/google/link-url`, and `/admin/google/auth-url`.
- `trust proxy` is restricted to `loopback, linklocal, uniquelocal`.

## RBAC & Data Access Isolation

- Roles (`ADMIN`, `TEACHER`, `STUDENT`) are enforced strictly at the API layer (`AuthGuard`, `AdminGuard`, and service-level class/attempt ownership checks).
- `TEACHER` accounts are scoped to students, online classes, attendance, discussions, and grading attempts belonging to classes they are assigned to (`OnlineClassTeacher`), and are blocked from mutating `OFFICIAL`/`INTERNAL` exams, global exam-type settings, or other teachers' classes.
- First-login onboarding is enforced server-side: accounts with `mustChangePassword=true` can only access `/auth/me`, `/auth/change-password`, and `/auth/logout`; accounts requiring Google linking (`mustLinkGoogle=true`) can only access onboarding routes until linked.

## Exam Integrity & Content Security

- Attempts require ownership on every read, autosave, event, submission, result, and review. No client-provided deadline is trusted; server-side `FOR UPDATE` row locks enforce revision ordering, deadline checks, and single terminal submission.
- Published `ExamVersion` snapshots are immutable; active attempt payloads never include private answer keys or solutions. Answer review (`/review`) is gated by explicit Admin/Teacher `answersPublished` publication.
- Frontend CSP (`apps/web/src/proxy.ts`) uses per-request nonces and denies frames, objects, remote fonts, and remote scripts. KaTeX renders with `trust: false`.
- Uploaded question images (`/api/v1/uploads/<uuid>.<ext>`) are validated by MIME allowlist, size limit (≤ 5 MB), magic bytes (`PNG/JPEG/GIF/WEBP`), UUID filename, and served with `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; sandbox`.

## Google Integration

- Google OAuth callbacks bind HMAC-signed `state`, single-use server nonce, and an `HttpOnly` cookie nonce verified with `timingSafeEqual`.
- Institutional Google OAuth `refreshToken` and `accessToken` support AES-256-GCM encryption at rest when `GOOGLE_TOKEN_ENCRYPTION_KEY` is configured (`apps/api/src/common/crypto.ts`).

## Remaining Operational Conditions

- Do not claim formal security certification without an independent penetration test and full dependency audit.
- Configure `GOOGLE_TOKEN_ENCRYPTION_KEY` and `GOOGLE_STATE_SECRET` in production environments, enforce encrypted off-host database backups, and run load tests in a dedicated staging environment before scaling beyond a single VPS instance.
