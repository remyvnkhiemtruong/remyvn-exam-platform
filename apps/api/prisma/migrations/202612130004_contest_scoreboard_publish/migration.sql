-- Require explicit Admin/Teacher approval to publish contest scoreboard after contest ends
ALTER TABLE "Contest" ADD COLUMN IF NOT EXISTS "scoreboardPublished" BOOLEAN NOT NULL DEFAULT false;
