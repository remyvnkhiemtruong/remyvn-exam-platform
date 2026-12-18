import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import type {
  AuthAuthenticatedResponse,
  AuthChallengeResponse,
  AuthLoginResponse,
} from '../../packages/types/src/index';
import type { AntiShareOidcMockServer, OidcMockBehavior } from './anti-share-oidc-mock';
import type { CreatedFixtureUser } from './anti-share-fixtures';

let ipCounter = 1;
const runIpOctet2 = 18 + (randomBytes(1)[0]! % 2); // 198.18.0.0/15 (RFC 2544 benchmark range, non-private for Express trust proxy)

/** Generates a unique RFC 2544 /24 client IP per simulated test device so independent tests do not collide on a single /24 Redis rate-limit bucket across back-to-back runs. */
export function nextTestDeviceIp(): string {
  const idx = ipCounter++;
  const octet3 = idx % 250;
  const octet4 = (Math.floor(idx / 250) % 250) + 1;
  return `198.${runIpOctet2}.${octet3}.${octet4}`;
}

export type SupertestAgent = ReturnType<typeof request.agent>;

export function isChallengeResponse(res: AuthLoginResponse): res is AuthChallengeResponse {
  return 'status' in res && res.status === 'CHALLENGE_REQUIRED';
}

export function isAuthenticatedResponse(res: AuthLoginResponse): res is AuthAuthenticatedResponse {
  return !isChallengeResponse(res) && 'csrfToken' in res && typeof res.csrfToken === 'string';
}

export interface GoogleVerifyRoundTripResult {
  verifyUrlStatus: number;
  authorizeUrl: string;
  authorizeStatus: number;
  authorizeLocation: string;
  callbackStatus: number;
  callbackLocation: string;
  googleVerifyParam: string | null;
  challengeParam: string | null;
}

/**
 * Executes the real 3-hop Google OIDC re-verification round-trip for a login AuthChallenge:
 *   1. POST /api/v1/auth/google/verify-url (sets google_oauth_nonce cookie)
 *   2. GET <mock-oidc>/authorize (returns 302 redirect to /api/v1/admin/google/callback)
 *   3. GET /api/v1/admin/google/callback?... via Supertest agent (exchanges code -> RS256 JWKS verify)
 */
export async function performGoogleChallengeVerify(
  agent: SupertestAgent,
  oidc: AntiShareOidcMockServer,
  challengeId: string,
  origin: string,
  options: {
    behavior?: OidcMockBehavior;
    userAgent?: string;
    ip?: string;
  } = {},
): Promise<GoogleVerifyRoundTripResult> {
  if (options.behavior) {
    oidc.enqueueBehavior(options.behavior);
  }

  const effectiveIp = options.ip ?? nextTestDeviceIp();
  let verifyReq = agent
    .post('/api/v1/auth/google/verify-url')
    .set('Origin', origin)
    .set('X-Forwarded-For', effectiveIp)
    .send({ challengeId });
  if (options.userAgent) verifyReq = verifyReq.set('User-Agent', options.userAgent);
  const verifyRes = await verifyReq;

  if (verifyRes.status !== 201 && verifyRes.status !== 200) {
    throw new Error(
      `POST /api/v1/auth/google/verify-url failed with ${verifyRes.status}: ${JSON.stringify(verifyRes.body)}`,
    );
  }

  const authorizeUrl = verifyRes.body.url as string;
  const authRes = await fetch(authorizeUrl, { redirect: 'manual' });
  const authorizeLocation = authRes.headers.get('location') ?? '';
  if (!authorizeLocation) {
    throw new Error(`Mock OIDC /authorize did not redirect (status ${authRes.status})`);
  }

  const parsedCb = new URL(authorizeLocation);
  const callbackPath = `${parsedCb.pathname}${parsedCb.search}`;
  let cbReq = agent.get(callbackPath).set('X-Forwarded-For', effectiveIp);
  if (options.userAgent) cbReq = cbReq.set('User-Agent', options.userAgent);
  const cbRes = await cbReq;

  const callbackLocation = (cbRes.headers.location as string | undefined) ?? '';
  let googleVerifyParam: string | null = null;
  let challengeParam: string | null = null;
  if (callbackLocation) {
    const parsedRedirect = new URL(callbackLocation);
    googleVerifyParam = parsedRedirect.searchParams.get('google_verify');
    challengeParam = parsedRedirect.searchParams.get('challenge');
  }

  return {
    verifyUrlStatus: verifyRes.status,
    authorizeUrl,
    authorizeStatus: authRes.status,
    authorizeLocation,
    callbackStatus: cbRes.status,
    callbackLocation,
    googleVerifyParam,
    challengeParam,
  };
}

export interface LoginFlowResult {
  response: AuthLoginResponse;
  status: number;
  setCookie: string[] | undefined;
}

export async function postLogin(
  agent: SupertestAgent,
  origin: string,
  payload: {
    username: string;
    password: string;
    sharedDevice?: boolean;
    deviceLabel?: string;
    devicePublicKeyJwk?: Record<string, unknown>;
  },
  opts: { userAgent?: string; ip?: string } = {},
): Promise<LoginFlowResult> {
  let req = agent.post('/api/v1/auth/login').set('Origin', origin).send(payload);
  if (opts.userAgent) req = req.set('User-Agent', opts.userAgent);
  if (opts.ip) req = req.set('X-Forwarded-For', opts.ip);
  const res = await req;
  const rawSetCookie = res.headers['set-cookie'];
  const setCookie = Array.isArray(rawSetCookie)
    ? rawSetCookie
    : typeof rawSetCookie === 'string'
      ? [rawSetCookie]
      : undefined;
  return {
    response: res.body as AuthLoginResponse,
    status: res.status,
    setCookie,
  };
}

/**
 * Logs in a student through the full real anti-share pipeline (password + real RS256 Google OIDC
 * verification + optional confirm-takeover) on a fresh or trusted device.
 * Returns either the authenticated response or the stopping challenge if blocked by exam lock / quota.
 */
export async function loginStudentFull(
  agent: SupertestAgent,
  oidc: AntiShareOidcMockServer,
  user: CreatedFixtureUser,
  origin: string,
  options: {
    sharedDevice?: boolean;
    deviceLabel?: string;
    userAgent?: string;
    ip?: string;
    autoConfirmTakeover?: boolean;
    stopBeforeComplete?: boolean;
    oidcBehavior?: OidcMockBehavior;
  } = {},
): Promise<AuthLoginResponse> {
  const effectiveIp = options.ip ?? nextTestDeviceIp();
  const initial = await postLogin(
    agent,
    origin,
    {
      username: user.username,
      password: user.password,
      ...(options.sharedDevice !== undefined ? { sharedDevice: options.sharedDevice } : {}),
      ...(options.deviceLabel ? { deviceLabel: options.deviceLabel } : {}),
    },
    { userAgent: options.userAgent, ip: effectiveIp },
  );
  if (initial.status !== 201 && initial.status !== 200) {
    throw new Error(
      `Login failed for ${user.username} (${initial.status}): ${JSON.stringify(initial.response)}`,
    );
  }
  let current = initial.response;

  if (isChallengeResponse(current) && current.nextAction === 'REQUIRE_GOOGLE_VERIFY') {
    const behavior: OidcMockBehavior = options.oidcBehavior ?? {
      outcome: 'approve',
      user: {
        sub: user.googleAccountId ?? `sub-${user.username}`,
        email: user.googleEmail ?? `${user.username}@local.test`,
        emailVerified: true,
        name: user.fullName,
      },
    };
    const roundTrip = await performGoogleChallengeVerify(agent, oidc, current.challengeId, origin, {
      behavior,
      userAgent: options.userAgent,
      ip: effectiveIp,
    });
    if (roundTrip.googleVerifyParam !== 'ok') {
      const polled = await agent
        .get(`/api/v1/auth/challenges/${current.challengeId}`)
        .set('Origin', origin);
      return polled.body as AuthLoginResponse;
    }
    if (options.stopBeforeComplete) {
      const polled = await agent
        .get(`/api/v1/auth/challenges/${current.challengeId}`)
        .set('Origin', origin);
      return polled.body as AuthLoginResponse;
    }
    let completeReq = agent
      .post(`/api/v1/auth/challenges/${current.challengeId}/complete`)
      .set('Origin', origin)
      .set('X-Forwarded-For', effectiveIp)
      .send({});
    if (options.userAgent) completeReq = completeReq.set('User-Agent', options.userAgent);
    const completeRes = await completeReq;
    if (completeRes.status !== 201 && completeRes.status !== 200) {
      throw new Error(
        `Complete challenge failed (${completeRes.status}): ${JSON.stringify(completeRes.body)}`,
      );
    }
    current = completeRes.body as AuthLoginResponse;
  }

  if (
    options.autoConfirmTakeover &&
    isChallengeResponse(current) &&
    current.nextAction === 'REQUIRE_SESSION_TAKEOVER_CONFIRM'
  ) {
    let confirmReq = agent
      .post(`/api/v1/auth/challenges/${current.challengeId}/confirm-takeover`)
      .set('Origin', origin)
      .send({});
    if (options.userAgent) confirmReq = confirmReq.set('User-Agent', options.userAgent);
    if (options.ip) confirmReq = confirmReq.set('X-Forwarded-For', options.ip);
    const confirmRes = await confirmReq;
    if (confirmRes.status !== 201 && confirmRes.status !== 200) {
      throw new Error(
        `Confirm takeover failed (${confirmRes.status}): ${JSON.stringify(confirmRes.body)}`,
      );
    }
    current = confirmRes.body as AuthLoginResponse;
  }

  return current;
}

export async function loginStaff(
  agent: SupertestAgent,
  user: CreatedFixtureUser,
  origin: string,
): Promise<AuthAuthenticatedResponse> {
  const res = await postLogin(agent, origin, {
    username: user.username,
    password: user.password,
  });
  if (res.status !== 201 && res.status !== 200) {
    throw new Error(
      `Staff login failed for ${user.username} (${res.status}): ${JSON.stringify(res.response)}`,
    );
  }
  if (!isAuthenticatedResponse(res.response)) {
    throw new Error(
      `Expected staff ${user.username} to authenticate directly, got: ${JSON.stringify(res.response)}`,
    );
  }
  return res.response;
}

export async function startExamAttempt(
  agent: SupertestAgent,
  csrfToken: string,
  origin: string,
  examId = 'vsat-toan-illustration-2026',
  mode: 'SIMULATION' | 'PRACTICE' = 'SIMULATION',
  extra: { contestId?: string; idempotencyKey?: string; ip?: string } = {},
): Promise<string> {
  const effectiveIp = extra.ip ?? nextTestDeviceIp();
  const res = await agent
    .post(`/api/v1/exams/${examId}/attempts`)
    .set('Origin', origin)
    .set('X-CSRF-Token', csrfToken)
    .set('X-Forwarded-For', effectiveIp)
    .send({
      mode,
      idempotencyKey: extra.idempotencyKey ?? randomUUID(),
      ...(extra.contestId ? { contestId: extra.contestId } : {}),
    });
  if (res.status !== 201 && res.status !== 200) {
    throw new Error(`Start attempt failed (${res.status}): ${JSON.stringify(res.body)}`);
  }
  return res.body.id as string;
}
