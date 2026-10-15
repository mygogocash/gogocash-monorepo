import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  bootWriteRefusal,
  logBootWriterSkipped,
  skipFencedBootWrite,
} from '../../common/migration-write-fence.boot-writers';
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

/** Backoff between admin_regions seed attempts; length sets the retry budget. */
const SEED_RETRY_DELAYS_MS = [500, 2_000, 5_000] as const;
const SEED_MAX_ATTEMPTS = SEED_RETRY_DELAYS_MS.length + 1;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms).unref?.();
  });
}

@Injectable()
export class AdminScopeService implements OnModuleInit {
  private readonly logger = new Logger(AdminScopeService.name);

  constructor(
    @InjectModel(AdminRegion.name)
    private readonly regionModel: Model<AdminRegion>,
    @InjectModel(UserAdmin.name)
    private readonly userAdminModel: Model<UserAdmin>,
  ) {}

  // Retry the seed instead of dying on the first failure (#2453). A Mongo blip
  // during a deploy window used to fail the whole boot: three preview deploys
  // died here on "buffering timed out after 10000ms" while mongod was down,
  // leaving preview stranded on stale code. The seed is an idempotent upsert,
  // so replaying it is free. A genuinely dead Mongo still fails the boot.
  async onModuleInit(): Promise<void> {
    const writer =
      'admin/scope/admin-scope.service.ts#AdminScopeService.onModuleInit';
    if (skipFencedBootWrite(writer)) return;
    for (let attempt = 1; attempt <= SEED_MAX_ATTEMPTS; attempt += 1) {
      try {
        await this.seedDefaultRegion();
        return;
      } catch (error) {
        // A fence refusal, or a role Mongo refuses on admin_regions, skips the
        // seed: retrying would only repeat the refusal.
        const refusal = bootWriteRefusal(error, writer);
        if (refusal) {
          logBootWriterSkipped(writer, refusal);
          return;
        }
        if (attempt === SEED_MAX_ATTEMPTS) throw error;
        const waitMs = SEED_RETRY_DELAYS_MS[attempt - 1];
        this.logger.warn(
          `admin_regions seed attempt ${attempt}/${SEED_MAX_ATTEMPTS} failed, retrying in ${waitMs}ms: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        await delay(waitMs);
      }
    }
  }

  private async seedDefaultRegion(): Promise<void> {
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
