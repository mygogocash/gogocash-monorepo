import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, QueryFilter } from 'mongoose';

import {
  mongoCaseInsensitiveRegex,
  mongoEq,
  mongoFilter,
} from 'src/common/mongo-query';

import {
  CatalogProductsPort,
  type AdminProductsQuery,
  type CatalogProductRow,
  type PublishedProductQuery,
  type PublishedProductsQuery,
} from './catalog-products.port';
import { CatalogProduct } from './schemas/catalog-product.schema';

/**
 * `CatalogProductsPort` on MongoDB, the `catalog_products` collection (#6464
 * Part K2): each query is the one `CatalogService` sent before the move, with
 * the same filter, sort, limit, `.lean()` and `.exec()`. Every read is lean,
 * so a row is the stored document as it is.
 */
@Injectable()
export class MongoCatalogProductsAdapter extends CatalogProductsPort {
  constructor(
    @InjectModel(CatalogProduct.name)
    private readonly productModel: Model<CatalogProduct>,
  ) {
    super();
  }

  async listPublished(
    query: PublishedProductsQuery,
  ): Promise<CatalogProductRow[]> {
    const filter = this.publishedProductFilter(query.now);
    if (query.shopSlug !== undefined)
      filter.shop_slug = mongoEq(query.shopSlug);
    if (query.search !== undefined) {
      filter.title = mongoCaseInsensitiveRegex(query.search);
    }

    return (await this.productModel
      .find(mongoFilter(filter))
      .sort({ published_at: -1, createdAt: -1 })
      .limit(query.limit)
      .lean()
      .exec()) as CatalogProductRow[];
  }

  async findPublishedBySlug(
    query: PublishedProductQuery,
  ): Promise<CatalogProductRow | null> {
    return (await this.productModel
      .findOne(
        mongoFilter(
          this.publishedProductFilter(query.now, {
            slug: mongoEq(query.slug),
          }),
        ),
      )
      .lean()
      .exec()) as CatalogProductRow | null;
  }

  async listForAdmin(query: AdminProductsQuery): Promise<CatalogProductRow[]> {
    const filter: QueryFilter<CatalogProduct> = {};
    if (query.shopSlug !== undefined)
      filter.shop_slug = mongoEq(query.shopSlug);
    if (query.search !== undefined) {
      filter.title = mongoCaseInsensitiveRegex(query.search);
    }
    if (query.brandIds !== undefined) {
      filter.brand_id = { $in: [...query.brandIds] };
    }
    return (await this.productModel
      .find(mongoFilter(filter))
      .sort({ updatedAt: -1 })
      .limit(query.limit)
      .lean()
      .exec()) as CatalogProductRow[];
  }

  /** Published, and inside its schedule at `now` (moved from CatalogService). */
  private publishedProductFilter(
    now: Date,
    filter: QueryFilter<CatalogProduct> = {},
  ): QueryFilter<CatalogProduct> {
    return {
      ...filter,
      status: 'published',
      $and: [
        {
          $or: [
            { scheduled_start_at: { $exists: false } },
            { scheduled_start_at: { $lte: now } },
          ],
        },
        {
          $or: [
            { scheduled_end_at: { $exists: false } },
            { scheduled_end_at: { $gte: now } },
          ],
        },
      ],
    };
  }
}

/** Registers the MongoDB adapter as `CatalogProductsPort`. */
export const CATALOG_PRODUCTS_PORT_PROVIDER: Provider = {
  provide: CatalogProductsPort,
  useClass: MongoCatalogProductsAdapter,
};
