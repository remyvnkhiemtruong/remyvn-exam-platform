import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
if (existsSync(new URL('../.env', import.meta.url)))
  process.loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url)));
const selected = process.argv[2];
if (selected && !['api', 'web'].includes(selected))
  throw new Error('Usage: node scripts/dev.mjs [api|web]');
const jobs = [];
function launch(name, args) {
  const cwd = fileURLToPath(new URL(`../apps/${name}/`, import.meta.url));
  const child = spawn(process.execPath, args, { cwd, env: process.env, stdio: 'inherit' });
  jobs.push(child);
  child.on('error', (error) => {
    console.error(error.message);
    stop(1);
  });
  child.on('exit', (code, signal) => {
    if (!ending) stop(signal ? 1 : (code ?? 1));
  });
}
let ending = false;
function stop(code = 0) {
  if (ending) return;
  ending = true;
  for (const child of jobs) child.kill('SIGTERM');
  process.exitCode = code;
}
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
if (!selected || selected === 'api') {
  const requireApi = createRequire(new URL('../apps/api/package.json', import.meta.url));
  const compiler = requireApi.resolve('typescript/bin/tsc');
  const build = spawnSync(process.execPath, [compiler, '-p', 'tsconfig.json'], {
    cwd: fileURLToPath(new URL('../apps/api/', import.meta.url)),
    env: process.env,
    stdio: 'inherit',
  });
  if (build.error || build.status !== 0) {
    console.error(build.error?.message ?? 'API build failed.');
    process.exit(build.status ?? 1);
  }
  if (!process.env.CI)
    launch('api', [compiler, '--watch', '-p', 'tsconfig.json', '--preserveWatchOutput']);
  launch('api', [...(process.env.CI ? [] : ['--watch']), 'dist/apps/api/src/main.js']);
}
if (!selected || selected === 'web') {
  const requireWeb = createRequire(new URL('../apps/web/package.json', import.meta.url));
  launch('web', [requireWeb.resolve('next/dist/bin/next'), 'dev', '--webpack']);
}
console.log(`Starting ${selected ?? 'api and web'} from ${root}`);
