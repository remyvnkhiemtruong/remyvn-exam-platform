# CET screenshot implementation review

Follow-up scrollbar fix: the owner observed a document scrollbar alongside the question and answer-panel scrollbars. Both rooms are now fixed to the viewport, with document scrolling disabled only while a room exists. Grid children explicitly permit shrinking; inner panels contain overscroll. Portal/results document scrolling remains unchanged. The real-flow E2E scenario now checks document overflow, reachable finish controls and a stationary header at desktop/mobile viewport sizes. These added browser assertions require execution against the test database; test discovery alone is not a browser pass.

Reference supplied by the owner on 28 November 2026: https://tk.cet.vnu.edu.vn/ and fourteen screenshots spanning instructions, fullscreen entry, section introductions, interruption warning, answering, grouped passages, subject selection, finish confirmation and results. The public URL was retrieved and identifies the iTest reference service. No login or account creation was attempted.

## Visual decisions

| Reference state      | Implemented adjustment                                                                                                                                             |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Instructions         | Compact two-column desktop page: personal details at left, guide at right; blue header, red guide heading                                                          |
| Fullscreen entry     | Beige working surface, centered entry control; existing windowed practice fallback remains available                                                               |
| Section introduction | Green section heading and start action, visible red countdown derived from the existing server deadline                                                            |
| Interruption         | Acknowledgment screen after fullscreen exit or hiding the answering tab; answers and clock remain intact                                                           |
| Answering            | 62 px desktop header, approximately 10% blue answer column, compact gray numbered navigation, red timer, smaller question spacing and green numeric inputs         |
| Grouped questions    | One shared lavender passage column alongside the associated consecutive questions; long passages can scroll internally                                             |
| Finish               | Accessible confirmation dialog styled within the working region with white background and controls at the bottom; header and answer column remain visually present |
| Results              | Compact centered score table approximately 510 px wide on desktop                                                                                                  |

The same adjustments apply to both separately versioned HSA/QDA clients. Exam timing, choices, phase sequence, scoring, server ownership and snapshots are unchanged. Numbering comes from the actual paper. The screenshots' 151-item result and science question IDs beginning at 605 are historical reference data, not new exam rules. No protected question text, candidate identity, email, institutional logos, HSA letter-block artwork, broken-image placeholders or browser-generated fullscreen notification was copied into the application.

The warning does not claim that a proctor received an alert: the existing event transport may be unavailable. It states the observable fact of leaving the working screen. No artificial save confirmation, extended deadline or disabled exam security was introduced. Desktop density follows the reference; touch controls retain larger targets. Existing reduced-motion behavior remains.

## Verification

Typecheck passed after correcting strict indexed-access errors in the new grouping markup. The first production build failed with EPERM creating `.next/types/app/(portal)`; the missing generated directory was created without changing filesystem ACLs, then the build was retried. Fresh Chrome acceptance depends on the local database connection; see the current ignored verification reports. Source geometry is not a measured similarity percentage or an accepted browser screenshot comparison.

Final checks: web typecheck, production build retry, repository lint/format and all 61 unit tests passed. Sectioned browser test discovery passed, including the new real fullscreen exit/acknowledgment and unique-question-ID checks; these scenarios did not execute. The Chrome workflow stopped at PostgreSQL TCP ECONNREFUSED on 127.0.0.1:55432. No fresh screenshots, visual similarity result or deployment is claimed.
