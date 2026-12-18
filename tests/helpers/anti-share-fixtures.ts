import {
  createHmac,
  createSign,
  generateKeyPairSync,
  randomBytes,
  type JsonWebKey,
  type KeyObject,
} from 'node:crypto';
import type { DevicePublicKeyJwk } from '../../packages/types/src/index';
import { hashPassword } from '../../apps/api/src/common/security';

/** Structural subset of PrismaClient / DbService used by AntiShareFixtureContext. */
export interface AntiShareFixtureDb {
  user: {
    create: (args: { data: Record<string, unknown> }) => Promise<{
      id: string;
      username: string;
      fullName: string;
      roles: string[];
      className: string | null;
      googleAccountId: string | null;
      googleEmail: string | null;
    }>;
    findMany: (args: {
      where: Record<string, unknown>;
      select: { id: true };
    }) => Promise<Array<{ id: string }>>;
    deleteMany: (args: { where: Record<string, unknown> }) => Promise<{ count: number }>;
  };
  onlineClass: {
    create: (args: {
      data: Record<string, unknown>;
      select: { id: true; title: true };
    }) => Promise<{ id: string; title: string }>;
    deleteMany: (args: { where: Record<string, unknown> }) => Promise<{ count: number }>;
  };
  onlineClassTeacher: {
    createMany: (args: {
      data: Array<{ classId: string; userId: string }>;
      skipDuplicates?: boolean;
    }) => Promise<{ count: number }>;
  };
  onlineClassMember: {
    createMany: (args: {
      data: Array<{ classId: string; userId: string }>;
      skipDuplicates?: boolean;
    }) => Promise<{ count: number }>;
  };
  contest: {
    create: (args: {
      data: Record<string, unknown>;
      select: { id: true; code: true };
    }) => Promise<{ id: string; code: string }>;
    deleteMany: (args: { where: Record<string, unknown> }) => Promise<{ count: number }>;
  };
  examAttempt: {
    findUniqueOrThrow: (args: {
      where: { id: string };
      select: { phase: true };
    }) => Promise<{ phase: unknown }>;
    findMany: (args: {
      where: Record<string, unknown>;
      select: { id: true };
    }) => Promise<Array<{ id: string }>>;
    update: (args: { where: { id: string }; data: Record<string, unknown> }) => Promise<unknown>;
    deleteMany: (args: { where: Record<string, unknown> }) => Promise<{ count: number }>;
  };
  submission: {
    deleteMany: (args: { where: Record<string, unknown> }) => Promise<{ count: number }>;
  };
  auditLog: {
    deleteMany: (args: { where: Record<string, unknown> }) => Promise<{ count: number }>;
  };
  session: {
    deleteMany: (args: { where: Record<string, unknown> }) => Promise<{ count: number }>;
  };
  studentRoster: {
    deleteMany: (args: { where: Record<string, unknown> }) => Promise<{ count: number }>;
  };
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/**
 * Hard safety guard ensuring anti-share tests NEVER touch production or non-isolated databases.
 * Requires NODE_ENV !== 'production', loopback host, and database name ending in `_test`.
 */
export function assertSafeTestDatabaseUrl(
  databaseUrl = process.env.DATABASE_URL,
  nodeEnv = process.env.NODE_ENV,
): URL {
  if (nodeEnv === 'production') {
    throw new Error('Refusing to run anti-share test fixtures when NODE_ENV=production.');
  }
  if (!databaseUrl) {
    throw new Error('DATABASE_URL must be set to a dedicated isolated *_test database.');
  }
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Error('DATABASE_URL is not a valid URL.');
  }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
    throw new Error(`Unsupported DATABASE_URL protocol: ${parsed.protocol}`);
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(
      `Anti-share test fixtures require a local loopback database host, got "${parsed.hostname}".`,
    );
  }
  const dbName = parsed.pathname.replace(/^\/+/, '');
  if (!dbName.endsWith('_test')) {
    throw new Error(
      `Anti-share test fixtures require a database name ending with "_test", got "${dbName}".`,
    );
  }
  return parsed;
}

export function createFixtureRunId(): string {
  return randomBytes(4).toString('hex');
}

export interface EnvSnapshot {
  restore: () => void;
}

/**
 * Applies temporary environment variable overrides and returns a handle that restores the
 * exact previous state (including deleting keys that were originally unset).
 */
export function applyEnvOverrides(overrides: Record<string, string | undefined>): EnvSnapshot {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  return {
    restore: () => {
      for (const [key, prevValue] of previous.entries()) {
        if (prevValue === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = prevValue;
        }
      }
    },
  };
}

export function defaultAntiShareEnvFlags(
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    ANTI_SHARE_MONITORING_ENABLED: 'true',
    ANTI_SHARE_DEVICE_POLICY_ENABLED: 'true',
    ANTI_SHARE_EXAM_LOCK_ENABLED: 'true',
    ANTI_SHARE_ADMIN_MFA_ENABLED: 'true',
    ANTI_SHARE_WATERMARK_ENABLED: 'true',
    ANTI_SHARE_ENFORCE_RISK_ACTIONS: 'false',
    ANTI_SHARE_REQUIRE_DEVICE_POP: 'false',
    ANTI_SHARE_MAX_TRUSTED_DEVICES: '2',
    ANTI_SHARE_MAX_SELF_REPLACEMENTS_30D: '2',
    ANTI_SHARE_CHALLENGE_TTL_SECONDS: '600',
    ANTI_SHARE_TRANSFER_TTL_SECONDS: '900',
    ANTI_SHARE_STEP_UP_TTL_SECONDS: '900',
    ...overrides,
  };
}

export interface ParsedSetCookie {
  name: string;
  value: string;
  httpOnly: boolean;
  secure: boolean;
  sameSite: string | null;
  path: string | null;
  maxAge: number | null;
  raw: string;
}

export function parseSetCookieHeaders(
  setCookieHeader: string | string[] | undefined,
): ParsedSetCookie[] {
  if (!setCookieHeader) return [];
  const rawList = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  const parsed: ParsedSetCookie[] = [];

  for (const raw of rawList) {
    const segments = raw.split(';').map((s) => s.trim());
    const [nameValue, ...attrs] = segments;
    if (!nameValue || !nameValue.includes('=')) continue;
    const eqIdx = nameValue.indexOf('=');
    const name = nameValue.slice(0, eqIdx).trim();
    const value = nameValue.slice(eqIdx + 1).trim();

    let httpOnly = false;
    let secure = false;
    let sameSite: string | null = null;
    let path: string | null = null;
    let maxAge: number | null = null;

    for (const attr of attrs) {
      const lower = attr.toLowerCase();
      if (lower === 'httponly') {
        httpOnly = true;
      } else if (lower === 'secure') {
        secure = true;
      } else if (lower.startsWith('samesite=')) {
        sameSite = attr.slice('samesite='.length).trim();
      } else if (lower.startsWith('path=')) {
        path = attr.slice('path='.length).trim();
      } else if (lower.startsWith('max-age=')) {
        const n = Number(attr.slice('max-age='.length).trim());
        maxAge = Number.isFinite(n) ? n : null;
      }
    }

    parsed.push({ name, value, httpOnly, secure, sameSite, path, maxAge, raw });
  }
  return parsed;
}

export function findSetCookie(
  setCookieHeader: string | string[] | undefined,
  cookieName: string,
): ParsedSetCookie | undefined {
  const matches = parseSetCookieHeaders(setCookieHeader).filter((c) => c.name === cookieName);
  return matches.at(-1);
}

export interface DevicePopKeyMaterial {
  publicKeyJwk: DevicePublicKeyJwk;
  privateKey: KeyObject;
  publicKey: KeyObject;
  /** Signs challenge bytes with ECDSA P-256 SHA-256 in IEEE P1363 raw (r||s) base64url format (WebCrypto standard). */
  signChallengeBase64Url: (challenge: string) => string;
  /** Signs challenge bytes in ASN.1 DER base64url format (if needed by verifier tests). */
  signChallengeDerBase64Url: (challenge: string) => string;
}

export function generateDevicePopKeyPair(): DevicePopKeyMaterial {
  const { privateKey, publicKey } = generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  });
  const exported = publicKey.export({ format: 'jwk' }) as JsonWebKey;
  if (!exported.x || !exported.y) {
    throw new Error('Failed to export EC P-256 public JWK.');
  }
  const publicKeyJwk: DevicePublicKeyJwk = {
    kty: 'EC',
    crv: 'P-256',
    x: exported.x,
    y: exported.y,
    ext: true,
    key_ops: ['verify'],
  };

  return {
    publicKeyJwk,
    privateKey,
    publicKey,
    signChallengeBase64Url: (challenge: string) => {
      const signer = createSign('SHA256');
      signer.update(challenge);
      signer.end();
      return signer.sign({ key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    },
    signChallengeDerBase64Url: (challenge: string) => {
      const signer = createSign('SHA256');
      signer.update(challenge);
      signer.end();
      return signer.sign({ key: privateKey, dsaEncoding: 'der' }).toString('base64url');
    },
  };
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function decodeBase32(input: string): Buffer {
  const clean = input.toUpperCase().replace(/[\s=-]+/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error(`Invalid Base32 character: ${ch}`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/**
 * Pure RFC 6238 TOTP generator (HMAC-SHA1, 30s period, 6 digits by default) for testing
 * Admin/Teacher MFA enrollment and step-up verification without external dependencies.
 */
export function generateTotpCode(
  base32Secret: string,
  timestampMs = Date.now(),
  digits = 6,
  periodSeconds = 30,
): string {
  const key = decodeBase32(base32Secret);
  const counter = Math.floor(timestampMs / 1000 / periodSeconds);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter), 0);

  const hmac = createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);

  const otp = binary % 10 ** digits;
  return String(otp).padStart(digits, '0');
}

export interface CreatedFixtureUser {
  id: string;
  username: string;
  password: string;
  fullName: string;
  roles: string[];
  className: string | null;
  googleAccountId: string | null;
  googleEmail: string | null;
}

export interface CreateFixtureUserOptions {
  suffix: string;
  fullName?: string;
  password?: string;
  roles?: string[];
  className?: string | null;
  grade?: number | null;
  examAccess?: boolean;
  mustChangePassword?: boolean;
  active?: boolean;
  googleAccountId?: string | null;
  googleEmail?: string | null;
  email?: string | null;
}

export interface CreateFixtureClassOptions {
  suffix: string;
  title?: string;
  subjectName?: string;
  teacherName?: string;
  published?: boolean;
  teacherIds?: string[];
  studentIds?: string[];
}

export interface CreateFixtureContestOptions {
  suffix: string;
  examId: string;
  title?: string;
  onlineClassId?: string | null;
  startsAt?: Date;
  endsAt?: Date;
  timeLimitMinutes?: number | null;
  isPrivate?: boolean;
  answersPublished?: boolean;
  published?: boolean;
}

export class AntiShareFixtureContext {
  public readonly runId: string;
  public readonly prefix: string;
  private readonly userIds = new Set<string>();
  private readonly classIds = new Set<string>();
  private readonly contestIds = new Set<string>();
  private readonly rosterIds = new Set<string>();

  constructor(
    private readonly db: AntiShareFixtureDb,
    runId = createFixtureRunId(),
  ) {
    assertSafeTestDatabaseUrl();
    this.runId = runId;
    this.prefix = `antishare.${runId}.`;
  }

  username(suffix: string): string {
    return `${this.prefix}${suffix}`.toLowerCase();
  }

  async createUser(options: CreateFixtureUserOptions): Promise<CreatedFixtureUser> {
    const uname = this.username(options.suffix);
    const password = options.password ?? `AntiShare#${this.runId}!9`;
    const passwordHash = await hashPassword(password);
    const roles = options.roles ?? ['STUDENT'];
    const googleAccountId =
      options.googleAccountId === undefined ? `sub-${uname}` : options.googleAccountId;
    const googleEmail =
      options.googleEmail === undefined
        ? googleAccountId
          ? `${uname}@local.test`
          : null
        : options.googleEmail;

    const created = await this.db.user.create({
      data: {
        username: uname,
        fullName: options.fullName ?? `Test User ${options.suffix}`,
        passwordHash,
        roles,
        active: options.active ?? true,
        examAccess: options.examAccess ?? true,
        mustChangePassword: options.mustChangePassword ?? false,
        className: options.className === undefined ? '12A1' : options.className,
        grade: options.grade === undefined ? 12 : options.grade,
        googleAccountId,
        googleEmail,
        googleLinkedAt: googleAccountId ? new Date() : null,
        email: options.email ?? googleEmail,
      },
    });
    this.userIds.add(created.id);
    return {
      id: created.id,
      username: created.username,
      password,
      fullName: created.fullName,
      roles: created.roles,
      className: created.className,
      googleAccountId: created.googleAccountId,
      googleEmail: created.googleEmail,
    };
  }

  async createStudent(
    options: Omit<CreateFixtureUserOptions, 'roles'> & { suffix: string },
  ): Promise<CreatedFixtureUser> {
    return this.createUser({
      ...options,
      roles: ['STUDENT'],
      examAccess: options.examAccess ?? true,
      mustChangePassword: options.mustChangePassword ?? false,
    });
  }

  /** Ca 11: Temporary unactivated student (`mustChangePassword: true`, unlinked Google). */
  async createTempStudent(options: {
    suffix: string;
    fullName?: string;
    className?: string;
    password?: string;
  }): Promise<CreatedFixtureUser> {
    return this.createUser({
      suffix: options.suffix,
      fullName: options.fullName ?? `Học sinh tạm ${options.suffix}`,
      className: options.className ?? '12A1',
      password: options.password,
      roles: ['STUDENT'],
      examAccess: false,
      mustChangePassword: true,
      googleAccountId: null,
      googleEmail: null,
    });
  }

  /** Ca 11: Legacy pre-migration student (active, Google linked, zero trusted devices). */
  async createLegacyStudent(options: {
    suffix: string;
    fullName?: string;
    className?: string;
    password?: string;
  }): Promise<CreatedFixtureUser> {
    return this.createUser({
      suffix: options.suffix,
      fullName: options.fullName ?? `Học sinh cũ ${options.suffix}`,
      className: options.className ?? '12A1',
      password: options.password,
      roles: ['STUDENT'],
      examAccess: true,
      mustChangePassword: false,
    });
  }

  async createTeacher(options: {
    suffix: string;
    fullName?: string;
    password?: string;
    googleAccountId?: string | null;
  }): Promise<CreatedFixtureUser> {
    const googleAccountId =
      options.googleAccountId === undefined ? `sub-${options.suffix}` : options.googleAccountId;
    return this.createUser({
      suffix: options.suffix,
      fullName: options.fullName ?? `Giáo viên ${options.suffix}`,
      password: options.password,
      roles: ['TEACHER'],
      className: null,
      grade: null,
      examAccess: true,
      mustChangePassword: false,
      googleAccountId,
      googleEmail: googleAccountId ? `${options.suffix}@teacher.test.local` : null,
    });
  }

  async createAdmin(options: {
    suffix: string;
    fullName?: string;
    password?: string;
  }): Promise<CreatedFixtureUser> {
    return this.createUser({
      suffix: options.suffix,
      fullName: options.fullName ?? `Quản trị ${options.suffix}`,
      password: options.password,
      roles: ['ADMIN'],
      className: null,
      grade: null,
      examAccess: true,
      mustChangePassword: false,
      googleAccountId: null,
      googleEmail: null,
    });
  }

  async createOnlineClass(
    options: CreateFixtureClassOptions,
  ): Promise<{ id: string; title: string }> {
    const now = Date.now();
    const created = await this.db.onlineClass.create({
      data: {
        title: options.title ?? `Lớp Test AntiShare ${this.runId}-${options.suffix}`,
        subjectName: options.subjectName ?? 'Toán',
        teacherName: options.teacherName ?? 'Giáo viên Test',
        startsAt: new Date(now - 3600_000),
        endsAt: new Date(now + 3600_000 * 24),
        meetUrl: `https://meet.google.com/abc-defg-hij`,
        published: options.published ?? true,
        accessMode: 'RESTRICTED',
      },
      select: { id: true, title: true },
    });
    this.classIds.add(created.id);

    if (options.teacherIds?.length) {
      await this.db.onlineClassTeacher.createMany({
        data: options.teacherIds.map((userId) => ({ classId: created.id, userId })),
        skipDuplicates: true,
      });
    }
    if (options.studentIds?.length) {
      await this.db.onlineClassMember.createMany({
        data: options.studentIds.map((userId) => ({ classId: created.id, userId })),
        skipDuplicates: true,
      });
    }
    return created;
  }

  async createContest(options: CreateFixtureContestOptions): Promise<{ id: string; code: string }> {
    const now = Date.now();
    const code = `AS-${this.runId}-${options.suffix}`.toUpperCase().slice(0, 32);
    const created = await this.db.contest.create({
      data: {
        code,
        title: options.title ?? `Kỳ thi AntiShare ${code}`,
        examId: options.examId,
        onlineClassId: options.onlineClassId ?? null,
        startsAt: options.startsAt ?? new Date(now - 30 * 60_000),
        endsAt: options.endsAt ?? new Date(now + 2 * 3600_000),
        timeLimitMinutes: options.timeLimitMinutes ?? null,
        isPrivate: options.isPrivate ?? false,
        answersPublished: options.answersPublished ?? false,
        published: options.published ?? true,
      },
      select: { id: true, code: true },
    });
    this.contestIds.add(created.id);
    return created;
  }

  /** Helper for Ca 8: moves an attempt's deadline (and phase deadline if sectioned) into the past. */
  async expireAttemptDeadline(attemptId: string, pastOffsetMs = 10_000): Promise<Date> {
    assertSafeTestDatabaseUrl();
    const past = new Date(Date.now() - pastOffsetMs);
    const existing = await this.db.examAttempt.findUniqueOrThrow({
      where: { id: attemptId },
      select: { phase: true },
    });
    const nextPhase =
      existing.phase && typeof existing.phase === 'object'
        ? { ...(existing.phase as Record<string, unknown>), deadline: past.toISOString() }
        : undefined;

    await this.db.examAttempt.update({
      where: { id: attemptId },
      data: {
        deadline: past,
        ...(nextPhase ? { phase: nextPhase } : {}),
      },
    });
    return past;
  }

  /**
   * Cleans up all records created by this fixture run (plus any user matching this run's prefix)
   * strictly inside the isolated `_test` database.
   */
  async cleanup(): Promise<void> {
    assertSafeTestDatabaseUrl();

    const prefixedUsers = await this.db.user.findMany({
      where: { username: { startsWith: this.prefix } },
      select: { id: true },
    });
    const allUserIds = Array.from(new Set([...this.userIds, ...prefixedUsers.map((u) => u.id)]));

    if (allUserIds.length > 0) {
      const attempts = await this.db.examAttempt.findMany({
        where: { userId: { in: allUserIds } },
        select: { id: true },
      });
      const attemptIds = attempts.map((a) => a.id);

      if (attemptIds.length > 0) {
        await this.db.submission.deleteMany({
          where: { attemptId: { in: attemptIds } },
        });
        await this.db.examAttempt.deleteMany({
          where: { id: { in: attemptIds } },
        });
      }

      await this.db.auditLog.deleteMany({
        where: { userId: { in: allUserIds } },
      });
      await this.db.session.deleteMany({
        where: { userId: { in: allUserIds } },
      });
      await this.db.user.deleteMany({
        where: { id: { in: allUserIds } },
      });
    }

    if (this.contestIds.size > 0) {
      await this.db.contest.deleteMany({
        where: { id: { in: Array.from(this.contestIds) } },
      });
    }
    if (this.classIds.size > 0) {
      await this.db.onlineClass.deleteMany({
        where: { id: { in: Array.from(this.classIds) } },
      });
    }
    if (this.rosterIds.size > 0) {
      await this.db.studentRoster.deleteMany({
        where: { id: { in: Array.from(this.rosterIds) } },
      });
    }

    this.userIds.clear();
    this.classIds.clear();
    this.contestIds.clear();
    this.rosterIds.clear();
  }
}
