-- AlterTable User
ALTER TABLE "User"
  ADD COLUMN "grade" INTEGER,
  ADD COLUMN "className" TEXT,
  ADD COLUMN "examAccess" BOOLEAN NOT NULL DEFAULT false;

-- Keep existing bootstrap accounts (student/teacher) allowed
UPDATE "User" SET "examAccess" = true;

-- AlterTable Exam
ALTER TABLE "Exam"
  ADD COLUMN "accessMode" TEXT NOT NULL DEFAULT 'OPEN_TO_ALLOWED';

-- CreateTable ExamAccessGrant
CREATE TABLE "ExamAccessGrant" (
    "id" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "userId" TEXT,
    "className" TEXT,
    "grade" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExamAccessGrant_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "User_grade_className_examAccess_idx" ON "User"("grade", "className", "examAccess");
CREATE INDEX "ExamAccessGrant_examId_userId_idx" ON "ExamAccessGrant"("examId", "userId");
CREATE INDEX "ExamAccessGrant_examId_className_idx" ON "ExamAccessGrant"("examId", "className");
CREATE INDEX "ExamAccessGrant_examId_grade_idx" ON "ExamAccessGrant"("examId", "grade");

-- AddForeignKey
ALTER TABLE "ExamAccessGrant" ADD CONSTRAINT "ExamAccessGrant_examId_fkey" FOREIGN KEY ("examId") REFERENCES "Exam"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ExamAccessGrant" ADD CONSTRAINT "ExamAccessGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
