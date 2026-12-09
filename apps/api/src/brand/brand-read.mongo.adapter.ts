import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, QueryFilter, Types } from 'mongoose';
import type { Pool } from 'pg';

import { countrySetInClause } from 'src/admin/scope/admin-geo-scope';
import {
  mongoCaseInsensitiveRegex,
  mongoEq,
  mongoFilter,
} from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { ACTIVE_OFFER_FILTER } from '../offer/active-offer-filter';
import { BRAND_PRESENTATION_SELECT } from '../offer/home-feed-parent-gate';
import { MARKET_DEDUPE_BRAND_SELECT } from '../offer/offer-market-dedupe';
import { plainRows } from '../offer/offer-plain-rows';
import { CARD_BRAND_FIELDS } from '../offer/offer-public-cms-read.port';
import { Offer, type OfferDocument } from '../offer/schemas/offer.schema';
import { countryEligibilityClause } from 'src/utils/country';
import { FeeRate } from '../withdraw/schemas/feeRate.schema';
import {
  BrandReadPort,
  type BrandDetailRow,
  type BrandListPage,
  type BrandListPageQuery,
  type BrandListRow,
  type BrandListVariantRow,
  type BrandProgramRow,
  type BrandRouteRow,
  type BrandScopeRow,
  type CatalogBrandRow,
  type CatalogBrandsQuery,
  type EnabledBrandNameRow,
  type FeeStructureSystemRow,
  type ProgramCountriesRow,
  type PublicBrandRow,
  type PublishedShopsQuery,
} from './brand-read.port';
import { brandSlugTakenFilter, shopSlugTakenFilter } from './brand-slug';
import { PostgresBrandReadAdapter } from './brand-read.postgres.adapter';
import { BrandRoute } from './schemas/brand-route.schema';
import { Brand } from './schemas/brand.schema';

const CARD_BRAND_SELECT = CARD_BRAND_FIELDS.join(' ');

/** The program fields the admin brand list embeds (#6464 Part 6). */
const BRAND_LIST_VARIANT_SELECT =
  '_id brand_id offer_name offer_name_display countries currency commission_store disabled tracking_link logo logo_circle banner extra_store';

/**
 * MongoDB reads for BrandService guards (#6464 Part 4), the admin brand list
 * (#6464 Part 6), the admin brand detail and the public variant resolver
 * (#6464 Part 7), public Offer surfaces (#6464 Part 21) and CatalogService's
 * shop and brand reads (#6464 Parts K4 and K5). Each query keeps its
 * original filter, projection, sort, limit, lean result, and use of a
 * session or explicit execution.
 */
@Injectable()
export class MongoBrandReadAdapter extends BrandReadPort {
  constructor(
    @InjectModel(Brand.name)
    private readonly brandModel: Model<Brand>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<OfferDocument>,
    @InjectModel(FeeRate.name)
    private readonly feeRateModel: Model<FeeRate>,
    @InjectModel(BrandRoute.name)
    private readonly brandRouteModel: Model<BrandRoute>,
  ) {
    super();
  }

  /**
   * Bridge for callers with only the Brand model, until their modules inject
   * BrandReadPort. The public reads touch neither Offer, FeeRate nor
   * BrandRoute.
   */
  static forPublicReads(
    brandModel: Model<Brand>,
  ): Pick<
    BrandReadPort,
    | 'findEnabledBrandNames'
    | 'findMarketDedupeBrands'
    | 'findHomeFeedBrands'
    | 'findCardBrands'
  > {
    return new MongoBrandReadAdapter(
      brandModel,
      undefined as never,
      undefined as never,
      undefined as never,
    );
  }

  async findEnabledBrandNames(
    ids: readonly string[],
  ): Promise<readonly EnabledBrandNameRow[]> {
    const rows: unknown = await this.brandModel
      .find({ _id: { $in: [...ids] }, disabled: { $ne: true } })
      .select('brand_name')
      .lean();
    const list = Array.isArray(rows) ? rows : [];
    const names: EnabledBrandNameRow[] = [];
    for (const row of list) {
      const record = row as { _id?: unknown; brand_name?: unknown };
      if (!record._id) continue;
      names.push({ id: String(record._id), brand_name: record.brand_name });
    }
    return names;
  }

  async findMarketDedupeBrands(
    ids: readonly string[],
  ): Promise<PublicBrandRow[]> {
    const rows = await this.brandModel
      .find({ _id: { $in: [...ids] }, disabled: { $ne: true } })
      .select(MARKET_DEDUPE_BRAND_SELECT)
      .lean();
    return plainRows(rows);
  }

  async findHomeFeedBrands(ids: readonly string[]): Promise<PublicBrandRow[]> {
    if (ids.length === 0) return [];
    const rows = await this.brandModel
      .find({ _id: { $in: [...ids] }, disabled: { $ne: true } })
      .select(BRAND_PRESENTATION_SELECT)
      .lean()
      .exec();
    return plainRows(rows);
  }

  async findCardBrands(ids: readonly string[]): Promise<PublicBrandRow[]> {
    const rows = await this.brandModel
      .find({ _id: { $in: [...ids] }, disabled: { $ne: true } })
      .select(CARD_BRAND_SELECT)
      .lean();
    return plainRows(rows);
  }

  async findFeeStructureSystem(): Promise<FeeStructureSystemRow | null> {
    return (await this.feeRateModel
      .findOne()
      .select('system')
      .lean()) as FeeStructureSystemRow | null;
  }

  async findBrandForScopeCheck(
    brandId: Types.ObjectId,
  ): Promise<BrandScopeRow | null> {
    return (await this.brandModel
      .findById(brandId)
      .lean()) as BrandScopeRow | null;
  }

  async listProgramCountries(
    brandId: Types.ObjectId,
  ): Promise<ProgramCountriesRow[]> {
    return (await this.offerModel
      .find({ brand_id: brandId })
      .select('countries_iso countries')
      .lean()) as ProgramCountriesRow[];
  }

  async isBrandSlugTaken(
    slug: string,
    exceptBrandId?: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<boolean> {
    let query = this.brandModel.findOne(
      brandSlugTakenFilter(slug, exceptBrandId),
    );
    if (tx) query = query.session(mongoSessionOf(tx));
    const existing = await query.lean();
    return Boolean(existing);
  }

  async isShopSlugTaken(
    slug: string,
    exceptBrandId?: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<boolean> {
    let query = this.brandModel.findOne(
      shopSlugTakenFilter(slug, exceptBrandId),
    );
    if (tx) query = query.session(mongoSessionOf(tx));
    const existing = await query.lean();
    return Boolean(existing);
  }

  async listBrandIdsWithPrograms(): Promise<Types.ObjectId[]> {
    return (await this.offerModel.distinct('brand_id', {
      brand_id: { $exists: true, $ne: null },
    })) as Types.ObjectId[];
  }

  async listBrandIdsWithProgramsInCountry(
    country: string,
  ): Promise<Types.ObjectId[]> {
    const countryClause = countryEligibilityClause(country);
    if (!countryClause) {
      throw new Error('listBrandIdsWithProgramsInCountry: a blank country');
    }
    return (await this.offerModel.distinct(
      'brand_id',
      countryClause,
    )) as Types.ObjectId[];
  }

  async listBrandIdsWithProgramsInCountrySet(
    countrySet: readonly string[],
  ): Promise<Types.ObjectId[]> {
    const scopeClause = countrySetInClause(countrySet);
    return scopeClause
      ? ((await this.offerModel.distinct(
          'brand_id',
          scopeClause,
        )) as Types.ObjectId[])
      : [];
  }

  async listBrandPage(query: BrandListPageQuery): Promise<BrandListPage> {
    const filter: QueryFilter<Brand> = { disabled: false };
    if (query.search !== undefined) {
      filter.brand_name = mongoCaseInsensitiveRegex(query.search);
    }
    if (query.isGlobal !== undefined) filter.is_global = query.isGlobal;
    if (query.ids !== undefined) {
      filter._id =
        'only' in query.ids
          ? { $in: [...query.ids.only] }
          : { $nin: [...query.ids.except] };
    }
    if (query.defaultCountry !== undefined) {
      filter.default_country = query.defaultCountry;
    }
    if (query.globalOrIds !== undefined) {
      filter.$or = [
        { is_global: true },
        ...(query.globalOrIds.length > 0
          ? [{ _id: { $in: [...query.globalOrIds] } }]
          : []),
      ];
    }

    const [rows, total] = await Promise.all([
      this.brandModel
        .find(filter)
        .sort({ brand_name: 1 })
        .skip(query.skip)
        .limit(query.limit)
        .lean(),
      this.brandModel.countDocuments(filter),
    ]);
    return { rows: rows as BrandListRow[], total };
  }

  async listBrandListVariants(
    brandIds: readonly Types.ObjectId[],
    country?: string,
  ): Promise<BrandListVariantRow[]> {
    const variantFilter: QueryFilter<Offer> = {
      brand_id: { $in: [...brandIds] },
    };
    const countryClause = countryEligibilityClause(country);
    if (countryClause) {
      variantFilter.$and = [countryClause];
    }
    return (await this.offerModel
      .find(variantFilter)
      .select(BRAND_LIST_VARIANT_SELECT)
      .lean()) as BrandListVariantRow[];
  }

  async listPublishedShops(
    query: PublishedShopsQuery,
  ): Promise<CatalogBrandRow[]> {
    const filter: QueryFilter<Brand> = {
      disabled: false,
      shop_visible: true,
      shop_status: 'published',
    };
    if (query.search !== undefined) {
      filter.brand_name = mongoCaseInsensitiveRegex(query.search);
    }
    return (await this.brandModel
      .find(mongoFilter(filter))
      .sort({ brand_name: 1 })
      .limit(query.limit)
      .lean()
      .exec()) as CatalogBrandRow[];
  }

  async listCatalogBrands(
    query: CatalogBrandsQuery,
  ): Promise<CatalogBrandRow[]> {
    const filter: QueryFilter<Brand> = { disabled: false };
    if (query.search !== undefined) {
      filter.brand_name = mongoCaseInsensitiveRegex(query.search);
    }
    if (query.shopsOnly) {
      filter.shop_slug = { $gt: '' };
    }
    if (query.scopeBrandIds !== undefined) {
      filter.$or = [
        { is_global: true },
        { _id: { $in: [...query.scopeBrandIds] } },
      ];
    }
    return (await this.brandModel
      .find(mongoFilter(filter))
      .sort({ updatedAt: -1, brand_name: 1 })
      .limit(query.limit)
      .lean()
      .exec()) as CatalogBrandRow[];
  }

  async hasShopSlugHolder(
    slug: string,
    exceptBrandId?: Types.ObjectId,
  ): Promise<boolean> {
    const filter: QueryFilter<Brand> = { shop_slug: mongoEq(slug) };
    if (exceptBrandId) filter._id = { $ne: exceptBrandId };
    const existing = await this.brandModel
      .findOne(mongoFilter(filter))
      .select('_id')
      .lean()
      .exec();
    return Boolean(existing);
  }

  async isEnabledBrand(
    brandId: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<boolean> {
    let query = this.brandModel.exists(
      mongoFilter({ _id: brandId, disabled: false }),
    );
    if (tx) query = query.session(mongoSessionOf(tx));
    return Boolean(await query);
  }

  async listBrandIdsWithProgramsIn(
    countries: readonly string[],
  ): Promise<Types.ObjectId[]> {
    // A list is never HQ's 'all', so the clause is never null; an empty
    // list reads as "no program".
    const scopeClause = countrySetInClause(countries)!;
    const eligible = await this.offerModel.distinct('brand_id', scopeClause);
    return eligible.filter((id): id is Types.ObjectId => Boolean(id));
  }

  async findCatalogBrand(
    brandId: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<CatalogBrandRow | null> {
    let query = this.brandModel.findById(brandId);
    if (tx) query = query.session(mongoSessionOf(tx));
    return (await query.lean().exec()) as CatalogBrandRow | null;
  }

  async listCatalogProgramCountries(
    brandId: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<ProgramCountriesRow[]> {
    let query = this.offerModel
      .find({ brand_id: brandId })
      .select('countries_iso countries');
    if (tx) query = query.session(mongoSessionOf(tx));
    return (await query.lean().exec()) as ProgramCountriesRow[];
  }

  async isShopSlugHeldByOtherBrand(
    slug: string,
    brandId: Types.ObjectId,
  ): Promise<boolean> {
    const existing = await this.brandModel
      .findOne(
        mongoFilter({
          shop_slug: mongoEq(slug),
          _id: { $ne: brandId },
        }),
      )
      .lean()
      .exec();
    return Boolean(existing);
  }

  async findBrandDetail(
    brandId: Types.ObjectId,
  ): Promise<BrandDetailRow | null> {
    return (await this.brandModel
      .findById(brandId)
      .lean()) as BrandDetailRow | null;
  }

  async listBrandPrograms(brandId: Types.ObjectId): Promise<BrandProgramRow[]> {
    return (await this.offerModel
      .find({ brand_id: brandId })
      .lean()) as BrandProgramRow[];
  }

  async listBrandRoutes(brandId: Types.ObjectId): Promise<BrandRouteRow[]> {
    return (await this.brandRouteModel
      .find({ brand_id: brandId })
      .sort({ country: 1, priority: 1, createdAt: 1 })
      .lean()) as BrandRouteRow[];
  }

  async findEnabledBrandBySlug(slug: string): Promise<BrandDetailRow | null> {
    return (await this.brandModel
      .findOne({
        disabled: false,
        $or: [{ brand_slug: slug }, { former_slugs: slug }],
      })
      .lean()) as BrandDetailRow | null;
  }

  async listLiveBrandPrograms(
    brandId: Types.ObjectId,
  ): Promise<BrandProgramRow[]> {
    return (await this.offerModel
      .find({
        brand_id: brandId,
        ...ACTIVE_OFFER_FILTER,
      })
      .lean()) as BrandProgramRow[];
  }

  async listEnabledBrandRoutes(
    brandId: Types.ObjectId,
  ): Promise<BrandRouteRow[]> {
    return (await this.brandRouteModel
      .find({ brand_id: brandId, enabled: true })
      .sort({ priority: 1, createdAt: 1 })
      .lean()) as BrandRouteRow[];
  }

  async listLiveBrandProgramsByIds(
    brandId: Types.ObjectId,
    programIds: readonly Types.ObjectId[],
  ): Promise<BrandProgramRow[]> {
    return (await this.offerModel
      .find({
        _id: { $in: [...programIds] },
        brand_id: brandId,
        ...ACTIVE_OFFER_FILTER,
      })
      .lean()) as BrandProgramRow[];
  }
}

/**
 * The brand read port, switching on `DATA_STORE` (`mongo` default,
 * `postgres` fail-closed when `POSTGRES_POOL` is missing).
 */
export const BRAND_READ_PORT_PROVIDER: Provider = {
  provide: BrandReadPort,
  useFactory: (
    pool?: Pool | null,
    brandModel?: Model<Brand>,
    offerModel?: Model<OfferDocument>,
    feeRateModel?: Model<FeeRate>,
    brandRouteModel?: Model<BrandRoute>,
  ): BrandReadPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresBrandReadAdapter(pool);
    }
    if (!brandModel || !offerModel || !feeRateModel || !brandRouteModel) {
      throw new Error(
        'BrandReadPort requires Brand, Offer, FeeRate, and BrandRoute models on MongoDB.',
      );
    }
    return new MongoBrandReadAdapter(
      brandModel,
      offerModel,
      feeRateModel,
      brandRouteModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Brand.name), optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(FeeRate.name), optional: true },
    { token: getModelToken(BrandRoute.name), optional: true },
  ],
};
