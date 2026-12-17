import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
const requireApi = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { createApp } = requireApi(
  './dist/apps/api/src/main.js',
) as typeof import('../../apps/api/src/main.ts');
const { DbService } = requireApi(
  './dist/apps/api/src/common/db.service.js',
) as typeof import('../../apps/api/src/common/db.service.ts');
let app: Awaited<ReturnType<typeof createApp>>, db: InstanceType<typeof DbService>;
const origin = process.env.WEB_ORIGIN ?? 'http://localhost:3000';
function client() {
  return request.agent(app.getHttpServer());
}
type Agent = ReturnType<typeof client>;
async function login(agent: Agent, name = 'student.dev') {
  const password =
    name === 'student.dev' ? process.env.DEV_STUDENT_PASSWORD : process.env.DEV_OTHER_PASSWORD;
  if (!password) throw new Error('Integration tests require seeded development credentials.');
  const r = await agent
    .post('/api/v1/auth/login')
    .set('Origin', origin)
    .send({ username: name, password })
    .expect(201);
  return r.body.csrfToken as string;
}
async function start(agent: Agent, csrf: string) {
  return (
    await agent
      .post('/api/v1/exams/vsat-toan-illustration-2026/attempts')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .send({ mode: 'SIMULATION', idempotencyKey: randomUUID() })
      .expect(201)
  ).body.id as string;
}
const INTEGRATION_TEST_USERNAMES = ['student.dev', 'other.dev'] as const;
const INTEGRATION_TEST_EXAM_IDS = [
  'vsat-toan-illustration-2026',
  'hsa-practice-2026-01',
  'qda-practice-2026-01',
] as const;

async function cleanupTestAttempts(
  prisma: InstanceType<typeof DbService>,
  examIds: readonly string[] = INTEGRATION_TEST_EXAM_IDS,
) {
  const databaseUrl = process.env.DATABASE_URL;
  if (
    !databaseUrl ||
    process.env.NODE_ENV === 'production' ||
    !new URL(databaseUrl).pathname.endsWith('_test')
  ) {
    throw new Error('Test attempt cleanup requires the dedicated _test database.');
  }
  const baseWhere = {
    status: 'IN_PROGRESS',
    user: { username: { in: [...INTEGRATION_TEST_USERNAMES] } },
    version: { examId: { in: [...examIds] } },
  };
  await prisma.examAttempt.deleteMany({
    where: { ...baseWhere, submission: { is: null } },
  });
  await prisma.examAttempt.updateMany({
    where: baseWhere,
    data: { status: 'EXPIRED', submittedAt: new Date() },
  });
}

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error('Use a dedicated test PostgreSQL database.');
  if (
    process.env.NODE_ENV === 'production' ||
    !new URL(process.env.DATABASE_URL).pathname.endsWith('_test')
  )
    throw new Error(
      'Integration tests require a dedicated database whose name ends in _test. Run scripts/verify-local.mjs.',
    );
  app = await createApp();
  await app.init();
  db = app.get(DbService);
  await cleanupTestAttempts(db);
});
afterAll(async () => {
  if (db) {
    await cleanupTestAttempts(db);
  }
  await app?.close();
});
describe('real PostgreSQL API', () => {
  it('requires auth for catalog routes and returns registry, eight subjects and paginated catalog without answer keys', async () => {
    await request(app.getHttpServer()).get('/api/v1/exam-types').expect(401);
    await request(app.getHttpServer()).get('/api/v1/exam-types/VSAT/subjects').expect(401);
    await request(app.getHttpServer()).get('/api/v1/exams?pageSize=2').expect(401);

    const a = client();
    await login(a);
    const types = await a.get('/api/v1/exam-types').expect(200);
    expect(types.body).toHaveLength(6);
    const subjects = await a.get('/api/v1/exam-types/VSAT/subjects').expect(200);
    expect(subjects.body).toHaveLength(8);
    const catalog = await a.get('/api/v1/exams?pageSize=2').expect(200);
    expect(catalog.body.items).toHaveLength(2);
    expect(JSON.stringify(catalog.body)).not.toContain('answerKey');
  });
  it('requires auth, matching origin and CSRF before writes', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/exams/vsat-toan-illustration-2026/attempts')
      .set('Origin', origin)
      .send({ mode: 'PRACTICE', idempotencyKey: randomUUID() })
      .expect(401);
    const a = client(),
      csrf = await login(a);
    await a
      .post('/api/v1/exams/vsat-toan-illustration-2026/attempts')
      .set('Origin', origin)
      .send({ mode: 'PRACTICE', idempotencyKey: randomUUID() })
      .expect(403);
    await a
      .post('/api/v1/exams/vsat-toan-illustration-2026/attempts')
      .set('Origin', 'https://untrusted.example')
      .set('X-CSRF-Token', csrf)
      .send({ mode: 'PRACTICE', idempotencyKey: randomUUID() })
      .expect(403);
  });
  it('creates once, hides solutions, enforces ownership, recovers answers and submits once', async () => {
    const a = client(),
      csrf = await login(a),
      key = randomUUID();
    const create = () =>
      a
        .post('/api/v1/exams/vsat-toan-illustration-2026/attempts')
        .set('Origin', origin)
        .set('X-CSRF-Token', csrf)
        .send({ mode: 'SIMULATION', idempotencyKey: key });
    const first = await create(),
      second = await create();
    expect(first.body.id).toBe(second.body.id);
    const id = first.body.id;
    const active = await a.get(`/api/v1/attempts/${id}`).expect(200);
    expect(JSON.stringify(active.body)).not.toMatch(/answerKey|explanation|scoringRule/);
    const qid = active.body.paper.questions[0].id;
    await a.get(`/api/v1/attempts/${id}/review`).expect(403);
    const other = client();
    await login(other, 'other.dev');
    await other.get(`/api/v1/attempts/${id}`).expect(404);
    const patch = {
      baseRevision: 0,
      changes: { [qid]: { value: [false, false, false, false], flagged: true } },
    };
    await a
      .patch(`/api/v1/attempts/${id}/answers`)
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .send(patch)
      .expect(200);
    await a
      .patch(`/api/v1/attempts/${id}/answers`)
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .send(patch)
      .expect(409);
    const restored = await a.get(`/api/v1/attempts/${id}`).expect(200);
    expect(restored.body.deadline).toBe(active.body.deadline);
    expect(restored.body.answers[qid].value).toEqual([false, false, false, false]);
    for (let n = 0; n < 2; n++)
      await a
        .post(`/api/v1/attempts/${id}/submit`)
        .set('Origin', origin)
        .set('X-CSRF-Token', csrf)
        .send({ idempotencyKey: randomUUID() })
        .expect(201);
    expect(await db.submission.count({ where: { attemptId: id } })).toBe(1);
    await a
      .patch(`/api/v1/attempts/${id}/answers`)
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .send({ ...patch, baseRevision: 1 })
      .expect(409);
    const result = await a.get(`/api/v1/attempts/${id}/result`).expect(200);
    expect(result.body.grade.totalPoints).not.toBeNull();
  });
  it('expires on the server and rejects late answers even if the browser was closed', async () => {
    const a = client(),
      csrf = await login(a),
      id = await start(a, csrf);
    await db.examAttempt.update({ where: { id }, data: { deadline: new Date(Date.now() - 5000) } });
    await a
      .patch(`/api/v1/attempts/${id}/answers`)
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .send({ baseRevision: 0, changes: {} })
      .expect(409);
    const state = await db.examAttempt.findUniqueOrThrow({ where: { id } });
    expect(state.status).toBe('EXPIRED');
    expect(state.grade).not.toBeNull();
  });
  it('enforces reviewPolicy AT_TIME and NEVER even when answersPublished is true', async () => {
    const a = client(),
      csrf = await login(a),
      id = await start(a, csrf);
    const examId = 'vsat-toan-illustration-2026';
    await db.exam.update({
      where: { id: examId },
      data: {
        answersPublished: true,
        reviewPolicy: 'AT_TIME',
        releaseAt: new Date(Date.now() + 86400000),
      },
    });
    try {
      await a
        .post(`/api/v1/attempts/${id}/submit`)
        .set('Origin', origin)
        .set('X-CSRF-Token', csrf)
        .send({ idempotencyKey: randomUUID() })
        .expect(201);

      // answersPublished=true + AT_TIME + future releaseAt -> 403
      await a.get(`/api/v1/attempts/${id}/review`).expect(403);

      // answersPublished=true + AT_TIME + past releaseAt -> 200 with verified solutions
      await db.exam.update({
        where: { id: examId },
        data: {
          answersPublished: true,
          reviewPolicy: 'AT_TIME',
          releaseAt: new Date(Date.now() - 60_000),
        },
      });
      const review = await a.get(`/api/v1/attempts/${id}/review`).expect(200);
      expect(review.body.paper.questions.length).toBeGreaterThan(0);
      expect(review.body.grade).toBeDefined();
      for (const q of review.body.paper.questions as Array<{ id: string }>) {
        expect(review.body.solutions[q.id]).toBeDefined();
        expect(review.body.solutions[q.id].value).not.toBeUndefined();
      }

      // answersPublished=true + NEVER -> 403
      await db.exam.update({
        where: { id: examId },
        data: {
          answersPublished: true,
          reviewPolicy: 'NEVER',
          releaseAt: new Date(Date.now() - 60_000),
        },
      });
      await a.get(`/api/v1/attempts/${id}/review`).expect(403);
    } finally {
      await db.exam.update({
        where: { id: examId },
        data: { reviewPolicy: 'AFTER_SUBMISSION', answersPublished: false, releaseAt: null },
      });
    }
  });
  it('rejects mutation of published exam snapshots', async () => {
    await expect(
      db.examVersion.update({
        where: { id: 'vsat-toan-illustration-2026-v1' },
        data: { minutes: 1 },
      }),
    ).rejects.toThrow();
  });
  it('QDA locks sections, hides future questions, validates choices and grades once', async () => {
    const phaseApp = await createApp();
    await phaseApp.init();
    try {
      const agent = request.agent(phaseApp.getHttpServer()),
        csrf = await login(agent);
      const otherAgent = request.agent(phaseApp.getHttpServer()),
        otherCsrf = await login(otherAgent, 'other.dev');
      const started = await agent
        .post('/api/v1/exams/qda-practice-2026-01/attempts')
        .set('Origin', origin)
        .set('X-CSRF-Token', csrf)
        .send({ mode: 'SIMULATION', idempotencyKey: randomUUID() })
        .expect(201);
      const id = started.body.id;
      await otherAgent.get(`/api/v1/attempts/${id}`).expect(404);
      await otherAgent
        .post(`/api/v1/attempts/${id}/advance`)
        .set('Origin', origin)
        .set('X-CSRF-Token', otherCsrf)
        .send({ revision: 0, section: 1, stage: 'CHOICE', branch: 'tieng-anh' })
        .expect(404);
      const read = async () => (await agent.get(`/api/v1/attempts/${id}`).expect(200)).body;
      let current = await read();
      expect(current.phase.stage).toBe('CHOICE');
      expect(current.paper.questions).toHaveLength(0);
      expect(current.paper.sectioned).toBeUndefined();
      const move = (branch?: string, expected = 201) =>
        agent
          .post(`/api/v1/attempts/${id}/advance`)
          .set('Origin', origin)
          .set('X-CSRF-Token', csrf)
          .send({
            revision: current.revision,
            section: current.phase.section,
            stage: current.phase.stage,
            ...(branch ? { branch } : {}),
          })
          .expect(expected);
      await move('invalid', 400);
      current = (await move(current.choices[0].id)).body;
      expect(current.phase.stage).toBe('INTRO');
      current = (await move()).body;
      expect(current.paper.questions).toHaveLength(50);
      expect(current.paper.questions.every((q: { section: number }) => q.section === 1)).toBe(true);
      const firstId = current.paper.questions[0].id;
      await agent
        .patch(`/api/v1/attempts/${id}/answers`)
        .set('Origin', origin)
        .set('X-CSRF-Token', csrf)
        .send({
          baseRevision: current.revision,
          changes: { 'QDA-language-51': { value: 'A', flagged: false } },
        })
        .expect(400);
      await agent
        .post(`/api/v1/attempts/${id}/submit`)
        .set('Origin', origin)
        .set('X-CSRF-Token', csrf)
        .send({ idempotencyKey: randomUUID() })
        .expect(409);
      current = (await move()).body;
      current = (await move()).body;
      expect(current.phase.section).toBe(2);
      await agent
        .patch(`/api/v1/attempts/${id}/answers`)
        .set('Origin', origin)
        .set('X-CSRF-Token', csrf)
        .send({
          baseRevision: current.revision,
          changes: { [firstId]: { value: 'A', flagged: false } },
        })
        .expect(400);
      const past = new Date(Date.now() - 5000);
      await db.examAttempt.update({
        where: { id },
        data: { deadline: past, phase: { ...current.phase, deadline: past.toISOString() } },
      });
      current = await read();
      expect(current.phase.section).toBe(3);
      expect(current.phase.stage).toBe('INTRO');
      current = (await move()).body;
      current = (await move()).body;
      expect(current.status).toBe('SUBMITTED');
      const result = await agent.get(`/api/v1/attempts/${id}/result`).expect(200);
      expect(result.body.grade.totalPoints).toBe(0);
      expect(result.body.grade.maxPoints).toBe(150);
      expect(result.body.exam.questionCount).toBe(150);
      expect(result.body.selectedBranch).toEqual({
        id: current.phase.branch,
        title: current.choices.find((b: { id: string }) => b.id === current.phase.branch).title,
      });
      expect(JSON.stringify(result.body)).not.toMatch(/answerKey|scoringRule|passwordHash/);
      await agent.get(`/api/v1/attempts/${id}/review`).expect(403);
      expect(await db.submission.count({ where: { attemptId: id } })).toBe(1);
    } finally {
      await phaseApp.close();
    }
  });
  it('HSA chooses a branch after the second section and prevents another account from advancing', async () => {
    const phaseApp = await createApp();
    await phaseApp.init();
    let hsaAttemptId: string | undefined;
    try {
      const agent = request.agent(phaseApp.getHttpServer()),
        csrf = await login(agent);
      const started = await agent
        .post('/api/v1/exams/hsa-practice-2026-01/attempts')
        .set('Origin', origin)
        .set('X-CSRF-Token', csrf)
        .send({ mode: 'SIMULATION', idempotencyKey: randomUUID() })
        .expect(201);
      const id = started.body.id as string;
      hsaAttemptId = id;
      let current = (await agent.get(`/api/v1/attempts/${id}`)).body;
      expect(current.phase.stage).toBe('INTRO');
      const other = request.agent(phaseApp.getHttpServer()),
        otherCsrf = await login(other, 'other.dev');
      await other
        .post(`/api/v1/attempts/${id}/advance`)
        .set('Origin', origin)
        .set('X-CSRF-Token', otherCsrf)
        .send({ revision: current.revision, section: 1, stage: 'INTRO' })
        .expect(404);
      for (let i = 0; i < 4; i++)
        current = (
          await agent
            .post(`/api/v1/attempts/${id}/advance`)
            .set('Origin', origin)
            .set('X-CSRF-Token', csrf)
            .send({
              revision: current.revision,
              section: current.phase.section,
              stage: current.phase.stage,
            })
            .expect(201)
        ).body;
      expect(current.phase.section).toBe(3);
      expect(current.phase.stage).toBe('CHOICE');
      expect(current.choices).toHaveLength(11);
    } finally {
      if (hsaAttemptId) {
        await db.examAttempt.deleteMany({
          where: { id: hsaAttemptId, submission: { is: null } },
        });
      }
      await cleanupTestAttempts(db, ['hsa-practice-2026-01']);
      await phaseApp.close();
    }
  });
  it('keeps only one session after two simultaneous successful logins', async () => {
    const first = client(),
      second = client();
    await Promise.all([login(first), login(second)]);
    const states = await Promise.all([first.get('/api/v1/auth/me'), second.get('/api/v1/auth/me')]);
    expect(states.map((response) => response.status).sort()).toEqual([200, 401]);
    const user = await db.user.findUniqueOrThrow({ where: { username: 'student.dev' } });
    expect(await db.session.count({ where: { userId: user.id } })).toBe(1);
  });
});
