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
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard } from '../auth/auth.guard.ts';
import type { AuthRequest } from '../auth/auth.service.ts';
import { AdminGuard } from '../admin/admin.guard.ts';
import { DiscussionService } from './discussion.service.ts';

const createDiscussionSchema = z
  .object({
    title: z.string().trim().max(200).optional(),
    content: z.string().trim().min(1, 'Vui lòng nhập nội dung thắc mắc.').max(4000),
    teacherId: z.string().uuid().nullable().optional(),
    onlineClassId: z.string().uuid().nullable().optional(),
    attemptId: z.string().uuid().nullable().optional(),
    questionId: z.string().trim().min(1).max(100).nullable().optional(),
  })
  .strict();

const messageSchema = z
  .object({
    content: z.string().trim().min(1, 'Vui lòng nhập nội dung tin nhắn.').max(4000),
  })
  .strict();

const studentStatusSchema = z
  .object({
    status: z.enum(['OPEN', 'RESOLVED']),
  })
  .strict();

const adminStatusSchema = z
  .object({
    status: z.enum(['OPEN', 'ANSWERED', 'RESOLVED']),
  })
  .strict();

@ApiTags('Discussions')
@ApiCookieAuth('exam_session')
@Controller()
export class DiscussionController {
  constructor(@Inject(DiscussionService) private service: DiscussionService) {}

  @UseGuards(AuthGuard)
  @Get('discussions/recipients')
  listRecipients(@Req() req: AuthRequest) {
    return this.service.listRecipients(req.user.id);
  }

  @UseGuards(AuthGuard)
  @Get('discussions')
  listForStudent(
    @Req() req: AuthRequest,
    @Query('status') status?: string,
    @Query('attemptId') attemptId?: string,
  ) {
    return this.service.listForStudent(req.user.id, { status, attemptId });
  }

  @UseGuards(AuthGuard)
  @Get('discussions/attempt/:attemptId')
  listForAttempt(@Req() req: AuthRequest, @Param('attemptId') attemptId: string) {
    return this.service.listForAttempt(req.user.id, attemptId);
  }

  @UseGuards(AuthGuard)
  @Post('discussions')
  createThread(@Req() req: AuthRequest, @Body() body: unknown) {
    const input = createDiscussionSchema.parse(body);
    return this.service.createThread(req.user.id, input);
  }

  @UseGuards(AuthGuard)
  @Get('discussions/:id')
  getThreadForStudent(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.service.getThreadForStudent(req.user.id, id);
  }

  @UseGuards(AuthGuard)
  @Post('discussions/:id/messages')
  replyAsStudent(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    const { content } = messageSchema.parse(body);
    return this.service.replyAsStudent(req.user.id, id, content);
  }

  @UseGuards(AuthGuard)
  @Patch('discussions/:id/status')
  updateStatusAsStudent(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    const { status } = studentStatusSchema.parse(body);
    return this.service.updateStatusAsStudent(req.user.id, id, status);
  }

  @UseGuards(AdminGuard)
  @Get('admin/discussions')
  listForAdmin(
    @Req() req: AuthRequest,
    @Query('status') status?: string,
    @Query('source') source?: string,
    @Query('q') q?: string,
  ) {
    return this.service.listForAdmin(req.user.id, req.user.roles, { status, source, q });
  }

  @UseGuards(AdminGuard)
  @Get('admin/discussions/stats')
  statsForAdmin(@Req() req: AuthRequest) {
    return this.service.statsForAdmin(req.user.id, req.user.roles);
  }

  @UseGuards(AdminGuard)
  @Get('admin/discussions/:id')
  getThreadForAdmin(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.service.getThreadForAdmin(req.user.id, req.user.roles, id);
  }

  @UseGuards(AdminGuard)
  @Post('admin/discussions/:id/messages')
  replyAsAdmin(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    const { content } = messageSchema.parse(body);
    return this.service.replyAsAdmin(req.user.id, req.user.roles, id, content);
  }

  @UseGuards(AdminGuard)
  @Patch('admin/discussions/:id/status')
  updateStatusAsAdmin(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    const { status } = adminStatusSchema.parse(body);
    return this.service.updateStatusAsAdmin(req.user.id, req.user.roles, id, status);
  }
}
