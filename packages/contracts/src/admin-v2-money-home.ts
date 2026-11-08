/**
 * Admin redesign v2, Phase 4 contracts (#4378), slices 1 and 2: the Money
 * list reads and the dashboard insights read. Agreed before the server work,
 * so the Money and Home pages build against the admin mock
 * (`apps/admin/src/lib/mockAdminV2MoneyHome.ts`) while the API adds the same
 * filters (#4195).
 *
 * - BE-29 (#4195): search on the stranded MyCashback accounts (page 14).
 * - BE-30 (#4195): the "why not paid" filter on the unpaid referral bonuses
 *   (page 13).
 * - BE-31 (#4195): the date range and flagged-only filters on Transactions
 *   (page 16).
 * - BE-30b (#4195): the Paid or "Waiting or voided" filter on the referral
 *   payout ledger (page 13).
 * - BE-31b (#4195): the admin's flag note on each Transactions row, and the
 *   Transactions search by a whole User ID (page 16).
 * - #5305: who set each Transactions flag, and the flag route's refusal to
 *   remove the system's flag behind a switch (page 16).
 * - BE-28 (#3679) and BE-27 (#4366): money per currency and the country
 *   filter on the dashboard insights (pages 7 and 10), typed as the API
 *   answers today (#4416, #3678), and GoGoCash's share of partner
 *   commission on each period line (BE-27, #4366).
 *
 * Every route keeps today's answer; each NEW part is marked NEW. A client
 * treats a NEW response field as optional until its server ticket ships it,
 * and sends a NEW query key only once the server takes it: today's API
 * refuses an unknown query key with 400 ("property <name> should not exist"),
 * except on the stranded list, which reads no query and ignores every key.
 * Field case follows the API module each route lives in. Erasable TypeScript
 * only: the API loads this file at Node runtime.
 *
 * BE-27's GoGoCash share is gross share (#4366, decided 1 Nov 2026).
 * BE-06 (the Cash flow feed) waits on open decisions recorded on #4378.
 * BE-12 (a list of rewards in one give, a later payout and its cancel) was
 * decided on #3504 (decision A, 1 Nov 2026) and is typed in
 * `admin-v2-rewards.ts`, its own file so this one's insights work does not
 * share lines with it.
 */
import type { WithdrawRejectionCode } from "./withdraw-rejection-code.ts";

/* ---------- Errors (every route below) ---------- */

/**
 * What a refused or failed request answers with. The API's global filter
 * (`apps/api/src/common/sanitised-exception.filter.ts`) sends one envelope for
 * every status: `{ statusCode, message, timestamp, path }`. `message` is one
 * string; a list of validation messages is joined with ", ". There is no
 * `error` key. `path` is the request path with each query value redacted
 * (`?q=[redacted]`). Pages show `message` as it is; a 5xx or a network
 * failure is the drawn "Could not load" state.
 * - 400 validation: the ValidationPipe's messages, in the DTO's order.
 * - 403 refused: the same envelope with the API's words.
 * - 429: the same envelope, plus the fields the filter allowlists for a rate
 *   limit (`code`, `retry_after_seconds`, `bucket`).
 * - 500: `{ statusCode: 500, message: "Internal server error", timestamp, path }`.
 */
export interface AdminV2MoneyHomeErrorBody {
  statusCode: number;
  /** One string; a list of validation messages is joined with ", ". */
  message: string;
  /** Stamped on every error by the API's filter. */
  timestamp: string;
  /** The request path, query values redacted, stamped by the API's filter. */
  path: string;
  /** A rate-limit 429 only: the allowlisted fields. */
  code?: string;
  retry_after_seconds?: number;
  bucket?: string;
}

/* ---------- BE-29 (#4195): stranded MyCashback accounts (page 14) ---------- */

/**
 * Today's route: `approver` plus `withdraw:approve` (a custom role holding
 * `withdraw:approve` passes; the built-in Accountant ranks as viewer and is
 * refused), head office only. A country admin gets 403 with
 * `ADMIN_V2_MONEY_OPERATIONS_HQ_ONLY_MESSAGE`.
 */
export const ADMIN_V2_STRANDED_ACCOUNTS_PATH =
  "/admin/money-operations/mycashback/stranded";
export const ADMIN_V2_MONEY_OPERATIONS_HQ_ONLY_MESSAGE =
  "Money and attribution decisions are HQ-only.";
/** The most rows one answer carries; `truncated` says that more matched. */
export const ADMIN_V2_STRANDED_LIST_LIMIT = 200;
/** NEW: the longest `q` the API takes, counted before trimming. */
export const ADMIN_V2_STRANDED_SEARCH_MAX_LENGTH = 254;
export const ADMIN_V2_STRANDED_SEARCH_TOO_LONG_MESSAGE =
  "q must be shorter than or equal to 254 characters";

/**
 * NEW query. `q` is trimmed; blank means no search. It finds an account by
 * an exact match, never by part of a value:
 * - 24 hex characters: the account id, case ignored;
 * - text with "@": the email, case ignored;
 * - anything else: the buyer id exactly as stored, or the phone number, where
 *   both sides keep only their digits and a leading "+66" reads as "0" (so
 *   "+66 81 234 5678" and "081-234-5678" find a stored "0812345678").
 * Longer than 254 characters: 400 with
 * `ADMIN_V2_STRANDED_SEARCH_TOO_LONG_MESSAGE`. The API logs a search as the
 * personal-data read `mycashback.stranded_searched` (name to confirm on
 * #4195), never with the search text.
 *
 * Today's API reads no query on this route, so it answers a `q` with the
 * whole list. Treat the rows as search results only when the answer's `q`
 * equals the trimmed search sent (the typed client checks this).
 */
export interface AdminV2StrandedAccountsQuery {
  q?: string;
}

/** One funded MyCashback account that no member holds a link to. */
export interface AdminV2StrandedAccount {
  /** The MyCashback account id (24 hex). */
  account_id: string;
  /** The buyer id as stored; null when the account has none. */
  buyer_id: string | null;
  /** "***" and the last 4 characters of the stored phone, or "(none)". */
  phone: string;
  /** The first character, "***@" and the domain, or "(none)". */
  email: string;
  /**
   * THB in the balance (entries in other currencies are left out), as exact
   * decimal text: no exponent, no trailing zeros, sometimes more than 2
   * decimals. Show it as text; never add it up in the browser.
   */
  balance_thb: string;
}

/**
 * `GET /admin/money-operations/mycashback/stranded`: the accounts with THB
 * above 0 that no member links, by account id, at most 200 rows. `total`,
 * `truncated` and `total_thb` cover every match, not only the rows sent.
 */
export interface AdminV2StrandedAccountsResponse {
  rows: AdminV2StrandedAccount[];
  total: number;
  /** True when more than 200 matched. */
  truncated: boolean;
  /** Exact decimal text: every match's `balance_thb` added; "0" for none. */
  total_thb: string;
  /** NEW: the search the API applied (trimmed), or null for none. Today's API leaves it out. */
  q?: string | null;
}

/* ---------- BE-30 (#4195): unpaid referral bonuses (page 13) ---------- */

/**
 * Today's route, `viewer` (a custom role is refused: the route has no
 * `@RequirePermission`). Thailand only: an admin whose markets leave out TH
 * gets 403 with `ADMIN_V2_OUT_OF_SCOPE_MESSAGE`. Every amount is THB.
 */
export const ADMIN_V2_REFERRAL_UNPAID_PATH = "/admin/referral-unpaid";
export const ADMIN_V2_OUT_OF_SCOPE_MESSAGE =
  "This record is outside your assigned markets.";
export const ADMIN_V2_REFERRAL_UNPAID_DEFAULT_LIMIT = 20;
export const ADMIN_V2_REFERRAL_UNPAID_MAX_LIMIT = 1000;

/**
 * Why an owed bonus is not paid: the words the nightly report splits by
 * (`classifyBonusDebt`, `apps/api/src/point/referral-bonus-watch.ts`).
 * - gave_up: eight nights of failures, and the retry stopped.
 * - rounded_away: settled as a zero bonus although the friend earned
 *   cashback (the whole-baht floor that ended on 19 Sep 2026; D7 on #4348
 *   decides what happens to these).
 * - stuck: no nightly pass has moved it for more than three days.
 */
export const ADMIN_V2_REFERRAL_UNPAID_REASONS = [
  "gave_up",
  "rounded_away",
  "stuck",
] as const;
export type AdminV2ReferralUnpaidReason =
  (typeof ADMIN_V2_REFERRAL_UNPAID_REASONS)[number];
export const ADMIN_V2_REFERRAL_UNPAID_REASON_MESSAGE =
  "reason must be one of the following values: gave_up, rounded_away, stuck";

/**
 * `GET /admin/referral-unpaid` query. `page` and `limit` are number strings,
 * else 400 "<name> must be a number string"; a `page` below 1 reads as 1, and
 * `limit` is cut to 1..1000 (20 when absent or 0). The route shares the
 * payout ledger's DTO, which also takes `search`, `from` and `to`; this route
 * ignores them, so they are not typed here.
 *
 * `reason` (#4714): only that reason's bonuses count in `data`, `total`,
 * `totalPages` and `owedTotal`; `byReason` still splits every owed bonus, so
 * the reason frames keep their numbers. Another value is 400 with
 * `ADMIN_V2_REFERRAL_UNPAID_REASON_MESSAGE`. The pipe reports `reason` first
 * (the unpaid DTO's own key), then `page` and `limit`; a list of messages
 * is joined with ", ".
 */
export interface AdminV2ReferralUnpaidQuery {
  page?: number;
  limit?: number;
  reason?: AdminV2ReferralUnpaidReason;
}

/** One side of a bonus. */
export interface AdminV2ReferralUnpaidPerson {
  /** The member id; "" when not on record. */
  _id: string;
  /** "" when the account has none or is not found. */
  username: string;
}

/** One owed bonus: a friend's purchase whose inviter was not paid. */
export interface AdminV2ReferralUnpaidRow {
  /** The purchase's conversion row id (24 hex). */
  _id: string;
  /** The purchase's conversion number; absent when the row has none. */
  conversion_id?: number;
  /** Who is owed; `_id` is "" when the friend has no inviter on record. */
  inviter: AdminV2ReferralUnpaidPerson;
  /** Who bought. */
  friend: AdminV2ReferralUnpaidPerson;
  /**
   * THB the friend earned on the purchase, the figure the bonus is valued
   * on. Null when the API cannot read it (JSON has no NaN); `owed` is null
   * then too.
   */
  friend_cashback: number | null;
  /** THB owed: whole satang divided by 100. Null when it cannot be valued. */
  owed: number | null;
  reason: AdminV2ReferralUnpaidReason;
}

/** One reason's share of what is owed. */
export interface AdminV2ReferralUnpaidReasonTotal {
  /**
   * THB. Whole satang added for that reason, then divided by 100 once, as
   * `owedTotal` does, so the split and the total agree to the satang. An
   * unvalued bonus is counted and adds 0.
   */
  owed: number;
  count: number;
}

export interface AdminV2ReferralUnpaidMeta {
  total: number;
  page: number;
  limit: number;
  /** At least 1, also when nothing is owed. */
  totalPages: number;
  /** THB owed across every page: satang added, then divided by 100 once. */
  owedTotal: number;
  /** Every reason that has an owed bonus, across every page. */
  byReason: Partial<
    Record<AdminV2ReferralUnpaidReason, AdminV2ReferralUnpaidReasonTotal>
  >;
}

/** `GET /admin/referral-unpaid`: largest owed first, an unvalued bonus as 0. */
export interface AdminV2ReferralUnpaidResponse {
  data: AdminV2ReferralUnpaidRow[];
  meta: AdminV2ReferralUnpaidMeta;
}

/* ---------- BE-30b (#4195): the referral payout ledger (page 13) ---------- */

/**
 * Today's route, `GET /admin/referral-payouts`, `viewer` (a custom role is
 * refused: the route has no `@RequirePermission`). Thailand only: an admin
 * whose markets leave out TH gets 403 with `ADMIN_V2_OUT_OF_SCOPE_MESSAGE`.
 * Its rows keep their admin type (`getReferralPayouts` in
 * `apps/admin/src/lib/api/adminModulesApi.ts`); this contract types the query.
 *
 * NEW `state`: the split the Paid and "Waiting or voided" frames count
 * (`AdminV2ReferralPayoutsCounts` in `admin-v2-shared.ts`). `paid` keeps the
 * rows whose `state` is `paid`; `not_paid` keeps the rest, waiting for the
 * partner (`pending`) or `voided`.
 */
export const ADMIN_V2_REFERRAL_PAYOUT_STATES = ["paid", "not_paid"] as const;
export type AdminV2ReferralPayoutState =
  (typeof ADMIN_V2_REFERRAL_PAYOUT_STATES)[number];
export const ADMIN_V2_REFERRAL_PAYOUT_STATE_MESSAGE =
  "state must be one of the following values: paid, not_paid";

/**
 * `GET /admin/referral-payouts` query. The CSV export is this list read with
 * `limit` up to 1000, so it takes the same keys.
 * - `page`, `limit`: number strings; `page` below 1 reads as 1, `limit` is
 *   cut to 1..1000 (20 when absent or 0).
 * - `search`: a conversion number, or a member id on either side of the
 *   bonus; any other text matches nothing.
 * - `from`, `to`: YYYY-MM-DD; a paid bonus is dated by when it was paid, a
 *   waiting or voided one by when it was minted.
 * - NEW `state`: only that frame's rows count in `data`, `total` and
 *   `totalPages`, narrowed before the page is cut; absent means every row.
 *   Another value is 400 with `ADMIN_V2_REFERRAL_PAYOUT_STATE_MESSAGE`,
 *   reported before the messages of the other keys.
 * The summary (`GET /admin/referral-payouts/summary`) takes the same keys and
 * ignores `state`, paging included: each frame counts its own state, so
 * picking one never zeroes the other. `GET /admin/referral-unpaid` refuses
 * `state`.
 */
export interface AdminV2ReferralPayoutsQuery {
  page?: number;
  limit?: number;
  search?: string;
  from?: string;
  to?: string;
  state?: AdminV2ReferralPayoutState;
}

/* ---------- BE-31 (#4195): Transactions (page 16) ---------- */

/** Today's route, `viewer` (a custom role is refused); the admin's countries apply. */
export const ADMIN_V2_TRANSACTIONS_PATH = "/admin/transactions";
export const ADMIN_V2_TRANSACTIONS_DEFAULT_LIMIT = 20;
export const ADMIN_V2_TRANSACTIONS_MAX_LIMIT = 100;

export const ADMIN_V2_TRANSACTION_TYPES = ["conversion", "withdrawal"] as const;
export type AdminV2TransactionType =
  (typeof ADMIN_V2_TRANSACTION_TYPES)[number];

/**
 * NEW: the drawn chips 7D, 30D and 90D. Each is the window of the dashboard
 * preset with the same name (`apps/api/src/admin/dashboard/dashboard-range.ts`):
 * from 00:00 Bangkok on the first of that many Bangkok days, today included,
 * up to now, both included (#5540).
 */
export const ADMIN_V2_TRANSACTION_RANGES = ["7d", "30d", "90d"] as const;
export type AdminV2TransactionRange =
  (typeof ADMIN_V2_TRANSACTION_RANGES)[number];

export const ADMIN_V2_TRANSACTION_TYPE_MESSAGE =
  "type must be one of the following values: conversion, withdrawal";
export const ADMIN_V2_TRANSACTION_RANGE_MESSAGE =
  "range must be one of the following values: 7d, 30d, 90d";
export const ADMIN_V2_TRANSACTION_FLAGGED_MESSAGE =
  "flagged must be one of the following values: true";

/**
 * `GET /admin/transactions` query. The pipe checks the keys in this order and
 * joins its messages with ", ".
 * - `page`, `limit`: number strings; `page` below 1 reads as 1, `limit` is
 *   cut to 1..100 (20 when absent or 0).
 * - `search`: part of the text, case ignored: a conversion's shop name or
 *   an `aff_sub1` that names no member (one with no 24-hex id in it), a
 *   withdrawal's account name or bank name. NEW (BE-31b): a whole User ID
 *   (24 hex characters once trimmed, case ignored, bare or as the stored
 *   `user_id:<id>`) also finds that member's conversions and withdrawals, by
 *   the whole id only; part of an id finds no row by its member. #5303: a
 *   whole User ID search writes a personal-data read entry. #5341: so does
 *   a search whose returned rows are found by part of a MyCashback phone
 *   sub (`tmn.<phone>`) or an account name; that entry names the people of
 *   those rows, never the search. Past the last page, such a search whose
 *   count finds a row that way writes one too, naming no one. The export
 *   writes one entry per file for either search, with the number of rows in
 *   the file. Email and username are never searched.
 * - `type`: one kind only.
 * - `status`: the stored status, exactly; on conversions `approved` or
 *   `paid` finds both.
 * - NEW `range`: only rows whose `date` is inside the window; absent means
 *   all time.
 * - NEW `flagged`: "true" for flagged rows only; absent means every row.
 * The export (`GET /admin/transactions/export`) shares this DTO.
 */
export interface AdminV2TransactionsQuery {
  page?: number;
  limit?: number;
  search?: string;
  type?: AdminV2TransactionType;
  status?: string;
  range?: AdminV2TransactionRange;
  flagged?: "true";
}

/**
 * NEW (#5305): who set a row's flag.
 * - `system`: a hold the API set itself (a postback attribution or integrity
 *   hold, an ingest hold, an on-chain withdrawal record). Only the system's
 *   own release lifts it; Held conversions reviews a held conversion.
 * - `admin`: an admin's Flag (`PUT /admin/transactions/:id/flag`) on a row
 *   that was not flagged. An admin may remove it.
 */
export const ADMIN_V2_TRANSACTION_FLAG_SOURCES = ["admin", "system"] as const;
export type AdminV2TransactionFlagSource =
  (typeof ADMIN_V2_TRANSACTION_FLAG_SOURCES)[number];

/** One conversion or withdrawal: the API's `UnifiedTransaction`. */
export interface AdminV2TransactionRow {
  /** The conversion or withdrawal id (24 hex). */
  _id: string;
  type: AdminV2TransactionType;
  /** The member id; "" when the row has none. */
  user_id: string;
  /**
   * The stored amount as it is, never cut: a conversion's commission
   * (`payout`, what the partner pays GoGoCash), a withdrawal's
   * `amount_total`; 0 when absent. In `currency`: show it through
   * `cutMoney2`, and never add amounts in different currencies.
   */
  amount: number;
  /** The stored currency code as it is; "THB" when the row has none. */
  currency: string;
  /**
   * A conversion's status read canonically (trimmed, lower case, `paid`
   * reads `approved`); a withdrawal's as stored.
   */
  status: string;
  /** ISO 8601: a conversion's `datetime_conversion`, a withdrawal's `createdAt`. */
  date: string;
  /** Conversions only: the shop name, when stored. */
  offer_name?: string;
  flagged: boolean;
  /**
   * NEW (#5305): who set the flag, on a flagged row only (absent when
   * `flagged` is false). A flag stored before the API recorded its source
   * reads `system` when the row keeps a system flag reason, else `admin`.
   * An admin's Flag on a row the system already holds adds the note and
   * leaves the flag `system`.
   */
  flag_source?: AdminV2TransactionFlagSource;
  /**
   * NEW (BE-31b): the note the admin sent with the last Flag or Remove flag
   * (`PUT /admin/transactions/:id/flag`, trimmed, at most 500 characters),
   * as stored. Read it with `flagged`: on a flagged row it is the note sent
   * with Flag, on a row that is not flagged why the flag was removed.
   * Absent when none is stored. Never the system's own quarantine reason.
   * #5305: a note the flag has since moved past is not sent: a Remove flag
   * note once the system flags the row again, a Flag note once the system
   * lifts the flag. The record and Platform activity keep it.
   */
  admin_flag_reason?: string;
  /** Withdrawals only: why the system ended it, when it did (#3473). */
  rejection_code?: WithdrawRejectionCode;
}

export interface AdminV2TransactionsMeta {
  total: number;
  page: number;
  limit: number;
  /** 0 when nothing matches. */
  totalPages: number;
}

/** `GET /admin/transactions`: conversions and withdrawals together, newest `date` first. */
export interface AdminV2TransactionsResponse {
  data: AdminV2TransactionRow[];
  meta: AdminV2TransactionsMeta;
}

/**
 * NEW (#5305): `PUT /admin/transactions/:id/flag` (`approver` with
 * conversion:manage; the admin's countries apply) with `flagged: false` on a
 * row whose `flag_source` is `system`, while the API's
 * `SYSTEM_FLAG_REMOVAL_REFUSE_ENABLED` switch is on, answers 409: the error
 * envelope plus this `code`, with the words below for the row's type.
 * Nothing on the row changes, and Platform activity records the refusal
 * (`transaction.flag_refused`). An admin's own flag is removed as before.
 * The switch is off by default; off, the route removes any flag, as today.
 */
export const ADMIN_V2_TRANSACTION_SYSTEM_HOLD_CODE = "TRANSACTION_SYSTEM_HOLD";
export const ADMIN_V2_TRANSACTION_SYSTEM_HOLD_MESSAGES: Readonly<
  Record<AdminV2TransactionType, string>
> = {
  conversion:
    "The system flagged this conversion, so the flag cannot be removed here. Held conversions reviews and releases the system's holds.",
  withdrawal:
    "The system flagged this withdrawal, so the flag cannot be removed here.",
};

/* ---------- BE-28 (#3679) and BE-27 (#4366): dashboard insights (pages 7 and 10) ---------- */

/**
 * Today's route, `viewer` (a custom role is refused: the route has no
 * `@RequirePermission`). One read feeds the Platform dashboard (page 7) and
 * the Executive overview (page 10). The country filter (`market`, #3678) and
 * the money per currency (#4416, `68f73aca4`) are live; only GoGoCash's
 * share on a period line (`AdminV2DashboardPeriodMoney`, #4366) is NEW. This
 * contract types the request and the money blocks; the answer's other blocks
 * keep their admin types (`DashboardInsightsResponse` in
 * `apps/admin/src/types/api.ts`). The share is read only when the request
 * asks for it (`include`, NEW): page 7 never does.
 */
export const ADMIN_V2_DASHBOARD_INSIGHTS_PATH = "/admin/dashboard/insights";

/**
 * The preset windows (#5540): the last 7, 30 or 90 Bangkok days, today
 * included, from 00:00 Bangkok on the first day up to now. Each has a period
 * before that covers the same dates one period earlier, up to the same
 * minute, so the two compare like for like; what happened between the two is
 * in neither. Or all time, with no period before.
 */
export const ADMIN_V2_DASHBOARD_RANGE_PRESETS = [
  "7d",
  "30d",
  "90d",
  "all",
] as const;
export type AdminV2DashboardRangePreset =
  (typeof ADMIN_V2_DASHBOARD_RANGE_PRESETS)[number];
/** What the API reads for an absent, blank or unknown `range`. */
export const ADMIN_V2_DASHBOARD_DEFAULT_RANGE: AdminV2DashboardRangePreset =
  "30d";
/**
 * A custom window, `custom:<from>:<to>`: two real calendar days written
 * YYYY-MM-DD, `from` not after `to`, read as Bangkok days (+07:00) with both
 * days included. The period before has the same length and ends 1 ms before
 * `from`.
 */
export type AdminV2DashboardCustomRange = `custom:${string}:${string}`;
export type AdminV2DashboardRange =
  AdminV2DashboardRangePreset | AdminV2DashboardCustomRange;

export const ADMIN_V2_DASHBOARD_MARKET_MESSAGE =
  "market must be a two-letter ISO 3166-1 alpha-2 code";
/**
 * NEW (BE-27, #4366): the one `include` value. It asks for GoGoCash's share
 * on the period lines (`AdminV2DashboardPeriodMoney`).
 */
export const ADMIN_V2_DASHBOARD_INCLUDE_SHARE = "share";
export const ADMIN_V2_DASHBOARD_INCLUDE_MESSAGE = "include must be share";
/** The most Top brands rows one answer carries. */
export const ADMIN_V2_DASHBOARD_TOP_OFFERS_LIMIT = 8;
/** The `currency` of a line whose conversions have no currency on record. */
export const ADMIN_V2_DASHBOARD_UNKNOWN_CURRENCY = "UNKNOWN";
/**
 * NEW (#4965): the withdrawal statuses whose money is reserved but not yet
 * sent (the API's `isUnsentReservedWithdrawStatus`). A MyCashback half adds
 * to `AdminV2AwaitingPayoutDetailsMoney.total` only while its status,
 * trimmed and lower case, is one of these. The API's look-up and the admin
 * mock both read this list.
 */
export const ADMIN_V2_DASHBOARD_UNSENT_WITHDRAW_STATUSES = [
  "pending",
  "awaiting_payout_details",
] as const;

/**
 * `GET /admin/dashboard/insights` query. Another key is 400 ("property
 * <name> should not exist").
 * - `range`: trimmed, then a preset or a custom window. Anything else (an
 *   unknown word, "7D", an impossible day, `from` after `to`) is not
 *   refused: the API reads `ADMIN_V2_DASHBOARD_DEFAULT_RANGE`, and the
 *   answer's `range` names the window it read.
 * - `market`: two letters in any case (read upper case), or empty for every
 *   market the admin may see; anything else is 400 with
 *   `ADMIN_V2_DASHBOARD_MARKET_MESSAGE`. A market outside the admin's
 *   countries, or an admin whose countries resolve to none, is 403 with
 *   `ADMIN_V2_OUT_OF_SCOPE_MESSAGE`, never an empty dashboard. TH also
 *   counts the conversions stored without a market. The market narrows the
 *   conversions, members and withdrawals; MyCashback reach, clicks,
 *   catalogue health, rewards and quests have no market and are not
 *   narrowed.
 * - `include` (NEW, #4366): `ADMIN_V2_DASHBOARD_INCLUDE_SHARE` asks for
 *   GoGoCash's share on the period lines. Only the Executive overview
 *   (page 10) sends it: the share is one more database read that prices
 *   every counted order (bounded at 3 seconds; on `all` it may run out and
 *   leave the share out). Left out, the API reads exactly what it read
 *   before #4366 and no line carries the share. Any other value (another
 *   word, another case, empty, sent twice) is 400 with
 *   `ADMIN_V2_DASHBOARD_INCLUDE_MESSAGE`.
 */
export interface AdminV2DashboardInsightsQuery {
  range?: AdminV2DashboardRange;
  market?: string;
  include?: typeof ADMIN_V2_DASHBOARD_INCLUDE_SHARE;
}

/**
 * One currency's money, in that currency (#3679): amounts in different
 * currencies are never added together.
 * - `currency`: the stored code, trimmed and upper case;
 *   `ADMIN_V2_DASHBOARD_UNKNOWN_CURRENCY` when the conversions have none.
 *   Ingest stores non-THB money as USD, so Vietnam shows mostly a USD line.
 * - `conversions`: every status, as the conversion counts.
 * - `gmv` (sale) and `payout` (commission, what the partner pays
 *   GoGoCash): approved, pending, paid and yet to consume (a travel booking
 *   before its stay, #5456) conversions only (status trimmed, any case). Major units; each conversion is cut to 2 decimals (never
 *   rounded) before the sum.
 */
export interface AdminV2DashboardCurrencyMoney {
  currency: string;
  conversions: number;
  gmv: number;
  payout: number;
}

/**
 * A period line (`currencyBreakdown`, `priorCurrencyBreakdown`): one
 * currency's money and, NEW (BE-27, #4366), GoGoCash's share of partner
 * commission. Founder decision, 1 Nov 2026: gross share. For the orders
 * `payout` counts (approved, pending, paid and yet to consume, in this currency):
 * - `memberCashback`: what those orders pay members, as their wallets show
 *   it (the wallet's own fee, Max cap, saved purchase terms and locked
 *   cashback); each order cut to 2 decimals, and an order whose wallet shows
 *   nothing, 0 or less adds 0. So does an order no member's wallet holds:
 *   one stored with neither a member `user_id` nor an `aff_sub1` of
 *   `user_id:<member id>` (a guest click, a hand-pasted link, no tag), whose
 *   whole commission is GoGoCash's.
 * - `gogocashShare`: `payout` minus `memberCashback`, so `payout` =
 *   `memberCashback` + `gogocashShare` to the satang. Below 0 when an order's
 *   cashback was locked above a later, lower partner payout.
 * Referral bonuses, rewards, compensation, MyCashback and withdrawal fees
 * are their own figures and are not taken off. A referral bonus stored as a
 * conversion counts in `payout` and, paid in full, in `memberCashback`, so it
 * adds nothing to the share.
 *
 * Both come together or not at all, and only when the request sends
 * `include=share` (`AdminV2DashboardInsightsQuery`); without it no line
 * carries them. With it, the API still leaves both out when it cannot read
 * the Fee Structure, when its share read does not finish within its time
 * bound (3 seconds on the database), or when a line's sums do not add up to
 * the satang; an API from before #4366 leaves them out too. Show "Not
 * available yet" then, never 0. Amounts in different currencies are never
 * added together.
 */
export interface AdminV2DashboardPeriodMoney extends AdminV2DashboardCurrencyMoney {
  memberCashback?: number;
  gogocashShare?: number;
}

/**
 * NEW (#4965): one currency's requests waiting on member bank details
 * (withdrawal status `awaiting_payout_details`) and their money, for the
 * Platform dashboard's task.
 * - `currency`: the request's stored code, trimmed and upper case;
 *   `ADMIN_V2_DASHBOARD_UNKNOWN_CURRENCY` when it has none (never THB).
 * - `count`: requests, at least 1. A request's MyCashback companion row
 *   (`parent_withdraw_id`) is part of its request, never one of its own.
 * - `total`: major units, BEFORE the withdrawal fee: the `amount_total` of
 *   each request plus that of each live MyCashback half (void not set)
 *   whose money is still to be sent, whatever the half's market, as the
 *   admin list folds it in; each row cut to 2 decimals (never rounded)
 *   before the sum. A half is still to be sent while its status, trimmed
 *   and lower case, is one of `ADMIN_V2_DASHBOARD_UNSENT_WITHDRAW_STATUSES`
 *   (pending, awaiting_payout_details). A half rejected or returned is back
 *   in the member's balance; one approved, paid or completed on its own has
 *   already left GoGoCash; one with any other status is in neither; none of
 *   them adds anything. The page added the same
 *   `amount_total` before #4965 (the GoGoCash half only). The admin list's
 *   rows show the transfer amount (GoGoCash plus MyCashback, less the fee),
 *   and since #4809 fold in a waiting request's half only while it is still
 *   to be sent, by this same rule. So this total differs from the sum of
 *   those rows only by each request's fee, plus any second half (a row
 *   folds in one half per request; this total adds every one).
 *   A request whose own MyCashback void is set (#4809) holds no money and
 *   is no request.
 * Amounts in different currencies are never added together (D22, #4416);
 * every currency is cut to 2 decimals, USD included.
 */
export interface AdminV2AwaitingPayoutDetailsMoney {
  currency: string;
  count: number;
  total: number;
}

/** A Top brands row: one partner offer with conversions in the window. */
export interface AdminV2DashboardTopOffer {
  offerId: number;
  /** The newest conversion's shop name; "Unknown offer" when it has none. */
  offerName: string;
  /** The newest conversion's merchant id. */
  merchantId: number;
  /** The partner, lower case; "involve" when the conversion names none. */
  networkId: string;
  /** The publisher account; "default" when the conversion names none. */
  providerAccount: string;
  /** The catalogue offer's public logo (#3677), or null. */
  logoUrl: string | null;
  conversions: number;
  /** THB only: a conversion in another currency adds nothing. */
  gmv: number;
  payout: number;
  /** Always "THB": the currency of `gmv` and `payout`. */
  currency: "THB";
  /**
   * Every currency, most conversions first, then by `currency`. Its THB
   * line equals `gmv` and `payout`.
   */
  moneyByCurrency: AdminV2DashboardCurrencyMoney[];
}

/** A By partner row: one partner with conversions in the window. */
export interface AdminV2DashboardNetwork {
  /** The partner, lower case; "involve" when the conversion names none. */
  networkId: string;
  /** "Involve Asia", "Optimise" or "AccessTrade"; else the id ("Unknown" if blank). */
  networkName: string;
  /** Distinct offers (offer id and publisher account) with conversions. */
  offersCount: number;
  conversions: number;
  /** THB only, as on a Top brands row. */
  gmv: number;
  payout: number;
  /** Always "THB". */
  currency: "THB";
  /** As on a Top brands row. */
  moneyByCurrency: AdminV2DashboardCurrencyMoney[];
}

/**
 * The money blocks of `GET /admin/dashboard/insights`, exactly as the API
 * answers them (#4416). The answer carries more blocks
 * (`DashboardInsightsResponse` in the admin); its other THB figures (the KPI
 * totals, `payoutRatio`, the statistics) follow the THB-only rule of a row's
 * `gmv`.
 */
export interface AdminV2DashboardInsightsMoney {
  /** Always "THB": the currency of every THB-only figure. */
  currency: "THB";
  /**
   * One line per currency in the window: most conversions first, then by
   * the stored code (so a missing code sorts first). The lines'
   * `conversions` add up to the KPI conversion count, and the THB line
   * equals the KPI sale and payout totals. With `include=share`, each line
   * carries GoGoCash's share when the API can work it out
   * (`AdminV2DashboardPeriodMoney`).
   */
  currencyBreakdown: AdminV2DashboardPeriodMoney[];
  /**
   * The same for the period before; null for `all`, which has none. Pair a
   * line with `currencyBreakdown` by `currency`, never by position.
   */
  priorCurrencyBreakdown: AdminV2DashboardPeriodMoney[] | null;
  /**
   * At most `ADMIN_V2_DASHBOARD_TOP_OFFERS_LIMIT` offers: most conversions
   * first, then by `networkId`, `providerAccount` and `offerId`.
   */
  topOffers: AdminV2DashboardTopOffer[];
  /** Every partner: most conversions first, then by `networkId`. */
  networkBreakdown: AdminV2DashboardNetwork[];
  /**
   * NEW (#4965): the requests waiting on member bank details now, whatever
   * `range` says, in the admin's countries (or the `market` asked for; TH
   * also counts the requests stored without a market). One line per stored
   * currency code (`AdminV2AwaitingPayoutDetailsMoney`), most requests first,
   * then by the code. Empty when none wait. null when the API's read of them
   * failed or did not finish within its bound (3 seconds on the database):
   * show no count and no amount then, never 0. An API from before #4965
   * leaves the key out. The Platform dashboard reads its task from here and
   * downloads no withdrawal to add them up.
   */
  awaitingPayoutDetailsByCurrency: AdminV2AwaitingPayoutDetailsMoney[] | null;
}

/* ---------- #5708 S18 slice 1: the dashboard numbers an admin agent reads ---------- */

/**
 * NEW (#5708, S18 slice 1; founder decision Q7 of 7 Nov 2026): the Platform
 * dashboard's headline numbers in one small answer, for the read tool
 * `get_dashboard_numbers` that the admin's in-page WebMCP agent and the
 * remote Admin MCP share. No admin page reads it.
 *
 * - `viewer` and up; a custom role is refused (the route has no
 *   `@RequirePermission`). Readable through the Admin MCP
 *   (`@AdminMcpRead()`). Reads only: there is no write beside it.
 * - Held to the admin's countries: a country admin or region lead reads
 *   their own markets, head office every market. A `market` outside them,
 *   or an admin whose countries resolve to none, is 403 with
 *   `ADMIN_V2_OUT_OF_SCOPE_MESSAGE`, never an empty answer.
 * - 60 calls a minute per client on the route, and 22 a minute per admin's
 *   agents across tabs (`WebMcpBudgetGuard`); over either is 429.
 * - Every read writes one admin access-log entry,
 *   `ADMIN_V2_DASHBOARD_NUMBERS_READ_ACTION`, before the answer is sent: the
 *   market asked for, and `via: webmcp` when the in-page agent read it. A
 *   read whose entry cannot be written fails.
 * - Without the API's country-scope or access-log service the route refuses
 *   (403) rather than read every country unlogged.
 *
 * It is `GET /admin/dashboard/insights` for the same range and market
 * (`include` never sent), cut down by `adminV2DashboardNumbers` to the
 * blocks the admin's countries narrow: members, conversions and the
 * withdrawal queue. MyCashback reach, clicks, catalogue health, rewards,
 * quests and growth truth have no market and are left out, as are the
 * alerts, Top brands, By partner and the day chart.
 */
export const ADMIN_V2_DASHBOARD_NUMBERS_PATH = "/admin/dashboard/numbers";
/** The access-log action of one dashboard numbers read. */
export const ADMIN_V2_DASHBOARD_NUMBERS_READ_ACTION =
  "dashboard.numbers_viewed";
export const ADMIN_V2_DASHBOARD_NUMBERS_RANGE_MESSAGE =
  "range must be 7d, 30d, 90d or all";

/**
 * `GET /admin/dashboard/numbers` query. Another key is 400 ("property
 * <name> should not exist").
 * - `range`: exactly one of `ADMIN_V2_DASHBOARD_RANGE_PRESETS`; left out, the
 *   API reads `ADMIN_V2_DASHBOARD_DEFAULT_RANGE`. Anything else (a custom
 *   window, "7D", an unknown word, empty, sent twice) is 400 with
 *   `ADMIN_V2_DASHBOARD_NUMBERS_RANGE_MESSAGE`: unlike insights, an agent is
 *   never answered for a window it did not ask for.
 * - `market`: as on insights. Two letters in any case (read upper case), or
 *   empty for every market the admin may see; anything else is 400 with
 *   `ADMIN_V2_DASHBOARD_MARKET_MESSAGE`. TH also counts the members,
 *   conversions and withdrawals stored without a market.
 */
export interface AdminV2DashboardNumbersQuery {
  range?: AdminV2DashboardRangePreset;
  market?: string;
}

/**
 * One currency's conversion money in a period, in that currency: the
 * insights line (`AdminV2DashboardCurrencyMoney`) under the tool's names.
 * `sale_amount` is its `gmv` (the order value) and `payout` the partner's
 * commission: approved, pending, paid and yet to consume conversions only,
 * each cut to 2 decimals before the sum. `conversions` counts every status.
 */
export interface AdminV2DashboardNumbersMoney {
  currency: string;
  conversions: number;
  sale_amount: number;
  payout: number;
}

/** The withdrawal queue now, THB requests only (the insights buckets). */
export interface AdminV2DashboardNumbersWithdrawals {
  /** Always "THB": the currency of `pending`, `approved` and `rejected`. */
  currency: "THB";
  /** Waiting for review: requests, their `amount_total` before the fee, and the oldest's time. */
  pending: { count: number; total: number; oldest_at: string | null };
  /** Approved, paid or completed: requests and their `amount_total`. */
  approved: { count: number; total: number };
  /** Rejected or returned: requests only; their money is back with the member. */
  rejected: { count: number };
  /** Pending requests older than 48 hours. */
  pending_over_48h: number;
  /**
   * The requests waiting on member bank details, every currency, one line
   * each (`AdminV2AwaitingPayoutDetailsMoney`); null when the API could not
   * total them, never 0.
   */
  awaiting_bank_details: AdminV2AwaitingPayoutDetailsMoney[] | null;
}

/**
 * The `GET /admin/dashboard/numbers` answer: one object, not paged. Money
 * is in major units of its own currency, already cut (never rounded) to 2
 * decimals; amounts in different currencies are never added together.
 * Times are ISO 8601 in UTC; the window is cut on Bangkok days.
 */
export interface AdminV2DashboardNumbers {
  /** The preset read. */
  range: AdminV2DashboardRangePreset;
  /**
   * The window: from 00:00 Bangkok on its first day (the Unix epoch for
   * `all`) up to the moment of the read.
   */
  period: { from: string; to: string };
  /** The one market asked for, upper case, or null for every market the admin may see. */
  market: string | null;
  members: {
    /** GoGoCash members in scope, all time. */
    total: number;
    /** Members who joined in the window. */
    joined_in_period: number;
    /** Members who joined in the period before; null for `all`. */
    joined_in_prior_period: number | null;
  };
  conversions: {
    /** Commercial conversions in the window, every status and currency. */
    count: number;
    /** The same for the period before; null for `all`. */
    prior_count: number | null;
    /** One line per currency, most conversions first, then by the code. */
    by_currency: AdminV2DashboardNumbersMoney[];
    /** The same for the period before; null for `all`. Pair lines by `currency`. */
    prior_by_currency: AdminV2DashboardNumbersMoney[] | null;
  };
  /** The queue now, whatever `range` says. */
  withdrawals: AdminV2DashboardNumbersWithdrawals;
  /** When the API read these numbers. */
  last_updated: string;
}

/**
 * The blocks of an insights answer (`GET /admin/dashboard/insights`) that
 * `adminV2DashboardNumbers` reads. The API's own answer and the admin mock's
 * both satisfy it, so the two cut the same way.
 */
export interface AdminV2DashboardNumbersSource {
  lastUpdated: string;
  period: { from: string; to: string };
  kpis: {
    current: { gogocashUsers: number; conversionCount: number };
    prior: { conversionCount: number } | null;
    newUsersInPeriod: number;
    priorNewUsersInPeriod?: number | null;
  };
  currencyBreakdown: readonly AdminV2DashboardCurrencyMoney[];
  priorCurrencyBreakdown: readonly AdminV2DashboardCurrencyMoney[] | null;
  withdrawByStatus: {
    /** `oldestAt` is null, or left out, when nothing is pending. */
    pending: { count: number; total: number; oldestAt?: string | null };
    approved: { count: number; total: number };
    rejected: { count: number };
  };
  withdrawMetrics: { pendingOver48hCount: number };
  awaitingPayoutDetailsByCurrency?:
    readonly AdminV2AwaitingPayoutDetailsMoney[] | null;
}

/** One insights currency line under the tool's names, and only its own fields. */
function dashboardNumbersMoney(
  line: AdminV2DashboardCurrencyMoney,
): AdminV2DashboardNumbersMoney {
  return {
    currency: line.currency,
    conversions: line.conversions,
    sale_amount: line.gmv,
    payout: line.payout,
  };
}

/**
 * NEW (#5708): the dashboard numbers of one insights answer, read for
 * `range` and `market` (upper case, or null for every market the admin may
 * see). Copies only the fields `AdminV2DashboardNumbers` names, so a block
 * insights adds later, or GoGoCash's share on a period line, never reaches
 * an agent. The figures are the answer's own: nothing is added, cut again
 * or rounded. The API's route and the admin mock both answer with it.
 */
export function adminV2DashboardNumbers(
  source: AdminV2DashboardNumbersSource,
  range: AdminV2DashboardRangePreset,
  market: string | null,
): AdminV2DashboardNumbers {
  const { kpis, withdrawByStatus } = source;
  return {
    range,
    period: { from: source.period.from, to: source.period.to },
    market,
    members: {
      total: kpis.current.gogocashUsers,
      joined_in_period: kpis.newUsersInPeriod,
      joined_in_prior_period: kpis.priorNewUsersInPeriod ?? null,
    },
    conversions: {
      count: kpis.current.conversionCount,
      prior_count: kpis.prior?.conversionCount ?? null,
      by_currency: source.currencyBreakdown.map(dashboardNumbersMoney),
      prior_by_currency:
        source.priorCurrencyBreakdown?.map(dashboardNumbersMoney) ?? null,
    },
    withdrawals: {
      currency: "THB",
      pending: {
        count: withdrawByStatus.pending.count,
        total: withdrawByStatus.pending.total,
        oldest_at: withdrawByStatus.pending.oldestAt ?? null,
      },
      approved: {
        count: withdrawByStatus.approved.count,
        total: withdrawByStatus.approved.total,
      },
      rejected: { count: withdrawByStatus.rejected.count },
      pending_over_48h: source.withdrawMetrics.pendingOver48hCount,
      awaiting_bank_details:
        source.awaitingPayoutDetailsByCurrency?.map((line) => ({
          currency: line.currency,
          count: line.count,
          total: line.total,
        })) ?? null,
    },
    last_updated: source.lastUpdated,
  };
}
