-- Additive migration: StudentRoster (Tên, Lớp lookup) & ClassEnrollmentRequest (Admin approval)

CREATE TABLE IF NOT EXISTS "StudentRoster" (
  "id" TEXT NOT NULL,
  "fullName" TEXT NOT NULL,
  "className" TEXT NOT NULL,
  "grade" INTEGER,
  "normalizedName" TEXT NOT NULL,
  "normalizedClass" TEXT NOT NULL,
  "claimedUserId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StudentRoster_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "StudentRoster_claimedUserId_key"
  ON "StudentRoster" ("claimedUserId");

CREATE UNIQUE INDEX IF NOT EXISTS "StudentRoster_normalizedName_normalizedClass_key"
  ON "StudentRoster" ("normalizedName", "normalizedClass");

CREATE INDEX IF NOT EXISTS "StudentRoster_normalizedClass_idx"
  ON "StudentRoster" ("normalizedClass");

CREATE TABLE IF NOT EXISTS "ClassEnrollmentRequest" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "classId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "note" TEXT NOT NULL DEFAULT '',
  "reviewedById" TEXT,
  "reviewedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ClassEnrollmentRequest_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ClassEnrollmentRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ClassEnrollmentRequest_classId_fkey" FOREIGN KEY ("classId") REFERENCES "OnlineClass"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "ClassEnrollmentRequest_userId_classId_key"
  ON "ClassEnrollmentRequest" ("userId", "classId");

CREATE INDEX IF NOT EXISTS "ClassEnrollmentRequest_classId_status_createdAt_idx"
  ON "ClassEnrollmentRequest" ("classId", "status", "createdAt");

CREATE INDEX IF NOT EXISTS "ClassEnrollmentRequest_status_createdAt_idx"
  ON "ClassEnrollmentRequest" ("status", "createdAt");
