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

let sectionedDbPromise: Promise<IDBPDatabase> | null = null;

function getSectionedDb(): Promise<IDBPDatabase> {
  if (!sectionedDbPromise) {
    sectionedDbPromise = openDB('sectioned-drafts', 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('drafts')) {
          db.createObjectStore('drafts');
        }
      },
      terminated() {
        sectionedDbPromise = null;
      },
    })
      .then((db) => {
        db.addEventListener('versionchange', () => {
          db.close();
          sectionedDbPromise = null;
        });
        db.addEventListener('close', () => {
          sectionedDbPromise = null;
        });
        return db;
      })
      .catch((err) => {
        sectionedDbPromise = null;
        throw err;
      });
  }
  return sectionedDbPromise;
}

type AttemptStatusPayload = {
  id: string;
  status: AttemptStatus;
  revision: number;
  serverTime: string;
  deadline: string;
  phase: SectionPhase | null;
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

  const live = useRef<Attempt | undefined>(undefined);
  const dirty = useRef<AnswerMap>({});
  const position = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const disk = useRef<Promise<unknown>>(Promise.resolve());
  const stopped = useRef(false);
  const authStopped = useRef(false);
  const loaded = useRef(false);
  const draftKey = useRef('');
  const anchor = useRef({ deadline: '', serverTime: '', receivedAt: 0 });
  const savePendingRef = useRef(false);
  const pollPendingRef = useRef(false);
  const expiredRef = useRef(false);
  const nonSectionedRef = useRef(false);
  const teardownRef = useRef<(() => void) | null>(null);

  const remaining = useCallback(() => {
    const clock = anchor.current;
    return clock.deadline
      ? monotonicRemaining(clock.deadline, clock.serverTime, clock.receivedAt, performance.now())
      : 0;
  }, []);

  const serialize = useCallback(<T,>(job: () => Promise<T>): Promise<T> => {
    const result = queue.current.catch(() => undefined).then(job);
    queue.current = result;
    return result;
  }, []);

  const deleteDraft = useCallback(async (explicitKey?: string) => {
    const key = explicitKey || draftKey.current;
    if (!key) return;
    disk.current = disk.current
      .catch(() => undefined)
      .then(async () => {
        const db = await getSectionedDb();
        await db.delete('drafts', key);
      });
    await disk.current.catch(() => undefined);
  }, []);

  const archiveDraft = useCallback(
    async (archiveKey: string, payload: unknown) => {
      disk.current = disk.current
        .catch(() => undefined)
        .then(async () => {
          const db = await getSectionedDb();
          await db.put('drafts', payload, archiveKey);
        });
      await disk.current.catch(() => undefined);
    },
    [],
  );

  const persist = useCallback(async () => {
    if (!live.current || !draftKey.current || stopped.current) return;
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
        const db = await getSectionedDb();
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

      const resolvedDraftKey = draftKey.current || `${code}:${a.candidate.id}:${attemptId}`;
      draftKey.current = resolvedDraftKey;

      if (a.status !== 'IN_PROGRESS') {
        stopped.current = true;
        dirty.current = {};
        live.current = a;
        teardownRef.current?.();
        setAttempt(a);
        await deleteDraft(resolvedDraftKey);
        location.replace(`/${code.toLowerCase()}/results/${attemptId}`);
        return;
      }

      const changed =
        live.current &&
        (live.current.phase?.section !== a.phase.section ||
          live.current.phase?.stage !== a.phase.stage);
      if (changed) {
        if (Object.keys(dirty.current).length) {
          try {
            await archiveDraft(`${resolvedDraftKey}:unsent:${live.current!.revision}`, {
              revision: live.current!.revision,
              changes: { ...dirty.current },
              phase: live.current!.phase,
            });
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
          const db = await getSectionedDb();
          const saved = await db.get('drafts', resolvedDraftKey);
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
            await db.put('drafts', saved, `${resolvedDraftKey}:unsent:${saved.revision}`);
            await db.delete('drafts', resolvedDraftKey);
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
    async () => accept(await api<Attempt>(`/attempts/${attemptId}`)),
    [accept, attemptId],
  );

  const flush = useCallback(async () => {
    const a = live.current;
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
      for (const [id, value] of Object.entries(changes)) {
        if (answersEqual(dirty.current[id], value)) delete dirty.current[id];
      }
      await persist();
      setSync(Object.keys(dirty.current).length ? 'Chưa lưu hết' : 'Đã lưu');
      setError('');
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
        authStopped.current = true;
        stopped.current = true;
        setBlocked(true);
        setError(e.message);
        throw e;
      }
      if (e instanceof ApiError && e.status === 409) {
        const server = await api<Attempt>(`/attempts/${attemptId}`);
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
          if (draftKey.current && Object.keys(dirty.current).length) {
            await archiveDraft(`${draftKey.current}:unsent:${a.revision}`, {
              revision: a.revision,
              changes: { ...dirty.current },
              phase: a.phase,
            });
          }
          dirty.current = {};
          await deleteDraft();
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
  }, [accept, archiveDraft, attemptId, deleteDraft, persist]);

  const pollStatus = useCallback(
    async (forceFull = false) => {
      if (authStopped.current || nonSectionedRef.current) return;
      const st = await api<AttemptStatusPayload>(`/attempts/${attemptId}/status`);
      if (nonSectionedRef.current) return;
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
    [attemptId, code, deleteDraft, refresh],
  );

  useEffect(() => {
    if (nonSectioned) return;
    let active = true;
    let tornDown = false;
    authStopped.current = false;
    nonSectionedRef.current = false;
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

    const handleAsyncError = (e: unknown) => {
      if (!active || nonSectionedRef.current) return;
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

    const poll = () => {
      if (!active || nonSectionedRef.current || !loaded.current || authStopped.current) return;
      if (pollPendingRef.current) return;
      pollPendingRef.current = true;
      void serialize(async () => {
        if (nonSectionedRef.current) return;
        try {
          if (!stopped.current) await flush();
        } catch (err) {
          if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
            throw err;
          }
          // Still poll status even if flush failed due to network or conflict
        }
        if (nonSectionedRef.current) return;
        await pollStatus();
      })
        .catch(handleAsyncError)
        .finally(() => {
          pollPendingRef.current = false;
        });
    };

    const event = (type: string) => {
      if (live.current?.status === 'IN_PROGRESS' && !authStopped.current && !nonSectionedRef.current) {
        void api(`/attempts/${attemptId}/events`, {
          method: 'POST',
          body: JSON.stringify({ event: type }),
        }).catch(() => undefined);
      }
    };

    const onFullscreen = () => {
      if (nonSectionedRef.current) return;
      setFullscreen(!!document.fullscreenElement);
      if (!document.fullscreenElement) {
        event('FULLSCREEN_EXIT');
        if (live.current?.phase?.stage === 'ANSWER') setInterrupted(true);
      }
    };
    const onVisibility = () => {
      if (nonSectionedRef.current) return;
      if (document.hidden) {
        event('HIDDEN');
        save();
        if (live.current?.phase?.stage === 'ANSWER') setInterrupted(true);
      } else {
        save();
        poll();
      }
    };
    const online = () => {
      if (nonSectionedRef.current) return;
      event('ONLINE');
      save();
      poll();
    };
    const offline = () => {
      if (nonSectionedRef.current) return;
      setSync('Mất kết nối · giữ trang mở');
    };
    const preventClose = (e: BeforeUnloadEvent) => {
      if (live.current?.status === 'IN_PROGRESS' && !stopped.current && !nonSectionedRef.current) {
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
    polling = setInterval(poll, 5000);

    document.addEventListener('fullscreenchange', onFullscreen);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    window.addEventListener('beforeunload', preventClose);
    setUnsupported(!document.fullscreenEnabled);

    void (async () => {
      try {
        const me = await api<{ csrfToken: string }>('/auth/me');
        if (!active || nonSectionedRef.current) return;
        setCsrfToken(me.csrfToken);
        await refresh();
        if (active && !nonSectionedRef.current) {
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
    };
  }, [attemptId, flush, nonSectioned, pollStatus, refresh, serialize]);

  // Reactive 00:00 expiry watcher: immediately disables inputs/buttons and fires refresh
  useEffect(() => {
    if (nonSectioned || !attempt || attempt.status !== 'IN_PROGRESS') return;
    const id = setInterval(() => {
      if (authStopped.current || nonSectionedRef.current) return;
      const left = remaining();
      if (left === 0 && !expiredRef.current) {
        expiredRef.current = true;
        setSectionExpired(true);
        if (!pollPendingRef.current) {
          pollPendingRef.current = true;
          void serialize(async () => {
            if (nonSectionedRef.current) return;
            try {
              if (!stopped.current) await flush();
            } catch {
              // Ignore final flush errors right at expiry
            }
            if (nonSectionedRef.current) return;
            await pollStatus(true);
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
    if (advancing.current || !live.current?.phase) return false;
    advancing.current = true;
    const expectedPhase = { ...live.current.phase };
    setBusy(true);
    setError('');
    try {
      await serialize(async () => {
        await flush();
        const a = live.current!;
        if (a.phase?.section !== expectedPhase.section || a.phase?.stage !== expectedPhase.stage) {
          throw new Error('Phần thi đã thay đổi. Kiểm tra phần hiện tại trước khi tiếp tục.');
        }
        try {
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
        } catch (err) {
          if (err instanceof ApiError && err.status === 409) {
            await refresh();
            return;
          }
          throw err;
        }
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
    sectionExpired,
    nonSectioned,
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
    const id = setInterval(() => {
      const next = remaining();
      setSeconds((prev) => (prev === next ? prev : next));
    }, 250);
    return () => clearInterval(id);
  }, [remaining]);
  return seconds;
}
