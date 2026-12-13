-- Create VNOJ-style Contest table
CREATE TABLE IF NOT EXISTS "Contest" (
  "id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "examId" TEXT,
  "startsAt" TIMESTAMP(3) NOT NULL,
  "endsAt" TIMESTAMP(3) NOT NULL,
  "timeLimitMinutes" INTEGER,
  "isPrivate" BOOLEAN NOT NULL DEFAULT true,
  "accessCode" TEXT,
  "scoreboardVisibility" TEXT NOT NULL DEFAULT 'FROZEN',
  "freezeBeforeEndMinutes" INTEGER NOT NULL DEFAULT 30,
  "allowVirtualAfterEnd" BOOLEAN NOT NULL DEFAULT true,
  "published" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Contest_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "Contest_code_key" ON "Contest"("code");
CREATE INDEX IF NOT EXISTS "Contest_published_startsAt_endsAt_idx" ON "Contest"("published", "startsAt", "endsAt");
