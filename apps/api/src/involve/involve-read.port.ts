/**
 * The reads of the Involve module that only look (#6465 Parts 4 and 5a): the
 * offer category list, the duplicate-offer check, the fee rate, a member's
 * conversion list, and the reads the click preflight makes before a link is
 * minted or a click is recorded. Nothing here writes, opens a transaction,
 * takes a lock or touches a balance.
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

/**
 * What the click preflight reads of an offer row (#6465 Part 5a). Every
 * field is optional: a stored row may lack it, and then the row lacks the
 * key, so the caller sees the same `undefined` it saw before the move. A
 * value is passed on as stored, with no cast (these rows are read as plain
 * rows), and a field the caller does not read is never in the row.
 */

/** The offer the legacy `create-affiliate` checks (#2835). */
export type LegacyMintOfferRow = {
  offer_id?: number;
  merchant_id?: number;
  preview_url?: string;
  tracking_link?: string;
  merchant_domains?: string[];
};

/** The Involve offer an Xtra click is registered against. `_id` is hex. */
export type XtraOfferRow = {
  _id: string;
  merchant_id?: number;
  offer_name?: string;
  offer_name_display?: string;
};

/** What to look an Xtra shop up with. */
export type XtraShopRead = {
  /** The parent offer's `_id`, as hex. */
  offerId: string;
  shopId: number;
  /** A shop whose `periodEnd` is before this is over. The caller's clock. */
  now: Date;
};

/** The Xtra shop's link and name. */
export type XtraShopRow = { trackingLink?: string; shopName?: string };

/** The admin-curated offer a manual click is activated from. */
export type ManualOfferRow = {
  merchant_id?: number;
  tracking_link?: string;
  provider_offer_id?: number;
  provider_merchant_id?: number;
  tracking_period_mode?: string;
  tracking_days?: number;
  confirm_days?: number;
  validation_terms?: number;
  flow_type?: string;
  max_cap?: number;
  currency?: string;
  updatedAt?: Date;
};

/** The global limit on what one conversion pays, as stored. */
export type FeeMaxCapRow = { max_cap?: number };

/**
 * The offer a mint attempt runs on. `_id` is hex: a caller that needs an
 * `ObjectId` for a write builds it from this.
 */
export type MintOfferRow = {
  _id: string;
  offer_id?: number;
  merchant_id?: number;
  offer_name?: string;
  preview_url?: string;
  tracking_link?: string;
  provider_offer_id?: number;
  provider_merchant_id?: number;
  consecutive_mint_failures?: number;
  mint_circuit_last_failure_at?: Date | null;
};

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

  /**
   * The live Involve or legacy offer the legacy `create-affiliate` mints
   * against (#2835). Sends `findOne` on the offers with this filter, in this
   * key order: `$or` of `source: 'involve'` and `source` absent, `offer_id`,
   * `merchant_id`, then the catalogue's liveness rule (`disabled` not true,
   * `status` neither `pending_review` nor `rejected`, `partner_availability`
   * not `unavailable`, `cashback_allowed` not false). It selects `source
   * offer_id merchant_id preview_url tracking_link merchant_domains` and reads
   * plain rows, so a stored value is passed on with no cast. `source` is
   * selected and never leaves the port. A row whose `source` is stored as
   * null is not a legacy row here. `null` when no row matches. Throws the
   * store's error.
   */
  abstract findLegacyMintOffer(
    offerId: number,
    merchantId: number,
  ): Promise<LegacyMintOfferRow | null>;

  /**
   * The Involve offer an Xtra click is registered against. Sends `findOne`
   * on the offers with `offer_id`, `source: 'involve'` (a row with no
   * `source` is not this offer) and the catalogue's liveness rule, selecting
   * `_id offer_id merchant_id offer_name offer_name_display`, as plain rows.
   * `offer_id` is selected and never leaves the port. `null` when no row
   * matches. Throws the store's error.
   */
  abstract findXtraOffer(offerId: number): Promise<XtraOfferRow | null>;

  /**
   * The Xtra shop of one offer that is still serving. Sends `findOne` on the
   * Xtra shops with `source: 'involve_shopeextra'`, `shopId`, `offerId` (as an
   * `ObjectId`), `active: true`, and a `$or` of `periodEnd` null, `periodEnd`
   * absent and `periodEnd` at or after `now`, selecting `trackingLink
   * shopName`, as plain rows. `null` when no shop matches. A `read.offerId`
   * that is not an ObjectId throws before a command is sent, and so does a
   * store failure.
   */
  abstract findActiveXtraShop(read: XtraShopRead): Promise<XtraShopRow | null>;

  /**
   * The approved, live manual offer a manual click is activated from. Sends
   * `findOne` on the offers with `offer_id`, `source: 'manual'`, `status:
   * 'approved'` (a row with no `status` is not approved), `disabled` not true
   * and `cashback_allowed` not false, selecting `offer_id merchant_id
   * tracking_link provider_offer_id provider_merchant_id tracking_period_mode
   * tracking_days confirm_days validation_terms flow_type max_cap currency
   * updatedAt`, as plain rows. `offer_id` is selected and never leaves the
   * port. `null` when no row matches. Throws the store's error.
   */
  abstract findManualOffer(offerId: number): Promise<ManualOfferRow | null>;

  /**
   * The global Max cap of the fee rate: the first row the store returns, as
   * plain rows. Sends `findOne` with the empty filter, selecting `max_cap`.
   * This is not `findFeeRate`, which sends `findOne()` with no argument and
   * reads a document, so the schema's casts apply there and not here. `null`
   * when no fee rate is stored. Throws the store's error.
   */
  abstract findFeeMaxCap(): Promise<FeeMaxCapRow | null>;

  /**
   * The offer a mint attempt runs on. Sends `findOne` on the offers with
   * `offer_id`, `source` in `involve` or null, `disabled` not true, `status`
   * neither `pending_review` nor `rejected`, `cashback_allowed` not false, and
   * the mint lookup's availability rule: `partner_availability` not
   * `unavailable`, or a row the circuit hid itself (`partner_hidden_reason:
   * 'mint_failures'`) that has reached the failure threshold. It selects
   * `offer_id merchant_id offer_name preview_url tracking_link
   * provider_offer_id provider_merchant_id consecutive_mint_failures
   * mint_circuit_last_failure_at`, as plain rows. `null` when no row matches.
   * Throws the store's error.
   */
  abstract findMintOffer(offerId: number): Promise<MintOfferRow | null>;

  /**
   * Whether any Involve or legacy offer row holds this `offer_id`, live or not.
   * Sends `findOne` on the offers with `offer_id` and `source` in `involve` or
   * null, and no other condition, selecting `_id`, as plain rows. A disabled,
   * rejected, unavailable or cashback-forbidden row counts: that is what a
   * mint refuses to run on. Throws the store's error.
   */
  abstract involveOfferRowExists(offerId: number): Promise<boolean>;
}
