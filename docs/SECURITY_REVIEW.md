# UI/UX 2.0 security review

28 November 2026. This is a bounded source review, not an independent security audit.

| Boundary               | Review outcome                                                                                                                                                  |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authentication/CSRF    | Existing session/Origin/CSRF checks retained; no testing bypass or rate-limit relaxation.                                                                       |
| Attempt ownership      | Existing API ownership checks remain on every attempt/advance/result. New clients verify exam code and supported UI/structure version.                          |
| Timing/section locking | Backend row locks, phase deadlines and immutable snapshot rules retained. Client countdown now uses monotonic elapsed time.                                     |
| Answer secrecy         | Browser imports no paper answer-key modules. Added branch metadata contains only the chosen ID/title after terminal ownership checks.                           |
| Rich content           | Structured escaped text, KaTeX trust=false, local image paths and explicit table rendering retained. No arbitrary user HTML added.                              |
| Recovery               | Draft keys include code/candidate/attempt; phase changes isolate unsent answers. Divergent revisions freeze writes. No late draft is made eligible for scoring. |
| Navigation             | Existing safe login redirect checks retained; new paper IDs are URL-encoded when fetching detail.                                                               |
| Production data        | No migration, snapshot rewrite, seed reset, credential reset or publication performed.                                                                          |
| Tests                  | Direct integration tests now reject production mode and database names without `_test`; browser/integration attempts used `exam_test`.                          |
| Credentials            | SSH password is absent from source and deployment archives. Existing ignored private account/environment files are not packaged or printed.                     |

New browser/integration assertions cover selected-branch metadata, hidden keys, independent room layouts and dialog behavior. The existing tests still cover ownership, future/past section writes, CSRF, idempotent start/submit and immutable versions. Fresh execution could not reach the local PostgreSQL service, so no new runtime security pass is claimed.

Existing limits remain: in-process rate limiting, no full teacher/manual-grading administration, no cold offline reload, shared-device draft considerations, and no verified off-host recovery or one-minute RPO. No claim of absolute browser anti-cheat protection is made.
