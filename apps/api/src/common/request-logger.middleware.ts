import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export type RequestWithId = Request & { requestId?: string };

/**
 * Lightweight structured JSON request logger with X-Request-Id correlation.
 * Logs completed and prematurely aborted requests; skips noisy 2xx health checks.
 */
export function requestLoggerMiddleware(req: RequestWithId, res: Response, next: NextFunction) {
  const incomingId = req.headers['x-request-id'];
  const requestId =
    typeof incomingId === 'string' && /^[a-zA-Z0-9_-]{6,64}$/.test(incomingId)
      ? incomingId
      : randomUUID().slice(0, 12);
  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  const startedAt = Date.now();
  let logged = false;
  const emit = (aborted: boolean) => {
    if (logged) return;
    logged = true;
    const path = req.originalUrl || req.url;
    const status = aborted ? 499 : res.statusCode;
    if (
      !aborted &&
      status < 400 &&
      (path.startsWith('/api/v1/health') || path.startsWith('/api/v1/ready'))
    ) {
      return;
    }
    if (process.env.NODE_ENV === 'test') return;
    const durationMs = Date.now() - startedAt;
    const entry = {
      ts: new Date().toISOString(),
      level: status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info',
      requestId,
      method: req.method,
      path: path.split('?')[0],
      status,
      ...(aborted ? { aborted: true } : {}),
      durationMs,
    };
    console.log(JSON.stringify(entry));
  };

  res.on('finish', () => emit(false));
  res.on('close', () => {
    if (!res.writableEnded) emit(true);
  });
  next();
}
