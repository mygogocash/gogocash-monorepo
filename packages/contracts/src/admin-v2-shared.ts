/**
 * Admin redesign v2, Phase 1 contracts (#4375): shared reads many v2 pages
 * use, agreed before the server work so the pages build against the admin
 * mock (`apps/admin/src/lib/mockAdminV2Shared.ts`) while the API implements
 * the same types.
 *
 * - BE-01 (#3667): the member name on member cells (D3: the username).
 * - BE-02 (#4361): one summary block (counts and totals) for 11 pages' lists.
 * - BE-03 (#3960): before and after values on Platform activity events.
 * - BE-04 (#4362): six more switches on `GET /admin/feature-status`.
 * - BE-05 (#4363): member lookup by email, phone or member ID.
 * - BE-14 (#4246): the quest live-scoring flag for every admin role.
 * - #4177: the Rewards and compensation totals (page 4), shaped like BE-02.
 *
 * Field case follows the API module a route lives in (activity, feature
 * status and quests answer in snake_case); brand-new shapes use camelCase.
 * Erasable TypeScript only: the API loads this file at Node runtime.
 */

/* ---------- Errors (every route below) ---------- */

/**
 * What a refused or failed request answers with. The API's global filter
 * (`apps/api/src/common/sanitised-exception.filter.ts`) sends one envelope for
 * every status: `{ statusCode, message, timestamp, path }`. `message` is one
 * string; a list of validation messages is joined with ", " (the join that
 * `getApiErrorMessage` makes too). There is no `error` key. Allowlisted codes
 * add their own fields: a rate-limit 429 adds `code`, `retry_after_seconds` and
 * `bucket`. Pages show `message` as it is; a 5xx or a network failure is the
 * drawn "Could not load" state.
 * - 400 validation: the ValidationPipe's messages, in the order the API reports
 *   them (`limit`: Max, Min, IsInt).
 * - 403 refused, 404, 503: the same envelope.
 * - 429: the same envelope, with `code`, `retry_after_seconds` and `bucket`.
 * - 500: `{ statusCode: 500, message: "Internal server error", timestamp, path }`.
 */
export interface AdminV2SharedErrorBody {
  statusCode?: number;
  /** One string; a list of validation messages is joined with ", ". */
  message: string;
  /** Stamped on every error by the API's filter. */
  timestamp?: string;
  /** The sanitised request path, stamped by the API's filter. */
  path?: string;
  /** Not sent by the API's filter; still optional for the admin mock's refusal bodies. */
  error?: string;
  code?: string;
  retry_after_seconds?: number;
  bucket?: string;
}

/* ---------- BE-01 (#3667): the member name ---------- */

/**
 * Where a member's display name comes from. D3 (#4348) decided option 3
 * (31 Oct 2026): the account's username, with no new personal data. Pages
 * build the name with `adminV2MemberName`. Option 1 (first and last name)
 * would add "profile_name" here without changing `AdminV2MemberName`.
 */
export const ADMIN_V2_MEMBER_NAME_SOURCES = ["username"] as const;
export type AdminV2MemberNameSource =
  (typeof ADMIN_V2_MEMBER_NAME_SOURCES)[number];

/**
 * The bold name in a member cell, shown before the User ID. NEW on member
 * rows as `memberName` (each read adds it under #3667); the member lookup
 * (BE-05) sends it as `name`.
 */
export interface AdminV2MemberName {
  /** The username today; null when the account has none (the cell shows the User ID alone). */
  displayName: string | null;
  /** Where `displayName` came from; null when it is null. */
  source: AdminV2MemberNameSource | null;
}

/** The member name from a username, as the API builds it: trimmed, blank means none. */
export function adminV2MemberName(username: unknown): AdminV2MemberName {
  const displayName = typeof username === "string" ? username.trim() : "";
  return displayName
    ? { displayName, source: "username" }
    : { displayName: null, source: null };
}

/* ---------- BE-02 (#4361): summaries for the count frames ---------- */

/**
 * NEW routes, one per list: `GET <list path>/summary`. Each takes the list's
 * own filter parameters (page, limit and cursor are ignored) and has the
 * list's guards. Each count applies every list filter except the one its
 * frame sets, so picking a frame never zeroes the others; the admin's
 * country scope always applies. Money is cut to 2 decimals, never rounded.
 * Pages 33 and 38 share the category summary. The rewards summary (page 4,
 * #4177) takes no filters: its frames are fixed Bangkok periods.
 *
 * Page 27 (Subscription) has no summary and no route: its "On a free trial"
 * frame shows "Not available" (decided 1 Nov 2026, owner question 5, option
 * A). Subscription records carry no trial marker and no code creates them,
 * so there is nothing to count. The page (#4213) draws that frame without a
 * request.
 */
export const ADMIN_V2_SUMMARY_PATHS = {
  customerInbox: "/admin/customer-inbox/summary",
  referralPayouts: "/admin/referral-payouts/summary",
  conversions: "/admin/conversion-all/summary",
  myCashbackUsers: "/admin/list-mycashback-users/summary",
  creditScores: "/admin/credit-scores/summary",
  membership: "/admin/membership/users/summary",
  productAccess: "/admin/product-access/summary",
  categories: "/offer/admin/category/list/summary",
  feeCoupons: "/admin/withdraw-fee-coupons/summary",
  markets: "/admin/market-availability/summary",
  rewards: "/admin/rewards/summary",
} as const;

/** The list's own query, passed through unchanged. */
export type AdminV2SummaryQuery = Readonly<
  Record<string, string | number | boolean | undefined>
>;

/** Every summary route answers `{ summary }`. */
export interface AdminV2SummaryResponse<TSummary> {
  summary: TSummary;
}

/** A money total in major units, cut to 2 decimals (`cutMoney2`). */
export interface AdminV2MoneyTotal {
  amount: number;
  /**
   * ISO 4217, upper case; "THB" on every v2 total except an item in another
   * currency, which carries its own code: a rewards summary item (#4177) or
   * a referral payouts item (#4361). A referral payouts code is checked by
   * its shape only (three letters A to Z once upper-cased), never against the
   * ISO 4217 list.
   */
  currency: string;
}

/** A summary part a page does not use: always sent, always `{}`. */
export type AdminV2SummaryNone = Record<string, never>;

/** Page 12: the side menu. `viewer` + inbox:view. */
export interface AdminV2CustomerInboxCounts {
  /** Every thread the list shows with no channel or status filter. */
  all: number;
  /** A member is waiting on staff (the list's `unanswered=1`). */
  waiting: number;
  in_app: number;
  line_oa: number;
  messenger: number;
}

export interface AdminV2CustomerInboxSummary {
  counts: AdminV2CustomerInboxCounts;
  totals: AdminV2SummaryNone;
  items: AdminV2SummaryNone;
  /** When the block was counted (ISO 8601). */
  asOf: string;
}

/**
 * #4273 slice 1: the side-menu block plus whether in-app chat is switched on.
 * The boolean sits beside `summary`. The shared block stays four keys.
 */
export interface AdminV2CustomerInboxSummaryResponse {
  summary: AdminV2CustomerInboxSummary;
  /**
   * True only when `SUPPORT_CHAT_ENABLED` is the literal `"1"`.
   * A boolean only: no other switch, label, or config.
   */
  in_app_enabled: boolean;
}

/** Page 13: the Paid and Not paid frames for the list's period. `viewer`. */
export interface AdminV2ReferralPayoutsCounts {
  /**
   * Every paid row, whatever its currency: the THB rows of `totals.paid`,
   * plus each item's `counts.paid`, plus `paid_currency_unknown`.
   */
  paid: number;
  /**
   * The ledger's waiting-or-voided rows (waiting for the partner, or
   * voided), which page 13 labels "Waiting or voided".
   */
  not_paid: number;
  /**
   * Paid rows whose currency cannot be read: no bonus row, or a bonus row
   * whose `currency` is neither blank (read as THB, as the payout writer
   * reads it) nor three letters. Counted in `paid`, added to no total and
   * never to THB. Sent only when there is one.
   */
  paid_currency_unknown?: number;
}

export interface AdminV2ReferralPayoutsTotals {
  /**
   * Bonuses paid in the period in THB only. A bonus credited in another
   * currency is an item; nothing is converted.
   */
  paid: AdminV2MoneyTotal;
}

/** The paid rows credited in one currency other than THB. */
export interface AdminV2ReferralPayoutsItemCounts {
  paid: number;
}

export interface AdminV2ReferralPayoutsItemTotals {
  /** Their bonuses in the item's currency: each cut to 2 decimals, added. */
  paid: AdminV2MoneyTotal;
}

export interface AdminV2ReferralPayoutsSummaryItem {
  counts: AdminV2ReferralPayoutsItemCounts;
  totals: AdminV2ReferralPayoutsItemTotals;
}

export interface AdminV2ReferralPayoutsSummary {
  counts: AdminV2ReferralPayoutsCounts;
  totals: AdminV2ReferralPayoutsTotals;
  /**
   * Keyed by currency, A to Z: each currency other than THB a paid bonus was
   * credited in, upper-cased as stored and three letters A to Z (the ISO 4217
   * shape, not checked against the list). `{}` when no paid bonus reads as
   * another currency: every one is THB, or the rest cannot be read.
   */
  items: Record<string, AdminV2ReferralPayoutsSummaryItem>;
  asOf: string;
}

/** Page 20: the three status frames (`paid` counts as approved). `viewer`. */
export interface AdminV2ConversionListCounts {
  pending: number;
  approved: number;
  rejected: number;
}

export interface AdminV2ConversionListSummary {
  counts: AdminV2ConversionListCounts;
  totals: AdminV2SummaryNone;
  items: AdminV2SummaryNone;
  asOf: string;
}

/** Page 24: linked, not linked, banned (the list's `status` values). `viewer`. */
export interface AdminV2MyCashbackUsersCounts {
  linked: number;
  unlinked: number;
  banned: number;
}

export interface AdminV2MyCashbackUsersSummary {
  counts: AdminV2MyCashbackUsersCounts;
  totals: AdminV2SummaryNone;
  items: AdminV2SummaryNone;
  asOf: string;
}

/**
 * Page 25: one count per tier. Keys are the stored tier name, case as stored
 * (`Bronze`, `Silver`, `Gold`, `Platinum`), plus `none` for members with no
 * tier. `viewer`.
 */
export interface AdminV2CreditScoresSummary {
  counts: Record<string, number>;
  totals: AdminV2SummaryNone;
  items: AdminV2SummaryNone;
  asOf: string;
}

/**
 * Page 26, this Bangkok calendar month (the month `asOf` falls in).
 * `superadmin`. Both counts take the list's query and the admin's country
 * scope; `left_this_month` drops the list's `status`, which its frame sets.
 * An admin whose assignment resolves to no country gets zeros (paid still
 * null while the billing record is not recording), as the list lists no
 * rows.
 */
export interface AdminV2MembershipCounts {
  /**
   * Memberships that ended this month and have not come back: status
   * `expired` with its end date in the month (the time ran out, a free trial
   * that was not continued, or the account was deleted), or status
   * `cancelled` with its cancel date in the month (an admin cancel).
   */
  left_this_month: number;
  /**
   * GoGoPass members charged this month: a first payment or a renewal above
   * 0 in production, dated by the purchase time, each member once, among the
   * members the list holds. A free-trial start is not a charge; a charge
   * refunded later still counts. Null while the GoGoPass billing record
   * (#4069) is not recording (its switch is off, or its indexes are not
   * built): the frame says "Not recorded yet", never 0.
   */
  paid_this_month: number | null;
}

export interface AdminV2MembershipSummary {
  counts: AdminV2MembershipCounts;
  totals: AdminV2SummaryNone;
  items: AdminV2SummaryNone;
  asOf: string;
}

export const ADMIN_V2_PRODUCT_ACCESS_PRODUCTS = ["spend", "compare"] as const;
export type AdminV2ProductAccessProduct =
  (typeof ADMIN_V2_PRODUCT_ACCESS_PRODUCTS)[number];

/**
 * Page 29, per product. `viewer`, like the Product access list. Each figure
 * covers every country where its product is on, so the block goes only to
 * an admin whose countries include every country where either product is
 * on (head office always). Any other admin, and one whose assignment
 * resolves to no country, gets 403 with `ADMIN_V2_OUT_OF_SCOPE_MESSAGE` and
 * neither figure.
 */
export interface AdminV2ProductAccessItemCounts {
  /**
   * Who "Everyone" reaches: the accounts placed in a country where the
   * product is on (its app menu switch is live) that are not switched off,
   * so can still sign in. An account with no stored market counts as TH.
   * GoGoCompare's "Everyone" also opens it to visitors who are not signed
   * in; they are not counted. 0 when the product is on in no country.
   */
  everyone_reach: number;
}

export interface AdminV2ProductAccessSummaryItem {
  counts: AdminV2ProductAccessItemCounts;
}

export interface AdminV2ProductAccessSummary {
  counts: AdminV2SummaryNone;
  totals: AdminV2SummaryNone;
  items: Record<AdminV2ProductAccessProduct, AdminV2ProductAccessSummaryItem>;
  asOf: string;
}

/** Pages 33 and 38, per category id. `viewer`. */
export interface AdminV2CategoryItemCounts {
  /** Live brands in the category (page 33). */
  brands: number;
  /** Brands whose terms are this category's terms, their own or picked as "Category template" (page 38). */
  terms_brands: number;
}

export interface AdminV2CategorySummaryItem {
  counts: AdminV2CategoryItemCounts;
}

export interface AdminV2CategoriesSummary {
  counts: AdminV2SummaryNone;
  totals: AdminV2SummaryNone;
  /** Keyed by category id; a category with no brands is still listed with zeros. */
  items: Record<string, AdminV2CategorySummaryItem>;
  asOf: string;
}

/**
 * Page 49 frames, this Bangkok calendar month. `viewer`, Thailand only like
 * the coupon list (`GET /admin/withdraw-fee-coupons`): an admin whose markets
 * leave out TH gets 403 with `ADMIN_V2_OUT_OF_SCOPE_MESSAGE` before any read.
 */
export interface AdminV2FeeCouponsCounts {
  live: number;
  ended: number;
  used_this_month: number;
}

export interface AdminV2FeeCouponsTotals {
  waived_this_month: AdminV2MoneyTotal;
}

export interface AdminV2FeeCouponItemCounts {
  used_this_month: number;
}

export interface AdminV2FeeCouponItemTotals {
  /** Fee waived by this coupon since it was made, THB. */
  waived: AdminV2MoneyTotal;
}

export interface AdminV2FeeCouponSummaryItem {
  counts: AdminV2FeeCouponItemCounts;
  totals: AdminV2FeeCouponItemTotals;
}

export interface AdminV2FeeCouponsSummary {
  counts: AdminV2FeeCouponsCounts;
  totals: AdminV2FeeCouponsTotals;
  /** Keyed by coupon id. */
  items: Record<string, AdminV2FeeCouponSummaryItem>;
  asOf: string;
}

/** Page 71, per country, for the confirm pop-ups. `viewer`. */
export interface AdminV2MarketItemCounts {
  /** Accounts placed in the country that are not switched off (can sign in). */
  members: number;
  /**
   * Accounts placed in the country in the 7 x 24 h before `asOf`, both
   * edges included, switched-off ones too.
   */
  signups_7d: number;
  /**
   * The country's withdrawal requests waiting for review: status `pending`,
   * MyCashback companion rows left out (the Withdraw page's To review tab).
   */
  withdrawals_in_review: number;
}

export interface AdminV2MarketSummaryItem {
  counts: AdminV2MarketItemCounts;
}

export interface AdminV2MarketsSummary {
  counts: AdminV2SummaryNone;
  totals: AdminV2SummaryNone;
  /**
   * Keyed by ISO-2 country code, upper case: one item per country the
   * Markets list shows, zeros included, for the admin's countries only
   * (head office gets every country). An admin whose assignment resolves
   * to no country gets 403 with `ADMIN_V2_OUT_OF_SCOPE_MESSAGE`.
   */
  items: Record<string, AdminV2MarketSummaryItem>;
  asOf: string;
}

/* ---------- #4177: page 4, Rewards and compensation ---------- */

/**
 * One currency's frames: this Bangkok calendar month and this Bangkok
 * calendar year, the ones `asOf` falls in. A type figure covers the period in
 * its name, never all time: the type frames show this month and the year
 * frame's bar splits the year (canvas `Rewards.dc.html`). `untyped` is a
 * reward with no type (an old "Others" credit or an old Create Reward grant),
 * so the four types add up to `given_*` exactly.
 */
export interface AdminV2RewardsItemCounts {
  given_this_month: number;
  given_this_year: number;
  /** Members given at least one reward; counted, never listed. */
  members_this_month: number;
  members_this_year: number;
  prize_this_month: number;
  giveaway_this_month: number;
  compensation_this_month: number;
  untyped_this_month: number;
  prize_this_year: number;
  giveaway_this_year: number;
  compensation_this_year: number;
  untyped_this_year: number;
}

/** The same figures in money: each reward cut to 2 decimals, then added. */
export interface AdminV2RewardsItemTotals {
  given_this_month: AdminV2MoneyTotal;
  given_this_year: AdminV2MoneyTotal;
  prize_this_month: AdminV2MoneyTotal;
  giveaway_this_month: AdminV2MoneyTotal;
  compensation_this_month: AdminV2MoneyTotal;
  untyped_this_month: AdminV2MoneyTotal;
  prize_this_year: AdminV2MoneyTotal;
  giveaway_this_year: AdminV2MoneyTotal;
  compensation_this_year: AdminV2MoneyTotal;
  untyped_this_year: AdminV2MoneyTotal;
}

export interface AdminV2RewardsSummaryItem {
  counts: AdminV2RewardsItemCounts;
  totals: AdminV2RewardsItemTotals;
}

/**
 * Page 4: the rows of `GET /admin/rewards` (reward credits and reward
 * conversions) with that list's `viewer` floor and country scope. NEW route,
 * `ADMIN_V2_SUMMARY_PATHS.rewards`; it takes no filters.
 */
export interface AdminV2RewardsSummary {
  counts: AdminV2SummaryNone;
  totals: AdminV2SummaryNone;
  /** Keyed by currency (ISO 4217, upper case); THB is always listed. */
  items: Record<string, AdminV2RewardsSummaryItem>;
  /** When the block was counted (ISO 8601); its Bangkok month and year. */
  asOf: string;
}

/* ---------- BE-03 (#3960): Platform activity, before and after ---------- */

/** Today's route; NEW is `changes` on every event. `viewer`. */
export const ADMIN_V2_ACTIVITY_PATH = "/admin/activity";
export const ADMIN_V2_ACTIVITY_DEFAULT_LIMIT = 20;
export const ADMIN_V2_ACTIVITY_MAX_LIMIT = 100;
export const ADMIN_V2_ACTIVITY_ACTOR_TYPES = [
  "admin",
  "customer",
  "system",
] as const;
export type AdminV2ActivityActorType =
  (typeof ADMIN_V2_ACTIVITY_ACTOR_TYPES)[number];

/** `GET /admin/activity` query (today). */
export interface AdminV2ActivityQuery {
  page?: number;
  limit?: number;
  from?: string;
  to?: string;
  actor_id?: string;
  action?: string;
  entity_type?: string;
  entity_id?: string;
  search?: string;
  /** Reads are left out unless true. */
  include_reads?: boolean;
}

/**
 * #5706 S17: the header the admin's in-page WebMCP client sends on every
 * request it makes through the admin's same-origin proxy. The API reads it
 * to write `via` on the read entry and, on the WebMCP read routes, to spend
 * the agent's per-admin budget of 22 calls a minute per route (#5706 L1;
 * any non-empty value is budgeted; a remote Admin MCP session spends the
 * same budget without it). It grants nothing: no role or country
 * scope reads it, and the budget can only refuse. A page can send it too,
 * which only marks that page's own read as the agent's and spends that budget.
 */
export const ADMIN_AGENT_HEADER = "x-admin-agent";

/** #5706 S17: the values `via` takes; the header value the API stores as one. */
export const ADMIN_V2_ACTIVITY_VIA = ["webmcp"] as const;
export type AdminV2ActivityVia = (typeof ADMIN_V2_ACTIVITY_VIA)[number];

/** A stored value; objects and lists arrive as their JSON text. */
export type AdminV2ActivityValue = string | number | boolean | null;

/**
 * NEW. One "before → after" clause, built with the same rules as the CSV
 * export's changes column (`admin-activity-export.ts`), so the page and the
 * file agree.
 */
export interface AdminV2ActivityChange {
  /** The field that changed; null for a bare status change (`from` and `to`). */
  field: string | null;
  /** The country the change applies to (fee and referral changes); null otherwise. */
  country: string | null;
  before: AdminV2ActivityValue;
  after: AdminV2ActivityValue;
  /** Unit of `before` where the action stores one; null otherwise. */
  before_unit: string | null;
  /** Unit of `after` where the action stores one; null otherwise. */
  after_unit: string | null;
}

export interface AdminV2ActivityEvent {
  _id: string;
  occurred_at: string;
  actor_type: AdminV2ActivityActorType;
  actor_id?: string;
  actor_label?: string;
  action: string;
  entity_type: string;
  entity_id?: string;
  summary: string;
  /** Redacted by the API's metadata allowlist. */
  metadata: Record<string, unknown>;
  access_kind?: "read" | "write";
  /**
   * #5706 S17: "webmcp" on a read the admin's in-page browser agent made.
   * Absent on a page's read, on every change, and on entries written before.
   */
  via?: AdminV2ActivityVia;
  /** Reads only: when the read row expires. */
  expire_at?: string;
  /** Mongo's version key on stored rows; ignore it. */
  __v?: number;
  /** NEW. Empty when the action stores only a summary. */
  changes: AdminV2ActivityChange[];
}

/** `GET /admin/activity`, newest first. */
export interface AdminV2ActivityListResponse {
  data: AdminV2ActivityEvent[];
  total: number;
  page: number;
  limit: number;
}

/* ---------- BE-04 (#4362): switch states ---------- */

/** Today's route, every role. NEW: the last six keys. Read only; on or off, never a value. */
export const ADMIN_V2_FEATURE_STATUS_PATH = "/admin/feature-status";

/**
 * In this order. New keys and the switch each reports (through the owning
 * module's own predicate, never a second read of the variable):
 * - floating_widget: FLOATING_WIDGET_ENABLED (page 74)
 * - quest_tasks_v2: QUEST_TASK_V2_ENABLED (page 56)
 * - partner_reread: INVOLVE_RECONCILIATION_ENABLED, the nightly partner re-read
 *   and, since #5211, the admin re-reads (the break-glass too) and the quest
 *   provisional-score re-read
 * - support_chat: SUPPORT_CHAT_ENABLED, in-app chat (page 12)
 * - gogopass: REVENUECAT_ENTITLEMENTS_ENABLED (page 28)
 * - mycashback_adjudication: MYCASHBACK_ADJUDICATION_ENABLED (page 14)
 * - auto_brand_card_tags: AUTO_BRAND_CARD_TAGS_ENABLED (#3984, page 6)
 * - reward_list: REWARD_BATCH_ENABLED with REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED (#3504 S1, page 4)
 * - reward_schedule: REWARD_SCHEDULE_ENABLED with REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED (#3504 S2, page 4)
 * - point_grant_schedule: ADMIN_POINT_GRANT_SCHEDULE_ENABLED (#4970 S2, page 45)
 */
export const ADMIN_V2_FEATURE_KEYS = [
  "notification_campaign_sending",
  "quest_revisions",
  "brand_affiliate_linking",
  "missing_order_evidence",
  "floating_widget",
  "quest_tasks_v2",
  "partner_reread",
  "support_chat",
  "gogopass",
  "mycashback_adjudication",
  "auto_brand_card_tags",
  "reward_list",
  "reward_schedule",
  "point_grant_schedule",
] as const;
export type AdminV2FeatureKey = (typeof ADMIN_V2_FEATURE_KEYS)[number];

export interface AdminV2FeatureStatus {
  key: AdminV2FeatureKey;
  label: string;
  enabled: boolean;
  /** Plain words for an admin: what "off" means for them, and who turns it on. */
  when_off: string;
}

/** `GET /admin/feature-status`: one entry per key, in key order. */
export interface AdminV2FeatureStatusResponse {
  features: AdminV2FeatureStatus[];
}

/* ---------- BE-05 (#4363): member lookup ---------- */

/**
 * NEW route. `support` and up, plus the built-in Accountant (rewards and
 * points; it ranks as viewer on the API's `@Roles`, so the API route is
 * `@Roles('viewer')` with an explicit check). 30 a minute per admin, logged as
 * the read action `member.lookup_viewed`. Exact match only, never a partial
 * list.
 */
export const ADMIN_V2_MEMBER_LOOKUP_PATH = "/admin/members/lookup";
export const ADMIN_V2_MEMBER_LOOKUP_MAX_QUERY_LENGTH = 254;
export const ADMIN_V2_MEMBER_LOOKUP_INVALID_MESSAGE =
  "Enter an email, a phone number or a member ID.";

export const ADMIN_V2_MEMBER_LOOKUP_MATCHES = [
  "email",
  "phone",
  "user_id",
] as const;
export type AdminV2MemberLookupMatch =
  (typeof ADMIN_V2_MEMBER_LOOKUP_MATCHES)[number];

export const ADMIN_V2_MEMBER_STATUSES = ["active", "disabled"] as const;
export type AdminV2MemberStatus = (typeof ADMIN_V2_MEMBER_STATUSES)[number];

/**
 * `q`: a 24-hex member id (case ignored), an email (has "@"; matched as typed
 * or in lower case), or a phone number (spaces, dashes and brackets ignored;
 * once they are removed it must be an optional + and 8 to 15 digits, or
 * nothing is found; a Thai mobile is also tried in its other stored form, +66
 * or 0; compared exactly with the stored value, so a number stored with
 * punctuation is not found). Empty or longer than 254 characters: 400 with
 * `ADMIN_V2_MEMBER_LOOKUP_INVALID_MESSAGE`.
 */
export interface AdminV2MemberLookupQuery {
  q: string;
}

export interface AdminV2MemberLookupHit {
  userId: string;
  name: AdminV2MemberName;
  status: AdminV2MemberStatus;
  walletFrozen: boolean;
  /** When the wallet was frozen; null when it is not. */
  walletFrozenAt: string | null;
  matchedBy: AdminV2MemberLookupMatch;
}

/**
 * `member` is null when nothing matched exactly, or when more than one
 * account matched (`ambiguous: true`: ask for the member ID instead).
 */
export interface AdminV2MemberLookupResponse {
  member: AdminV2MemberLookupHit | null;
  ambiguous: boolean;
}

/* ---------- #5796 slice 2: the command palette's member and record lookup ---------- */

/**
 * NEW route `POST /admin/lookup` with the body `{ q }`: what the command
 * palette searches as the admin types. A POST, so a typed name, email or
 * phone number travels in the body and never sits in a request address.
 *
 * `viewer` and up. A custom role needs `conversion:view`, `users:view`,
 * `withdraw:view` and `brands:view`, the read permissions of every screen a
 * result opens, as the universal search asks. 60 lookups a minute per
 * signed-in admin (240 per client address). Country admins and region leads
 * find only their own markets' members and records; an assignment with no
 * country finds nothing. Every lookup writes one access-log row
 * (`admin_lookup.viewed`) with the kind and length of the search, the number
 * of results and the members shown, never the search itself.
 *
 * `q` is trimmed, then must be 3 to 120 characters with no control character
 * (`ADMIN_V2_LOOKUP_QUERY_PATTERN`); anything else, a missing `q` or another
 * key answers 400 with `ADMIN_V2_LOOKUP_INVALID_MESSAGE` (another key: the
 * validation words for that key).
 */
export const ADMIN_V2_LOOKUP_PATH = "/admin/lookup";
export const ADMIN_V2_LOOKUP_MIN_QUERY_LENGTH = 3;
export const ADMIN_V2_LOOKUP_MAX_QUERY_LENGTH = 120;
/** Characters counted as code points, so one emoji is one character. */
export const ADMIN_V2_LOOKUP_QUERY_PATTERN = /^\P{Cc}{3,120}$/u;
/** At most this many members and this many records come back. */
export const ADMIN_V2_LOOKUP_PAGE_SIZE = 10;
export const ADMIN_V2_LOOKUP_INVALID_MESSAGE =
  "Type 3 to 120 characters: a name, email, phone number, order number or ID.";

/**
 * How a member was found:
 * - `user_id`: 24 hex characters, the member ID (case ignored).
 * - `email`: text with "@", an email that starts with it (as typed, or in
 *   lower case); a name search also tries the email this way.
 * - `phone`: an optional +, then digits with spaces, dashes or brackets (3 or
 *   more digits), a stored phone number that starts with it; a Thai number is
 *   also tried in its other stored form (0 or +66).
 * - `name`: any other text, a username that holds it (case ignored).
 */
export const ADMIN_V2_LOOKUP_MEMBER_MATCHES = [
  "user_id",
  "email",
  "phone",
  "name",
] as const;
export type AdminV2LookupMemberMatch =
  (typeof ADMIN_V2_LOOKUP_MEMBER_MATCHES)[number];

/** The record's own screen: Conversions, Withdrawals or Missing conversions. */
export const ADMIN_V2_LOOKUP_RECORD_KINDS = [
  "partner_record",
  "payout",
  "claim",
] as const;
export type AdminV2LookupRecordKind =
  (typeof ADMIN_V2_LOOKUP_RECORD_KINDS)[number];

/**
 * How a record was found:
 * - `record_id`: the partner record ID (digits, no leading zero), or the
 *   payout or claim ID (24 hex characters).
 * - `order_number`: 4 to 64 letters, digits and `. _ / -` with at least one
 *   digit, a partner record with that order number. A claim's order number
 *   is found by Find linked records, not here.
 */
export const ADMIN_V2_LOOKUP_RECORD_MATCHES = [
  "record_id",
  "order_number",
] as const;
export type AdminV2LookupRecordMatch =
  (typeof ADMIN_V2_LOOKUP_RECORD_MATCHES)[number];

export interface AdminV2LookupRequest {
  q: string;
}

/**
 * A member who matched. Erased accounts are never found. The email and the
 * phone are masked by the API and the full values never leave it; a username
 * that would give them away (an email, a phone number, or the email's own
 * first part) is masked the same way (`s***`).
 */
export interface AdminV2LookupMember {
  userId: string;
  name: AdminV2MemberName;
  /** `a***@example.com`; null when the account has no email. */
  maskedEmail: string | null;
  /** `***5678`, the last 4 digits; null when the account has no phone. */
  maskedPhone: string | null;
  /** The member's market code; null when none is stored. */
  market: string | null;
  status: AdminV2MemberStatus;
  matchedBy: AdminV2LookupMemberMatch;
}

/** A record that matched, with what its row in the palette shows. */
export interface AdminV2LookupRecord {
  kind: AdminV2LookupRecordKind;
  /** The ID its screen opens it by: the partner record, payout or claim ID. */
  id: string;
  /** The member it belongs to; null when it has none (an untagged order). */
  userId: string | null;
  orderNumber: string | null;
  /** The shop or brand name stored on the record; null when none is stored. */
  shopName: string | null;
  /** The status as stored (a partner record's in its canonical words). */
  status: string | null;
  /** The record's market (a claim: its member's); null when none is known. */
  market: string | null;
  /** The conversion time, or when the payout or claim was made, as ISO; null when not stored. */
  occurredAt: string | null;
  matchedBy: AdminV2LookupRecordMatch;
}

/**
 * Members newest account first, records newest first. `membersMore` and
 * `recordsMore` say there were more than `ADMIN_V2_LOOKUP_PAGE_SIZE`: type
 * more to narrow it. `orderNumbersUnavailable` is true when the order-number
 * read could not run here (its index is not built yet), so an order number
 * found nothing even if a record holds it.
 */
export interface AdminV2LookupResponse {
  members: AdminV2LookupMember[];
  membersMore: boolean;
  records: AdminV2LookupRecord[];
  recordsMore: boolean;
  orderNumbersUnavailable: boolean;
}

/* ---------- BE-14 (#4246): quest live scoring ---------- */

export const ADMIN_V2_QUEST_SCORE_MODES = ["off", "shadow", "live"] as const;
export type AdminV2QuestScoreMode = (typeof ADMIN_V2_QUEST_SCORE_MODES)[number];

/**
 * NEW route, every role (`viewer`): the part of the Super Admin
 * `score-status` a page needs. 400 `Invalid quest id`, 404 `Quest not found`,
 * 503 `Quest provisional score status is unavailable`, as `score-status`.
 */
export function adminV2QuestLiveScoringPath(questId: string): string {
  return `/point/admin-quest/${encodeURIComponent(questId)}/live-scoring`;
}

export interface AdminV2QuestLiveScoring {
  quest_id: string;
  /** The quest's month was switched on for live scoring. */
  configured: boolean;
  /** QUEST_PROVISIONAL_SCORE_MODE on the API. */
  mode: AdminV2QuestScoreMode;
  /** `configured && mode === "live"`: the board fills during the month. */
  live: boolean;
}
