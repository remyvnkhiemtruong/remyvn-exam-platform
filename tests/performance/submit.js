import http from 'k6/http';
import { check } from 'k6';
export const options = {
  vus: 100,
  duration: '30s',
  thresholds: { http_req_failed: ['rate<0.01'], http_req_duration: ['p(95)<1000'] },
};
// Provision one unique account per VU and a dedicated database before running. Never run on production by default.
export default function () {
  const base = __ENV.BASE_URL;
  if (!base) throw new Error('Set BASE_URL to the dedicated load-test API origin.');
  const origin = __ENV.WEB_ORIGIN ?? 'http://localhost:3000';
  const login = http.post(
    `${base}/api/v1/auth/login`,
    JSON.stringify({ username: `load.${__VU}`, password: __ENV.LOAD_PASSWORD }),
    { headers: { 'Content-Type': 'application/json', Origin: origin } },
  );
  if (!check(login, { 'login accepted': (r) => r.status === 201 })) return;
  const csrf = login.json('csrfToken');
  const params = {
    headers: { 'Content-Type': 'application/json', Origin: origin, 'X-CSRF-Token': String(csrf) },
  };
  const key = `00000000-0000-4000-8000-${String(__VU * 100000 + __ITER).padStart(12, '0')}`;
  const attempt = http.post(
    `${base}/api/v1/exams/vsat-toan-illustration-2026/attempts`,
    JSON.stringify({ mode: 'SIMULATION', idempotencyKey: key }),
    params,
  );
  if (!check(attempt, { 'attempt accepted': (r) => r.status === 201 })) return;
  const submitted = http.post(
    `${base}/api/v1/attempts/${attempt.json('id')}/submit`,
    JSON.stringify({ idempotencyKey: key }),
    params,
  );
  check(submitted, { 'submission accepted': (r) => r.status === 201 });
}
