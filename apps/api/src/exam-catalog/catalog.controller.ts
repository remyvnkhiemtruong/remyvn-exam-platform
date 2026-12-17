import { Controller, Get, Inject, Param, Query, Req, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard } from '../auth/auth.guard.ts';
import type { AuthRequest } from '../auth/auth.service.ts';
import { CatalogService } from './catalog.service.ts';

@ApiTags('Catalog')
@ApiCookieAuth('exam_session')
@UseGuards(AuthGuard)
@Controller()
export class CatalogController {
  constructor(@Inject(CatalogService) private catalog: CatalogService) {}

  private actor(req: AuthRequest): { actorId: string; isAdmin: boolean; isTeacher: boolean } {
    const isAdmin = req.user.roles.includes('ADMIN');
    const isTeacher = !isAdmin && req.user.roles.includes('TEACHER');
    return { actorId: req.user.id, isAdmin, isTeacher };
  }

  @Get('exam-types')
  types() {
    return this.catalog.types();
  }

  @Get('exam-types/:code')
  type(@Param('code') code: string) {
    return this.catalog.type(code);
  }

  @Get('exam-types/:code/subjects')
  subjects(@Param('code') code: string) {
    return this.catalog.subjects(code);
  }

  @Get('exams')
  @ApiQuery({ name: 'page', required: false, type: Number })
  list(@Query() query: unknown, @Req() req: AuthRequest) {
    const { actorId, isAdmin, isTeacher } = this.actor(req);
    return this.catalog.list(
      z
        .object({
          type: z.enum(['VSAT', 'VACT', 'HSCA', 'THPT', 'HSA', 'QDA']).optional(),
          q: z.string().max(120).optional(),
          subject: z.string().max(60).optional(),
          year: z.coerce.number().int().min(2020).max(2100).optional(),
          kind: z.enum(['ILLUSTRATION', 'PRACTICE', 'MOCK', 'INTERNAL', 'OFFICIAL']).optional(),
          difficulty: z.enum(['BASIC', 'STANDARD', 'MEDIUM', 'ADVANCED']).optional(),
          page: z.coerce.number().int().min(1).max(10000).default(1),
          pageSize: z.coerce.number().int().min(1).max(50).default(12),
          sort: z.enum(['newest', 'oldest']).optional(),
        })
        .strict()
        .parse(query),
      isAdmin,
      actorId,
      isTeacher,
    );
  }

  @Get('exams/:id')
  @ApiQuery({ name: 'contestId', required: false, type: String })
  detail(
    @Param('id') id: string,
    @Query('contestId') contestId: string | undefined,
    @Req() req: AuthRequest,
  ) {
    const { actorId, isAdmin, isTeacher } = this.actor(req);
    const parsedContestId = z
      .string()
      .uuid()
      .optional()
      .parse(contestId?.trim() ? contestId.trim() : undefined);
    return this.catalog.detail(id, isAdmin, actorId, parsedContestId, isTeacher);
  }
}
