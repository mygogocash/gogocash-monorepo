import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  mongoCaseInsensitiveRegex,
  requireObjectId,
} from 'src/common/mongo-query';
import { ReferralConfig } from './schemas/referral-config.schema';
import { User } from 'src/user/schemas/user.schema';
import { Point } from 'src/point/schemas/point.schema';
import { ReferralPayout } from 'src/point/schemas/referral-payout.schema';
import { ReferralProgrammeService } from 'src/point/referral-programme.service';
import { summariseFriendEarnings } from './referral-friend-earnings';
import { buildReferralReceipt } from './referral-receipt';
import { UpdateReferralConfigDto } from './dto/referral.dto';
import { AdminActivityService } from '../activity/admin-activity.service';
import type { AdminActor } from '../activity/admin-activity.actor';
import {
  HQ_ACCESS,
  assertInScope,
  isEmptyCountryAssignment,
  marketCodesOf,
  mergeMarketScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';

/**
 * The one market the Referrals table reads. Tied to the THB label the table
 * prints beside every Earn figure: widen this and that label starts lying.
 */
const REFERRAL_LIST_MARKET = 'TH';

@Injectable()
export class ReferralsService {
  constructor(
    @InjectModel(ReferralConfig.name)
    private readonly referralConfigModel: Model<ReferralConfig>,
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @InjectModel(Point.name)
    private readonly pointModel: Model<Point>,
    @InjectModel(ReferralPayout.name)
    private readonly referralPayoutModel: Model<ReferralPayout>,
    private readonly referralProgramme: ReferralProgrammeService,
    private readonly adminActivity: AdminActivityService,
  ) {}

  async getConfig() {
    const existing = await this.referralConfigModel.findOne().lean().exec();
    if (existing) {
      return existing;
    }

    // Reads never initialize configuration. The superadmin PUT owns the first
    // persisted singleton; schema defaults fill any omitted fields there.
    return {
      enabled: true,
      reward_type: 'points',
      referrer_reward: 100,
      referee_reward: 50,
      currency: 'points',
      max_referrals_per_user: 0,
      require_approval: false,
    };
  }

  async updateConfig(data: UpdateReferralConfigDto) {
    const patch: Partial<UpdateReferralConfigDto> = {};
    if (data.enabled !== undefined) patch.enabled = data.enabled;
    if (data.reward_type !== undefined) patch.reward_type = data.reward_type;
    if (data.referrer_reward !== undefined)
      patch.referrer_reward = data.referrer_reward;
    if (data.referee_reward !== undefined)
      patch.referee_reward = data.referee_reward;
    if (data.currency !== undefined) patch.currency = data.currency;
    if (data.max_referrals_per_user !== undefined) {
      patch.max_referrals_per_user = data.max_referrals_per_user;
    }
    if (data.require_approval !== undefined)
      patch.require_approval = data.require_approval;

    const config = await this.referralConfigModel
      .findOneAndUpdate(
        {},
        { $set: patch },
        { returnDocument: 'after', upsert: true },
      )
      .lean()
      .exec();

    return config;
  }

  async findAll(
    query: { page?: string; limit?: string; search?: string },
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;
    if (isEmptyCountryAssignment(access.countrySet)) {
      return {
        data: [],
        meta: {
          total: 0,
          page,
          limit,
          totalPages: 0,
          max_conversions: (await this.referralProgramme.rewardSettings())
            .inviter_max_conversions,
        },
      };
    }

    /*
     * Thailand only, deliberately.
     *
     * The table prints Earn in THB, and a referral bonus is paid in the
     * friend's own conversion currency — THB here, USD everywhere else, with no
     * currency stored on the payout row to tell them apart. Listing other
     * markets would put a THB label over dollars and let a CSV export add the
     * two together. `mergeMarketScope` combines this with the admin's own
     * country assignment rather than replacing it, so a Thailand-only admin is
     * unaffected and an HQ admin is narrowed, never widened.
     */
    const filter: Record<string, any> = {
      referred_by: { $exists: true, $nin: [null, ''] },
      market: REFERRAL_LIST_MARKET,
    };

    if (query.search) {
      const searchRegex = mongoCaseInsensitiveRegex(query.search);
      filter.$or = [{ email: searchRegex }, { username: searchRegex }];
    }

    const scopedFilter = mergeMarketScope(filter, access.countrySet);

    const [users, total] = await Promise.all([
      this.userModel
        .find(scopedFilter)
        .select('email username referred_by referral_code createdAt')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.userModel.countDocuments(scopedFilter).exec(),
    ]);

    // Gather referrer IDs to look up referrer info
    const referrerIds = [
      ...new Set(
        users
          .map((u) => u.referred_by)
          .filter((id): id is string => Boolean(id)),
      ),
    ];

    const referrers = referrerIds.length
      ? await this.userModel
          .find(
            mergeMarketScope({ _id: { $in: referrerIds } }, access.countrySet),
          )
          .select('email username')
          .lean()
          .exec()
      : [];

    const referrerMap = new Map(referrers.map((r) => [r._id?.toString(), r]));

    /*
     * What each friend has earned their inviter, for this page only.
     *
     * One query for the whole page rather than one per row: at a hundred rows
     * the per-row shape would be a hundred round trips behind a single screen,
     * and `referee_id` is indexed, so an `$in` over the page is a single seek.
     * Both numbers come from the payout ledger — see
     * `summariseFriendEarnings` for why the count is payouts and not every
     * approved purchase.
     */
    // Query on the ObjectIds themselves, summarise by their string form: the
    // stored `referee_id` is an ObjectId, and a string `$in` that failed to
    // cast would return no rows at all — a page of honest-looking zeros with
    // nothing on screen to say the join missed.
    const friendObjectIds = users
      .map((u) => u._id)
      .filter((id): id is NonNullable<typeof id> => Boolean(id));
    const friendIds = friendObjectIds.map((id) => id.toString());

    const [payouts, reward] = await Promise.all([
      friendObjectIds.length
        ? this.referralPayoutModel
            .find(
              { referee_id: { $in: friendObjectIds } },
              'referee_id bonus_amount',
            )
            .lean()
            .exec()
        : Promise.resolve([]),
      this.referralProgramme.rewardSettings(),
    ]);

    const earnings = summariseFriendEarnings(payouts, friendIds);

    const data = users.map((u) => {
      const referrer = referrerMap.get(u.referred_by ?? '');
      const id = u._id?.toString();
      const earned = (id ? earnings.get(id) : undefined) ?? {
        conversions: 0,
        earned: 0,
      };
      return {
        _id: id,
        email: u.email ?? '',
        username: u.username ?? '',
        referred_by: u.referred_by ?? '',
        referrer_email: referrer?.email ?? '',
        referrer_username: referrer?.username ?? '',
        referral_code: u.referral_code ?? '',
        createdAt: (u as any).createdAt,
        conversions: earned.conversions,
        earned: earned.earned,
      };
    });

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        /*
         * The limit the table prints under each count ("3 of 10"). It belongs
         * in the response because GET /admin/referrals is open to a viewer
         * while the page that sets it is superadmin-only — a viewer fetching
         * it themselves would get a 403 and the column would lose its
         * denominator.
         */
        max_conversions: reward.inviter_max_conversions,
      },
    };
  }

  /**
   * Why one friend earned their inviter what the table says.
   *
   * Scoped like every other read here: an admin who cannot see this friend
   * cannot see their payouts either. The paying limit rides along so the panel
   * can print "5 of 10" without a second call to a superadmin-only endpoint.
   */
  async getReceipt(friendId: string, access: AdminGeoAccess = HQ_ACCESS) {
    const friendObjectId = requireObjectId(friendId, 'friend id');

    const friend = await this.userModel.findById(friendObjectId).lean().exec();
    if (!friend) {
      throw new NotFoundException(`User ${friendId} not found`);
    }
    assertInScope(marketCodesOf(friend), access.countrySet);

    const inviterId = (friend as { referred_by?: string }).referred_by ?? '';
    const [inviter, payouts, reward] = await Promise.all([
      inviterId
        ? this.userModel
            .findById(inviterId)
            .select('username')
            .lean()
            .exec()
            .catch(() => null)
        : Promise.resolve(null),
      this.referralPayoutModel
        .find(
          { referee_id: friendObjectId },
          'source_conversion_id source_net_cashback percent bonus_amount createdAt',
        )
        .lean()
        .exec(),
      this.referralProgramme.rewardSettings(),
    ]);

    const receipt = buildReferralReceipt(
      payouts as unknown as Record<string, unknown>[],
    );

    return {
      inviter: {
        _id: inviterId,
        username: (inviter as { username?: string } | null)?.username ?? '',
      },
      friend: {
        _id: friend._id?.toString(),
        username: (friend as { username?: string }).username ?? '',
        createdAt: (friend as { createdAt?: unknown }).createdAt,
      },
      max_conversions: reward.inviter_max_conversions,
      ...receipt,
    };
  }

  async getTree(userId: string, access: AdminGeoAccess = HQ_ACCESS) {
    const userObjectId = requireObjectId(userId, 'user id');

    const user = await this.userModel.findById(userObjectId).lean().exec();
    if (!user) {
      throw new NotFoundException(`User ${userId} not found`);
    }
    assertInScope(marketCodesOf(user), access.countrySet);

    const referredUsers = await this.userModel
      .find(
        mergeMarketScope(
          { referred_by: userObjectId.toHexString() },
          access.countrySet,
        ),
      )
      .select('email username referral_code createdAt')
      .sort({ createdAt: -1 })
      .lean()
      .exec();

    return {
      referrer: {
        _id: user._id?.toString(),
        email: user.email,
        username: user.username,
        referral_code: user.referral_code,
      },
      referrals: referredUsers.map((u) => ({
        _id: u._id?.toString(),
        email: u.email ?? '',
        username: u.username ?? '',
        referral_code: u.referral_code ?? '',
        createdAt: (u as any).createdAt,
      })),
      total: referredUsers.length,
    };
  }

  async approve(
    id: string,
    actor: AdminActor,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const pointId = requireObjectId(id, 'record id');
    const existing = await this.pointModel
      .findOne({ _id: pointId, action: 'referral' })
      .lean()
      .exec();
    if (!existing) {
      throw new NotFoundException(`Referral point record ${id} not found`);
    }
    if (existing.user_id) {
      const user = await this.userModel
        .findById(existing.user_id)
        .lean()
        .exec();
      if (user) {
        assertInScope(marketCodesOf(user), access.countrySet);
      }
    }

    const point = await this.pointModel
      .findOneAndUpdate(
        { _id: pointId, action: 'referral' },
        { $set: { type: 'add' } },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();

    if (!point) {
      throw new NotFoundException(`Referral point record ${id} not found`);
    }

    // prod-readiness F16: referral approve/reject is a money decision (grants /
    // reverses the referral payout). Record who did it so the action is
    // auditable, matching wallets/credit-scores/withdraw-fee-coupons.
    await this.adminActivity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'referral.approved',
      entity_type: 'point',
      entity_id: id,
      summary: 'Approved referral payout',
      metadata: { referral_point_id: id },
    });

    return point;
  }

  async reject(
    id: string,
    actor: AdminActor,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const pointId = requireObjectId(id, 'record id');
    const existing = await this.pointModel
      .findOne({ _id: pointId, action: 'referral' })
      .lean()
      .exec();
    if (!existing) {
      throw new NotFoundException(`Referral point record ${id} not found`);
    }
    if (existing.user_id) {
      const user = await this.userModel
        .findById(existing.user_id)
        .lean()
        .exec();
      if (user) {
        assertInScope(marketCodesOf(user), access.countrySet);
      }
    }

    const point = await this.pointModel
      .findOneAndUpdate(
        { _id: pointId, action: 'referral' },
        { $set: { type: 'remove' } },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();

    if (!point) {
      throw new NotFoundException(`Referral point record ${id} not found`);
    }

    await this.adminActivity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'referral.rejected',
      entity_type: 'point',
      entity_id: id,
      summary: 'Rejected referral payout',
      metadata: { referral_point_id: id },
    });

    return point;
  }
}
