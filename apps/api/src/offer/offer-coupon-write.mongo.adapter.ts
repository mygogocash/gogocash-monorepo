import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { type Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { mongoSetUpdate } from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  POSTGRES_POOL_MISSING_MESSAGE,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  OfferCouponWritePort,
  type CouponArchiveFields,
  type CouponOfferIdRow,
  type CouponWriteFields,
  type OfferCountriesRow,
  type StoredCouponRow,
} from './offer-coupon-write.port';
import { PostgresOfferCouponWriteAdapter } from './offer-coupon-write.postgres.adapter';
import { Coupon } from './schemas/coupon.schema';
import { Offer } from './schemas/offer.schema';

/**
 * `OfferCouponWritePort` on MongoDB (#6463 Part 15). Each method sends the
 * Mongoose call `OfferService` made before the move, and nothing else, with
 * the run's session (`mongoSessionOf`) when it takes a token: lean `findById`
 * reads, a hydrated `findByIdAndUpdate` and `findOneAndUpdate` (`returnDocument:
 * 'after'`) and `create([doc])` (the array form uses the session), whose
 * documents leave through `toObject()`, and `exists().session()`. A 24-hex id
 * becomes an ObjectId before any command, and a save's `offer_id` is sent as an
 * ObjectId in its place. A store error is not caught. The coupon collection has
 * no unique index, so no write here meets a duplicate key.
 */
@Injectable()
export class MongoOfferCouponWriteAdapter extends OfferCouponWritePort {
  constructor(
    @InjectModel(Coupon.name) private readonly couponModel: Model<Coupon>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
  ) {
    super();
  }

  async findCouponInRun(
    couponId: string,
    tx: TransactionToken,
  ): Promise<StoredCouponRow | null> {
    const id = new Types.ObjectId(couponId);
    return (await this.couponModel
      .findById(id)
      .session(mongoSessionOf(tx))
      .lean()
      .exec()) as unknown as StoredCouponRow | null;
  }

  async findOfferCountries(
    offerId: unknown,
    tx?: TransactionToken,
  ): Promise<OfferCountriesRow | null> {
    const query = this.offerModel
      .findById(offerId)
      .select('countries_iso countries');
    if (tx) query.session(mongoSessionOf(tx));
    return (await query.lean().exec()) as unknown as OfferCountriesRow | null;
  }

  async updateCoupon(
    couponId: string,
    fields: CouponWriteFields,
    tx: TransactionToken,
  ): Promise<StoredCouponRow | null> {
    const id = new Types.ObjectId(couponId);
    const updated = await this.couponModel.findByIdAndUpdate(
      id,
      mongoSetUpdate(storedFields(fields)),
      { returnDocument: 'after', session: mongoSessionOf(tx) },
    );
    return updated ? (updated.toObject() as unknown as StoredCouponRow) : null;
  }

  async createCoupon(
    fields: CouponWriteFields,
    tx: TransactionToken,
  ): Promise<StoredCouponRow> {
    const [created] = await this.couponModel.create(
      [storedFields(fields) as never],
      { session: mongoSessionOf(tx) },
    );
    return created.toObject() as unknown as StoredCouponRow;
  }

  async archiveIfLive(
    couponId: string,
    fields: CouponArchiveFields,
    tx: TransactionToken,
  ): Promise<boolean> {
    const id = new Types.ObjectId(couponId);
    const archived = await this.couponModel.findOneAndUpdate(
      {
        _id: id,
        archived_at: { $exists: false },
      },
      mongoSetUpdate(fields as Record<string, unknown>),
      { returnDocument: 'after', session: mongoSessionOf(tx) },
    );
    return Boolean(archived);
  }

  async couponExists(couponId: string, tx: TransactionToken): Promise<boolean> {
    const id = new Types.ObjectId(couponId);
    const found = await this.couponModel
      .exists({ _id: id })
      .session(mongoSessionOf(tx));
    return Boolean(found);
  }

  async findCouponOfferId(couponId: string): Promise<CouponOfferIdRow | null> {
    const id = new Types.ObjectId(couponId);
    return (await this.couponModel
      .findById(id)
      .select('offer_id')
      .lean()
      .exec()) as unknown as CouponOfferIdRow | null;
  }
}

/**
 * The fields as the service sent them: `offer_id` an ObjectId, in its place
 * (a spread keeps the key where it was).
 */
function storedFields(fields: CouponWriteFields): Record<string, unknown> {
  return { ...fields, offer_id: new Types.ObjectId(fields.offer_id) };
}

/** The coupon-write port for OfferModule's providers. */
export const OFFER_COUPON_WRITE_PORT_PROVIDER: Provider = {
  provide: OfferCouponWritePort,
  useFactory: (
    pool: Pool | null | undefined,
    couponModel?: Model<Coupon>,
    offerModel?: Model<Offer>,
  ): OfferCouponWritePort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresOfferCouponWriteAdapter(pool);
    }
    if (!couponModel || !offerModel) {
      throw new Error(
        'OfferCouponWritePort requires Coupon and Offer models on MongoDB.',
      );
    }
    return new MongoOfferCouponWriteAdapter(couponModel, offerModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Coupon.name), optional: true },
    { token: getModelToken(Offer.name), optional: true },
  ],
};
