import { Injectable, type FactoryProvider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Pool } from 'pg';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { Offer } from 'src/offer/schemas/offer.schema';
import { resolveReferralBonusPercent } from 'src/point/referral-bonus-hook';
import { readFriendOrders } from 'src/point/referral-bonus-settle';
import {
  CONVERSION_CAP_IDENTITY_FIELDS,
  loadOfferMaxCapIndex,
  type OfferMaxCapIndex,
} from 'src/withdraw/conversion-offer-identity.util';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { REFERRAL_BONUS_OFFER_NAME } from 'src/withdraw/synthetic-payout-conversion';
import { PURCHASE_TERMS_NET_FIELDS } from 'src/withdraw/withdraw-conversion-cap';

import {
  ReferralDigestsPort,
  type FeeSettings,
  type FriendOrder,
  type FriendOrders,
  type MarkedPurchase,
  type WaitingReferralBonus,
} from './referral-digests.port';
import { PostgresReferralDigestsAdapter } from './referral-digests.postgres.adapter';

type StoredRow = Record<string, unknown>;

/** The listed fields a row has. A field it lacks stays absent, and one stored as null stays null. */
function present<K extends string>(
  row: StoredRow,
  fields: readonly K[],
): Partial<Record<K, unknown>> {
  const copy: Partial<Record<K, unknown>> = {};
  for (const field of fields) {
    if (field in row) copy[field] = row[field];
  }
  return copy;
}

/** The two fields of a waiting bonus the digest reads. */
const WAITING_BONUS_FIELDS = [
  'referral_bonus_payout_key',
  'referral_bonus_source_conversion_id',
] as const;

/** The one field of a friend order the digest reads. */
const FRIEND_ORDER_FIELDS = ['source'] as const;

/** The two fields of the fee singleton the valuation reads. */
const FEE_SETTINGS_FIELDS = ['system', 'max_cap'] as const;

/**
 * Only the fields the debt report reads. A conversion row is wide and most of
 * it is none of the report's business.
 */
const MARKED_PURCHASE_PROJECTION = {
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

const MARKED_PURCHASE_FIELDS = Object.keys(MARKED_PURCHASE_PROJECTION);

/**
 * `ReferralDigestsPort` on MongoDB (#6401 Part 11). The commands are the ones
 * the referral bonus pending digest and the referral debt report sent before
 * the move, call for call: the same filters, selections and sort, lean reads,
 * no limit, no `maxTimeMS` and no `hint`. The friend orders, the inviter's
 * share and the offers' caps are read by the helpers the services always
 * called (`readFriendOrders`, `resolveReferralBonusPercent`,
 * `loadOfferMaxCapIndex`), which this adapter hands its own models. The
 * conversions, the fee singleton and the offers are other modules' records,
 * read here under #6402 question 2, option A. Each row keeps only the fields
 * its caller reads, and a store error reaches the caller as it came.
 */
@Injectable()
export class MongoReferralDigestsAdapter extends ReferralDigestsPort {
  constructor(
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(FeeRate.name)
    private readonly feeRateModel: Model<FeeRate>,
    /** The partner shops' live Max cap (#2847). */
    @InjectModel(Offer.name)
    private readonly offerModel: Model<Offer>,
  ) {
    super();
  }

  async waitingBonuses(cutoff: Date): Promise<WaitingReferralBonus[]> {
    const rows = (await this.conversionModel
      .find(
        {
          offer_name: REFERRAL_BONUS_OFFER_NAME,
          conversion_status: 'pending',
          referral_bonus_payout_key: { $type: 'string' },
          datetime_conversion: { $lt: cutoff },
        },
        {
          referral_bonus_payout_key: 1,
          referral_bonus_source_conversion_id: 1,
        },
      )
      .sort({ datetime_conversion: 1, _id: 1 })
      .lean()) as unknown as StoredRow[];
    return rows.map(
      (row) => present(row, WAITING_BONUS_FIELDS) as WaitingReferralBonus,
    );
  }

  async friendOrders(
    bonuses: readonly WaitingReferralBonus[],
  ): Promise<FriendOrders> {
    const orders = await readFriendOrders(this.conversionModel, [...bonuses]);
    return new Map(
      [...orders].map(([pair, rows]) => [
        pair,
        rows.map((row) => present(row, FRIEND_ORDER_FIELDS) as FriendOrder),
      ]),
    );
  }

  async feeSettings(): Promise<FeeSettings | null> {
    const fee = (await this.feeRateModel
      .findOne()
      .lean()) as unknown as StoredRow | null;
    return fee === null ? null : present(fee, FEE_SETTINGS_FIELDS);
  }

  async referralBonusPercent(): Promise<number> {
    return await resolveReferralBonusPercent(this.feeRateModel);
  }

  async markedPurchases(): Promise<MarkedPurchase[]> {
    /*
     * Only rows the payout writer has marked. That is a small and slowly
     * growing slice of the conversions collection rather than all of it,
     * and it is the only slice that can carry a referral debt at all.
     */
    const rows = (await this.conversionModel
      .find(
        { referral_bonus_dispatch_status: { $exists: true } },
        MARKED_PURCHASE_PROJECTION,
      )
      .lean()) as unknown as StoredRow[];
    return rows.map(
      (row) => present(row, MARKED_PURCHASE_FIELDS) as MarkedPurchase,
    );
  }

  async countFinishedPurchases(since: Date): Promise<number> {
    return await this.conversionModel.countDocuments({
      legacy_point_reconciliation_status: 'completed',
      updatedAt: { $gte: since },
    });
  }

  async offerMaxCaps(
    purchases: readonly MarkedPurchase[],
  ): Promise<OfferMaxCapIndex> {
    // One offers read for every purchase, never one per purchase.
    return await loadOfferMaxCapIndex(this.offerModel as never, purchases);
  }
}

/** The referral digests port, store-switched between MongoDB and Postgres, for the ops-alert module. */
export const REFERRAL_DIGESTS_PORT_PROVIDER: FactoryProvider = {
  provide: ReferralDigestsPort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(FeeRate.name), optional: true },
    { token: getModelToken(Offer.name), optional: true },
  ],
  useFactory: (
    pool?: Pool,
    conversionModel?: Model<Conversion>,
    feeRateModel?: Model<FeeRate>,
    offerModel?: Model<Offer>,
  ): ReferralDigestsPort => {
    if (resolveDataStoreConfig().store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresReferralDigestsAdapter(pool);
    }
    if (!conversionModel || !feeRateModel || !offerModel) {
      throw new Error(
        'Conversion, FeeRate, and Offer Mongoose models are required when DATA_STORE=mongo',
      );
    }
    return new MongoReferralDigestsAdapter(
      conversionModel,
      feeRateModel,
      offerModel,
    );
  },
};
