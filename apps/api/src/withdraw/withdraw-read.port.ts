import type { Types } from 'mongoose';

import type { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import type { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import type { User } from 'src/user/schemas/user.schema';

import type { FeeRate } from './schemas/feeRate.schema';
import type { Withdraw } from './schemas/withdraw.schema';

/**
 * WithdrawReadPort: the read side of `withdraw` (#6405 Part 24).
 * `MongoWithdrawReadAdapter` is the MongoDB side, and every adapter runs
 * `withdraw-read.port.contract.ts`.
 *
 * This first slice holds the balance gate's reads: the ten reads
 * `WithdrawService.checkWithdraw` and `checkWithdrawMyCashback` send to work
 * out what a member may withdraw. Every withdrawal, the wallet summary and
 * the admin wallet tile pass through them. Nothing here writes, and no read
 * joins a transaction. The other member reads (`listCheckWithdrawNew`,
 * `findAll`, `detailWithdraw`) join the port in the next pull request of
 * Part 24, and Part 25 moves the service onto it.
 *
 * Ids: a member id or MyCashback id handed in as text is one the gate has
 * already checked with `isValidObjectId`. A member's own rows are found under
 * the id as an ObjectId, as main reads them: a row stored under the hex text
 * is not found.
 *
 * Two kinds of row come back:
 * - a member and the fee row are read whole and hydrated on main, then
 *   answered as `toObject()`: every stored field, the schema's defaults
 *   filled in (a member with no `market` is `TH`, a fee row with no regions
 *   has an empty list) and each value cast to its schema type;
 * - every other row is plain and as stored (`.lean()`): ids stay ObjectIds,
 *   numbers stay the doubles they were stored as, and no default is added.
 *
 * A store failure rejects: no method answers null or an empty list for a
 * database that is down, and no method logs.
 */

/** A member row, whole, as a hydrated read answers it. */
export type WithdrawMemberRow = User & { _id: Types.ObjectId };

/** The fee row, whole, as a hydrated read answers it. */
export type WithdrawFeeRateRow = FeeRate & { _id: Types.ObjectId };

/**
 * One withdrawable conversion of the member, as stored, plus what the gate's
 * pipeline adds: `offer` (the one catalogue row its source and offer id
 * name, when there is one), `max_cap` (the cap it pays under) and
 * `catalog_policy_resolved`.
 */
export type WithdrawableConversionRow = {
  currency?: string;
  payout: number;
  offer_name?: string;
  max_cap?: number;
  datetime_conversion?: Date | string | null;
  createdAt?: Date | string | null;
  conversion_id?: string | number | null;
  // #3106 saved purchase-time terms (storedPurchaseTerms).
  terms_fee_percent?: unknown;
  terms_max_cap?: unknown;
  [key: string]: unknown;
};

/**
 * A withdrawal row, plain and as stored. A lean read returns a stored value
 * unchanged, so `amount_total` may be stored as text (`'7.5'`) and not as the
 * number the schema declares: a consumer reads it as stored.
 */
export type WithdrawLeanRow = Omit<Withdraw, 'amount_total'> & {
  _id: Types.ObjectId;
  amount_total: number | string;
};

/** A wallet adjustment row, plain and as stored. */
export type WalletAdjustmentLeanRow = WalletAdjustment & {
  _id: Types.ObjectId;
};

/** A MyCashback account row, plain and as stored. */
export type MyCashbackAccountLeanRow = UserMyCashback & {
  _id: Types.ObjectId;
};

export abstract class WithdrawReadPort {
  /** The member whose `_id` is this id, whole, or null when no row has it. */
  abstract findMember(memberId: string): Promise<WithdrawMemberRow | null>;

  /**
   * One fee row, whole, in the store's natural order (no sort is sent, as on
   * main), or null when there is none.
   */
  abstract findFeeRate(): Promise<WithdrawFeeRateRow | null>;

  /**
   * The member's withdrawable conversions
   * (`buildWithdrawableUserConversionsFilter`, with the Confirmed cut-over
   * `paidOnlyFrom` and the held-order switch the process runs with), each
   * joined to its catalogue row and given the cap it pays under
   * (`buildConversionMaxCapExpression(feeMaxCap)`) and whether its manual
   * policy is resolved. In no promised order.
   */
  abstract withdrawableConversions(
    memberId: Types.ObjectId,
    paidOnlyFrom: Date | null,
    feeMaxCap: number,
  ): PromiseLike<WithdrawableConversionRow[]>;

  /**
   * The member's GoGoCash withdrawals that hold money: no MyCashback account
   * (`mycashback_id` stored as an empty list) and a reserved status, spelled
   * exactly as `reservedWithdrawStatusMongoMatch` spells it.
   */
  abstract reservedWithdrawals(
    memberId: Types.ObjectId,
  ): Promise<WithdrawLeanRow[]>;

  /** Every wallet adjustment of the member, in no promised order. */
  abstract walletAdjustments(
    memberId: Types.ObjectId,
  ): Promise<WalletAdjustmentLeanRow[]>;

  /** The MyCashback account with this `_id`, or null. */
  abstract findMyCashbackAccount(
    accountId: string,
  ): Promise<MyCashbackAccountLeanRow | null>;

  /**
   * The member who holds this MyCashback account in `mycashback_linked_ids`,
   * whole, or null when nobody does or the id is not an id
   * (`buildMyCashbackLinkOwnerFilter`). Without a usable id nothing is read.
   */
  abstract findMyCashbackOwner(
    accountId: Types.ObjectId | string,
  ): Promise<WithdrawMemberRow | null>;

  /** The MyCashback accounts with these `_id`s, in no promised order. */
  abstract myCashbackAccounts(
    accountIds: Types.ObjectId[],
  ): Promise<MyCashbackAccountLeanRow[]>;

  /**
   * The withdrawals booked against any of these MyCashback accounts that
   * hold money (a reserved status) and that no operator has voided
   * (`mycashback_voided_at` null or absent), whoever they are booked under:
   * there is no `user_id` clause, on purpose (#810).
   */
  abstract myCashbackReservedWithdrawals(
    accountIds: Types.ObjectId[],
  ): Promise<WithdrawLeanRow[]>;
}
