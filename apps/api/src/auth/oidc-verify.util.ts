import { createPublicKey, timingSafeEqual, verify, type JsonWebKey } from 'node:crypto';

export const DEFAULT_GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const DEFAULT_GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const DEFAULT_GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
export const DEFAULT_GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo';

export const GOOGLE_OIDC_JWKS_URL = DEFAULT_GOOGLE_JWKS_URL;
export const GOOGLE_OIDC_ISSUERS = new Set([
  'https://accounts.google.com',
  'accounts.google.com',
]);

const ALLOWED_OIDC_ALGS = new Set(['RS256', 'ES256']);
const MAX_JWT_LENGTH = 16_384;
const DEFAULT_CLOCK_SKEW_SEC = 60;
const MIN_CACHE_TTL_MS = 60_000;
const DEFAULT_CACHE_TTL_MS = 3_600_000;
const MAX_CACHE_TTL_MS = 24 * 3_600_000;
const MIN_FORCED_REFRESH_INTERVAL_MS = 30_000;

export interface GoogleOidcEndpoints {
  authUrl: string;
  tokenUrl: string;
  jwksUrl: string;
  userinfoUrl: string;
  allowedIssuers: ReadonlySet<string>;
}

/**
 * Resolves Google OIDC endpoints and allowed issuers from environment variables
 * (defaults strictly to Google's production endpoints). Enables end-to-end cryptographic
 * RS256/ES256 JWKS + claims verification against a local OIDC harness without ANY auth bypass.
 */
export function resolveGoogleOidcEndpoints(
  env: NodeJS.ProcessEnv = process.env,
): GoogleOidcEndpoints {
  const customIssuer = env.GOOGLE_ISSUER?.trim();
  return {
    authUrl: env.GOOGLE_AUTH_URL?.trim() || DEFAULT_GOOGLE_AUTH_URL,
    tokenUrl: env.GOOGLE_TOKEN_URL?.trim() || DEFAULT_GOOGLE_TOKEN_URL,
    jwksUrl: env.GOOGLE_JWKS_URL?.trim() || DEFAULT_GOOGLE_JWKS_URL,
    userinfoUrl: env.GOOGLE_USERINFO_URL?.trim() || DEFAULT_GOOGLE_USERINFO_URL,
    allowedIssuers: customIssuer ? new Set([customIssuer]) : GOOGLE_OIDC_ISSUERS,
  };
}

export interface OidcJwk extends JsonWebKey {
  kid?: string;
  use?: string;
  alg?: string;
}

export interface VerifyGoogleIdTokenOptions {
  expectedAudience: string;
  expectedNonce?: string;
  allowedIssuers?: ReadonlySet<string> | readonly string[];
  nowSec?: number;
  clockSkewSec?: number;
  maxAgeSec?: number;
  requireVerifiedEmail?: boolean;
}

export interface VerifiedGoogleIdentity {
  sub: string;
  email: string;
  emailVerified: boolean;
  name?: string;
  picture?: string;
  iss: string;
  aud: string;
  exp: number;
  iat?: number;
  kid?: string;
}

export class OidcVerificationError extends Error {
  readonly code:
    | 'MALFORMED_TOKEN'
    | 'UNSUPPORTED_ALG'
    | 'UNKNOWN_KID'
    | 'INVALID_SIGNATURE'
    | 'INVALID_ISSUER'
    | 'INVALID_AUDIENCE'
    | 'TOKEN_EXPIRED'
    | 'TOKEN_NOT_YET_VALID'
    | 'TOKEN_TOO_OLD'
    | 'NONCE_MISMATCH'
    | 'MISSING_SUB'
    | 'UNVERIFIED_EMAIL'
    | 'JWKS_UNAVAILABLE';

  constructor(code: OidcVerificationError['code'], message: string) {
    super(message);
    this.name = 'OidcVerificationError';
    this.code = code;
  }
}

interface ParsedJwt {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  signingInput: Buffer;
  signature: Buffer;
}

export function parseJwtUnverified(idToken: string): ParsedJwt {
  if (typeof idToken !== 'string' || idToken.length === 0 || idToken.length > MAX_JWT_LENGTH) {
    throw new OidcVerificationError('MALFORMED_TOKEN', 'Google ID token is empty or too large.');
  }
  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new OidcVerificationError('MALFORMED_TOKEN', 'Google ID token must have 3 segments.');
  }
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
  if (!headerB64 || !payloadB64 || !sigB64) {
    throw new OidcVerificationError('MALFORMED_TOKEN', 'Google ID token contains an empty segment.');
  }
  const b64UrlRe = /^[A-Za-z0-9_-]+$/;
  if (!b64UrlRe.test(headerB64) || !b64UrlRe.test(payloadB64) || !b64UrlRe.test(sigB64)) {
    throw new OidcVerificationError(
      'MALFORMED_TOKEN',
      'Google ID token contains invalid base64url characters.',
    );
  }

  let header: unknown;
  let payload: unknown;
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    throw new OidcVerificationError('MALFORMED_TOKEN', 'Failed to decode Google ID token JSON.');
  }
  if (
    !header ||
    typeof header !== 'object' ||
    Array.isArray(header) ||
    !payload ||
    typeof payload !== 'object' ||
    Array.isArray(payload)
  ) {
    throw new OidcVerificationError('MALFORMED_TOKEN', 'Invalid Google ID token JSON structure.');
  }

  return {
    header: header as Record<string, unknown>,
    payload: payload as Record<string, unknown>,
    signingInput: Buffer.from(`${headerB64}.${payloadB64}`, 'ascii'),
    signature: Buffer.from(sigB64, 'base64url'),
  };
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

export function matchesExpectedGoogleSub(
  verifiedSub: string,
  linkedGoogleAccountId: string,
): boolean {
  const a = verifiedSub.trim();
  const b = linkedGoogleAccountId.trim();
  if (!a || !b) return false;
  return timingSafeStringEqual(a, b);
}

/**
 * Cryptographically verifies a Google OIDC `id_token` against a provided JWKS keyset
 * and strictly checks `alg`, `kid`, signature, `iss`, `aud`/`azp`, `exp`, `nbf`, `iat`, `nonce`,
 * `sub`, and `email_verified`.
 */
export function verifyGoogleIdTokenWithKeys(
  idToken: string,
  jwks: readonly OidcJwk[],
  options: VerifyGoogleIdTokenOptions,
): VerifiedGoogleIdentity {
  const parsed = parseJwtUnverified(idToken);
  const alg = typeof parsed.header.alg === 'string' ? parsed.header.alg : '';
  if (!ALLOWED_OIDC_ALGS.has(alg)) {
    throw new OidcVerificationError(
      'UNSUPPORTED_ALG',
      `Unsupported Google ID token algorithm: ${alg || '(empty)'}`,
    );
  }
  const kid = typeof parsed.header.kid === 'string' ? parsed.header.kid.trim() : '';
  if (!kid) {
    throw new OidcVerificationError('UNKNOWN_KID', 'Google ID token is missing key id (kid).');
  }

  const candidateKey = jwks.find(
    (k) =>
      k.kid === kid &&
      (!k.use || k.use === 'sig') &&
      (!k.alg || k.alg === alg),
  );
  if (!candidateKey) {
    throw new OidcVerificationError('UNKNOWN_KID', `No matching Google JWKS key found for kid=${kid}`);
  }

  let sigValid = false;
  try {
    if (alg === 'RS256') {
      if (candidateKey.kty !== 'RSA') {
        throw new OidcVerificationError('INVALID_SIGNATURE', 'Key type mismatch for RS256.');
      }
      const keyObj = createPublicKey({ key: candidateKey, format: 'jwk' });
      sigValid = verify('sha256', parsed.signingInput, keyObj, parsed.signature);
    } else if (alg === 'ES256') {
      if (candidateKey.kty !== 'EC' || candidateKey.crv !== 'P-256') {
        throw new OidcVerificationError('INVALID_SIGNATURE', 'Key type mismatch for ES256.');
      }
      if (parsed.signature.length !== 64) {
        sigValid = false;
      } else {
        const keyObj = createPublicKey({ key: candidateKey, format: 'jwk' });
        sigValid = verify(
          'sha256',
          parsed.signingInput,
          { key: keyObj, dsaEncoding: 'ieee-p1363' },
          parsed.signature,
        );
      }
    }
  } catch (err) {
    if (err instanceof OidcVerificationError) throw err;
    sigValid = false;
  }

  if (!sigValid) {
    throw new OidcVerificationError('INVALID_SIGNATURE', 'Google ID token signature verification failed.');
  }

  const p = parsed.payload;
  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  const skew = Math.max(0, Math.min(300, options.clockSkewSec ?? DEFAULT_CLOCK_SKEW_SEC));

  const allowedIssuers =
    options.allowedIssuers !== undefined
      ? options.allowedIssuers instanceof Set
        ? options.allowedIssuers
        : new Set(options.allowedIssuers)
      : resolveGoogleOidcEndpoints().allowedIssuers;

  const iss = typeof p.iss === 'string' ? p.iss : '';
  if (!allowedIssuers.has(iss)) {
    throw new OidcVerificationError('INVALID_ISSUER', `Invalid Google ID token issuer: ${iss}`);
  }

  const expectedAud = options.expectedAudience.trim();
  let audOk = false;
  if (typeof p.aud === 'string') {
    audOk = p.aud === expectedAud;
  } else if (Array.isArray(p.aud)) {
    const azp = typeof p.azp === 'string' ? p.azp : '';
    audOk = p.aud.includes(expectedAud) && azp === expectedAud;
  }
  if (!expectedAud || !audOk) {
    throw new OidcVerificationError('INVALID_AUDIENCE', 'Google ID token audience mismatch.');
  }

  if (typeof p.exp !== 'number' || !Number.isFinite(p.exp)) {
    throw new OidcVerificationError('TOKEN_EXPIRED', 'Google ID token is missing valid exp claim.');
  }
  if (p.exp + skew <= nowSec) {
    throw new OidcVerificationError('TOKEN_EXPIRED', 'Google ID token has expired.');
  }

  if (p.nbf !== undefined) {
    if (typeof p.nbf !== 'number' || !Number.isFinite(p.nbf) || p.nbf - skew > nowSec) {
      throw new OidcVerificationError('TOKEN_NOT_YET_VALID', 'Google ID token is not valid yet.');
    }
  }

  let iat: number | undefined;
  if (p.iat !== undefined) {
    if (typeof p.iat !== 'number' || !Number.isFinite(p.iat) || p.iat - skew > nowSec) {
      throw new OidcVerificationError('TOKEN_NOT_YET_VALID', 'Google ID token iat is in the future.');
    }
    iat = p.iat;
    if (options.maxAgeSec !== undefined && nowSec - p.iat > options.maxAgeSec + skew) {
      throw new OidcVerificationError('TOKEN_TOO_OLD', 'Google ID token is too old.');
    }
  }

  if (options.expectedNonce !== undefined) {
    const tokenNonce = typeof p.nonce === 'string' ? p.nonce : '';
    if (!options.expectedNonce || !tokenNonce || !timingSafeStringEqual(tokenNonce, options.expectedNonce)) {
      throw new OidcVerificationError('NONCE_MISMATCH', 'Google ID token nonce mismatch.');
    }
  }

  const sub = typeof p.sub === 'string' ? p.sub.trim() : '';
  if (!sub) {
    throw new OidcVerificationError('MISSING_SUB', 'Google ID token is missing sub claim.');
  }

  const email = typeof p.email === 'string' ? p.email.trim().toLowerCase() : '';
  const emailVerified = p.email_verified === true;
  const requireVerifiedEmail = options.requireVerifiedEmail ?? true;
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || (requireVerifiedEmail && !emailVerified)) {
    throw new OidcVerificationError(
      'UNVERIFIED_EMAIL',
      'Google ID token does not contain a verified email address.',
    );
  }

  return {
    sub,
    email,
    emailVerified,
    ...(typeof p.name === 'string' ? { name: p.name } : {}),
    ...(typeof p.picture === 'string' ? { picture: p.picture } : {}),
    iss,
    aud: expectedAud,
    exp: p.exp,
    ...(iat !== undefined ? { iat } : {}),
    kid,
  };
}

export type JwksFetcher = (url: string) => Promise<{
  ok: boolean;
  status: number;
  cacheControl?: string | null;
  keys: OidcJwk[];
}>;

function parseMaxAgeMs(cacheControl?: string | null): number {
  if (!cacheControl) return DEFAULT_CACHE_TTL_MS;
  const m = /max-age=(\d+)/i.exec(cacheControl);
  if (!m) return DEFAULT_CACHE_TTL_MS;
  const sec = Number(m[1]);
  if (!Number.isFinite(sec) || sec <= 0) return DEFAULT_CACHE_TTL_MS;
  return Math.max(MIN_CACHE_TTL_MS, Math.min(MAX_CACHE_TTL_MS, sec * 1000));
}

async function defaultJwksFetcher(url: string): Promise<{
  ok: boolean;
  status: number;
  cacheControl?: string | null;
  keys: OidcJwk[];
}> {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) {
    return { ok: false, status: res.status, cacheControl: res.headers.get('cache-control'), keys: [] };
  }
  const body = (await res.json()) as { keys?: OidcJwk[] };
  return {
    ok: true,
    status: res.status,
    cacheControl: res.headers.get('cache-control'),
    keys: Array.isArray(body?.keys) ? body.keys : [],
  };
}

/**
 * In-memory JWKS cache for Google OIDC certificates with key-rotation refresh throttling,
 * concurrent-fetch coalescing, and dynamic `GOOGLE_JWKS_URL` awareness.
 */
export class GoogleJwksCache {
  private cachedKeys: OidcJwk[] = [];
  private cachedUrl = '';
  private expiresAtMs = 0;
  private lastForcedRefreshMs = 0;
  private inFlight: Promise<OidcJwk[]> | null = null;
  private readonly explicitJwksUrl?: string;
  private readonly fetcher: JwksFetcher;

  constructor(options: { jwksUrl?: string; fetcher?: JwksFetcher } = {}) {
    this.explicitJwksUrl = options.jwksUrl;
    this.fetcher = options.fetcher ?? defaultJwksFetcher;
  }

  private resolveTargetUrl(): string {
    return this.explicitJwksUrl ?? resolveGoogleOidcEndpoints().jwksUrl;
  }

  clear(): void {
    this.cachedKeys = [];
    this.cachedUrl = '';
    this.expiresAtMs = 0;
    this.lastForcedRefreshMs = 0;
  }

  async getKeys(forceRefresh = false, nowMs = Date.now()): Promise<OidcJwk[]> {
    const targetUrl = this.resolveTargetUrl();
    if (this.cachedUrl && this.cachedUrl !== targetUrl) {
      // Endpoint changed (e.g. test harness pointed GOOGLE_JWKS_URL at a local mock server)
      this.clear();
    }

    if (!forceRefresh && this.cachedKeys.length > 0 && nowMs < this.expiresAtMs) {
      return this.cachedKeys;
    }
    if (
      forceRefresh &&
      this.cachedKeys.length > 0 &&
      nowMs - this.lastForcedRefreshMs < MIN_FORCED_REFRESH_INTERVAL_MS
    ) {
      return this.cachedKeys;
    }
    if (this.inFlight) return this.inFlight;

    if (forceRefresh) {
      this.lastForcedRefreshMs = nowMs;
    }

    this.inFlight = (async () => {
      let res: Awaited<ReturnType<JwksFetcher>>;
      try {
        res = await this.fetcher(targetUrl);
      } catch {
        if (this.cachedKeys.length > 0 && this.cachedUrl === targetUrl) return this.cachedKeys;
        throw new OidcVerificationError('JWKS_UNAVAILABLE', 'Failed to fetch Google OIDC JWKS.');
      }
      if (!res.ok || res.keys.length === 0) {
        if (this.cachedKeys.length > 0 && this.cachedUrl === targetUrl) return this.cachedKeys;
        throw new OidcVerificationError(
          'JWKS_UNAVAILABLE',
          `Google OIDC JWKS endpoint returned HTTP ${res.status}.`,
        );
      }
      this.cachedKeys = res.keys;
      this.cachedUrl = targetUrl;
      this.expiresAtMs = nowMs + parseMaxAgeMs(res.cacheControl);
      return this.cachedKeys;
    })().finally(() => {
      this.inFlight = null;
    });

    return this.inFlight;
  }

  /**
   * Verifies a Google ID token using cached JWKS, automatically performing one throttled
   * JWKS refresh if the token references a rotated `kid`.
   */
  async verifyIdToken(
    idToken: string,
    options: VerifyGoogleIdTokenOptions,
  ): Promise<VerifiedGoogleIdentity> {
    const nowMs = options.nowSec !== undefined ? options.nowSec * 1000 : Date.now();
    const keys = await this.getKeys(false, nowMs);
    try {
      return verifyGoogleIdTokenWithKeys(idToken, keys, options);
    } catch (err) {
      if (err instanceof OidcVerificationError && err.code === 'UNKNOWN_KID') {
        const refreshed = await this.getKeys(true, nowMs);
        return verifyGoogleIdTokenWithKeys(idToken, refreshed, options);
      }
      throw err;
    }
  }
}
