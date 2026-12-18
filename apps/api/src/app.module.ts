import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { DbService } from './common/db.service.ts';
import { RedisThrottlerStorage } from './common/redis-throttler.storage.ts';
import { AuthService } from './auth/auth.service.ts';
import { AuthGuard } from './auth/auth.guard.ts';
import { AuthController } from './auth/auth.controller.ts';
import { AdminStepUpGuard } from './auth/step-up.guard.ts';
import { SECURITY_CONTROLLERS, SECURITY_PROVIDERS } from './security/security.module.ts';
import { CatalogService } from './exam-catalog/catalog.service.ts';
import { CatalogController } from './exam-catalog/catalog.controller.ts';
import { AttemptService } from './exam-attempts/attempt.service.ts';
import { AttemptController } from './exam-attempts/attempt.controller.ts';
import { HealthController } from './health/health.controller.ts';
import { AdminGuard } from './admin/admin.guard.ts';
import { AdminService } from './admin/admin.service.ts';
import { AdminController } from './admin/admin.controller.ts';
import { OnlineClassService } from './online-classes/online-class.service.ts';
import { OnlineClassController } from './online-classes/online-class.controller.ts';
import { ContestService } from './contests/contest.service.ts';
import { ContestController } from './contests/contest.controller.ts';
import { UploadController } from './uploads/upload.controller.ts';
import { GoogleService } from './google/google.service.ts';
import { GoogleController } from './google/google.controller.ts';
import { DiscussionService } from './discussions/discussion.service.ts';
import { DiscussionController } from './discussions/discussion.controller.ts';
import { NotificationService } from './notifications/notification.service.ts';
import { NotificationController } from './notifications/notification.controller.ts';
@Module({
  providers: [
    {
      provide: RedisThrottlerStorage,
      useFactory: () => new RedisThrottlerStorage(),
    },
  ],
  exports: [RedisThrottlerStorage],
})
class ThrottlerStorageModule {}

@Module({
  imports: [
    ThrottlerStorageModule,
    ThrottlerModule.forRootAsync({
      imports: [ThrottlerStorageModule],
      inject: [RedisThrottlerStorage],
      useFactory: (storage: RedisThrottlerStorage) => ({
        throttlers: [{ ttl: 60_000, limit: 240 }],
        storage,
      }),
    }),
  ],
  controllers: [
    AuthController,
    CatalogController,
    AttemptController,
    HealthController,
    AdminController,
    OnlineClassController,
    ContestController,
    UploadController,
    GoogleController,
    DiscussionController,
    NotificationController,
    ...SECURITY_CONTROLLERS,
  ],
  providers: [
    DbService,
    AuthService,
    AuthGuard,
    AdminGuard,
    AdminStepUpGuard,
    ...SECURITY_PROVIDERS,
    CatalogService,
    AttemptService,
    AdminService,
    OnlineClassService,
    ContestService,
    GoogleService,
    DiscussionService,
    NotificationService,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class AppModule {}
