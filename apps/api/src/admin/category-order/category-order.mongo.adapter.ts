import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { Category } from 'src/offer/schemas/category.schema';

import {
  CategoryOrderPort,
  type ActiveCategoryRow,
} from './category-order.port';

/**
 * The read's filter, as the service held it before the move: the same filter
 * as `activeCategoryFilter('')` (`offer/offer-category-filters.ts`), kept as
 * one object here as it was there.
 */
const ACTIVE_CATEGORY_FILTER: Record<string, unknown> = {
  $or: [
    { lifecycle_status: 'active' },
    { lifecycle_status: { $exists: false } },
  ],
};

/**
 * `CategoryOrderPort` on MongoDB (#6402 Part 26). Each method sends the call
 * `CategoryOrderService` sent before the move, call for call: the same model
 * method, filter, projection and update, no options, the same lean read and
 * `.exec()`. The read answers the lean rows with the id as text in its place.
 * The write hands each id to Mongoose as the text it is, as the service did:
 * the schema's ObjectId `_id` casts it back, so the command is the same.
 * Category is owned by the offer module and injected only here (#6402
 * question 2, option A). Nothing here catches: a store error reaches the
 * service as the model threw it.
 */
@Injectable()
export class MongoCategoryOrderAdapter extends CategoryOrderPort {
  constructor(
    @InjectModel(Category.name)
    private readonly categoryModel: Model<Category>,
  ) {
    super();
  }

  async activeCategories(): Promise<ActiveCategoryRow[]> {
    const active = await this.categoryModel
      .find(ACTIVE_CATEGORY_FILTER)
      .select('_id sort_order')
      .lean()
      .exec();
    return active.map((row) => ({ ...row, _id: String(row._id) }));
  }

  async setPositions(ids: readonly string[]): Promise<void> {
    const ops = ids.map((id, i) => ({
      updateOne: {
        filter: { _id: id },
        update: { $set: { sort_order: i } },
      },
    }));
    await this.categoryModel.bulkWrite(ops);
  }
}

export const CATEGORY_ORDER_PORT_PROVIDER: Provider = {
  provide: CategoryOrderPort,
  useClass: MongoCategoryOrderAdapter,
};
