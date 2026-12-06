import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { ClientSession, Model, QueryFilter, Types } from 'mongoose';

import {
  mongoCaseInsensitiveRegex,
  mongoEq,
  mongoFilter,
  mongoSetUpdate,
} from 'src/common/mongo-query';

import {
  CatalogProductsPort,
  type AdminProductsQuery,
  type CatalogProductRow,
  type NewCatalogProduct,
  type ProductUpdateAtVersion,
  type PublishedProductByIdQuery,
  type PublishedProductQuery,
  type PublishedProductsQuery,
} from './catalog-products.port';
import { CatalogProduct } from './schemas/catalog-product.schema';

/**
 * `CatalogProductsPort` on MongoDB, the `catalog_products` collection (#6464
 * Parts K2, K3, K4 and K6): each query is the one `CatalogService` (and, for
 * `findPublishedById`, `CommerceService`) sent before the move, with the same filter, sort, limit, update, options, `.lean()` and
 * `.exec()`. Every read is lean, so a row is the stored document as it is.
 * The create is hydrated, as it was, so the schema's casts, defaults and
 * timestamps apply, and it answers the created document's `toObject()`,
 * whose keys keep the order the create built (the route answers it).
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

  async findPublishedById(
    query: PublishedProductByIdQuery,
  ): Promise<CatalogProductRow | null> {
    return (await this.productModel
      .findOne(
        mongoFilter(this.publishedProductFilter(query.now, { _id: query.id })),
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

  async create(
    fields: NewCatalogProduct,
    session: ClientSession | null,
  ): Promise<CatalogProductRow> {
    const created = session
      ? (await this.productModel.create([fields], { session }))[0]!
      : await this.productModel.create(fields);
    return created.toObject() as CatalogProductRow;
  }

  async findById(id: Types.ObjectId): Promise<CatalogProductRow | null> {
    return (await this.productModel
      .findById(id)
      .lean()
      .exec()) as CatalogProductRow | null;
  }

  async updateAtVersion(
    update: ProductUpdateAtVersion,
  ): Promise<CatalogProductRow | null> {
    return (await this.productModel
      .findOneAndUpdate(
        mongoFilter({
          _id: update.id,
          ...(update.expectedUpdatedAt
            ? { updatedAt: update.expectedUpdatedAt }
            : {}),
        }),
        mongoSetUpdate(update.set as Record<string, unknown>),
        { returnDocument: 'after' },
      )
      .lean()
      .exec()) as CatalogProductRow | null;
  }

  async isSlugTaken(
    slug: string,
    exceptId?: Types.ObjectId,
    session?: ClientSession,
  ): Promise<boolean> {
    const filter: QueryFilter<CatalogProduct> = { slug: mongoEq(slug) };
    if (exceptId) filter._id = { $ne: exceptId };
    let query = this.productModel.findOne(mongoFilter(filter));
    if (session) query = query.session(session);
    const existing = await query.lean().exec();
    return Boolean(existing);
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
