-- Comprehensive additive hardening, schema drift reconciliation, unique integrity indexes, UploadAsset, and exam_app grants

-- 1. Reconcile Exam.answersPublished and Contest.answersPublished (previously added in schema.prisma without migration)
ALTER TABLE "Exam" ADD COLUMN IF NOT EXISTS "answersPublished" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Contest" ADD COLUMN IF NOT EXISTS "answersPublished" BOOLEAN NOT NULL DEFAULT false;

-- 2. Backfill split-brain published exams stuck in DRAFT lifecycleStatus
UPDATE "Exam" SET "lifecycleStatus" = 'PUBLISHED' WHERE "published" = true AND "lifecycleStatus" = 'DRAFT';

-- 3. Reconcile OnlineClassSession columns & unique Drive index (in case 202612140001 ran before table creation)
ALTER TABLE "OnlineClassSession" ADD COLUMN IF NOT EXISTS "autoMeetEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "OnlineClassSession" ADD COLUMN IF NOT EXISTS "googleSyncAttempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "OnlineClassSession" ADD COLUMN IF NOT EXISTS "googleSyncNextAt" TIMESTAMP(3);
ALTER TABLE "OnlineClassSession" ADD COLUMN IF NOT EXISTS "googleSyncError" TEXT;
ALTER TABLE "OnlineClassSession" ADD COLUMN IF NOT EXISTS "endedManually" BOOLEAN NOT NULL DEFAULT false;
UPDATE "OnlineClassSession" SET "googleDriveFileId" = NULL WHERE "googleDriveFileId" = '';
WITH ranked_drive AS (
  SELECT "id", ROW_NUMBER() OVER (PARTITION BY "googleDriveFileId" ORDER BY "updatedAt" DESC, "createdAt" DESC) AS rn
  FROM "OnlineClassSession"
  WHERE "googleDriveFileId" IS NOT NULL
)
UPDATE "OnlineClassSession" SET "googleDriveFileId" = NULL
WHERE "id" IN (SELECT "id" FROM ranked_drive WHERE rn > 1);
CREATE UNIQUE INDEX IF NOT EXISTS "OnlineClassSession_googleDriveFileId_key"
  ON "OnlineClassSession"("googleDriveFileId");
CREATE INDEX IF NOT EXISTS "OnlineClassSession_startsAt_endsAt_idx"
  ON "OnlineClassSession"("startsAt", "endsAt");
CREATE INDEX IF NOT EXISTS "OnlineClassSession_endsAt_idx"
  ON "OnlineClassSession"("endsAt");

-- 4. ExamAttempt.pendingManual indexed column (eliminates JSONB scans on grading queue)
ALTER TABLE "ExamAttempt" ADD COLUMN IF NOT EXISTS "pendingManual" BOOLEAN NOT NULL DEFAULT false;
UPDATE "ExamAttempt"
SET "pendingManual" = true
WHERE "pendingManual" = false
  AND "grade" IS NOT NULL
  AND ("grade"->>'pendingManual') = 'true';
CREATE INDEX IF NOT EXISTS "ExamAttempt_pendingManual_isPreview_startedAt_idx"
  ON "ExamAttempt"("pendingManual", "isPreview", "startedAt");

-- 5. Deduplicate User.googleMeetUserId safely before enforcing unique index (prioritize OAuth-verified bindings)
UPDATE "User" SET "googleMeetUserId" = NULL WHERE "googleMeetUserId" = '';
WITH ranked AS (
  SELECT "id", ROW_NUMBER() OVER (
    PARTITION BY "googleMeetUserId"
    ORDER BY
      (CASE
        WHEN "googleAccountId" IS NOT NULL AND "googleMeetUserId" = 'users/' || "googleAccountId" THEN 0
        WHEN "googleAccountId" IS NOT NULL THEN 1
        ELSE 2
      END),
      "updatedAt" DESC,
      "createdAt" DESC
  ) AS rn
  FROM "User"
  WHERE "googleMeetUserId" IS NOT NULL
)
UPDATE "User" SET "googleMeetUserId" = NULL
WHERE "id" IN (SELECT "id" FROM ranked WHERE rn > 1);
DROP INDEX IF EXISTS "User_googleMeetUserId_idx";
CREATE UNIQUE INDEX IF NOT EXISTS "User_googleMeetUserId_key" ON "User"("googleMeetUserId");

-- 6. Deduplicate OnlineClassAttendance (sessionId, userId) where userId IS NOT NULL before enforcing unique index
WITH ranked_att AS (
  SELECT "id", ROW_NUMBER() OVER (
    PARTITION BY "sessionId", "userId"
    ORDER BY (CASE WHEN "source" = 'MANUAL' THEN 0 ELSE 1 END), "durationSeconds" DESC, "updatedAt" DESC
  ) AS rn
  FROM "OnlineClassAttendance"
  WHERE "userId" IS NOT NULL
)
DELETE FROM "OnlineClassAttendance"
WHERE "id" IN (SELECT "id" FROM ranked_att WHERE rn > 1);
DROP INDEX IF EXISTS "OnlineClassAttendance_sessionId_userId_idx";
CREATE UNIQUE INDEX IF NOT EXISTS "OnlineClassAttendance_sessionId_userId_key"
  ON "OnlineClassAttendance"("sessionId", "userId");

-- 7. UploadAsset table for secure speaking-audio & exam-media ownership
CREATE TABLE IF NOT EXISTS "UploadAsset" (
  "id" TEXT NOT NULL,
  "filename" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "scope" TEXT NOT NULL,
  "attemptId" TEXT,
  "questionId" TEXT,
  "mime" TEXT NOT NULL,
  "sizeBytes" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "UploadAsset_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "UploadAsset_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "UploadAsset_filename_key" ON "UploadAsset"("filename");
CREATE INDEX IF NOT EXISTS "UploadAsset_ownerId_scope_idx" ON "UploadAsset"("ownerId", "scope");
CREATE INDEX IF NOT EXISTS "UploadAsset_attemptId_questionId_idx" ON "UploadAsset"("attemptId", "questionId");

-- Backfill UploadAsset ownership from historical AuditLog records (zero-row no-op on empty DBs)
INSERT INTO "UploadAsset" ("id", "filename", "ownerId", "scope", "mime", "sizeBytes", "createdAt")
SELECT DISTINCT ON (al."resourceId")
  al."id",
  al."resourceId",
  al."userId",
  CASE WHEN al."event" = 'STUDENT_SPEAKING_AUDIO_UPLOADED' THEN 'SPEAKING_SUBMISSION' ELSE 'EXAM_MEDIA' END,
  COALESCE(NULLIF(al."metadata"->>'mime', ''), 'application/octet-stream'),
  CASE WHEN (al."metadata"->>'size') ~ '^\d+$' THEN LEAST((al."metadata"->>'size')::bigint, 2147483647)::int ELSE 0 END,
  al."createdAt"
FROM "AuditLog" al
JOIN "User" u ON u."id" = al."userId"
WHERE al."event" IN ('STUDENT_SPEAKING_AUDIO_UPLOADED', 'ADMIN_IMAGE_UPLOADED', 'ADMIN_AUDIO_UPLOADED')
  AND al."resourceId" IS NOT NULL
  AND al."resourceId" <> ''
ORDER BY al."resourceId", al."createdAt" DESC
ON CONFLICT ("filename") DO NOTHING;

-- 8. Hot-path performance indexes
CREATE INDEX IF NOT EXISTS "AuditLog_event_createdAt_idx" ON "AuditLog"("event", "createdAt");
CREATE INDEX IF NOT EXISTS "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "Notification_readAt_createdAt_idx" ON "Notification"("readAt", "createdAt");
CREATE INDEX IF NOT EXISTS "StudentRoster_className_fullName_idx" ON "StudentRoster"("className", "fullName");
CREATE INDEX IF NOT EXISTS "User_roles_gin_idx" ON "User" USING GIN ("roles");

-- 9. Reconcile exam_app runtime role permissions across all tables
DO $$
DECLARE
  tbl TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'exam_app') THEN
    GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO exam_app;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO exam_app;
    FOREACH tbl IN ARRAY ARRAY[
      'Session',
      'QuestionBankItem',
      'ExamAccessGrant',
      'GoogleIntegration',
      'OnlineClass',
      'OnlineClassSession',
      'OnlineClassAttendance',
      'OnlineClassMember',
      'OnlineClassTeacher',
      'Contest',
      'DiscussionThread',
      'DiscussionMessage',
      'Notification',
      'StudentRoster',
      'ClassEnrollmentRequest',
      'UploadAsset'
    ] LOOP
      IF to_regclass('public."' || tbl || '"') IS NOT NULL THEN
        EXECUTE format('GRANT DELETE ON TABLE %I TO exam_app', tbl);
      END IF;
    END LOOP;
  END IF;
END
$$;

-- 10. Idempotent backfill to canonicalize legacy StudentRoster.normalizedClass values
DO $$
BEGIN
  IF to_regclass('public."StudentRoster"') IS NOT NULL THEN
    WITH canonical AS (
      SELECT
        "id",
        "normalizedName",
        "normalizedClass",
        "claimedUserId",
        "createdAt",
        regexp_replace(
          regexp_replace(
            upper(btrim("normalizedClass", ' "' || chr(39) || chr(96))),
            '^LOP[\s:.-]*',
            '',
            'i'
          ),
          '[^A-Z0-9]',
          '',
          'g'
        ) AS canonical_class
      FROM "StudentRoster"
    ),
    ranked AS (
      SELECT
        "id",
        "claimedUserId",
        ROW_NUMBER() OVER (
          PARTITION BY "normalizedName", canonical_class
          ORDER BY ("claimedUserId" IS NOT NULL) DESC, "createdAt" ASC, "id" ASC
        ) AS rn
      FROM canonical
      WHERE length(canonical_class) >= 2
    )
    DELETE FROM "StudentRoster"
    WHERE "id" IN (
      SELECT "id" FROM ranked WHERE rn > 1 AND "claimedUserId" IS NULL
    );

    WITH canonical AS (
      SELECT
        "id",
        "normalizedName",
        "normalizedClass",
        "claimedUserId",
        "createdAt",
        regexp_replace(
          regexp_replace(
            upper(btrim("normalizedClass", ' "' || chr(39) || chr(96))),
            '^LOP[\s:.-]*',
            '',
            'i'
          ),
          '[^A-Z0-9]',
          '',
          'g'
        ) AS canonical_class
      FROM "StudentRoster"
    ),
    updatable AS (
      SELECT
        "id",
        "normalizedClass",
        canonical_class,
        ROW_NUMBER() OVER (
          PARTITION BY "normalizedName", canonical_class
          ORDER BY
            ("normalizedClass" = canonical_class) DESC,
            ("claimedUserId" IS NOT NULL) DESC,
            "createdAt" ASC,
            "id" ASC
        ) AS rn
      FROM canonical
      WHERE length(canonical_class) >= 2
    )
    UPDATE "StudentRoster" sr
    SET
      "normalizedClass" = u.canonical_class,
      "className" = u.canonical_class,
      "grade" = COALESCE(
        sr."grade",
        CASE
          WHEN u.canonical_class ~ '^(10|11|12)' THEN substring(u.canonical_class from '^(10|11|12)')::int
          ELSE NULL
        END
      )
    FROM updatable u
    WHERE sr."id" = u."id"
      AND u.rn = 1
      AND sr."normalizedClass" <> u.canonical_class;
  END IF;
END
$$;
