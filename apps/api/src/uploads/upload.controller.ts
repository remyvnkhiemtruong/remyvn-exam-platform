import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { AdminGuard } from '../admin/admin.guard.ts';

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
  @ApiCookieAuth('exam_session')
  @UseGuards(AdminGuard)
  @Post('admin/uploads/image')
  async uploadImage(@Body() body: unknown) {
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

    await mkdir(UPLOAD_DIR, { recursive: true });
    const filename = `${randomUUID()}.${ext}`;
    await writeFile(join(UPLOAD_DIR, filename), buffer);

    return {
      url: `/api/v1/uploads/${filename}`,
      filename,
      size: buffer.length,
      mime,
    };
  }

  @Get('uploads/:filename')
  async serveImage(@Param('filename') filename: string, @Res() res: Response) {
    if (!SAFE_FILENAME.test(filename)) {
      throw new NotFoundException('Không tìm thấy tệp ảnh.');
    }
    const ext = filename.split('.').pop() ?? 'png';
    const mime = EXT_TO_MIME[ext] ?? 'application/octet-stream';
    try {
      const data = await readFile(join(UPLOAD_DIR, filename));
      res.setHeader('Content-Type', mime);
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.send(data);
    } catch {
      throw new NotFoundException('Không tìm thấy tệp ảnh.');
    }
  }
}
