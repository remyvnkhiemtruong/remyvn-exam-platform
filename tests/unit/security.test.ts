import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digest, hashPassword, token, verifyPassword } from '../../apps/api/src/common/security.ts';
test('passwords have unique salted scrypt hashes and reject the wrong password', async () => {
  const [first, second] = await Promise.all([
    hashPassword('test-only-unicode-mật-khẩu'),
    hashPassword('test-only-unicode-mật-khẩu'),
  ]);
  assert.notEqual(first, second);
  assert.equal(await verifyPassword('test-only-unicode-mật-khẩu', first), true);
  assert.equal(await verifyPassword('wrong', first), false);
  assert.equal(await verifyPassword('anything', 'malformed'), false);
});
test('opaque session tokens are unpredictable and hashed before storage', () => {
  const a = token(),
    b = token();
  assert.equal(a.length, 64);
  assert.notEqual(a, b);
  assert.equal(digest(a).length, 64);
  assert.notEqual(digest(a), a);
});
