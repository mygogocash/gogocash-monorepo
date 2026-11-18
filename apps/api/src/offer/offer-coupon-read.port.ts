/**
 * The brand coupons the offer module reads outside a transaction (#6463
 * Part 13): `GET /offer/get-coupon` (the admin list), `GET
 * /offer/get-coupon-id/:offerId` (a shop's public coupons), `GET
 * /offer/public-coupons` (every live coupon) and the live coupons the brand
 * card tags read. `MongoOfferCouponReadAdapter` is the MongoDB side. Every
 * adapter runs `offer-coupon-read.port.contract.ts`.
 *
 * `OfferService` keeps every decision: the admin's country scope, whether a
 * search is blank, which coupon a customer may see (`isPublicCouponEligible`),
 * what a customer is shown (`pickPublicCoupon`) and the shop's name. The port
 * only reads rows. The coupon writes and the three transactions stay in the
 * service until Part 15, and `CouponInsightsService` until Part 14.
 *
 * Rows are plain objects. Identifiers are hex strings. Dates stay dates. A
 * store failure throws: a call never answers `[]`, `0` or an empty list for a
 * database that is down. Nothing here logs.
 *
 * Each read holds the offer beside its coupons in `offer_id`, which is what
 * `populate('offer_id')` put there before the move: the offer, `null` when the
 * coupon names an offer that is not stored (or stores `null`), and no key at
 * all when the coupon stores none. The offer is read once for the whole page,
 * and not at all when no coupon on it names one.
 */
import type { AdminCountrySet } from 'src/admin/scope/admin-geo-scope';

/** A stored coupon. Identifiers are strings. No bson value. */
export type CouponRow = { _id: string } & Record<string, unknown>;

/** The offer beside a coupon in the admin list: its `_id` and its name. */
export type CouponListOffer = { _id: string; offer_name?: unknown };

/**
 * A coupon in the admin list, with its offer in `offer_id` (see the top of
 * this file). Every other field is the coupon's own, as the schema reads it: a
 * field the coupon lacks is filled with the schema's default (`quantity_used`
 * 0, `disabled` false), and a stored field the schema does not declare is
 * kept. A stored `offer_id` the schema cannot read as an id is left out.
 */
export type CouponWithOfferRow = Omit<CouponRow, 'offer_id'> & {
  offer_id?: CouponListOffer | null;
};

/** The offer beside a public coupon: its `_id` and the fields the read names. */
export type PublicCouponOffer = { _id: string } & Record<string, unknown>;

/**
 * A coupon of the public reads, with its offer in `offer_id` (see the top of
 * this file). Only the fields of `PUBLIC_COUPON_READ_FIELDS` that the coupon
 * stores, and its `_id`, with no default filled in.
 */
export type PublicCouponRow = Omit<CouponRow, 'offer_id'> & {
  offer_id?: PublicCouponOffer | null;
};

/**
 * What a customer may be shown of a coupon (`pickPublicCoupon`'s allowlist).
 * The window, the code, the discount, the rules and the terms; never who
 * archived it or when it was written.
 */
export const PUBLIC_COUPON_FIELDS = [
  '_id',
  'name',
  'description',
  'code',
  'code_enabled',
  'offer_id',
  'start_date',
  'end_date',
  'start_time',
  'end_time',
  'eligibility',
  'min_spend',
  'min_spend_currency',
  'max_cap',
  'max_cap_enabled',
  'max_cap_currency',
  'discount',
  'discount_type',
  'discount_currency',
  'quantity',
  'unlimited_amount_enabled',
  'one_time_use_enabled',
  'usage_per_user',
  'terms_and_conditions',
] as const;

/**
 * The fields the public reads take from a coupon: the allowlist, and the two
 * the eligibility rule reads (`disabled`, `quantity_used`) that never leave.
 */
export const PUBLIC_COUPON_READ_FIELDS = [
  ...PUBLIC_COUPON_FIELDS,
  'disabled',
  'quantity_used',
] as const;

/** The offer fields beside a shop's own coupons: no brand mark is needed. */
export const SHOP_COUPON_OFFER_FIELDS = [
  'offer_name',
  'offer_name_display',
  'tracking_link',
  'brand_id',
] as const;

/**
 * The offer fields beside the cross-brand browse (#2611): the same, and the
 * circle mark, because a list across brands has to say whose coupon each row
 * is.
 */
export const BROWSE_COUPON_OFFER_FIELDS = [
  'offer_name',
  'offer_name_display',
  'tracking_link',
  'logo_circle',
  'brand_id',
] as const;

/** Which coupons of the admin list a read is about. */
export interface CouponListQuery {
  /**
   * Only the coupons of these offers (24-hex ids). Absent: every offer. An
   * empty list holds no offer, so it holds no coupon.
   */
  offerIds?: readonly string[];
  /**
   * Text a coupon's name or code contains, in any case. Every character is
   * literal: `.*(` finds a name or code that holds those three characters. It
   * is not trimmed. Absent finds every coupon.
   */
  search?: string;
}

/** Which rows of the admin list one page holds. */
export interface CouponPage {
  /** How many of the matching coupons come before the page. */
  skip: number;
  /** The most coupons the page holds. `0` holds every coupon, as a store reads it. */
  limit: number;
}

export abstract class OfferCouponReadPort {
  /**
   * The ids of the offers a country set may see, each once: offers flagged
   * `is_global`, and offers listing one of the countries, `INTERNATIONAL` or
   * `GLOBAL` in `countries_iso`. An empty set sees no offer. `'all'` (a head
   * office admin) sees every offer.
   */
  abstract findOfferIdsInCountrySet(
    countrySet: AdminCountrySet,
  ): Promise<string[]>;

  /**
   * One page of the coupons that are not archived (a stored `archived_at`, even
   * a null one, archives a coupon) and match the query, each with its offer
   * (`offer_id`: `_id` and `offer_name`, nothing else of the offer). No order is
   * promised, and none is sent. `skip` past the coupons answers `[]`.
   */
  abstract listCoupons(
    query: CouponListQuery,
    page: CouponPage,
  ): Promise<CouponWithOfferRow[]>;

  /** How many coupons the query holds, whatever the page: `listCoupons` pages through them. */
  abstract countCoupons(query: CouponListQuery): Promise<number>;

  /**
   * The coupons of one offer (24-hex id) that are not archived, with the fields
   * of `PUBLIC_COUPON_READ_FIELDS` and, in `offer_id`, the offer's
   * `SHOP_COUPON_OFFER_FIELDS` that it stores. Soonest `end_date` first, then
   * the newest `createdAt` first. A coupon that stores its offer id as text is
   * not the offer's coupon.
   */
  abstract findPublicCouponsOfOffer(
    offerId: string,
  ): Promise<PublicCouponRow[]>;

  /**
   * Every coupon that is not archived, soonest `end_date` first and then newest
   * `createdAt` first, cut to the first `limit`, with the fields of
   * `PUBLIC_COUPON_READ_FIELDS` and, in `offer_id`, the offer's
   * `BROWSE_COUPON_OFFER_FIELDS` that it stores. The cut comes before any
   * eligibility rule the caller applies.
   */
  abstract findPublicCoupons(limit: number): Promise<PublicCouponRow[]>;

  /**
   * The coupons of these offers (24-hex ids) that are not archived, whole, as
   * stored: every field, and no default filled in. `[]` holds no offer and so
   * no coupon. No order is promised.
   */
  abstract findLiveCouponsOfOffers(
    offerIds: readonly string[],
  ): Promise<CouponRow[]>;
}
