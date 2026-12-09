import { Injectable, Optional, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Category } from 'src/offer/schemas/category.schema';

import {
  BrandCategoryListPort,
  type BrandCategoryListRow,
} from './brand-category-list.port';

/** #4365: a slow category read fails the save closed (503), never hangs. */
const CATEGORY_LIST_MAX_TIME_MS = 5_000;

/**
 * `BrandCategoryListPort` on MongoDB (#6464 Part 2). The read is the one
 * `BrandCategoryResolver` sent before the move: the same filter, select, time
 * bound, `lean` read and `.exec()`. A store error is rethrown; the resolver
 * turns it into its 503.
 *
 * Category is owned by another module and injected only here (#6402 question
 * 2, option A), so brand needs no named exception for it.
 */
@Injectable()
export class MongoBrandCategoryListAdapter extends BrandCategoryListPort {
  constructor(
    @Optional()
    @InjectModel(Category.name)
    private readonly categoryModel: Model<Category>,
  ) {
    super();
  }

  async findListedCategories(): Promise<BrandCategoryListRow[]> {
    return (await this.categoryModel
      .find({
        $or: [
          { lifecycle_status: 'active' },
          { lifecycle_status: { $exists: false } },
        ],
      })
      .select('_id name')
      .maxTimeMS(CATEGORY_LIST_MAX_TIME_MS)
      .lean()
      .exec()) as BrandCategoryListRow[];
  }
}

/**
 * The brand category list port provider, switching on `DATA_STORE` while
 * keeping the Postgres adapter unloaded on MongoDB boots and failing closed when
 * `POSTGRES_POOL` is missing on Postgres boots.
 */
export const BRAND_CATEGORY_LIST_PORT_PROVIDER: Provider = {
  provide: BrandCategoryListPort,
  useFactory: (
    pool: Pool | null | undefined,
    categoryModel: Model<Category>,
  ): BrandCategoryListPort => {
    if (resolveDataStoreConfig(process.env).store !== 'postgres') {
      return new MongoBrandCategoryListAdapter(categoryModel);
    }
    if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
    const { PostgresBrandCategoryListAdapter } =
      require('./brand-category-list.postgres.adapter') as typeof import('./brand-category-list.postgres.adapter');
    return new PostgresBrandCategoryListAdapter(pool);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Category.name), optional: true },
  ],
};
