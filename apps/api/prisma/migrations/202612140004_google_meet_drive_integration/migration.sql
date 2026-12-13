ALTER TABLE "OnlineClassSession" ADD COLUMN IF NOT EXISTS "googleEventId" TEXT;
ALTER TABLE "OnlineClassSession" ADD COLUMN IF NOT EXISTS "googleDriveFileId" TEXT;

CREATE TABLE IF NOT EXISTS "GoogleIntegration" (
  "id" TEXT NOT NULL DEFAULT 'default',
  "email" TEXT NOT NULL,
  "refreshToken" TEXT NOT NULL,
  "accessToken" TEXT,
  "tokenExpiresAt" TIMESTAMP(3),
  "connectedById" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GoogleIntegration_pkey" PRIMARY KEY ("id")
);
