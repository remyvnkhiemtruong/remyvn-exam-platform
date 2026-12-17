import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import type { Response } from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthRequest } from '../../apps/api/src/auth/auth.service';
import type { DbService } from '../../apps/api/src/common/db.service';
import { UploadController as UploadControllerClass } from '../../apps/api/src/uploads/upload.controller';
import type { Paper } from '../../packages/types/src/index';

const requireApi = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { BadRequestException, ConflictException, ForbiddenException, NotFoundException } =
  requireApi('@nestjs/common') as typeof import('@nestjs/common');

let tmpDir = '';
let prevUploadDir: string | undefined;

beforeAll(() => {
  prevUploadDir = process.env.EXAM_UPLOAD_DIR;
  tmpDir = mkdtempSync(join(tmpdir(), 'remyvn-upload-test-'));
  process.env.EXAM_UPLOAD_DIR = tmpDir;
});

afterAll(() => {
  if (prevUploadDir === undefined) {
    delete process.env.EXAM_UPLOAD_DIR;
  } else {
    process.env.EXAM_UPLOAD_DIR = prevUploadDir;
  }
  if (tmpDir) {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

function toDataUrl(mime: string, buf: Buffer): string {
  return `data:${mime};base64,${buf.toString('base64')}`;
}

function buildFtypBox(majorBrand: string, compatibleBrands: string[] = []): Buffer {
  const totalSize = 16 + compatibleBrands.length * 4;
  const buf = Buffer.alloc(totalSize);
  buf.writeUInt32BE(totalSize, 0);
  buf.write('ftyp', 4, 'ascii');
  buf.write(majorBrand, 8, 'ascii');
  buf.writeUInt32BE(0, 12);
  compatibleBrands.forEach((brand, idx) => {
    buf.write(brand, 16 + idx * 4, 'ascii');
  });
  return buf;
}

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const VALID_JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const VALID_GIF = Buffer.concat([Buffer.from('GIF89a', 'ascii'), Buffer.alloc(8, 0x01)]);
const VALID_WEBP = Buffer.concat([
  Buffer.from('RIFF', 'ascii'),
  Buffer.alloc(4, 0),
  Buffer.from('WEBP', 'ascii'),
  Buffer.alloc(8, 0),
]);
const VALID_MP3_ID3 = Buffer.concat([Buffer.from('ID3', 'ascii'), Buffer.alloc(16, 0)]);
const VALID_MP3_SYNC = Buffer.from([
  0xff, 0xfb, 0x90, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
]);
const VALID_WAV = Buffer.concat([
  Buffer.from('RIFF', 'ascii'),
  Buffer.alloc(4, 0),
  Buffer.from('WAVE', 'ascii'),
  Buffer.alloc(8, 0),
]);
const VALID_OGG = Buffer.concat([Buffer.from('OggS', 'ascii'), Buffer.alloc(16, 0)]);
const VALID_WEBM = Buffer.concat([
  Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84]),
  Buffer.from('webm', 'ascii'),
  Buffer.alloc(8, 0),
]);
const SPOOFED_MKV = Buffer.concat([
  Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x88]),
  Buffer.from('matroska', 'ascii'),
  Buffer.alloc(8, 0),
]);

function createMockDb() {
  const tx = {
    examAttempt: {
      findUnique: vi.fn().mockResolvedValue({ answers: {} }),
    },
    uploadAsset: {
      findMany: vi.fn().mockResolvedValue([]),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      create: vi.fn().mockResolvedValue({ id: 'asset-1' }),
    },
  };
  const db = {
    $transaction: vi.fn(async <T>(cb: (client: typeof tx) => Promise<T>) => cb(tx)),
    uploadAsset: {
      create: vi.fn().mockResolvedValue({ id: 'asset-1' }),
      findUnique: vi.fn().mockResolvedValue(null),
    },
    examAttempt: {
      findUnique: vi.fn().mockResolvedValue(null),
    },
    auditLog: {
      create: vi.fn().mockResolvedValue({ id: 'audit-1' }),
    },
  };
  return { db, tx };
}

function makeReq(
  opts: {
    userId?: string;
    roles?: string[];
    method?: string;
    range?: string;
  } = {},
): AuthRequest {
  return {
    user: {
      id: opts.userId ?? 'adm-1',
      roles: opts.roles ?? ['ADMIN'],
    },
    method: opts.method ?? 'GET',
    headers: opts.range !== undefined ? { range: opts.range } : {},
  } as unknown as AuthRequest;
}

class MockHttpResponse extends Writable {
  statusCode = 200;
  headersSent = false;
  readonly headers = new Map<string, string>();
  readonly chunks: Buffer[] = [];
  writeCalls = 0;
  readonly finished: Promise<void>;

  constructor() {
    super();
    this.finished = new Promise<void>((resolve, reject) => {
      this.once('finish', () => resolve());
      this.once('error', reject);
    });
  }

  status(code: number): this {
    this.statusCode = code;
    return this;
  }

  setHeader(name: string, value: string): this {
    this.headers.set(name.toLowerCase(), value);
    return this;
  }

  override _write(
    chunk: Buffer | string,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    this.headersSent = true;
    this.writeCalls++;
    this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    callback();
  }

  body(): Buffer {
    return Buffer.concat(this.chunks);
  }
}

describe('UploadController magic-byte verification (images & audio)', () => {
  it('accepts valid PNG, JPEG, WEBP, and GIF images and persists files in isolated EXAM_UPLOAD_DIR', async () => {
    const { db } = createMockDb();
    const ctrl = new UploadControllerClass(db as unknown as DbService);
    const req = makeReq({ userId: 'adm-1', roles: ['ADMIN'] });

    const cases = [
      { mime: 'image/png', buf: VALID_PNG, ext: 'png', canonicalMime: 'image/png' },
      { mime: 'image/jpeg', buf: VALID_JPG, ext: 'jpg', canonicalMime: 'image/jpeg' },
      { mime: 'image/webp', buf: VALID_WEBP, ext: 'webp', canonicalMime: 'image/webp' },
      { mime: 'image/gif', buf: VALID_GIF, ext: 'gif', canonicalMime: 'image/gif' },
    ];

    for (const tc of cases) {
      const res = await ctrl.uploadImage(req, { dataUrl: toDataUrl(tc.mime, tc.buf) });
      expect(res.mime).toBe(tc.canonicalMime);
      expect(res.filename.endsWith(`.${tc.ext}`)).toBe(true);
      expect(res.size).toBe(tc.buf.length);
      expect(res.url).toBe(`/api/v1/uploads/${res.filename}`);

      const storedPath = join(tmpDir, res.filename);
      expect(existsSync(storedPath)).toBe(true);
      expect(readFileSync(storedPath).equals(tc.buf)).toBe(true);
    }
  });

  it('accepts valid MP3 (ID3 & frame sync), WAV, OGG, WebM (EBML+webm), and MP4 (isom, Safari ftypiso5, and compatible_brands)', async () => {
    const { db } = createMockDb();
    const ctrl = new UploadControllerClass(db as unknown as DbService);
    const req = makeReq({ userId: 'adm-1', roles: ['ADMIN'] });

    const mp4Isom = buildFtypBox('isom', ['isom', 'mp42']);
    const mp4SafariIso5 = buildFtypBox('iso5', ['iso6', 'mp41']);
    const mp4CompatBrandOnly = buildFtypBox('XXXX', ['YYYY', 'iso5']);

    const cases = [
      { mime: 'audio/mpeg', buf: VALID_MP3_ID3, ext: 'mp3', canonicalMime: 'audio/mpeg' },
      { mime: 'audio/mp3', buf: VALID_MP3_SYNC, ext: 'mp3', canonicalMime: 'audio/mpeg' },
      { mime: 'audio/wav', buf: VALID_WAV, ext: 'wav', canonicalMime: 'audio/wav' },
      { mime: 'audio/ogg', buf: VALID_OGG, ext: 'ogg', canonicalMime: 'audio/ogg' },
      {
        mime: 'audio/webm;codecs=opus',
        buf: VALID_WEBM,
        ext: 'webm',
        canonicalMime: 'audio/webm',
      },
      { mime: 'audio/mp4', buf: mp4Isom, ext: 'm4a', canonicalMime: 'audio/mp4' },
      { mime: 'audio/mp4', buf: mp4SafariIso5, ext: 'm4a', canonicalMime: 'audio/mp4' },
      { mime: 'audio/x-m4a', buf: mp4CompatBrandOnly, ext: 'm4a', canonicalMime: 'audio/mp4' },
    ];

    for (const tc of cases) {
      const res = await ctrl.uploadAdminAudio(req, { dataUrl: toDataUrl(tc.mime, tc.buf) });
      expect(res.mime).toBe(tc.canonicalMime);
      expect(res.filename.endsWith(`.${tc.ext}`)).toBe(true);
      expect(existsSync(join(tmpDir, res.filename))).toBe(true);
    }
  });

  it('rejects spoofed MIME headers and invalid magic bytes (PNG-as-JPEG, MKV-as-WebM, random/unknown-brand MP4, WAV-as-OGG)', async () => {
    const { db } = createMockDb();
    const ctrl = new UploadControllerClass(db as unknown as DbService);
    const req = makeReq({ userId: 'adm-1', roles: ['ADMIN'] });

    // PNG bytes claimed as JPEG
    await expect(
      ctrl.uploadImage(req, { dataUrl: toDataUrl('image/jpeg', VALID_PNG) }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Random HTML bytes claimed as PNG
    await expect(
      ctrl.uploadImage(req, {
        dataUrl: toDataUrl('image/png', Buffer.from('<html><script>alert(1)</script></html>')),
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // MKV (EBML + 'matroska', missing 'webm') claimed as audio/webm
    await expect(
      ctrl.uploadAdminAudio(req, { dataUrl: toDataUrl('audio/webm', SPOOFED_MKV) }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Random bytes claimed as audio/mp4
    await expect(
      ctrl.uploadAdminAudio(req, {
        dataUrl: toDataUrl('audio/mp4', Buffer.from('random-non-mp4-payload-bytes')),
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // ftyp box with disallowed major & compatible brands claimed as audio/mp4
    await expect(
      ctrl.uploadAdminAudio(req, {
        dataUrl: toDataUrl('audio/mp4', buildFtypBox('XXXX', ['YYYY', 'ZZZZ'])),
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // WAV bytes claimed as audio/ogg
    await expect(
      ctrl.uploadAdminAudio(req, { dataUrl: toDataUrl('audio/ogg', VALID_WAV) }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(db.uploadAsset.create).not.toHaveBeenCalled();
  });
});

describe('UploadController.uploadSpeakingAudio', () => {
  const ATTEMPT_ID = '11111111-1111-4111-8111-111111111111';
  const SPEAKING_PAPER: Paper = {
    sections: [{ id: 1, title: 'Speaking', instruction: '', maxPoints: 30 }],
    passages: [],
    questions: [
      {
        id: 'q-speak-1',
        number: 1,
        section: 1,
        kind: 'ESSAY',
        prompt: { text: 'Speak for 60 seconds.' },
        input: { kind: 'AUDIO', maxLength: 500 },
        maxPoints: 20,
      },
      {
        id: 'q-text-2',
        number: 2,
        section: 1,
        kind: 'ESSAY',
        prompt: { text: 'Write an essay.' },
        input: { kind: 'TEXT', maxLength: 5000 },
        maxPoints: 10,
      },
      {
        id: 'q-sc-3',
        number: 3,
        section: 1,
        kind: 'SINGLE_CHOICE',
        prompt: { text: 'Pick one.' },
        options: [
          { id: 'A', content: { text: 'A' } },
          { id: 'B', content: { text: 'B' } },
        ],
        maxPoints: 1,
      },
    ],
  };

  function makeInProgressAttempt(overrides: Record<string, unknown> = {}) {
    return {
      id: ATTEMPT_ID,
      userId: 'stu-1',
      status: 'IN_PROGRESS',
      deadline: new Date('2026-12-17T10:00:00.000Z'),
      hardDeadline: null,
      phase: null,
      answers: {},
      version: { paper: SPEAKING_PAPER },
      ...overrides,
    };
  }

  it('requires attemptId and questionId for STUDENT and enforces ownership, existence, expiry (+3s grace), and AUDIO question kind', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-17T09:59:00.000Z'));

    const { db } = createMockDb();
    const ctrl = new UploadControllerClass(db as unknown as DbService);
    const stuReq = makeReq({ userId: 'stu-1', roles: ['STUDENT'] });
    const audioDataUrl = toDataUrl('audio/webm', VALID_WEBM);

    // Missing attemptId or questionId -> 400
    await expect(
      ctrl.uploadSpeakingAudio(stuReq, { dataUrl: audioDataUrl }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      ctrl.uploadSpeakingAudio(stuReq, { dataUrl: audioDataUrl, attemptId: ATTEMPT_ID }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Non-existent attempt -> 404
    db.examAttempt.findUnique.mockResolvedValueOnce(null);
    await expect(
      ctrl.uploadSpeakingAudio(stuReq, {
        dataUrl: audioDataUrl,
        attemptId: ATTEMPT_ID,
        questionId: 'q-speak-1',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    // Wrong owner -> 403
    db.examAttempt.findUnique.mockResolvedValueOnce(makeInProgressAttempt({ userId: 'stu-other' }));
    await expect(
      ctrl.uploadSpeakingAudio(stuReq, {
        dataUrl: audioDataUrl,
        attemptId: ATTEMPT_ID,
        questionId: 'q-speak-1',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Finished attempt -> 403
    db.examAttempt.findUnique.mockResolvedValueOnce(makeInProgressAttempt({ status: 'SUBMITTED' }));
    await expect(
      ctrl.uploadSpeakingAudio(stuReq, {
        dataUrl: audioDataUrl,
        attemptId: ATTEMPT_ID,
        questionId: 'q-speak-1',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Non-AUDIO question (ESSAY TEXT and SINGLE_CHOICE and unknown) -> 400
    for (const qId of ['q-text-2', 'q-sc-3', 'q-nonexistent']) {
      db.examAttempt.findUnique.mockResolvedValueOnce(makeInProgressAttempt());
      await expect(
        ctrl.uploadSpeakingAudio(stuReq, {
          dataUrl: audioDataUrl,
          attemptId: ATTEMPT_ID,
          questionId: qId,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }

    // Expired beyond 3s grace (deadline 10:00:00, now 10:00:03.001) -> 409 Conflict
    vi.setSystemTime(new Date('2026-12-17T10:00:03.001Z'));
    db.examAttempt.findUnique.mockResolvedValueOnce(makeInProgressAttempt());
    await expect(
      ctrl.uploadSpeakingAudio(stuReq, {
        dataUrl: audioDataUrl,
        attemptId: ATTEMPT_ID,
        questionId: 'q-speak-1',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    // Within 3s grace (deadline 10:00:00, now 10:00:02.500) -> succeeds!
    vi.setSystemTime(new Date('2026-12-17T10:00:02.500Z'));
    db.examAttempt.findUnique.mockResolvedValueOnce(makeInProgressAttempt());
    const okWithinGrace = await ctrl.uploadSpeakingAudio(stuReq, {
      dataUrl: audioDataUrl,
      attemptId: ATTEMPT_ID,
      questionId: 'q-speak-1',
    });
    expect(okWithinGrace.filename.endsWith('.webm')).toBe(true);
    expect(existsSync(join(tmpDir, okWithinGrace.filename))).toBe(true);
  });

  it('protects currently-referenced audio file in attempt.answers from unlink while pruning unreferenced orphans', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-17T09:50:00.000Z'));

    const referencedFile = '22222222-2222-4222-8222-222222222222.webm';
    const orphanFile = '33333333-3333-4333-8333-333333333333.webm';
    writeFileSync(join(tmpDir, referencedFile), VALID_WEBM);
    writeFileSync(join(tmpDir, orphanFile), VALID_WEBM);

    const { db, tx } = createMockDb();
    const ctrl = new UploadControllerClass(db as unknown as DbService);
    const stuReq = makeReq({ userId: 'stu-1', roles: ['STUDENT'] });

    const savedAnswers = {
      'q-speak-1': {
        value: `/api/v1/uploads/${referencedFile}`,
        updatedAt: '2026-12-17T09:49:00Z',
      },
    };
    db.examAttempt.findUnique.mockResolvedValueOnce(
      makeInProgressAttempt({ answers: savedAnswers }),
    );
    tx.examAttempt.findUnique.mockResolvedValueOnce({ answers: savedAnswers });
    tx.uploadAsset.findMany.mockResolvedValueOnce([
      { id: 'asset-ref', filename: referencedFile },
      { id: 'asset-orphan', filename: orphanFile },
    ]);

    const res = await ctrl.uploadSpeakingAudio(stuReq, {
      dataUrl: toDataUrl('audio/webm', VALID_WEBM),
      attemptId: ATTEMPT_ID,
      questionId: 'q-speak-1',
    });

    // Orphan deleted from DB and unlinked from disk; referenced file preserved!
    expect(tx.uploadAsset.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['asset-orphan'] } },
    });
    expect(existsSync(join(tmpDir, orphanFile))).toBe(false);
    expect(existsSync(join(tmpDir, referencedFile))).toBe(true);
    expect(existsSync(join(tmpDir, res.filename))).toBe(true);
  });
});

describe('UploadController.serveFile security & RFC 9110 Range matrix', () => {
  const SPEAKING_FILE = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.wav';
  const PAYLOAD = Buffer.from('0123456789', 'ascii'); // 10 bytes

  beforeEach(() => {
    writeFileSync(join(tmpDir, SPEAKING_FILE), PAYLOAD);
  });

  it('rejects path traversal and unsafe filenames with 404 without touching DB or fs', async () => {
    const { db } = createMockDb();
    const ctrl = new UploadControllerClass(db as unknown as DbService);
    const req = makeReq({ userId: 'stu-1', roles: ['STUDENT'] });

    for (const badName of [
      '../secret.txt',
      '../../etc/passwd',
      'not-a-uuid.png',
      'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.exe',
      'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.svg',
    ]) {
      const res = new MockHttpResponse();
      await expect(ctrl.serveFile(badName, req, res as unknown as Response)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    }
    expect(db.uploadAsset.findUnique).not.toHaveBeenCalled();
  });

  it('enforces SPEAKING_SUBMISSION isolation (404 to other student, 200 to owner and staff)', async () => {
    const { db } = createMockDb();
    const ctrl = new UploadControllerClass(db as unknown as DbService);
    db.uploadAsset.findUnique.mockResolvedValue({
      ownerId: 'stu-owner',
      scope: 'SPEAKING_SUBMISSION',
    });

    // Different student -> 404
    const intruderRes = new MockHttpResponse();
    await expect(
      ctrl.serveFile(
        SPEAKING_FILE,
        makeReq({ userId: 'stu-other', roles: ['STUDENT'] }),
        intruderRes as unknown as Response,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    // Owner student -> 200
    const ownerRes = new MockHttpResponse();
    await ctrl.serveFile(
      SPEAKING_FILE,
      makeReq({ userId: 'stu-owner', roles: ['STUDENT'] }),
      ownerRes as unknown as Response,
    );
    await ownerRes.finished;
    expect(ownerRes.statusCode).toBe(200);
    expect(ownerRes.body().toString('ascii')).toBe('0123456789');
    expect(ownerRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(ownerRes.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");

    // Staff (TEACHER and ADMIN) -> 200
    for (const roles of [['TEACHER'], ['ADMIN']]) {
      const staffRes = new MockHttpResponse();
      await ctrl.serveFile(
        SPEAKING_FILE,
        makeReq({ userId: 'staff-1', roles }),
        staffRes as unknown as Response,
      );
      await staffRes.finished;
      expect(staffRes.statusCode).toBe(200);
      expect(staffRes.body().toString('ascii')).toBe('0123456789');
    }
  });

  it('handles full RFC 9110 Range matrix (200, 206 bounded/open/suffix, 416 malformed/zero/OOB, and HEAD without body)', async () => {
    const { db } = createMockDb();
    const ctrl = new UploadControllerClass(db as unknown as DbService);
    db.uploadAsset.findUnique.mockResolvedValue({
      ownerId: 'adm-1',
      scope: 'EXAM_MEDIA',
    });

    const run = async (opts: { method?: string; range?: string } = {}) => {
      const res = new MockHttpResponse();
      await ctrl.serveFile(
        SPEAKING_FILE,
        makeReq({ userId: 'stu-1', roles: ['STUDENT'], ...opts }),
        res as unknown as Response,
      );
      await res.finished;
      return res;
    };

    // 200 full GET
    const full = await run();
    expect(full.statusCode).toBe(200);
    expect(full.headers.get('content-type')).toBe('audio/wav');
    expect(full.headers.get('accept-ranges')).toBe('bytes');
    expect(full.headers.get('content-length')).toBe('10');
    expect(full.body().toString('ascii')).toBe('0123456789');

    // 206 bounded bytes=0-3
    const bounded = await run({ range: 'bytes=0-3' });
    expect(bounded.statusCode).toBe(206);
    expect(bounded.headers.get('content-range')).toBe('bytes 0-3/10');
    expect(bounded.headers.get('content-length')).toBe('4');
    expect(bounded.body().toString('ascii')).toBe('0123');

    // 206 open-ended bytes=4-
    const open = await run({ range: 'bytes=4-' });
    expect(open.statusCode).toBe(206);
    expect(open.headers.get('content-range')).toBe('bytes 4-9/10');
    expect(open.headers.get('content-length')).toBe('6');
    expect(open.body().toString('ascii')).toBe('456789');

    // 206 suffix bytes=-4
    const suffix = await run({ range: 'bytes=-4' });
    expect(suffix.statusCode).toBe(206);
    expect(suffix.headers.get('content-range')).toBe('bytes 6-9/10');
    expect(suffix.headers.get('content-length')).toBe('4');
    expect(suffix.body().toString('ascii')).toBe('6789');

    // 416 empty range bytes=-
    const emptyRange = await run({ range: 'bytes=-' });
    expect(emptyRange.statusCode).toBe(416);
    expect(emptyRange.headers.get('content-range')).toBe('bytes */10');
    expect(emptyRange.body().length).toBe(0);

    // 416 zero suffix bytes=-0
    const zeroSuffix = await run({ range: 'bytes=-0' });
    expect(zeroSuffix.statusCode).toBe(416);
    expect(zeroSuffix.headers.get('content-range')).toBe('bytes */10');
    expect(zeroSuffix.body().length).toBe(0);

    // 416 out-of-bounds bytes=10-15 and inverted bytes=5-3
    const oob = await run({ range: 'bytes=10-15' });
    expect(oob.statusCode).toBe(416);
    expect(oob.headers.get('content-range')).toBe('bytes */10');
    expect(oob.body().length).toBe(0);

    const inverted = await run({ range: 'bytes=5-3' });
    expect(inverted.statusCode).toBe(416);
    expect(inverted.headers.get('content-range')).toBe('bytes */10');
    expect(inverted.body().length).toBe(0);

    // HEAD full -> 200 with headers and zero streamed bytes
    const headFull = await run({ method: 'HEAD' });
    expect(headFull.statusCode).toBe(200);
    expect(headFull.headers.get('content-length')).toBe('10');
    expect(headFull.headers.get('content-type')).toBe('audio/wav');
    expect(headFull.writeCalls).toBe(0);
    expect(headFull.body().length).toBe(0);

    // HEAD with Range -> 206 with Content-Range/Content-Length and zero streamed bytes
    const headRange = await run({ method: 'HEAD', range: 'bytes=0-3' });
    expect(headRange.statusCode).toBe(206);
    expect(headRange.headers.get('content-range')).toBe('bytes 0-3/10');
    expect(headRange.headers.get('content-length')).toBe('4');
    expect(headRange.writeCalls).toBe(0);
    expect(headRange.body().length).toBe(0);
  });
});
