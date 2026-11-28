# Interface comparison — 28 November 2026

| Surface           | Previous implementation                                   | Current source                                                                                                 |
| ----------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Home              | V-SAT-focused orbit illustration and lists                | Actual room preview, three active exams, future registry entries, published papers by exam and practical links |
| Header            | V-SAT direct link and V-SAT-only catalog                  | Keyboard-operable six-exam disclosure and cross-exam bank                                                      |
| Portal typography | Several 8–12px secondary controls                         | Larger scoped reading/control styles and responsive gutters                                                    |
| HSA/QDA room      | Both wrappers used one renderer; decorative letter blocks | Separate room/control/dialog styles and layouts; plain text exam names                                         |
| HSA result        | Common table renderer                                     | Independent HSA table with actual section capacities and chosen branch                                         |
| QDA result        | Same HSA-family table renderer                            | Independent result summary, selected combination and actual section answers/points                             |
| Clock             | Device wall clock plus offset                             | Server timestamp plus monotonic elapsed time; backend remains authoritative                                    |

The WebP used by home comes from the prior real V-SAT test capture at `test-results/screenshots/true-false.png`, which was opened and inspected. It shows this system's synthetic development user and authored practice content. It is not a fresh UI/UX 2.0 acceptance screenshot. V-SAT room geometry and question controls are retained.

The original V-SAT references support the cyan header/footer, table order, matching dropdowns and essay shape documented in `exams/VSAT.md`. HSA retains the documented screenshot-family hierarchy, with larger alternative navigation targets and a semantic confirmation dialog. QDA now has an independent neutral practice layout; its official geometry is **unverified**. No military motifs, institutional logos or decorative letter marks are used.

New screenshot capture covers home desktop/tablet/mobile, login, bank, dashboard and both overviews; existing V-SAT and HSA/QDA flow captures remain. The new revision could not be opened through localhost in this environment, so there is no verified after-image pair or SSIM/pixel score. The target of 95% official similarity is not met or claimed. Do not replace baselines until the owner can review actual new renders.
