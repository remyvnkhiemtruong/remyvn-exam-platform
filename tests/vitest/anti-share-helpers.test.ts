import { createHash, createVerify } from 'node:crypto';
import { createConnection, createServer, type AddressInfo, type Server } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  AntiShareOidcMockServer,
  createBarrier,
  verifyRs256JwtWithJwks,
} from '../helpers/anti-share-oidc-mock';
import { AntiShareRedisProxy } from '../helpers/anti-share-redis-proxy';
import {
  applyEnvOverrides,
  assertSafeTestDatabaseUrl,
  defaultAntiShareEnvFlags,
  findSetCookie,
  generateDevicePopKeyPair,
  generateTotpCode,
  parseSetCookieHeaders,
} from '../helpers/anti-share-fixtures';

describe('AntiShareOidcMockServer (real RS256 JWKS + PKCE + deterministic race barrier)', () => {
  const oidc = new AntiShareOidcMockServer({
    expectedClientId: 'unit-client-id',
    expectedClientSecret: 'unit-client-secret',
    defaultUser: {
      sub: 'google-sub-alice',
      email: 'alice@school.edu.vn',
      emailVerified: true,
      name: 'Nguyễn Alice',
    },
  });

  beforeAll(async () => {
    await oidc.start();
  });

  afterEach(() => {
    oidc.reset();
  });

  afterAll(async () => {
    await oidc.close();
  });

  async function runAuthorize(params: Record<string, string>) {
    const qs = new URLSearchParams({
      client_id: 'unit-client-id',
      redirect_uri: 'http://127.0.0.1:4000/api/v1/admin/google/callback',
      response_type: 'code',
      scope: 'openid email profile',
      state: 'state-123',
      ...params,
    });
    const res = await fetch(`${oidc.baseUrl}/authorize?${qs.toString()}`, {
      redirect: 'manual',
    });
    return { res, location: res.headers.get('location') };
  }

  async function exchangeCode(params: Record<string, string>) {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: 'unit-client-id',
      client_secret: 'unit-client-secret',
      redirect_uri: 'http://127.0.0.1:4000/api/v1/admin/google/callback',
      ...params,
    });
    const res = await fetch(`${oidc.baseUrl}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  }

  it('issues real RS256 id_token verifiable via /jwks with PKCE S256, nonce, and /userinfo', async () => {
    const discoveryRes = await fetch(`${oidc.baseUrl}/.well-known/openid-configuration`);
    expect(discoveryRes.status).toBe(200);
    const discovery = (await discoveryRes.json()) as Record<string, unknown>;
    expect(discovery.issuer).toBe(oidc.issuer);
    expect(discovery.jwks_uri).toBe(`${oidc.baseUrl}/jwks`);

    const codeVerifier = 'pkce-verifier-secret-value-0123456789abcdef';
    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
    const nonce = 'nonce-xyz-987';

    const { res, location } = await runAuthorize({
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });
    expect(res.status).toBe(302);
    expect(location).toBeTruthy();

    const redirectUrl = new URL(location!);
    expect(redirectUrl.searchParams.get('state')).toBe('state-123');
    const code = redirectUrl.searchParams.get('code')!;
    expect(code).toMatch(/^mock-code-/);

    const tokenRes = await exchangeCode({ code, code_verifier: codeVerifier });
    expect(tokenRes.status).toBe(200);
    const idToken = tokenRes.json.id_token as string;
    const accessToken = tokenRes.json.access_token as string;
    expect(idToken).toBeTruthy();
    expect(accessToken).toBeTruthy();

    const jwksRes = await fetch(`${oidc.baseUrl}/jwks`);
    const jwks = (await jwksRes.json()) as {
      keys: Array<{ kid?: string; alg?: string; use?: string }>;
    };
    const verified = verifyRs256JwtWithJwks(idToken, jwks, {
      issuer: oidc.issuer,
      audience: 'unit-client-id',
      nonce,
    });
    expect(verified.payload.sub).toBe('google-sub-alice');
    expect(verified.payload.email).toBe('alice@school.edu.vn');
    expect(verified.payload.email_verified).toBe(true);

    // /userinfo returns both OIDC (sub/email_verified) and Google v2 (id/verified_email) fields
    const userinfoRes = await fetch(`${oidc.baseUrl}/userinfo`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    expect(userinfoRes.status).toBe(200);
    const userinfo = (await userinfoRes.json()) as Record<string, unknown>;
    expect(userinfo).toMatchObject({
      sub: 'google-sub-alice',
      id: 'google-sub-alice',
      email: 'alice@school.edu.vn',
      email_verified: true,
      verified_email: true,
    });

    // Replaying the same authorization code must fail with invalid_grant
    const replay = await exchangeCode({ code, code_verifier: codeVerifier });
    expect(replay.status).toBe(400);
    expect(replay.json.error).toBe('invalid_grant');
  });

  it('rejects PKCE mismatch and wrong client_secret', async () => {
    const codeChallenge = createHash('sha256').update('correct-verifier').digest('base64url');
    const { location } = await runAuthorize({
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });
    const code = new URL(location!).searchParams.get('code')!;

    const wrongSecret = await exchangeCode({
      code,
      client_secret: 'bad-secret',
      code_verifier: 'correct-verifier',
    });
    expect(wrongSecret.status).toBe(401);
    expect(wrongSecret.json.error).toBe('invalid_client');

    const wrongVerifier = await exchangeCode({
      code,
      code_verifier: 'wrong-verifier',
    });
    expect(wrongVerifier.status).toBe(400);
    expect(wrongVerifier.json.error).toBe('invalid_grant');
  });

  it('supports cancel redirect (Ca 1), wrong sub, tampered signature, expired exp, and JWKS rotation (Ca 10)', async () => {
    // 1) Cancel redirect
    oidc.enqueueBehavior({ outcome: 'cancel' });
    const cancelled = await runAuthorize({ state: 'state-cancel' });
    expect(cancelled.res.status).toBe(302);
    const cancelUrl = new URL(cancelled.location!);
    expect(cancelUrl.searchParams.get('error')).toBe('access_denied');
    expect(cancelUrl.searchParams.get('state')).toBe('state-cancel');

    // 2) Wrong sub + unverified email
    oidc.enqueueBehavior({
      user: { sub: 'google-sub-intruder', email: 'intruder@evil.test', emailVerified: false },
    });
    const wrongSubAuth = await runAuthorize({ nonce: 'n1' });
    const wrongSubTok = await exchangeCode({
      code: new URL(wrongSubAuth.location!).searchParams.get('code')!,
    });
    const jwks = (await (await fetch(`${oidc.baseUrl}/jwks`)).json()) as {
      keys: Array<{ kid?: string }>;
    };
    const verifiedWrong = verifyRs256JwtWithJwks(wrongSubTok.json.id_token as string, jwks, {
      issuer: oidc.issuer,
      audience: 'unit-client-id',
      nonce: 'n1',
    });
    expect(verifiedWrong.payload.sub).toBe('google-sub-intruder');
    expect(verifiedWrong.payload.email_verified).toBe(false);

    // 3) Tampered signature fails verification
    oidc.enqueueBehavior({ tamperSignature: true });
    const tamperedAuth = await runAuthorize({});
    const tamperedTok = await exchangeCode({
      code: new URL(tamperedAuth.location!).searchParams.get('code')!,
    });
    expect(() => verifyRs256JwtWithJwks(tamperedTok.json.id_token as string, jwks)).toThrow(
      /Invalid RS256 JWT signature/,
    );

    // 4) Rogue unlisted key fails kid lookup
    oidc.enqueueBehavior({ signWithUnknownKey: true });
    const rogueAuth = await runAuthorize({});
    const rogueTok = await exchangeCode({
      code: new URL(rogueAuth.location!).searchParams.get('code')!,
    });
    expect(() => verifyRs256JwtWithJwks(rogueTok.json.id_token as string, jwks)).toThrow(
      /No matching JWK found/,
    );

    // 5) Expired token fails exp check
    oidc.enqueueBehavior({ expiresInSeconds: -120 });
    const expAuth = await runAuthorize({});
    const expTok = await exchangeCode({
      code: new URL(expAuth.location!).searchParams.get('code')!,
    });
    expect(() => verifyRs256JwtWithJwks(expTok.json.id_token as string, jwks)).toThrow(/expired/);

    // 6) JWKS rotation publishes new kid and verifies cleanly
    const rotatedKid = oidc.rotateKey({ retainPrevious: false, kid: 'mock-rsa-rotated-2' });
    expect(oidc.activeKid).toBe(rotatedKid);
    const rotAuth = await runAuthorize({});
    const rotTok = await exchangeCode({
      code: new URL(rotAuth.location!).searchParams.get('code')!,
    });
    const rotatedJwks = (await (await fetch(`${oidc.baseUrl}/jwks`)).json()) as {
      keys: Array<{ kid?: string }>;
    };
    expect(rotatedJwks.keys).toHaveLength(1);
    expect(rotatedJwks.keys[0]?.kid).toBe('mock-rsa-rotated-2');
    const verifiedRot = verifyRs256JwtWithJwks(rotTok.json.id_token as string, rotatedJwks);
    expect(verifiedRot.header.kid).toBe('mock-rsa-rotated-2');
  });

  it('deterministically pauses POST /token via barrier for Ca 3 interleaving', async () => {
    const barrier = createBarrier();
    oidc.enqueueBehavior({ tokenExchangeBarrier: barrier });

    const { location } = await runAuthorize({});
    const code = new URL(location!).searchParams.get('code')!;

    const timeline: string[] = [];
    const tokenPromise = exchangeCode({ code }).then((result) => {
      timeline.push('B:token-completed');
      return result;
    });

    await barrier.arrived;
    expect(barrier.isArrived()).toBe(true);
    timeline.push('A:started-exam-while-B-mid-verification');
    barrier.release();

    const result = await tokenPromise;
    expect(result.status).toBe(200);
    expect(timeline).toEqual(['A:started-exam-while-B-mid-verification', 'B:token-completed']);
  });

  it('produces complete Google OIDC env overrides pointing to 127.0.0.1', () => {
    const env = oidc.getEnvOverrides();
    expect(env.GOOGLE_AUTH_URL).toBe(`${oidc.baseUrl}/authorize`);
    expect(env.GOOGLE_TOKEN_URL).toBe(`${oidc.baseUrl}/token`);
    expect(env.GOOGLE_JWKS_URL).toBe(`${oidc.baseUrl}/jwks`);
    expect(env.GOOGLE_USERINFO_URL).toBe(`${oidc.baseUrl}/userinfo`);
    expect(env.GOOGLE_ISSUER).toBe(oidc.issuer);
  });
});

describe('AntiShareRedisProxy (deterministic outage & recovery simulation for Ca 10)', () => {
  let upstream: Server;
  let upstreamPort: number;
  let proxy: AntiShareRedisProxy;

  beforeAll(async () => {
    // Minimal RESP-style PING -> +PONG TCP responder
    upstream = createServer((socket) => {
      socket.on('data', (chunk) => {
        if (chunk.toString('utf8').includes('PING')) {
          socket.write('+PONG\r\n');
        }
      });
    });
    await new Promise<void>((resolve) => {
      upstream.listen(0, '127.0.0.1', () => {
        upstreamPort = (upstream.address() as AddressInfo).port;
        resolve();
      });
    });

    proxy = new AntiShareRedisProxy({
      targetHost: '127.0.0.1',
      targetPort: upstreamPort,
    });
    await proxy.start();
  });

  afterAll(async () => {
    await proxy.close();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  });

  async function sendPing(port: number, timeoutMs = 400): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const sock = createConnection({ host: '127.0.0.1', port });
      const timer = setTimeout(() => {
        sock.destroy();
        reject(new Error('TIMEOUT'));
      }, timeoutMs);
      sock.once('connect', () => {
        sock.write('*1\r\n$4\r\nPING\r\n');
      });
      sock.once('data', (chunk) => {
        clearTimeout(timer);
        sock.end();
        resolve(chunk.toString('utf8'));
      });
      sock.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      sock.once('close', () => {
        clearTimeout(timer);
        reject(new Error('CLOSED'));
      });
    });
  }

  it('forwards traffic in PASS_THROUGH, drops in REFUSE/RESET_ON_DATA, stalls in BLACKHOLE, and recovers', async () => {
    expect(proxy.url).toBe(`redis://127.0.0.1:${proxy.listenPort}`);

    // PASS_THROUGH works
    await expect(sendPing(proxy.listenPort)).resolves.toBe('+PONG\r\n');
    expect(proxy.getStats().bytesToUpstream).toBeGreaterThan(0);

    // REFUSE immediately drops connection
    proxy.setMode('REFUSE');
    await expect(sendPing(proxy.listenPort)).rejects.toThrow();

    // BLACKHOLE causes timeout
    proxy.setMode('BLACKHOLE');
    await expect(sendPing(proxy.listenPort, 150)).rejects.toThrow('TIMEOUT');

    // RESET_ON_DATA aborts when command arrives
    proxy.setMode('RESET_ON_DATA');
    await expect(sendPing(proxy.listenPort, 300)).rejects.toThrow();

    // Recovery back to PASS_THROUGH works cleanly
    proxy.setMode('PASS_THROUGH');
    await expect(sendPing(proxy.listenPort)).resolves.toBe('+PONG\r\n');
  });
});

describe('Anti-share test fixtures & crypto helpers', () => {
  it('enforces strict _test + loopback + non-production database safety guard', () => {
    expect(() =>
      assertSafeTestDatabaseUrl('postgresql://exam:pw@127.0.0.1:55432/exam_test', 'test'),
    ).not.toThrow();
    expect(() =>
      assertSafeTestDatabaseUrl('postgresql://exam:pw@localhost:55432/exam_test', 'development'),
    ).not.toThrow();

    expect(() =>
      assertSafeTestDatabaseUrl('postgresql://exam:pw@127.0.0.1:55432/exam_test', 'production'),
    ).toThrow(/NODE_ENV=production/);
    expect(() =>
      assertSafeTestDatabaseUrl('postgresql://exam:pw@127.0.0.1:55432/exam', 'test'),
    ).toThrow(/_test/);
    expect(() =>
      assertSafeTestDatabaseUrl('postgresql://exam:pw@prod-db.internal:5432/exam_test', 'test'),
    ).toThrow(/loopback/);
    expect(() => assertSafeTestDatabaseUrl('', 'test')).toThrow(/DATABASE_URL/);
  });

  it('generates verifiable ECDSA P-256 device PoP keypairs', () => {
    const pop = generateDevicePopKeyPair();
    expect(pop.publicKeyJwk.kty).toBe('EC');
    expect(pop.publicKeyJwk.crv).toBe('P-256');
    const challenge = 'pop-challenge-token-123';
    const sigRaw = pop.signChallengeBase64Url(challenge);
    const verifier = createVerify('SHA256');
    verifier.update(challenge);
    verifier.end();
    expect(
      verifier.verify(
        { key: pop.publicKey, dsaEncoding: 'ieee-p1363' },
        Buffer.from(sigRaw, 'base64url'),
      ),
    ).toBe(true);
  });

  it('computes RFC 6238 compliant TOTP codes', () => {
    // Official RFC 6238 SHA-1 test seed "12345678901234567890" -> Base32 GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ
    // At T = 59s, 8-digit OTP is 94287082 -> 6-digit OTP is 287082
    expect(generateTotpCode('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 59_000, 6, 30)).toBe('287082');
  });

  it('parses Set-Cookie headers accurately and restores env snapshots cleanly', () => {
    const headers = [
      'exam_session=tok-abc; Max-Age=43200; Path=/; HttpOnly; SameSite=Lax',
      'exam_device=dev-xyz; Max-Age=7776000; Path=/; HttpOnly; SameSite=Lax',
    ];
    expect(parseSetCookieHeaders(headers)).toHaveLength(2);
    const deviceCookie = findSetCookie(headers, 'exam_device');
    expect(deviceCookie).toMatchObject({
      name: 'exam_device',
      value: 'dev-xyz',
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
      maxAge: 7776000,
    });

    const snap = applyEnvOverrides(
      defaultAntiShareEnvFlags({ ANTI_SHARE_MAX_TRUSTED_DEVICES: '2' }),
    );
    expect(process.env.ANTI_SHARE_DEVICE_POLICY_ENABLED).toBe('true');
    expect(process.env.ANTI_SHARE_MAX_TRUSTED_DEVICES).toBe('2');
    snap.restore();
    expect(process.env.ANTI_SHARE_DEVICE_POLICY_ENABLED).toBeUndefined();
  });
});
