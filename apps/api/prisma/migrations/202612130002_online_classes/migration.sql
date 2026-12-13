-- Create OnlineClass table for scheduled Google Meet sessions and YouTube replays
CREATE TABLE IF NOT EXISTS "OnlineClass" (
  "id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "subjectName" TEXT NOT NULL,
  "teacherName" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "startsAt" TIMESTAMP(3) NOT NULL,
  "endsAt" TIMESTAMP(3) NOT NULL,
  "meetUrl" TEXT NOT NULL,
  "youtubeUrl" TEXT,
  "accessMode" TEXT NOT NULL DEFAULT 'OPEN_TO_ALLOWED',
  "allowedGrades" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
  "allowedClasses" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "published" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OnlineClass_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "OnlineClass_published_startsAt_idx" ON "OnlineClass"("published", "startsAt");
