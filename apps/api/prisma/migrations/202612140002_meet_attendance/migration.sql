-- Google Meet attendance tracking (>= 30 minutes default threshold)

ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "googleMeetUserId" TEXT;
CREATE INDEX IF NOT EXISTS "User_googleMeetUserId_idx" ON "User"("googleMeetUserId");

ALTER TABLE "OnlineClassSession" ADD COLUMN IF NOT EXISTS "minAttendanceMinutes" INTEGER NOT NULL DEFAULT 30;
ALTER TABLE "OnlineClassSession" ADD COLUMN IF NOT EXISTS "attendanceSyncedAt" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "OnlineClassAttendance" (
  "id" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "userId" TEXT,
  "googleUserId" TEXT,
  "meetDisplayName" TEXT NOT NULL DEFAULT '',
  "durationSeconds" INTEGER NOT NULL DEFAULT 0,
  "firstJoinedAt" TIMESTAMP(3),
  "lastLeftAt" TIMESTAMP(3),
  "joinCount" INTEGER NOT NULL DEFAULT 0,
  "status" TEXT NOT NULL DEFAULT 'ABSENT',
  "source" TEXT NOT NULL DEFAULT 'GOOGLE_MEET',
  "note" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OnlineClassAttendance_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OnlineClassAttendance_sessionId_fkey"
    FOREIGN KEY ("sessionId") REFERENCES "OnlineClassSession"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "OnlineClassAttendance_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "OnlineClassAttendance_sessionId_status_idx"
  ON "OnlineClassAttendance"("sessionId", "status");
CREATE INDEX IF NOT EXISTS "OnlineClassAttendance_sessionId_userId_idx"
  ON "OnlineClassAttendance"("sessionId", "userId");
CREATE INDEX IF NOT EXISTS "OnlineClassAttendance_sessionId_googleUserId_idx"
  ON "OnlineClassAttendance"("sessionId", "googleUserId");

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'exam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "OnlineClassAttendance" TO exam_app;
  END IF;
END
$$;
