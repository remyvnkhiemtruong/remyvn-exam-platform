import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  registry,
  subjects,
  getExamType,
  vsatScoring,
} from '../../packages/exam-config/src/index.ts';
import {
  answerState,
  canEdit,
  formatTime,
  numericValue,
  normalizeText,
  progress,
  remainingSeconds,
  transition,
  validAnswer,
  wordCount,
} from '../../packages/exam-core/src/index.ts';
import { makePaper } from '../../apps/api/prisma/fixtures.ts';
import { gradePaper } from '../../apps/api/src/scoring/vsat/score.ts';
import type { AnswerMap, Question } from '../../packages/types/src/index.ts';
const math = makePaper(subjects[0]!);
test('registry activates all six exams, resolves code and slug, has eight distinct V-SAT subjects', () => {
  assert.equal(registry.length, 6);
  assert.deepEqual(
    registry.filter((e) => e.status === 'ACTIVE').map((e) => e.code),
    ['VSAT', 'VACT', 'HSCA', 'THPT', 'HSA', 'QDA'],
  );
  assert.equal(getExamType('vsat')?.subjects.length, 8);
  assert.equal(getExamType('missing'), undefined);
  assert.equal(new Set(subjects.map((s) => s.slug)).size, 8);
});
test('clock derives time from server offset and clamps at zero', () => {
  const start = Date.parse('2026-11-27T10:00:00Z');
  assert.equal(remainingSeconds(new Date(start + 90000).toISOString(), 1000, start + 500), 89);
  assert.equal(remainingSeconds(new Date(start).toISOString(), 0, start + 1), 0);
  assert.equal(formatTime(5400), '90:00');
  assert.equal(formatTime(65), '01:05');
  assert.equal(formatTime(-1), '00:00');
});
test('false is an answered value, null is not, partial answers are counted separately', () => {
  const q = math.paper.questions[0]!;
  assert.equal(answerState(q, { value: [false, false, false, false], flagged: false }), 'COMPLETE');
  assert.equal(answerState(q, { value: [false, null, null, null], flagged: false }), 'PARTIAL');
  assert.equal(answerState(q, { value: [null, null, null, null], flagged: true }), 'EMPTY');
  const stats = progress(math.paper, {
    [q.id]: { value: [false, null, null, null], flagged: true },
  });
  assert.equal(stats.completed, 0);
  assert.equal(stats.partial, 1);
  assert.equal(stats.flagged, 1);
});
test('validation rejects incompatible shapes and unknown option ids', () => {
  const tf = math.paper.questions[0]!,
    single = math.paper.questions[9]!,
    match = math.paper.questions[15]!,
    short = math.paper.questions[20]!;
  assert.ok(validAnswer(tf, [true, false, null, true]));
  assert.ok(!validAnswer(tf, [true]));
  assert.ok(!validAnswer(tf, ['false', false, null, true]));
  assert.ok(!validAnswer(single, 'Z'));
  assert.ok(validAnswer(single, 'A'));
  assert.ok(!validAnswer(match, ['Z', null, null, null]));
  assert.ok(validAnswer(short, '-1/2'));
  assert.ok(!validAnswer(short, 'x'.repeat(201)));
});
test('text normalization preserves meaning while accepting Unicode and whitespace variants', () => {
  assert.equal(normalizeText('  HO\u0301A   học '), normalizeText('Hóa học'));
  assert.equal(wordCount('  Một\nđoạn\t văn.  '), 3);
  assert.equal(wordCount(''), 0);
});
test('numeric parsing accepts negatives, decimals and fractions without silently coercing invalid input', () => {
  assert.equal(numericValue('-1/2'), -0.5);
  assert.equal(numericValue('1,25'), 1.25);
  assert.equal(numericValue('-.5'), -0.5);
  for (const s of ['1/0', '2x', '1e3', 'Infinity', '1,2,3', ''])
    assert.equal(numericValue(s), null);
});
test('state machine is terminal and editing requires a live deadline', () => {
  assert.equal(transition('IN_PROGRESS', 'SUBMIT'), 'SUBMITTED');
  assert.equal(transition('IN_PROGRESS', 'EXPIRE'), 'EXPIRED');
  assert.equal(transition('SUBMITTED', 'EXPIRE'), 'SUBMITTED');
  assert.equal(
    canEdit('IN_PROGRESS', '2026-11-27T00:00:01Z', Date.parse('2026-11-27T00:00:00Z')),
    true,
  );
  assert.equal(
    canEdit('IN_PROGRESS', '2026-11-27T00:00:00Z', Date.parse('2026-11-27T00:00:00Z')),
    false,
  );
  assert.equal(canEdit('SUBMITTED', '2099-01-01', 0), false);
});
test('true/false scoring covers all 16 patterns and the configured 0,1,2,3,6 curve', () => {
  const q = math.paper.questions[0]!;
  const key = math.key[q.id]!.value as boolean[];
  for (let mask = 0; mask < 16; mask++) {
    const values = key.map((v, i) => (mask & (1 << i) ? v : !v));
    const count = values.filter((v, i) => v === key[i]).length;
    const result = gradePaper(
      { ...math.paper, questions: [q] },
      math.key,
      { [q.id]: { value: values, flagged: false } },
      vsatScoring,
    );
    assert.equal(result.autoPoints, [0, 1, 2, 3, 6][count]);
  }
});
test('matching awards partial points and blanks do not count as correct', () => {
  const q = math.paper.questions[15]!,
    values = math.key[q.id]!.value as string[];
  const result = gradePaper(
    { ...math.paper, questions: [q] },
    math.key,
    { [q.id]: { value: [values[0]!, null, values[2]!, null], flagged: false } },
    vsatScoring,
  );
  assert.equal(result.autoPoints, 3);
});
test('short numeric answers use configured acceptance rules and do not change the stored response', () => {
  const q: Question = {
    id: 'fraction',
    number: 1,
    section: 1,
    kind: 'SHORT_ANSWER',
    prompt: { text: 'Một nửa' },
    maxPoints: 6,
  };
  const answers: AnswerMap = { fraction: { value: '-0,5', flagged: false } };
  const result = gradePaper(
    { questions: [q], passages: [], sections: [] },
    { fraction: { value: '-1/2', normalization: 'NUMBER', explanation: '' } },
    answers,
    vsatScoring,
  );
  assert.equal(result.autoPoints, 6);
  assert.equal(answers.fraction!.value, '-0,5');
});
for (const subject of subjects)
  test(`${subject.name}: complete paper shape, valid answer key and 150-point capacity`, () => {
    const { paper, key } = makePaper(subject);
    assert.equal(paper.questions.length, subject.questionCount);
    assert.equal(
      paper.questions.reduce((s, q) => s + q.maxPoints, 0),
      150,
    );
    assert.equal(new Set(paper.questions.map((q) => q.id)).size, paper.questions.length);
    const answers: AnswerMap = {};
    for (const q of paper.questions) {
      assert.ok(validAnswer(q, key[q.id]!.value));
      answers[q.id] = { value: key[q.id]!.value, flagged: false };
    }
    const result = gradePaper(paper, key, answers, vsatScoring);
    if (subject.slug === 'ngu-van') {
      assert.equal(result.autoPoints, 120);
      assert.equal(result.totalPoints, null);
      assert.equal(result.pendingManual, true);
      assert.equal(result.questions.at(-1)!.points, null);
    } else {
      assert.equal(result.totalPoints, 150);
      assert.equal(result.pendingManual, false);
    }
  });
