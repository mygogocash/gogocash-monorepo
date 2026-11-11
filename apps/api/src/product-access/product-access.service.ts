import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';

import type { AdminActor } from '../admin/activity/admin-activity.actor';
import {
  isEmptyCountryAssignment,
  isHqCountrySet,
  mergeMarketScope,
  type AdminGeoAccess,
} from '../admin/scope/admin-geo-scope';
import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from '../admin/summary/admin-v2-summary';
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
/** The most members the admin grants list returns, newest first (#4703). */
const GRANT_LIST_LIMIT = 200;
/**
 * #5302 review r1 L2: each admin read of the list and of its members is
 * bounded at 5 s, like the reach summary, so a slow read fails rather than
 * hangs. The customer's own access check is not bounded here.
 */
const GRANT_READ_MAX_TIME_MS = ADMIN_V2_SUMMARY_MAX_TIME_MS;

/**
 * #5302: a users filter for the listed members (`ids`) whose market is in
 * `countries`, the way the member lists scope members (`mergeMarketScope`:
 * a member with no market is in the home market). A grant whose member
 * record is gone has no market, so only head office sees it.
 */
function membersIn(ids: readonly unknown[], countries: readonly string[]) {
  return mergeMarketScope(
    { _id: mongoose.trusted({ $in: [...ids] }) },
    countries,
  );
}

/**
 * #5342 (founder decision, 3 Nov 2026): the answer to a grant add or remove
 * for a member outside the admin's countries, or a member id nobody holds.
 * It is one answer for both, so a country admin cannot tell a member in
 * another country from an id that does not exist. The code is on the client
 * allowlist (`feature-error-codes.ts`), and the admin shows the message as
 * written.
 */
const USER_NOT_FOUND = 'USER_NOT_FOUND';
const MEMBER_NOT_FOUND =
  'This member is not in your countries, or their account is gone.';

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

  /**
   * #5302 (founder decision, 2 Nov 2026): the modes, with each product's
   * listed-member count inside the admin's countries, so the count matches
   * the members `listGrants` shows this admin. Head office counts every grant.
   * The counts reuse the grant ids the modes read (review r1 L2).
   */
  async getAdminView(access: AdminGeoAccess): Promise<{
    spend: { product: 'spend'; mode: ProductAccessMode; grant_count: number };
    compare: {
      product: 'compare';
      mode: ProductAccessMode;
      grant_count: number;
      api_brake_on: boolean;
    };
  }> {
    const [spend, compare] = await Promise.all([
      this.snapshot('spend'),
      this.snapshot('compare'),
    ]);
    const [spendCount, compareCount] = await Promise.all([
      this.countListed(spend.grantIds, access),
      this.countListed(compare.grantIds, access),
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

  /**
   * Up to 200 listed members, newest first. #5302: an admin with countries
   * gets only the members in those countries (the newest 200 of them, not
   * the newest 200 overall cut down); head office gets everyone. The search
   * narrows inside that list.
   */
  async listGrants(
    product: string,
    access: AdminGeoAccess,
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
    const rows = await this.newestGrants(named, access);
    if (rows.length === 0) return { grants: [] };
    const users = await this.userModel
      .find({ _id: mongoose.trusted({ $in: rows.map((row) => row.user_id) }) })
      .select({ email: 1, verified_phone_e164: 1 })
      .maxTimeMS(GRANT_READ_MAX_TIME_MS)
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

  /**
   * #5342: the member must be in the admin's countries, by the rule the list
   * uses (`mergeMarketScope`: a member with no market is in the home market).
   * Head office finds every member, as before. Outside the countries, or for
   * an id nobody holds: 404 `USER_NOT_FOUND`, and nothing is written.
   */
  async addGrant(
    product: string,
    userId: string,
    actor: AdminActor,
    access: AdminGeoAccess,
  ): Promise<{ user_id: string; product: ProductAccessProduct }> {
    const named = this.requireProduct(product);
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException({ code: 'BAD_USER_ID' });
    }
    const userOid = new Types.ObjectId(userId);
    await this.requireMemberInCountries(
      userOid,
      access,
      `${MEMBER_NOT_FOUND} Nothing was added.`,
    );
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

  /**
   * #5342: an admin with countries removes only the grant of a member in
   * those countries; outside them, or when the member record is gone, 404
   * `USER_NOT_FOUND` and nothing is deleted. Head office is unchanged: it
   * reads no member and removes any grant, one whose member record is gone
   * included.
   */
  async removeGrant(
    product: string,
    userId: string,
    access: AdminGeoAccess,
  ): Promise<void> {
    const named = this.requireProduct(product);
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException({ code: 'BAD_USER_ID' });
    }
    const userOid = new Types.ObjectId(userId);
    if (!isHqCountrySet(access.countrySet)) {
      await this.requireMemberInCountries(
        userOid,
        access,
        `${MEMBER_NOT_FOUND} Nothing was removed.`,
      );
    }
    await this.grantModel.deleteOne({ product: named, user_id: userOid });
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
   * #5302: the newest grants of `product` the admin may see. Head office:
   * every grant. An admin with countries: only grants to members in those
   * countries, filtered before the limit. An assignment that resolved to no
   * country, or a list with nobody on it, reads no member.
   */
  private async newestGrants(
    product: ProductAccessProduct,
    access: AdminGeoAccess,
  ) {
    const newest = (filter: Record<string, unknown>) =>
      this.grantModel
        .find(filter)
        .sort({ createdAt: -1 })
        .limit(GRANT_LIST_LIMIT)
        .maxTimeMS(GRANT_READ_MAX_TIME_MS)
        .lean();
    if (isHqCountrySet(access.countrySet)) return newest({ product });
    if (isEmptyCountryAssignment(access.countrySet)) return [];
    const listed = await this.grantModel
      .find({ product })
      .select({ user_id: 1 })
      .maxTimeMS(GRANT_READ_MAX_TIME_MS)
      .lean();
    if (listed.length === 0) return [];
    const members = await this.userModel
      .find(
        membersIn(
          listed.map((grant) => grant.user_id),
          access.countrySet,
        ),
      )
      .select({ _id: 1 })
      .maxTimeMS(GRANT_READ_MAX_TIME_MS)
      .lean();
    if (members.length === 0) return [];
    return newest({
      product,
      user_id: mongoose.trusted({ $in: members.map((member) => member._id) }),
    });
  }

  /**
   * #5302: how many members are listed for this admin: the members
   * `newestGrants` reads, before its limit. It takes the grant ids the
   * product's mode read already holds, so the grants are not read twice
   * (review r1 L2). Head office counts every grant (the unique
   * `(product, user_id)` index makes the ids one per grant).
   */
  private async countListed(
    grantIds: ReadonlySet<string>,
    access: AdminGeoAccess,
  ): Promise<number> {
    if (isHqCountrySet(access.countrySet)) return grantIds.size;
    if (isEmptyCountryAssignment(access.countrySet)) return 0;
    if (grantIds.size === 0) return 0;
    return this.userModel.countDocuments(
      membersIn(
        [...grantIds].map((id) => new Types.ObjectId(id)),
        access.countrySet,
      ),
      { maxTimeMS: GRANT_READ_MAX_TIME_MS },
    );
  }

  /**
   * #5342: refuses unless the member is in the admin's countries, by the
   * filter the list reads with. Head office's filter is the id alone. An
   * assignment that resolved to no country reads no member and refuses, as
   * the list shows such an admin nobody.
   */
  private async requireMemberInCountries(
    userOid: Types.ObjectId,
    access: AdminGeoAccess,
    message: string,
  ): Promise<void> {
    const found = isEmptyCountryAssignment(access.countrySet)
      ? null
      : await this.userModel.exists(
          mergeMarketScope({ _id: userOid }, access.countrySet),
        );
    if (!found) {
      throw new NotFoundException({ code: USER_NOT_FOUND, message });
    }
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
