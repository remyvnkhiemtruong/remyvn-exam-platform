import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = path.resolve(import.meta.dirname, '..');
const origin = process.env.DEPLOY_ORIGIN || 'https://36.50.135.241:8443';
const reportFile = path.join(root, 'verification-results/public-deployment.json');
const report = { checkedAt: new Date().toISOString(), origin, passed: false, checks: [] };

const PUBLIC_PAGE_ROUTES = ['/login', '/dang-ky', '/policy', '/help'];
const PROTECTED_ROUTES = ['/', '/vsat', '/hsa', '/qda', '/exams'];
const VSAT_ORIGINALS = [
  ['ngu-van', 21, 90],
  ['lich-su', 25, 60],
  ['toan', 25, 90],
  ['tieng-anh', 25, 60],
  ['vat-li', 25, 60],
  ['hoa-hoc', 25, 60],
  ['sinh-hoc', 25, 60],
  ['dia-li', 25, 60],
];

function loadCredentials() {
  return Object.fromEntries(
    fs
      .readFileSync(path.join(root, '.work/deploy/accounts.env'), 'utf8')
      .trim()
      .split(/\r?\n/)
      .filter((line) => line.includes('='))
      .map((line) => {
        const at = line.indexOf('=');
        return [line.slice(0, at), line.slice(at + 1)];
      }),
  );
}

async function call(route, init = {}) {
  const response = await fetch(`${origin}/api/v1${route}`, {
    ...init,
    signal: AbortSignal.timeout(20000),
  });
  assert.ok(response.ok, `${route}: HTTP ${response.status}`);
  return { response, body: await response.json() };
}

async function verifyAuthenticatedExamMetadata(cookie) {
  const headers = { Cookie: cookie };
  for (const [slug, count, minutes] of VSAT_ORIGINALS) {
    const { body } = await call(`/exams/vsat-${slug}-original-01-2026`, { headers });
    assert.equal(body.questionCount, count);
    assert.equal(body.minutes, minutes);
    assert.equal(body.maxPoints, 150);
    assert.doesNotMatch(JSON.stringify(body), /answerKey|explanation|passwordHash/);
    report.checks.push(`published ${slug}: ${count} questions, ${minutes} minutes, 150 points`);
  }
  for (const code of ['hsa', 'qda']) {
    const { body } = await call(`/exams/${code}-practice-2026-01`, { headers });
    assert.equal(body.questionCount, 150);
    assert.equal(body.minutes, 195);
    assert.equal(body.maxPoints, 150);
    assert.equal(body.typeCode, code.toUpperCase());
    assert.doesNotMatch(JSON.stringify(body), /answerKey|scoringRule|branches/);
    report.checks.push(`${code}: published paper and section metadata`);
  }
}

async function main() {
  const credentials = loadCredentials();

  await call('/ready');
  report.checks.push('public TLS and API readiness');

  for (const route of PUBLIC_PAGE_ROUTES) {
    const response = await fetch(origin + route, {
      redirect: 'manual',
      signal: AbortSignal.timeout(20000),
    });
    assert.equal(response.status, 200, `${route}: expected HTTP 200, got HTTP ${response.status}`);
  }
  report.checks.push('public routes (/login, /dang-ky, /policy, /help) return HTTP 200');

  const health = await fetch(origin + '/api/health', {
    redirect: 'manual',
    signal: AbortSignal.timeout(20000),
  });
  assert.equal(health.status, 200, `/api/health: expected HTTP 200, got HTTP ${health.status}`);
  const healthBody = await health.json();
  assert.equal(healthBody.status, 'ok', '/api/health: unexpected payload');
  report.checks.push('web /api/health returns HTTP 200');

  const preview = await fetch(origin + '/images/vsat-room-preview.webp', {
    redirect: 'manual',
    signal: AbortSignal.timeout(20000),
  });
  assert.equal(
    preview.status,
    200,
    `/images/vsat-room-preview.webp: expected HTTP 200, got HTTP ${preview.status}`,
  );
  assert.match(preview.headers.get('content-type') ?? '', /image\/webp/);
  report.checks.push('real room preview asset returns HTTP 200');

  for (const route of PROTECTED_ROUTES) {
    const response = await fetch(origin + route, {
      redirect: 'manual',
      signal: AbortSignal.timeout(20000),
    });
    assert.ok(
      response.status === 307 || response.status === 302,
      `${route}: expected 307/302 redirect to /login, got HTTP ${response.status}`,
    );
    const location = response.headers.get('location') ?? '';
    assert.ok(location, `${route}: missing Location header on redirect`);
    assert.equal(
      new URL(location, origin).pathname,
      '/login',
      `${route}: expected redirect to /login, got ${location}`,
    );
  }
  report.checks.push('protected routes (/, /vsat, /hsa, /qda, /exams) redirect to /login');

  const unauthExam = await fetch(`${origin}/api/v1/exams/vsat-ngu-van-original-01-2026`, {
    redirect: 'manual',
    signal: AbortSignal.timeout(20000),
  });
  assert.equal(
    unauthExam.status,
    401,
    `unauthenticated /api/v1/exams/vsat-ngu-van-original-01-2026: expected HTTP 401, got HTTP ${unauthExam.status}`,
  );
  report.checks.push('unauthenticated catalog endpoint returns HTTP 401');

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
    const session = cookies.find((cookie) => /^exam_session=[^;\s]+/.test(cookie));
    assert.ok(session, 'Missing active exam_session cookie');
    assert.match(session, /;\s*Secure/i);
    assert.match(session, /;\s*HttpOnly/i);
    assert.match(session, /;\s*Path=\/(?:;|$)/i);
    const cookie = session.split(';')[0];
    let loggedOut = false;
    try {
      const me = await call('/auth/me', { headers: { Cookie: cookie } });
      assert.equal(me.body.user.username, username);
      if (role === 'TEACHER') {
        if (!me.body.user.mustChangePassword && !me.body.user.mustLinkGoogle) {
          await verifyAuthenticatedExamMetadata(cookie);
        } else {
          const pending = [
            me.body.user.mustChangePassword ? 'mustChangePassword' : null,
            me.body.user.mustLinkGoogle ? 'mustLinkGoogle' : null,
          ]
            .filter(Boolean)
            .join(', ');
          const note = `teacher authenticated /api/v1/exams/:id metadata checks skipped (${pending} pending first-login onboarding)`;
          console.log(`Note: ${note}`);
          report.checks.push(note);
        }
      }
      await call('/auth/logout', {
        method: 'POST',
        headers: { Origin: origin, Cookie: cookie, 'X-CSRF-Token': body.csrfToken },
      });
      loggedOut = true;
    } finally {
      if (!loggedOut) {
        await fetch(`${origin}/api/v1/auth/logout`, {
          method: 'POST',
          headers: { Origin: origin, Cookie: cookie, 'X-CSRF-Token': body.csrfToken },
          signal: AbortSignal.timeout(10000),
        }).catch(() => {});
      }
    }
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
