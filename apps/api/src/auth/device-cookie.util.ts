import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { CookieOptions, Request, Response } from 'express';

export const DEVICE_COOKIE_NAME = 'exam_device';
export const CHALLENGE_COOKIE_NAME = 'exam_auth_challenge';

export const DEVICE_COOKIE_MAX_AGE_MS = 180 * 24 * 3600 * 1000; // 180 days
export const CHALLENGE_COOKIE_MAX_AGE_MS = 15 * 60 * 1000; // 15 minutes

const DEVICE_TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;

export function generateDeviceToken(): string {
  return randomBytes(32).toString('base64url');
}

export function generateChallengeCookieToken(): string {
  return randomBytes(32).toString('base64url');
}

export function isValidDeviceTokenFormat(raw: unknown): raw is string {
  return typeof raw === 'string' && DEVICE_TOKEN_RE.test(raw);
}

/**
 * Computes a domain-separated, per-user SHA-256 hash of the raw `exam_device` cookie token.
 * Scoping by `userId` ensures the same browser cookie yields completely unlinkable hashes
 * across different accounts (preventing cross-account correlation or hash substitution).
 */
export function hashDeviceTokenForUser(userId: string, rawToken: string): string {
  if (!userId.trim()) {
    throw new Error('userId is required to hash device token.');
  }
  if (!isValidDeviceTokenFormat(rawToken)) {
    throw new Error('Invalid device token format.');
  }
  return createHash('sha256')
    .update(`exam_device:v1:${userId}:${rawToken}`, 'utf8')
    .digest('hex');
}

export function hashChallengeCookieToken(rawToken: string): string {
  if (!isValidDeviceTokenFormat(rawToken)) {
    throw new Error('Invalid challenge cookie token format.');
  }
  return createHash('sha256')
    .update(`exam_auth_challenge:v1:${rawToken}`, 'utf8')
    .digest('hex');
}

export function verifyChallengeCookieToken(
  rawToken: unknown,
  expectedHash: string | null | undefined,
): boolean {
  if (!expectedHash || !isValidDeviceTokenFormat(rawToken)) return false;
  const actual = hashChallengeCookieToken(rawToken);
  const a = Buffer.from(actual, 'utf8');
  const b = Buffer.from(expectedHash, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function readDeviceTokenCookie(req: Pick<Request, 'cookies'>): string | null {
  const raw = req.cookies?.[DEVICE_COOKIE_NAME];
  return isValidDeviceTokenFormat(raw) ? raw : null;
}

export function readChallengeTokenCookie(req: Pick<Request, 'cookies'>): string | null {
  const raw = req.cookies?.[CHALLENGE_COOKIE_NAME];
  return isValidDeviceTokenFormat(raw) ? raw : null;
}

export function deviceCookieOptions(
  isProd = process.env.NODE_ENV === 'production',
): CookieOptions {
  return {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
    path: '/',
    maxAge: DEVICE_COOKIE_MAX_AGE_MS,
  };
}

export function challengeCookieOptions(
  maxAgeMs = CHALLENGE_COOKIE_MAX_AGE_MS,
  isProd = process.env.NODE_ENV === 'production',
): CookieOptions {
  return {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
    path: '/',
    maxAge: maxAgeMs,
  };
}

export function setDeviceCookie(
  res: Pick<Response, 'cookie'>,
  rawToken: string,
  isProd = process.env.NODE_ENV === 'production',
): void {
  res.cookie(DEVICE_COOKIE_NAME, rawToken, deviceCookieOptions(isProd));
}

export function setChallengeCookie(
  res: Pick<Response, 'cookie'>,
  rawToken: string,
  maxAgeMs = CHALLENGE_COOKIE_MAX_AGE_MS,
  isProd = process.env.NODE_ENV === 'production',
): void {
  res.cookie(CHALLENGE_COOKIE_NAME, rawToken, challengeCookieOptions(maxAgeMs, isProd));
}

export function clearChallengeCookie(
  res: Pick<Response, 'clearCookie'>,
  isProd = process.env.NODE_ENV === 'production',
): void {
  res.clearCookie(CHALLENGE_COOKIE_NAME, {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
    path: '/',
  });
}

export function sanitizeDeviceLabel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let stripped = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    stripped += code <= 0x1f || code === 0x7f ? ' ' : raw[i]!;
  }
  const cleaned = stripped.replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  return cleaned.slice(0, 100);
}

export function parseBrowserAndOsFromUserAgent(userAgent?: string | null): {
  browserName: string;
  osName: string;
  label: string;
} {
  const ua = (userAgent ?? '').trim();
  if (!ua) {
    return {
      browserName: 'Trình duyệt',
      osName: 'Không xác định',
      label: 'Trình duyệt không xác định',
    };
  }

  let browserName = 'Trình duyệt';
  if (/Edg\//i.test(ua)) browserName = 'Edge';
  else if (/OPR\/|Opera/i.test(ua)) browserName = 'Opera';
  else if (/Coccoc/i.test(ua)) browserName = 'Cốc Cốc';
  else if (/Chrome\/|CriOS\//i.test(ua) && !/Chromium/i.test(ua)) browserName = 'Chrome';
  else if (/Firefox\/|FxiOS\//i.test(ua)) browserName = 'Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome|Chromium/i.test(ua)) browserName = 'Safari';

  let osName = 'thiết bị khác';
  if (/iPhone/i.test(ua)) osName = 'iPhone';
  else if (/iPad/i.test(ua)) osName = 'iPad';
  else if (/Android/i.test(ua)) osName = 'Android';
  else if (/Windows NT/i.test(ua)) osName = 'Windows';
  else if (/Macintosh|Mac OS X/i.test(ua)) osName = 'macOS';
  else if (/CrOS/i.test(ua)) osName = 'ChromeOS';
  else if (/Linux/i.test(ua)) osName = 'Linux';

  return { browserName, osName, label: `${browserName} trên ${osName}` };
}

export function deriveDeviceLabelFromUserAgent(userAgent?: string | null): string {
  return parseBrowserAndOsFromUserAgent(userAgent).label;
}
