import { Injectable, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { approvedConversionStatusMongoMatch } from 'src/common/conversion-status';
import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import { ScheduledFlowHealthService } from 'src/ops-alert/scheduled-flow-health.service';
import { PointService } from './point.service';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { rateCurrencyUSD } from 'src/utils/helper';
import {
  awardReconciledPurchaseConversion,
  legacyPurchaseReadyFilter,
} from 'src/tasks/legacy-purchase-writer';
import { Point } from './schemas/point.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { ReferralPayout } from './schemas/referral-payout.schema';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { buildReferralSignupAttributedHook } from 'src/analytics/referral-analytics.hooks';
import { buildReferralBonusHook } from './referral-bonus-hook';
import { ReferralProgrammeService } from './referral-programme.service';
import { NotificationService } from 'src/notification/notification.service';
import { User } from 'src/user/schemas/user.schema';
import {
  buildCashbackConfirmedNotifyHook,
  buildReferralBonusNotifyHook,
} from 'src/notification/reward-notify.hooks';

@Injectable()
export class TasksService {
  constructor(
    private readonly pointService: PointService,
    @InjectModel(Conversion.name) private conversionModel: Model<Conversion>,
    @InjectModel(Point.name) private pointModel: Model<Point>,
    @InjectModel(User.name) private userModel: Model<User>,
    @InjectModel(FeeRate.name) private feeRateModel: Model<FeeRate>,
    @InjectModel(ReferralPayout.name)
    private referralPayoutModel: Model<ReferralPayout>,
    private readonly notifications: NotificationService,
    private readonly analytics: AnalyticsService,
    /**
     * Writes whether the nightly award actually worked, for the daily
     * operations note. @Optional() so existing constructions need no new
     * wiring; without it the job runs exactly as before, unreported.
     */
    @Optional()
    private readonly flowHealth?: ScheduledFlowHealthService,
    /*
     * The admin Referral programme settings. @Optional() and LAST, so adding
     * it shifts no existing positional argument and a composition that omits
     * it keeps the shipped defaults rather than failing to boot.
     */
    @Optional()
    private readonly referralProgramme?: ReferralProgrammeService,
  ) {}
  // @Cron('45 * * * * *')
  // @Cron(CronExpression.EVERY_MINUTE)
  // @Cron('0 31 0 7 * *')
  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  async scheduledHandleCron() {
    if (!isLegacyCronEnabled()) return;
    // Only the SCHEDULED entry point is recorded. `handleCron` is also invoked
    // by hand via GET /point/save-points, and a manual re-run must not be able
    // to paint the nightly flow green.
    await (this.flowHealth
      ? this.flowHealth.record('daily_points', () => this.handleCron())
      : this.handleCron());
  }

  // Also invoked manually via GET /point/save-points (superadmin) — keep the
  // CRON_ENABLED gate on the scheduled wrapper only.
  async handleCron() {
    // Conversion points are awarded from conversions already ingested into the
    // local store (the network pull lives in withdraw/cronjob/job.service.ts).
    const filterApproved = await this.conversionModel
      .find({
        // Every stored spelling — a legacy `paid` row is cashback the member
        // earned, and this scan is what grants their purchase points, referral
        // bonus and notification. Missing it here means they never receive them.
        conversion_status: approvedConversionStatusMongoMatch(),
        add_point: { $ne: true },
        payout: { $gt: 0 },
        ...legacyPurchaseReadyFilter,
        $or: [
          { user_id: { $exists: true, $ne: null } },
          { aff_sub1: { $regex: '^user_id:' } },
        ],
        datetime_conversion: {
          $gte: new Date(new Date().setDate(new Date().getDate() - 10)),
          $lt: new Date(),
        },
      })
      .lean();
    const rate = await rateCurrencyUSD();

    const referralBonus = buildReferralBonusHook({
      userModel: this.userModel,
      feeRateModel: this.feeRateModel,
      referralPayoutModel: this.referralPayoutModel,
      conversionModel: this.conversionModel,
      // The operator's rate, ceiling and conversion limit. @Optional() on the
      // service so a composition that predates the admin page still boots and
      // keeps paying the shipped defaults.
      rewardSettings: this.referralProgramme
        ? () => this.referralProgramme!.rewardSettings()
        : undefined,
      notify: buildReferralBonusNotifyHook(this.notifications),
      onAttributed: buildReferralSignupAttributedHook(this.analytics),
    });
    const notify = buildCashbackConfirmedNotifyHook(this.notifications);

    for (const conversion of filterApproved) {
      await awardReconciledPurchaseConversion(conversion, {
        conversionModel: this.conversionModel as never,
        pointService: this.pointService,
        thbPerUsd: rate['THB'],
        referralBonus,
        notify,
      });
    }
  }
}
