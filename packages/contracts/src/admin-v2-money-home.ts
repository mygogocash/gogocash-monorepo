/**
 * Admin redesign v2, Phase 4 contracts (#4378), slice 1: the Money list
 * reads. Agreed before the server work, so the Money pages build against the
 * admin mock (`apps/admin/src/lib/mockAdminV2MoneyHome.ts`) while the API
 * adds the same filters (#4195).
 *
 * - BE-29 (#4195): search on the stranded MyCashback accounts (page 14).
 * - BE-30 (#4195): the "why not paid" filter on the unpaid referral bonuses
 *   (page 13).
 * - BE-31 (#4195): the date range and flagged-only filters on Transactions
 *   (page 16).
 *
 * Every route keeps today's answer; each NEW part is marked NEW. A client
 * treats a NEW response field as optional until its server ticket ships it,
 * and sends a NEW query key only once the server takes it: today's API
 * refuses an unknown query key with 400 ("property <name> should not exist"),
 * except on the stranded list, which reads no query and ignores every key.
 * Field case follows the API module each route lives in. Erasable TypeScript
 * only: the API loads this file at Node runtime.
 *
 * Later slices of #4378 add BE-28 and BE-27 (`GET /admin/dashboard/insights`)
 * to this file. BE-06 (the Cash flow feed) and BE-12 (batch and scheduled
 * rewards) wait on open decisions recorded on #4378.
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
 * NEW `reason`: only that reason's bonuses count in `data`, `total`,
 * `totalPages` and `owedTotal`; `byReason` still splits every owed bonus, so
 * the reason frames keep their numbers. Another value is 400 with
 * `ADMIN_V2_REFERRAL_UNPAID_REASON_MESSAGE`.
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
   * THB. The API adds each bonus as satang / 100 in floating point, so the
   * figure can carry binary dust (1.3900000000000001): show it through
   * `cutMoney2`. An unvalued bonus adds 0.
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
 * from now minus that many days of 24 hours, up to now, both included.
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
 *   `aff_sub1`, a withdrawal's account name or bank name. (The API's DTO
 *   text says email or username; the service reads neither.)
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
