CREATE TABLE IF NOT EXISTS "OnlineClassSession" (
  "id" TEXT NOT NULL,
  "classId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "startsAt" TIMESTAMP(3) NOT NULL,
  "endsAt" TIMESTAMP(3) NOT NULL,
  "meetUrl" TEXT NOT NULL,
  "youtubeUrl" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OnlineClassSession_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OnlineClassSession_classId_fkey" FOREIGN KEY ("classId") REFERENCES "OnlineClass"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "OnlineClassSession_classId_startsAt_idx" ON "OnlineClassSession"("classId", "startsAt");

ALTER TABLE "Contest" ADD COLUMN IF NOT EXISTS "onlineClassId" TEXT;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'Contest_onlineClassId_fkey'
  ) THEN
    ALTER TABLE "Contest"
      ADD CONSTRAINT "Contest_onlineClassId_fkey"
      FOREIGN KEY ("onlineClassId") REFERENCES "OnlineClass"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "Contest_onlineClassId_idx" ON "Contest"("onlineClassId");
