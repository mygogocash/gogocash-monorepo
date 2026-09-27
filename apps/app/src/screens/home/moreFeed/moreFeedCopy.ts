/*
 * English copy keys for "More from GoGoCash" (v2 Home feed). Every string is a
 * `tc()` key: render it through `useCopy()`, never raw.
 *
 * Thai and Vietnamese live in `src/messages/mobile-overlay.{en,th,vi}.json`
 * (the `homeV2MoreFeed*` keys and `homeV2SeeAllPromotions`). Keys marked
 * "catalog" reuse an entry other screens already share, so a reword there
 * changes those screens too. `i18n-screen-copy-coverage.test.ts` walks every
 * key here and fails on a missing Thai or Vietnamese line.
 */
export const MORE_FEED_COPY = {
  /** Section title. */
  title: "More from GoGoCash",
  /** Progressbar label on the shimmer (catalog). */
  loading: "Loading…",
  /** Page 1 failed. */
  firstPageError: "Couldn't load promotions",
  /** A later page failed. */
  nextPageError: "Couldn't load more",
  /** Network down, page 1 or a later page (catalog). */
  offline: "You are offline",
  /** Retry button (catalog). */
  retry: "Try again",
  /** Footer once the feed ends. */
  end: "You're all caught up",
  /** Footer button to the full Promos list. */
  seeAll: "See all promotions",
  /** Polite announcement after a page appends. */
  appended: "More promotions loaded",
  /** Tag for a coupon or deal that needs a code at checkout. */
  code: "Code",
  /** Reserved sponsored chip; v1 never shows it. */
  ad: "Ad",
  /** "฿20 off" / "10% off" (catalog). */
  off: "{amount} off",
  /** Coupon condition (catalog). */
  minSpend: "Min. spend {amount}",
  /** Brand meta caption before the rate (catalog). */
  cashbackUpTo: "Cashback up to",
  /** Card label rate part; never ends in "cashback" (catalog). */
  upToRate: "Up to {rate}",
  /**
   * Coupon/deal end-date captions (catalog): the Deals screen's
   * `shellV2DealsEnds*` entries, so a reword changes Deals too.
   */
  endsToday: "Ends today",
  endsTomorrow: "Ends tomorrow",
  endsInDays: "Ends in {count} days",
} as const;

export type MoreFeedCopyKey = (typeof MORE_FEED_COPY)[keyof typeof MORE_FEED_COPY];

/** Every key, for I-i18n's coverage assertion. */
export const MORE_FEED_COPY_KEYS: readonly MoreFeedCopyKey[] = Object.values(MORE_FEED_COPY);
