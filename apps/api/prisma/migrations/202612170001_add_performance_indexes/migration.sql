-- Additive performance indexes for ExamAttempt, ExamAccessGrant, and Contest
-- Safe to apply online; rollback with DROP INDEX IF EXISTS.

CREATE INDEX IF NOT EXISTS "ExamAttempt_userId_status_mode_idx"
  ON "ExamAttempt" ("userId", "status", "mode");

CREATE INDEX IF NOT EXISTS "ExamAttempt_isPreview_status_startedAt_idx"
  ON "ExamAttempt" ("isPreview", "status", "startedAt");

CREATE INDEX IF NOT EXISTS "ExamAccessGrant_userId_idx"
  ON "ExamAccessGrant" ("userId");

CREATE INDEX IF NOT EXISTS "ExamAccessGrant_className_idx"
  ON "ExamAccessGrant" ("className");

CREATE INDEX IF NOT EXISTS "ExamAccessGrant_grade_idx"
  ON "ExamAccessGrant" ("grade");

CREATE INDEX IF NOT EXISTS "Contest_createdById_idx"
  ON "Contest" ("createdById");
