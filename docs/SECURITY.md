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
- Google identity re-verification (`AUTH_CHALLENGE_VERIFY`) is separated from initial account linking (`USER_LINK`), validates `id_token` cryptographic signatures against Google JWKS (`RS256`/`ES256`, `iss`, `aud`, `exp`, `nonce`, `email_verified`), compares `sub` against the stored `googleAccountId` in constant time, and never overwrites an existing Google link on mismatch.
- Institutional Google OAuth `refreshToken` and `accessToken` support AES-256-GCM encryption at rest when `GOOGLE_TOKEN_ENCRYPTION_KEY` is configured (`apps/api/src/common/crypto.ts`).
- **Measure 003 (`GOOGLE_STRICT_VERIFIED_EMAIL_ONLY`, default `false`)**: When enabled, student Google Meet invitations and Drive recording viewer grants use only OAuth-verified `googleEmail` (excluding unverified profile emails). Administrators can run `GET /api/v1/admin/security/google-email-audit` before enabling to resolve mismatched student emails.
- **Measures 032, 043, 044, 045, 047**: Drive recording sync locks `copyRequiresWriterPermission: true` and `writersCanShare: false`, inspects inherited permissions (`permissionDetails`), and fails closed (does not publish `youtubeUrl`) if any public (`anyone`/`domain`) share cannot be revoked. Meet creation best-effort attempts `accessType: RESTRICTED` where supported by the Google tier.

## Anti-Account-Sharing, Device Trust & Exam Locking (Feature-Flagged)

- **Browser Profiles & Single Active Session (`ANTI_SHARE_DEVICE_POLICY_ENABLED`, default `false`)**: Issues a server-generated `HttpOnly` `exam_device` cookie stored as a user-scoped SHA-256 hash (`TrustedDevice`), defaults to max **2 trusted browser profiles** and **2 self-replacements per 30-day rolling window**, and supports an explicit **shared-device mode** (shorter session, not added to trusted devices, clears local drafts on logout). Optional Web Crypto ECDSA P-256 non-extractable key proof-of-possession (`ANTI_SHARE_REQUIRE_DEVICE_POP`) binds browser keys to single-use server challenges.
- **Exam Attempt Locking & Approved Transfer (`ANTI_SHARE_EXAM_LOCK_ENABLED`, default `false`)**: Binds active `ExamAttempt` rows to `boundSessionId`, `boundDeviceId`, and monotonically increasing `controlVersion`. During `SIMULATION` or contest attempts, new logins never kick the active exam session; control transfers only after identity verification + scoped `TEACHER` (assigned `OnlineClass` only) or `ADMIN` approval (`ExamTransferRequest`) inside an atomic transaction (`user` → `attempt` → `ExamAttempt FOR UPDATE`), preserving original server deadlines and rejecting stale/offline writes from the previous device with HTTP `409 ATTEMPT_CONTROL_TRANSFERRED`.
- **Admin MFA & Step-Up (`ANTI_SHARE_ADMIN_MFA_ENABLED`, default `false`)**: Supports RFC 6238 TOTP (AES-256-GCM encrypted secret, replay-protected `lastUsedStep`), single-use 60-bit recovery codes, and WebAuthn Passkeys (`ES256`/`RS256`), plus a 15-minute step-up check (`STEP_UP_REQUIRED`) before sensitive security/policy/watermark actions.
- **Explainable Risk Monitoring & 90-Day Retention (`ANTI_SHARE_MONITORING_ENABLED`, default `true`, warn-only)**: Evaluates 7 behavioral signals with exponential decay, deduplication, and lab-IP CIDR exemptions (`ANTI_SHARE_LAB_IP_PREFIXES`), storing only redacted IP prefixes (`/24` IPv4, `/48` IPv6) and never raw tokens, cookies, OTPs, or answers. Monitoring records (`SecurityRiskEvent`, `SecurityAlert`, `ContentWatermarkGrant`) purge automatically after 90 days without touching `AuditLog` or academic records.
- **Exam Watermark (`ANTI_SHARE_WATERMARK_ENABLED`, default `false`)**: Displays an unobtrusive 8–10 character pseudonymous `traceCode` (never email/phone) in the exam room; every admin lookup is rate-limited, requires a reason, and writes `AuditLog` `WATERMARK_LOOKUP`.
- **Known Boundaries**: Revoking a web session does not automatically remove Google Meet/Drive permissions; downloaded files or external physical cameras cannot be blocked technically; a watermark identifies only the issued copy and is never sole proof of misconduct.

## Remaining Operational Conditions

- Do not claim formal security certification without an independent penetration test and full dependency audit.
- Configure `GOOGLE_TOKEN_ENCRYPTION_KEY`, `AUTH_MFA_ENCRYPTION_KEY`, and `GOOGLE_STATE_SECRET` in production environments, enforce encrypted off-host database backups, and run load tests in a dedicated staging environment before scaling beyond a single VPS instance.
