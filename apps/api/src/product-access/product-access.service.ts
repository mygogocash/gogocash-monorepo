import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import type { AdminActor } from '../admin/activity/admin-activity.actor';
import { isCompareEnabled } from '../compare/compare-enabled';
import { parseSpendAllowlist } from '../spend/spend-allowlist';
import { User } from '../user/schemas/user.schema';

import {
  canUseProduct,
  isProductAccessMode,
  isProductAccessProduct,
  resolveProductAccessSnapshot,
  type ProductAccessMode,
  type ProductAccessProduct,
} from './can-use-product';
import {
  ProductAccessGrant,
  type ProductAccessGrantDocument,
} from './schemas/product-access-grant.schema';
import {
  ProductAccess,
  type ProductAccessDocument,
} from './schemas/product-access.schema';

const PRODUCT_ACCESS_SEED_ACTOR = 'seed:product-access';
const PRODUCT_ACCESS_ENV_MIGRATION_ACTOR = 'seed:spend-env-allowlist';

@Injectable()
export class ProductAccessService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ProductAccessService.name);

  constructor(
    @InjectModel(ProductAccess.name)
    private readonly accessModel: Model<ProductAccessDocument>,
    @InjectModel(ProductAccessGrant.name)
    private readonly grantModel: Model<ProductAccessGrantDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
  ) {}

  onApplicationBootstrap(): void {
    void this.ensureDefaults();
  }

  async ensureDefaults(): Promise<void> {
    try {
      await this.ensureCompareOff();
      await this.ensureSpendFromEnvOrOff();
      await Promise.all([
        this.accessModel.createIndexes(),
        this.grantModel.createIndexes(),
      ]);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`product_access_seed_skipped: ${message}`);
    }
  }

  async canUse(
    product: ProductAccessProduct,
    userId: string | null | undefined,
    options: { allowGuestWhenEveryone?: boolean } = {},
  ): Promise<boolean> {
    const snapshot = await this.snapshot(product);
    return canUseProduct(snapshot, userId, options);
  }

  async snapshot(product: ProductAccessProduct) {
    const [row, grants] = await Promise.all([
      this.accessModel.findOne({ product }).lean(),
      this.grantModel.find({ product }).select({ user_id: 1 }).lean(),
    ]);
    return resolveProductAccessSnapshot(
      row,
      grants.map((grant) => String(grant.user_id)),
    );
  }

  async getAdminView(): Promise<{
    spend: { product: 'spend'; mode: ProductAccessMode; grant_count: number };
    compare: {
      product: 'compare';
      mode: ProductAccessMode;
      grant_count: number;
      api_brake_on: boolean;
    };
  }> {
    const [spend, compare, spendCount, compareCount] = await Promise.all([
      this.snapshot('spend'),
      this.snapshot('compare'),
      this.grantModel.countDocuments({ product: 'spend' }),
      this.grantModel.countDocuments({ product: 'compare' }),
    ]);
    return {
      spend: {
        product: 'spend',
        mode: spend.mode,
        grant_count: spendCount,
      },
      compare: {
        product: 'compare',
        mode: compare.mode,
        grant_count: compareCount,
        api_brake_on: isCompareEnabled(),
      },
    };
  }

  async setMode(
    product: string,
    mode: string,
    actor: AdminActor,
  ): Promise<{ product: ProductAccessProduct; mode: ProductAccessMode }> {
    const named = this.requireProduct(product);
    if (!isProductAccessMode(mode)) {
      throw new BadRequestException({ code: 'BAD_MODE' });
    }
    await this.accessModel.findOneAndUpdate(
      { product: named },
      {
        $set: { mode, updated_by: actor.id },
        $setOnInsert: { product: named },
      },
      { upsert: true, returnDocument: 'after' },
    );
    return { product: named, mode };
  }

  async listGrants(
    product: string,
    query = '',
  ): Promise<{
    grants: Array<{
      user_id: string;
      email: string | null;
      phone: string | null;
      granted_by: string;
      granted_at: Date | null;
    }>;
  }> {
    const named = this.requireProduct(product);
    const rows = await this.grantModel
      .find({ product: named })
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();
    const users = await this.userModel
      .find({ _id: { $in: rows.map((row) => row.user_id) } })
      .select({ email: 1, verified_phone_e164: 1 })
      .lean();
    const byId = new Map(users.map((user) => [String(user._id), user]));
    const needle = query.trim().toLowerCase();
    const grants = rows.map((row) => {
      const user = byId.get(String(row.user_id));
      const createdAt = (row as { createdAt?: Date }).createdAt;
      return {
        user_id: String(row.user_id),
        email: typeof user?.email === 'string' ? user.email : null,
        phone:
          typeof user?.verified_phone_e164 === 'string'
            ? user.verified_phone_e164
            : null,
        granted_by: row.granted_by,
        granted_at: createdAt instanceof Date ? createdAt : null,
      };
    });
    if (!needle) return { grants };
    return {
      grants: grants.filter(
        (grant) =>
          grant.user_id.includes(needle) ||
          (grant.email ?? '').toLowerCase().includes(needle) ||
          (grant.phone ?? '').toLowerCase().includes(needle),
      ),
    };
  }

  async addGrant(
    product: string,
    userId: string,
    actor: AdminActor,
  ): Promise<{ user_id: string; product: ProductAccessProduct }> {
    const named = this.requireProduct(product);
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException({ code: 'BAD_USER_ID' });
    }
    const userOid = new Types.ObjectId(userId);
    const user = await this.userModel.exists({ _id: userOid });
    if (!user) {
      throw new NotFoundException({ code: 'USER_NOT_FOUND' });
    }
    await this.grantModel.updateOne(
      { product: named, user_id: userOid },
      {
        $setOnInsert: {
          product: named,
          user_id: userOid,
          granted_by: actor.id,
        },
      },
      { upsert: true },
    );
    return { product: named, user_id: String(userOid) };
  }

  async removeGrant(product: string, userId: string): Promise<void> {
    const named = this.requireProduct(product);
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException({ code: 'BAD_USER_ID' });
    }
    await this.grantModel.deleteOne({
      product: named,
      user_id: new Types.ObjectId(userId),
    });
  }

  async purgeForUser(userId: Types.ObjectId): Promise<void> {
    await this.grantModel.deleteMany({ user_id: userId });
  }

  async me(userId: string | null | undefined): Promise<{
    spend: boolean;
    compare: boolean;
  }> {
    const [spend, compare] = await Promise.all([
      this.canUse('spend', userId),
      this.canUse('compare', userId, { allowGuestWhenEveryone: true }),
    ]);
    return { spend, compare };
  }

  /**
   * The country stored on a member, or null when none is stored. Spend and
   * Compare judge the per-country switch with it (#4921); `toMarket` turns
   * null into Thailand there. A subject that is not a user id is not looked
   * up, so it cannot raise a cast error.
   */
  async memberCountry(userId: string): Promise<string | null> {
    const id = userId.trim();
    if (!/^[a-f0-9]{24}$/i.test(id)) return null;
    const row = (await this.userModel
      .findById(id)
      .select({ country: 1 })
      .lean()) as { country?: unknown } | null;
    const country = row?.country;
    return typeof country === 'string' && country.trim() ? country : null;
  }

  private requireProduct(product: string): ProductAccessProduct {
    const named = product.trim().toLowerCase();
    if (!isProductAccessProduct(named)) {
      throw new NotFoundException({ code: 'UNKNOWN_PRODUCT' });
    }
    return named;
  }

  private async ensureCompareOff(): Promise<void> {
    await this.accessModel.updateOne(
      { product: 'compare' },
      {
        $setOnInsert: {
          product: 'compare',
          mode: 'off',
          updated_by: PRODUCT_ACCESS_SEED_ACTOR,
        },
      },
      { upsert: true },
    );
  }

  private async ensureSpendFromEnvOrOff(): Promise<void> {
    const existing = await this.accessModel
      .findOne({ product: 'spend' })
      .lean();
    if (existing) return;
    const ids = [...parseSpendAllowlist()];
    if (ids.length === 0) {
      await this.accessModel.create({
        product: 'spend',
        mode: 'off',
        updated_by: PRODUCT_ACCESS_SEED_ACTOR,
      });
      return;
    }
    await this.accessModel.create({
      product: 'spend',
      mode: 'allowlist',
      updated_by: PRODUCT_ACCESS_ENV_MIGRATION_ACTOR,
    });
    for (const id of ids) {
      await this.grantModel.updateOne(
        { product: 'spend', user_id: new Types.ObjectId(id) },
        {
          $setOnInsert: {
            product: 'spend',
            user_id: new Types.ObjectId(id),
            granted_by: PRODUCT_ACCESS_ENV_MIGRATION_ACTOR,
          },
        },
        { upsert: true },
      );
    }
    this.logger.log(`product_access_spend_env_migrated grants=${ids.length}`);
  }
}
