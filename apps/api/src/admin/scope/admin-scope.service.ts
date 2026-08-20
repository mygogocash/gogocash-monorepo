import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import { AdminRegion } from './admin-region.schema';
import {
  HQ_ACCESS,
  SEA_ADMIN_REGION,
  type AdminGeoAccess,
  type AdminGeoPresentation,
  type AdminRegionRecord,
  presentAdminGeo,
  resolveAccessFromUser,
} from './admin-geo-scope';

type AdminRequestUser = {
  sub?: string;
  scope?: unknown;
};

@Injectable()
export class AdminScopeService implements OnModuleInit {
  constructor(
    @InjectModel(AdminRegion.name)
    private readonly regionModel: Model<AdminRegion>,
    @InjectModel(UserAdmin.name)
    private readonly userAdminModel: Model<UserAdmin>,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.regionModel
      .updateOne(
        { slug: SEA_ADMIN_REGION.slug },
        {
          $setOnInsert: {
            slug: SEA_ADMIN_REGION.slug,
            label: SEA_ADMIN_REGION.label,
            countryCodes: [...SEA_ADMIN_REGION.countryCodes],
          },
        },
        { upsert: true },
      )
      .exec();
  }

  async listRegions(): Promise<AdminRegionRecord[]> {
    const rows = await this.regionModel.find().sort({ slug: 1 }).lean().exec();
    if (rows.length === 0) return [SEA_ADMIN_REGION];
    return rows.map((row) => ({
      slug: row.slug,
      label: row.label,
      countryCodes: [...row.countryCodes],
    }));
  }

  async resolveFromUser(
    user: { scope?: unknown } | null | undefined,
  ): Promise<AdminGeoAccess> {
    const regions = await this.listRegions();
    return resolveAccessFromUser(user, regions);
  }

  async resolveFromRequest(req: {
    user?: AdminRequestUser;
  }): Promise<AdminGeoAccess> {
    const user = req.user;
    if (user?.scope !== undefined) {
      return this.resolveFromUser({ scope: user.scope });
    }
    const id = user?.sub;
    if (!id) return HQ_ACCESS;
    const stored = await this.userAdminModel.findById(id).lean().exec();
    return this.resolveFromUser(stored);
  }

  async presentUser<T>(
    user: T,
  ): Promise<T extends null ? null : T & AdminGeoPresentation> {
    if (!user) return null as never;
    const access = await this.resolveFromUser(user);
    return {
      ...user,
      ...presentAdminGeo(access),
    } as never;
  }
}
