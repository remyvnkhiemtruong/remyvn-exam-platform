'use client';

import { openDB, type IDBPDatabase } from 'idb';

export const DRAFT_IDB_NAME = 'exam-drafts-v1';
export const DRAFT_IDB_STORE = 'attempts';
export const LEGACY_SECTIONED_IDB_NAME = 'sectioned-drafts';
export const LEGACY_SECTIONED_IDB_STORE = 'drafts';

export const DRAFT_STORAGE_PREFIX = 'exam_draft:v1:';
export const DRAFT_CONFLICT_PREFIX = 'exam_draft_conflict:v1:';
export const AUDIO_PLAYS_STORAGE_PREFIX = 'exam_audio_plays:v1:';
export const LEGACY_AUDIO_PLAYS_PREFIX = 'hsca-audio-plays:';

export type DraftStorageBackend = 'indexeddb' | 'localStorage' | 'sessionStorage' | 'none';

export interface StorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface ScopedDraftEnvelope<TPayload = unknown> {
  version: 1;
  userId: string;
  attemptId: string;
  controlVersion?: number;
  hasUnsyncedChanges: boolean;
  updatedAt: number;
  payload: TPayload;
}

export interface DraftStorageOptions {
  /**
   * When true (public/lab computer mode), active drafts are kept only in sessionStorage
   * and cleared as soon as all answers are synced to the server.
   */
  sharedDevice?: boolean;
  /** Override IndexedDB usage (mainly for deterministic unit testing). */
  useIndexedDb?: boolean;
  /** Custom Storage handles (mainly for deterministic unit testing). */
  localStorage?: StorageLike | null;
  sessionStorage?: StorageLike | null;
  /** Whether clearScopedDraft should also wipe attempt-scoped audio play counters (default true). */
  clearAudioPlays?: boolean;
}

let primaryDbPromise: Promise<IDBPDatabase> | null = null;
let legacySectionedDbPromise: Promise<IDBPDatabase> | null = null;

function sanitizeSegment(raw: string, label: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes(':')) {
    throw new Error(`Invalid ${label} for draft storage key.`);
  }
  return trimmed;
}

/**
 * Canonical per-user, per-attempt draft key (`${userId}:${attemptId}`).
 * Prevents cross-account draft leakage on shared browsers.
 */
export function buildDraftStorageKey(userId: string, attemptId: string): string {
  return `${sanitizeSegment(userId, 'userId')}:${sanitizeSegment(attemptId, 'attemptId')}`;
}

export function buildConflictStorageKey(
  userId: string,
  attemptId: string,
  timestamp = Date.now(),
): string {
  return `${buildDraftStorageKey(userId, attemptId)}:conflict:${timestamp}`;
}

export function buildAudioPlayStorageKey(
  userId: string,
  attemptId: string,
  mediaKey: string,
): string {
  return `${AUDIO_PLAYS_STORAGE_PREFIX}${buildDraftStorageKey(userId, attemptId)}:${mediaKey}`;
}

function getSafeLocalStorage(options?: DraftStorageOptions): StorageLike | null {
  if (options && 'localStorage' in options) return options.localStorage ?? null;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function getSafeSessionStorage(options?: DraftStorageOptions): StorageLike | null {
  if (options && 'sessionStorage' in options) return options.sessionStorage ?? null;
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function canUseIndexedDb(options?: DraftStorageOptions): boolean {
  if (options?.useIndexedDb === false) return false;
  if (options?.sharedDevice) return false;
  return typeof indexedDB !== 'undefined';
}

function getPrimaryDb(): Promise<IDBPDatabase> {
  if (!primaryDbPromise) {
    primaryDbPromise = openDB(DRAFT_IDB_NAME, 1, {
      upgrade(database) {
        if (!database.objectStoreNames.contains(DRAFT_IDB_STORE)) {
          database.createObjectStore(DRAFT_IDB_STORE);
        }
      },
      terminated() {
        primaryDbPromise = null;
      },
    })
      .then((database) => {
        database.addEventListener('versionchange', () => {
          database.close();
          primaryDbPromise = null;
        });
        database.addEventListener('close', () => {
          primaryDbPromise = null;
        });
        return database;
      })
      .catch((err) => {
        primaryDbPromise = null;
        throw err;
      });
  }
  return primaryDbPromise;
}

async function openLegacySectionedDbIfExists(): Promise<IDBPDatabase | null> {
  if (typeof indexedDB === 'undefined') return null;
  if (!legacySectionedDbPromise) {
    legacySectionedDbPromise = openDB(LEGACY_SECTIONED_IDB_NAME, 1, {
      upgrade(database) {
        if (!database.objectStoreNames.contains(LEGACY_SECTIONED_IDB_STORE)) {
          database.createObjectStore(LEGACY_SECTIONED_IDB_STORE);
        }
      },
      terminated() {
        legacySectionedDbPromise = null;
      },
    })
      .then((database) => {
        database.addEventListener('versionchange', () => {
          database.close();
          legacySectionedDbPromise = null;
        });
        database.addEventListener('close', () => {
          legacySectionedDbPromise = null;
        });
        return database;
      })
      .catch((err) => {
        legacySectionedDbPromise = null;
        throw err;
      });
  }
  try {
    return await legacySectionedDbPromise;
  } catch {
    return null;
  }
}

export function isScopedDraftEnvelope<TPayload = unknown>(
  value: unknown,
): value is ScopedDraftEnvelope<TPayload> {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  return (
    rec.version === 1 &&
    typeof rec.userId === 'string' &&
    typeof rec.attemptId === 'string' &&
    typeof rec.hasUnsyncedChanges === 'boolean' &&
    typeof rec.updatedAt === 'number' &&
    'payload' in rec
  );
}

function parseEnvelope<TPayload>(
  raw: string | null,
  expectedUserId: string,
  expectedAttemptId: string,
): ScopedDraftEnvelope<TPayload> | undefined {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      isScopedDraftEnvelope<TPayload>(parsed) &&
      parsed.userId === expectedUserId &&
      parsed.attemptId === expectedAttemptId
    ) {
      return parsed;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function collectStorageKeys(storage: StorageLike | null): string[] {
  if (!storage) return [];
  const keys: string[] = [];
  try {
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k !== null) keys.push(k);
    }
  } catch {
    return [];
  }
  return keys;
}

/**
 * Save a user+attempt scoped draft.
 * - Shared device mode: writes ONLY to sessionStorage (and removes persistent copies).
 * - Standard mode: writes to IndexedDB, transparently falling back to localStorage, then sessionStorage.
 */
export async function saveScopedDraft<TPayload>(
  draft: Omit<ScopedDraftEnvelope<TPayload>, 'version' | 'updatedAt'> & { updatedAt?: number },
  options?: DraftStorageOptions,
): Promise<DraftStorageBackend> {
  const scopedKey = buildDraftStorageKey(draft.userId, draft.attemptId);
  const envelope: ScopedDraftEnvelope<TPayload> = {
    version: 1,
    userId: draft.userId.trim(),
    attemptId: draft.attemptId.trim(),
    ...(draft.controlVersion !== undefined ? { controlVersion: draft.controlVersion } : {}),
    hasUnsyncedChanges: draft.hasUnsyncedChanges,
    updatedAt: draft.updatedAt ?? Date.now(),
    payload: draft.payload,
  };
  const serialized = JSON.stringify(envelope);
  const webKey = `${DRAFT_STORAGE_PREFIX}${scopedKey}`;
  const local = getSafeLocalStorage(options);
  const session = getSafeSessionStorage(options);

  if (options?.sharedDevice) {
    // Shared computer mode: keep strictly in ephemeral sessionStorage; remove any persistent copy.
    try {
      local?.removeItem(webKey);
    } catch {
      // Ignore storage removal errors
    }
    if (typeof indexedDB !== 'undefined' && options.useIndexedDb !== false) {
      try {
        await (await getPrimaryDb()).delete(DRAFT_IDB_STORE, scopedKey);
      } catch {
        // Ignore IDB cleanup errors
      }
    }
    if (session) {
      try {
        session.setItem(webKey, serialized);
        return 'sessionStorage';
      } catch {
        return 'none';
      }
    }
    return 'none';
  }

  if (canUseIndexedDb(options)) {
    try {
      await (await getPrimaryDb()).put(DRAFT_IDB_STORE, envelope, scopedKey);
      try {
        local?.removeItem(webKey);
        session?.removeItem(webKey);
      } catch {
        // Ignore fallback cleanup errors
      }
      return 'indexeddb';
    } catch {
      // Fall through to localStorage
    }
  }

  if (local) {
    try {
      local.setItem(webKey, serialized);
      try {
        session?.removeItem(webKey);
      } catch {
        // Ignore session cleanup errors
      }
      return 'localStorage';
    } catch {
      // Fall through to sessionStorage
    }
  }

  if (session) {
    try {
      session.setItem(webKey, serialized);
      return 'sessionStorage';
    } catch {
      return 'none';
    }
  }

  return 'none';
}

/**
 * Load a user+attempt scoped draft. Enforces strict userId + attemptId match on read.
 * Returns the newest valid copy across available backends.
 */
export async function loadScopedDraft<TPayload>(
  userId: string,
  attemptId: string,
  options?: DraftStorageOptions & {
    legacyAdapter?: (raw: unknown) => ScopedDraftEnvelope<TPayload> | undefined;
  },
): Promise<ScopedDraftEnvelope<TPayload> | undefined> {
  const cleanUserId = sanitizeSegment(userId, 'userId');
  const cleanAttemptId = sanitizeSegment(attemptId, 'attemptId');
  const scopedKey = `${cleanUserId}:${cleanAttemptId}`;
  const webKey = `${DRAFT_STORAGE_PREFIX}${scopedKey}`;

  const candidates: ScopedDraftEnvelope<TPayload>[] = [];

  if (canUseIndexedDb(options)) {
    try {
      const raw: unknown = await (await getPrimaryDb()).get(DRAFT_IDB_STORE, scopedKey);
      if (
        isScopedDraftEnvelope<TPayload>(raw) &&
        raw.userId === cleanUserId &&
        raw.attemptId === cleanAttemptId
      ) {
        candidates.push(raw);
      } else if (raw !== undefined && options?.legacyAdapter) {
        const adapted = options.legacyAdapter(raw);
        if (adapted && adapted.userId === cleanUserId && adapted.attemptId === cleanAttemptId) {
          candidates.push(adapted);
        }
      }
    } catch {
      // Ignore IDB read errors; fall back to Web Storage
    }
  }

  const local = getSafeLocalStorage(options);
  if (!options?.sharedDevice && local) {
    try {
      const parsed = parseEnvelope<TPayload>(local.getItem(webKey), cleanUserId, cleanAttemptId);
      if (parsed) candidates.push(parsed);
    } catch {
      // Ignore storage read errors
    }
  }

  const session = getSafeSessionStorage(options);
  if (session) {
    try {
      const parsed = parseEnvelope<TPayload>(session.getItem(webKey), cleanUserId, cleanAttemptId);
      if (parsed) candidates.push(parsed);
    } catch {
      // Ignore storage read errors
    }
  }

  if (candidates.length === 0) return undefined;
  candidates.sort((a, b) => b.updatedAt - a.updatedAt);
  return candidates[0];
}

/**
 * Archive an unsynced draft separately when a revision/control conflict occurs,
 * so the student's work is never silently overwritten.
 */
export async function archiveConflictScopedDraft<TPayload>(
  userId: string,
  attemptId: string,
  payload: TPayload,
  options?: DraftStorageOptions & { controlVersion?: number; timestamp?: number },
): Promise<string> {
  const cleanUserId = sanitizeSegment(userId, 'userId');
  const cleanAttemptId = sanitizeSegment(attemptId, 'attemptId');
  const ts = options?.timestamp ?? Date.now();
  const archiveKey = buildConflictStorageKey(cleanUserId, cleanAttemptId, ts);
  const envelope: ScopedDraftEnvelope<TPayload> = {
    version: 1,
    userId: cleanUserId,
    attemptId: cleanAttemptId,
    ...(options?.controlVersion !== undefined ? { controlVersion: options.controlVersion } : {}),
    hasUnsyncedChanges: true,
    updatedAt: ts,
    payload,
  };

  const session = getSafeSessionStorage(options);
  const local = getSafeLocalStorage(options);
  const webKey = `${DRAFT_CONFLICT_PREFIX}${archiveKey}`;

  if (options?.sharedDevice) {
    try {
      session?.setItem(webKey, JSON.stringify(envelope));
    } catch {
      // Best effort on shared computer
    }
    return archiveKey;
  }

  if (canUseIndexedDb(options)) {
    try {
      await (await getPrimaryDb()).put(DRAFT_IDB_STORE, envelope, archiveKey);
      return archiveKey;
    } catch {
      // Fall through to Web Storage
    }
  }

  try {
    local?.setItem(webKey, JSON.stringify(envelope));
  } catch {
    try {
      session?.setItem(webKey, JSON.stringify(envelope));
    } catch {
      // Ignore quota errors
    }
  }
  return archiveKey;
}

/**
 * Delete the active draft (and attempt-scoped audio play counters) for a specific user+attempt.
 */
export async function clearScopedDraft(
  userId: string,
  attemptId: string,
  options?: DraftStorageOptions,
): Promise<void> {
  const cleanUserId = sanitizeSegment(userId, 'userId');
  const cleanAttemptId = sanitizeSegment(attemptId, 'attemptId');
  const scopedKey = `${cleanUserId}:${cleanAttemptId}`;
  const webKey = `${DRAFT_STORAGE_PREFIX}${scopedKey}`;

  if (typeof indexedDB !== 'undefined' && options?.useIndexedDb !== false) {
    try {
      await (await getPrimaryDb()).delete(DRAFT_IDB_STORE, scopedKey);
    } catch {
      // Ignore IDB errors
    }
  }

  const local = getSafeLocalStorage(options);
  const session = getSafeSessionStorage(options);

  try {
    local?.removeItem(webKey);
  } catch {
    // Ignore storage errors
  }

  if (session) {
    try {
      session.removeItem(webKey);
      if (options?.clearAudioPlays !== false) {
        const audioPrefix = `${AUDIO_PLAYS_STORAGE_PREFIX}${scopedKey}:`;
        const scopedLegacyAudioPrefix = `${LEGACY_AUDIO_PLAYS_PREFIX}${scopedKey}:`;
        const legacyAudioPrefix = `${LEGACY_AUDIO_PLAYS_PREFIX}${cleanAttemptId}:`;
        for (const key of collectStorageKeys(session)) {
          if (
            key.startsWith(audioPrefix) ||
            key.startsWith(scopedLegacyAudioPrefix) ||
            key.startsWith(legacyAudioPrefix)
          ) {
            session.removeItem(key);
          }
        }
      }
    } catch {
      // Ignore storage errors
    }
  }
}

/**
 * On shared computers, immediately remove the local draft once all answers have been
 * acknowledged by the server. Never deletes while unsynced changes still exist,
 * and preserves in-progress listening audio play counters until the attempt ends or user logs out.
 */
export async function clearSyncedDraftIfShared(
  userId: string,
  attemptId: string,
  hasUnsyncedChanges: boolean,
  options?: DraftStorageOptions,
): Promise<boolean> {
  if (!options?.sharedDevice || hasUnsyncedChanges) {
    return false;
  }
  await clearScopedDraft(userId, attemptId, { ...options, clearAudioPlays: false });
  return true;
}

function isUserOwnedIdbKey(rawKey: string, userId: string, includeConflicts: boolean): boolean {
  const directPrefix = `${userId}:`;
  if (rawKey.startsWith(directPrefix)) {
    if (!includeConflicts && rawKey.includes(':conflict:')) return false;
    return true;
  }
  // Legacy sectioned format: `${code}:${userId}:${attemptId}` (and `:unsent:...`)
  const parts = rawKey.split(':');
  if (parts.length >= 3 && parts[1] === userId) {
    if (!includeConflicts && rawKey.includes(':unsent:')) return false;
    return true;
  }
  return false;
}

/**
 * Remove all local drafts belonging to a specific user (safe to call on logout).
 * Strictly preserves drafts belonging to other accounts on the same browser.
 */
export async function clearUserDrafts(
  userId: string,
  options?: DraftStorageOptions & { includeConflicts?: boolean },
): Promise<number> {
  const cleanUserId = sanitizeSegment(userId, 'userId');
  const includeConflicts = options?.includeConflicts ?? true;
  let removed = 0;

  const activePrefix = `${DRAFT_STORAGE_PREFIX}${cleanUserId}:`;
  const conflictPrefix = `${DRAFT_CONFLICT_PREFIX}${cleanUserId}:`;
  const audioPrefix = `${AUDIO_PLAYS_STORAGE_PREFIX}${cleanUserId}:`;
  const hscaAudioPrefix = `${LEGACY_AUDIO_PLAYS_PREFIX}${cleanUserId}:`;

  for (const storage of [getSafeLocalStorage(options), getSafeSessionStorage(options)]) {
    if (!storage) continue;
    for (const key of collectStorageKeys(storage)) {
      const matches =
        key.startsWith(activePrefix) ||
        (includeConflicts && key.startsWith(conflictPrefix)) ||
        key.startsWith(audioPrefix) ||
        key.startsWith(hscaAudioPrefix);
      if (matches) {
        try {
          storage.removeItem(key);
          removed++;
        } catch {
          // Continue clearing other keys
        }
      }
    }
  }

  if (typeof indexedDB !== 'undefined' && options?.useIndexedDb !== false) {
    try {
      const db = await getPrimaryDb();
      const keys = await db.getAllKeys(DRAFT_IDB_STORE);
      for (const key of keys) {
        if (typeof key === 'string' && isUserOwnedIdbKey(key, cleanUserId, includeConflicts)) {
          await db.delete(DRAFT_IDB_STORE, key);
          removed++;
        }
      }
    } catch {
      // Ignore IDB errors
    }

    const legacyDb = await openLegacySectionedDbIfExists();
    if (legacyDb) {
      try {
        const keys = await legacyDb.getAllKeys(LEGACY_SECTIONED_IDB_STORE);
        for (const key of keys) {
          if (typeof key === 'string' && isUserOwnedIdbKey(key, cleanUserId, includeConflicts)) {
            await legacyDb.delete(LEGACY_SECTIONED_IDB_STORE, key);
            removed++;
          }
        }
      } catch {
        // Ignore legacy IDB errors
      }
    }
  }

  return removed;
}

/**
 * Wipe all exam drafts across all users on this browser (for shared-computer logout/cleanup).
 * Does NOT touch unrelated application keys such as `theme`.
 */
export async function clearAllExamDrafts(options?: DraftStorageOptions): Promise<number> {
  let removed = 0;

  for (const storage of [getSafeLocalStorage(options), getSafeSessionStorage(options)]) {
    if (!storage) continue;
    for (const key of collectStorageKeys(storage)) {
      if (
        key.startsWith(DRAFT_STORAGE_PREFIX) ||
        key.startsWith(DRAFT_CONFLICT_PREFIX) ||
        key.startsWith(AUDIO_PLAYS_STORAGE_PREFIX) ||
        key.startsWith(LEGACY_AUDIO_PLAYS_PREFIX)
      ) {
        try {
          storage.removeItem(key);
          removed++;
        } catch {
          // Continue clearing remaining keys
        }
      }
    }
  }

  if (typeof indexedDB !== 'undefined' && options?.useIndexedDb !== false) {
    try {
      const db = await getPrimaryDb();
      const count = await db.count(DRAFT_IDB_STORE);
      await db.clear(DRAFT_IDB_STORE);
      removed += count;
    } catch {
      // Ignore IDB errors
    }

    const legacyDb = await openLegacySectionedDbIfExists();
    if (legacyDb) {
      try {
        const count = await legacyDb.count(LEGACY_SECTIONED_IDB_STORE);
        await legacyDb.clear(LEGACY_SECTIONED_IDB_STORE);
        removed += count;
      } catch {
        // Ignore legacy IDB errors
      }
    }
  }

  return removed;
}

/**
 * Check whether the specified user has any unsynced local exam drafts before logging out.
 */
export async function hasUnsyncedDraftForUser(
  userId: string,
  options?: DraftStorageOptions,
): Promise<boolean> {
  const cleanUserId = sanitizeSegment(userId, 'userId');
  const activePrefix = `${DRAFT_STORAGE_PREFIX}${cleanUserId}:`;

  for (const storage of [getSafeSessionStorage(options), getSafeLocalStorage(options)]) {
    if (!storage) continue;
    for (const key of collectStorageKeys(storage)) {
      if (!key.startsWith(activePrefix)) continue;
      try {
        const raw = storage.getItem(key);
        if (!raw) continue;
        const parsed: unknown = JSON.parse(raw);
        if (
          isScopedDraftEnvelope(parsed) &&
          parsed.userId === cleanUserId &&
          parsed.hasUnsyncedChanges
        ) {
          return true;
        }
      } catch {
        // Ignore malformed entries
      }
    }
  }

  if (typeof indexedDB !== 'undefined' && options?.useIndexedDb !== false) {
    try {
      const db = await getPrimaryDb();
      const keys = await db.getAllKeys(DRAFT_IDB_STORE);
      for (const key of keys) {
        if (typeof key !== 'string' || !isUserOwnedIdbKey(key, cleanUserId, false)) continue;
        const value: unknown = await db.get(DRAFT_IDB_STORE, key);
        if (isScopedDraftEnvelope(value) && value.hasUnsyncedChanges) {
          return true;
        }
        // Legacy VSAT OfflineRecord shape: { dirtyIds: string[] }
        if (
          value &&
          typeof value === 'object' &&
          'dirtyIds' in value &&
          Array.isArray((value as { dirtyIds?: unknown }).dirtyIds) &&
          (value as { dirtyIds: unknown[] }).dirtyIds.length > 0
        ) {
          return true;
        }
      }
    } catch {
      // Ignore IDB errors
    }
  }

  return false;
}
