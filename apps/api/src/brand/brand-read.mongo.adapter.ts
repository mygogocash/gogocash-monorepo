import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { Offer, type OfferDocument } from '../offer/schemas/offer.schema';
import { FeeRate } from '../withdraw/schemas/feeRate.schema';
import {
  BrandReadPort,
  type BrandScopeRow,
  type FeeStructureSystemRow,
  type ProgramCountriesRow,
} from './brand-read.port';
import { brandSlugTakenFilter, shopSlugTakenFilter } from './brand-slug';
import { Brand, type BrandDocument } from './schemas/brand.schema';

/**
 * `BrandReadPort` on MongoDB, the `brands`, `offers` and `feerates`
 * collections (#6464 Part 4): each query is the one `BrandService` sent
 * before the move, with the same filter, projection, `.lean()` and session,
 * and no `.exec()`. Offer belongs to the offer module and FeeRate to the
 * withdraw module; both are read here, in brand's own adapter (#6402
 * question 2, option A).
 */
@Injectable()
export class MongoBrandReadAdapter extends BrandReadPort {
  constructor(
    @InjectModel(Brand.name)
    private readonly brandModel: Model<BrandDocument>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<OfferDocument>,
    @InjectModel(FeeRate.name)
    private readonly feeRateModel: Model<FeeRate>,
  ) {
    super();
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
