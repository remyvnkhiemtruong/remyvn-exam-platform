# Security implementation and limits

Passwords use scrypt with random salt, N=32768, r=8, p=1 and 64-byte output. Session secrets are random 32-byte values; only a SHA-256 digest is stored in PostgreSQL. Sessions expire after 12 hours. Login replaces prior sessions for that user. Cookies are HttpOnly, SameSite=Strict and Secure in production. Production startup requires an HTTPS WEB_ORIGIN.

Origin checking and per-session CSRF tokens protect writes. Nest throttling limits requests; login has a lower limit and unknown-user passwords still incur a scrypt derivation. Frontend CSP uses per-request nonces and denies frames, objects, remote fonts and remote scripts. Portal rendering is dynamic so framework scripts can receive request nonces. Helmet adds API headers. Public questions are plain structured text, not arbitrary HTML; KaTeX uses trust=false and images are restricted to local `/images/` paths. Prisma parameterizes queries and the attempt row lock uses tagged `$queryRaw` parameters.

Attempts require ownership on every read, write, event, result and review. No client-provided deadline is accepted. Answer PATCH locks the row and validates the revision and deadline; submission locks the same row and stores the grade transactionally. One terminal submission exists per attempt. Published snapshots cannot be modified by the database role through ordinary UPDATE/DELETE. Active payloads do not include private answer keys.

Visibility/focus/fullscreen events are low-confidence technical events, not automatic accusations. No camera, microphone or screen recording is used. Audit metadata excludes response text and passwords. AnswerRevision is a protected academic record, not a public log.

## Before production

The implementation is not a completed security audit. Dependency audit and end-to-end tests are blocked in the handoff environment. A real lockfile, patched dependency graph, TLS, database least-privilege roles, encrypted off-host backups, a shared rate limiter and realistic load tests remain necessary. Redis is not yet a shared throttle store. Running multiple API instances behind an unreviewed proxy can affect rate limiting; do not blindly trust X-Forwarded-For.

There is no teacher/admin UI, manual-grade publishing workflow, password-reset UI or data-retention scheduler in this phase. Do not seed test users in production. Browser drafts reside on the device; a shared browser profile is not an isolation boundary. A conflict draft currently needs assisted recovery. The site makes no claim of absolute anti-cheat protection.
