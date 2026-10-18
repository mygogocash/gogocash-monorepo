/**
 * Every line the Flash Sale bar and the `/flash-sale` page can render.
 *
 * Each value is English AND the translation key: `tc()` resolves it through
 * the overlay catalogue, so a reword without a matching th/vi entry silently
 * serves English to a Thai or Vietnamese member. Most strings live in
 * `mobile-overlay.{en,th,vi}.json` under the `flashSaleV2*` keys; a few reuse
 * an existing shared catalogue entry with the same English text.
 * `FLASH_SALE_COPY_STRINGS` is the list `i18n-screen-copy-coverage` walks to
 * prove every line has a Thai and a Vietnamese entry.
 *
 * Campaign `title` and `subtitle` are admin-authored copy and are rendered
 * verbatim (never through `tc()`), the same rule as other CMS text.
 */
export const FLASH_SALE_COPY = {
  barTitle: "Flash Sale",
  /** Fallback promise when the campaign has no subtitle and ends today. */
  promiseToday: "Limited-time deals, today only",
  /**
   * Fallback promise when the campaign runs past today (windows can be up to
   * 48 hours), so the bar never claims "today only" for a sale that is not.
   */
  promiseLimited: "Limited-time deals",
  startsAt: "Flash Sale starts at {time}",
  startsTomorrowAt: "Flash Sale starts tomorrow at {time}",
  /** The bar's second line and the page hero, under the "Flash Sale" title. */
  startsAtShort: "Starts at {time}",
  startsTomorrowAtShort: "Starts tomorrow at {time}",
  barLiveLabel: "Flash Sale, ends in {duration}, opens deals",
  barUpcomingLabel: "{starts}, opens deals",
  hideBar: "Hide Flash Sale",
  durationHour: "{n} hour",
  durationHours: "{n} hours",
  durationMinute: "{n} minute",
  durationMinutes: "{n} minutes",
  durationUnderMinute: "less than a minute",
  endsIn: "Ends in",
  endsInLabel: "Ends in {duration}",
  back: "Back",
  upcomingBody: "Deals unlock when the sale starts.",
  valueOff: "{value} off",
  /** A brand card's label rate part (existing catalogue key, as the feed's). */
  upToRate: "Up to {rate}",
  claimed: "{n}% claimed",
  noneTitle: "No flash sale right now",
  endedTitle: "This flash sale has ended",
  noneBody: "Check back soon. In the meantime, browse all promotions.",
  seeAllPromotions: "See all promotions",
  errorTitle: "Couldn't load the Flash Sale",
  /** Existing catalogue key (the v2 kit's default retry label). */
  retry: "Try again",
  offlineTitle: "You're offline",
  offlineBody: "Connect to the internet to see Flash Sale deals.",
  offlineStale: "You're offline. Showing the last deals we loaded.",
  loading: "Loading…",
  gridLabel: "Flash Sale deals",
} as const;

export const FLASH_SALE_COPY_STRINGS: readonly string[] = Object.values(FLASH_SALE_COPY);
