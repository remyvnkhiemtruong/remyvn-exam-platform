import { spawn } from 'node:child_process';
import { createHash, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';

const PROD_ENV_DEFAULT = '/opt/thi-tmkhiem/production.env';

const RESET_SCHEMA_SQL = [
  'DROP SCHEMA public CASCADE;',
  'CREATE SCHEMA public;',
  'GRANT ALL ON SCHEMA public TO CURRENT_USER;',
  '',
].join('\n');

const ABORT_TRANSACTION_SQL =
  "\n\\.\n;\nDO $$ BEGIN RAISE EXCEPTION 'pg_restore stream failed; rolling back atomic restore'; END $$;\n";

const EXAM_APP_GRANT_SQL = `
DO $$
DECLARE
  tbl text;
  delete_tables text[] := ARRAY[
    'Session',
    'QuestionBankItem',
    'ExamAccessGrant',
    'GoogleIntegration',
    'OnlineClass',
    'OnlineClassSession',
    'OnlineClassAttendance',
    'OnlineClassMember',
    'OnlineClassTeacher',
    'Contest',
    'DiscussionThread',
    'DiscussionMessage',
    'Notification',
    'StudentRoster',
    'ClassEnrollmentRequest',
    'UploadAsset'
  ];
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'exam_app') THEN
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO exam_app', current_database());
    GRANT USAGE ON SCHEMA public TO exam_app;
    GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO exam_app;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO exam_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT SELECT, INSERT, UPDATE ON TABLES TO exam_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT USAGE, SELECT ON SEQUENCES TO exam_app;
    FOREACH tbl IN ARRAY delete_tables LOOP
      IF to_regclass(format('public.%I', tbl)) IS NOT NULL THEN
        EXECUTE format('GRANT DELETE ON TABLE public.%I TO exam_app', tbl);
      END IF;
    END LOOP;
  END IF;
END $$;
`;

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

function runCommand(command, args, { captureStdout = false, input } = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, {
      stdio: [
        input !== undefined ? 'pipe' : 'ignore',
        captureStdout ? 'pipe' : 'inherit',
        'inherit',
      ],
    });
    let stdout = '';
    if (captureStdout && child.stdout) {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
      });
    }
    child.on('error', rejectRun);
    child.on('exit', (code, signal) => {
      if (code === 0) resolveRun(stdout);
      else rejectRun(new Error(`${command} ${args[0] ?? ''} exited with code ${code ?? signal}`));
    });
    if (input !== undefined && child.stdin) {
      child.stdin.end(input);
    }
  });
}

function writeChunk(stream, chunk) {
  return new Promise((resolveWrite, rejectWrite) => {
    if (stream.destroyed || stream.writableEnded) {
      rejectWrite(new Error('Restore target stream closed unexpectedly.'));
      return;
    }
    const cleanup = () => {
      stream.off('error', onError);
      stream.off('close', onClose);
      stream.off('drain', onDrain);
    };
    const onError = (err) => {
      cleanup();
      rejectWrite(err);
    };
    const onClose = () => {
      cleanup();
      rejectWrite(new Error('Restore target stream closed before drain.'));
    };
    const onDrain = () => {
      cleanup();
      resolveWrite();
    };
    stream.once('error', onError);
    stream.once('close', onClose);
    if (stream.write(chunk)) {
      cleanup();
      resolveWrite();
    } else {
      stream.once('drain', onDrain);
    }
  });
}

async function restoreAtomically(composeArgs, dumpFile) {
  const pgRestoreChild = spawn(
    'docker',
    [...composeArgs, 'exec', '-T', 'db', 'pg_restore', '--no-owner', '--no-privileges', '-f', '-'],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  );
  const psqlChild = spawn(
    'docker',
    [
      ...composeArgs,
      'exec',
      '-T',
      'db',
      'sh',
      '-c',
      'psql --single-transaction -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
    ],
    { stdio: ['pipe', 'inherit', 'inherit'] },
  );
  psqlChild.stdin.on('error', () => {
    // Handled via writeChunk and psqlExited so early psql exit never crashes with unhandled EPIPE.
  });

  let pgRestoreError = null;
  let psqlError = null;
  const pgRestoreExited = new Promise((resolveExit, rejectExit) => {
    pgRestoreChild.on('error', (err) => {
      pgRestoreError = err;
      rejectExit(err);
    });
    pgRestoreChild.on('exit', (code, signal) => {
      if (code === 0) {
        resolveExit();
      } else {
        const err = new Error(`pg_restore exited with code ${code ?? signal}`);
        pgRestoreError = err;
        rejectExit(err);
      }
    });
  });
  const psqlExited = new Promise((resolveExit, rejectExit) => {
    psqlChild.on('error', (err) => {
      psqlError = err;
      rejectExit(err);
    });
    psqlChild.on('exit', (code, signal) => {
      if (code === 0) {
        resolveExit();
      } else {
        const err = new Error(`psql restore transaction exited with code ${code ?? signal}`);
        psqlError = err;
        rejectExit(err);
      }
    });
  });
  pgRestoreExited.catch(() => {});
  psqlExited.catch(() => {});

  const dumpStream = createReadStream(dumpFile);
  const dumpInputDone = pipeline(dumpStream, pgRestoreChild.stdin);
  dumpInputDone.catch(() => {});

  let wrotePreamble = false;
  try {
    for await (const chunk of pgRestoreChild.stdout) {
      if (!wrotePreamble) {
        await writeChunk(psqlChild.stdin, RESET_SCHEMA_SQL);
        wrotePreamble = true;
      }
      await writeChunk(psqlChild.stdin, chunk);
    }
    await Promise.all([dumpInputDone, pgRestoreExited]);
    if (!wrotePreamble) {
      throw new Error('pg_restore produced empty SQL output; aborting restore.');
    }
    await writeChunk(psqlChild.stdin, `\n${EXAM_APP_GRANT_SQL}\n`);
    psqlChild.stdin.end();
    await psqlExited;
  } catch (streamError) {
    const initialPgRestoreError = pgRestoreError;
    let sentSyntheticAbort = false;
    dumpStream.destroy();
    if (pgRestoreChild.exitCode === null) {
      try {
        pgRestoreChild.kill();
      } catch {
        // Ignore cleanup kill error.
      }
    }
    if (
      psqlChild.exitCode === null &&
      !psqlChild.stdin.destroyed &&
      !psqlChild.stdin.writableEnded
    ) {
      try {
        psqlChild.stdin.end(wrotePreamble ? ABORT_TRANSACTION_SQL : 'ROLLBACK;\n');
        sentSyntheticAbort = true;
      } catch {
        // Ignore abort write error if stream closed concurrently.
      }
    }
    await Promise.allSettled([dumpInputDone, pgRestoreExited, psqlExited]);
    if (initialPgRestoreError) {
      throw initialPgRestoreError;
    }
    if (!sentSyntheticAbort && psqlError) {
      throw psqlError;
    }
    throw streamError;
  }
}

async function verifyChecksumIfPresent(dumpFile) {
  const sha256File = `${dumpFile}.sha256`;
  if (!existsSync(sha256File)) {
    console.warn(`No checksum file found at ${sha256File}; skipping SHA-256 verification.`);
    return;
  }
  const firstToken = readFileSync(sha256File, 'utf8').trim().split(/\s+/)[0] ?? '';
  if (!/^[a-f0-9]{64}$/i.test(firstToken)) {
    throw new Error(`Malformed SHA-256 checksum file: ${sha256File}`);
  }
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(dumpFile)) {
    hash.update(chunk);
  }
  const expected = Buffer.from(firstToken.toLowerCase(), 'hex');
  const actual = Buffer.from(hash.digest('hex'), 'hex');
  if (!timingSafeEqual(expected, actual)) {
    throw new Error(`SHA-256 checksum mismatch for ${dumpFile}; aborting restore.`);
  }
  console.log(`Checksum verified: ${sha256File}`);
}

const file = process.argv[2];
if (!file || process.argv[3] !== '--confirm-replace-database') {
  throw new Error(
    'Usage: node infrastructure/backup/restore.mjs FILE --confirm-replace-database (destructive on the configured database)',
  );
}
statSync(file);
await verifyChecksumIfPresent(file);

const composeArgs = resolveComposeArgs();

let stoppedApi = false;
try {
  const runningApi = (
    await runCommand('docker', [...composeArgs, 'ps', '-q', '--status', 'running', 'api'], {
      captureStdout: true,
    })
  ).trim();
  if (runningApi) {
    console.log('Stopping api service cleanly before pg_restore...');
    await runCommand('docker', [...composeArgs, 'stop', 'api']);
    stoppedApi = true;
  }
} catch (error) {
  console.warn(
    `Could not stop api container cleanly (${error instanceof Error ? error.message : String(error)}); terminating active DB backends directly.`,
  );
}

try {
  console.log('Terminating remaining active database sessions...');
  await runCommand('docker', [
    ...composeArgs,
    'exec',
    '-T',
    'db',
    'sh',
    '-c',
    'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid();"',
  ]);

  console.log(
    `Atomically restoring database from ${file} (schema reset + pg_restore SQL + exam_app grants in a single transaction)...`,
  );
  await restoreAtomically(composeArgs, file);
} catch (error) {
  if (stoppedApi) {
    console.error('Restore failed; api service was left stopped for inspection.');
  }
  throw error;
}

if (stoppedApi) {
  console.log('Restarting api service...');
  await runCommand('docker', [...composeArgs, 'start', 'api']);
}

console.log('Restore completed. Validate application data and migrations.');
