'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, ApiError, setCsrfToken } from '@/lib/api';
import type { Attempt, AnswerMap, AttemptStatus, SectionPhase } from '@/lib/types';
import { useExamStore } from '@/stores/exam-store';
import {
  answersEqual,
  monotonicRemaining,
  recoverDraft,
  validAnswer,
  type OfflineRecord,
} from '../../../../../../../../packages/exam-core/src/index.ts';
import { formatExamCode } from '../../../../../../../../packages/exam-config/src/index.ts';
import { archiveConflictDraft, clearDraft, loadDraft, saveDraft } from './offline';

export type ExamRoomCode = 'VSAT' | 'VACT' | 'HSCA' | 'THPT' | 'HSA' | 'QDA';

type AttemptStatusResponse = {
  id: string;
  status: AttemptStatus;
  revision: number;
  serverTime: string;
  deadline: string;
  phase: SectionPhase | null;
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

  const revision = useRef(0);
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
  const conflictDraft = useRef<OfflineRecord | null>(null);
  const navigatingOut = useRef(false);
  const exitingRef = useRef(false);

  const getRemaining = useCallback(() => {
    if (!deadlineRef.current || !clock.current.serverTime) return 0;
    return monotonicRemaining(
      deadlineRef.current,
      clock.current.serverTime,
      clock.current.receivedAt,
      performance.now(),
    );
  }, []);

  const clearCurrentDraft = useCallback(
    async (ownerId?: string) => {
      const uid = ownerId || candidateIdRef.current || useExamStore.getState().attempt?.candidate.id;
      if (!uid) return;
      if (persistLoop.current) {
        await persistLoop.current.catch(() => undefined);
      }
      await clearDraft(uid, attemptId).catch(() => undefined);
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
    if (!mountedRef.current || !state.attempt || stopped.current || state.locked) {
      return Promise.resolve();
    }
    persistPending.current = true;
    if (persistLoop.current) return persistLoop.current;
    const run = (async () => {
      while (persistPending.current) {
        persistPending.current = false;
        const snap = useExamStore.getState();
        if (!mountedRef.current || !snap.attempt || stopped.current || snap.locked) break;
        const record: OfflineRecord = {
          attemptId: snap.attempt.id,
          ownerId: snap.attempt.candidate.id,
          serverRevision: revision.current,
          answers: snap.answers,
          dirtyIds: [...snap.dirty],
          currentQuestion: snap.current,
          updatedAt: Date.now(),
        };
        try {
          await saveDraft(record);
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
      return true;
    }

    const job = (async (): Promise<boolean> => {
      if (mountedRef.current) setSync('Đang lưu...');
      try {
        const CHUNK_SIZE = 40;
        for (let offset = 0; offset < dirtyIds.length; offset += CHUNK_SIZE) {
          if (!mountedRef.current || navigatingOut.current || exitingRef.current) return false;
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
            const response = await api<{ revision: number; serverTime: string }>(
              `/attempts/${attemptId}/answers`,
              {
                method: 'PATCH',
                body: JSON.stringify({
                  baseRevision: revision.current,
                  changes,
                  currentQuestion: latestStore.current,
                }),
              },
            );
            if (!mountedRef.current) return false;
            revision.current = response.revision;
            clock.current = { serverTime: response.serverTime, receivedAt: performance.now() };
            useExamStore.getState().acknowledge(changes);
            await persist().catch(() => undefined);
          } catch (e) {
            if (!mountedRef.current) return false;
            if (e instanceof ApiError && e.status === 409) {
              const latest = await api<Attempt>(`/attempts/${attemptId}`);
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
                deadlineRef.current = latest.deadline;
                clock.current = { serverTime: latest.serverTime, receivedAt: performance.now() };
                useExamStore.getState().acknowledge(changes);
                await persist().catch(() => undefined);
                continue;
              }

              // Genuine divergence: archive local draft safely and expose recovery actions
              const snap = useExamStore.getState();
              const localRecord: OfflineRecord = {
                attemptId: latest.id,
                ownerId: latest.candidate.id,
                serverRevision: revision.current,
                answers: snap.answers,
                dirtyIds: [...snap.dirty],
                currentQuestion: snap.current,
                updatedAt: Date.now(),
              };
              conflictDraft.current = localRecord;
              if (!mountedRef.current) return false;
              await archiveConflictDraft(
                `${latest.candidate.id}:${latest.id}:conflict:${Date.now()}`,
                localRecord,
              ).catch(() => undefined);
              if (!mountedRef.current) return false;
              stopped.current = true;
              useExamStore.getState().lock();
              setConflict(true);
              setError(
                'Bài thi đã thay đổi trên một cửa sổ hoặc thiết bị khác. Bản nháp cục bộ đã được lưu dự phòng — chọn tải lại bản trên máy chủ hoặc gửi đè bản nháp cục bộ.',
              );
              setSync('Xung đột phiên · chờ bạn chọn hướng xử lý');
              throw e;
            }
            throw e;
          }
        }
        if (!mountedRef.current || navigatingOut.current || exitingRef.current) return false;
        setError('');
        setSync(
          useExamStore.getState().dirty.size ? 'Còn thay đổi chưa đồng bộ' : 'Đã lưu trên máy chủ',
        );
        return true;
      } catch (e) {
        if (!mountedRef.current) return false;
        if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
          stopped.current = true;
          useExamStore.getState().lock();
          setConflict(false);
          setError(e.message);
        }
        if (!(e instanceof ApiError && e.status === 409)) {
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
  }, [attemptId, exitNonInProgress, persist]);

  const syncClock = useCallback(async () => {
    if (!mountedRef.current || navigatingOut.current || exitingRef.current || submittingRef.current) {
      return;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    try {
      const st = await api<AttemptStatusResponse>(`/attempts/${attemptId}/status`);
      if (
        !mountedRef.current ||
        navigatingOut.current ||
        exitingRef.current ||
        submittingRef.current
      ) {
        return;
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
        if (!stopped.current) {
          useExamStore.getState().unlock();
        }
      }
    } catch (e) {
      if (!mountedRef.current) return;
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
        stopped.current = true;
        useExamStore.getState().lock();
        setError(e.message);
      }
    }
  }, [attemptId, exitNonInProgress]);

  const resolveUseServer = useCallback(async () => {
    if (resolvingConflict || !mountedRef.current) return;
    setResolvingConflict(true);
    setError('');
    try {
      const latest = await api<Attempt>(`/attempts/${attemptId}`);
      if (!mountedRef.current) return;
      if (latest.status !== 'IN_PROGRESS') {
        await exitNonInProgress(latest.candidate.id);
        return;
      }
      revision.current = latest.revision;
      deadlineRef.current = latest.deadline;
      candidateIdRef.current = latest.candidate.id;
      clock.current = { serverTime: latest.serverTime, receivedAt: performance.now() };
      conflictDraft.current = null;
      await clearCurrentDraft(latest.candidate.id);
      if (!mountedRef.current) return;
      stopped.current = false;
      setConflict(false);
      useExamStore
        .getState()
        .initialize(latest, latest.answers, [], latest.currentQuestion);
      setExpired(getRemaining() === 0);
      setSync('Đã tải lại bản trên máy chủ');
    } catch (e) {
      if (!mountedRef.current) return;
      setError(e instanceof Error ? e.message : 'Không thể tải lại bài từ máy chủ.');
    } finally {
      if (mountedRef.current) setResolvingConflict(false);
    }
  }, [attemptId, clearCurrentDraft, exitNonInProgress, getRemaining, resolvingConflict]);

  const resolveForceLocal = useCallback(async () => {
    if (resolvingConflict || !mountedRef.current) return;
    setResolvingConflict(true);
    setError('');
    try {
      const latest = await api<Attempt>(`/attempts/${attemptId}`);
      if (!mountedRef.current) return;
      if (latest.status !== 'IN_PROGRESS') {
        await exitNonInProgress(latest.candidate.id);
        return;
      }
      const storeSnap = useExamStore.getState();
      const source = conflictDraft.current;
      const localAnswersMap = source?.answers ?? storeSnap.answers;
      const candidateIds =
        source?.dirtyIds.length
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
      setError(e instanceof Error ? e.message : 'Không thể gửi đè bản nháp cục bộ.');
    } finally {
      if (mountedRef.current) setResolvingConflict(false);
    }
  }, [attemptId, exitNonInProgress, flush, getRemaining, persist, resolvingConflict]);

  useEffect(() => {
    let active = true;
    mountedRef.current = true;
    // Reset all state & refs when switching attempts
    useExamStore.getState().reset();
    revision.current = 0;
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

    setReady(false);
    setError('');
    setSync('Đang khôi phục bài...');
    setExpired(false);
    setSubmitting(false);
    setConflict(false);
    setResolvingConflict(false);

    void (async () => {
      try {
        const { csrfToken } = await api<{ csrfToken: string }>('/auth/me');
        if (!active || !mountedRef.current) return;
        setCsrfToken(csrfToken);
        const attempt = await api<Attempt>(`/attempts/${attemptId}`);
        if (!active || !mountedRef.current) return;
        if (attempt.exam.typeCode !== examCode) {
          throw new Error(
            `Bài thi không thuộc phòng ${formatExamCode(examCode)}. Vui lòng quay lại lịch sử bài làm.`,
          );
        }
        candidateIdRef.current = attempt.candidate.id;
        if (attempt.status !== 'IN_PROGRESS') {
          await clearDraft(attempt.candidate.id, attempt.id).catch(() => undefined);
          if (!active || !mountedRef.current) return;
          navigateToResults();
          return;
        }
        revision.current = attempt.revision;
        deadlineRef.current = attempt.deadline;
        clock.current = { serverTime: attempt.serverTime, receivedAt: performance.now() };
        let draft: Awaited<ReturnType<typeof loadDraft>>;
        try {
          draft = await loadDraft(attempt.candidate.id, attempt.id);
        } catch {
          if (active && mountedRef.current) {
            setError('Trình duyệt không cho lưu cục bộ. Giữ kết nối mạng và không đóng trang.');
          }
        }
        if (!active || !mountedRef.current) return;
        const recovered = recoverDraft(attempt, draft);
        if (recovered.conflict) {
          if (draft) {
            conflictDraft.current = draft;
            await archiveConflictDraft(
              `${attempt.candidate.id}:${attempt.id}:conflict:${Date.now()}`,
              draft,
            ).catch(() => undefined);
            if (!active || !mountedRef.current) return;
          }
          stopped.current = true;
          setConflict(true);
          setError(
            'Có bản nháp chưa đồng bộ từ phiên bản cũ. Bản nháp cục bộ đã được lưu dự phòng — chọn tải lại bản trên máy chủ hoặc gửi đè bản nháp cục bộ.',
          );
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
          setError(e instanceof Error ? e.message : 'Không tải được bài thi.');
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
  }, [attemptId, examCode, navigateToResults]);

  useEffect(() => {
    if (!ready) return;

    // Immediately flush recovered dirty draft upon becoming ready
    if (!stopped.current && useExamStore.getState().dirty.size > 0) {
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
      void flush().catch(() => undefined);
    };

    const unsub = useExamStore.subscribe((state, previous) => {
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
      if (!stopped.current && useExamStore.getState().dirty.size) {
        void flush().catch(() => undefined);
      }
    }, 10000);

    const heartbeat = setInterval(() => {
      if (!document.hidden && !stopped.current) {
        void syncClock();
      }
    }, 45000);

    const onOnline = () => {
      void (async () => {
        if (!stopped.current && useExamStore.getState().dirty.size > 0) {
          const stillActive = await flush().catch(() => true);
          if (!stillActive) return;
        }
        if (!mountedRef.current) return;
        await syncClock();
      })();
    };
    const onOffline = () => {
      if (mountedRef.current) setSync('Mất kết nối · đang giữ bản cục bộ');
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    const onUnload = (e: BeforeUnloadEvent) => {
      const st = useExamStore.getState();
      if (st.attempt?.status === 'IN_PROGRESS' && !st.locked && !submittingRef.current) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onUnload);

    const sendEvent = (type: string) => {
      const st = useExamStore.getState();
      if (navigator.onLine && st.attempt?.status === 'IN_PROGRESS' && !st.locked) {
        void api(`/attempts/${attemptId}/events`, {
          method: 'POST',
          body: JSON.stringify({ event: type }),
        }).catch(() => undefined);
      }
    };

    const onVisibility = () => {
      if (document.hidden) {
        sendEvent('HIDDEN');
        void persist().catch(() => undefined);
        if (!stopped.current && useExamStore.getState().dirty.size > 0) {
          void flush().catch(() => undefined);
        }
      } else {
        void (async () => {
          if (!stopped.current && useExamStore.getState().dirty.size > 0) {
            const stillActive = await flush().catch(() => true);
            if (!stillActive) return;
          }
          if (!mountedRef.current) return;
          await syncClock();
        })();
      }
    };
    const onPageHide = () => {
      void persist().catch(() => undefined);
      if (!stopped.current && useExamStore.getState().dirty.size > 0) {
        void flush().catch(() => undefined);
      }
    };
    const onBlur = () => sendEvent('BLUR');
    const onFullscreen = () => {
      if (!document.fullscreenElement) sendEvent('FULLSCREEN_EXIT');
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
  }, [ready, attemptId, flush, persist, syncClock]);

  const submit = useCallback(
    async (isExpired = false) => {
      if (submittingRef.current || !mountedRef.current) return;
      submittingRef.current = true;
      setSubmitting(true);
      setError('');
      try {
        if (stopped.current && !isExpired) {
          throw new Error('Chưa thể xác nhận bài do xung đột phiên. Bản nháp vẫn được giữ.');
        }
        if (!isExpired) {
          await persist().catch(() => undefined);
          if (!mountedRef.current) return;
          const okFirst = await flush();
          if (!okFirst || !mountedRef.current) return;
          if (useExamStore.getState().dirty.size) {
            const okSecond = await flush();
            if (!okSecond || !mountedRef.current) return;
          }
          if (useExamStore.getState().dirty.size) {
            throw new Error('Bài còn thay đổi chưa lưu. Vui lòng thử lại.');
          }
        } else if (!stopped.current) {
          await persist().catch(() => undefined);
          if (!mountedRef.current || exitingRef.current || navigatingOut.current) return;
          if (useExamStore.getState().dirty.size) {
            await Promise.race([
              flush(),
              new Promise((resolve) => setTimeout(resolve, 2500)),
            ]).catch(() => undefined);
            if (!mountedRef.current || exitingRef.current || navigatingOut.current) return;
          }
        }
        submitKey.current ??= crypto.randomUUID();
        await api(`/attempts/${attemptId}/submit`, {
          method: 'POST',
          body: JSON.stringify({ idempotencyKey: submitKey.current }),
        });
        if (!mountedRef.current) return;
        await exitNonInProgress();
        return;
      } catch (e) {
        if (!mountedRef.current) return;
        if (e instanceof ApiError && e.status === 409) {
          try {
            const latest = await api<Attempt>(`/attempts/${attemptId}`);
            if (!mountedRef.current) return;
            if (latest.status !== 'IN_PROGRESS') {
              await exitNonInProgress(latest.candidate.id);
              return;
            }
          } catch {
            // Fall through to display error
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
    [attemptId, exitNonInProgress, flush, persist],
  );

  useEffect(() => {
    if (!ready) return;
    const tick = () => {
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
        if (performance.now() - lastExpiredTry.current > 10000) {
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
    flush,
    submit,
    resolveUseServer,
    resolveForceLocal,
  };
}
