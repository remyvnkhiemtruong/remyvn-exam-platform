# Database

PostgreSQL with Prisma. The initial migration contains only current entities; question-bank, academic, permission-editor and manual-grading tables are intentionally deferred.

```mermaid
erDiagram
  User ||--o{ Session : authenticates
  User ||--o{ ExamAttempt : owns
  ExamType ||--o{ Subject : offers
  ExamType ||--o{ Exam : classifies
  Subject ||--o{ Exam : contains
  Exam ||--|{ ExamVersion : snapshots
  ExamVersion ||--o{ ExamAttempt : fixes
  ExamAttempt ||--o{ AnswerRevision : records
  ExamAttempt ||--o| Submission : finalizes
  User o|--o{ AuditLog : generates
```

`ExamVersion.paper` is a public structured snapshot of sections, passages and questions. `answerKey` and `scoringRule` are separate private JSON fields. This preserves a small current schema while providing an extension point for normalized question-bank versions later. No catalog selector includes the answer key.

Versions have `(examId, version)` uniqueness. A database trigger rejects UPDATE and DELETE of an ExamVersion; publish a new version instead. Attempts hold a restrictive FK to the original version. An attempt's answers, revision and grade are updated only while holding its row lock. Submissions are unique per attempt; start keys are unique per user. Answer revisions are unique by attempt/revision. Foreign keys prevent accidental orphaning of historical work.

Indexes cover published/type/subject/year catalog queries, updated date, user attempt history, expiry scans, session tokens/expiry and audit lookup. Catalog pagination caps page size at 50; answer patches cap changed question count at 50. PostgreSQL connection pooling can be constrained with the connection_limit URL parameter; a pooler is an operational decision before scaling.

## Lifecycle

- Passwords are salted scrypt hashes; session tokens are SHA-256 hashes of random opaque secrets. Expired sessions are deleted by the sweeper.
- Development seed is repeatable and never mutates an existing paper snapshot or resets existing passwords.
- No automatic deletion of student work is enabled. The school must define retention, lawful access and deletion procedures before live operation. Restrictive FKs make accidental deletion fail.
- Backups contain personal work and authentication hashes and need encryption, access controls and tested restore procedures. Local IndexedDB drafts are not database backups.
