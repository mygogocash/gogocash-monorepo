/**
 * The daily ops report's reads, as a port of the data-access layer (#6401
 * Part 8). `OpsDailyReportService` goes through it for every read of missing-
 * order claims, offers and conversions. `MongoDailyReportAdapter` is the
 * MongoDB side, and every adapter runs `daily-report.port.contract.ts`.
 *
 * The report only reads. No method writes, and no method returns a member's
 * name, email, phone or id: a claim group carries counts, dates and shop
 * names, and a conversion row carries the partner's status stamps only.
 *
 * A store failure throws. No method answers an empty list or a zero for one:
 * the service turns a failed read into "Could not be read" for that section,
 * and the other sections still go out.
 *
 * No method returns a store type. An offer id and a brand id cross as the
 * text of the id. A field a row does not have crosses as `null` in a claim
 * group, and as an absent key in the two row types that carry stored fields.
 */

/**
 * The shop names of one claim group. The snapshot pair is read off ONE order
 * of the group (the same order for both fields, never a name from one order
 * and a source from another), and a field that order lacks is `null`. Which
 * order is not promised: the MongoDB adapter reads the first one the server
 * hands the group, which with no index is the first stored, and a Postgres
 * adapter picks one the same way for both fields. The offer pair is read off
 * the offer whose id the group's orders carry; it is `null` when that offer
 * is gone, and for a field the offer lacks. `offerName` is
 * `offer_name_display`, else `offer_name`.
 */
export type ClaimGroupNames = {
  snapshotName: string | null;
  snapshotSource: string | null;
  offerName: string | null;
  offerSource: string | null;
};

/** Claims still at New, grouped per offer. `oldest` is the earliest `createdAt`. */
export type ClaimGroup = ClaimGroupNames & {
  count: number;
  oldest: Date | null;
};

/** Claims near the partner's deadline. `firstPurchase` is the earliest `purchase_date`. */
export type ClaimDueGroup = ClaimGroupNames & {
  count: number;
  firstPurchase: Date | null;
};

/** Claims the partner has not answered. `oldestSent` is the earliest `partner_submitted_at`. */
export type ClaimNoAnswerGroup = ClaimGroupNames & {
  count: number;
  oldestSent: Date | null;
};

/**
 * A live partner offer that belongs to a brand, with the fields the brand
 * page's country and liveness rules read and the fields the 05:00 refresh
 * writes. A field the stored offer lacks is absent. `_id` and `brand_id` are
 * the text of the ids.
 */
export type PartnerRefreshOffer = {
  _id: string;
  brand_id: string;
  source?: string | null;
  offer_id?: number;
  offer_name?: string;
  offer_name_display?: string;
  countries?: string | null;
  countries_iso?: string[];
  is_global?: boolean;
  disabled?: boolean;
  status?: string;
  partner_availability?: string;
  cashback_allowed?: boolean | null;
  partner_last_synced_at?: Date | null;
  partner_last_sync_state?: string | null;
  partner_last_sync_error?: string | null;
  updatedAt?: Date | null;
};

/**
 * What the confirmed check reads on one order a waiting postback names: the
 * partner's conversion id, and the status and partner stamps when the order
 * has them. Never a member field, an amount or a store id.
 */
export type OrderConfirmationRow = {
  conversion_id: number;
  source?: string | null;
  conversion_status?: string;
  partner_status?: string | null;
  partner_paid_at?: Date | null;
  partner_approved_at?: Date | null;
};

export abstract class DailyReportPort {
  /**
   * Missing-order claims whose status is `pending`, one group per offer id.
   * Claims that carry no offer id form one group together. A claim whose
   * offer is gone still counts, in the group of its own offer id, with the
   * offer's names `null`. A claim in another status is absent. The groups
   * come sorted by `count` descending, then by `oldest` ascending, a group
   * with no `oldest` first.
   */
  abstract unsentClaimGroups(): Promise<ClaimGroup[]>;

  /**
   * Missing-order claims whose status is `pending`, whose `purchase_date` is
   * at or after `purchasedFrom` and before `purchasedBefore`, and which no
   * partner record has answered (`partner_record_status` null or absent),
   * one group per offer id as `unsentClaimGroups` makes them. `firstPurchase`
   * is the earliest `purchase_date` of the group. A claim with no purchase
   * date is absent. The groups come sorted by `firstPurchase` ascending, then
   * by `count` descending.
   */
  abstract dueClaimGroups(
    purchasedFrom: Date,
    purchasedBefore: Date,
  ): Promise<ClaimDueGroup[]>;

  /**
   * Missing-order claims the team sent to the partner at least
   * `MISSING_ORDER_PARTNER_ANSWER_DAYS` days before `now` and that still have
   * no partner record: status `under_review` or the legacy `investigating`,
   * `partner_submitted_at` a date at or before that instant, and
   * `partner_record_status` null or absent. This is the admin list's own
   * filter (`missingOrderNoAnswerFilter`), so the list and the report cannot
   * disagree. One group per offer id as `unsentClaimGroups` makes them;
   * `oldestSent` is the earliest `partner_submitted_at`. The groups come
   * sorted by `oldestSent` ascending, then by `count` descending.
   */
  abstract unansweredClaimGroups(now: Date): Promise<ClaimNoAnswerGroup[]>;

  /**
   * The offers the 05:00 multi-partner refresh owns: live (`ACTIVE_OFFER_FILTER`:
   * not switched off, not `pending_review` or `rejected`, not `unavailable`,
   * and not marked as no cashback), from one of the partner sources
   * (`involve`, `optimise` or `accesstrade`), and with a brand. Each row has
   * exactly the stored fields among `PartnerRefreshOffer`'s, and no other. The
   * rows come in no promised order.
   */
  abstract partnerRefreshOffers(): Promise<PartnerRefreshOffer[]>;

  /**
   * How many conversions are a member's purchase still owed its points
   * (status `approved` or the legacy `paid`, `add_point` not true, a payout
   * above zero, not a quest or referral payout row, not quarantined, and
   * either a stored member id or an `aff_sub1` that is exactly `user_id:` and
   * 24 hex digits) and are NOT inside the award window of `windowDays` days
   * ending at `now`. A purchase is inside the window when its
   * `lifecycle_occurred_at` is at or after `now` minus `windowDays` days and
   * before `now`, or, when it has no `lifecycle_occurred_at` (a field that is
   * absent; a Postgres adapter reads a null column as absent), its
   * `datetime_conversion` is. `windowDays` is a positive whole number. The
   * count stops at the store's time limit of 20 seconds and then rejects.
   */
  abstract countOwedPurchasesOutsideWindow(
    now: Date,
    windowDays: number,
  ): Promise<number>;

  /**
   * The orders under the listed partner conversion ids whose source is
   * `involve` or is absent or null, each with exactly the stored fields among
   * `OrderConfirmationRow`'s. An id stored under more than one row comes back
   * once per row; an id with no order, and an order of another source, are
   * absent. The rows come in no promised order. An empty list answers an
   * empty list. The read stops at the store's time limit of 20 seconds and
   * then rejects.
   */
  abstract orderConfirmationRows(
    conversionIds: readonly number[],
  ): Promise<OrderConfirmationRow[]>;
}
