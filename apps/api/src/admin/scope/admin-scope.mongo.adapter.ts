import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import type { AdminRegionRecord } from './admin-geo-scope';
import { AdminRegion } from './admin-region.schema';
import {
  AdminScopePort,
  type AdminRegionRow,
  type AdminScopeAccountRow,
} from './admin-scope.port';
import { PostgresAdminScopeAdapter } from './admin-scope.postgres.adapter';

/**
 * `AdminScopePort` on MongoDB (#6402 Part 18b): the same queries
 * `AdminScopeService` made on the region model and the admin accounts model,
 * call for call. The reads return the query's own promise (no `async`), so
 * the commands reach the wire in the order the service sends them.
 */
@Injectable()
export class MongoAdminScopeAdapter extends AdminScopePort {
  constructor(
    @InjectModel(AdminRegion.name)
    private readonly regionModel: Model<AdminRegion>,
    @InjectModel(UserAdmin.name)
    private readonly userAdminModel: Model<UserAdmin>,
  ) {
    super();
  }

  // `seedDefaultRegion`, run by `onModuleInit` with its retry.
  async seedRegion(region: AdminRegionRecord): Promise<void> {
    await this.regionModel
      .updateOne(
        { slug: region.slug },
        {
          $setOnInsert: {
            slug: region.slug,
            label: region.label,
            countryCodes: [...region.countryCodes],
          },
        },
        { upsert: true },
      )
      .exec();
  }

  // `listRegions`; the fallback to the compiled region stays in the service.
  listRegions(): Promise<AdminRegionRow[]> {
    return this.regionModel.find().sort({ slug: 1 }).lean().exec();
  }

  // `resolveFromRequest`, for a token that carries no scope.
  findStoredAdmin(id: string): Promise<AdminScopeAccountRow | null> {
    return this.userAdminModel.findById(id).lean<AdminScopeAccountRow>().exec();
  }
}

/** The scope port for `AdminScopeModule`'s providers. */
export const ADMIN_SCOPE_PORT_PROVIDER: Provider = {
  provide: AdminScopePort,
  useFactory: (
    pool?: Pool | null,
    regionModel?: Model<AdminRegion>,
    userAdminModel?: Model<UserAdmin>,
  ): AdminScopePort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresAdminScopeAdapter(pool);
    }
    if (!regionModel || !userAdminModel) {
      throw new Error('Models are missing for AdminScopePort');
    }
    return new MongoAdminScopeAdapter(regionModel, userAdminModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(AdminRegion.name), optional: true },
    { token: getModelToken(UserAdmin.name), optional: true },
  ],
};
