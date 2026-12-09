import {
  BadRequestException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Types } from 'mongoose';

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

import { isUnsentReservedWithdrawStatus } from 'src/withdraw/withdraw-status';
import {
  BALANCE_READ_FX,
  WithdrawService,
} from 'src/withdraw/withdraw.service';
import { bangkokRewardPeriods } from '../rewards/rewards-summary';
import {
  HQ_ACCESS,
  assertInScope,
  marketCodesOf,
  requireAdminGeoAccess,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { isAccountDisabled } from '../wallets/frozen-wallet-refusal';
import {
  isoOrNull,
  memberMergeDeletion,
  memberMergeGoGoPassOf,
  memberMergeKeptName,
  memberMergeMarket,
  memberMergeMembershipLabel,
  memberMergeName,
  memberMergePhone,
  memberMergePointer,
  memberMergeSameFacts,
  memberMergeSignInMethods,
  memberMergeTierRow,
  type MemberMergeUserRow,
} from './member-merge-facts';
import { isMemberMergeEnabled } from './member-merge-switch';
import {
  MemberMergePort,
  type MemberMergeUserFields,
} from './member-merge.port';

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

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
 *
 * #6405 Part 6a: every read goes through `MemberMergePort`
 * (`MongoMemberMergeAdapter` on MongoDB), which takes lower-case hex ids and
 * sends the same reads, with the same 5-second limit, that this service sent.
 */
@Injectable()
export class MemberMergePreviewService {
  private readonly logger = new Logger(MemberMergePreviewService.name);

  constructor(
    private readonly memberMergePort: MemberMergePort,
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
      this.user(memberHex, 'scope'),
      this.user(otherHex, 'scope'),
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

  private user(
    hex: string,
    fields: MemberMergeUserFields = 'facts',
  ): Promise<MemberMergeUserRow | null> {
    return this.memberMergePort.findMember(hex, fields);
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
      this.memberMergePort.countConversions(hex),
      this.memberMergePort.countInvitedFriends(hex),
      this.withdrawals(hex),
      this.memberMergePort.countPayoutMethods(hex),
      this.questPointsThisMonth(hex, now),
      this.membership(hex, now, env),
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
    hex: string,
  ): Promise<{ total: number; unfinished: number }> {
    const rows = await this.memberMergePort.withdrawalStatuses(hex);
    return {
      total: rows.length,
      unfinished: rows.filter((row) =>
        isUnsentReservedWithdrawStatus(row.status),
      ).length,
    };
  }

  private async questPointsThisMonth(hex: string, now: Date): Promise<number> {
    const { monthStart, nextMonthStart } = bangkokRewardPeriods(now);
    const rows = await this.memberMergePort.pointMovements(
      hex,
      monthStart,
      nextMonthStart,
    );
    let net = 0;
    for (const row of rows) {
      const point = Number(row.point);
      if (!Number.isFinite(point)) continue;
      net += row.type === 'remove' ? -point : point;
    }
    return Math.max(0, Math.trunc(net));
  }

  private async membership(
    hex: string,
    now: Date,
    env: NodeJS.ProcessEnv,
  ): Promise<{
    label: string;
    gogopass: AdminV2MemberMergeAccount['gogopass'];
  }> {
    // L3 (#5165 review): every row under either id form, chosen by rule.
    const rows = await this.memberMergePort.memberships(hex);
    const gogopass = memberMergeGoGoPassOf(rows, now, env);
    if (gogopass) return { label: 'GoGoPass', gogopass };
    const row = memberMergeTierRow(rows, now);
    const tierId = objectIdOf(row?.tier_id);
    const tier = tierId
      ? await this.memberMergePort.membershipTierName(tierId.toHexString())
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
    const kept = await this.user(keptHex, 'kept_name');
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
    const admin = await this.memberMergePort.adminUsername(
      adminId.toHexString(),
    );
    const username =
      typeof admin?.username === 'string' ? admin.username.trim() : '';
    return username || stored;
  }
}
