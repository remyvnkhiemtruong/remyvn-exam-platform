import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { collectProcess, runProcess } from '../../scripts/lib/process.mjs';

test(
  'captured command waits for trailing pipe data after the exit event',
  { timeout: 10000 },
  async () => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough() });
    let finished = false;
    const pending = collectProcess(child, true).then((result) => {
      finished = true;
      return result;
    });
    child.emit('exit', 0);
    await Promise.resolve();
    assert.equal(finished, false, 'exit alone must not return incomplete output');
    child.stdout.end('127.0.0.1:55432\n');
    child.emit('close', 0);
    const result = await pending;
    assert.equal(result.code, 0);
    assert.equal(result.output, '127.0.0.1:55432\n');
  },
);

test('command capture preserves complete UTF-8 and failure exit status', async () => {
  const expected = 'Cổng kiểm tra PostgreSQL\n'.repeat(16000);
  const script = `process.stdout.end('Cổng kiểm tra PostgreSQL\\n'.repeat(16000)); process.exitCode = 23;`;
  const result = await runProcess(process.execPath, ['-e', script], { capture: true });
  assert.equal(result.code, 23);
  assert.equal(result.output, expected);
});

test(
  'a missing executable resolves as failure without waiting indefinitely',
  { timeout: 10000 },
  async () => {
    const result = await runProcess(path.resolve('.work/absent-test-executable'), [], {
      capture: true,
    });
    assert.equal(result.code, 1);
    assert.match(result.error, /ENOENT/);
    assert.equal(result.output, '');
  },
);
