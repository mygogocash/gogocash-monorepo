import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, QueryFilter, Types } from 'mongoose';

import { mongoFilter, mongoSetUpdate } from 'src/common/mongo-query';

import {
  CatalogBannersPort,
  type AdminBannersQuery,
  type CatalogBannerChanges,
  type CatalogBannerRow,
  type NewCatalogBanner,
  type PublishedBannersQuery,
} from './catalog-banners.port';
import { CatalogBanner } from './schemas/catalog-banner.schema';

/**
 * `CatalogBannersPort` on MongoDB, the `catalog_banners` collection (#6464
 * Part K1): each query is the one `CatalogService` sent before the move. The
 * reads and the update stay `.lean()`. The create stays a hydrated
 * `create`, so the schema's defaults, setters and validators still apply,
 * and answers the document's `toObject()`; the schema has no nested path,
 * getter, transform or Map, so that is the value the route sent. No index on
 * the collection is unique, so no write meets a duplicate key.
 */
@Injectable()
export class MongoCatalogBannersAdapter extends CatalogBannersPort {
  constructor(
    @InjectModel(CatalogBanner.name)
    private readonly bannerModel: Model<CatalogBanner>,
  ) {
    super();
  }

  async listPublished(
    query: PublishedBannersQuery,
  ): Promise<CatalogBannerRow[]> {
    const { now } = query;
    const filter: QueryFilter<CatalogBanner> = {
      status: 'published',
      $and: [
        {
          $or: [
            { starts_at: { $exists: false } },
            { starts_at: { $lte: now } },
          ],
        },
        { $or: [{ ends_at: { $exists: false } }, { ends_at: { $gte: now } }] },
      ],
    };
    if (query.placement) filter.placement = query.placement;
    if (query.locale) filter.locale = { $in: ['all', query.locale] };

    return (await this.bannerModel
      .find(mongoFilter(filter))
      .sort({ priority: -1, createdAt: -1 })
      .limit(query.limit)
      .lean()
      .exec()) as CatalogBannerRow[];
  }

  async listForAdmin(query: AdminBannersQuery): Promise<CatalogBannerRow[]> {
    const filter: QueryFilter<CatalogBanner> = {};
    if (query.placement) filter.placement = query.placement;
    return (await this.bannerModel
      .find(mongoFilter(filter))
      .sort({ updatedAt: -1 })
      .limit(query.limit)
      .lean()
      .exec()) as CatalogBannerRow[];
  }

  async create(banner: NewCatalogBanner): Promise<CatalogBannerRow> {
    const created = await this.bannerModel.create(banner);
    return created.toObject() as CatalogBannerRow;
  }

  async update(
    id: Types.ObjectId,
    changes: CatalogBannerChanges,
  ): Promise<CatalogBannerRow | null> {
    return (await this.bannerModel
      .findByIdAndUpdate(id, mongoSetUpdate(changes), {
        returnDocument: 'after',
      })
      .lean()
      .exec()) as CatalogBannerRow | null;
  }
}

/** Registers the MongoDB adapter as `CatalogBannersPort`. */
export const CATALOG_BANNERS_PORT_PROVIDER: Provider = {
  provide: CatalogBannersPort,
  useClass: MongoCatalogBannersAdapter,
};
