import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { DbService } from '../common/db.service.ts';
import { SecurityPolicyService } from './security-policy.service.ts';
import { SecurityStoreService, type PurgeExpiredSecurityResult } from './security-store.service.ts';

const RETENTION_SWEEP_INTERVAL_MS = 6 * 60 * 60_000; // Every 6 hours
const RETENTION_BOOT_DELAY_MS = 10 * 60_000;

export interface ManualRetentionPurgeResult extends PurgeExpiredSecurityResult {
  retentionDays: number;
  ranAt: string;
}

/**
 * Periodic & manual retention sweep for transient security monitoring tables (> 90 days TTL).
 * Strictly isolated from AuditLog, ExamAttempt, Submission, TrustedDevice, and DeviceChangeEvent.
 */
@Injectable()
export class SecurityRetentionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SecurityRetentionService.name);
  private bootTimer: ReturnType<typeof setTimeout> | null = null;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(SecurityStoreService) private readonly securityStore: SecurityStoreService,
    @Inject(SecurityPolicyService) private readonly policy: SecurityPolicyService,
  ) {}

  onModuleInit() {
    if (
      process.env.NODE_ENV === 'test' ||
      process.env.DISABLE_BACKGROUND_SCHEDULERS?.trim().toLowerCase() === 'true'
    ) {
      return;
    }
    this.bootTimer = setTimeout(() => {
      void this.runScheduledSweep();
    }, RETENTION_BOOT_DELAY_MS);
    this.bootTimer.unref?.();

    this.sweepTimer = setInterval(() => {
      void this.runScheduledSweep();
    }, RETENTION_SWEEP_INTERVAL_MS);
    this.sweepTimer.unref?.();
  }

  onModuleDestroy() {
    if (this.bootTimer) {
      clearTimeout(this.bootTimer);
      this.bootTimer = null;
    }
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  async runScheduledSweep(now = new Date()): Promise<PurgeExpiredSecurityResult | null> {
    if (this.running) return null;
    this.running = true;
    try {
      const result = await this.securityStore.purgeExpiredSecurityRecords(now);
      const totalRemoved =
        result.deletedChallenges +
        result.deletedSessions +
        result.deletedRiskEvents +
        result.deletedSecurityAlerts +
        result.deletedWatermarkGrants;
      if (totalRemoved > 0 || result.expiredTransfersMarked > 0) {
        this.logger.log(
          `Security retention sweep: expiredTransfers=${result.expiredTransfersMarked}, deletedChallenges=${result.deletedChallenges}, deletedSessions=${result.deletedSessions}, deletedRiskEvents=${result.deletedRiskEvents}, deletedAlerts=${result.deletedSecurityAlerts}, deletedWatermarks=${result.deletedWatermarkGrants}`,
        );
      }
      return result;
    } catch (err) {
      this.logger.warn(
        `Security retention sweep error: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    } finally {
      this.running = false;
    }
  }

  /**
   * Manual retention sweep triggered by ADMIN.
   * Never deletes AuditLog or academic exam/attempt records; logs summary to AuditLog.
   */
  async runManualPurge(actorId: string, now = new Date()): Promise<ManualRetentionPurgeResult> {
    const result = await this.securityStore.purgeExpiredSecurityRecords(now);
    const retentionDays = this.policy.getMonitoringRetentionDays();

    await this.db.auditLog.create({
      data: {
        userId: actorId,
        event: 'SECURITY_RETENTION_PURGE',
        resourceId: 'security-retention',
        metadata: {
          retentionDays,
          ...result,
        },
      },
    });

    return {
      retentionDays,
      ranAt: now.toISOString(),
      ...result,
    };
  }
}
