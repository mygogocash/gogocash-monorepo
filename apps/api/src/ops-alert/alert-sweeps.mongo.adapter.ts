import { Injectable, type FactoryProvider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Collection, Model } from 'mongoose';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import {
  AFFILIATE_MINT_RESERVATION_COLLECTION,
  type AffiliateMintReservation,
} from 'src/involve/schemas/affiliate-mint-reservation.schema';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import {
  AlertSweepsPort,
  type AlertSweepOfferName,
  type OfferBrandRef,
  type PendingReviewOffer,
  type StuckMintReservation,
  type UntaggedOrderDayBucket,
} from './alert-sweeps.port';
import { PostgresAlertSweepsAdapter } from './alert-sweeps.postgres.adapter';
import { UNTAGGED_ORDER_MATCH } from './untagged-orders';

type StoredRow = Record<string, unknown>;

/** The listed fields a row has. A field it lacks stays absent. */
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

/**
 * `AlertSweepsPort` on MongoDB (#6401 Part 7). The commands are the ones the
 * pending-offer sweep, the stuck-reservation sweep and the untagged-order
 * report sent before the move, call for call: the same filters, selections,
 * sorts, limits and aggregation, the same stamp filter and update, and no
 * `maxTimeMS` or `hint` on any of them. The reservations have no model of
 * their own: they are read and stamped by collection name through the
 * Deeplink model's connection, as the sweep always did. An offer id crosses
 * the port as text and is an ObjectId again where the stamp filters on it,
 * and the offer's brand id and the reservation's member id cross as text.
 * A store error reaches the caller as it came.
 */
@Injectable()
export class MongoAlertSweepsAdapter extends AlertSweepsPort {
  constructor(
    @InjectModel(Offer.name)
    private readonly offerModel: Model<Offer>,
    @InjectModel(Deeplink.name)
    private readonly deeplinkModel: Model<Deeplink>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
  ) {
    super();
  }

  /** The mint reservations, by collection name, through the Deeplink model's connection. */
  private reservations(): Collection<AffiliateMintReservation> {
    return this.deeplinkModel.db.collection<AffiliateMintReservation>(
      AFFILIATE_MINT_RESERVATION_COLLECTION,
    );
  }

  async pendingReviewOffers(limit: number): Promise<PendingReviewOffer[]> {
    const rows = (await this.offerModel
      .find({ status: 'pending_review', ops_alerted_at: { $exists: false } })
      .select({ _id: 1, offer_name: 1, offer_name_display: 1 })
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean()) as unknown as StoredRow[];
    return rows.map(
      (row) =>
        ({
          _id: String(row._id),
          ...present(row, ['offer_name', 'offer_name_display']),
        }) as PendingReviewOffer,
    );
  }

  async stampOffersAlerted(ids: readonly string[], at: Date): Promise<void> {
    await this.offerModel.updateMany(
      { _id: { $in: ids.map((id) => new Types.ObjectId(id)) } },
      { $set: { ops_alerted_at: at } },
    );
  }

  async stuckMintReservations(
    cutoff: Date,
    limit: number,
  ): Promise<StuckMintReservation[]> {
    const rows = (await this.reservations()
      .find({
        status: 'provider_started',
        lease_expires_at: { $lte: cutoff },
        ops_alerted_at: { $exists: false },
      })
      .project({ _id: 1, offer_id: 1, user_id: 1, lease_expires_at: 1 })
      .sort({ lease_expires_at: 1 })
      .limit(limit)
      .toArray()) as unknown as StoredRow[];
    return rows.map(
      (row) =>
        ({
          _id: String(row._id),
          ...present(row, ['offer_id', 'lease_expires_at']),
          ...(row.user_id ? { user_id: String(row.user_id) } : {}),
        }) as StuckMintReservation,
    );
  }

  async stampReservationsAlerted(
    ids: readonly string[],
    at: Date,
  ): Promise<void> {
    await this.reservations().updateMany(
      { _id: { $in: [...ids] } },
      { $set: { ops_alerted_at: at } },
    );
  }

  async offerNamesForIds(
    offerIds: readonly number[],
  ): Promise<AlertSweepOfferName[]> {
    return (await this.offerModel
      .find({ offer_id: { $in: [...offerIds] } })
      .select({ _id: 0, offer_id: 1, offer_name: 1, offer_name_display: 1 })
      .lean()) as unknown as AlertSweepOfferName[];
  }

  async untaggedOrderDayCounts(
    from: Date,
    to: Date,
  ): Promise<UntaggedOrderDayBucket[]> {
    return (await this.conversionModel
      .aggregate([
        {
          $match: {
            ...UNTAGGED_ORDER_MATCH,
            datetime_conversion: { $gte: from, $lt: to },
          },
        },
        {
          $group: {
            _id: {
              source: '$source',
              offer_id: '$offer_id',
              day: {
                $dateToString: {
                  format: '%Y-%m-%d',
                  date: '$datetime_conversion',
                  timezone: 'Asia/Bangkok',
                },
              },
            },
            count: { $sum: 1 },
            offer_name: { $max: '$offer_name' },
          },
        },
      ])
      .exec()) as UntaggedOrderDayBucket[];
  }

  async offerBrandRefs(offerIds: readonly number[]): Promise<OfferBrandRef[]> {
    const offers = (await this.offerModel
      .find(
        { offer_id: { $in: [...offerIds] } },
        { offer_id: 1, source: 1, brand_id: 1 },
      )
      .lean()
      .exec()) as unknown as StoredRow[];
    return offers.map(
      (row) =>
        ({
          ...present(row, ['offer_id', 'source']),
          ...(row.brand_id ? { brand_id: String(row.brand_id) } : {}),
        }) as OfferBrandRef,
    );
  }
}

/** The sweeps port provider, selecting MongoDB or PostgreSQL from `DATA_STORE`. */
export const ALERT_SWEEPS_PORT_PROVIDER: FactoryProvider = {
  provide: AlertSweepsPort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(Deeplink.name), optional: true },
    { token: getModelToken(Conversion.name), optional: true },
  ],
  useFactory: (
    pool: Pool | null | undefined,
    offerModel: Model<Offer> | undefined,
    deeplinkModel: Model<Deeplink> | undefined,
    conversionModel: Model<Conversion> | undefined,
  ): AlertSweepsPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresAlertSweepsAdapter(pool);
    }
    if (!offerModel || !deeplinkModel || !conversionModel) {
      throw new Error(
        'Mongo models Offer, Deeplink and Conversion are required for MongoAlertSweepsAdapter',
      );
    }
    return new MongoAlertSweepsAdapter(
      offerModel,
      deeplinkModel,
      conversionModel,
    );
  },
};
