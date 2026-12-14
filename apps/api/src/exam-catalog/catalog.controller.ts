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

  private async resolveOptionalActor(req: AuthRequest): Promise<{
    actorId?: string;
    isStaff: boolean;
  }> {
    try {
      await this.auth.authenticate(req);
      const isStaff = Boolean(
        req.user?.roles.includes('ADMIN') || req.user?.roles.includes('TEACHER'),
      );
      return { actorId: req.user?.id, isStaff };
    } catch {
      return { actorId: undefined, isStaff: false };
    }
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
  async list(@Query() query: unknown, @Req() req: AuthRequest) {
    const { actorId, isStaff } = await this.resolveOptionalActor(req);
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
      isStaff,
      actorId,
    );
  }

  @Get('exams/:id')
  async detail(@Param('id') id: string, @Req() req: AuthRequest) {
    const { actorId, isStaff } = await this.resolveOptionalActor(req);
    return this.catalog.detail(id, isStaff, actorId);
  }
}
