import { createHash, generateKeyPairSync, sign, type JsonWebKey } from 'node:crypto';
import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';

import {
  CHALLENGE_COOKIE_NAME,
  DEVICE_COOKIE_MAX_AGE_MS,
  DEVICE_COOKIE_NAME,
  clearChallengeCookie,
  deriveDeviceLabelFromUserAgent,
  deviceCookieOptions,
  generateChallengeCookieToken,
  generateDeviceToken,
  hashChallengeCookieToken,
  hashDeviceTokenForUser,
  isValidDeviceTokenFormat,
  readChallengeTokenCookie,
  readDeviceTokenCookie,
  sanitizeDeviceLabel,
  setChallengeCookie,
  setDeviceCookie,
  verifyChallengeCookieToken,
} from '../../apps/api/src/auth/device-cookie.util.ts';
import {
  buildOtpAuthUri,
  decodeBase32,
  decryptTotpSecret,
  encodeBase32,
  encryptTotpSecret,
  findMatchingRecoveryCodeIndex,
  generateRecoveryCodes,
  generateTotpCode,
  generateTotpSecret,
  hashRecoveryCode,
  verifyRecoveryCode,
  verifyTotpCode,
} from '../../apps/api/src/auth/totp.util.ts';
import {
  buildDevicePopMessage,
  computeJwkThumbprint,
  generateDevicePopNonce,
  normalizeAndValidateDevicePublicKeyJwk,
  verifyDevicePopSignature,
  type DevicePublicKeyJwk,
} from '../../apps/api/src/auth/device-pop.util.ts';
import {
  DEFAULT_GOOGLE_AUTH_URL,
  DEFAULT_GOOGLE_JWKS_URL,
  DEFAULT_GOOGLE_TOKEN_URL,
  DEFAULT_GOOGLE_USERINFO_URL,
  GoogleJwksCache,
  OidcVerificationError,
  matchesExpectedGoogleSub,
  resolveGoogleOidcEndpoints,
  verifyGoogleIdTokenWithKeys,
  type OidcJwk,
} from '../../apps/api/src/auth/oidc-verify.util.ts';
import {
  WEBAUTHN_ALG_ES256,
  WEBAUTHN_ALG_RS256,
  WebAuthnVerificationError,
  generateWebAuthnChallenge,
  verifyWebAuthnAssertion,
  verifyWebAuthnRegistration,
} from '../../apps/api/src/auth/webauthn.util.ts';
import {
  buildGoogleEmailAuditResponse,
  parseNormalizedEmails,
  selectEffectiveGoogleEmails,
} from '../../apps/api/src/google/email-policy.util.ts';
import { AuthService, type AuthRequest } from '../../apps/api/src/auth/auth.service.ts';
import { AdminStepUpGuard } from '../../apps/api/src/auth/step-up.guard.ts';
import { GoogleService } from '../../apps/api/src/google/google.service.ts';
import type { DbService } from '../../apps/api/src/common/db.service.ts';
import { digest, hashPassword } from '../../apps/api/src/common/security.ts';
import { SecurityMonitoringService } from '../../apps/api/src/security/security-monitoring.service.ts';
import { SecurityPolicyService } from '../../apps/api/src/security/security-policy.service.ts';
import { SecurityStoreService } from '../../apps/api/src/security/security-store.service.ts';

// ---------------------------------------------------------------------------
// Minimal test-only CBOR encoder to construct authentic WebAuthn test fixtures
// ---------------------------------------------------------------------------
function cborHeader(majorType: number, value: number): Buffer {
  const prefix = majorType << 5;
  if (value < 24) return Buffer.from([prefix | value]);
  if (value <= 0xff) return Buffer.from([prefix | 24, value]);
  if (value <= 0xffff) {
    const b = Buffer.alloc(3);
    b[0] = prefix | 25;
    b.writeUInt16BE(value, 1);
    return b;
  }
  const b = Buffer.alloc(5);
  b[0] = prefix | 26;
  b.writeUInt32BE(value, 1);
  return b;
}

function encodeCborTest(val: unknown): Buffer {
  if (typeof val === 'number') {
    if (val >= 0) return cborHeader(0, val);
    return cborHeader(1, -1 - val);
  }
  if (Buffer.isBuffer(val)) {
    return Buffer.concat([cborHeader(2, val.length), val]);
  }
  if (typeof val === 'string') {
    const bytes = Buffer.from(val, 'utf8');
    return Buffer.concat([cborHeader(3, bytes.length), bytes]);
  }
  if (val instanceof Map) {
    const parts: Buffer[] = [cborHeader(5, val.size)];
    for (const [k, v] of val.entries()) {
      parts.push(encodeCborTest(k), encodeCborTest(v));
    }
    return Buffer.concat(parts);
  }
  if (val && typeof val === 'object') {
    const entries = Object.entries(val as Record<string, unknown>);
    const parts: Buffer[] = [cborHeader(5, entries.length)];
    for (const [k, v] of entries) {
      parts.push(encodeCborTest(k), encodeCborTest(v));
    }
    return Buffer.concat(parts);
  }
  throw new Error('Unsupported test CBOR type');
}

function makeSignedJwt(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'],
  alg: 'RS256' | 'ES256',
): string {
  const h = Buffer.from(JSON.stringify(header)).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signingInput = Buffer.from(`${h}.${p}`, 'ascii');
  const sig =
    alg === 'ES256'
      ? sign('sha256', signingInput, { key: privateKey, dsaEncoding: 'ieee-p1363' })
      : sign('sha256', signingInput, privateKey);
  return `${h}.${p}.${sig.toString('base64url')}`;
}

// ===========================================================================
// 1. Device Cookie & Challenge Binding Helpers
// ===========================================================================
describe('device-cookie.util', () => {
  it('generates valid opaque tokens and computes per-user domain-separated SHA-256 hashes', () => {
    const raw = generateDeviceToken();
    expect(isValidDeviceTokenFormat(raw)).toBe(true);
    expect(isValidDeviceTokenFormat('too-short')).toBe(false);
    expect(isValidDeviceTokenFormat('invalid!chars!' + 'a'.repeat(40))).toBe(false);

    const hUserA = hashDeviceTokenForUser('user-a', raw);
    const hUserA2 = hashDeviceTokenForUser('user-a', raw);
    const hUserB = hashDeviceTokenForUser('user-b', raw);

    expect(hUserA).toMatch(/^[0-9a-f]{64}$/);
    expect(hUserA).toBe(hUserA2);
    // Same raw browser cookie MUST yield distinct hashes for different users
    expect(hUserA).not.toBe(hUserB);
  });

  it('verifies HTTP-only challenge binding cookie tokens in constant time', () => {
    const raw = generateChallengeCookieToken();
    const expectedHash = hashChallengeCookieToken(raw);

    expect(verifyChallengeCookieToken(raw, expectedHash)).toBe(true);
    expect(verifyChallengeCookieToken(generateChallengeCookieToken(), expectedHash)).toBe(false);
    expect(verifyChallengeCookieToken('bad', expectedHash)).toBe(false);
    expect(verifyChallengeCookieToken(raw, null)).toBe(false);
  });

  it('sets HTTP-only, SameSite=lax, Secure-in-prod cookies and reads them cleanly', () => {
    expect(deviceCookieOptions(true)).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: DEVICE_COOKIE_MAX_AGE_MS,
    });
    expect(deviceCookieOptions(false).secure).toBe(false);

    const res = { cookie: vi.fn(), clearCookie: vi.fn() } as unknown as Response;
    const devTok = generateDeviceToken();
    const chalTok = generateChallengeCookieToken();
    setDeviceCookie(res, devTok, true);
    setChallengeCookie(res, chalTok, 60_000, true);
    clearChallengeCookie(res, true);

    expect(res.cookie).toHaveBeenCalledWith(
      DEVICE_COOKIE_NAME,
      devTok,
      expect.objectContaining({ httpOnly: true, secure: true, sameSite: 'lax', path: '/' }),
    );
    expect(res.cookie).toHaveBeenCalledWith(
      CHALLENGE_COOKIE_NAME,
      chalTok,
      expect.objectContaining({ httpOnly: true, secure: true, sameSite: 'lax', maxAge: 60_000 }),
    );
    expect(res.clearCookie).toHaveBeenCalledWith(
      CHALLENGE_COOKIE_NAME,
      expect.objectContaining({ httpOnly: true, secure: true, sameSite: 'lax', path: '/' }),
    );

    const req = {
      cookies: { [DEVICE_COOKIE_NAME]: devTok, [CHALLENGE_COOKIE_NAME]: chalTok },
    } as unknown as Request;
    expect(readDeviceTokenCookie(req)).toBe(devTok);
    expect(readChallengeTokenCookie(req)).toBe(chalTok);
    expect(readDeviceTokenCookie({ cookies: { [DEVICE_COOKIE_NAME]: 'bad' } } as unknown as Request)).toBeNull();
  });

  it('derives readable device labels and strips control characters', () => {
    expect(
      deriveDeviceLabelFromUserAgent(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/128.0.0.0 Safari/537.36 Edg/128.0.0.0',
      ),
    ).toBe('Edge trên Windows');
    expect(
      deriveDeviceLabelFromUserAgent(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',
      ),
    ).toBe('Safari trên iPhone');
    expect(deriveDeviceLabelFromUserAgent('')).toBe('Trình duyệt không xác định');
    expect(sanitizeDeviceLabel('  Laptop\u0000\n  Học\tSinh  ')).toBe('Laptop Học Sinh');
  });
});

// ===========================================================================
// 2. RFC 6238 TOTP + Recovery Codes + Encrypted Secret at Rest
// ===========================================================================
describe('totp.util (RFC 6238 + recovery codes)', () => {
  it('encodes and decodes Base32 cleanly and rejects invalid alphabet characters', () => {
    const raw = Buffer.from('12345678901234567890', 'ascii');
    const b32 = encodeBase32(raw);
    expect(b32).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(decodeBase32('gezd gnbv-gy3t qojq gezd gnbv gy3t qojq===')).toEqual(raw);
    expect(() => decodeBase32('INVALID_CHAR_0189')).toThrow();
  });

  it('matches official RFC 6238 Appendix B SHA-1 test vectors', () => {
    // ASCII "12345678901234567890" -> Base32
    const secret = encodeBase32(Buffer.from('12345678901234567890', 'ascii'));
    expect(generateTotpCode(secret, 59 * 1000, { digits: 8 })).toBe('94287082');
    expect(generateTotpCode(secret, 1111111109 * 1000, { digits: 8 })).toBe('07081804');
    expect(generateTotpCode(secret, 1234567890 * 1000, { digits: 8 })).toBe('89005924');
    expect(generateTotpCode(secret, 59 * 1000, { digits: 6 })).toBe('287082');
  });

  it('verifies codes within ±1 time-step window and blocks replay via lastUsedStep', () => {
    const secret = generateTotpSecret();
    const baseMs = 1_760_000_010_000; // mid-step
    const currentCode = generateTotpCode(secret, baseMs);
    const prevCode = generateTotpCode(secret, baseMs - 30_000);
    const nextCode = generateTotpCode(secret, baseMs + 30_000);
    const tooOldCode = generateTotpCode(secret, baseMs - 90_000);

    const r1 = verifyTotpCode(secret, currentCode, { nowMs: baseMs });
    expect(r1.valid).toBe(true);
    expect(r1.matchedStep).toBe(Math.floor(baseMs / 1000 / 30));

    // Replay of SAME code (or earlier code) with lastUsedStep MUST fail!
    expect(verifyTotpCode(secret, currentCode, { nowMs: baseMs, lastUsedStep: r1.matchedStep })).toEqual({
      valid: false,
      matchedStep: null,
    });
    expect(verifyTotpCode(secret, prevCode, { nowMs: baseMs, lastUsedStep: r1.matchedStep })).toEqual({
      valid: false,
      matchedStep: null,
    });

    // Next step code succeeds even with lastUsedStep set to current step
    const rNext = verifyTotpCode(secret, nextCode, { nowMs: baseMs, lastUsedStep: r1.matchedStep });
    expect(rNext.valid).toBe(true);
    expect(rNext.matchedStep).toBe(r1.matchedStep! + 1);

    // Code outside ±1 window is rejected
    expect(verifyTotpCode(secret, tooOldCode, { nowMs: baseMs }).valid).toBe(false);
    expect(verifyTotpCode(secret, 'abcdef', { nowMs: baseMs }).valid).toBe(false);
  });

  it('builds valid otpauth:// URI for authenticator apps', () => {
    const uri = buildOtpAuthUri({
      issuer: 'Exam Platform',
      accountName: 'admin.khiem',
      secret: 'GEZDGNBVGY3TQOJQ',
    });
    expect(uri).toMatch(/^otpauth:\/\/totp\/Exam%20Platform:admin\.khiem\?/);
    expect(uri).toContain('secret=GEZDGNBVGY3TQOJQ');
    expect(uri).toContain('digits=6');
    expect(uri).toContain('period=30');
  });

  it('generates and verifies user-scoped one-time recovery codes', () => {
    const codes = generateRecoveryCodes(10);
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) {
      expect(c).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    }

    const hashes = codes.map((c) => hashRecoveryCode(c, 'admin-1'));
    // Case-insensitive and whitespace/hyphen-tolerant match
    const idx = findMatchingRecoveryCodeIndex(
      codes[3]!.toLowerCase().replace(/-/g, ' '),
      'admin-1',
      hashes,
    );
    expect(idx).toBe(3);

    // Scoped to userId: same code fails for different user!
    expect(verifyRecoveryCode(codes[3]!, 'admin-2', hashes[3]!)).toBe(false);
    expect(findMatchingRecoveryCodeIndex('XXXX-XXXX-XXXX', 'admin-1', hashes)).toBe(-1);
  });

  it('encrypts/decrypts TOTP secret with AES-256-GCM and fails closed in production without key', () => {
    const secret = generateTotpSecret();
    const keyHex = 'a'.repeat(64);
    const enc = encryptTotpSecret(secret, keyHex);
    expect(enc.startsWith('mfa:v1:')).toBe(true);
    expect(enc).not.toContain(secret);
    expect(decryptTotpSecret(enc, keyHex)).toBe(secret);

    // Tampered ciphertext fails authentication tag check
    const tampered = enc.slice(0, -2) + (enc.endsWith('AA') ? 'BB' : 'AA');
    expect(() => decryptTotpSecret(tampered, keyHex)).toThrow();

    // Production without key fails closed
    const prevNodeEnv = process.env.NODE_ENV;
    const prevMfaKey = process.env.AUTH_MFA_ENCRYPTION_KEY;
    const prevGoogleKey = process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.AUTH_MFA_ENCRYPTION_KEY;
      delete process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;
      expect(() => encryptTotpSecret(secret)).toThrow(/required in production/i);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevMfaKey === undefined) delete process.env.AUTH_MFA_ENCRYPTION_KEY;
      else process.env.AUTH_MFA_ENCRYPTION_KEY = prevMfaKey;
      if (prevGoogleKey === undefined) delete process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;
      else process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = prevGoogleKey;
    }
  });
});

// ===========================================================================
// 3. Web Crypto ECDSA P-256 Device Proof-of-Possession (PoP)
// ===========================================================================
describe('device-pop.util (ECDSA P-256 non-extractable key PoP)', () => {
  it('validates P-256 JWK, rejects private key material, and computes deterministic RFC 7638 thumbprint', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const pubJwk = publicKey.export({ format: 'jwk' });
    const privJwk = privateKey.export({ format: 'jwk' });

    const normalized = normalizeAndValidateDevicePublicKeyJwk(pubJwk);
    expect(normalized.kty).toBe('EC');
    expect(normalized.crv).toBe('P-256');
    expect(computeJwkThumbprint(normalized)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(computeJwkThumbprint(normalized)).toBe(computeJwkThumbprint(normalized));

    // Reject private JWK ("d" field)
    expect(() => normalizeAndValidateDevicePublicKeyJwk(privJwk)).toThrow(/Private key/i);
    // Reject wrong curve
    expect(() =>
      normalizeAndValidateDevicePublicKeyJwk({ ...normalized, crv: 'P-384' }),
    ).toThrow(/P-256/);
    // Reject off-curve invalid point
    expect(() =>
      normalizeAndValidateDevicePublicKeyJwk({
        kty: 'EC',
        crv: 'P-256',
        x: Buffer.alloc(32, 0).toString('base64url'),
        y: Buffer.alloc(32, 0).toString('base64url'),
      }),
    ).toThrow(/Invalid ECDSA P-256/i);
  });

  it('verifies both Web Crypto IEEE P1363 (64-byte) and DER signatures and rejects tampering', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const { publicKey: otherPub } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const pubJwk = normalizeAndValidateDevicePublicKeyJwk(publicKey.export({ format: 'jwk' }));
    const otherJwk = normalizeAndValidateDevicePublicKeyJwk(otherPub.export({ format: 'jwk' }));

    const message = buildDevicePopMessage({
      purpose: 'LOGIN',
      nonce: generateDevicePopNonce(),
      userId: 'stu-1',
      challengeId: 'chal-1',
      deviceId: 'dev-1',
      origin: 'https://thi.tmkhiem.id.vn',
    });

    // 1. IEEE P1363 64-byte format (browser Web Crypto subtle.sign output)
    const sigP1363 = sign('sha256', Buffer.from(message, 'utf8'), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    });
    expect(sigP1363.length).toBe(64);
    expect(
      verifyDevicePopSignature({
        publicKeyJwk: pubJwk,
        message,
        signatureBase64Url: sigP1363.toString('base64url'),
      }),
    ).toBe(true);

    // 2. ASN.1 DER format fallback
    const sigDer = sign('sha256', Buffer.from(message, 'utf8'), {
      key: privateKey,
      dsaEncoding: 'der',
    });
    expect(
      verifyDevicePopSignature({
        publicKeyJwk: pubJwk,
        message,
        signatureBase64Url: sigDer.toString('base64url'),
      }),
    ).toBe(true);

    // Tampered message / wrong key / wrong purpose -> false
    expect(
      verifyDevicePopSignature({
        publicKeyJwk: pubJwk,
        message: message + '\nextra=1',
        signatureBase64Url: sigP1363.toString('base64url'),
      }),
    ).toBe(false);
    expect(
      verifyDevicePopSignature({
        publicKeyJwk: otherJwk as DevicePublicKeyJwk,
        message,
        signatureBase64Url: sigP1363.toString('base64url'),
      }),
    ).toBe(false);
    expect(
      verifyDevicePopSignature({
        publicKeyJwk: pubJwk,
        message,
        signatureBase64Url: 'not-valid-sig',
      }),
    ).toBe(false);
  });
});

// ===========================================================================
// 4. Google OIDC ID Token Cryptographic Verification (JWKS + Claims)
// ===========================================================================
describe('oidc-verify.util (Google ID Token JWKS verification)', () => {
  const rsaPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const ecPair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const rsaJwk: OidcJwk = {
    ...(rsaPair.publicKey.export({ format: 'jwk' }) as JsonWebKey),
    kid: 'google-rsa-1',
    use: 'sig',
    alg: 'RS256',
  };
  const ecJwk: OidcJwk = {
    ...(ecPair.publicKey.export({ format: 'jwk' }) as JsonWebKey),
    kid: 'google-ec-1',
    use: 'sig',
    alg: 'ES256',
  };
  const nowSec = 1_760_000_000;
  const basePayload = {
    iss: 'https://accounts.google.com',
    aud: 'client-id-123.apps.googleusercontent.com',
    sub: '112233445566778899001',
    email: 'Student.Real@Gmail.com',
    email_verified: true,
    nonce: 'nonce-abc-12345',
    iat: nowSec - 10,
    exp: nowSec + 3600,
  };

  it('verifies valid RS256 and ES256 Google ID tokens and normalizes identity claims', () => {
    const rsToken = makeSignedJwt(
      { alg: 'RS256', kid: 'google-rsa-1', typ: 'JWT' },
      basePayload,
      rsaPair.privateKey,
      'RS256',
    );
    const verifiedRs = verifyGoogleIdTokenWithKeys(rsToken, [rsaJwk, ecJwk], {
      expectedAudience: 'client-id-123.apps.googleusercontent.com',
      expectedNonce: 'nonce-abc-12345',
      nowSec,
    });
    expect(verifiedRs).toMatchObject({
      sub: '112233445566778899001',
      email: 'student.real@gmail.com',
      emailVerified: true,
      kid: 'google-rsa-1',
    });
    expect(matchesExpectedGoogleSub(verifiedRs.sub, '112233445566778899001')).toBe(true);
    expect(matchesExpectedGoogleSub(verifiedRs.sub, '999999999999999999999')).toBe(false);

    const esToken = makeSignedJwt(
      { alg: 'ES256', kid: 'google-ec-1', typ: 'JWT' },
      { ...basePayload, iss: 'accounts.google.com' },
      ecPair.privateKey,
      'ES256',
    );
    const verifiedEs = verifyGoogleIdTokenWithKeys(esToken, [rsaJwk, ecJwk], {
      expectedAudience: 'client-id-123.apps.googleusercontent.com',
      expectedNonce: 'nonce-abc-12345',
      nowSec,
    });
    expect(verifiedEs.sub).toBe('112233445566778899001');
  });

  it('rejects alg=none, tampered signature, bad iss/aud/exp/nonce, and unverified email', () => {
    // alg=none attack
    const hNone = Buffer.from(JSON.stringify({ alg: 'none', kid: 'google-rsa-1' })).toString('base64url');
    const pNone = Buffer.from(JSON.stringify(basePayload)).toString('base64url');
    expect(() =>
      verifyGoogleIdTokenWithKeys(`${hNone}.${pNone}.sig`, [rsaJwk], {
        expectedAudience: basePayload.aud,
        expectedNonce: basePayload.nonce,
        nowSec,
      }),
    ).toThrow(OidcVerificationError);

    // Tampered payload after signing
    const goodToken = makeSignedJwt(
      { alg: 'RS256', kid: 'google-rsa-1' },
      basePayload,
      rsaPair.privateKey,
      'RS256',
    );
    const [h, , s] = goodToken.split('.');
    const forgedPayload = Buffer.from(JSON.stringify({ ...basePayload, sub: 'victim-sub' })).toString(
      'base64url',
    );
    expect(() =>
      verifyGoogleIdTokenWithKeys(`${h}.${forgedPayload}.${s}`, [rsaJwk], {
        expectedAudience: basePayload.aud,
        expectedNonce: basePayload.nonce,
        nowSec,
      }),
    ).toThrow(/signature/i);

    const badCases: Array<{ label: string; overrides: Record<string, unknown>; code: string }> = [
      { label: 'bad issuer', overrides: { iss: 'https://evil.example.com' }, code: 'INVALID_ISSUER' },
      { label: 'bad audience', overrides: { aud: 'other-client' }, code: 'INVALID_AUDIENCE' },
      { label: 'expired', overrides: { exp: nowSec - 120 }, code: 'TOKEN_EXPIRED' },
      { label: 'wrong nonce', overrides: { nonce: 'wrong-nonce' }, code: 'NONCE_MISMATCH' },
      { label: 'unverified email', overrides: { email_verified: false }, code: 'UNVERIFIED_EMAIL' },
      { label: 'missing sub', overrides: { sub: '' }, code: 'MISSING_SUB' },
    ];
    for (const tc of badCases) {
      const tok = makeSignedJwt(
        { alg: 'RS256', kid: 'google-rsa-1' },
        { ...basePayload, ...tc.overrides },
        rsaPair.privateKey,
        'RS256',
      );
      try {
        verifyGoogleIdTokenWithKeys(tok, [rsaJwk], {
          expectedAudience: basePayload.aud,
          expectedNonce: basePayload.nonce,
          nowSec,
        });
        expect.fail(`Expected ${tc.label} to throw ${tc.code}`);
      } catch (err) {
        expect(err).toBeInstanceOf(OidcVerificationError);
        expect((err as OidcVerificationError).code).toBe(tc.code);
      }
    }
  });

  it('GoogleJwksCache caches keys, refreshes once on rotated kid, and throttles unknown-kid DoS', async () => {
    const rotatedPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const rotatedJwk: OidcJwk = {
      ...(rotatedPair.publicKey.export({ format: 'jwk' }) as JsonWebKey),
      kid: 'google-rsa-2',
      use: 'sig',
      alg: 'RS256',
    };

    let fetchCount = 0;
    const cache = new GoogleJwksCache({
      fetcher: async () => {
        fetchCount++;
        return {
          ok: true,
          status: 200,
          cacheControl: 'public, max-age=3600',
          keys: fetchCount === 1 ? [rsaJwk] : [rsaJwk, rotatedJwk],
        };
      },
    });

    const tok1 = makeSignedJwt(
      { alg: 'RS256', kid: 'google-rsa-1' },
      basePayload,
      rsaPair.privateKey,
      'RS256',
    );
    await cache.verifyIdToken(tok1, {
      expectedAudience: basePayload.aud,
      expectedNonce: basePayload.nonce,
      nowSec,
    });
    expect(fetchCount).toBe(1);

    // Second call with cached kid hits cache (no extra fetch)
    await cache.verifyIdToken(tok1, {
      expectedAudience: basePayload.aud,
      expectedNonce: basePayload.nonce,
      nowSec: nowSec + 5,
    });
    expect(fetchCount).toBe(1);

    // Rotated kid triggers 1 forced refresh and succeeds!
    const tok2 = makeSignedJwt(
      { alg: 'RS256', kid: 'google-rsa-2' },
      basePayload,
      rotatedPair.privateKey,
      'RS256',
    );
    const verified2 = await cache.verifyIdToken(tok2, {
      expectedAudience: basePayload.aud,
      expectedNonce: basePayload.nonce,
      nowSec: nowSec + 10,
    });
    expect(verified2.kid).toBe('google-rsa-2');
    expect(fetchCount).toBe(2);

    // Unknown kid immediately afterwards is throttled (does NOT trigger another fetch)
    const fakeKidTok = makeSignedJwt(
      { alg: 'RS256', kid: 'fake-kid-flood' },
      basePayload,
      rsaPair.privateKey,
      'RS256',
    );
    await expect(
      cache.verifyIdToken(fakeKidTok, {
        expectedAudience: basePayload.aud,
        expectedNonce: basePayload.nonce,
        nowSec: nowSec + 12,
      }),
    ).rejects.toThrow(OidcVerificationError);
    expect(fetchCount).toBe(2);
  });
});

// ===========================================================================
// 5. WebAuthn / Passkey Registration & Assertion (ES256 & RS256)
// ===========================================================================
describe('webauthn.util (Passkey ES256/RS256 verification)', () => {
  const rpId = 'thi.tmkhiem.id.vn';
  const origin = 'https://thi.tmkhiem.id.vn';

  function buildAuthData(opts: {
    rpId: string;
    flags: number;
    signCount: number;
    attested?: { credentialId: Buffer; coseKey: Map<number, unknown> };
  }): Buffer {
    const rpIdHash = createHash('sha256').update(opts.rpId, 'utf8').digest();
    const header = Buffer.alloc(37);
    rpIdHash.copy(header, 0);
    header[32] = opts.flags;
    header.writeUInt32BE(opts.signCount, 33);
    if (!opts.attested) return header;

    const aaguid = Buffer.alloc(16, 0x11);
    const lenBuf = Buffer.alloc(2);
    lenBuf.writeUInt16BE(opts.attested.credentialId.length, 0);
    const coseBytes = encodeCborTest(opts.attested.coseKey);
    return Buffer.concat([header, aaguid, lenBuf, opts.attested.credentialId, coseBytes]);
  }

  it('verifies ES256 registration & assertion, enforces signCount monotonicity, and allows synced passkey 0->0', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const pubJwk = publicKey.export({ format: 'jwk' });
    const xBuf = Buffer.from(pubJwk.x!, 'base64url');
    const yBuf = Buffer.from(pubJwk.y!, 'base64url');

    const coseKey = new Map<number, unknown>([
      [1, 2], // kty: EC2
      [3, WEBAUTHN_ALG_ES256], // alg: ES256 (-7)
      [-1, 1], // crv: P-256
      [-2, xBuf],
      [-3, yBuf],
    ]);

    const credId = Buffer.from('cred-es256-0001', 'utf8');
    const regChallenge = generateWebAuthnChallenge();
    const regClientData = Buffer.from(
      JSON.stringify({ type: 'webauthn.create', challenge: regChallenge, origin, crossOrigin: false }),
    );
    // flags: UP (0x01) | UV (0x04) | AT (0x40) = 0x45
    const regAuthData = buildAuthData({
      rpId,
      flags: 0x45,
      signCount: 0,
      attested: { credentialId: credId, coseKey },
    });
    const attestationObject = encodeCborTest({
      fmt: 'none',
      attStmt: {},
      authData: regAuthData,
    });

    const reg = verifyWebAuthnRegistration({
      clientDataJSONBase64Url: regClientData.toString('base64url'),
      attestationObjectBase64Url: attestationObject.toString('base64url'),
      expectedChallenge: regChallenge,
      expectedOrigins: [origin],
      expectedRpId: rpId,
      requireUserVerification: true,
    });
    expect(reg.credentialId).toBe(credId.toString('base64url'));
    expect(reg.coseAlg).toBe(WEBAUTHN_ALG_ES256);
    expect(reg.userVerified).toBe(true);
    expect(reg.publicKeyJwk.kty).toBe('EC');

    // Assertion 1: synced passkey signCount 0 -> 0 is allowed
    const authChallenge = generateWebAuthnChallenge();
    const authClientData = Buffer.from(
      JSON.stringify({ type: 'webauthn.get', challenge: authChallenge, origin, crossOrigin: false }),
    );
    const authData0 = buildAuthData({ rpId, flags: 0x05, signCount: 0 });
    const sig0 = sign(
      'sha256',
      Buffer.concat([authData0, createHash('sha256').update(authClientData).digest()]),
      { key: privateKey, dsaEncoding: 'der' },
    );

    const assert0 = verifyWebAuthnAssertion({
      clientDataJSONBase64Url: authClientData.toString('base64url'),
      authenticatorDataBase64Url: authData0.toString('base64url'),
      signatureBase64Url: sig0.toString('base64url'),
      expectedChallenge: authChallenge,
      expectedOrigins: [origin],
      expectedRpId: rpId,
      storedPublicKeyJwk: reg.publicKeyJwk,
      storedCoseAlg: reg.coseAlg,
      storedSignCount: 0,
      requireUserVerification: true,
    });
    expect(assert0.newSignCount).toBe(0);

    // Assertion 2: hardware token signCount rollback (5 -> 5 or 5 -> 3) MUST fail!
    const authData5 = buildAuthData({ rpId, flags: 0x05, signCount: 5 });
    const sig5 = sign(
      'sha256',
      Buffer.concat([authData5, createHash('sha256').update(authClientData).digest()]),
      { key: privateKey, dsaEncoding: 'der' },
    );
    try {
      verifyWebAuthnAssertion({
        clientDataJSONBase64Url: authClientData.toString('base64url'),
        authenticatorDataBase64Url: authData5.toString('base64url'),
        signatureBase64Url: sig5.toString('base64url'),
        expectedChallenge: authChallenge,
        expectedOrigins: [origin],
        expectedRpId: rpId,
        storedPublicKeyJwk: reg.publicKeyJwk,
        storedCoseAlg: reg.coseAlg,
        storedSignCount: 5,
        requireUserVerification: true,
      });
      expect.fail('Expected SIGN_COUNT_ROLLBACK');
    } catch (err) {
      expect(err).toBeInstanceOf(WebAuthnVerificationError);
      expect((err as WebAuthnVerificationError).code).toBe('SIGN_COUNT_ROLLBACK');
    }

    // Wrong origin MUST fail
    const badOriginClientData = Buffer.from(
      JSON.stringify({
        type: 'webauthn.get',
        challenge: authChallenge,
        origin: 'https://evil.example.com',
      }),
    );
    expect(() =>
      verifyWebAuthnAssertion({
        clientDataJSONBase64Url: badOriginClientData.toString('base64url'),
        authenticatorDataBase64Url: authData0.toString('base64url'),
        signatureBase64Url: sig0.toString('base64url'),
        expectedChallenge: authChallenge,
        expectedOrigins: [origin],
        expectedRpId: rpId,
        storedPublicKeyJwk: reg.publicKeyJwk,
        storedCoseAlg: reg.coseAlg,
        storedSignCount: 0,
      }),
    ).toThrow(/origin/i);
  });

  it('verifies RS256 registration & assertion and enforces UV flag when required', () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pubJwk = publicKey.export({ format: 'jwk' });
    const coseKey = new Map<number, unknown>([
      [1, 3], // kty: RSA
      [3, WEBAUTHN_ALG_RS256], // alg: RS256 (-257)
      [-1, Buffer.from(pubJwk.n!, 'base64url')],
      [-2, Buffer.from(pubJwk.e!, 'base64url')],
    ]);

    const regChallenge = generateWebAuthnChallenge();
    const regClientData = Buffer.from(
      JSON.stringify({ type: 'webauthn.create', challenge: regChallenge, origin }),
    );
    const regAuthData = buildAuthData({
      rpId,
      flags: 0x45,
      signCount: 1,
      attested: { credentialId: Buffer.from('cred-rs256-001'), coseKey },
    });
    const reg = verifyWebAuthnRegistration({
      clientDataJSONBase64Url: regClientData.toString('base64url'),
      attestationObjectBase64Url: encodeCborTest({
        fmt: 'none',
        attStmt: {},
        authData: regAuthData,
      }).toString('base64url'),
      expectedChallenge: regChallenge,
      expectedOrigins: [origin],
      expectedRpId: rpId,
    });
    expect(reg.coseAlg).toBe(WEBAUTHN_ALG_RS256);

    const authChallenge = generateWebAuthnChallenge();
    const authClientData = Buffer.from(
      JSON.stringify({ type: 'webauthn.get', challenge: authChallenge, origin }),
    );
    // Missing UV flag (0x01 only UP, no UV) must fail when requireUserVerification=true
    const noUvAuthData = buildAuthData({ rpId, flags: 0x01, signCount: 2 });
    const noUvSig = sign(
      'sha256',
      Buffer.concat([noUvAuthData, createHash('sha256').update(authClientData).digest()]),
      privateKey,
    );
    expect(() =>
      verifyWebAuthnAssertion({
        clientDataJSONBase64Url: authClientData.toString('base64url'),
        authenticatorDataBase64Url: noUvAuthData.toString('base64url'),
        signatureBase64Url: noUvSig.toString('base64url'),
        expectedChallenge: authChallenge,
        expectedOrigins: [origin],
        expectedRpId: rpId,
        storedPublicKeyJwk: reg.publicKeyJwk,
        storedCoseAlg: reg.coseAlg,
        storedSignCount: 1,
        requireUserVerification: true,
      }),
    ).toThrow(/user verification/i);

    // With UV flag (0x05) and signCount incremented (1 -> 2), succeeds!
    const uvAuthData = buildAuthData({ rpId, flags: 0x05, signCount: 2 });
    const uvSig = sign(
      'sha256',
      Buffer.concat([uvAuthData, createHash('sha256').update(authClientData).digest()]),
      privateKey,
    );
    const verified = verifyWebAuthnAssertion({
      clientDataJSONBase64Url: authClientData.toString('base64url'),
      authenticatorDataBase64Url: uvAuthData.toString('base64url'),
      signatureBase64Url: uvSig.toString('base64url'),
      expectedChallenge: authChallenge,
      expectedOrigins: [origin],
      expectedRpId: rpId,
      storedPublicKeyJwk: reg.publicKeyJwk,
      storedCoseAlg: reg.coseAlg,
      storedSignCount: 1,
      requireUserVerification: true,
    });
    expect(verified.newSignCount).toBe(2);
  });
});

// ===========================================================================
// 6. Section 003 — Google Meet/Drive Email Whitelist Policy & Audit Report
// ===========================================================================
describe('email-policy.util (Mục 003 — strict verified Google email control)', () => {
  it('preserves legacy merged behavior when flag is OFF and restricts students to verified googleEmail when flag is ON', () => {
    const studentWithExtra = {
      email: 'student@gmail.com, friend-sharer@gmail.com',
      googleEmail: 'student@gmail.com',
      roles: ['STUDENT'],
    };
    // Flag OFF: backward compatible union
    expect(selectEffectiveGoogleEmails(studentWithExtra, false)).toEqual([
      'student@gmail.com',
      'friend-sharer@gmail.com',
    ]);
    // Flag ON: strictly verified googleEmail only!
    expect(selectEffectiveGoogleEmails(studentWithExtra, true)).toEqual(['student@gmail.com']);

    // Unlinked student with only unverified profile email:
    const unlinkedStudent = {
      email: 'unverified@gmail.com',
      googleEmail: null,
      roles: ['STUDENT'],
    };
    expect(selectEffectiveGoogleEmails(unlinkedStudent, false)).toEqual(['unverified@gmail.com']);
    expect(selectEffectiveGoogleEmails(unlinkedStudent, true)).toEqual([]);

    // Staff (TEACHER/ADMIN) exempt from mandatory Google linking: falls back to profile email when unlinked
    const unlinkedTeacher = {
      email: 'teacher@school.edu.vn',
      googleEmail: null,
      roles: ['TEACHER'],
    };
    expect(selectEffectiveGoogleEmails(unlinkedTeacher, true)).toEqual(['teacher@school.edu.vn']);
    expect(parseNormalizedEmails(' A@B.COM ; a@b.com, bad-email ')).toEqual(['a@b.com']);
  });

  it('builds read-only paginated GoogleEmailAuditResponse accurately before enabling strict flag', () => {
    const report = buildGoogleEmailAuditResponse(
      [
        {
          id: 'u-aligned',
          username: '12a1.an',
          fullName: 'Nguyễn Văn An',
          className: '12A1',
          roles: ['STUDENT'],
          email: 'an@gmail.com',
          googleEmail: 'an@gmail.com',
          googleLinkedAt: new Date('2026-12-01T00:00:00.000Z'),
        },
        {
          id: 'u-mismatch',
          username: '12a1.binh',
          fullName: 'Trần Văn Bình',
          className: '12A1',
          roles: ['STUDENT'],
          email: 'ban.cua.binh@gmail.com',
          googleEmail: 'binh.real@gmail.com',
          googleLinkedAt: new Date('2026-12-02T00:00:00.000Z'),
        },
        {
          id: 'u-multi',
          username: '12a1.chi',
          fullName: 'Lê Thị Chi',
          className: '12A1',
          roles: ['STUDENT'],
          email: 'chi@gmail.com, share1@gmail.com',
          googleEmail: 'chi@gmail.com',
          googleLinkedAt: new Date('2026-12-03T00:00:00.000Z'),
        },
        {
          id: 'u-unverified',
          username: '12a1.dung',
          fullName: 'Phạm Dũng',
          className: '12A1',
          roles: ['STUDENT'],
          email: 'dung@gmail.com',
          googleEmail: null,
        },
        {
          id: 'u-missing',
          username: '12a1.em',
          fullName: 'Hoàng Em',
          className: '12A1',
          roles: ['STUDENT'],
          email: null,
          googleEmail: null,
        },
        {
          id: 'u-teacher',
          username: 'gv.lan',
          fullName: 'Cô Lan',
          className: null,
          roles: ['TEACHER'],
          email: 'lan@school.edu.vn',
          googleEmail: null,
        },
      ],
      { strictVerifiedEmailOnly: false },
    );

    expect(report.strictVerifiedEmailOnly).toBe(false);
    expect(report.summary).toEqual({
      totalStudents: 5, // excludes TEACHER
      verifiedLinkedCount: 3, // an, binh, chi
      mismatchCount: 1,
      multiEmailProfileCount: 1,
      unverifiedOnlyCount: 1,
      missingBothCount: 1,
    });
    expect(report.total).toBe(4);
    expect(report.items).toHaveLength(4);
    expect(report.items.find((i) => i.userId === 'u-mismatch')?.issue).toBe('MISMATCH');
    expect(report.items.find((i) => i.userId === 'u-multi')?.issue).toBe('MULTI_EMAIL_PROFILE');
    expect(report.items.find((i) => i.userId === 'u-unverified')?.issue).toBe('UNVERIFIED_ONLY');
    expect(report.items.find((i) => i.userId === 'u-missing')?.issue).toBe('MISSING_BOTH');

    // Issue filtering & search pagination
    const filtered = buildGoogleEmailAuditResponse(
      [
        {
          id: 'u-mismatch',
          username: '12a1.binh',
          fullName: 'Trần Văn Bình',
          className: '12A1',
          roles: ['STUDENT'],
          email: 'other@gmail.com',
          googleEmail: 'binh@gmail.com',
        },
        {
          id: 'u-unverified',
          username: '12a1.dung',
          fullName: 'Phạm Dũng',
          className: '12A1',
          roles: ['STUDENT'],
          email: 'dung@gmail.com',
          googleEmail: null,
        },
      ],
      { strictVerifiedEmailOnly: true, query: { issue: 'MISMATCH', q: 'binh', page: 1, pageSize: 10 } },
    );
    expect(filtered.strictVerifiedEmailOnly).toBe(true);
    expect(filtered.total).toBe(1);
    expect(filtered.items[0]?.userId).toBe('u-mismatch');
  });
});

// ===========================================================================
// 7. Configurable OIDC Test Harness URLs & GoogleService Phase 2A Hardening
// ===========================================================================
function withEnv(overrides: Record<string, string | undefined>, fn: () => Promise<void> | void) {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(overrides)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const restore = () => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  const out = fn();
  if (out && typeof (out as Promise<void>).finally === 'function') {
    return (out as Promise<void>).finally(restore);
  }
  restore();
  return undefined;
}

describe('OIDC configurable URLs (no auth bypass)', () => {
  it('defaults to production Google URLs and honors custom GOOGLE_* OIDC env overrides strictly', async () => {
    const defaults = resolveGoogleOidcEndpoints({});
    expect(defaults.authUrl).toBe(DEFAULT_GOOGLE_AUTH_URL);
    expect(defaults.tokenUrl).toBe(DEFAULT_GOOGLE_TOKEN_URL);
    expect(defaults.jwksUrl).toBe(DEFAULT_GOOGLE_JWKS_URL);
    expect(defaults.userinfoUrl).toBe(DEFAULT_GOOGLE_USERINFO_URL);
    expect(defaults.allowedIssuers.has('https://accounts.google.com')).toBe(true);

    const rsaPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk: OidcJwk = {
      ...(rsaPair.publicKey.export({ format: 'jwk' }) as JsonWebKey),
      kid: 'mock-kid-1',
      use: 'sig',
      alg: 'RS256',
    };
    const nowSec = Math.floor(Date.now() / 1000);

    await withEnv(
      {
        GOOGLE_ISSUER: 'http://127.0.0.1:49999/mock-oidc',
        GOOGLE_JWKS_URL: 'http://127.0.0.1:49999/jwks',
      },
      async () => {
        const customToken = makeSignedJwt(
          { alg: 'RS256', kid: 'mock-kid-1' },
          {
            iss: 'http://127.0.0.1:49999/mock-oidc',
            aud: 'test-client-id',
            sub: 'sub-mock-1',
            email: 'mock@gmail.com',
            email_verified: true,
            nonce: 'nonce-local-1',
            iat: nowSec - 5,
            exp: nowSec + 300,
          },
          rsaPair.privateKey,
          'RS256',
        );
        const fetchedUrls: string[] = [];
        const cache = new GoogleJwksCache({
          fetcher: async (url) => {
            fetchedUrls.push(url);
            return { ok: true, status: 200, keys: [jwk] };
          },
        });
        const verified = await cache.verifyIdToken(customToken, {
          expectedAudience: 'test-client-id',
          expectedNonce: 'nonce-local-1',
          nowSec,
        });
        expect(fetchedUrls).toEqual(['http://127.0.0.1:49999/jwks']);
        expect(verified.sub).toBe('sub-mock-1');

        // Default Google issuer MUST be rejected when GOOGLE_ISSUER is set to a specific issuer
        const googleIssToken = makeSignedJwt(
          { alg: 'RS256', kid: 'mock-kid-1' },
          {
            iss: 'https://accounts.google.com',
            aud: 'test-client-id',
            sub: 'sub-mock-1',
            email: 'mock@gmail.com',
            email_verified: true,
            nonce: 'nonce-local-1',
            iat: nowSec - 5,
            exp: nowSec + 300,
          },
          rsaPair.privateKey,
          'RS256',
        );
        await expect(
          cache.verifyIdToken(googleIssToken, {
            expectedAudience: 'test-client-id',
            expectedNonce: 'nonce-local-1',
            nowSec,
          }),
        ).rejects.toThrow(/issuer/i);
      },
    );
  });
});

describe('GoogleService Phase 2A hardening (100% mocked, zero real Google calls)', () => {
  it('AUTH_CHALLENGE_VERIFY verifies RS256 ID token + sub match and NEVER overwrites linked Google on mismatch', async () => {
    const rsaPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk: OidcJwk = {
      ...(rsaPair.publicKey.export({ format: 'jwk' }) as JsonWebKey),
      kid: 'oidc-test-k1',
      use: 'sig',
      alg: 'RS256',
    };

    await withEnv(
      {
        GOOGLE_CLIENT_ID: 'cid-mock-1',
        GOOGLE_CLIENT_SECRET: 'csec-mock-1',
        GOOGLE_STATE_SECRET: 'state-secret-mock-1',
        WEB_ORIGIN: 'https://thi.tmkhiem.id.vn',
        GOOGLE_AUTH_URL: 'http://127.0.0.1:49001/auth',
        GOOGLE_TOKEN_URL: 'http://127.0.0.1:49001/token',
        GOOGLE_JWKS_URL: 'http://127.0.0.1:49001/jwks',
        GOOGLE_ISSUER: 'http://127.0.0.1:49001',
      },
      async () => {
        const db = {
          user: {
            findUnique: vi.fn().mockResolvedValue({
              id: 'stu-1',
              active: true,
              googleAccountId: 'sub-owner-12345',
              googleEmail: 'owner@gmail.com',
            }),
            update: vi.fn(),
            updateMany: vi.fn(),
          },
          auditLog: { create: vi.fn().mockResolvedValue({ id: 'a-1' }) },
        };
        const service = new GoogleService(db as unknown as DbService);
        const hook = vi.fn().mockResolvedValue(undefined);
        service.registerChallengeVerifyHook(hook);

        const chalRawCookie = generateChallengeCookieToken();
        const chalCookieHash = hashChallengeCookieToken(chalRawCookie);

        // Case 1: Matching Google sub -> ok
        const cookiesSet1: Record<string, string> = {};
        const res1 = {
          cookie: vi.fn((name: string, val: string) => {
            cookiesSet1[name] = val;
          }),
          clearCookie: vi.fn(),
        } as unknown as Response;

        const { url: url1, oidcNonce: oidcNonce1 } = await service.buildChallengeVerifyUrl({
          userId: 'stu-1',
          challengeId: 'chal-ok-1',
          challengeCookieHash: chalCookieHash,
          res: res1,
        });
        expect(url1.startsWith('http://127.0.0.1:49001/auth?')).toBe(true);
        const state1 = new URL(url1).searchParams.get('state')!;
        expect(new URL(url1).searchParams.get('nonce')).toBe(oidcNonce1);

        const nowSec = Math.floor(Date.now() / 1000);
        const validIdToken = makeSignedJwt(
          { alg: 'RS256', kid: 'oidc-test-k1' },
          {
            iss: 'http://127.0.0.1:49001',
            aud: 'cid-mock-1',
            sub: 'sub-owner-12345',
            email: 'owner@gmail.com',
            email_verified: true,
            nonce: oidcNonce1,
            iat: nowSec - 2,
            exp: nowSec + 300,
          },
          rsaPair.privateKey,
          'RS256',
        );

        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
          const u = String(input);
          if (u === 'http://127.0.0.1:49001/token') {
            return new globalThis.Response(JSON.stringify({ id_token: validIdToken }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (u === 'http://127.0.0.1:49001/jwks') {
            return new globalThis.Response(JSON.stringify({ keys: [jwk] }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          throw new Error(`Unexpected fetch URL: ${u}`);
        });

        try {
          const cb1 = await service.handleCallback(
            'code-1',
            state1,
            {
              cookies: {
                google_oauth_nonce: cookiesSet1.google_oauth_nonce,
                [CHALLENGE_COOKIE_NAME]: chalRawCookie,
                // Intentionally NO exam_session cookie!
              },
            } as unknown as Request,
            res1,
          );
          expect(cb1.redirectTo).toBe(
            'https://thi.tmkhiem.id.vn/login?google_verify=ok&challenge=chal-ok-1',
          );
          expect(hook).toHaveBeenLastCalledWith({
            challengeId: 'chal-ok-1',
            userId: 'stu-1',
            matched: true,
            verifiedSub: 'sub-owner-12345',
            verifiedEmail: 'owner@gmail.com',
          });

          // Case 2: Wrong Google account (sub mismatch) -> MUST NOT overwrite user record!
          const cookiesSet2: Record<string, string> = {};
          const res2 = {
            cookie: vi.fn((name: string, val: string) => {
              cookiesSet2[name] = val;
            }),
            clearCookie: vi.fn(),
          } as unknown as Response;
          const { url: url2, oidcNonce: oidcNonce2 } = await service.buildChallengeVerifyUrl({
            userId: 'stu-1',
            challengeId: 'chal-bad-2',
            challengeCookieHash: chalCookieHash,
            res: res2,
          });
          const state2 = new URL(url2).searchParams.get('state')!;
          const wrongSubToken = makeSignedJwt(
            { alg: 'RS256', kid: 'oidc-test-k1' },
            {
              iss: 'http://127.0.0.1:49001',
              aud: 'cid-mock-1',
              sub: 'sub-attacker-99999',
              email: 'attacker@gmail.com',
              email_verified: true,
              nonce: oidcNonce2,
              iat: nowSec - 2,
              exp: nowSec + 300,
            },
            rsaPair.privateKey,
            'RS256',
          );
          fetchSpy.mockImplementation(async (input) => {
            const u = String(input);
            if (u === 'http://127.0.0.1:49001/token') {
              return new globalThis.Response(JSON.stringify({ id_token: wrongSubToken }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              });
            }
            if (u === 'http://127.0.0.1:49001/jwks') {
              return new globalThis.Response(JSON.stringify({ keys: [jwk] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              });
            }
            throw new Error(`Unexpected fetch URL: ${u}`);
          });

          const cb2 = await service.handleCallback(
            'code-2',
            state2,
            {
              cookies: {
                google_oauth_nonce: cookiesSet2.google_oauth_nonce,
                [CHALLENGE_COOKIE_NAME]: chalRawCookie,
              },
            } as unknown as Request,
            res2,
          );
          expect(cb2.redirectTo).toBe(
            'https://thi.tmkhiem.id.vn/login?google_verify=mismatch&challenge=chal-bad-2',
          );
          expect(db.user.update).not.toHaveBeenCalled();
          expect(db.user.updateMany).not.toHaveBeenCalled();
          expect(hook).toHaveBeenLastCalledWith({
            challengeId: 'chal-bad-2',
            userId: 'stu-1',
            matched: false,
            reason: 'mismatch',
          });
        } finally {
          fetchSpy.mockRestore();
        }
      },
    );
  });

  it('syncDriveRecordingForSession enforces writersCanShare:false (045), reads inherited permissionDetails (043), and fails closed without publishing youtubeUrl on unrevocable public share (047)', async () => {
    await withEnv(
      {
        GOOGLE_CLIENT_ID: 'cid-drive',
        GOOGLE_CLIENT_SECRET: 'csec-drive',
        GOOGLE_STRICT_VERIFIED_EMAIL_ONLY: 'true',
      },
      async () => {
        const tx = {
          onlineClassSession: { update: vi.fn().mockResolvedValue({ id: 'sess-1' }) },
          auditLog: { create: vi.fn().mockResolvedValue({ id: 'aud-1' }) },
        };
        const db = {
          $transaction: vi.fn(async <T>(cb: (client: typeof tx) => Promise<T>) => cb(tx)),
          user: {
            findUnique: vi.fn().mockResolvedValue({ roles: ['ADMIN'] }),
            findMany: vi.fn().mockResolvedValue([]),
          },
          onlineClassSession: {
            findFirst: vi
              .fn()
              .mockResolvedValueOnce({ id: 'sess-1' }) // owns check
              .mockResolvedValueOnce({
                id: 'sess-1',
                classId: 'cls-1',
                startsAt: new Date('2026-12-18T01:00:00Z'),
                endsAt: new Date('2026-12-18T02:00:00Z'),
                meetUrl: 'https://meet.google.com/abc-defg-hij',
                googleDriveFileId: null,
                googleSyncAttempts: 0,
              })
              .mockResolvedValueOnce(null), // duplicate check
          },
          googleIntegration: {
            findUnique: vi.fn().mockResolvedValue({
              id: 'default',
              email: 'owner@school.edu.vn',
              refreshToken: 'ref-tok',
              accessToken: 'acc-tok',
              tokenExpiresAt: new Date(Date.now() + 3600_000),
            }),
          },
          onlineClass: {
            findUnique: vi.fn().mockResolvedValue({
              accessMode: 'MEMBERS_ONLY',
              allowedGrades: [],
              allowedClasses: [],
            }),
          },
          onlineClassMember: {
            findMany: vi.fn().mockResolvedValue([
              {
                user: {
                  id: 'stu-1',
                  email: 'real@gmail.com, leaked-friend@gmail.com',
                  googleEmail: 'real@gmail.com',
                  roles: ['STUDENT'],
                  active: true,
                },
              },
            ]),
          },
          onlineClassTeacher: { findMany: vi.fn().mockResolvedValue([]) },
        };

        const policy = new SecurityPolicyService(process.env);
        const service = new GoogleService(db as unknown as DbService, policy);

        let lockPatchBody: Record<string, unknown> | null = null;
        let permissionsListUrl = '';
        const grantedBodies: Array<Record<string, unknown>> = [];

        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
          const url = String(input);
          const method = (init?.method ?? 'GET').toUpperCase();
          // Metadata check
          if (method === 'GET' && url.includes('/drive/v3/files/driveFile123456789?fields=')) {
            return new globalThis.Response(
              JSON.stringify({
                id: 'driveFile123456789',
                name: 'Lesson1.mp4',
                mimeType: 'video/mp4',
                trashed: false,
              }),
              { status: 200 },
            );
          }
          // Lock PATCH (Mục 044 + 045)
          if (method === 'PATCH' && url.includes('/drive/v3/files/driveFile123456789?supportsAllDrives=true')) {
            lockPatchBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
            return new globalThis.Response(JSON.stringify({ id: 'driveFile123456789' }), { status: 200 });
          }
          // Permissions list GET (Mục 043)
          if (method === 'GET' && url.includes('/drive/v3/files/driveFile123456789/permissions?')) {
            permissionsListUrl = url;
            return new globalThis.Response(
              JSON.stringify({
                permissions: [
                  {
                    id: 'perm-anyone-inherited',
                    type: 'anyone',
                    role: 'reader',
                    permissionDetails: [{ inherited: true, inheritedFrom: 'folder-parent-99' }],
                  },
                ],
              }),
              { status: 200 },
            );
          }
          // DELETE inherited public permission fails with 403 -> triggers fail-closed Mục 047!
          if (method === 'DELETE' && url.includes('/permissions/perm-anyone-inherited')) {
            return new globalThis.Response(
              JSON.stringify({ error: { message: 'Cannot remove inherited permission' } }),
              { status: 403 },
            );
          }
          if (method === 'POST' && url.includes('/permissions?')) {
            grantedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
            return new globalThis.Response(JSON.stringify({ id: 'perm-new' }), { status: 200 });
          }
          throw new Error(`Unexpected fetch ${method} ${url}`);
        });

        try {
          const result = await service.syncDriveRecordingForSession(
            'adm-1',
            ['ADMIN'],
            'cls-1',
            'sess-1',
            'driveFile123456789',
          );

          // Mục 044 + 045
          expect(lockPatchBody).toEqual({
            copyRequiresWriterPermission: true,
            writersCanShare: false,
          });
          // Mục 043
          expect(permissionsListUrl).toContain('permissionDetails');
          expect(permissionsListUrl).toContain('inheritedFrom');
          // Mục 047: Fail closed — NEVER publish youtubeUrl and do NOT grant permissions while public leak exists!
          expect(result.previewUrl).toBeNull();
          expect(result.publicShareBlocked).toBe(true);
          expect(result.inheritedPublicShareDetected).toBe(true);
          expect(result.publicRevokeFailedCount).toBe(1);
          expect(result.googleSyncError).toMatch(/thư mục cha/i);
          expect(grantedBodies).toHaveLength(0);
          expect(tx.onlineClassSession.update).toHaveBeenCalledWith(
            expect.objectContaining({
              where: { id: 'sess-1' },
              data: expect.objectContaining({
                youtubeUrl: null,
                googleSyncError: expect.stringMatching(/chặn công bố video/i),
              }),
            }),
          );
          expect(tx.auditLog.create).toHaveBeenCalledWith(
            expect.objectContaining({
              data: expect.objectContaining({
                event: 'ADMIN_GOOGLE_DRIVE_PUBLIC_SHARE_BLOCKED',
              }),
            }),
          );
        } finally {
          fetchSpy.mockRestore();
        }
      },
    );
  });

  it('createOrSyncMeetForSession strictly invites verified student googleEmail when flag ON (003) and attempts RESTRICTED space best-effort (032)', async () => {
    await withEnv(
      {
        GOOGLE_CLIENT_ID: 'cid-meet',
        GOOGLE_CLIENT_SECRET: 'csec-meet',
        GOOGLE_STRICT_VERIFIED_EMAIL_ONLY: 'true',
      },
      async () => {
        const tx = {
          onlineClassSession: { update: vi.fn().mockResolvedValue({ id: 'sess-m1' }) },
          auditLog: { create: vi.fn().mockResolvedValue({ id: 'aud-m1' }) },
        };
        const db = {
          $transaction: vi.fn(async <T>(cb: (client: typeof tx) => Promise<T>) => cb(tx)),
          user: {
            findUnique: vi.fn().mockResolvedValue({ roles: ['ADMIN'] }),
            findMany: vi.fn().mockResolvedValue([]),
          },
          onlineClassSession: {
            findFirst: vi
              .fn()
              .mockResolvedValueOnce({ id: 'sess-m1' })
              .mockResolvedValueOnce({
                id: 'sess-m1',
                classId: 'cls-1',
                title: 'Buổi 1',
                description: '',
                startsAt: new Date('2026-12-18T12:00:00Z'),
                endsAt: new Date('2026-12-18T13:30:00Z'),
                meetUrl: '',
                googleEventId: null,
                onlineClass: { title: 'Toán 12', subjectName: 'Toán', teacherName: 'Cô Lan' },
              }),
          },
          googleIntegration: {
            findUnique: vi.fn().mockResolvedValue({
              id: 'default',
              email: 'owner@school.edu.vn',
              refreshToken: 'ref-tok',
              accessToken: 'acc-tok',
              tokenExpiresAt: new Date(Date.now() + 3600_000),
            }),
          },
          onlineClass: {
            findUnique: vi.fn().mockResolvedValue({
              accessMode: 'MEMBERS_ONLY',
              allowedGrades: [],
              allowedClasses: [],
            }),
          },
          onlineClassMember: {
            findMany: vi.fn().mockResolvedValue([
              {
                user: {
                  id: 'stu-1',
                  email: 'real@gmail.com, friend-sharer@gmail.com',
                  googleEmail: 'real@gmail.com',
                  roles: ['STUDENT'],
                  active: true,
                },
              },
            ]),
          },
          onlineClassTeacher: {
            findMany: vi.fn().mockResolvedValue([
              {
                user: {
                  id: 'tch-1',
                  email: 'teacher@school.edu.vn',
                  googleEmail: null,
                  roles: ['TEACHER'],
                  active: true,
                },
              },
            ]),
          },
        };

        const policy = new SecurityPolicyService(process.env);
        const service = new GoogleService(db as unknown as DbService, policy);

        let calendarAttendees: Array<{ email: string }> = [];
        let attemptedAccessTypeRestricted = false;

        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
          const url = String(input);
          const method = (init?.method ?? 'GET').toUpperCase();
          if (method === 'POST' && url.includes('googleapis.com/calendar/v3/calendars/primary/events')) {
            const body = JSON.parse(String(init?.body ?? '{}')) as {
              attendees?: Array<{ email: string }>;
            };
            calendarAttendees = body.attendees ?? [];
            return new globalThis.Response(
              JSON.stringify({
                id: 'evt-1',
                hangoutLink: 'https://meet.google.com/abc-defg-hij',
              }),
              { status: 200 },
            );
          }
          if (method === 'GET' && url.includes('meet.googleapis.com/v2/spaces/abc-defg-hij')) {
            return new globalThis.Response(JSON.stringify({ name: 'spaces/space123' }), {
              status: 200,
            });
          }
          if (method === 'PATCH' && url.includes('updateMask=config.accessType')) {
            attemptedAccessTypeRestricted = true;
            // Simulate consumer Gmail / AI Pro returning 403 -> must NOT break Meet creation!
            return new globalThis.Response(
              JSON.stringify({ error: { message: 'Unsupported on consumer account' } }),
              { status: 403 },
            );
          }
          if (method === 'PATCH' && url.includes('autoRecordingGeneration')) {
            return new globalThis.Response(JSON.stringify({ name: 'spaces/space123' }), {
              status: 200,
            });
          }
          throw new Error(`Unexpected fetch ${method} ${url}`);
        });

        try {
          const res = await service.createOrSyncMeetForSession('adm-1', 'cls-1', 'sess-m1');
          // Mục 003: friend-sharer@gmail.com MUST NOT be invited; verified student + teacher fallback included
          expect(calendarAttendees.map((a) => a.email).sort()).toEqual([
            'real@gmail.com',
            'teacher@school.edu.vn',
          ]);
          // Mục 032: attempted best-effort RESTRICTED without failing Meet creation
          expect(attemptedAccessTypeRestricted).toBe(true);
          expect(res.meetUrl).toBe('https://meet.google.com/abc-defg-hij');
          expect(res.autoRecordingEnabled).toBe(true);
          expect(res.accessTypeRestricted).toBe(false);
        } finally {
          fetchSpy.mockRestore();
        }
      },
    );
  });
});

// ===========================================================================
// 8. Phase 2B — AuthService Full State Machine, Cases 1/2/3 (TOCTOU),
//    3rd Device Replacement & 2/30d Quota, Shared Device, Admin MFA & Step-Up
// ===========================================================================
describe('AuthService Phase 2B anti-share state machine & MFA', () => {
  interface InMemoryState {
    users: Map<string, Record<string, unknown>>;
    sessions: Map<string, Record<string, unknown>>;
    devices: Map<string, Record<string, unknown>>;
    deviceChangeEvents: Array<Record<string, unknown>>;
    challenges: Map<string, Record<string, unknown>>;
    attempts: Map<string, Record<string, unknown>>;
    transfers: Map<string, Record<string, unknown>>;
    mfaCreds: Map<string, Record<string, unknown>>;
    recoveryCodes: Array<Record<string, unknown>>;
    passkeys: Map<string, Record<string, unknown>>;
    auditLogs: Array<Record<string, unknown>>;
    notifications: Array<Record<string, unknown>>;
    classMembers: Array<{ classId: string; userId: string }>;
    classTeachers: Array<{ classId: string; userId: string }>;
  }

  function createStatefulMockDb() {
    let seq = 1;
    const nextUuid = () => {
      const n = String(seq++).padStart(12, '0');
      return `00000000-0000-4000-8000-${n}`;
    };

    const state: InMemoryState = {
      users: new Map(),
      sessions: new Map(),
      devices: new Map(),
      deviceChangeEvents: [],
      challenges: new Map(),
      attempts: new Map(),
      transfers: new Map(),
      mfaCreds: new Map(),
      recoveryCodes: [],
      passkeys: new Map(),
      auditLogs: [],
      notifications: [],
      classMembers: [],
      classTeachers: [],
    };

    const matchDateFilter = (val: unknown, filter: unknown): boolean => {
      if (!(val instanceof Date)) return false;
      if (!filter || typeof filter !== 'object') return true;
      const f = filter as { gt?: Date; gte?: Date; lt?: Date; lte?: Date };
      if (f.gt && !(val.getTime() > f.gt.getTime())) return false;
      if (f.gte && !(val.getTime() >= f.gte.getTime())) return false;
      if (f.lt && !(val.getTime() < f.lt.getTime())) return false;
      if (f.lte && !(val.getTime() <= f.lte.getTime())) return false;
      return true;
    };

    const matchWhere = (row: Record<string, unknown>, where: Record<string, unknown> = {}): boolean => {
      for (const [k, cond] of Object.entries(where)) {
        if (cond === undefined) continue;
        if (k === 'OR' && Array.isArray(cond)) {
          if (!cond.some((sub) => matchWhere(row, sub as Record<string, unknown>))) return false;
          continue;
        }
        if (k === 'AND' && Array.isArray(cond)) {
          if (!cond.every((sub) => matchWhere(row, sub as Record<string, unknown>))) return false;
          continue;
        }
        const val = row[k];
        if (cond === null) {
          if (val !== null && val !== undefined) return false;
        } else if (cond instanceof Date) {
          if (!(val instanceof Date) || val.getTime() !== cond.getTime()) return false;
        } else if (typeof cond === 'object') {
          const obj = cond as Record<string, unknown>;
          if ('equals' in obj) {
            if (obj.mode === 'insensitive') {
              if (String(val ?? '').toLowerCase() !== String(obj.equals ?? '').toLowerCase()) {
                return false;
              }
            } else if (val !== obj.equals) {
              return false;
            }
          } else if ('in' in obj && Array.isArray(obj.in)) {
            if (!obj.in.includes(val)) return false;
          } else if ('not' in obj) {
            if (obj.not === null) {
              if (val === null || val === undefined) return false;
            } else if (val === obj.not) {
              return false;
            }
          } else if ('has' in obj) {
            if (!Array.isArray(val) || !val.includes(obj.has)) return false;
          } else if ('gt' in obj || 'gte' in obj || 'lt' in obj || 'lte' in obj) {
            if (typeof val === 'number') {
              if (obj.lt !== undefined && !(val < (obj.lt as number))) return false;
              if (obj.lte !== undefined && !(val <= (obj.lte as number))) return false;
              if (obj.gt !== undefined && !(val > (obj.gt as number))) return false;
              if (obj.gte !== undefined && !(val >= (obj.gte as number))) return false;
            } else if (!matchDateFilter(val, obj)) {
              return false;
            }
          }
        } else if (val !== cond) {
          return false;
        }
      }
      return true;
    };

    const applyUpdateData = (row: Record<string, unknown>, data: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(data)) {
        if (v === undefined) continue;
        if (v && typeof v === 'object' && 'increment' in v) {
          row[k] = Number(row[k] ?? 0) + Number((v as { increment: number }).increment);
        } else {
          row[k] = v;
        }
      }
      row.updatedAt = new Date();
    };

    let lockTail: Promise<void> = Promise.resolve();
    const db: Record<string, unknown> = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'locked' }]),
      $transaction: vi.fn(async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => {
        // Serialize transactions just like PostgreSQL pg_advisory_xact_lock so Promise.all races realistically
        const prev = lockTail;
        let release!: () => void;
        lockTail = new Promise<void>((resolve) => {
          release = resolve;
        });
        await prev;
        try {
          return await cb(db);
        } finally {
          release();
        }
      }),
      user: {
        findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
          Array.from(state.users.values()).find((u) => matchWhere(u, where)) ?? null,
        ),
        findUnique: vi.fn(async ({ where }: { where: { id?: string; username?: string } }) => {
          if (where.id) return state.users.get(where.id) ?? null;
          return Array.from(state.users.values()).find((u) => matchWhere(u, where)) ?? null;
        }),
        findMany: vi.fn(async ({ where }: { where?: Record<string, unknown> } = {}) =>
          Array.from(state.users.values()).filter((u) => matchWhere(u, where)),
        ),
      },
      session: {
        findUnique: vi.fn(
          async ({
            where,
            include,
          }: {
            where: { id?: string; tokenHash?: string };
            include?: { user?: boolean; device?: boolean };
          }) => {
            const found =
              (where.id
                ? state.sessions.get(where.id)
                : Array.from(state.sessions.values()).find((s) => s.tokenHash === where.tokenHash)) ??
              null;
            if (!found) return null;
            return {
              ...found,
              ...(include?.user ? { user: state.users.get(String(found.userId)) ?? null } : {}),
              ...(include?.device
                ? { device: found.deviceId ? state.devices.get(String(found.deviceId)) ?? null : null }
                : {}),
            };
          },
        ),
        findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
          Array.from(state.sessions.values()).find((s) => matchWhere(s, where)) ?? null,
        ),
        findMany: vi.fn(
          async ({
            where,
            include,
          }: {
            where?: Record<string, unknown>;
            include?: { device?: boolean; user?: unknown };
          } = {}) =>
            Array.from(state.sessions.values())
              .filter((s) => matchWhere(s, where))
              .map((s) => ({
                ...s,
                ...(include?.device
                  ? { device: s.deviceId ? state.devices.get(String(s.deviceId)) ?? null : null }
                  : {}),
                ...(include?.user ? { user: state.users.get(String(s.userId)) ?? null } : {}),
              })),
        ),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const id = nextUuid();
          const now = new Date();
          const row = {
            id,
            createdAt: now,
            revokedAt: null,
            revokedReason: null,
            deviceId: null,
            isSharedDevice: false,
            mfaVerifiedAt: null,
            stepUpVerifiedAt: null,
            lastSeenAt: now,
            ipPrefix: null,
            userAgent: null,
            ...data,
          };
          state.sessions.set(id, row);
          return row;
        }),
        updateMany: vi.fn(
          async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
            let count = 0;
            for (const row of state.sessions.values()) {
              if (matchWhere(row, where)) {
                applyUpdateData(row, data);
                count++;
              }
            }
            return { count };
          },
        ),
        deleteMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
          let count = 0;
          for (const [id, row] of state.sessions.entries()) {
            if (matchWhere(row, where)) {
              state.sessions.delete(id);
              count++;
            }
          }
          return { count };
        }),
      },
      trustedDevice: {
        findUnique: vi.fn(async ({ where }: { where: { id?: string; tokenHash?: string } }) => {
          if (where.id) return state.devices.get(where.id) ?? null;
          return (
            Array.from(state.devices.values()).find((d) => d.tokenHash === where.tokenHash) ?? null
          );
        }),
        findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
          Array.from(state.devices.values()).find((d) => matchWhere(d, where)) ?? null,
        ),
        findMany: vi.fn(async ({ where }: { where?: Record<string, unknown> } = {}) =>
          Array.from(state.devices.values()).filter((d) => matchWhere(d, where)),
        ),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const id = nextUuid();
          const now = new Date();
          const row = {
            id,
            label: '',
            browserName: '',
            osName: '',
            publicKeyJwk: null,
            keyFingerprint: null,
            isSharedDevice: false,
            status: 'ACTIVE',
            verifiedVia: 'GOOGLE',
            lastIpPrefix: null,
            lastSeenAt: now,
            revokedAt: null,
            revokedReason: null,
            revokedById: null,
            replacedByDeviceId: null,
            createdAt: now,
            updatedAt: now,
            ...data,
          };
          state.devices.set(id, row);
          return row;
        }),
        update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const row = state.devices.get(where.id)!;
          applyUpdateData(row, data);
          return row;
        }),
        updateMany: vi.fn(
          async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
            let count = 0;
            for (const row of state.devices.values()) {
              if (matchWhere(row, where)) {
                applyUpdateData(row, data);
                count++;
              }
            }
            return { count };
          },
        ),
      },
      deviceChangeEvent: {
        findMany: vi.fn(async ({ where }: { where?: Record<string, unknown> } = {}) =>
          state.deviceChangeEvents.filter((e) => matchWhere(e, where)),
        ),
        count: vi.fn(async ({ where }: { where?: Record<string, unknown> } = {}) =>
          state.deviceChangeEvents.filter((e) => matchWhere(e, where)).length,
        ),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const row = { id: nextUuid(), createdAt: new Date(), ...data };
          state.deviceChangeEvents.push(row);
          return row;
        }),
      },
      authChallenge: {
        findUnique: vi.fn(async ({ where }: { where: { id?: string; cookieTokenHash?: string } }) => {
          if (where.id) return state.challenges.get(where.id) ?? null;
          return (
            Array.from(state.challenges.values()).find((c) => matchWhere(c, where)) ?? null
          );
        }),
        findUniqueOrThrow: vi.fn(async ({ where }: { where: { id: string } }) => {
          const row = state.challenges.get(where.id);
          if (!row) throw new Error('Not found');
          return row;
        }),
        findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
          Array.from(state.challenges.values()).find((c) => matchWhere(c, where)) ?? null,
        ),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const id = nextUuid();
          const now = new Date();
          const row = {
            id,
            status: 'PENDING',
            nextAction: '',
            attemptCount: 0,
            maxAttempts: 5,
            nonceHash: null,
            stateHash: null,
            deviceTokenHash: null,
            deviceLabel: null,
            sharedDevice: false,
            requestedPublicKeyJwk: null,
            popNonce: null,
            popVerifiedAt: null,
            googleVerifiedAt: null,
            mfaVerifiedAt: null,
            matchedDeviceId: null,
            targetAttemptId: null,
            transferRequestId: null,
            ipPrefix: null,
            metadata: {},
            consumedAt: null,
            createdAt: now,
            updatedAt: now,
            ...data,
          };
          state.challenges.set(id, row);
          return row;
        }),
        update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const row = state.challenges.get(where.id)!;
          applyUpdateData(row, data);
          return row;
        }),
        updateMany: vi.fn(
          async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
            let count = 0;
            for (const row of state.challenges.values()) {
              if (matchWhere(row, where)) {
                applyUpdateData(row, data);
                count++;
              }
            }
            return { count };
          },
        ),
      },
      examAttempt: {
        findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
          Array.from(state.attempts.values()).find((a) => matchWhere(a, where)) ?? null,
        ),
        findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
          state.attempts.get(where.id) ?? null,
        ),
        findMany: vi.fn(async ({ where }: { where?: Record<string, unknown> } = {}) =>
          Array.from(state.attempts.values()).filter((a) => matchWhere(a, where)),
        ),
        update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const row = state.attempts.get(where.id)!;
          applyUpdateData(row, data);
          return row;
        }),
        updateMany: vi.fn(
          async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
            let count = 0;
            for (const row of state.attempts.values()) {
              if (matchWhere(row, where)) {
                applyUpdateData(row, data);
                count++;
              }
            }
            return { count };
          },
        ),
      },
      examTransferRequest: {
        findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
          state.transfers.get(where.id) ?? null,
        ),
        findUniqueOrThrow: vi.fn(async ({ where }: { where: { id: string } }) => {
          const row = state.transfers.get(where.id);
          if (!row) throw new Error('Transfer not found');
          return row;
        }),
        findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
          Array.from(state.transfers.values()).find((r) => matchWhere(r, where)) ?? null,
        ),
        findMany: vi.fn(async ({ where }: { where?: Record<string, unknown> } = {}) =>
          Array.from(state.transfers.values()).filter((r) => matchWhere(r, where)),
        ),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const id = nextUuid();
          const now = new Date();
          const row = {
            id,
            status: 'PENDING',
            reason: '',
            reviewNote: '',
            approvedById: null,
            approvedAt: null,
            consumedAt: null,
            createdAt: now,
            updatedAt: now,
            ...data,
          };
          state.transfers.set(id, row);
          return row;
        }),
        updateMany: vi.fn(
          async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
            let count = 0;
            for (const row of state.transfers.values()) {
              if (matchWhere(row, where)) {
                applyUpdateData(row, data);
                count++;
              }
            }
            return { count };
          },
        ),
      },
      userMfaCredential: {
        findUnique: vi.fn(async ({ where }: { where: { userId: string } }) =>
          state.mfaCreds.get(where.userId) ?? null,
        ),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const row = {
            id: nextUuid(),
            type: 'TOTP',
            secretEncrypted: '',
            pendingSecretEncrypted: null,
            status: 'PENDING',
            verifiedAt: null,
            lastUsedStep: null,
            lastUsedAt: null,
            failedAttempts: 0,
            lockedUntil: null,
            createdAt: new Date(),
            updatedAt: new Date(),
            ...data,
          };
          state.mfaCreds.set(String(data.userId), row);
          return row;
        }),
        update: vi.fn(async ({ where, data }: { where: { userId: string }; data: Record<string, unknown> }) => {
          const row = state.mfaCreds.get(where.userId)!;
          applyUpdateData(row, data);
          return row;
        }),
        updateMany: vi.fn(
          async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
            let count = 0;
            for (const row of state.mfaCreds.values()) {
              if (matchWhere(row, where)) {
                applyUpdateData(row, data);
                count++;
              }
            }
            return { count };
          },
        ),
      },
      userMfaRecoveryCode: {
        findMany: vi.fn(async ({ where }: { where?: Record<string, unknown> } = {}) =>
          state.recoveryCodes.filter((r) => matchWhere(r, where)),
        ),
        count: vi.fn(async ({ where }: { where?: Record<string, unknown> } = {}) =>
          state.recoveryCodes.filter((r) => matchWhere(r, where)).length,
        ),
        createMany: vi.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => {
          for (const d of data) {
            state.recoveryCodes.push({ id: nextUuid(), usedAt: null, createdAt: new Date(), ...d });
          }
          return { count: data.length };
        }),
        updateMany: vi.fn(
          async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
            let count = 0;
            for (const row of state.recoveryCodes) {
              if (matchWhere(row, where)) {
                applyUpdateData(row, data);
                count++;
              }
            }
            return { count };
          },
        ),
        deleteMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
          const before = state.recoveryCodes.length;
          state.recoveryCodes = state.recoveryCodes.filter((r) => !matchWhere(r, where));
          return { count: before - state.recoveryCodes.length };
        }),
      },
      userPasskeyCredential: {
        findMany: vi.fn(async ({ where }: { where?: Record<string, unknown> } = {}) =>
          Array.from(state.passkeys.values()).filter((p) => matchWhere(p, where)),
        ),
        findUnique: vi.fn(async ({ where }: { where: { credentialId: string } }) =>
          state.passkeys.get(where.credentialId) ?? null,
        ),
        findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
          Array.from(state.passkeys.values()).find((p) => matchWhere(p, where)) ?? null,
        ),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const row = { id: nextUuid(), createdAt: new Date(), updatedAt: new Date(), ...data };
          state.passkeys.set(String(data.credentialId), row);
          return row;
        }),
        update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const row = Array.from(state.passkeys.values()).find((p) => p.id === where.id)!;
          applyUpdateData(row, data);
          return row;
        }),
        updateMany: vi.fn(
          async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
            let count = 0;
            for (const row of state.passkeys.values()) {
              if (matchWhere(row, where)) {
                applyUpdateData(row, data);
                count++;
              }
            }
            return { count };
          },
        ),
      },
      onlineClassMember: {
        count: vi.fn(async ({ where }: { where?: { userId?: string } } = {}) =>
          state.classMembers.filter((m) => !where?.userId || m.userId === where.userId).length,
        ),
        findFirst: vi.fn(async ({ where }: { where?: { userId?: string } } = {}) =>
          state.classMembers.find((m) => !where?.userId || m.userId === where.userId) ?? null,
        ),
      },
      onlineClassTeacher: {
        findMany: vi.fn(async ({ where }: { where?: { classId?: string } } = {}) =>
          state.classTeachers.filter((t) => !where?.classId || t.classId === where.classId),
        ),
      },
      onlineClass: { count: vi.fn().mockResolvedValue(0) },
      classEnrollmentRequest: { findMany: vi.fn().mockResolvedValue([]) },
      examAccessGrant: { findFirst: vi.fn().mockResolvedValue(null) },
      contest: { findUnique: vi.fn().mockResolvedValue(null) },
      notification: {
        createMany: vi.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => {
          state.notifications.push(...data);
          return { count: data.length };
        }),
      },
      auditLog: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const row = { id: nextUuid(), createdAt: new Date(), ...data };
          state.auditLogs.push(row);
          return row;
        }),
      },
    };

    return { db, state };
  }

  function makeReq(opts: {
    cookies?: Record<string, string>;
    ip?: string;
    ua?: string;
    method?: string;
    path?: string;
    csrf?: string;
  } = {}): Request {
    const headers: Record<string, string | undefined> = {
      'user-agent': opts.ua ?? 'Mozilla/5.0 (Windows NT 10.0) Chrome/128.0.0.0 Safari/537.36',
      'x-csrf-token': opts.csrf,
      origin: 'https://thi.tmkhiem.id.vn',
    };
    return {
      method: opts.method ?? 'POST',
      path: opts.path ?? '/api/v1/auth/login',
      ip: opts.ip ?? '203.113.152.10',
      socket: { remoteAddress: opts.ip ?? '203.113.152.10' },
      cookies: opts.cookies ?? {},
      header: (name: string) => headers[name.toLowerCase()],
    } as unknown as Request;
  }

  function makeCookieJarRes() {
    const cookies: Record<string, string> = {};
    const cleared: string[] = [];
    const res = {
      cookie: vi.fn((name: string, val: string) => {
        cookies[name] = val;
      }),
      clearCookie: vi.fn((name: string) => {
        cleared.push(name);
        delete cookies[name];
      }),
    } as unknown as Response & {
      cookie: ReturnType<typeof vi.fn>;
      clearCookie: ReturnType<typeof vi.fn>;
    };
    return { res, cookies, cleared };
  }

  async function seedStudent(state: InMemoryState, password: string, overrides: Record<string, unknown> = {}) {
    const pwHash = await hashPassword(password);
    const user = {
      id: 'stu-1',
      username: '12a1.hocsinh',
      fullName: 'Nguyễn Văn A',
      passwordHash: pwHash,
      roles: ['STUDENT'],
      active: true,
      examAccess: true,
      mustChangePassword: false,
      googleAccountId: 'google-sub-stu-1',
      googleEmail: 'student.a@gmail.com',
      grade: 12,
      className: '12A1',
      dateOfBirth: null,
      phone: null,
      email: 'student.a@gmail.com',
      schoolName: null,
      ...overrides,
    };
    state.users.set(user.id, user);
    return user;
  }

  it('Case 1 (idle/PRACTICE takeover) & Case 3 (TOCTOU race when Device A starts SIMULATION mid-challenge)', async () => {
    await withEnv(
      {
        GOOGLE_CLIENT_ID: 'cid-1',
        GOOGLE_CLIENT_SECRET: 'csec-1',
        ANTI_SHARE_DEVICE_POLICY_ENABLED: 'true',
        ANTI_SHARE_EXAM_LOCK_ENABLED: 'true',
      },
      async () => {
        const { db, state } = createStatefulMockDb();
        const student = await seedStudent(state, 'Pass1234!');
        const policy = new SecurityPolicyService(process.env);
        const store = new SecurityStoreService(db as unknown as DbService);
        const auth = new AuthService(db as unknown as DbService, store, policy);

        // Device A is logged in (trusted device dev-A) and doing a PRACTICE attempt only
        const devAToken = generateDeviceToken();
        const devA = await store.registerTrustedDevice({
          userId: student.id,
          tokenHash: hashDeviceTokenForUser(student.id, devAToken),
          label: 'Chrome trên Windows',
          browserName: 'Chrome',
          osName: 'Windows',
          verifiedVia: 'GOOGLE',
        });
        expect(devA.ok).toBe(true);
        const sessARaw = 'session-raw-token-device-A-000000000001';
        const sessACreated = await store.createSessionAtomic({
          userId: student.id,
          tokenHash: digest(sessARaw),
          csrfToken: 'csrf-A',
          expiresAt: new Date(Date.now() + 3600_000),
          deviceId: devA.ok ? devA.device.id : null,
          revokeOtherSessions: false,
        });
        expect(sessACreated.status).toBe('CREATED');
        const sessAId = sessACreated.status === 'CREATED' ? sessACreated.session.id : '';

        state.attempts.set('att-practice-1', {
          id: 'att-practice-1',
          userId: student.id,
          mode: 'PRACTICE',
          status: 'IN_PROGRESS',
          isPreview: false,
          contestId: null,
          deadline: new Date(Date.now() + 3600_000),
          hardDeadline: null,
          boundDeviceId: devA.ok ? devA.device.id : null,
          boundSessionId: sessAId,
          controlVersion: 1,
          transferCount: 0,
          version: { exam: { id: 'ex-p', title: 'Đề luyện tập' } },
        });

        // Device B (new untrusted browser) logs in -> REQUIRE_GOOGLE_VERIFY; Device A MUST stay alive!
        const jarB = makeCookieJarRes();
        const loginB = await auth.login('12a1.hocsinh', 'Pass1234!', makeReq(), jarB.res);
        expect(loginB.status).toBe('CHALLENGE_REQUIRED');
        expect(loginB.nextAction).toBe('REQUIRE_GOOGLE_VERIFY');
        expect(jarB.cookies.exam_session).toBeUndefined();
        expect(jarB.cookies[CHALLENGE_COOKIE_NAME]).toBeTruthy();

        // Device A is STILL authenticated!
        await expect(
          auth.authenticate(
            makeReq({ method: 'GET', path: '/api/v1/exams', cookies: { exam_session: sessARaw } }) as AuthRequest,
          ),
        ).resolves.toBe(true);

        const chalId = loginB.status === 'CHALLENGE_REQUIRED' ? loginB.challengeId : '';

        // Simulate Google OIDC verification succeeding on challenge
        await store.updateAuthChallengeProgress({
          challengeId: chalId,
          userId: student.id,
          googleVerifiedAt: new Date(),
        });

        // Device B calls complete -> sees Device A active with PRACTICE only -> REQUIRE_SESSION_TAKEOVER_CONFIRM
        const afterGoogle = await auth.completeChallenge(
          chalId,
          makeReq({ cookies: { [CHALLENGE_COOKIE_NAME]: jarB.cookies[CHALLENGE_COOKIE_NAME]! } }),
          jarB.res,
        );
        expect(afterGoogle.status).toBe('CHALLENGE_REQUIRED');
        expect(afterGoogle.nextAction).toBe('REQUIRE_SESSION_TAKEOVER_CONFIRM');
        if (afterGoogle.status === 'CHALLENGE_REQUIRED') {
          expect(afterGoogle.activeSessionSummary?.hasPracticeAttempt).toBe(true);
        }

        // --- CASE 3 (TOCTOU RACE): Right before B confirms takeover, Device A starts a SIMULATION exam! ---
        state.attempts.set('att-sim-race', {
          id: 'att-sim-race',
          userId: student.id,
          mode: 'SIMULATION',
          status: 'IN_PROGRESS',
          isPreview: false,
          contestId: null,
          deadline: new Date(Date.now() + 3600_000),
          hardDeadline: null,
          boundDeviceId: devA.ok ? devA.device.id : null,
          boundSessionId: sessAId,
          controlVersion: 1,
          transferCount: 0,
          version: { exam: { id: 'ex-s', title: 'Đề thi thử Toán THPT' } },
        });

        // B clicks confirm takeover -> MUST NOT kick Device A! Transitions to REQUIRE_EXAM_TRANSFER_APPROVAL!
        const raceRes = await auth.confirmTakeoverInChallenge(
          chalId,
          makeReq({ cookies: { [CHALLENGE_COOKIE_NAME]: jarB.cookies[CHALLENGE_COOKIE_NAME]! } }),
          jarB.res,
        );
        expect(raceRes.status).toBe('CHALLENGE_REQUIRED');
        expect(raceRes.nextAction).toBe('REQUIRE_EXAM_TRANSFER_APPROVAL');
        expect(jarB.cookies.exam_session).toBeUndefined();

        // Device A is STILL alive and taking its SIMULATION exam!
        await expect(
          auth.authenticate(
            makeReq({ method: 'GET', path: '/api/v1/attempts/att-sim-race', cookies: { exam_session: sessARaw } }) as AuthRequest,
          ),
        ).resolves.toBe(true);

        // Now suppose SIMULATION exam finishes (submitted), then B completes takeover cleanly (Case 1)!
        state.attempts.get('att-sim-race')!.status = 'SUBMITTED';
        const doneB = await auth.completeChallenge(
          chalId,
          makeReq({ cookies: { [CHALLENGE_COOKIE_NAME]: jarB.cookies[CHALLENGE_COOKIE_NAME]! } }),
          jarB.res,
        );
        expect(doneB.status).toBe('AUTHENTICATED');
        expect(jarB.cookies.exam_session).toBeTruthy();
        expect(jarB.cookies[DEVICE_COOKIE_NAME]).toBeTruthy();

        // Device A's next request receives 401 with code SESSION_TAKEN_OVER!
        const errA = await auth
          .authenticate(
            makeReq({ method: 'GET', path: '/api/v1/exams', cookies: { exam_session: sessARaw } }) as AuthRequest,
          )
          .catch((e: unknown) => e);
        expect((errA as { getResponse?: () => { code?: string } }).getResponse?.().code).toBe(
          'SESSION_TAKEN_OVER',
        );
      },
    );
  });

  it('Case 2 (Exam Transfer Approval): preserves Device A until teacher approves, then atomically transfers control & bumps controlVersion', async () => {
    await withEnv(
      {
        GOOGLE_CLIENT_ID: 'cid-1',
        GOOGLE_CLIENT_SECRET: 'csec-1',
        ANTI_SHARE_DEVICE_POLICY_ENABLED: 'true',
        ANTI_SHARE_EXAM_LOCK_ENABLED: 'true',
      },
      async () => {
        const { db, state } = createStatefulMockDb();
        const student = await seedStudent(state, 'Pass1234!');
        state.users.set('adm-1', { id: 'adm-1', roles: ['ADMIN'], active: true });
        state.classMembers.push({ classId: 'cls-12a', userId: student.id });
        state.classTeachers.push({ classId: 'cls-12a', userId: 'tch-1' });

        const policy = new SecurityPolicyService(process.env);
        const store = new SecurityStoreService(db as unknown as DbService);
        const auth = new AuthService(db as unknown as DbService, store, policy);

        // Register 2 trusted devices: dev-A (taking exam) & dev-B (backup laptop)
        const devAToken = generateDeviceToken();
        const devBToken = generateDeviceToken();
        const devA = await store.registerTrustedDevice({
          userId: student.id,
          tokenHash: hashDeviceTokenForUser(student.id, devAToken),
          label: 'Máy A',
          verifiedVia: 'GOOGLE',
        });
        const devB = await store.registerTrustedDevice({
          userId: student.id,
          tokenHash: hashDeviceTokenForUser(student.id, devBToken),
          label: 'Máy B',
          verifiedVia: 'GOOGLE',
        });
        const sessARaw = 'session-raw-device-A-exam-0000000001';
        const sessA = await store.createSessionAtomic({
          userId: student.id,
          tokenHash: digest(sessARaw),
          csrfToken: 'csrf-A',
          expiresAt: new Date(Date.now() + 3600_000),
          deviceId: devA.ok ? devA.device.id : null,
          revokeOtherSessions: false,
        });
        const sessAId = sessA.status === 'CREATED' ? sessA.session.id : '';

        state.attempts.set('att-sim-1', {
          id: 'att-sim-1',
          userId: student.id,
          mode: 'SIMULATION',
          status: 'IN_PROGRESS',
          isPreview: false,
          contestId: null,
          deadline: new Date(Date.now() + 3600_000),
          hardDeadline: null,
          boundDeviceId: devA.ok ? devA.device.id : null,
          boundSessionId: sessAId,
          controlVersion: 1,
          transferCount: 0,
          version: { exam: { id: 'ex-1', title: 'Kỳ thi thử V-SAT' } },
        });

        // Trusted Device B logs in -> skips Google verify, hits REQUIRE_EXAM_TRANSFER_APPROVAL directly!
        const jarB = makeCookieJarRes();
        const loginB = await auth.login(
          '12a1.hocsinh',
          'Pass1234!',
          makeReq({ cookies: { [DEVICE_COOKIE_NAME]: devBToken } }),
          jarB.res,
        );
        expect(loginB.status).toBe('CHALLENGE_REQUIRED');
        expect(loginB.nextAction).toBe('REQUIRE_EXAM_TRANSFER_APPROVAL');
        const chalId = loginB.status === 'CHALLENGE_REQUIRED' ? loginB.challengeId : '';

        // B submits transfer request -> notifies ADMIN + class teacher
        const reqRes = await auth.requestExamTransferInChallenge(
          chalId,
          'Máy A bị sập nguồn hết pin',
          makeReq({ cookies: { [CHALLENGE_COOKIE_NAME]: jarB.cookies[CHALLENGE_COOKIE_NAME]! } }),
          jarB.res,
        );
        expect(reqRes.status).toBe('CHALLENGE_REQUIRED');
        const transferId =
          reqRes.status === 'CHALLENGE_REQUIRED' ? reqRes.activeExamTransfer?.transferRequestId : null;
        expect(transferId).toBeTruthy();
        expect(state.notifications.map((n) => n.userId).sort()).toEqual(['adm-1', 'tch-1']);

        // Teacher approves transfer
        const review = await store.reviewExamTransferRequest({
          requestId: transferId!,
          reviewerId: 'tch-1',
          decision: 'APPROVE',
          reviewNote: 'Đã xác nhận với học sinh',
        });
        expect(review.ok).toBe(true);

        // B completes challenge -> atomic transfer consumes request, bumps controlVersion 1->2, revokes A
        const completed = await auth.completeChallenge(
          chalId,
          makeReq({ cookies: { [CHALLENGE_COOKIE_NAME]: jarB.cookies[CHALLENGE_COOKIE_NAME]! } }),
          jarB.res,
        );
        expect(completed.status).toBe('AUTHENTICATED');
        expect(state.attempts.get('att-sim-1')!.controlVersion).toBe(2);
        expect(state.attempts.get('att-sim-1')!.transferCount).toBe(1);
        expect(state.attempts.get('att-sim-1')!.boundDeviceId).toBe(devB.ok ? devB.device.id : null);
        expect(state.transfers.get(transferId!)!.status).toBe('CONSUMED');

        // Device A's next request receives 401 EXAM_CONTROL_TRANSFERRED!
        const errA = await auth
          .authenticate(
            makeReq({ method: 'GET', path: '/api/v1/attempts/att-sim-1', cookies: { exam_session: sessARaw } }) as AuthRequest,
          )
          .catch((e: unknown) => e);
        expect((errA as { getResponse?: () => { code?: string } }).getResponse?.().code).toBe(
          'EXAM_CONTROL_TRANSFERRED',
        );
      },
    );
  });

  it('3rd Device Replacement (REQUIRE_DEVICE_REPLACE) & 2-in-30-days Quota (DEVICE_CHANGE_QUOTA_EXCEEDED) & Shared Device mode', async () => {
    await withEnv(
      {
        GOOGLE_CLIENT_ID: 'cid-1',
        GOOGLE_CLIENT_SECRET: 'csec-1',
        ANTI_SHARE_DEVICE_POLICY_ENABLED: 'true',
        ANTI_SHARE_MAX_TRUSTED_DEVICES: '2',
        ANTI_SHARE_MAX_SELF_REPLACEMENTS_30D: '2',
      },
      async () => {
        const { db, state } = createStatefulMockDb();
        const student = await seedStudent(state, 'Pass1234!');
        const policy = new SecurityPolicyService(process.env);
        const store = new SecurityStoreService(db as unknown as DbService);
        const auth = new AuthService(db as unknown as DbService, store, policy);

        // Student already has 2 trusted devices and 1 self-replacement used in last 30 days
        const d1 = await store.registerTrustedDevice({
          userId: student.id,
          tokenHash: hashDeviceTokenForUser(student.id, generateDeviceToken()),
          label: 'Laptop cũ',
          verifiedVia: 'GOOGLE',
        });
        await store.registerTrustedDevice({
          userId: student.id,
          tokenHash: hashDeviceTokenForUser(student.id, generateDeviceToken()),
          label: 'iPad học bài',
          verifiedVia: 'GOOGLE',
        });
        state.deviceChangeEvents.push({
          id: 'evt-prev-1',
          userId: student.id,
          eventType: 'SELF_REPLACE',
          countsTowardQuota: true,
          createdAt: new Date(Date.now() - 5 * 24 * 3600_000),
        });

        // 1) Shared device mode on Device S: requires Google verify, does NOT consume device slot or set exam_device!
        const jarS = makeCookieJarRes();
        const loginS = await auth.login('12a1.hocsinh', 'Pass1234!', makeReq(), jarS.res, {
          sharedDevice: true,
        });
        expect(loginS.status).toBe('CHALLENGE_REQUIRED');
        expect(loginS.nextAction).toBe('REQUIRE_GOOGLE_VERIFY');
        const chalS = loginS.status === 'CHALLENGE_REQUIRED' ? loginS.challengeId : '';
        await store.updateAuthChallengeProgress({
          challengeId: chalS,
          userId: student.id,
          googleVerifiedAt: new Date(),
        });
        const doneS = await auth.completeChallenge(
          chalS,
          makeReq({ cookies: { [CHALLENGE_COOKIE_NAME]: jarS.cookies[CHALLENGE_COOKIE_NAME]! } }),
          jarS.res,
        );
        expect(doneS.status).toBe('AUTHENTICATED');
        if (doneS.status === 'AUTHENTICATED') {
          expect(doneS.sharedDevice).toBe(true);
          expect(doneS.deviceId).toBeNull();
        }
        expect(jarS.cookies[DEVICE_COOKIE_NAME]).toBeUndefined();

        // Logout shared session so next login focuses cleanly on device slot check
        state.sessions.clear();

        // 2) Device C (non-shared 3rd device): hits REQUIRE_DEVICE_REPLACE with remaining=1
        const jarC = makeCookieJarRes();
        const loginC = await auth.login('12a1.hocsinh', 'Pass1234!', makeReq(), jarC.res);
        const chalC = loginC.status === 'CHALLENGE_REQUIRED' ? loginC.challengeId : '';
        await store.updateAuthChallengeProgress({
          challengeId: chalC,
          userId: student.id,
          googleVerifiedAt: new Date(),
        });
        const stepC = await auth.completeChallenge(
          chalC,
          makeReq({ cookies: { [CHALLENGE_COOKIE_NAME]: jarC.cookies[CHALLENGE_COOKIE_NAME]! } }),
          jarC.res,
        );
        expect(stepC.status).toBe('CHALLENGE_REQUIRED');
        expect(stepC.nextAction).toBe('REQUIRE_DEVICE_REPLACE');
        if (stepC.status === 'CHALLENGE_REQUIRED') {
          expect(stepC.trustedDevices).toHaveLength(2);
          expect(stepC.deviceChangeQuota?.remaining).toBe(1);
        }

        // Choose Laptop cũ (d1) to replace -> succeeds, registers Device C, sets exam_device!
        const replacedC = await auth.replaceDeviceInChallenge(
          chalC,
          d1.ok ? d1.device.id : '',
          makeReq({ cookies: { [CHALLENGE_COOKIE_NAME]: jarC.cookies[CHALLENGE_COOKIE_NAME]! } }),
          jarC.res,
        );
        expect(replacedC.status).toBe('AUTHENTICATED');
        expect(jarC.cookies[DEVICE_COOKIE_NAME]).toBeTruthy();
        state.sessions.clear();

        // 3) Device D (4th device): quota is now 2/2 (remaining 0) -> REQUIRE_ADMIN_RECOVERY + DEVICE_CHANGE_QUOTA_EXCEEDED!
        const jarD = makeCookieJarRes();
        const loginD = await auth.login('12a1.hocsinh', 'Pass1234!', makeReq(), jarD.res);
        const chalD = loginD.status === 'CHALLENGE_REQUIRED' ? loginD.challengeId : '';
        await store.updateAuthChallengeProgress({
          challengeId: chalD,
          userId: student.id,
          googleVerifiedAt: new Date(),
        });
        const stepD = await auth.completeChallenge(
          chalD,
          makeReq({ cookies: { [CHALLENGE_COOKIE_NAME]: jarD.cookies[CHALLENGE_COOKIE_NAME]! } }),
          jarD.res,
        );
        expect(stepD.status).toBe('CHALLENGE_REQUIRED');
        expect(stepD.nextAction).toBe('REQUIRE_ADMIN_RECOVERY');
        if (stepD.status === 'CHALLENGE_REQUIRED') {
          expect(stepD.errorCode).toBe('DEVICE_CHANGE_QUOTA_EXCEEDED');
          expect(stepD.deviceChangeQuota?.remaining).toBe(0);
        }
      },
    );
  });

  it('Admin MFA lifecycle (TOTP setup/confirm, replay protection, recovery code 1-time use, Step-Up guard)', async () => {
    await withEnv(
      {
        ANTI_SHARE_ADMIN_MFA_ENABLED: 'true',
        AUTH_MFA_ENCRYPTION_KEY: 'b'.repeat(64),
      },
      async () => {
        const { db, state } = createStatefulMockDb();
        const adminPw = 'AdminPass123!';
        const admin = await seedStudent(state, adminPw, {
          id: 'adm-mfa-1',
          username: 'khiemtm',
          fullName: 'Quản trị viên',
          roles: ['ADMIN'],
          googleAccountId: null,
          googleEmail: null,
        });
        const policy = new SecurityPolicyService(process.env);
        const store = new SecurityStoreService(db as unknown as DbService);
        const auth = new AuthService(db as unknown as DbService, store, policy);

        // First Admin login (before MFA enrolled) -> allowed with mustEnrollMfa: true
        const jar1 = makeCookieJarRes();
        const firstLogin = await auth.login('khiemtm', adminPw, makeReq(), jar1.res);
        expect(firstLogin.status).toBe('AUTHENTICATED');
        if (firstLogin.status === 'AUTHENTICATED') {
          expect(firstLogin.mustEnrollMfa).toBe(true);
        }

        const adminAuthReq = makeReq({
          cookies: { exam_session: jar1.cookies.exam_session! },
        }) as AuthRequest;
        adminAuthReq.user = {
          id: admin.id,
          username: 'khiemtm',
          fullName: 'Quản trị viên',
          roles: ['ADMIN'],
        };
        adminAuthReq.sessionId =
          firstLogin.status === 'AUTHENTICATED' ? firstLogin.sessionId! : 'sess-1';
        adminAuthReq.stepUpVerifiedAt = null;

        // Before step-up -> assertAdminStepUp throws 403 STEP_UP_REQUIRED!
        const stepUpErr = await auth.assertAdminStepUp(adminAuthReq).catch((e: unknown) => e);
        expect((stepUpErr as { getResponse?: () => { code?: string } }).getResponse?.().code).toBe(
          'STEP_UP_REQUIRED',
        );

        // Setup & confirm TOTP -> receives 10 one-time recovery codes
        const setup = await auth.setupTotp(adminAuthReq);
        expect(setup.otpauthUrl).toContain('otpauth://totp/');
        const code1 = generateTotpCode(setup.secret, Date.now());
        const confirmed = await auth.confirmTotp(adminAuthReq, code1);
        expect(confirmed.enabled).toBe(true);
        expect(confirmed.recoveryCodes).toHaveLength(10);

        // Next Admin login -> MUST require REQUIRE_ADMIN_MFA!
        const jar2 = makeCookieJarRes();
        const mfaLogin = await auth.login('khiemtm', adminPw, makeReq(), jar2.res);
        expect(mfaLogin.status).toBe('CHALLENGE_REQUIRED');
        expect(mfaLogin.nextAction).toBe('REQUIRE_ADMIN_MFA');
        expect(jar2.cookies.exam_session).toBeUndefined();
        const chalId = mfaLogin.status === 'CHALLENGE_REQUIRED' ? mfaLogin.challengeId : '';

        // Replaying the exact same TOTP step used at confirm MUST fail!
        await expect(
          auth.verifyChallengeMfa(
            chalId,
            { method: 'TOTP', code: code1 },
            makeReq({ cookies: { [CHALLENGE_COOKIE_NAME]: jar2.cookies[CHALLENGE_COOKIE_NAME]! } }),
            jar2.res,
          ),
        ).rejects.toThrow(/TOTP/i);

        // Using a one-time recovery code succeeds ONCE -> issues session with stepUpVerifiedAt!
        const recCode = confirmed.recoveryCodes[0]!;
        const mfaOk = await auth.verifyChallengeMfa(
          chalId,
          { method: 'RECOVERY_CODE', code: recCode },
          makeReq({ cookies: { [CHALLENGE_COOKIE_NAME]: jar2.cookies[CHALLENGE_COOKIE_NAME]! } }),
          jar2.res,
        );
        expect(mfaOk.status).toBe('AUTHENTICATED');
        expect(jar2.cookies.exam_session).toBeTruthy();

        // Trying step-up with PASSWORD while MFA is active MUST be rejected!
        adminAuthReq.sessionId = mfaOk.status === 'AUTHENTICATED' ? mfaOk.sessionId! : 'sess-2';
        await expect(
          auth.verifyStepUp(adminAuthReq, { method: 'PASSWORD', password: adminPw }),
        ).rejects.toThrow(/MFA/i);

        // Re-using the SAME consumed recovery code for step-up MUST fail!
        await expect(
          auth.verifyStepUp(adminAuthReq, { method: 'RECOVERY_CODE', code: recCode }),
        ).rejects.toThrow(/khôi phục/i);

        // Using a fresh unused recovery code for step-up succeeds & AdminStepUpGuard passes!
        const stepUpOk = await auth.verifyStepUp(adminAuthReq, {
          method: 'RECOVERY_CODE',
          code: confirmed.recoveryCodes[1]!,
        });
        expect(Date.parse(stepUpOk.stepUpValidUntil)).toBeGreaterThan(Date.now());
        await expect(auth.assertAdminStepUp(adminAuthReq)).resolves.toBe(true);

        // Verify AdminStepUpGuard integrates cleanly
        const guard = new AdminStepUpGuard(auth);
        const mockCtx = {
          switchToHttp: () => ({ getRequest: () => adminAuthReq }),
        };
        await expect(guard.canActivate(mockCtx as never)).resolves.toBe(true);
      },
    );
  });

  it('fail-closed REQUIRE_ADMIN_RECOVERY when Google OAuth is unconfigured, DEVICE_REVOKED on authenticate, and REQUIRE_DEVICE_POP ECDSA P-256 flow', async () => {
    await withEnv(
      {
        GOOGLE_CLIENT_ID: undefined,
        GOOGLE_CLIENT_SECRET: undefined,
        ANTI_SHARE_DEVICE_POLICY_ENABLED: 'true',
        ANTI_SHARE_REQUIRE_DEVICE_POP: 'true',
      },
      async () => {
        const { db, state } = createStatefulMockDb();
        const student = await seedStudent(state, 'Pass1234!');
        const policy = new SecurityPolicyService(process.env);
        const store = new SecurityStoreService(db as unknown as DbService);
        const auth = new AuthService(db as unknown as DbService, store, policy);

        // 1) Google OAuth unconfigured -> new browser MUST NOT auto-trust -> REQUIRE_ADMIN_RECOVERY!
        const jarNew = makeCookieJarRes();
        const resNew = await auth.login('12a1.hocsinh', 'Pass1234!', makeReq(), jarNew.res);
        expect(resNew.status).toBe('CHALLENGE_REQUIRED');
        expect(resNew.nextAction).toBe('REQUIRE_ADMIN_RECOVERY');
        if (resNew.status === 'CHALLENGE_REQUIRED') {
          expect(resNew.errorCode).toBe('GOOGLE_NOT_CONFIGURED');
        }
        expect(jarNew.cookies.exam_session).toBeUndefined();

        // 2) Trusted device with ECDSA P-256 PoP key -> REQUIRE_DEVICE_POP -> valid P1363 signature authenticates!
        const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
        const pubJwk = normalizeAndValidateDevicePublicKeyJwk(publicKey.export({ format: 'jwk' }));
        const devTok = generateDeviceToken();
        const devReg = await store.registerTrustedDevice({
          userId: student.id,
          tokenHash: hashDeviceTokenForUser(student.id, devTok),
          label: 'Laptop PoP',
          publicKeyJwk: pubJwk,
          keyFingerprint: computeJwkThumbprint(pubJwk),
          verifiedVia: 'GOOGLE',
        });
        expect(devReg.ok).toBe(true);
        const devId = devReg.ok ? devReg.device.id : '';

        const jarPop = makeCookieJarRes();
        const loginPop = await auth.login(
          '12a1.hocsinh',
          'Pass1234!',
          makeReq({ cookies: { [DEVICE_COOKIE_NAME]: devTok } }),
          jarPop.res,
        );
        expect(loginPop.status).toBe('CHALLENGE_REQUIRED');
        expect(loginPop.nextAction).toBe('REQUIRE_DEVICE_POP');
        expect(jarPop.cookies.exam_session).toBeUndefined();

        const chalPopId = loginPop.status === 'CHALLENGE_REQUIRED' ? loginPop.challengeId : '';
        const popMsg = loginPop.status === 'CHALLENGE_REQUIRED' ? loginPop.popChallenge! : '';
        expect(popMsg).toContain('exam-device-pop:v1');

        // Wrong signature -> 401 DEVICE_POP_INVALID
        await expect(
          auth.submitChallengeDevicePop(
            chalPopId,
            { signature: Buffer.alloc(64, 7).toString('base64url') },
            makeReq({ cookies: { [CHALLENGE_COOKIE_NAME]: jarPop.cookies[CHALLENGE_COOKIE_NAME]! } }),
            jarPop.res,
          ),
        ).rejects.toThrow(/khóa thiết bị/i);

        // Valid IEEE P1363 64-byte Web Crypto signature -> AUTHENTICATED!
        const validSig = sign('sha256', Buffer.from(popMsg, 'utf8'), {
          key: privateKey,
          dsaEncoding: 'ieee-p1363',
        }).toString('base64url');
        const popDone = await auth.submitChallengeDevicePop(
          chalPopId,
          { signature: validSig },
          makeReq({ cookies: { [CHALLENGE_COOKIE_NAME]: jarPop.cookies[CHALLENGE_COOKIE_NAME]! } }),
          jarPop.res,
        );
        expect(popDone.status).toBe('AUTHENTICATED');
        expect(jarPop.cookies.exam_session).toBeTruthy();

        // 3) Revoking the trusted device -> authenticate() immediately rejects with 401 DEVICE_REVOKED!
        state.devices.get(devId)!.status = 'REVOKED';
        const revErr = await auth
          .authenticate(
            makeReq({
              method: 'GET',
              path: '/api/v1/exams',
              cookies: { exam_session: jarPop.cookies.exam_session! },
            }) as AuthRequest,
          )
          .catch((e: unknown) => e);
        expect((revErr as { getResponse?: () => { code?: string } }).getResponse?.().code).toBe(
          'DEVICE_REVOKED',
        );
      },
    );
  });

  it('emits all 5 risk signals to SecurityMonitoringService (NEW_DEVICE_LOGIN, VERIFY_FAILURE_BURST, RAPID_DEVICE_CHANGE, SESSION_CONFLICT, TRANSFER_REQUEST_BURST)', async () => {
    await withEnv(
      {
        GOOGLE_CLIENT_ID: 'cid-risk',
        GOOGLE_CLIENT_SECRET: 'csec-risk',
        ANTI_SHARE_DEVICE_POLICY_ENABLED: 'true',
        ANTI_SHARE_EXAM_LOCK_ENABLED: 'true',
        ANTI_SHARE_REQUIRE_DEVICE_POP: 'true',
      },
      async () => {
        const { db, state } = createStatefulMockDb();
        const student = await seedStudent(state, 'Pass1234!');
        const policy = new SecurityPolicyService(process.env);
        const store = new SecurityStoreService(db as unknown as DbService);
        const monitoring = {
          recordAndEvaluateSignal: vi.fn().mockResolvedValue({}),
        };
        const auth = new AuthService(
          db as unknown as DbService,
          store,
          policy,
          undefined,
          undefined,
          monitoring as unknown as SecurityMonitoringService,
        );

        // Seed 2 trusted devices (one with PoP key) + active session
        const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
        const pubJwk = normalizeAndValidateDevicePublicKeyJwk(publicKey.export({ format: 'jwk' }));
        const dev1Tok = generateDeviceToken();
        const dev1 = await store.registerTrustedDevice({
          userId: student.id,
          tokenHash: hashDeviceTokenForUser(student.id, dev1Tok),
          label: 'Device 1',
          publicKeyJwk: pubJwk,
          keyFingerprint: computeJwkThumbprint(pubJwk),
          verifiedVia: 'GOOGLE',
        });
        const dev2 = await store.registerTrustedDevice({
          userId: student.id,
          tokenHash: hashDeviceTokenForUser(student.id, generateDeviceToken()),
          label: 'Device 2',
          verifiedVia: 'GOOGLE',
        });
        const sess1 = await store.createSessionAtomic({
          userId: student.id,
          tokenHash: digest('raw-sess-1'),
          csrfToken: 'csrf-1',
          expiresAt: new Date(Date.now() + 3600_000),
          deviceId: dev2.ok ? dev2.device.id : null,
          revokeOtherSessions: false,
        });

        // 1) New device login -> NEW_DEVICE_LOGIN
        const jarNew = makeCookieJarRes();
        const loginNew = await auth.login('12a1.hocsinh', 'Pass1234!', makeReq({ ip: '198.51.100.7' }), jarNew.res);
        expect(loginNew.status).toBe('CHALLENGE_REQUIRED');
        const chalNewId = loginNew.status === 'CHALLENGE_REQUIRED' ? loginNew.challengeId : '';

        // 2) PoP failure on dev1 -> VERIFY_FAILURE_BURST
        const jarPop = makeCookieJarRes();
        const loginPop = await auth.login(
          '12a1.hocsinh',
          'Pass1234!',
          makeReq({ ip: '198.51.100.8', cookies: { [DEVICE_COOKIE_NAME]: dev1Tok } }),
          jarPop.res,
        );
        const chalPopId = loginPop.status === 'CHALLENGE_REQUIRED' ? loginPop.challengeId : '';
        await expect(
          auth.submitChallengeDevicePop(
            chalPopId,
            { signature: Buffer.alloc(64, 9).toString('base64url') },
            makeReq({ ip: '198.51.100.8', cookies: { [CHALLENGE_COOKIE_NAME]: jarPop.cookies[CHALLENGE_COOKIE_NAME]! } }),
            jarPop.res,
          ),
        ).rejects.toThrow();

        // 3) Replace device + 4) Confirm takeover -> RAPID_DEVICE_CHANGE + SESSION_CONFLICT
        await store.updateAuthChallengeProgress({
          challengeId: chalNewId,
          userId: student.id,
          googleVerifiedAt: new Date(),
        });
        await auth.replaceDeviceInChallenge(
          chalNewId,
          dev1.ok ? dev1.device.id : '',
          makeReq({ ip: '198.51.100.7', cookies: { [CHALLENGE_COOKIE_NAME]: jarNew.cookies[CHALLENGE_COOKIE_NAME]! } }),
          jarNew.res,
        );
        await auth.confirmTakeoverInChallenge(
          chalNewId,
          makeReq({ ip: '198.51.100.7', cookies: { [CHALLENGE_COOKIE_NAME]: jarNew.cookies[CHALLENGE_COOKIE_NAME]! } }),
          jarNew.res,
        );

        // 5) Request exam transfer -> TRANSFER_REQUEST_BURST
        const sessId = sess1.status === 'CREATED' ? sess1.session.id : 's-1';
        state.attempts.set('att-risk-1', {
          id: 'att-risk-1',
          userId: student.id,
          mode: 'SIMULATION',
          status: 'IN_PROGRESS',
          isPreview: false,
          contestId: null,
          deadline: new Date(Date.now() + 3600_000),
          hardDeadline: null,
          boundDeviceId: 'other-dev',
          boundSessionId: sessId,
          controlVersion: 1,
          transferCount: 0,
          version: { exam: { id: 'ex-r', title: 'Đề thi thử' } },
        });
        const jarT = makeCookieJarRes();
        const loginT = await auth.login('12a1.hocsinh', 'Pass1234!', makeReq({ ip: '198.51.100.9' }), jarT.res);
        const chalTId = loginT.status === 'CHALLENGE_REQUIRED' ? loginT.challengeId : '';
        await store.updateAuthChallengeProgress({
          challengeId: chalTId,
          userId: student.id,
          googleVerifiedAt: new Date(),
        });
        await auth.requestExamTransferInChallenge(
          chalTId,
          'Đổi máy dự phòng',
          makeReq({ ip: '198.51.100.9', cookies: { [CHALLENGE_COOKIE_NAME]: jarT.cookies[CHALLENGE_COOKIE_NAME]! } }),
          jarT.res,
        );

        const emittedSignals = monitoring.recordAndEvaluateSignal.mock.calls.map(
          (call) => (call[0] as { signalType: string }).signalType,
        );
        expect(emittedSignals).toEqual(
          expect.arrayContaining([
            'NEW_DEVICE_LOGIN',
            'VERIFY_FAILURE_BURST',
            'RAPID_DEVICE_CHANGE',
            'SESSION_CONFLICT',
            'TRANSFER_REQUEST_BURST',
          ]),
        );
        const transferCall = monitoring.recordAndEvaluateSignal.mock.calls.find(
          (call) => (call[0] as { signalType: string }).signalType === 'TRANSFER_REQUEST_BURST',
        )?.[0] as { userId: string; ip: string; attemptId: string };
        expect(transferCall).toMatchObject({
          userId: student.id,
          ip: '198.51.100.9',
          attemptId: 'att-risk-1',
        });
      },
    );
  });

  it('Bug #2 regression (Ca 6e & 6c concurrency): parallel /complete on same challengeId creates strictly 1 TrustedDevice and rejects loser with 401 CHALLENGE_EXPIRED', async () => {
    await withEnv(
      {
        GOOGLE_CLIENT_ID: 'cid-race',
        GOOGLE_CLIENT_SECRET: 'csec-race',
        ANTI_SHARE_DEVICE_POLICY_ENABLED: 'true',
        ANTI_SHARE_EXAM_LOCK_ENABLED: 'true',
      },
      async () => {
        // --- Ca 6e: 0 existing devices, 2 parallel completeChallenge() on same challengeId ---
        const { db: dbE, state: stateE } = createStatefulMockDb();
        const stuE = await seedStudent(stateE, 'Pass1234!');
        const policy = new SecurityPolicyService(process.env);
        const storeE = new SecurityStoreService(dbE as unknown as DbService);
        const authE = new AuthService(dbE as unknown as DbService, storeE, policy);

        const jarE1 = makeCookieJarRes();
        const jarE2 = makeCookieJarRes();
        const loginE = await authE.login('12a1.hocsinh', 'Pass1234!', makeReq(), jarE1.res);
        expect(loginE.status).toBe('CHALLENGE_REQUIRED');
        const chalEId = loginE.status === 'CHALLENGE_REQUIRED' ? loginE.challengeId : '';
        const chalECookie = jarE1.cookies[CHALLENGE_COOKIE_NAME]!;
        await storeE.updateAuthChallengeProgress({
          challengeId: chalEId,
          userId: stuE.id,
          googleVerifiedAt: new Date(),
        });

        const settledE = await Promise.allSettled([
          authE.completeChallenge(chalEId, makeReq({ cookies: { [CHALLENGE_COOKIE_NAME]: chalECookie } }), jarE1.res),
          authE.completeChallenge(chalEId, makeReq({ cookies: { [CHALLENGE_COOKIE_NAME]: chalECookie } }), jarE2.res),
        ]);
        const okE = settledE.filter((r) => r.status === 'fulfilled');
        const errE = settledE.filter((r) => r.status === 'rejected');
        expect(okE).toHaveLength(1);
        expect(errE).toHaveLength(1);
        expect(
          ((errE[0] as PromiseRejectedResult).reason as { getResponse?: () => { code?: string } }).getResponse?.().code,
        ).toBe('CHALLENGE_EXPIRED');
        // MUST have created strictly 1 ACTIVE TrustedDevice (ZERO orphan devices!)
        const activeDevicesE = Array.from(stateE.devices.values()).filter((d) => d.status === 'ACTIVE');
        expect(activeDevicesE).toHaveLength(1);

        // --- Ca 6c: 1 device A + APPROVED exam transfer for B, 2 parallel completeChallenge() on same challengeId ---
        const { db: dbC, state: stateC } = createStatefulMockDb();
        const stuC = await seedStudent(stateC, 'Pass1234!');
        const storeC = new SecurityStoreService(dbC as unknown as DbService);
        const authC = new AuthService(dbC as unknown as DbService, storeC, policy);

        const devATok = generateDeviceToken();
        const devA = await storeC.registerTrustedDevice({
          userId: stuC.id,
          tokenHash: hashDeviceTokenForUser(stuC.id, devATok),
          label: 'Device A',
          verifiedVia: 'GOOGLE',
        });
        const sessA = await storeC.createSessionAtomic({
          userId: stuC.id,
          tokenHash: digest('sess-a-raw-6c'),
          csrfToken: 'csrf-a',
          expiresAt: new Date(Date.now() + 3600_000),
          deviceId: devA.ok ? devA.device.id : null,
          revokeOtherSessions: false,
        });
        stateC.attempts.set('att-6c', {
          id: 'att-6c',
          userId: stuC.id,
          mode: 'SIMULATION',
          status: 'IN_PROGRESS',
          isPreview: false,
          contestId: null,
          deadline: new Date(Date.now() + 3600_000),
          hardDeadline: null,
          boundDeviceId: devA.ok ? devA.device.id : null,
          boundSessionId: sessA.status === 'CREATED' ? sessA.session.id : null,
          controlVersion: 1,
          transferCount: 0,
          version: { exam: { id: 'ex-6c', title: 'Đề thi 6c' } },
        });

        const jarC1 = makeCookieJarRes();
        const jarC2 = makeCookieJarRes();
        const loginC = await authC.login('12a1.hocsinh', 'Pass1234!', makeReq(), jarC1.res);
        const chalCId = loginC.status === 'CHALLENGE_REQUIRED' ? loginC.challengeId : '';
        const chalCCookie = jarC1.cookies[CHALLENGE_COOKIE_NAME]!;
        await storeC.updateAuthChallengeProgress({
          challengeId: chalCId,
          userId: stuC.id,
          googleVerifiedAt: new Date(),
        });
        const transferReqRes = await authC.requestExamTransferInChallenge(
          chalCId,
          'Đổi máy thi',
          makeReq({ cookies: { [CHALLENGE_COOKIE_NAME]: chalCCookie } }),
          jarC1.res,
        );
        const trId =
          transferReqRes.status === 'CHALLENGE_REQUIRED'
            ? transferReqRes.activeExamTransfer!.transferRequestId!
            : '';
        await storeC.reviewExamTransferRequest({
          requestId: trId,
          reviewerId: 'adm-1',
          decision: 'APPROVE',
        });

        const settledC = await Promise.allSettled([
          authC.completeChallenge(chalCId, makeReq({ cookies: { [CHALLENGE_COOKIE_NAME]: chalCCookie } }), jarC1.res),
          authC.completeChallenge(chalCId, makeReq({ cookies: { [CHALLENGE_COOKIE_NAME]: chalCCookie } }), jarC2.res),
        ]);
        const okC = settledC.filter((r) => r.status === 'fulfilled');
        const errC = settledC.filter((r) => r.status === 'rejected');
        expect(okC).toHaveLength(1);
        expect(errC).toHaveLength(1);
        expect((okC[0] as PromiseFulfilledResult<{ status?: string }>).value.status).toBe('AUTHENTICATED');
        expect(
          ((errC[0] as PromiseRejectedResult).reason as { getResponse?: () => { code?: string } }).getResponse?.().code,
        ).toBe('CHALLENGE_EXPIRED');
        // Exactly 2 devices total (Device A + Device B) and controlVersion bumped strictly once (1 -> 2)!
        const activeDevicesC = Array.from(stateC.devices.values()).filter((d) => d.status === 'ACTIVE');
        expect(activeDevicesC).toHaveLength(2);
        expect(stateC.attempts.get('att-6c')!.controlVersion).toBe(2);
        expect(stateC.attempts.get('att-6c')!.transferCount).toBe(1);
      },
    );
  });
});
