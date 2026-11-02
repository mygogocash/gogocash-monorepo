import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  ADMIN_V2_MEMBER_MERGE_BAD_ID_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION,
  ADMIN_V2_MEMBER_MERGE_SAME_ACCOUNT_MESSAGE,
  adminV2MemberMergeBlock,
  cutMoney2,
  type AdminV2MemberMergeAccount,
  type AdminV2MemberMergeClosedInto,
  type AdminV2MemberMergePreviewResponse,
} from '@gogocash/contracts';

import { Point } from 'src/point/schemas/point.schema';
import { User } from 'src/user/schemas/user.schema';
import { affSub1ForUserId } from 'src/withdraw/conversion-user-id.util';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';
import { isUnsentReservedWithdrawStatus } from 'src/withdraw/withdraw-status';
import {
  BALANCE_READ_FX,
  WithdrawService,
} from 'src/withdraw/withdraw.service';
import { bangkokRewardPeriods } from '../rewards/rewards-summary';
import { Membership } from '../membership/schemas/membership.schema';
import { MembershipTier } from '../membership/schemas/membership-tier.schema';
import {
  HQ_ACCESS,
  assertInScope,
  marketCodesOf,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import {
  MEMBER_MERGE_MEMBERSHIP_PROJECTION,
  MEMBER_MERGE_USER_PROJECTION,
  isoOrNull,
  memberMergeDeletion,
  memberMergeGoGoPass,
  memberMergeMarket,
  memberMergeMembershipLabel,
  memberMergeName,
  memberMergePhone,
  memberMergeSameFacts,
  memberMergeSignInMethods,
  type MemberMergeMembershipRow,
  type MemberMergeUserRow,
} from './member-merge-facts';
import { isMemberMergeEnabled } from './member-merge-switch';

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
/** Each read stops after this long instead of scanning on. */
const READ_MAX_TIME_MS = 5_000;

/** A 24-hex id in lower case, or null for anything else (a list, a blank, a name). */
function memberId(value: unknown): string | null {
  return typeof value === 'string' && OBJECT_ID_HEX.test(value)
    ? value.toLowerCase()
    : null;
}

/** A stored id (ObjectId or hex string) as an ObjectId, or null. */
function objectIdOf(value: unknown): Types.ObjectId | null {
  if (value instanceof Types.ObjectId) return value;
  return typeof value === 'string' && OBJECT_ID_HEX.test(value)
    ? new Types.ObjectId(value.toLowerCase())
    : null;
}

/**
 * Both stored forms of a member id. `user_id` on withdraws, withdraw methods,
 * conversions, points and memberships is a Mixed path (#2867,
 * `audit/mixed-object-id-paths.ts`) that Mongoose does not cast, so a filter
 * on one form misses rows stored in the other.
 */
function idForms(id: Types.ObjectId): { $in: [Types.ObjectId, string] } {
  return { $in: [id, id.toHexString()] };
}

/**
 * #4336 slice A: `GET /admin/member-merges/preview`, the merge compare sheet
 * (boards 10A and 10C) typed in `packages/contracts/src/admin-v2-member-merge.ts`.
 * Read only: it writes nothing, and the merge write is a separate route.
 *
 * Order: either id not 24 hex is 400, the same id twice is 400, either
 * member unknown is 404, either member outside the admin's markets is 403,
 * all before any fact is read. An erased account is shown, not hidden: it is
 * a block (`erased`), and its name reads "Deleted member".
 *
 * Facts, per account (every key sent, missing is null, 0 or []):
 * - walletBalance: `checkWithdraw`'s signed THB total (conversions less
 *   reserved withdrawals plus wallet adjustments), cut once to 2 decimals.
 *   Signed, not the wallet's clamped figure, because the merge adds the two
 *   ledgers: an account that owes a partner take-back reads below 0, and the
 *   page's "After the merge" line (`sumMoneyLines` of the two) stays true.
 * - conversions: rows by `user_id` (both forms) or the legacy `aff_sub1`.
 * - friendsInvited: accounts whose `referred_by` is this id.
 * - withdrawals / pendingWithdrawals: all withdraw rows / the unfinished ones
 *   (pending or awaiting payout details, `isUnsentReservedWithdrawStatus`).
 * - questPoints: points added less points taken back this Bangkok calendar
 *   month, whole points, never below 0 (the points the merge will move).
 * - lastLogin: null. No sign-in log is stored on this API yet.
 * - gogopass / membership: the member's one `memberships` row.
 * - mergedInto: `users.merged_into_user_id` and that account's name.
 *
 * `blocked` is the contract's shared `adminV2MemberMergeBlock`, the same
 * order the admin mock uses; `switched_off` while MEMBER_MERGE_ENABLED is not
 * the literal `1`.
 */
@Injectable()
export class MemberMergePreviewService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(Withdraw.name) private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(WithdrawMethod.name)
    private readonly withdrawMethodModel: Model<WithdrawMethod>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(Point.name) private readonly pointModel: Model<Point>,
    @InjectModel(Membership.name)
    private readonly membershipModel: Model<Membership>,
    @InjectModel(MembershipTier.name)
    private readonly membershipTierModel: Model<MembershipTier>,
    @InjectModel(UserAdmin.name)
    private readonly userAdminModel: Model<UserAdmin>,
    private readonly withdrawService: WithdrawService,
  ) {}

  async preview(
    userId: unknown,
    otherUserId: unknown,
    access: AdminGeoAccess = HQ_ACCESS,
    now: Date = new Date(),
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<AdminV2MemberMergePreviewResponse> {
    const memberHex = memberId(userId);
    const otherHex = memberId(otherUserId);
    if (!memberHex || !otherHex) {
      throw new BadRequestException(ADMIN_V2_MEMBER_MERGE_BAD_ID_MESSAGE);
    }
    if (memberHex === otherHex) {
      throw new BadRequestException(ADMIN_V2_MEMBER_MERGE_SAME_ACCOUNT_MESSAGE);
    }

    const [member, other] = await Promise.all([
      this.user(memberHex),
      this.user(otherHex),
    ]);
    if (!member || !other) {
      throw new NotFoundException(ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE);
    }
    assertInScope(marketCodesOf(member), access.countrySet);
    assertInScope(marketCodesOf(other), access.countrySet);

    const [memberAccount, otherAccount] = await Promise.all([
      this.account(member, now, env),
      this.account(other, now, env),
    ]);
    return {
      member: memberAccount,
      other: otherAccount,
      same: memberMergeSameFacts(memberAccount, otherAccount),
      blocked: adminV2MemberMergeBlock({
        member: memberAccount,
        other: otherAccount,
        switchedOff: !isMemberMergeEnabled(),
        markets: {
          member: memberMergeMarket(member),
          other: memberMergeMarket(other),
        },
      }),
      readAction: ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION,
    };
  }

  private async user(hex: string): Promise<MemberMergeUserRow | null> {
    const [row] = (await this.userModel
      .find({ _id: { $in: [new Types.ObjectId(hex)] } })
      .select(MEMBER_MERGE_USER_PROJECTION)
      .lean()
      .maxTimeMS(READ_MAX_TIME_MS)
      .exec()) as unknown as MemberMergeUserRow[];
    return row ?? null;
  }

  private async account(
    user: MemberMergeUserRow,
    now: Date,
    env: NodeJS.ProcessEnv,
  ): Promise<AdminV2MemberMergeAccount> {
    const id = new Types.ObjectId(String(user._id));
    const hex = id.toHexString();
    const walletFrozen = user.wallet_frozen === true;
    const [
      walletBalance,
      conversions,
      friendsInvited,
      withdrawals,
      payoutMethods,
      questPoints,
      membership,
      mergedInto,
      walletFrozenBy,
    ] = await Promise.all([
      this.walletBalance(hex),
      this.conversionModel
        .countDocuments({
          $or: [{ user_id: idForms(id) }, { aff_sub1: affSub1ForUserId(id) }],
        })
        .maxTimeMS(READ_MAX_TIME_MS)
        .exec(),
      this.userModel
        .countDocuments({ referred_by: hex })
        .maxTimeMS(READ_MAX_TIME_MS)
        .exec(),
      this.withdrawals(id),
      this.withdrawMethodModel
        .countDocuments({ user_id: idForms(id) })
        .maxTimeMS(READ_MAX_TIME_MS)
        .exec(),
      this.questPointsThisMonth(id, now),
      this.membership(id, now, env),
      this.mergedInto(user.merged_into_user_id),
      walletFrozen ? this.adminName(user.wallet_frozen_by) : null,
    ]);
    const creditScore = Number(user.credit_score);
    return {
      userId: hex,
      name: memberMergeName(user),
      email:
        typeof user.email === 'string' && user.email.trim()
          ? user.email.trim()
          : null,
      phone: memberMergePhone(user),
      signInMethods: memberMergeSignInMethods(user),
      memberSince: isoOrNull(user.createdAt) ?? id.getTimestamp().toISOString(),
      lastLogin: null,
      walletBalance,
      conversions,
      friendsInvited,
      withdrawals: withdrawals.total,
      pendingWithdrawals: withdrawals.unfinished,
      questPoints,
      payoutMethods,
      membership: membership.label,
      creditScore: Number.isFinite(creditScore) ? creditScore : 0,
      walletFrozen,
      walletFrozenBy: walletFrozen ? walletFrozenBy : null,
      // An unfreeze keeps the old date (WalletsService): shown only while frozen.
      walletFrozenAt: walletFrozen ? isoOrNull(user.wallet_frozen_at) : null,
      gogopass: membership.gogopass,
      mergedInto,
      deletion: memberMergeDeletion(user),
    };
  }

  /**
   * The signed THB wallet total, cut once. Read through the withdraw gate's
   * own balance (read only), with the display FX policy the wallet uses. The
   * admin's scope was checked on the member already.
   */
  private async walletBalance(hex: string): Promise<number> {
    const balance = await this.withdrawService.checkWithdraw(
      hex,
      HQ_ACCESS,
      BALANCE_READ_FX,
    );
    return cutMoney2(Number(balance.totalPayoutTHB));
  }

  private async withdrawals(
    id: Types.ObjectId,
  ): Promise<{ total: number; unfinished: number }> {
    const rows = (await this.withdrawModel
      .find({ user_id: idForms(id) })
      .select({ _id: 0, status: 1 })
      .lean()
      .maxTimeMS(READ_MAX_TIME_MS)
      .exec()) as unknown as { status?: unknown }[];
    return {
      total: rows.length,
      unfinished: rows.filter((row) =>
        isUnsentReservedWithdrawStatus(row.status),
      ).length,
    };
  }

  private async questPointsThisMonth(
    id: Types.ObjectId,
    now: Date,
  ): Promise<number> {
    const { monthStart, nextMonthStart } = bangkokRewardPeriods(now);
    const rows = (await this.pointModel
      .find({
        user_id: idForms(id),
        createdAt: { $gte: monthStart, $lt: nextMonthStart },
      })
      .select({ _id: 0, type: 1, point: 1 })
      .lean()
      .maxTimeMS(READ_MAX_TIME_MS)
      .exec()) as unknown as { type?: unknown; point?: unknown }[];
    let net = 0;
    for (const row of rows) {
      const point = Number(row.point);
      if (!Number.isFinite(point)) continue;
      net += row.type === 'remove' ? -point : point;
    }
    return Math.max(0, Math.trunc(net));
  }

  private async membership(
    id: Types.ObjectId,
    now: Date,
    env: NodeJS.ProcessEnv,
  ): Promise<{
    label: string;
    gogopass: AdminV2MemberMergeAccount['gogopass'];
  }> {
    const row = (await this.membershipModel
      .findOne({ user_id: idForms(id) })
      .select(MEMBER_MERGE_MEMBERSHIP_PROJECTION)
      .lean()
      .maxTimeMS(READ_MAX_TIME_MS)
      .exec()) as unknown as MemberMergeMembershipRow | null;
    const tierId =
      row?.source === 'revenuecat' ? null : objectIdOf(row?.tier_id);
    const tier = tierId
      ? ((await this.membershipTierModel
          .findOne({ _id: tierId })
          .select({ _id: 0, name: 1 })
          .lean()
          .maxTimeMS(READ_MAX_TIME_MS)
          .exec()) as unknown as { name?: unknown } | null)
      : null;
    const tierName =
      typeof tier?.name === 'string' && tier.name.trim()
        ? tier.name.trim()
        : null;
    return {
      label: memberMergeMembershipLabel(row, tierName, now, env),
      gogopass: memberMergeGoGoPass(row, now, env),
    };
  }

  private async mergedInto(
    value: unknown,
  ): Promise<AdminV2MemberMergeClosedInto | null> {
    const keptId = objectIdOf(value);
    if (!keptId) return null;
    const kept = await this.user(keptId.toHexString());
    return {
      userId: keptId.toHexString(),
      name: kept ? memberMergeName(kept) : keptId.toHexString(),
    };
  }

  /** Who froze the wallet: the admin's username, else the id stored on the freeze. */
  private async adminName(value: unknown): Promise<string | null> {
    const stored = typeof value === 'string' ? value.trim() : '';
    if (!stored) return null;
    const adminId = objectIdOf(stored);
    if (!adminId) return stored;
    const admin = (await this.userAdminModel
      .findById(adminId)
      .select({ _id: 0, username: 1 })
      .lean()
      .maxTimeMS(READ_MAX_TIME_MS)
      .exec()) as unknown as { username?: unknown } | null;
    const username =
      typeof admin?.username === 'string' ? admin.username.trim() : '';
    return username || stored;
  }
}
