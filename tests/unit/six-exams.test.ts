import test from 'node:test';
import assert from 'node:assert/strict';
import {
  examBlueprints,
  getExamBlueprint,
  getScoringRuleForExam,
  sectionedScoring,
} from '../../packages/exam-config/src/index.ts';
import { branchChoices, sectionedConfig } from '../../packages/exam-config/src/sectioned.ts';
import { validatePaperIntegrity } from '../../packages/exam-core/src/index.ts';
import { gradePaper } from '../../apps/api/src/scoring/vsat/score.ts';
import { newExamPapers } from '../../apps/api/prisma/new-exam-papers.ts';
import type { Paper } from '../../packages/types/src/index.ts';

test('all six exam blueprints are defined and HSA is distinct from QDA', () => {
  const codes = ['VSAT', 'HSA', 'QDA', 'VACT', 'HSCA', 'THPT'] as const;
  for (const code of codes) {
    const bp = getExamBlueprint(code);
    assert.ok(bp, `Missing blueprint for ${code}`);
    assert.equal(bp.code, code);
  }
  assert.deepEqual(sectionedConfig.HSA.minutes, [75, 60, 60]);
  assert.deepEqual(sectionedConfig.QDA.minutes, [80, 55, 60]);
  assert.equal(branchChoices('HSA').length, 11); // C(5,3) = 10 science + 1 English
  assert.equal(branchChoices('QDA').length, 5); // 4 pairs + 1 English
  assert.equal(examBlueprints.VACT.deliveryModeOfficial, 'PAPER_BASED');
  assert.equal(examBlueprints.VACT.platformDeliveryMode, 'ONLINE_PRACTICE');
  assert.equal(examBlueprints.VACT.scaledScoreType, 'IRT_CALIBRATED_REQUIRED');
});

test('getScoringRuleForExam returns sectionedScoring for HSA and QDA', () => {
  assert.equal(getScoringRuleForExam('HSA').id, sectionedScoring.id);
  assert.equal(getScoringRuleForExam('QDA').id, sectionedScoring.id);
  assert.equal(getScoringRuleForExam('HSA').singleChoice, 1);
  assert.equal(getScoringRuleForExam('QDA').shortAnswer, 1);
  assert.equal(getScoringRuleForExam('THPT', 'thpt-toan').shortAnswer, 0.5);
  assert.equal(getScoringRuleForExam('THPT', 'thpt-vat-li').shortAnswer, 0.25);
});

test('pilot questions are excluded from scored maxPoints and autoPoints', () => {
  const paper: Paper = {
    sections: [{ id: 1, title: 'Phần 1', instruction: '', maxPoints: 1 }],
    passages: [],
    questions: [
      {
        id: 'q1',
        number: 1,
        section: 1,
        kind: 'SINGLE_CHOICE',
        prompt: { text: 'Scored question' },
        options: [
          { id: 'A', content: { text: '1' } },
          { id: 'B', content: { text: '2' } },
        ],
        maxPoints: 1,
      },
      {
        id: 'q2-pilot',
        number: 2,
        section: 1,
        kind: 'SINGLE_CHOICE',
        prompt: { text: 'Pilot question' },
        options: [
          { id: 'A', content: { text: '1' } },
          { id: 'B', content: { text: '2' } },
        ],
        maxPoints: 1,
        isPilot: true,
      },
    ],
  };
  const grade = gradePaper(
    paper,
    {
      q1: { value: 'A', explanation: '' },
      'q2-pilot': { value: 'A', explanation: '' },
    },
    {
      q1: { value: 'A', flagged: false },
      'q2-pilot': { value: 'A', flagged: false },
    },
    sectionedScoring,
  );
  assert.equal(grade.maxPoints, 1);
  assert.equal(grade.autoPoints, 1);
  assert.equal(grade.questions[1]?.points, 0);
  assert.equal(grade.questions[1]?.maxPoints, 0);
  assert.equal(grade.questions[1]?.correct, null);
});

test('all seeded papers in newExamPapers pass validatePaperIntegrity', () => {
  for (const seed of newExamPapers) {
    const result = validatePaperIntegrity(seed.paper, seed.maxPoints);
    assert.equal(
      result.valid,
      true,
      `Paper ${seed.id} failed integrity check: ${result.errors.join('; ')}`,
    );
  }
});


test('validatePaperIntegrity rejects duplicate IDs, duplicate numbers, negative points, and mismatches', () => {
  const basePaper: Paper = {
    sections: [{ id: 1, title: 'Phần 1', instruction: '', maxPoints: 2 }],
    passages: [],
    questions: [
      {
        id: 'q1',
        number: 1,
        section: 1,
        kind: 'SINGLE_CHOICE',
        prompt: { text: 'Q1' },
        options: [{ id: 'A', content: { text: 'A' } }],
        maxPoints: 1,
      },
      {
        id: 'q1',
        number: 1,
        section: 1,
        kind: 'SINGLE_CHOICE',
        prompt: { text: 'Q2' },
        options: [{ id: 'A', content: { text: 'A' } }],
        maxPoints: -1,
      },
    ],
  };
  const check = validatePaperIntegrity(basePaper, 10);
  assert.equal(check.valid, false);
  assert.ok(check.errors.some((e) => e.includes('Trùng mã câu hỏi')));
  assert.ok(check.errors.some((e) => e.includes('Trùng số thứ tự câu hỏi')));
  assert.ok(check.errors.some((e) => e.includes('điểm tối đa âm')));
  assert.ok(check.errors.some((e) => e.includes('khai báo tổng 10 điểm')));
});

test('gradePaper handles THPT TRUE_FALSE tiered scoring and ESSAY pendingManual', () => {
  const paper: Paper = {
    sections: [
      { id: 1, title: 'Đúng/Sai', instruction: '', maxPoints: 1 },
      { id: 2, title: 'Tự luận', instruction: '', maxPoints: 6 },
    ],
    passages: [],
    questions: [
      {
        id: 'tf1',
        number: 1,
        section: 1,
        kind: 'TRUE_FALSE',
        prompt: { text: 'TF' },
        statements: [{ text: 'a' }, { text: 'b' }, { text: 'c' }, { text: 'd' }],
        maxPoints: 1,
      },
      {
        id: 'es1',
        number: 2,
        section: 2,
        kind: 'ESSAY',
        prompt: { text: 'Essay' },
        maxPoints: 6,
      },
    ],
  };
  const grade = gradePaper(
    paper,
    {
      tf1: { value: [true, false, true, false], explanation: '' },
      es1: { value: '', explanation: '' },
    },
    {
      tf1: { value: [true, false, true, true], flagged: false }, // 3/4 correct => 0.5
      es1: { value: 'Bài làm tự luận', flagged: false },
    },
    getScoringRuleForExam('THPT', 'thpt-ngu-van'),
  );
  assert.equal(grade.autoPoints, 0.5);
  assert.equal(grade.pendingManual, true);
  assert.equal(grade.totalPoints, null);
  assert.equal(grade.questions[1]?.points, null);
});
