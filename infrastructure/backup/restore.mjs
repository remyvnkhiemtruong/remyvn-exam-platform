import { spawn } from 'node:child_process';
import { createReadStream, statSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
const file = process.argv[2];
if (!file || process.argv[3] !== '--confirm-replace-database')
  throw new Error(
    'Usage: node infrastructure/backup/restore.mjs FILE --confirm-replace-database (destructive on the configured database)',
  );
statSync(file);
const child = spawn(
  'docker',
  [
    'compose',
    'exec',
    '-T',
    'db',
    'sh',
    '-c',
    'pg_restore --clean --if-exists --exit-on-error -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
  ],
  { stdio: ['pipe', 'inherit', 'inherit'] },
);
const exited = new Promise((resolve, reject) => {
  child.on('error', reject);
  child.on('exit', (code) =>
    code === 0 ? resolve() : reject(new Error(`pg_restore exited ${code}`)),
  );
});
await Promise.all([pipeline(createReadStream(file), child.stdin), exited]);
console.log('Restore completed. Validate application data and migrations.');
