import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, QueryFilter, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { Offer, type OfferDocument } from '../offer/schemas/offer.schema';
import {
  BrandCountriesPort,
  type BackfillBrandRow,
  type BackfillProgramRow,
  type BrandCountriesRow,
  type ProgramMarketsRow,
  type StoredCountriesRow,
} from './brand-countries.port';
import { PostgresBrandCountriesAdapter } from './brand-countries.postgres.adapter';
import { shopSlugTakenFilter } from './brand-slug';
import { Brand, type BrandDocument } from './schemas/brand.schema';

/** A brand with no list: the backfill reads and fills only these. */
const NO_LIST = { countries: { $exists: false } };

/**
 * `BrandCountriesPort` on MongoDB, the `brands` and `offers` collections
 * (#6464 Part 3): each query is the one the service and the backfill sent
 * before the move. Offer belongs to the offer module and is read here, in
 * brand's own adapter (#6402 question 2, option A). No unique index covers
 * `countries`, so neither write meets a duplicate key.
 */
@Injectable()
export class MongoBrandCountriesAdapter extends BrandCountriesPort {
  constructor(
    @InjectModel(Brand.name)
    private readonly brandModel: Model<BrandDocument>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<OfferDocument>,
  ) {
    super();
  }

  async findBrandForCountries(
    brandId: Types.ObjectId,
  ): Promise<BrandCountriesRow | null> {
    return (await this.brandModel
      .findById(brandId, 'brand_name is_global default_country countries')
      .lean()) as BrandCountriesRow | null;
  }

  async listProgramMarkets(
    brandId: Types.ObjectId,
  ): Promise<ProgramMarketsRow[]> {
    return (await this.offerModel
      .find({ brand_id: brandId })
      .select('countries_iso countries is_global')
      .lean()) as ProgramMarketsRow[];
  }

  async replaceCountriesIfUnchanged(
    brandId: Types.ObjectId,
    readCountries: unknown,
    countries: string[],
    tx: TransactionToken | null,
  ): Promise<'replaced' | 'changed'> {
    const session = tx ? mongoSessionOf(tx) : undefined;
    const unchanged: QueryFilter<Brand> =
      readCountries === undefined
        ? { _id: brandId, countries: { $exists: false } }
        : ({ _id: brandId, countries: readCountries } as QueryFilter<Brand>);
    const updated = await this.brandModel
      .findOneAndUpdate(
        unchanged,
        { $set: { countries } },
        { returnDocument: 'after', ...(session ? { session } : {}) },
      )
      .lean();
    return updated ? 'replaced' : 'changed';
  }

  async findStoredCountries(
    brandId: Types.ObjectId,
  ): Promise<StoredCountriesRow | null> {
    return (await this.brandModel
      .findById(brandId, 'countries')
      .lean()) as StoredCountriesRow | null;
  }

  async isShopSlugTaken(
    slug: string,
    exceptBrandId?: Types.ObjectId,
  ): Promise<boolean> {
    const holder = await this.brandModel
      .findOne(shopSlugTakenFilter(slug, exceptBrandId))
      .select('_id')
      .lean()
      .exec();
    return Boolean(holder);
  }

  async pageBrandsWithoutCountries(
    afterId: Types.ObjectId | undefined,
    limit: number,
  ): Promise<BackfillBrandRow[]> {
    return (await this.brandModel
      .find(
        afterId === undefined ? NO_LIST : { ...NO_LIST, _id: { $gt: afterId } },
      )
      .sort({ _id: 1 })
      .limit(limit)
      .select('_id brand_name is_global default_country')
      .lean()
      .exec()) as BackfillBrandRow[];
  }

  async listProgramMarketsOfBrands(
    brandIds: Types.ObjectId[],
  ): Promise<BackfillProgramRow[]> {
    return (await this.offerModel
      .find({ brand_id: { $in: brandIds } })
      .select('brand_id is_global countries_iso countries')
      .lean()
      .exec()) as BackfillProgramRow[];
  }

  async fillCountriesIfAbsent(
    brandId: Types.ObjectId,
    countries: string[],
    tx: TransactionToken,
  ): Promise<'filled' | 'already-set'> {
    const result = await this.brandModel.updateOne(
      { _id: brandId, ...NO_LIST },
      { $set: { countries } },
      { session: mongoSessionOf(tx) },
    );
    return (result.modifiedCount ?? 0) === 1 ? 'filled' : 'already-set';
  }
}

/**
 * The brand countries port, switching on `DATA_STORE` (`mongo` default,
 * `postgres` fail-closed when `POSTGRES_POOL` is missing).
 */
export const BRAND_COUNTRIES_PORT_PROVIDER: Provider = {
  provide: BrandCountriesPort,
  useFactory: (
    pool?: Pool | null,
    brandModel?: Model<BrandDocument>,
    offerModel?: Model<OfferDocument>,
  ): BrandCountriesPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresBrandCountriesAdapter(pool);
    }
    if (!brandModel || !offerModel) {
      throw new Error(
        'BrandCountriesPort requires Brand and Offer models on MongoDB.',
      );
    }
    return new MongoBrandCountriesAdapter(brandModel, offerModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Brand.name), optional: true },
    { token: getModelToken(Offer.name), optional: true },
  ],
};
