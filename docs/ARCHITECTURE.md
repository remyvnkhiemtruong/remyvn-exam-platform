# Architecture

The public-IP deployment uses the same modular monolith behind an additional host Nginx listener, with PostgreSQL/Redis in an isolated Compose project. `prisma/provision-production.ts` is an operator-only entry point for the original V-SAT and sectioned practice papers and separate student/teacher credentials; it is never exposed by HTTP or imported by the web client. See [VPS_DEPLOYMENT.md](VPS_DEPLOYMENT.md).

## Boundaries

The system is a modular monolith in a pnpm/Turborepo monorepo. Next.js renders the portal and independently versioned V-SAT, HSA and QDA clients. NestJS owns authentication, authorization, catalog, attempts, submission, scoring, expiry and audit logging. PostgreSQL owns durable state. Redis is optional in this phase and only participates in readiness; no queue is claimed to be implemented.

```mermaid
flowchart TD
  P["Portal and catalog"] --> A["NestJS REST API"]
  V["Versioned V-SAT client"] --> A
  V --> I["IndexedDB drafts"]
  A --> D["PostgreSQL snapshots and attempts"]
  A --> S["Server scoring and expiry"]
```

`packages/types` contains the API and paper contracts. `packages/exam-config` defines the registry, subjects and versioned scoring. `packages/exam-core` contains UI-independent timer, progress, validation, normalization, transitions and draft reconciliation. V-SAT retains its own autosave hook; HSA/QDA share session transport, draft recovery, and a versioned room and results renderer. See [EXAM_UI_ARCHITECTURE.md](EXAM_UI_ARCHITECTURE.md).

Frontend packages requested for future UI, import, validation and analytics are not represented by empty source directories. Their future responsibilities are in REQUIREMENTS. Backend modules implemented now are `auth`, `common`, `exam-catalog`, `exam-attempts`, `scoring/vsat`, and `health`. The app module composes these rather than introducing microservices.

## Registry

The development seed persists the six registry entries to `ExamType.manifest`. The public home consumes `/exam-types`. Only ACTIVE exams have paper access. To add an exam, verify its format, register its manifest, introduce immutable versioned content, create its own UI adapter and add cross-layer tests. Never reuse the V-SAT layout for another exam without a separately reviewed design.

## Attempt lifecycle

1. Browsing detail/instructions creates no attempt. The explicit Start action carries a UUID start key.
2. API checks the published exam and session, then creates a deadline and a reference to an immutable `ExamVersion`. Duplicate requests with the same user/key return the existing attempt.
3. Local edits update Zustand and a serialized IndexedDB write queue. Debounced PATCH sends changed questions and a base revision. Updates and submission lock the attempt row in a PostgreSQL transaction.
4. Matching revision increments once, stores answers and an AnswerRevision. Stale writes fail with 409. No late answers are accepted on a client timestamp alone.
5. Submit locks and finalizes once. A unique Submission per attempt prevents duplicate grading. The API computes objective scores and stores essay scores as null.
6. A five-second sweeper finalizes expired attempts even if a browser has closed, while the API is running. After downtime it catches up in batches. Reads and writes independently enforce expiry.
7. Result/review endpoints require ownership. Review returns keys only for a terminal attempt when the exam's release policy allows it.

## Offline and conflict limits

Drafts are partitioned by user and attempt. Matching server revisions allow restoring dirty answers over the server copy. A mismatched revision is treated as a conflict and editing is paused; the old draft is preserved for assisted recovery. There is no administrative draft-reconciliation UI yet. Offline editing is supported in an already loaded page; a cold offline reload is not supported because no service worker caches the application and paper.

The current API has one in-process expiry worker and in-memory throttling. Multi-instance deployment needs a distributed rate limiter, worker coordination and operational tests. No 1,000-user capacity or RPO guarantee is asserted.

## Sequential examination clients — 27 November 2026

The owner authorized HSA/QDA beyond the original V-SAT-only stage. `packages/exam-core/src/sections.ts` contains the UI-independent transition and paper projection functions. Nullable `ExamAttempt.phase` plus the existing row lock/revision/deadline enforce sequential access in NestJS. The shared scoring engine consumes a per-version one-point rule for HSA/QDA, preserving V-SAT scoring. Future branch questions are projected out of active responses. See [the phase contract](exams/SECTIONED.md).

## UI/UX 2.0 — 28 November 2026

HSA and QDA share the 2025 sectioned renderer for room and results presentation. Each route passes its exam code into the same components, while the server continues to enforce each attempt’s versioned rules, deadline, and scoring. V-SAT has its own renderer.
