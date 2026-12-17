import { createRequire } from 'node:module';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  composeEndpoint,
  inspectedEndpoint,
  persistentDataVolume,
  localServiceUrl,
  serviceEndpoint,
  waitForServiceTcp,
} from './lib/local-services.mjs';
import { runProcess } from './lib/process.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const browserOnly = process.argv.includes('--browser-only');
process.chdir(root);
if (existsSync('.env')) process.loadEnvFile('.env');
if (
  !process.env.DATABASE_URL ||
  !process.env.DEV_STUDENT_PASSWORD ||
  !process.env.DEV_OTHER_PASSWORD
)
  throw new Error(
    'Run node scripts/setup-dev.mjs first and configure development credentials in .env.',
  );
if (process.env.NODE_ENV === 'production')
  throw new Error('Local verification is forbidden in production.');
const requireRoot = createRequire(new URL('../package.json', import.meta.url));
const requireApi = createRequire(new URL('../apps/api/package.json', import.meta.url));
const requireWeb = createRequire(new URL('../apps/web/package.json', import.meta.url));
const rootBin = (name, relativePath) =>
  path.join(path.dirname(requireRoot.resolve(`${name}/package.json`)), relativePath);
const commandPaths = [
  rootBin('eslint', 'bin/eslint.js'),
  rootBin('vitest', 'vitest.mjs'),
  requireRoot.resolve('prettier/bin/prettier.cjs'),
  requireRoot.resolve('typescript/bin/tsc'),
  requireRoot.resolve('@playwright/test/cli'),
  requireApi.resolve('prisma/build/index.js'),
  requireWeb.resolve('next/dist/bin/next'),
];
if (commandPaths.some((file) => !existsSync(file)))
  throw new Error('A required command is missing. Install the workspace dependencies first.');
if (process.argv.includes('--check-only')) {
  console.log(
    `Verified ${commandPaths.length} local command executables and development configuration. No services started.`,
  );
  process.exit(0);
}
const dockerPath = 'C:/Program Files/Docker/Docker/resources/bin/docker.exe';
const docker = process.platform === 'win32' && existsSync(dockerPath) ? dockerPath : 'docker';
const environment = {
  ...process.env,
  NODE_ENV: 'test',
  CI: '1',
  EXAM_BUILD_CPUS: process.env.EXAM_BUILD_CPUS ?? '1',
  // Prevent local/production Google OAuth credentials from leaking into verification test runs
  GOOGLE_CLIENT_ID: '',
  GOOGLE_CLIENT_SECRET: '',
  GOOGLE_REDIRECT_URI: '',
  GOOGLE_STATE_SECRET: '',
  GOOGLE_TOKEN_ENCRYPTION_KEY: '',
};
let testUrl = localServiceUrl(process.env.DATABASE_URL, { database: 'exam_test' });
let redisUrl = process.env.REDIS_URL ? localServiceUrl(process.env.REDIS_URL) : undefined;
environment.DATABASE_URL = testUrl.toString();
if (redisUrl) environment.REDIS_URL = redisUrl.toString();
const results = [];
mkdirSync('verification-results', { recursive: true });
const reportPath = `verification-results/${browserOnly ? 'browser' : 'full'}-verification.json`;
function saveReport() {
  writeFileSync(
    reportPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        scope: browserOnly ? 'browser' : 'full',
        browser: process.env.EXAM_BROWSER_CHANNEL ?? 'chromium',
        testDatabase: 'exam_test',
        endpoints: {
          postgres: serviceEndpoint(testUrl),
          ...(redisUrl ? { redis: serviceEndpoint(redisUrl) } : {}),
        },
        results,
      },
      null,
      2,
    ) + '\n',
  );
}
async function hostConnection(label, url) {
  const endpoint = serviceEndpoint(url);
  const name = `Check ${label} TCP from host (${endpoint.host}:${endpoint.port})`;
  console.log(`\n[verify] ${name}`);
  const started = Date.now();
  try {
    await waitForServiceTcp(endpoint, label);
    results.push({ name, status: 'passed', durationMs: Date.now() - started });
  } catch (error) {
    results.push({
      name,
      status: 'failed',
      durationMs: Date.now() - started,
      error: error.message,
    });
    throw error;
  } finally {
    saveReport();
  }
}
async function run(name, executable, args, options = {}) {
  console.log(`\n[verify] ${name}`);
  const started = Date.now();
  const result = await runProcess(executable, args, {
    cwd: options.cwd ?? root,
    env: environment,
    capture: options.capture,
  });
  results.push({
    name,
    status: result.code === 0 ? 'passed' : 'failed',
    exitCode: result.code,
    durationMs: Date.now() - started,
    ...(result.error ? { error: result.error } : {}),
  });
  saveReport();
  if (result.code !== 0)
    throw new Error(
      `${name} failed. See the preceding output. A partial report was saved to ${reportPath}.`,
    );
  return result.output;
}
async function serviceContainerId(label, service) {
  const idOutput = await run(
    `Find ${label} container`,
    docker,
    ['compose', 'ps', '--quiet', service],
    { capture: true },
  );
  const containerId = idOutput.trim();
  if (!/^[a-f0-9]{12,64}$/.test(containerId))
    throw new Error(
      `Cannot identify a single running ${service} container. Check docker compose ps ${service}.`,
    );
  return containerId;
}
async function dataVolume(label, service, containerId) {
  const mounts = await run(
    `Verify ${label} persistent data volume`,
    docker,
    ['inspect', '--format', '{{json .Mounts}}', containerId],
    { capture: true },
  );
  return persistentDataVolume(mounts, service);
}
async function publishedEndpoint(label, service, containerPort, allowRepair = true) {
  const output = await run(
    `Read published ${label} port`,
    docker,
    ['compose', 'port', service, String(containerPort)],
    { capture: true },
  );
  try {
    return composeEndpoint(output);
  } catch {
    // Only port-command output is shown, never a full inspect/config with credentials.
    console.log(
      `[verify] ${label} port response: ${JSON.stringify(output.slice(0, 300))}. Reading container TCP bindings.`,
    );
  }
  const containerId = await serviceContainerId(label, service);
  const ports = await run(
    `Inspect published ${label} TCP bindings`,
    docker,
    ['inspect', '--format', '{{json .NetworkSettings.Ports}}', containerId],
    { capture: true },
  );
  try {
    return inspectedEndpoint(ports, containerPort);
  } catch (error) {
    if (allowRepair && error.code === 'NO_PUBLISHED_PORT') {
      const originalVolume = await dataVolume(label, service, containerId);
      console.log(
        `[verify] ${label} has no host port. Recreating only ${service}; preserving its existing named data volume.`,
      );
      await run(`Repair missing ${label} port publication`, docker, [
        'compose',
        'up',
        '-d',
        '--wait',
        '--no-deps',
        '--force-recreate',
        service,
      ]);
      const replacementId = await serviceContainerId(label, service);
      const retainedVolume = await dataVolume(label, service, replacementId);
      if (retainedVolume !== originalVolume)
        throw new Error(
          `${label} data volume changed unexpectedly. Verification stopped; existing volumes were not deleted.`,
        );
      return publishedEndpoint(label, service, containerPort, false);
    }
    results.push({
      name: `Resolve ${label} host endpoint`,
      status: 'failed',
      error: error.message,
    });
    saveReport();
    throw error;
  }
}
const node = (name, script, args = [], options = {}) =>
  run(name, process.execPath, [script, ...args], options);
try {
  if (!browserOnly) {
    await run('Start development PostgreSQL and Redis', docker, [
      'compose',
      'up',
      '-d',
      '--wait',
      'db',
      'redis',
    ]);
    const user = process.env.POSTGRES_USER || 'exam';
    const found = await run(
      'Check isolated test database',
      docker,
      [
        'compose',
        'exec',
        '-T',
        'db',
        'psql',
        '-U',
        user,
        '-d',
        'postgres',
        '-tAc',
        "SELECT 1 FROM pg_database WHERE datname = 'exam_test'",
      ],
      { capture: true },
    );
    if (found.trim() !== '1')
      await run('Create isolated test database', docker, [
        'compose',
        'exec',
        '-T',
        'db',
        'createdb',
        '-U',
        user,
        'exam_test',
      ]);
    testUrl = localServiceUrl(process.env.DATABASE_URL, {
      endpoint: await publishedEndpoint('PostgreSQL', 'db', 5432),
      database: 'exam_test',
    });
    environment.DATABASE_URL = testUrl.toString();
    if (redisUrl) {
      redisUrl = localServiceUrl(process.env.REDIS_URL, {
        endpoint: await publishedEndpoint('Redis', 'redis', 6379),
      });
      environment.REDIS_URL = redisUrl.toString();
    }
    await hostConnection('PostgreSQL', testUrl);
    if (redisUrl) await hostConnection('Redis', redisUrl);
    const prisma = requireApi.resolve('prisma/build/index.js');
    await node('Generate Prisma client', prisma, [
      'generate',
      '--schema',
      'apps/api/prisma/schema.prisma',
    ]);
    await node('Apply test database migrations', prisma, [
      'migrate',
      'deploy',
      '--schema',
      'apps/api/prisma/schema.prisma',
    ]);
    await run(
      'Seed original development papers and test accounts',
      process.execPath,
      ['--import', 'tsx', 'prisma/seed.ts'],
      { cwd: path.join(root, 'apps/api') },
    );
    await node('Lint', rootBin('eslint', 'bin/eslint.js'), ['.']);
    await node('Formatting', requireRoot.resolve('prettier/bin/prettier.cjs'), ['--check', '.']);
    for (const project of [
      'packages/types',
      'packages/exam-core',
      'packages/exam-config',
      'apps/api',
      'apps/web',
    ])
      await node(`Typecheck ${project}`, requireRoot.resolve('typescript/bin/tsc'), [
        '--noEmit',
        '-p',
        `${project}/tsconfig.json`,
        ...(project === 'apps/api' ? ['--rewriteRelativeImportExtensions', 'false'] : []),
      ]);
    await run('Node unit tests', process.execPath, ['--test', 'tests/unit/*.test.ts']);
    await node('Vitest', rootBin('vitest', 'vitest.mjs'), ['run']);
    await node('Build API', requireRoot.resolve('typescript/bin/tsc'), [
      '-p',
      'apps/api/tsconfig.json',
    ]);
    await node('PostgreSQL API integration tests', rootBin('vitest', 'vitest.mjs'), [
      'run',
      '--config',
      'vitest.integration.config.ts',
    ]);
  } else {
    await hostConnection('PostgreSQL', testUrl);
    if (redisUrl) await hostConnection('Redis', redisUrl);
    await node('Typecheck web', requireRoot.resolve('typescript/bin/tsc'), [
      '--noEmit',
      '-p',
      'apps/web/tsconfig.json',
    ]);
  }
  await node('Build web', requireWeb.resolve('next/dist/bin/next'), ['build', '--webpack'], {
    cwd: path.join(root, 'apps/web'),
  });
  const playwright = requireRoot.resolve('@playwright/test/cli');
  if (process.env.EXAM_BROWSER_CHANNEL !== 'chrome')
    await node('Install Chromium for tests', playwright, ['install', 'chromium']);
  await node('Browser tests for V-SAT, HSA, QDA and mobile', playwright, ['test', 'tests/e2e']);
  if (process.argv.includes('--screenshots'))
    await node('Capture implementation screenshots for review', playwright, [
      'test',
      'tests/visual/capture.spec.ts',
      '--project=desktop',
    ]);
  console.log(
    `\nVerification passed. Report: ${reportPath}. Screenshot similarity and load capacity still require separate measurement.`,
  );
} catch (error) {
  if (results.at(-1)?.status !== 'failed') {
    results.push({ name: 'Verification workflow', status: 'failed', error: error.message });
    saveReport();
  }
  console.error(error.message);
  process.exitCode = 1;
}
