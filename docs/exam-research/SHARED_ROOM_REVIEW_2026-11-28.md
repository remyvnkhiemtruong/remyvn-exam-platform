Later owner evidence: the CET URL and fourteen room screenshots are now available. See [CET screenshot review](CET_SCREENSHOT_REVIEW_2026-11-28.md) for the subsequent implementation; earlier unavailable-screenshot statements below describe the prior review.

# HSA / QDA room review

Owner update, 28 November 2026: use the same visual language for HSA and QDA; retain exam-specific structures. This supersedes the earlier choice of a separate neutral QDA layout. Institutional logos remain excluded.

## Evidence checked

| Primary source                                         | What it establishes                                                                                             | Limit                                                                                            |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| https://www.hsa.edu.vn/huong-dan/huong-dan-lam-bai-thi | 75/60/60-minute parts; radio answers, numeric/fraction input; forward-only part completion                      | Text instructions do not establish exact screen geometry                                         |
| https://qda.edu.vn/bai-dang/1                          | 80/55/60-minute parts; four science pairs or English; numeric/fraction entry; 150-point result with part scores | Does not prove pixel-identical HSA/QDA room layouts                                              |
| https://tk.qda.edu.vn/extra/stdreg.aspx                | Official practice endpoint identifies VNU-CET / iTest                                                           | Registration screen is not evidence of the actual answering screen; no account was created       |
| https://tk.hsa.edu.vn and https://tk.qda.edu.vn        | Attempted renewed access                                                                                        | HSA inaccessible and QDA timed out through retrieval; native browser connection also unavailable |

## Implementation decision

Both rooms now use the existing HSA reference family: gray top header and question navigation, red timer, white question surface, blue answer column at right, green section controls and a compact finish dialog. QDA's separate left dashboard and progress cards were removed. Both results use the same compact table. Versioned renderers remain separately owned; the QDA session hook, selection stage and timings are preserved. No snapshots, scoring, deadlines or API authorization were changed.

The portal domain wordmark and hero domain label were removed; domain-valued deployment branding is replaced by a neutral label. The home heading is direct rather than a motivational slogan. Motion is limited to 120–160 ms feedback, dialog entry and portal card hover. Reduced-motion preferences disable these effects; no animated timer, flashing question or confetti was introduced.

## Acceptance limits

This implements the owner's shared-layout direction, not independent verification that the official QDA room is identical to HSA. No measured visual similarity percentage is claimed. Official-room screenshots and a fresh real-browser run remain needed for geometric acceptance. The E2E layout assertion now expects the answer column at right for both exams. The previous report's left-column assertion is obsolete for this revision.

Executed for this change: web typecheck, repository lint/format, all 61 Node unit tests, parsing/import checks on 104 TS/TSX sources, production Next build with one worker, discovery of 17 Playwright tests and packaging of 146 source files passed. Discovery is not browser execution. Native browser access failed before navigation; no new browser screenshots or end-to-end pass are claimed. The previous Docker/SSH access blockers remain, and this revision has not been deployed.
