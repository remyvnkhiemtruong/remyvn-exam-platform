'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { openDB, type IDBPDatabase } from 'idb';
import { api, ApiError, setCsrfToken } from '@/lib/api';
import type { AnswerMap, Attempt, AttemptStatus, SectionPhase } from '@/lib/types';
import {
  validAnswer,
  monotonicRemaining,
  answersEqual,
} from '../../../../../packages/exam-core/src/index.ts';
import {
  buildControlVersionHeaders,
  classifyAttemptLockError,
  resumePracticeAttempt,
  sendAttemptHeartbeat,
  toControlLockState,
  TRANSFER_SYNCED_NOTICE_VI,
  type AttemptControlLockState,
} from '../shared/attempt-lock';
import {
  archiveConflictScopedDraft,
  clearScopedDraft,
  clearSyncedDraftIfShared,
  loadScopedDraft,
  saveScopedDraft,
} from '../shared/draft-storage';
import { useMultiTabGuard } from '../shared/multi-tab-guard';

const HEARTBEAT_THROTTLE_MS = 35_000;

let legacySectionedDbPromise: Promise<IDBPDatabase> | null = null;

function getLegacySectionedDb(): Promise<IDBPDatabase> {
  if (!legacySectionedDbPromise) {
    legacySectionedDbPromise = openDB('sectioned-drafts', 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('drafts')) {
          db.createObjectStore('drafts');
        }
      },
      terminated() {
        legacySectionedDbPromise = null;
      },
    })
      .then((db) => {
        db.addEventListener('versionchange', () => {
          db.close();
          legacySectionedDbPromise = null;
        });
        db.addEventListener('close', () => {
          legacySectionedDbPromise = null;
        });
        return db;
      })
      .catch((err) => {
        legacySectionedDbPromise = null;
        throw err;
      });
  }
  return legacySectionedDbPromise;
}

interface SectionedDraftPayload {
  revision: number;
  changes: AnswerMap;
  phase?: SectionPhase;
  currentQuestion: number;
}

type AttemptStatusPayload = {
  id: string;
  status: AttemptStatus;
  revision: number;
  controlVersion?: number;
  serverTime: string;
  deadline: string;
  phase: SectionPhase | null;
};

type AuthMeResponse = {
  csrfToken: string;
  sharedDevice?: boolean;
  user?: {
    id?: string;
    sharedDevice?: boolean;
  };
};

function phasesEqual(a?: SectionPhase | null, b?: SectionPhase | null): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.section === b.section &&
    a.stage === b.stage &&
    (a.branch ?? null) === (b.branch ?? null) &&
    a.deadline === b.deadline
  );
}

/** Transport and recovery only. Each client owns its markup, controls and stylesheet. */
export function useSectionSession(attemptId: string, code: 'HSA' | 'QDA') {
  const [attempt, setAttempt] = useState<Attempt>();
  const [answers, setAnswers] = useState<AnswerMap>({});
  const [error, setError] = useState('');
  const [sync, setSync] = useState('Đang tải bài…');
  const [blocked, setBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sectionExpired, setSectionExpired] = useState(false);
  const [nonSectioned, setNonSectioned] = useState(false);
  const advancing = useRef(false);
  const [branch, setBranch] = useState('');
  const [current, setCurrent] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [interrupted, setInterrupted] = useState(false);
  const [unsupported, setUnsupported] = useState(false);
  const [controlLock, setControlLock] = useState<AttemptControlLockState | null>(null);
  const [resumingControl, setResumingControl] = useState(false);
  const [transferNotice, setTransferNotice] = useState<string | null>(null);
  const [attemptUserId, setAttemptUserId] = useState('');
  const [reloadTick, setReloadTick] = useState(0);

  const live = useRef<Attempt | undefined>(undefined);
  const dirty = useRef<AnswerMap>({});
  const position = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const disk = useRef<Promise<unknown>>(Promise.resolve());
  const stopped = useRef(false);
  const authStopped = useRef(false);
  const controlLockedRef = useRef(false);
  const controlVersionRef = useRef<number | undefined>(undefined);
  const sharedDeviceRef = useRef(false);
  const candidateIdRef = useRef('');
  const loaded = useRef(false);
  const anchor = useRef({ deadline: '', serverTime: '', receivedAt: 0 });
  const savePendingRef = useRef(false);
  const pollPendingRef = useRef(false);
  const expiredRef = useRef(false);
  const nonSectionedRef = useRef(false);
  const teardownRef = useRef<(() => void) | null>(null);
  const stopIntervalsRef = useRef<(() => void) | null>(null);
  const lastHeartbeatAtRef = useRef(0);
  const offlineStartedAtRef = useRef<number | null>(null);

  const remaining = useCallback(() => {
    const clock = anchor.current;
    return clock.deadline
      ? monotonicRemaining(clock.deadline, clock.serverTime, clock.receivedAt, performance.now())
      : 0;
  }, []);

  const serialize = useCallback(<T>(job: () => Promise<T>): Promise<T> => {
    const result = queue.current.catch(() => undefined).then(job);
    queue.current = result;
    return result;
  }, []);

  const applyControlLock = useCallback(
    (err: unknown): boolean => {
      const lockState = toControlLockState(err, attemptId);
      if (!lockState) return false;
      controlLockedRef.current = true;
      stopped.current = true;
      stopIntervalsRef.current?.();
      setBlocked(true);
      setControlLock(lockState);
      setError(lockState.message);
      setSync(
        lockState.kind === 'CONTROL_TRANSFERRED'
          ? 'Quyền làm bài đã chuyển sang máy khác'
          : 'Lượt thi đang mở ở thiết bị khác',
      );
      return true;
    },
    [attemptId],
  );

  const sendRoomEvent = useCallback(
    (type: string, details?: Record<string, unknown>) => {
      if (
        live.current?.status === 'IN_PROGRESS' &&
        !authStopped.current &&
        !nonSectionedRef.current &&
        !controlLockedRef.current &&
        (typeof navigator === 'undefined' || navigator.onLine)
      ) {
        void api(`/attempts/${attemptId}/events`, {
          method: 'POST',
          headers: buildControlVersionHeaders(controlVersionRef.current),
          body: JSON.stringify({
            event: type,
            ...(controlVersionRef.current !== undefined
              ? { controlVersion: controlVersionRef.current }
              : {}),
            ...(details ? { details } : {}),
          }),
        }).catch((err) => {
          applyControlLock(err);
        });
      }
    },
    [applyControlLock, attemptId],
  );

  const multiTab = useMultiTabGuard({
    userId: attemptUserId,
    attemptId,
    enabled:
      Boolean(attempt && attempt.status === 'IN_PROGRESS') &&
      !nonSectioned &&
      !controlLock &&
      Boolean(attemptUserId),
    onDuplicateDetected: (st) => {
      sendRoomEvent('MULTI_TAB_DETECTED', { activeTabCount: st.activeTabCount });
    },
  });

  const deleteDraft = useCallback(
    async (explicitUserId?: string, clearAudioPlays = true) => {
      const uid = explicitUserId || candidateIdRef.current || live.current?.candidate.id;
      if (!uid) return;
      disk.current = disk.current
        .catch(() => undefined)
        .then(async () => {
          await clearScopedDraft(uid, attemptId, {
            sharedDevice: sharedDeviceRef.current,
            clearAudioPlays,
          });
          if (typeof indexedDB !== 'undefined') {
            try {
              const legacyDb = await getLegacySectionedDb();
              await legacyDb.delete('drafts', `${code}:${uid}:${attemptId}`);
            } catch {
              // Ignore legacy cleanup errors
            }
          }
        });
      await disk.current.catch(() => undefined);
    },
    [attemptId, code],
  );

  const archiveDraft = useCallback(
    async (payload: SectionedDraftPayload, explicitUserId?: string) => {
      const uid = explicitUserId || candidateIdRef.current || live.current?.candidate.id;
      if (!uid) return;
      disk.current = disk.current
        .catch(() => undefined)
        .then(async () => {
          await archiveConflictScopedDraft(uid, attemptId, payload, {
            sharedDevice: sharedDeviceRef.current,
            ...(controlVersionRef.current !== undefined
              ? { controlVersion: controlVersionRef.current }
              : {}),
          });
        });
      await disk.current.catch(() => undefined);
    },
    [attemptId],
  );

  const persist = useCallback(async () => {
    const a = live.current;
    const uid = candidateIdRef.current || a?.candidate.id;
    if (!a || !uid || stopped.current || controlLockedRef.current) return;
    const hasUnsynced = Object.keys(dirty.current).length > 0;
    const payload: SectionedDraftPayload = {
      revision: a.revision,
      changes: { ...dirty.current },
      phase: a.phase,
      currentQuestion: position.current,
    };
    disk.current = disk.current
      .catch(() => undefined)
      .then(async () => {
        if (sharedDeviceRef.current && !hasUnsynced) {
          await clearSyncedDraftIfShared(uid, attemptId, false, { sharedDevice: true });
          return;
        }
        const backend = await saveScopedDraft(
          {
            userId: uid,
            attemptId,
            ...(controlVersionRef.current !== undefined
              ? { controlVersion: controlVersionRef.current }
              : {}),
            hasUnsyncedChanges: hasUnsynced,
            payload,
          },
          { sharedDevice: sharedDeviceRef.current },
        );
        if (backend === 'none') {
          throw new Error('Không lưu được bản nháp.');
        }
      });
    try {
      await disk.current;
    } catch {
      setError('Không lưu được bản nháp trên thiết bị. Giữ kết nối và không đóng trang.');
    }
  }, [attemptId]);

  const accept = useCallback(
    async (a: Attempt) => {
      if (a.exam.typeCode !== code) {
        throw new Error('Bài thi không thuộc phòng này.');
      }
      if (!a.phase) {
        nonSectionedRef.current = true;
        stopped.current = true;
        teardownRef.current?.();
        setNonSectioned(true);
        return;
      }
      if (
        a.exam.uiVersion !== '2025-screenshot-v1' ||
        a.exam.structureVersion !== '2026-reference-v1'
      ) {
        throw new Error(
          'Phiên bản bài thi chưa được phòng này hỗ trợ. Trở lại lịch sử bài làm hoặc liên hệ hỗ trợ.',
        );
      }

      candidateIdRef.current = a.candidate.id;
      setAttemptUserId(a.candidate.id);
      if (typeof a.sharedDevice === 'boolean') {
        sharedDeviceRef.current = a.sharedDevice;
      } else if (typeof a.candidate.sharedDevice === 'boolean') {
        sharedDeviceRef.current = a.candidate.sharedDevice;
      }
      if (typeof a.controlVersion === 'number' && a.controlVersion > 0) {
        controlVersionRef.current = a.controlVersion;
      }

      if (a.status !== 'IN_PROGRESS') {
        stopped.current = true;
        dirty.current = {};
        live.current = a;
        teardownRef.current?.();
        setAttempt(a);
        await deleteDraft(a.candidate.id, true);
        location.replace(`/${code.toLowerCase()}/results/${attemptId}`);
        return;
      }

      if (a.transferNotice?.transferred || a.transferNotice?.syncedOnlyNotice) {
        setTransferNotice(TRANSFER_SYNCED_NOTICE_VI);
      }

      const changed =
        live.current &&
        (live.current.phase?.section !== a.phase.section ||
          live.current.phase?.stage !== a.phase.stage);
      if (changed) {
        if (Object.keys(dirty.current).length) {
          try {
            await archiveDraft(
              {
                revision: live.current!.revision,
                changes: { ...dirty.current },
                phase: live.current!.phase,
                currentQuestion: position.current,
              },
              a.candidate.id,
            );
          } catch {
            setError('Không lưu được bản nháp của phần trước trên thiết bị.');
          }
          dirty.current = {};
          setError('Phần thi đã chuyển. Đáp án chưa gửi của phần trước không tính điểm.');
        }
        stopped.current = false;
        setBlocked(false);
        setBranch('');
        position.current = a.paper.questions[0]?.number ?? 0;
      }

      live.current = a;
      anchor.current = {
        deadline: a.deadline,
        serverTime: a.serverTime,
        receivedAt: performance.now(),
      };

      const leftNow = monotonicRemaining(
        a.deadline,
        a.serverTime,
        anchor.current.receivedAt,
        performance.now(),
      );
      expiredRef.current = leftNow === 0;
      setSectionExpired(leftNow === 0);

      if (!loaded.current) {
        loaded.current = true;
        position.current = a.currentQuestion;
        try {
          const envelope = await loadScopedDraft<SectionedDraftPayload>(a.candidate.id, attemptId, {
            sharedDevice: sharedDeviceRef.current,
          });
          let saved = envelope?.payload;
          let savedControlVersion = envelope?.controlVersion;

          // One-time seamless migration fallback from legacy `sectioned-drafts` IndexedDB
          if (!saved && !sharedDeviceRef.current && typeof indexedDB !== 'undefined') {
            try {
              const legacyDb = await getLegacySectionedDb();
              const legacyKey = `${code}:${a.candidate.id}:${attemptId}`;
              const legacyRaw = (await legacyDb.get('drafts', legacyKey)) as
                SectionedDraftPayload | undefined;
              if (legacyRaw && typeof legacyRaw === 'object') {
                saved = legacyRaw;
                savedControlVersion = undefined;
                await legacyDb.delete('drafts', legacyKey).catch(() => undefined);
              }
            } catch {
              // Ignore legacy DB read failures
            }
          }

          const fromOlderControlVersion =
            typeof savedControlVersion === 'number' &&
            typeof a.controlVersion === 'number' &&
            savedControlVersion < a.controlVersion;

          if (saved && fromOlderControlVersion) {
            if (Object.keys(saved.changes ?? {}).length) {
              await archiveDraft(saved, a.candidate.id);
            }
            await deleteDraft(a.candidate.id, false);
            setTransferNotice(TRANSFER_SYNCED_NOTICE_VI);
          } else if (
            saved?.revision === a.revision &&
            saved.phase?.section === a.phase.section &&
            saved.phase?.stage === a.phase.stage
          ) {
            dirty.current = Object.fromEntries(
              Object.entries(saved.changes as AnswerMap).filter(([id, answer]) => {
                const q = a.paper.questions.find((q) => q.id === id);
                return (
                  q && answer && typeof answer.flagged === 'boolean' && validAnswer(q, answer.value)
                );
              }),
            );
            position.current = saved.currentQuestion ?? a.currentQuestion;
            if (sharedDeviceRef.current && Object.keys(dirty.current).length === 0) {
              await clearSyncedDraftIfShared(a.candidate.id, attemptId, false, {
                sharedDevice: true,
              });
            }
          } else if (saved && Object.keys(saved.changes ?? {}).length) {
            await archiveDraft(saved, a.candidate.id);
            await deleteDraft(a.candidate.id, false);
            setError('Bản nháp cũ khác bài đã lưu. Bản nháp được giữ riêng trên thiết bị.');
          }
        } catch {
          setError(
            'Không đọc được bản nháp trên thiết bị. Bài đã lưu trên máy chủ vẫn có thể làm tiếp.',
          );
        }
      }

      if (!a.paper.questions.some((q) => q.number === position.current)) {
        position.current = a.paper.questions[0]?.number ?? 0;
      }
      setCurrent(position.current);
      setAttempt(a);
      setAnswers({ ...a.answers, ...dirty.current });
    },
    [archiveDraft, attemptId, code, deleteDraft],
  );

  const refresh = useCallback(
    async () =>
      accept(
        await api<Attempt>(`/attempts/${attemptId}`, {
          headers: buildControlVersionHeaders(controlVersionRef.current),
        }),
      ),
    [accept, attemptId],
  );

  const flush = useCallback(async () => {
    const a = live.current;
    if (controlLockedRef.current) return;
    if (stopped.current) throw new Error('Bài đã đổi ở cửa sổ khác. Tải lại để dùng bài đã lưu.');
    if (
      !a ||
      a.status !== 'IN_PROGRESS' ||
      a.phase?.stage !== 'ANSWER' ||
      (!Object.keys(dirty.current).length && a.currentQuestion === position.current)
    ) {
      return;
    }
    const changes = { ...dirty.current };
    const currentQuestion = position.current;
    setSync('Đang lưu…');
    try {
      const result = await api<{
        revision: number;
        controlVersion?: number;
        serverTime: string;
      }>(`/attempts/${attemptId}/answers`, {
        method: 'PATCH',
        headers: buildControlVersionHeaders(controlVersionRef.current),
        body: JSON.stringify({
          baseRevision: a.revision,
          ...(controlVersionRef.current !== undefined
            ? { controlVersion: controlVersionRef.current }
            : {}),
          changes,
          currentQuestion,
        }),
      });
      if (typeof result.controlVersion === 'number' && result.controlVersion > 0) {
        controlVersionRef.current = result.controlVersion;
      }
      live.current = {
        ...a,
        revision: result.revision,
        ...(controlVersionRef.current !== undefined
          ? { controlVersion: controlVersionRef.current }
          : {}),
        currentQuestion,
        answers: { ...a.answers, ...changes },
      };
      anchor.current = {
        deadline: a.deadline,
        serverTime: result.serverTime,
        receivedAt: performance.now(),
      };
      for (const [id, value] of Object.entries(changes)) {
        if (answersEqual(dirty.current[id], value)) delete dirty.current[id];
      }
      await persist();
      setSync(Object.keys(dirty.current).length ? 'Chưa lưu hết' : 'Đã lưu');
      setError('');
    } catch (e) {
      // Control transferred / locked on another device: lock immediately, KEEP local draft, never overwrite!
      if (applyControlLock(e)) {
        return;
      }
      if (classifyAttemptLockError(e) === 'ATTEMPT_CLOSED') {
        stopped.current = true;
        dirty.current = {};
        await deleteDraft();
        location.replace(`/${code.toLowerCase()}/results/${attemptId}`);
        return;
      }
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
        authStopped.current = true;
        stopped.current = true;
        setBlocked(true);
        setError(e.message);
        throw e;
      }
      if (e instanceof ApiError && e.status === 409) {
        let server: Attempt;
        try {
          server = await api<Attempt>(`/attempts/${attemptId}`, {
            headers: buildControlVersionHeaders(controlVersionRef.current),
          });
        } catch (fetchErr) {
          if (applyControlLock(fetchErr)) return;
          throw fetchErr;
        }
        if (server.status !== 'IN_PROGRESS') {
          dirty.current = {};
          await deleteDraft();
          await accept(server);
          return;
        }
        const samePhase =
          server.phase?.section === a.phase?.section && server.phase?.stage === a.phase?.stage;
        const acknowledged =
          samePhase &&
          Object.entries(changes).every(([id, value]) => answersEqual(server.answers[id], value));
        if (acknowledged) {
          for (const [id, value] of Object.entries(changes)) {
            if (answersEqual(dirty.current[id], value)) delete dirty.current[id];
          }
          await accept(server);
          await persist();
          setSync(Object.keys(dirty.current).length ? 'Chưa lưu hết' : 'Đã lưu');
          return;
        }
        if (samePhase) {
          // Archive unsent local dirty answers, clear dirty + active draft BEFORE accepting server state
          if (Object.keys(dirty.current).length) {
            await archiveDraft({
              revision: a.revision,
              changes: { ...dirty.current },
              phase: a.phase,
              currentQuestion: position.current,
            });
          }
          dirty.current = {};
          await deleteDraft(undefined, false);
          stopped.current = true;
          setBlocked(true);
          await accept(server);
          setSync('Bài đã đổi ở cửa sổ khác');
          setError(e.message);
          throw e;
        }
        // Phase transitioned cleanly on server: sync without re-throwing!
        await accept(server);
        await persist();
        setSync('Đã chuyển phần thi');
        return;
      }
      await persist();
      setSync('Chưa lưu trên máy chủ · giữ trang mở');
      throw e;
    }
  }, [accept, applyControlLock, archiveDraft, attemptId, code, deleteDraft, persist]);

  const pollStatus = useCallback(
    async (forceFull = false, forceHeartbeat = false) => {
      if (authStopped.current || nonSectionedRef.current || controlLockedRef.current) return;
      const now = Date.now();
      const shouldSendHeartbeat =
        forceHeartbeat || now - lastHeartbeatAtRef.current >= HEARTBEAT_THROTTLE_MS;

      let st: AttemptStatusPayload;
      try {
        if (shouldSendHeartbeat) {
          st = await sendAttemptHeartbeat(attemptId, {
            controlVersion: controlVersionRef.current,
            tabVisible: typeof document !== 'undefined' ? !document.hidden : true,
          });
          lastHeartbeatAtRef.current = now;
        } else {
          st = await api<AttemptStatusPayload>(`/attempts/${attemptId}/status`, {
            headers: buildControlVersionHeaders(controlVersionRef.current),
          });
        }
      } catch (err) {
        if (applyControlLock(err)) return;
        throw err;
      }

      if (nonSectionedRef.current || controlLockedRef.current) return;
      if (typeof st.controlVersion === 'number' && st.controlVersion > 0) {
        if (
          controlVersionRef.current !== undefined &&
          st.controlVersion > controlVersionRef.current
        ) {
          controlLockedRef.current = true;
          stopped.current = true;
          stopIntervalsRef.current?.();
          setBlocked(true);
          const msg =
            'Quyền làm bài đã được chuyển sang thiết bị hoặc phiên khác. Bản nháp cục bộ trên máy này được giữ riêng và không thể gửi đè lên máy chủ.';
          setControlLock({
            kind: 'CONTROL_TRANSFERRED',
            code: 'ATTEMPT_CONTROL_TRANSFERRED',
            message: msg,
            canSelfResume: live.current?.mode === 'PRACTICE',
            mode: live.current?.mode,
            controlVersion: st.controlVersion,
            attemptId,
          });
          setError(msg);
          setSync('Quyền làm bài đã chuyển sang máy khác');
          return;
        }
        controlVersionRef.current = st.controlVersion;
      }

      anchor.current = {
        deadline: st.deadline,
        serverTime: st.serverTime,
        receivedAt: performance.now(),
      };
      if (st.status !== 'IN_PROGRESS') {
        stopped.current = true;
        if (live.current) live.current = { ...live.current, status: st.status };
        teardownRef.current?.();
        dirty.current = {};
        await deleteDraft();
        location.replace(`/${code.toLowerCase()}/results/${attemptId}`);
        return;
      }
      const leftNow = monotonicRemaining(
        st.deadline,
        st.serverTime,
        anchor.current.receivedAt,
        performance.now(),
      );
      if (leftNow > 0 && expiredRef.current) {
        expiredRef.current = false;
        setSectionExpired(false);
      }
      const cur = live.current;
      const needsFull =
        forceFull ||
        !cur ||
        cur.status !== st.status ||
        cur.revision !== st.revision ||
        !phasesEqual(cur.phase, st.phase);
      if (needsFull) {
        await refresh();
      }
    },
    [applyControlLock, attemptId, code, deleteDraft, refresh],
  );

  const resumeControl = useCallback(async () => {
    if (resumingControl) return;
    setResumingControl(true);
    setError('');
    try {
      await resumePracticeAttempt(attemptId);
      controlLockedRef.current = false;
      stopped.current = false;
      loaded.current = false;
      setBlocked(false);
      setControlLock(null);
      setTransferNotice(TRANSFER_SYNCED_NOTICE_VI);
      setReloadTick((prev) => prev + 1);
    } catch (e) {
      if (!applyControlLock(e)) {
        setError(e instanceof Error ? e.message : 'Không thể chuyển quyền tiếp tục làm bài.');
      }
    } finally {
      setResumingControl(false);
    }
  }, [applyControlLock, attemptId, resumingControl]);

  const dismissTransferNotice = useCallback(() => {
    setTransferNotice(null);
  }, []);

  useEffect(() => {
    if (nonSectioned) return;
    let active = true;
    let tornDown = false;
    authStopped.current = false;
    controlLockedRef.current = false;
    nonSectionedRef.current = false;
    loaded.current = false;
    lastHeartbeatAtRef.current = 0;
    offlineStartedAtRef.current = null;
    let autosave: ReturnType<typeof setInterval> | undefined;
    let polling: ReturnType<typeof setInterval> | undefined;

    const stopAllIntervals = () => {
      if (autosave) {
        clearInterval(autosave);
        autosave = undefined;
      }
      if (polling) {
        clearInterval(polling);
        polling = undefined;
      }
    };
    stopIntervalsRef.current = stopAllIntervals;

    const handleAsyncError = (e: unknown) => {
      if (!active || nonSectionedRef.current) return;
      if (applyControlLock(e)) {
        stopAllIntervals();
        return;
      }
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
        authStopped.current = true;
        stopped.current = true;
        setBlocked(true);
        stopAllIntervals();
      }
      if (e instanceof Error) setError(e.message);
    };

    const save = () => {
      if (
        !active ||
        nonSectionedRef.current ||
        !loaded.current ||
        authStopped.current ||
        controlLockedRef.current ||
        stopped.current
      ) {
        return;
      }
      const a = live.current;
      if (
        !a ||
        a.phase?.stage !== 'ANSWER' ||
        (!Object.keys(dirty.current).length && a.currentQuestion === position.current)
      ) {
        return;
      }
      if (savePendingRef.current) return;
      savePendingRef.current = true;
      void serialize(flush)
        .catch(handleAsyncError)
        .finally(() => {
          savePendingRef.current = false;
        });
    };

    const poll = (forceHeartbeat = false) => {
      if (
        !active ||
        nonSectionedRef.current ||
        !loaded.current ||
        authStopped.current ||
        controlLockedRef.current
      ) {
        return;
      }
      if (pollPendingRef.current) return;
      pollPendingRef.current = true;
      void serialize(async () => {
        if (nonSectionedRef.current || controlLockedRef.current) return;
        try {
          if (!stopped.current) await flush();
        } catch (err) {
          if (applyControlLock(err)) return;
          if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
            throw err;
          }
          // Still poll status even if flush failed due to network or revision conflict
        }
        if (nonSectionedRef.current || controlLockedRef.current) return;
        await pollStatus(false, forceHeartbeat);
      })
        .catch(handleAsyncError)
        .finally(() => {
          pollPendingRef.current = false;
        });
    };

    const onFullscreen = () => {
      if (nonSectionedRef.current) return;
      setFullscreen(!!document.fullscreenElement);
      if (!document.fullscreenElement) {
        sendRoomEvent('FULLSCREEN_EXIT');
        if (live.current?.phase?.stage === 'ANSWER' && !controlLockedRef.current) {
          setInterrupted(true);
        }
      }
    };
    const onVisibility = () => {
      if (nonSectionedRef.current) return;
      if (document.hidden) {
        sendRoomEvent('TAB_HIDDEN');
        save();
        if (live.current?.phase?.stage === 'ANSWER' && !controlLockedRef.current) {
          setInterrupted(true);
        }
      } else {
        save();
        poll(true);
      }
    };
    const online = () => {
      if (nonSectionedRef.current) return;
      const offlineDurationMs =
        offlineStartedAtRef.current !== null
          ? Math.max(0, Date.now() - offlineStartedAtRef.current)
          : undefined;
      offlineStartedAtRef.current = null;
      sendRoomEvent(
        'RECONNECTED',
        offlineDurationMs !== undefined ? { offlineDurationMs } : undefined,
      );
      save();
      poll(true);
    };
    const offline = () => {
      if (nonSectionedRef.current) return;
      offlineStartedAtRef.current = Date.now();
      // Preserve local draft while offline; NEVER cancel or submit on network drop
      void persist();
      if (!controlLockedRef.current) {
        setSync('Mất kết nối · đang giữ bản cục bộ');
      }
    };
    const preventClose = (e: BeforeUnloadEvent) => {
      if (
        live.current?.status === 'IN_PROGRESS' &&
        !stopped.current &&
        !nonSectionedRef.current &&
        !controlLockedRef.current
      ) {
        e.preventDefault();
        e.returnValue = '';
      }
    };

    const teardown = () => {
      if (tornDown) return;
      tornDown = true;
      active = false;
      stopAllIntervals();
      document.removeEventListener('fullscreenchange', onFullscreen);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
      window.removeEventListener('beforeunload', preventClose);
    };
    teardownRef.current = teardown;

    autosave = setInterval(save, 1500);
    // Reuse single 5s poll loop; heartbeat POST is throttled internally to every 35s
    polling = setInterval(() => poll(false), 5000);

    document.addEventListener('fullscreenchange', onFullscreen);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    window.addEventListener('beforeunload', preventClose);
    setUnsupported(!document.fullscreenEnabled);

    void (async () => {
      try {
        const me = await api<AuthMeResponse>('/auth/me');
        if (!active || nonSectionedRef.current) return;
        setCsrfToken(me.csrfToken);
        sharedDeviceRef.current = Boolean(me.sharedDevice ?? me.user?.sharedDevice);
        await refresh();
        if (active && !nonSectionedRef.current && !controlLockedRef.current) {
          lastHeartbeatAtRef.current = Date.now();
          setSync(Object.keys(dirty.current).length ? 'Đã khôi phục bản nháp' : 'Đã tải bài');
        }
      } catch (e) {
        handleAsyncError(e);
      }
    })();

    return () => {
      teardown();
      if (teardownRef.current === teardown) {
        teardownRef.current = null;
      }
      if (stopIntervalsRef.current === stopAllIntervals) {
        stopIntervalsRef.current = null;
      }
    };
  }, [
    applyControlLock,
    attemptId,
    flush,
    nonSectioned,
    persist,
    pollStatus,
    refresh,
    reloadTick,
    sendRoomEvent,
    serialize,
  ]);

  // Reactive 00:00 expiry watcher: immediately disables inputs/buttons and fires refresh
  useEffect(() => {
    if (nonSectioned || !attempt || attempt.status !== 'IN_PROGRESS') return;
    const id = setInterval(() => {
      if (authStopped.current || nonSectionedRef.current || controlLockedRef.current) return;
      const left = remaining();
      if (left === 0 && !expiredRef.current) {
        expiredRef.current = true;
        setSectionExpired(true);
        if (!pollPendingRef.current && (typeof navigator === 'undefined' || navigator.onLine)) {
          pollPendingRef.current = true;
          void serialize(async () => {
            if (nonSectionedRef.current || controlLockedRef.current) return;
            try {
              if (!stopped.current) await flush();
            } catch {
              // Ignore final flush errors right at expiry
            }
            if (nonSectionedRef.current || controlLockedRef.current) return;
            await pollStatus(true, false);
          })
            .catch(() => undefined)
            .finally(() => {
              pollPendingRef.current = false;
            });
        }
      } else if (left > 0 && expiredRef.current) {
        expiredRef.current = false;
        setSectionExpired(false);
      }
    }, 300);
    return () => clearInterval(id);
  }, [attempt, flush, nonSectioned, pollStatus, remaining, serialize]);

  const phaseKey = `${attempt?.phase?.section ?? 0}:${attempt?.phase?.stage ?? ''}`;
  useEffect(() => {
    if (nonSectioned || !fullscreen) return;
    const frame = requestAnimationFrame(() => {
      const a = live.current;
      const q = a?.paper.questions.find((question) => question.number === position.current);
      if (a?.phase?.stage === 'ANSWER' && q) {
        document.getElementById(q.id)?.scrollIntoView({ block: 'start' });
      } else {
        document.getElementById(`${code.toLowerCase()}-main`)?.scrollTo({ top: 0 });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [phaseKey, fullscreen, code, nonSectioned]);

  const answer = useCallback(
    (id: string, value: string, flagged?: boolean) => {
      const a = live.current;
      const question = a?.paper.questions.find((q) => q.id === id);
      if (
        stopped.current ||
        controlLockedRef.current ||
        advancing.current ||
        expiredRef.current ||
        !a ||
        a.phase?.stage !== 'ANSWER' ||
        !remaining() ||
        !question ||
        !validAnswer(question, value)
      ) {
        return;
      }
      const item = {
        value,
        flagged: flagged ?? dirty.current[id]?.flagged ?? a.answers[id]?.flagged ?? false,
      };
      dirty.current = { ...dirty.current, [id]: item };
      setAnswers((previous) => ({ ...previous, [id]: item }));
      setSync('Chưa lưu');
      void persist();
    },
    [persist, remaining],
  );

  const go = useCallback(
    (number: number) => {
      const q = live.current?.paper.questions.find((q) => q.number === number);
      if (!q) return;
      position.current = number;
      setCurrent(number);
      void persist();
      document.getElementById(q.id)?.scrollIntoView({ block: 'start' });
      document.getElementById(q.id)?.focus({ preventScroll: true });
    },
    [persist],
  );

  async function advance() {
    if (advancing.current || controlLockedRef.current || !live.current?.phase) return false;
    advancing.current = true;
    const expectedPhase = { ...live.current.phase };
    setBusy(true);
    setError('');
    try {
      await serialize(async () => {
        await flush();
        if (controlLockedRef.current) return;
        const a = live.current!;
        if (a.phase?.section !== expectedPhase.section || a.phase?.stage !== expectedPhase.stage) {
          throw new Error('Phần thi đã thay đổi. Kiểm tra phần hiện tại trước khi tiếp tục.');
        }
        try {
          await accept(
            await api<Attempt>(`/attempts/${attemptId}/advance`, {
              method: 'POST',
              headers: buildControlVersionHeaders(controlVersionRef.current),
              body: JSON.stringify({
                revision: a.revision,
                ...(controlVersionRef.current !== undefined
                  ? { controlVersion: controlVersionRef.current }
                  : {}),
                section: a.phase!.section,
                stage: a.phase!.stage,
                ...(a.phase!.stage === 'CHOICE' ? { branch } : {}),
              }),
            }),
          );
        } catch (err) {
          if (applyControlLock(err)) {
            return;
          }
          if (classifyAttemptLockError(err) === 'ATTEMPT_CLOSED') {
            await deleteDraft();
            location.replace(`/${code.toLowerCase()}/results/${attemptId}`);
            return;
          }
          if (err instanceof ApiError && err.status === 409) {
            await refresh();
            return;
          }
          throw err;
        }
      });
      return !controlLockedRef.current;
    } catch (e) {
      if (!applyControlLock(e)) {
        setError(e instanceof Error ? e.message : 'Không chuyển được phần.');
      }
      return false;
    } finally {
      advancing.current = false;
      setBusy(false);
    }
  }

  async function enterFullscreen() {
    if (unsupported) {
      setFullscreen(true);
      return;
    }
    try {
      await document.documentElement.requestFullscreen();
      window.scrollTo(0, 0);
    } catch {
      setError('Không mở được toàn màn hình. Bạn có thể tiếp tục luyện tập trong cửa sổ.');
    }
  }

  return {
    attempt,
    answers,
    error,
    sync,
    blocked,
    busy,
    sectionExpired,
    nonSectioned,
    controlLock,
    resumingControl,
    transferNotice,
    multiTab,
    branch,
    setBranch,
    current,
    go,
    remaining,
    advance,
    answer,
    resumeControl,
    dismissTransferNotice,
    fullscreen,
    unsupported,
    enterFullscreen,
    interrupted,
    acknowledgeInterruption: () => {
      setInterrupted(false);
      if (!fullscreen) void enterFullscreen();
    },
    continueWindowed: () => {
      setInterrupted(false);
      setFullscreen(true);
    },
  };
}

export type SectionSession = ReturnType<typeof useSectionSession>;

/** Tick consumers independently: questions and navigation do not rerender each second. */
export function useRemaining(remaining: () => number) {
  const [seconds, setSeconds] = useState(() => remaining());
  useEffect(() => {
    const id = setInterval(() => {
      const next = remaining();
      setSeconds((prev) => (prev === next ? prev : next));
    }, 250);
    return () => clearInterval(id);
  }, [remaining]);
  return seconds;
}
