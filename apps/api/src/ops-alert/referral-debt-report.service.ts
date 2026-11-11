import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model } from 'mongoose';

import {
  bonusDebtRowFrom,
  summariseBonusDebt,
  type BonusDebtSummary,
} from 'src/point/referral-bonus-watch';
import { resolveReferralBonusPercent } from 'src/point/referral-bonus-hook';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { PURCHASE_TERMS_NET_FIELDS } from 'src/withdraw/withdraw-conversion-cap';
import {
  CONVERSION_CAP_IDENTITY_FIELDS,
  loadOfferMaxCapIndex,
} from 'src/withdraw/conversion-offer-identity.util';

/** One night, for the "did anything run?" half of the answer. */
const MARKING_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Only the fields the report reads. A conversion row is wide and most of it is
 * none of this service's business.
 */
const PROJECTION = {
  referral_bonus_dispatch_status: 1,
  referral_bonus_dispatch_outcome: 1,
  referral_bonus_dispatch_next_attempt_at: 1,
  referral_bonus_dispatch_percent: 1,
  // A purchase reversed after its bonus was marked is no debt.
  conversion_status: 1,
  payout: 1,
  datetime_conversion: 1,
  // SEC-9: the cap formula judges an undated row by when it was stored.
  createdAt: 1,
  updatedAt: 1,
  // Which catalogue row owns the friend's Max cap (#2847).
  ...Object.fromEntries(
    CONVERSION_CAP_IDENTITY_FIELDS.map((field) => [field, 1 as const]),
  ),
  // #3106: the purchase's saved brand terms, which it is paid on when set.
  ...Object.fromEntries(
    PURCHASE_TERMS_NET_FIELDS.map((field) => [field, 1 as const]),
  ),
} as const;

@Injectable()
export class ReferralDebtReportService {
  private readonly logger = new Logger(ReferralDebtReportService.name);

  constructor(
    @Optional()
    @InjectModel(Conversion.name)
    private readonly conversionModel?: Model<Conversion>,
    @Optional()
    @InjectModel(FeeRate.name)
    private readonly feeRateModel?: Model<FeeRate>,
    /** The partner shops' live Max cap (#2847). Optional like the rest. */
    @Optional()
    @InjectModel(Offer.name)
    private readonly offerModel?: Model<Offer>,
  ) {}

  /**
   * One night's answer: how much inviter bonus is owed and unpaid.
   *
   * Returns null rather than throwing when it cannot answer. This runs inside
   * the daily "everything is fine" note, and that note's ABSENCE is how an
   * operator learns the scheduler died — so a report that threw would delete
   * the note and manufacture a false emergency.
   */
  async report(now: Date = new Date()): Promise<BonusDebtSummary | null> {
    if (!this.conversionModel || !this.feeRateModel || !this.offerModel) {
      return null;
    }
    try {
      const since = new Date(now.getTime() - MARKING_WINDOW_MS);
      const [fee, livePercent, docs, purchasesFinished] = await Promise.all([
        this.feeRateModel.findOne().lean(),
        resolveReferralBonusPercent(this.feeRateModel),
        /*
         * Only rows the payout writer has marked. That is a small and slowly
         * growing slice of the conversions collection rather than all of it,
         * and it is the only slice that can carry a referral debt at all.
         */
        this.conversionModel
          .find(
            {
              referral_bonus_dispatch_status: mongoose.trusted({
                $exists: true,
              }),
            },
            PROJECTION,
          )
          .lean(),
        this.conversionModel.countDocuments({
          legacy_point_reconciliation_status: 'completed',
          updatedAt: mongoose.trusted({ $gte: since }),
        }),
      ]);

      // One offers read for every marked row, never one per row.
      const offerMaxCaps = await loadOfferMaxCapIndex(
        this.offerModel as never,
        (docs ?? []) as never,
      );
      const rows = (docs ?? []).map((doc) =>
        bonusDebtRowFrom(fee as never, doc as never, offerMaxCaps),
      );

      return summariseBonusDebt({
        rows,
        livePercent,
        counts: {
          purchasesFinished: Number(purchasesFinished ?? 0),
          /*
           * Proof of life, counted from the same rows rather than a second
           * query: any mark written in the window means the machinery ran.
           */
          recordsWritten: (docs ?? []).filter((doc) => {
            const at = (doc as { updatedAt?: Date }).updatedAt;
            return at instanceof Date && at.getTime() >= since.getTime();
          }).length,
        },
        now,
      });
    } catch (error) {
      this.logger.warn(
        `Referral debt report failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }
}
