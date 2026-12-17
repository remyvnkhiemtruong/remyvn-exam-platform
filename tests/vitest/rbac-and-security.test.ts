import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { AdminGuard } from '../../apps/api/src/admin/admin.guard';
import { buildCsvDocument, sanitizeCsvCell } from '../../apps/api/src/common/csv';
import { decryptSecretToken, encryptSecretToken } from '../../apps/api/src/common/crypto';
import {
  createSeededRng,
  generateReadableSeed,
  seededShuffle,
} from '../../apps/api/src/common/prng';
import { redactLogText } from '../../apps/api/src/common/redact';
import {
  normalizeRosterClass,
  normalizeRosterName,
  parseGradeFromClass,
} from '../../apps/api/src/common/roster-normalize';

const requireApi = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { ForbiddenException, UnauthorizedException } = requireApi(
  '@nestjs/common',
) as typeof import('@nestjs/common');

function mockContext(roles?: string[]) {
  const req = {
    user: roles ? { id: 'u1', roles } : undefined,
  };
  return {
    req,
    context: {
      switchToHttp: () => ({
        getRequest: () => req,
      }),
    } as Parameters<AdminGuard['canActivate']>[0],
  };
}

function withEnv(overrides: Record<string, string | undefined>, fn: () => void) {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(overrides)) {
    prev[k] = process.env[k];
    if (v === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = v;
    }
  }
  try {
    fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = v;
      }
    }
  }
}

describe('AdminGuard RBAC enforcement', () => {
  it('propagates UnauthorizedException (401) when AuthService.authenticate rejects unauthenticated requests', async () => {
    const authenticate = vi
      .fn()
      .mockRejectedValue(new UnauthorizedException('Vui lòng đăng nhập bằng tài khoản được cấp.'));
    const guard = new AdminGuard({
      authenticate,
    } as unknown as ConstructorParameters<typeof AdminGuard>[0]);
    const { req, context } = mockContext(undefined);

    const err = await guard.canActivate(context).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnauthorizedException);
    expect((err as { getStatus: () => number }).getStatus()).toBe(401);
    expect(authenticate).toHaveBeenCalledTimes(1);
    expect(authenticate).toHaveBeenCalledWith(req);
  });

  it('rejects authenticated STUDENT, empty roles, or missing user with ForbiddenException (403)', async () => {
    const stubAuth = {
      authenticate: vi.fn().mockResolvedValue(true),
    } as unknown as ConstructorParameters<typeof AdminGuard>[0];
    const guard = new AdminGuard(stubAuth);

    for (const roles of [['STUDENT'], [], undefined] as Array<string[] | undefined>) {
      const { context } = mockContext(roles);
      const err = await guard.canActivate(context).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ForbiddenException);
      expect((err as { getStatus: () => number }).getStatus()).toBe(403);
      expect((err as Error).message).toMatch(/quản trị viên|giáo viên/i);
    }
  });

  it('allows authenticated TEACHER and ADMIN roles', async () => {
    const stubAuth = {
      authenticate: vi.fn().mockResolvedValue(true),
    } as unknown as ConstructorParameters<typeof AdminGuard>[0];
    const guard = new AdminGuard(stubAuth);

    await expect(guard.canActivate(mockContext(['TEACHER']).context)).resolves.toBe(true);
    await expect(guard.canActivate(mockContext(['ADMIN']).context)).resolves.toBe(true);
    await expect(guard.canActivate(mockContext(['STUDENT', 'TEACHER']).context)).resolves.toBe(
      true,
    );
  });
});

describe('Roster normalization helpers (roster-normalize.ts)', () => {
  it('normalizes Vietnamese full names including accents, Đ/đ, NFC/NFD, and punctuation', () => {
    expect(normalizeRosterName('Nguyễn Văn Đạt')).toBe('nguyen van dat');
    expect(normalizeRosterName('ĐẶNG THỊ ÁNH TUYẾT')).toBe('dang thi anh tuyet');
    expect(normalizeRosterName('  Trần - Quốc,   Bảo!  ')).toBe('tran quoc bao');
    expect(normalizeRosterName('Đỗ Minh Đức'.normalize('NFD'))).toBe(
      normalizeRosterName('Đỗ Minh Đức'.normalize('NFC')),
    );
    expect(normalizeRosterName('đinh hoàng điệp')).toBe('dinh hoang diep');
  });

  it('normalizes class names across separators, quotes, Lớp prefixes, and Đ/đ', () => {
    expect(normalizeRosterClass('12/1')).toBe('121');
    expect(normalizeRosterClass('11.A1')).toBe('11A1');
    expect(normalizeRosterClass('Lớp: 12A1')).toBe('12A1');
    expect(normalizeRosterClass('"10_A2"')).toBe('10A2');
    expect(normalizeRosterClass("  'Lớp 12-Đ1'  ")).toBe('12D1');
    expect(normalizeRosterClass('lop. 11 đ2')).toBe('11D2');
    expect(normalizeRosterClass('`10/12`')).toBe('1012');
  });

  it('parses grades 10, 11, and 12 from normalized class labels and returns null otherwise', () => {
    expect(parseGradeFromClass('12/1')).toBe(12);
    expect(parseGradeFromClass('11.A1')).toBe(11);
    expect(parseGradeFromClass('Lớp: 12A1')).toBe(12);
    expect(parseGradeFromClass('"10_A2"')).toBe(10);
    expect(parseGradeFromClass('Lớp 11Đ3')).toBe(11);
    expect(parseGradeFromClass('9A1')).toBeNull();
    expect(parseGradeFromClass('13A1')).toBeNull();
    expect(parseGradeFromClass('A12')).toBeNull();
    expect(parseGradeFromClass('')).toBeNull();
  });
});

describe('CSV export security (UTF-8 BOM & formula-injection neutralization)', () => {
  it('neutralizes Excel formula prefixes (=, +, -, @, tab, cr) and leading-whitespace bypasses', () => {
    expect(sanitizeCsvCell('=CMD|"/C calc"!A0')).toBe(`"'=CMD|""/C calc""!A0"`);
    expect(sanitizeCsvCell('+1+2')).toBe("'+1+2");
    expect(sanitizeCsvCell('-10')).toBe("'-10");
    expect(sanitizeCsvCell('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)");
    expect(sanitizeCsvCell('\t1+1')).toBe("'\t1+1");
    expect(sanitizeCsvCell('\r1+1')).toBe(`"'\r1+1"`);
    expect(sanitizeCsvCell(' =1+1')).toBe("' =1+1");
    expect(sanitizeCsvCell('   -SUM(A1:A2)')).toBe("'   -SUM(A1:A2)");
    expect(sanitizeCsvCell('\n+cmd')).toBe(`"'\n+cmd"`);
    expect(sanitizeCsvCell('\t@HYPERLINK("http://evil")')).toBe(`"'\t@HYPERLINK(""http://evil"")"`);
  });

  it('handles null, undefined, and RFC-4180 quoting for embedded commas, quotes, and newlines', () => {
    expect(sanitizeCsvCell(null)).toBe('');
    expect(sanitizeCsvCell(undefined)).toBe('');
    expect(sanitizeCsvCell('Nguyễn, Văn A')).toBe('"Nguyễn, Văn A"');
    expect(sanitizeCsvCell('Ghi chú "đặc biệt"')).toBe('"Ghi chú ""đặc biệt"""');
    expect(sanitizeCsvCell('Dòng 1\nDòng 2')).toBe('"Dòng 1\nDòng 2"');
    expect(sanitizeCsvCell('Dòng 1\r\nDòng 2')).toBe('"Dòng 1\r\nDòng 2"');
  });

  it('produces UTF-8 BOM RFC-4180 CSV for Vietnamese headers and rows', () => {
    const csv = buildCsvDocument(['Họ và tên', 'Điểm'], [['Nguyễn Văn A', 142.5]]);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('Họ và tên,Điểm\r\nNguyễn Văn A,142.5\r\n');
  });
});

describe('OAuth token AES-256-GCM encryption at rest', () => {
  const testKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const wrongKey = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

  function flipFirstByte(b64url: string): string {
    const buf = Buffer.from(b64url, 'base64url');
    buf[0] = (buf[0] ?? 0) ^ 0xff;
    return buf.toString('base64url');
  }

  it('encrypts and decrypts tokens round-trip and passes through legacy plaintext', () => {
    const plain = '1//0gFakeRefreshTokenExample';
    const cipher = encryptSecretToken(plain, testKey);
    expect(cipher.startsWith('enc:v1:')).toBe(true);
    expect(cipher).not.toContain(plain);
    expect(decryptSecretToken(cipher, testKey)).toBe(plain);
    expect(decryptSecretToken('legacy-plain-token', testKey)).toBe('legacy-plain-token');
  });

  it('uses non-deterministic IVs across repeated calls and is idempotent on double-encryption', () => {
    const plain = '1//0gRepeatableTokenSample';
    const c1 = encryptSecretToken(plain, testKey);
    const c2 = encryptSecretToken(plain, testKey);
    expect(c1).not.toBe(c2);
    expect(decryptSecretToken(c1, testKey)).toBe(plain);
    expect(decryptSecretToken(c2, testKey)).toBe(plain);
    expect(encryptSecretToken(c1, testKey)).toBe(c1);
  });

  it('derives a 32-byte key via SHA-256 for non-hex passphrases', () => {
    const passphrase = 'non-hex-passphrase-for-oauth-encryption!';
    const plain = 'ya29.a0AfH6SMFakeAccessToken';
    const cipher = encryptSecretToken(plain, passphrase);
    expect(cipher.startsWith('enc:v1:')).toBe(true);
    expect(decryptSecretToken(cipher, passphrase)).toBe(plain);
    expect(() => decryptSecretToken(cipher, 'different-passphrase')).toThrow();
  });

  it('rejects tampered ciphertext, tampered auth-tag, tampered IV, short tag/IV, wrong key, and malformed formats', () => {
    const plain = '1//0gSensitiveRefreshToken';
    const cipher = encryptSecretToken(plain, testKey);
    const [ivB64, tagB64, ctB64] = cipher.slice('enc:v1:'.length).split(':') as [
      string,
      string,
      string,
    ];

    const tamperedCt = `enc:v1:${ivB64}:${tagB64}:${flipFirstByte(ctB64)}`;
    const tamperedTag = `enc:v1:${ivB64}:${flipFirstByte(tagB64)}:${ctB64}`;
    const tamperedIv = `enc:v1:${flipFirstByte(ivB64)}:${tagB64}:${ctB64}`;
    const shortTag = `enc:v1:${ivB64}:${Buffer.alloc(8, 1).toString('base64url')}:${ctB64}`;
    const shortIv = `enc:v1:${Buffer.alloc(6, 1).toString('base64url')}:${tagB64}:${ctB64}`;

    expect(() => decryptSecretToken(tamperedCt, testKey)).toThrow();
    expect(() => decryptSecretToken(tamperedTag, testKey)).toThrow();
    expect(() => decryptSecretToken(tamperedIv, testKey)).toThrow();
    expect(() => decryptSecretToken(shortTag, testKey)).toThrow(/IV or authentication tag length/);
    expect(() => decryptSecretToken(shortIv, testKey)).toThrow(/IV or authentication tag length/);
    expect(() => decryptSecretToken(cipher, wrongKey)).toThrow();
    expect(() => decryptSecretToken('enc:v1:only-two:parts', testKey)).toThrow(
      /Malformed encrypted token format/,
    );
    expect(() => decryptSecretToken('enc:v1:a:b:c:d', testKey)).toThrow(
      /Malformed encrypted token format/,
    );
  });

  it('fails closed on missing key during decrypt and during production encrypt', () => {
    const plain = '1//0gProdRefreshToken';
    const cipher = encryptSecretToken(plain, testKey);

    withEnv({ NODE_ENV: 'test', GOOGLE_TOKEN_ENCRYPTION_KEY: undefined }, () => {
      expect(encryptSecretToken(plain)).toBe(plain);
      expect(() => decryptSecretToken(cipher)).toThrow(/GOOGLE_TOKEN_ENCRYPTION_KEY is required/);
    });

    withEnv({ NODE_ENV: 'production', GOOGLE_TOKEN_ENCRYPTION_KEY: undefined }, () => {
      expect(() => encryptSecretToken(plain)).toThrow(
        /GOOGLE_TOKEN_ENCRYPTION_KEY is required in production/,
      );
      expect(() => decryptSecretToken(cipher)).toThrow(/GOOGLE_TOKEN_ENCRYPTION_KEY is required/);
    });
  });
});

describe('Log redaction (redactLogText)', () => {
  it('redacts PostgreSQL and Redis URL passwords, Bearer/Basic tokens, secrets, cookies, and emails', () => {
    expect(redactLogText('')).toBe('');

    const pg = redactLogText('connect failed postgresql://exam:PgS3cr3t!@127.0.0.1:5432/exam');
    expect(pg).toBe('connect failed postgresql://exam:***@127.0.0.1:5432/exam');
    expect(pg).not.toContain('PgS3cr3t!');

    const pgShort = redactLogText('postgres://admin:AnotherPass99@db.internal:5432/prod');
    expect(pgShort).toBe('postgres://admin:***@db.internal:5432/prod');

    const redis = redactLogText('redis://default:RedisPass123@10.0.0.5:6379/0');
    expect(redis).toBe('redis://default:***@10.0.0.5:6379/0');
    const rediss = redactLogText('rediss://user:TlsPass456@cache.internal:6380');
    expect(rediss).toBe('rediss://user:***@cache.internal:6380');

    const bearer = redactLogText('Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc');
    expect(bearer).toBe('Authorization: Bearer ***');
    const basic = redactLogText('Authorization: Basic dXNlcjpwYXNzd29yZA==');
    expect(basic).toBe('Authorization: Basic ***');

    const secrets = redactLogText(
      '{"password":"MyPassword123","refreshToken":"1//0gSuperSecretToken","accessToken":"ya29.tok123"} cookie=exam_session_abc123 exam_session=rawSessionVal',
    );
    expect(secrets).not.toContain('MyPassword123');
    expect(secrets).not.toContain('1//0gSuperSecretToken');
    expect(secrets).not.toContain('ya29.tok123');
    expect(secrets).not.toContain('exam_session_abc123');
    expect(secrets).not.toContain('rawSessionVal');
    expect(secrets).toContain('"password":"***"');
    expect(secrets).toContain('"refreshToken":"***"');

    const email = redactLogText('User student.dev@school.edu.vn failed login');
    expect(email).toBe('User ***@*** failed login');
  });
});

describe('Deterministic seeded PRNG for reproducible exam generation', () => {
  it('produces identical shuffles for the same seed and different shuffles for different seeds', () => {
    const items = ['q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7', 'q8', 'q9', 'q10'];
    const run1 = seededShuffle(items, createSeededRng('SEED-ABC123'));
    const run2 = seededShuffle(items, createSeededRng('SEED-ABC123'));
    const run3 = seededShuffle(items, createSeededRng('SEED-XYZ999'));
    expect(run1).toEqual(run2);
    expect(run1).not.toEqual(run3);
    expect(generateReadableSeed()).toMatch(/^SEED-[0-9A-F]{6}$/);
  });
});
