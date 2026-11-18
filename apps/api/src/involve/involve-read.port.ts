/**
 * The reads of the Involve module that only look (#6465 Part 4): the offer
 * category list, the duplicate-offer check, the fee rate, and a member's
 * conversion list. Nothing here writes, opens a transaction, takes a lock or
 * touches a balance.
 *
 * Each method sends the command `InvolveService` sent before the move and
 * returns only what the service reads. A store failure throws the store's
 * error, unchanged: no method answers empty, zero or `null` when the store
 * fails. Nothing here logs. No row carries a database type: an id is a
 * 24-digit hex string.
 *
 * `MongoInvolveReadAdapter` is the MongoDB side. Every adapter runs
 * `involve-read.port.contract.ts`.
 */

/**
 * One offer's category text. `categories` is left out when the offer has
 * none. An empty text is kept as `''`, so the caller skips both.
 */
export type OfferCategoryRow = { categories?: string };

/** An `offer_id` that more than one offer row holds. */
export type DuplicateOfferIdRow = {
  /** The shared `offer_id`; `null` for the offer rows that have none. */
  _id: number | null;
  /** How many offer rows hold it: two or more. */
  count: number;
};

/**
 * The two fee fields a member's conversion list reads. A stored row may lack
 * either one: the value is passed on as stored, so the caller sees the same
 * `undefined` it saw before the move.
 */
export type FeeRateRow = {
  /** The percentage GoGoCash keeps. */
  system: number;
  /** The global limit on what one conversion pays. */
  max_cap: number;
};

/** What a member's conversion list is read with. */
export type MemberConversionRead = {
  /** `FeeRateRow.system`. */
  feeSystemPercent: number;
  /** `FeeRateRow.max_cap`. */
  feeMaxCap: number;
  /** Purchases before this date have no Max cap. */
  maxCapEnforceFrom: Date;
  /**
   * Whether each row also carries `member_paid_only`, the facts the paid-only
   * cut-over reads. Without them the row has no such key.
   */
  paidOnlyFacts: boolean;
};

/**
 * One conversion of the member. `_id` is the row's id as hex. The other
 * fields are the ones the member's list shows: the stored conversion fields
 * it names, the offer's display name, the payout the wallet pays
 * (`payoutNew`), the canonical `conversion_status`, and the facts
 * (`member_hold`, and `member_paid_only` when asked) the caller turns into
 * the member's status word and removes before anything is sent.
 */
export type MemberConversionRow = { _id: string } & Record<string, any>;

export abstract class InvolveReadPort {
  /**
   * One row per offer row, in the store's natural order. Sends `find({})`
   * selecting `categories` only, read as documents, so the schema casts a
   * stored number to text. A row has no `_id` and no other offer field. An
   * offer with no category is a row with no `categories` key. Throws the
   * store's error.
   */
  abstract listOfferCategories(): Promise<OfferCategoryRow[]>;

  /**
   * Every `offer_id` that two or more offer rows hold, the most held first.
   * Sends `aggregate` with a `$group` on `offer_id` counting rows, a `$match`
   * on a count above 1, and a `$sort` on the count, descending. `source` is
   * not part of the key, so two rows of different networks with one
   * `offer_id` are a duplicate. Rows that have no `offer_id` count together
   * under `null`. Rows of equal count have no promised order. Throws the
   * store's error.
   */
  abstract findDuplicateOfferIds(): Promise<DuplicateOfferIdRow[]>;

  /**
   * The fee rate: the first row the store returns, read as a document so the
   * schema's casts apply. Sends `findOne()` with no filter, sort or
   * projection. Only `system` and `max_cap` leave the port. `null` when no
   * fee rate is stored. Throws the store's error.
   */
  abstract findFeeRate(): Promise<FeeRateRow | null>;

  /**
   * Every conversion of one member, newest first (`datetime_conversion`,
   * descending). Sends one `aggregate` on the conversions, with these stages
   * in this order: `$match` on the member's scope, `$addFields` for the hold
   * facts (and the paid-only facts when asked), `$addFields` for the
   * canonical status, `$lookup` of the offer, `$unwind` of it, the two
   * payout `$addFields`, `$project`, `$sort`.
   *
   * - The member's scope is their `user_id`, or, for a legacy row with no
   *   `user_id`, the exact tag `user_id:<hex>` in `aff_sub1`. Another
   *   member's row is never listed.
   * - The offer is the one of the conversion's own network (`source`, with
   *   `involve` for a row that has none) and `offer_id`, so one `offer_id`
   *   held by two networks never joins twice. A conversion with no offer is
   *   still listed.
   * - An id that is not an ObjectId throws before a command is sent, and so
   *   does a store failure.
   */
  abstract listMemberConversions(
    memberId: string,
    read: MemberConversionRead,
  ): Promise<MemberConversionRow[]>;
}
