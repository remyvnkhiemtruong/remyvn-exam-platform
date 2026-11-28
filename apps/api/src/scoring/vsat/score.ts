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
    if (q.kind === 'ESSAY') points = null;
    else if (solution && value !== null) {
      if (q.kind === 'TRUE_FALSE' && Array.isArray(value) && Array.isArray(solution.value)) {
        const expected = solution.value;
        const n = expected.filter((v, i) => value[i] !== null && value[i] === v).length;
        points = rule.trueFalse[n] ?? 0;
      } else if (q.kind === 'MATCHING' && Array.isArray(value) && Array.isArray(solution.value)) {
        const expected = solution.value;
        points =
          expected.filter((v, i) => value[i] !== null && value[i] === v).length * rule.matchingItem;
      } else if (q.kind === 'SINGLE_CHOICE')
        points = value === solution.value ? rule.singleChoice : 0;
      else if (q.kind === 'SHORT_ANSWER' && typeof value === 'string') {
        const accepted = solution.accepted ?? [String(solution.value)];
        const correct = accepted.some((expected) => {
          if (solution.normalization === 'NUMBER') {
            const actual = numericValue(value),
              want = numericValue(expected);
            return actual !== null && want !== null && Math.abs(actual - want) <= 1e-9;
          }
          return solution.normalization === 'TEXT'
            ? normalizeText(value) === normalizeText(expected)
            : value === expected;
        });
        points = correct ? rule.shortAnswer : 0;
      }
    }
    return {
      questionId: q.id,
      section: q.section,
      points,
      maxPoints: q.maxPoints,
      correct: points === null ? null : points === q.maxPoints,
      answered,
    };
  });
  const autoPoints = questions.reduce((sum, q) => sum + (q.points ?? 0), 0);
  const pendingManual = questions.some((q) => q.points === null);
  return {
    autoPoints,
    totalPoints: pendingManual ? null : autoPoints,
    maxPoints: paper.questions.reduce((s, q) => s + q.maxPoints, 0),
    pendingManual,
    questions,
    sections: sectionTotals({ questions }, paper),
  };
}
