# REST API v1

Base path `/api/v1`. Cookie sessions, no bearer credentials in browser storage. Public read routes work without login. Mutations require an exact configured Origin; authenticated mutations also require `X-CSRF-Token` returned by login/me/refresh.

| Method | Route                        | Access / purpose                             |
| ------ | ---------------------------- | -------------------------------------------- |
| GET    | `/exam-types`                | Public registry                              |
| GET    | `/exam-types/:code`          | Public exam manifest                         |
| GET    | `/exam-types/:code/subjects` | Subjects and published paper counts          |
| GET    | `/exams`                     | Public filtered/paginated catalog            |
| GET    | `/exams/:id`                 | Public detail without questions/solutions    |
| POST   | `/auth/login`                | Issued credentials; rate limited             |
| POST   | `/auth/logout`               | Session + CSRF                               |
| POST   | `/auth/refresh`              | Rotate session/CSRF                          |
| GET    | `/auth/me`                   | User and CSRF token                          |
| GET    | `/student/attempts`          | Own most recent 20 attempts                  |
| POST   | `/exams/:id/attempts`        | Auth; `{mode, idempotencyKey}`               |
| GET    | `/attempts/:id`              | Own snapshot, answers, time and candidate    |
| GET    | `/attempts/:id/questions`    | Own public paper                             |
| GET    | `/attempts/:id/answers`      | Own answers/revision/position                |
| PATCH  | `/attempts/:id/answers`      | Own active attempt; revision checked         |
| POST   | `/attempts/:id/submit`       | Own attempt; `{idempotencyKey}`              |
| GET    | `/attempts/:id/status`       | Own state, deadline, server time             |
| GET    | `/attempts/:id/result`       | Own terminal attempt                         |
| GET    | `/attempts/:id/review`       | Own terminal attempt + permitted release     |
| POST   | `/attempts/:id/events`       | Own active attempt; whitelisted event        |
| GET    | `/system/time`               | Public server clock                          |
| GET    | `/health`                    | Process liveness                             |
| GET    | `/ready`                     | PostgreSQL and configured Redis availability |

Catalog parameters: `q`, `subject`, `year`, `kind` (ILLUSTRATION/PRACTICE/MOCK/INTERNAL), `difficulty` (BASIC/STANDARD/ADVANCED), `sort` (newest/oldest), `page`, `pageSize`. Unknown keys and out-of-range values are rejected. Response: `{items,total,page,pageSize}`.

Answer PATCH: `{baseRevision:0,changes:{"question-id":{value:[false,null,true,null],flagged:false}},currentQuestion:1}`. The answer schema is validated again against the stored question type; false is distinct from null. Successful response includes the new revision and serverTime. Late writes, stale revisions and terminal attempts return 409. A missing/foreign attempt returns 404 to avoid disclosing ownership. Invalid shape is 400; missing session is 401; CSRF, origin or unreleased review is 403.

Errors are `{error:{status,message},serverTime}` through the global filter. The early Origin middleware returns `{error:{message}}`. No internal SQL, hashes or answer keys are included. Development OpenAPI is served at `/api/docs`; it documents route groups but its request-body schemas remain less detailed than this contract because Zod is used directly. Production disables Swagger.

## HSA/QDA additions — 27 November 2026

`GET /exams?type=HSA` or `type=QDA` filters the catalog; omission retains V-SAT behavior. Summary/detail include `typeCode`.

`POST /attempts/:id/advance` requires owner authentication, Origin and CSRF, with `{revision, section, stage, branch?}`. Stages are `CHOICE`, `INTRO`, `ANSWER`; branch is required only when choosing. A stale expected state returns 409 and cannot skip a part. It returns the updated attempt.

Sectioned attempt responses add `phase` and branch ID/title `choices`; their paper contains only active-section questions, or none during introductions/selection. Private branch contents are omitted. Deadline mirrors the current phase deadline. Answer PATCH rejects questions outside the current answering section. Terminal results use the selected 150-question paper and expose no solutions under the practice papers' `NEVER` review policy.

28 November 2026: terminal `Result` may include `selectedBranch: {id,title}`, derived from the stored attempt's chosen branch. Existing owner, status and review checks remain unchanged. Sectioned attempt metadata counts both common sections and the selectable branch. No secret branch contents or scoring keys are added to public responses.
