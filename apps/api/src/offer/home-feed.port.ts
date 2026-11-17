/**
 * Home feed's port of the data-access layer (#6463 Part 4). The four
 * catalogue reads that build one market snapshot go through it. Mapping,
 * the in-memory gates and the snapshot cache stay in `HomeFeedService`.
 * `MongoHomeFeedAdapter` is the MongoDB side. Every adapter runs
 * `home-feed.port.contract.ts`.
 *
 * A store failure throws. The service already logs that as
 * `home_feed_snapshot_failed` and retries on the next request. An empty
 * list is a real empty pool, never a hidden failure.
 *
 * Rows are plain objects. Identifiers are hex strings. Dates stay dates.
 */

/** Parent offers loaded for one market. Reaching it is logged by the service. */
export const HOME_FEED_OFFER_QUERY_LIMIT = 5000;

/** Coupons loaded for the parents of one snapshot. */
export const HOME_FEED_COUPON_QUERY_LIMIT = 200;

/** Involve Xtra deals loaded for the parents of one snapshot. */
export const HOME_FEED_DEAL_QUERY_LIMIT = 200;

/** A lean catalogue row. Identifiers are strings. No bson value. */
export type HomeFeedPlainRow = Record<string, unknown>;

export abstract class HomeFeedPort {
  /**
   * Servable parent offers for one ISO-2 market, `_id` ascending, at most
   * `HOME_FEED_OFFER_QUERY_LIMIT`. The live filter, the shop-detail gate and
   * the country clause are applied here. Throws when the store cannot be read.
   */
  abstract findParentOffers(market: string): Promise<HomeFeedPlainRow[]>;

  /**
   * Brands whose ids were asked for and that are not disabled. No sort and
   * no limit: every requested id comes back. An empty id list is `[]` and
   * reads nothing. Throws when the store cannot be read.
   */
  abstract findBrandsByIds(ids: readonly string[]): Promise<HomeFeedPlainRow[]>;

  /**
   * Coupons for these parent offer ids that are not archived, not disabled,
   * and whose Bangkok end day is today or later. Soonest `end_date` first,
   * then `_id`, at most `HOME_FEED_COUPON_QUERY_LIMIT`. An empty id list is
   * `[]` and reads nothing. Throws when the store cannot be read.
   */
  abstract findCouponsForParents(
    parentIds: readonly string[],
    now: Date,
  ): Promise<HomeFeedPlainRow[]>;

  /**
   * Involve Xtra deals for these parent offer ids in one stored country
   * label (the service passes `resolveXtraMarketCountry`). Active, already
   * started at `now`, and still open at `horizon`. Soonest `dateEnd` first
   * (a null end sorts first), then `_id`, at most
   * `HOME_FEED_DEAL_QUERY_LIMIT`. An empty id list is `[]` and reads
   * nothing. Throws when the store cannot be read.
   */
  abstract findDealsForParents(
    parentIds: readonly string[],
    xtraCountry: string,
    now: Date,
    horizon: Date,
  ): Promise<HomeFeedPlainRow[]>;
}
