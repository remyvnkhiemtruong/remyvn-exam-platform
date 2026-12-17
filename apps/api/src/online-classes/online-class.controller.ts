import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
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

const isoDateTime = z.iso.datetime({ offset: true });

const httpsUrl = z
  .string()
  .trim()
  .url()
  .max(500)
  .refine((v) => {
    try {
      return new URL(v).protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Đường dẫn phải sử dụng giao thức https://');

const baseOnlineClassSchema = z
  .object({
    title: z.string().trim().min(3).max(200),
    subjectName: z.string().trim().min(2).max(100),
    teacherName: z.string().trim().max(200),
    teacherIds: z.array(z.string().uuid()).max(20).optional(),
    description: z.string().trim().max(2000).optional(),
    startsAt: isoDateTime,
    endsAt: isoDateTime,
    meetUrl: httpsUrl,
    youtubeUrl: httpsUrl.nullable().optional(),
    accessMode: z.enum(['OPEN_TO_ALLOWED', 'RESTRICTED']),
    allowedGrades: z.array(z.number().int().min(10).max(12)).max(3),
    allowedClasses: z.array(z.string().trim().min(1).max(20)).max(100),
    published: z.boolean(),
  })
  .strict();

const createSchema = baseOnlineClassSchema.extend({
  teacherName: z.string().trim().max(200).default(''),
  accessMode: z.enum(['OPEN_TO_ALLOWED', 'RESTRICTED']).default('OPEN_TO_ALLOWED'),
  allowedGrades: z.array(z.number().int().min(10).max(12)).max(3).default([]),
  allowedClasses: z.array(z.string().trim().min(1).max(20)).max(100).default([]),
  published: z.boolean().default(true),
});

const updateSchema = baseOnlineClassSchema.partial().strict();

const sessionSchema = z
  .object({
    title: z.string().trim().min(3).max(200),
    description: z.string().trim().max(2000).optional(),
    startsAt: isoDateTime,
    endsAt: isoDateTime,
    meetUrl: httpsUrl,
    youtubeUrl: httpsUrl.nullable().optional(),
    autoMeetEnabled: z.boolean().optional(),
    minAttendanceMinutes: z.number().int().min(1).max(240).optional(),
  })
  .strict();

const updateSessionSchema = sessionSchema
  .extend({
    endNow: z.boolean().optional(),
  })
  .partial()
  .strict();

const manualAttendanceSchema = z
  .object({
    userId: z.string().uuid(),
    status: z.enum(['PRESENT', 'PARTIAL', 'ABSENT', 'EXCUSED']),
    note: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

const linkAttendanceSchema = z
  .object({
    userId: z.string().uuid(),
  })
  .strict();

const assignContestSchema = z
  .object({
    contestId: z.string().uuid(),
  })
  .strict();

const addMembersSchema = z
  .object({
    username: z.string().trim().min(1).max(60).optional(),
    className: z.string().trim().min(1).max(30).optional(),
    grade: z.number().int().min(10).max(12).optional(),
  })
  .strict()
  .refine(
    (v) =>
      [Boolean(v.username), Boolean(v.className), v.grade !== undefined].filter(Boolean).length ===
      1,
    'Chỉ chọn đúng một phương thức thêm học sinh (tên đăng nhập, lớp hoặc khối).',
  );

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
  @Get('admin/online-classes/teachers')
  listAvailableTeachers() {
    return this.service.listAvailableTeachers();
  }

  @UseGuards(AdminGuard)
  @Get('admin/online-classes')
  listForAdmin(@Req() req: AuthRequest) {
    return this.service.listForAdmin(req.user.id);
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

  @UseGuards(AdminGuard)
  @Post('admin/online-classes/:id/sessions')
  createSession(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    const input = sessionSchema.parse(body);
    return this.service.createSession(req.user.id, id, input);
  }

  @UseGuards(AdminGuard)
  @Patch('admin/online-classes/:id/sessions/:sessionId')
  updateSession(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Param('sessionId') sessionId: string,
    @Body() body: unknown,
  ) {
    const input = updateSessionSchema.parse(body);
    return this.service.updateSession(req.user.id, id, sessionId, input);
  }

  @UseGuards(AdminGuard)
  @Delete('admin/online-classes/:id/sessions/:sessionId')
  removeSession(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Param('sessionId') sessionId: string,
  ) {
    return this.service.removeSession(req.user.id, id, sessionId);
  }

  @UseGuards(AdminGuard)
  @Post('admin/online-classes/:id/contests')
  assignContest(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    const { contestId } = assignContestSchema.parse(body);
    return this.service.assignContest(req.user.id, id, contestId);
  }

  @UseGuards(AdminGuard)
  @Delete('admin/online-classes/:id/contests/:contestId')
  unassignContest(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Param('contestId') contestId: string,
  ) {
    return this.service.unassignContest(req.user.id, id, contestId);
  }

  @UseGuards(AdminGuard)
  @Get('admin/online-classes/:id/members')
  listMembers(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.service.listMembers(req.user.id, id);
  }

  @UseGuards(AdminGuard)
  @Post('admin/online-classes/:id/members')
  addMembers(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    if (!req.user.roles.includes('ADMIN')) {
      throw new ForbiddenException(
        'Chỉ quản trị viên mới có quyền thêm học sinh trực tiếp vào lớp. Giáo viên vui lòng duyệt yêu cầu tham gia lớp của học sinh.',
      );
    }
    const input = addMembersSchema.parse(body);
    return this.service.addMembers(req.user.id, id, input);
  }

  @UseGuards(AdminGuard)
  @Delete('admin/online-classes/:id/members/:userId')
  removeMember(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Param('userId') userId: string,
  ) {
    return this.service.removeMember(req.user.id, id, userId);
  }

  @UseGuards(AdminGuard)
  @Get('admin/online-classes/:id/submissions')
  listSubmissions(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.service.listSubmissions(req.user.id, id);
  }

  @UseGuards(AdminGuard)
  @Get('admin/online-classes/:id/sessions/:sessionId/attendance')
  getSessionAttendance(
    @Req() req: AuthRequest,
    @Param('id') classId: string,
    @Param('sessionId') sessionId: string,
  ) {
    return this.service.getSessionAttendance(req.user.id, classId, sessionId);
  }

  @UseGuards(AdminGuard)
  @Patch('admin/online-classes/:id/sessions/:sessionId/attendance')
  updateSessionAttendance(
    @Req() req: AuthRequest,
    @Param('id') classId: string,
    @Param('sessionId') sessionId: string,
    @Body() body: unknown,
  ) {
    const input = manualAttendanceSchema.parse(body);
    return this.service.setManualAttendance(req.user.id, classId, sessionId, input);
  }

  @UseGuards(AdminGuard)
  @Post('admin/online-classes/:id/sessions/:sessionId/attendance/:attendanceId/link')
  linkUnmatchedAttendance(
    @Req() req: AuthRequest,
    @Param('id') classId: string,
    @Param('sessionId') sessionId: string,
    @Param('attendanceId') attendanceId: string,
    @Body() body: unknown,
  ) {
    const { userId } = linkAttendanceSchema.parse(body);
    return this.service.linkUnmatchedAttendance(req.user.id, classId, sessionId, attendanceId, userId);
  }
}
