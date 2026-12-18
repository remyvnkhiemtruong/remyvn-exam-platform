import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module.ts';
import { ApiErrorFilter } from './common/errors.ts';
import { requestLoggerMiddleware } from './common/request-logger.middleware.ts';
import type { Request, Response, NextFunction } from 'express';

function routeMaxJsonBytes(reqPath: string): number {
  const path = reqPath.replace(/\/+$/, '');
  if (path === '/api/v1/admin/uploads/audio' || path === '/api/v1/uploads/speaking-audio') {
    return 18 * 1024 * 1024;
  }
  if (path === '/api/v1/admin/uploads/image') return 8 * 1024 * 1024;
  if (path === '/api/v1/admin/exams/import' || path === '/api/v1/admin/questions/bulk-import') {
    return 4 * 1024 * 1024;
  }
  if (path === '/api/v1/admin/roster/bulk') return 2 * 1024 * 1024;
  return 512 * 1024;
}

export async function createApp() {
  const allowedOrigins = (process.env.WEB_ORIGIN ?? 'http://localhost:3000')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (
    process.env.NODE_ENV === 'production' &&
    (allowedOrigins.length === 0 ||
      !allowedOrigins.every((o) => /^https:\/\/[^/\s]+$/.test(o)) ||
      !process.env.DATABASE_URL)
  )
    throw new Error('Production requires HTTPS WEB_ORIGIN and DATABASE_URL.');
  if (
    process.env.NODE_ENV === 'production' &&
    process.env.GOOGLE_CLIENT_ID?.trim() &&
    !process.env.GOOGLE_TOKEN_ENCRYPTION_KEY?.trim()
  ) {
    console.warn(
      '[SECURITY WARNING] GOOGLE_CLIENT_ID is set in production without GOOGLE_TOKEN_ENCRYPTION_KEY. OAuth token encryption will fail closed until GOOGLE_TOKEN_ENCRYPTION_KEY is configured.',
    );
  }
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
  });
  app.set('trust proxy', 'loopback, linklocal, uniquelocal');
  app.setGlobalPrefix('api/v1');
  app.use(requestLoggerMiddleware);
  app.use(
    helmet({
      contentSecurityPolicy: process.env.NODE_ENV === 'production' ? undefined : false,
      hsts: false,
      referrerPolicy: { policy: 'no-referrer' },
    }),
  );
  app.use(cookieParser());
  app.enableCors({
    origin: allowedOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'X-Attempt-Control-Version'],
  });
  // Enforce Origin check and Content-Length cap BEFORE parsing potentially large JSON bodies
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    if (
      !['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
      (!req.headers.origin || !allowedOrigins.includes(req.headers.origin))
    )
      return res.status(403).json({
        error: { status: 403, message: 'Nguồn yêu cầu không được cho phép.' },
        serverTime: new Date().toISOString(),
      });
    const contentLength = Number(req.headers['content-length'] ?? 0);
    if (Number.isFinite(contentLength) && contentLength > routeMaxJsonBytes(req.path)) {
      return res.status(413).json({
        error: { status: 413, message: 'Dữ liệu tải lên vượt quá dung lượng cho phép.' },
        serverTime: new Date().toISOString(),
      });
    }
    next();
  });
  // Route-scoped JSON body limit (also guards chunked requests without Content-Length)
  app.useBodyParser('json', {
    limit: '18mb',
    verify: (req: Request, _res: Response, buf: Buffer) => {
      if (buf.length > routeMaxJsonBytes(req.path)) {
        const err = new Error('Payload too large') as Error & { status?: number };
        err.status = 413;
        throw err;
      }
    },
  });
  app.useGlobalFilters(new ApiErrorFilter());
  app.enableShutdownHooks();
  if (process.env.NODE_ENV !== 'production')
    SwaggerModule.setup(
      'api/docs',
      app,
      SwaggerModule.createDocument(
        app,
        new DocumentBuilder()
          .setTitle('Online exam API')
          .setVersion('1')
          .addCookieAuth('exam_session')
          .build(),
      ),
    );
  return app;
}
if (require.main === module) {
  void createApp().then(async (app) => {
    const server = await app.listen(Number(process.env.API_PORT ?? 4000), '0.0.0.0');
    server.keepAliveTimeout = 65_000;
    server.headersTimeout = 66_000;
  });
}
