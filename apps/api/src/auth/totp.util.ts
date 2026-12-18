import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  pbkdf2Sync,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const BASE32_LOOKUP = new Map<string, number>(
  Array.from(BASE32_ALPHABET).map((ch, idx) => [ch, idx]),
);

// 32-character unambiguous alphabet (omits 0, O, 1, I) -> 5 bits/char; 12 chars = 60 bits entropy
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const RECOVERY_HASH_PREFIX = 'rec:v1:';
const RECOVERY_PBKDF2_ITERATIONS = 10_000;
const RECOVERY_KEY_BYTES = 32;

const MFA_ENC_PREFIX = 'mfa:v1:';
const GCM_IV_BYTES = 12;
const GCM_TAG_BYTES = 16;

export interface TotpOptions {
  periodSec?: number;
  digits?: number;
  algorithm?: 'sha1' | 'sha256' | 'sha512';
}

export interface VerifyTotpOptions extends TotpOptions {
  nowMs?: number;
  windowSteps?: number;
  /**
   * Last accepted TOTP time-step counter for this user (replay protection).
   * Any step <= lastUsedStep is rejected even if the code matches.
   */
  lastUsedStep?: number | null;
}

export interface VerifyTotpResult {
  valid: boolean;
  matchedStep: number | null;
}

export function encodeBase32(buf: Buffer): string {
  if (buf.length === 0) return '';
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]!;
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31]!;
  }
  return output;
}

export function decodeBase32(encoded: string): Buffer {
  const cleaned = encoded.replace(/[\s-]+/g, '').replace(/=+$/g, '').toUpperCase();
  if (!cleaned) {
    throw new Error('Empty Base32 input.');
  }
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of cleaned) {
    const idx = BASE32_LOOKUP.get(ch);
    if (idx === undefined) {
      throw new Error(`Invalid Base32 character: ${ch}`);
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/**
 * Generates a 160-bit (20-byte) RFC 6238 TOTP secret encoded as Base32.
 */
export function generateTotpSecret(byteLength = 20): string {
  if (!Number.isInteger(byteLength) || byteLength < 16 || byteLength > 64) {
    throw new Error('TOTP secret byteLength must be between 16 and 64.');
  }
  return encodeBase32(randomBytes(byteLength));
}

export function buildOtpAuthUri(params: {
  issuer: string;
  accountName: string;
  secret: string;
  periodSec?: number;
  digits?: number;
  algorithm?: 'SHA1' | 'SHA256' | 'SHA512';
}): string {
  const issuer = params.issuer.trim() || 'ExamPlatform';
  const accountName = params.accountName.trim();
  const period = params.periodSec ?? 30;
  const digits = params.digits ?? 6;
  const algorithm = params.algorithm ?? 'SHA1';
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(accountName)}`;
  const qs = new URLSearchParams({
    secret: params.secret.replace(/[\s-]+/g, '').toUpperCase(),
    issuer,
    algorithm,
    digits: String(digits),
    period: String(period),
  });
  return `otpauth://totp/${label}?${qs.toString()}`;
}

export function computeTotpStep(timestampMs: number, periodSec = 30): number {
  if (!Number.isFinite(timestampMs) || periodSec <= 0) {
    throw new Error('Invalid TOTP timestamp or period.');
  }
  return Math.floor(timestampMs / 1000 / periodSec);
}

export function generateHotpCode(
  secretKey: Buffer,
  counter: number,
  digits = 6,
  algorithm: 'sha1' | 'sha256' | 'sha512' = 'sha1',
): string {
  if (!Number.isInteger(counter) || counter < 0) {
    throw new Error('HOTP counter must be a non-negative integer.');
  }
  if (!Number.isInteger(digits) || digits < 6 || digits > 8) {
    throw new Error('TOTP digits must be between 6 and 8.');
  }
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter), 0);
  const hmac = createHmac(algorithm, secretKey).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);
  const mod = 10 ** digits;
  return String(binary % mod).padStart(digits, '0');
}

export function generateTotpCode(
  secretBase32: string,
  timestampMs = Date.now(),
  options: TotpOptions = {},
): string {
  const periodSec = options.periodSec ?? 30;
  const digits = options.digits ?? 6;
  const algorithm = options.algorithm ?? 'sha1';
  const key = decodeBase32(secretBase32);
  const step = computeTotpStep(timestampMs, periodSec);
  return generateHotpCode(key, step, digits, algorithm);
}

/**
 * Verifies an RFC 6238 TOTP code in constant time across `[step - window, step + window]`.
 * Enforces replay protection when `lastUsedStep` is supplied (rejects `step <= lastUsedStep`).
 */
export function verifyTotpCode(
  secretBase32: string,
  rawCode: string,
  options: VerifyTotpOptions = {},
): VerifyTotpResult {
  const periodSec = options.periodSec ?? 30;
  const digits = options.digits ?? 6;
  const algorithm = options.algorithm ?? 'sha1';
  const windowSteps = Math.max(0, Math.min(5, options.windowSteps ?? 1));
  const nowMs = options.nowMs ?? Date.now();
  const lastUsedStep = options.lastUsedStep ?? null;

  const cleaned = rawCode.replace(/[\s-]+/g, '');
  if (!new RegExp(`^\\d{${digits}}$`).test(cleaned)) {
    return { valid: false, matchedStep: null };
  }

  let key: Buffer;
  try {
    key = decodeBase32(secretBase32);
  } catch {
    return { valid: false, matchedStep: null };
  }
  if (key.length < 10) {
    return { valid: false, matchedStep: null };
  }

  const currentStep = computeTotpStep(nowMs, periodSec);
  const providedBuf = Buffer.from(cleaned, 'ascii');
  let matchedStep: number | null = null;

  // Evaluate the entire window without early return to avoid timing side channels
  for (let delta = -windowSteps; delta <= windowSteps; delta++) {
    const candidateStep = currentStep + delta;
    if (candidateStep < 0) continue;
    const expected = generateHotpCode(key, candidateStep, digits, algorithm);
    const expectedBuf = Buffer.from(expected, 'ascii');
    if (expectedBuf.length === providedBuf.length && timingSafeEqual(providedBuf, expectedBuf)) {
      if (matchedStep === null) {
        matchedStep = candidateStep;
      }
    }
  }

  if (matchedStep === null) {
    return { valid: false, matchedStep: null };
  }
  if (lastUsedStep !== null && matchedStep <= lastUsedStep) {
    return { valid: false, matchedStep: null };
  }
  return { valid: true, matchedStep };
}

/**
 * Generates one-time recovery codes formatted as `XXXX-XXXX-XXXX` (60 bits entropy each).
 */
export function generateRecoveryCodes(count = 10): string[] {
  const safeCount = Math.max(1, Math.min(20, count));
  const codes = new Set<string>();
  while (codes.size < safeCount) {
    let raw = '';
    for (let i = 0; i < 12; i++) {
      raw += RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)]!;
    }
    codes.add(`${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`);
  }
  return Array.from(codes);
}

export function normalizeRecoveryCode(raw: string): string {
  return raw.replace(/[\s-]+/g, '').toUpperCase();
}

/**
 * Hashes a one-time recovery code with a per-code 16-byte random salt and PBKDF2-HMAC-SHA256
 * (user-scoped and low-memory safe for 1 GB RAM VPS).
 */
export function hashRecoveryCode(code: string, userId: string): string {
  const normalized = normalizeRecoveryCode(code);
  if (normalized.length < 8) {
    throw new Error('Recovery code is too short.');
  }
  if (!userId.trim()) {
    throw new Error('userId is required to hash recovery code.');
  }
  const salt = randomBytes(16).toString('hex');
  const derived = pbkdf2Sync(
    `recovery:v1:${userId}:${normalized}`,
    salt,
    RECOVERY_PBKDF2_ITERATIONS,
    RECOVERY_KEY_BYTES,
    'sha256',
  ).toString('hex');
  return `${RECOVERY_HASH_PREFIX}${salt}:${derived}`;
}

export function verifyRecoveryCode(rawCode: string, userId: string, storedHash: string): boolean {
  if (!storedHash.startsWith(RECOVERY_HASH_PREFIX) || !userId.trim()) return false;
  const normalized = normalizeRecoveryCode(rawCode);
  if (normalized.length < 8 || normalized.length > 32) return false;
  const rest = storedHash.slice(RECOVERY_HASH_PREFIX.length);
  const parts = rest.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex || !/^[0-9a-f]{64}$/i.test(expectedHex)) return false;
  const actual = pbkdf2Sync(
    `recovery:v1:${userId}:${normalized}`,
    salt,
    RECOVERY_PBKDF2_ITERATIONS,
    RECOVERY_KEY_BYTES,
    'sha256',
  );
  const expected = Buffer.from(expectedHex, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Scans a list of stored recovery code hashes and returns the matching index (or -1).
 * Evaluates every entry in the list to minimize timing leaks.
 */
export function findMatchingRecoveryCodeIndex(
  rawCode: string,
  userId: string,
  storedHashes: string[],
): number {
  let matchedIdx = -1;
  for (let i = 0; i < storedHashes.length; i++) {
    const hash = storedHashes[i];
    if (hash && verifyRecoveryCode(rawCode, userId, hash) && matchedIdx === -1) {
      matchedIdx = i;
    }
  }
  return matchedIdx;
}

function deriveMfaEncryptionKey(rawSecret?: string): Buffer | null {
  const trimmed = (
    rawSecret ??
    process.env.AUTH_MFA_ENCRYPTION_KEY ??
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY ??
    ''
  ).trim();
  if (!trimmed) return null;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  return createHash('sha256').update(`mfa-key:v1:${trimmed}`, 'utf8').digest();
}

/**
 * Encrypts a Base32 TOTP secret at rest using AES-256-GCM.
 * Fails closed in production when neither AUTH_MFA_ENCRYPTION_KEY nor GOOGLE_TOKEN_ENCRYPTION_KEY is set.
 */
export function encryptTotpSecret(plainSecret: string, rawKey?: string): string {
  if (!plainSecret || plainSecret.startsWith(MFA_ENC_PREFIX)) return plainSecret;
  const key = deriveMfaEncryptionKey(rawKey);
  if (!key) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'AUTH_MFA_ENCRYPTION_KEY (or GOOGLE_TOKEN_ENCRYPTION_KEY) is required in production to encrypt MFA secrets.',
      );
    }
    return plainSecret;
  }
  const iv = randomBytes(GCM_IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: GCM_TAG_BYTES });
  const encrypted = Buffer.concat([cipher.update(plainSecret, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${MFA_ENC_PREFIX}${iv.toString('base64url')}:${tag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

export function decryptTotpSecret(stored: string, rawKey?: string): string {
  if (!stored || !stored.startsWith(MFA_ENC_PREFIX)) return stored;
  const key = deriveMfaEncryptionKey(rawKey);
  if (!key) {
    throw new Error('AUTH_MFA_ENCRYPTION_KEY is required to decrypt stored MFA secrets.');
  }
  const rest = stored.slice(MFA_ENC_PREFIX.length);
  const parts = rest.split(':');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted MFA secret format.');
  }
  const [ivB64, tagB64, ctB64] = parts;
  const iv = Buffer.from(ivB64!, 'base64url');
  const tag = Buffer.from(tagB64!, 'base64url');
  const ct = Buffer.from(ctB64!, 'base64url');
  if (iv.length !== GCM_IV_BYTES || tag.length !== GCM_TAG_BYTES) {
    throw new Error('Invalid encrypted MFA secret IV or authentication tag length.');
  }
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: GCM_TAG_BYTES });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}
