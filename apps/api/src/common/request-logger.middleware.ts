import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export type RequestWithId = Request & { requestId?: string };

/**
 * Lightweight structured JSON request logger with X-Request-Id correlation.
 * Skips noisy health checks unless they return >= 400.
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
  res.on('finish', () => {
    const path = req.originalUrl || req.url;
    if (
      res.statusCode < 400 &&
      (path.startsWith('/api/v1/health') || path.startsWith('/api/v1/ready'))
    ) {
      return;
    }
    if (process.env.NODE_ENV === 'test') return;
    const durationMs = Date.now() - startedAt;
    const entry = {
      ts: new Date().toISOString(),
      level: res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
      requestId,
      method: req.method,
      path: path.split('?')[0],
      status: res.statusCode,
      durationMs,
    };
    console.log(JSON.stringify(entry));
  });
  next();
}
