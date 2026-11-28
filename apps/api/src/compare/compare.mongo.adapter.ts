import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { findBrandTokenOffer } from 'src/golink/golink.mongo.adapter';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { Offer } from 'src/offer/schemas/offer.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  ComparePort,
  type CompareFeeRow,
  type CompareOfferRow,
} from './compare.port';

// The rate is the member rate. The partner's commissions are not selected.
const COMPARE_OFFER_SELECT =
  '_id offer_id merchant_id source offer_name offer_name_display lookup_value commission_store product_type max_cap upsize_max_cap upsize_start_date upsize_end_date upsize_start_time upsize_end_time competitor_rates';

/**
 * `ComparePort` on MongoDB (#6397 Part 1). The fee read is the unprojected
 * `findOne().lean()` rank sent before the move. Offer reads are the by-id
 * filter and the shared brand matcher, with the same select. A store error
 * is rethrown.
 */
@Injectable()
export class MongoCompareAdapter extends ComparePort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(FeeRate.name) private readonly feeRateModel: Model<FeeRate>,
  ) {
    super();
  }

  async readFee(): Promise<CompareFeeRow | null> {
    const row = await this.feeRateModel.findOne().lean();
    return (row as unknown as CompareFeeRow | null) ?? null;
  }

  async findOfferById(shopId: string): Promise<CompareOfferRow | null> {
    const row = await this.offerModel
      .findOne({
        _id: shopId,
        ...ACTIVE_OFFER_FILTER,
      } as never)
      .select(COMPARE_OFFER_SELECT)
      .lean();
    return (row as CompareOfferRow | null) ?? null;
  }

  findBrandTokenOffer(
    brandToken: string,
    country: string,
  ): Promise<CompareOfferRow | null> {
    return findBrandTokenOffer<CompareOfferRow>(this.offerModel, {
      brandToken,
      country,
      select: COMPARE_OFFER_SELECT,
    });
  }
}

/** The compare port, on MongoDB, for the compare module's providers. */
export const COMPARE_PORT_PROVIDER: Provider = {
  provide: ComparePort,
  useClass: MongoCompareAdapter,
};
