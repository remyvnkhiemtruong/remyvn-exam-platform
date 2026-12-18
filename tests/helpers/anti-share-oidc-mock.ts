import {
  createHash,
  createPublicKey,
  createSign,
  createVerify,
  generateKeyPairSync,
  randomBytes,
  type JsonWebKey,
  type KeyObject,
} from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface DeferredBarrier {
  /** Resolves once the target hook has arrived at the barrier. */
  readonly arrived: Promise<void>;
  /** Call to allow the paused hook to continue. */
  release: () => void;
  /** Internal hook called by the server when execution hits the barrier. */
  wait: () => Promise<void>;
  /** True once the hook has reached the barrier. */
  isArrived: () => boolean;
}

export function createBarrier(): DeferredBarrier {
  let arrivedState = false;
  let resolveArrived!: () => void;
  let resolveRelease!: () => void;

  const arrived = new Promise<void>((resolve) => {
    resolveArrived = resolve;
  });
  const released = new Promise<void>((resolve) => {
    resolveRelease = resolve;
  });

  return {
    arrived,
    release: () => {
      resolveRelease();
    },
    wait: async () => {
      arrivedState = true;
      resolveArrived();
      await released;
    },
    isArrived: () => arrivedState,
  };
}

export interface OidcMockUserProfile {
  sub: string;
  email: string;
  emailVerified?: boolean;
  name?: string;
}

export interface OidcMockBehavior {
  /** Authorization decision: approve (default), cancel (access_denied), or custom OAuth error. */
  outcome?: 'approve' | 'cancel' | 'error';
  /** OAuth error string when outcome === 'error' (defaults to 'access_denied'). */
  oauthError?: string;
  /** If true, /authorize renders an interactive HTML page for Playwright instead of immediate 302. */
  interactive?: boolean;
  /** User claims returned in id_token and /userinfo. */
  user?: OidcMockUserProfile;
  /** Override id_token `iss` claim (for negative tests). */
  issuerOverride?: string;
  /** Override id_token `aud` claim (for negative tests). */
  audienceOverride?: string;
  /** Override id_token `nonce` claim (for negative tests). */
  nonceOverride?: string;
  /** Offset in seconds for `exp` relative to now (default +3600; negative for expired token). */
  expiresInSeconds?: number;
  /** Sign id_token with a rogue RSA key not published in /jwks. */
  signWithUnknownKey?: boolean;
  /** Corrupt signature bytes of the id_token after signing. */
  tamperSignature?: boolean;
  /** Force /token to fail with HTTP status (e.g., 400 or 500). */
  tokenHttpStatus?: number;
  /** Force /token error code when tokenHttpStatus >= 400. */
  tokenError?: string;
  /** Force /userinfo to fail with HTTP status (e.g., 401 or 500). */
  userinfoHttpStatus?: number;
  /** Optional barrier paused during GET /authorize before redirecting. */
  authorizeBarrier?: DeferredBarrier;
  /** Optional barrier paused during POST /token before returning id_token (ideal for Ca 3 race). */
  tokenExchangeBarrier?: DeferredBarrier;
  /** Optional artificial delay (ms) on /token. */
  tokenDelayMs?: number;
}

export interface RecordedAuthorizeRequest {
  clientId: string;
  redirectUri: string;
  responseType: string;
  scope: string;
  state: string;
  nonce: string | null;
  codeChallenge: string | null;
  codeChallengeMethod: string | null;
  loginHint: string | null;
  prompt: string | null;
  receivedAt: string;
}

export interface RecordedTokenRequest {
  grantType: string;
  code: string;
  clientId: string;
  redirectUri: string;
  codeVerifier: string | null;
  succeeded: boolean;
  receivedAt: string;
}

interface SigningKeyEntry {
  kid: string;
  privateKey: KeyObject;
  publicKey: KeyObject;
  jwk: JsonWebKey & { kid: string; alg: 'RS256'; use: 'sig' };
}

interface IssuedAuthCode {
  code: string;
  clientId: string;
  redirectUri: string;
  nonce: string | null;
  codeChallenge: string | null;
  codeChallengeMethod: string | null;
  behavior: OidcMockBehavior;
  used: boolean;
  createdAt: number;
}

interface IssuedAccessToken {
  user: Required<OidcMockUserProfile>;
  userinfoHttpStatus?: number;
  createdAt: number;
}

export interface OidcMockServerOptions {
  expectedClientId?: string;
  expectedClientSecret?: string;
  defaultUser?: OidcMockUserProfile;
  /** Optional custom issuer; defaults to http://127.0.0.1:<port> */
  issuer?: string;
  /** Optional fixed port; defaults to 0 (ephemeral) */
  port?: number;
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function base64UrlDecode(input: string): Buffer {
  return Buffer.from(input, 'base64url');
}

function generateRsaSigningKey(kid?: string): SigningKeyEntry {
  const keyId = kid ?? `mock-rsa-${randomBytes(6).toString('hex')}`;
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const exported = publicKey.export({ format: 'jwk' }) as JsonWebKey;
  return {
    kid: keyId,
    privateKey,
    publicKey,
    jwk: {
      ...exported,
      kid: keyId,
      alg: 'RS256',
      use: 'sig',
    },
  };
}

function signRs256Jwt(
  payload: Record<string, unknown>,
  key: SigningKeyEntry,
  tamperSignature = false,
): string {
  const header = { alg: 'RS256', typ: 'JWT', kid: key.kid };
  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;

  const signer = createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signatureBuf = signer.sign(key.privateKey);
  if (tamperSignature && signatureBuf.length > 0) {
    signatureBuf[0] = signatureBuf[0]! ^ 0xff;
  }
  return `${signingInput}.${signatureBuf.toString('base64url')}`;
}

export interface VerifiedJwtResult {
  header: { alg: string; typ?: string; kid?: string };
  payload: Record<string, unknown>;
}

/**
 * Pure Node crypto RS256 + JWKS verifier used by unit tests to confirm the mock OIDC server
 * emits real standards-compliant signatures and claims.
 */
export function verifyRs256JwtWithJwks(
  jwt: string,
  jwks: { keys: Array<JsonWebKey & { kid?: string; alg?: string; use?: string }> },
  expected: {
    issuer?: string;
    audience?: string;
    nonce?: string;
    nowSeconds?: number;
  } = {},
): VerifiedJwtResult {
  const parts = jwt.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed JWT: expected 3 segments');
  }
  const [encodedHeader, encodedPayload, encodedSig] = parts as [string, string, string];
  const header = JSON.parse(base64UrlDecode(encodedHeader).toString('utf8')) as {
    alg: string;
    typ?: string;
    kid?: string;
  };
  const payload = JSON.parse(base64UrlDecode(encodedPayload).toString('utf8')) as Record<
    string,
    unknown
  >;

  if (header.alg !== 'RS256') {
    throw new Error(`Unsupported JWT alg: ${header.alg}`);
  }
  const jwk = jwks.keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    throw new Error(`No matching JWK found for kid=${header.kid ?? 'undefined'}`);
  }

  const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
  const verifier = createVerify('RSA-SHA256');
  verifier.update(`${encodedHeader}.${encodedPayload}`);
  verifier.end();
  const validSig = verifier.verify(publicKey, base64UrlDecode(encodedSig));
  if (!validSig) {
    throw new Error('Invalid RS256 JWT signature');
  }

  const now = expected.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= now) {
    throw new Error('JWT is expired');
  }
  if (expected.issuer !== undefined && payload.iss !== expected.issuer) {
    throw new Error(`Issuer mismatch: expected ${expected.issuer}, got ${String(payload.iss)}`);
  }
  if (expected.audience !== undefined && payload.aud !== expected.audience) {
    throw new Error(`Audience mismatch: expected ${expected.audience}, got ${String(payload.aud)}`);
  }
  if (expected.nonce !== undefined && payload.nonce !== expected.nonce) {
    throw new Error(`Nonce mismatch: expected ${expected.nonce}, got ${String(payload.nonce)}`);
  }

  return { header, payload };
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(text),
  });
  res.end(text);
}

function sendHtml(res: ServerResponse, status: number, html: string) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(html),
  });
  res.end(html);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function computePkceS256(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

export class AntiShareOidcMockServer {
  private server: Server | null = null;
  private port = 0;
  private customIssuer?: string;
  private expectedClientId: string;
  private expectedClientSecret: string;
  private defaultUser: Required<OidcMockUserProfile>;
  private activeKey: SigningKeyEntry;
  private publishedKeys: SigningKeyEntry[];
  private rogueKey: SigningKeyEntry;
  private behaviorQueue: OidcMockBehavior[] = [];
  private persistentBehavior: OidcMockBehavior | null = null;
  private authCodes = new Map<string, IssuedAuthCode>();
  private accessTokens = new Map<string, IssuedAccessToken>();

  public readonly authorizeRequests: RecordedAuthorizeRequest[] = [];
  public readonly tokenRequests: RecordedTokenRequest[] = [];
  public jwksFetchCount = 0;
  public userinfoFetchCount = 0;

  constructor(options: OidcMockServerOptions = {}) {
    this.expectedClientId = options.expectedClientId ?? 'test-google-client-id';
    this.expectedClientSecret = options.expectedClientSecret ?? 'test-google-client-secret';
    this.customIssuer = options.issuer;
    this.defaultUser = {
      sub: options.defaultUser?.sub ?? 'google-sub-student-a',
      email: options.defaultUser?.email ?? 'student.a@local.test',
      emailVerified: options.defaultUser?.emailVerified ?? true,
      name: options.defaultUser?.name ?? 'Học sinh A',
    };
    this.activeKey = generateRsaSigningKey('mock-rsa-initial');
    this.publishedKeys = [this.activeKey];
    this.rogueKey = generateRsaSigningKey('mock-rsa-rogue-unlisted');
    if (options.port !== undefined) {
      this.port = options.port;
    }
  }

  get baseUrl(): string {
    if (!this.server) throw new Error('OIDC mock server has not been started.');
    return `http://127.0.0.1:${this.port}`;
  }

  get issuer(): string {
    return this.customIssuer ?? this.baseUrl;
  }

  get activeKid(): string {
    return this.activeKey.kid;
  }

  async start(): Promise<void> {
    if (this.server) return;
    const srv = createServer((req, res) => {
      void this.handleRequest(req, res).catch((err) => {
        if (!res.headersSent) {
          sendJson(res, 500, {
            error: 'server_error',
            error_description: err instanceof Error ? err.message : String(err),
          });
        }
      });
    });

    await new Promise<void>((resolve, reject) => {
      srv.once('error', reject);
      srv.listen(this.port, '127.0.0.1', () => {
        srv.off('error', reject);
        const addr = srv.address() as AddressInfo;
        this.port = addr.port;
        this.server = srv;
        resolve();
      });
    });
  }

  async close(): Promise<void> {
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
      srv.closeAllConnections?.();
    });
  }

  setDefaultUser(user: OidcMockUserProfile): void {
    this.defaultUser = {
      sub: user.sub,
      email: user.email,
      emailVerified: user.emailVerified ?? true,
      name: user.name ?? this.defaultUser.name,
    };
  }

  /** Sets a persistent behavior for subsequent requests until cleared or overridden by queue. */
  setBehavior(behavior: OidcMockBehavior | null): void {
    this.persistentBehavior = behavior;
  }

  /** Enqueues one-shot behaviors consumed in FIFO order on each /authorize call. */
  enqueueBehavior(...behaviors: OidcMockBehavior[]): void {
    this.behaviorQueue.push(...behaviors);
  }

  /** Rotates active RS256 signing key and updates /jwks. */
  rotateKey(options: { retainPrevious?: boolean; kid?: string } = {}): string {
    const nextKey = generateRsaSigningKey(options.kid);
    this.activeKey = nextKey;
    if (options.retainPrevious ?? true) {
      this.publishedKeys = [nextKey, ...this.publishedKeys];
    } else {
      this.publishedKeys = [nextKey];
    }
    return nextKey.kid;
  }

  /** Clears queues, recorded requests, and issued codes/tokens between tests. */
  reset(): void {
    this.behaviorQueue = [];
    this.persistentBehavior = null;
    this.authCodes.clear();
    this.accessTokens.clear();
    this.authorizeRequests.length = 0;
    this.tokenRequests.length = 0;
    this.jwksFetchCount = 0;
    this.userinfoFetchCount = 0;
  }

  /**
   * Returns exact environment variables needed to point the API's standard Google OIDC
   * client to this local RS256 mock server (zero app-code bypasses).
   */
  getEnvOverrides(
    overrides: {
      clientId?: string;
      clientSecret?: string;
      redirectUri?: string;
      stateSecret?: string;
      tokenEncryptionKey?: string;
    } = {},
  ): Record<string, string> {
    const base = this.baseUrl;
    return {
      GOOGLE_CLIENT_ID: overrides.clientId ?? this.expectedClientId,
      GOOGLE_CLIENT_SECRET: overrides.clientSecret ?? this.expectedClientSecret,
      GOOGLE_REDIRECT_URI:
        overrides.redirectUri ?? 'http://127.0.0.1:4000/api/v1/admin/google/callback',
      GOOGLE_STATE_SECRET: overrides.stateSecret ?? 'test-google-state-secret-32-chars-min',
      GOOGLE_TOKEN_ENCRYPTION_KEY:
        overrides.tokenEncryptionKey ??
        '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      GOOGLE_AUTH_URL: `${base}/authorize`,
      GOOGLE_TOKEN_URL: `${base}/token`,
      GOOGLE_JWKS_URL: `${base}/jwks`,
      GOOGLE_USERINFO_URL: `${base}/userinfo`,
      GOOGLE_ISSUER: this.issuer,
    };
  }

  private resolveNextBehavior(): OidcMockBehavior {
    if (this.behaviorQueue.length > 0) {
      return this.behaviorQueue.shift()!;
    }
    if (this.persistentBehavior) {
      return this.persistentBehavior;
    }
    return { outcome: 'approve' };
  }

  private resolveUser(behavior: OidcMockBehavior): Required<OidcMockUserProfile> {
    const u = behavior.user;
    return {
      sub: u?.sub ?? this.defaultUser.sub,
      email: u?.email ?? this.defaultUser.email,
      emailVerified: u?.emailVerified ?? this.defaultUser.emailVerified,
      name: u?.name ?? this.defaultUser.name,
    };
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', this.baseUrl);
    const pathname = url.pathname;

    if (method === 'GET' && pathname === '/.well-known/openid-configuration') {
      sendJson(res, 200, {
        issuer: this.issuer,
        authorization_endpoint: `${this.baseUrl}/authorize`,
        token_endpoint: `${this.baseUrl}/token`,
        userinfo_endpoint: `${this.baseUrl}/userinfo`,
        jwks_uri: `${this.baseUrl}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        scopes_supported: ['openid', 'email', 'profile'],
        code_challenge_methods_supported: ['S256'],
      });
      return;
    }

    if (method === 'GET' && (pathname === '/jwks' || pathname === '/oauth2/v3/certs')) {
      this.jwksFetchCount += 1;
      sendJson(res, 200, {
        keys: this.publishedKeys.map((k) => k.jwk),
      });
      return;
    }

    if (method === 'GET' && (pathname === '/authorize' || pathname === '/o/oauth2/v2/auth')) {
      await this.handleAuthorize(url, res);
      return;
    }

    if (method === 'POST' && pathname === '/token') {
      await this.handleToken(req, res);
      return;
    }

    if (
      method === 'GET' &&
      (pathname === '/userinfo' ||
        pathname === '/oauth2/v2/userinfo' ||
        pathname === '/oauth2/v3/userinfo')
    ) {
      this.handleUserInfo(req, res);
      return;
    }

    sendJson(res, 404, { error: 'not_found', path: pathname });
  }

  private async handleAuthorize(url: URL, res: ServerResponse): Promise<void> {
    const clientId = url.searchParams.get('client_id') ?? '';
    const redirectUri = url.searchParams.get('redirect_uri') ?? '';
    const responseType = url.searchParams.get('response_type') ?? '';
    const scope = url.searchParams.get('scope') ?? '';
    const state = url.searchParams.get('state') ?? '';
    const nonce = url.searchParams.get('nonce');
    const codeChallenge = url.searchParams.get('code_challenge');
    const codeChallengeMethod = url.searchParams.get('code_challenge_method');
    const loginHint = url.searchParams.get('login_hint');
    const prompt = url.searchParams.get('prompt');

    this.authorizeRequests.push({
      clientId,
      redirectUri,
      responseType,
      scope,
      state,
      nonce,
      codeChallenge,
      codeChallengeMethod,
      loginHint,
      prompt,
      receivedAt: new Date().toISOString(),
    });

    if (!redirectUri) {
      sendJson(res, 400, { error: 'invalid_request', error_description: 'Missing redirect_uri' });
      return;
    }

    // Interactive follow-up action from Playwright button click
    const mockAction = url.searchParams.get('mock_action');
    if (mockAction === 'cancel') {
      const target = new URL(redirectUri);
      target.searchParams.set('error', 'access_denied');
      if (state) target.searchParams.set('state', state);
      res.writeHead(302, { Location: target.toString() });
      res.end();
      return;
    }

    const behavior = this.resolveNextBehavior();
    if (behavior.authorizeBarrier) {
      await behavior.authorizeBarrier.wait();
    }

    if (behavior.interactive && !mockAction) {
      const approveUrl = new URL(url.toString());
      approveUrl.searchParams.set('mock_action', 'approve');
      const cancelUrl = new URL(url.toString());
      cancelUrl.searchParams.set('mock_action', 'cancel');
      const wrongSubUrl = new URL(url.toString());
      wrongSubUrl.searchParams.set('mock_action', 'wrong_sub');
      const user = this.resolveUser(behavior);
      sendHtml(
        res,
        200,
        `<!doctype html>
<html lang="vi">
<head><meta charset="utf-8"><title>Mock Google OIDC</title></head>
<body>
  <h1>Mock Google Account Verification</h1>
  <p data-testid="mock-oidc-email">${escapeHtml(user.email)}</p>
  <a data-testid="mock-oidc-approve" href="${escapeHtml(approveUrl.toString())}">Xác minh bằng ${escapeHtml(user.email)}</a>
  <a data-testid="mock-oidc-wrong-sub" href="${escapeHtml(wrongSubUrl.toString())}">Chọn tài khoản Google khác</a>
  <a data-testid="mock-oidc-cancel" href="${escapeHtml(cancelUrl.toString())}">Hủy xác minh</a>
</body>
</html>`,
      );
      return;
    }

    const effectiveBehavior: OidcMockBehavior =
      mockAction === 'wrong_sub'
        ? {
            ...behavior,
            outcome: 'approve',
            user: {
              sub: 'google-sub-wrong-person',
              email: 'wrong.person@local.test',
              emailVerified: true,
              name: 'Wrong Account',
            },
          }
        : behavior;

    const outcome = effectiveBehavior.outcome ?? 'approve';
    const target = new URL(redirectUri);

    if (outcome === 'cancel' || outcome === 'error') {
      target.searchParams.set(
        'error',
        outcome === 'cancel' ? 'access_denied' : (effectiveBehavior.oauthError ?? 'access_denied'),
      );
      if (state) target.searchParams.set('state', state);
      res.writeHead(302, { Location: target.toString() });
      res.end();
      return;
    }

    const code = `mock-code-${randomBytes(16).toString('base64url')}`;
    this.authCodes.set(code, {
      code,
      clientId,
      redirectUri,
      nonce,
      codeChallenge,
      codeChallengeMethod,
      behavior: effectiveBehavior,
      used: false,
      createdAt: Date.now(),
    });

    target.searchParams.set('code', code);
    if (state) target.searchParams.set('state', state);
    res.writeHead(302, { Location: target.toString() });
    res.end();
  }

  private async handleToken(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const rawBody = await readBody(req);
    const contentType = (req.headers['content-type'] ?? '').toLowerCase();
    let params: URLSearchParams;
    if (contentType.includes('application/json')) {
      const parsed = JSON.parse(rawBody || '{}') as Record<string, string>;
      params = new URLSearchParams(parsed);
    } else {
      params = new URLSearchParams(rawBody);
    }

    const grantType = params.get('grant_type') ?? '';
    const code = params.get('code') ?? '';
    const clientId = params.get('client_id') ?? '';
    const clientSecret = params.get('client_secret') ?? '';
    const redirectUri = params.get('redirect_uri') ?? '';
    const codeVerifier = params.get('code_verifier');

    const record: RecordedTokenRequest = {
      grantType,
      code,
      clientId,
      redirectUri,
      codeVerifier,
      succeeded: false,
      receivedAt: new Date().toISOString(),
    };
    this.tokenRequests.push(record);

    if (grantType !== 'authorization_code') {
      sendJson(res, 400, { error: 'unsupported_grant_type' });
      return;
    }
    if (
      (this.expectedClientId && clientId !== this.expectedClientId) ||
      (this.expectedClientSecret && clientSecret !== this.expectedClientSecret)
    ) {
      sendJson(res, 401, { error: 'invalid_client' });
      return;
    }

    const entry = this.authCodes.get(code);
    if (!entry || entry.used) {
      sendJson(res, 400, {
        error: 'invalid_grant',
        error_description: 'Authorization code is invalid or already consumed',
      });
      return;
    }

    // Consume single-use code atomically BEFORE awaiting any barrier
    entry.used = true;

    if (entry.redirectUri !== redirectUri || entry.clientId !== clientId) {
      sendJson(res, 400, {
        error: 'invalid_grant',
        error_description: 'redirect_uri or client_id mismatch',
      });
      return;
    }

    if (entry.codeChallenge) {
      if (!codeVerifier) {
        sendJson(res, 400, {
          error: 'invalid_grant',
          error_description: 'Missing PKCE code_verifier',
        });
        return;
      }
      const method = (entry.codeChallengeMethod ?? 'plain').toUpperCase();
      const computed = method === 'S256' ? computePkceS256(codeVerifier) : codeVerifier;
      if (computed !== entry.codeChallenge) {
        sendJson(res, 400, {
          error: 'invalid_grant',
          error_description: 'PKCE code_verifier mismatch',
        });
        return;
      }
    }

    const { behavior } = entry;
    if (behavior.tokenExchangeBarrier) {
      await behavior.tokenExchangeBarrier.wait();
    }
    if (behavior.tokenDelayMs && behavior.tokenDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, behavior.tokenDelayMs));
    }
    if (behavior.tokenHttpStatus && behavior.tokenHttpStatus >= 400) {
      sendJson(res, behavior.tokenHttpStatus, {
        error: behavior.tokenError ?? 'invalid_grant',
      });
      return;
    }

    const user = this.resolveUser(behavior);
    const nowSec = Math.floor(Date.now() / 1000);
    const expSec = nowSec + (behavior.expiresInSeconds ?? 3600);
    const nonce = behavior.nonceOverride !== undefined ? behavior.nonceOverride : entry.nonce;

    const idTokenPayload: Record<string, unknown> = {
      iss: behavior.issuerOverride ?? this.issuer,
      aud: behavior.audienceOverride ?? clientId,
      azp: clientId,
      sub: user.sub,
      email: user.email,
      email_verified: user.emailVerified,
      name: user.name,
      iat: nowSec,
      exp: expSec,
      ...(nonce ? { nonce } : {}),
    };

    const signingKey = behavior.signWithUnknownKey ? this.rogueKey : this.activeKey;
    const idToken = signRs256Jwt(idTokenPayload, signingKey, Boolean(behavior.tamperSignature));
    const accessToken = `mock-at-${randomBytes(18).toString('base64url')}`;

    this.accessTokens.set(accessToken, {
      user,
      userinfoHttpStatus: behavior.userinfoHttpStatus,
      createdAt: Date.now(),
    });

    record.succeeded = true;
    sendJson(res, 200, {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: Math.max(0, behavior.expiresInSeconds ?? 3600),
      scope: 'openid email profile',
      id_token: idToken,
    });
  }

  private handleUserInfo(req: IncomingMessage, res: ServerResponse): void {
    this.userinfoFetchCount += 1;
    const authHeader = req.headers.authorization ?? '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : '';
    const record = token ? this.accessTokens.get(token) : undefined;
    if (!record) {
      sendJson(res, 401, { error: 'invalid_token' });
      return;
    }
    if (record.userinfoHttpStatus && record.userinfoHttpStatus >= 400) {
      sendJson(res, record.userinfoHttpStatus, { error: 'userinfo_error' });
      return;
    }
    sendJson(res, 200, {
      sub: record.user.sub,
      id: record.user.sub,
      email: record.user.email,
      email_verified: record.user.emailVerified,
      verified_email: record.user.emailVerified,
      name: record.user.name,
    });
  }
}
