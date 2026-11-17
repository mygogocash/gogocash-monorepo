import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type Model, Types } from 'mongoose';

import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from 'src/admin/summary/admin-v2-summary';
import { countryEligibilityClause } from 'src/utils/country';

import { ACTIVE_OFFER_FILTER } from './active-offer-filter';
import { customerLiveOfferClauses } from './customer-live-offer-filter';
import {
  liveBrandsInCategoryFilter,
  termsBrandsOfCategoryFilter,
} from './offer-category-filters';
import {
  OfferCatalogueReadPort,
  type OfferCatalogueRow,
  type OfferCategoryRef,
} from './offer-catalogue-read.port';
import { plainRows } from './offer-plain-rows';
import {
  PUBLIC_OFFER_EXTRA_POINT_SELECT,
  PUBLIC_OFFER_LIST_SELECT,
} from './public-offer-fields';
import { Offer } from './schemas/offer.schema';

/**
 * `OfferCatalogueReadPort` on MongoDB (#6463 Part 9, and Part 11 for the
 * names of a member's links). The reads are the ones `OfferService` sent
 * before the move: the same filters, selects, sorts,
 * time bounds and `lean` reads, and the same use of `.exec()` (the counts call
 * it, the lists await the query). A store error is rethrown.
 */
@Injectable()
export class MongoOfferCatalogueReadAdapter extends OfferCatalogueReadPort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
  ) {
    super();
  }

  async findExtraStoreOffers(): Promise<OfferCatalogueRow[]> {
    // The customer catalogue rule, the same one `findAll` applies, so the
    // cashback guard (#2874) cannot be missed here.
    const filter: Record<string, unknown> = customerLiveOfferClauses();
    filter.extra_store = true;
    const rows = await this.offerModel
      .find(filter as never)
      .select(PUBLIC_OFFER_LIST_SELECT)
      .sort({ extra_store_sort: 1 })
      .lean();
    return plainRows(rows);
  }

  async findClaimBrandOffers(
    country: string | undefined,
  ): Promise<OfferCatalogueRow[]> {
    const filter: Record<string, unknown> = {};
    // Same country clause as browse (#1891) - the claim dropdown is the
    // reachable set, so the two paths cannot drift apart.
    const countryClause = countryEligibilityClause(country);
    if (countryClause) {
      filter.$and = [countryClause];
    }
    const rows = await this.offerModel
      .find(filter as never)
      .select('offer_name_display offer_name disabled status brand_id')
      .sort({ offer_name_display: 1, offer_name: 1 })
      .lean();
    return plainRows(rows);
  }

  async findLiveOffersByIds(
    ids: readonly string[],
  ): Promise<OfferCatalogueRow[]> {
    const rows = await this.offerModel
      .find({
        _id: { $in: ids.map((id) => new Types.ObjectId(id)) },
        ...ACTIVE_OFFER_FILTER,
      } as never)
      .select(PUBLIC_OFFER_LIST_SELECT)
      .lean();
    return plainRows(rows);
  }

  async findLegacyExtraPointOffers(): Promise<OfferCatalogueRow[]> {
    const rows = await this.offerModel
      .find({ extra_point: { $gt: 1 }, ...ACTIVE_OFFER_FILTER } as never)
      .select(PUBLIC_OFFER_EXTRA_POINT_SELECT)
      .sort({ extra_point: -1, offer_name: 1 })
      .lean();
    return plainRows(rows);
  }

  countLiveBrandsInCategory(categoryName: string): Promise<number> {
    return this.offerModel
      .countDocuments(liveBrandsInCategoryFilter(categoryName) as never)
      .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
      .exec();
  }

  countTermsBrandsOfCategory(category: OfferCategoryRef): Promise<number> {
    return this.offerModel
      .countDocuments(termsBrandsOfCategoryFilter(category) as never)
      .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
      .exec();
  }

  async findNamesByProviderOfferIds(
    offerIds: readonly number[],
  ): Promise<OfferCatalogueRow[]> {
    // The member's links read (#6463 Part 11): every offer with one of these
    // provider ids, live or not, and three fields of each.
    const rows = await this.offerModel
      .find({ offer_id: { $in: [...offerIds] } } as never)
      .select('offer_id offer_name source')
      .lean();
    return plainRows(rows);
  }
}

/** The catalogue read port, on MongoDB, for OfferModule's providers. */
export const OFFER_CATALOGUE_READ_PORT_PROVIDER: Provider = {
  provide: OfferCatalogueReadPort,
  useClass: MongoOfferCatalogueReadAdapter,
};
