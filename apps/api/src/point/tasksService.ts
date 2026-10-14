import { conversionApprovedAt } from './referral-bonus-launch';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { approvedConversionStatusMongoMatch } from 'src/common/conversion-status';
import {
  isLegacyCronEnabled,
  isLegacyCronJobEnabled,
} from 'src/common/legacy-cron-gate';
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
import {
  PURCHASE_PAYOUT_REPAIR_WINDOW_DAYS,
  planPurchasePayoutStamp,
  purchaseAwardWindow,
  purchasePayoutRepairMode,
  type PurchasePayoutRepairMode,
} from './purchase-payout-repair';
import {
  awardPurchaseGgqCatchupConversion,
  purchaseGgqCatchupCandidateFilter,
  runPurchaseGgqCatchup,
  type PurchaseGgqCatchupReport,
} from './purchase-ggq-catchup';
import { Point } from './schemas/point.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import {
  conversionConfiguredMaxCap,
  tryLoadOfferMaxCapIndex,
  type ConversionCapIdentity,
} from 'src/withdraw/conversion-offer-identity.util';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { ReferralPayout } from './schemas/referral-payout.schema';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { buildReferralSignupAttributedHook } from 'src/analytics/referral-analytics.hooks';
import {
  buildReferralBonusHook,
  liveReferralBonusPercent,
} from './referral-bonus-hook';
import {
  planReferralBonusSweep,
  referralDispatchErrorKind,
  unsettledBonusFilter,
  REFERRAL_DISPATCH_SWEEP_LIMIT,
} from './referral-bonus-sweep';
import { ReferralProgrammeService } from './referral-programme.service';
import { NotificationService } from 'src/notification/notification.service';
import { User } from 'src/user/schemas/user.schema';
import {
  buildCashbackConfirmedNotifyHook,
  buildReferralBonusNotifyHook,
} from 'src/notification/reward-notify.hooks';

@Injectable()
export class TasksService {
  private readonly logger = new Logger(TasksService.name);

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
    /*
     * The partner shops' live Max cap, so an inviter's share is taken from
     * what the wallet pays the friend (#2847). @Optional() and LAST for the
     * same reason as above; without it partner bonuses fail closed and wait
     * for the sweep rather than paying on the global safety limit.
     */
    @Optional()
    @InjectModel(Offer.name)
    private readonly offerModel?: Model<Offer>,
  ) {}

  /** One offers read per batch — never one per purchase. */
  private offerMaxCapsFor(rows: readonly ConversionCapIdentity[]) {
    return tryLoadOfferMaxCapIndex(this.offerModel as never, rows, (message) =>
      this.logger.warn(message),
    );
  }
  // @Cron('45 * * * * *')
  // @Cron(CronExpression.EVERY_MINUTE)
  // @Cron('0 31 0 7 * *')
  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  async scheduledHandleCron() {
    if (!isLegacyCronJobEnabled('daily_points')) return;
    // Only the SCHEDULED entry point is recorded. `handleCron` is also invoked
    // by hand via GET /point/save-points, and a manual re-run must not be able
    // to paint the nightly flow green.
    await (this.flowHealth
      ? this.flowHealth.record('daily_points', () => this.handleCron())
      : this.handleCron());
  }

  /**
   * Stamp approved, unpaid purchases as payable, so the scan below can see them.
   *
   * `ready` is an idempotency fence, not an approval: the writer recomputes the
   * payout key and refuses to pay unless the stored one matches, so a re-run
   * cannot mint a second identity for the same purchase. Stamping it is
   * therefore safe to schedule — it is the hand-run step that was missing, not
   * a decision about whether anyone should be paid.
   *
   * In `dry` it writes nothing and reports what it WOULD make payable. That
   * number is the backlog, and somebody should read it before it becomes money.
   */
  private async repairPurchasePayoutEligibility(
    now: Date,
    mode: Exclude<PurchasePayoutRepairMode, 'off'>,
  ) {
    const refused: Record<string, number> = {};
    let stamped = 0;

    try {
      const candidates = await this.conversionModel
        .find({
          conversion_status: approvedConversionStatusMongoMatch(),
          add_point: { $ne: true },
          payout: { $gt: 0 },
          legacy_point_reconciliation_status: { $ne: 'ready' },
          ...purchaseAwardWindow({
            now,
            windowDays: PURCHASE_PAYOUT_REPAIR_WINDOW_DAYS,
          }),
        })
        .lean();

      for (const candidate of candidates) {
        const plan = planPurchasePayoutStamp(
          candidate as unknown as Record<string, unknown>,
          now,
        );
        if (!plan.ok) {
          const reason = 'reason' in plan ? plan.reason : 'unknown';
          refused[reason] = (refused[reason] ?? 0) + 1;
          continue;
        }
        stamped += 1;
        if (mode !== 'apply') continue;

        /*
         * The refusals ride in the filter rather than only in the read above,
         * so a row paid or quarantined between the two is not stamped anyway.
         */
        await this.conversionModel.updateOne(
          {
            _id: (candidate as { _id: unknown })._id,
            add_point: { $ne: true },
            legacy_point_reconciliation_status: { $ne: 'quarantined' },
          },
          { $set: plan.update },
        );
      }

      const detail = Object.entries(refused)
        .map(([reason, count]) => `${reason}=${count}`)
        .join(' ');
      this.logger.log(
        `Purchase payout repair (${mode}): made payable=${stamped} ` +
          `skipped=${detail || 'none'}`,
      );
      if (mode !== 'apply' && stamped > 0) {
        // Points and referral are separate payouts (#3100 / #3101). The repair
        // only stamps payable; referral pays from the friend's eligibility
        // stamp + Confirmed gate on the award/sweep path, not from this stamp.
        this.logger.warn(
          `Purchase payout repair is reporting only: ${stamped} purchase(s) ` +
            'would become payable, releasing their cashback (GGQ) points. ' +
            'Referral bonus follows User.referral_bonus_eligible on award/sweep. ' +
            'Set PURCHASE_PAYOUT_REPAIR=apply to write.',
        );
      }
    } catch (error) {
      // Loud, unlike the bonus hook below it. A repair that cannot run must not
      // look like a repair that found nothing.
      this.logger.error(
        'Purchase payout repair failed.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  // Also invoked manually via GET /point/save-points (superadmin) — keep the
  // CRON_ENABLED gate on the scheduled wrapper only.
  async handleCron() {
    // Conversion points are awarded from conversions already ingested into the
    // local store (the network pull lives in withdraw/cronjob/job.service.ts).
    const now = new Date();
    /*
     * Draw the programme's start line if it has never been drawn.
     *
     * Boot is the usual moment — changing the switch restarts the service —
     * and this covers the other case: a service that was already up when the
     * programme was turned on. Never throws, and never moves a line that
     * already exists.
     */
    await this.referralProgramme?.ensureStartLine(now);
    // #2586 — the same for the approved referral rules' start line.
    await this.referralProgramme?.ensureReferralV2StartLine(now);
    /*
     * Audited 2026-09-18: this scan had been finding nothing to pay, because
     * nothing scheduled ever stamps a conversion `ready` and the window looked
     * back from the SHOPPING date rather than the approval. Both are repaired
     * behind one switch, and `off` reproduces the old filter exactly so merging
     * the repair moves no money on its own.
     */
    const repairMode = purchasePayoutRepairMode({
      cronEnabled: isLegacyCronEnabled(),
      repair: process.env.PURCHASE_PAYOUT_REPAIR,
    });
    if (repairMode !== 'off') {
      await this.repairPurchasePayoutEligibility(now, repairMode);
    }

    const identity = [
      { user_id: { $exists: true, $ne: null } },
      { aff_sub1: { $regex: '^user_id:' } },
    ];
    /*
     * `off` reproduces the original filter OBJECT, not merely the original
     * results: a top-level $or for identity and a plain shopping-date window.
     * The repaired shape needs $and, because its window carries its own $or and
     * a second top-level one would silently replace the identity clause.
     */
    const scope =
      repairMode === 'off'
        ? {
            $or: identity,
            datetime_conversion: {
              $gte: new Date(new Date().setDate(new Date().getDate() - 10)),
              $lt: now,
            },
          }
        : {
            $and: [
              { $or: identity },
              purchaseAwardWindow({
                now,
                windowDays: PURCHASE_PAYOUT_REPAIR_WINDOW_DAYS,
              }),
            ],
          };

    const filterApproved = await this.conversionModel
      .find({
        // Every stored spelling — a legacy `paid` row is cashback the member
        // earned, and this scan is what grants their purchase points, referral
        // bonus and notification. Missing it here means they never receive them.
        conversion_status: approvedConversionStatusMongoMatch(),
        add_point: { $ne: true },
        payout: { $gt: 0 },
        ...legacyPurchaseReadyFilter,
        ...scope,
      })
      .lean();
    const rate = await rateCurrencyUSD();

    const referralRateSources = {
      feeRateModel: this.feeRateModel,
      rewardSettings: this.referralProgramme
        ? () => this.referralProgramme!.rewardSettings()
        : undefined,
    };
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
    const offerMaxCaps = await this.offerMaxCapsFor(filterApproved);

    /*
     * Points and referral are separate payouts (#3100 / #3101). Always wire
     * the referral hook: eligibility is the per-friend signup stamp, not the
     * live admin enable switch. Ineligible friends settle immediately;
     * emergency pause keeps already-owed rows pending without burning attempts.
     */
    const triedThisPass = new Set<string>();
    for (const conversion of filterApproved) {
      triedThisPass.add(String((conversion as { _id?: unknown })._id));
      await awardReconciledPurchaseConversion(conversion, {
        conversionModel: this.conversionModel as never,
        pointService: this.pointService,
        thbPerUsd: rate['THB'],
        referralBonus,
        referralBonusPercent: liveReferralBonusPercent(
          referralRateSources as never,
        ),
        offerMaxCaps,
        notify,
      });
    }

    await this.sweepUnsettledReferralBonuses(now, referralBonus, triedThisPass);
  }

  /**
   * #3100 — one-time catch-up for approved purchases that still owe GGQ points,
   * including approvals older than the nightly 90-day repair window.
   *
   * Dry-run by default. Apply stamps payable and credits points only — never
   * the referral bonus. Prefer the CLI with `--confirm-target` for apply;
   * the admin route exposes dry-run only.
   */
  async catchupPurchaseGgqPoints(options: {
    apply: boolean;
    limit?: number;
    now?: Date;
  }): Promise<PurchaseGgqCatchupReport> {
    const now = options.now ?? new Date();
    const limit = Math.min(Math.max(options.limit ?? 5000, 1), 20_000);
    const rate = await rateCurrencyUSD();
    const thbPerUsd = Number(rate['THB']);
    const fx = Number.isFinite(thbPerUsd) && thbPerUsd > 0 ? thbPerUsd : 35;

    const candidates = await this.conversionModel
      .find(purchaseGgqCatchupCandidateFilter())
      .sort({ lifecycle_occurred_at: 1, datetime_conversion: 1 })
      .limit(limit)
      .lean();

    return runPurchaseGgqCatchup(
      candidates as unknown as Record<string, unknown>[],
      { apply: options.apply },
      {
        now,
        thbPerUsd: fx,
        repairWindowDays: PURCHASE_PAYOUT_REPAIR_WINDOW_DAYS,
        stamp: async (conversionId, update) => {
          const result = await this.conversionModel.updateOne(
            {
              _id: conversionId,
              add_point: { $ne: true },
              legacy_point_reconciliation_status: { $ne: 'quarantined' },
            },
            { $set: update },
          );
          return (result.matchedCount ?? 0) > 0;
        },
        award: (conversion) =>
          awardPurchaseGgqCatchupConversion(conversion, {
            conversionModel: this.conversionModel as never,
            pointService: this.pointService,
            thbPerUsd: fx,
            now,
          }),
      },
    );
  }

  /**
   * Come back for the inviter bonuses that have not settled.
   *
   * The payout writer marks a purchase "owed" in the same write that completes
   * it, BEFORE the bonus is attempted, so a killed process leaves something to
   * find. This is the half that finds it.
   *
   * Runs inside the nightly pass on purpose: it is one more sequential step in
   * the job that already owns this work, rather than a second consumer that
   * could race it. Replaying cannot double-pay — every attempt rebuilds the
   * same deterministic receipt number from the same stored purchase.
   */
  private async sweepUnsettledReferralBonuses(
    now: Date,
    referralBonus: ReturnType<typeof buildReferralBonusHook>,
    triedThisPass: ReadonlySet<string>,
  ): Promise<void> {
    const owed = await this.conversionModel
      .find(unsettledBonusFilter(now, triedThisPass), null, {
        limit: REFERRAL_DISPATCH_SWEEP_LIMIT,
      })
      .lean();
    if (!owed?.length) return;
    const offerMaxCaps = await this.offerMaxCapsFor(owed);

    for (const row of owed) {
      /*
       * Never retry in the same pass something the loop above just tried. The
       * query excludes these too; this is the half of that guarantee which does
       * not depend on the query being right.
       */
      if (triedThisPass.has(String((row as { _id?: unknown })._id))) continue;
      const pinned = (row as { referral_bonus_dispatch_percent?: number })
        .referral_bonus_dispatch_percent;
      let plan;
      try {
        const outcome = await referralBonus({
          refereeUserId: String((row as { user_id?: unknown }).user_id ?? ''),
          sourceRawPayout: Number((row as { payout?: unknown }).payout ?? 0),
          // Lazy: a failed offers read must not fail a purchase while paused
          // or awaiting Confirmed — those answers spend no attempt.
          sourceMaxCap: () => conversionConfiguredMaxCap(row, offerMaxCaps),
          sourceDatetimeConversion: (
            row as { datetime_conversion?: Date | string | null }
          ).datetime_conversion,
          termsFeePercent:
            typeof (row as { terms_fee_percent?: unknown })
              .terms_fee_percent === 'number'
              ? (row as { terms_fee_percent: number }).terms_fee_percent
              : null,
          termsMaxCap:
            typeof (row as { terms_max_cap?: unknown }).terms_max_cap ===
            'number'
              ? (row as { terms_max_cap: number }).terms_max_cap
              : null,
          sourceCurrency: String(
            (row as { currency?: unknown }).currency ?? 'THB',
          ),
          sourceConversionId: Number(
            (row as { conversion_id?: unknown }).conversion_id ?? 0,
          ),
          sourcePayoutKey: String(
            (row as { legacy_point_payout_key?: unknown })
              .legacy_point_payout_key ?? '',
          ),
          sourceConversionStatus: (row as { conversion_status?: unknown })
            .conversion_status,
          sourceApprovedAt: conversionApprovedAt(
            row as unknown as Record<string, unknown>,
          ),
          // The rate this purchase was earned at, not tonight's.
          ...(Number.isFinite(pinned) ? { percentOverride: pinned } : {}),
        });
        plan = planReferralBonusSweep({
          outcome: String(
            (outcome as { status?: unknown } | undefined)?.status ?? 'unknown',
          ),
          attempts: Number(
            (row as { referral_bonus_dispatch_attempts?: unknown })
              .referral_bonus_dispatch_attempts ?? 0,
          ),
          now,
        });
      } catch (error) {
        plan = planReferralBonusSweep({
          failed: true,
          // The kind of failure, never its text: this is read by an operator.
          errorKind: referralDispatchErrorKind(error),
          attempts: Number(
            (row as { referral_bonus_dispatch_attempts?: unknown })
              .referral_bonus_dispatch_attempts ?? 0,
          ),
          now,
        });
      }
      try {
        await this.conversionModel.updateOne(
          { _id: (row as { _id?: unknown })._id },
          plan,
        );
      } catch (error) {
        // One row's bookkeeping must never abandon the rest of the sweep.
        this.logger.error(
          `referral bonus sweep could not record an outcome: ${
            error instanceof Error ? error.name : 'UnknownError'
          }`,
        );
      }
    }
  }
}
