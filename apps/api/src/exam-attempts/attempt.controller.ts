import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiTags, ApiCookieAuth } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard } from '../auth/auth.guard.ts';
import type { AuthRequest } from '../auth/auth.service.ts';
import { AttemptService, type AnswerPatch } from './attempt.service.ts';
const key = z.string().uuid();
const answer = z
  .object({
    value: z.union([
      z.string().max(20000),
      z.array(z.union([z.boolean(), z.string().max(100), z.null()])).max(20),
      z.null(),
    ]),
    flagged: z.boolean(),
  })
  .strict();
@ApiTags('Attempts')
@ApiCookieAuth('exam_session')
@UseGuards(AuthGuard)
@Controller()
export class AttemptController {
  constructor(@Inject(AttemptService) private attempts: AttemptService) {}
  @Get('student/attempts') mine(
    @Query('limit') rawLimit: string | undefined,
    @Req() req: AuthRequest,
  ) {
    const { limit } = z
      .object({
        limit: z.coerce.number().int().min(1).max(100).default(50),
      })
      .parse({ limit: rawLimit?.trim() ? rawLimit.trim() : undefined });
    return this.attempts.mine(req.user.id, limit);
  }
  @Post('exams/:id/attempts')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  start(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthRequest,
  ) {
    const input = z
      .object({
        mode: z.enum(['PRACTICE', 'SIMULATION']),
        idempotencyKey: key,
        accessCode: z.string().trim().max(60).optional(),
        contestId: z.string().uuid().optional(),
      })
      .strict()
      .parse(body);
    return this.attempts.start(
      id,
      req.user.id,
      input.mode,
      input.idempotencyKey,
      input.accessCode,
      input.contestId,
    );
  }
  @Get('attempts/:id') get(@Param('id') id: string, @Req() req: AuthRequest) {
    return this.attempts.get(id, req.user.id);
  }
  @Post('attempts/:id/advance') advance(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthRequest,
  ) {
    const input = z
      .object({
        revision: z.number().int().nonnegative(),
        section: z.number().int().min(1).max(3),
        stage: z.enum(['CHOICE', 'INTRO', 'ANSWER']),
        branch: z.string().max(80).optional(),
      })
      .strict()
      .parse(body);
    return this.attempts.advance(
      id,
      req.user.id,
      input.revision,
      input.section,
      input.stage,
      input.branch,
    );
  }
  @Get('attempts/:id/questions') async questions(@Param('id') id: string, @Req() req: AuthRequest) {
    return (await this.attempts.get(id, req.user.id)).paper;
  }
  @Get('attempts/:id/answers') async answers(@Param('id') id: string, @Req() req: AuthRequest) {
    const a = await this.attempts.get(id, req.user.id);
    return { answers: a.answers, revision: a.revision, currentQuestion: a.currentQuestion };
  }
  @Patch('attempts/:id/answers') save(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthRequest,
  ) {
    const input = z
      .object({
        baseRevision: z.number().int().nonnegative(),
        changes: z.record(z.string().max(100), answer).refine((x) => Object.keys(x).length <= 200),
        currentQuestion: z.number().int().positive().optional(),
      })
      .strict()
      .parse(body);
    return this.attempts.save(id, req.user.id, input as AnswerPatch);
  }
  @Post('attempts/:id/submit') submit(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthRequest,
  ) {
    return this.attempts.submit(
      id,
      req.user.id,
      z.object({ idempotencyKey: key }).strict().parse(body).idempotencyKey,
    );
  }
  @Get('attempts/:id/status') status(@Param('id') id: string, @Req() req: AuthRequest) {
    return this.attempts.status(id, req.user.id);
  }
  @Get('attempts/:id/result') result(@Param('id') id: string, @Req() req: AuthRequest) {
    return this.attempts.result(id, req.user.id);
  }
  @Get('attempts/:id/review') review(@Param('id') id: string, @Req() req: AuthRequest) {
    return this.attempts.review(id, req.user.id);
  }
  @Post('attempts/:id/events') event(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthRequest,
  ) {
    const { event } = z
      .object({ event: z.enum(['HIDDEN', 'BLUR', 'FULLSCREEN_EXIT', 'OFFLINE', 'ONLINE']) })
      .strict()
      .parse(body);
    return this.attempts.event(id, req.user.id, event);
  }
}
