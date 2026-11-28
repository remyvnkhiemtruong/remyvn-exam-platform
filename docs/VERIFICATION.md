# Verification report - 2026-11-28

## Shared HSA/QDA renderer - 28 November 2026

Both exams use the existing HSA layout through shared room and results components. Web typecheck, lint for the renderer, and all 61 Node unit tests passed. The production web build passed with an isolated output directory after the default output path failed with EPERM. Browser verification stopped at the PostgreSQL TCP check (127.0.0.1:55432, EACCES), so the shared layout still needs a browser acceptance run.

## UI/UX 2.0 - earlier source revision

The complete master prompt was read and the portal plus independent HSA/QDA room/result changes were implemented. The owner's HSA/QDA logo exclusion is enforced in source. Fresh unit tests passed 47 cases; Vitest and API compilation passed. The production web build subsequently passed with one worker. Real PostgreSQL/browser checks and VPS deployment remain blocked; see DEBUG_RECHECK_2026-11-28.md. See [TEST_REPORT.md](TEST_REPORT.md) and [IMPLEMENTATION_PROGRESS.md](IMPLEMENTATION_PROGRESS.md). Historical results below do not certify this revision.

## HSA/QDA release checks — 28 November

The full host run passed lint, formatting, all package/API/web typechecks, 44 Node unit tests, Vitest, real PostgreSQL API integration tests and both production builds. The subsequent browser report at `verification-results/browser-verification.json` passed all 12 tests (one real login setup plus 11 V-SAT/HSA/QDA/mobile scenarios) and both capture-stage tests (login setup plus capture). This confirms the repaired result assertions and session reuse under the unchanged login rate limit. The HSA and QDA room screenshots were visually reviewed; pixel similarity and load capacity were not measured.

SSH from this session to the authorized VPS was rejected before authentication on 28 November. The release can be packaged locally, but no new VPS deployment is confirmed by these local checks.

## Earlier V-SAT baseline — 27 November

The repository contains the portal and V-SAT implementation, original development papers, real NestJS/Prisma API and reproducible local verification scripts. This report records executed checks, not a production certification.

### Confirmed baseline checks

The completed host-run report is preserved at `verification-results/full-verification.json`. It originally lived under Playwright output; reports are now kept outside that directory so test cleanup cannot remove them. The targeted follow-up is `verification-results/browser-verification.json`. The agent inspected the saved reports and screenshots from the host-run commands.

| Check                                                                    | Confirmed outcome                                                                |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| PostgreSQL 17 and Redis 7 containers                                     | Healthy                                                                          |
| Dedicated PostgreSQL `exam_test`                                         | Created and migrated                                                             |
| Prisma 6.19 client and schema validation                                 | Passed                                                                           |
| Seed                                                                     | Six exam types, eight subjects, eight introductory papers, two development users |
| ESLint                                                                   | Passed                                                                           |
| Prettier                                                                 | Passed                                                                           |
| TypeScript 5.9: shared packages, API and web                             | Passed                                                                           |
| Node unit tests                                                          | 26 passed, 0 failed                                                              |
| Vitest scoring suite                                                     | 1 passed                                                                         |
| API build                                                                | Passed                                                                           |
| PostgreSQL API integration suite                                         | Passed                                                                           |
| Web production build, webpack                                            | Passed                                                                           |
| Browser flows                                                            | 9 passed: eight subjects and mobile                                              |
| Implementation screenshot capture                                        | Final targeted run passed on first attempt; six images reviewed                  |
| Reference-image pixel similarity                                         | Not measured                                                                     |
| Load, accessibility certification, production images and recovery drills | Not executed                                                                     |

The 7 API tests exercise public catalog access, Origin/CSRF/authentication checks, attempt ownership, hidden answer keys, duplicate-safe start/submit, answer revision/recovery, late answer rejection, release-gated review, immutable versions and concurrent login serialization. They load the compiled API so NestJS decorator metadata matches the actual server.

The six recovery tests added to the original twenty unit tests cover local drafts, owner/attempt separation, lost save responses, divergent revisions, invalid draft data and position recovery.

## Resolved setup issues

- The machine already had a service using port 6379. Project host ports are now PostgreSQL 55432 and Redis 56379, configurable through POSTGRES_PORT and REDIS_PORT. Container-internal ports remain 5432 and 6379.
- Prisma generation initially failed due to DNS restrictions; the client was generated successfully from the host session.
- The root integration test could not import reflect-metadata from another workspace package. Tests now load the compiled API through its own package context.
- API JSON type assertions were corrected after generating real Prisma types.
- Concurrent logins now serialize on the user row before replacing sessions.

## Execution restrictions

The agent's shell cannot access Docker's named pipe or localhost sockets and encountered EPERM while Next.js child processes created build directories. The equivalent host-run workflow successfully built the web application. These session restrictions are separate from application test outcomes.

No migration, seed, test, screenshot comparison, deployment or backup is marked successful merely because a script exists. No 95% visual similarity, 1,000-user capacity, WCAG AAA certification or one-minute RPO guarantee is asserted.

## Remaining acceptance work

The first screenshot review revealed capture during smooth scrolling and a portal scroll offset affecting room positioning. Room scrolling is now isolated, reduced-motion navigation is honored and capture waits for the intended question. The targeted browser workflow passed web typecheck/build, all 9 browser tests and the capture test after these final UI changes. All six final screenshots were opened and inspected; see SCREENSHOT_REVIEW.md. Reference pixel similarity, academically reviewed question content, load/accessibility measurements and production infrastructure remain outside confirmed results. No production publishing has been performed.
