import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify, type JsonWebKey } from 'node:crypto';

export const WEBAUTHN_ALG_ES256 = -7;
export const WEBAUTHN_ALG_RS256 = -257;
export const SUPPORTED_WEBAUTHN_ALGS = [WEBAUTHN_ALG_ES256, WEBAUTHN_ALG_RS256] as const;

export type SupportedWebAuthnAlg = (typeof SUPPORTED_WEBAUTHN_ALGS)[number];

export interface WebAuthnPublicKeyJwk extends JsonWebKey {
  kty: 'EC' | 'RSA';
  crv?: 'P-256';
  x?: string;
  y?: string;
  n?: string;
  e?: string;
}

export interface ParsedAuthenticatorData {
  rpIdHash: Buffer;
  flags: number;
  userPresent: boolean;
  userVerified: boolean;
  backupEligible: boolean;
  backupState: boolean;
  attestedCredentialDataIncluded: boolean;
  extensionDataIncluded: boolean;
  signCount: number;
  attestedCredentialData?: {
    aaguid: string;
    credentialId: Buffer;
    cosePublicKey: Map<number, unknown>;
  };
}

export interface VerifiedWebAuthnRegistration {
  credentialId: string;
  publicKeyJwk: WebAuthnPublicKeyJwk;
  coseAlg: SupportedWebAuthnAlg;
  signCount: number;
  aaguid: string;
  fmt: string;
  userVerified: boolean;
  backupEligible: boolean;
  backupState: boolean;
}

export interface VerifiedWebAuthnAssertion {
  newSignCount: number;
  userVerified: boolean;
  backupEligible: boolean;
  backupState: boolean;
}

export class WebAuthnVerificationError extends Error {
  readonly code:
    | 'MALFORMED_INPUT'
    | 'INVALID_CLIENT_DATA'
    | 'CHALLENGE_MISMATCH'
    | 'ORIGIN_MISMATCH'
    | 'RP_ID_MISMATCH'
    | 'USER_NOT_PRESENT'
    | 'USER_NOT_VERIFIED'
    | 'UNSUPPORTED_ALGORITHM'
    | 'INVALID_PUBLIC_KEY'
    | 'INVALID_SIGNATURE'
    | 'SIGN_COUNT_ROLLBACK';

  constructor(code: WebAuthnVerificationError['code'], message: string) {
    super(message);
    this.name = 'WebAuthnVerificationError';
    this.code = code;
  }
}

export function generateWebAuthnChallenge(): string {
  return randomBytes(32).toString('base64url');
}

function fromBase64Url(input: string, fieldName: string): Buffer {
  if (typeof input !== 'string' || !input.trim() || !/^[A-Za-z0-9_-]+={0,2}$/.test(input.trim())) {
    throw new WebAuthnVerificationError('MALFORMED_INPUT', `Invalid base64url for ${fieldName}.`);
  }
  return Buffer.from(input.trim().replace(/=+$/g, ''), 'base64url');
}

function timingSafeStrEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/**
 * Minimal, strict RFC 8949 CBOR decoder for WebAuthn attestationObject and COSE public keys.
 * Bounded in recursion depth and item count to prevent malicious payload DoS.
 */
export function decodeCbor(buf: Buffer, startOffset = 0): { value: unknown; nextOffset: number } {
  let offset = startOffset;
  const MAX_DEPTH = 12;
  const MAX_ITEMS = 128;

  function readUInt(additionalInfo: number): number {
    if (additionalInfo < 24) return additionalInfo;
    if (additionalInfo === 24) {
      if (offset + 1 > buf.length) throw new WebAuthnVerificationError('MALFORMED_INPUT', 'Truncated CBOR uint8.');
      return buf[offset++]!;
    }
    if (additionalInfo === 25) {
      if (offset + 2 > buf.length) throw new WebAuthnVerificationError('MALFORMED_INPUT', 'Truncated CBOR uint16.');
      const v = buf.readUInt16BE(offset);
      offset += 2;
      return v;
    }
    if (additionalInfo === 26) {
      if (offset + 4 > buf.length) throw new WebAuthnVerificationError('MALFORMED_INPUT', 'Truncated CBOR uint32.');
      const v = buf.readUInt32BE(offset);
      offset += 4;
      return v;
    }
    if (additionalInfo === 27) {
      if (offset + 8 > buf.length) throw new WebAuthnVerificationError('MALFORMED_INPUT', 'Truncated CBOR uint64.');
      const hi = buf.readUInt32BE(offset);
      const lo = buf.readUInt32BE(offset + 4);
      offset += 8;
      if (hi > 0x001f_ffff) {
        throw new WebAuthnVerificationError('MALFORMED_INPUT', 'CBOR uint64 exceeds safe integer.');
      }
      return hi * 0x1_0000_0000 + lo;
    }
    throw new WebAuthnVerificationError('MALFORMED_INPUT', `Unsupported CBOR additionalInfo=${additionalInfo}.`);
  }

  function readItem(depth: number): unknown {
    if (depth > MAX_DEPTH) {
      throw new WebAuthnVerificationError('MALFORMED_INPUT', 'CBOR nesting too deep.');
    }
    if (offset >= buf.length) {
      throw new WebAuthnVerificationError('MALFORMED_INPUT', 'Unexpected end of CBOR buffer.');
    }
    const initial = buf[offset++]!;
    const majorType = initial >>> 5;
    const additionalInfo = initial & 0x1f;

    switch (majorType) {
      case 0: // Unsigned int
        return readUInt(additionalInfo);
      case 1: // Negative int (-1 - n)
        return -1 - readUInt(additionalInfo);
      case 2: {
        // Byte string
        const len = readUInt(additionalInfo);
        if (offset + len > buf.length) {
          throw new WebAuthnVerificationError('MALFORMED_INPUT', 'Truncated CBOR byte string.');
        }
        const slice = buf.subarray(offset, offset + len);
        offset += len;
        return Buffer.from(slice);
      }
      case 3: {
        // UTF-8 text string
        const len = readUInt(additionalInfo);
        if (offset + len > buf.length) {
          throw new WebAuthnVerificationError('MALFORMED_INPUT', 'Truncated CBOR text string.');
        }
        const text = buf.subarray(offset, offset + len).toString('utf8');
        offset += len;
        return text;
      }
      case 4: {
        // Array
        const len = readUInt(additionalInfo);
        if (len > MAX_ITEMS) {
          throw new WebAuthnVerificationError('MALFORMED_INPUT', 'CBOR array too large.');
        }
        const arr: unknown[] = [];
        for (let i = 0; i < len; i++) {
          arr.push(readItem(depth + 1));
        }
        return arr;
      }
      case 5: {
        // Map (returns Map so negative integer COSE keys are preserved natively!)
        const len = readUInt(additionalInfo);
        if (len > MAX_ITEMS) {
          throw new WebAuthnVerificationError('MALFORMED_INPUT', 'CBOR map too large.');
        }
        const map = new Map<unknown, unknown>();
        for (let i = 0; i < len; i++) {
          const k = readItem(depth + 1);
          const v = readItem(depth + 1);
          map.set(k, v);
        }
        return map;
      }
      case 6: {
        // Semantic tag
        readUInt(additionalInfo);
        return readItem(depth + 1);
      }
      case 7: {
        // Simple values / floats
        if (additionalInfo === 20) return false;
        if (additionalInfo === 21) return true;
        if (additionalInfo === 22) return null;
        if (additionalInfo === 23) return undefined;
        if (additionalInfo === 25) {
          if (offset + 2 > buf.length) throw new WebAuthnVerificationError('MALFORMED_INPUT', 'Truncated float16.');
          offset += 2;
          return 0;
        }
        if (additionalInfo === 26) {
          if (offset + 4 > buf.length) throw new WebAuthnVerificationError('MALFORMED_INPUT', 'Truncated float32.');
          const v = buf.readFloatBE(offset);
          offset += 4;
          return v;
        }
        if (additionalInfo === 27) {
          if (offset + 8 > buf.length) throw new WebAuthnVerificationError('MALFORMED_INPUT', 'Truncated float64.');
          const v = buf.readDoubleBE(offset);
          offset += 8;
          return v;
        }
        throw new WebAuthnVerificationError('MALFORMED_INPUT', `Unsupported CBOR simple value=${additionalInfo}.`);
      }
      default:
        throw new WebAuthnVerificationError('MALFORMED_INPUT', 'Unknown CBOR major type.');
    }
  }

  const value = readItem(0);
  return { value, nextOffset: offset };
}

function formatAaguid(bytes: Buffer): string {
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function parseAuthenticatorData(authData: Buffer): ParsedAuthenticatorData {
  if (authData.length < 37) {
    throw new WebAuthnVerificationError(
      'MALFORMED_INPUT',
      'WebAuthn authenticatorData must be at least 37 bytes.',
    );
  }
  const rpIdHash = authData.subarray(0, 32);
  const flags = authData[32]!;
  const signCount = authData.readUInt32BE(33);

  const parsed: ParsedAuthenticatorData = {
    rpIdHash: Buffer.from(rpIdHash),
    flags,
    userPresent: Boolean(flags & 0x01),
    userVerified: Boolean(flags & 0x04),
    backupEligible: Boolean(flags & 0x08),
    backupState: Boolean(flags & 0x10),
    attestedCredentialDataIncluded: Boolean(flags & 0x40),
    extensionDataIncluded: Boolean(flags & 0x80),
    signCount,
  };

  if (parsed.attestedCredentialDataIncluded) {
    if (authData.length < 37 + 18) {
      throw new WebAuthnVerificationError(
        'MALFORMED_INPUT',
        'Truncated attestedCredentialData in authenticatorData.',
      );
    }
    const aaguidBytes = authData.subarray(37, 53);
    const credIdLen = authData.readUInt16BE(53);
    const credIdStart = 55;
    const credIdEnd = credIdStart + credIdLen;
    if (credIdLen === 0 || credIdEnd >= authData.length) {
      throw new WebAuthnVerificationError(
        'MALFORMED_INPUT',
        'Invalid credentialId length in authenticatorData.',
      );
    }
    const credentialId = Buffer.from(authData.subarray(credIdStart, credIdEnd));
    const decoded = decodeCbor(authData, credIdEnd);
    if (!(decoded.value instanceof Map)) {
      throw new WebAuthnVerificationError(
        'INVALID_PUBLIC_KEY',
        'COSE public key in authenticatorData must be a CBOR map.',
      );
    }
    const cosePublicKey = new Map<number, unknown>();
    for (const [k, v] of decoded.value.entries()) {
      if (typeof k === 'number') cosePublicKey.set(k, v);
    }
    parsed.attestedCredentialData = {
      aaguid: formatAaguid(aaguidBytes),
      credentialId,
      cosePublicKey,
    };
  }

  return parsed;
}

export function coseKeyToJwk(coseMap: Map<number, unknown>): {
  publicKeyJwk: WebAuthnPublicKeyJwk;
  coseAlg: SupportedWebAuthnAlg;
} {
  const kty = coseMap.get(1);
  const alg = coseMap.get(3);

  if (kty === 2 && alg === WEBAUTHN_ALG_ES256) {
    // COSE EC2 P-256 (crv=1, x=-2, y=-3)
    const crv = coseMap.get(-1);
    const x = coseMap.get(-2);
    const y = coseMap.get(-3);
    if (crv !== 1 || !Buffer.isBuffer(x) || !Buffer.isBuffer(y) || x.length !== 32 || y.length !== 32) {
      throw new WebAuthnVerificationError(
        'INVALID_PUBLIC_KEY',
        'Invalid COSE EC2 P-256 public key parameters.',
      );
    }
    const jwk: WebAuthnPublicKeyJwk = {
      kty: 'EC',
      crv: 'P-256',
      x: x.toString('base64url'),
      y: y.toString('base64url'),
    };
    try {
      createPublicKey({ key: jwk, format: 'jwk' });
    } catch {
      throw new WebAuthnVerificationError('INVALID_PUBLIC_KEY', 'COSE EC2 key is not on P-256 curve.');
    }
    return { publicKeyJwk: jwk, coseAlg: WEBAUTHN_ALG_ES256 };
  }

  if (kty === 3 && alg === WEBAUTHN_ALG_RS256) {
    // COSE RSA (n=-1, e=-2)
    const n = coseMap.get(-1);
    const e = coseMap.get(-2);
    if (!Buffer.isBuffer(n) || !Buffer.isBuffer(e) || n.length < 256 || e.length === 0) {
      throw new WebAuthnVerificationError(
        'INVALID_PUBLIC_KEY',
        'Invalid COSE RSA public key parameters (modulus must be >= 2048 bits).',
      );
    }
    const jwk: WebAuthnPublicKeyJwk = {
      kty: 'RSA',
      n: n.toString('base64url'),
      e: e.toString('base64url'),
    };
    try {
      createPublicKey({ key: jwk, format: 'jwk' });
    } catch {
      throw new WebAuthnVerificationError('INVALID_PUBLIC_KEY', 'Invalid COSE RSA public key.');
    }
    return { publicKeyJwk: jwk, coseAlg: WEBAUTHN_ALG_RS256 };
  }

  throw new WebAuthnVerificationError(
    'UNSUPPORTED_ALGORITHM',
    `Unsupported WebAuthn COSE key type (${String(kty)}) or algorithm (${String(alg)}). Only ES256 (-7) and RS256 (-257) are supported.`,
  );
}

function validateClientData(
  clientDataBytes: Buffer,
  expectedType: 'webauthn.create' | 'webauthn.get',
  expectedChallenge: string,
  expectedOrigins: readonly string[],
): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(clientDataBytes.toString('utf8'));
  } catch {
    throw new WebAuthnVerificationError('INVALID_CLIENT_DATA', 'Malformed clientDataJSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new WebAuthnVerificationError('INVALID_CLIENT_DATA', 'Invalid clientDataJSON object.');
  }
  const cd = parsed as Record<string, unknown>;
  if (cd.type !== expectedType) {
    throw new WebAuthnVerificationError(
      'INVALID_CLIENT_DATA',
      `Unexpected clientDataJSON type: expected ${expectedType}.`,
    );
  }
  if (typeof cd.challenge !== 'string' || !timingSafeStrEqual(cd.challenge, expectedChallenge)) {
    throw new WebAuthnVerificationError('CHALLENGE_MISMATCH', 'WebAuthn challenge mismatch.');
  }
  if (typeof cd.origin !== 'string' || !expectedOrigins.includes(cd.origin)) {
    throw new WebAuthnVerificationError('ORIGIN_MISMATCH', 'WebAuthn origin is not allowed.');
  }
  if (cd.crossOrigin === true) {
    throw new WebAuthnVerificationError(
      'ORIGIN_MISMATCH',
      'Cross-origin WebAuthn ceremonies are not permitted.',
    );
  }
}

function validateRpAndFlags(
  parsed: ParsedAuthenticatorData,
  expectedRpId: string,
  requireUserVerification: boolean,
): void {
  const expectedRpIdHash = createHash('sha256').update(expectedRpId.trim().toLowerCase(), 'utf8').digest();
  if (
    parsed.rpIdHash.length !== expectedRpIdHash.length ||
    !timingSafeEqual(parsed.rpIdHash, expectedRpIdHash)
  ) {
    throw new WebAuthnVerificationError('RP_ID_MISMATCH', 'WebAuthn RP ID hash mismatch.');
  }
  if (!parsed.userPresent) {
    throw new WebAuthnVerificationError('USER_NOT_PRESENT', 'Authenticator did not confirm user presence.');
  }
  if (requireUserVerification && !parsed.userVerified) {
    throw new WebAuthnVerificationError(
      'USER_NOT_VERIFIED',
      'Authenticator did not perform required user verification (UV).',
    );
  }
}

/**
 * Verifies a WebAuthn registration (`navigator.credentials.create`) response with `attestation: "none"`.
 * Extracts and validates the credentialId and COSE public key (ES256 / RS256) as a portable JWK.
 *
 * Scope note: Validates clientDataJSON, challenge, origin, rpIdHash, UP/UV flags, and COSE key
 * structure/curve validity. Enterprise FIDO MDS hardware attestation chain verification is
 * intentionally out of scope without `@simplewebauthn/server`.
 */
export function verifyWebAuthnRegistration(params: {
  clientDataJSONBase64Url: string;
  attestationObjectBase64Url: string;
  expectedChallenge: string;
  expectedOrigins: readonly string[];
  expectedRpId: string;
  requireUserVerification?: boolean;
}): VerifiedWebAuthnRegistration {
  const clientDataBytes = fromBase64Url(params.clientDataJSONBase64Url, 'clientDataJSON');
  const attestationBytes = fromBase64Url(params.attestationObjectBase64Url, 'attestationObject');

  validateClientData(
    clientDataBytes,
    'webauthn.create',
    params.expectedChallenge,
    params.expectedOrigins,
  );

  const decoded = decodeCbor(attestationBytes);
  if (!(decoded.value instanceof Map)) {
    throw new WebAuthnVerificationError('MALFORMED_INPUT', 'attestationObject must be a CBOR map.');
  }
  const fmt = decoded.value.get('fmt');
  const authData = decoded.value.get('authData');
  if (typeof fmt !== 'string' || !Buffer.isBuffer(authData)) {
    throw new WebAuthnVerificationError(
      'MALFORMED_INPUT',
      'attestationObject is missing fmt or authData.',
    );
  }

  const parsedAuth = parseAuthenticatorData(authData);
  validateRpAndFlags(parsedAuth, params.expectedRpId, params.requireUserVerification ?? true);

  if (!parsedAuth.attestedCredentialData) {
    throw new WebAuthnVerificationError(
      'INVALID_PUBLIC_KEY',
      'Registration authenticatorData is missing attestedCredentialData.',
    );
  }

  const { publicKeyJwk, coseAlg } = coseKeyToJwk(parsedAuth.attestedCredentialData.cosePublicKey);

  return {
    credentialId: parsedAuth.attestedCredentialData.credentialId.toString('base64url'),
    publicKeyJwk,
    coseAlg,
    signCount: parsedAuth.signCount,
    aaguid: parsedAuth.attestedCredentialData.aaguid,
    fmt,
    userVerified: parsedAuth.userVerified,
    backupEligible: parsedAuth.backupEligible,
    backupState: parsedAuth.backupState,
  };
}

/**
 * Verifies a WebAuthn authentication assertion (`navigator.credentials.get`) against a stored
 * credential JWK, enforcing challenge, origin, RP ID hash, UP/UV flags, cryptographic signature,
 * and anti-cloning signCount monotonicity.
 */
export function verifyWebAuthnAssertion(params: {
  clientDataJSONBase64Url: string;
  authenticatorDataBase64Url: string;
  signatureBase64Url: string;
  expectedChallenge: string;
  expectedOrigins: readonly string[];
  expectedRpId: string;
  storedPublicKeyJwk: WebAuthnPublicKeyJwk;
  storedCoseAlg: SupportedWebAuthnAlg;
  storedSignCount: number;
  requireUserVerification?: boolean;
}): VerifiedWebAuthnAssertion {
  const clientDataBytes = fromBase64Url(params.clientDataJSONBase64Url, 'clientDataJSON');
  const authDataBytes = fromBase64Url(params.authenticatorDataBase64Url, 'authenticatorData');
  const signatureBytes = fromBase64Url(params.signatureBase64Url, 'signature');

  validateClientData(
    clientDataBytes,
    'webauthn.get',
    params.expectedChallenge,
    params.expectedOrigins,
  );

  const parsedAuth = parseAuthenticatorData(authDataBytes);
  validateRpAndFlags(parsedAuth, params.expectedRpId, params.requireUserVerification ?? true);

  // WebAuthn Level 2 §7.2 step 21: if either counter > 0, newSignCount MUST strictly increase
  if (
    (params.storedSignCount > 0 || parsedAuth.signCount > 0) &&
    parsedAuth.signCount <= params.storedSignCount
  ) {
    throw new WebAuthnVerificationError(
      'SIGN_COUNT_ROLLBACK',
      'WebAuthn authenticator signCount did not advance (possible cloned authenticator).',
    );
  }

  const clientDataHash = createHash('sha256').update(clientDataBytes).digest();
  const signedData = Buffer.concat([authDataBytes, clientDataHash]);

  let validSig = false;
  try {
    const keyObj = createPublicKey({ key: params.storedPublicKeyJwk, format: 'jwk' });
    if (params.storedCoseAlg === WEBAUTHN_ALG_ES256) {
      // WebAuthn ECDSA signatures are ASN.1 DER encoded (§6.5.1)
      validSig = verify('sha256', signedData, { key: keyObj, dsaEncoding: 'der' }, signatureBytes);
    } else if (params.storedCoseAlg === WEBAUTHN_ALG_RS256) {
      validSig = verify('sha256', signedData, keyObj, signatureBytes);
    } else {
      throw new WebAuthnVerificationError(
        'UNSUPPORTED_ALGORITHM',
        `Unsupported stored COSE alg=${String(params.storedCoseAlg)}.`,
      );
    }
  } catch (err) {
    if (err instanceof WebAuthnVerificationError) throw err;
    validSig = false;
  }

  if (!validSig) {
    throw new WebAuthnVerificationError(
      'INVALID_SIGNATURE',
      'WebAuthn assertion signature verification failed.',
    );
  }

  return {
    newSignCount: parsedAuth.signCount,
    userVerified: parsedAuth.userVerified,
    backupEligible: parsedAuth.backupEligible,
    backupState: parsedAuth.backupState,
  };
}
