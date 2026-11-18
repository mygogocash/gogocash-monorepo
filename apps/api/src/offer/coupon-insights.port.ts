/**
 * The coupon insights the offer module reads and writes outside a transaction
 * (#6463 Part 14): `POST /offer/coupons/:couponId/events` (a public view or
 * code copy), `POST /offer/coupons/:couponId/redemptions` (a trusted
 * redemption) and `GET /offer/coupons/:couponId/insights` (the admin's metrics
 * page). `MongoCouponInsightsAdapter` is the MongoDB side. Every adapter runs
 * `coupon-insights.port.contract.ts`.
 *
 * `CouponInsightsService` keeps every decision: the id check, the dedupe key,
 * the admin's country scope, the page and its bounds, the usage and the copy
 * rate. The port only reads and writes rows, and each method sends ONE store
 * call (the two coupon reads send two: the coupon, then its offer), so the
 * service sends the commands it sent before the move, in the same order.
 *
 * Rows are plain objects. Identifiers are 24-hex strings. Dates stay dates. A
 * stored field comes back as it is stored, so a field the type calls a number
 * can be text in a legacy row. A store failure throws: a call never answers
 * `false`, `0`, `null` or `[]` for a database that is down. The only error a
 * method turns into an answer is the store refusing a write as a duplicate
 * key, on the two `record...Once` methods. Nothing here logs.
 *
 * The coupon reads hold the offer beside the coupon in `offer_id`, which is
 * what `populate('offer_id')` put there before the move: the offer, `null` when
 * the coupon names an offer that is not stored (or stores `null`), and no key
 * at all when the coupon stores none. The offer is read once, and not at all
 * when the coupon names none.
 */

/** The country fields of an offer: what the admin's scope reads. */
export type OfferCountries = {
  _id: string;
  countries_iso?: readonly string[] | null;
  countries?: string | null;
};

/** The offer beside a coupon on the insights page: its names and countries. */
export type InsightsOffer = OfferCountries & {
  offer_name?: string;
  offer_name_display?: string;
};

/**
 * The coupon of the insights page: only the fields it shows, each when the
 * coupon stores it, and its offer in `offer_id` (see the top of this file).
 */
export type CouponInsightsRow = {
  _id: string;
  name: string;
  code?: string;
  discount?: number;
  quantity_used?: number;
  offer_id?: InsightsOffer | null;
};

/**
 * The coupon as the country scope reads it: its `_id` and its offer's `_id` and
 * country fields, each when stored, and nothing else of either.
 */
export type CouponOfferScopeRow = {
  _id: string;
  offer_id?: OfferCountries | null;
};

/** The three facts a coupon holds. A customer sends the first two. */
export type CouponActivityKind = 'view' | 'copy' | 'redemption';

/** A view or a code copy a customer sent. */
export interface EngagementFact {
  /** 24-hex id of the coupon. */
  couponId: string;
  /** One value for one fact: a repeat of the same fact has the same key. */
  dedupeKey: string;
  eventType: 'view' | 'copy';
  occurredAt: Date;
}

/** A redemption an operator confirmed. */
export interface RedemptionFact {
  couponId: string;
  dedupeKey: string;
  occurredAt: Date;
  referenceId: string;
  recordedByAdminId: string;
  /** A field left `undefined` is not stored. */
  recordedByAdminEmail?: string;
  userEmail?: string;
  userId?: string;
}

/** Whether a call stored the fact (`true`) or the key was already stored. */
export type RecordedAnswer = { recorded: boolean };

/** Which redemptions of a coupon one page holds. */
export interface RedemptionPage {
  /** How many redemptions come before the page. */
  skip: number;
  /** The most redemptions the page holds, at least 1. */
  limit: number;
}

/** A stored redemption, whole: every field the row stores, as stored. */
export type RedemptionRow = {
  _id: string;
  occurred_at: Date | string;
  reference_id?: string;
} & Record<string, unknown>;

export abstract class CouponInsightsPort {
  /**
   * Whether a coupon with this id (24-hex) is stored. An archive mark does not
   * hide it. A missing coupon answers `false`; a database that is down throws.
   */
  abstract couponExists(couponId: string): Promise<boolean>;

  /**
   * The coupon with its offer's country fields, for the admin's scope check:
   * `_id`, and `offer_id` as the top of this file says, holding the offer's
   * `_id`, `countries_iso` and `countries` that it stores and no other field.
   * `null` for a coupon that is not stored.
   */
  abstract findCouponOfferScope(
    couponId: string,
  ): Promise<CouponOfferScopeRow | null>;

  /**
   * The coupon the insights page shows: `_id`, `name`, `code`, `discount` and
   * `quantity_used` that it stores, and its offer in `offer_id` with `_id`,
   * `offer_name`, `offer_name_display`, `countries_iso` and `countries` that
   * the offer stores. Nothing else of either. `null` for a coupon that is not
   * stored.
   */
  abstract findCouponForInsights(
    couponId: string,
  ): Promise<CouponInsightsRow | null>;

  /**
   * Stores the view or copy unless a row with the same `dedupeKey` is stored.
   * Answers `{ recorded: true }` when it stored the row and `{ recorded: false
   * }` when the key was there: the stored row is left as it is. Two calls at
   * once with one key store one row, and one of them answers `true`. A write
   * the store refuses as a duplicate key answers `{ recorded: false }`; every
   * other failure throws, and is never an answer.
   */
  abstract recordEngagementOnce(fact: EngagementFact): Promise<RecordedAnswer>;

  /**
   * The same for a redemption: the row is stored once for a `dedupeKey`, and a
   * repeat leaves the stored row as it is, whatever the repeat carries.
   */
  abstract recordRedemptionOnce(fact: RedemptionFact): Promise<RecordedAnswer>;

  /**
   * How many facts of this kind the coupon holds. Another coupon's facts and
   * the coupon's facts of another kind are not counted.
   */
  abstract countActivities(
    couponId: string,
    kind: CouponActivityKind,
  ): Promise<number>;

  /**
   * One page of the coupon's redemptions, the newest `occurred_at` first and,
   * for the same time, the higher `_id` first. A page past the last answers
   * `[]`. The rows are whole, as stored: the page was read with no projection.
   * Another coupon's redemptions and the coupon's views and copies are not in
   * it.
   */
  abstract listRedemptions(
    couponId: string,
    page: RedemptionPage,
  ): Promise<RedemptionRow[]>;

  /**
   * Makes the coupon's `quantity_used` the larger of what it stores and
   * `atLeast`, and never lowers it. A stored count is read as a number first: a
   * number as it is, text that is a number as that number, and text that is not
   * a number, `null` and no field at all as 0. A count of another type is read
   * the way MongoDB's `$convert` to a double reads it. A coupon that is not
   * stored is not created and nothing fails; another coupon is left as it is.
   */
  abstract raiseQuantityUsed(couponId: string, atLeast: number): Promise<void>;
}
