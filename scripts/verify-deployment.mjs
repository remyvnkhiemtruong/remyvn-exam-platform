import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = path.resolve(import.meta.dirname, '..');
const origin = 'https://36.50.135.241:8443';
const reportFile = path.join(root, 'verification-results/public-deployment.json');
const report = { checkedAt: new Date().toISOString(), origin, passed: false, checks: [] };
const credentials = Object.fromEntries(
  fs
    .readFileSync(path.join(root, '.work/deploy/accounts.env'), 'utf8')
    .trim()
    .split(/\r?\n/)
    .map((line) => {
      const at = line.indexOf('=');
      return [line.slice(0, at), line.slice(at + 1)];
    }),
);
async function call(route, init = {}) {
  const response = await fetch(`${origin}/api/v1${route}`, {
    ...init,
    signal: AbortSignal.timeout(20000),
  });
  assert.ok(response.ok, `${route}: HTTP ${response.status}`);
  return { response, body: await response.json() };
}
async function main() {
  await call('/ready');
  report.checks.push('public TLS and API readiness');
  for (const route of [
    '/',
    '/login',
    '/vsat',
    '/hsa',
    '/qda',
    '/exams',
    '/exams?type=HSA',
    '/exams?type=QDA',
  ]) {
    const response = await fetch(origin + route, { signal: AbortSignal.timeout(20000) });
    assert.ok(response.ok, `${route}: HTTP ${response.status}`);
  }
  report.checks.push('public portal, login, three exam overviews and cross-exam bank');
  const preview = await fetch(origin + '/images/vsat-room-preview.webp', {
    signal: AbortSignal.timeout(20000),
  });
  assert.ok(preview.ok, 'Room preview asset is missing');
  assert.match(preview.headers.get('content-type') ?? '', /image\/webp/);
  report.checks.push('real room preview asset');
  for (const [slug, count, minutes] of [
    ['ngu-van', 21, 90],
    ['lich-su', 25, 60],
    ['toan', 25, 90],
    ['tieng-anh', 25, 60],
    ['vat-li', 25, 60],
    ['hoa-hoc', 25, 60],
    ['sinh-hoc', 25, 60],
    ['dia-li', 25, 60],
  ]) {
    const { body } = await call(`/exams/vsat-${slug}-original-01-2026`);
    assert.equal(body.questionCount, count);
    assert.equal(body.minutes, minutes);
    assert.equal(body.maxPoints, 150);
    assert.doesNotMatch(JSON.stringify(body), /answerKey|explanation|passwordHash/);
    report.checks.push(`published ${slug}: ${count} questions, ${minutes} minutes, 150 points`);
  }
  for (const code of ['hsa', 'qda']) {
    const { body } = await call(`/exams/${code}-practice-2026-01`);
    assert.equal(body.questionCount, 150);
    assert.equal(body.minutes, 195);
    assert.equal(body.maxPoints, 150);
    assert.equal(body.typeCode, code.toUpperCase());
    assert.doesNotMatch(JSON.stringify(body), /answerKey|scoringRule|branches/);
    report.checks.push(`${code}: published paper and section metadata`);
  }
  for (const role of ['STUDENT', 'TEACHER']) {
    const username = credentials[`${role}_USERNAME`];
    const password = credentials[`${role}_PASSWORD`];
    assert.ok(username && password, `Missing private credentials for ${role}`);
    const { response, body } = await call('/auth/login', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    assert.equal(body.user.username, username);
    assert.deepEqual(body.user.roles, [role]);
    const cookies = response.headers.getSetCookie();
    const session = cookies.find((cookie) => cookie.startsWith('exam_session='));
    assert.ok(session);
    assert.match(session, /;\s*Secure/i);
    assert.match(session, /;\s*HttpOnly/i);
    const cookie = session.split(';')[0];
    const me = await call('/auth/me', { headers: { Cookie: cookie } });
    assert.equal(me.body.user.username, username);
    await call('/auth/logout', {
      method: 'POST',
      headers: { Origin: origin, Cookie: cookie, 'X-CSRF-Token': body.csrfToken },
    });
    report.checks.push(`${role.toLowerCase()} login, secure session and logout`);
  }
  report.passed = true;
}
try {
  await main();
  console.log('Public deployment checks passed. No practice attempts were created.');
} catch (error) {
  report.error = error instanceof Error ? error.message : 'Verification failed';
  console.error(report.error);
  process.exitCode = 1;
} finally {
  fs.mkdirSync(path.dirname(reportFile), { recursive: true });
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n');
  console.log('Report: verification-results/public-deployment.json');
}
