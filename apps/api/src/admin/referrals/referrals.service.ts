import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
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
    query: {
      page?: string;
      limit?: string;
      search?: string;
      inviter_id?: string;
    },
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

    /*
     * One member's own friends, for the Referrals tab on their profile.
     *
     * This REPLACES the "has any inviter" clause rather than joining it: two
     * conditions on one field would leave Mongo applying the last one written,
     * and a tab meant to show five friends would quietly show the whole table.
     * Validated as an id first, so a malformed value is a 400 and never a
     * filter Mongo cannot cast.
     */
    if (query.inviter_id) {
      filter.referred_by = requireObjectId(
        query.inviter_id,
        'inviter id',
      ).toHexString();
    }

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

  /**
   * Everything the Referrals tab on one member's own page shows: who invited
   * them, their own invite code, the friends they invited, and the totals over
   * all of them.
   *
   * The rows come from `findAll` narrowed to this inviter rather than from a
   * query written again here. That is the whole point of the shape: the main
   * table and this tab read one code path, so they can never print different
   * numbers for the same friend — the failure that made the old referral
   * screens untrustworthy (#2604).
   */
  async getUserSummary(
    userId: string,
    query: { page?: string; limit?: string },
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const userObjectId = requireObjectId(userId, 'user id');

    const user = await this.userModel.findById(userObjectId).lean().exec();
    if (!user) {
      throw new NotFoundException(`User ${userId} not found`);
    }
    // The member being read, not the friends: an admin who cannot see this
    // country must not learn who its members invited by opening their profile.
    assertInScope(marketCodesOf(user), access.countrySet);

    const inviterId = (user as { referred_by?: string }).referred_by ?? '';

    const [page, invitedBy, totals] = await Promise.all([
      this.findAll(
        { ...query, inviter_id: userObjectId.toHexString() },
        access,
      ),
      inviterId
        ? this.userModel
            .findById(inviterId)
            .select('username')
            .lean()
            .exec()
            // A dangling `referred_by` is data we inherited, not a reason to
            // fail the page: the tab still has friends and totals to show.
            .catch(() => null)
        : Promise.resolve(null),
      this.friendTotals(userObjectId, access),
    ]);

    return {
      user: {
        _id: user._id?.toString(),
        username: (user as { username?: string }).username ?? '',
        referral_code: (user as { referral_code?: string }).referral_code ?? '',
      },
      invited_by: invitedBy
        ? {
            _id: inviterId,
            username: (invitedBy as { username?: string }).username ?? '',
          }
        : null,
      totals,
      ...page,
    };
  }

  /**
   * The three figures above the table, over EVERY friend this member invited.
   *
   * Deliberately not summed from the page: a headline that changed as an
   * operator clicked through would read as money appearing and disappearing.
   * Same market and country clauses as the list, so the totals can never
   * describe rows the table is not allowed to show.
   */
  private async friendTotals(
    inviterObjectId: Types.ObjectId,
    access: AdminGeoAccess,
  ): Promise<{ friends: number; conversions: number; earned: number }> {
    if (isEmptyCountryAssignment(access.countrySet)) {
      return { friends: 0, conversions: 0, earned: 0 };
    }

    const friends = await this.userModel
      .find(
        mergeMarketScope(
          {
            referred_by: inviterObjectId.toHexString(),
            market: REFERRAL_LIST_MARKET,
          },
          access.countrySet,
        ),
      )
      .select('_id')
      .lean()
      .exec();

    const friendObjectIds = friends
      .map((f) => f._id)
      .filter((id): id is NonNullable<typeof id> => Boolean(id));
    if (!friendObjectIds.length) {
      return { friends: 0, conversions: 0, earned: 0 };
    }

    const payouts = await this.referralPayoutModel
      .find({ referee_id: { $in: friendObjectIds } }, 'referee_id bonus_amount')
      .lean()
      .exec();

    const earnings = summariseFriendEarnings(
      payouts,
      friendObjectIds.map((id) => id.toString()),
    );

    let conversions = 0;
    let earned = 0;
    for (const entry of earnings.values()) {
      conversions += entry.conversions;
      earned += entry.earned;
    }

    return {
      friends: friendObjectIds.length,
      conversions,
      // Summed from figures already rounded to two places, so the dust is
      // bounded — rounded again anyway, because a tile is read, not reconciled.
      earned: Math.round(earned * 100) / 100,
    };
  }

  /**
   * The payout ledger: every referral bonus that has actually been paid.
   *
   * The only surface on the money this programme spends. Until it existed
   * nobody could answer "who was paid this, and why" — not support, not
   * finance, not an engineer (#2605). The engine is still gated off, so in
   * production this starts empty and stays empty until the switch is thrown.
   * That is the point of building it first: the visibility goes in before the
   * money moves, not after.
   *
   * THAILAND ONLY, and bluntly so. A payout row records an amount with no
   * country and no currency, so there is no honest way to scope it per row.
   * Rather than show a country admin a filtered-looking list that is really
   * everyone's, or an empty one they would read as "nothing was paid", this
   * refuses anyone who cannot see Thailand. When a second market starts paying,
   * the row needs a country stamped on it at write time — far cheaper now,
   * while the collection is still empty.
   */
  async listPayouts(
    query: {
      page?: string;
      limit?: string;
      search?: string;
      from?: string;
      to?: string;
    },
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    assertInScope([REFERRAL_LIST_MARKET], access.countrySet);

    const page = Math.max(1, Number(query.page) || 1);
    // A thousand, not the list's hundred: the CSV export asks for everything
    // matching the filter, and the ceiling belongs here rather than in the
    // browser so a hand-written query cannot ask for the whole table at once.
    const limit = Math.min(1000, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const filter: Record<string, any> = {};

    const search = query.search?.trim() ?? '';
    if (search) {
      if (/^\d+$/.test(search)) {
        filter.source_conversion_id = Number(search);
      } else if (Types.ObjectId.isValid(search)) {
        // Either side of the payment. Support is handed a user id without being
        // told whether that person invited or was invited.
        const id = new Types.ObjectId(search);
        filter.$or = [{ referrer_id: id }, { referee_id: id }];
      } else {
        /*
         * Neither an order number nor an id. Answer with nothing rather than
         * dropping the clause: a narrow question answered with the whole ledger
         * reads as "these are the matches".
         */
        return this.emptyPayoutPage(page, limit);
      }
    }

    const from = this.dayStart(query.from);
    const to = this.dayEnd(query.to);
    if (from || to) {
      filter.createdAt = {
        ...(from ? { $gte: from } : {}),
        ...(to ? { $lte: to } : {}),
      };
    }

    const [rows, total] = await Promise.all([
      this.referralPayoutModel
        .find(filter)
        .select('referrer_id referee_id source_conversion_id bonus_amount')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.referralPayoutModel.countDocuments(filter).exec(),
    ]);

    const partyIds = [
      ...new Set(
        rows.flatMap((r) => [
          (r as { referrer_id?: unknown }).referrer_id?.toString(),
          (r as { referee_id?: unknown }).referee_id?.toString(),
        ]),
      ),
    ].filter((id): id is string => Boolean(id));

    const parties = partyIds.length
      ? await this.userModel
          .find({ _id: { $in: partyIds } })
          .select('username')
          .lean()
          .exec()
      : [];
    const nameOf = new Map(
      parties.map((p) => [p._id?.toString(), (p as any).username ?? '']),
    );

    const party = (value: unknown) => {
      const id = value?.toString() ?? '';
      return { _id: id, username: nameOf.get(id) ?? '' };
    };

    return {
      data: rows.map((r) => ({
        _id: r._id?.toString(),
        paid_at: (r as { createdAt?: unknown }).createdAt,
        conversion_id: (r as { source_conversion_id?: number })
          .source_conversion_id,
        inviter: party((r as { referrer_id?: unknown }).referrer_id),
        friend: party((r as { referee_id?: unknown }).referee_id),
        bonus: (r as { bonus_amount?: number }).bonus_amount ?? 0,
      })),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }

  private emptyPayoutPage(page: number, limit: number) {
    return {
      data: [] as unknown[],
      meta: { total: 0, page, limit, totalPages: 1 },
    };
  }

  /** Midnight at the start of the given day, or null when unset/unparseable. */
  private dayStart(value?: string): Date | null {
    if (!value?.trim()) return null;
    const date = new Date(`${value.trim()}T00:00:00.000Z`);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  /**
   * The last millisecond of the given day. A range typed as the 1st to the 30th
   * that stopped at midnight on the 30th would silently drop that whole day and
   * under-report the month.
   */
  private dayEnd(value?: string): Date | null {
    if (!value?.trim()) return null;
    const date = new Date(`${value.trim()}T23:59:59.999Z`);
    return Number.isNaN(date.getTime()) ? null : date;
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
