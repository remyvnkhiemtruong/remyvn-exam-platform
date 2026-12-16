-- Additive migration: Notification center & Exam lifecycleStatus
-- Safe to apply online; zero destructive operations.

ALTER TABLE "Exam"
  ADD COLUMN IF NOT EXISTS "lifecycleStatus" TEXT NOT NULL DEFAULT 'DRAFT',
  ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3);

UPDATE "Exam"
   SET "lifecycleStatus" = CASE WHEN "published" = true THEN 'PUBLISHED' ELSE 'DRAFT' END
 WHERE "lifecycleStatus" = 'DRAFT' AND "published" = true;

CREATE INDEX IF NOT EXISTS "Exam_lifecycleStatus_updatedAt_idx"
  ON "Exam" ("lifecycleStatus", "updatedAt");

CREATE TABLE IF NOT EXISTS "Notification" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL DEFAULT '',
  "href" TEXT NOT NULL DEFAULT '',
  "readAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Notification_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "Notification_userId_readAt_createdAt_idx"
  ON "Notification" ("userId", "readAt", "createdAt");
