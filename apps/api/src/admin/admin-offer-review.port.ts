/**
 * AdminOfferReviewPort: the data-access port of the offer review methods of
 * the root file `admin/admin.service.ts` (#6402 Part 42): approve and reject,
 * a programme's country membership, its member-rate check (with Fee
 * Structure and the programme's Shopee Xtra shops) and its terms history.
 * `AdminService` makes these reads and writes only through it, and
 * `MongoAdminOfferReviewAdapter` is the MongoDB side; every adapter runs
 * `admin-offer-review.port.contract.ts`. The offer save (`updateOffer`,
 * `acceptOfferPartnerCurrency`) is Part 43: it reads Fee Structure and the
 * Xtra shops through this port's two reads, as it read them before.
 *
 * Each method is one call the service sent before the move, call for call.
 * The programmes, Fee Structure, the Xtra shops and the terms versions belong
 * to other modules (`offer`, `withdraw`, `involve-xtra`); the admin service
 * reads and writes them here as it did before the move (#6402 question 2,
 * option A). Who may read or write a programme is decided in the service and
 * is not changed here.
 *
 * Rows: no store document and no BSON value crosses the port. An id leaves as
 * its 24 lower-case hex characters, wherever it sits in a row; dates stay
 * dates; every other stored value leaves as stored. A programme id is taken
 * as 24 hex characters in either case (the service refuses any other id
 * first); a method handed an id that cannot be one rejects.
 *
 * Failures: a store failure rejects; no method answers null, an empty list or
 * a row for a database that is down. No method throws at once, and none logs.
 */

/** A programme's markets, as stored: `_id`, and the two market fields it stores. */
export type OfferMarketsRow = {
  readonly _id: string;
  readonly countries_iso?: readonly string[] | null;
  readonly countries?: string | null;
};

/** A membership change: add a market to `countries_iso`, or remove it. */
export type OfferMarketChange = {
  readonly op: 'add' | 'remove';
  readonly market: string;
};

/** A programme's `_id` and `countries_iso` after a membership change, as stored. */
export type OfferMarketListRow = {
  readonly _id: string;
  readonly countries_iso?: unknown;
};

/**
 * A programme as stored, for the approve and reject checks: every stored
 * field, no default filled in, its ids as text. The fields the checks read
 * are named, as stored values.
 */
export type OfferReviewRow = {
  readonly _id: string;
  readonly countries_iso?: readonly string[] | null;
  readonly countries?: string | null;
  readonly status?: unknown;
  readonly disabled?: unknown;
  readonly cashback_allowed?: unknown;
  readonly offer_name?: unknown;
  readonly offer_name_display?: unknown;
  readonly partner_display_name?: unknown;
  readonly source?: unknown;
  readonly tracking_link?: unknown;
  readonly commission_store?: unknown;
  readonly product_type?: unknown;
} & Readonly<Record<string, unknown>>;

/**
 * A programme as a review wrote it, as the offer schema reads it back: every
 * stored field, with the schema's defaults for the paths the row lacks and
 * each value cast to its path's type, its ids as text.
 */
export type ReviewedOfferRow = { readonly _id: string } & Readonly<
  Record<string, unknown>
>;

/**
 * What an approval writes beside `status: 'approved'`. A name is written only
 * when given (the partner's name filled into an empty one). A cashback answer
 * is written only when given, and then only to a programme still unanswered.
 */
export type OfferApproval = {
  readonly reviewed_by: string;
  readonly reviewed_at: Date;
  readonly offer_name?: string;
  readonly offer_name_display?: string;
  readonly cashback_allowed?: boolean;
};

/** What a rejection writes beside `status: 'rejected'` and `extra_store: false`. */
export type OfferRejection = {
  readonly reviewed_by: string;
  readonly reviewed_at: Date;
  readonly rejection_reason: string;
};

/** The programme fields the member-rate check reads, the ones the row stores. */
export type MemberRateOfferRow = {
  readonly _id: string;
  readonly source?: unknown;
  readonly offer_id?: unknown;
  readonly offer_name?: unknown;
  readonly offer_name_display?: unknown;
  readonly commission_store?: unknown;
  readonly commissions?: unknown;
  readonly product_type?: unknown;
  readonly upsize_special_commission?: unknown;
  readonly upsize_product_types?: unknown;
  readonly countries?: string | null;
  readonly countries_iso?: readonly string[] | null;
};

/** One Xtra shop as the member-rate check reads it: `_id` and four fields, the ones it stores. */
export type XtraShopRow = {
  readonly _id: string;
  readonly shopId?: unknown;
  readonly shopName?: unknown;
  readonly cashbackRate?: unknown;
  readonly commissionRateRaw?: unknown;
};

/**
 * Fee Structure as its schema reads it back: every stored field, with the
 * schema's defaults and casts (`system` is a number), its ids as text.
 */
export type FeeStructureRow = { readonly system?: unknown } & Readonly<
  Record<string, unknown>
>;

/** The programme fields the terms history reads, the ones the row stores. */
export type TermsHistoryOfferRow = {
  readonly _id: string;
  readonly source?: unknown;
  readonly offer_id?: unknown;
  readonly countries?: string | null;
  readonly countries_iso?: readonly string[] | null;
};

/**
 * Which terms versions are one programme's own (#3106): the key every offer
 * version records, as the purchase stamp joins on it.
 */
export type OfferTermsKey = {
  /** The partner as versions record it: the programme's `source`, or `involve`. */
  readonly offerSource: string;
  /**
   * The partner's id for the programme as versions record it: one value
   * (null when it has no numeric one), or a number and null where two saves
   * recorded it two ways. A version matches when it records one of them.
   */
  readonly offerIds: readonly [number | null] | readonly [number, null];
  /** The programme's own `_id`, which each of its versions carries as `offer_ref`. */
  readonly offerRef: string;
};

/** A terms version as stored: every stored field, no default filled in, its ids as text. */
export type OfferTermsVersionRow = { readonly _id: string } & Readonly<
  Record<string, unknown>
>;

export abstract class AdminOfferReviewPort {
  /** The programme of this id: its `_id` and the market fields it stores; null when none has it. */
  abstract offerMarkets(offerId: string): Promise<OfferMarketsRow | null>;

  /**
   * Adds the market to the programme's `countries_iso` unless the list holds
   * it already (a list it lacks starts as that one market), or removes every
   * copy of it; stamps `updatedAt`, and changes no other field and no other
   * programme. Answers the programme's `_id` and `countries_iso` as written,
   * or null when no programme has the id. A stored `countries_iso` that is
   * not a list rejects, and nothing is written.
   */
  abstract changeOfferMarket(
    offerId: string,
    change: OfferMarketChange,
  ): Promise<OfferMarketListRow | null>;

  /** The programme of this id, every stored field; null when none has it. */
  abstract offerToReview(offerId: string): Promise<OfferReviewRow | null>;

  /**
   * Approves the programme of this id: sets `status: 'approved'` and the
   * approval's fields, removes `rejection_reason`, stamps `updatedAt`, and
   * changes no other field and no other programme. With a cashback answer,
   * writes only while the programme's stored answer is unanswered (null, or
   * none stored). Answers the programme as written; null, and nothing is
   * written, when no programme has the id or (with an answer) its answer is
   * already stored.
   */
  abstract approveOffer(
    offerId: string,
    approval: OfferApproval,
  ): Promise<ReviewedOfferRow | null>;

  /**
   * Rejects the programme of this id: sets `status: 'rejected'`,
   * `extra_store: false` and the rejection's fields, stamps `updatedAt`, and
   * changes no other field and no other programme. Answers the programme as
   * written; null, and nothing is written, when no programme has the id.
   */
  abstract rejectOffer(
    offerId: string,
    rejection: OfferRejection,
  ): Promise<ReviewedOfferRow | null>;

  /** The programme of this id, the fields the member-rate check reads; null when none has it. */
  abstract memberRateOffer(offerId: string): Promise<MemberRateOfferRow | null>;

  /**
   * The programme's active Shopee Xtra shops (`active` true, source
   * `involve_shopeextra`), in the order the store holds them; an empty list
   * when it has none, or when this adapter has no Xtra shop store.
   */
  abstract activeXtraShops(offerId: string): Promise<XtraShopRow[]>;

  /** Fee Structure: the first row the store holds; null when it holds none. */
  abstract feeStructure(): Promise<FeeStructureRow | null>;

  /** The programme of this id, the fields the terms history reads; null when none has it. */
  abstract termsHistoryOffer(
    offerId: string,
  ): Promise<TermsHistoryOfferRow | null>;

  /**
   * The programme's terms versions (scope `offer`, the key's partner, one of
   * its ids, and its `offer_ref`), newest `effective_from` first and, within
   * one instant, newest `_id` first; an empty list when it has none.
   * `undefined` when this adapter has no terms history store, and nothing is
   * read.
   */
  abstract offerTermsVersions(
    key: OfferTermsKey,
  ): Promise<OfferTermsVersionRow[] | undefined>;
}
