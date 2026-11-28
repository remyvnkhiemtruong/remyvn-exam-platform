# HSA and QDA clients

Authorized by the owner on 27 November 2026. Both exams use the room and results components under `exam-clients/sectioned/versions/2025`. The renderer uses the exam code to select routes and exam-specific data. Content configurations remain independently versioned. Exam names appear as plain text. See [EXAM_UI_ARCHITECTURE.md](../EXAM_UI_ARCHITECTURE.md).

## Routes and data

- `/hsa`, `/qda`: candidate details, instructions, published practice paper, account login and real attempt creation.
- `/<code>/exam-room/<attemptId>`: fullscreen gate, current section, question navigation, answer sidebar, autosave, countdown, section confirmation and optional subject choice.
- `/<code>/results/<attemptId>`: actual server grading, three component scores and total. No fabricated proctor signature or receipt.

Provisioning adds `hsa-practice-2026-01` and `qda-practice-2026-01`, activating those registry entries. These are basic authored exercises for testing operation; topics repeat and mathematics is intentionally elementary. They are not calibrated preparation papers. Source papers were not copied. Snapshots contain base questions plus server-only branch data and answer keys. A client receives questions only for its current answering section; future branches are never sent. Finished attempts return the selected paper only. Review policy for these two papers is `NEVER`.

## Server phase protocol

Migration `202611270002_sectioned_attempts` adds nullable `ExamAttempt.phase`. Existing V-SAT attempts retain null and use their existing total deadline. Sectioned attempts store current section, stage, chosen branch and stage deadline. `ExamAttempt.deadline` mirrors that deadline for the existing sweeper.

`CHOICE → INTRO → ANSWER → next part → DONE` runs inside the owner-checked attempt row lock. QDA chooses before part 1; HSA chooses before part 3. `POST /api/v1/attempts/:id/advance` requires CSRF plus expected revision, section and stage. Repeated/stale requests conflict rather than skipping a stage. Saves accept only current answering-section IDs and reject expired or future/past section writes. The existing submit endpoint cannot bypass unfinished sections. Expiry synchronization anchors each following deadline to the previous deadline, so reconnecting does not grant time. The timer sweeper also advances closed-browser attempts. Finalization uses the existing unique submission and server grading.

The 60-second introduction screens and HSA's 60-second choice countdown come from the supplied visual workflow, not a verified universal 2026 rule. They are explicit practice configuration. QDA's 45-second choice is from its official project. Both practice papers use 195 minutes of answering time plus these transition windows. Automatic random selection for HSA on a missed choice is this site's operating policy. No trial items or time bonuses are added. See the separate research files for differences from official examinations.

## Browser behavior

Both exams use a white question area, gray header, timer, right answer column, green input and purple shared-context area. Official QDA room geometry remains unverified. Both permit windowed practice as well as fullscreen. Fullscreen is a workflow feature, not a security boundary. Fullscreen exits and tab changes are recorded through the real audit endpoint; no proctor intervention is fabricated. Neither exam embeds institutional logos or the owner's identity/photo. Neither authored paper includes audio items.

The new client serializes writes and section transitions, keeps owner/attempt-scoped drafts in IndexedDB, and freezes divergent saves after a revision conflict. Stale/late unsent drafts are retained separately and never merged into a later section. An explicit reload uses the server copy. Source/answer-key data is never imported by the web client.

## Validation

Unit tests cover all branch counts, 150-point capacity, transitions, terminal state, question withholding and deadlines after reconnect. PostgreSQL integration tests cover CSRF/ownership, choice validation, out-of-section saves, submit bypass, automatic section expiry and final grading. Browser tests cover both clients, answer persistence after reload, section confirmation, choice timing and final result rendering; screenshots save alongside the existing V-SAT captures.

The owner's full run on 27 November 2026 passed lint, formatting, all typechecks, 44 Node unit tests, Vitest, PostgreSQL API integration tests and both production builds. The browser suite stopped on seven V-SAT assertions that still expected the retired `ĐIỂM THÔ` label; those assertions now check submitted status and the 150-point score instead. HSA and QDA room screenshots were captured and visually reviewed for header, timer, question navigation and answer-column placement. The browser suite and final capture step still need a clean rerun with `node scripts/verify-local.mjs --browser-only --screenshots`. This does not confirm production deployment or measured screenshot similarity.

The following browser run cleared the V-SAT assertions but blocked HSA/QDA login with HTTP 429 after repeated sign-ins from the same test runner. On 28 November, browser setup was changed to sign in once through the actual form and share that session across isolated test contexts. Login rate limits remain unchanged. Lint, formatting and test discovery pass; all 11 browser scenarios plus the authentication setup still require a host-run confirmation.

The final host rerun on 28 November passed all 12 browser tests (authentication setup plus 11 scenarios), followed by both capture-stage tests. The saved browser report confirms web typecheck and build as well. Sequential HSA/QDA flow, saved answers after refresh, branch choice and result rendering are now browser-verified. Public deployment, load measurements and pixel-similarity measurements remain unconfirmed.

Those are historical pre-UI/UX-2.0 results. The shared layouts require fresh browser acceptance. This run stopped at the PostgreSQL TCP check with EACCES. See [TEST_REPORT.md](../TEST_REPORT.md).
