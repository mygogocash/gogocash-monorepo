import mongoose from 'mongoose';
import {
  BadRequestException,
  Injectable,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { ADMIN_V2_UNKNOWN_CATEGORY_MESSAGE } from '@gogocash/contracts';

import { Category } from 'src/offer/schemas/category.schema';
import {
  brandCategoriesToLookUp,
  resolveBrandCategories,
  type ListedBrandCategory,
} from './brand-categories';

const CATEGORY_LIST_UNAVAILABLE =
  'The category list cannot be read right now. Try again.';

/**
 * #4365 (BE-26): the categories Create brand and the brand save store, kept
 * out of the founder-locked `brand.service.ts`, which calls it in its three
 * write paths. A category the brand already has is kept as stored; every
 * other one must be on the category list, else 400 "Pick a category from the
 * list." before anything is written.
 *
 * The category model is optional so `BrandService` specs that build the
 * service without it keep working: a write that needs the list then fails
 * closed (503), as it does when the list cannot be read.
 */
@Injectable()
export class BrandCategoryResolver {
  constructor(
    @Optional()
    @InjectModel(Category.name)
    private readonly categoryModel?: Model<Category>,
  ) {}

  /** `undefined` (not sent) leaves the brand's categories alone. */
  async resolveForWrite(
    sent: readonly string[] | undefined,
    kept: readonly string[] = [],
  ): Promise<string[] | undefined> {
    if (sent === undefined) return undefined;
    const listed =
      brandCategoriesToLookUp(sent, kept).length > 0
        ? await this.listedCategories()
        : [];
    const categories = resolveBrandCategories(sent, listed, kept);
    if (!categories) {
      throw new BadRequestException(ADMIN_V2_UNKNOWN_CATEGORY_MESSAGE);
    }
    return categories;
  }

  /**
   * The admin category list's rows: active, or legacy without a lifecycle.
   * A missing model, a slow read or a failed one is 503, never a 500.
   */
  private async listedCategories(): Promise<ListedBrandCategory[]> {
    if (!this.categoryModel) {
      throw new ServiceUnavailableException(CATEGORY_LIST_UNAVAILABLE);
    }
    let rows: Array<{ _id: unknown; name?: unknown }>;
    try {
      rows = (await this.categoryModel
        .find({
          $or: [
            { lifecycle_status: 'active' },
            { lifecycle_status: mongoose.trusted({ $exists: false }) },
          ],
        })
        .select('_id name')
        .maxTimeMS(5_000)
        .lean()
        .exec()) as Array<{ _id: unknown; name?: unknown }>;
    } catch {
      throw new ServiceUnavailableException(CATEGORY_LIST_UNAVAILABLE);
    }
    return rows.flatMap((row) =>
      typeof row.name === 'string' && row.name.trim()
        ? [{ _id: row._id, name: row.name.trim() }]
        : [],
    );
  }
}
