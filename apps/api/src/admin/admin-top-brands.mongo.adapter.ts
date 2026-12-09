import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Pool } from 'pg';

import { Brand } from 'src/brand/schemas/brand.schema';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { plainRows } from 'src/offer/offer-plain-rows';
import { Offer } from 'src/offer/schemas/offer.schema';
import { TopBrandConfig } from 'src/offer/schemas/top-brand-config.schema';
import {
  mirrorTopBrandExtraStoreFlags,
  syncOfferTopBrandMembership,
} from 'src/offer/top-brand-membership';

import {
  AdminTopBrandsPort,
  type ActivityBrandRow,
  type ActivityOfferRow,
  type ListedBrandRow,
  type ListedOfferRow,
  type OfferBrandLinkRow,
  type TopBrandConfigRow,
  type TopBrandListEntry,
  type TopBrandScope,
} from './admin-top-brands.port';
import { PostgresAdminTopBrandsAdapter } from './admin-top-brands.postgres.adapter';
import { TOP_BRANDS_BRAND_FIELDS } from './admin-top-brands.brand-fields';

/** A lean row as a plain row with its ids as text; a missing row stays `null`. */
function rowOrNull(row: unknown): TopBrandConfigRow | null {
  return row ? (plainRows([row])[0] as TopBrandConfigRow) : null;
}

/**
 * `AdminTopBrandsPort` on MongoDB (#6402 Part 27c): the `topbrandconfigs`
 * collection, and the reads of `offers` and `brands` that `getTopBrands` and
 * `saveTopBrands` make. Each method sends the call `AdminService` sent before
 * the move, call for call:
 * - the config read is `findOne()` for any market (no argument at all) or
 *   `findOne({ market })`, lean, run by `.exec()`;
 * - the config write is `findOneAndUpdate(filter, { $set }, { upsert: true,
 *   returnDocument: 'before' })`, lean, run by `.exec()`, on `{}` or
 *   `{ market }`, with the `$set` keys in the service's order (`brands`,
 *   `brandsDesktop`, `brandsMobile`, then the market in a market scope);
 * - the editor's offer read is `find({ _id: { $in } })`, lean, no field list,
 *   run by `.exec()`;
 * - the editor's brand read is `find({ _id: { $in } })` with the seven-field
 *   list of `admin-top-brands.brand-fields.ts`, lean, awaited as the query it
 *   is (no `.exec()`);
 * - the save's brand link read is the same `find` with `'_id brand_id'`, and
 *   the activity panel's reads are `'_id offer_name brand_id'` on offers and
 *   `'_id brand_name'` on brands, each lean and run by `.exec()`.
 *
 * Mongoose casts the id texts, and adds the schema's market default and the
 * timestamps to the write, as it did. Lean rows leave as plain rows, each
 * ObjectId as its text (`offer-plain-rows.ts`); a list the service built is
 * handed to the write as it is, the very same array for `brands` and the
 * desktop list.
 *
 * Nothing is caught: every error reaches the service as the model threw it.
 * Each method is `async`, so a query that cannot even be built rejects.
 */
@Injectable()
export class MongoAdminTopBrandsAdapter extends AdminTopBrandsPort {
  constructor(
    @InjectModel(TopBrandConfig.name)
    private readonly configModel: Model<TopBrandConfig>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Brand.name) private readonly brandModel: Model<Brand>,
  ) {
    super();
  }

  async syncOfferTopBrandMembership(
    offerId: string,
    enabled: boolean,
  ): Promise<void> {
    await syncOfferTopBrandMembership(this.configModel, offerId, enabled);
  }

  async mirrorTopBrandExtraStoreFlags(
    memberOfferIds: readonly string[],
  ): Promise<void> {
    await mirrorTopBrandExtraStoreFlags(this.offerModel, memberOfferIds);
  }

  async topBrandConfig(
    scope: TopBrandScope,
  ): Promise<TopBrandConfigRow | null> {
    const config =
      scope.by === 'any-market'
        ? await this.configModel.findOne().lean().exec()
        : await this.configModel
            .findOne({ market: scope.market })
            .lean()
            .exec();
    return rowOrNull(config);
  }

  async writeTopBrandLists(
    scope: TopBrandScope,
    desktop: TopBrandListEntry[],
    mobile: TopBrandListEntry[],
  ): Promise<TopBrandConfigRow | null> {
    const previous = await this.configModel
      .findOneAndUpdate(
        scope.by === 'any-market' ? {} : { market: scope.market },
        {
          $set: {
            brands: desktop,
            brandsDesktop: desktop,
            brandsMobile: mobile,
            ...(scope.by === 'market' ? { market: scope.market } : {}),
          },
        },
        { upsert: true, returnDocument: 'before' },
      )
      .lean()
      .exec();
    return rowOrNull(previous);
  }

  async listedOffers(offerIds: readonly string[]): Promise<ListedOfferRow[]> {
    const offers = await this.offerModel
      .find({ _id: { $in: [...offerIds] } })
      .lean()
      .exec();
    return plainRows(offers) as ListedOfferRow[];
  }

  async listedBrands(brandIds: readonly string[]): Promise<ListedBrandRow[]> {
    const brands = await this.brandModel
      .find({ _id: { $in: [...brandIds] } })
      .select(TOP_BRANDS_BRAND_FIELDS)
      .lean();
    return plainRows(brands) as ListedBrandRow[];
  }

  async offerBrandLinks(
    offerIds: readonly string[],
  ): Promise<OfferBrandLinkRow[]> {
    const offers = await this.offerModel
      .find({ _id: { $in: [...offerIds] } })
      .select('_id brand_id')
      .lean()
      .exec();
    return plainRows(offers) as OfferBrandLinkRow[];
  }

  async activityOffers(
    offerIds: readonly string[],
  ): Promise<ActivityOfferRow[]> {
    const offers = await this.offerModel
      .find({ _id: { $in: [...offerIds] } })
      .select('_id offer_name brand_id')
      .lean()
      .exec();
    return plainRows(offers) as ActivityOfferRow[];
  }

  async activityBrands(
    brandIds: readonly string[],
  ): Promise<ActivityBrandRow[]> {
    const brands = await this.brandModel
      .find({ _id: { $in: [...brandIds] } })
      .select('_id brand_name')
      .lean()
      .exec();
    return plainRows(brands) as ActivityBrandRow[];
  }
}

export const ADMIN_TOP_BRANDS_PORT_PROVIDER: Provider = {
  provide: AdminTopBrandsPort,
  useFactory: (
    pool: Pool | null | undefined,
    configModel: Model<TopBrandConfig> | undefined,
    offerModel: Model<Offer> | undefined,
    brandModel: Model<Brand> | undefined,
  ): AdminTopBrandsPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresAdminTopBrandsAdapter(pool);
    }
    if (!configModel || !offerModel || !brandModel) {
      throw new Error(
        'TopBrandConfig, Offer, and Brand Mongoose models are required when DATA_STORE is mongo',
      );
    }
    return new MongoAdminTopBrandsAdapter(configModel, offerModel, brandModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(TopBrandConfig.name), optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(Brand.name), optional: true },
  ],
};
