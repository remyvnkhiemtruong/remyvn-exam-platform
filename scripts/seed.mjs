import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const environmentFile = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(environmentFile)) process.loadEnvFile(environmentFile);
const result = spawnSync(process.execPath, ['--import', 'tsx', 'prisma/seed.ts'], {
  cwd: fileURLToPath(new URL('../apps/api/', import.meta.url)),
  env: process.env,
  stdio: 'inherit',
});
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 1;
