import 'reflect-metadata';
import express from 'express';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module.ts';
import { ApiErrorFilter } from './common/errors.ts';
import type { Request, Response, NextFunction } from 'express';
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
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
  });
  app.set('trust proxy', 'loopback, linklocal, uniquelocal');
  app.setGlobalPrefix('api/v1');
  app.use(
    helmet({ contentSecurityPolicy: process.env.NODE_ENV === 'production' ? undefined : false }),
  );
  app.use(cookieParser());
  app.enableCors({
    origin: allowedOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type', 'X-CSRF-Token'],
  });
  // Enforce Origin check BEFORE parsing potentially large JSON request bodies
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    if (
      !['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
      (!req.headers.origin || !allowedOrigins.includes(req.headers.origin))
    )
      return res.status(403).json({ error: { message: 'Nguồn yêu cầu không được cho phép.' } });
    next();
  });
  // Route-scoped JSON limits protect low-RAM containers from pre-auth large payload DoS
  const uploadJsonParser = express.json({ limit: '8mb' });
  const importJsonParser = express.json({ limit: '4mb' });
  const defaultJsonParser = express.json({ limit: '512kb' });
  app.use((req: Request, res: Response, next: NextFunction) => {
    const path = req.path.replace(/\/+$/, '');
    if (path === '/api/v1/admin/uploads/image') return uploadJsonParser(req, res, next);
    if (path === '/api/v1/admin/exams/import' || path === '/api/v1/admin/questions/bulk') {
      return importJsonParser(req, res, next);
    }
    return defaultJsonParser(req, res, next);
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
  void createApp().then((app) => app.listen(Number(process.env.API_PORT ?? 4000), '0.0.0.0'));
}
