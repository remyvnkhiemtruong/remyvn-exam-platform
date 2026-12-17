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
import { ContestService } from './contest.service.ts';

const isoDateTime = z.iso.datetime({ offset: true });

const baseContestSchema = z
  .object({
    code: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_-]{3,40}$/, 'Mã kỳ thi gồm 3-40 ký tự chữ, số, dấu gạch ngang/dưới.'),
    title: z.string().trim().min(3).max(200),
    description: z.string().trim().max(2000).optional(),
    examId: z.string().trim().max(100).nullable().optional(),
    onlineClassId: z.string().uuid().nullable().optional(),
    startsAt: isoDateTime,
    endsAt: isoDateTime,
    timeLimitMinutes: z.number().int().min(5).max(360).nullable().optional(),
    isPrivate: z.boolean(),
    accessCode: z.string().trim().max(60).nullable().optional(),
    scoreboardVisibility: z.enum(['VISIBLE', 'FROZEN', 'HIDDEN']),
    scoreboardPublished: z.boolean(),
    answersPublished: z.boolean(),
    freezeBeforeEndMinutes: z.number().int().min(0).max(180),
    allowVirtualAfterEnd: z.boolean(),
    published: z.boolean(),
  })
  .strict();

const createContestSchema = baseContestSchema.extend({
  isPrivate: z.boolean().default(true),
  scoreboardVisibility: z.enum(['VISIBLE', 'FROZEN', 'HIDDEN']).default('HIDDEN'),
  scoreboardPublished: z.boolean().default(false),
  answersPublished: z.boolean().default(false),
  freezeBeforeEndMinutes: z.number().int().min(0).max(180).default(30),
  allowVirtualAfterEnd: z.boolean().default(true),
  published: z.boolean().default(true),
});

const updateContestSchema = baseContestSchema
  .omit({ code: true })
  .extend({ endNow: z.boolean().optional() })
  .partial()
  .strict();

@ApiTags('Contests')
@ApiCookieAuth('exam_session')
@Controller()
export class ContestController {
  constructor(@Inject(ContestService) private contests: ContestService) {}

  @UseGuards(AuthGuard)
  @Get('contests')
  listPublic(@Req() req: AuthRequest) {
    return this.contests.listPublic(req.user.id, req.user.roles);
  }

  @UseGuards(AuthGuard)
  @Get('contests/:id/scoreboard')
  scoreboard(@Param('id') id: string, @Req() req: AuthRequest) {
    return this.contests.scoreboard(id, req.user.id, req.user.roles);
  }

  @UseGuards(AdminGuard)
  @Get('admin/contests')
  listForAdmin(@Req() req: AuthRequest) {
    return this.contests.listForAdmin(req.user.id, req.user.roles);
  }

  @UseGuards(AdminGuard)
  @Post('admin/contests')
  create(@Req() req: AuthRequest, @Body() body: unknown) {
    const input = createContestSchema.parse(body);
    return this.contests.create(req.user.id, req.user.roles, input);
  }

  @UseGuards(AdminGuard)
  @Patch('admin/contests/:id')
  update(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    const input = updateContestSchema.parse(body);
    return this.contests.update(req.user.id, req.user.roles, id, input);
  }

  @UseGuards(AdminGuard)
  @Delete('admin/contests/:id')
  remove(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.contests.remove(req.user.id, req.user.roles, id);
  }
}
