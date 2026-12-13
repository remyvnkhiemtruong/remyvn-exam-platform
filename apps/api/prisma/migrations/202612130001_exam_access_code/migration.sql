-- Add optional exam access code (mã kỳ thi) to Exam
ALTER TABLE "Exam" ADD COLUMN IF NOT EXISTS "accessCode" TEXT;
