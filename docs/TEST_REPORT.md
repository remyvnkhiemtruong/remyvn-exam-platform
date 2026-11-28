# UI/UX 2.0 handoff and test report

Date: 28 November 2026. **Source implementation is reviewable; integrated acceptance and deployment are incomplete.** The owner explicitly excludes HSA/QDA logos. These names are plain text in the new overview, room, introduction, choice and result screens.

## Changed routes and behavior

| Routes                                                         | Source change                                                                                                            |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `/`                                                            | Real V-SAT preview, three active exam cards, other registry entries, real published-paper lists and practical navigation |
| Shared portal shell                                            | Header, six-exam disclosure, footer, dark tokens, larger text/controls and scoped styles                                 |
| `/login`                                                       | Explicit accessible names, validation descriptions and password visibility                                               |
| `/exams`, `/exams/[examId]`                                    | Cross-exam search/filter/detail using the existing real API                                                              |
| `/vsat` and existing subject/catalog/detail/instruction routes | Retained behavior; scoped portal styling; no format change                                                               |
| `/hsa`, `/qda`                                                 | Structure, timed parts, branch explanations, sources, practice differences and actual paper metadata                     |
| `/student`                                                     | Resume/history, status filtering and truthful counts from the most recent 20 records                                     |
| HSA/QDA room routes                                            | Independent layouts, controls, dialogs, local navigation recovery and clock rendering                                    |
| HSA/QDA result routes                                          | Independent result layouts, actual scores/capacities and selected combination                                            |
| V-SAT room                                                     | Reference structure retained; monotonic countdown and supported-version validation added                                 |

No public registration, payment, advertising, AI product feature, new teacher workflow or fabricated statistics were introduced. V-ACT, H-SCA and THPT remain deferred.

## Executed checks in this session

| Check                                                        | Actual outcome                                                                                                                                              |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node --test tests/unit/*.test.ts`                           | 61 passed, 0 failed (service endpoints, missing bindings, volume guards and command capture included)                                                       |
| `node node_modules/vitest/vitest.mjs run`                    | 1 scoring test passed                                                                                                                                       |
| API TypeScript compilation                                   | Passed                                                                                                                                                      |
| Final lint, formatting and all five typechecks               | Passed after final code edits                                                                                                                               |
| Playwright discovery                                         | 17 tests discovered across seven files; discovery is not execution                                                                                          |
| `node scripts/verify-local.mjs --browser-only --screenshots` | Latest recheck with Google Chrome selected: typecheck and complete production web build passed with one worker; browser startup failed at PostgreSQL P1001. |
| `node scripts/verify-local.mjs --screenshots`                | Failed at Docker named-pipe permission check                                                                                                                |
| Real PostgreSQL integration attempt on `exam_test`           | Suite initialization failed with Prisma P1001 at `localhost:55432`; all nine cases unexecuted                                                               |
| Targeted portal/HSA/QDA Playwright attempt on `exam_test`    | Web-server startup failed with the same unavailable database; no new flow/screenshots accepted                                                              |
| Native browser preview                                       | localhost/127.0.0.1 navigation timed out                                                                                                                    |
| SSH                                                          | Connection denied before authentication; no UI/UX 2.0 deployment                                                                                            |
| Palette ratios                                               | Selected sRGB ratios calculated; see ACCESSIBILITY_REPORT                                                                                                   |

Earlier parallel builds encountered EPERM in generated output. The latest one-worker production build passed. The current blockers are Docker/database access, interrupted Chrome control and SSH; see [the recheck report](DEBUG_RECHECK_2026-11-28.md). No checks were skipped/removed to obtain a pass. The previous host report was preserved as `verification-results/pre-ui2-full-verification.json`; it does not certify this revision. Current partial reports and diagnostic logs remain in ignored verification directories.

## Research and comparison

See [V-SAT](exam-research/vsat/sources.md), [HSA](exam-research/hsa/sources.md) and [QDA](exam-research/qda/sources.md) for URLs, dates and verification limits. Reference rules remain versioned independently: V-SAT 60/90-minute subjects, HSA 75/60/60, QDA 80/55/60 and their different combination windows. Official QDA room geometry is unavailable; a HSA screenshot is not substituted as evidence. No new 2027 rule or 95% similarity claim is made.

The [comparison](EXAM_UI_COMPARISON.md) describes source-level before/after changes. The actual earlier V-SAT screenshot was opened and reused as the home preview; fresh after-screenshots, pixel diff and SSIM remain pending. [Accessibility](ACCESSIBILITY_REPORT.md), [performance](PERFORMANCE_REPORT.md) and [security](SECURITY_REVIEW.md) distinguish source work from measured acceptance.

## Important files

- `apps/web/src/design-system/`: scoped tokens/layouts.
- `apps/web/src/app/(portal)/page.tsx`, `components/layout/site-shell.tsx`: home and navigation.
- `features/sectioned/Entry.tsx`, `app/(portal)/exams/`: real catalog/overview/detail flow.
- `exam-clients/hsa/versions/2025/`, `exam-clients/qda/versions/2025/`: independent rooms/results.
- `exam-clients/sectioned/use-session.ts`: transport/recovery, without room layout.
- `packages/exam-core/src/index.ts`: monotonic countdown.
- `apps/api/src/exam-attempts/attempt.service.ts`: branch result metadata and accurate question count.
- `tests/e2e/portal-ui2.spec.ts`, existing sectioned/integration tests: added acceptance assertions.

## Remaining work before production

Run both documented local verification commands in the normal host environment, fix any actual failures, inspect new desktop/tablet/mobile captures, audit the reference/contrast gaps, and obtain appropriate performance/recovery evidence. See [KNOWN_ISSUES](KNOWN_ISSUES.md) and [acceptance checklist](IMPLEMENTATION_PROGRESS.md). The basic authored papers and missing trial-item/manual-grading support prevent claiming complete official exam readiness.

Build/run/deploy commands are in [UI_UX_2.0_PLAN.md](UI_UX_2.0_PLAN.md). Eventual VPS deployment is already authorized by the owner, but this revision has not passed its required gates and the session cannot establish SSH. No secret needs to be embedded in a script.

## Final static verification

All 12 final checks passed: lint, formatting, the five dependency-aware TypeScript checks, source parsing (102 files), 47 unit tests, API compilation, browser discovery and deployment packaging. The exact outcomes are in `verification-results/ui2/static-checks.json`. Packaging included 144 source files and the 44,970-byte real WebP preview; packaging is not publication. The final recovery test covers JSON field ordering so a committed save is not mistaken for a conflicting answer. Navigation saves retain the position actually acknowledged by the server; rapid duplicate advancement is blocked before queueing.
