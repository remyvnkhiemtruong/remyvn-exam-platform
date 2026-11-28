# UI/UX 2.0 — 28 November 2026

Scope: upgrade the existing portal, V-SAT, HSA and QDA. Keep the modular monolith, current routes, database snapshots and server enforcement. V-ACT, H-SCA and THPT remain available in the registry for future development. The owner explicitly excludes HSA and QDA logos, including decorative substitutes.

## Work performed

1. Read the complete 1,545-line master prompt and the architecture, requirements, API, database, testing, security, deployment and exam documents. Inspected current frontend, phase engine, catalog, attempt protocol and existing verification reports.
2. Rechecked primary V-SAT/HSA/QDA sources; recorded the evidence and missing official room references under `exam-research/`.
3. Introduced scoped portal tokens, redesigned home/navigation/footer, added a cross-exam bank and detail route, updated login, student history and exam overview pages.
4. Replaced the common HSA/QDA room renderer with independently owned room layouts, controls, dialogs, results and styles. Shared code is limited to session/recovery, countdown logic, result fetching and rich content rendering.
5. Corrected countdown reliance on the device wall clock, saved sectioned question position, preserved the selected combination in results and corrected attempt question counts.
6. Added responsive/navigation/dialog browser coverage, extended real-database assertions and retained all existing exam tests.

## Acceptance gates

The current revision is **not accepted for production**. Fresh browser execution, screenshots and integration are blocked by this execution environment. Earlier parallel builds hit EPERM; the latest one-worker production build passed. The complete workflow could not access Docker's named pipe. Native browser requests to local preview timed out. SSH is denied before authentication.

See [progress](IMPLEMENTATION_PROGRESS.md), [tests](TEST_REPORT.md), [comparison](EXAM_UI_COMPARISON.md) and [known issues](KNOWN_ISSUES.md). Previous successful runs describe the earlier revision and do not certify these changes.

## Local continuation

```powershell
node scripts/verify-local.mjs --screenshots
```

This exercises the isolated `exam_test` database, lint, formatting, typechecks, unit/integration, builds and browser tests. For a prepared database, the explicitly requested narrower command remains:

```powershell
node scripts/verify-local.mjs --browser-only --screenshots
```

Inspect the new screenshots and fix any failures before publication. Do not update visual baselines to make regressions disappear. Resolve reference gaps before claiming official visual fidelity. The existing owner authorization covers eventual deployment to the supplied VPS after acceptance; it does not make failed checks pass.

## Build and deployment

`pnpm build` builds the monorepo; the verification script resolves local executables when the workstation's global pnpm is broken. The VPS installer builds isolated API/web images sequentially. `scripts/prepare-deployment.mjs` now includes and requires the actual V-SAT preview asset. No secrets or test authentication state are packaged.

After successful acceptance, run `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy-vps.ps1 -Screenshots`. It uses interactive SSH authentication, retains existing accounts/volumes, checks trusted HTTPS and saves the public verification report. No deployment of UI/UX 2.0 is claimed here.
