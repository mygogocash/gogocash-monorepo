import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import mongoose, { Model } from 'mongoose';
import { Membership } from 'src/admin/membership/schemas/membership.schema';
import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import { CustomerEntitlementService } from './customer-entitlement.service';
import { REVENUECAT_OPTIONS, type RevenueCatOptions } from './revenuecat.types';
import { GoGoPassEnrollmentPermit } from './schemas/gogopass-enrollment-permit.schema';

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
    @InjectModel(Membership.name)
    private readonly membershipModel: Model<Membership>,
    @InjectModel(GoGoPassEnrollmentPermit.name)
    private readonly enrollmentPermitModel: Model<GoGoPassEnrollmentPermit>,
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
        this.membershipModel
          .find({
            $or: [
              { last_verified_at: mongoose.trusted({ $exists: false }) },
              { last_verified_at: null },
              {
                last_verified_at: mongoose.trusted({
                  $lt: new Date(now.getTime() - REFRESH_AFTER_MS),
                }),
              },
            ],
            provider_app_user_id: mongoose.trusted({
              $type: 'string',
              $ne: '',
            }),
            provider_entitlement_id: this.options.entitlementId,
            provider_environment: this.options.acceptedEnvironment,
            provider_product_id: mongoose.trusted({
              $in: this.options.productIds,
            }),
            source: 'revenuecat',
            tier_id: this.options.tierId,
          })
          .select('provider_app_user_id')
          .sort({ last_verified_at: 1, _id: 1 })
          .limit(REFRESH_BATCH_LIMIT)
          .lean()
          .exec(),
        this.enrollmentPermitModel
          .find({
            app_user_id: mongoose.trusted({ $type: 'string', $ne: '' }),
            status: 'purchase_started',
          })
          .select('app_user_id')
          .sort({ purchase_started_at: 1, _id: 1 })
          .limit(REFRESH_BATCH_LIMIT)
          .lean()
          .exec(),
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
