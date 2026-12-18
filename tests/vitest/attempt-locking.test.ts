import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DbService } from '../../apps/api/src/common/db.service';
import { AttemptController } from '../../apps/api/src/exam-attempts/attempt.controller';
import { AttemptService } from '../../apps/api/src/exam-attempts/attempt.service';
import type { AuthRequest } from '../../apps/api/src/auth/auth.service';
import { SecurityPolicyService } from '../../apps/api/src/security/security-policy.service';
import type { SecurityMonitoringService } from '../../apps/api/src/security/security-monitoring.service';
import type { SecurityStoreService } from '../../apps/api/src/security/security-store.service';
import { vsatScoring } from '../../packages/exam-config/src/index';
import type { AnswerKey, Paper } from '../../packages/types/src/index';
import {
  AUDIO_PLAYS_STORAGE_PREFIX,
  DRAFT_STORAGE_PREFIX,
  LEGACY_AUDIO_PLAYS_PREFIX,
  archiveConflictScopedDraft,
  buildAudioPlayStorageKey,
  buildDraftStorageKey,
  clearAllExamDrafts,
  clearScopedDraft,
  clearSyncedDraftIfShared,
  clearUserDrafts,
  hasUnsyncedDraftForUser,
  loadScopedDraft,
  saveScopedDraft,
  type StorageLike,
} from '../../apps/web/src/exam-clients/shared/draft-storage';
import {
  MULTI_TAB_STORAGE_PREFIX,
  MULTI_TAB_WARNING_VI,
  createMultiTabGuard,
  type BroadcastChannelConstructorLike,
  type BroadcastChannelLike,
  type WebLocksLike,
} from '../../apps/web/src/exam-clients/shared/multi-tab-guard';
import {
  getWatermarkCorner,
  getWatermarkCornerStyle,
  sanitizeWatermarkTraceCode,
} from '../../apps/web/src/exam-clients/shared/exam-watermark';
import {
  CONTROL_TRANSFERRED_MESSAGE_VI,
  CONTROL_VERSION_HEADER,
  LOCKED_OTHER_DEVICE_MESSAGE_VI,
  buildControlVersionHeaders,
  classifyAttemptLockError,
  toControlLockState,
} from '../../apps/web/src/exam-clients/shared/attempt-lock';
import { ApiError } from '../../apps/web/src/lib/api';

function createMemoryStorage(options?: { throwOnSet?: boolean }): StorageLike & {
  dump(): Record<string, string>;
} {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string) {
      if (options?.throwOnSet) {
        throw new Error('QuotaExceededError');
      }
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

function createMockBroadcastChannelBus(): BroadcastChannelConstructorLike {
  const channelsByName = new Map<string, Set<MockChannel>>();

  class MockChannel implements BroadcastChannelLike {
    private listeners = new Set<(event: { data: unknown }) => void>();
    private closed = false;

    constructor(private readonly name: string) {
      let group = channelsByName.get(name);
      if (!group) {
        group = new Set();
        channelsByName.set(name, group);
      }
      group.add(this);
    }

    postMessage(message: unknown) {
      if (this.closed) return;
      const group = channelsByName.get(this.name);
      if (!group) return;
      for (const peer of group) {
        if (peer === this || peer.closed) continue;
        for (const listener of peer.listeners) {
          listener({ data: message });
        }
      }
    }

    addEventListener(_type: 'message', listener: (event: { data: unknown }) => void) {
      this.listeners.add(listener);
    }

    removeEventListener(_type: 'message', listener: (event: { data: unknown }) => void) {
      this.listeners.delete(listener);
    }

    close() {
      this.closed = true;
      this.listeners.clear();
      channelsByName.get(this.name)?.delete(this);
    }
  }

  return MockChannel;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('draft-storage (shared exam client helper)', () => {
  it('isolates drafts strictly by userId:attemptId and rejects invalid segments', async () => {
    expect(buildDraftStorageKey('user-1', 'att-1')).toBe('user-1:att-1');
    expect(() => buildDraftStorageKey('', 'att-1')).toThrow();
    expect(() => buildDraftStorageKey('user:1', 'att-1')).toThrow();
    expect(() => buildDraftStorageKey('user-1', 'att:1')).toThrow();

    const local = createMemoryStorage();
    const session = createMemoryStorage();
    const opts = { useIndexedDb: false, localStorage: local, sessionStorage: session };

    const backend = await saveScopedDraft(
      {
        userId: 'stu-A',
        attemptId: 'att-100',
        controlVersion: 1,
        hasUnsyncedChanges: true,
        payload: { answers: { q1: { value: 'A', flagged: false } } },
      },
      opts,
    );
    expect(backend).toBe('localStorage');

    // User A reads own draft
    const loadedA = await loadScopedDraft<{ answers: Record<string, unknown> }>(
      'stu-A',
      'att-100',
      opts,
    );
    expect(loadedA?.userId).toBe('stu-A');
    expect(loadedA?.controlVersion).toBe(1);
    expect(loadedA?.payload.answers).toEqual({ q1: { value: 'A', flagged: false } });

    // User B cannot read User A's draft even for same attemptId
    const loadedB = await loadScopedDraft('stu-B', 'att-100', opts);
    expect(loadedB).toBeUndefined();

    // Tampered storage entry with mismatched inner userId is rejected on read
    local.setItem(
      `${DRAFT_STORAGE_PREFIX}stu-B:att-100`,
      JSON.stringify({
        version: 1,
        userId: 'stu-A',
        attemptId: 'att-100',
        hasUnsyncedChanges: true,
        updatedAt: Date.now(),
        payload: { leaked: true },
      }),
    );
    expect(await loadScopedDraft('stu-B', 'att-100', opts)).toBeUndefined();
  });

  it('falls back to sessionStorage when localStorage quota throws', async () => {
    const local = createMemoryStorage({ throwOnSet: true });
    const session = createMemoryStorage();
    const opts = { useIndexedDb: false, localStorage: local, sessionStorage: session };

    const backend = await saveScopedDraft(
      {
        userId: 'stu-A',
        attemptId: 'att-1',
        hasUnsyncedChanges: true,
        payload: { dirty: ['q1'] },
      },
      opts,
    );
    expect(backend).toBe('sessionStorage');

    const loaded = await loadScopedDraft<{ dirty: string[] }>('stu-A', 'att-1', opts);
    expect(loaded?.payload.dirty).toEqual(['q1']);
  });

  it('keeps drafts ephemeral on shared devices and clears only once safely synced', async () => {
    const local = createMemoryStorage();
    const session = createMemoryStorage();
    const sharedOpts = {
      sharedDevice: true,
      useIndexedDb: false,
      localStorage: local,
      sessionStorage: session,
    };

    // Pre-seed a stale localStorage entry and an in-progress H-SCA listening play counter
    local.setItem(`${DRAFT_STORAGE_PREFIX}stu-A:att-1`, '{"stale":true}');
    session.setItem(`${LEGACY_AUDIO_PLAYS_PREFIX}stu-A:att-1:q3`, '1');

    const backend = await saveScopedDraft(
      {
        userId: 'stu-A',
        attemptId: 'att-1',
        controlVersion: 2,
        hasUnsyncedChanges: true,
        payload: { q1: 'B' },
      },
      sharedOpts,
    );
    expect(backend).toBe('sessionStorage');
    expect(local.getItem(`${DRAFT_STORAGE_PREFIX}stu-A:att-1`)).toBeNull();
    expect(session.getItem(`${DRAFT_STORAGE_PREFIX}stu-A:att-1`)).not.toBeNull();

    // While offline / unsynced -> MUST NOT clear draft!
    const clearedWhileDirty = await clearSyncedDraftIfShared('stu-A', 'att-1', true, sharedOpts);
    expect(clearedWhileDirty).toBe(false);
    expect(await loadScopedDraft('stu-A', 'att-1', sharedOpts)).toBeDefined();

    // Once synced on shared device -> clears draft immediately while keeping active audio play limit
    const clearedWhenSynced = await clearSyncedDraftIfShared('stu-A', 'att-1', false, sharedOpts);
    expect(clearedWhenSynced).toBe(true);
    expect(await loadScopedDraft('stu-A', 'att-1', sharedOpts)).toBeUndefined();
    expect(session.getItem(`${LEGACY_AUDIO_PLAYS_PREFIX}stu-A:att-1:q3`)).toBe('1');
  });

  it('clears user drafts on logout without affecting other users or theme preference', async () => {
    const local = createMemoryStorage();
    const session = createMemoryStorage();
    local.setItem('theme', 'dark');
    session.setItem(buildAudioPlayStorageKey('stu-A', 'att-1', 'q2'), '1');
    session.setItem(buildAudioPlayStorageKey('stu-B', 'att-2', 'q2'), '2');
    session.setItem(`${LEGACY_AUDIO_PLAYS_PREFIX}att-1:q5`, '1');

    const opts = { useIndexedDb: false, localStorage: local, sessionStorage: session };

    await saveScopedDraft(
      { userId: 'stu-A', attemptId: 'att-1', hasUnsyncedChanges: true, payload: { a: 1 } },
      opts,
    );
    await archiveConflictScopedDraft('stu-A', 'att-1', { old: 1 }, { ...opts, timestamp: 1000 });
    await saveScopedDraft(
      { userId: 'stu-B', attemptId: 'att-2', hasUnsyncedChanges: false, payload: { b: 2 } },
      opts,
    );

    expect(await hasUnsyncedDraftForUser('stu-A', opts)).toBe(true);
    expect(await hasUnsyncedDraftForUser('stu-B', opts)).toBe(false);

    const removedA = await clearUserDrafts('stu-A', opts);
    expect(removedA).toBeGreaterThanOrEqual(3); // active + conflict + audio key
    expect(await loadScopedDraft('stu-A', 'att-1', opts)).toBeUndefined();
    expect(await hasUnsyncedDraftForUser('stu-A', opts)).toBe(false);
    expect(session.getItem(buildAudioPlayStorageKey('stu-A', 'att-1', 'q2'))).toBeNull();

    // User B and theme preference remain intact
    expect(await loadScopedDraft('stu-B', 'att-2', opts)).toBeDefined();
    expect(session.getItem(buildAudioPlayStorageKey('stu-B', 'att-2', 'q2'))).toBe('2');
    expect(local.getItem('theme')).toBe('dark');

    // clearScopedDraft also clears legacy attempt-scoped audio play keys
    await clearScopedDraft('stu-A', 'att-1', opts);
    expect(session.getItem(`${LEGACY_AUDIO_PLAYS_PREFIX}att-1:q5`)).toBeNull();

    // clearAllExamDrafts wipes remaining exam keys across all users while preserving theme
    const removedAll = await clearAllExamDrafts(opts);
    expect(removedAll).toBeGreaterThanOrEqual(2);
    expect(await loadScopedDraft('stu-B', 'att-2', opts)).toBeUndefined();
    expect(session.getItem(`${AUDIO_PLAYS_STORAGE_PREFIX}stu-B:att-2:q2`)).toBeNull();
    expect(local.getItem('theme')).toBe('dark');
  });
});

describe('multi-tab-guard (BroadcastChannel + localStorage + Web Locks)', () => {
  it('detects duplicate tabs via BroadcastChannel, fires callback once per transition, and clears on close', () => {
    vi.useFakeTimers();
    const Bus = createMockBroadcastChannelBus();
    const onDup1 = vi.fn();
    const onDup2 = vi.fn();
    let clock = 10_000;

    const tab1 = createMultiTabGuard({
      userId: 'stu-1',
      attemptId: 'att-1',
      tabId: 'tab-1',
      broadcastChannelCtor: Bus,
      storage: null,
      locks: null,
      now: () => clock,
      onDuplicateDetected: onDup1,
    });
    expect(tab1.getState()).toMatchObject({
      hasDuplicateTabs: false,
      activeTabCount: 1,
      isPrimaryTab: true,
      transport: 'broadcast-channel',
      warningMessage: null,
    });

    // Opening a tab for a DIFFERENT attempt does NOT trigger conflict
    clock += 100;
    const otherAttemptTab = createMultiTabGuard({
      userId: 'stu-1',
      attemptId: 'att-2',
      tabId: 'tab-other',
      broadcastChannelCtor: Bus,
      storage: null,
      locks: null,
      now: () => clock,
    });
    expect(tab1.getState().hasDuplicateTabs).toBe(false);
    expect(otherAttemptTab.getState().hasDuplicateTabs).toBe(false);

    // Opening a second tab for the SAME userId:attemptId triggers warning on both tabs
    clock += 500;
    const tab2 = createMultiTabGuard({
      userId: 'stu-1',
      attemptId: 'att-1',
      tabId: 'tab-2',
      broadcastChannelCtor: Bus,
      storage: null,
      locks: null,
      now: () => clock,
      onDuplicateDetected: onDup2,
    });

    expect(tab1.getState()).toMatchObject({
      hasDuplicateTabs: true,
      activeTabCount: 2,
      peerTabIds: ['tab-2'],
      isPrimaryTab: true,
      warningMessage: MULTI_TAB_WARNING_VI,
    });
    expect(tab2.getState()).toMatchObject({
      hasDuplicateTabs: true,
      activeTabCount: 2,
      peerTabIds: ['tab-1'],
      isPrimaryTab: false,
      warningMessage: MULTI_TAB_WARNING_VI,
    });
    expect(onDup1).toHaveBeenCalledTimes(1);
    expect(onDup2).toHaveBeenCalledTimes(1);

    // Tab 2 claims primary focus (non-destructive UI hint)
    clock += 500;
    tab2.claimPrimary();
    expect(tab2.getState().isPrimaryTab).toBe(true);
    expect(tab1.getState().isPrimaryTab).toBe(false);

    // Heartbeat does NOT fire duplicate callback repeatedly
    clock += 10_000;
    vi.advanceTimersByTime(10_000);
    expect(onDup1).toHaveBeenCalledTimes(1);

    // Closing Tab 2 resolves duplicate warning on Tab 1
    tab2.stop();
    expect(tab1.getState()).toMatchObject({
      hasDuplicateTabs: false,
      activeTabCount: 1,
      peerTabIds: [],
      isPrimaryTab: true,
      warningMessage: null,
    });

    tab1.stop();
    otherAttemptTab.stop();
  });

  it('falls back to localStorage presence and prunes stale crashed tabs cleanly', () => {
    vi.useFakeTimers();
    const storage = createMemoryStorage();
    let clock = 50_000;

    const tab1 = createMultiTabGuard({
      userId: 'stu-1',
      attemptId: 'att-9',
      tabId: 'tab-a',
      broadcastChannelCtor: null,
      storage,
      locks: null,
      heartbeatIntervalMs: 5_000,
      staleAfterMs: 12_000,
      now: () => clock,
    });
    expect(tab1.getState().transport).toBe('local-storage');
    expect(tab1.getState().hasDuplicateTabs).toBe(false);

    // Simulate a second tab writing presence without BroadcastChannel
    clock += 1_000;
    const tab2 = createMultiTabGuard({
      userId: 'stu-1',
      attemptId: 'att-9',
      tabId: 'tab-b',
      broadcastChannelCtor: null,
      storage,
      locks: null,
      heartbeatIntervalMs: 5_000,
      staleAfterMs: 12_000,
      now: () => clock,
    });
    expect(tab2.getState().hasDuplicateTabs).toBe(true);
    expect(tab2.getState().activeTabCount).toBe(2);

    // Tab 1 detects Tab 2 on next heartbeat sync
    clock += 5_000;
    vi.advanceTimersByTime(5_000);
    expect(tab1.getState().hasDuplicateTabs).toBe(true);

    // Stop both -> localStorage presence key is deleted cleanly (zero residue)
    tab2.stop();
    tab1.stop();
    expect(storage.getItem(`${MULTI_TAB_STORAGE_PREFIX}stu-1:att-9`)).toBeNull();
  });

  it('detects conflict via Web Locks API when another tab already holds the lock', async () => {
    vi.useFakeTimers();
    const busyLocks: WebLocksLike = {
      request: vi.fn(async (_name, _opts, cb) => {
        await cb(null);
      }),
    };

    const guard = createMultiTabGuard({
      userId: 'stu-1',
      attemptId: 'att-lock',
      tabId: 'tab-1',
      broadcastChannelCtor: null,
      storage: null,
      locks: busyLocks,
    });

    await Promise.resolve();
    expect(guard.getState().transport).toBe('web-locks');
    expect(guard.getState().hasDuplicateTabs).toBe(true);
    expect(guard.getState().isPrimaryTab).toBe(false);
    expect(guard.getState().warningMessage).toBe(MULTI_TAB_WARNING_VI);
    guard.stop();
  });
});

describe('exam-watermark (pseudonymous trace code & non-interference layout)', () => {
  it('accepts valid 8-10 char pseudonymous codes and rejects PII (email, phone, names, UUIDs)', () => {
    expect(sanitizeWatermarkTraceCode('a7k9p2q4')).toBe('A7K9P2Q4');
    expect(sanitizeWatermarkTraceCode('  WM-9X4K2M  ')).toBe('WM-9X4K2M');
    expect(sanitizeWatermarkTraceCode('K8M3P9R2T5')).toBe('K8M3P9R2T5');

    // Reject PII & malformed values
    expect(sanitizeWatermarkTraceCode('')).toBeNull();
    expect(sanitizeWatermarkTraceCode(null)).toBeNull();
    expect(sanitizeWatermarkTraceCode('sv1@gmail.com')).toBeNull();
    expect(sanitizeWatermarkTraceCode('0912345678')).toBeNull();
    expect(sanitizeWatermarkTraceCode('+84912345678')).toBeNull();
    expect(sanitizeWatermarkTraceCode('Nguyen Van A')).toBeNull();
    expect(sanitizeWatermarkTraceCode('550e8400-e29b-41d4-a716-446655440000')).toBeNull();
    expect(sanitizeWatermarkTraceCode('ABC')).toBeNull();
  });

  it('keeps watermark unobtrusive with pointer-events none, low opacity, and safe corner insets', () => {
    const corners = [0, 1, 2, 3].map((i) => getWatermarkCorner(i));
    expect(new Set(corners).size).toBe(4);

    const style = getWatermarkCornerStyle(0, { top: 90, right: 210 });
    expect(style.pointerEvents).toBe('none');
    expect(style.userSelect).toBe('none');
    expect(Number(style.opacity)).toBeLessThanOrEqual(0.2);
    expect(style.zIndex).toBeLessThan(30); // stays below fixed headers (30) and dialogs (90)
    expect(style.top).toBe('90px');
    expect(style.right).toBe('210px');
  });
});

describe('attempt-lock (error classification, headers & control lock state)', () => {
  it('builds X-Attempt-Control-Version header only for valid positive integers', () => {
    expect(buildControlVersionHeaders(3)).toEqual({ [CONTROL_VERSION_HEADER]: '3' });
    expect(buildControlVersionHeaders(undefined)).toEqual({});
    expect(buildControlVersionHeaders(null)).toEqual({});
    expect(buildControlVersionHeaders(0)).toEqual({});
    expect(buildControlVersionHeaders(-1)).toEqual({});
  });

  it('classifies ATTEMPT_CONTROL_TRANSFERRED and ATTEMPT_LOCKED_OTHER_DEVICE separately from revision conflicts', () => {
    const transferred = Object.assign(new ApiError(409, ''), {
      code: 'ATTEMPT_CONTROL_TRANSFERRED',
      details: { mode: 'SIMULATION', controlVersion: 2, canSelfResume: false },
    });
    expect(classifyAttemptLockError(transferred)).toBe('CONTROL_TRANSFERRED');
    expect(toControlLockState(transferred, 'att-1')).toEqual({
      kind: 'CONTROL_TRANSFERRED',
      code: 'ATTEMPT_CONTROL_TRANSFERRED',
      message: CONTROL_TRANSFERRED_MESSAGE_VI,
      canSelfResume: false,
      mode: 'SIMULATION',
      controlVersion: 2,
      attemptId: 'att-1',
    });

    const lockedPractice = Object.assign(new ApiError(409, ''), {
      code: 'ATTEMPT_LOCKED_OTHER_DEVICE',
      details: { mode: 'PRACTICE', controlVersion: 1, canSelfResume: true },
    });
    expect(classifyAttemptLockError(lockedPractice)).toBe('LOCKED_OTHER_DEVICE');
    expect(toControlLockState(lockedPractice, 'att-2')).toEqual({
      kind: 'LOCKED_OTHER_DEVICE',
      code: 'ATTEMPT_LOCKED_OTHER_DEVICE',
      message: LOCKED_OTHER_DEVICE_MESSAGE_VI,
      canSelfResume: true,
      mode: 'PRACTICE',
      controlVersion: 1,
      attemptId: 'att-2',
    });

    const plainRevisionConflict = new ApiError(409, 'Revision mismatch');
    expect(classifyAttemptLockError(plainRevisionConflict)).toBe('REVISION_CONFLICT');
    expect(toControlLockState(plainRevisionConflict, 'att-3')).toBeNull();

    const closed = Object.assign(new ApiError(409, 'Closed'), { code: 'ATTEMPT_CLOSED' });
    expect(classifyAttemptLockError(closed)).toBe('ATTEMPT_CLOSED');
    expect(toControlLockState(closed, 'att-4')).toBeNull();
  });
});

// ============================================================================
// Backend AttemptService & AttemptController Locking Tests
// ============================================================================

const requireApi = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { BadRequestException, ConflictException } = requireApi(
  '@nestjs/common',
) as typeof import('@nestjs/common');

const LOCK_NOW = new Date('2026-12-18T09:00:00.000Z');

const LOCK_PAPER: Paper = {
  sections: [{ id: 1, title: 'Phần I', instruction: '', maxPoints: 6 }],
  passages: [],
  questions: [
    {
      id: 'q-1',
      number: 1,
      section: 1,
      kind: 'SINGLE_CHOICE',
      prompt: { text: '1 + 1 = ?' },
      options: [
        { id: 'A', content: { text: '2' } },
        { id: 'B', content: { text: '3' } },
      ],
      maxPoints: 6,
    },
  ],
};

const LOCK_KEY: AnswerKey = {
  'q-1': { value: 'A', explanation: '1 + 1 = 2' },
};

function makeBackendAttempt(overrides: Record<string, unknown> = {}) {
  return {
    id: 'att-lock-1',
    userId: 'stu-1',
    versionId: 'ver-1',
    startKey: '11111111-1111-4111-8111-111111111111',
    mode: 'SIMULATION',
    status: 'IN_PROGRESS',
    startedAt: new Date(LOCK_NOW.getTime() - 10 * 60_000),
    deadline: new Date(LOCK_NOW.getTime() + 80 * 60_000),
    hardDeadline: null,
    submittedAt: null,
    revision: 2,
    currentQuestion: 1,
    answers: {},
    grade: null,
    phase: null,
    contestId: null,
    isPreview: false,
    pendingManual: false,
    boundDeviceId: 'dev-1',
    boundSessionId: 'sess-1',
    controlVersion: 1,
    lastControlTransferredAt: null,
    transferCount: 0,
    lastHeartbeatAt: null,
    traceCode: null,
    user: {
      id: 'stu-1',
      username: '12a1.sv1',
      fullName: 'Nguyễn Văn A',
      roles: ['STUDENT'],
      active: true,
      examAccess: true,
      mustChangePassword: false,
      googleAccountId: 'g-1',
      googleEmail: 'sv1@gmail.com',
      grade: 12,
      className: '12A1',
      dateOfBirth: null,
      phone: null,
      email: null,
      schoolName: null,
    },
    version: {
      id: 'ver-1',
      examId: 'exam-1',
      minutes: 90,
      maxPoints: 6,
      source: 'Sở GD',
      description: 'Đề thi thử',
      structureVersion: '2026-v1',
      uiVersion: '2026-v1',
      paper: LOCK_PAPER,
      answerKey: LOCK_KEY,
      scoringRule: vsatScoring,
      exam: {
        id: 'exam-1',
        typeCode: 'VSAT',
        title: 'Đề Toán 01',
        subjectSlug: 'toan',
        year: 2026,
        kind: 'MOCK',
        difficulty: 'STANDARD',
        published: true,
        lifecycleStatus: 'PUBLISHED',
        reviewPolicy: 'AFTER_SUBMISSION',
        answersPublished: true,
        releaseAt: new Date(LOCK_NOW.getTime() - 3600_000),
        updatedAt: LOCK_NOW,
      },
    },
    ...overrides,
  };
}

function createLockPolicy(opts: { examLock?: boolean; watermark?: boolean } = {}) {
  return new SecurityPolicyService({
    ANTI_SHARE_EXAM_LOCK_ENABLED: String(opts.examLock ?? true),
    ANTI_SHARE_WATERMARK_ENABLED: String(opts.watermark ?? false),
  });
}

function createMockSecurityStore() {
  return {
    recordRiskSignal: vi.fn().mockResolvedValue({ deduplicated: false, event: {}, alert: null }),
    recordAttemptHeartbeat: vi.fn().mockResolvedValue({
      ok: true,
      controlVersion: 1,
      lastHeartbeatAt: LOCK_NOW,
    }),
    ensureAttemptTraceCode: vi.fn().mockResolvedValue({
      traceCode: 'K8M3-P9R2',
      created: true,
    }),
  };
}

function createBackendLockDb(stored: ReturnType<typeof makeBackendAttempt>) {
  let state = { ...stored };
  const lockOrder: string[] = [];

  const tx = {
    $executeRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      if (sql.includes("'user:'")) lockOrder.push(`user:${String(values[0])}`);
      if (sql.includes("'attempt:'")) lockOrder.push(`attempt:${String(values[0])}`);
      return 1;
    }),
    $queryRaw: vi.fn(async () => {
      lockOrder.push(`for_update:${state.id}`);
      return [{ id: state.id }];
    }),
    examAttempt: {
      findUnique: vi.fn(async () => state),
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        ...state,
        ...data,
        id: 'att-created',
      })),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        state = { ...state, ...data };
        return state;
      }),
    },
    answerRevision: {
      create: vi.fn().mockResolvedValue({ id: 'rev-1' }),
    },
    submission: {
      create: vi.fn().mockResolvedValue({ id: 'sub-1' }),
    },
    auditLog: {
      create: vi.fn().mockResolvedValue({ id: 'audit-1' }),
    },
    session: {
      findUnique: vi.fn().mockResolvedValue(null),
    },
  };

  const db = {
    $transaction: vi.fn(async <T>(cb: (client: typeof tx) => Promise<T>) => cb(tx)),
    user: {
      findUnique: vi.fn().mockResolvedValue({
        id: 'stu-1',
        active: true,
        roles: ['STUDENT'],
        examAccess: true,
        grade: 12,
        className: '12A1',
      }),
    },
    contest: {
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(null),
      findUnique: vi.fn().mockResolvedValue(null),
    },
    exam: {
      findUnique: vi.fn().mockResolvedValue({
        id: 'exam-1',
        kind: 'MOCK',
        published: true,
        lifecycleStatus: 'PUBLISHED',
        releaseAt: new Date(LOCK_NOW.getTime() - 3600_000),
        accessCode: null,
        accessMode: 'OPEN_TO_ALLOWED',
        type: { status: 'ACTIVE' },
        accessGrants: [],
        versions: [{ id: 'ver-1', minutes: 90, paper: LOCK_PAPER }],
      }),
    },
    onlineClassMember: {
      count: vi.fn().mockResolvedValue(0),
    },
    examAttempt: {
      findUnique: vi.fn(async () => state),
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    subject: {
      findUniqueOrThrow: vi.fn().mockResolvedValue({ slug: 'toan', name: 'Toán học' }),
    },
    auditLog: {
      create: vi.fn().mockResolvedValue({ id: 'audit-outer' }),
    },
    session: {
      findUnique: vi.fn().mockResolvedValue(null),
    },
  };

  return {
    db,
    tx,
    lockOrder,
    getState: () => state,
  };
}

function getConflictBody(err: unknown): {
  code?: string;
  message?: string;
  details?: Record<string, unknown>;
} {
  expect(err).toBeInstanceOf(ConflictException);
  return (err as InstanceType<typeof ConflictException>).getResponse() as {
    code?: string;
    message?: string;
    details?: Record<string, unknown>;
  };
}

describe('Backend AttemptService exam locking, transfer, heartbeat & watermark', () => {
  it('binds boundSessionId, boundDeviceId, and controlVersion=1 on start() and rejects resume from another session', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(LOCK_NOW);

    const stored = makeBackendAttempt();
    const { db, tx } = createBackendLockDb(stored);
    tx.examAttempt.findUnique.mockResolvedValueOnce(null);
    const store = createMockSecurityStore();
    const policy = createLockPolicy({ examLock: true });
    const service = new AttemptService(
      db as unknown as DbService,
      store as unknown as SecurityStoreService,
      policy,
    );

    const started = await service.start(
      'exam-1',
      'stu-1',
      'SIMULATION',
      '22222222-2222-4222-8222-222222222222',
      undefined,
      undefined,
      { sessionId: 'sess-1', deviceId: 'dev-1', rawIp: '10.0.0.5' },
    );
    expect(started.id).toBe('att-created');
    expect(tx.examAttempt.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        boundSessionId: 'sess-1',
        boundDeviceId: 'dev-1',
        controlVersion: 1,
      }),
    });

    // Existing IN_PROGRESS SIMULATION on sess-1 -> sess-2 calling start() gets 409 ATTEMPT_LOCKED_OTHER_DEVICE
    tx.examAttempt.findUnique.mockResolvedValueOnce(null);
    tx.examAttempt.findMany
      .mockResolvedValueOnce([{ id: stored.id }]) // activeSimulations
      .mockResolvedValueOnce([{ id: stored.id }]); // inProgressList
    tx.examAttempt.findUnique.mockResolvedValue(stored);

    const err = await service
      .start(
        'exam-1',
        'stu-1',
        'SIMULATION',
        '33333333-3333-4333-8333-333333333333',
        undefined,
        undefined,
        { sessionId: 'sess-2', deviceId: 'dev-2' },
      )
      .catch((e: unknown) => e);
    const body = getConflictBody(err);
    expect(body.code).toBe('ATTEMPT_LOCKED_OTHER_DEVICE');
    expect(body.details).toMatchObject({
      attemptId: stored.id,
      controlVersion: 1,
      canSelfResume: false,
      mode: 'SIMULATION',
    });
  });

  it('rejects stale offline save and submit after control transfer with 409 ATTEMPT_CONTROL_TRANSFERRED and logs violation outside tx', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(LOCK_NOW);

    // Attempt was transferred to sess-2 / dev-2 with controlVersion=2
    const transferredAttempt = makeBackendAttempt({
      boundSessionId: 'sess-2',
      boundDeviceId: 'dev-2',
      controlVersion: 2,
      transferCount: 1,
      lastControlTransferredAt: new Date(LOCK_NOW.getTime() - 60_000),
    });
    const { db, tx, lockOrder } = createBackendLockDb(transferredAttempt);
    const store = createMockSecurityStore();
    const policy = createLockPolicy({ examLock: true });
    const service = new AttemptService(
      db as unknown as DbService,
      store as unknown as SecurityStoreService,
      policy,
    );

    // Old device (sess-1, clientControlVersion=1) replays an offline save
    const saveErr = await service
      .save(
        transferredAttempt.id,
        'stu-1',
        {
          baseRevision: 2,
          changes: { 'q-1': { value: 'A', flagged: false } },
          currentQuestion: 1,
        },
        {
          sessionId: 'sess-1',
          deviceId: 'dev-1',
          clientControlVersion: 1,
          rawIp: '203.113.152.10',
        },
      )
      .catch((e: unknown) => e);

    const saveBody = getConflictBody(saveErr);
    expect(saveBody.code).toBe('ATTEMPT_CONTROL_TRANSFERRED');
    expect(saveBody.details).toMatchObject({
      attemptId: transferredAttempt.id,
      controlVersion: 2,
      canSelfResume: false,
    });
    // Lock order strictly follows Level 2 attempt advisory lock -> Level 3 FOR UPDATE
    expect(lockOrder.slice(0, 2)).toEqual([
      `attempt:${transferredAttempt.id}`,
      `for_update:${transferredAttempt.id}`,
    ]);
    // Must NEVER write answers or AnswerRevision when rejected
    expect(tx.examAttempt.update).not.toHaveBeenCalled();
    expect(tx.answerRevision.create).not.toHaveBeenCalled();
    // Violation logged OUTSIDE transaction (db.auditLog + securityStore.recordRiskSignal)
    expect(db.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          event: 'EXAM_LOCK_VIOLATION',
          resourceId: transferredAttempt.id,
        }),
      }),
    );
    expect(store.recordRiskSignal).toHaveBeenCalledWith(
      expect.objectContaining({
        signalType: 'EXAM_LOCK_VIOLATION',
        severity: 'HIGH',
        attemptId: transferredAttempt.id,
        ipPrefix: '203.113.152.0/24',
      }),
    );

    // Old device MUST ALSO be blocked from submitting the active attempt!
    const submitErr = await service
      .submit(transferredAttempt.id, 'stu-1', '44444444-4444-4444-8444-444444444444', {
        sessionId: 'sess-1',
        deviceId: 'dev-1',
        clientControlVersion: 1,
      })
      .catch((e: unknown) => e);
    expect(getConflictBody(submitErr).code).toBe('ATTEMPT_CONTROL_TRANSFERRED');
    expect(tx.submission.create).not.toHaveBeenCalled();

    // Even the NEW session with a stale clientControlVersion (1 != 2) is rejected!
    const staleVersionErr = await service
      .save(
        transferredAttempt.id,
        'stu-1',
        {
          baseRevision: 2,
          changes: { 'q-1': { value: 'A', flagged: false } },
        },
        { sessionId: 'sess-2', deviceId: 'dev-2', clientControlVersion: 1 },
      )
      .catch((e: unknown) => e);
    expect(getConflictBody(staleVersionErr).code).toBe('ATTEMPT_CONTROL_TRANSFERRED');

    // Same session + matching controlVersion + stale baseRevision -> ATTEMPT_REVISION_CONFLICT
    const revErr = await service
      .save(
        transferredAttempt.id,
        'stu-1',
        {
          baseRevision: 1,
          changes: { 'q-1': { value: 'A', flagged: false } },
        },
        { sessionId: 'sess-2', deviceId: 'dev-2', clientControlVersion: 2 },
      )
      .catch((e: unknown) => e);
    expect(getConflictBody(revErr).code).toBe('ATTEMPT_REVISION_CONFLICT');
  });

  it('protects legacy pre-migration unbound attempts from hijack by newly created sessions', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(LOCK_NOW);

    const legacyAttempt = makeBackendAttempt({
      boundSessionId: null,
      boundDeviceId: null,
      startedAt: new Date(LOCK_NOW.getTime() - 15 * 60_000),
    });
    const { db, tx } = createBackendLockDb(legacyAttempt);
    const store = createMockSecurityStore();
    const policy = createLockPolicy({ examLock: true });
    const service = new AttemptService(
      db as unknown as DbService,
      store as unknown as SecurityStoreService,
      policy,
    );

    // Brand-new session created AFTER attempt started -> REJECTED (cannot steal legacy attempt!)
    const hijackErr = await service
      .get(legacyAttempt.id, 'stu-1', {
        sessionId: 'sess-new',
        deviceId: 'dev-stranger',
        sessionCreatedAt: new Date(LOCK_NOW.getTime() - 60_000),
      })
      .catch((e: unknown) => e);
    expect(getConflictBody(hijackErr).code).toBe('ATTEMPT_LOCKED_OTHER_DEVICE');
    expect(tx.examAttempt.update).not.toHaveBeenCalled();

    // Original session created BEFORE attempt started -> allowed and auto-bound!
    const ok = await service.get(legacyAttempt.id, 'stu-1', {
      sessionId: 'sess-orig',
      deviceId: 'dev-orig',
      sessionCreatedAt: new Date(LOCK_NOW.getTime() - 30 * 60_000),
    });
    expect(ok.id).toBe(legacyAttempt.id);
    expect(tx.examAttempt.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          boundSessionId: 'sess-orig',
          boundDeviceId: 'dev-orig',
        }),
      }),
    );
  });

  it('allows self-resume for standalone PRACTICE (preserving deadline) and blocks self-resume for SIMULATION', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(LOCK_NOW);

    const origDeadline = new Date(LOCK_NOW.getTime() + 50 * 60_000);
    const simAttempt = makeBackendAttempt({
      mode: 'SIMULATION',
      deadline: origDeadline,
      boundSessionId: 'sess-1',
      boundDeviceId: 'dev-1',
    });
    const { db: dbSim, tx: txSim } = createBackendLockDb(simAttempt);
    const svcSim = new AttemptService(
      dbSim as unknown as DbService,
      createMockSecurityStore() as unknown as SecurityStoreService,
      createLockPolicy({ examLock: true }),
    );

    const simErr = await svcSim
      .resume(
        simAttempt.id,
        'stu-1',
        { sessionId: 'sess-2', deviceId: 'dev-2' },
        { confirmTransfer: true },
      )
      .catch((e: unknown) => e);
    const simBody = getConflictBody(simErr);
    expect(simBody.code).toBe('ATTEMPT_LOCKED_OTHER_DEVICE');
    expect(simBody.details?.canSelfResume).toBe(false);
    expect(txSim.examAttempt.update).not.toHaveBeenCalled();

    // Standalone PRACTICE attempt -> requires confirmTransfer: true, then transfers cleanly
    const practiceAttempt = makeBackendAttempt({
      mode: 'PRACTICE',
      contestId: null,
      deadline: origDeadline,
      hardDeadline: null,
      boundSessionId: 'sess-1',
      boundDeviceId: 'dev-1',
      controlVersion: 1,
      transferCount: 0,
    });
    const { db: dbPrac, tx: txPrac, lockOrder, getState } = createBackendLockDb(practiceAttempt);
    const svcPrac = new AttemptService(
      dbPrac as unknown as DbService,
      createMockSecurityStore() as unknown as SecurityStoreService,
      createLockPolicy({ examLock: true }),
    );

    // Without confirmTransfer -> 409 with canSelfResume: true
    const unconfirmedErr = await svcPrac
      .resume(practiceAttempt.id, 'stu-1', { sessionId: 'sess-2', deviceId: 'dev-2' }, {})
      .catch((e: unknown) => e);
    expect(getConflictBody(unconfirmedErr).details?.canSelfResume).toBe(true);

    // With confirmTransfer: true -> increments controlVersion, preserves deadline, logs SERVER_VERIFIED
    lockOrder.length = 0;
    const resumed = await svcPrac.resume(
      practiceAttempt.id,
      'stu-1',
      { sessionId: 'sess-2', deviceId: 'dev-2' },
      { confirmTransfer: true, reason: 'Chuyển sang laptop khác' },
    );
    expect(lockOrder).toEqual([
      'user:stu-1',
      `attempt:${practiceAttempt.id}`,
      `for_update:${practiceAttempt.id}`,
    ]);
    expect(resumed).toMatchObject({
      id: practiceAttempt.id,
      controlVersion: 2,
      transferred: true,
      deadline: origDeadline.toISOString(),
      syncedOnlyNotice: true,
    });
    expect(getState().deadline.toISOString()).toBe(origDeadline.toISOString());
    expect(getState().hardDeadline).toBeNull();
    expect(txPrac.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          event: 'ATTEMPT_CONTROL_TRANSFERRED',
          metadata: expect.objectContaining({
            source: 'SERVER_VERIFIED',
            prevControlVersion: 1,
            controlVersion: 2,
          }),
        }),
      }),
    );

    // Subsequent get() from sess-2 includes transferNotice
    const loaded = await svcPrac.get(practiceAttempt.id, 'stu-1', {
      sessionId: 'sess-2',
      deviceId: 'dev-2',
      isSharedDevice: true,
      clientControlVersion: 2,
    });
    expect(loaded.controlVersion).toBe(2);
    expect(loaded.sharedDevice).toBe(true);
    expect(loaded.transferNotice).toMatchObject({
      transferred: true,
      controlVersion: 2,
      syncedOnlyNotice: true,
    });
  });

  it('throttles heartbeat DB writes (>= 60s), records CLIENT_REPORTED events, issues watermark, and exempts staff previews', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(LOCK_NOW);

    const attempt = makeBackendAttempt({ boundSessionId: 'sess-1', boundDeviceId: 'dev-1' });
    const { db } = createBackendLockDb(attempt);
    const store = createMockSecurityStore();
    const policy = createLockPolicy({ examLock: true, watermark: true });
    const service = new AttemptService(
      db as unknown as DbService,
      store as unknown as SecurityStoreService,
      policy,
    );

    // Watermark attached when enabled & !isPreview
    const withWm = await service.get(attempt.id, 'stu-1', {
      sessionId: 'sess-1',
      deviceId: 'dev-1',
    });
    expect(withWm.watermark).toEqual({ enabled: true, traceCode: 'K8M3-P9R2' });
    expect(store.ensureAttemptTraceCode).toHaveBeenCalledTimes(1);

    // Heartbeat 1 -> writes DB via securityStore.recordAttemptHeartbeat
    const hb1 = await service.heartbeat(attempt.id, 'stu-1', {
      sessionId: 'sess-1',
      deviceId: 'dev-1',
      clientControlVersion: 1,
    });
    expect(hb1.leaseActive).toBe(true);
    expect(store.recordAttemptHeartbeat).toHaveBeenCalledTimes(1);

    // Heartbeat 2 after 30s -> throttled (no extra DB write!)
    vi.setSystemTime(new Date(LOCK_NOW.getTime() + 30_000));
    await service.heartbeat(attempt.id, 'stu-1', {
      sessionId: 'sess-1',
      deviceId: 'dev-1',
      clientControlVersion: 1,
    });
    expect(store.recordAttemptHeartbeat).toHaveBeenCalledTimes(1);

    // Heartbeat 3 after 65s -> flushes DB again
    vi.setSystemTime(new Date(LOCK_NOW.getTime() + 65_000));
    await service.heartbeat(attempt.id, 'stu-1', {
      sessionId: 'sess-1',
      deviceId: 'dev-1',
      clientControlVersion: 1,
    });
    expect(store.recordAttemptHeartbeat).toHaveBeenCalledTimes(2);

    // Client-reported room event tags source = CLIENT_REPORTED and throttles rapid duplicates
    const ev1 = await service.event(
      attempt.id,
      'stu-1',
      'MULTI_TAB_DETECTED',
      { sessionId: 'sess-1', deviceId: 'dev-1', clientControlVersion: 1 },
      { activeTabCount: 2 },
    );
    expect(ev1).toEqual({ recorded: true });
    expect(db.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          event: 'CLIENT_MULTI_TAB_DETECTED',
          metadata: expect.objectContaining({
            source: 'CLIENT_REPORTED',
            details: { activeTabCount: 2 },
          }),
        }),
      }),
    );

    const ev2 = await service.event(
      attempt.id,
      'stu-1',
      'MULTI_TAB_DETECTED',
      { sessionId: 'sess-1', deviceId: 'dev-1', clientControlVersion: 1 },
      { activeTabCount: 2 },
    );
    expect(ev2).toEqual({ recorded: true, throttled: true });

    // Staff preview attempt (isPreview: true) is exempt from device lock AND watermark
    const previewAttempt = makeBackendAttempt({
      isPreview: true,
      boundSessionId: 'staff-sess-1',
      boundDeviceId: 'staff-dev-1',
    });
    const { db: dbPrev } = createBackendLockDb(previewAttempt);
    const storePrev = createMockSecurityStore();
    const svcPrev = new AttemptService(
      dbPrev as unknown as DbService,
      storePrev as unknown as SecurityStoreService,
      policy,
    );
    const loadedPreview = await svcPrev.get(previewAttempt.id, 'stu-1', {
      sessionId: 'staff-sess-2',
      deviceId: 'staff-dev-2',
    });
    expect(loadedPreview.id).toBe(previewAttempt.id);
    expect(loadedPreview.watermark).toBeUndefined();
    expect(storePrev.ensureAttemptTraceCode).not.toHaveBeenCalled();
  });

  it('validates X-Attempt-Control-Version header vs body consistency in AttemptController', () => {
    const mockService = {
      save: vi.fn().mockResolvedValue({ revision: 3 }),
      heartbeat: vi.fn().mockResolvedValue({ leaseActive: true }),
    };
    const controller = new AttemptController(mockService as unknown as AttemptService);

    const makeReq = (headerVal?: string) =>
      ({
        user: { id: 'stu-1' },
        sessionId: 'sess-1',
        deviceId: 'dev-1',
        isSharedDevice: true,
        ip: '127.0.0.1',
        header: (name: string) =>
          name.toLowerCase() === 'x-attempt-control-version' ? headerVal : undefined,
      }) as unknown as AuthRequest;

    // Matching header + body passes cleanly
    controller.heartbeat('att-1', { controlVersion: 2, tabVisible: true }, makeReq('2'));
    expect(mockService.heartbeat).toHaveBeenCalledWith(
      'att-1',
      'stu-1',
      expect.objectContaining({
        sessionId: 'sess-1',
        deviceId: 'dev-1',
        isSharedDevice: true,
        clientControlVersion: 2,
      }),
      { tabVisible: true },
    );

    // Mismatched header vs body throws 400
    expect(() => controller.heartbeat('att-1', { controlVersion: 2 }, makeReq('1'))).toThrow(
      BadRequestException,
    );

    // Non-numeric / zero header throws 400
    expect(() => controller.heartbeat('att-1', {}, makeReq('0'))).toThrow(BadRequestException);
    expect(() => controller.heartbeat('att-1', {}, makeReq('abc'))).toThrow(BadRequestException);
  });

  it('delegates EXAM_LOCK_VIOLATION risk evaluation to SecurityMonitoringService when injected', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(LOCK_NOW);

    const transferred = makeBackendAttempt({
      boundSessionId: 'sess-2',
      boundDeviceId: 'dev-2',
      controlVersion: 2,
      transferCount: 1,
    });
    const { db } = createBackendLockDb(transferred);
    const store = createMockSecurityStore();
    const monitoring = {
      recordAndEvaluateSignal: vi.fn().mockResolvedValue({ monitoringEnabled: true }),
    };
    const service = new AttemptService(
      db as unknown as DbService,
      store as unknown as SecurityStoreService,
      createLockPolicy({ examLock: true }),
      monitoring as unknown as SecurityMonitoringService,
    );

    const err = await service
      .save(
        transferred.id,
        'stu-1',
        { baseRevision: 2, changes: { 'q-1': { value: 'A', flagged: false } } },
        {
          sessionId: 'sess-1',
          deviceId: 'dev-1',
          clientControlVersion: 1,
          rawIp: '203.113.152.10',
        },
      )
      .catch((e: unknown) => e);

    expect(getConflictBody(err).code).toBe('ATTEMPT_CONTROL_TRANSFERRED');
    expect(monitoring.recordAndEvaluateSignal).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'stu-1',
        signalType: 'EXAM_LOCK_VIOLATION',
        ip: '203.113.152.10',
        ipPrefix: '203.113.152.0/24',
        deviceId: 'dev-1',
        sessionId: 'sess-1',
        attemptId: transferred.id,
        metadata: expect.objectContaining({
          source: 'SERVER_VERIFIED',
          action: 'save',
          code: 'ATTEMPT_CONTROL_TRANSFERRED',
        }),
      }),
    );
    expect(store.recordRiskSignal).not.toHaveBeenCalled();
  });
});
