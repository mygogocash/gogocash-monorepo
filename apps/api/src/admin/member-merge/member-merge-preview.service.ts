import {
  BadRequestException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';

import {
  ADMIN_V2_MEMBER_MERGE_BAD_ID_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_BALANCE_UNAVAILABLE_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION,
  ADMIN_V2_MEMBER_MERGE_SAME_ACCOUNT_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_UNKNOWN_KEPT_NAME,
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
  requireAdminGeoAccess,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import { isAccountDisabled } from '../wallets/frozen-wallet-refusal';
import {
  MEMBER_MERGE_MEMBERSHIP_PROJECTION,
  MEMBER_MERGE_SCOPE_PROJECTION,
  MEMBER_MERGE_USER_PROJECTION,
  isoOrNull,
  memberMergeDeletion,
  memberMergeGoGoPassOf,
  memberMergeIdForms,
  memberMergeKeptName,
  memberMergeMarket,
  memberMergeMembershipLabel,
  memberMergeName,
  memberMergePhone,
  memberMergePointer,
  memberMergeSameFacts,
  memberMergeSignInMethods,
  memberMergeTierRow,
  type MemberMergeMembershipRow,
  type MemberMergeUserRow,
} from './member-merge-facts';
import { isMemberMergeEnabled } from './member-merge-switch';

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
/** What naming a kept account reads: its name, erasure and market. */
const MEMBER_MERGE_KEPT_NAME_PROJECTION = {
  _id: 1,
  username: 1,
  anonymized_at: 1,
  market: 1,
} as const;
/** Each read stops after this long instead of scanning on. */
const READ_MAX_TIME_MS = 5_000;
/** One row per stored id form at most (`uniq_membership_user_id`); a bound, not a page. */
const MEMBERSHIP_ROWS_MAX = 10;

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

const ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

/** An app error code (`MANUAL_CASHBACK_POLICY_UNRESOLVED`), else `none`. */
function balanceErrorCode(error: HttpException): string {
  const response = error.getResponse();
  const code =
    typeof response === 'object' && response !== null
      ? (response as { code?: unknown }).code
      : undefined;
  return typeof code === 'string' && ERROR_CODE.test(code) ? code : 'none';
}

/**
 * #4336 slice A: `GET /admin/member-merges/preview`, the merge compare sheet
 * (boards 10A and 10C) typed in `packages/contracts/src/admin-v2-member-merge.ts`.
 * Read only: it writes nothing, and the merge write is a separate route.
 *
 * Order: either id not 24 hex is 400, the same id twice is 400, either
 * member unknown is 404, either member outside the admin's markets is 403,
 * all before any fact is read, from rows holding only the id and market
 * (#4336 slice B1). An erased account is shown, not hidden: it is a block
 * (`erased`), and its name reads "Deleted member". A balance the withdraw
 * gate cannot read right now is the contract's one 503.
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
 * - gogopass / membership: every `memberships` row under either id form,
 *   chosen by rule (`memberMergeGoGoPassOf`, `memberMergeTierRow`).
 * - mergedInto: `users.merged_into_user_id`, failing closed, and that
 *   account's name when it is inside the admin's markets.
 *
 * `blocked` is the contract's shared `adminV2MemberMergeBlock`, the same
 * order the admin mock uses; `switched_off` while MEMBER_MERGE_ENABLED is not
 * the literal `1`.
 */
@Injectable()
export class MemberMergePreviewService {
  private readonly logger = new Logger(MemberMergePreviewService.name);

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
    access: AdminGeoAccess,
    now: Date = new Date(),
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<AdminV2MemberMergePreviewResponse> {
    // #5601 follow-up 21: the admin's scope, with no default. A call without
    // one (or with one whose halves disagree) is refused before anything is
    // read, never read as head office.
    requireAdminGeoAccess(access);
    const memberHex = memberId(userId);
    const otherHex = memberId(otherUserId);
    if (!memberHex || !otherHex) {
      throw new BadRequestException(ADMIN_V2_MEMBER_MERGE_BAD_ID_MESSAGE);
    }
    if (memberHex === otherHex) {
      throw new BadRequestException(ADMIN_V2_MEMBER_MERGE_SAME_ACCOUNT_MESSAGE);
    }

    // L1 (#5165 review): ids and markets only, until both are in scope.
    const [memberScope, otherScope] = await Promise.all([
      this.user(memberHex, MEMBER_MERGE_SCOPE_PROJECTION),
      this.user(otherHex, MEMBER_MERGE_SCOPE_PROJECTION),
    ]);
    if (!memberScope || !otherScope) {
      throw new NotFoundException(ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE);
    }
    assertInScope(marketCodesOf(memberScope), access.countrySet);
    assertInScope(marketCodesOf(otherScope), access.countrySet);

    const [member, other] = await Promise.all([
      this.user(memberHex),
      this.user(otherHex),
    ]);
    if (!member || !other) {
      throw new NotFoundException(ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE);
    }
    const [memberAccount, otherAccount] = await Promise.all([
      this.account(member, access, now, env),
      this.account(other, access, now, env),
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

  private async user(
    hex: string,
    projection: Record<string, 1> = MEMBER_MERGE_USER_PROJECTION,
  ): Promise<MemberMergeUserRow | null> {
    const [row] = (await this.userModel
      .find({ _id: mongoose.trusted({ $in: [new Types.ObjectId(hex)] }) })
      .select(projection)
      .lean()
      .maxTimeMS(READ_MAX_TIME_MS)
      .exec()) as unknown as MemberMergeUserRow[];
    return row ?? null;
  }

  private async account(
    user: MemberMergeUserRow,
    access: AdminGeoAccess,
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
          $or: [
            { user_id: memberMergeIdForms(id) },
            { aff_sub1: affSub1ForUserId(id) },
          ],
        })
        .maxTimeMS(READ_MAX_TIME_MS)
        .exec(),
      this.userModel
        .countDocuments({ referred_by: hex })
        .maxTimeMS(READ_MAX_TIME_MS)
        .exec(),
      this.withdrawals(id),
      this.withdrawMethodModel
        .countDocuments({ user_id: memberMergeIdForms(id) })
        .maxTimeMS(READ_MAX_TIME_MS)
        .exec(),
      this.questPointsThisMonth(id, now),
      this.membership(id, now, env),
      this.mergedInto(user.merged_into_user_id, access),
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
      // #5862 X3: the credit refusals' own predicate (#5325, #5376).
      disabled: isAccountDisabled(user),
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
    let balance: { totalPayoutTHB?: unknown };
    try {
      balance = await this.withdrawService.checkWithdraw(
        hex,
        HQ_ACCESS,
        BALANCE_READ_FX,
      );
    } catch (error) {
      // L7 (#5165 review): the balance gate's own refusals (503 while an
      // offer policy is verified or an FX rate cannot be read, 400 with no
      // fee setting) become the contract's one 503, so the page's Try again
      // has a defined answer. Any other error passes through unchanged.
      if (
        error instanceof HttpException &&
        (error.getStatus() === 503 || error.getStatus() === 400)
      ) {
        // #5199 security review O1: keep the cause for the operator. Status
        // and code only: no member id, no message text.
        this.logger.warn(
          `member merge preview: wallet balance unavailable (status ${error.getStatus()}, code ${balanceErrorCode(error)})`,
        );
        throw new ServiceUnavailableException(
          ADMIN_V2_MEMBER_MERGE_BALANCE_UNAVAILABLE_MESSAGE,
        );
      }
      throw error;
    }
    return cutMoney2(Number(balance.totalPayoutTHB));
  }

  private async withdrawals(
    id: Types.ObjectId,
  ): Promise<{ total: number; unfinished: number }> {
    const rows = (await this.withdrawModel
      .find({ user_id: memberMergeIdForms(id) })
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
        user_id: memberMergeIdForms(id),
        createdAt: mongoose.trusted({ $gte: monthStart, $lt: nextMonthStart }),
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
    // L3 (#5165 review): every row under either id form, chosen by rule.
    const rows = (await this.membershipModel
      .find({ user_id: memberMergeIdForms(id) })
      .select(MEMBER_MERGE_MEMBERSHIP_PROJECTION)
      .limit(MEMBERSHIP_ROWS_MAX)
      .lean()
      .maxTimeMS(READ_MAX_TIME_MS)
      .exec()) as unknown as MemberMergeMembershipRow[];
    const gogopass = memberMergeGoGoPassOf(rows, now, env);
    if (gogopass) return { label: 'GoGoPass', gogopass };
    const row = memberMergeTierRow(rows, now);
    const tierId = objectIdOf(row?.tier_id);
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
      gogopass: null,
    };
  }

  /**
   * The account this one went into. L4 (#5165 review): any stored pointer
   * reads as merged, even one that is not an id. L5: the kept account is a
   * third member, so its name is shown only inside the admin's markets (its
   * id otherwise), and the controller adds its id to the read log.
   */
  private async mergedInto(
    value: unknown,
    access: AdminGeoAccess,
  ): Promise<AdminV2MemberMergeClosedInto | null> {
    const pointer = memberMergePointer(value);
    if (!pointer.merged) return null;
    if (!pointer.keptId) {
      return { userId: '', name: ADMIN_V2_MEMBER_MERGE_UNKNOWN_KEPT_NAME };
    }
    const keptHex = pointer.keptId.toHexString();
    const kept = await this.user(keptHex, MEMBER_MERGE_KEPT_NAME_PROJECTION);
    return {
      userId: keptHex,
      name: memberMergeKeptName(kept, pointer.keptId, access),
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
