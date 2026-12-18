import {
  createHash,
  createPublicKey,
  randomBytes,
  verify,
  type JsonWebKey,
  type KeyObject,
} from 'node:crypto';

export interface DevicePublicKeyJwk extends JsonWebKey {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
}

export type DevicePopPurpose =
  | 'LOGIN'
  | 'CHALLENGE_COMPLETE'
  | 'EXAM_START'
  | 'EXAM_RESUME'
  | 'STEP_UP';

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const P256_COORD_BYTES = 32;

/**
 * Validates and canonicalizes a browser-exported Web Crypto ECDSA P-256 public JWK.
 * Strictly rejects private key material (`d`), wrong curve/kty, or invalid curve points.
 */
export function normalizeAndValidateDevicePublicKeyJwk(input: unknown): DevicePublicKeyJwk {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Device public key JWK must be an object.');
  }
  const rec = input as Record<string, unknown>;
  if ('d' in rec && rec.d !== undefined) {
    throw new Error('Private key material ("d") must never be submitted to the server.');
  }
  if (rec.kty !== 'EC' || rec.crv !== 'P-256') {
    throw new Error('Device public key must use kty="EC" and crv="P-256".');
  }
  if (typeof rec.x !== 'string' || typeof rec.y !== 'string') {
    throw new Error('Device public key must include string "x" and "y" coordinates.');
  }
  const x = rec.x.trim();
  const y = rec.y.trim();
  if (!BASE64URL_RE.test(x) || !BASE64URL_RE.test(y)) {
    throw new Error('Device public key coordinates must be valid base64url strings.');
  }
  const xBuf = Buffer.from(x, 'base64url');
  const yBuf = Buffer.from(y, 'base64url');
  if (xBuf.length !== P256_COORD_BYTES || yBuf.length !== P256_COORD_BYTES) {
    throw new Error('P-256 coordinates must each decode to exactly 32 bytes.');
  }

  const normalized: DevicePublicKeyJwk = {
    kty: 'EC',
    crv: 'P-256',
    x: xBuf.toString('base64url'),
    y: yBuf.toString('base64url'),
  };

  // Validate that (x, y) is a valid point on NIST P-256 via OpenSSL/Node crypto
  try {
    const keyObj = createPublicKey({ key: normalized, format: 'jwk' });
    if (keyObj.asymmetricKeyType !== 'ec') {
      throw new Error('Key is not an EC public key.');
    }
  } catch (err) {
    throw new Error(
      `Invalid ECDSA P-256 public key: ${err instanceof Error ? err.message : 'parse failed'}`,
    );
  }

  return normalized;
}

/**
 * Computes the RFC 7638 canonical SHA-256 JWK thumbprint (base64url) for a P-256 public key.
 */
export function computeJwkThumbprint(jwk: DevicePublicKeyJwk): string {
  const normalized = normalizeAndValidateDevicePublicKeyJwk(jwk);
  // RFC 7638 §3.2: lexicographically ordered required members with no whitespace
  const canonical = JSON.stringify({
    crv: normalized.crv,
    kty: normalized.kty,
    x: normalized.x,
    y: normalized.y,
  });
  return createHash('sha256').update(canonical, 'utf8').digest('base64url');
}

export function generateDevicePopNonce(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * Builds the canonical domain-separated payload that the client's non-extractable
 * Web Crypto ECDSA P-256 private key must sign for proof-of-possession.
 */
export function buildDevicePopMessage(params: {
  purpose: DevicePopPurpose;
  nonce: string;
  userId: string;
  challengeId?: string | null;
  deviceId?: string | null;
  origin?: string | null;
}): string {
  return [
    'exam-device-pop:v1',
    `purpose=${params.purpose}`,
    `nonce=${params.nonce}`,
    `userId=${params.userId}`,
    `challengeId=${params.challengeId ?? ''}`,
    `deviceId=${params.deviceId ?? ''}`,
    `origin=${params.origin ?? ''}`,
  ].join('\n');
}

/**
 * Verifies an ECDSA P-256 / SHA-256 device proof-of-possession signature.
 * Supports both IEEE P1363 64-byte raw (R || S) output from browser Web Crypto `subtle.sign`
 * and ASN.1 DER encoded ECDSA signatures.
 */
export function verifyDevicePopSignature(params: {
  publicKeyJwk: DevicePublicKeyJwk;
  message: string | Buffer;
  signatureBase64Url: string;
}): boolean {
  if (!params.signatureBase64Url || typeof params.signatureBase64Url !== 'string') {
    return false;
  }
  const trimmedSig = params.signatureBase64Url.trim();
  if (!trimmedSig || trimmedSig.length > 200 || !BASE64URL_RE.test(trimmedSig)) {
    return false;
  }

  let keyObj: KeyObject;
  try {
    const normalized = normalizeAndValidateDevicePublicKeyJwk(params.publicKeyJwk);
    keyObj = createPublicKey({ key: normalized, format: 'jwk' });
  } catch {
    return false;
  }

  const sigBytes = Buffer.from(trimmedSig, 'base64url');
  const data = typeof params.message === 'string' ? Buffer.from(params.message, 'utf8') : params.message;

  try {
    if (sigBytes.length === 64) {
      // Standard browser Web Crypto API `subtle.sign({ name: 'ECDSA', hash: 'SHA-256' })` format
      return verify('sha256', data, { key: keyObj, dsaEncoding: 'ieee-p1363' }, sigBytes);
    }
    if (sigBytes.length >= 8 && sigBytes.length <= 72 && sigBytes[0] === 0x30) {
      // ASN.1 DER fallback
      return verify('sha256', data, { key: keyObj, dsaEncoding: 'der' }, sigBytes);
    }
    return false;
  } catch {
    return false;
  }
}
