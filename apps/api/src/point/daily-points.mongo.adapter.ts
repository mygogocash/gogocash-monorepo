import { Injectable, Optional, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { approvedConversionStatusMongoMatch } from 'src/common/conversion-status';
import { Offer } from 'src/offer/schemas/offer.schema';
import {
  awardReconciledPurchaseConversion,
  legacyPurchaseReadyFilter,
  purchaseWindowOrHeld,
} from 'src/tasks/legacy-purchase-writer';
import type {
  PurchasePointsCollaborators,
  PurchasePointsOutcome,
  ReferralBonusCallbacks,
  ReferralBonusHook,
  ReferralRewardSettingsReader,
  StoredConversion,
} from 'src/tasks/tasks.port';
import { User } from 'src/user/schemas/user.schema';
import {
  type ConversionCapIdentity,
  type OfferMaxCapIndex,
  tryLoadOfferMaxCapIndex,
} from 'src/withdraw/conversion-offer-identity.util';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  DailyPointsPort,
  type PurchaseAwardWindow,
  type PurchasePayableStamp,
  type PurchasePointsScan,
} from './daily-points.port';
import { purchaseAwardWindow } from './purchase-payout-repair';
import {
  buildReferralBonusHook,
  liveReferralBonusPercent,
} from './referral-bonus-hook';
import { ReferralPayout } from './schemas/referral-payout.schema';

/**
 * `DailyPointsPort` on MongoDB (#6403 Part 2b-1). The commands are the ones
 * `TasksService` sent before the move, call for call: the same filters, in
 * the same key order, the same update and no options, lean reads, no sort,
 * no limit, no `maxTimeMS` and no `.exec()`. A conversion comes back as the
 * lean row, so the purchase the repair stamps and the writer pays is the
 * stored row it was before, ObjectIds and all, and an id goes back into a
 * filter as it came. The stamp is written through the model, so the schema's
 * timestamps still stamp `updatedAt`. The purchase writer, the referral bonus
 * hook and the offer cap index get this adapter's own models, in the slots
 * the service filled before: never a wrapper, because the hook's payout record
 * reads the conversions model's native database (`model.db.db`) and stops in
 * silence without it. A store error reaches the caller as it came, except
 * where the offer cap index catches it, as it always did.
 */
@Injectable()
export class MongoDailyPointsAdapter extends DailyPointsPort {
  constructor(
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @InjectModel(FeeRate.name)
    private readonly feeRateModel: Model<FeeRate>,
    @InjectModel(ReferralPayout.name)
    private readonly referralPayoutModel: Model<ReferralPayout>,
    /*
     * The partner shops' live Max cap, so an inviter's share is taken from
     * what the wallet pays the friend (#2847). @Optional(), as it was on the
     * service: without it partner bonuses fail closed and wait for the sweep
     * rather than paying on the global safety limit.
     */
    @Optional()
    @InjectModel(Offer.name)
    private readonly offerModel?: Model<Offer>,
  ) {
    super();
  }

  async purchasesToMakePayable(
    window: PurchaseAwardWindow,
  ): Promise<StoredConversion[]> {
    return (await this.conversionModel
      .find({
        conversion_status: approvedConversionStatusMongoMatch(),
        add_point: { $ne: true },
        payout: { $gt: 0 },
        legacy_point_reconciliation_status: { $ne: 'ready' },
        ...purchaseAwardWindow({
          now: window.now,
          windowDays: window.windowDays,
        }),
      })
      .lean()) as unknown as StoredConversion[];
  }

  async makePurchasePayable(
    id: unknown,
    stamp: PurchasePayableStamp,
  ): Promise<void> {
    /*
     * The refusals ride in the filter rather than only in the read before it,
     * so a row paid or quarantined between the two is not stamped anyway.
     */
    await this.conversionModel.updateOne(
      {
        _id: id,
        add_point: { $ne: true },
        legacy_point_reconciliation_status: { $ne: 'quarantined' },
      } as never,
      { $set: stamp },
    );
  }

  async purchasesDueForPoints(
    scan: PurchasePointsScan,
  ): Promise<StoredConversion[]> {
    const identity = [
      { user_id: { $exists: true, $ne: null } },
      { aff_sub1: { $regex: '^user_id:' } },
    ];
    /*
     * The `purchase_date` window is the original filter: a top-level $or for
     * identity and a plain shopping-date window. The `approval` shape needs
     * $and, because its window carries its own $or and a second top-level one
     * would silently replace the identity clause.
     *
     * #5602: in both, the window is OR-ed with the hold stamp, so a purchase
     * the writer held for its member is still found after its window and paid
     * once the member is open again. Only the hold sets that stamp, so every
     * other purchase is scanned exactly as before.
     */
    const scope =
      scan.window === 'purchase_date'
        ? {
            $or: identity,
            $and: [
              purchaseWindowOrHeld({
                datetime_conversion: {
                  $gte: scan.from,
                  $lt: scan.until,
                },
              }),
            ],
          }
        : {
            $and: [
              { $or: identity },
              purchaseWindowOrHeld(
                purchaseAwardWindow({
                  now: scan.now,
                  windowDays: scan.windowDays,
                }),
              ),
            ],
          };
    return (await this.conversionModel
      .find({
        // Every stored spelling: a legacy `paid` row is cashback the member
        // earned, and this scan is what grants their purchase points, referral
        // bonus and notification. Missing it here means they never receive them.
        conversion_status: approvedConversionStatusMongoMatch(),
        add_point: { $ne: true },
        payout: { $gt: 0 },
        ...legacyPurchaseReadyFilter,
        ...scope,
      })
      .lean()) as unknown as StoredConversion[];
  }

  async offerMaxCaps(
    conversions: readonly Record<string, unknown>[],
    warn: (message: string) => void,
  ): Promise<OfferMaxCapIndex | undefined> {
    return await tryLoadOfferMaxCapIndex(
      this.offerModel as never,
      conversions as readonly ConversionCapIdentity[],
      warn,
    );
  }

  referralBonusHook(callbacks: ReferralBonusCallbacks): ReferralBonusHook {
    return buildReferralBonusHook({
      userModel: this.userModel,
      feeRateModel: this.feeRateModel,
      referralPayoutModel: this.referralPayoutModel,
      conversionModel: this.conversionModel,
      rewardSettings: callbacks.rewardSettings,
      notify: callbacks.notify,
      onAttributed: callbacks.onAttributed,
    });
  }

  referralBonusPercent(
    rewardSettings: ReferralRewardSettingsReader,
  ): () => Promise<number> {
    return liveReferralBonusPercent({
      feeRateModel: this.feeRateModel as never,
      rewardSettings,
    } as never);
  }

  async awardPurchasePoints(
    conversion: StoredConversion,
    collaborators: PurchasePointsCollaborators,
  ): Promise<PurchasePointsOutcome> {
    return await awardReconciledPurchaseConversion(conversion as never, {
      conversionModel: this.conversionModel as never,
      pointService: collaborators.pointService,
      userModel: this.userModel as never,
      thbPerUsd: collaborators.thbPerUsd,
      referralBonus: collaborators.referralBonus,
      referralBonusPercent: collaborators.referralBonusPercent,
      offerMaxCaps: collaborators.offerMaxCaps,
    });
  }
}

/** The daily points port, on MongoDB, for the point module. */
export const DAILY_POINTS_PORT_PROVIDER: Provider = {
  provide: DailyPointsPort,
  useClass: MongoDailyPointsAdapter,
};
