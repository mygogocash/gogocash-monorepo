import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';
import {
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_MESSAGE,
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
  adminV2MembershipTierInUseMessage,
  type AdminV2MembershipTierDeleteResponse,
} from '@gogocash/contracts';
import {
  mongoCaseInsensitiveRegex,
  mongoFilter,
  requireObjectId,
  requireOneOf,
} from 'src/common/mongo-query';
import {
  REVENUECAT_OPTIONS,
  type RevenueCatOptions,
} from 'src/customer-billing/revenuecat.types';
import { User } from 'src/user/schemas/user.schema';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  isEmptyCountryAssignment,
  isHqCountrySet,
  mergeMarketScope,
  requireAdminGeoAccess,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from '../summary/admin-v2-summary';
import { AdminActivityService } from '../activity/admin-activity.service';
import type { AdminActor } from '../activity/admin-activity.actor';
import { MembershipTier } from './schemas/membership-tier.schema';
import { Membership } from './schemas/membership.schema';
import {
  CreateMembershipTierDto,
  UpdateMembershipTierDto,
} from './dto/membership.dto';
import {
  diffActivityFields,
  summarizeActivityChanges,
} from '../activity/admin-activity-changes';

const MEMBERSHIP_TIER_AUDIT_FIELDS = [
  'name',
  'price',
  'currency',
  'benefits',
  'cashback_bonus_percent',
  'is_active',
  'sort_order',
] as const;

/**
 * #4367 OD1: the refusal code for the tier RevenueCat maps
 * (`ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE` in the contract), on its delete
 * and, since #5535, on a save that would turn it Off. On the client allowlist
 * (`feature-error-codes.ts`).
 */
const MEMBERSHIP_TIER_REVENUECAT_MAPPED = 'MEMBERSHIP_TIER_REVENUECAT_MAPPED';

@Injectable()
export class MembershipService {
  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @InjectModel(MembershipTier.name)
    private readonly membershipTierModel: Model<MembershipTier>,
    @InjectModel(Membership.name)
    private readonly membershipModel: Model<Membership>,
    private readonly adminActivity: AdminActivityService,
    // Required, not @Optional(): a build without it must fail, not drop OD1.
    @Inject(REVENUECAT_OPTIONS)
    private readonly revenueCatOptions: RevenueCatOptions,
  ) {}

  /**
   * #5633: counts the members the list holds to (`listMemberIds`): the
   * admin's markets, and nothing for an admin with no markets. A call with
   * no scope, or a malformed one, is refused before anything is counted; it
   * is never counted as head office. The member read and both counts are
   * bounded at 5 s, as the membership counts (`MembershipSummaryService`)
   * bound the same reads; a timeout fails the call and never answers zeros.
   */
  async getStats(access: AdminGeoAccess) {
    requireAdminGeoAccess(access);
    if (isEmptyCountryAssignment(access.countrySet)) {
      return { active_memberships: 0, new_this_month: 0 };
    }
    const memberIds = await this.listMemberIds(
      undefined,
      access,
      ADMIN_V2_SUMMARY_MAX_TIME_MS,
    );
    const members = memberIds
      ? { user_id: mongoose.trusted({ $in: memberIds }) }
      : {};

    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const [activeCount, newThisMonth] = await Promise.all([
      this.membershipModel
        .countDocuments(mongoFilter({ ...members, status: 'active' }))
        .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
        .exec(),
      this.membershipModel
        .countDocuments(
          mongoFilter({
            ...members,
            status: 'active',
            createdAt: mongoose.trusted({ $gte: startOfMonth }),
          }),
        )
        .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
        .exec(),
    ]);

    return {
      active_memberships: activeCount,
      new_this_month: newThisMonth,
    };
  }

  async getTiers() {
    return this.membershipTierModel
      .find()
      .sort({ sort_order: 1 })
      .lean()
      .exec();
  }

  /**
   * #3960: a tier is a money setting (its price and cashback bonus), so the
   * create and its Platform activity event share one transaction, as the
   * delete's do (#4367): a lost event aborts the create, so no tier exists
   * that the log does not name.
   */
  async createTier(data: CreateMembershipTierDto, actor: AdminActor) {
    const session = await this.membershipTierModel.db.startSession();
    try {
      return await session.withTransaction(async () => {
        const [tier] = await this.membershipTierModel.create([data], {
          session,
        });
        const row = tier.toObject() as unknown as Record<string, unknown>;
        const changes = diffActivityFields(
          Object.fromEntries(
            MEMBERSHIP_TIER_AUDIT_FIELDS.map((field) => [field, null]),
          ),
          Object.fromEntries(
            MEMBERSHIP_TIER_AUDIT_FIELDS.map((field) => [field, row[field]]),
          ),
          MEMBERSHIP_TIER_AUDIT_FIELDS,
        );
        await this.adminActivity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'membership_tier.created',
            entity_type: 'membership_tier',
            entity_id: String(tier._id),
            summary: summarizeActivityChanges(changes),
            metadata: { changes },
          },
          session,
        );
        return row;
      });
    } finally {
      await session.endSession();
    }
  }

  /**
   * #5535 (founder, 4 Nov 2026, batch 4 item 8, answer A): a save that sets
   * the tier RevenueCat maps Off is refused with OD1's code, before any write,
   * whatever that tier holds now. Every GoGoPass entitlement sync answers 503
   * while it is Off (`CustomerEntitlementService`), so within a day every
   * member would lose their benefits. The DTO turns any present `is_active`
   * but true into false; a save that leaves it out, or sets it On, goes ahead.
   * A refusal writes nothing, so it records no Platform activity event. To
   * retire the tier, see knowledge/delivery/gogopass-entitlement-identifiers.md.
   */
  async updateTier(
    id: string,
    data: UpdateMembershipTierDto,
    actor: AdminActor,
  ) {
    const tierId = requireObjectId(id, 'tier id');
    const patch: Partial<UpdateMembershipTierDto> = {};
    if (data.name !== undefined) patch.name = data.name;
    if (data.price !== undefined) patch.price = data.price;
    if (data.currency !== undefined) patch.currency = data.currency;
    if (data.benefits !== undefined) patch.benefits = data.benefits;
    if (data.cashback_bonus_percent !== undefined) {
      patch.cashback_bonus_percent = data.cashback_bonus_percent;
    }
    if (data.is_active !== undefined) patch.is_active = data.is_active;
    if (data.sort_order !== undefined) patch.sort_order = data.sort_order;

    /*
     * #3960: the read, the save and its Platform activity event share one
     * transaction, so the before values are the ones the save replaced, and
     * a lost event aborts the save.
     */
    const session = await this.membershipTierModel.db.startSession();
    try {
      return await session.withTransaction(async () => {
        const before = await this.membershipTierModel
          .findById(tierId)
          .session(session)
          .lean()
          .exec();
        if (!before) {
          throw new NotFoundException(`Tier ${id} not found`);
        }
        if (
          data.is_active === false &&
          tierId.toHexString() === this.revenueCatOptions.tierId
        ) {
          throw new ConflictException({
            code: MEMBERSHIP_TIER_REVENUECAT_MAPPED,
            message: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
          });
        }

        const tier = await this.membershipTierModel
          .findByIdAndUpdate(
            tierId,
            { $set: patch },
            { returnDocument: 'after', session },
          )
          .lean()
          .exec();
        if (!tier) {
          throw new NotFoundException(`Tier ${id} not found`);
        }

        const changes = diffActivityFields(
          before as unknown as Record<string, unknown>,
          tier as unknown as Record<string, unknown>,
          Object.keys(patch),
        );
        if (changes.length > 0) {
          await this.adminActivity.appendRequired(
            {
              actor_type: 'admin',
              actor_id: actor.id,
              actor_label: actor.label,
              action: 'membership_tier.updated',
              entity_type: 'membership_tier',
              entity_id: id,
              summary: summarizeActivityChanges(changes),
              metadata: { changes },
            },
            session,
          );
        }
        return tier;
      });
    } finally {
      await session.endSession();
    }
  }

  /**
   * #4367: refused with 409 while memberships on the tier are active
   * (GoGoPass rows count), checked after the 404. The read, the count, the
   * delete and its Platform activity event share one transaction, and an
   * admin tier assignment writes this tier's row in its own transaction
   * (`changeTier`), so the two cannot both commit: the driver reruns the
   * one that loses, and the delete then counts the new member, or the
   * assignment finds no tier. Membership.tier_id is an ObjectId path (#2867):
   * Mongoose casts this filter, and every writer stores an ObjectId (the
   * update pipeline in `changeTier` is not cast, so it passes one).
   *
   * OD1 (founder, 3 Nov 2026, answer A): the tier RevenueCat maps is refused
   * too, even with no member on it, after the 404 and before the count. Every
   * GoGoPass purchase and renewal sync puts the member on that tier and
   * answers 503 without it (`CustomerEntitlementService`). RevenueCat maps one
   * tier, `REVENUECAT_GOGOPASS_TIER_ID` (lower-cased when it is read): every
   * GoGoPass product and the entitlement land on it, and no offering map is
   * kept. It counts whether or not `REVENUECAT_ENTITLEMENTS_ENABLED` is on,
   * because benefits read it while the switch is off too. It comes before the
   * count because an admin cannot move a GoGoPass member, so the members
   * refusal's "move them" would not open the delete. A refusal writes
   * nothing, so it records no Platform activity event.
   */
  async deleteTier(
    id: string,
    actor: AdminActor,
  ): Promise<AdminV2MembershipTierDeleteResponse> {
    const tierId = requireObjectId(id, 'tier id');

    const session = await this.membershipTierModel.db.startSession();
    try {
      await session.withTransaction(async () => {
        const tier = await this.membershipTierModel
          .findById(tierId)
          .session(session)
          .lean()
          .exec();
        if (!tier) {
          throw new NotFoundException(`Tier ${id} not found`);
        }

        if (tierId.toHexString() === this.revenueCatOptions.tierId) {
          throw new ConflictException({
            code: MEMBERSHIP_TIER_REVENUECAT_MAPPED,
            message: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_MESSAGE,
          });
        }

        const members = await this.membershipModel
          .countDocuments({ tier_id: tierId, status: 'active' })
          .session(session)
          .exec();
        if (members > 0) {
          throw new ConflictException(
            adminV2MembershipTierInUseMessage(members),
          );
        }

        const { deletedCount } = await this.membershipTierModel
          .deleteOne({ _id: tierId }, { session })
          .exec();
        if (deletedCount !== 1) {
          throw new NotFoundException(`Tier ${id} not found`);
        }

        await this.adminActivity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'membership_tier.deleted',
            entity_type: 'membership_tier',
            entity_id: tierId.toHexString(),
            summary: `Deleted membership tier "${tier.name}"`,
            metadata: {
              name: tier.name,
              price: tier.price,
              currency: tier.currency,
            },
          },
          session,
        );
      });
    } finally {
      await session.endSession();
    }

    return { deleted: true };
  }

  async getMembers(
    query: {
      page?: string;
      limit?: string;
      search?: string;
      tierId?: string;
      status?: string;
      autoRenew?: 'true' | 'false';
    },
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;
    if (isEmptyCountryAssignment(access.countrySet)) {
      return {
        data: [],
        meta: { total: 0, page, limit, totalPages: 0 },
      };
    }

    const filter: Record<string, any> = {};

    if (query.status) {
      filter.status = requireOneOf(
        query.status,
        ['active', 'cancelled', 'expired'] as const,
        'status',
      );
    }

    // Only RevenueCat rows carry will_renew; an admin-granted membership has
    // no renewal of its own, so it counts as not auto-renewing.
    if (query.autoRenew === 'true') {
      filter.will_renew = true;
    } else if (query.autoRenew === 'false') {
      filter.will_renew = mongoose.trusted({ $ne: true });
    }

    if (query.tierId) {
      filter.tier_id = requireObjectId(query.tierId, 'tier id');
    }

    const memberIds = await this.listMemberIds(query.search, access);
    if (memberIds) {
      filter.user_id = mongoose.trusted({ $in: memberIds });
    }

    const [memberships, total] = await Promise.all([
      this.membershipModel
        .find(mongoFilter(filter))
        .populate('user_id', 'email username')
        .populate('tier_id', 'name price currency')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.membershipModel.countDocuments(mongoFilter(filter)).exec(),
    ]);

    return {
      data: memberships,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * The list's member scope, shared with the stats: when the list searches,
   * or the admin is not head office, the members whose account matches the
   * search (email or username, any case) in the admin's markets
   * (`mergeMarketScope`: Thailand also matches an account with no market).
   * Null when no member clause is needed. `maxTimeMS` bounds the read (the
   * stats pass it; the list's read is unbounded, as before).
   */
  private async listMemberIds(
    search: string | undefined,
    access: AdminGeoAccess,
    maxTimeMS?: number,
  ): Promise<Types.ObjectId[] | null> {
    if (!search && isHqCountrySet(access.countrySet)) return null;
    const userMatch: Record<string, unknown> = {};
    if (search) {
      const searchRegex = mongoCaseInsensitiveRegex(search);
      userMatch.$or = [{ email: searchRegex }, { username: searchRegex }];
    }
    const read = this.userModel
      .find(mongoFilter(mergeMarketScope(userMatch, access.countrySet)))
      .select('_id')
      .lean();
    const matchingUsers = await (
      maxTimeMS === undefined ? read : read.maxTimeMS(maxTimeMS)
    ).exec();
    return matchingUsers.map((u) => new Types.ObjectId(u._id?.toString()));
  }

  /**
   * #5633: a member write holds to the admin's markets, as the list does; a
   * crafted request does not go through the list. The member's account is
   * read by id in the admin's markets (`mergeMarketScope`: an account with
   * no market stored is read as the home market). A member whose account no
   * longer exists is outside every country admin's markets. Refused with the
   * out-of-scope 403 before anything is written, so a store-bought
   * membership elsewhere is refused without its 409. Head office reads no
   * member.
   */
  private async assertMemberInScope(
    userObjectId: Types.ObjectId,
    access: AdminGeoAccess,
  ): Promise<void> {
    if (isHqCountrySet(access.countrySet)) return;
    const member = await this.userModel
      .exists(
        mongoFilter(mergeMarketScope({ _id: userObjectId }, access.countrySet)),
      )
      .exec();
    if (!member) {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }
  }

  /**
   * #5633: held to the admin's markets (`assertMemberInScope`), checked
   * before the tier fence and the membership are written. A call with no
   * scope, or a malformed one, is refused before anything is read.
   */
  async changeTier(userId: string, tierId: string, access: AdminGeoAccess) {
    requireAdminGeoAccess(access);
    const userObjectId = requireObjectId(userId, 'user id');
    const tierObjectId = requireObjectId(tierId, 'tier id');
    await this.assertMemberInScope(userObjectId, access);

    const session = await this.membershipTierModel.db.startSession();
    try {
      return await session.withTransaction(async () => {
        // #4367: the fence against a tier delete (see
        // `MembershipTier.assignment_fence`); its match is the 404 check.
        // Fails closed: no matchedCount 1 (e.g. { acknowledged: false }) is not found.
        const fence = await this.membershipTierModel
          .updateOne(
            { _id: tierObjectId },
            { $inc: { assignment_fence: 1 } },
            { session, timestamps: false },
          )
          .exec();
        if (fence.matchedCount !== 1) {
          throw new NotFoundException(`Tier ${tierId} not found`);
        }

        const membership = await this.membershipModel
          .findOneAndUpdate(
            {
              user_id: userObjectId,
              source: mongoose.trusted({ $in: ['admin', null] }),
            },
            [
              {
                $set: {
                  tier_id: tierObjectId,
                  tier_assignment_started_at: mongoose.trusted({
                    $cond: [
                      { $eq: ['$tier_id', tierObjectId] },
                      '$tier_assignment_started_at',
                      '$$NOW',
                    ],
                  }),
                },
              },
            ],
            { returnDocument: 'after', updatePipeline: true, session },
          )
          .populate('tier_id', 'name price currency')
          .lean()
          .exec();

        if (!membership) {
          await this.throwMembershipWriteFailure(userObjectId, userId);
        }

        return membership;
      });
    } finally {
      await session.endSession();
    }
  }

  /** #5633: held to the admin's markets, as `changeTier` is. */
  async cancelMembership(
    userId: string,
    reason: string,
    access: AdminGeoAccess,
  ) {
    requireAdminGeoAccess(access);
    const userObjectId = requireObjectId(userId, 'user id');
    await this.assertMemberInScope(userObjectId, access);

    const membership = await this.membershipModel
      .findOneAndUpdate(
        {
          user_id: userObjectId,
          source: mongoose.trusted({ $in: ['admin', null] }),
        },
        {
          $set: {
            status: 'cancelled',
            cancelled_at: new Date(),
            cancellation_reason: reason,
          },
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();

    if (!membership) {
      await this.throwMembershipWriteFailure(userObjectId, userId);
    }

    return membership;
  }

  private async throwMembershipWriteFailure(
    userObjectId: Types.ObjectId,
    userId: string,
  ): Promise<never> {
    const existing = await this.membershipModel
      .exists({ user_id: userObjectId })
      .exec();
    if (existing) {
      throw new ConflictException(
        'This membership is managed by RevenueCat and must be changed through the billing provider.',
      );
    }
    throw new NotFoundException(`Membership for user ${userId} not found`);
  }
}
