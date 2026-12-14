import type {
  AnswerKey,
  AnswerMap,
  Grade,
  Paper,
  ScoringRule,
} from '../../../../../packages/types/src/index.ts';
import {
  answerState,
  normalizeText,
  numericValue,
  sectionTotals,
} from '../../../../../packages/exam-core/src/index.ts';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const round4 = (n: number) => Math.round((n + Number.EPSILON) * 10000) / 10000;

export function gradePaper(
  paper: Paper,
  key: AnswerKey,
  answers: AnswerMap,
  rule: ScoringRule,
): Grade {
  const questions = paper.questions.map((q) => {
    const value = answers[q.id]?.value ?? null;
    const solution = key[q.id];
    const answered = answerState(q, answers[q.id]) !== 'EMPTY';
    let points: number | null = 0;
    if (q.isPilot) {
      return {
        questionId: q.id,
        section: q.section,
        points: 0,
        maxPoints: 0,
        correct: null,
        answered,
      };
    }
    if (q.kind === 'ESSAY') points = null;
    else if (solution && value !== null) {
      if (q.kind === 'TRUE_FALSE' && Array.isArray(value) && Array.isArray(solution.value)) {
        const expected = solution.value;
        const n = expected.filter((v, i) => value[i] !== null && value[i] === v).length;
        if (expected.length === 0 || q.maxPoints <= 0) {
          points = 0;
        } else if (expected.length < rule.trueFalse.length) {
          const ruleFull = rule.trueFalse[expected.length] ?? 0;
          const rawPts = rule.trueFalse[n] ?? 0;
          points =
            ruleFull > 0 && Math.abs(ruleFull - q.maxPoints) > 1e-6
              ? round4((rawPts / ruleFull) * q.maxPoints)
              : round4(Math.min(rawPts, q.maxPoints));
        } else {
          // Proportional fallback for TRUE_FALSE questions with more statements than the rule curve
          points = round4((n / expected.length) * q.maxPoints);
        }
      } else if (q.kind === 'MATCHING' && Array.isArray(value) && Array.isArray(solution.value)) {
        const expected = solution.value;
        const matched = expected.filter((v, i) => value[i] !== null && value[i] === v).length;
        if (expected.length === 0 || q.maxPoints <= 0) {
          points = 0;
        } else {
          const rawPts = matched * rule.matchingItem;
          const fullRulePts = expected.length * rule.matchingItem;
          points =
            fullRulePts > 0 && Math.abs(fullRulePts - q.maxPoints) > 1e-6
              ? round4((matched / expected.length) * q.maxPoints)
              : round4(Math.min(rawPts, q.maxPoints));
        }
      } else if (q.kind === 'SINGLE_CHOICE') {
        const unit = typeof q.maxPoints === 'number' ? q.maxPoints : rule.singleChoice;
        points = value === solution.value ? round4(unit) : 0;
      } else if (q.kind === 'SHORT_ANSWER' && typeof value === 'string') {
        const primary =
          solution.value !== null && solution.value !== undefined && String(solution.value).trim() !== ''
            ? [String(solution.value)]
            : [];
        const accepted = [...new Set([...primary, ...(solution.accepted ?? [])])];
        const norm = solution.normalization ?? (q.input?.kind === 'NUMBER' ? 'NUMBER' : 'EXACT');
        const correct = accepted.some((expected) => {
          if (norm === 'NUMBER') {
            const actual = numericValue(value),
              want = numericValue(expected);
            return actual !== null && want !== null && Math.abs(actual - want) <= 1e-9;
          }
          return norm === 'TEXT'
            ? normalizeText(value) === normalizeText(expected)
            : value.trim() === expected.trim();
        });
        const unit = typeof q.maxPoints === 'number' ? q.maxPoints : rule.shortAnswer;
        points = correct ? round4(unit) : 0;
      }
    }
    const maxPts = round4(q.maxPoints);
    return {
      questionId: q.id,
      section: q.section,
      points,
      maxPoints: maxPts,
      correct: points === null ? null : maxPts > 0 && Math.abs(points - maxPts) <= 1e-6,
      answered,
    };
  });
  const autoPoints = round2(questions.reduce((sum, q) => sum + (q.points ?? 0), 0));
  const pendingManual = questions.some((q) => q.points === null);
  return {
    autoPoints,
    totalPoints: pendingManual ? null : autoPoints,
    maxPoints: round2(paper.questions.reduce((s, q) => s + (q.isPilot ? 0 : q.maxPoints), 0)),
    pendingManual,
    questions,
    sections: sectionTotals({ questions }, paper),
  };
}
