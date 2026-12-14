import type {
  Answer,
  AnswerMap,
  AnswerValue,
  Attempt,
  AttemptStatus,
  Grade,
  Paper,
  Question,
  Solution,
} from '../../types/src/index.ts';
/** Compare the answer fields, independent of JSON object key order. */
export function answersEqual(left: Answer | undefined, right: Answer | undefined): boolean {
  if (!left || !right) return left === right;
  return (
    left.flagged === right.flagged && JSON.stringify(left.value) === JSON.stringify(right.value)
  );
}
export function remainingSeconds(deadline: string, serverOffsetMs = 0, now = Date.now()): number {
  return Math.max(0, Math.ceil((Date.parse(deadline) - now - serverOffsetMs) / 1000));
}
/** A server anchor plus elapsed monotonic time is unaffected by wall-clock changes. */
export function monotonicRemaining(
  deadline: string,
  serverTime: string,
  receivedAt: number,
  now: number,
): number {
  const duration = Date.parse(deadline) - Date.parse(serverTime);
  if (!Number.isFinite(duration) || !Number.isFinite(now) || !Number.isFinite(receivedAt)) return 0;
  return Math.max(0, Math.ceil((duration - Math.max(0, now - receivedAt)) / 1000));
}
export function formatTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
export function wordCount(text: string): number {
  return text.trim().match(/\S+/gu)?.length ?? 0;
}
export function answerState(q: Question, a?: Answer): 'EMPTY' | 'PARTIAL' | 'COMPLETE' {
  if (!a || a.value === null) return 'EMPTY';
  if (q.kind === 'TRUE_FALSE' || q.kind === 'MATCHING') {
    if (!Array.isArray(a.value)) return 'EMPTY';
    const count = a.value.filter((v) => v !== null && v !== '').length;
    const total = q.kind === 'TRUE_FALSE' ? q.statements?.length : q.items?.length;
    return count === 0 ? 'EMPTY' : count === total ? 'COMPLETE' : 'PARTIAL';
  }
  return typeof a.value === 'string' && a.value.trim() !== '' ? 'COMPLETE' : 'EMPTY';
}
export function progress(paper: Paper, answers: AnswerMap) {
  return {
    total: paper.questions.length,
    completed: paper.questions.filter((q) => answerState(q, answers[q.id]) === 'COMPLETE').length,
    partial: paper.questions.filter((q) => answerState(q, answers[q.id]) === 'PARTIAL').length,
    flagged: paper.questions.filter((q) => answers[q.id]?.flagged).length,
  };
}
export function validAnswer(q: Question, value: unknown): value is AnswerValue {
  if (value === null) return true;
  if (q.kind === 'TRUE_FALSE')
    return (
      Array.isArray(value) &&
      value.length === q.statements?.length &&
      value.every((v) => v === null || typeof v === 'boolean')
    );
  if (q.kind === 'MATCHING')
    return (
      Array.isArray(value) &&
      value.length === q.items?.length &&
      value.every((v) => v === null || q.options?.some((o) => o.id === v))
    );
  if (typeof value !== 'string') return false;
  if (q.kind === 'SINGLE_CHOICE') return value === '' || !!q.options?.some((o) => o.id === value);
  return value.length <= (q.input?.maxLength ?? 20000);
}
/** Strict validation for authoritative answer-key solutions (disallows empty/null keys on auto-graded kinds). */
export function validSolution(q: Question, solution: Solution | undefined): boolean {
  if (!solution || typeof solution !== 'object') return false;
  const value = solution.value;
  if (q.kind === 'ESSAY') return value === null || typeof value === 'string';
  if (q.kind === 'TRUE_FALSE') {
    const len = q.statements?.length ?? 0;
    return (
      len > 0 &&
      Array.isArray(value) &&
      value.length === len &&
      value.every((v) => typeof v === 'boolean')
    );
  }
  if (q.kind === 'MATCHING') {
    const itemLen = q.items?.length ?? 0;
    const opts = q.options ?? [];
    const optIds = new Set(opts.map((o) => o.id));
    if (itemLen === 0 || optIds.size !== opts.length || optIds.size === 0) return false;
    return (
      Array.isArray(value) &&
      value.length === itemLen &&
      value.every((v) => typeof v === 'string' && v.length > 0 && optIds.has(v))
    );
  }
  if (q.kind === 'SINGLE_CHOICE') {
    const opts = q.options ?? [];
    const optIds = new Set(opts.map((o) => o.id));
    return (
      typeof value === 'string' &&
      value.length > 0 &&
      optIds.size === opts.length &&
      optIds.has(value)
    );
  }
  if (q.kind === 'SHORT_ANSWER') {
    const primary = typeof value === 'string' ? value.trim() : '';
    const accepted = (solution.accepted ?? []).map((s) => String(s).trim()).filter(Boolean);
    const all = primary ? [primary, ...accepted] : accepted;
    if (all.length === 0) return false;
    const norm = solution.normalization ?? (q.input?.kind === 'NUMBER' ? 'NUMBER' : 'EXACT');
    if (norm === 'NUMBER') return all.every((v) => numericValue(v) !== null);
    return true;
  }
  return false;
}
export function canEdit(status: AttemptStatus, deadline: string, now = Date.now()): boolean {
  return status === 'IN_PROGRESS' && now < Date.parse(deadline);
}
export function transition(status: AttemptStatus, event: 'SUBMIT' | 'EXPIRE'): AttemptStatus {
  if (status !== 'IN_PROGRESS') return status;
  return event === 'SUBMIT' ? 'SUBMITTED' : 'EXPIRED';
}
export function normalizeText(value: string): string {
  return value.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('vi-VN');
}
export function numericValue(raw: string): number | null {
  const s = raw
    .trim()
    .replace(/\u2212/g, '-')
    .replace(/,/g, '.')
    .replace(/\s*\/\s*/g, '/');
  if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:\/[+-]?(?:\d+(?:\.\d+)?|\.\d+))?$/.test(s)) return null;
  const [a, b] = s.split('/').map(Number);
  if (a === undefined || b === 0) return null;
  const value = b === undefined ? a : a / b;
  return Number.isFinite(value) ? value : null;
}
export interface ExamClientAdapter {
  readonly code: string;
  readonly uiVersion: string;
  readonly navigation: 'CONTINUOUS_SCROLL' | 'SECTIONED';
  mount(attemptId: string): Promise<void>;
  flush(): Promise<void>;
  submit(): Promise<void>;
}
export interface OfflineRecord {
  attemptId: string;
  ownerId: string;
  serverRevision: number;
  answers: AnswerMap;
  dirtyIds: string[];
  currentQuestion: number;
  updatedAt: number;
}
export function recoverDraft(attempt: Attempt, draft?: OfflineRecord) {
  const server = {
    answers: { ...attempt.answers },
    dirtyIds: [] as string[],
    currentQuestion: attempt.currentQuestion,
    conflict: false,
  };
  if (!draft || draft.ownerId !== attempt.candidate.id || draft.attemptId !== attempt.id)
    return server;
  const validPosition = attempt.paper.questions.some((q) => q.number === draft.currentQuestion)
    ? draft.currentQuestion
    : attempt.currentQuestion;
  const sameAnswer = (id: string) => {
    const local = draft.answers[id];
    const remote = attempt.answers[id] ?? { value: null, flagged: false };
    return (
      local?.flagged === remote.flagged &&
      JSON.stringify(local.value) === JSON.stringify(remote.value)
    );
  };
  if (draft.serverRevision !== attempt.revision) {
    // A save can commit even when the browser loses the response. Equal values are
    // already acknowledged; divergent values must never silently overwrite them.
    return draft.dirtyIds.every(sameAnswer)
      ? { ...server, currentQuestion: validPosition }
      : { ...server, conflict: true };
  }
  const answers = { ...attempt.answers };
  for (const id of draft.dirtyIds) {
    const question = attempt.paper.questions.find((q) => q.id === id);
    const local = draft.answers[id];
    if (
      !question ||
      !local ||
      typeof local.flagged !== 'boolean' ||
      !validAnswer(question, local.value)
    )
      return { ...server, conflict: true };
    answers[id] = local;
  }
  return {
    answers,
    dirtyIds: [...draft.dirtyIds],
    currentQuestion: validPosition,
    conflict: false,
  };
}
export function sectionTotals(grade: Pick<Grade, 'questions'>, paper: Paper): Grade['sections'] {
  return paper.sections.map((s) => ({
    id: s.id,
    points:
      Math.round(
        grade.questions
          .filter((q) => q.section === s.id)
          .reduce((sum, q) => sum + (q.points ?? 0), 0) * 100,
      ) / 100,
    maxPoints: Math.round(s.maxPoints * 100) / 100,
    pendingManual: grade.questions.some((q) => q.section === s.id && q.points === null),
  }));
}

export interface PaperIntegrityResult {
  valid: boolean;
  errors: string[];
  computedMaxPoints: number;
  sectionPoints: Record<number, number>;
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

function validateQuestionSet(
  questions: Question[],
  sections: Paper['sections'],
  declaredMaxPoints?: number,
  labelPrefix = '',
): { errors: string[]; computedMaxPoints: number; sectionPoints: Record<number, number> } {
  const errors: string[] = [];
  const seenIds = new Set<string>();
  const seenNumbers = new Set<number>();
  const validSections = new Set(sections.map((s) => s.id));
  const sectionPoints: Record<number, number> = {};

  if (sections.length === 0) {
    errors.push(`${labelPrefix}Đề thi phải có ít nhất 1 phần thi.`);
  }
  for (const s of sections) {
    sectionPoints[s.id] = 0;
  }

  let computedMaxPoints = 0;
  for (const q of questions) {
    if (seenIds.has(q.id)) errors.push(`${labelPrefix}Trùng mã câu hỏi: ${q.id}`);
    seenIds.add(q.id);
    if (seenNumbers.has(q.number)) errors.push(`${labelPrefix}Trùng số thứ tự câu hỏi: ${q.number}`);
    seenNumbers.add(q.number);
    if (!validSections.has(q.section)) {
      errors.push(`${labelPrefix}Câu ${q.id} thuộc phần ${q.section} không tồn tại.`);
    }
    if (typeof q.maxPoints !== 'number' || !Number.isFinite(q.maxPoints)) {
      errors.push(`${labelPrefix}Câu ${q.id} có điểm tối đa không hợp lệ (${String(q.maxPoints)}).`);
      continue;
    }
    if (q.maxPoints < 0) {
      errors.push(`${labelPrefix}Câu ${q.id} có điểm tối đa âm (${q.maxPoints}).`);
      continue;
    }
    if (q.options) {
      const optIds = new Set(q.options.map((o) => o.id));
      if (optIds.size !== q.options.length) {
        errors.push(`${labelPrefix}Câu ${q.id} có phương án trùng mã lựa chọn.`);
      }
    }
    if (q.isPilot) continue;
    if (q.maxPoints === 0) {
      errors.push(`${labelPrefix}Câu ${q.id} (không phải câu thử nghiệm) phải có điểm tối đa > 0.`);
      continue;
    }
    computedMaxPoints = round2(computedMaxPoints + q.maxPoints);
    sectionPoints[q.section] = round2((sectionPoints[q.section] ?? 0) + q.maxPoints);
  }

  for (const s of sections) {
    const actual = sectionPoints[s.id] ?? 0;
    if (Math.abs(actual - s.maxPoints) > 1e-6) {
      errors.push(
        `${labelPrefix}Phần ${s.id} ("${s.title}") khai báo ${s.maxPoints} điểm nhưng tổng điểm câu hỏi là ${actual}.`,
      );
    }
  }

  if (declaredMaxPoints !== undefined && Math.abs(computedMaxPoints - declaredMaxPoints) > 1e-6) {
    errors.push(
      `${labelPrefix}Đề thi khai báo tổng ${declaredMaxPoints} điểm nhưng tổng điểm câu hỏi là ${computedMaxPoints}.`,
    );
  }

  return { errors, computedMaxPoints, sectionPoints };
}

/** Validates that question points, section totals, and declared exam maxPoints are consistent. */
export function validatePaperIntegrity(
  paper: Paper,
  declaredMaxPoints?: number,
): PaperIntegrityResult {
  if (paper.sectioned?.branches?.length) {
    const allErrors: string[] = [];
    let firstComputed = 0;
    let firstSections: Record<number, number> = {};
    for (let idx = 0; idx < paper.sectioned.branches.length; idx++) {
      const b = paper.sectioned.branches[idx]!;
      const res = validateQuestionSet(
        [...paper.questions, ...(b.questions ?? [])],
        paper.sections,
        declaredMaxPoints,
        `Tổ hợp ${b.id}: `,
      );
      allErrors.push(...res.errors);
      if (idx === 0) {
        firstComputed = res.computedMaxPoints;
        firstSections = res.sectionPoints;
      }
    }
    return {
      valid: allErrors.length === 0,
      errors: allErrors,
      computedMaxPoints: firstComputed,
      sectionPoints: firstSections,
    };
  }
  const res = validateQuestionSet(paper.questions, paper.sections, declaredMaxPoints);
  return {
    valid: res.errors.length === 0,
    ...res,
  };
}
