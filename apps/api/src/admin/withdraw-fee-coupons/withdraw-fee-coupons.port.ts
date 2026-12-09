import type { Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';
import type { WithdrawFeeCoupon } from 'src/withdraw/schemas/withdraw-fee-coupon.schema';

/**
 * #6405 Part Q1a, PR B: the withdrawal fee coupon admin routes' data access
 * (`WithdrawFeeCouponsService`). The service keeps every rule: the market
 * scope, the approver and Super Admin checks, the field rules, the status
 * words and the summary's sums. The port reads and writes the coupons, and
 * reads the coupons' standing uses (redemptions) and their withdrawals'
 * currency for the summary, as the service did before the move.
 *
 * A coupon row is the stored row: every field the store holds, the id the
 * store's own (an ObjectId on MongoDB), dates as Dates. A store failure
 * rejects from every method; no method answers an empty list, a zero or a
 * null when the store fails.
 */
export type WithdrawFeeCouponRecord = WithdrawFeeCoupon & {
  _id: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
};

/** A new coupon's fields, as the service builds them (`create`). */
export type NewWithdrawFeeCoupon = Pick<
  WithdrawFeeCoupon,
  | 'code'
  | 'name'
  | 'discount_mode'
  | 'discount_value'
  | 'currency'
  | 'start_at'
  | 'end_at'
  | 'disabled'
  | 'quantity_used'
  | 'unlimited_quantity'
  | 'usage_per_user'
  | 'applies_to'
> &
  Partial<
    Pick<WithdrawFeeCoupon, 'description' | 'quantity' | 'min_withdraw_amount'>
  >;

/**
 * The fields an edit sets, in the order it sets them. A key that is present
 * is set, also to `undefined` (which removes the stored value); a key that
 * is absent is left as stored.
 */
export type WithdrawFeeCouponEdit = Partial<
  Pick<
    WithdrawFeeCoupon,
    | 'start_at'
    | 'end_at'
    | 'name'
    | 'description'
    | 'discount_mode'
    | 'discount_value'
    | 'currency'
    | 'disabled'
    | 'unlimited_quantity'
    | 'quantity'
    | 'usage_per_user'
    | 'applies_to'
    | 'min_withdraw_amount'
  >
>;

/** The fields the summary's status words read, with the coupon's id. */
export type WithdrawFeeCouponStatusRow = Pick<
  WithdrawFeeCoupon,
  'start_at' | 'end_at' | 'quantity_used' | 'unlimited_quantity'
> &
  Partial<Pick<WithdrawFeeCoupon, 'disabled' | 'quantity'>> & {
    _id: Types.ObjectId;
  };

/** A standing use of a coupon (a redemption), as stored. */
export type WithdrawFeeCouponUseRow = {
  _id: Types.ObjectId;
  coupon_id: Types.ObjectId;
  withdraw_id: Types.ObjectId;
  /** As stored: a number, or any other value a bad row holds. */
  discount_amount?: unknown;
  createdAt: Date;
};

/** A withdrawal's id and its currency as stored (absent when not stored). */
export type WithdrawFeeCouponWithdrawalRow = {
  _id: Types.ObjectId;
  currency?: unknown;
};

export abstract class WithdrawFeeCouponsPort {
  /**
   * One page of the coupon list: the coupons `search` matches, newest
   * `createdAt` first, `skip` rows passed over, at most `limit` answered.
   * A blank or absent `search` matches every coupon; otherwise it is
   * trimmed, cut at 100 characters and matched as text (each character as
   * itself, any case) inside the code or the name.
   */
  abstract listNewestFirst(
    search: string | undefined,
    skip: number,
    limit: number,
  ): Promise<WithdrawFeeCouponRecord[]>;

  /** How many coupons `search` matches, by the list's own rule. */
  abstract count(search: string | undefined): Promise<number>;

  /**
   * The summary's coupons: every coupon `search` matches (the list's rule,
   * no paging), each with its id and the fields its status word reads, in
   * the store's order. Bounded by the summary's read time limit
   * (`ADMIN_V2_SUMMARY_MAX_TIME_MS`): a read that passes it rejects. Rejects
   * before any read when this adapter cannot also read the uses and the
   * withdrawals the summary reads next.
   */
  abstract findStatusRows(
    search: string | undefined,
  ): Promise<WithdrawFeeCouponStatusRow[]>;

  /**
   * Every standing use of the coupons `couponIds` names, in the store's
   * order, with the summary's read time limit.
   */
  abstract findUses(
    couponIds: readonly Types.ObjectId[],
  ): Promise<WithdrawFeeCouponUseRow[]>;

  /**
   * The withdrawals `withdrawIds` names that are stored, each with its
   * currency, in the store's order, with the summary's read time limit. A
   * withdrawal that is not stored is not answered.
   */
  abstract findWithdrawalCurrencies(
    withdrawIds: readonly Types.ObjectId[],
  ): Promise<WithdrawFeeCouponWithdrawalRow[]>;

  /**
   * Stores a new coupon in the run `tx` and answers it as stored (with its
   * id, defaults and times). A code already stored ends the run with
   * `DuplicateKeyError`, after one attempt.
   */
  abstract insertCoupon(
    coupon: NewWithdrawFeeCoupon,
    tx: TransactionToken,
  ): Promise<WithdrawFeeCouponRecord>;

  /**
   * Edits coupon `id` in the run `tx`: reads it, hands the coupon as read to
   * `decide` (each stored field reads as stored; on MongoDB it is the loaded
   * document itself, which `decide` only reads), sets the fields `decide`
   * answers in their order, writes them with the schema's checks of the
   * whole row, and answers the row as written. Answers null, without calling
   * `decide`, when no coupon has that id. An error `decide` throws reaches
   * the caller unchanged and nothing is written.
   */
  abstract editCoupon(
    id: string,
    decide: (
      coupon: Readonly<WithdrawFeeCouponRecord>,
    ) => WithdrawFeeCouponEdit,
    tx: TransactionToken,
  ): Promise<WithdrawFeeCouponRecord | null>;
}
