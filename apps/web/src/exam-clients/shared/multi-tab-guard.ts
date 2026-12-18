'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { buildDraftStorageKey, type StorageLike } from './draft-storage';

export const MULTI_TAB_CHANNEL_PREFIX = 'exam-attempt-tab:v1:';
export const MULTI_TAB_STORAGE_PREFIX = 'exam_tab_presence:v1:';
export const MULTI_TAB_LOCK_PREFIX = 'exam-attempt-lock:v1:';

export const MULTI_TAB_WARNING_VI =
  'Phát hiện bạn đang mở cùng lượt thi này trên nhiều tab trình duyệt. Vui lòng chỉ giữ lại một tab để tránh xung đột khi lưu bài; bài làm của bạn không bị hủy.';

export type MultiTabTransport = 'broadcast-channel' | 'local-storage' | 'web-locks' | 'none';

export interface MultiTabState {
  tabId: string;
  hasDuplicateTabs: boolean;
  activeTabCount: number;
  peerTabIds: string[];
  isPrimaryTab: boolean;
  transport: MultiTabTransport;
  warningMessage: string | null;
}

export interface BroadcastChannelLike {
  postMessage(message: unknown): void;
  close(): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
}

export interface BroadcastChannelConstructorLike {
  new (name: string): BroadcastChannelLike;
}

export interface WebLocksLike {
  request(
    name: string,
    options: { ifAvailable?: boolean; mode?: 'exclusive' | 'shared' },
    callback: (lock: unknown | null) => Promise<void> | void,
  ): Promise<unknown>;
}

export interface MultiTabGuardOptions {
  userId: string;
  attemptId: string;
  tabId?: string;
  heartbeatIntervalMs?: number;
  staleAfterMs?: number;
  onChange?: (state: MultiTabState) => void;
  /** Fires once each time duplicate-tab status transitions from false -> true. */
  onDuplicateDetected?: (state: MultiTabState) => void;
  /** Optional dependency overrides for deterministic unit tests. */
  broadcastChannelCtor?: BroadcastChannelConstructorLike | null;
  storage?: StorageLike | null;
  locks?: WebLocksLike | null;
  now?: () => number;
}

export interface MultiTabGuardHandle {
  getState(): MultiTabState;
  claimPrimary(): void;
  stop(): void;
}

type TabMessage =
  | { type: 'HELLO'; tabId: string; openedAt: number; claimedAt: number; sentAt: number }
  | { type: 'PRESENCE'; tabId: string; openedAt: number; claimedAt: number; sentAt: number }
  | { type: 'CLAIM_PRIMARY'; tabId: string; openedAt: number; claimedAt: number; sentAt: number }
  | { type: 'BYE'; tabId: string; sentAt: number };

interface PeerMeta {
  openedAt: number;
  claimedAt: number;
  lastSeenAt: number;
}

function generateTabId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tab-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function isTabMessage(value: unknown): value is TabMessage {
  if (!value || typeof value !== 'object') return false;
  const msg = value as Record<string, unknown>;
  if (typeof msg.tabId !== 'string' || typeof msg.sentAt !== 'number') return false;
  if (msg.type === 'BYE') return true;
  return (
    (msg.type === 'HELLO' || msg.type === 'PRESENCE' || msg.type === 'CLAIM_PRIMARY') &&
    typeof msg.openedAt === 'number' &&
    typeof msg.claimedAt === 'number'
  );
}

function resolveBroadcastChannelCtor(
  options: MultiTabGuardOptions,
): BroadcastChannelConstructorLike | null {
  if ('broadcastChannelCtor' in options) return options.broadcastChannelCtor ?? null;
  if (typeof BroadcastChannel !== 'undefined') {
    return BroadcastChannel as unknown as BroadcastChannelConstructorLike;
  }
  return null;
}

function resolveStorage(options: MultiTabGuardOptions): StorageLike | null {
  if ('storage' in options) return options.storage ?? null;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function resolveLocks(options: MultiTabGuardOptions): WebLocksLike | null {
  if ('locks' in options) return options.locks ?? null;
  if (typeof navigator !== 'undefined' && 'locks' in navigator && navigator.locks) {
    return navigator.locks as unknown as WebLocksLike;
  }
  return null;
}

function parsePresenceMap(raw: string | null): Record<string, PeerMeta> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, PeerMeta> = {};
    for (const [id, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      if (
        typeof rec.openedAt === 'number' &&
        typeof rec.lastSeenAt === 'number' &&
        Number.isFinite(rec.openedAt) &&
        Number.isFinite(rec.lastSeenAt)
      ) {
        out[id] = {
          openedAt: rec.openedAt,
          claimedAt: typeof rec.claimedAt === 'number' ? rec.claimedAt : 0,
          lastSeenAt: rec.lastSeenAt,
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Browser-local multi-tab detector scoped to `${userId}:${attemptId}`.
 * Uses BroadcastChannel as primary transport, localStorage + storage events as fallback,
 * and optional Web Locks API probing. Zero network polling; never cancels an attempt.
 */
export function createMultiTabGuard(options: MultiTabGuardOptions): MultiTabGuardHandle {
  const scopedKey = buildDraftStorageKey(options.userId, options.attemptId);
  const now = options.now ?? (() => Date.now());
  const tabId = options.tabId ?? generateTabId();
  const openedAt = now();
  const heartbeatIntervalMs = Math.max(1_000, options.heartbeatIntervalMs ?? 10_000);
  const staleAfterMs = Math.max(heartbeatIntervalMs * 2, options.staleAfterMs ?? 25_000);

  const peers = new Map<string, PeerMeta>();
  let claimedAt = 0;
  let webLockConflict = false;
  let holdingWebLock = false;
  let releaseWebLock: (() => void) | null = null;
  let stopped = false;
  let prevDuplicate = false;

  const channelName = `${MULTI_TAB_CHANNEL_PREFIX}${scopedKey}`;
  const storageKey = `${MULTI_TAB_STORAGE_PREFIX}${scopedKey}`;
  const lockName = `${MULTI_TAB_LOCK_PREFIX}${scopedKey}`;

  let channel: BroadcastChannelLike | null = null;
  let transport: MultiTabTransport = 'none';

  const bcCtor = resolveBroadcastChannelCtor(options);
  if (bcCtor) {
    try {
      channel = new bcCtor(channelName);
      transport = 'broadcast-channel';
    } catch {
      channel = null;
    }
  }

  const storage = !channel ? resolveStorage(options) : null;
  if (!channel && storage) {
    transport = 'local-storage';
  }

  const locks = resolveLocks(options);
  if (transport === 'none' && locks) {
    transport = 'web-locks';
  }

  const computeState = (): MultiTabState => {
    const cutoff = now() - staleAfterMs;
    for (const [id, meta] of peers.entries()) {
      if (meta.lastSeenAt < cutoff) {
        peers.delete(id);
      }
    }

    const peerTabIds = [...peers.keys()].sort();
    const peerCount = peerTabIds.length;
    const hasDuplicateTabs = peerCount > 0 || webLockConflict;
    const activeTabCount = Math.max(1 + peerCount, webLockConflict ? 2 : 1);

    let isPrimaryTab = true;
    if (peerCount > 0) {
      // Highest explicit claim wins; otherwise oldest openedAt (tie-break by tabId) is primary.
      for (const [peerId, meta] of peers.entries()) {
        if (meta.claimedAt > claimedAt) {
          isPrimaryTab = false;
          break;
        }
        if (meta.claimedAt === claimedAt) {
          if (meta.openedAt < openedAt || (meta.openedAt === openedAt && peerId < tabId)) {
            isPrimaryTab = false;
            break;
          }
        }
      }
    } else if (webLockConflict) {
      isPrimaryTab = false;
    }

    return {
      tabId,
      hasDuplicateTabs,
      activeTabCount,
      peerTabIds,
      isPrimaryTab,
      transport,
      warningMessage: hasDuplicateTabs ? MULTI_TAB_WARNING_VI : null,
    };
  };

  let currentState = computeState();

  const emitIfChanged = (force = false) => {
    const next = computeState();
    const changed =
      force ||
      next.hasDuplicateTabs !== currentState.hasDuplicateTabs ||
      next.activeTabCount !== currentState.activeTabCount ||
      next.isPrimaryTab !== currentState.isPrimaryTab ||
      next.peerTabIds.join(',') !== currentState.peerTabIds.join(',');

    currentState = next;
    if (next.hasDuplicateTabs && !prevDuplicate) {
      prevDuplicate = true;
      options.onDuplicateDetected?.(next);
    } else if (!next.hasDuplicateTabs) {
      prevDuplicate = false;
    }
    if (changed) {
      options.onChange?.(next);
    }
  };

  const postChannel = (msg: TabMessage) => {
    if (!channel || stopped) return;
    try {
      channel.postMessage(msg);
    } catch {
      // Ignore postMessage errors when closing
    }
  };

  const syncStoragePresence = (removeSelf = false) => {
    if (!storage) return;
    try {
      const ts = now();
      const cutoff = ts - staleAfterMs;
      const map = parsePresenceMap(storage.getItem(storageKey));

      peers.clear();
      const cleaned: Record<string, PeerMeta> = {};
      for (const [id, meta] of Object.entries(map)) {
        if (id === tabId) continue;
        if (meta.lastSeenAt >= cutoff) {
          cleaned[id] = meta;
          peers.set(id, meta);
        }
      }

      if (!removeSelf && !stopped) {
        cleaned[tabId] = { openedAt, claimedAt, lastSeenAt: ts };
      }

      if (Object.keys(cleaned).length === 0) {
        storage.removeItem(storageKey);
      } else {
        storage.setItem(storageKey, JSON.stringify(cleaned));
      }
    } catch {
      // Ignore storage quota or private browsing errors
    }
  };

  const probeWebLock = () => {
    if (!locks || stopped || holdingWebLock) return;
    try {
      void locks
        .request(lockName, { ifAvailable: true, mode: 'exclusive' }, (lock) => {
          if (stopped) return;
          if (!lock) {
            webLockConflict = true;
            emitIfChanged();
            return;
          }
          holdingWebLock = true;
          webLockConflict = false;
          emitIfChanged();
          return new Promise<void>((resolve) => {
            releaseWebLock = () => {
              holdingWebLock = false;
              releaseWebLock = null;
              resolve();
            };
          });
        })
        .catch(() => undefined);
    } catch {
      // Ignore Web Locks errors in restricted contexts
    }
  };

  const onChannelMessage = (event: { data: unknown }) => {
    if (stopped || !isTabMessage(event.data)) return;
    const msg = event.data;
    if (msg.tabId === tabId) return;

    if (msg.type === 'BYE') {
      peers.delete(msg.tabId);
      emitIfChanged();
      if (webLockConflict) probeWebLock();
      return;
    }

    peers.set(msg.tabId, {
      openedAt: msg.openedAt,
      claimedAt: msg.claimedAt,
      lastSeenAt: now(),
    });

    if (msg.type === 'HELLO') {
      postChannel({
        type: 'PRESENCE',
        tabId,
        openedAt,
        claimedAt,
        sentAt: now(),
      });
    }
    emitIfChanged();
  };

  const onStorageEvent = (event: StorageEvent) => {
    if (stopped || !storage) return;
    if (event.key !== null && event.key !== storageKey) return;
    const cutoff = now() - staleAfterMs;
    const map = parsePresenceMap(event.newValue ?? storage.getItem(storageKey));
    peers.clear();
    for (const [id, meta] of Object.entries(map)) {
      if (id !== tabId && meta.lastSeenAt >= cutoff) {
        peers.set(id, meta);
      }
    }
    emitIfChanged();
  };

  const handlePageHide = () => {
    if (stopped) return;
    postChannel({ type: 'BYE', tabId, sentAt: now() });
    syncStoragePresence(true);
    releaseWebLock?.();
  };

  if (channel) {
    channel.addEventListener('message', onChannelMessage);
    postChannel({
      type: 'HELLO',
      tabId,
      openedAt,
      claimedAt,
      sentAt: now(),
    });
  } else if (storage) {
    syncStoragePresence(false);
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', onStorageEvent);
    }
  }

  probeWebLock();

  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', handlePageHide);
  }

  const heartbeatTimer = setInterval(() => {
    if (stopped) return;
    if (channel) {
      postChannel({
        type: 'PRESENCE',
        tabId,
        openedAt,
        claimedAt,
        sentAt: now(),
      });
    } else if (storage) {
      syncStoragePresence(false);
    }
    if (!holdingWebLock) {
      probeWebLock();
    }
    emitIfChanged();
  }, heartbeatIntervalMs);

  // Emit initial state (e.g. if localStorage immediately detected an active peer)
  emitIfChanged(false);

  return {
    getState() {
      return currentState;
    },
    claimPrimary() {
      if (stopped) return;
      claimedAt = now();
      if (channel) {
        postChannel({
          type: 'CLAIM_PRIMARY',
          tabId,
          openedAt,
          claimedAt,
          sentAt: now(),
        });
      } else if (storage) {
        syncStoragePresence(false);
      }
      emitIfChanged();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(heartbeatTimer);
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', handlePageHide);
        if (storage) {
          window.removeEventListener('storage', onStorageEvent);
        }
      }
      if (channel) {
        try {
          channel.postMessage({ type: 'BYE', tabId, sentAt: now() });
        } catch {
          // Ignore closing errors
        }
        channel.removeEventListener('message', onChannelMessage);
        try {
          channel.close();
        } catch {
          // Ignore closing errors
        }
        channel = null;
      }
      if (storage) {
        syncStoragePresence(true);
      }
      releaseWebLock?.();
      peers.clear();
    },
  };
}

const INITIAL_IDLE_STATE: MultiTabState = {
  tabId: '',
  hasDuplicateTabs: false,
  activeTabCount: 1,
  peerTabIds: [],
  isPrimaryTab: true,
  transport: 'none',
  warningMessage: null,
};

/**
 * React hook wrapping createMultiTabGuard for VSAT and Sectioned exam rooms.
 */
export function useMultiTabGuard(params: {
  userId?: string | null;
  attemptId?: string | null;
  enabled?: boolean;
  onDuplicateDetected?: (state: MultiTabState) => void;
}) {
  const { userId, attemptId, enabled = true, onDuplicateDetected } = params;
  const [state, setState] = useState<MultiTabState>(INITIAL_IDLE_STATE);
  const guardRef = useRef<MultiTabGuardHandle | null>(null);
  const onDuplicateRef = useRef(onDuplicateDetected);

  useEffect(() => {
    onDuplicateRef.current = onDuplicateDetected;
  }, [onDuplicateDetected]);

  useEffect(() => {
    if (!enabled || !userId || !attemptId) {
      guardRef.current?.stop();
      guardRef.current = null;
      setState(INITIAL_IDLE_STATE);
      return;
    }

    const guard = createMultiTabGuard({
      userId,
      attemptId,
      onChange: (next) => setState(next),
      onDuplicateDetected: (next) => onDuplicateRef.current?.(next),
    });
    guardRef.current = guard;
    setState(guard.getState());

    return () => {
      guard.stop();
      if (guardRef.current === guard) {
        guardRef.current = null;
      }
    };
  }, [attemptId, enabled, userId]);

  const claimPrimary = useCallback(() => {
    guardRef.current?.claimPrimary();
  }, []);

  return {
    ...state,
    claimPrimary,
  };
}
