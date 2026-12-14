import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { Throttle } from '@nestjs/throttler';
import { AdminGuard } from '../admin/admin.guard.ts';
import { AuthGuard } from '../auth/auth.guard.ts';
import type { AuthRequest } from '../auth/auth.service.ts';
import { DbService } from '../common/db.service.ts';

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

const UPLOAD_DIR = process.env.EXAM_UPLOAD_DIR || '/tmp/exam-uploads';
const MAX_BYTES = 5 * 1024 * 1024; // 5 MB

const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

const EXT_TO_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

const SAFE_FILENAME = /^[0-9a-f-]{36}\.(png|jpg|jpeg|webp|gif)$/;

@ApiTags('Uploads')
@Controller()
export class UploadController {
  constructor(@Inject(DbService) private db: DbService) {}

  @ApiCookieAuth('exam_session')
  @UseGuards(AdminGuard)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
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

    await mkdir(UPLOAD_DIR, { recursive: true });
    const filename = `${randomUUID()}.${ext}`;
    await writeFile(join(UPLOAD_DIR, filename), buffer);

    await this.db.auditLog
      .create({
        data: {
          userId: req.user.id,
          event: 'ADMIN_IMAGE_UPLOADED',
          resourceId: filename,
          metadata: { size: buffer.length, mime },
        },
      })
      .catch(() => {});

    return {
      url: `/api/v1/uploads/${filename}`,
      filename,
      size: buffer.length,
      mime,
    };
  }

  @ApiCookieAuth('exam_session')
  @UseGuards(AuthGuard)
  @Get('uploads/:filename')
  async serveImage(@Param('filename') filename: string, @Res() res: Response) {
    if (!SAFE_FILENAME.test(filename)) {
      throw new NotFoundException('Không tìm thấy tệp ảnh.');
    }
    const filePath = join(UPLOAD_DIR, filename);
    const ext = filename.split('.').pop() ?? 'png';
    const mime = EXT_TO_MIME[ext] ?? 'application/octet-stream';
    try {
      const info = await stat(filePath);
      if (!info.isFile()) {
        throw new NotFoundException('Không tìm thấy tệp ảnh.');
      }
      res.setHeader('Content-Type', mime);
      res.setHeader('Content-Length', String(info.size));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.setHeader('Cache-Control', 'private, max-age=3600');
      const stream = createReadStream(filePath);
      stream.on('error', () => {
        if (!res.headersSent) res.status(404).end();
        else res.end();
      });
      stream.pipe(res);
    } catch {
      throw new NotFoundException('Không tìm thấy tệp ảnh.');
    }
  }
}
