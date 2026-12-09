import type { Types } from 'mongoose';
import type { NetLedgerRow } from './net-ledger-points';

/**
 * The Point ledger reads of `PointService` (#6403 Part 11c-1): the balance,
 * the net points of one action, the other-purchase-credit check, the referral
 * list with its friend summary, and the monthly sums per quest window.
 *
 * Every method is a read. None writes, none takes a session, and none runs in
 * a transaction. A refused read rejects with the store's own error; no method
 * answers an empty or zero result for a failure. Rows come back as stored
 * (plain objects, ids as stored, no schema defaults), except
 * `referralCreditRows`, whose rows are hydrated documents turned into plain
 * objects (see there).
 *
 * Ids are passed as ObjectIds. The sums (`pointTotal`, `pointsInWindow`) and
 * `hasOtherPurchaseCredit` send their filters uncast, so they match only a
 * row that stores an ObjectId `user_id`.
 */

/** A member's id, as `findMember` answers it. */
export type PointLedgerMember = { _id: Types.ObjectId };

/** A friend the member invited (`User.referred_by` holds the inviter's hex id). */
export type PointLedgerInvitedFriend = {
  _id: unknown;
  username?: unknown;
  createdAt?: unknown;
};

/** A referral payout row, with the five fields the friend summary reads. */
export type PointLedgerReferralPayout = {
  _id?: unknown;
  referee_id?: unknown;
  bonus_amount?: unknown;
  idempotency_key?: unknown;
  voided_at?: unknown;
  createdAt?: unknown;
};

/** A referral bonus conversion row, with the fields its state is read from. */
export type PointLedgerReferralBonus = {
  _id?: unknown;
  referral_bonus_payout_key?: unknown;
  conversion_status?: unknown;
  referral_bonus_settled_at?: unknown;
  referral_bonus_reversal_open_at?: unknown;
  referral_bonus_reversal_final_at?: unknown;
};

/** A quest that is not a draft, as stored; the monthly sums read its dates. */
export type PointLedgerQuestWindow = {
  start_date: Date;
  end_date: Date;
};

/** One quest window's sum and the rows it counted; no order is promised. */
export type PointLedgerWindowSum = {
  totalPoints: number;
  list_of_point: Array<{
    point?: unknown;
    conversion_id?: unknown;
    action?: unknown;
    createdAt?: unknown;
  }>;
};

export abstract class PointLedgerReadPort {
  /**
   * The member with this `_id`, or null when there is none. Only `_id` is
   * answered.
   */
  abstract findMember(id: Types.ObjectId): Promise<PointLedgerMember | null>;

  /**
   * The sum of `point` over the member's rows of one `type` (`add` or
   * `remove`); 0 when the member has no such row. Amounts that are not
   * numbers are skipped, as `$sum` skips them.
   */
  abstract pointTotal(
    userId: Types.ObjectId,
    type: 'add' | 'remove',
  ): Promise<number>;

  /**
   * The member's `add` and `remove` rows of one action, with `point` and
   * `type` only. The read stops after 2 s of server time (`maxTimeMS`) and
   * rejects with MaxTimeMSExpired.
   */
  abstract netLedgerRowsForAction(
    userId: Types.ObjectId,
    action: string,
  ): Promise<NetLedgerRow[]>;

  /**
   * True when the member holds an `add` row of a purchase credit action
   * (`PURCHASE_CREDIT_ACTIONS`) for this conversion whose `idempotency_key` is
   * not `payoutKey`. The conversion id matches every stored form
   * (`conversionIdForms`: as given, as text, and as a number when the text is
   * one). A row with no `idempotency_key` counts. The filter is sent
   * uncast, so the text form is not dropped.
   */
  abstract hasOtherPurchaseCredit(
    userId: Types.ObjectId,
    conversionId: unknown,
    payoutKey: string,
  ): Promise<boolean>;

  /**
   * The member's `referral` rows (legacy flat bonuses), with `user_id` and
   * `referral_id` each populated as `{ _id, username }` from users (null when
   * no user has the id). The rows are read as documents, so the schema's
   * defaults are filled in, and answered as plain objects (`toObject()`).
   * No order is promised.
   */
  abstract referralCreditRows(
    userId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>>;

  /**
   * The members whose `referred_by` is exactly `inviterHex`, with `_id`,
   * `username` and `createdAt` only. No order is promised.
   */
  abstract invitedFriends(
    inviterHex: string,
  ): Promise<PointLedgerInvitedFriend[]>;

  /**
   * The distinct `user_id` of the approved conversions of these friends
   * (`approvedConversionStatusMongoMatchUserScoped`), leaving out synthetic
   * payout rows (`notASyntheticPayoutFilter`): a friend's own referral bonus
   * or quest prize is not a purchase.
   */
  abstract approvedPurchaserIds(
    friendIds: readonly Types.ObjectId[],
  ): Promise<unknown[]>;

  /**
   * The inviter's referral payout rows for these friends, with `referee_id`,
   * `bonus_amount`, `idempotency_key`, `voided_at` and `createdAt`.
   */
  abstract referralPayouts(
    referrerId: Types.ObjectId,
    friendIds: readonly Types.ObjectId[],
  ): Promise<PointLedgerReferralPayout[]>;

  /**
   * The inviter's most recent referral bonus conversion (latest
   * `datetime_conversion`), with `currency` only, or null.
   */
  abstract latestReferralBonusCurrency(
    referrerId: Types.ObjectId,
  ): Promise<{ currency?: unknown } | null>;

  /**
   * The conversions whose `referral_bonus_payout_key` is one of these keys
   * and is stored as text, with the key and the four state fields.
   */
  abstract referralBonusRows(
    payoutKeys: readonly string[],
  ): Promise<PointLedgerReferralBonus[]>;

  /** Every quest whose `publication_status` is not `draft`, as stored. */
  abstract publishedQuests(): Promise<PointLedgerQuestWindow[]>;

  /**
   * The member's `add` rows that fall in [start, end], both ends included,
   * by the `datetime_conversion` of the conversion in `conversion` whose
   * `conversion_id` matches, or by the row's own `createdAt` when no
   * conversion matches. A row matching several conversions counts once per
   * conversion. Null when no row falls in the window.
   */
  abstract pointsInWindow(
    userId: Types.ObjectId,
    start: Date,
    end: Date,
  ): Promise<PointLedgerWindowSum | null>;
}
