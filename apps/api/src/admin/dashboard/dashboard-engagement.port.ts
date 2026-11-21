/**
 * DashboardEngagementPort: the data-access port of the admin dashboard's
 * catalogue and engagement reads (#6402 Part 11b). `DashboardService` reads
 * the insights page's quest counts, deeplink clicks, catalogue health,
 * favourites and points only through it. `MongoDashboardEngagementAdapter` is
 * the MongoDB side, and every adapter runs
 * `dashboard-engagement.port.contract.ts`. Nothing here writes. Quests and
 * points belong to `point`, deeplinks to `involve`, offers and favourites to
 * `offer`; the dashboard reads them in its own adapter, as it did before the
 * move (#6402 question 2, option A).
 *
 * Every method is one read the service sent before the move, call for call.
 * The service keeps every answer field and its formatting; a method answers
 * the rows as the store returns them, and the service checks them as before.
 * None of these reads is narrowed to the admin's markets, as none was.
 *
 * Words used below:
 * - **a window:** both of its ends are kept; a time that is not a stored date
 *   is never in a window, nor before or after a date;
 * - **a Bangkok day:** a date's day at `+07:00`, as `YYYY-MM-DD`;
 * - **a partner:** a stored `source` in lower case (`involve` when missing or
 *   null), on a deeplink and on an offer alike;
 * - **a member set:** each stored `user_id` value counted once (a null one is
 *   a value; a missing one is none; a store id and its text are two values).
 *
 * A list with no promised order may come in any order. Every read only builds
 * its read, and the read is sent when the caller awaits it, as the store's
 * own query was; a read that cannot even be built throws at once.
 *
 * No method returns a store type: an id the store holds as a store id crosses
 * as its 24 hex characters. No method logs. A store failure rejects: no
 * method answers zero or an empty list for a database that is down.
 */

/** A window of time, both ends kept. */
export type DashboardEngagementWindow = { from: Date; to: Date };

/** One quest bucket: one `{ n }` with its count, or empty when it has none. */
export type QuestBucket = Array<{ n: number }>;

/**
 * The quests by schedule at `now`, and over a window:
 *
 * - `total`: every quest;
 * - `live`: its `start_date` is at or before `now`, and its `end_date` at or
 *   after it;
 * - `scheduled`: its `start_date` is after `now`;
 * - `ended`: its `end_date` is before `now`;
 * - `overlapping`: its `start_date` is at or before the window's end, and its
 *   `end_date` at or after the window's start.
 */
export type QuestCounts = {
  total: QuestBucket;
  live: QuestBucket;
  scheduled: QuestBucket;
  ended: QuestBucket;
  overlapping: QuestBucket;
};

/** A top clicked offer's group: its partner, and the deeplink's ids as stored. */
export type ClickedOfferIdentity = {
  source: string;
  offerId?: unknown;
  merchantId?: unknown;
};

/**
 * The clicks in a window. A click is one date in a deeplink's `click_date`
 * list that is in the window; a deeplink whose `click_date` is not a list has
 * none.
 *
 * - `timeSeries`: the clicks per Bangkok day, the earliest day first;
 * - `summary`: every click, its member set's size, and the latest click; one
 *   row, or none when there is no click;
 * - `topOffers`: the clicks per partner, offer id and merchant id, the most
 *   clicks first, then by offer id, at most 8 groups; each named by the first
 *   offer the store returns of the same partner and offer id (its
 *   `offer_name_display`, else its `offer_name`), or `Unknown offer` when no
 *   such offer, or no name on it, is stored.
 */
export type ClickInsights = {
  timeSeries: Array<{ _id: string; clicks: number }>;
  summary: Array<{ clicks: number; uniqueUsers: number; latestClickAt: Date }>;
  topOffers: Array<{
    _id: ClickedOfferIdentity;
    clicks: number;
    offerName: unknown;
  }>;
};

/** The six image fields of an offer, as stored (a field not stored is left out). */
export type OfferMedia = {
  logo_desktop?: unknown;
  logo_mobile?: unknown;
  logo_circle?: unknown;
  logo?: unknown;
  banner?: unknown;
  banner_mobile?: unknown;
};

/**
 * The catalogue's health over every offer. An offer is live when its
 * `disabled` is not `true`; it is mintable when it is live, its `status` is
 * neither `pending_review` nor `rejected` (as stored), its
 * `partner_availability` is not `unavailable` and its `cashback_allowed` is
 * not `false`.
 *
 * - `health`: one row, or none when no offer is stored: every offer, the live
 *   ones, the disabled ones (`disabled` is `true`), and the live ones with no
 *   banner, no tracking link (missing, null or empty text) or no commission
 *   (a `commission_store` that is not a stored number: an int, a long, a
 *   double or a decimal); the mintable ones; and the mintable ones with no
 *   reviewed merchant domain (no text in `merchant_domains` that is not blank
 *   once trimmed; a `merchant_domains` that is not a list has none);
 * - `sources`: every offer and the live ones per partner, the most live first,
 *   then by partner;
 * - `categories`: the same per `categories` as stored (`Uncategorized` when
 *   missing or null), at most 8 groups;
 * - `media`: the image fields of each live offer.
 */
export type CatalogueHealth = {
  health: Array<{
    _id: null;
    total: number;
    live: number;
    disabled: number;
    missingBanner: number;
    missingTrackingLink: number;
    missingCommission: number;
    mintableOffers: number;
    missingMerchantDomains: number;
  }>;
  sources: Array<{ _id: string; total: number; live: number }>;
  categories: Array<{ _id: unknown; total: number; live: number }>;
  media: OfferMedia[];
};

/**
 * One favourited offer: its id (the favourites' `offer_id`; a store id as its
 * hex, null when missing or null), how many favourites made in the window it
 * has, and its name (the offer whose own id it is: its `offer_name_display`,
 * else its `offer_name`, else `Unknown offer`).
 */
export type FavouriteOfferRow = {
  offerId: unknown;
  favorites: number;
  offerName: unknown;
};

/** A point's category, from its `action`. */
export type RewardCategory = 'purchase' | 'social' | 'other';

/**
 * The points made in a window. A point is added when its `type` is exactly
 * `add`, and removed when it is exactly `remove`. Its category is `purchase`
 * when its `action` is one of `PURCHASE_CREDIT_ACTIONS` (exactly), `social`
 * when the action is text that starts with `reward_quest_social:`, and `other`
 * otherwise.
 *
 * A point's value is read as a number: a stored number or decimal as it is,
 * `true` as 1 and `false` as 0, text that spells a number as that number, a
 * date as its milliseconds since 1970, and anything else (any other text, a
 * null or missing value, an id, a list, a document) as 0. The sums are of
 * those values as the store adds them, never cut or rounded.
 *
 * - `summary`: the added points: how many, their sum, and their member set's
 *   size; one row, or none when none was added;
 * - `byCategory`: the same per category (without the members), the most first,
 *   then by category;
 * - `revoked`: the removed points: how many, and their sum; one row, or none.
 */
export type RewardInsights = {
  summary: Array<{
    events: number;
    pointsIssued: number;
    uniqueEarners: number;
  }>;
  byCategory: Array<{
    _id: RewardCategory;
    events: number;
    pointsIssued: number;
  }>;
  revoked: Array<{ _id: null; events: number; points: number }>;
};

export abstract class DashboardEngagementPort {
  /** The quests by schedule at `now`, and over `window`, as one document. */
  abstract questCounts(
    now: Date,
    window: DashboardEngagementWindow,
  ): Promise<QuestCounts[]>;

  /** The clicks in `window`, as one document. */
  abstract clickInsights(
    window: DashboardEngagementWindow,
  ): Promise<ClickInsights[]>;

  /** The catalogue's health, as one document. */
  abstract catalogueHealth(): Promise<CatalogueHealth[]>;

  /**
   * The offers favourited in `window`, at most 8: the most favourites first,
   * then by offer id (as the store orders ids).
   */
  abstract topFavourites(
    window: DashboardEngagementWindow,
  ): Promise<FavouriteOfferRow[]>;

  /** The points made in `window`, as one document. */
  abstract rewardInsights(
    window: DashboardEngagementWindow,
  ): Promise<RewardInsights[]>;
}
