'use client';
import { create } from 'zustand';
import type { Answer, AnswerMap, AnswerValue, Attempt } from '@/lib/types';
import { answersEqual } from '../../../../packages/exam-core/src/index.ts';

interface ExamState {
  attempt: Attempt | null;
  answers: AnswerMap;
  current: number;
  epoch: number;
  dirty: Set<string>;
  locked: boolean;
  initialize: (attempt: Attempt, answers: AnswerMap, dirty: string[], current: number) => void;
  answer: (id: string, value: AnswerValue) => void;
  flag: (id: string) => void;
  setCurrent: (n: number) => void;
  lock: () => void;
  unlock: () => void;
  acknowledge: (patch: AnswerMap) => void;
  reset: () => void;
}

export const useExamStore = create<ExamState>((set) => ({
  attempt: null,
  answers: {},
  current: 1,
  epoch: 0,
  dirty: new Set(),
  locked: false,
  initialize: (attempt, answers, dirty, current) =>
    set({
      attempt,
      answers,
      dirty: new Set(dirty),
      current,
      epoch: 0,
      locked: attempt.status !== 'IN_PROGRESS',
    }),
  answer: (id, value) =>
    set((state) =>
      state.locked
        ? {}
        : {
            answers: {
              ...state.answers,
              [id]: { value, flagged: state.answers[id]?.flagged ?? false },
            },
            dirty: new Set([...state.dirty, id]),
            epoch: state.epoch + 1,
          },
    ),
  flag: (id) =>
    set((state) => {
      if (state.locked) return {};
      const previous: Answer = state.answers[id] ?? { value: null, flagged: false };
      return {
        answers: { ...state.answers, [id]: { ...previous, flagged: !previous.flagged } },
        dirty: new Set([...state.dirty, id]),
        epoch: state.epoch + 1,
      };
    }),
  setCurrent: (current) => set({ current }),
  lock: () => set({ locked: true }),
  unlock: () => set({ locked: false }),
  acknowledge: (patch) =>
    set((state) => {
      const dirty = new Set(state.dirty);
      for (const [id, value] of Object.entries(patch)) {
        if (state.answers[id] === value || answersEqual(state.answers[id], value)) {
          dirty.delete(id);
        }
      }
      return { dirty };
    }),
  reset: () =>
    set({
      attempt: null,
      answers: {},
      current: 1,
      epoch: 0,
      dirty: new Set(),
      locked: false,
    }),
}));
