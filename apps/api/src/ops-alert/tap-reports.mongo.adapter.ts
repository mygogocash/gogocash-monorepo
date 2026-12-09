import { Injectable, type FactoryProvider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Offer, type OfferDocument } from 'src/offer/schemas/offer.schema';
import {
  TRACKING_TAP_COLLECTION,
  TRACKING_TAP_RESULT_TIME_INDEX,
} from 'src/tracking-tap/schemas/tracking-tap.schema';
import {
  TRACKING_TAP_DROP_COUNTS_COLLECTION,
  type TrackingTapDropCountDocument,
} from 'src/tracking-tap/tracking-tap-drop-count';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { notASyntheticPayoutFilter } from 'src/withdraw/synthetic-payout-conversion';

import {
  TapReportsPort,
  type ConversionCountBucket,
  type ConversionWindowBucket,
  type FailedTapBucket,
  type TapCountBucket,
  type TapReportOfferName,
  type TapReportWindows,
  type TapWindowBucket,
} from './tap-reports.port';
import { PostgresTapReportsAdapter } from './tap-reports.postgres.adapter';

/** Bounds each of the watch's reads, so a slow one fails the run instead of holding it. */
const TAP_READ_MAX_MS = 60_000;

/** The fields the shop-name reads select. The selection also returns `_id`, which the port drops. */
const OFFER_NAME_FIELDS = [
  'offer_id',
  'source',
  'offer_name',
  'offer_name_display',
] as const;
const OFFER_NAME_SELECT = OFFER_NAME_FIELDS.join(' ');

/** One offer's name fields, without its store id. A field the offer lacks stays absent. */
function offerNameRow(row: Record<string, unknown>): TapReportOfferName {
  const named: Record<string, unknown> = {};
  for (const field of OFFER_NAME_FIELDS) {
    if (field in row) named[field] = row[field];
  }
  return named as TapReportOfferName;
}

/**
 * `TapReportsPort` on MongoDB (#6401 Part 6). The commands are the ones the
 * daily report's reader, the weekly report and the shop-orders watch sent
 * before the move, call for call. The tap record and the drop counts are read
 * by collection name through the Offer model's connection, so no
 * tracking-tap model is registered here. The watch's reads carry a 60-second
 * `maxTimeMS` and its two tap reads carry the result-time `hint`; no other
 * read has either. A store error is rethrown as it came, because the watch
 * logs its code and name.
 */
@Injectable()
export class MongoTapReportsAdapter extends TapReportsPort {
  constructor(
    @InjectModel(Offer.name)
    private readonly offerModel: Model<OfferDocument>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
  ) {
    super();
  }

  /** The tap record, by name, through the Offer model's connection. */
  private taps() {
    return this.offerModel.db.collection(TRACKING_TAP_COLLECTION);
  }

  async hasTapBefore(before: Date): Promise<boolean> {
    const found = await this.taps().findOne(
      { occurred_at: { $lt: before } },
      { projection: { _id: 1 } },
    );
    return Boolean(found);
  }

  async failedTapBuckets(from: Date, to: Date): Promise<FailedTapBucket[]> {
    return (await this.taps()
      .aggregate([
        {
          $match: {
            result: 'failure',
            occurred_at: { $gte: from, $lt: to },
          },
        },
        {
          $group: {
            _id: {
              offer_id: '$offer_id',
              partner: '$partner',
              shop_id: '$shop_id',
              countries: '$countries',
              code: '$failure_code',
            },
            n: { $sum: 1 },
          },
        },
        {
          $group: {
            _id: {
              offer_id: '$_id.offer_id',
              partner: '$_id.partner',
              shop_id: '$_id.shop_id',
              countries: '$_id.countries',
            },
            failed: { $sum: '$n' },
            codes: { $push: { code: '$_id.code', n: '$n' } },
          },
        },
        { $sort: { failed: -1 } },
      ])
      .toArray()) as unknown as FailedTapBucket[];
  }

  async droppedTapCount(dayKey: string): Promise<number | null> {
    const row = await this.offerModel.db
      .collection<TrackingTapDropCountDocument>(
        TRACKING_TAP_DROP_COUNTS_COLLECTION,
      )
      .findOne({ _id: dayKey });
    return row?.count ?? null;
  }

  async offerNames(offerIds: readonly number[]): Promise<TapReportOfferName[]> {
    const offers = (await this.offerModel
      .find({ offer_id: { $in: offerIds } })
      .select(OFFER_NAME_SELECT)
      .lean()
      .exec()) as unknown as Array<Record<string, unknown>>;
    return offers.map(offerNameRow);
  }

  async successTapCounts(from: Date, to: Date): Promise<TapCountBucket[]> {
    return (await this.taps()
      .aggregate([
        {
          $match: {
            result: 'success',
            occurred_at: { $gte: from, $lt: to },
            offer_id: { $type: 'number' },
          },
        },
        {
          $group: {
            _id: { source: '$partner', offer_id: '$offer_id' },
            count: { $sum: 1 },
          },
        },
      ])
      .toArray()) as unknown as TapCountBucket[];
  }

  async conversionCounts(
    from: Date,
    to: Date,
  ): Promise<ConversionCountBucket[]> {
    // Partner orders only: quest rewards and referral bonuses are payouts
    // GoGoCash minted, not purchases.
    const match: Record<string, unknown> = {
      ...notASyntheticPayoutFilter,
      datetime_conversion: { $gte: from, $lt: to },
      offer_id: { $type: 'number' },
    };
    return (await this.conversionModel
      .aggregate([
        { $match: match },
        {
          $group: {
            _id: {
              source: '$source',
              offer_id: '$offer_id',
              catalog_offer_source: '$catalog_offer_source',
              catalog_offer_id: '$catalog_offer_id',
            },
            count: { $sum: 1 },
            offer_name: { $max: '$offer_name' },
          },
        },
      ])
      .exec()) as ConversionCountBucket[];
  }

  async hasSuccessTapBefore(before: Date): Promise<boolean> {
    const older = await this.taps().findOne(
      { result: 'success', occurred_at: { $lt: before } },
      {
        projection: { _id: 1 },
        hint: TRACKING_TAP_RESULT_TIME_INDEX,
        maxTimeMS: TAP_READ_MAX_MS,
      },
    );
    return Boolean(older);
  }

  async successTapWindowCounts(
    windows: TapReportWindows,
  ): Promise<TapWindowBucket[]> {
    return (await this.taps()
      .aggregate(
        [
          {
            $match: {
              result: 'success',
              occurred_at: {
                $gte: windows.baselineStart,
                $lt: windows.recentEnd,
              },
              offer_id: { $type: 'number' },
            },
          },
          {
            $group: {
              _id: { source: '$partner', offer_id: '$offer_id' },
              baseline: {
                $sum: {
                  $cond: [{ $lt: ['$occurred_at', windows.recentStart] }, 1, 0],
                },
              },
              recent: {
                $sum: {
                  $cond: [
                    { $gte: ['$occurred_at', windows.recentStart] },
                    1,
                    0,
                  ],
                },
              },
            },
          },
        ],
        { hint: TRACKING_TAP_RESULT_TIME_INDEX, maxTimeMS: TAP_READ_MAX_MS },
      )
      .toArray()) as unknown as TapWindowBucket[];
  }

  async conversionWindowCounts(
    windows: TapReportWindows,
  ): Promise<ConversionWindowBucket[]> {
    return (await this.conversionModel
      .aggregate([
        {
          $match: {
            ...notASyntheticPayoutFilter,
            datetime_conversion: {
              $gte: windows.baselineStart,
              $lt: windows.recentEnd,
            },
            offer_id: { $type: 'number' },
          },
        },
        {
          $group: {
            _id: {
              source: '$source',
              offer_id: '$offer_id',
              catalog_offer_source: '$catalog_offer_source',
              catalog_offer_id: '$catalog_offer_id',
            },
            baseline: {
              $sum: {
                $cond: [
                  { $lt: ['$datetime_conversion', windows.recentStart] },
                  1,
                  0,
                ],
              },
            },
            recent: {
              $sum: {
                $cond: [
                  { $gte: ['$datetime_conversion', windows.recentStart] },
                  1,
                  0,
                ],
              },
            },
            offer_name: { $max: '$offer_name' },
          },
        },
      ])
      .option({ maxTimeMS: TAP_READ_MAX_MS })
      .exec()) as ConversionWindowBucket[];
  }

  async offerNamesBounded(
    offerIds: readonly number[],
  ): Promise<TapReportOfferName[]> {
    const offers = (await this.offerModel
      .find({ offer_id: { $in: offerIds } })
      .select(OFFER_NAME_SELECT)
      .lean()
      .maxTimeMS(TAP_READ_MAX_MS)
      .exec()) as unknown as Array<Record<string, unknown>>;
    return offers.map(offerNameRow);
  }
}

/** The tap-reports port provider, selecting MongoDB or PostgreSQL from `DATA_STORE`. */
export const TAP_REPORTS_PORT_PROVIDER: FactoryProvider = {
  provide: TapReportsPort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(Conversion.name), optional: true },
  ],
  useFactory: (
    pool: Pool | null | undefined,
    offerModel: Model<OfferDocument> | undefined,
    conversionModel: Model<Conversion> | undefined,
  ): TapReportsPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresTapReportsAdapter(pool);
    }
    if (!offerModel || !conversionModel) {
      throw new Error(
        'Mongo models Offer and Conversion are required for MongoTapReportsAdapter',
      );
    }
    return new MongoTapReportsAdapter(offerModel, conversionModel);
  },
};
