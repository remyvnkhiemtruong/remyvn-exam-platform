# V-SAT interactions

Retain question navigation, per-statement radio groups, four-option controls, per-item matching dropdowns, text/numeric input, essay input, review flags and confirmation dialogs. These reference observations are distinct from the platform's deadline/recovery policy; see [VSAT.md](../../exams/VSAT.md).

The server still owns expiry, ownership, revisions and idempotent submission. Countdown display now uses a server timestamp and monotonic elapsed time instead of the device wall clock. Unknown exam/UI/structure versions fail explicitly instead of being rendered by a mismatched client. Existing autosave, conflict freeze and local draft preservation remain. All eight subject E2E cases are retained; a fresh run is pending.
