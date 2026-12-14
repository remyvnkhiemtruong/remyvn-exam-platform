-- Track live teacher presence in Google Meet so sessions stay LIVE during overtime
-- and only end when BOTH scheduled time has passed AND all teachers have left the Meet room.
ALTER TABLE "OnlineClassSession"
  ADD COLUMN IF NOT EXISTS "teacherInMeet" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "actualEndedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "meetCheckedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "OnlineClassSession_actualEndedAt_endsAt_idx"
  ON "OnlineClassSession"("actualEndedAt", "endsAt");
