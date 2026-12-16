import { describe, expect, it } from 'vitest';
import { AdminGuard } from '../../apps/api/src/admin/admin.guard';
import { buildCsvDocument, sanitizeCsvCell } from '../../apps/api/src/common/csv';
import { decryptSecretToken, encryptSecretToken } from '../../apps/api/src/common/crypto';
import { createSeededRng, generateReadableSeed, seededShuffle } from '../../apps/api/src/common/prng';

function mockContext(roles?: string[]) {
  return {
    switchToHttp: () => ({
      getRequest: () => ({
        user: roles ? { id: 'u1', roles } : undefined,
      }),
    }),
  } as Parameters<AdminGuard['canActivate']>[0];
}

describe('AdminGuard RBAC enforcement', () => {
  const stubAuth = { authenticate: async () => true } as unknown as ConstructorParameters<
    typeof AdminGuard
  >[0];
  const guard = new AdminGuard(stubAuth);

  it('rejects unauthenticated requests and STUDENT accounts with 403', async () => {
    await expect(guard.canActivate(mockContext(undefined))).rejects.toThrow(
      /quản trị viên|giáo viên/i,
    );
    await expect(guard.canActivate(mockContext(['STUDENT']))).rejects.toThrow(
      /quản trị viên|giáo viên/i,
    );
  });

  it('allows TEACHER and ADMIN roles', async () => {
    await expect(guard.canActivate(mockContext(['TEACHER']))).resolves.toBe(true);
    await expect(guard.canActivate(mockContext(['ADMIN']))).resolves.toBe(true);
  });
});

describe('CSV export security (UTF-8 BOM & formula-injection neutralization)', () => {
  it('neutralizes Excel formula prefixes (=, +, -, @, tab, cr)', () => {
    expect(sanitizeCsvCell('=CMD|"/C calc"!A0')).toBe(`"'=CMD|""/C calc""!A0"`);
    expect(sanitizeCsvCell('+1+2')).toBe("'+1+2");
    expect(sanitizeCsvCell('-10')).toBe("'-10");
    expect(sanitizeCsvCell('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)");
  });

  it('produces UTF-8 BOM RFC-4180 CSV for Vietnamese headers and rows', () => {
    const csv = buildCsvDocument(['Họ và tên', 'Điểm'], [['Nguyễn Văn A', 142.5]]);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('Họ và tên,Điểm\r\nNguyễn Văn A,142.5\r\n');
  });
});

describe('OAuth token AES-256-GCM encryption at rest', () => {
  const testKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  it('encrypts and decrypts tokens round-trip and passes through legacy plaintext', () => {
    const plain = '1//0gFakeRefreshTokenExample';
    const cipher = encryptSecretToken(plain, testKey);
    expect(cipher.startsWith('enc:v1:')).toBe(true);
    expect(cipher).not.toContain(plain);
    expect(decryptSecretToken(cipher, testKey)).toBe(plain);
    expect(decryptSecretToken('legacy-plain-token', testKey)).toBe('legacy-plain-token');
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
