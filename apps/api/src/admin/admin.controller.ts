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
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthRequest } from '../auth/auth.service.ts';
import { AdminGuard } from './admin.guard.ts';
import {
  AdminService,
  type BankQuestionInput,
  type GenerateExamInput,
  type ImportExamInput,
} from './admin.service.ts';

const kindEnum = z.enum(['TRUE_FALSE', 'SINGLE_CHOICE', 'MATCHING', 'SHORT_ANSWER', 'ESSAY']);

const richContentSchema = z.object({
  text: z.string().min(1).max(20000),
  formula: z.string().max(4000).optional(),
  image: z
    .object({
      src: z
        .string()
        .max(1000)
        .refine(
          (s) => s.startsWith('/images/') || s.startsWith('/api/v1/uploads/'),
          'Đường dẫn ảnh phải bắt đầu bằng /images/ hoặc /api/v1/uploads/',
        ),
      alt: z.string().max(500),
    })
    .optional(),
  table: z.array(z.array(z.string().max(500))).max(30).optional(),
});

const answerValueSchema = z.union([
  z.string().max(20000),
  z.array(z.union([z.boolean(), z.string().max(200), z.null()])).max(20),
  z.null(),
]);

const solutionSchema = z.object({
  value: answerValueSchema,
  explanation: z.string().max(20000).default(''),
  normalization: z.enum(['EXACT', 'TEXT', 'NUMBER']).optional(),
  accepted: z.array(z.string().max(200)).max(20).optional(),
});

const difficultyEnum = z
  .enum(['BASIC', 'STANDARD', 'MEDIUM', 'ADVANCED'])
  .transform((v) => (v === 'MEDIUM' ? 'STANDARD' : v));
const examKindEnum = z.enum(['PRACTICE', 'MOCK', 'ILLUSTRATION', 'INTERNAL', 'OFFICIAL']);
const reviewPolicyEnum = z.enum(['AFTER_SUBMISSION', 'AT_TIME', 'NEVER']);

const bankQuestionSchema = z.object({
  typeCode: z.string().min(2).max(20).default('VSAT'),
  subjectSlug: z.string().min(2).max(60),
  kind: kindEnum,
  difficulty: difficultyEnum.default('STANDARD'),
  topic: z.string().max(200).default(''),
  tags: z.array(z.string().max(60)).max(20).default([]),
  prompt: richContentSchema,
  statements: z.array(richContentSchema).max(10).optional(),
  options: z
    .array(z.object({ id: z.string().min(1).max(20), content: richContentSchema }))
    .max(12)
    .optional(),
  items: z.array(richContentSchema).max(10).optional(),
  input: z
    .object({ kind: z.enum(['TEXT', 'NUMBER']), maxLength: z.number().int().min(1).max(500) })
    .optional(),
  maxPoints: z.number().positive().max(150).optional(),
  solution: solutionSchema,
});

@ApiTags('Admin')
@ApiCookieAuth('exam_session')
@UseGuards(AdminGuard)
@Controller('admin')
export class AdminController {
  constructor(@Inject(AdminService) private admin: AdminService) {}

  @Get('overview')
  overview() {
    return this.admin.overview();
  }

  @Get('exam-types')
  listExamTypes() {
    return this.admin.listExamTypes();
  }

  @Get('exam-types/:code/subjects')
  listExamTypeSubjects(@Param('code') code: string) {
    return this.admin.listExamTypeSubjects(code.toUpperCase());
  }

  @Patch('exam-types/:code')
  updateExamTypeStatus(
    @Req() req: AuthRequest,
    @Param('code') code: string,
    @Body() body: unknown,
  ) {
    if (!req.user.roles.includes('ADMIN')) {
      throw new ForbiddenException('Chỉ quản trị viên mới có quyền bật/tắt kỳ thi.');
    }
    const input = z
      .object({ status: z.enum(['ACTIVE', 'DISABLED']) })
      .strict()
      .parse(body);
    return this.admin.updateExamTypeStatus(req.user.id, code.toUpperCase(), input.status);
  }

  @Get('users')
  listUsers(
    @Query('q') q?: string,
    @Query('grade') grade?: string,
    @Query('className') className?: string,
    @Query('onlineClassId') onlineClassId?: string,
    @Query('examAccess') examAccess?: string,
    @Query('role') role?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const parsedGrade =
      grade !== undefined && /^\d+$/.test(grade.trim()) ? Number(grade.trim()) : undefined;
    return this.admin.listUsers({
      q,
      grade: parsedGrade,
      className,
      onlineClassId,
      examAccess,
      role,
      page: Math.max(1, Number(page) || 1),
      pageSize: Math.min(100, Math.max(1, Number(pageSize) || 25)),
    });
  }

  @Get('users/:id')
  getUserProfile(@Param('id') id: string) {
    return this.admin.getUserProfile(id);
  }

  @Post('users')
  createUser(@Req() req: AuthRequest, @Body() body: unknown) {
    const input = z
      .object({
        username: z
          .string()
          .trim()
          .regex(/^[a-zA-Z0-9._-]{3,50}$/, 'Tên đăng nhập gồm 3-50 ký tự chữ, số, dấu chấm, gạch ngang.'),
        fullName: z.string().trim().min(2).max(120),
        password: z.string().min(8).max(128),
        roles: z.array(z.enum(['STUDENT', 'TEACHER', 'ADMIN'])).min(1).max(3),
        grade: z.number().int().min(10).max(12).nullable().optional(),
        className: z.string().trim().max(30).nullable().optional(),
        dateOfBirth: z.string().trim().max(30).nullable().optional(),
        phone: z.string().trim().max(30).nullable().optional(),
        email: z.string().trim().max(120).nullable().optional(),
        schoolName: z.string().trim().max(160).nullable().optional(),
        note: z.string().trim().max(500).nullable().optional(),
        examAccess: z.boolean().optional(),
      })
      .strict()
      .parse(body);
    if (
      (input.roles.includes('ADMIN') || input.roles.includes('TEACHER')) &&
      !req.user.roles.includes('ADMIN')
    ) {
      throw new ForbiddenException('Chỉ quản trị viên mới có quyền tạo tài khoản quản trị hoặc giáo viên.');
    }
    return this.admin.createUser(req.user.id, input);
  }

  @Post('users/bulk-access')
  bulkSetExamAccess(@Req() req: AuthRequest, @Body() body: unknown) {
    const input = z
      .object({
        examAccess: z.boolean(),
        grade: z.number().int().min(10).max(12).optional(),
        className: z.string().trim().min(2).max(20).optional(),
        userIds: z.array(z.string().uuid()).max(200).optional(),
        allStudents: z.boolean().optional(),
      })
      .strict()
      .parse(body);
    if (input.allStudents && !req.user.roles.includes('ADMIN')) {
      throw new ForbiddenException('Chỉ quản trị viên mới có quyền áp dụng phân quyền toàn trường.');
    }
    return this.admin.bulkSetExamAccess(req.user.id, input);
  }

  @Patch('users/:id')
  updateUser(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    const input = z
      .object({
        fullName: z.string().trim().min(2).max(120).optional(),
        roles: z.array(z.enum(['STUDENT', 'TEACHER', 'ADMIN'])).min(1).max(3).optional(),
        active: z.boolean().optional(),
        examAccess: z.boolean().optional(),
        grade: z.number().int().min(10).max(12).nullable().optional(),
        className: z.string().trim().max(30).nullable().optional(),
        dateOfBirth: z.string().trim().max(30).nullable().optional(),
        phone: z.string().trim().max(30).nullable().optional(),
        email: z.string().trim().max(120).nullable().optional(),
        schoolName: z.string().trim().max(160).nullable().optional(),
        note: z.string().trim().max(500).nullable().optional(),
        password: z.string().min(8).max(128).optional(),
      })
      .strict()
      .parse(body);
    if (input.roles !== undefined && !req.user.roles.includes('ADMIN')) {
      throw new ForbiddenException('Chỉ quản trị viên mới có quyền thay đổi vai trò tài khoản.');
    }
    return this.admin.updateUser(req.user.id, id, input, req.user.roles);
  }

  @Get('exams/:id/access')
  getExamAccess(@Param('id') id: string) {
    return this.admin.getExamAccess(id);
  }

  @Post('exams/:id/access')
  setExamAccess(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    const input = z
      .object({
        accessMode: z.enum(['OPEN_TO_ALLOWED', 'RESTRICTED']),
        grades: z.array(z.number().int().min(10).max(12)).max(3).default([]),
        classNames: z.array(z.string().trim().min(2).max(20)).max(100).default([]),
        userIds: z.array(z.string().uuid()).max(500).default([]),
      })
      .strict()
      .parse(body);
    return this.admin.setExamAccess(req.user.id, id, input);
  }

  @Get('exams')
  listExams(
    @Query('type') type?: string,
    @Query('subject') subject?: string,
    @Query('published') published?: string,
    @Query('q') q?: string,
  ) {
    return this.admin.listExams({ type, subject, published, q });
  }

  @Patch('exams/:id')
  updateExam(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    const input = z
      .object({
        title: z.string().trim().min(3).max(200).optional(),
        year: z.number().int().min(2020).max(2035).optional(),
        kind: examKindEnum.optional(),
        difficulty: difficultyEnum.optional(),
        published: z.boolean().optional(),
        reviewPolicy: reviewPolicyEnum.optional(),
        releaseAt: z.string().datetime().nullable().optional(),
        accessCode: z.string().trim().max(60).nullable().optional(),
      })
      .strict()
      .parse(body);
    return this.admin.updateExam(req.user.id, id, input);
  }

  @Post('exams/import')
  importExam(@Req() req: AuthRequest, @Body() body: unknown) {
    const input = z
      .object({
        title: z.string().trim().min(3).max(200),
        typeCode: z.string().min(2).max(20).default('VSAT'),
        subjectSlug: z.string().min(2).max(60),
        year: z.number().int().min(2020).max(2035).default(2026),
        kind: examKindEnum.default('PRACTICE'),
        difficulty: difficultyEnum.default('STANDARD'),
        minutes: z.number().int().min(5).max(300).default(90),
        published: z.boolean().default(false),
        source: z.string().max(500).optional(),
        description: z.string().max(2000).optional(),
        reviewPolicy: reviewPolicyEnum.optional(),
        alsoSaveToBank: z.boolean().default(true),
        paper: z.any().optional(),
        answerKey: z.record(z.string(), solutionSchema).optional(),
        questions: z
          .array(
            z.object({
              kind: kindEnum,
              section: z.number().int().min(1).max(10).optional(),
              topic: z.string().max(200).optional(),
              difficulty: difficultyEnum.optional(),
              prompt: richContentSchema,
              statements: z.array(richContentSchema).max(10).optional(),
              options: z
                .array(z.object({ id: z.string().min(1).max(20), content: richContentSchema }))
                .max(12)
                .optional(),
              items: z.array(richContentSchema).max(10).optional(),
              input: z
                .object({
                  kind: z.enum(['TEXT', 'NUMBER']),
                  maxLength: z.number().int().min(1).max(500),
                })
                .optional(),
              maxPoints: z.number().positive().max(150).optional(),
              solution: solutionSchema,
            }),
          )
          .max(200)
          .optional(),
        passages: z.array(z.any()).optional(),
        sections: z
          .array(
            z.object({
              id: z.number().int().min(1).max(10),
              title: z.string().min(1).max(200),
              instruction: z.string().max(1000).default(''),
              maxPoints: z.number().nonnegative().default(0),
            }),
          )
          .optional(),
      })
      .parse(body);
    return this.admin.importExam(req.user.id, input as ImportExamInput);
  }

  @Post('exams/generate')
  generateRandomExam(@Req() req: AuthRequest, @Body() body: unknown) {
    const input = z
      .object({
        title: z.string().trim().min(3).max(200),
        typeCode: z.string().min(2).max(20).default('VSAT'),
        subjectSlug: z.string().min(2).max(60),
        year: z.number().int().min(2020).max(2035).default(2026),
        difficulty: difficultyEnum.default('STANDARD'),
        minutes: z.number().int().min(5).max(300).default(90),
        published: z.boolean().default(false),
        description: z.string().max(2000).optional(),
        blueprint: z
          .array(
            z.object({
              kind: kindEnum,
              count: z.number().int().min(0).max(100),
              difficulty: z
                .enum(['ALL', 'BASIC', 'STANDARD', 'MEDIUM', 'ADVANCED'])
                .transform((v) => (v === 'MEDIUM' ? 'STANDARD' : v))
                .optional(),
              topic: z.string().max(200).optional(),
              sectionTitle: z.string().max(200).optional(),
              sectionInstruction: z.string().max(1000).optional(),
              pointsPerQuestion: z.number().positive().max(150).optional(),
            }),
          )
          .min(1)
          .max(10),
      })
      .strict()
      .parse(body);
    return this.admin.generateRandomExam(req.user.id, input as GenerateExamInput);
  }

  @Post('questions/sync-from-exams')
  syncFromExams(@Req() req: AuthRequest) {
    return this.admin.syncBankFromExistingExams(req.user.id);
  }

  @Get('questions')
  listQuestions(
    @Query('type') type?: string,
    @Query('subject') subject?: string,
    @Query('kind') kind?: string,
    @Query('difficulty') difficulty?: string,
    @Query('topic') topic?: string,
    @Query('q') q?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.admin.listQuestions({
      type,
      subject,
      kind,
      difficulty,
      topic,
      q,
      page: Math.max(1, Number(page) || 1),
      pageSize: Math.min(100, Math.max(1, Number(pageSize) || 20)),
    });
  }

  @Post('questions')
  createQuestion(@Req() req: AuthRequest, @Body() body: unknown) {
    const input = bankQuestionSchema.parse(body);
    return this.admin.createQuestion(req.user.id, input as BankQuestionInput);
  }

  @Post('questions/bulk-import')
  bulkImportQuestions(@Req() req: AuthRequest, @Body() body: unknown) {
    const input = z.object({ items: z.array(bankQuestionSchema).min(1).max(300) }).parse(body);
    return this.admin.bulkImportQuestions(req.user.id, input.items as BankQuestionInput[]);
  }

  @Delete('questions/:id')
  deleteQuestion(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.admin.deleteQuestion(req.user.id, id);
  }

  @Get('attempts')
  listAttempts(@Query('limit') limit?: string) {
    const clamped = Math.min(100, Math.max(1, Math.floor(Number(limit)) || 50));
    return this.admin.listAttempts(clamped);
  }

  @Get('attempts/:id')
  getAttempt(@Param('id') id: string) {
    return this.admin.getAttemptForGrading(id);
  }

  @Patch('attempts/:id/grade')
  gradeAttempt(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    const input = z
      .object({
        scores: z.record(z.string().min(1).max(100), z.number().min(0).max(150)),
      })
      .strict()
      .parse(body);
    return this.admin.gradeAttemptManual(req.user.id, id, input.scores);
  }
}
