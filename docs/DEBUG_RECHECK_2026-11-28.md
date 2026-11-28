# Chrome and command-line recheck — 28 November 2026

Requested scope: inspect/debug the application again with Google Chrome and CMD, then deploy only after verification succeeds. The existing VPS authorization remains valid. **No new deployment occurred.** HSA/QDA logo exclusions remain in source.

## Debug fixes

- HSA/QDA finish confirmation is bound to its section number. If time expires while confirmation is open, the same dialog cannot reopen when the next section begins. Both real-API browser flows now expire the current test section through the dedicated test database and assert that the next section has no stale dialog. No fake API or production data is used for this case.
- The new expiry test initially exposed a Playwright CommonJS import error. Replaced `import.meta` resolution with an absolute package path; discovery now lists all 17 tests again.
- Browser authentication setup and expiry mutation refuse databases whose names do not end in `_test`, and refuse production mode.
- Verification defaults to one build worker. After an earlier EPERM in generated route output, the complete one-worker production web build passed. No filesystem ACL or security protection was weakened.
- `EXAM_BROWSER_CHANNEL=chrome` selects installed Google Chrome for the test projects and public captures. Default Chromium behavior remains available when this option is unset. Reports record the selected channel; selection alone does not prove that browser tests executed.
- Added `scripts/check-and-deploy.ps1`: run the complete local workflow with Chrome, then call the existing VPS deploy/public verification script only when the workflow returns success. The script contains no passwords.

## Actual results

| Check                                                                        | Outcome                                                                                                                                                                                          |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Chrome: public home, HSA and QDA                                             | Pages and real paper lists loaded using the existing test session; no errors/warnings in the captured logs. These are the older deployed interface, not UI/UX 2.0. No new attempts were created. |
| Further Chrome inspection                                                    | Native browser connection became unavailable; no additional route/viewport acceptance claimed.                                                                                                   |
| CMD full local verification                                                  | Stopped at Docker named-pipe permission denial.                                                                                                                                                  |
| CMD browser-only workflow, Chrome selected, one worker                       | Web typecheck and complete production build passed. Browser web-server startup failed with Prisma P1001 at localhost:55432; no new E2E cases passed.                                             |
| Final lint, formatting, five typechecks, source parsing, units and API build | All passed; 47 unit cases and 102 parsed/transpiled sources.                                                                                                                                     |
| Playwright discovery                                                         | 17 tests across seven files; discovery is not execution.                                                                                                                                         |
| Source packaging                                                             | 144 files; preview asset included; credentials/volumes excluded.                                                                                                                                 |
| `check-and-deploy.ps1` execution                                             | Failed safely at Docker verification and reported that no deployment was attempted.                                                                                                              |
| Read-only SSH probe                                                          | Denied before authentication.                                                                                                                                                                    |
| Docker escalation request                                                    | Rejected by the session policy because sandbox escalation is disabled. No alternative route was used to bypass that restriction.                                                                 |

Evidence: `verification-results/browser-verification.json`, `verification-results/full-verification.json`, and `verification-results/ui2/static-checks.json`. These directories are ignored by git. Earlier reports do not replace fresh integration/browser acceptance.

## Follow-up: host reports Prisma P1001

The owner's normal CMD run started healthy PostgreSQL and Redis containers, queried the isolated database inside PostgreSQL and generated Prisma successfully. Migration then failed at `localhost:55432`; deployment correctly stopped. This is separate evidence from the restricted tool-shell Docker failure above.

Compose binds the development ports to `127.0.0.1`. The local DNS lookup returned `::1` before `127.0.0.1`; an address-family mismatch is a possible cause, not a proven diagnosis. The verifier now discovers the actual published ports through `docker compose port`, uses explicit loopback endpoints in child-process URLs and checks host TCP connectivity before migration. Credentials, query parameters and the dedicated `exam_test` database are preserved. `.env.example` now uses IPv4 loopback; the private `.env`, database volumes and passwords were not changed.

After this fix, lint, repository formatting, all 52 Node unit tests and executable/configuration checks passed. Five new cases cover credentials/query preservation, stale port correction, Docker IPv4/IPv6 bindings, Redis database indexes and rejection of nonlocal/invalid targets. A short direct probe from the tool environment returned PostgreSQL `ECONNREFUSED` at `127.0.0.1:55432`; Redis at `127.0.0.1:56379` accepted TCP. The full retry still stopped on Docker named-pipe access denial, so migration/Chrome/deployment acceptance remains incomplete. A normal host CMD rerun is required to verify the discovered port and the fix end to end. Do not infer successful authentication or migration from a successful TCP probe.

## Confirmed follow-up: PostgreSQL has no published host port

The owner ran Docker directly in CMD: `docker compose port db 5432` returned `:0`; `docker compose ps db` listed the healthy container with only `5432/tcp`. This confirms that PostgreSQL had no host port mapping, rather than demonstrating an IPv6 resolution failure. The earlier localhost explanation was only a hypothesis and did not fix this condition.

The verifier now falls back to inspecting the container's TCP bindings. When those bindings are absent, it can recreate only the affected local db/redis service once, after verifying its named data volume. It checks that the replacement retains the exact same volume before resolving the port again. Existing passwords/data are not reset, volumes are not deleted, and malformed/unrecognized output does not authorize repair. The configured Compose loopback mapping remains unchanged. Host TCP, migrations and all later acceptance gates still apply.

Also fixed a separate runner defect: captured commands waited for `exit` instead of `close`, so pending stdout could be read too early. Regression coverage simulates trailing pipe data after exit and checks real subprocess UTF-8 output, failure exit status and spawn failure. A first inherited-grandchild test was unsuitable for this environment's process lifecycle; it was replaced with a deterministic event-order test plus real subprocess cases. Port parsing now accepts terminal colors and Windows whitespace. Only port output and narrowly selected inspect fields are read; full container environments and credentials are not logged.

After the final changes, lint, repository formatting, all 61 Node unit tests, executable/configuration checks, parsing of 104 TS/TSX sources and packaging of 146 source files passed. The full retry from the tool environment still stopped at Docker named-pipe permission denial. The owner's earlier partial report is preserved as `verification-results/host-port-failure.json`. Neither repair nor deployment has been executed from this environment. Runtime success must be observed from the owner's normal CMD workflow.

References: [Node child-process close/exit semantics](https://nodejs.org/api/child_process.html#event-close) and [Docker Compose container recreation and volume preservation](https://docs.docker.com/reference/cli/docker/compose/up/).

## Finish from a normal local CMD

Run from the project directory with Docker Desktop and Google Chrome available:

```bat
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/check-and-deploy.ps1
```

This runs the real database setup, lint/format/types, unit/integration, API/web builds, Chrome E2E and captures. It deploys only after those commands succeed, then checks public HTTPS and captures the deployed portal. SSH authentication remains interactive. A failed step stops the command; it never marks a partial run as successful.

Fresh browser screenshot review, reference similarity, accessibility/performance measurements and the existing practice-paper limitations remain documented in TEST_REPORT and KNOWN_ISSUES. No official-room fidelity or school-wide readiness certification is implied by a successful build.
