-- Reconcile schema drift & add security/integrity columns, constraints, indexes, and exam_app grants

-- 1. ExamVersion.maxPoints: INTEGER -> DOUBLE PRECISION (supports fractional totals e.g. 2.5, 3.5)
ALTER TABLE "ExamVersion" ALTER COLUMN "maxPoints" TYPE DOUBLE PRECISION;

-- 2. ExamAttempt: contest linkage, staff preview flag, hardDeadline, and hot-path indexes
ALTER TABLE "ExamAttempt" ADD COLUMN IF NOT EXISTS "contestId" TEXT;
ALTER TABLE "ExamAttempt" ADD COLUMN IF NOT EXISTS "isPreview" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ExamAttempt" ADD COLUMN IF NOT EXISTS "hardDeadline" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "ExamAttempt_versionId_mode_status_startedAt_idx"
  ON "ExamAttempt"("versionId", "mode", "status", "startedAt");
CREATE INDEX IF NOT EXISTS "ExamAttempt_startedAt_idx" ON "ExamAttempt"("startedAt");
CREATE INDEX IF NOT EXISTS "ExamAttempt_contestId_idx" ON "ExamAttempt"("contestId");

-- 3. Contest: createdById, default scoreboardVisibility, examId index
ALTER TABLE "Contest" ADD COLUMN IF NOT EXISTS "createdById" TEXT;
ALTER TABLE "Contest" ALTER COLUMN "scoreboardVisibility" SET DEFAULT 'HIDDEN';
CREATE INDEX IF NOT EXISTS "Contest_examId_published_startsAt_endsAt_idx"
  ON "Contest"("examId", "published", "startsAt", "endsAt");

-- 4. QuestionBankItem: reconcile NOT NULL tags & STANDARD default
UPDATE "QuestionBankItem" SET "tags" = ARRAY[]::TEXT[] WHERE "tags" IS NULL;
ALTER TABLE "QuestionBankItem" ALTER COLUMN "tags" SET NOT NULL;
ALTER TABLE "QuestionBankItem" ALTER COLUMN "difficulty" SET DEFAULT 'STANDARD';

-- 5. OnlineClassSession: guard for clean migration replay ordering (created in 202612140001_online_class_sessions_and_contests)
DO $$
BEGIN
  IF to_regclass('public."OnlineClassSession"') IS NOT NULL THEN
    ALTER TABLE "OnlineClassSession" ADD COLUMN IF NOT EXISTS "autoMeetEnabled" BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE "OnlineClassSession" ADD COLUMN IF NOT EXISTS "googleSyncAttempts" INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE "OnlineClassSession" ADD COLUMN IF NOT EXISTS "googleSyncNextAt" TIMESTAMP(3);
    ALTER TABLE "OnlineClassSession" ADD COLUMN IF NOT EXISTS "googleSyncError" TEXT;
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'OnlineClassSession' AND column_name = 'googleDriveFileId'
    ) THEN
      CREATE UNIQUE INDEX IF NOT EXISTS "OnlineClassSession_googleDriveFileId_key"
        ON "OnlineClassSession"("googleDriveFileId");
    END IF;
    CREATE INDEX IF NOT EXISTS "OnlineClassSession_startsAt_endsAt_idx"
      ON "OnlineClassSession"("startsAt", "endsAt");
    CREATE INDEX IF NOT EXISTS "OnlineClassSession_endsAt_idx"
      ON "OnlineClassSession"("endsAt");
  END IF;
END
$$;

-- 6. AuditLog: createdAt index for dashboard queries
CREATE INDEX IF NOT EXISTS "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");

-- 7. PostgreSQL runtime role grants for exam_app (when present in production)
DO $$
DECLARE
  tbl TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'exam_app') THEN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'exam_owner') THEN
      ALTER DEFAULT PRIVILEGES FOR ROLE exam_owner IN SCHEMA public
        GRANT SELECT, INSERT, UPDATE ON TABLES TO exam_app;
      ALTER DEFAULT PRIVILEGES FOR ROLE exam_owner IN SCHEMA public
        GRANT USAGE, SELECT ON SEQUENCES TO exam_app;
    END IF;
    GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO exam_app;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO exam_app;
    FOREACH tbl IN ARRAY ARRAY[
      'Session',
      'QuestionBankItem',
      'ExamAccessGrant',
      'GoogleIntegration',
      'OnlineClass',
      'OnlineClassSession',
      'OnlineClassMember',
      'OnlineClassTeacher',
      'Contest'
    ] LOOP
      IF to_regclass('public."' || tbl || '"') IS NOT NULL THEN
        EXECUTE format('GRANT DELETE ON TABLE %I TO exam_app', tbl);
      END IF;
    END LOOP;
  END IF;
END
$$;
