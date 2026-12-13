import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module.ts';
import { ApiErrorFilter } from './common/errors.ts';
import type { Request, Response, NextFunction } from 'express';
export async function createApp() {
  if (
    process.env.NODE_ENV === 'production' &&
    (!process.env.WEB_ORIGIN?.startsWith('https://') || !process.env.DATABASE_URL)
  )
    throw new Error('Production requires HTTPS WEB_ORIGIN and DATABASE_URL.');
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.set('trust proxy', 1);
  app.useBodyParser('json', { limit: '9mb' });
  app.setGlobalPrefix('api/v1');
  app.use(
    helmet({ contentSecurityPolicy: process.env.NODE_ENV === 'production' ? undefined : false }),
  );
  app.use(cookieParser());
  const allowedOrigins = (process.env.WEB_ORIGIN ?? 'http://localhost:3000')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  app.enableCors({
    origin: allowedOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type', 'X-CSRF-Token'],
  });
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    if (
      !['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
      (!req.headers.origin || !allowedOrigins.includes(req.headers.origin))
    )
      return res.status(403).json({ error: { message: 'Nguồn yêu cầu không được cho phép.' } });
    next();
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
