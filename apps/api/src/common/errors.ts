import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { ZodError } from 'zod';
import type { Response } from 'express';
@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    const status =
      error instanceof ZodError ? 400 : error instanceof HttpException ? error.getStatus() : 500;
    const detail = error instanceof HttpException ? error.getResponse() : null;
    const message =
      error instanceof ZodError
        ? 'Dữ liệu không hợp lệ.'
        : typeof detail === 'string'
          ? detail
          : detail && typeof detail === 'object' && 'message' in detail
            ? detail.message
            : 'Có lỗi máy chủ. Vui lòng thử lại.';
    if (status >= 500) console.error(error);
    response
      .status(status)
      .json({ error: { status, message }, serverTime: new Date().toISOString() });
  }
}
