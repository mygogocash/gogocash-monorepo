import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import { CustomerEntitlementService } from './customer-entitlement.service';
import { RevenueCatEntitlementRefreshPort } from './revenuecat-entitlement-refresh.port';
import { REVENUECAT_OPTIONS, type RevenueCatOptions } from './revenuecat.types';

const REFRESH_AFTER_MS = 6 * 60 * 60 * 1000;
const REFRESH_BATCH_LIMIT = 100;
const REFRESH_CONCURRENCY = 10;

type RefreshReceipt = {
  failed: number;
  scanned: number;
  skipped?: 'already_running';
  succeeded: number;
};

@Injectable()
export class RevenueCatEntitlementRefreshService {
  private readonly logger = new Logger(
    RevenueCatEntitlementRefreshService.name,
  );
  private running = false;

  constructor(
    /** #6404 Part 5: the two reads, through their data-access port. */
    private readonly store: RevenueCatEntitlementRefreshPort,
    private readonly entitlements: CustomerEntitlementService,
    @Inject(REVENUECAT_OPTIONS)
    private readonly options: RevenueCatOptions,
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
  async refreshOnSchedule(): Promise<RefreshReceipt | undefined> {
    if (!isLegacyCronEnabled()) return;
    try {
      return await this.runRefresh(new Date());
    } catch (error) {
      this.logger.error(
        'RevenueCat entitlement refresh failed.',
        error instanceof Error ? error.stack : undefined,
      );
      return undefined;
    }
  }

  async runRefresh(now: Date): Promise<RefreshReceipt> {
    if (!this.options.enabled) {
      return { failed: 0, scanned: 0, succeeded: 0 };
    }
    if (this.running) {
      return {
        failed: 0,
        scanned: 0,
        skipped: 'already_running',
        succeeded: 0,
      };
    }
    this.running = true;
    try {
      const [candidates, pendingPurchases] = await Promise.all([
        this.store.findMembershipsDue({
          verifiedBefore: new Date(now.getTime() - REFRESH_AFTER_MS),
          entitlementId: this.options.entitlementId,
          environment: this.options.acceptedEnvironment,
          productIds: this.options.productIds,
          tierId: this.options.tierId,
          limit: REFRESH_BATCH_LIMIT,
        }),
        this.store.findPendingPurchases(REFRESH_BATCH_LIMIT),
      ]);
      const pendingAppUserIds = [
        ...new Set(
          pendingPurchases
            .map((candidate) => candidate.app_user_id)
            .map((appUserId) => String(appUserId ?? '').trim())
            .filter(Boolean),
        ),
      ];
      const pendingSet = new Set(pendingAppUserIds);
      const membershipAppUserIds = [
        ...new Set(
          candidates
            .map((candidate) => candidate.provider_app_user_id)
            .map((appUserId) => String(appUserId ?? '').trim())
            .filter(
              (appUserId) => Boolean(appUserId) && !pendingSet.has(appUserId),
            ),
        ),
      ];
      const tasks = [
        ...pendingAppUserIds.map((appUserId) => ({
          appUserId,
          kind: 'purchase_started' as const,
        })),
        ...membershipAppUserIds.map((appUserId) => ({
          appUserId,
          kind: 'membership' as const,
        })),
      ].slice(0, REFRESH_BATCH_LIMIT);
      let succeeded = 0;
      let failed = 0;
      for (
        let offset = 0;
        offset < tasks.length;
        offset += REFRESH_CONCURRENCY
      ) {
        const batch = tasks.slice(offset, offset + REFRESH_CONCURRENCY);
        const outcomes = await Promise.allSettled(
          batch.map(({ appUserId, kind }) =>
            kind === 'purchase_started'
              ? this.entitlements.reconcilePurchaseStartedAppUserId(
                  appUserId,
                  now,
                )
              : this.entitlements.syncByAppUserIds([appUserId], now),
          ),
        );
        succeeded += outcomes.filter(
          (outcome) => outcome.status === 'fulfilled',
        ).length;
        failed += outcomes.filter(
          (outcome) => outcome.status === 'rejected',
        ).length;
      }
      if (failed > 0) {
        this.logger.warn(
          `RevenueCat entitlement refresh completed with ${failed} failure(s) out of ${tasks.length}.`,
        );
      }
      return { failed, scanned: tasks.length, succeeded };
    } finally {
      this.running = false;
    }
  }
}
