import assert from 'node:assert/strict';
import test from 'node:test';
import {
  composeEndpoint,
  inspectedEndpoint,
  persistentDataVolume,
  localServiceUrl,
  serviceEndpoint,
} from '../../scripts/lib/local-services.mjs';

test('local database normalization preserves credentials and query options', () => {
  const url = localServiceUrl(
    'postgresql://exam:test%40value%3A123@localhost:55432/exam?schema=public&connection_limit=5',
    { database: 'exam_test' },
  );
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/exam_test');
  assert.equal(url.username, 'exam');
  assert.equal(url.password, 'test%40value%3A123');
  assert.equal(url.searchParams.get('schema'), 'public');
  assert.equal(url.searchParams.get('connection_limit'), '5');
});

test('actual Docker published port overrides stale environment port', () => {
  const endpoint = composeEndpoint('127.0.0.1:55433\r\n');
  const url = localServiceUrl('postgresql://exam:test@localhost:55432/exam', {
    endpoint,
    database: 'exam_test',
  });
  assert.deepEqual(serviceEndpoint(url), { host: '127.0.0.1', port: 55433 });
  assert.equal(url.pathname, '/exam_test');
});

test('Docker wildcard bindings resolve to loopback and prefer IPv4', () => {
  assert.deepEqual(composeEndpoint('[::]:55432\n0.0.0.0:55432\n'), {
    host: '127.0.0.1',
    port: 55432,
  });
  assert.deepEqual(composeEndpoint('[::1]:55432\n'), { host: '::1', port: 55432 });
});

test('Redis URL keeps database index and valid IPv6 URL syntax', () => {
  const url = localServiceUrl('redis://localhost:6379/2', {
    endpoint: { host: '::1', port: 56379 },
  });
  assert.equal(url.toString(), 'redis://[::1]:56379/2');
  assert.deepEqual(serviceEndpoint(url), { host: '::1', port: 56379 });
});

test('local verification rejects remote targets and invalid published ports', () => {
  assert.throws(() => localServiceUrl('postgresql://exam:test@db.example.com/exam'), /loopback/);
  for (const output of ['127.0.0.1:0', '127.0.0.1:65536', '192.0.2.10:55432'])
    assert.throws(() => composeEndpoint(output), /published loopback port/);
  assert.throws(() => localServiceUrl('not-a-url'), {
    message: 'Invalid local service URL. Check the local environment configuration.',
  });
});

test('port-command parsing accepts terminal color codes and Windows whitespace', () => {
  assert.deepEqual(composeEndpoint('\uFEFF\u001b[32m127.0.0.1:55432\u001b[0m\r\n'), {
    host: '127.0.0.1',
    port: 55432,
  });
});

test('inspect fallback selects only the requested TCP port and prefers local IPv4', () => {
  const output = JSON.stringify({
    '5432/udp': [{ HostIp: '0.0.0.0', HostPort: '1' }],
    '6379/tcp': [{ HostIp: '127.0.0.1', HostPort: '56379' }],
    '5432/tcp': [
      { HostIp: '::', HostPort: '55433' },
      { HostIp: '127.0.0.1', HostPort: '55433' },
    ],
  });
  assert.deepEqual(inspectedEndpoint(output, 5432), { host: '127.0.0.1', port: 55433 });
});

test('inspect fallback fails safely on absent ports, malformed JSON and nonlocal bindings', () => {
  for (const output of ['null', '{}', '{"5432/tcp":null}', '{"5432/tcp":[]}'])
    assert.throws(() => inspectedEndpoint(output, 5432), /no published TCP binding for port 5432/);
  assert.throws(() => inspectedEndpoint('not-json', 5432), /invalid port-mapping JSON/);
  for (const output of ['[]', '"unrecognized"', '1'])
    assert.throws(() => inspectedEndpoint(output, 5432), /invalid port-mapping JSON/);
  assert.throws(
    () => inspectedEndpoint('{"5432/tcp":[{"HostIp":"192.0.2.10","HostPort":"55432"}]}', 5432),
    /no usable published loopback/,
  );
});

test('missing Docker binding is distinguished from malformed or unsafe output', () => {
  for (const output of ['null', '{"5432/tcp":null}', '{"5432/tcp":[]}'])
    assert.throws(() => inspectedEndpoint(output, 5432), { code: 'NO_PUBLISHED_PORT' });
  assert.throws(() => composeEndpoint(':0\r\n'), /no usable published loopback/);
});

test('container repair identifies the existing PostgreSQL and Redis named volumes', () => {
  const mounts = JSON.stringify([
    { Type: 'volume', Name: 'exam_database', Destination: '/var/lib/postgresql/data' },
    { Type: 'volume', Name: 'exam_redis', Destination: '/data' },
  ]);
  assert.equal(persistentDataVolume(mounts, 'db'), 'exam_database');
  assert.equal(persistentDataVolume(mounts, 'redis'), 'exam_redis');
});

test('container repair refuses unverified, duplicate or non-volume data storage', () => {
  const volume = { Type: 'volume', Name: 'exam_database', Destination: '/var/lib/postgresql/data' };
  for (const output of [
    'not-json',
    'null',
    '[]',
    JSON.stringify([{ ...volume, Type: 'bind' }]),
    JSON.stringify([volume, volume]),
    JSON.stringify([{ ...volume, Name: '' }]),
  ])
    assert.throws(() => persistentDataVolume(output, 'db'), /volume|container repair/);
  assert.throws(() => persistentDataVolume(JSON.stringify([volume]), 'api'), /restricted/);
});
