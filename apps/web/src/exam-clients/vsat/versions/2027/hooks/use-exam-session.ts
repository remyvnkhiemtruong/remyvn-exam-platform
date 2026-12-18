'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, ApiError, setCsrfToken } from '@/lib/api';
import type { Attempt, AnswerMap } from '@/lib/types';
import { useExamStore } from '@/stores/exam-store';
import {
  answersEqual,
  monotonicRemaining,
  recoverDraft,
  validAnswer,
  type OfflineRecord,
} from '../../../../../../../../packages/exam-core/src/index.ts';
import { formatExamCode } from '../../../../../../../../packages/exam-config/src/index.ts';
import {
  buildControlVersionHeaders,
  classifyAttemptLockError,
  resumePracticeAttempt,
  sendAttemptHeartbeat,
  toControlLockState,
  TRANSFER_SYNCED_NOTICE_VI,
  type AttemptControlLockState,
} from '../../../../shared/attempt-lock';
import { useMultiTabGuard } from '../../../../shared/multi-tab-guard';
import {
  archiveConflictDraft,
  clearDraft,
  clearSyncedDraftOnShared,
  loadDraft,
  saveDraft,
  type VersionedOfflineRecord,
} from './offline';

export type ExamRoomCode = 'VSAT' | 'VACT' | 'HSCA' | 'THPT' | 'HSA' | 'QDA';

type AuthMeResponse = {
  csrfToken: string;
  sharedDevice?: boolean;
  user?: {
    id?: string;
    sharedDevice?: boolean;
  };
};

export function useExamSession(attemptId: string, examCode: ExamRoomCode = 'VSAT') {
  const slug = examCode.toLowerCase();
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [sync, setSync] = useState('Đang khôi phục bài...');
  const [expired, setExpired] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [resolvingConflict, setResolvingConflict] = useState(false);
  const [controlLock, setControlLock] = useState<AttemptControlLockState | null>(null);
  const [resumingControl, setResumingControl] = useState(false);
  const [transferNotice, setTransferNotice] = useState<string | null>(null);
  const [attemptUserId, setAttemptUserId] = useState('');
  const [reloadTick, setReloadTick] = useState(0);

  const revision = useRef(0);
  const controlVersionRef = useRef<number | undefined>(undefined);
  const sharedDeviceRef = useRef(false);
  const controlLockedRef = useRef(false);
  const deadlineRef = useRef('');
  const candidateIdRef = useRef('');
  const clock = useRef({ serverTime: '', receivedAt: 0 });
  const flight = useRef<Promise<boolean> | null>(null);
  const persistLoop = useRef<Promise<void> | null>(null);
  const persistPending = useRef(false);
  const mountedRef = useRef(true);
  const stopped = useRef(false);
  const submitKey = useRef<string | null>(null);
  const submittingRef = useRef(false);
  const lastExpiredTry = useRef(-Infinity);
  const preFlush5Done = useRef(false);
  const preFlush2Done = useRef(false);
  const conflictDraft = useRef<VersionedOfflineRecord | null>(null);
  const navigatingOut = useRef(false);
  const exitingRef = useRef(false);
  const offlineStartedAtRef = useRef<number | null>(null);

  const getRemaining = useCallback(() => {
    if (!deadlineRef.current || !clock.current.serverTime) return 0;
    return monotonicRemaining(
      deadlineRef.current,
      clock.current.serverTime,
      clock.current.receivedAt,
      performance.now(),
    );
  }, []);

  const applyControlLock = useCallback(
    (err: unknown): boolean => {
      const lockState = toControlLockState(err, attemptId);
      if (!lockState) return false;
      controlLockedRef.current = true;
      stopped.current = true;
      useExamStore.getState().lock();
      setConflict(false);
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
      const st = useExamStore.getState();
      if (
        typeof navigator !== 'undefined' &&
        navigator.onLine &&
        st.attempt?.status === 'IN_PROGRESS' &&
        !st.locked &&
        !controlLockedRef.current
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
          if (mountedRef.current) {
            applyControlLock(err);
          }
        });
      }
    },
    [applyControlLock, attemptId],
  );

  const multiTab = useMultiTabGuard({
    userId: attemptUserId,
    attemptId,
    enabled: ready && !expired && !controlLock && Boolean(attemptUserId),
    onDuplicateDetected: (st) => {
      sendRoomEvent('MULTI_TAB_DETECTED', { activeTabCount: st.activeTabCount });
    },
  });

  const clearCurrentDraft = useCallback(
    async (ownerId?: string) => {
      const uid =
        ownerId || candidateIdRef.current || useExamStore.getState().attempt?.candidate.id;
      if (!uid) return;
      if (persistLoop.current) {
        await persistLoop.current.catch(() => undefined);
      }
      await clearDraft(uid, attemptId, { sharedDevice: sharedDeviceRef.current }).catch(
        () => undefined,
      );
    },
    [attemptId],
  );

  const navigateToResults = useCallback(() => {
    if (!mountedRef.current || navigatingOut.current) return;
    navigatingOut.current = true;
    const target = `/${slug}/results/${attemptId}`;
    if (
      typeof window !== 'undefined' &&
      (window.history.state as { examRoomGuard?: boolean } | null)?.examRoomGuard
    ) {
      let done = false;
      const go = () => {
        if (done) return;
        done = true;
        window.removeEventListener('popstate', go);
        router.replace(target);
      };
      window.addEventListener('popstate', go, { once: true });
      window.history.back();
      window.setTimeout(go, 150);
    } else {
      router.replace(target);
    }
  }, [attemptId, router, slug]);

  const exitNonInProgress = useCallback(
    async (ownerId?: string) => {
      if (!mountedRef.current) return;
      exitingRef.current = true;
      stopped.current = true;
      useExamStore.getState().lock();
      await clearCurrentDraft(ownerId);
      if (!mountedRef.current) return;
      navigateToResults();
    },
    [clearCurrentDraft, navigateToResults],
  );

  const persist = useCallback((): Promise<void> => {
    const state = useExamStore.getState();
    if (
      !mountedRef.current ||
      !state.attempt ||
      stopped.current ||
      state.locked ||
      controlLockedRef.current
    ) {
      return Promise.resolve();
    }
    persistPending.current = true;
    if (persistLoop.current) return persistLoop.current;
    const run = (async () => {
      while (persistPending.current) {
        persistPending.current = false;
        const snap = useExamStore.getState();
        if (
          !mountedRef.current ||
          !snap.attempt ||
          stopped.current ||
          snap.locked ||
          controlLockedRef.current
        ) {
          break;
        }
        const dirtyIds = [...snap.dirty];
        // On shared computers, clear the local draft immediately once all answers are synced
        if (sharedDeviceRef.current && dirtyIds.length === 0) {
          await clearSyncedDraftOnShared(snap.attempt.candidate.id, snap.attempt.id, false, {
            sharedDevice: true,
          }).catch(() => undefined);
          continue;
        }
        const record: VersionedOfflineRecord = {
          attemptId: snap.attempt.id,
          ownerId: snap.attempt.candidate.id,
          serverRevision: revision.current,
          ...(controlVersionRef.current !== undefined
            ? { controlVersion: controlVersionRef.current }
            : {}),
          answers: snap.answers,
          dirtyIds,
          currentQuestion: snap.current,
          updatedAt: Date.now(),
        };
        try {
          await saveDraft(record, { sharedDevice: sharedDeviceRef.current });
        } catch {
          if (mountedRef.current && !stopped.current && !submittingRef.current) {
            setError('Không lưu được bản cục bộ. Vui lòng giữ kết nối và thử lưu ngay.');
          }
          break;
        }
      }
    })().finally(() => {
      persistLoop.current = null;
    });
    persistLoop.current = run;
    return run;
  }, []);

  const flush = useCallback(async (): Promise<boolean> => {
    while (flight.current) {
      try {
        await flight.current;
      } catch {
        // Never allow a prior failed autosave to block subsequent flush/submit attempts
      }
    }
    if (!mountedRef.current || navigatingOut.current || exitingRef.current) return false;
    if (controlLockedRef.current) {
      return false;
    }
    if (stopped.current) {
      throw new Error('Đã dừng đồng bộ do xung đột. Bản nháp cục bộ được giữ lại.');
    }
    const state = useExamStore.getState();
    if (!state.attempt || state.attempt.id !== attemptId) return false;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      if (mountedRef.current) setSync('Mất kết nối · đang giữ bản cục bộ');
      throw new Error('Chưa có kết nối mạng.');
    }
    const dirtyIds = [...state.dirty];
    if (!dirtyIds.length) {
      if (mountedRef.current) setSync('Đã lưu trên máy chủ');
      if (sharedDeviceRef.current) {
        await clearSyncedDraftOnShared(state.attempt.candidate.id, state.attempt.id, false, {
          sharedDevice: true,
        }).catch(() => undefined);
      }
      return true;
    }

    const job = (async (): Promise<boolean> => {
      if (mountedRef.current) setSync('Đang lưu...');
      try {
        const CHUNK_SIZE = 40;
        for (let offset = 0; offset < dirtyIds.length; offset += CHUNK_SIZE) {
          if (
            !mountedRef.current ||
            navigatingOut.current ||
            exitingRef.current ||
            controlLockedRef.current
          ) {
            return false;
          }
          const sliceIds = dirtyIds.slice(offset, offset + CHUNK_SIZE);
          const latestStore = useExamStore.getState();
          if (!latestStore.attempt || latestStore.attempt.id !== attemptId) return false;
          const changes: AnswerMap = Object.fromEntries(
            sliceIds
              .filter((id) => latestStore.answers[id])
              .map((id) => [id, latestStore.answers[id]!]),
          );
          if (!Object.keys(changes).length) continue;

          try {
            const response = await api<{
              revision: number;
              controlVersion?: number;
              serverTime: string;
            }>(`/attempts/${attemptId}/answers`, {
              method: 'PATCH',
              headers: buildControlVersionHeaders(controlVersionRef.current),
              body: JSON.stringify({
                baseRevision: revision.current,
                ...(controlVersionRef.current !== undefined
                  ? { controlVersion: controlVersionRef.current }
                  : {}),
                changes,
                currentQuestion: latestStore.current,
              }),
            });
            if (!mountedRef.current) return false;
            revision.current = response.revision;
            if (typeof response.controlVersion === 'number' && response.controlVersion > 0) {
              controlVersionRef.current = response.controlVersion;
            }
            clock.current = { serverTime: response.serverTime, receivedAt: performance.now() };
            useExamStore.getState().acknowledge(changes);
            await persist().catch(() => undefined);
          } catch (e) {
            if (!mountedRef.current) return false;
            // Control transferred or locked on another device: lock immediately, keep local draft, NEVER offer force-overwrite!
            if (applyControlLock(e)) {
              return false;
            }
            const lockKind = classifyAttemptLockError(e);
            if (lockKind === 'ATTEMPT_CLOSED') {
              await exitNonInProgress();
              return false;
            }
            if (e instanceof ApiError && e.status === 409) {
              let latest: Attempt;
              try {
                latest = await api<Attempt>(`/attempts/${attemptId}`, {
                  headers: buildControlVersionHeaders(controlVersionRef.current),
                });
              } catch (fetchErr) {
                if (!mountedRef.current) return false;
                if (applyControlLock(fetchErr)) return false;
                throw fetchErr;
              }
              if (!mountedRef.current) return false;
              if (latest.status !== 'IN_PROGRESS') {
                await exitNonInProgress(latest.candidate.id);
                return false;
              }
              const allMatched = Object.entries(changes).every(([id, sent]) =>
                answersEqual(latest.answers[id] ?? { value: null, flagged: false }, sent),
              );
              if (allMatched) {
                revision.current = latest.revision;
                if (typeof latest.controlVersion === 'number' && latest.controlVersion > 0) {
                  controlVersionRef.current = latest.controlVersion;
                }
                deadlineRef.current = latest.deadline;
                clock.current = { serverTime: latest.serverTime, receivedAt: performance.now() };
                useExamStore.getState().acknowledge(changes);
                await persist().catch(() => undefined);
                continue;
              }

              // Genuine same-device revision divergence (e.g. multiple tabs): archive local draft safely
              const snap = useExamStore.getState();
              const localRecord: VersionedOfflineRecord = {
                attemptId: latest.id,
                ownerId: latest.candidate.id,
                serverRevision: revision.current,
                ...(controlVersionRef.current !== undefined
                  ? { controlVersion: controlVersionRef.current }
                  : {}),
                answers: snap.answers,
                dirtyIds: [...snap.dirty],
                currentQuestion: snap.current,
                updatedAt: Date.now(),
              };
              conflictDraft.current = localRecord;
              if (!mountedRef.current) return false;
              await archiveConflictDraft(latest.candidate.id, latest.id, localRecord, {
                sharedDevice: sharedDeviceRef.current,
              }).catch(() => undefined);
              if (!mountedRef.current) return false;
              stopped.current = true;
              useExamStore.getState().lock();
              setConflict(true);
              setError(
                'Bài thi đã thay đổi trên một cửa sổ khác. Bản nháp cục bộ đã được lưu dự phòng — chọn tải lại bản trên máy chủ hoặc gửi đè bản nháp cục bộ.',
              );
              setSync('Xung đột phiên · chờ bạn chọn hướng xử lý');
              throw e;
            }
            throw e;
          }
        }
        if (!mountedRef.current || navigatingOut.current || exitingRef.current) return false;
        setError('');
        const remainingDirty = useExamStore.getState().dirty.size;
        setSync(remainingDirty ? 'Còn thay đổi chưa đồng bộ' : 'Đã lưu trên máy chủ');
        if (sharedDeviceRef.current && remainingDirty === 0 && candidateIdRef.current) {
          await clearSyncedDraftOnShared(candidateIdRef.current, attemptId, false, {
            sharedDevice: true,
          }).catch(() => undefined);
        }
        return true;
      } catch (e) {
        if (!mountedRef.current) return false;
        if (applyControlLock(e)) return false;
        if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
          stopped.current = true;
          useExamStore.getState().lock();
          setConflict(false);
          setError(e.message);
        }
        if (!(e instanceof ApiError && e.status === 409) && !controlLockedRef.current) {
          setSync('Chưa đồng bộ · bản nháp cục bộ được giữ');
        }
        throw e;
      }
    })();

    flight.current = job;
    try {
      return await job;
    } finally {
      flight.current = null;
    }
  }, [applyControlLock, attemptId, exitNonInProgress, persist]);

  const syncClock = useCallback(async () => {
    if (
      !mountedRef.current ||
      navigatingOut.current ||
      exitingRef.current ||
      submittingRef.current ||
      controlLockedRef.current
    ) {
      return;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    try {
      const st = await sendAttemptHeartbeat(attemptId, {
        controlVersion: controlVersionRef.current,
        tabVisible: typeof document !== 'undefined' ? !document.hidden : true,
      });
      if (
        !mountedRef.current ||
        navigatingOut.current ||
        exitingRef.current ||
        submittingRef.current
      ) {
        return;
      }
      if (typeof st.controlVersion === 'number' && st.controlVersion > 0) {
        if (
          controlVersionRef.current !== undefined &&
          st.controlVersion > controlVersionRef.current
        ) {
          controlLockedRef.current = true;
          stopped.current = true;
          useExamStore.getState().lock();
          setConflict(false);
          setControlLock({
            kind: 'CONTROL_TRANSFERRED',
            code: 'ATTEMPT_CONTROL_TRANSFERRED',
            message:
              'Quyền làm bài đã được chuyển sang thiết bị hoặc phiên khác. Bản nháp cục bộ trên máy này được giữ riêng và không thể gửi đè lên máy chủ.',
            canSelfResume: useExamStore.getState().attempt?.mode === 'PRACTICE',
            mode: useExamStore.getState().attempt?.mode,
            controlVersion: st.controlVersion,
            attemptId,
          });
          setError(
            'Quyền làm bài đã được chuyển sang thiết bị hoặc phiên khác. Bản nháp cục bộ trên máy này được giữ riêng và không thể gửi đè lên máy chủ.',
          );
          setSync('Quyền làm bài đã chuyển sang máy khác');
          return;
        }
        controlVersionRef.current = st.controlVersion;
      }
      clock.current = { serverTime: st.serverTime, receivedAt: performance.now() };
      deadlineRef.current = st.deadline;
      if (st.status !== 'IN_PROGRESS') {
        await exitNonInProgress();
        return;
      }
      const left = monotonicRemaining(
        st.deadline,
        st.serverTime,
        clock.current.receivedAt,
        performance.now(),
      );
      if (left > 5) {
        preFlush5Done.current = false;
        preFlush2Done.current = false;
      }
      if (left > 0) {
        setExpired(false);
        if (!stopped.current && !controlLockedRef.current) {
          useExamStore.getState().unlock();
        }
      }
    } catch (e) {
      if (!mountedRef.current) return;
      if (applyControlLock(e)) return;
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
        stopped.current = true;
        useExamStore.getState().lock();
        setError(e.message);
      }
    }
  }, [applyControlLock, attemptId, exitNonInProgress]);

  const resolveUseServer = useCallback(async () => {
    if (resolvingConflict || !mountedRef.current || controlLockedRef.current) return;
    setResolvingConflict(true);
    setError('');
    try {
      const latest = await api<Attempt>(`/attempts/${attemptId}`, {
        headers: buildControlVersionHeaders(controlVersionRef.current),
      });
      if (!mountedRef.current) return;
      if (latest.status !== 'IN_PROGRESS') {
        await exitNonInProgress(latest.candidate.id);
        return;
      }
      revision.current = latest.revision;
      if (typeof latest.controlVersion === 'number' && latest.controlVersion > 0) {
        controlVersionRef.current = latest.controlVersion;
      }
      deadlineRef.current = latest.deadline;
      candidateIdRef.current = latest.candidate.id;
      clock.current = { serverTime: latest.serverTime, receivedAt: performance.now() };
      conflictDraft.current = null;
      await clearCurrentDraft(latest.candidate.id);
      if (!mountedRef.current) return;
      stopped.current = false;
      setConflict(false);
      useExamStore.getState().initialize(latest, latest.answers, [], latest.currentQuestion);
      setExpired(getRemaining() === 0);
      setSync('Đã tải lại bản trên máy chủ');
    } catch (e) {
      if (!mountedRef.current) return;
      if (applyControlLock(e)) return;
      setError(e instanceof Error ? e.message : 'Không thể tải lại bài từ máy chủ.');
    } finally {
      if (mountedRef.current) setResolvingConflict(false);
    }
  }, [
    applyControlLock,
    attemptId,
    clearCurrentDraft,
    exitNonInProgress,
    getRemaining,
    resolvingConflict,
  ]);

  const resolveForceLocal = useCallback(async () => {
    if (resolvingConflict || !mountedRef.current || controlLockedRef.current) return;
    setResolvingConflict(true);
    setError('');
    try {
      const latest = await api<Attempt>(`/attempts/${attemptId}`, {
        headers: buildControlVersionHeaders(controlVersionRef.current),
      });
      if (!mountedRef.current) return;
      if (latest.status !== 'IN_PROGRESS') {
        await exitNonInProgress(latest.candidate.id);
        return;
      }
      // Never force-overwrite across a controlVersion boundary (device transfer)
      if (
        controlVersionRef.current !== undefined &&
        typeof latest.controlVersion === 'number' &&
        latest.controlVersion > controlVersionRef.current
      ) {
        controlLockedRef.current = true;
        stopped.current = true;
        useExamStore.getState().lock();
        setConflict(false);
        setControlLock({
          kind: 'CONTROL_TRANSFERRED',
          code: 'ATTEMPT_CONTROL_TRANSFERRED',
          message:
            'Quyền làm bài đã được chuyển sang thiết bị hoặc phiên khác. Không thể gửi đè bản nháp cục bộ.',
          canSelfResume: latest.mode === 'PRACTICE',
          mode: latest.mode,
          controlVersion: latest.controlVersion,
          attemptId: latest.id,
        });
        setError(
          'Quyền làm bài đã được chuyển sang thiết bị hoặc phiên khác. Không thể gửi đè bản nháp cục bộ.',
        );
        return;
      }

      const storeSnap = useExamStore.getState();
      const source = conflictDraft.current;
      const localAnswersMap = source?.answers ?? storeSnap.answers;
      const candidateIds = source?.dirtyIds.length
        ? source.dirtyIds
        : storeSnap.dirty.size > 0
          ? [...storeSnap.dirty]
          : Object.keys(localAnswersMap);

      const mergedAnswers: AnswerMap = { ...latest.answers };
      const validDirtyIds: string[] = [];
      for (const id of candidateIds) {
        const q = latest.paper.questions.find((item) => item.id === id);
        const localAns = localAnswersMap[id];
        if (!q || !localAns || typeof localAns.flagged !== 'boolean') continue;
        if (!validAnswer(q, localAns.value)) continue;
        const remoteAns = latest.answers[id] ?? { value: null, flagged: false };
        if (!answersEqual(localAns, remoteAns)) {
          mergedAnswers[id] = localAns;
          validDirtyIds.push(id);
        }
      }

      const desiredPos = source?.currentQuestion ?? storeSnap.current;
      const currentQ = latest.paper.questions.some((q) => q.number === desiredPos)
        ? desiredPos
        : latest.currentQuestion;

      revision.current = latest.revision;
      if (typeof latest.controlVersion === 'number' && latest.controlVersion > 0) {
        controlVersionRef.current = latest.controlVersion;
      }
      deadlineRef.current = latest.deadline;
      candidateIdRef.current = latest.candidate.id;
      clock.current = { serverTime: latest.serverTime, receivedAt: performance.now() };
      conflictDraft.current = null;
      stopped.current = false;
      setConflict(false);
      useExamStore.getState().initialize(latest, mergedAnswers, validDirtyIds, currentQ);
      setExpired(getRemaining() === 0);
      await persist().catch(() => undefined);
      if (!mountedRef.current) return;
      if (validDirtyIds.length > 0) {
        await flush();
      } else {
        setSync('Đã đồng bộ với máy chủ');
      }
    } catch (e) {
      if (!mountedRef.current) return;
      if (applyControlLock(e)) return;
      setError(e instanceof Error ? e.message : 'Không thể gửi đè bản nháp cục bộ.');
    } finally {
      if (mountedRef.current) setResolvingConflict(false);
    }
  }, [
    applyControlLock,
    attemptId,
    exitNonInProgress,
    flush,
    getRemaining,
    persist,
    resolvingConflict,
  ]);

  const resumeControl = useCallback(async () => {
    if (resumingControl || !mountedRef.current) return;
    setResumingControl(true);
    setError('');
    try {
      await resumePracticeAttempt(attemptId);
      if (!mountedRef.current) return;
      controlLockedRef.current = false;
      setControlLock(null);
      setTransferNotice(TRANSFER_SYNCED_NOTICE_VI);
      setReloadTick((prev) => prev + 1);
    } catch (e) {
      if (!mountedRef.current) return;
      if (!applyControlLock(e)) {
        setError(e instanceof Error ? e.message : 'Không thể chuyển quyền tiếp tục làm bài.');
      }
    } finally {
      if (mountedRef.current) setResumingControl(false);
    }
  }, [applyControlLock, attemptId, resumingControl]);

  const dismissTransferNotice = useCallback(() => {
    setTransferNotice(null);
  }, []);

  useEffect(() => {
    let active = true;
    mountedRef.current = true;
    // Reset all state & refs when switching attempts or resuming control
    useExamStore.getState().reset();
    revision.current = 0;
    controlVersionRef.current = undefined;
    sharedDeviceRef.current = false;
    controlLockedRef.current = false;
    deadlineRef.current = '';
    candidateIdRef.current = '';
    clock.current = { serverTime: '', receivedAt: 0 };
    flight.current = null;
    persistLoop.current = null;
    persistPending.current = false;
    stopped.current = false;
    submitKey.current = null;
    submittingRef.current = false;
    lastExpiredTry.current = -Infinity;
    preFlush5Done.current = false;
    preFlush2Done.current = false;
    conflictDraft.current = null;
    navigatingOut.current = false;
    exitingRef.current = false;
    offlineStartedAtRef.current = null;

    setReady(false);
    setError('');
    setSync('Đang khôi phục bài...');
    setExpired(false);
    setSubmitting(false);
    setConflict(false);
    setResolvingConflict(false);
    setControlLock(null);
    setAttemptUserId('');

    void (async () => {
      try {
        const me = await api<AuthMeResponse>('/auth/me');
        if (!active || !mountedRef.current) return;
        setCsrfToken(me.csrfToken);
        const meShared = Boolean(me.sharedDevice ?? me.user?.sharedDevice);
        sharedDeviceRef.current = meShared;

        const attempt = await api<Attempt>(`/attempts/${attemptId}`);
        if (!active || !mountedRef.current) return;
        if (attempt.exam.typeCode !== examCode) {
          throw new Error(
            `Bài thi không thuộc phòng ${formatExamCode(examCode)}. Vui lòng quay lại lịch sử bài làm.`,
          );
        }
        candidateIdRef.current = attempt.candidate.id;
        setAttemptUserId(attempt.candidate.id);
        sharedDeviceRef.current = Boolean(
          attempt.sharedDevice ?? meShared ?? attempt.candidate.sharedDevice,
        );
        if (typeof attempt.controlVersion === 'number' && attempt.controlVersion > 0) {
          controlVersionRef.current = attempt.controlVersion;
        }

        if (attempt.status !== 'IN_PROGRESS') {
          await clearDraft(attempt.candidate.id, attempt.id, {
            sharedDevice: sharedDeviceRef.current,
          }).catch(() => undefined);
          if (!active || !mountedRef.current) return;
          navigateToResults();
          return;
        }

        if (attempt.transferNotice?.transferred || attempt.transferNotice?.syncedOnlyNotice) {
          setTransferNotice(TRANSFER_SYNCED_NOTICE_VI);
        }

        revision.current = attempt.revision;
        deadlineRef.current = attempt.deadline;
        clock.current = { serverTime: attempt.serverTime, receivedAt: performance.now() };

        let draft: VersionedOfflineRecord | undefined;
        try {
          draft = await loadDraft(attempt.candidate.id, attempt.id, {
            sharedDevice: sharedDeviceRef.current,
          });
        } catch {
          if (active && mountedRef.current) {
            setError('Trình duyệt không cho lưu cục bộ. Giữ kết nối mạng và không đóng trang.');
          }
        }
        if (!active || !mountedRef.current) return;

        // If the local draft came from an older controlVersion (pre-transfer), archive it safely
        // and resume from authoritative server-synced state without overwriting the newer control session.
        let draftForRecovery: OfflineRecord | undefined = draft;
        if (
          draft &&
          typeof draft.controlVersion === 'number' &&
          typeof attempt.controlVersion === 'number' &&
          draft.controlVersion < attempt.controlVersion
        ) {
          if (draft.dirtyIds.length > 0) {
            await archiveConflictDraft(attempt.candidate.id, attempt.id, draft, {
              sharedDevice: sharedDeviceRef.current,
            }).catch(() => undefined);
            if (!active || !mountedRef.current) return;
          }
          await clearDraft(attempt.candidate.id, attempt.id, {
            sharedDevice: sharedDeviceRef.current,
            clearAudioPlays: false,
          }).catch(() => undefined);
          if (!active || !mountedRef.current) return;
          draftForRecovery = undefined;
          setTransferNotice(TRANSFER_SYNCED_NOTICE_VI);
        }

        const recovered = recoverDraft(attempt, draftForRecovery);
        if (recovered.conflict) {
          if (draftForRecovery) {
            conflictDraft.current = draft ?? draftForRecovery;
            await archiveConflictDraft(
              attempt.candidate.id,
              attempt.id,
              draft ?? draftForRecovery,
              {
                sharedDevice: sharedDeviceRef.current,
              },
            ).catch(() => undefined);
            if (!active || !mountedRef.current) return;
          }
          stopped.current = true;
          setConflict(true);
          setError(
            'Có bản nháp chưa đồng bộ từ phiên bản cũ. Bản nháp cục bộ đã được lưu dự phòng — chọn tải lại bản trên máy chủ hoặc gửi đè bản nháp cục bộ.',
          );
        } else if (sharedDeviceRef.current && recovered.dirtyIds.length === 0) {
          await clearSyncedDraftOnShared(attempt.candidate.id, attempt.id, false, {
            sharedDevice: true,
          }).catch(() => undefined);
          if (!active || !mountedRef.current) return;
        }

        useExamStore
          .getState()
          .initialize(attempt, recovered.answers, recovered.dirtyIds, recovered.currentQuestion);
        if (stopped.current) useExamStore.getState().lock();
        const initialLeft = monotonicRemaining(
          attempt.deadline,
          clock.current.serverTime,
          clock.current.receivedAt,
          performance.now(),
        );
        setExpired(initialLeft === 0);
        setSync(
          recovered.conflict
            ? 'Xung đột bản nháp · chờ bạn chọn hướng xử lý'
            : recovered.dirtyIds.length
              ? 'Đã khôi phục bản nháp cục bộ'
              : 'Đã khôi phục bài từ máy chủ',
        );
        setReady(true);
      } catch (e) {
        if (active && mountedRef.current) {
          if (!applyControlLock(e)) {
            setError(e instanceof Error ? e.message : 'Không tải được bài thi.');
          }
        }
      }
    })();

    return () => {
      active = false;
      mountedRef.current = false;
      stopped.current = true;
      navigatingOut.current = true;
      exitingRef.current = true;
      useExamStore.getState().reset();
    };
  }, [applyControlLock, attemptId, examCode, navigateToResults, reloadTick]);

  useEffect(() => {
    if (!ready) return;

    // Immediately flush recovered dirty draft upon becoming ready
    if (!stopped.current && !controlLockedRef.current && useExamStore.getState().dirty.size > 0) {
      void flush().catch(() => undefined);
    }

    let debounceTimer: ReturnType<typeof setTimeout> | undefined;
    let maxWaitTimer: ReturnType<typeof setTimeout> | undefined;
    let scrollPersistTimer: ReturnType<typeof setTimeout> | undefined;

    const triggerFlush = () => {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = undefined;
      }
      if (maxWaitTimer) {
        clearTimeout(maxWaitTimer);
        maxWaitTimer = undefined;
      }
      if (!controlLockedRef.current) {
        void flush().catch(() => undefined);
      }
    };

    const unsub = useExamStore.subscribe((state, previous) => {
      if (controlLockedRef.current) return;
      if (state.epoch !== previous.epoch) {
        void persist().catch(() => undefined);
        // Detect speaking audio URL saves (flush immediately) vs long essay typing (gentler debounce)
        let isLongEssayEdit = false;
        let isAudioUploadEdit = false;
        if (state.attempt) {
          for (const id of state.dirty) {
            if (state.answers[id] !== previous.answers[id]) {
              const q = state.attempt.paper.questions.find((item) => item.id === id);
              const val = state.answers[id]?.value;
              if (
                q?.input?.kind === 'AUDIO' &&
                typeof val === 'string' &&
                val.length > 0 &&
                val !== previous.answers[id]?.value
              ) {
                isAudioUploadEdit = true;
                break;
              }
              if (
                q?.kind === 'ESSAY' &&
                q.input?.kind !== 'AUDIO' &&
                typeof val === 'string' &&
                val.length > 0
              ) {
                isLongEssayEdit = true;
              }
            }
          }
        }
        if (isAudioUploadEdit) {
          if (debounceTimer) clearTimeout(debounceTimer);
          debounceTimer = setTimeout(triggerFlush, 0);
        } else {
          const trailingMs = isLongEssayEdit ? 2500 : 800;
          if (debounceTimer) clearTimeout(debounceTimer);
          debounceTimer = setTimeout(triggerFlush, trailingMs);
          if (!maxWaitTimer) {
            maxWaitTimer = setTimeout(triggerFlush, 3000);
          }
        }
      } else if (state.current !== previous.current) {
        if (scrollPersistTimer) clearTimeout(scrollPersistTimer);
        scrollPersistTimer = setTimeout(() => {
          scrollPersistTimer = undefined;
          void persist().catch(() => undefined);
        }, 500);
      }
    });

    const retry = setInterval(() => {
      if (!stopped.current && !controlLockedRef.current && useExamStore.getState().dirty.size) {
        void flush().catch(() => undefined);
      }
    }, 10000);

    // Reuse existing 45s heartbeat loop (no duplicate polling intervals)
    const heartbeat = setInterval(() => {
      if (!document.hidden && !stopped.current && !controlLockedRef.current) {
        void syncClock();
      }
    }, 45000);

    const onOnline = () => {
      const offlineDurationMs =
        offlineStartedAtRef.current !== null
          ? Math.max(0, Date.now() - offlineStartedAtRef.current)
          : undefined;
      offlineStartedAtRef.current = null;
      if (!controlLockedRef.current) {
        sendRoomEvent(
          'RECONNECTED',
          offlineDurationMs !== undefined ? { offlineDurationMs } : undefined,
        );
      }
      void (async () => {
        if (
          !stopped.current &&
          !controlLockedRef.current &&
          useExamStore.getState().dirty.size > 0
        ) {
          const stillActive = await flush().catch(() => true);
          if (!stillActive) return;
        }
        if (!mountedRef.current || controlLockedRef.current) return;
        await syncClock();
      })();
    };
    const onOffline = () => {
      offlineStartedAtRef.current = Date.now();
      // Preserve local draft while offline; NEVER auto-submit on network drop!
      void persist().catch(() => undefined);
      if (mountedRef.current && !controlLockedRef.current) {
        setSync('Mất kết nối · đang giữ bản cục bộ');
      }
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    const onUnload = (e: BeforeUnloadEvent) => {
      const st = useExamStore.getState();
      if (
        st.attempt?.status === 'IN_PROGRESS' &&
        !st.locked &&
        !submittingRef.current &&
        !controlLockedRef.current
      ) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onUnload);

    const onVisibility = () => {
      if (document.hidden) {
        sendRoomEvent('TAB_HIDDEN');
        void persist().catch(() => undefined);
        if (
          !stopped.current &&
          !controlLockedRef.current &&
          useExamStore.getState().dirty.size > 0
        ) {
          void flush().catch(() => undefined);
        }
      } else {
        void (async () => {
          if (
            !stopped.current &&
            !controlLockedRef.current &&
            useExamStore.getState().dirty.size > 0
          ) {
            const stillActive = await flush().catch(() => true);
            if (!stillActive) return;
          }
          if (!mountedRef.current || controlLockedRef.current) return;
          await syncClock();
        })();
      }
    };
    const onPageHide = () => {
      void persist().catch(() => undefined);
      if (!stopped.current && !controlLockedRef.current && useExamStore.getState().dirty.size > 0) {
        void flush().catch(() => undefined);
      }
    };
    const onBlur = () => sendRoomEvent('BLUR');
    const onFullscreen = () => {
      if (!document.fullscreenElement) sendRoomEvent('FULLSCREEN_EXIT');
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('blur', onBlur);
    document.addEventListener('fullscreenchange', onFullscreen);

    return () => {
      unsub();
      if (debounceTimer) clearTimeout(debounceTimer);
      if (maxWaitTimer) clearTimeout(maxWaitTimer);
      if (scrollPersistTimer) clearTimeout(scrollPersistTimer);
      clearInterval(retry);
      clearInterval(heartbeat);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('beforeunload', onUnload);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('fullscreenchange', onFullscreen);
    };
  }, [ready, attemptId, flush, persist, sendRoomEvent, syncClock]);

  const submit = useCallback(
    async (isExpired = false) => {
      if (submittingRef.current || !mountedRef.current || controlLockedRef.current) return;
      submittingRef.current = true;
      setSubmitting(true);
      setError('');
      try {
        if (stopped.current && !isExpired) {
          throw new Error('Chưa thể xác nhận bài do xung đột phiên. Bản nháp vẫn được giữ.');
        }
        if (!isExpired) {
          await persist().catch(() => undefined);
          if (!mountedRef.current || controlLockedRef.current) {
            if (mountedRef.current) setSubmitting(false);
            submittingRef.current = false;
            return;
          }
          const okFirst = await flush();
          if (!okFirst || !mountedRef.current || controlLockedRef.current) {
            if (mountedRef.current) setSubmitting(false);
            submittingRef.current = false;
            return;
          }
          if (useExamStore.getState().dirty.size) {
            const okSecond = await flush();
            if (!okSecond || !mountedRef.current || controlLockedRef.current) {
              if (mountedRef.current) setSubmitting(false);
              submittingRef.current = false;
              return;
            }
          }
          if (useExamStore.getState().dirty.size) {
            throw new Error('Bài còn thay đổi chưa lưu. Vui lòng thử lại.');
          }
        } else if (!stopped.current) {
          await persist().catch(() => undefined);
          if (
            !mountedRef.current ||
            exitingRef.current ||
            navigatingOut.current ||
            controlLockedRef.current
          ) {
            if (mountedRef.current) setSubmitting(false);
            submittingRef.current = false;
            return;
          }
          if (useExamStore.getState().dirty.size) {
            await Promise.race([
              flush(),
              new Promise((resolve) => setTimeout(resolve, 2500)),
            ]).catch(() => undefined);
            if (
              !mountedRef.current ||
              exitingRef.current ||
              navigatingOut.current ||
              controlLockedRef.current
            ) {
              if (mountedRef.current) setSubmitting(false);
              submittingRef.current = false;
              return;
            }
          }
        }
        submitKey.current ??= crypto.randomUUID();
        await api(`/attempts/${attemptId}/submit`, {
          method: 'POST',
          headers: buildControlVersionHeaders(controlVersionRef.current),
          body: JSON.stringify({
            idempotencyKey: submitKey.current,
            ...(controlVersionRef.current !== undefined
              ? { controlVersion: controlVersionRef.current }
              : {}),
          }),
        });
        if (!mountedRef.current) return;
        await exitNonInProgress();
        return;
      } catch (e) {
        if (!mountedRef.current) return;
        if (applyControlLock(e)) {
          setSubmitting(false);
          submittingRef.current = false;
          return;
        }
        if (classifyAttemptLockError(e) === 'ATTEMPT_CLOSED') {
          await exitNonInProgress();
          return;
        }
        if (e instanceof ApiError && e.status === 409) {
          try {
            const latest = await api<Attempt>(`/attempts/${attemptId}`, {
              headers: buildControlVersionHeaders(controlVersionRef.current),
            });
            if (!mountedRef.current) return;
            if (latest.status !== 'IN_PROGRESS') {
              await exitNonInProgress(latest.candidate.id);
              return;
            }
          } catch (innerErr) {
            if (mountedRef.current && applyControlLock(innerErr)) {
              setSubmitting(false);
              submittingRef.current = false;
              return;
            }
          }
        }
        if (!mountedRef.current) return;
        setError(
          e instanceof Error ? e.message : 'Chưa nhận được xác nhận nộp bài. Vui lòng thử lại.',
        );
        setSubmitting(false);
        submittingRef.current = false;
      }
    },
    [applyControlLock, attemptId, exitNonInProgress, flush, persist],
  );

  useEffect(() => {
    if (!ready) return;
    const tick = () => {
      if (controlLockedRef.current) return;
      const left = getRemaining();
      // Proactive pre-expiry flushes at <= 5s and <= 2s before deadline hits 0
      if (left <= 5 && left > 2 && !preFlush5Done.current) {
        preFlush5Done.current = true;
        if (!stopped.current && useExamStore.getState().dirty.size > 0) {
          void flush().catch(() => undefined);
        }
      }
      if (left <= 2 && left > 0 && !preFlush2Done.current) {
        preFlush2Done.current = true;
        if (!stopped.current && useExamStore.getState().dirty.size > 0) {
          void flush().catch(() => undefined);
        }
      }
      if (left === 0) {
        setExpired(true);
        useExamStore.getState().lock();
        if (
          !controlLockedRef.current &&
          (typeof navigator === 'undefined' || navigator.onLine) &&
          performance.now() - lastExpiredTry.current > 10000
        ) {
          lastExpiredTry.current = performance.now();
          void submit(true);
        }
      }
    };
    tick();
    const timer = setInterval(tick, 500);
    return () => clearInterval(timer);
  }, [ready, flush, getRemaining, submit]);

  return {
    ready,
    error,
    sync,
    expired,
    getRemaining,
    submitting,
    conflict,
    resolvingConflict,
    controlLock,
    resumingControl,
    transferNotice,
    multiTab,
    flush,
    submit,
    resolveUseServer,
    resolveForceLocal,
    resumeControl,
    dismissTransferNotice,
  };
}
