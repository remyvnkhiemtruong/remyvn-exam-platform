# Testing

28 November recheck: `scripts/check-and-deploy.ps1` selects installed Google Chrome, runs the complete verification workflow and deploys only after success. `EXAM_BROWSER_CHANNEL=chrome` can also select Chrome for individual runs. Verification defaults to one build worker; set EXAM_BUILD_CPUS explicitly to change that. Test setup and the new real-database section-expiry regression require a database ending in `_test`. See [DEBUG_RECHECK_2026-11-28.md](DEBUG_RECHECK_2026-11-28.md) for actual results and remaining service/access blockers.

## Checks that ran

`node --test tests/unit/*.test.ts`: 26 passed, 0 failed. The tests cover registry activation, eight full paper shapes, clock/offset, false versus unanswered, partial progress, type-aware answer validation, normalization, word counting, terminal states, all 16 true/false patterns, matching partial credit, fraction acceptance, pending essay totals, salted hashing, random session tokens and draft recovery under stale/acknowledged revisions.

The editor-bundled TypeScript 6.0.3 compiler was available for offline verification. `scripts/check-source.mjs` transpiles TS/TSX, parses JSON and resolves relative imports. `scripts/check-packages.mjs` performs a real typecheck of the three dependency-free packages. These checks do not replace the configured TypeScript 5.9 dependency-aware checks for the frontend/API.

`docker compose config --quiet` passed using the generated local `.env`. This validates Compose syntax/interpolation, not container startup or image builds.

## Running the full workflow

1. `pnpm install`, retain the real lockfile, `pnpm db:generate`.
2. Start a dedicated PostgreSQL test database, export its URL and the development passwords, migrate and seed it.
3. `pnpm lint`, `pnpm typecheck`, `pnpm test:vitest`, `pnpm build`.
4. `pnpm test:integration`: real Nest/Supertest tests for auth, Origin/CSRF, public catalog, answer-key secrecy, ownership, save/recover, revision conflicts, idempotent creation/submission, late rejection, result/review release and immutable snapshots.
5. `pnpm exec playwright install chromium`; run `pnpm exec playwright test tests/e2e` for the eight subject flows, refresh, offline edits/reconnect, literature pending grading and mobile portal.

The host-run workflow has passed 7 real Nest/PostgreSQL integration tests, both application builds and 9 browser tests. Reports are retained under `verification-results/`; see VERIFICATION for the latest confirmed source scope. Integration tests require the compiled API and resolve runtime dependencies from its package context to preserve decorator metadata.

`node scripts/verify-local.mjs --screenshots` runs the workflow on an isolated `exam_test` database. It does not drop an existing database, reset existing passwords or publish a site. Development ports are configurable; defaults avoid the system's existing Redis service.

The verifier reads PostgreSQL/Redis published ports from `docker compose port` rather than assuming the port in an old URL. It waits for command stdout to close and falls back to inspecting only the container's port mappings if needed. Local `localhost` URLs are normalized to IPv4 loopback, matching the default Compose bindings. Before Prisma migrations, it checks TCP connectivity from the Windows host with a bounded retry. Container health checks alone do not validate this route. The report records only host/port, never credentials. A failed host connection stops verification and deployment. Browser-only mode also checks the configured local endpoints but does not start or inspect Docker.

If inspection confirms that a local db/redis container has no published TCP binding (for example `compose port` returns `:0` and `compose ps` only shows `5432/tcp`), full verification can repair that service once with `compose up -d --wait --no-deps --force-recreate SERVICE`. It first requires a named volume mounted at the expected data directory, then verifies that the replacement uses exactly the same volume. It does not use volume deletion or renewal flags, change passwords or reset data. Invalid bindings, unknown storage and a second failed publication stop the workflow. A successful repair still requires host TCP, Prisma, integration and Chrome checks before deployment.

`--browser-only --screenshots` performs web typecheck/build, browser scenarios and screenshot capture after a UI change, using the already-prepared test database and a separate report.

The Playwright setup project signs in once through the student form and saves its state under the ignored `test-results/.auth/` directory. Desktop and mobile contexts share this session, with one worker to avoid concurrent changes to the same student's attempts. The login helper verifies the current account before reusing it. This avoids exhausting the production login limit as the suite grows; it does not bypass or relax throttling. Treat saved authentication state as a secret and never commit or publish it.

Browser projects depend on one setup test that signs in through the real student form and saves session state under ignored `test-results/.auth`. Each scenario gets its own browser context with that session. This avoids exceeding the unchanged eight-logins-per-minute limit as the suite grows. Run these tests serially against a dedicated test account; a separate login for the same account invalidates its saved session.

## Visual regression

`pnpm exec playwright test tests/visual --update-snapshots` creates initial implementation baselines; review them before committing. Then `pnpm test:visual` compares against the reviewed baseline. There are no fabricated snapshots in this repository. Timer and candidate fields are masked; content and controls are not.

Home/V-SAT screenshots are written to test-results. Four room snapshots use 1400 × 754. These use authored development content and therefore cannot be compared blindly pixel-for-pixel to the copyrighted/reference question text. A fidelity review must compare geometry, tokens and controls at equivalent scroll positions and explicitly define masks and measurement method. No 95% claim is currently supported.

## Load and accessibility

`tests/performance/submit.js` is a k6 scenario requiring a dedicated URL and a distinct `load.N` user per VU. It is not a result or a full workload model. Expand it with realistic answer intervals, staggered starts and synchronized submission waves, observe database pooling and tune for 100–1,000 users. Avoid reusing one account because login invalidates its previous sessions.

Perform keyboard and screen-reader checks, high zoom, reduced motion, mobile table overflow and contrast measurements. The reference cyan UI and proposed state colors need a dedicated accessibility review. No WCAG 2.2 AAA certification is asserted.

## Anti-Account-Sharing Verification Suite (18 December 2026)

Dedicated isolated tests verify device trust, Google OIDC RS256 re-verification, attempt locking, transfer approval RBAC, PostgreSQL concurrency, Redis failover, and two-browser Playwright flows without adding any authentication bypass to application code:

- **Unit & Mock Service Suite (`vitest run`)**: `tests/vitest/security-store.test.ts` (14), `tests/vitest/auth-anti-share.test.ts` (30), `tests/vitest/attempt-locking.test.ts` (18), `tests/vitest/risk-engine.test.ts` (17), `tests/vitest/security-admin.test.ts` (15), `tests/vitest/anti-share-helpers.test.ts` (10) — plus existing unit & Vitest regression suites (74 Node unit tests + 217 total Vitest tests).
- **Real PostgreSQL 17 + Redis 7 Integration & Concurrency (`vitest.integration.config.ts`)**:
  - `tests/integration/api.test.ts` (9)
  - `tests/integration/anti-share-auth-and-devices.test.ts` (6 — Cases 1, 2, 4, 9, 10 with TCP Redis outage proxy, 11)
  - `tests/integration/anti-share-transfer-and-expiry.test.ts` (5 — Cases 3 OIDC barrier race, 5, 7, 8, 12)
  - `tests/integration/anti-share-concurrency.test.ts` (5 — Case 6 concurrent PostgreSQL lock & CAS tests)
- **Playwright Two-Browser E2E (`tests/helpers/anti-share-playwright.config.ts`)**:
  - `tests/e2e/anti-share-two-browsers.spec.ts` runs independent BrowserContext A (exam taker), BrowserContext B (second device), and Teacher BrowserContext against a local RS256 OIDC mock (`GOOGLE_AUTH_URL` / `GOOGLE_TOKEN_URL` / `GOOGLE_JWKS_URL` / `GOOGLE_USERINFO_URL` / `GOOGLE_ISSUER` on `127.0.0.1`), capturing screenshots to `test-results/anti-share-01..04.png`.
- **Google OAuth real-provider note**: Local verification uses a real RS256 JWKS OIDC server on `127.0.0.1`; before enabling `ANTI_SHARE_DEVICE_POLICY_ENABLED=true` in production, verify one live Google OAuth login callback and one Google Meet/Drive sync against the configured production OAuth client.
