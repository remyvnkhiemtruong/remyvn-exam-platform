import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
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
import {
  AttemptService,
  type AnswerPatch,
  type AttemptClientEventDetails,
  type AttemptSessionContext,
} from './attempt.service.ts';

type ExtendedAuthRequest = AuthRequest & {
  deviceId?: string | null;
  isSharedDevice?: boolean;
  sessionCreatedAt?: Date;
};

const key = z.string().uuid();
const controlVersionSchema = z.number().int().positive().max(1_000_000_000);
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

const clientEventSchema = z.enum([
  'TAB_HIDDEN',
  'OFFLINE',
  'RECONNECTED',
  'FULLSCREEN_EXIT',
  'MULTI_TAB_DETECTED',
  'HIDDEN',
  'BLUR',
  'ONLINE',
]);

const clientEventDetailsSchema = z
  .object({
    offlineDurationMs: z.number().int().min(0).max(86_400_000).optional(),
    activeTabCount: z.number().int().min(1).max(100).optional(),
  })
  .strict();

@ApiTags('Attempts')
@ApiCookieAuth('exam_session')
@UseGuards(AuthGuard)
@Controller()
export class AttemptController {
  constructor(@Inject(AttemptService) private attempts: AttemptService) {}

  private buildSessionContext(
    req: AuthRequest,
    bodyControlVersion?: number,
  ): AttemptSessionContext {
    const ext = req as ExtendedAuthRequest;
    const rawHeader =
      typeof req.header === 'function' ? req.header('x-attempt-control-version') : undefined;
    let headerControlVersion: number | undefined;
    if (typeof rawHeader === 'string' && rawHeader.trim() !== '') {
      const trimmed = rawHeader.trim();
      if (!/^[1-9]\d{0,8}$/.test(trimmed)) {
        throw new BadRequestException('Phiên bản kiểm soát lượt thi không hợp lệ.');
      }
      headerControlVersion = Number(trimmed);
    }
    if (
      headerControlVersion !== undefined &&
      bodyControlVersion !== undefined &&
      headerControlVersion !== bodyControlVersion
    ) {
      throw new BadRequestException(
        'Phiên bản kiểm soát lượt thi giữa tiêu đề và dữ liệu gửi lên không khớp.',
      );
    }

    return {
      sessionId: ext.sessionId,
      deviceId: ext.deviceId ?? null,
      isSharedDevice: Boolean(ext.isSharedDevice),
      ...(ext.sessionCreatedAt instanceof Date ? { sessionCreatedAt: ext.sessionCreatedAt } : {}),
      ...(bodyControlVersion !== undefined || headerControlVersion !== undefined
        ? { clientControlVersion: bodyControlVersion ?? headerControlVersion }
        : {}),
      rawIp: req.ip || req.socket?.remoteAddress || null,
    };
  }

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
  start(@Param('id') id: string, @Body() body: unknown, @Req() req: AuthRequest) {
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
      this.buildSessionContext(req),
    );
  }

  @Get('attempts/proctor-locks') listProctorLocks(@Req() req: AuthRequest) {
    if (!req.user.roles.some((r) => r === 'ADMIN' || r === 'TEACHER')) {
      throw new ForbiddenException('Chỉ Quản trị viên hoặc Giáo viên mới có quyền xem danh sách khóa bài thi.');
    }
    return this.attempts.listProctorLocks();
  }

  @Get('attempts/contest/:contestId/monitor') contestMonitor(
    @Param('contestId') contestId: string,
    @Req() req: AuthRequest,
  ) {
    if (!req.user.roles.some((r) => r === 'ADMIN' || r === 'TEACHER')) {
      throw new ForbiddenException('Chỉ Quản trị viên hoặc Giáo viên mới có quyền giám sát phòng thi.');
    }
    return this.attempts.getContestMonitor(contestId);
  }

  @Get('attempts/:id/proctor-state') proctorState(@Param('id') id: string) {
    return this.attempts.getProctorState(id);
  }

  @Post('attempts/:id/proctor-violation')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  proctorViolation(@Param('id') id: string, @Body() body: unknown, @Req() req: AuthRequest) {
    const input = z
      .object({
        reason: z.string().trim().min(1).max(300),
      })
      .strict()
      .parse(body);
    return this.attempts.recordProctorViolation(id, req.user.id, input.reason);
  }

  @Post('attempts/:id/proctor-unlock') proctorUnlock(
    @Param('id') id: string,
    @Req() req: AuthRequest,
  ) {
    if (!req.user.roles.some((r) => r === 'ADMIN' || r === 'TEACHER')) {
      throw new ForbiddenException('Chỉ Quản trị viên hoặc Giáo viên mới có quyền duyệt mở khóa bài thi.');
    }
    return this.attempts.unlockProctorLock(id, {
      id: req.user.id,
      fullName: req.user.fullName,
      username: req.user.username,
    });
  }

  @Get('attempts/:id') get(@Param('id') id: string, @Req() req: AuthRequest) {
    return this.attempts.get(id, req.user.id, this.buildSessionContext(req));
  }

  @Post('attempts/:id/resume')
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  resume(@Param('id') id: string, @Body() body: unknown, @Req() req: AuthRequest) {
    const input = z
      .object({
        confirmTransfer: z.boolean().optional(),
        reason: z.string().trim().max(300).optional(),
      })
      .strict()
      .parse(body ?? {});
    return this.attempts.resume(id, req.user.id, this.buildSessionContext(req), input);
  }

  @Post('attempts/:id/heartbeat')
  heartbeat(@Param('id') id: string, @Body() body: unknown, @Req() req: AuthRequest) {
    const input = z
      .object({
        controlVersion: controlVersionSchema.optional(),
        tabVisible: z.boolean().optional(),
      })
      .strict()
      .parse(body ?? {});
    return this.attempts.heartbeat(
      id,
      req.user.id,
      this.buildSessionContext(req, input.controlVersion),
      { tabVisible: input.tabVisible },
    );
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
        controlVersion: controlVersionSchema.optional(),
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
      this.buildSessionContext(req, input.controlVersion),
    );
  }

  @Get('attempts/:id/questions') async questions(@Param('id') id: string, @Req() req: AuthRequest) {
    return (await this.attempts.get(id, req.user.id, this.buildSessionContext(req))).paper;
  }

  @Get('attempts/:id/answers') async answers(@Param('id') id: string, @Req() req: AuthRequest) {
    const a = await this.attempts.get(id, req.user.id, this.buildSessionContext(req));
    return {
      answers: a.answers,
      revision: a.revision,
      currentQuestion: a.currentQuestion,
      controlVersion: a.controlVersion,
    };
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
        controlVersion: controlVersionSchema.optional(),
      })
      .strict()
      .parse(body);
    const patch: AnswerPatch = {
      baseRevision: input.baseRevision,
      changes: input.changes as AnswerPatch['changes'],
      ...(input.currentQuestion !== undefined ? { currentQuestion: input.currentQuestion } : {}),
    };
    return this.attempts.save(
      id,
      req.user.id,
      patch,
      this.buildSessionContext(req, input.controlVersion),
    );
  }

  @Post('attempts/:id/submit') submit(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthRequest,
  ) {
    const input = z
      .object({
        idempotencyKey: key,
        controlVersion: controlVersionSchema.optional(),
      })
      .strict()
      .parse(body);
    return this.attempts.submit(
      id,
      req.user.id,
      input.idempotencyKey,
      this.buildSessionContext(req, input.controlVersion),
    );
  }

  @Get('attempts/:id/status') status(@Param('id') id: string, @Req() req: AuthRequest) {
    return this.attempts.status(id, req.user.id, this.buildSessionContext(req));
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
    const input = z
      .object({
        event: clientEventSchema,
        controlVersion: controlVersionSchema.optional(),
        details: clientEventDetailsSchema.optional(),
      })
      .strict()
      .parse(body);
    return this.attempts.event(
      id,
      req.user.id,
      input.event,
      this.buildSessionContext(req, input.controlVersion),
      input.details as AttemptClientEventDetails | undefined,
    );
  }
}
