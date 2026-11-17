/**
 * Tracking-tap reports, as a port of the data-access layer (#6401 Part 6).
 * Three readers go through it: the failed-tap section of the daily report
 * (`TrackingTapsFailedTapsReader`), the weekly taps-versus-conversions report
 * and the daily shop-orders watch. `MongoTapReportsAdapter` is the MongoDB
 * side, and every adapter runs `tap-reports.port.contract.ts`.
 *
 * Every method is a read. A store failure throws, and no method answers an
 * empty list, `false`, `null` or zero for one: each caller decides what a
 * failure means (the watch saves a run as `taps_unreadable`, the weekly report
 * fails, the daily report prints "Could not be read"). The error is the
 * store's own, because the watch logs its code and name.
 *
 * Time limits and hints belong to the store. The watch's four reads
 * (`hasSuccessTapBefore`, `successTapWindowCounts`, `conversionWindowCounts`
 * and `offerNamesBounded`) stop at 60 seconds, and its two tap reads are
 * pinned to the result-time index, so a store without that index refuses
 * them. The other reads have no limit and no hint. The limit and the hint
 * are the adapter's, not arguments: a caller cannot change them.
 *
 * Counts come back as buckets in the shape the callers already read, in no
 * promised order, except `failedTapBuckets`, which puts the shop with the
 * most failures first. A bucket key that a row did not carry is absent, as
 * the grouping leaves it. No method reads or returns a member id.
 */

/** The instants the watch reads over: the baseline ends where the recent window starts. */
export type TapReportWindows = {
  readonly baselineStart: Date;
  readonly recentStart: Date;
  readonly recentEnd: Date;
};

/**
 * Failed taps of one shop, partner and country list, with how often each
 * failure code came up. `offer_id` is the partner's numeric offer id, and
 * `shop_id` is an Xtra shop.
 */
export type FailedTapBucket = {
  _id: {
    offer_id?: number | null;
    partner?: string | null;
    shop_id?: string | null;
    countries?: string[] | null;
  };
  failed: number;
  codes: Array<{ code?: string | null; n: number }>;
};

/** Successful taps of one programme in one range. `_id.source` is the tap's partner. */
export type TapCountBucket = {
  _id?: { source?: unknown; offer_id?: unknown };
  count?: unknown;
};

/** Successful taps of one programme before and after the recent window starts. */
export type TapWindowBucket = {
  _id?: { source?: unknown; offer_id?: unknown };
  baseline?: unknown;
  recent?: unknown;
};

/** The programme a conversion belongs to. A manual shop also carries its catalogue pair. */
export type ConversionProgrammeKey = {
  source?: unknown;
  offer_id?: unknown;
  catalog_offer_source?: unknown;
  catalog_offer_id?: unknown;
};

/** Partner orders of one programme in one range, with the highest order name seen. */
export type ConversionCountBucket = {
  _id?: ConversionProgrammeKey;
  count?: unknown;
  offer_name?: unknown;
};

/** Partner orders of one programme before and after the recent window starts. */
export type ConversionWindowBucket = {
  _id?: ConversionProgrammeKey;
  baseline?: unknown;
  recent?: unknown;
  offer_name?: unknown;
};

/** The shop-name fields of one offer. A field the offer lacks is absent. */
export type TapReportOfferName = {
  offer_id?: number;
  source?: string;
  offer_name?: string;
  offer_name_display?: string;
};

export abstract class TapReportsPort {
  /**
   * True when a tap row of any result has `occurred_at` strictly before
   * `before`. A tap at `before` does not count. No hint, no time limit.
   */
  abstract hasTapBefore(before: Date): Promise<boolean>;

  /**
   * Failed taps with `occurred_at` in `[from, to)`, grouped by offer, partner,
   * shop and countries, most failures first. A success, a row before `from`
   * and a row at `to` are absent. A failure that lacks a partner, an offer,
   * a shop, countries or a code still counts, under a key without it. No
   * hint, no time limit.
   */
  abstract failedTapBuckets(from: Date, to: Date): Promise<FailedTapBucket[]>;

  /**
   * The count stored for a Bangkok day (`YYYY-MM-DD`), as stored, or `null`
   * when that day has no row. Another day's count is never returned.
   */
  abstract droppedTapCount(dayKey: string): Promise<number | null>;

  /**
   * The name fields of every offer whose partner offer id is in `offerIds`,
   * under any source, and nothing else: no store id, no other field. No time
   * limit.
   */
  abstract offerNames(
    offerIds: readonly number[],
  ): Promise<TapReportOfferName[]>;

  /**
   * Successful taps with `occurred_at` in `[from, to)` and a numeric offer id,
   * counted per partner and offer. No hint, no time limit.
   */
  abstract successTapCounts(from: Date, to: Date): Promise<TapCountBucket[]>;

  /**
   * Partner orders with `datetime_conversion` in `[from, to)` and a numeric
   * offer id, counted per programme. Payouts GoGoCash minted (quest rewards
   * and referral bonuses) are absent. No time limit.
   */
  abstract conversionCounts(
    from: Date,
    to: Date,
  ): Promise<ConversionCountBucket[]>;

  /**
   * True when a successful tap has `occurred_at` strictly before `before`. A
   * failure and a tap at `before` do not count. Hinted to the result-time
   * index, limited to 60 seconds: a store without that index throws.
   */
  abstract hasSuccessTapBefore(before: Date): Promise<boolean>;

  /**
   * Successful taps with a numeric offer id and `occurred_at` in
   * `[baselineStart, recentEnd)`, counted per partner and offer, split at
   * `recentStart`: a tap before it is baseline, a tap at it is recent.
   * Hinted to the result-time index, limited to 60 seconds.
   */
  abstract successTapWindowCounts(
    windows: TapReportWindows,
  ): Promise<TapWindowBucket[]>;

  /**
   * Partner orders with a numeric offer id and `datetime_conversion` in
   * `[baselineStart, recentEnd)`, counted per programme, split at
   * `recentStart` the same way. Minted payouts are absent. Limited to 60
   * seconds.
   */
  abstract conversionWindowCounts(
    windows: TapReportWindows,
  ): Promise<ConversionWindowBucket[]>;

  /** `offerNames` for the watch: the same rows, limited to 60 seconds. */
  abstract offerNamesBounded(
    offerIds: readonly number[],
  ): Promise<TapReportOfferName[]>;
}
