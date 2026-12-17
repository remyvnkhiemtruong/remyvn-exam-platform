import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const PROD_ENV_DEFAULT = '/opt/thi-tmkhiem/production.env';

function resolveComposeArgs() {
  const repoDeployCompose = resolve(import.meta.dirname, '../deploy/compose.yml');
  const hasProdPair = existsSync(repoDeployCompose) && existsSync(PROD_ENV_DEFAULT);
  const composeFile = process.env.COMPOSE_FILE?.trim() || (hasProdPair ? repoDeployCompose : '');
  const envFile = process.env.ENV_FILE?.trim() || (hasProdPair ? PROD_ENV_DEFAULT : '');

  const args = ['compose'];
  if (envFile) args.push('--env-file', envFile);
  if (composeFile) args.push('-f', composeFile);
  return args;
}

async function streamCommandToFileWithChecksum(command, args, targetFile, label) {
  const temp = `${targetFile}.partial`;
  const sha256File = `${targetFile}.sha256`;
  const sha256Temp = `${sha256File}.partial`;
  let child;
  try {
    child = spawn(command, args, { stdio: ['ignore', 'pipe', 'inherit'] });
    const hash = createHash('sha256');
    const hasher = new Transform({
      transform(chunk, _encoding, callback) {
        hash.update(chunk);
        callback(null, chunk);
      },
    });
    const exited = new Promise((resolveExit, rejectExit) => {
      child.on('error', rejectExit);
      child.on('exit', (code, signal) =>
        code === 0
          ? resolveExit()
          : rejectExit(new Error(`${label} exited with code ${code ?? signal}`)),
      );
    });
    await Promise.all([
      pipeline(child.stdout, hasher, createWriteStream(temp, { flags: 'wx', mode: 0o600 })),
      exited,
    ]);
    if (statSync(temp).size === 0) {
      throw new Error(`${label} produced an empty archive.`);
    }
    if (process.platform !== 'win32') {
      chmodSync(temp, 0o600);
    }
    renameSync(temp, targetFile);
    const digest = hash.digest('hex');
    writeFileSync(sha256Temp, `${digest}  ${basename(targetFile)}\n`, {
      flag: 'wx',
      mode: 0o600,
    });
    if (process.platform !== 'win32') {
      chmodSync(sha256Temp, 0o600);
    }
    renameSync(sha256Temp, sha256File);
    return { file: targetFile, sha256File, digest };
  } catch (error) {
    if (child && child.exitCode === null) {
      try {
        child.kill();
      } catch {
        // Ignore cleanup kill error.
      }
    }
    rmSync(temp, { force: true });
    rmSync(sha256Temp, { force: true });
    throw error;
  }
}

const backupDir = process.env.BACKUP_DIR?.trim() || 'backups';
mkdirSync(backupDir, { recursive: true, mode: 0o700 });
if (process.platform !== 'win32') {
  chmodSync(backupDir, 0o700);
}

const timestamp = new Date().toISOString().replaceAll(':', '-');
const composeArgs = resolveComposeArgs();

const dbFile = join(backupDir, `exam-${timestamp}.dump`);
const dbResult = await streamCommandToFileWithChecksum(
  'docker',
  [
    ...composeArgs,
    'exec',
    '-T',
    'db',
    'sh',
    '-c',
    'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc',
  ],
  dbFile,
  'pg_dump',
);
console.log(`Database backup: ${dbResult.file} (sha256: ${dbResult.sha256File})`);

const includeUploads =
  process.argv.includes('--with-uploads') ||
  /^(1|true|yes)$/i.test(process.env.BACKUP_INCLUDE_UPLOADS ?? '');

if (includeUploads) {
  const uploadsFile = join(backupDir, `exam-${timestamp}-uploads.tar.gz`);
  const hostUploadDir = process.env.EXAM_UPLOAD_DIR?.trim();
  const uploadsResult =
    hostUploadDir && existsSync(hostUploadDir)
      ? await streamCommandToFileWithChecksum(
          'tar',
          ['-czf', '-', '-C', hostUploadDir, '.'],
          uploadsFile,
          'tar uploads',
        )
      : await streamCommandToFileWithChecksum(
          'docker',
          [
            ...composeArgs,
            'exec',
            '-T',
            'api',
            'sh',
            '-c',
            'mkdir -p /var/lib/exam-uploads && tar -czf - -C /var/lib/exam-uploads .',
          ],
          uploadsFile,
          'tar /var/lib/exam-uploads',
        );
  console.log(`Uploads backup: ${uploadsResult.file} (sha256: ${uploadsResult.sha256File})`);
}

console.log('Verify restore before relying on backups.');
