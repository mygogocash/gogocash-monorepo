import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { bangkokDayKey, nextBangkokDayStart } from 'src/utils/bangkok-day';
import { DAILY_CHECKIN_COUPON_SOURCE } from 'src/withdraw/daily-checkin-coupon-issuer';
import { WithdrawFeeCoupon } from 'src/withdraw/schemas/withdraw-fee-coupon.schema';

import {
  DAILY_CHECKIN_COUPON_DAILY_ALERT_ENV,
  resolveDailyCheckinCouponDailyAlert,
} from './daily-checkin-enabled';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * D8 budget alert (owner decision 2026-09-27): more than
 * `DAILY_CHECKIN_COUPON_DAILY_ALERT` (default 50) Daily Rewards coupons issued
 * in one Asia/Bangkok day raises one internal ops alert.
 *
 * Called after the claim that issued a coupon has committed, and never
 * awaited by it: nothing here can fail, roll back or slow a claim.
 *
 * - **The count is the coupons themselves**, `withdraw_fee_coupons` rows with
 *   `source: 'daily_checkin'` created inside the claim's Bangkok day, served by
 *   `withdraw_fee_coupon_source_created_at`. A crash between a claim and this
 *   check therefore loses no coupon from the tally, and the next claim that day
 *   sees it.
 * - **Once per day, cluster-wide.** `>` rather than `===`: two claims that
 *   commit together can both read 52 and neither 51, so every claim past the
 *   threshold asks, and the ops-alert ledger (`occurrenceId` per Bangkok day)
 *   lets exactly one email through. This process then stops asking for that
 *   day. A dispatch that `failed` before the ledger claimed it is retried on
 *   the next claim; one that failed after is left for manual replay, as for
 *   every ops alert.
 * - **Counts only.** The alert and the log carry the day, the count and the
 *   threshold: no coupon code (a bearer secret) and no member.
 */
@Injectable()
export class DailyCheckinCouponBudgetAlert {
  private readonly logger = new Logger(DailyCheckinCouponBudgetAlert.name);
  /** The Bangkok day this process already alerted for, or saw alerted. */
  private alertedDayKey: string | null = null;
  private warnedMisconfigured = false;

  constructor(
    @InjectModel(WithdrawFeeCoupon.name)
    private readonly couponModel: Model<WithdrawFeeCoupon>,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  /** Never rejects. `now` is the clock of the claim that issued the coupon. */
  async recordIssued(now: Date): Promise<void> {
    try {
      await this.check(now);
    } catch (error) {
      // The error may echo a connection string or provider detail; its class
      // is enough to correlate.
      this.logger.warn(
        `daily_checkin_coupon_alert_failed error=${
          error instanceof Error ? error.name : 'unknown'
        }`,
      );
    }
  }

  private async check(now: Date): Promise<void> {
    const { threshold, fallback } = resolveDailyCheckinCouponDailyAlert();
    if (fallback && !this.warnedMisconfigured) {
      this.warnedMisconfigured = true;
      this.logger.warn(
        `daily_checkin_misconfigured setting=${DAILY_CHECKIN_COUPON_DAILY_ALERT_ENV} fallback=${threshold}`,
      );
    }

    const dayEnd = nextBangkokDayStart(now);
    const dayKey = bangkokDayKey(now);
    if (this.alertedDayKey === dayKey) return;

    const issued = await this.couponModel
      .countDocuments({
        source: DAILY_CHECKIN_COUPON_SOURCE,
        createdAt: { $gte: new Date(dayEnd.getTime() - DAY_MS), $lt: dayEnd },
      })
      .exec();
    if (issued <= threshold) return;

    const { status } = await this.opsAlerts.dispatch({
      event: 'ops.rewards.daily_checkin_coupon_budget',
      occurrenceId: `daily-checkin-coupon-budget:${dayKey}`,
      vars: {
        count: String(issued),
        threshold: String(threshold),
        occurredAt: now.toISOString(),
      },
    });
    if (status !== 'failed') this.alertedDayKey = dayKey;
    // `skipped_duplicate` means another instance (or an earlier claim here)
    // already raised today's alert, so only the raising claim logs it.
    if (status !== 'skipped_duplicate') {
      this.logger.warn(
        `daily_checkin_coupon_daily_alert day_key=${dayKey} issued=${issued} threshold=${threshold} status=${status}`,
      );
    }
  }
}
