import test from 'node:test';
import assert from 'node:assert/strict';
import {
  initialPhase,
  stepPhase,
  advanceDue,
  selectedPaper,
  currentPaper,
} from '../../packages/exam-core/src/sections.ts';
import { buildSectionedPaper, sectionScoring } from '../../apps/api/prisma/sectioned-papers.ts';
import { gradePaper } from '../../apps/api/src/scoring/vsat/score.ts';
import { validAnswer } from '../../packages/exam-core/src/index.ts';
import type { AnswerMap, SectionPhase } from '../../packages/types/src/index.ts';

for (const code of ['HSA', 'QDA'] as const) {
  const { paper, key } = buildSectionedPaper(code);
  const rules = paper.sectioned!;
  test(`${code}: researched timing, choices and base item counts`, () => {
    assert.deepEqual(rules.minutes, code === 'HSA' ? [75, 60, 60] : [80, 55, 60]);
    assert.equal(rules.branches.length, code === 'HSA' ? 11 : 5);
    assert.equal(paper.questions.filter((q) => q.kind === 'SHORT_ANSWER').length, 15);
    assert.equal(paper.questions.filter((q) => q.section === 2).length, 50);
  });
  test(`${code}: every selected branch has exactly 150 valid questions and scores out of 150`, () => {
    for (const branch of rules.branches) {
      assert.equal(branch.questions.length, 50);
      const selected = selectedPaper(paper, {
        section: 3,
        stage: 'DONE',
        branch: branch.id,
        deadline: new Date().toISOString(),
      });
      assert.equal(selected.questions.length, 150);
      assert.equal(new Set(selected.questions.map((q) => q.id)).size, 150);
      assert.deepEqual(
        selected.questions.map((q) => q.number),
        Array.from({ length: 150 }, (_, i) => i + 1),
      );
      const answers: AnswerMap = {};
      for (const q of selected.questions) {
        assert.ok(validAnswer(q, key[q.id]!.value));
        answers[q.id] = { value: key[q.id]!.value, flagged: false };
      }
      assert.equal(gradePaper(selected, key, answers, sectionScoring).totalPoints, 150);
      assert.equal(gradePaper(selected, key, {}, sectionScoring).totalPoints, 0);
      assert.equal(selected.sectioned, undefined);
    }
  });
  test(`${code}: future questions are withheld and sequential completion is terminal`, () => {
    let phase = initialPhase(rules, 0);
    assert.equal(currentPaper(paper, phase).questions.length, 0);
    if (phase.stage === 'CHOICE') phase = stepPhase(rules, phase, 0, rules.branches[0]!.id);
    phase = stepPhase(rules, phase, 1000);
    assert.equal(phase.stage, 'ANSWER');
    assert.ok(currentPaper(paper, phase).questions.every((q) => q.section === 1));
    assert.equal(currentPaper(paper, phase).sectioned, undefined);
    const complete = advanceDue(rules, phase, 24 * 3600000, () => rules.branches[0]!.id);
    assert.equal(complete.stage, 'DONE');
    assert.equal(complete.section, 3);
    assert.equal(stepPhase(rules, complete, 25 * 3600000), complete);
  });
  test(`${code}: reconnect never extends an expired part deadline`, () => {
    const phase: SectionPhase = {
      section: 1,
      stage: 'ANSWER',
      branch: rules.branches[0]!.id,
      deadline: new Date(1000).toISOString(),
    };
    const due = advanceDue(rules, phase, 1001, () => rules.branches[0]!.id);
    assert.equal(due.section, 2);
    assert.equal(due.stage, 'INTRO');
    assert.equal(Date.parse(due.deadline), 1000 + rules.introSeconds * 1000);
    assert.equal(advanceDue(rules, phase, 90000000, () => rules.branches[0]!.id).stage, 'DONE');
  });
}
test('choice action rejects unknown branch and does not mutate state', () => {
  const rules = buildSectionedPaper('QDA').paper.sectioned!;
  const phase = initialPhase(rules, 0);
  const before = structuredClone(phase);
  assert.throws(() => stepPhase(rules, phase, 1, 'nonexistent'));
  assert.deepEqual(phase, before);
});
