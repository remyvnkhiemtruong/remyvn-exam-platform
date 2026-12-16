import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const ENC_PREFIX = 'enc:v1:';

function deriveKey(rawSecret?: string): Buffer | null {
  const trimmed = (rawSecret ?? process.env.GOOGLE_TOKEN_ENCRYPTION_KEY ?? '').trim();
  if (!trimmed) return null;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  return createHash('sha256').update(trimmed).digest();
}

/**
 * Encrypts sensitive OAuth tokens at rest using AES-256-GCM when
 * GOOGLE_TOKEN_ENCRYPTION_KEY is configured. Backward-compatible with
 * existing plaintext values in dev/legacy rows.
 */
export function encryptSecretToken(plain: string, rawKey?: string): string {
  if (!plain || plain.startsWith(ENC_PREFIX)) return plain;
  const key = deriveKey(rawKey);
  if (!key) return plain;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('base64url')}:${tag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

export function decryptSecretToken(stored: string, rawKey?: string): string {
  if (!stored || !stored.startsWith(ENC_PREFIX)) return stored;
  const key = deriveKey(rawKey);
  if (!key) {
    throw new Error('GOOGLE_TOKEN_ENCRYPTION_KEY is required to decrypt stored OAuth tokens.');
  }
  const rest = stored.slice(ENC_PREFIX.length);
  const parts = rest.split(':');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted token format.');
  }
  const [ivB64, tagB64, ctB64] = parts;
  const iv = Buffer.from(ivB64!, 'base64url');
  const tag = Buffer.from(tagB64!, 'base64url');
  const ct = Buffer.from(ctB64!, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}
