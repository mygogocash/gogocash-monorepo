import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import type { AdminRegionRecord } from './admin-geo-scope';
import { AdminRegion } from './admin-region.schema';
import {
  AdminScopePort,
  type AdminRegionRow,
  type AdminScopeAccountRow,
} from './admin-scope.port';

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

/** The scope port for `AdminScopeModule`'s providers: the MongoDB adapter. */
export const ADMIN_SCOPE_PORT_PROVIDER: Provider = {
  provide: AdminScopePort,
  useClass: MongoAdminScopeAdapter,
};
