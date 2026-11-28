# Scope and requirements

## Phase 1 source implementation

| Area           | Current source                                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Portal         | Registry-driven home, V-SAT overview, subject routes, filtered catalog and detail                                         |
| Authentication | Issued accounts, secure password hashing, cookie sessions, logout/refresh, multiple role values                           |
| Room           | Dedicated V-SAT 2027 reference layout, continuous scroll and fixed navigation                                             |
| Questions      | True/false, single choice, shared passage, dropdown matching, short answer, essay; text, formula, image and table content |
| State          | Server deadline, answer revisions, flags, position persistence, IndexedDB drafts and recovery                             |
| Submission     | Transactional finalization, duplicate-safe, server grading, pending essays                                                |
| Results        | Section scores, completion statistics, release-gated review                                                               |
| Operations     | Prisma migration/seed, Docker/Compose, CI definitions, backup/restore scripts                                             |

All integration-facing entries require verification after installing dependencies. See VERIFICATION; this table describes source, not a production acceptance certificate.

## Deferred scope

| Module                      | Future responsibility                                                                           |
| --------------------------- | ----------------------------------------------------------------------------------------------- |
| V-ACT, H-SCA, THPT          | Independent exam clients and verified yearly formats                                            |
| Users, roles, permissions   | Account provisioning, policy management and fine-grained permission editor                      |
| Academics                   | Year/grade/class management and student/teacher assignment                                      |
| Question bank and templates | Authoring, review-free subject/grade access policies, reusable versioned questions and matrices |
| Import/export               | Word, Excel, TXT, Markdown and LaTeX; no OCR                                                    |
| Sessions and proctoring     | Internal official exams, rooms, roster, monitoring and incident workflow                        |
| Manual grading              | Teacher assignment, grading UI and final essay score publication                                |
| Analytics and leaderboard   | Progress, topic advice, history analysis and rankings                                           |
| Notifications               | Actual notification delivery and user inbox                                                     |
| Administration              | Retention/deletion configuration, backups, access policy and audit review                       |

No fake endpoints or inactive links stand in for these modules. The portal schedule page honestly explains its development status.

HSA/QDA are authorized, independently implemented clients with sequential backend enforcement. Their UI/UX 2.0 changes and unresolved reference/runtime gates are tracked in IMPLEMENTATION_PROGRESS.md. No HSA/QDA logos are permitted by the owner's 28 November instruction.

## Nonfunctional targets

Vietnamese interface, configurable institutional identity, locally bundled fonts, responsive portal and desktop-priority room, keyboard controls and focus indicators. WCAG 2.2 AAA is an aspiration, not a tested certification. Security and concurrency policies are in SECURITY and ARCHITECTURE. Performance targets of 100–1,000 users require a dedicated load test and capacity plan.

Forbidden product features: public registration, account sales, payment, advertising and AI functions. The development question fixtures are clearly labeled as original introductory examples, not official papers or calibrated assessment material.
