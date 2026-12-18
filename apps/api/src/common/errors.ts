import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { ZodError } from 'zod';
import type { Response } from 'express';
import type { RequestWithId } from './request-logger.middleware.ts';
import { redactLogText } from './redact.ts';

function prismaCode(error: unknown): string | null {
  if (
    error &&
    typeof error === 'object' &&
    'code' in error &&
    typeof (error as { code?: unknown }).code === 'string'
  ) {
    return (error as { code: string }).code;
  }
  return null;
}

function isBadJsonError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { status?: number; type?: string };
  return e.status === 400 && (e.type === 'entity.parse.failed' || error instanceof SyntaxError);
}

function sanitizeZodMessage(issueMsg: string | undefined): string {
  if (!issueMsg) return 'Dữ liệu không hợp lệ.';
  // Preserve explicit Vietnamese messages; replace default English Zod schema leaks
  if (/[\u00C0-\u1EF9]/.test(issueMsg)) return issueMsg;
  return 'Dữ liệu gửi lên không đúng định dạng hoặc thiếu trường bắt buộc.';
}

function normalizeHttpDetailMessage(status: number, detail: unknown): string {
  let raw = '';
  if (typeof detail === 'string') {
    raw = detail;
  } else if (detail && typeof detail === 'object' && 'message' in detail) {
    const m = (detail as { message?: unknown }).message;
    if (Array.isArray(m)) {
      raw = m.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).join('; ');
    } else if (typeof m === 'string') {
      raw = m;
    }
  }
  if (status === 429 && (!raw || /throttler|too many requests/i.test(raw))) {
    return 'Bạn thao tác quá nhanh. Vui lòng chờ giây lát rồi thử lại.';
  }
  return raw.trim() || 'Có lỗi máy chủ. Vui lòng thử lại.';
}

function extractHttpErrorExtras(detail: unknown): {
  code?: string;
  details?: Record<string, unknown>;
} {
  if (!detail || typeof detail !== 'object') return {};
  const obj = detail as Record<string, unknown>;
  const out: { code?: string; details?: Record<string, unknown> } = {};
  if (typeof obj.code === 'string' && /^[A-Z0-9_]{2,64}$/.test(obj.code)) {
    out.code = obj.code;
  }
  if (obj.details && typeof obj.details === 'object' && !Array.isArray(obj.details)) {
    out.details = obj.details as Record<string, unknown>;
  }
  return out;
}

@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const response = http.getResponse<Response>();
    const request = http.getRequest<RequestWithId>();
    if (response.headersSent) return;

    const pCode = prismaCode(error);
    const status =
      error instanceof ZodError
        ? 400
        : isBadJsonError(error)
          ? 400
          : error instanceof HttpException
            ? error.getStatus()
            : error && typeof error === 'object' && 'status' in error && error.status === 413
              ? 413
              : pCode === 'P2002' || pCode === 'P2034'
                ? 409
                : pCode === 'P2003' || pCode === 'P2023'
                  ? 400
                  : pCode === 'P2025'
                    ? 404
                    : pCode === 'P2024'
                      ? 503
                      : 500;

    const detail = error instanceof HttpException ? error.getResponse() : null;
    const message =
      error instanceof ZodError
        ? sanitizeZodMessage(error.issues[0]?.message)
        : isBadJsonError(error)
          ? 'Nội dung JSON không hợp lệ.'
          : status === 413
            ? 'Dữ liệu tải lên vượt quá dung lượng cho phép.'
            : pCode === 'P2002'
              ? 'Dữ liệu bị trùng lặp với bản ghi đã tồn tại.'
              : pCode === 'P2034'
                ? 'Xung đột cập nhật đồng thời. Vui lòng thử lại.'
                : pCode === 'P2003' || pCode === 'P2023'
                  ? 'Tham chiếu dữ liệu không hợp lệ hoặc không tồn tại.'
                  : pCode === 'P2025'
                    ? 'Không tìm thấy bản ghi tương ứng.'
                    : pCode === 'P2024'
                      ? 'Hệ thống cơ sở dữ liệu đang bận. Vui lòng thử lại sau giây lát.'
                      : normalizeHttpDetailMessage(status, detail);

    if (status >= 500) {
      const errObj = {
        ts: new Date().toISOString(),
        level: 'error',
        component: 'ApiErrorFilter',
        status,
        requestId: request?.requestId,
        method: request?.method,
        path: request?.originalUrl?.split('?')[0],
        ...(error instanceof Error
          ? { name: error.name, message: redactLogText(error.message) }
          : { code: pCode }),
      };
      console.error(JSON.stringify(errObj));
    }
    const extras = error instanceof HttpException ? extractHttpErrorExtras(detail) : {};
    response.status(status).json({
      error: {
        status,
        message,
        ...(extras.code ? { code: extras.code } : {}),
        ...(extras.details ? { details: extras.details } : {}),
      },
      serverTime: new Date().toISOString(),
    });
  }
}
