CREATE TABLE IF NOT EXISTS "OnlineClassTeacher" (
  "id" TEXT NOT NULL,
  "classId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OnlineClassTeacher_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OnlineClassTeacher_classId_fkey" FOREIGN KEY ("classId") REFERENCES "OnlineClass"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "OnlineClassTeacher_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "OnlineClassTeacher_classId_userId_key" ON "OnlineClassTeacher"("classId", "userId");
CREATE INDEX IF NOT EXISTS "OnlineClassTeacher_userId_idx" ON "OnlineClassTeacher"("userId");
