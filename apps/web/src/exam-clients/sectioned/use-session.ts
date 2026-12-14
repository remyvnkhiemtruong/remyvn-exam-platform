'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { openDB } from 'idb';
import { api, ApiError, setCsrfToken } from '@/lib/api';
import type { AnswerMap, Attempt } from '@/lib/types';
import {
  validAnswer,
  monotonicRemaining,
  answersEqual,
} from '../../../../../packages/exam-core/src/index.ts';

const database = () =>
  openDB('sectioned-drafts', 1, {
    upgrade(db) {
      db.createObjectStore('drafts');
    },
  });
/** Transport and recovery only. Each client owns its markup, controls and stylesheet. */
export function useSectionSession(attemptId: string, code: 'HSA' | 'QDA') {
  const [attempt, setAttempt] = useState<Attempt>();
  const [answers, setAnswers] = useState<AnswerMap>({});
  const [error, setError] = useState('');
  const [sync, setSync] = useState('Đang tải bài…');
  const [blocked, setBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const advancing = useRef(false);
  const [branch, setBranch] = useState('');
  const [current, setCurrent] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [interrupted, setInterrupted] = useState(false);
  const [unsupported, setUnsupported] = useState(false);
  const live = useRef<Attempt | undefined>(undefined);
  const dirty = useRef<AnswerMap>({});
  const position = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const disk = useRef<Promise<unknown>>(Promise.resolve());
  const stopped = useRef(false);
  const loaded = useRef(false);
  const draftKey = useRef('');
  const anchor = useRef({ deadline: '', serverTime: '', receivedAt: 0 });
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
  const persist = useCallback(async () => {
    if (!live.current || !draftKey.current) return;
    const key = draftKey.current;
    const record = {
      revision: live.current.revision,
      changes: { ...dirty.current },
      phase: live.current.phase,
      currentQuestion: position.current,
    };
    disk.current = disk.current
      .catch(() => undefined)
      .then(async () => {
        const db = await database();
        await db.put('drafts', record, key);
      });
    try {
      await disk.current;
    } catch {
      setError('Không lưu được bản nháp trên thiết bị. Giữ kết nối và không đóng trang.');
    }
  }, []);
  const accept = useCallback(
    async (a: Attempt) => {
      if (a.exam.typeCode !== code || !a.phase) throw new Error('Bài thi không thuộc phòng này.');
      if (
        a.exam.uiVersion !== '2025-screenshot-v1' ||
        a.exam.structureVersion !== '2026-reference-v1'
      )
        throw new Error(
          'Phiên bản bài thi chưa được phòng này hỗ trợ. Trở lại lịch sử bài làm hoặc liên hệ hỗ trợ.',
        );
      const changed =
        live.current &&
        (live.current.phase?.section !== a.phase.section ||
          live.current.phase?.stage !== a.phase.stage);
      if (changed) {
        if (Object.keys(dirty.current).length) {
          try {
            await disk.current.catch(() => undefined);
            const db = await database();
            await db.put(
              'drafts',
              {
                revision: live.current!.revision,
                changes: dirty.current,
                phase: live.current!.phase,
              },
              `${draftKey.current}:unsent:${live.current!.revision}`,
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
      if (!loaded.current) {
        loaded.current = true;
        draftKey.current = `${code}:${a.candidate.id}:${attemptId}`;
        position.current = a.currentQuestion;
        try {
          const db = await database();
          const saved = await db.get('drafts', draftKey.current);
          if (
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
          } else if (saved && Object.keys(saved.changes ?? {}).length) {
            await db.put('drafts', saved, `${draftKey.current}:unsent:${saved.revision}`);
            setError('Bản nháp cũ khác bài đã lưu. Bản nháp được giữ riêng trên thiết bị.');
          }
        } catch {
          setError(
            'Không đọc được bản nháp trên thiết bị. Bài đã lưu trên máy chủ vẫn có thể làm tiếp.',
          );
        }
      }
      if (!a.paper.questions.some((q) => q.number === position.current))
        position.current = a.paper.questions[0]?.number ?? 0;
      setCurrent(position.current);
      setAttempt(a);
      setAnswers({ ...a.answers, ...dirty.current });
      if (a.status !== 'IN_PROGRESS')
        location.replace(`/${code.toLowerCase()}/results/${attemptId}`);
    },
    [attemptId, code],
  );
  const refresh = useCallback(
    async () => accept(await api<Attempt>(`/attempts/${attemptId}`)),
    [accept, attemptId],
  );
  const flush = useCallback(async () => {
    const a = live.current;
    if (stopped.current) throw new Error('Bài đã đổi ở cửa sổ khác. Tải lại để dùng bài đã lưu.');
    if (
      !a ||
      a.phase?.stage !== 'ANSWER' ||
      (!Object.keys(dirty.current).length && a.currentQuestion === position.current)
    )
      return;
    const changes = { ...dirty.current };
    const currentQuestion = position.current;
    setSync('Đang lưu…');
    try {
      const result = await api<{ revision: number; serverTime: string }>(
        `/attempts/${attemptId}/answers`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            baseRevision: a.revision,
            changes,
            currentQuestion,
          }),
        },
      );
      live.current = {
        ...a,
        revision: result.revision,
        currentQuestion,
        answers: { ...a.answers, ...changes },
      };
      anchor.current = {
        deadline: a.deadline,
        serverTime: result.serverTime,
        receivedAt: performance.now(),
      };
      for (const [id, value] of Object.entries(changes))
        if (answersEqual(dirty.current[id], value)) delete dirty.current[id];
      await persist();
      setSync(Object.keys(dirty.current).length ? 'Chưa lưu hết' : 'Đã lưu');
      setError('');
    } catch (e) {
      await persist();
      setSync('Chưa lưu trên máy chủ · giữ trang mở');
      if (e instanceof ApiError && e.status === 409) {
        const server = await api<Attempt>(`/attempts/${attemptId}`);
        const samePhase =
          server.phase?.section === a.phase?.section && server.phase?.stage === a.phase?.stage;
        const acknowledged =
          samePhase &&
          Object.entries(changes).every(([id, value]) => answersEqual(server.answers[id], value));
        if (acknowledged) {
          for (const [id, value] of Object.entries(changes))
            if (answersEqual(dirty.current[id], value)) delete dirty.current[id];
        } else if (samePhase) {
          stopped.current = true;
          setBlocked(true);
        }
        await accept(server);
        await persist();
        if (acknowledged) {
          setSync(Object.keys(dirty.current).length ? 'Chưa lưu hết' : 'Đã lưu');
          return;
        }
      }
      throw e;
    }
  }, [accept, attemptId, persist]);
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const me = await api<{ csrfToken: string }>('/auth/me');
        setCsrfToken(me.csrfToken);
        if (active) {
          await refresh();
          setSync(Object.keys(dirty.current).length ? 'Đã khôi phục bản nháp' : 'Đã tải bài');
        }
      } catch (e) {
        if (active) setError(e instanceof Error ? e.message : 'Không tải được bài.');
      }
    })();
    const save = () => {
      if (active && loaded.current) void serialize(flush).catch((e) => setError(e.message));
    };
    const autosave = setInterval(save, 1500);
    const polling = setInterval(() => {
      if (active && loaded.current)
        void serialize(async () => {
          // Expiry must still synchronize when an answer request was rejected or offline.
          try {
            await flush();
          } finally {
            await refresh();
          }
        }).catch((e) => setError(e.message));
    }, 5000);
    const event = (type: string) => {
      if (live.current?.status === 'IN_PROGRESS')
        void api(`/attempts/${attemptId}/events`, {
          method: 'POST',
          body: JSON.stringify({ event: type }),
        }).catch(() => undefined);
    };
    const onFullscreen = () => {
      setFullscreen(!!document.fullscreenElement);
      if (!document.fullscreenElement) {
        event('FULLSCREEN_EXIT');
        if (live.current?.phase?.stage === 'ANSWER') setInterrupted(true);
      }
    };
    const onVisibility = () => {
      if (document.hidden) {
        event('HIDDEN');
        if (live.current?.phase?.stage === 'ANSWER') setInterrupted(true);
      } else save();
    };
    const online = () => {
      event('ONLINE');
      save();
    };
    const offline = () => {
      setSync('Mất kết nối · giữ trang mở');
    };
    const preventClose = (e: BeforeUnloadEvent) => {
      if (live.current?.status === 'IN_PROGRESS' && !stopped.current) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    document.addEventListener('fullscreenchange', onFullscreen);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    window.addEventListener('beforeunload', preventClose);
    setUnsupported(!document.fullscreenEnabled);
    return () => {
      active = false;
      clearInterval(autosave);
      clearInterval(polling);
      document.removeEventListener('fullscreenchange', onFullscreen);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
      window.removeEventListener('beforeunload', preventClose);
    };
  }, [attemptId, flush, refresh, serialize]);
  const phaseKey = `${attempt?.phase?.section ?? 0}:${attempt?.phase?.stage ?? ''}`;
  useEffect(() => {
    if (!fullscreen) return;
    const frame = requestAnimationFrame(() => {
      const a = live.current;
      const q = a?.paper.questions.find((question) => question.number === position.current);
      if (a?.phase?.stage === 'ANSWER' && q)
        document.getElementById(q.id)?.scrollIntoView({ block: 'start' });
      else document.getElementById(`${code.toLowerCase()}-main`)?.scrollTo({ top: 0 });
    });
    return () => cancelAnimationFrame(frame);
  }, [phaseKey, fullscreen, code]);
  const answer = useCallback(
    (id: string, value: string, flagged?: boolean) => {
      const a = live.current;
      const question = a?.paper.questions.find((q) => q.id === id);
      if (
        stopped.current ||
        advancing.current ||
        !a ||
        a.phase?.stage !== 'ANSWER' ||
        !remaining() ||
        !question ||
        !validAnswer(question, value)
      )
        return;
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
    if (advancing.current || !live.current?.phase) return false;
    advancing.current = true;
    const expectedPhase = { ...live.current.phase };
    setBusy(true);
    setError('');
    try {
      await serialize(async () => {
        await flush();
        const a = live.current!;
        if (a.phase?.section !== expectedPhase.section || a.phase?.stage !== expectedPhase.stage)
          throw new Error('Phần thi đã thay đổi. Kiểm tra phần hiện tại trước khi tiếp tục.');
        await accept(
          await api<Attempt>(`/attempts/${attemptId}/advance`, {
            method: 'POST',
            body: JSON.stringify({
              revision: a.revision,
              section: a.phase!.section,
              stage: a.phase!.stage,
              ...(a.phase!.stage === 'CHOICE' ? { branch } : {}),
            }),
          }),
        );
      });
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không chuyển được phần.');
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
    branch,
    setBranch,
    current,
    go,
    remaining,
    advance,
    answer,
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
    const id = setInterval(() => setSeconds(remaining()), 250);
    return () => clearInterval(id);
  }, [remaining]);
  return seconds;
}
