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

const round2 = (n: number) => Math.round(n * 100) / 100;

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
        points = round2(rule.trueFalse[n] ?? 0);
      } else if (q.kind === 'MATCHING' && Array.isArray(value) && Array.isArray(solution.value)) {
        const expected = solution.value;
        points = round2(
          expected.filter((v, i) => value[i] !== null && value[i] === v).length * rule.matchingItem,
        );
      } else if (q.kind === 'SINGLE_CHOICE') {
        const unit = rule.singleChoice > 0 ? rule.singleChoice : q.maxPoints;
        points = value === solution.value ? round2(unit) : 0;
      } else if (q.kind === 'SHORT_ANSWER' && typeof value === 'string') {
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
        const unit = rule.shortAnswer > 0 ? rule.shortAnswer : q.maxPoints;
        points = correct ? round2(unit) : 0;
      }
    }
    return {
      questionId: q.id,
      section: q.section,
      points,
      maxPoints: round2(q.maxPoints),
      correct: points === null ? null : Math.abs(points - q.maxPoints) <= 1e-6,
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
