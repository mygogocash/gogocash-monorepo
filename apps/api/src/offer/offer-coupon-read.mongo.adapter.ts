import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { type Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  countrySetInClause,
  type AdminCountrySet,
} from 'src/admin/scope/admin-geo-scope';
import { escapeRegexLiteral } from 'src/common/escape-regex';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { idsNamedBy, joined } from './offer-populate-join';
import { plainRows } from './offer-plain-rows';
import {
  BROWSE_COUPON_OFFER_FIELDS,
  OfferCouponReadPort,
  PUBLIC_COUPON_READ_FIELDS,
  SHOP_COUPON_OFFER_FIELDS,
  type CouponListQuery,
  type CouponPage,
  type CouponRow,
  type CouponWithOfferRow,
  type PublicCouponRow,
} from './offer-coupon-read.port';
import { PostgresOfferCouponReadAdapter } from './offer-coupon-read.postgres.adapter';
import { Coupon } from './schemas/coupon.schema';
import { Offer } from './schemas/offer.schema';

type Row = Record<string, unknown>;

/**
 * `OfferCouponReadPort` on MongoDB (#6463 Part 13). Each method sends the
 * commands `OfferService` sent before the move, and nothing else:
 *
 * - `findOfferIdsInCountrySet`: `Offer.distinct('_id', countrySetInClause(...))`,
 *   awaited;
 * - `listCoupons`: a HYDRATED `find(filter).skip().limit().exec()`, no sort and
 *   no projection, then one hydrated `find({ _id: { $in } }).select('offer_name')`
 *   of the offers the page names. This is what `populate('offer_id',
 *   ['offer_name'])` sent. The coupons are documents, as they were, so the
 *   schema casts a stored `offer_id` (text that is an id becomes an id, anything
 *   else is left out), fills in the defaults and keeps the fields it does not
 *   declare, and the offer's name is cast too (a number is shown as text).
 *   `toObject()` hands each row out;
 * - `countCoupons`: `countDocuments(filter)`, awaited;
 * - `findPublicCouponsOfOffer` and `findPublicCoupons`: a LEAN `find(filter)`
 *   with the public fields, sorted `{ end_date: 1, createdAt: -1 }` (and cut to
 *   `limit` for the browse), then one lean `find({ _id: { $in } })` of the
 *   offers, with the offer fields of the read. A lean read casts nothing, so
 *   `idsNamedBy` and `joined` follow populate's rules for a value read as it is
 *   stored (a stored `null` adds `null`, text for an id is sent as text, an id
 *   and the same id as text are two entries, an array adds its elements, an
 *   object adds its `_id`);
 * - `findLiveCouponsOfOffers`: a lean `find({ archived_at, offer_id: { $in } })`,
 *   whole.
 *
 * The filters keep their key order. A store error is rethrown. An id is built
 * here with `new Types.ObjectId`, before any command, so an id that is not an
 * id throws and sends nothing. Rows leave through `plainRows`: ids are hex
 * strings.
 *
 * The offer joined to a coupon is the document `populate` left there, written as
 * a plain row. The one family that joins differently, a stored array whose
 * first element is an array or an object holding an `_id`, is named in
 * `offer-populate-join.ts` and measured by the differential fuzz.
 */
@Injectable()
export class MongoOfferCouponReadAdapter extends OfferCouponReadPort {
  constructor(
    @InjectModel(Coupon.name) private readonly couponModel: Model<Coupon>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
  ) {
    super();
  }

  async findOfferIdsInCountrySet(
    countrySet: AdminCountrySet,
  ): Promise<string[]> {
    const ids = await this.offerModel.distinct(
      '_id',
      (countrySetInClause(countrySet) ?? {}) as never,
    );
    return ids.map((id) => String(id));
  }

  async listCoupons(
    query: CouponListQuery,
    page: CouponPage,
  ): Promise<CouponWithOfferRow[]> {
    const documents = await this.couponModel
      .find(couponListFilter(query) as never)
      .skip(page.skip)
      .limit(page.limit)
      .exec();
    const coupons = documents.map(
      (document) => document.toObject() as unknown as Row,
    );

    const ids = idsNamedBy(coupons, 'offer_id');
    const offers =
      ids.length === 0
        ? []
        : (
            await this.offerModel
              .find({ _id: { $in: ids } } as never)
              .select('offer_name')
              .exec()
          ).map((document) => document.toObject() as unknown as Row);
    const offerById = new Map(
      offers.map((offer) => [String(offer._id), offer] as const),
    );

    // The offer goes where the id was, so each key keeps its place. A coupon
    // that stores no id stays without one, and a stored null stays null.
    const shown = coupons.map((coupon) => ({
      ...coupon,
      ...joined('offer_id', coupon.offer_id, offerById),
    }));
    return plainRows(shown) as unknown as CouponWithOfferRow[];
  }

  async countCoupons(query: CouponListQuery): Promise<number> {
    return this.couponModel.countDocuments(couponListFilter(query) as never);
  }

  async findPublicCouponsOfOffer(offerId: string): Promise<PublicCouponRow[]> {
    const coupons = (await this.couponModel
      .find({
        archived_at: { $exists: false },
        offer_id: new Types.ObjectId(offerId),
      } as never)
      .select(PUBLIC_COUPON_READ_FIELDS.join(' '))
      .sort({ end_date: 1, createdAt: -1 })
      .lean()) as unknown as Row[];
    return this.withOffers(coupons, SHOP_COUPON_OFFER_FIELDS);
  }

  async findPublicCoupons(limit: number): Promise<PublicCouponRow[]> {
    const coupons = (await this.couponModel
      .find({ archived_at: { $exists: false } } as never)
      .select(PUBLIC_COUPON_READ_FIELDS.join(' '))
      .sort({ end_date: 1, createdAt: -1 })
      .limit(limit)
      .lean()) as unknown as Row[];
    return this.withOffers(coupons, BROWSE_COUPON_OFFER_FIELDS);
  }

  async findLiveCouponsOfOffers(
    offerIds: readonly string[],
  ): Promise<CouponRow[]> {
    const coupons = await this.couponModel
      .find({
        archived_at: { $exists: false },
        offer_id: { $in: offerIds.map((id) => new Types.ObjectId(id)) },
      } as never)
      .lean();
    return plainRows(coupons) as CouponRow[];
  }

  /** The coupons with their offers (`fields`, lean), the way `populate` joined them. */
  private async withOffers(
    coupons: Row[],
    fields: readonly string[],
  ): Promise<PublicCouponRow[]> {
    const ids = idsNamedBy(coupons, 'offer_id');
    const offers =
      ids.length === 0
        ? []
        : ((await this.offerModel
            .find({ _id: { $in: ids } } as never)
            .select(fields.join(' '))
            .lean()) as unknown as Row[]);
    const offerById = new Map(
      offers.map((offer) => [String(offer._id), offer] as const),
    );
    const shown = coupons.map((coupon) => ({
      ...coupon,
      ...joined('offer_id', coupon.offer_id, offerById),
    }));
    return plainRows(shown) as unknown as PublicCouponRow[];
  }
}

/**
 * The filter of the admin list, key for key as the service built it: coupons
 * that are not archived, then the offers the admin may see when given, then the
 * search on the name and on the code. The search is escaped, matched in any
 * case, and not trimmed.
 */
function couponListFilter(query: CouponListQuery): Row {
  const filter: Row = { archived_at: { $exists: false } };
  if (query.offerIds !== undefined) {
    filter.offer_id = {
      $in: query.offerIds.map((id) => new Types.ObjectId(id)),
    };
  }
  if (query.search !== undefined) {
    filter.$or = [
      { name: { $regex: escapeRegexLiteral(query.search), $options: 'i' } },
      { code: { $regex: escapeRegexLiteral(query.search), $options: 'i' } },
    ];
  }
  return filter;
}

/** The coupon-read port provider for OfferModule's providers. */
export const OFFER_COUPON_READ_PORT_PROVIDER: Provider = {
  provide: OfferCouponReadPort,
  useFactory: (
    pool: Pool | null | undefined,
    couponModel: Model<Coupon>,
    offerModel: Model<Offer>,
  ): OfferCouponReadPort => {
    if (resolveDataStoreConfig(process.env).store !== 'postgres') {
      return new MongoOfferCouponReadAdapter(couponModel, offerModel);
    }
    if (!pool) {
      throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
    }
    return new PostgresOfferCouponReadAdapter(pool);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    getModelToken(Coupon.name),
    getModelToken(Offer.name),
  ],
};
