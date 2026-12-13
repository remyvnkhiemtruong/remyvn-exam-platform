import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard } from '../auth/auth.guard.ts';
import type { AuthRequest } from '../auth/auth.service.ts';
import { AdminGuard } from '../admin/admin.guard.ts';
import { OnlineClassService } from './online-class.service.ts';

const createSchema = z
  .object({
    title: z.string().trim().min(3).max(200),
    subjectName: z.string().trim().min(2).max(100),
    teacherName: z.string().trim().min(2).max(120),
    description: z.string().trim().max(2000).optional(),
    startsAt: z.string().datetime(),
    endsAt: z.string().datetime(),
    meetUrl: z.string().trim().url().max(500),
    youtubeUrl: z.string().trim().url().max(500).nullable().optional(),
    accessMode: z.enum(['OPEN_TO_ALLOWED', 'RESTRICTED']).default('OPEN_TO_ALLOWED'),
    allowedGrades: z.array(z.number().int().min(10).max(12)).max(3).default([]),
    allowedClasses: z.array(z.string().trim().min(1).max(20)).max(100).default([]),
    published: z.boolean().default(true),
  })
  .strict();

const updateSchema = createSchema.partial();

@ApiTags('OnlineClasses')
@ApiCookieAuth('exam_session')
@Controller()
export class OnlineClassController {
  constructor(@Inject(OnlineClassService) private service: OnlineClassService) {}

  @UseGuards(AuthGuard)
  @Get('online-classes')
  listForStudent(@Req() req: AuthRequest) {
    return this.service.listForStudent(req.user.id);
  }

  @UseGuards(AdminGuard)
  @Get('admin/online-classes')
  listForAdmin() {
    return this.service.listForAdmin();
  }

  @UseGuards(AdminGuard)
  @Post('admin/online-classes')
  create(@Req() req: AuthRequest, @Body() body: unknown) {
    const input = createSchema.parse(body);
    return this.service.create(req.user.id, input);
  }

  @UseGuards(AdminGuard)
  @Patch('admin/online-classes/:id')
  update(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    const input = updateSchema.parse(body);
    return this.service.update(req.user.id, id, input);
  }

  @UseGuards(AdminGuard)
  @Delete('admin/online-classes/:id')
  remove(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.service.remove(req.user.id, id);
  }
}
