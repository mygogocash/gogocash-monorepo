import type { AdminCountrySet } from '../admin/scope/admin-geo-scope';

/**
 * The markets-summary port of the data-access layer (Neon move, #6396
 * Part 9). `MarketsSummaryService` counts members, sign-ups and withdrawals
 * waiting for review only through it. The user and withdraw modules own
 * and write those records; this port only counts them.
 *
 * Each count is restricted to the admin's countries the way
 * `marketScopeFilter` reads them: head office (`'all'`) gets every record;
 * a country set gets the records whose `market` is one of its codes, and a
 * record with no market (missing or null) when the set holds the home
 * market. The service refuses an empty assignment before it calls here.
 *
 * Each count reads for at most `ADMIN_V2_SUMMARY_MAX_TIME_MS`. A store
 * failure or a timeout throws; it never answers zeros.
 */

/**
 * One group per stored `market` value, as stored: a missing or null market
 * is one group under null, and no case or padding is folded (the service
 * folds). `count` is the number of records in the group. Groups come in no
 * fixed order.
 */
export type MarketCount = { market: unknown; count: unknown };

export abstract class MarketsSummaryPort {
  /** Accounts that are not switched off (`disabled` is not true), per market. */
  abstract countMembersByMarket(
    countrySet: AdminCountrySet,
  ): Promise<MarketCount[]>;

  /**
   * Accounts made between `since` and `until`, both edges included,
   * switched-off ones too, per market.
   */
  abstract countSignupsByMarket(
    since: Date,
    until: Date,
    countrySet: AdminCountrySet,
  ): Promise<MarketCount[]>;

  /**
   * Parent withdrawals (no `parent_withdraw_id`, missing or null) whose
   * status is `pending`, per the withdrawal's own market.
   */
  abstract countWithdrawalsInReviewByMarket(
    countrySet: AdminCountrySet,
  ): Promise<MarketCount[]>;
}
