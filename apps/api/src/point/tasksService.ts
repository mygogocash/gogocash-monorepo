import { conversionApprovedAt } from './referral-bonus-launch';
import { Injectable, Logger, Optional } from '@nestjs/common';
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
  purchaseWindowOrHeld,
} from 'src/tasks/legacy-purchase-writer';
import {
  PURCHASE_PAYOUT_REPAIR_WINDOW_DAYS,
  planPurchasePayoutStamp,
  purchaseAwardWindow,
  purchasePayoutRepairMode,
  type PurchasePayoutRepairMode,
} from './purchase-payout-repair';
import { classifyOwedPurchase } from './purchase-points-owed';
import { Point } from './schemas/point.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import {
  conversionConfiguredMaxCap,
  tryLoadOfferMaxCapIndex,
  type ConversionCapIdentity,
} from 'src/withdraw/conversion-offer-identity.util';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { purchaseTermsFieldsOf } from 'src/withdraw/withdraw-conversion-cap';
import { referralFriendOf } from 'src/withdraw/conversion-user-id.util';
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
import {
  referralBonusSettleMode,
  settleReferralBonuses,
  type ReferralBonusSettleMode,
} from './referral-bonus-settle';
import {
  clawBackReferralBonuses,
  referralBonusClawbackMode,
} from './referral-bonus-clawback';
import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { LeasePort } from 'src/data-access/lease.port';
import { ReferralProgrammeService } from './referral-programme.service';
import { NotificationService } from 'src/notification/notification.service';
import { User } from 'src/user/schemas/user.schema';
import {
  buildReferralBonusClawbackNotifyHook,
  buildReferralBonusNotifyHook,
} from 'src/notification/reward-notify.hooks';
import {
  DAILY_POINTS_FENCE_TIMING,
  DailyPointsLeaseLostError,
  runDailyPointsFenced,
  type DailyPointsCaller,
  type DailyPointsRun,
} from './daily-points-run-fence';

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
    /*
     * 18B (#4812): where the clawback step writes the inviters' take-back and
     * give-back lines. @Optional() and LAST like the two above;
     * point.module.spec.ts pins the registration and the injection, because
     * without them the step only logs that it is not wired.
     */
    @Optional()
    @InjectModel(WalletAdjustment.name)
    private readonly walletAdjustmentModel?: Model<WalletAdjustment>,
    /*
     * #6403: the lease that lets one daily points run go at a time
     * (daily-points-run-fence.ts). @Optional() and LAST like the three above,
     * but never silent: with DAILY_POINTS_FENCE_ENABLED=1 and no lease store,
     * the run is refused with a logged error rather than run unfenced.
     * point.module.spec.ts pins the registration and the injection.
     */
    @Optional()
    private readonly leases?: LeasePort,
  ) {}

  /** The fence's lease life, renewal and the cron's wait; a spec shortens it. */
  private readonly dailyPointsFenceTiming = DAILY_POINTS_FENCE_TIMING;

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
    if (!isLegacyCronEnabled()) return;
    // Only the SCHEDULED entry point is recorded. `handleCron` is also invoked
    // by hand via GET /point/save-points, and a manual re-run must not be able
    // to paint the nightly flow green.
    // #6403: 'cron' waits for a run already in progress, where a manual call
    // answers 409 (daily-points-run-fence.ts).
    await (this.flowHealth
      ? this.flowHealth.record('daily_points', () => this.handleCron('cron'))
      : this.handleCron('cron'));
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
    run: DailyPointsRun,
  ): Promise<number> {
    const refused: Record<string, number> = {};
    let stamped = 0;
    // #3100 slice 3: what the stamped purchases would credit, for the founder's
    // check before apply. A USD purchase with no frozen amount is priced by the
    // writer with that night's rate, so it is counted, not summed.
    let stampedPoints = 0;
    let stampedUsdUnpriced = 0;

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
        // #6403: outside the row's catch, so a lost lease stops the run here.
        run.stopIfLeaseLost();
        const row = candidate as unknown as Record<string, unknown>;
        try {
          /*
           * The writer's own refusals first (no member, guest, unsupported
           * currency, GoGoCash payout rows, no provider id...), so the repair
           * never stamps a row the writer would refuse, and one unreadable row
           * no longer stops the pass.
           */
          // `=== false`, not `!`: strictNullChecks is off, so `!` does not narrow.
          const verdict = classifyOwedPurchase(row);
          if (verdict.payable === false) {
            refused[verdict.reason] = (refused[verdict.reason] ?? 0) + 1;
            continue;
          }
          const plan = planPurchasePayoutStamp(row, now);
          if (plan.ok === false) {
            refused[plan.reason] = (refused[plan.reason] ?? 0) + 1;
            continue;
          }
          if (
            await this.pointService.hasOtherPurchaseCredit(
              verdict.memberUserId,
              row.conversion_id,
              plan.payoutKey,
            )
          ) {
            refused.legacy_point_exists =
              (refused.legacy_point_exists ?? 0) + 1;
            continue;
          }
          stamped += 1;
          if (verdict.pointsDue === null) stampedUsdUnpriced += 1;
          else stampedPoints += verdict.pointsDue;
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
        } catch (error) {
          refused.error = (refused.error ?? 0) + 1;
          this.logger.error(
            `Purchase payout repair could not plan conversion ${String((candidate as { _id?: unknown })._id)}.`,
            error instanceof Error ? error.stack : String(error),
          );
        }
      }

      const detail = Object.entries(refused)
        .map(([reason, count]) => `${reason}=${count}`)
        .join(' ');
      this.logger.log(
        `Purchase payout repair (${mode}): made payable=${stamped} ` +
          `skipped=${detail || 'none'}`,
      );
      this.logger.log(
        `Purchase payout repair (${mode}): payable points=${stampedPoints} ` +
          `usd_unpriced=${stampedUsdUnpriced} (balance only)`,
      );
      if (mode !== 'apply' && stamped > 0) {
        this.logger.warn(
          `Purchase payout repair is reporting only: ${stamped} purchase(s) ` +
            'would become payable, releasing their cashback points and any ' +
            'referral bonus. Set PURCHASE_PAYOUT_REPAIR=apply to write.',
        );
      }
    } catch (error) {
      // #6403: a lost lease stops the whole run, not just the repair.
      if (error instanceof DailyPointsLeaseLostError) throw error;
      // Loud, unlike the bonus hook below it. A repair that cannot run must not
      // look like a repair that found nothing.
      this.logger.error(
        'Purchase payout repair failed.',
        error instanceof Error ? error.stack : String(error),
      );
      // A repair that failed as a whole fails the run, like a row that threw.
      refused.error = (refused.error ?? 0) + 1;
    }
    // The count the run fails on: candidates whose own planning threw, plus one
    // if the pass itself failed.
    return refused.error ?? 0;
  }

  // Also invoked manually via GET /point/save-points (superadmin) — keep the
  // CRON_ENABLED gate on the scheduled wrapper only.
  //
  // #6403: one daily points run at a time (daily-points-run-fence.ts). With
  // DAILY_POINTS_FENCE_ENABLED=1 the run holds the lease point:daily-points:v1:
  // a manual call that meets another run answers 409, and the scheduled call
  // ('cron') waits for it. With the switch off the run is exactly as before.
  async handleCron(caller: DailyPointsCaller = 'manual') {
    return runDailyPointsFenced(
      {
        leases: this.leases,
        logger: this.logger,
        timing: this.dailyPointsFenceTiming,
      },
      caller,
      (run) => this.runDailyPoints(run),
    );
  }

  private async runDailyPoints(run: DailyPointsRun) {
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
    let repairErrors = 0;
    if (repairMode !== 'off') {
      repairErrors = await this.repairPurchasePayoutEligibility(
        now,
        repairMode,
        run,
      );
    }

    const identity = [
      { user_id: { $exists: true, $ne: null } },
      { aff_sub1: { $regex: '^user_id:' } },
    ];
    /*
     * `off` reproduces the original filter: a top-level $or for identity and a
     * plain shopping-date window. The repaired shape needs $and, because its
     * window carries its own $or and a second top-level one would silently
     * replace the identity clause.
     *
     * #5602: in both, the window is OR-ed with the hold stamp, so a purchase
     * the writer held for its member is still found after its window and paid
     * once the member is open again. Only the hold sets that stamp, so every
     * other purchase is scanned exactly as before.
     */
    const scope =
      repairMode === 'off'
        ? {
            $or: identity,
            $and: [
              purchaseWindowOrHeld({
                datetime_conversion: {
                  $gte: new Date(new Date().setDate(new Date().getDate() - 10)),
                  $lt: now,
                },
              }),
            ],
          }
        : {
            $and: [
              { $or: identity },
              purchaseWindowOrHeld(
                purchaseAwardWindow({
                  now,
                  windowDays: PURCHASE_PAYOUT_REPAIR_WINDOW_DAYS,
                }),
              ),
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
    const offerMaxCaps = await this.offerMaxCapsFor(filterApproved);

    /*
     * No cashback.confirmed notice (#3100 review round 1). The notice calls the
     * amount withdrawable cashback, but this award pays GGQ points, and a
     * catch-up would send it months late, many to each member. A correct
     * purchase notice is a follow-up.
     */
    const triedThisPass = new Set<string>();
    const tally = {
      paid: 0,
      points: 0,
      failed: 0,
      skipped: {} as Record<string, number>,
    };
    for (const conversion of filterApproved) {
      // #6403: outside the row's catch, so a lost lease stops the run here.
      run.stopIfLeaseLost();
      triedThisPass.add(String((conversion as { _id?: unknown })._id));
      try {
        const result = await awardReconciledPurchaseConversion(conversion, {
          conversionModel: this.conversionModel as never,
          pointService: this.pointService,
          userModel: this.userModel as never,
          thbPerUsd: rate['THB'],
          referralBonus,
          // Pins the rate this purchase was earned at, so a later edit on the
          // admin screen never changes a bonus somebody already earned.
          referralBonusPercent: liveReferralBonusPercent(
            referralRateSources as never,
          ),
          offerMaxCaps,
        });
        if ('skipped' in result) {
          tally.skipped[result.skipped] =
            (tally.skipped[result.skipped] ?? 0) + 1;
          if (result.skipped === 'member_on_hold') {
            // #5602: one line when a purchase's hold starts or changes, ids
            // and the reason only. The summary line counts every held row.
            // #5862 P-L3: the member by `userRef`, the last 6 characters of
            // the id, never the full id (the log export forwards it).
            if (result.hold_recorded) {
              this.logger.warn({
                event: 'purchase_points_held',
                conversion: String((conversion as { _id?: unknown })._id),
                userRef: String(result.member_id).slice(-6),
                reason: result.hold_reason,
              });
            }
          } else {
            this.logger.warn(
              `Purchase payout skipped conversion ${String((conversion as { _id?: unknown })._id)}: ${result.skipped}`,
            );
          }
        } else {
          tally.paid += 1;
          tally.points += result.amount;
        }
      } catch (error) {
        // #3100: one purchase that cannot be paid must not stop the others.
        tally.failed += 1;
        this.logger.error(
          `Purchase payout failed for conversion ${String((conversion as { _id?: unknown })._id)}.`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }
    const skippedDetail = Object.entries(tally.skipped)
      .map(([reason, count]) => `${reason}=${count}`)
      .join(' ');
    this.logger.log(
      `Purchase payout award: paid=${tally.paid} points=${tally.points} skipped=${skippedDetail || 'none'} failed=${tally.failed}`,
    );

    await this.sweepUnsettledReferralBonuses(
      now,
      referralBonus,
      triedThisPass,
      run,
    );
    // #6403: no settle step after a lost lease.
    run.stopIfLeaseLost();
    /*
     * #3484 S2a: the settle step, right after the sweep. It is off unless the
     * stack owns the crons and REFERRAL_BONUS_SETTLE_ENABLED is set (see
     * referral-bonus-settle.ts). A failed bonus is loud, like a failed purchase,
     * and only after every other bonus has been settled.
     *
     * #3484: the admin Payouts hold (`referral_bonus_paused`) holds this step
     * too, because a promotion is the moment a bonus is paid. While the hold is
     * on, or when it cannot be read, the step runs as off: it reads and writes
     * nothing, and every pending bonus waits for the first run after the hold
     * is released. The hold is read only when the step would run.
     */
    const configuredSettleMode = referralBonusSettleMode({
      cronEnabled: isLegacyCronEnabled(),
      setting: process.env.REFERRAL_BONUS_SETTLE_ENABLED,
    });
    const settleHold =
      configuredSettleMode === 'off'
        ? 'clear'
        : await this.referralBonusSettleHold(configuredSettleMode);
    const settleMode = settleHold === 'clear' ? configuredSettleMode : 'off';
    const settle = await settleReferralBonuses(
      {
        conversionModel: this.conversionModel,
        referralPayoutModel: this.referralPayoutModel,
        notify: buildReferralBonusNotifyHook(this.notifications),
        analytics: buildReferralSignupAttributedHook(this.analytics),
        logger: this.logger,
      },
      { mode: settleMode, now },
    );
    if (settleMode !== 'off') {
      this.logger.log(
        `Referral bonus settle (${settleMode}): scanned=${settle.scanned} promoted=${settle.promoted} voided=${settle.voided} waiting=${settle.waiting} unmatched=${settle.unmatched} lost=${settle.lost} repaired=${settle.repaired} failed=${settle.failed} capped=${settle.capped} would_promote=${settle.wouldPromote} would_void=${settle.wouldVoid}`,
      );
    }
    // #6403: no clawback step after a lost lease.
    run.stopIfLeaseLost();
    /*
     * 18B (#4812): the referral bonus clawback, right after the settle step
     * (referral-bonus-clawback.ts). Only REFERRAL_BONUS_CLAWBACK_ENABLED=1
     * takes a bonus back; any other value still gives back an open take-back,
     * so a debit is never stranded. Like the settle step it needs the stack to
     * own the crons and obeys the payouts hold: on hold, or a hold that cannot
     * be read, it does nothing, and an unreadable hold fails the run last.
     */
    const clawbackMode = referralBonusClawbackMode({
      cronEnabled: isLegacyCronEnabled(),
      setting: process.env.REFERRAL_BONUS_CLAWBACK_ENABLED,
    });
    if (clawbackMode !== 'off' && !this.walletAdjustmentModel) {
      this.logger.warn(
        `Referral bonus clawback (${clawbackMode}) skipped: the wallet adjustment store is not wired.`,
      );
    }
    const clawbackRuns =
      clawbackMode !== 'off' && Boolean(this.walletAdjustmentModel);
    const clawbackHold = clawbackRuns
      ? await this.payoutsHoldFor(`Referral bonus clawback (${clawbackMode})`)
      : 'clear';
    let clawbackFailed = 0;
    if (clawbackRuns && clawbackHold === 'clear') {
      const clawback = await clawBackReferralBonuses(
        {
          conversionModel: this.conversionModel,
          referralPayoutModel: this.referralPayoutModel,
          walletAdjustmentModel: this.walletAdjustmentModel as never,
          logger: this.logger,
          notify: buildReferralBonusClawbackNotifyHook(this.notifications),
        },
        { mode: clawbackMode, now },
      );
      clawbackFailed = clawback.failed;
      this.logger.log(
        `Referral bonus clawback (${clawbackMode}): scanned=${clawback.scanned} took_back=${clawback.tookBack} restored=${clawback.restored} slots_freed=${clawback.slotsFreed} waiting=${clawback.waiting} unmatched=${clawback.unmatched} skipped=${clawback.skipped} lost=${clawback.lost} failed=${clawback.failed} capped=${clawback.capped} would_take_back=${clawback.wouldTakeBack} would_restore=${clawback.wouldRestore} notify_failed=${clawback.notifyFailed}`,
      );
    }
    if (tally.failed > 0 || repairErrors > 0) {
      // Still loud: the flow health record and GET /point/save-points see a
      // failure, but only after every other purchase that night was paid.
      throw new Error(
        `Purchase payout: ${tally.failed} purchase(s) failed and ${repairErrors} could not be planned; see the log lines above.`,
      );
    }
    if (settleHold === 'unreadable') {
      // Fail closed and loud: nothing was settled tonight, and the run says so.
      throw new Error(
        'Referral bonus settle: the payouts hold could not be read, so nothing was settled; see the log line above.',
      );
    }
    if (settle.failed > 0) {
      throw new Error(
        `Referral bonus settle: ${settle.failed} bonus(es) could not be settled; see the log lines above.`,
      );
    }
    if (clawbackHold === 'unreadable') {
      // Fail closed and loud, as the settle step does.
      throw new Error(
        'Referral bonus clawback: the payouts hold could not be read, so nothing was taken back or given back; see the log line above.',
      );
    }
    if (clawbackFailed > 0) {
      throw new Error(
        `Referral bonus clawback: ${clawbackFailed} bonus(es) or page(s) could not be handled; see the log lines above.`,
      );
    }
  }

  /**
   * #3484: whether the admin Payouts hold (`referral_bonus_paused`) lets the
   * referral bonus settle step run tonight. Read exactly as the mint reads it
   * in `buildReferralBonusHook`: only a stored `true` holds, and a composition
   * without the programme service reads as running.
   *
   * A hold that cannot be read fails closed: the step is skipped, only the
   * error's kind is logged (its text can carry member data), and `handleCron`
   * fails the run after everything else in it has run.
   */
  private async referralBonusSettleHold(
    mode: Exclude<ReferralBonusSettleMode, 'off'>,
  ): Promise<'clear' | 'held' | 'unreadable'> {
    return this.payoutsHoldFor(`Referral bonus settle (${mode})`);
  }

  /**
   * 18B (#4812): the payouts hold for one nightly referral step, logged under
   * that step's name, and read exactly as `referralBonusSettleHold` read it.
   */
  private async payoutsHoldFor(
    step: string,
  ): Promise<'clear' | 'held' | 'unreadable'> {
    const programme = this.referralProgramme;
    let settings: { referral_bonus_paused?: unknown } | undefined;
    try {
      settings = await programme?.rewardSettings();
    } catch (error) {
      this.logger.error(
        `${step} skipped: the payouts hold could not be read (${referralDispatchErrorKind(error)}).`,
      );
      return 'unreadable';
    }
    if (settings?.referral_bonus_paused !== true) return 'clear';
    this.logger.warn(`${step} skipped: payouts are on hold.`);
    return 'held';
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
    run: DailyPointsRun,
  ): Promise<void> {
    const owed = await this.conversionModel
      .find(unsettledBonusFilter(now, triedThisPass), null, {
        limit: REFERRAL_DISPATCH_SWEEP_LIMIT,
      })
      .lean();
    if (!owed?.length) return;
    const offerMaxCaps = await this.offerMaxCapsFor(owed);

    for (const row of owed) {
      // #6403: outside the row's catches, so a lost lease stops the run here.
      run.stopIfLeaseLost();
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
        const owner = String((row as { user_id?: unknown }).user_id ?? '');
        const outcome = await referralBonus({
          // #4336 review round 1 money M3: the account whose tag or click
          // made the order, never the account a merge moved it to.
          refereeUserId: referralFriendOf(
            row as { merged_from_user_id?: unknown },
            owner,
          ),
          refereeSameAs: [owner],
          sourceRawPayout: Number((row as { payout?: unknown }).payout ?? 0),
          // Lazy: a failed offers read must not fail a purchase while payouts
          // are off or paused — that answers 'disabled' and spends no attempt.
          sourceMaxCap: () => conversionConfiguredMaxCap(row, offerMaxCaps),
          sourceDatetimeConversion: (
            row as { datetime_conversion?: Date | string | null }
          ).datetime_conversion,
          sourceFirstStoredAt: (row as { createdAt?: Date | string | null })
            .createdAt,
          sourcePurchaseTerms: purchaseTermsFieldsOf(row),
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
