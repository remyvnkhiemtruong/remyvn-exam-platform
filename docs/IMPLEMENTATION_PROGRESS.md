# UI/UX 2.0 acceptance checklist

Updated 28 November 2026. A checked source task means the change exists. Module acceptance additionally requires the fresh runtime gates below.

## Source changes

- [x] Portal tokens and styles scoped separately from rooms.
- [x] Home, responsive header/footer and six-exam navigation.
- [x] Cross-exam bank/detail pages using real catalog API.
- [x] Login accessibility and password visibility.
- [x] Student history, resume links and truthful recent-list counts.
- [x] V-SAT reference layout and all eight subjects retained.
- [x] Shared HSA/QDA room, choice screen, dialogue, input controls and results.
- [x] No HSA/QDA logos or decorative monograms.
- [x] Monotonic countdown and sectioned position persistence.
- [x] Server-selected combination on results and corrected question count.
- [x] Primary-source notes and version/assumption disclosures.

## Module acceptance

| Requirement                     | V-SAT                        | HSA                                         | QDA                                         |
| ------------------------------- | ---------------------------- | ------------------------------------------- | ------------------------------------------- |
| Research and primary sources    | Rechecked 2025–2026          | Rechecked 2026                              | Rechecked 2026                              |
| Room/results                    | Source present               | Source present                              | Source present                              |
| Question renderers              | Five existing kinds retained | Choice/numeric/context                      | Choice/numeric/context                      |
| Instructions/start/choice       | Existing flow                | Updated entry; late choice retained         | Updated entry; initial choice retained      |
| Timer/autosave/recovery         | Clock updated                | Session extracted and improved              | Session extracted and improved              |
| Server section locking          | Not applicable               | Existing enforcement retained               | Existing enforcement retained               |
| Fresh E2E and screenshot review | Pending                      | Pending                                     | Pending                                     |
| Reference pixel comparison      | Not measured                 | Not measured                                | Official room reference unavailable         |
| Trial-item compatibility        | Not applicable               | Not implemented in these practice snapshots | Not implemented in these practice snapshots |
| Module fully accepted           | No                           | No                                          | No                                          |

## Quality gates

- [x] Unit tests: 47 passed in this session.
- [x] Vitest scoring test passed in this session.
- [x] Final lint, formatting, API build and all five package/application typechecks passed after final code edits.
- [ ] Fresh PostgreSQL integration passes.
- [x] Complete production web build passed on recheck with one worker.
- [ ] Existing and new browser scenarios pass with real accounts/API.
- [ ] Screenshots reviewed at desktop, tablet and mobile sizes.
- [ ] Visual regression/reference comparison reviewed.
- [ ] Keyboard, screen reader, zoom/reflow, dark theme and contrast checked in a running browser.
- [ ] Lighthouse and 100–1,000-user load measurements completed in a suitable nonproduction environment.
- [ ] VPS publication and trusted public verification completed.

See TEST_REPORT for actual command outcomes; no earlier verification report substitutes for these unchecked gates.
