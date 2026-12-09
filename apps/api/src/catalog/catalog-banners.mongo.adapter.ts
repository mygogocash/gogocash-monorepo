import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel, getModelToken } from '@nestjs/mongoose';
import type { Model, QueryFilter, Types } from 'mongoose';
import type { Pool } from 'pg';

import { mongoFilter, mongoSetUpdate } from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import {
  CatalogBannersPort,
  type AdminBannersQuery,
  type CatalogBannerChanges,
  type CatalogBannerRow,
  type NewCatalogBanner,
  type PublishedBannersQuery,
} from './catalog-banners.port';
import { PostgresCatalogBannersAdapter } from './catalog-banners.postgres.adapter';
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

/** Registers `CatalogBannersPort` on MongoDB or PostgreSQL based on `DATA_STORE`. */
export const CATALOG_BANNERS_PORT_PROVIDER: Provider = {
  provide: CatalogBannersPort,
  useFactory: (
    pool: Pool | null | undefined,
    bannerModel?: Model<CatalogBanner>,
  ): CatalogBannersPort => {
    if (resolveDataStoreConfig(process.env).store !== 'postgres') {
      if (!bannerModel) {
        throw new Error(
          'CatalogBanner model is required when DATA_STORE is mongo.',
        );
      }
      return new MongoCatalogBannersAdapter(bannerModel);
    }
    if (!pool) {
      throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
    }
    return new PostgresCatalogBannersAdapter(pool);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(CatalogBanner.name), optional: true },
  ],
};
