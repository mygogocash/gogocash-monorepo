import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from 'src/admin/summary/admin-v2-summary';

import { sameCategoryNameFilter } from './category-terms';
import { activeCategoryFilter } from './offer-category-filters';
import { plainRows } from './offer-plain-rows';
import {
  OfferCategoryReadPort,
  type OfferCategoryRow,
  type OfferCategorySummaryRow,
} from './offer-category-read.port';
import { Category } from './schemas/category.schema';

/** #4968: the shop detail's terms category read; a slow read names none. */
const TERMS_CATEGORY_READ_MAX_TIME_MS = 2_000;

/**
 * `OfferCategoryReadPort` on MongoDB (#6463 Part 9). The reads are the ones
 * `OfferService` sent before the move: the same filter, select, time bound
 * and `lean` read, and the same use of `.exec()` (the list and the by-name
 * read await the query, the summary read calls `.exec()`). A store error is
 * rethrown.
 *
 * Categories belong to the policy module (#6462). This adapter only reads
 * them, so it is the offer module's named exception for that collection.
 */
@Injectable()
export class MongoOfferCategoryReadAdapter extends OfferCategoryReadPort {
  constructor(
    @InjectModel(Category.name) private readonly categoryModel: Model<Category>,
  ) {
    super();
  }

  async findActive(search: string): Promise<OfferCategoryRow[]> {
    const rows = await this.categoryModel
      .find(activeCategoryFilter(search) as never)
      .lean();
    return plainRows(rows) as OfferCategoryRow[];
  }

  async findActiveForSummary(
    search: string,
  ): Promise<OfferCategorySummaryRow[]> {
    const rows = await this.categoryModel
      .find(activeCategoryFilter(search) as never)
      .select('_id name sort_order createdAt')
      .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
      .lean()
      .exec();
    return plainRows(rows) as OfferCategorySummaryRow[];
  }

  async findActiveByName(name: string): Promise<OfferCategorySummaryRow[]> {
    const rows = await this.categoryModel
      .find({
        ...activeCategoryFilter(''),
        name: sameCategoryNameFilter(name),
      } as never)
      .select('_id name sort_order createdAt')
      .maxTimeMS(TERMS_CATEGORY_READ_MAX_TIME_MS)
      .lean();
    return plainRows(rows) as OfferCategorySummaryRow[];
  }
}

/** The category read port, on MongoDB, for OfferModule's providers. */
export const OFFER_CATEGORY_READ_PORT_PROVIDER: Provider = {
  provide: OfferCategoryReadPort,
  useClass: MongoOfferCategoryReadAdapter,
};
