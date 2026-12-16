import {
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
import { NotificationService } from './notification.service.ts';

@ApiTags('Notifications')
@ApiCookieAuth('exam_session')
@UseGuards(AuthGuard)
@Controller('notifications')
export class NotificationController {
  constructor(@Inject(NotificationService) private notifications: NotificationService) {}

  @Get()
  list(@Req() req: AuthRequest, @Query() rawQuery: unknown) {
    const query = z
      .object({
        limit: z.coerce.number().int().min(1).max(50).default(20),
        unreadOnly: z
          .enum(['true', 'false'])
          .optional()
          .transform((v) => v === 'true'),
      })
      .parse(rawQuery);
    return this.notifications.listForUser(req.user.id, query.limit, Boolean(query.unreadOnly));
  }

  @Patch(':id/read')
  markRead(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.notifications.markRead(req.user.id, id);
  }

  @Post('read-all')
  markAllRead(@Req() req: AuthRequest) {
    return this.notifications.markAllRead(req.user.id);
  }
}
