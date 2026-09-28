import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  mongoCaseInsensitiveRegex,
  mongoFilter,
  requireObjectId,
  requireOneOf,
} from 'src/common/mongo-query';
import { User } from 'src/user/schemas/user.schema';
import {
  REVENUECAT_OPTIONS,
  type RevenueCatOptions,
} from 'src/customer-billing/revenuecat.types';
import {
  HQ_ACCESS,
  isEmptyCountryAssignment,
  isHqCountrySet,
  mergeMarketScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { MembershipTier } from './schemas/membership-tier.schema';
import { Membership } from './schemas/membership.schema';
import {
  CreateMembershipTierDto,
  UpdateMembershipTierDto,
} from './dto/membership.dto';

/**
 * Brief §5.9 tier guard. Every RevenueCat projection writes this tier, and in
 * pilot mode the projection refuses an inactive or missing one, so deleting
 * or switching it off would turn the next renewal of every paying member into
 * a paid-but-not-member incident. New sales are stopped with the sales switch,
 * not by breaking the tier.
 */
export const GOGOPASS_TIER_LOCKED_MESSAGE =
  "This is the GoGoPass tier that paying members are on, so it can't be deleted or turned off. To stop new GoGoPass sales, ask engineering to close sales instead.";

export const MEMBERSHIP_TIER_IN_USE_MESSAGE =
  "Members are still on this tier, so it can't be deleted. Move or end those memberships first.";

@Injectable()
export class MembershipService {
  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @InjectModel(MembershipTier.name)
    private readonly membershipTierModel: Model<MembershipTier>,
    @InjectModel(Membership.name)
    private readonly membershipModel: Model<Membership>,
    @Optional()
    @Inject(REVENUECAT_OPTIONS)
    private readonly revenueCatOptions?: Pick<RevenueCatOptions, 'tierId'>,
  ) {}

  private isGoGoPassTier(tierId: Types.ObjectId): boolean {
    const configured = this.revenueCatOptions?.tierId?.trim().toLowerCase();
    return Boolean(configured) && configured === tierId.toHexString();
  }

  async getStats() {
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const [activeCount, newThisMonth] = await Promise.all([
      this.membershipModel.countDocuments({ status: 'active' }).exec(),
      this.membershipModel
        .countDocuments({
          status: 'active',
          createdAt: { $gte: startOfMonth },
        })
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

  async createTier(data: CreateMembershipTierDto) {
    const tier = await this.membershipTierModel.create(data);
    return tier.toObject();
  }

  async updateTier(id: string, data: UpdateMembershipTierDto) {
    const tierId = requireObjectId(id, 'tier id');
    if (data.is_active === false && this.isGoGoPassTier(tierId)) {
      throw new ConflictException(GOGOPASS_TIER_LOCKED_MESSAGE);
    }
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

    const tier = await this.membershipTierModel
      .findByIdAndUpdate(tierId, { $set: patch }, { returnDocument: 'after' })
      .lean()
      .exec();

    if (!tier) {
      throw new NotFoundException(`Tier ${id} not found`);
    }

    return tier;
  }

  async deleteTier(id: string) {
    const tierId = requireObjectId(id, 'tier id');
    if (this.isGoGoPassTier(tierId)) {
      throw new ConflictException(GOGOPASS_TIER_LOCKED_MESSAGE);
    }
    // A deleted tier strands every membership row and entitlement period that
    // points at it (populate returns null, the projection loses its tier).
    const inUse = await this.membershipModel
      .exists({
        $or: [
          { tier_id: tierId },
          { 'provider_entitlement_periods.tier_id': tierId },
        ],
      })
      .exec();
    if (inUse) {
      throw new ConflictException(MEMBERSHIP_TIER_IN_USE_MESSAGE);
    }

    const tier = await this.membershipTierModel
      .findByIdAndDelete(tierId)
      .exec();
    if (!tier) {
      throw new NotFoundException(`Tier ${id} not found`);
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
      filter.will_renew = { $ne: true };
    }

    if (query.tierId) {
      filter.tier_id = requireObjectId(query.tierId, 'tier id');
    }

    const needsUserScope =
      Boolean(query.search) || !isHqCountrySet(access.countrySet);
    if (needsUserScope) {
      const userMatch: Record<string, unknown> = {};
      if (query.search) {
        const searchRegex = mongoCaseInsensitiveRegex(query.search);
        userMatch.$or = [{ email: searchRegex }, { username: searchRegex }];
      }
      const matchingUsers = await this.userModel
        .find(mongoFilter(mergeMarketScope(userMatch, access.countrySet)))
        .select('_id')
        .lean()
        .exec();
      filter.user_id = {
        $in: matchingUsers.map((u) => new Types.ObjectId(u._id?.toString())),
      };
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

  async changeTier(userId: string, tierId: string) {
    const userObjectId = requireObjectId(userId, 'user id');
    const tierObjectId = requireObjectId(tierId, 'tier id');

    const tier = await this.membershipTierModel
      .findById(tierObjectId)
      .lean()
      .exec();
    if (!tier) {
      throw new NotFoundException(`Tier ${tierId} not found`);
    }

    const membership = await this.membershipModel
      .findOneAndUpdate(
        { user_id: userObjectId, source: { $in: ['admin', null] } },
        [
          {
            $set: {
              tier_id: tierObjectId,
              tier_assignment_started_at: {
                $cond: [
                  { $eq: ['$tier_id', tierObjectId] },
                  '$tier_assignment_started_at',
                  '$$NOW',
                ],
              },
            },
          },
        ],
        { returnDocument: 'after', updatePipeline: true },
      )
      .populate('tier_id', 'name price currency')
      .lean()
      .exec();

    if (!membership) {
      await this.throwMembershipWriteFailure(userObjectId, userId);
    }

    return membership;
  }

  async cancelMembership(userId: string, reason: string) {
    const userObjectId = requireObjectId(userId, 'user id');

    const membership = await this.membershipModel
      .findOneAndUpdate(
        { user_id: userObjectId, source: { $in: ['admin', null] } },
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
