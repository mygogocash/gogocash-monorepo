/**
 * GoGoPassBillingMemberDataPort: the data-access port of
 * `GoGoPassBillingMemberDataService`, the member reads of the GoGoPass
 * billing ledger for the admin member page and the member's PDPA export
 * (#6404 Part 1b). The reader reads the store only through it, and
 * `MongoGoGoPassBillingMemberDataAdapter` is the MongoDB side; every adapter
 * runs `customer-billing.port.contract.ts`. Nothing here writes.
 *
 * Each method is one of the five store calls the reader sent before the move,
 * call for call. Members belong to `user`; the reader reads the account here
 * as it did before the move (#6402 question 2, option A). The page bounds,
 * the field allowlists of the page row and the export row, and the rule that
 * an unknown or anonymized account reads nothing stay in the service.
 *
 * The member's rows (`gogopassBillingMemberReadFilter`, the erasure's own
 * filter plus one rule): a row whose member link (`user_id`) is the member's
 * id, or, when the account has a RevenueCat id that is text and not blank
 * once trimmed, a row whose `app_user_id` is that trimmed id; minus any row
 * whose member link names another account. A row with no link, or a link
 * stored as null, is the member's only through the RevenueCat id.
 *
 * A ledger row carries only the member-read fields: `_id` (as text: an id
 * stored as an ObjectId as 24 lower-case hex characters), `event_type`,
 * `observed_at`, `product_id`, `new_product_id`, `period_type`, `store`,
 * `environment`, `price_minor`, `currency`, `reason`, `is_family_share`,
 * `purchased_at` and `expires_at`, each absent when not stored and otherwise
 * as stored. Never the RevenueCat event id, the store transaction ids, the
 * raw provider event type, the member link or the RevenueCat app user id.
 *
 * No method logs. No method answers null, zero or an empty list for a store
 * that is down: a failed read rejects. Each method starts its read when it is
 * called, so the page's three reads run together.
 */

import type {
  GoGoPassBillingEventType,
  GoGoPassBillingPeriodType,
} from './gogopass-billing-ledger.contract';

/** The account a member read starts from: only the fields the reader reads. */
export type GoGoPassBillingMemberAccount = {
  /** Each: absent when not stored, otherwise as stored. */
  revenuecat_app_user_id?: unknown;
  anonymized_at?: unknown;
};

/** Whose rows a read selects. */
export type GoGoPassBillingMemberRowsKey = {
  /** The member's id, 24 hex characters. */
  userId: string;
  /** The account's stored RevenueCat id, exactly as the account read it. */
  revenueCatAppUserId: unknown;
};

/** One ledger row, with only the member-read fields (see the port's header). */
export type GoGoPassBillingMemberLedgerRow = Record<string, unknown>;

/** #4069 S1d: filter for reading one member's GoGoPass rows into Activity. */
export type GoGoPassBillingActivityFilter = {
  /** Ledger `event_type` values requested (non-empty). */
  eventTypes: readonly GoGoPassBillingEventType[];
  /** Inclusive lower bound on `observed_at`, when present. */
  start?: Date;
  /** Exclusive upper bound on `observed_at`, when present. */
  endExclusive?: Date;
  /**
   * Optional literal case-insensitive search text applied to rows whose
   * `event_type` is not already matched by title: matches `_id` (when 24
   * hex chars), `product_id`, `new_product_id`, `reason` (with space/underscore
   * parity), unmapped non-unknown `store` values (with space/underscore parity),
   * `environment` (when `'sandbox'`), any mapped store token in
   * `storeTokensMatchingSearch`, any visible period token in
   * `periodTokensMatchingSearch`, and trial-start rows when `matchTrialStart`
   * is true.
   */
  search?: string;
  /**
   * Event types whose fixed timeline title already contains `search`.
   * When `'initial'` is included and `matchTrialStart` is false, `'initial'`
   * title matching excludes `period_type: 'trial'` rows (whose rendered title
   * is `'GoGoPass trial started'`).
   */
  titleMatchedEventTypes?: readonly GoGoPassBillingEventType[];
  /** True when `search` matches `'GoGoPass trial started'` and `'initial'` is wanted. */
  matchTrialStart?: boolean;
  /** Raw store tokens whose display label contains `search` (e.g. `app_store`). */
  storeTokensMatchingSearch?: readonly string[];
  /**
   * Store tokens that have an explicit display label (plus `'unknown'`), so
   * raw `store` substring matching never false-matches internal tokens such as
   * `rc_billing` or hidden `unknown`.
   */
  mappedStoreTokens?: readonly string[];
  /** Visible non-normal `period_type` values whose display label contains `search`. */
  periodTokensMatchingSearch?: readonly GoGoPassBillingPeriodType[];
};

export abstract class GoGoPassBillingMemberDataPort {
  /**
   * The account whose id is `userId` (24 hex characters), with its stored
   * RevenueCat id and erasure time; null when no account has that id.
   */
  abstract findAccount(
    userId: string,
  ): Promise<GoGoPassBillingMemberAccount | null>;

  /**
   * The member's rows, newest `observed_at` first and, at one instant, the
   * highest `_id` first; `skip` rows left out and at most `limit` (a whole
   * number of at least 1) answered.
   */
  abstract memberRowsNewestFirst(
    key: GoGoPassBillingMemberRowsKey,
    skip: number,
    limit: number,
  ): Promise<GoGoPassBillingMemberLedgerRow[]>;

  /** How many rows the member has. */
  abstract countMemberRows(key: GoGoPassBillingMemberRowsKey): Promise<number>;

  /**
   * The member's earliest row whose `period_type` is `trial` and whose
   * `environment` is not `sandbox` (a row with no environment counts), oldest
   * `observed_at` first and, at one instant, the lowest `_id` first, with
   * only its `_id` and `observed_at`; null when the member has none.
   */
  abstract firstTrialRow(
    key: GoGoPassBillingMemberRowsKey,
  ): Promise<GoGoPassBillingMemberLedgerRow | null>;

  /**
   * Every row of the member, oldest `observed_at` first and, at one instant,
   * the lowest `_id` first.
   */
  abstract memberRowsOldestFirst(
    key: GoGoPassBillingMemberRowsKey,
  ): Promise<GoGoPassBillingMemberLedgerRow[]>;

  /**
   * #4069 S1d: the member's newest `limit` billing rows matching `filter`
   * (with a valid `observed_at` date), newest `observed_at` first and highest
   * `_id` first. Applies the same member-read rules and field allowlist.
   */
  abstract memberActivityRows(
    key: GoGoPassBillingMemberRowsKey,
    filter: GoGoPassBillingActivityFilter,
    limit: number,
  ): Promise<GoGoPassBillingMemberLedgerRow[]>;

  /** #4069 S1d: count of rows `memberActivityRows` keeps for `filter`. */
  abstract countMemberActivityRows(
    key: GoGoPassBillingMemberRowsKey,
    filter: GoGoPassBillingActivityFilter,
  ): Promise<number>;
}
