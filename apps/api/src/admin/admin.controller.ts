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
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import type { AuthRequest } from '../auth/auth.service.ts';
import { AdminGuard } from './admin.guard.ts';
import {
  AdminService,
  type BankQuestionInput,
  type GenerateExamInput,
  type ImportExamInput,
  type ManualRubricInput,
  type UpdateBankQuestionInput,
} from './admin.service.ts';

const kindEnum = z.enum(['TRUE_FALSE', 'SINGLE_CHOICE', 'MATCHING', 'SHORT_ANSWER', 'ESSAY']);

const SAFE_IMAGE_SRC =
  /^(?:\/images\/[a-zA-Z0-9._/-]+|\/api\/v1\/uploads\/[0-9a-f-]{36}\.(?:png|jpg|jpeg|webp|gif))$/i;

const SAFE_AUDIO_SRC =
  /^\/(?:audio\/[a-zA-Z0-9._/-]+|api\/v1\/uploads\/[0-9a-f-]{36}\.(?:mp3|wav|ogg|webm|m4a))$/i;

const richContentSchema = z.object({
  text: z.string().min(1).max(20000),
  formula: z.string().max(4000).optional(),
  image: z
    .object({
      src: z
        .string()
        .max(1000)
        .refine(
          (s) => !s.includes('..') && SAFE_IMAGE_SRC.test(s),
          'Đường dẫn ảnh phải bắt đầu bằng /images/ hoặc /api/v1/uploads/ và không chứa ký tự không hợp lệ.',
        ),
      alt: z.string().max(500),
    })
    .optional(),
  audio: z
    .object({
      src: z
        .string()
        .max(1000)
        .refine(
          (s) => !s.includes('..') && SAFE_AUDIO_SRC.test(s),
          'Đường dẫn tệp âm thanh phải bắt đầu bằng /audio/ hoặc /api/v1/uploads/ và có định dạng hợp lệ (mp3, wav, ogg, webm, m4a).',
        ),
      title: z.string().trim().max(300).optional(),
      maxPlays: z.number().int().min(1).max(20).optional(),
      durationSec: z.number().finite().positive().max(7200).optional(),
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

const passageSchema = z.object({
  id: z.string().min(1).max(120),
  instruction: z.string().max(1000),
  content: richContentSchema,
  citation: z.string().max(500).optional(),
});

const sectionSchema = z.object({
  id: z.number().int().min(1).max(10),
  title: z.string().min(1).max(200),
  instruction: z.string().max(1000).default(''),
  maxPoints: z.number().finite().nonnegative().max(2000).default(0),
});

const paperQuestionSchema = z.object({
  id: z.string().min(1).max(120),
  number: z.number().int().min(1).max(500),
  section: z.number().int().min(1).max(10),
  kind: kindEnum,
  prompt: richContentSchema,
  groupId: z.string().max(120).optional(),
  statements: z.array(richContentSchema).max(10).optional(),
  options: z
    .array(z.object({ id: z.string().min(1).max(20), content: richContentSchema }))
    .max(12)
    .optional(),
  items: z.array(richContentSchema).max(10).optional(),
  input: z
    .object({
      kind: z.enum(['TEXT', 'NUMBER', 'AUDIO']),
      maxLength: z.number().int().min(1).max(20000),
    })
    .optional(),
  maxPoints: z.number().finite().nonnegative().max(150),
  isPilot: z.boolean().optional(),
});

const paperSchema = z.object({
  questions: z.array(paperQuestionSchema).min(1).max(200),
  passages: z.array(passageSchema).max(100).default([]),
  sections: z.array(sectionSchema).min(1).max(10),
  sectioned: z
    .object({
      code: z.enum(['HSA', 'QDA']),
      minutes: z.tuple([
        z.number().int().min(1).max(240),
        z.number().int().min(1).max(240),
        z.number().int().min(1).max(240),
      ]),
      introSeconds: z.number().int().min(0).max(600),
      choiceSeconds: z.number().int().min(0).max(600),
      branches: z
        .array(
          z.object({
            id: z.string().min(1).max(80),
            title: z.string().min(1).max(200),
            questions: z.array(paperQuestionSchema).max(200),
            passages: z.array(passageSchema).max(50).default([]),
          }),
        )
        .min(1)
        .max(20),
    })
    .optional(),
});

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
    .object({
      kind: z.enum(['TEXT', 'NUMBER', 'AUDIO']),
      maxLength: z.number().int().min(1).max(20000),
    })
    .optional(),
  maxPoints: z.number().finite().positive().max(150).optional(),
  solution: solutionSchema,
});

const updateBankQuestionSchema = z
  .object({
    typeCode: z.string().min(2).max(20).optional(),
    subjectSlug: z.string().min(2).max(60).optional(),
    kind: kindEnum.optional(),
    difficulty: difficultyEnum.optional(),
    topic: z.string().max(200).optional(),
    tags: z.array(z.string().max(60)).max(20).optional(),
    prompt: richContentSchema.optional(),
    statements: z.array(richContentSchema).max(10).nullable().optional(),
    options: z
      .array(z.object({ id: z.string().min(1).max(20), content: richContentSchema }))
      .max(12)
      .nullable()
      .optional(),
    items: z.array(richContentSchema).max(10).nullable().optional(),
    input: z
      .object({
        kind: z.enum(['TEXT', 'NUMBER', 'AUDIO']),
        maxLength: z.number().int().min(1).max(20000),
      })
      .nullable()
      .optional(),
    maxPoints: z.number().finite().positive().max(150).optional(),
    solution: solutionSchema.optional(),
  })
  .strict();

const multiEmailSchema = z
  .string()
  .trim()
  .max(300)
  .refine(
    (v) =>
      !v ||
      v
        .split(/[,;\s]+/)
        .filter(Boolean)
        .every((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)),
    'Định dạng email không hợp lệ (nhiều email ngăn cách bằng dấu phẩy).',
  );

@ApiTags('Admin')
@ApiCookieAuth('exam_session')
@UseGuards(AdminGuard)
@Controller('admin')
export class AdminController {
  constructor(@Inject(AdminService) private admin: AdminService) {}

  @Get('overview')
  overview(@Req() req: AuthRequest) {
    return this.admin.overview(req.user.id, req.user.roles);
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
  listUsers(@Req() req: AuthRequest, @Query() rawQuery: unknown) {
    const query = z
      .object({
        q: z.string().max(120).optional(),
        grade: z.coerce.number().int().min(10).max(12).optional(),
        className: z.string().max(40).optional(),
        onlineClassId: z.string().uuid().optional(),
        examAccess: z.enum(['true', 'false', '']).optional(),
        role: z.enum(['STUDENT', 'TEACHER', 'ADMIN', '']).optional(),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(25),
      })
      .parse(rawQuery);
    return this.admin.listUsers(
      {
        q: query.q,
        grade: query.grade,
        className: query.className,
        onlineClassId: query.onlineClassId,
        examAccess: query.examAccess || undefined,
        role: query.role || undefined,
        page: query.page,
        pageSize: query.pageSize,
      },
      req.user.id,
      req.user.roles,
    );
  }

  @Get('users/:id')
  getUserProfile(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.admin.getUserProfile(id, req.user.id, req.user.roles);
  }

  @Delete('users/:id/google-link')
  unlinkUserGoogle(@Req() req: AuthRequest, @Param('id') id: string) {
    if (!req.user.roles.includes('ADMIN')) {
      throw new ForbiddenException('Chỉ quản trị viên mới có quyền gỡ liên kết tài khoản Google.');
    }
    return this.admin.unlinkUserGoogle(req.user.id, req.user.roles, id);
  }

  @Post('users')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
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
        onlineClassId: z
          .union([z.string().uuid(), z.literal('')])
          .nullable()
          .optional()
          .transform((v) => (v ? v : null)),
        grade: z.number().int().min(10).max(12).nullable().optional(),
        className: z.string().trim().max(30).nullable().optional(),
        dateOfBirth: z.string().trim().max(30).nullable().optional(),
        phone: z.string().trim().max(30).nullable().optional(),
        email: multiEmailSchema.nullable().optional(),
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
    return this.admin.createUser(req.user.id, req.user.roles, input);
  }

  @Post('users/bulk-access')
  bulkSetExamAccess(@Req() req: AuthRequest, @Body() body: unknown) {
    if (!req.user.roles.includes('ADMIN')) {
      throw new ForbiddenException('Chỉ quản trị viên mới có quyền phân quyền thi hàng loạt.');
    }
    const input = z
      .object({
        examAccess: z.boolean(),
        grade: z.number().int().min(10).max(12).optional(),
        className: z
          .string()
          .trim()
          .min(2)
          .max(30)
          .transform((s) => s.toUpperCase())
          .optional(),
        userIds: z.array(z.string().uuid()).max(200).optional(),
        allStudents: z.boolean().optional(),
      })
      .strict()
      .parse(body);
    return this.admin.bulkSetExamAccess(req.user.id, req.user.roles, input);
  }

  @Patch('users/:id')
  @Throttle({ default: { limit: 40, ttl: 60000 } })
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
        email: multiEmailSchema.nullable().optional(),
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
  getExamAccess(@Req() req: AuthRequest, @Param('id') id: string) {
    if (!req.user.roles.includes('ADMIN')) {
      throw new ForbiddenException('Chỉ quản trị viên mới có quyền xem phân quyền đề thi.');
    }
    return this.admin.getExamAccess(id);
  }

  @Post('exams/:id/access')
  setExamAccess(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    if (!req.user.roles.includes('ADMIN')) {
      throw new ForbiddenException('Chỉ quản trị viên mới có quyền cấu hình phân quyền đề thi.');
    }
    const input = z
      .object({
        accessMode: z.enum(['OPEN_TO_ALLOWED', 'RESTRICTED']),
        grades: z.array(z.number().int().min(10).max(12)).max(3).default([]),
        classNames: z
          .array(
            z
              .string()
              .trim()
              .min(2)
              .max(30)
              .transform((s) => s.toUpperCase()),
          )
          .max(100)
          .default([]),
        userIds: z.array(z.string().uuid()).max(500).default([]),
      })
      .strict()
      .parse(body);
    return this.admin.setExamAccess(req.user.id, id, input);
  }

  @Get('exams')
  listExams(@Req() req: AuthRequest, @Query() rawQuery: unknown) {
    const query = z
      .object({
        type: z.string().max(20).optional(),
        subject: z.string().max(60).optional(),
        published: z.enum(['true', 'false', '']).optional(),
        lifecycleStatus: z.enum(['DRAFT', 'REVIEW', 'APPROVED', 'PUBLISHED', 'ARCHIVED', '']).optional(),
        q: z.string().max(120).optional(),
      })
      .parse(rawQuery);
    return this.admin.listExams(
      {
        type: query.type || undefined,
        subject: query.subject || undefined,
        published: query.published || undefined,
        lifecycleStatus: query.lifecycleStatus || undefined,
        q: query.q || undefined,
      },
      req.user.roles,
    );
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
        answersPublished: z.boolean().optional(),
        reviewPolicy: reviewPolicyEnum.optional(),
        releaseAt: z.iso.datetime({ offset: true }).nullable().optional(),
        accessCode: z.string().trim().max(60).nullable().optional(),
      })
      .strict()
      .parse(body);
    return this.admin.updateExam(req.user.id, req.user.roles, id, input);
  }

  @Post('exams/:id/transition')
  transitionExamLifecycle(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    const input = z
      .object({
        status: z.enum(['DRAFT', 'REVIEW', 'APPROVED', 'PUBLISHED', 'ARCHIVED']),
        note: z.string().trim().max(500).optional(),
      })
      .strict()
      .parse(body);
    return this.admin.transitionExamLifecycle(req.user.id, req.user.roles, id, input.status, input.note);
  }

  @Post('exams/:id/clone')
  cloneExam(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.admin.cloneExam(req.user.id, req.user.roles, id);
  }

  @Get('exams/:id/export')
  exportExam(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.admin.exportExamJson(req.user.id, req.user.roles, id);
  }

  @Get('exams/:id/analytics')
  examAnalytics(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.admin.getExamAnalytics(req.user.id, req.user.roles, id);
  }

  @Post('exams/import')
  @Throttle({ default: { limit: 15, ttl: 60000 } })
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
        maxPoints: z.number().finite().positive().max(2000).optional(),
        published: z.boolean().default(false),
        source: z.string().max(500).optional(),
        description: z.string().max(2000).optional(),
        reviewPolicy: reviewPolicyEnum.optional(),
        alsoSaveToBank: z.boolean().default(false),
        paper: paperSchema.optional(),
        answerKey: z.record(z.string(), solutionSchema).optional(),
        questions: z
          .array(
            z.object({
              kind: kindEnum,
              section: z.number().int().min(1).max(10).optional(),
              groupId: z.string().max(120).optional(),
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
                  kind: z.enum(['TEXT', 'NUMBER', 'AUDIO']),
                  maxLength: z.number().int().min(1).max(20000),
                })
                .optional(),
              maxPoints: z.number().finite().positive().max(150).optional(),
              solution: solutionSchema,
            }),
          )
          .max(200)
          .optional(),
        passages: z.array(passageSchema).max(100).optional(),
        sections: z.array(sectionSchema).max(10).optional(),
      })
      .strict()
      .parse(body);
    if ((input.kind === 'OFFICIAL' || input.kind === 'INTERNAL') && !req.user.roles.includes('ADMIN')) {
      throw new ForbiddenException('Chỉ quản trị viên mới có quyền tạo đề thi chính thức hoặc nội bộ.');
    }
    return this.admin.importExam(req.user.id, req.user.roles, input as ImportExamInput);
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
        variantCount: z.number().int().min(1).max(24).optional(),
        variantMode: z.enum(['SAME_QUESTIONS', 'DISTINCT']).optional(),
        shuffleOptions: z.boolean().optional(),
        startCode: z.number().int().min(1).max(9999).optional(),
        seed: z.string().trim().max(64).optional(),
        blueprint: z
          .array(
            z.object({
              kind: kindEnum,
              count: z.number().int().min(0).max(200),
              difficulty: z
                .enum(['ALL', 'BASIC', 'STANDARD', 'MEDIUM', 'ADVANCED'])
                .transform((v) => (v === 'MEDIUM' ? 'STANDARD' : v))
                .optional(),
              topic: z.string().max(200).optional(),
              sectionTitle: z.string().max(200).optional(),
              sectionInstruction: z.string().max(1000).optional(),
              pointsPerQuestion: z.number().finite().positive().max(150).optional(),
            }),
          )
          .min(1)
          .max(10)
          .refine(
            (bp) => {
              const total = bp.reduce((sum, rule) => sum + rule.count, 0);
              return total >= 1 && total <= 200;
            },
            'Tổng số câu hỏi của ma trận sinh đề phải từ 1 đến 200 câu.',
          ),
      })
      .strict()
      .parse(body);
    return this.admin.generateRandomExam(req.user.id, req.user.roles, input as GenerateExamInput);
  }

  @Post('questions/sync-from-exams')
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  syncFromExams(@Req() req: AuthRequest) {
    if (!req.user.roles.includes('ADMIN')) {
      throw new ForbiddenException('Chỉ quản trị viên mới có quyền đồng bộ ngân hàng từ toàn bộ đề thi.');
    }
    return this.admin.syncBankFromExistingExams(req.user.id);
  }

  @Get('questions')
  listQuestions(@Query() rawQuery: unknown) {
    const query = z
      .object({
        type: z.string().max(20).optional(),
        subject: z.string().max(60).optional(),
        kind: z.string().max(30).optional(),
        difficulty: z.string().max(30).optional(),
        topic: z.string().max(200).optional(),
        status: z.enum(['ACTIVE', 'ARCHIVED', 'ALL']).optional(),
        q: z.string().max(120).optional(),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(20),
      })
      .parse(rawQuery);
    return this.admin.listQuestions({
      type: query.type || undefined,
      subject: query.subject || undefined,
      kind: query.kind || undefined,
      difficulty: query.difficulty || undefined,
      topic: query.topic || undefined,
      status: query.status,
      q: query.q || undefined,
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Post('questions')
  createQuestion(@Req() req: AuthRequest, @Body() body: unknown) {
    const input = bankQuestionSchema.parse(body);
    return this.admin.createQuestion(req.user.id, input as BankQuestionInput);
  }

  @Post('questions/bulk-import')
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  bulkImportQuestions(@Req() req: AuthRequest, @Body() body: unknown) {
    const input = z.object({ items: z.array(bankQuestionSchema).min(1).max(300) }).parse(body);
    return this.admin.bulkImportQuestions(req.user.id, input.items as BankQuestionInput[]);
  }

  @Patch('questions/:id')
  updateQuestion(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    const input = updateBankQuestionSchema.parse(body);
    return this.admin.updateQuestion(
      req.user.id,
      req.user.roles,
      id,
      input as UpdateBankQuestionInput,
    );
  }

  @Delete('questions/:id')
  deleteQuestion(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.admin.deleteQuestion(req.user.id, req.user.roles, id);
  }

  @Post('questions/:id/clone')
  cloneQuestion(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.admin.cloneQuestion(req.user.id, id);
  }

  @Post('questions/:id/restore')
  restoreQuestion(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.admin.restoreQuestion(req.user.id, req.user.roles, id);
  }

  @Get('attempts/stats')
  getAttemptStats(@Req() req: AuthRequest) {
    return this.admin.getAttemptStats(req.user.id, req.user.roles);
  }

  @Get('attempts')
  listAttempts(@Req() req: AuthRequest, @Query() rawQuery: unknown) {
    const query = z
      .object({
        page: z.coerce.number().int().min(1).max(10000).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
        filter: z.enum(['ALL', 'PENDING', 'GRADED', 'IN_PROGRESS']).default('ALL'),
        examId: z
          .string()
          .trim()
          .max(120)
          .regex(/^[a-zA-Z0-9._-]*$/)
          .optional()
          .transform((v) => v || undefined),
        q: z.string().trim().max(120).optional(),
      })
      .parse(rawQuery);
    const effectivePageSize = query.pageSize ?? query.limit ?? 50;
    return this.admin.listAttempts(
      {
        page: query.page,
        pageSize: effectivePageSize,
        filter: query.filter,
        examId: query.examId,
        q: query.q || undefined,
      },
      req.user.id,
      req.user.roles,
    );
  }

  @Get('attempts/export')
  @Throttle({ default: { limit: 15, ttl: 60_000 } })
  async exportAttempts(
    @Req() req: AuthRequest,
    @Query() rawQuery: unknown,
    @Res() res: Response,
  ) {
    const query = z
      .object({
        filter: z.enum(['ALL', 'PENDING', 'GRADED', 'IN_PROGRESS']).default('ALL'),
        examId: z
          .string()
          .trim()
          .max(120)
          .regex(/^[a-zA-Z0-9._-]*$/)
          .optional()
          .transform((v) => v || undefined),
        q: z.string().trim().max(120).optional(),
      })
      .parse(rawQuery);
    const csv = await this.admin.exportAttemptsCsv(
      req.user.id,
      req.user.roles,
      query.filter,
      query.examId,
      query.q || undefined,
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="bang-diem-cham-bai.csv"');
    res.send(csv);
  }

  @Get('audit-logs')
  listAuditLogs(@Req() req: AuthRequest, @Query() rawQuery: unknown) {
    const query = z
      .object({
        event: z.string().max(80).optional(),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(30),
      })
      .parse(rawQuery);
    return this.admin.listAuditLogs(req.user.id, req.user.roles, query);
  }

  @Get('roster')
  listRoster(@Req() req: AuthRequest, @Query() rawQuery: unknown) {
    if (!req.user.roles.includes('ADMIN')) {
      throw new ForbiddenException('Chỉ quản trị viên mới có quyền xem danh sách tra cứu học sinh.');
    }
    const query = z
      .object({
        q: z.string().max(120).optional(),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(30),
      })
      .parse(rawQuery);
    return this.admin.listStudentRoster(query);
  }

  @Post('roster/bulk')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  bulkUpsertRoster(@Req() req: AuthRequest, @Body() body: unknown) {
    if (!req.user.roles.includes('ADMIN')) {
      throw new ForbiddenException('Chỉ quản trị viên mới có quyền nhập danh sách tra cứu học sinh.');
    }
    const input = z
      .object({
        items: z
          .array(
            z.object({
              fullName: z.string().trim().min(2).max(120),
              className: z.string().trim().min(2).max(24),
            }),
          )
          .min(1)
          .max(3000),
      })
      .strict()
      .parse(body);
    return this.admin.bulkUpsertRoster(req.user.id, input.items);
  }

  @Delete('roster/:id')
  deleteRosterItem(@Req() req: AuthRequest, @Param('id') id: string) {
    if (!req.user.roles.includes('ADMIN')) {
      throw new ForbiddenException('Chỉ quản trị viên mới có quyền xóa danh sách tra cứu học sinh.');
    }
    return this.admin.deleteRosterItem(req.user.id, id);
  }

  @Get('enrollment-requests')
  listEnrollmentRequests(@Req() req: AuthRequest, @Query() rawQuery: unknown) {
    const query = z
      .object({
        status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'ALL']).default('PENDING'),
      })
      .parse(rawQuery);
    return this.admin.listEnrollmentRequests(req.user.id, req.user.roles, query.status);
  }

  @Post('enrollment-requests/bulk-review')
  bulkReviewEnrollments(@Req() req: AuthRequest, @Body() body: unknown) {
    const input = z
      .object({
        ids: z.array(z.string().uuid()).min(1).max(100),
        action: z.enum(['APPROVE', 'REJECT']),
        note: z.string().trim().max(400).optional(),
      })
      .strict()
      .parse(body);
    return this.admin.bulkReviewEnrollmentRequests(
      req.user.id,
      req.user.roles,
      input.ids,
      input.action,
      input.note,
    );
  }

  @Post('enrollment-requests/:id/approve')
  approveEnrollment(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.admin.reviewEnrollmentRequest(req.user.id, req.user.roles, id, 'APPROVE');
  }

  @Post('enrollment-requests/:id/reject')
  rejectEnrollment(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    const input = z
      .object({ note: z.string().trim().max(500).optional() })
      .strict()
      .parse(body ?? {});
    return this.admin.reviewEnrollmentRequest(req.user.id, req.user.roles, id, 'REJECT', input.note);
  }

  @Get('attempts/:id')
  getAttempt(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.admin.getAttemptForGrading(id, req.user.id, req.user.roles);
  }

  @Patch('attempts/:id/grade')
  gradeAttempt(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    const rubricItemSchema = z
      .object({
        criterionId: z.string().min(1).max(60),
        criterionTitle: z.string().min(1).max(200).optional(),
        level: z.union([z.literal(4), z.literal(3), z.literal(2), z.literal(1), z.literal(0)]),
        levelLabel: z.string().min(1).max(60).optional(),
        points: z.number().finite().min(0).max(150),
        maxPoints: z.number().finite().min(0).max(150).optional(),
      })
      .strict();
    const rubricSchema = z
      .object({
        rubricId: z.string().min(1).max(80),
        totalPoints: z.number().finite().min(0).max(150).optional(),
        maxPoints: z.number().finite().min(0).max(150).optional(),
        bandLevel: z.union([z.literal(4), z.literal(3), z.literal(2), z.literal(1)]).optional(),
        bandLabel: z.string().min(1).max(120).optional(),
        items: z.array(rubricItemSchema).min(1).max(20),
      })
      .strict();
    const input = z
      .object({
        scores: z
          .record(z.string().min(1).max(100), z.number().finite().min(0).max(150))
          .refine((s) => Object.keys(s).length > 0, 'Cần nhập điểm cho ít nhất một câu tự luận.'),
        comments: z
          .record(z.string().min(1).max(100), z.string().trim().max(4000))
          .optional(),
        rubrics: z
          .record(z.string().min(1).max(100), rubricSchema.nullable())
          .optional(),
        reason: z.string().trim().max(500).optional(),
        expectedRevision: z.number().int().min(0).optional(),
      })
      .strict()
      .parse(body);
    return this.admin.gradeAttemptManual(
      req.user.id,
      req.user.roles,
      id,
      input.scores,
      input.comments ?? {},
      (input.rubrics ?? {}) as Record<string, ManualRubricInput | null>,
      input.reason,
      input.expectedRevision,
    );
  }
}
