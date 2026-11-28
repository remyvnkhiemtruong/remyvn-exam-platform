import { test } from 'node:test';
import assert from 'node:assert/strict';
import { monotonicRemaining } from '../../packages/exam-core/src/index.ts';
const server = '2026-11-28T00:00:00.000Z';
const deadline = '2026-11-28T00:01:00.000Z';
test('server-anchored countdown survives wall-clock changes and background gaps', () => {
  assert.equal(monotonicRemaining(deadline, server, 500, 500), 60);
  assert.equal(monotonicRemaining(deadline, server, 500, 30500), 30);
  assert.equal(monotonicRemaining(deadline, server, 500, 90500), 0);
  assert.equal(monotonicRemaining(deadline, server, 500, 0), 60);
});
test('reload resynchronizes against current server time without restoring consumed time', () => {
  assert.equal(monotonicRemaining(deadline, '2026-11-28T00:00:45.000Z', 0, 0), 15);
  assert.equal(monotonicRemaining(deadline, '2026-11-28T00:01:01.000Z', 0, 0), 0);
  assert.equal(monotonicRemaining('invalid', server, 0, 0), 0);
});
