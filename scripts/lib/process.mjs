import { spawn } from 'node:child_process';

// A successful exit does not guarantee captured stdout has finished draining.
export function runProcess(executable, args, { cwd, env, capture = false } = {}) {
  const child = spawn(executable, args, {
    cwd,
    env,
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
  });
  return collectProcess(child, capture);
}

export function collectProcess(child, capture = false) {
  return new Promise((resolve) => {
    let output = '';
    let processError;
    if (capture) {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (data) => {
        output += data;
      });
      child.stdout.on('error', (error) => {
        processError = error.message;
      });
    }
    child.on('error', (error) => {
      processError = error.message;
    });
    child.on('close', (code) =>
      resolve({
        code: processError ? 1 : (code ?? 1),
        output,
        ...(processError ? { error: processError } : {}),
      }),
    );
  });
}
