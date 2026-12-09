import { Injectable, Optional, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import type { PgPoolConnection } from 'src/data-access/postgres/pg-sql';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import {
  INVOLVE_SHOP_SOURCE,
  InvolveShop,
} from 'src/involve-xtra/schemas/involve-shop.schema';
import { plainRows } from 'src/offer/offer-plain-rows';
import { Offer } from 'src/offer/schemas/offer.schema';
import { BrandTermsVersion } from 'src/withdraw/schemas/brand-terms-version.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  AdminOfferReviewPort,
  type FeeStructureRow,
  type MemberRateOfferRow,
  type OfferApproval,
  type OfferMarketChange,
  type OfferMarketListRow,
  type OfferMarketsRow,
  type OfferRejection,
  type OfferReviewRow,
  type OfferTermsKey,
  type OfferTermsVersionRow,
  type ReviewedOfferRow,
  type TermsHistoryOfferRow,
  type XtraShopRow,
} from './admin-offer-review.port';
import { PostgresAdminOfferReviewAdapter } from './admin-offer-review.postgres.adapter';

/** A document is read as its plain object; a row that is one already stays. */
function asObject(row: unknown): unknown {
  const document = row as { toObject?: () => unknown };
  return typeof document.toObject === 'function' ? document.toObject() : row;
}

/** One row with every ObjectId as its text (`offer-plain-rows.ts`). */
const rowOf = (row: unknown) => plainRows([row])[0];

/**
 * `AdminOfferReviewPort` on MongoDB (#6402 Part 42): the reads and writes of
 * `offers`, `feerates`, `involve_shops` and `brand_terms_versions` that the
 * offer review methods of `AdminService` made. Each method sends the call
 * the service sent before the move, call for call (main's lines in
 * `admin.service.ts` and `offer-terms-history.ts`):
 * - `offerMarkets`: `findById(ObjectId)`, select `countries_iso countries`,
 *   lean, `.exec()` (`patchOfferCountryMembership`'s read);
 * - `changeOfferMarket`: `findByIdAndUpdate(id, { $addToSet }` or
 *   `{ $pull }`, `{ returnDocument: 'after' })`, select `countries_iso`,
 *   lean, `.exec()`, the id as the admin sent it (its write);
 * - `offerToReview`: `findById(id).lean().exec()`, the id as the admin sent
 *   it (`approveOffer`'s and `rejectOffer`'s read);
 * - `approveOffer`: `findOneAndUpdate({ _id, cashback_allowed: null }` with
 *   an answer, else `findByIdAndUpdate(id`, then the update `{ $set:
 *   { status, reviewed_by, reviewed_at[, offer_name][, offer_name_display]
 *   [, cashback_allowed] }, $unset: { rejection_reason } }` and
 *   `{ returnDocument: 'after' })`, hydrated, `.exec()`;
 * - `rejectOffer`: `findByIdAndUpdate(id, { $set: { status, extra_store,
 *   reviewed_by, reviewed_at, rejection_reason } }, { returnDocument:
 *   'after' })`, hydrated, `.exec()`;
 * - `memberRateOffer` and `termsHistoryOffer`: `findById(ObjectId)` with the
 *   check's or the history's select, lean, `.exec()`;
 * - `activeXtraShops`: `find({ offerId: ObjectId, active: true, source })`,
 *   select `shopId shopName cashbackRate commissionRateRaw`, lean, `.exec()`
 *   (`xtraShopsForOffer`);
 * - `feeStructure`: `findOne()` with no argument at all, hydrated, `.exec()`
 *   (`memberRateFeePercent`);
 * - `offerTermsVersions`: `find({ scope, offer_source, offer_id, offer_ref })`
 *   sorted `{ effective_from: -1, _id: -1 }`, lean, awaited as the query it
 *   is (no `.exec()`) (`listOfferTermsHistory`).
 *
 * An id goes to Mongoose as main sent it: an ObjectId where main built one
 * (`requireObjectId`, or a read row's `_id`), the admin's text where main
 * passed that. Mongoose casts the rest and adds `updatedAt` to each write, as
 * it did. Lean rows and documents leave as plain rows (`toObject()` for a
 * document), each ObjectId as its text. The Xtra shop and terms history
 * models stay optional, as they were on the service: without one, the shops
 * read answers an empty list and the terms read `undefined`, and neither
 * reads anything. Nothing is caught; each method is `async`, so a call that
 * cannot even be built rejects.
 */
@Injectable()
export class MongoAdminOfferReviewAdapter extends AdminOfferReviewPort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(FeeRate.name) private readonly feeRateModel: Model<FeeRate>,
    // #3129 item 4: the Xtra shops the member-rate check flags. Optional, as
    // it was on the service, for hand-built specs; AdminModule registers it.
    @Optional()
    @InjectModel(InvolveShop.name)
    private readonly involveShopModel?: Model<InvolveShop>,
    // #3106: the brand-terms history. Optional, as it was on the service;
    // AdminModule registers it.
    @Optional()
    @InjectModel(BrandTermsVersion.name)
    private readonly termsModel?: Model<BrandTermsVersion>,
  ) {
    super();
  }

  async offerMarkets(offerId: string): Promise<OfferMarketsRow | null> {
    const row = await this.offerModel
      .findById(new Types.ObjectId(offerId))
      .select('countries_iso countries')
      .lean()
      .exec();
    return row ? (rowOf(row) as OfferMarketsRow) : null;
  }

  async changeOfferMarket(
    offerId: string,
    change: OfferMarketChange,
  ): Promise<OfferMarketListRow | null> {
    const update =
      change.op === 'add'
        ? { $addToSet: { countries_iso: change.market } }
        : { $pull: { countries_iso: change.market } };
    const row = await this.offerModel
      .findByIdAndUpdate(offerId, update, { returnDocument: 'after' })
      .select('countries_iso')
      .lean()
      .exec();
    return row ? (rowOf(row) as OfferMarketListRow) : null;
  }

  async offerToReview(offerId: string): Promise<OfferReviewRow | null> {
    const row = await this.offerModel.findById(offerId).lean().exec();
    return row ? (rowOf(row) as OfferReviewRow) : null;
  }

  async approveOffer(
    offerId: string,
    approval: OfferApproval,
  ): Promise<ReviewedOfferRow | null> {
    const update = {
      $set: {
        status: 'approved',
        reviewed_by: approval.reviewed_by,
        reviewed_at: approval.reviewed_at,
        ...(approval.offer_name !== undefined
          ? { offer_name: approval.offer_name }
          : {}),
        ...(approval.offer_name_display !== undefined
          ? { offer_name_display: approval.offer_name_display }
          : {}),
        ...(approval.cashback_allowed !== undefined
          ? { cashback_allowed: approval.cashback_allowed }
          : {}),
      },
      $unset: { rejection_reason: '' },
    };
    // Saving the answer matches only a row that is still unanswered (`null`
    // also matches a missing field), so an answer stored meanwhile wins.
    const written =
      approval.cashback_allowed !== undefined
        ? await this.offerModel
            .findOneAndUpdate(
              { _id: offerId, cashback_allowed: null },
              update,
              {
                returnDocument: 'after',
              },
            )
            .exec()
        : await this.offerModel
            .findByIdAndUpdate(offerId, update, { returnDocument: 'after' })
            .exec();
    return written ? (rowOf(asObject(written)) as ReviewedOfferRow) : null;
  }

  async rejectOffer(
    offerId: string,
    rejection: OfferRejection,
  ): Promise<ReviewedOfferRow | null> {
    const written = await this.offerModel
      .findByIdAndUpdate(
        offerId,
        {
          $set: {
            status: 'rejected',
            extra_store: false,
            reviewed_by: rejection.reviewed_by,
            reviewed_at: rejection.reviewed_at,
            rejection_reason: rejection.rejection_reason,
          },
        },
        { returnDocument: 'after' },
      )
      .exec();
    return written ? (rowOf(asObject(written)) as ReviewedOfferRow) : null;
  }

  async memberRateOffer(offerId: string): Promise<MemberRateOfferRow | null> {
    const row = await this.offerModel
      .findById(new Types.ObjectId(offerId))
      .select(
        'source offer_id offer_name offer_name_display commission_store commissions product_type upsize_special_commission upsize_product_types countries countries_iso',
      )
      .lean()
      .exec();
    return row ? (rowOf(row) as MemberRateOfferRow) : null;
  }

  async activeXtraShops(offerId: string): Promise<XtraShopRow[]> {
    if (!this.involveShopModel) return [];
    const shops = await this.involveShopModel
      .find({
        offerId: new Types.ObjectId(offerId),
        active: true,
        source: INVOLVE_SHOP_SOURCE,
      })
      .select('shopId shopName cashbackRate commissionRateRaw')
      .lean()
      .exec();
    return plainRows(shops) as XtraShopRow[];
  }

  async feeStructure(): Promise<FeeStructureRow | null> {
    const fee = await this.feeRateModel.findOne().exec();
    return fee ? (rowOf(asObject(fee)) as FeeStructureRow) : null;
  }

  async termsHistoryOffer(
    offerId: string,
  ): Promise<TermsHistoryOfferRow | null> {
    const row = await this.offerModel
      .findById(new Types.ObjectId(offerId))
      .select('source offer_id countries countries_iso')
      .lean()
      .exec();
    return row ? (rowOf(row) as TermsHistoryOfferRow) : null;
  }

  async offerTermsVersions(
    key: OfferTermsKey,
  ): Promise<OfferTermsVersionRow[] | undefined> {
    if (!this.termsModel) return undefined;
    const [offerId, ...alsoOfferIds] = key.offerIds;
    const filter = {
      scope: 'offer' as const,
      offer_source: key.offerSource,
      offer_id:
        alsoOfferIds.length === 0 ? offerId : { $in: [...key.offerIds] },
      offer_ref: new Types.ObjectId(key.offerRef),
    };
    const rows = await this.termsModel
      .find(filter)
      .sort({ effective_from: -1, _id: -1 })
      .lean();
    return plainRows(rows) as OfferTermsVersionRow[];
  }
}

export const ADMIN_OFFER_REVIEW_PORT_PROVIDER: Provider = {
  provide: AdminOfferReviewPort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(FeeRate.name), optional: true },
    { token: getModelToken(InvolveShop.name), optional: true },
    { token: getModelToken(BrandTermsVersion.name), optional: true },
  ],
  useFactory: (
    pgPool?: PgPoolConnection,
    offerModel?: Model<Offer>,
    feeRateModel?: Model<FeeRate>,
    involveShopModel?: Model<InvolveShop>,
    termsModel?: Model<BrandTermsVersion>,
  ): AdminOfferReviewPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pgPool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresAdminOfferReviewAdapter(pgPool);
    }
    return new MongoAdminOfferReviewAdapter(
      offerModel as Model<Offer>,
      feeRateModel as Model<FeeRate>,
      involveShopModel,
      termsModel,
    );
  },
};
