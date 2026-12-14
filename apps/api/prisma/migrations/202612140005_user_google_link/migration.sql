-- Mandatory Google account linking for students (also binds exact Gaia ID for Meet attendance)
ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "googleAccountId" TEXT,
  ADD COLUMN IF NOT EXISTS "googleEmail" TEXT,
  ADD COLUMN IF NOT EXISTS "googleLinkedAt" TIMESTAMP(3);

CREATE UNIQUE INDEX IF NOT EXISTS "User_googleAccountId_key"
  ON "User"("googleAccountId");
