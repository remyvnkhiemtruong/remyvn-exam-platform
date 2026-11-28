import assert from 'node:assert/strict';
import test from 'node:test';
import { launchPapers } from '../../apps/api/prisma/launch-papers.ts';
import { validAnswer } from '../../packages/exam-core/src/index.ts';
import { vsatScoring } from '../../packages/exam-config/src/index.ts';
import { gradePaper } from '../../apps/api/src/scoring/vsat/score.ts';
import type { AnswerMap } from '../../packages/types/src/index.ts';
import { subjects } from '../../packages/exam-config/src/index.ts';

test('published practice set covers all eight subjects exactly once', () => {
  assert.deepEqual(launchPapers.map((p) => p.slug).sort(), subjects.map((s) => s.slug).sort());
  for (const paper of launchPapers)
    assert.equal(paper.minutes, subjects.find((s) => s.slug === paper.slug)!.minutes);
});

for (const item of launchPapers)
  test(`launch ${item.slug}: complete independent paper, answer key, passage references and grading`, () => {
    const { paper, key } = item;
    const essay = item.slug === 'ngu-van';
    assert.equal(paper.questions.length, essay ? 21 : 25);
    assert.equal(new Set(paper.questions.map((q) => q.id)).size, paper.questions.length);
    assert.equal(Object.keys(key).length, paper.questions.length);
    const answers: AnswerMap = {};
    for (const [index, q] of paper.questions.entries()) {
      assert.equal(q.number, index + 1);
      assert.equal(
        q.kind,
        index < 9
          ? 'TRUE_FALSE'
          : index < 15
            ? 'SINGLE_CHOICE'
            : index < 20
              ? 'MATCHING'
              : essay
                ? 'ESSAY'
                : 'SHORT_ANSWER',
      );
      assert.ok(validAnswer(q, key[q.id]!.value));
      assert.ok(key[q.id]!.explanation.length > 20);
      if (q.groupId) assert.ok(paper.passages.some((p) => p.id === q.groupId));
      answers[q.id] = { value: key[q.id]!.value, flagged: false };
    }
    assert.equal(
      paper.questions.reduce((sum, q) => sum + q.maxPoints, 0),
      150,
    );
    for (const section of paper.sections)
      assert.equal(
        paper.questions
          .filter((q) => q.section === section.id)
          .reduce((sum, q) => sum + q.maxPoints, 0),
        section.maxPoints,
      );
    const grade = gradePaper(paper, key, answers, vsatScoring);
    assert.equal(grade.autoPoints, essay ? 120 : 150);
    assert.equal(grade.pendingManual, essay);
    assert.equal(grade.totalPoints, essay ? null : 150);
    assert.equal(gradePaper(paper, key, {}, vsatScoring).autoPoints, 0);
  });
