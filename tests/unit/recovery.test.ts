import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  recoverDraft,
  answersEqual,
  type OfflineRecord,
} from '../../packages/exam-core/src/index.ts';
import { makePaper } from '../../apps/api/prisma/fixtures.ts';
import { subjects } from '../../packages/exam-config/src/index.ts';
import type { Attempt } from '../../packages/types/src/index.ts';
const paper = makePaper(subjects[0]!).paper;
const qid = paper.questions[0]!.id;
function attempt(): Attempt {
  return {
    id: 'attempt-a',
    candidate: { id: 'owner-a', username: 'test', fullName: 'Test', roles: ['STUDENT'] },
    revision: 2,
    answers: {},
    currentQuestion: 1,
    paper,
  } as Attempt;
}
function draft(): OfflineRecord {
  return {
    attemptId: 'attempt-a',
    ownerId: 'owner-a',
    serverRevision: 2,
    currentQuestion: 4,
    updatedAt: 1,
    dirtyIds: [qid],
    answers: { [qid]: { value: [false, null, true, null], flagged: true } },
  };
}
test('recovery overlays valid dirty answers and restores position at the same revision', () => {
  const state = recoverDraft(attempt(), draft());
  assert.equal(state.conflict, false);
  assert.deepEqual(state.answers[qid]!.value, [false, null, true, null]);
  assert.equal(state.currentQuestion, 4);
  assert.deepEqual(state.dirtyIds, [qid]);
});
test('recovery never loads a different user or attempt draft', () => {
  for (const patch of [{ ownerId: 'another-owner' }, { attemptId: 'another-attempt' }]) {
    const state = recoverDraft(attempt(), { ...draft(), ...patch });
    assert.deepEqual(state.answers, {});
    assert.deepEqual(state.dirtyIds, []);
  }
});
test('a committed save with a lost response is recognized when values already match', () => {
  const server = {
    ...attempt(),
    revision: 3,
    answers: { [qid]: { value: [false, null, true, null], flagged: true } },
  };
  const state = recoverDraft(server, draft());
  assert.equal(state.conflict, false);
  assert.deepEqual(state.dirtyIds, []);
  assert.equal(state.currentQuestion, 4);
});
test('divergent stale answers cause a conflict and never mutate the original draft', () => {
  const local = draft();
  const before = JSON.stringify(local);
  const state = recoverDraft({ ...attempt(), revision: 3 }, local);
  assert.equal(state.conflict, true);
  assert.deepEqual(state.answers, {});
  assert.equal(JSON.stringify(local), before);
});
test('invalid draft values and unknown question identifiers cannot be restored', () => {
  const invalidValue = draft();
  invalidValue.answers[qid]!.value = ['A'];
  assert.equal(recoverDraft(attempt(), invalidValue).conflict, true);
  const unknown = draft();
  unknown.dirtyIds = ['unknown'];
  assert.equal(recoverDraft(attempt(), unknown).conflict, true);
});
test('invalid local question positions fall back to the server position', () => {
  assert.equal(recoverDraft(attempt(), { ...draft(), currentQuestion: 10000 }).currentQuestion, 1);
});
test('lost acknowledgements tolerate PostgreSQL JSON field ordering but preserve value and flag changes', () => {
  assert.equal(answersEqual({ value: 'A', flagged: true }, { flagged: true, value: 'A' }), true);
  assert.equal(answersEqual({ value: 'A', flagged: true }, { flagged: false, value: 'A' }), false);
  assert.equal(answersEqual({ value: 'A', flagged: true }, { flagged: true, value: 'B' }), false);
  assert.equal(answersEqual({ value: '', flagged: false }, undefined), false);
});
