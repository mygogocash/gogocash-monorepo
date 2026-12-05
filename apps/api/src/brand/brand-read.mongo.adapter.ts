import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { BRAND_PRESENTATION_SELECT } from '../offer/home-feed-parent-gate';
import { MARKET_DEDUPE_BRAND_SELECT } from '../offer/offer-market-dedupe';
import { plainRows } from '../offer/offer-plain-rows';
import { CARD_BRAND_FIELDS } from '../offer/offer-public-cms-read.port';
import { Offer, type OfferDocument } from '../offer/schemas/offer.schema';
import { FeeRate } from '../withdraw/schemas/feeRate.schema';
import {
  BrandReadPort,
  type BrandScopeRow,
  type EnabledBrandNameRow,
  type FeeStructureSystemRow,
  type ProgramCountriesRow,
  type PublicBrandRow,
} from './brand-read.port';
import { brandSlugTakenFilter, shopSlugTakenFilter } from './brand-slug';
import { Brand } from './schemas/brand.schema';

const CARD_BRAND_SELECT = CARD_BRAND_FIELDS.join(' ');

/**
 * MongoDB reads for BrandService guards (#6464 Part 4) and public Offer
 * surfaces (#6464 Part 21). Each query keeps its original filter, projection,
 * lean result, and use of a session or explicit execution.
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
  ) {
    super();
  }

  /**
   * Bridge for callers with only the Brand model, until their modules inject
   * BrandReadPort. The public reads touch neither Offer nor FeeRate.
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
}

/** The brand read port, on MongoDB, for a module's providers. */
export const BRAND_READ_PORT_PROVIDER: Provider = {
  provide: BrandReadPort,
  useClass: MongoBrandReadAdapter,
};
