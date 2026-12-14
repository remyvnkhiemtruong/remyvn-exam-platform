'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import type { Attempt, AnswerMap } from '@/lib/types';
import { useExamStore } from '@/stores/exam-store';
import {
  recoverDraft,
  monotonicRemaining,
} from '../../../../../../../../packages/exam-core/src/index.ts';
import { formatExamCode } from '../../../../../../../../packages/exam-config/src/index.ts';
import { clearDraft, loadDraft, saveDraft } from './offline';
export function useExamSession(
  attemptId: string,
  examCode: 'VSAT' | 'VACT' | 'HSCA' | 'THPT' = 'VSAT',
) {
  const slug = examCode.toLowerCase();
  const router = useRouter(),
    [ready, setReady] = useState(false),
    [error, setError] = useState(''),
    [sync, setSync] = useState('Đang khôi phục bài...'),
    [seconds, setSeconds] = useState(0),
    [submitting, setSubmitting] = useState(false);
  const revision = useRef(0),
    clock = useRef({ serverTime: '', receivedAt: 0 }),
    flight = useRef<Promise<void> | null>(null),
    disk = useRef(Promise.resolve()),
    stopped = useRef(false),
    submitKey = useRef<string | null>(null),
    submittingRef = useRef(false),
    lastExpiredTry = useRef(-Infinity);
  const persist = useCallback(() => {
    const state = useExamStore.getState();
    if (!state.attempt) return Promise.resolve();
    const record = {
      attemptId: state.attempt.id,
      ownerId: state.attempt.candidate.id,
      serverRevision: revision.current,
      answers: state.answers,
      dirtyIds: [...state.dirty],
      currentQuestion: state.current,
      updatedAt: Date.now(),
    };
    disk.current = disk.current.catch(() => undefined).then(() => saveDraft(record));
    return disk.current;
  }, []);
  const flush = useCallback(async () => {
    while (flight.current) await flight.current;
    if (stopped.current)
      throw new Error('Đã dừng đồng bộ do xung đột. Bản nháp cục bộ được giữ lại.');
    const state = useExamStore.getState();
    if (!state.attempt || state.attempt.id !== attemptId) return;
    if (!navigator.onLine) {
      setSync('Mất kết nối · đang giữ bản cục bộ');
      throw new Error('Chưa có kết nối mạng.');
    }
    const dirtyIds = [...state.dirty];
    if (!dirtyIds.length) {
      setSync('Đã lưu trên máy chủ');
      return;
    }
    const job = (async () => {
      setSync('Đang lưu...');
      try {
        const CHUNK_SIZE = 40;
        for (let offset = 0; offset < dirtyIds.length; offset += CHUNK_SIZE) {
          const sliceIds = dirtyIds.slice(offset, offset + CHUNK_SIZE);
          const latest = useExamStore.getState();
          const changes: AnswerMap = Object.fromEntries(
            sliceIds.filter((id) => latest.answers[id]).map((id) => [id, latest.answers[id]!]),
          );
          if (!Object.keys(changes).length) continue;
          const response = await api<{ revision: number; serverTime: string }>(
            `/attempts/${attemptId}/answers`,
            {
              method: 'PATCH',
              body: JSON.stringify({
                baseRevision: revision.current,
                changes,
                currentQuestion: latest.current,
              }),
            },
          );
          revision.current = response.revision;
          clock.current = { serverTime: response.serverTime, receivedAt: performance.now() };
          useExamStore.getState().acknowledge(changes);
          await persist();
        }
        setError('');
        setSync(
          useExamStore.getState().dirty.size ? 'Còn thay đổi chưa đồng bộ' : 'Đã lưu trên máy chủ',
        );
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          try {
            const latest = await api<Attempt>(`/attempts/${attemptId}`);
            if (latest.status !== 'IN_PROGRESS') {
              useExamStore.getState().lock();
              router.replace(`/${slug}/results/${attemptId}`);
              return;
            }
          } catch {
            // Fall through to standard conflict lock
          }
        }
        if (e instanceof ApiError && (e.status === 409 || e.status === 401 || e.status === 403)) {
          stopped.current = true;
          useExamStore.getState().lock();
          setError(e.message);
        }
        setSync('Chưa đồng bộ · bản nháp cục bộ được giữ');
        throw e;
      }
    })();
    flight.current = job;
    try {
      await job;
    } finally {
      flight.current = null;
    }
  }, [attemptId, persist, router, slug]);
  useEffect(() => {
    let active = true;
    setReady(false);
    stopped.current = false;
    void (async () => {
      try {
        // Fetching me sets the CSRF token before any write.
        const { csrfToken } = await api<{ csrfToken: string }>('/auth/me');
        const { setCsrfToken } = await import('@/lib/api');
        setCsrfToken(csrfToken);
        const attempt = await api<Attempt>(`/attempts/${attemptId}`);
        if (!active) return;
        if (attempt.exam.typeCode !== examCode)
          throw new Error(
            `Bài thi không thuộc phòng ${formatExamCode(examCode)}. Vui lòng quay lại lịch sử bài làm.`,
          );
        if (attempt.status !== 'IN_PROGRESS') {
          router.replace(`/${slug}/results/${attemptId}`);
          return;
        }
        revision.current = attempt.revision;
        clock.current = { serverTime: attempt.serverTime, receivedAt: performance.now() };
        let draft: Awaited<ReturnType<typeof loadDraft>>;
        try {
          draft = await loadDraft(attempt.candidate.id, attempt.id);
        } catch {
          setError('Trình duyệt không cho lưu cục bộ. Giữ kết nối mạng và không đóng trang.');
        }
        if (!active) return;
        const recovered = recoverDraft(attempt, draft);
        if (recovered.conflict) {
          stopped.current = true;
          setError(
            'Có bản nháp chưa đồng bộ từ phiên bản cũ. Hệ thống giữ nguyên bản nháp và tạm dừng sửa bài để tránh ghi đè. Liên hệ quản trị viên để đối chiếu.',
          );
        }
        useExamStore
          .getState()
          .initialize(attempt, recovered.answers, recovered.dirtyIds, recovered.currentQuestion);
        if (stopped.current) useExamStore.getState().lock();
        setSeconds(
          monotonicRemaining(
            attempt.deadline,
            clock.current.serverTime,
            clock.current.receivedAt,
            performance.now(),
          ),
        );
        setSync(
          recovered.dirtyIds.length
            ? 'Đã khôi phục bản nháp cục bộ'
            : 'Đã khôi phục bài từ máy chủ',
        );
        setReady(true);
      } catch (e) {
        if (active) setError(e instanceof Error ? e.message : 'Không tải được bài thi.');
      }
    })();
    return () => {
      active = false;
    };
  }, [attemptId, examCode, router, slug]);
  useEffect(() => {
    if (!ready) return;
    let debounce: ReturnType<typeof setTimeout> | undefined;
    const unsub = useExamStore.subscribe((state, previous) => {
      if (state.epoch !== previous.epoch) {
        void persist().catch(() =>
          setError('Không lưu được bản cục bộ. Vui lòng giữ kết nối và thử lưu ngay.'),
        );
        clearTimeout(debounce);
        debounce = setTimeout(() => void flush().catch(() => undefined), 800);
      } else if (state.current !== previous.current) void persist().catch(() => undefined);
    });
    const retry = setInterval(() => {
      if (!stopped.current && useExamStore.getState().dirty.size)
        void flush().catch(() => undefined);
    }, 10000);
    const online = () => {
      void flush().catch(() => undefined);
    };
    const offline = () => setSync('Mất kết nối · đang giữ bản cục bộ');
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    const unload = (e: BeforeUnloadEvent) => {
      const st = useExamStore.getState();
      if (st.attempt?.status === 'IN_PROGRESS' && !st.locked && !submittingRef.current) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', unload);
    const event = (type: string) => {
      if (navigator.onLine)
        void api(`/attempts/${attemptId}/events`, {
          method: 'POST',
          body: JSON.stringify({ event: type }),
        }).catch(() => undefined);
    };
    const visibility = () => {
        if (document.hidden) event('HIDDEN');
      },
      blur = () => event('BLUR'),
      fullscreen = () => {
        if (!document.fullscreenElement) event('FULLSCREEN_EXIT');
      };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('blur', blur);
    document.addEventListener('fullscreenchange', fullscreen);
    return () => {
      unsub();
      clearTimeout(debounce);
      clearInterval(retry);
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
      window.removeEventListener('beforeunload', unload);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('blur', blur);
      document.removeEventListener('fullscreenchange', fullscreen);
    };
  }, [ready, attemptId, flush, persist]);
  const submit = useCallback(
    async (expired = false) => {
      if (submittingRef.current) return;
      submittingRef.current = true;
      setSubmitting(true);
      setError('');
      try {
        if (stopped.current && !expired)
          throw new Error('Chưa thể xác nhận bài do xung đột phiên. Bản nháp vẫn được giữ.');
        if (!expired) {
          await persist();
          await flush();
          if (useExamStore.getState().dirty.size) await flush();
          if (useExamStore.getState().dirty.size)
            throw new Error('Bài còn thay đổi chưa lưu. Vui lòng thử lại.');
        } else if (!stopped.current) {
          await persist().catch(() => undefined);
          if (useExamStore.getState().dirty.size) {
            await Promise.race([
              flush(),
              new Promise((resolve) => setTimeout(resolve, 2500)),
            ]).catch(() => undefined);
          }
        }
        submitKey.current ??= crypto.randomUUID();
        await api(`/attempts/${attemptId}/submit`, {
          method: 'POST',
          body: JSON.stringify({ idempotencyKey: submitKey.current }),
        });
        useExamStore.getState().lock();
        const a = useExamStore.getState().attempt;
        if (a && !useExamStore.getState().dirty.size) {
          await disk.current.catch(() => undefined);
          await clearDraft(a.candidate.id, a.id).catch(() => undefined);
        }
        router.replace(`/${slug}/results/${attemptId}`);
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          try {
            const latest = await api<Attempt>(`/attempts/${attemptId}`);
            if (latest.status !== 'IN_PROGRESS') {
              useExamStore.getState().lock();
              router.replace(`/${slug}/results/${attemptId}`);
              return;
            }
          } catch {
            // Fall through to display error
          }
        }
        setError(
          e instanceof Error ? e.message : 'Chưa nhận được xác nhận nộp bài. Vui lòng thử lại.',
        );
        setSubmitting(false);
      } finally {
        submittingRef.current = false;
      }
    },
    [attemptId, flush, persist, router, slug],
  );
  useEffect(() => {
    if (!ready) return;
    const tick = () => {
      const a = useExamStore.getState().attempt;
      if (!a) return;
      const left = monotonicRemaining(
        a.deadline,
        clock.current.serverTime,
        clock.current.receivedAt,
        performance.now(),
      );
      setSeconds(left);
      if (left === 0) {
        useExamStore.getState().lock();
        if (performance.now() - lastExpiredTry.current > 10000) {
          lastExpiredTry.current = performance.now();
          void submit(true);
        }
      }
    };
    const timer = setInterval(tick, 500);
    return () => clearInterval(timer);
  }, [ready, submit]);
  return { ready, error, sync, seconds, submitting, flush, submit };
}
