/**
 * MemberActivityPort: the data-access port of the admin member page's
 * timeline (#6402 Part 7). `MemberActivityService` reads the store only
 * through it, and `MongoMemberActivityAdapter` is the MongoDB side. Every
 * adapter runs `member-activity.port.contract.ts`. Nothing here writes.
 *
 * Every method is a read the service sent before the move, call for call:
 * the MyCashback account behind an id, the fee rate, and for each event type
 * one page of the member's rows and their count. The fee rates, accounts,
 * withdrawals, purchases, wallet lines, points and invited friends belong to
 * `withdraw`, `user`, `point` and the money core, and are read here as they
 * were before the move (#6402 question 2, option A).
 *
 * No method returns a store type. A member id crosses as text, 24 hex
 * characters in lower case, and the adapter turns it back into the store's
 * own kind where it filters on it. A row has the fields its read projects: a
 * field the stored record lacks is absent, one stored as null stays null,
 * every other value crosses as stored, and the record's own id crosses as
 * text in `_id`.
 *
 * A store failure rejects: no method answers an empty list, a zero or a
 * missing row for a database that is down. No method logs.
 */
import type { AdminCountrySet } from '../scope/admin-geo-scope';
import type { MemberActivityCoreType } from './member-activity.types';

/** The kind of record an event type is read from. */
export type MemberActivitySource =
  'withdraw' | 'conversion' | 'adjustment' | 'point' | 'friend';

/**
 * The record each event type is read from, and the row field that dates the
 * event: the read keeps rows whose field holds a date, sorts on it, and the
 * service dates the event by it. A withdrawal makes up to four events, each
 * with its own time; a rejection has no time of its own, so `updatedAt`.
 */
export const MEMBER_ACTIVITY_EVENT_READS: Readonly<
  Record<
    MemberActivityCoreType,
    { source: MemberActivitySource; timeField: string }
  >
> = Object.freeze({
  withdrawal_requested: { source: 'withdraw', timeField: 'createdAt' },
  withdrawal_approved: { source: 'withdraw', timeField: 'approved_at' },
  withdrawal_paid: { source: 'withdraw', timeField: 'paid_at' },
  withdrawal_rejected: { source: 'withdraw', timeField: 'updatedAt' },
  withdrawal_returned: { source: 'withdraw', timeField: 'returned_at' },
  cashback_tracked: { source: 'conversion', timeField: 'datetime_conversion' },
  cashback_approved: {
    source: 'conversion',
    timeField: 'lifecycle_occurred_at',
  },
  reward: { source: 'conversion', timeField: 'datetime_conversion' },
  invite_reward: { source: 'conversion', timeField: 'datetime_conversion' },
  wallet_credit: { source: 'adjustment', timeField: 'createdAt' },
  wallet_debit: { source: 'adjustment', timeField: 'createdAt' },
  points_earned: { source: 'point', timeField: 'createdAt' },
  points_removed: { source: 'point', timeField: 'createdAt' },
  invite_joined: { source: 'friend', timeField: 'createdAt' },
});

/** The MyCashback account behind an id: its id as text. */
export type MyCashbackAccountRow = { _id: string };

/**
 * The fee rate as stored: the fee GoGoCash keeps, in percent, and the global
 * Max cap. Each field is absent when the stored row lacks it, and crosses as
 * stored otherwise (the conversion read turns it into a number).
 */
export type MemberActivityFeeRate = { system?: unknown; max_cap?: unknown };

/** One event type's read for one member. */
export type MemberActivityEventQuery = {
  type: MemberActivityCoreType;
  /** The member, 24 hex characters in lower case. */
  memberId: string;
  /** The first instant kept, when the range has a start. */
  start?: Date;
  /** The first instant past the range, when it has an end. */
  endExclusive?: Date;
  /**
   * The text to look for, or empty for no search. A row is kept when its id
   * is the text (24 hex characters, in either case) or, for the types that
   * have one, when its text field contains it: a purchase's shop name, a
   * wallet line's reason. Case is ignored and every character matches
   * itself. A type with no text field, searched for text that is not an id,
   * has no rows and sends no read.
   */
  search: string;
  /** The admin's markets: only the friends read is scoped by them. */
  countrySet: AdminCountrySet;
};

/**
 * A row of an event read. Withdrawals: `status amount_total amount_net
 * currency createdAt updatedAt approved_at paid_at returned_at`. Purchases
 * and payouts: `offer_name quest_synthetic_reward conversion_status currency
 * payout payoutNew datetime_conversion lifecycle_occurred_at
 * referral_bonus_reversal_open_at referral_bonus_reversal_final_at`, where
 * `payoutNew` is what the wallet pays and is read only with a fee rate.
 * Wallet lines: `type amount currency reason createdAt` and the `kind` and
 * `subject` of `partner_reversal`. Points: `type point action createdAt`.
 * Friends: `createdAt`.
 */
export type MemberActivityEventRow = Record<string, unknown> & {
  _id: string;
};

export abstract class MemberActivityPort {
  /**
   * The MyCashback account whose id is `id` (24 hex characters in lower
   * case), or null when there is none. A member's own id is not an account.
   */
  abstract findMyCashbackAccount(
    id: string,
  ): Promise<MyCashbackAccountRow | null>;

  /** The fee rate stored first, or null when none is stored. */
  abstract firstFeeRate(): Promise<MemberActivityFeeRate | null>;

  /**
   * The member's newest `limit` rows of `query.type`: the rows of the type's
   * record that are the member's, of the type, dated by a date in the range,
   * and found by the search. Newest first by the type's time field, and the
   * higher id first when two share a time.
   *
   * A purchase is the member's through its `user_id` or its legacy
   * `aff_sub1` link. A friend is a member the member invited, in Thailand,
   * and in one of `query.countrySet`'s markets. With a fee rate, a purchase's
   * `payoutNew` is its amount after the fee and the Max cap of its own shop
   * (the first stored shop row of its network and offer id, a row with no
   * network being Involve's), else the global cap; without one it has none.
   */
  abstract eventRows(
    query: MemberActivityEventQuery,
    limit: number,
    fee: MemberActivityFeeRate | null,
  ): Promise<MemberActivityEventRow[]>;

  /** How many rows `eventRows` keeps for `query`, whatever the limit. */
  abstract countEvents(query: MemberActivityEventQuery): Promise<number>;
}
