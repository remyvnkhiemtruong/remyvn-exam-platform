import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  NotFoundException,
  Optional,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { randomUUID } from 'node:crypto';
import { createReadStream, type Stats } from 'node:fs';
import { mkdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { Throttle } from '@nestjs/throttler';
import { AdminGuard } from '../admin/admin.guard.ts';
import { AuthGuard } from '../auth/auth.guard.ts';
import type { AuthRequest } from '../auth/auth.service.ts';
import { DbService } from '../common/db.service.ts';
import { SecurityPolicyService } from '../security/security-policy.service.ts';
import { selectedPaper } from '../../../../packages/exam-core/src/sections.ts';
import type { AnswerMap, Paper, SectionPhase } from '../../../../packages/types/src/index.ts';

const ALLOWED_MP4_BRANDS = new Set([
  'M4A ',
  'mp42',
  'isom',
  'iso2',
  'iso5',
  'iso6',
  'mp4a',
  'qt  ',
  'dash',
  'M4B ',
  'mp41',
]);
const WEBM_MARKER = Buffer.from('webm', 'ascii');

function detectImageType(buf: Buffer): 'png' | 'jpg' | 'gif' | 'webp' | null {
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'jpg';
  }
  if (buf.length >= 6) {
    const hdr = buf.subarray(0, 6).toString('ascii');
    if (hdr === 'GIF87a' || hdr === 'GIF89a') return 'gif';
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

function detectAudioType(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WAVE'
  ) {
    return 'wav';
  }
  if (buf.subarray(0, 4).toString('ascii') === 'OggS') return 'ogg';
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    const head = buf.subarray(0, Math.min(buf.length, 64));
    return head.includes(WEBM_MARKER) ? 'webm' : null;
  }
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const majorBrand = buf.subarray(8, 12).toString('ascii');
    if (ALLOWED_MP4_BRANDS.has(majorBrand)) return 'm4a';
    const boxSize = buf.readUInt32BE(0);
    const boxEnd = Math.min(boxSize, buf.length, 64);
    for (let offset = 16; offset + 4 <= boxEnd; offset += 4) {
      const compatBrand = buf.subarray(offset, offset + 4).toString('ascii');
      if (ALLOWED_MP4_BRANDS.has(compatBrand)) return 'm4a';
    }
    return null;
  }
  if (
    buf.subarray(0, 3).toString('ascii') === 'ID3' ||
    (buf[0] === 0xff &&
      (buf[1]! & 0xe0) === 0xe0 &&
      (buf[1]! & 0x18) !== 0x08 &&
      (buf[1]! & 0x06) !== 0x00)
  ) {
    return 'mp3';
  }
  return null;
}

const getUploadDir = () => process.env.EXAM_UPLOAD_DIR || '/tmp/exam-uploads';
const MAX_BYTES = 5 * 1024 * 1024; // 5 MB images
const MAX_AUDIO_BYTES = 12 * 1024 * 1024; // 12 MB audio
const MAX_AUDIO_DATA_URL_CHARS = 17_500_000; // Fits 12 MB raw audio + base64 overhead + header

const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

const AUDIO_MIME_TO_EXT: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/ogg': 'ogg',
  'audio/webm': 'webm',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
};

const EXT_TO_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  webm: 'audio/webm',
  m4a: 'audio/mp4',
};

const SAFE_FILENAME = /^[0-9a-f-]{36}\.(png|jpg|jpeg|webp|gif|mp3|wav|ogg|webm|m4a)$/;

@ApiTags('Uploads')
@Controller()
export class UploadController {
  constructor(
    @Inject(DbService) private db: DbService,
    @Optional() @Inject(SecurityPolicyService) private securityPolicy?: SecurityPolicyService,
  ) {}

  @ApiCookieAuth('exam_session')
  @UseGuards(AdminGuard)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('admin/uploads/image')
  async uploadImage(@Req() req: AuthRequest, @Body() body: unknown) {
    const input = z
      .object({
        dataUrl: z.string().min(20).max(8_000_000),
      })
      .strict()
      .parse(body);

    const match = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(
      input.dataUrl.trim(),
    );
    if (!match) {
      throw new BadRequestException(
        'Định dạng ảnh không hợp lệ. Chỉ hỗ trợ PNG, JPG, WEBP, GIF.',
      );
    }
    const mime = match[1]!;
    const ext = MIME_TO_EXT[mime];
    if (!ext) throw new BadRequestException('Loại ảnh không được hỗ trợ.');

    const buffer = Buffer.from(match[2]!, 'base64');
    if (buffer.length === 0 || buffer.length > MAX_BYTES) {
      throw new BadRequestException('Kích thước ảnh phải từ 1 byte đến 5 MB.');
    }
    const detected = detectImageType(buffer);
    if (!detected || detected !== ext) {
      throw new BadRequestException(
        'Nội dung tệp ảnh không khớp với định dạng khai báo (PNG, JPG, WEBP, GIF).',
      );
    }

    const uploadDir = getUploadDir();
    await mkdir(uploadDir, { recursive: true, mode: 0o750 });
    const filename = `${randomUUID()}.${ext}`;
    const filePath = join(uploadDir, filename);
    const canonicalMime = EXT_TO_MIME[ext] ?? mime;
    await writeFile(filePath, buffer);

    try {
      await this.db.uploadAsset.create({
        data: {
          filename,
          ownerId: req.user.id,
          scope: 'EXAM_MEDIA',
          mime: canonicalMime,
          sizeBytes: buffer.length,
        },
      });
    } catch (err) {
      await unlink(filePath).catch(() => {});
      throw err;
    }

    await this.db.auditLog
      .create({
        data: {
          userId: req.user.id,
          event: 'ADMIN_IMAGE_UPLOADED',
          resourceId: filename,
          metadata: { size: buffer.length, mime: canonicalMime },
        },
      })
      .catch(() => {});

    return {
      url: `/api/v1/uploads/${filename}`,
      filename,
      size: buffer.length,
      mime: canonicalMime,
    };
  }

  private async persistAudioDataUrl(params: {
    userId: string;
    dataUrl: string;
    eventName: string;
    scope: 'EXAM_MEDIA' | 'SPEAKING_SUBMISSION';
    attemptId?: string;
    questionId?: string;
    preservedFilename?: string;
  }) {
    const trimmed = params.dataUrl.trim();
    const commaIdx = trimmed.indexOf(',');
    if (commaIdx <= 0 || commaIdx > 256) {
      throw new BadRequestException(
        'Định dạng âm thanh không hợp lệ. Chỉ hỗ trợ MP3, WAV, OGG, WEBM, M4A.',
      );
    }
    const header = trimmed.slice(0, commaIdx);
    const payload = trimmed.slice(commaIdx + 1);
    const headerMatch =
      /^data:(audio\/(?:mpeg|mp3|wav|x-wav|ogg|webm|mp4|x-m4a))(?:\s*;\s*[a-zA-Z0-9.+-]+=(?:"[^";,]*"|[^;\s,]+))*\s*;\s*base64$/i.exec(
        header,
      );
    if (!headerMatch || !payload || !/^[A-Za-z0-9+/=]+$/.test(payload)) {
      throw new BadRequestException(
        'Định dạng âm thanh không hợp lệ. Chỉ hỗ trợ MP3, WAV, OGG, WEBM, M4A.',
      );
    }
    const mime = headerMatch[1]!.toLowerCase();
    const ext = AUDIO_MIME_TO_EXT[mime];
    if (!ext) throw new BadRequestException('Loại âm thanh không được hỗ trợ.');
    const buffer = Buffer.from(payload, 'base64');
    if (buffer.length === 0 || buffer.length > MAX_AUDIO_BYTES) {
      throw new BadRequestException('Kích thước tệp âm thanh phải từ 1 byte đến 12 MB.');
    }
    const detected = detectAudioType(buffer);
    if (!detected || detected !== ext) {
      throw new BadRequestException('Nội dung tệp âm thanh không khớp với định dạng khai báo.');
    }

    const uploadDir = getUploadDir();
    await mkdir(uploadDir, { recursive: true, mode: 0o750 });
    const filename = `${randomUUID()}.${ext}`;
    const filePath = join(uploadDir, filename);
    const canonicalMime = EXT_TO_MIME[ext] ?? mime;
    await writeFile(filePath, buffer);

    let replacedFilenames: string[] = [];
    try {
      if (params.scope === 'SPEAKING_SUBMISSION' && params.attemptId && params.questionId) {
        replacedFilenames = await this.db.$transaction(async (tx) => {
          const liveAttempt = await tx.examAttempt.findUnique({
            where: { id: params.attemptId },
            select: { answers: true },
          });
          const liveAnswers = (liveAttempt?.answers ?? {}) as unknown as AnswerMap;
          const referencedValue = liveAnswers[params.questionId!]?.value;
          const referencedUrl = typeof referencedValue === 'string' ? referencedValue.trim() : '';

          const prior = await tx.uploadAsset.findMany({
            where: {
              scope: 'SPEAKING_SUBMISSION',
              ownerId: params.userId,
              attemptId: params.attemptId,
              questionId: params.questionId,
            },
            select: { id: true, filename: true },
          });
          const removable = prior.filter(
            (p) =>
              `/api/v1/uploads/${p.filename}` !== referencedUrl &&
              p.filename !== params.preservedFilename,
          );
          if (removable.length > 0) {
            await tx.uploadAsset.deleteMany({
              where: { id: { in: removable.map((p) => p.id) } },
            });
          }
          await tx.uploadAsset.create({
            data: {
              filename,
              ownerId: params.userId,
              scope: 'SPEAKING_SUBMISSION',
              attemptId: params.attemptId,
              questionId: params.questionId,
              mime: canonicalMime,
              sizeBytes: buffer.length,
            },
          });
          return removable.map((p) => p.filename);
        });
      } else {
        await this.db.uploadAsset.create({
          data: {
            filename,
            ownerId: params.userId,
            scope: params.scope,
            attemptId: params.attemptId ?? null,
            questionId: params.questionId ?? null,
            mime: canonicalMime,
            sizeBytes: buffer.length,
          },
        });
      }
    } catch (err) {
      await unlink(filePath).catch(() => {});
      throw err;
    }

    for (const oldFilename of replacedFilenames) {
      if (SAFE_FILENAME.test(oldFilename)) {
        await unlink(join(uploadDir, oldFilename)).catch(() => {});
      }
    }

    await this.db.auditLog
      .create({
        data: {
          userId: params.userId,
          event: params.eventName,
          resourceId: filename,
          metadata: {
            size: buffer.length,
            mime: canonicalMime,
            ...(params.attemptId ? { attemptId: params.attemptId } : {}),
            ...(params.questionId ? { questionId: params.questionId } : {}),
          },
        },
      })
      .catch(() => {});

    return {
      url: `/api/v1/uploads/${filename}`,
      filename,
      size: buffer.length,
      mime: canonicalMime,
    };
  }

  @ApiCookieAuth('exam_session')
  @UseGuards(AdminGuard)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('admin/uploads/audio')
  async uploadAdminAudio(@Req() req: AuthRequest, @Body() body: unknown) {
    const input = z
      .object({ dataUrl: z.string().min(20).max(MAX_AUDIO_DATA_URL_CHARS) })
      .strict()
      .parse(body);
    return this.persistAudioDataUrl({
      userId: req.user.id,
      dataUrl: input.dataUrl,
      eventName: 'ADMIN_AUDIO_UPLOADED',
      scope: 'EXAM_MEDIA',
    });
  }

  @ApiCookieAuth('exam_session')
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('uploads/speaking-audio')
  async uploadSpeakingAudio(@Req() req: AuthRequest, @Body() body: unknown) {
    const input = z
      .object({
        dataUrl: z.string().min(20).max(MAX_AUDIO_DATA_URL_CHARS),
        attemptId: z.string().uuid('Mã bài làm không hợp lệ.').optional(),
        questionId: z.string().trim().min(1).max(120).optional(),
      })
      .strict()
      .parse(body);

    const isStaff = req.user.roles.includes('ADMIN') || req.user.roles.includes('TEACHER');
    if (!isStaff && (!input.attemptId || !input.questionId)) {
      throw new BadRequestException('Thiếu thông tin bài làm hoặc câu hỏi cho tệp ghi âm.');
    }

    let preservedFilename: string | undefined;
    if (input.attemptId) {
      const attempt = await this.db.examAttempt.findUnique({
        where: { id: input.attemptId },
        select: {
          id: true,
          userId: true,
          status: true,
          isPreview: true,
          boundSessionId: true,
          controlVersion: true,
          transferCount: true,
          deadline: true,
          hardDeadline: true,
          phase: true,
          answers: true,
          version: { select: { paper: true } },
        },
      });
      if (!attempt) {
        throw new NotFoundException('Không tìm thấy bài làm tương ứng.');
      }
      if (attempt.userId !== req.user.id) {
        throw new ForbiddenException('Bạn không có quyền tải tệp ghi âm cho bài làm này.');
      }
      if (attempt.status !== 'IN_PROGRESS') {
        throw new ForbiddenException('Bài làm đã kết thúc, không thể tải thêm tệp ghi âm.');
      }
      if (!isStaff && !attempt.isPreview && this.securityPolicy?.isExamLockEnabled()) {
        const rawVer = req.header('x-attempt-control-version');
        const parsedVer =
          rawVer !== undefined && rawVer.trim() !== '' ? Number(rawVer.trim()) : undefined;
        const versionMismatch =
          parsedVer !== undefined &&
          (!Number.isInteger(parsedVer) || parsedVer !== attempt.controlVersion);
        const sessionMismatch =
          Boolean(attempt.boundSessionId) &&
          Boolean(req.sessionId) &&
          attempt.boundSessionId !== req.sessionId;
        if (sessionMismatch || versionMismatch) {
          const isTransferred =
            attempt.transferCount > 0 ||
            (parsedVer !== undefined && Number.isInteger(parsedVer) && parsedVer < attempt.controlVersion);
          throw new ConflictException({
            code: isTransferred ? 'ATTEMPT_CONTROL_TRANSFERRED' : 'ATTEMPT_LOCKED_OTHER_DEVICE',
            message: isTransferred
              ? 'Quyền làm bài đã được chuyển sang thiết bị hoặc phiên khác. Không thể tải tệp ghi âm từ máy này.'
              : 'Lượt thi này đang được mở trên thiết bị hoặc phiên khác.',
            details: { attemptId: attempt.id, controlVersion: attempt.controlVersion },
          });
        }
      }
      if (!isStaff) {
        const eff = attempt.hardDeadline
          ? Math.min(attempt.deadline.getTime(), attempt.hardDeadline.getTime())
          : attempt.deadline.getTime();
        if (Date.now() > eff + 3_000) {
          throw new ConflictException('Đã hết thời gian làm bài.');
        }
        const fullPaper = attempt.version.paper as unknown as Paper;
        const phase = attempt.phase as unknown as SectionPhase | null;
        const activePaper = phase ? selectedPaper(fullPaper, phase) : fullPaper;
        const question = activePaper.questions.find((q) => q.id === input.questionId);
        if (!question || question.kind !== 'ESSAY' || question.input?.kind !== 'AUDIO') {
          throw new BadRequestException('Câu hỏi không hợp lệ hoặc không hỗ trợ ghi âm.');
        }
      }
      if (input.questionId) {
        const answers = (attempt.answers ?? {}) as unknown as AnswerMap;
        const savedVal = answers[input.questionId]?.value;
        const prefix = '/api/v1/uploads/';
        if (typeof savedVal === 'string') {
          const trimmedVal = savedVal.trim();
          if (trimmedVal.startsWith(prefix)) {
            const candidate = trimmedVal.slice(prefix.length);
            if (SAFE_FILENAME.test(candidate)) {
              preservedFilename = candidate;
            }
          }
        }
      }
    }

    return this.persistAudioDataUrl({
      userId: req.user.id,
      dataUrl: input.dataUrl,
      eventName: 'STUDENT_SPEAKING_AUDIO_UPLOADED',
      scope: 'SPEAKING_SUBMISSION',
      attemptId: input.attemptId,
      questionId: input.questionId,
      preservedFilename,
    });
  }

  @ApiCookieAuth('exam_session')
  @UseGuards(AuthGuard)
  @Get('uploads/:filename')
  async serveFile(
    @Param('filename') filename: string,
    @Req() req: AuthRequest,
    @Res() res: Response,
  ) {
    if (!SAFE_FILENAME.test(filename)) {
      throw new NotFoundException('Không tìm thấy tệp.');
    }
    const asset = await this.db.uploadAsset.findUnique({
      where: { filename },
      select: { ownerId: true, scope: true },
    });
    if (asset && asset.scope === 'SPEAKING_SUBMISSION') {
      const isStaff = req.user.roles.includes('ADMIN') || req.user.roles.includes('TEACHER');
      if (asset.ownerId !== req.user.id && !isStaff) {
        throw new NotFoundException('Không tìm thấy tệp.');
      }
    }

    const filePath = join(getUploadDir(), filename);
    const ext = filename.split('.').pop() ?? 'png';
    const mime = EXT_TO_MIME[ext] ?? 'application/octet-stream';

    let info: Stats;
    try {
      info = await stat(filePath);
    } catch {
      throw new NotFoundException('Không tìm thấy tệp.');
    }
    if (!info.isFile()) {
      throw new NotFoundException('Không tìm thấy tệp.');
    }

    res.setHeader('Content-Type', mime);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'private, max-age=3600');

    const rangeHeader = req.headers.range;
    if (typeof rangeHeader === 'string') {
      const rangeMatch = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      if (rangeMatch) {
        const startRaw = rangeMatch[1]!;
        const endRaw = rangeMatch[2]!;
        if ((!startRaw && !endRaw) || info.size === 0) {
          res.status(416).setHeader('Content-Range', `bytes */${info.size}`).end();
          return;
        }
        let start: number;
        let end: number;
        if (!startRaw) {
          const suffix = Number(endRaw);
          if (!Number.isSafeInteger(suffix) || suffix <= 0) {
            res.status(416).setHeader('Content-Range', `bytes */${info.size}`).end();
            return;
          }
          start = Math.max(0, info.size - suffix);
          end = info.size - 1;
        } else {
          start = Number(startRaw);
          const parsedEnd = endRaw ? Number(endRaw) : info.size - 1;
          if (
            !Number.isSafeInteger(start) ||
            !Number.isSafeInteger(parsedEnd) ||
            start < 0 ||
            start >= info.size ||
            parsedEnd < start
          ) {
            res.status(416).setHeader('Content-Range', `bytes */${info.size}`).end();
            return;
          }
          end = Math.min(parsedEnd, info.size - 1);
        }
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${info.size}`);
        res.setHeader('Content-Length', String(end - start + 1));
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        const stream = createReadStream(filePath, { start, end });
        res.on('close', () => {
          if (!stream.destroyed) stream.destroy();
        });
        stream.on('error', () => {
          if (!res.headersSent) res.status(404).end();
          else res.end();
        });
        stream.pipe(res);
        return;
      }
    }

    res.setHeader('Content-Length', String(info.size));
    if (req.method === 'HEAD') {
      res.status(200).end();
      return;
    }
    const stream = createReadStream(filePath);
    res.on('close', () => {
      if (!stream.destroyed) stream.destroy();
    });
    stream.on('error', () => {
      if (!res.headersSent) res.status(404).end();
      else res.end();
    });
    stream.pipe(res);
  }
}
