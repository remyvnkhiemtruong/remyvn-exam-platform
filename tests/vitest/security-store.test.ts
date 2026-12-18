import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { DbService } from '../../apps/api/src/common/db.service';
import {
  DEFAULT_RISK_RETENTION_DAYS,
  SecurityStoreService,
  generatePseudonymousTraceCode,
  normalizeTraceCode,
} from '../../apps/api/src/security/security-store.service';

// ============================================================================
// Stateful In-Memory Transactional DB Harness (with real async advisory mutexes)
// ============================================================================

type AnyRow = Record<string, unknown>;

function matchesWhere(row: AnyRow, where?: AnyRow): boolean {
  if (!where) return true;
  for (const [key, cond] of Object.entries(where)) {
    if (cond === undefined) continue;
    if (key === 'OR' && Array.isArray(cond)) {
      if (!cond.some((branch) => matchesWhere(row, branch as AnyRow))) return false;
      continue;
    }
    if (key === 'AND' && Array.isArray(cond)) {
      if (!cond.every((branch) => matchesWhere(row, branch as AnyRow))) return false;
      continue;
    }
    const val = row[key];
    if (cond === null) {
      if (val !== null && val !== undefined) return false;
      continue;
    }
    if (typeof cond === 'object' && !(cond instanceof Date)) {
      const op = cond as AnyRow;
      if ('equals' in op && val !== op.equals) return false;
      if ('not' in op) {
        if (op.not === null ? val === null || val === undefined : val === op.not) return false;
      }
      if ('in' in op && Array.isArray(op.in) && !op.in.includes(val)) return false;
      if ('gt' in op) {
        if (val === null || val === undefined) return false;
        const a = val instanceof Date ? val.getTime() : Number(val);
        const b = op.gt instanceof Date ? op.gt.getTime() : Number(op.gt);
        if (!(a > b)) return false;
      }
      if ('gte' in op) {
        if (val === null || val === undefined) return false;
        const a = val instanceof Date ? val.getTime() : Number(val);
        const b = op.gte instanceof Date ? op.gte.getTime() : Number(op.gte);
        if (!(a >= b)) return false;
      }
      if ('lt' in op) {
        if (val === null || val === undefined) return false;
        const a = val instanceof Date ? val.getTime() : Number(val);
        const b = op.lt instanceof Date ? op.lt.getTime() : Number(op.lt);
        if (!(a < b)) return false;
      }
      if ('lte' in op) {
        if (val === null || val === undefined) return false;
        const a = val instanceof Date ? val.getTime() : Number(val);
        const b = op.lte instanceof Date ? op.lte.getTime() : Number(op.lte);
        if (!(a <= b)) return false;
      }
      continue;
    }
    if (val !== cond) return false;
  }
  return true;
}

function applyUpdateData(row: AnyRow, data: AnyRow): AnyRow {
  const next = { ...row };
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) continue;
    if (v && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v)) {
      const obj = v as AnyRow;
      if ('increment' in obj && typeof obj.increment === 'number') {
        next[k] = Number(next[k] ?? 0) + obj.increment;
        continue;
      }
    }
    next[k] = v;
  }
  next.updatedAt = new Date();
  return next;
}

function createStatefulMockDb() {
  let seq = 1;
  const nextId = (prefix: string) => `${prefix}-${seq++}`;

  const tables = {
    trustedDevice: [] as AnyRow[],
    deviceChangeEvent: [] as AnyRow[],
    session: [] as AnyRow[],
    authChallenge: [] as AnyRow[],
    examAttempt: [] as AnyRow[],
    examTransferRequest: [] as AnyRow[],
    userMfaCredential: [] as AnyRow[],
    userMfaRecoveryCode: [] as AnyRow[],
    userPasskeyCredential: [] as AnyRow[],
    securityRiskEvent: [] as AnyRow[],
    securityAlert: [] as AnyRow[],
    contentWatermarkGrant: [] as AnyRow[],
  };

  // Async lock queue per key to simulate real pg_advisory_xact_lock serialization
  const lockChains = new Map<string, Promise<void>>();
  const lockLog: string[] = [];

  async function acquireMutex(key: string): Promise<() => void> {
    const prev = lockChains.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((res) => {
      release = res;
    });
    const tail = prev.then(() => current);
    lockChains.set(key, tail);
    await prev;
    lockLog.push(key);
    return () => {
      release();
      if (lockChains.get(key) === tail) {
        lockChains.delete(key);
      }
    };
  }

  const tableDefaults: Record<keyof typeof tables, AnyRow> = {
    trustedDevice: {
      revokedAt: null,
      revokedReason: null,
      revokedById: null,
      replacedByDeviceId: null,
      publicKeyJwk: null,
      keyFingerprint: null,
      lastIpPrefix: null,
    },
    deviceChangeEvent: { oldDeviceId: null, newDeviceId: null, actorId: null },
    session: {
      deviceId: null,
      mfaVerifiedAt: null,
      stepUpVerifiedAt: null,
      revokedAt: null,
      revokedReason: null,
      lastSeenAt: null,
      ipPrefix: null,
      userAgent: null,
    },
    authChallenge: {
      nonceHash: null,
      stateHash: null,
      deviceTokenHash: null,
      deviceLabel: null,
      requestedPublicKeyJwk: null,
      popNonce: null,
      popVerifiedAt: null,
      googleVerifiedAt: null,
      mfaVerifiedAt: null,
      matchedDeviceId: null,
      targetAttemptId: null,
      transferRequestId: null,
      ipPrefix: null,
      consumedAt: null,
    },
    examAttempt: {
      boundDeviceId: null,
      boundSessionId: null,
      controlVersion: 1,
      transferCount: 0,
      lastControlTransferredAt: null,
      lastHeartbeatAt: null,
      traceCode: null,
      hardDeadline: null,
    },
    examTransferRequest: {
      fromDeviceId: null,
      targetDeviceId: null,
      targetChallengeId: null,
      fromSessionId: null,
      targetClassId: null,
      ipPrefix: null,
      approvedById: null,
      approvedAt: null,
      consumedAt: null,
    },
    userMfaCredential: {
      pendingSecretEncrypted: null,
      verifiedAt: null,
      lastUsedStep: null,
      lastUsedAt: null,
      failedAttempts: 0,
      lockedUntil: null,
    },
    userMfaRecoveryCode: { usedAt: null },
    userPasskeyCredential: {
      publicKeyJwk: null,
      aaguid: null,
      lastUsedAt: null,
      revokedAt: null,
    },
    securityRiskEvent: {
      deviceId: null,
      attemptId: null,
      sessionId: null,
      ipPrefix: null,
      alertId: null,
    },
    securityAlert: { reviewedById: null, reviewedAt: null, reviewNote: '' },
    contentWatermarkGrant: { attemptId: null, classId: null, sessionId: null },
  };

  function makeTableDelegate(
    name: keyof typeof tables,
    idPrefix: string,
    uniqueFields: string[] = [],
  ) {
    const getList = () => tables[name];
    const checkUnique = (candidate: AnyRow, ignoreId?: string) => {
      for (const field of uniqueFields) {
        const val = candidate[field];
        if (val === null || val === undefined) continue;
        const dup = getList().find((r) => r.id !== ignoreId && r[field] === val);
        if (dup) {
          const err = new Error(`Unique constraint failed on ${name}.${field}`) as Error & {
            code: string;
          };
          err.code = 'P2002';
          throw err;
        }
      }
    };

    const sortRows = (rows: AnyRow[], orderBy?: AnyRow | AnyRow[]) => {
      if (!orderBy) return rows;
      const specs = Array.isArray(orderBy) ? orderBy : [orderBy];
      return [...rows].sort((a, b) => {
        for (const spec of specs) {
          const [field, dir] = Object.entries(spec)[0]!;
          const av = a[field];
          const bv = b[field];
          const an = av instanceof Date ? av.getTime() : av;
          const bn = bv instanceof Date ? bv.getTime() : bv;
          if (an === bn) continue;
          if (an === null || an === undefined) return 1;
          if (bn === null || bn === undefined) return -1;
          const cmp = an < bn ? -1 : 1;
          return dir === 'desc' ? -cmp : cmp;
        }
        return 0;
      });
    };

    return {
      findUnique: vi.fn(async (args: { where: AnyRow }) => {
        return getList().find((r) => matchesWhere(r, args.where)) ?? null;
      }),
      findUniqueOrThrow: vi.fn(async (args: { where: AnyRow }) => {
        const found = getList().find((r) => matchesWhere(r, args.where));
        if (!found) throw new Error(`Not found in ${name}`);
        return found;
      }),
      findFirst: vi.fn(async (args?: { where?: AnyRow; orderBy?: AnyRow | AnyRow[] }) => {
        const filtered = getList().filter((r) => matchesWhere(r, args?.where));
        return sortRows(filtered, args?.orderBy)[0] ?? null;
      }),
      findMany: vi.fn(
        async (args?: {
          where?: AnyRow;
          orderBy?: AnyRow | AnyRow[];
          take?: number;
          skip?: number;
        }) => {
          const filtered = sortRows(
            getList().filter((r) => matchesWhere(r, args?.where)),
            args?.orderBy,
          );
          const start = args?.skip ?? 0;
          return args?.take !== undefined ? filtered.slice(start, start + args.take) : filtered.slice(start);
        },
      ),
      count: vi.fn(async (args?: { where?: AnyRow }) => {
        return getList().filter((r) => matchesWhere(r, args?.where)).length;
      }),
      create: vi.fn(async (args: { data: AnyRow }) => {
        const now = new Date();
        const row: AnyRow = {
          id: nextId(idPrefix),
          createdAt: now,
          updatedAt: now,
          ...tableDefaults[name],
          ...args.data,
        };
        checkUnique(row);
        getList().push(row);
        return row;
      }),
      createMany: vi.fn(async (args: { data: AnyRow[]; skipDuplicates?: boolean }) => {
        let count = 0;
        for (const item of args.data) {
          const row: AnyRow = { id: nextId(idPrefix), createdAt: new Date(), usedAt: null, ...item };
          try {
            checkUnique(row);
            getList().push(row);
            count++;
          } catch (err) {
            if (!args.skipDuplicates) throw err;
          }
        }
        return { count };
      }),
      update: vi.fn(async (args: { where: AnyRow; data: AnyRow }) => {
        const idx = getList().findIndex((r) => matchesWhere(r, args.where));
        if (idx === -1) throw new Error(`Row not found in ${name}`);
        const updated = applyUpdateData(getList()[idx]!, args.data);
        checkUnique(updated, String(updated.id));
        getList()[idx] = updated;
        return updated;
      }),
      updateMany: vi.fn(async (args: { where?: AnyRow; data: AnyRow }) => {
        let count = 0;
        for (let i = 0; i < getList().length; i++) {
          if (matchesWhere(getList()[i]!, args.where)) {
            getList()[i] = applyUpdateData(getList()[i]!, args.data);
            count++;
          }
        }
        return { count };
      }),
      deleteMany: vi.fn(async (args?: { where?: AnyRow }) => {
        const before = getList().length;
        tables[name] = getList().filter((r) => !matchesWhere(r, args?.where));
        return { count: before - tables[name].length };
      }),
    };
  }

  const delegates = {
    trustedDevice: makeTableDelegate('trustedDevice', 'dev', ['tokenHash']),
    deviceChangeEvent: makeTableDelegate('deviceChangeEvent', 'dce'),
    session: makeTableDelegate('session', 'sess', ['tokenHash']),
    authChallenge: makeTableDelegate('authChallenge', 'chl', [
      'cookieTokenHash',
      'nonceHash',
      'stateHash',
    ]),
    examAttempt: makeTableDelegate('examAttempt', 'att', ['traceCode']),
    examTransferRequest: makeTableDelegate('examTransferRequest', 'trf'),
    userMfaCredential: makeTableDelegate('userMfaCredential', 'mfa', ['userId']),
    userMfaRecoveryCode: makeTableDelegate('userMfaRecoveryCode', 'rec'),
    userPasskeyCredential: makeTableDelegate('userPasskeyCredential', 'pk', ['credentialId']),
    securityRiskEvent: makeTableDelegate('securityRiskEvent', 'rsk'),
    securityAlert: makeTableDelegate('securityAlert', 'alt'),
    contentWatermarkGrant: makeTableDelegate('contentWatermarkGrant', 'wmk', ['traceCode']),
    auditLog: {
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
  };

  const db = {
    ...delegates,
    $transaction: vi.fn(async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => {
      const releases: Array<() => void> = [];
      const tx = {
        ...delegates,
        $executeRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
          const sql = strings.join('?');
          if (sql.includes("'user:'")) {
            releases.push(await acquireMutex(`user:${String(values[0])}`));
          } else if (sql.includes("'attempt:'")) {
            releases.push(await acquireMutex(`attempt:${String(values[0])}`));
          }
          return 1;
        }),
        $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
          const sql = strings.join('?');
          if (sql.includes('FROM "ExamAttempt"') && sql.includes('FOR UPDATE')) {
            releases.push(await acquireMutex(`row:ExamAttempt:${String(values[0])}`));
          }
          return [{ id: values[0] }];
        }),
      };
      try {
        return await cb(tx);
      } finally {
        // Release transaction-scoped locks on COMMIT/ROLLBACK
        for (const rel of releases.reverse()) {
          rel();
        }
      }
    }),
  };

  return { db, tables, lockLog };
}

// ============================================================================
// Unit & Transactional Concurrency Tests
// ============================================================================

describe('SecurityStoreService — Advisory Lock Ordering DAG', () => {
  it('enforces strict user -> attempt -> ExamAttempt FOR UPDATE order in withUserAndAttemptLock', async () => {
    const { db, lockLog } = createStatefulMockDb();
    const store = new SecurityStoreService(db as unknown as DbService);

    await store.withUserAndAttemptLock(
      'u-100',
      'att-200',
      async () => 'ok',
      { lockAttemptRow: true },
    );

    expect(lockLog).toEqual(['user:u-100', 'attempt:att-200', 'row:ExamAttempt:att-200']);
  });

  it('deduplicates and lexicographically sorts multi-user locks in withUsersLock to prevent AB-BA deadlocks', async () => {
    const { db, lockLog } = createStatefulMockDb();
    const store = new SecurityStoreService(db as unknown as DbService);

    await store.withUsersLock(['u-z', 'u-a', 'u-m', 'u-a'], async () => 'ok');

    expect(lockLog).toEqual(['user:u-a', 'user:u-m', 'user:u-z']);
  });
});

describe('SecurityStoreService — TrustedDevice & 30-Day Replacement Quota', () => {
  it('enforces maxPrimaryDevices for primary devices while allowing shared/lab devices separately', async () => {
    const { db } = createStatefulMockDb();
    const store = new SecurityStoreService(db as unknown as DbService);

    const first = await store.registerTrustedDevice({
      userId: 'stu-1',
      tokenHash: 'tok-1',
      label: 'Laptop Cá Nhân',
      verifiedVia: 'GOOGLE',
      maxPrimaryDevices: 1,
    });
    expect(first.ok).toBe(true);

    // Second primary device blocked
    const second = await store.registerTrustedDevice({
      userId: 'stu-1',
      tokenHash: 'tok-2',
      label: 'Máy Thứ Hai',
      verifiedVia: 'GOOGLE',
      maxPrimaryDevices: 1,
    });
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.reason).toBe('MAX_PRIMARY_DEVICES_REACHED');
      expect(second.activePrimaryCount).toBe(1);
    }

    // Shared lab device still permitted without occupying primary slot
    const shared = await store.registerTrustedDevice({
      userId: 'stu-1',
      tokenHash: 'tok-lab',
      label: 'Phòng máy 01',
      isSharedDevice: true,
      verifiedVia: 'GOOGLE',
      maxPrimaryDevices: 1,
    });
    expect(shared.ok).toBe(true);
    if (shared.ok) {
      expect(shared.activePrimaryCount).toBe(1);
      expect(shared.device.isSharedDevice).toBe(true);
    }
  });

  it('enforces 30-day quota on SELF_REPLACE, revokes old device & sessions, and exempts ADMIN_RECOVERY / LOST_DEVICE_REVOKE', async () => {
    const { db, tables } = createStatefulMockDb();
    const store = new SecurityStoreService(db as unknown as DbService);
    const t0 = new Date('2026-12-01T08:00:00Z');

    const reg = await store.registerTrustedDevice({
      userId: 'stu-2',
      tokenHash: 'hash-dev-0',
      label: 'Device 0',
      verifiedVia: 'GOOGLE',
      now: t0,
    });
    expect(reg.ok).toBe(true);
    const dev0Id = reg.ok ? reg.device.id : '';

    await store.createSessionAtomic({
      userId: 'stu-2',
      tokenHash: 'sess-hash-0',
      csrfToken: 'csrf-0',
      deviceId: dev0Id,
      expiresAt: new Date(t0.getTime() + 12 * 3600_000),
      now: t0,
    });

    // Self-replace #1 (day 2)
    const t1 = new Date('2026-12-03T08:00:00Z');
    const r1 = await store.replaceTrustedDevice({
      userId: 'stu-2',
      newDevice: { tokenHash: 'hash-dev-1', label: 'Device 1', verifiedVia: 'GOOGLE' },
      eventType: 'SELF_REPLACE',
      maxSelfReplacementsInWindow: 2,
      now: t1,
    });
    expect(r1.ok).toBe(true);
    if (r1.ok) {
      expect(r1.revokedDeviceIds).toEqual([dev0Id]);
      expect(r1.revokedSessionCount).toBe(1);
      expect(r1.quotaUsedInWindow).toBe(1);
      const oldDev = tables.trustedDevice.find((d) => d.id === dev0Id);
      expect(oldDev?.status).toBe('REVOKED');
      expect(oldDev?.replacedByDeviceId).toBe(r1.device.id);
    }

    // Self-replace #2 (day 5)
    const t2 = new Date('2026-12-06T08:00:00Z');
    const r2 = await store.replaceTrustedDevice({
      userId: 'stu-2',
      newDevice: { tokenHash: 'hash-dev-2', label: 'Device 2', verifiedVia: 'GOOGLE' },
      eventType: 'SELF_REPLACE',
      maxSelfReplacementsInWindow: 2,
      now: t2,
    });
    expect(r2.ok).toBe(true);

    // Self-replace #3 within 30 days -> BLOCKED with nextAvailableAt = t1 + 30d
    const t3 = new Date('2026-12-10T08:00:00Z');
    const r3 = await store.replaceTrustedDevice({
      userId: 'stu-2',
      newDevice: { tokenHash: 'hash-dev-3', label: 'Device 3', verifiedVia: 'GOOGLE' },
      eventType: 'SELF_REPLACE',
      maxSelfReplacementsInWindow: 2,
      now: t3,
    });
    expect(r3.ok).toBe(false);
    if (!r3.ok) {
      expect(r3.reason).toBe('DEVICE_CHANGE_QUOTA_EXCEEDED');
      expect(r3.quotaUsedInWindow).toBe(2);
      expect(r3.nextAvailableAt?.toISOString()).toBe('2027-01-02T08:00:00.000Z');
    }

    // ADMIN_RECOVERY still succeeds even when self-replace quota is exhausted, and does NOT increment quota
    const rAdmin = await store.replaceTrustedDevice({
      userId: 'stu-2',
      newDevice: { tokenHash: 'hash-dev-admin', label: 'Device Recovery', verifiedVia: 'ADMIN_RECOVERY' },
      eventType: 'ADMIN_RECOVERY',
      actorId: 'admin-1',
      maxSelfReplacementsInWindow: 2,
      now: t3,
    });
    expect(rAdmin.ok).toBe(true);
    if (rAdmin.ok) {
      expect(rAdmin.changeEvent.countsTowardQuota).toBe(false);
      expect(rAdmin.quotaUsedInWindow).toBe(2);
    }
  });
});

describe('SecurityStoreService — Session Takeover & Active Exam Lock', () => {
  it('blocks session takeover when an active SIMULATION exam is bound to another device without revoking exam session', async () => {
    const { db, tables } = createStatefulMockDb();
    const store = new SecurityStoreService(db as unknown as DbService);
    const now = new Date('2026-12-18T09:00:00Z');

    const s1 = await store.createSessionAtomic({
      userId: 'stu-3',
      tokenHash: 'sess-exam-1',
      csrfToken: 'csrf-1',
      deviceId: 'dev-A',
      expiresAt: new Date(now.getTime() + 12 * 3600_000),
      userAgent: 'A'.repeat(250),
      now,
    });
    expect(s1.status).toBe('CREATED');
    const examSessionId = s1.status === 'CREATED' ? s1.session.id : '';
    expect(s1.status === 'CREATED' ? s1.session.userAgent?.length : 0).toBe(200);

    // Seed active bound SIMULATION attempt
    tables.examAttempt.push({
      id: 'att-live-1',
      userId: 'stu-3',
      versionId: 'ver-1',
      mode: 'SIMULATION',
      status: 'IN_PROGRESS',
      startedAt: now,
      deadline: new Date(now.getTime() + 60 * 60_000),
      hardDeadline: null,
      contestId: null,
      boundDeviceId: 'dev-A',
      boundSessionId: examSessionId,
      controlVersion: 1,
      transferCount: 0,
      traceCode: null,
    });

    // Different device tries to create a session while blockIfActiveExam = true
    const blocked = await store.createSessionAtomic({
      userId: 'stu-3',
      tokenHash: 'sess-intruder',
      csrfToken: 'csrf-2',
      deviceId: 'dev-B',
      expiresAt: new Date(now.getTime() + 12 * 3600_000),
      blockIfActiveExam: true,
      allowSameDeviceForActiveExam: true,
      now,
    });
    expect(blocked.status).toBe('EXAM_TRANSFER_REQUIRED');
    if (blocked.status === 'EXAM_TRANSFER_REQUIRED') {
      expect(blocked.activeAttempt.id).toBe('att-live-1');
    }
    // Original exam session must remain unrevoked!
    const origSess = tables.session.find((s) => s.id === examSessionId);
    expect(origSess?.revokedAt).toBeNull();

    // Same trusted device re-authenticating is permitted when allowSameDeviceForActiveExam = true
    const sameDev = await store.createSessionAtomic({
      userId: 'stu-3',
      tokenHash: 'sess-same-dev',
      csrfToken: 'csrf-3',
      deviceId: 'dev-A',
      expiresAt: new Date(now.getTime() + 12 * 3600_000),
      blockIfActiveExam: true,
      allowSameDeviceForActiveExam: true,
      now,
    });
    expect(sameDev.status).toBe('CREATED');
    if (sameDev.status === 'CREATED') {
      expect(sameDev.revokedSessionCount).toBe(1);
    }
  });
});

describe('SecurityStoreService — AuthChallenge Single-Use CAS & Race Safety', () => {
  it('allows only ONE winner when two concurrent consumeAuthChallenge calls race', async () => {
    const { db } = createStatefulMockDb();
    const store = new SecurityStoreService(db as unknown as DbService);
    const now = new Date('2026-12-18T10:00:00Z');

    const ch = await store.createAuthChallenge({
      userId: 'stu-4',
      purpose: 'DEVICE_VERIFY',
      nextAction: 'REQUIRE_GOOGLE_VERIFY',
      cookieTokenHash: 'cookie-hash-1',
      nonceHash: 'nonce-hash-1',
      stateHash: 'state-hash-1',
      ttlMs: 10 * 60_000,
      now,
    });

    const [r1, r2] = await Promise.all([
      store.consumeAuthChallenge({
        challengeId: ch.id,
        userId: 'stu-4',
        expectedPurpose: 'DEVICE_VERIFY',
        expectedCookieTokenHash: 'cookie-hash-1',
        now,
      }),
      store.consumeAuthChallenge({
        challengeId: ch.id,
        userId: 'stu-4',
        expectedPurpose: 'DEVICE_VERIFY',
        expectedCookieTokenHash: 'cookie-hash-1',
        now,
      }),
    ]);

    const winners = [r1, r2].filter((r) => r.ok);
    const losers = [r1, r2].filter((r) => !r.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    if (!losers[0]!.ok) {
      expect(losers[0]!.reason).toBe('ALREADY_CONSUMED');
    }
  });

  it('locks challenge upon hitting maxAttempts and rejects expired challenges', async () => {
    const { db } = createStatefulMockDb();
    const store = new SecurityStoreService(db as unknown as DbService);
    const now = new Date('2026-12-18T10:00:00Z');

    const ch = await store.createAuthChallenge({
      userId: 'stu-5',
      purpose: 'ADMIN_MFA',
      cookieTokenHash: 'cookie-mfa-1',
      maxAttempts: 2,
      ttlMs: 5 * 60_000,
      now,
    });

    const f1 = await store.recordAuthChallengeFailure(ch.id, 'stu-5', { now });
    expect(f1).toMatchObject({ found: true, locked: false, attemptCount: 1 });

    const f2 = await store.recordAuthChallengeFailure(ch.id, 'stu-5', { now });
    expect(f2).toMatchObject({ found: true, locked: true, attemptCount: 2 });

    const blocked = await store.consumeAuthChallenge({
      challengeId: ch.id,
      userId: 'stu-5',
      now,
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.reason).toBe('LOCKED');

    // Expiry check
    const chExp = await store.createAuthChallenge({
      userId: 'stu-5',
      purpose: 'DEVICE_VERIFY',
      cookieTokenHash: 'cookie-exp-1',
      ttlMs: 60_000,
      now,
    });
    const afterExp = await store.consumeAuthChallenge({
      challengeId: chExp.id,
      userId: 'stu-5',
      now: new Date(now.getTime() + 61_000),
    });
    expect(afterExp.ok).toBe(false);
    if (!afterExp.ok) expect(afterExp.reason).toBe('EXPIRED');
  });
});

describe('SecurityStoreService — Atomic Exam Control Transfer', () => {
  it('atomically transfers control under user->attempt->row lock, increments controlVersion once under race, revokes old session, and never deletes attempt', async () => {
    const { db, tables, lockLog } = createStatefulMockDb();
    const store = new SecurityStoreService(db as unknown as DbService);
    const now = new Date('2026-12-18T11:00:00Z');

    const oldSess = await store.createSessionAtomic({
      userId: 'stu-6',
      tokenHash: 'old-exam-sess',
      csrfToken: 'csrf-old',
      deviceId: 'dev-old',
      expiresAt: new Date(now.getTime() + 12 * 3600_000),
      now,
    });
    const oldSessionId = oldSess.status === 'CREATED' ? oldSess.session.id : '';

    tables.examAttempt.push({
      id: 'att-xfer-1',
      userId: 'stu-6',
      versionId: 'ver-1',
      mode: 'SIMULATION',
      status: 'IN_PROGRESS',
      startedAt: now,
      deadline: new Date(now.getTime() + 90 * 60_000),
      hardDeadline: null,
      boundDeviceId: 'dev-old',
      boundSessionId: oldSessionId,
      controlVersion: 1,
      transferCount: 0,
      lastControlTransferredAt: null,
      lastHeartbeatAt: null,
      traceCode: null,
    });

    const ch = await store.createAuthChallenge({
      userId: 'stu-6',
      purpose: 'EXAM_TRANSFER',
      cookieTokenHash: 'xfer-cookie',
      targetAttemptId: 'att-xfer-1',
      now,
    });

    // Create transfer request (idempotent on duplicate call)
    const req1 = await store.createExamTransferRequest({
      attemptId: 'att-xfer-1',
      userId: 'stu-6',
      targetDeviceId: 'dev-new',
      targetChallengeId: ch.id,
      targetClassId: 'cls-12a',
      reason: 'Máy cũ hết pin',
      now,
    });
    expect(req1.ok).toBe(true);
    const req2 = await store.createExamTransferRequest({
      attemptId: 'att-xfer-1',
      userId: 'stu-6',
      targetDeviceId: 'dev-new',
      now,
    });
    expect(req2.ok && !req2.created && req1.ok && req2.request.id === req1.request.id).toBe(true);

    const requestId = req1.ok ? req1.request.id : '';

    // Teacher approves
    const approved = await store.reviewExamTransferRequest({
      requestId,
      reviewerId: 'teacher-1',
      decision: 'APPROVE',
      reviewNote: 'Đã xác nhận trong lớp',
      now,
    });
    expect(approved.ok).toBe(true);

    // Clear lock log to verify exact lock ordering of consumeExamTransferAtomic
    lockLog.length = 0;

    // Two concurrent consume attempts -> strictly ONE wins
    const [c1, c2] = await Promise.all([
      store.consumeExamTransferAtomic({
        requestId,
        userId: 'stu-6',
        attemptId: 'att-xfer-1',
        targetDeviceId: 'dev-new',
        expectedCookieTokenHash: 'xfer-cookie',
        createSession: {
          tokenHash: 'new-exam-sess-1',
          csrfToken: 'csrf-new-1',
          expiresAt: new Date(now.getTime() + 12 * 3600_000),
          ipPrefix: '10.0.1.0/24',
        },
        now,
      }),
      store.consumeExamTransferAtomic({
        requestId,
        userId: 'stu-6',
        attemptId: 'att-xfer-1',
        targetDeviceId: 'dev-new',
        expectedCookieTokenHash: 'xfer-cookie',
        createSession: {
          tokenHash: 'new-exam-sess-2',
          csrfToken: 'csrf-new-2',
          expiresAt: new Date(now.getTime() + 12 * 3600_000),
          ipPrefix: '10.0.1.0/24',
        },
        now,
      }),
    ]);

    expect(lockLog.slice(0, 3)).toEqual([
      'user:stu-6',
      'attempt:att-xfer-1',
      'row:ExamAttempt:att-xfer-1',
    ]);

    const winner = c1.ok ? c1 : c2.ok ? c2 : null;
    const loser = c1.ok ? c2 : c1;
    expect(winner).not.toBeNull();
    expect(loser.ok).toBe(false);
    if (winner) {
      expect(winner.controlVersion).toBe(2);
      expect(winner.transferCount).toBe(1);
      expect(winner.boundDeviceId).toBe('dev-new');
      expect(winner.previousSessionId).toBe(oldSessionId);
      expect(winner.revokedSessionCount).toBe(1);

      // Old session revoked with EXAM_CONTROL_TRANSFERRED
      const oldRow = tables.session.find((s) => s.id === oldSessionId);
      expect(oldRow?.revokedReason).toBe('EXAM_CONTROL_TRANSFERRED');

      // Heartbeat from old session rejected; heartbeat from new session accepted
      const oldHb = await store.recordAttemptHeartbeat({
        attemptId: 'att-xfer-1',
        userId: 'stu-6',
        sessionId: oldSessionId,
        controlVersion: 1,
        now,
      });
      expect(oldHb).toEqual({ ok: false, reason: 'CONTROL_MISMATCH', controlVersion: 2 });

      const newHb = await store.recordAttemptHeartbeat({
        attemptId: 'att-xfer-1',
        userId: 'stu-6',
        sessionId: winner.boundSessionId,
        controlVersion: 2,
        now,
      });
      expect(newHb.ok).toBe(true);
    }

    // Attempt still intact (never deleted)
    expect(tables.examAttempt).toHaveLength(1);
    expect(tables.examAttempt[0]?.controlVersion).toBe(2);
  });

  it('validates existing newSessionId BEFORE mutating transfer request or challenge', async () => {
    const { db, tables } = createStatefulMockDb();
    const store = new SecurityStoreService(db as unknown as DbService);
    const now = new Date('2026-12-18T11:30:00Z');

    tables.examAttempt.push({
      id: 'att-val-1',
      userId: 'stu-7',
      versionId: 'ver-1',
      mode: 'SIMULATION',
      status: 'IN_PROGRESS',
      startedAt: now,
      deadline: new Date(now.getTime() + 60 * 60_000),
      hardDeadline: null,
      boundDeviceId: 'dev-1',
      boundSessionId: 'sess-old',
      controlVersion: 1,
      transferCount: 0,
      traceCode: null,
    });
    const req = await store.createExamTransferRequest({
      attemptId: 'att-val-1',
      userId: 'stu-7',
      now,
    });
    expect(req.ok).toBe(true);
    const reqId = req.ok ? req.request.id : '';
    await store.reviewExamTransferRequest({
      requestId: reqId,
      reviewerId: 'admin-1',
      decision: 'APPROVE',
      now,
    });

    const failed = await store.consumeExamTransferAtomic({
      requestId: reqId,
      userId: 'stu-7',
      attemptId: 'att-val-1',
      targetDeviceId: 'dev-2',
      newSessionId: 'nonexistent-session',
      now,
    });
    expect(failed).toEqual({ ok: false, reason: 'SESSION_REQUIRED' });
    // Transfer request remains APPROVED untouched
    expect(tables.examTransferRequest.find((r) => r.id === reqId)?.status).toBe('APPROVED');
  });
});

describe('SecurityStoreService — Admin MFA Replay Protection & Passkey Counter', () => {
  it('preserves active secret during pending rotation, blocks TOTP step replay, and enforces single-use recovery codes', async () => {
    const { db } = createStatefulMockDb();
    const store = new SecurityStoreService(db as unknown as DbService);
    const now = new Date('2026-12-18T12:00:00Z');

    await store.upsertPendingMfaCredential('adm-1', 'enc:v1:secretA');
    const activated = await store.activateMfaCredential('adm-1', {
      verifiedStep: 5000,
      recoveryCodeHashes: ['rec-hash-1', 'rec-hash-2'],
      now,
    });
    expect(activated?.status).toBe('ACTIVE');
    expect(activated?.secretEncrypted).toBe('enc:v1:secretA');

    // Starting rotation stores in pendingSecretEncrypted without overwriting active secretEncrypted
    const rotating = await store.upsertPendingMfaCredential('adm-1', 'enc:v1:secretB');
    expect(rotating.secretEncrypted).toBe('enc:v1:secretA');
    expect(rotating.pendingSecretEncrypted).toBe('enc:v1:secretB');

    // Replay same step or older step rejected
    expect(await store.verifyAndRecordTotpStep('adm-1', 5000, { now })).toEqual({
      ok: false,
      reason: 'STEP_REPLAY',
    });
    expect(await store.verifyAndRecordTotpStep('adm-1', 4999, { now })).toEqual({
      ok: false,
      reason: 'STEP_REPLAY',
    });
    expect(await store.verifyAndRecordTotpStep('adm-1', 5001, { now })).toEqual({
      ok: true,
      verifiedStep: 5001,
    });

    // Concurrent single-use recovery code race: exactly ONE succeeds
    const [rc1, rc2] = await Promise.all([
      store.consumeMfaRecoveryCode('adm-1', 'rec-hash-1', { now }),
      store.consumeMfaRecoveryCode('adm-1', 'rec-hash-1', { now }),
    ]);
    expect([rc1.ok, rc2.ok].filter(Boolean)).toHaveLength(1);
    expect(await store.countRemainingRecoveryCodes('adm-1')).toBe(1);
  });

  it('enforces WebAuthn monotonic signCount on passkeys', async () => {
    const { db } = createStatefulMockDb();
    const store = new SecurityStoreService(db as unknown as DbService);

    await store.createPasskeyCredential({
      userId: 'adm-2',
      credentialId: 'cred-abc',
      publicKey: 'cose-key',
      counter: 0,
      label: 'Touch ID',
    });

    // Authenticators with constant 0 signCount are allowed per WebAuthn spec
    expect(await store.verifyAndUpdatePasskeyCounter('cred-abc', 'adm-2', 0)).toEqual({
      ok: true,
      counter: 0,
    });
    expect(await store.verifyAndUpdatePasskeyCounter('cred-abc', 'adm-2', 5)).toEqual({
      ok: true,
      counter: 5,
    });
    // Replay or rollback rejected
    expect(await store.verifyAndUpdatePasskeyCounter('cred-abc', 'adm-2', 5)).toEqual({
      ok: false,
      reason: 'COUNTER_REPLAY',
    });
    expect(await store.verifyAndUpdatePasskeyCounter('cred-abc', 'adm-2', 3)).toEqual({
      ok: false,
      reason: 'COUNTER_REPLAY',
    });
    expect(await store.verifyAndUpdatePasskeyCounter('cred-abc', 'adm-2', 6)).toEqual({
      ok: true,
      counter: 6,
    });
  });
});

describe('SecurityStoreService — Risk Signals (90d TTL), Watermarks & Retention Sweep', () => {
  it('records 90-day risk signals, escalates active alert without downgrading severity, and isolates retention purge from AuditLog/ExamAttempt', async () => {
    const { db, tables } = createStatefulMockDb();
    const store = new SecurityStoreService(db as unknown as DbService);
    const now = new Date('2026-12-18T12:00:00Z');

    const s1 = await store.recordRiskSignal({
      userId: 'stu-8',
      severity: 'MEDIUM',
      signalType: 'IP_SUBNET_JUMP',
      scoreDelta: 25,
      windowKey: '2026-12-18',
      explanation: 'Đổi mạng liên tục',
      upsertAlert: {
        severity: 'MEDIUM',
        confidence: 'MEDIUM',
        explanation: 'Nghi vấn dùng chung tài khoản',
      },
      now,
    });
    expect(s1.deduplicated).toBe(false);
    expect(s1.alert?.severity).toBe('MEDIUM');
    expect(s1.event.expiresAt.getTime() - now.getTime()).toBe(
      DEFAULT_RISK_RETENTION_DAYS * 24 * 60 * 60 * 1000,
    );

    // Second signal in same window escalates MEDIUM -> HIGH and accumulates scoreDelta
    const s2 = await store.recordRiskSignal({
      userId: 'stu-8',
      severity: 'HIGH',
      signalType: 'IP_SUBNET_JUMP',
      scoreDelta: 40,
      windowKey: '2026-12-18',
      upsertAlert: {
        severity: 'HIGH',
        confidence: 'HIGH',
      },
      now,
    });
    expect(s2.alert?.id).toBe(s1.alert?.id);
    expect(s2.alert?.severity).toBe('HIGH');
    expect(s2.alert?.scoreDelta).toBe(65);

    // Lower severity signal does NOT downgrade alert from HIGH -> LOW
    const s3 = await store.recordRiskSignal({
      userId: 'stu-8',
      severity: 'LOW',
      signalType: 'IP_SUBNET_JUMP',
      scoreDelta: 5,
      windowKey: '2026-12-18',
      upsertAlert: { severity: 'LOW' },
      now,
    });
    expect(s3.alert?.severity).toBe('HIGH');
    expect(s3.alert?.scoreDelta).toBe(70);

    // Watermark traceCode generation (500-sample invariant check), normalization, retry & attempt binding
    for (let i = 0; i < 500; i++) {
      const code = generatePseudonymousTraceCode();
      expect(code).toMatch(
        /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}$/,
      );
      expect(code).toHaveLength(9);
    }
    expect(normalizeTraceCode('k7m9p2xq')).toBe('K7M9-P2XQ');

    tables.examAttempt.push({
      id: 'att-wm-1',
      userId: 'stu-8',
      status: 'IN_PROGRESS',
      traceCode: null,
    });
    const ensured1 = await store.ensureAttemptTraceCode({
      attemptId: 'att-wm-1',
      userId: 'stu-8',
      now,
    });
    const ensured2 = await store.ensureAttemptTraceCode({
      attemptId: 'att-wm-1',
      userId: 'stu-8',
      now,
    });
    expect(ensured1.created).toBe(true);
    expect(ensured2).toEqual({ traceCode: ensured1.traceCode, created: false });
    const foundGrant = await store.lookupWatermarkGrant(ensured1.traceCode.replace('-', '').toLowerCase());
    expect(foundGrant?.userId).toBe('stu-8');

    // Retention sweep: purges expired records (>90d) while preserving fresh soft-revoked session and NEVER deleting AuditLog / ExamAttempt / TrustedDevice / DeviceChangeEvent
    const future = new Date(now.getTime() + 95 * 24 * 60 * 60 * 1000);
    tables.session.push(
      {
        id: 'sess-revoked-fresh',
        userId: 'stu-8',
        tokenHash: 'tok-fresh-rev',
        revokedAt: new Date(future.getTime() - 2 * 3600_000), // revoked 2h ago (< 24h grace)
        expiresAt: new Date(future.getTime() + 5 * 3600_000),
      },
      {
        id: 'sess-revoked-old',
        userId: 'stu-8',
        tokenHash: 'tok-old-rev',
        revokedAt: new Date(future.getTime() - 48 * 3600_000), // revoked 48h ago (> 24h grace)
        expiresAt: new Date(future.getTime() + 5 * 3600_000),
      },
    );

    const purged = await store.purgeExpiredSecurityRecords(future);
    expect(purged.deletedRiskEvents).toBe(3);
    expect(purged.deletedSecurityAlerts).toBe(1);
    expect(purged.deletedWatermarkGrants).toBe(1);
    expect(purged.deletedSessions).toBe(1);
    expect(tables.session.map((s) => s.id)).toEqual(['sess-revoked-fresh']);

    // Assert protected tables were NEVER touched by purge
    expect(db.auditLog.deleteMany).not.toHaveBeenCalled();
    expect(db.examAttempt.deleteMany).not.toHaveBeenCalled();
    expect(db.trustedDevice.deleteMany).not.toHaveBeenCalled();
    expect(db.deviceChangeEvent.deleteMany).not.toHaveBeenCalled();
    expect(db.examTransferRequest.deleteMany).not.toHaveBeenCalled();
  });
});

describe('Schema & Additive Migration Structural Invariants', () => {
  const repoRoot = resolve(process.cwd());
  const schemaText = readFileSync(resolve(repoRoot, 'apps/api/prisma/schema.prisma'), 'utf8');
  const migrationText = readFileSync(
    resolve(
      repoRoot,
      'apps/api/prisma/migrations/202612180001_anti_account_sharing_foundation/migration.sql',
    ),
    'utf8',
  );

  it('defines all 10 new security models in schema.prisma and additive migration SQL', () => {
    const expectedModels = [
      'TrustedDevice',
      'AuthChallenge',
      'DeviceChangeEvent',
      'ExamTransferRequest',
      'UserMfaCredential',
      'UserMfaRecoveryCode',
      'UserPasskeyCredential',
      'SecurityRiskEvent',
      'SecurityAlert',
      'ContentWatermarkGrant',
    ];
    for (const model of expectedModels) {
      expect(schemaText).toContain(`model ${model} {`);
      expect(migrationText).toContain(`CREATE TABLE IF NOT EXISTS "${model}"`);
    }
  });

  it('never cascades ExamAttempt deletion on Session removal and protects append-only tables from exam_app DELETE', () => {
    expect(migrationText).not.toMatch(/FOREIGN KEY\s*\("boundSessionId"\)/i);
    expect(migrationText).not.toMatch(/DROP\s+TABLE|DROP\s+COLUMN/i);
    // exam_app grant section must exist and must NOT grant DELETE on TrustedDevice / DeviceChangeEvent / ExamTransferRequest
    const grantBlock = migrationText.slice(migrationText.indexOf("rolname = 'exam_app'"));
    expect(grantBlock).toContain('GRANT SELECT, INSERT, UPDATE');
    expect(grantBlock).not.toContain("'TrustedDevice'");
    expect(grantBlock).not.toContain("'DeviceChangeEvent'");
    expect(grantBlock).not.toContain("'ExamTransferRequest'");
    expect(grantBlock).toContain("'SecurityRiskEvent'");
    expect(grantBlock).toContain("'ContentWatermarkGrant'");
  });
});
