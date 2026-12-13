CREATE TABLE IF NOT EXISTS "OnlineClassMember" (
  "id" TEXT NOT NULL,
  "classId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OnlineClassMember_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OnlineClassMember_classId_fkey" FOREIGN KEY ("classId") REFERENCES "OnlineClass"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "OnlineClassMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "OnlineClassMember_classId_userId_key" ON "OnlineClassMember"("classId", "userId");
CREATE INDEX IF NOT EXISTS "OnlineClassMember_userId_idx" ON "OnlineClassMember"("userId");
