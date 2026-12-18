-- Track verified emails already sent a Google Meet calendar invitation for each session
-- so automated and manual syncs send each student/teacher strictly ONE invitation email.
ALTER TABLE "OnlineClassSession"
  ADD COLUMN IF NOT EXISTS "googleInvitedEmails" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
