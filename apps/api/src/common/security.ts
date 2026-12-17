import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';

export const token = () => randomBytes(32).toString('hex');
export const digest = (raw: string) => createHash('sha256').update(raw).digest('hex');

// Bound parallel scrypt derivations so concurrent logins cannot OOM a 1 GB RAM VPS (32 MiB/call).
const MAX_CONCURRENT_SCRYPT = 2;
let activeScrypt = 0;
const scryptWaiters: Array<() => void> = [];

async function withScryptSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeScrypt >= MAX_CONCURRENT_SCRYPT) {
    await new Promise<void>((resolve) => scryptWaiters.push(resolve));
  }
  activeScrypt++;
  try {
    return await fn();
  } finally {
    activeScrypt--;
    const next = scryptWaiters.shift();
    if (next) next();
  }
}

function derive(password: string, salt: string): Promise<Buffer> {
  return withScryptSlot(
    () =>
      new Promise((resolve, reject) =>
        scrypt(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) =>
          error ? reject(error) : resolve(key),
        ),
      ),
  );
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex');
  return `scrypt$${salt}$${(await derive(password, salt)).toString('hex')}`;
}

export async function verifyPassword(password: string, hash: string) {
  const [algorithm, salt, key] = hash.split('$');
  if (algorithm !== 'scrypt' || !salt || !key) return false;
  const expected = Buffer.from(key, 'hex');
  const actual = await derive(password, salt);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
