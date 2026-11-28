# UI/UX 2.0 changelog

## 28 November 2026 — source implementation, acceptance pending

- Read the complete master prompt; added the owner's explicit HSA/QDA logo restriction to AGENTS.md.
- Added scoped portal tokens/styles; redesigned the home, navigation, footer, login, overview and student history screens.
- Added `/exams` with real V-SAT/HSA/QDA filtering and `/exams/[examId]` details. Existing V-SAT routes remain.
- Replaced the shared HSA/QDA room renderer with independent room, dialog, stylesheet and result implementations. Removed decorative letter-block marks.
- Extracted transport/recovery without sharing room topology; isolated clock tick rendering; persisted question position; improved acknowledged-write and expired-phase recovery.
- Changed V-SAT and sectioned countdown displays to a server-anchored monotonic clock. No exam duration, answer key, grading rule or snapshot was changed.
- Added the selected combination to terminal result metadata and fixed sectioned attempt counts that omitted the optional branch.
- Added responsive, navigation, dialog-focus and result-metadata assertions. Preserved all existing tests and restricted direct integration runs to dedicated `_test` databases.
- Included a real V-SAT WebP preview in source packaging and documented its origin.
- Recorded evidence and blockers without claiming new deployment, reference similarity or runtime acceptance.
