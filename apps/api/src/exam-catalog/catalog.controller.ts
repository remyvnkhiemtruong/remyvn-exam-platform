import { Controller, Get, Inject, Param, Query, Req } from '@nestjs/common';
import { ApiTags, ApiQuery } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthService, type AuthRequest } from '../auth/auth.service.ts';
import { CatalogService } from './catalog.service.ts';
@ApiTags('Catalog')
@Controller()
export class CatalogController {
  constructor(
    @Inject(CatalogService) private catalog: CatalogService,
    @Inject(AuthService) private auth: AuthService,
  ) {}
  @Get('exam-types') types() {
    return this.catalog.types();
  }
  @Get('exam-types/:code') type(@Param('code') code: string) {
    return this.catalog.type(code);
  }
  @Get('exam-types/:code/subjects') subjects(@Param('code') code: string) {
    return this.catalog.subjects(code);
  }
  @Get('exams')
  @ApiQuery({ name: 'page', required: false, type: Number })
  list(@Query() query: unknown) {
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
    );
  }
  @Get('exams/:id')
  async detail(@Param('id') id: string, @Req() req: AuthRequest) {
    let isStaff = false;
    try {
      await this.auth.authenticate(req);
      isStaff = Boolean(req.user?.roles.includes('ADMIN') || req.user?.roles.includes('TEACHER'));
    } catch {
      isStaff = false;
    }
    return this.catalog.detail(id, isStaff);
  }
}
