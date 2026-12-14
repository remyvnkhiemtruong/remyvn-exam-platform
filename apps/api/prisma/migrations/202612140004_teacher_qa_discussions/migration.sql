-- Teacher <-> Student Q&A discussions + inline practice question doubts
CREATE TABLE IF NOT EXISTS "DiscussionThread" (
  "id" TEXT NOT NULL,
  "studentId" TEXT NOT NULL,
  "teacherId" TEXT,
  "onlineClassId" TEXT,
  "examId" TEXT,
  "attemptId" TEXT,
  "questionId" TEXT,
  "questionNumber" INTEGER,
  "questionExcerpt" TEXT NOT NULL DEFAULT '',
  "title" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "lastMessageAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DiscussionThread_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "DiscussionMessage" (
  "id" TEXT NOT NULL,
  "threadId" TEXT NOT NULL,
  "authorId" TEXT NOT NULL,
  "authorRole" TEXT NOT NULL DEFAULT 'STUDENT',
  "content" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DiscussionMessage_pkey" PRIMARY KEY ("id")
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'DiscussionThread_studentId_fkey'
  ) THEN
    ALTER TABLE "DiscussionThread"
      ADD CONSTRAINT "DiscussionThread_studentId_fkey"
      FOREIGN KEY ("studentId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'DiscussionThread_teacherId_fkey'
  ) THEN
    ALTER TABLE "DiscussionThread"
      ADD CONSTRAINT "DiscussionThread_teacherId_fkey"
      FOREIGN KEY ("teacherId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'DiscussionThread_onlineClassId_fkey'
  ) THEN
    ALTER TABLE "DiscussionThread"
      ADD CONSTRAINT "DiscussionThread_onlineClassId_fkey"
      FOREIGN KEY ("onlineClassId") REFERENCES "OnlineClass"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'DiscussionThread_examId_fkey'
  ) THEN
    ALTER TABLE "DiscussionThread"
      ADD CONSTRAINT "DiscussionThread_examId_fkey"
      FOREIGN KEY ("examId") REFERENCES "Exam"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'DiscussionThread_attemptId_fkey'
  ) THEN
    ALTER TABLE "DiscussionThread"
      ADD CONSTRAINT "DiscussionThread_attemptId_fkey"
      FOREIGN KEY ("attemptId") REFERENCES "ExamAttempt"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'DiscussionMessage_threadId_fkey'
  ) THEN
    ALTER TABLE "DiscussionMessage"
      ADD CONSTRAINT "DiscussionMessage_threadId_fkey"
      FOREIGN KEY ("threadId") REFERENCES "DiscussionThread"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'DiscussionMessage_authorId_fkey'
  ) THEN
    ALTER TABLE "DiscussionMessage"
      ADD CONSTRAINT "DiscussionMessage_authorId_fkey"
      FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "DiscussionThread_studentId_lastMessageAt_idx"
  ON "DiscussionThread"("studentId", "lastMessageAt");
CREATE INDEX IF NOT EXISTS "DiscussionThread_teacherId_status_lastMessageAt_idx"
  ON "DiscussionThread"("teacherId", "status", "lastMessageAt");
CREATE INDEX IF NOT EXISTS "DiscussionThread_status_lastMessageAt_idx"
  ON "DiscussionThread"("status", "lastMessageAt");
CREATE INDEX IF NOT EXISTS "DiscussionThread_attemptId_questionId_idx"
  ON "DiscussionThread"("attemptId", "questionId");
CREATE INDEX IF NOT EXISTS "DiscussionThread_onlineClassId_lastMessageAt_idx"
  ON "DiscussionThread"("onlineClassId", "lastMessageAt");
CREATE INDEX IF NOT EXISTS "DiscussionMessage_threadId_createdAt_idx"
  ON "DiscussionMessage"("threadId", "createdAt");
CREATE INDEX IF NOT EXISTS "DiscussionMessage_authorId_createdAt_idx"
  ON "DiscussionMessage"("authorId", "createdAt");

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'exam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "DiscussionThread", "DiscussionMessage" TO exam_app;
  END IF;
END $$;
