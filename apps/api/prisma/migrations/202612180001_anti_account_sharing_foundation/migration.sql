-- Additive migration: Anti-account-sharing, trusted devices, exam control locking, MFA/Passkeys, risk monitoring (90d TTL), and pseudonymous watermark grants
-- 100% backward-compatible with existing Session, ExamAttempt, and User records.

-- 1. Extend Session (nullable / safe-default additive columns)
ALTER TABLE "Session" ADD COLUMN IF NOT EXISTS "deviceId" TEXT;
ALTER TABLE "Session" ADD COLUMN IF NOT EXISTS "ipPrefix" TEXT;
ALTER TABLE "Session" ADD COLUMN IF NOT EXISTS "isSharedDevice" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Session" ADD COLUMN IF NOT EXISTS "lastSeenAt" TIMESTAMP(3);
ALTER TABLE "Session" ADD COLUMN IF NOT EXISTS "mfaVerifiedAt" TIMESTAMP(3);
ALTER TABLE "Session" ADD COLUMN IF NOT EXISTS "revokedAt" TIMESTAMP(3);
ALTER TABLE "Session" ADD COLUMN IF NOT EXISTS "revokedReason" TEXT;
ALTER TABLE "Session" ADD COLUMN IF NOT EXISTS "stepUpVerifiedAt" TIMESTAMP(3);
ALTER TABLE "Session" ADD COLUMN IF NOT EXISTS "userAgent" TEXT;

-- 2. Extend ExamAttempt (nullable / safe-default additive columns; boundSessionId has NO FK to Session so session deletion never cascades)
ALTER TABLE "ExamAttempt" ADD COLUMN IF NOT EXISTS "boundDeviceId" TEXT;
ALTER TABLE "ExamAttempt" ADD COLUMN IF NOT EXISTS "boundSessionId" TEXT;
ALTER TABLE "ExamAttempt" ADD COLUMN IF NOT EXISTS "controlVersion" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "ExamAttempt" ADD COLUMN IF NOT EXISTS "lastControlTransferredAt" TIMESTAMP(3);
ALTER TABLE "ExamAttempt" ADD COLUMN IF NOT EXISTS "lastHeartbeatAt" TIMESTAMP(3);
ALTER TABLE "ExamAttempt" ADD COLUMN IF NOT EXISTS "traceCode" TEXT;
ALTER TABLE "ExamAttempt" ADD COLUMN IF NOT EXISTS "transferCount" INTEGER NOT NULL DEFAULT 0;

-- 3. TrustedDevice
CREATE TABLE IF NOT EXISTS "TrustedDevice" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "label" TEXT NOT NULL DEFAULT '',
    "browserName" TEXT NOT NULL DEFAULT '',
    "osName" TEXT NOT NULL DEFAULT '',
    "publicKeyJwk" JSONB,
    "keyFingerprint" TEXT,
    "isSharedDevice" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "verifiedVia" TEXT NOT NULL DEFAULT 'GOOGLE',
    "lastIpPrefix" TEXT,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedReason" TEXT,
    "revokedById" TEXT,
    "replacedByDeviceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TrustedDevice_pkey" PRIMARY KEY ("id")
);

-- 4. AuthChallenge
CREATE TABLE IF NOT EXISTS "AuthChallenge" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "nextAction" TEXT NOT NULL DEFAULT '',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "cookieTokenHash" TEXT NOT NULL,
    "nonceHash" TEXT,
    "stateHash" TEXT,
    "deviceTokenHash" TEXT,
    "deviceLabel" TEXT,
    "sharedDevice" BOOLEAN NOT NULL DEFAULT false,
    "requestedPublicKeyJwk" JSONB,
    "popNonce" TEXT,
    "popVerifiedAt" TIMESTAMP(3),
    "googleVerifiedAt" TIMESTAMP(3),
    "mfaVerifiedAt" TIMESTAMP(3),
    "matchedDeviceId" TEXT,
    "targetAttemptId" TEXT,
    "transferRequestId" TEXT,
    "ipPrefix" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "consumedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuthChallenge_pkey" PRIMARY KEY ("id")
);

-- 5. DeviceChangeEvent (append-only 30-day replacement quota & audit trail)
CREATE TABLE IF NOT EXISTS "DeviceChangeEvent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "oldDeviceId" TEXT,
    "newDeviceId" TEXT,
    "actorId" TEXT,
    "countsTowardQuota" BOOLEAN NOT NULL DEFAULT true,
    "reason" TEXT NOT NULL DEFAULT '',
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeviceChangeEvent_pkey" PRIMARY KEY ("id")
);

-- 6. ExamTransferRequest
CREATE TABLE IF NOT EXISTS "ExamTransferRequest" (
    "id" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "fromDeviceId" TEXT,
    "targetDeviceId" TEXT,
    "targetChallengeId" TEXT,
    "fromSessionId" TEXT,
    "targetClassId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reason" TEXT NOT NULL DEFAULT '',
    "reviewNote" TEXT NOT NULL DEFAULT '',
    "ipPrefix" TEXT,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "consumedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExamTransferRequest_pkey" PRIMARY KEY ("id")
);

-- 7. UserMfaCredential
CREATE TABLE IF NOT EXISTS "UserMfaCredential" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'TOTP',
    "secretEncrypted" TEXT NOT NULL DEFAULT '',
    "pendingSecretEncrypted" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "verifiedAt" TIMESTAMP(3),
    "lastUsedStep" INTEGER,
    "lastUsedAt" TIMESTAMP(3),
    "failedAttempts" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserMfaCredential_pkey" PRIMARY KEY ("id")
);

-- 8. UserMfaRecoveryCode
CREATE TABLE IF NOT EXISTS "UserMfaRecoveryCode" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserMfaRecoveryCode_pkey" PRIMARY KEY ("id")
);

-- 9. UserPasskeyCredential
CREATE TABLE IF NOT EXISTS "UserPasskeyCredential" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "credentialId" TEXT NOT NULL,
    "publicKey" TEXT NOT NULL,
    "publicKeyJwk" JSONB,
    "coseAlg" INTEGER NOT NULL DEFAULT -7,
    "counter" BIGINT NOT NULL DEFAULT 0,
    "transports" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "deviceType" TEXT NOT NULL DEFAULT 'singleDevice',
    "backedUp" BOOLEAN NOT NULL DEFAULT false,
    "aaguid" TEXT,
    "label" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserPasskeyCredential_pkey" PRIMARY KEY ("id")
);

-- 10. SecurityRiskEvent (90-day retention, decoupled from AuditLog & ExamAttempt)
CREATE TABLE IF NOT EXISTS "SecurityRiskEvent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "deviceId" TEXT,
    "attemptId" TEXT,
    "sessionId" TEXT,
    "ipPrefix" TEXT,
    "severity" TEXT NOT NULL DEFAULT 'LOW',
    "signalType" TEXT NOT NULL,
    "scoreDelta" INTEGER NOT NULL DEFAULT 0,
    "windowKey" TEXT NOT NULL,
    "explanation" TEXT NOT NULL DEFAULT '',
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "alertId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SecurityRiskEvent_pkey" PRIMARY KEY ("id")
);

-- 11. SecurityAlert (90-day retention)
CREATE TABLE IF NOT EXISTS "SecurityAlert" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'MEDIUM',
    "signalType" TEXT NOT NULL,
    "scoreDelta" INTEGER NOT NULL DEFAULT 0,
    "confidence" TEXT NOT NULL DEFAULT 'MEDIUM',
    "windowKey" TEXT NOT NULL,
    "explanation" TEXT NOT NULL DEFAULT '',
    "reasons" JSONB NOT NULL DEFAULT '[]',
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reviewNote" TEXT NOT NULL DEFAULT '',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SecurityAlert_pkey" PRIMARY KEY ("id")
);

-- 12. ContentWatermarkGrant (pseudonymous short traceCode lookup)
CREATE TABLE IF NOT EXISTS "ContentWatermarkGrant" (
    "id" TEXT NOT NULL,
    "traceCode" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "resourceType" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "attemptId" TEXT,
    "classId" TEXT,
    "sessionId" TEXT,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ContentWatermarkGrant_pkey" PRIMARY KEY ("id")
);

-- 13. Indexes (exact symmetry with schema.prisma)
CREATE UNIQUE INDEX IF NOT EXISTS "TrustedDevice_tokenHash_key" ON "TrustedDevice"("tokenHash");
CREATE INDEX IF NOT EXISTS "TrustedDevice_userId_status_isSharedDevice_idx" ON "TrustedDevice"("userId", "status", "isSharedDevice");
CREATE INDEX IF NOT EXISTS "TrustedDevice_userId_lastSeenAt_idx" ON "TrustedDevice"("userId", "lastSeenAt");
CREATE INDEX IF NOT EXISTS "TrustedDevice_keyFingerprint_idx" ON "TrustedDevice"("keyFingerprint");

CREATE UNIQUE INDEX IF NOT EXISTS "AuthChallenge_cookieTokenHash_key" ON "AuthChallenge"("cookieTokenHash");
CREATE UNIQUE INDEX IF NOT EXISTS "AuthChallenge_nonceHash_key" ON "AuthChallenge"("nonceHash");
CREATE UNIQUE INDEX IF NOT EXISTS "AuthChallenge_stateHash_key" ON "AuthChallenge"("stateHash");
CREATE INDEX IF NOT EXISTS "AuthChallenge_userId_purpose_status_expiresAt_idx" ON "AuthChallenge"("userId", "purpose", "status", "expiresAt");
CREATE INDEX IF NOT EXISTS "AuthChallenge_expiresAt_idx" ON "AuthChallenge"("expiresAt");
CREATE INDEX IF NOT EXISTS "AuthChallenge_transferRequestId_idx" ON "AuthChallenge"("transferRequestId");

CREATE INDEX IF NOT EXISTS "DeviceChangeEvent_userId_createdAt_idx" ON "DeviceChangeEvent"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "DeviceChangeEvent_userId_eventType_createdAt_idx" ON "DeviceChangeEvent"("userId", "eventType", "createdAt");
CREATE INDEX IF NOT EXISTS "DeviceChangeEvent_userId_countsTowardQuota_createdAt_idx" ON "DeviceChangeEvent"("userId", "countsTowardQuota", "createdAt");

CREATE INDEX IF NOT EXISTS "ExamTransferRequest_attemptId_status_createdAt_idx" ON "ExamTransferRequest"("attemptId", "status", "createdAt");
CREATE INDEX IF NOT EXISTS "ExamTransferRequest_userId_status_createdAt_idx" ON "ExamTransferRequest"("userId", "status", "createdAt");
CREATE INDEX IF NOT EXISTS "ExamTransferRequest_targetClassId_status_createdAt_idx" ON "ExamTransferRequest"("targetClassId", "status", "createdAt");
CREATE INDEX IF NOT EXISTS "ExamTransferRequest_status_expiresAt_idx" ON "ExamTransferRequest"("status", "expiresAt");

CREATE UNIQUE INDEX IF NOT EXISTS "UserMfaCredential_userId_key" ON "UserMfaCredential"("userId");
CREATE INDEX IF NOT EXISTS "UserMfaCredential_status_idx" ON "UserMfaCredential"("status");

CREATE INDEX IF NOT EXISTS "UserMfaRecoveryCode_userId_usedAt_idx" ON "UserMfaRecoveryCode"("userId", "usedAt");
CREATE UNIQUE INDEX IF NOT EXISTS "UserMfaRecoveryCode_userId_codeHash_key" ON "UserMfaRecoveryCode"("userId", "codeHash");

CREATE UNIQUE INDEX IF NOT EXISTS "UserPasskeyCredential_credentialId_key" ON "UserPasskeyCredential"("credentialId");
CREATE INDEX IF NOT EXISTS "UserPasskeyCredential_userId_status_idx" ON "UserPasskeyCredential"("userId", "status");

CREATE INDEX IF NOT EXISTS "SecurityRiskEvent_userId_createdAt_idx" ON "SecurityRiskEvent"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "SecurityRiskEvent_userId_signalType_windowKey_idx" ON "SecurityRiskEvent"("userId", "signalType", "windowKey");
CREATE INDEX IF NOT EXISTS "SecurityRiskEvent_severity_createdAt_idx" ON "SecurityRiskEvent"("severity", "createdAt");
CREATE INDEX IF NOT EXISTS "SecurityRiskEvent_expiresAt_idx" ON "SecurityRiskEvent"("expiresAt");
CREATE INDEX IF NOT EXISTS "SecurityRiskEvent_alertId_idx" ON "SecurityRiskEvent"("alertId");

CREATE INDEX IF NOT EXISTS "SecurityAlert_userId_signalType_windowKey_status_idx" ON "SecurityAlert"("userId", "signalType", "windowKey", "status");
CREATE INDEX IF NOT EXISTS "SecurityAlert_status_severity_createdAt_idx" ON "SecurityAlert"("status", "severity", "createdAt");
CREATE INDEX IF NOT EXISTS "SecurityAlert_userId_status_createdAt_idx" ON "SecurityAlert"("userId", "status", "createdAt");
CREATE INDEX IF NOT EXISTS "SecurityAlert_expiresAt_idx" ON "SecurityAlert"("expiresAt");

CREATE UNIQUE INDEX IF NOT EXISTS "ContentWatermarkGrant_traceCode_key" ON "ContentWatermarkGrant"("traceCode");
CREATE INDEX IF NOT EXISTS "ContentWatermarkGrant_userId_resourceType_resourceId_expire_idx" ON "ContentWatermarkGrant"("userId", "resourceType", "resourceId", "expiresAt");
CREATE INDEX IF NOT EXISTS "ContentWatermarkGrant_resourceType_resourceId_issuedAt_idx" ON "ContentWatermarkGrant"("resourceType", "resourceId", "issuedAt");
CREATE INDEX IF NOT EXISTS "ContentWatermarkGrant_attemptId_idx" ON "ContentWatermarkGrant"("attemptId");
CREATE INDEX IF NOT EXISTS "ContentWatermarkGrant_classId_issuedAt_idx" ON "ContentWatermarkGrant"("classId", "issuedAt");
CREATE INDEX IF NOT EXISTS "ContentWatermarkGrant_expiresAt_idx" ON "ContentWatermarkGrant"("expiresAt");

CREATE INDEX IF NOT EXISTS "Session_userId_revokedAt_expiresAt_idx" ON "Session"("userId", "revokedAt", "expiresAt");
CREATE INDEX IF NOT EXISTS "Session_deviceId_idx" ON "Session"("deviceId");

CREATE UNIQUE INDEX IF NOT EXISTS "ExamAttempt_traceCode_key" ON "ExamAttempt"("traceCode");
CREATE INDEX IF NOT EXISTS "ExamAttempt_userId_status_boundSessionId_idx" ON "ExamAttempt"("userId", "status", "boundSessionId");
CREATE INDEX IF NOT EXISTS "ExamAttempt_boundDeviceId_idx" ON "ExamAttempt"("boundDeviceId");

-- 14. Foreign keys (idempotent via duplicate_object guard)
DO $$ BEGIN
  ALTER TABLE "Session" ADD CONSTRAINT "Session_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "TrustedDevice"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ExamAttempt" ADD CONSTRAINT "ExamAttempt_boundDeviceId_fkey" FOREIGN KEY ("boundDeviceId") REFERENCES "TrustedDevice"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "TrustedDevice" ADD CONSTRAINT "TrustedDevice_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "TrustedDevice" ADD CONSTRAINT "TrustedDevice_replacedByDeviceId_fkey" FOREIGN KEY ("replacedByDeviceId") REFERENCES "TrustedDevice"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "AuthChallenge" ADD CONSTRAINT "AuthChallenge_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "DeviceChangeEvent" ADD CONSTRAINT "DeviceChangeEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "DeviceChangeEvent" ADD CONSTRAINT "DeviceChangeEvent_oldDeviceId_fkey" FOREIGN KEY ("oldDeviceId") REFERENCES "TrustedDevice"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "DeviceChangeEvent" ADD CONSTRAINT "DeviceChangeEvent_newDeviceId_fkey" FOREIGN KEY ("newDeviceId") REFERENCES "TrustedDevice"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "DeviceChangeEvent" ADD CONSTRAINT "DeviceChangeEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ExamTransferRequest" ADD CONSTRAINT "ExamTransferRequest_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "ExamAttempt"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ExamTransferRequest" ADD CONSTRAINT "ExamTransferRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ExamTransferRequest" ADD CONSTRAINT "ExamTransferRequest_targetDeviceId_fkey" FOREIGN KEY ("targetDeviceId") REFERENCES "TrustedDevice"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ExamTransferRequest" ADD CONSTRAINT "ExamTransferRequest_targetChallengeId_fkey" FOREIGN KEY ("targetChallengeId") REFERENCES "AuthChallenge"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ExamTransferRequest" ADD CONSTRAINT "ExamTransferRequest_targetClassId_fkey" FOREIGN KEY ("targetClassId") REFERENCES "OnlineClass"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ExamTransferRequest" ADD CONSTRAINT "ExamTransferRequest_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "UserMfaCredential" ADD CONSTRAINT "UserMfaCredential_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "UserMfaRecoveryCode" ADD CONSTRAINT "UserMfaRecoveryCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "UserPasskeyCredential" ADD CONSTRAINT "UserPasskeyCredential_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "SecurityRiskEvent" ADD CONSTRAINT "SecurityRiskEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "SecurityRiskEvent" ADD CONSTRAINT "SecurityRiskEvent_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "TrustedDevice"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "SecurityRiskEvent" ADD CONSTRAINT "SecurityRiskEvent_alertId_fkey" FOREIGN KEY ("alertId") REFERENCES "SecurityAlert"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "SecurityAlert" ADD CONSTRAINT "SecurityAlert_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "SecurityAlert" ADD CONSTRAINT "SecurityAlert_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ContentWatermarkGrant" ADD CONSTRAINT "ContentWatermarkGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ContentWatermarkGrant" ADD CONSTRAINT "ContentWatermarkGrant_classId_fkey" FOREIGN KEY ("classId") REFERENCES "OnlineClass"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 15. Reconcile PostgreSQL runtime role grants for exam_app (when present in production)
-- Keep TrustedDevice, DeviceChangeEvent, and ExamTransferRequest non-deletable by exam_app (soft-revoke / append-only history).
DO $$
DECLARE
  tbl TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'exam_app') THEN
    GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO exam_app;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO exam_app;
    FOREACH tbl IN ARRAY ARRAY[
      'AuthChallenge',
      'UserMfaCredential',
      'UserMfaRecoveryCode',
      'UserPasskeyCredential',
      'SecurityRiskEvent',
      'SecurityAlert',
      'ContentWatermarkGrant'
    ] LOOP
      IF to_regclass('public."' || tbl || '"') IS NOT NULL THEN
        EXECUTE format('GRANT DELETE ON TABLE %I TO exam_app', tbl);
      END IF;
    END LOOP;
  END IF;
END
$$;
