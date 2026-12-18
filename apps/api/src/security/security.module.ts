import { Module } from '@nestjs/common';
import { DbService } from '../common/db.service.ts';
import { RiskEngineService } from './risk-engine.service.ts';
import { SecurityAdminController } from './security-admin.controller.ts';
import { SecurityMonitoringService } from './security-monitoring.service.ts';
import { SecurityPolicyService } from './security-policy.service.ts';
import { SecurityRateLimitService } from './security-rate-limit.service.ts';
import { SecurityRetentionService } from './security-retention.service.ts';
import { SecurityStoreService } from './security-store.service.ts';
import { SecurityStudentController } from './security-student.controller.ts';
import { SecurityTransferService } from './security-transfer.service.ts';
import { WatermarkService } from './watermark.service.ts';

/**
 * Flat-monolith registration constants for `AppModule` (avoids guard DI duplication
 * because `AuthGuard`, `AdminGuard`, and `DbService` live in `AppModule`).
 */
export const SECURITY_CONTROLLERS = [
  SecurityStudentController,
  SecurityAdminController,
] as const;

export const SECURITY_PROVIDERS = [
  SecurityStoreService,
  SecurityPolicyService,
  RiskEngineService,
  SecurityRateLimitService,
  SecurityMonitoringService,
  SecurityTransferService,
  WatermarkService,
  SecurityRetentionService,
] as const;

@Module({
  providers: [DbService, ...SECURITY_PROVIDERS],
  exports: [...SECURITY_PROVIDERS],
})
export class SecurityModule {}
