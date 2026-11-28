import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync, renameSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
mkdirSync('backups', { recursive: true });
const file = `backups/exam-${new Date().toISOString().replaceAll(':', '-')}.dump`,
  temp = file + '.partial';
const child = spawn(
  'docker',
  ['compose', 'exec', '-T', 'db', 'sh', '-c', 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc'],
  { stdio: ['ignore', 'pipe', 'inherit'] },
);
const exited = new Promise((resolve, reject) => {
  child.on('error', reject);
  child.on('exit', (code) =>
    code === 0 ? resolve() : reject(new Error(`pg_dump exited ${code}`)),
  );
});
await Promise.all([pipeline(child.stdout, createWriteStream(temp, { flags: 'wx' })), exited]);
renameSync(temp, file);
console.log(`Backup: ${file}. Verify restore before relying on it.`);
