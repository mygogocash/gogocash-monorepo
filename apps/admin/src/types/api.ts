import type { Permission } from "@/lib/rbac/permissions";
import type { AdminCountrySet, AdminGeoScope } from "@/lib/rbac/geoScope";
import type {
  AdminV2PartnerCurrencyHeld,
  AdminV2ProgramFeeMode,
  WithdrawRejectionCode,
} from "@gogocash/contracts";

// API Types
export interface LoginRequest {
  email: string;
  password: string;
  /** "Keep me logged in" → the API issues a 30-day token instead of 7 days. */
  rememberMe?: boolean;
}

export interface LoginResponse {
  _id: string;
  username: string;
  email: string;
  password: string;
  createdAt: string;
  updatedAt: string;
  __v: number;
  token: string;
  role?: string;
  permissions?: Permission[];
  scope?: AdminGeoScope;
  countrySet?: AdminCountrySet;
}

/** GET /admin/profile — never includes password or a bearer token. */
export interface AdminProfileResponse {
  _id: string;
  username: string;
  email: string;
  role?: string;
  permissions?: Permission[];
  scope?: AdminGeoScope;
  countrySet?: AdminCountrySet;
  createdAt?: string;
  updatedAt?: string;
}

export interface ApiError {
  message: string;
  status: number;
  errors?: Record<string, string[]>;
  /** Nest machine code when present (e.g. POLICY_TRANSACTIONS_UNSUPPORTED). */
  code?: string;
  /** Nest ops-actionable detail appended by getApiErrorMessage for POLICY_* gates. */
  reason?: string;
  /** The API's correlation id (`x-request-id`, #5710 E2): a UUID, shown as "Ref: <id>". */
  requestId?: string;
}

export interface User {
  id: string;
  name: string;
  email: string;
  avatar?: string;
}

export interface RegisterRequest {
  name: string;
  email: string;
  password: string;
  password_confirmation: string;
}

export interface RegisterResponse {
  id: string;
  name: string;
  email: string;
  avatar?: string;
  message?: string;
}

export interface AdminUsersQuery {
  limit?: number;
  page?: number;
  search?: string;
  role?: string;
  status?: string;
}

export interface AdminUsersResponse {
  data: DataAdminUsers[];
  pagination: Pagination;
}

export interface DataAdminUsers {
  _id: string;
  username: string;
  email: string;
  /** Role id — a built-in tier (`super_admin`…) or a custom role id. */
  role?: string;
  status?: "active" | "pending";
  scope?: AdminGeoScope;
  countrySet?: AdminCountrySet;
  createdAt: Date;
  updatedAt: Date;
  __v: number;
}

export interface AdminDeleteResponse {
  acknowledged: true;
  deletedCount: 1;
}

export interface AdminCreateInput {
  username: string;
  email: string;
  password: string;
  role?: string;
}

/** A role definition (built-in tier or custom) with its granted permissions. */
export interface RoleDef {
  id: string;
  label: string;
  description?: string;
  system: boolean;
  permissions: Permission[];
}

export interface RolesResponse {
  data: RoleDef[];
}

export interface Pagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

// Regular User Types (from /user endpoint)

/**
 * #2221 — the LIST endpoint (`GET /user`) now projects each row to
 * `_id, username, email, address, market` (see `USER_LIST_PROJECTION`,
 * apps/api/src/user/user.service.ts). Every other field below arrives only
 * from other sources (mock mode, create/update payload typing) or not at all —
 * `membershipTier` / `subscriptionPlan` / `creditScore` were never populated
 * by the live API, which is why those columns render "—" outside mock mode.
 * Do not widen the projection to feed a new column without deciding the
 * data-minimisation question first: the admin view of a member must not be
 * broader than the member's own PDPA export.
 */
export interface RegularUser {
  _id: string;
  address: string;
  __v: number;
  email: string;
  id_crossmint: string;
  id_twitter: string;
  username: string;
  mobile?: string;
  id_firebase: string;
  createdAt: Date;
  updatedAt: Date;
  birthdate: Date | null;
  country: string | null;
  gender: string | null;
  /** Membership tier name (e.g. "Basic", "GoGoPass Plus"). */
  membershipTier?: string;
  /** Subscription plan name (e.g. "Monthly Premium"); absent if not subscribed. */
  subscriptionPlan?: string;
  /** Credit score (0–1000); drives the credit tier. Absent for users without a score. */
  creditScore?: number;
  /**
   * #1890 — the launch market this account settles in (TH | VN | PH | LA).
   * Optional here because legacy API builds omit it and pre-market accounts
   * were never stamped; render those as unknown, not TH.
   */
  market?: string;
}
export interface UsersQuery {
  limit?: number;
  page?: number;
  search?: string;
  role?: string;
  status?: string;
  /** Sort key: "newest" | "name" | "tier" | "membership" (see lib/userSort). */
  sort?: string;
  /** Filter: credit tier id "bronze" | "silver" | "gold" | "platinum". */
  tier?: string;
  /** Filter: membership tier name, e.g. "Basic" | "GoGoPass Plus". */
  membership?: string;
  /** Filter: subscription "monthly" | "annual" | "none" (see lib/userFilter). */
  subscription?: string;
  /**
   * #1890 — server-side launch-market scope (TH | VN | PH | LA). An
   * unsupported value is IGNORED by the API (full list returned), never 400'd
   * and never folded to TH.
   */
  market?: string;
}

export interface UsersResponse {
  data: RegularUser[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface DashboardStatsResponse {
  gogocashUsers: number;
  mycashbackUsers: number;
}

export interface DashboardWithdrawStatusBucket {
  count: number;
  total: number;
  /** ISO8601 — oldest pending request (pending only). */
  oldestAt?: string | null;
}

export interface DashboardSummaryResponse {
  /** Currency used by every scalar financial total in this response. */
  currency: "THB";
  /** Count of commercial conversions across currencies and statuses. */
  conversionCount: number;
  conversionTotalPayout: number;
  /** Sum of sale amounts for conversions in scope (when provided by API). */
  conversionTotalSaleAmount?: number;
  period?: { from: string; to: string };
  lastUpdated?: string;
  withdrawByStatus: {
    pending: DashboardWithdrawStatusBucket;
    approved: DashboardWithdrawStatusBucket;
    rejected: DashboardWithdrawStatusBucket;
  };
  priorPeriod?: {
    conversionCount: number;
    conversionTotalPayout: number;
    conversionTotalSaleAmount?: number;
  };
}

/** One Apex-style statistics bundle (matches `statisticsChartMockData` shape). */
export type DashboardStatisticsSeriesName =
  "Clicks" | "Conversions" | "Sale Amount" | "Estimated Earnings";

export interface DashboardStatisticsBundle {
  categories: string[];
  series: {
    name: DashboardStatisticsSeriesName;
    data: number[];
  }[];
  description: string;
}

export type DashboardStatisticsByTab = Record<
  "day" | "week" | "month" | "quarter" | "year",
  DashboardStatisticsBundle
>;

export type DashboardInsightRange = "7d" | "30d" | "90d" | "all";

/**
 * A selectable insight range: either a preset, or a custom window encoded as the
 * token `custom:<YYYY-MM-DD>:<YYYY-MM-DD>` (see `@/lib/insightRange`).
 */
export type DashboardInsightRangeValue = DashboardInsightRange | string;

export interface DashboardKpiSnapshot {
  gogocashUsers: number;
  mycashbackUsers: number;
  conversionCount: number;
  conversionTotalPayout: number;
  conversionTotalSaleAmount: number;
}

export interface DashboardKpiBlock {
  current: DashboardKpiSnapshot;
  prior: DashboardKpiSnapshot | null;
  newUsersInPeriod: number;
  /**
   * #3680: members who joined in the period before, for the New members
   * change line. Null when the range has no period before (All). Optional
   * while the admin and the API deploy apart.
   */
  priorNewUsersInPeriod?: number | null;
}

export interface DashboardTopOfferRow {
  offerId: number;
  offerName: string;
  merchantId: number;
  /** Affiliate network namespace for offerId. */
  networkId: string;
  /** Publisher/account namespace within the affiliate network. */
  providerAccount: string;
  conversions: number;
  gmv: number;
  payout: number;
  /** Financial values are fail-closed to THB; conversions span currencies. */
  currency: "THB";
  /**
   * #3677: the brand's own logo, or null when the catalogue has none.
   * Optional while the admin and the API deploy apart.
   */
  logoUrl?: string | null;
}

export interface DashboardNetworkRow {
  networkId: string;
  networkName: string;
  offersCount: number;
  conversions: number;
  gmv: number;
  payout: number;
  /** Network totals are intentionally scoped to the dashboard currency. */
  currency: "THB";
}

export interface DashboardCommissionHealth {
  missingAdminCap: number;
  missingPartnerCap: number;
  adminOverPartner: number;
}

export interface DashboardDataAvailability {
  available: boolean;
  reason: string;
}

export interface DashboardAnalyticsAvailability {
  clicks: DashboardDataAvailability;
  commissionHealth: DashboardDataAvailability;
  quests: DashboardDataAvailability;
}

export type DashboardAlertSeverity = "low" | "medium" | "high";

export interface DashboardAlert {
  id: string;
  severity: DashboardAlertSeverity;
  category?: "commercial" | "withdrawals" | "catalog" | "data-quality";
  title: string;
  body: string;
  href: string;
  metric?: string;
  evidence?: string;
  deltaPct?: number;
}

export interface DashboardWithdrawMetrics {
  approvalRatePct: number | null;
  pendingOver48hCount: number;
  rejectedSharePct: number | null;
}

export interface DashboardCountMixRow {
  users: number;
}

export interface DashboardGrowth {
  newGoGoCashUsers: number;
  newMyCashbackReach: number | null;
  registrations: { date: string; users: number }[];
  providerMix: ({ provider: string } & DashboardCountMixRow)[];
  countryMix: ({ country: string } & DashboardCountMixRow)[];
}

export interface DashboardConversionHealth {
  approvedRatePct: number | null;
  pendingRatePct: number | null;
  rejectedRatePct: number | null;
  latestConversionAt: string | null;
  attributedConversions: number;
  attributionCoveragePct: number | null;
}

export interface DashboardCurrencyRow {
  currency: string;
  conversions: number;
  gmv: number;
  payout: number;
}

export interface DashboardIntent {
  clicks: number;
  uniqueClickers: number;
  latestClickAt: string | null;
  topClickedOffers: {
    offerId: number;
    merchantId: number;
    networkId: string;
    offerName: string;
    clicks: number;
  }[];
  topFavoritedOffers: {
    offerId: string;
    offerName: string;
    favorites: number;
  }[];
}

export interface DashboardRewards {
  events: number;
  pointsIssued: number;
  uniqueEarners: number;
  /** Added after the base rewards block; optional during rolling deploys. */
  revokedEvents?: number;
  pointsRevoked?: number;
  byCategory: {
    category: string;
    events: number;
    pointsIssued: number;
  }[];
}

export interface DashboardCatalogHealth {
  totalOffers: number;
  liveOffers: number;
  disabledOffers: number;
  missingLogo: number;
  missingBanner: number;
  missingTrackingLink: number;
  missingCommission: number;
  /**
   * #1835. OPTIONAL on purpose, and they must stay optional — do not "tidy"
   * these into the required list in `isDashboardCatalogHealth`. The admin app
   * and the API deploy independently, so an admin build that lands first would
   * fail the whole validator and blank every catalog number on the dashboard,
   * to report two fields that were never the point.
   *
   * `mintableOffers` is the denominator for `missingMerchantDomains` and is not
   * interchangeable with `liveOffers`: it counts the offers that can actually
   * mint (`ACTIVE_OFFER_FILTER`), while `liveOffers` counts everything not
   * disabled.
   */
  mintableOffers?: number;
  missingMerchantDomains?: number;
  sources: { source: string; total: number; live: number }[];
  categories: { category: string; total: number; live: number }[];
}

export interface DashboardWithdrawQueue {
  pendingAgeBuckets: {
    under24h: number;
    from24To48h: number;
    over48h: number;
  };
  oldestPendingAt: string | null;
  pendingGross: number;
  pendingNet: number;
  approvedGross: number;
  approvedNet: number;
  feesCollected: number;
}

export interface DashboardDataQuality {
  level: "high" | "limited";
  notices: string[];
  latestConversionAt: string | null;
  latestClickAt: string | null;
  attributedConversions: number;
  attributionCoveragePct: number | null;
  unknownConversionStatuses: number;
  unknownWithdrawalStatuses: number;
}

export type DashboardQuestLifecycle = "live" | "scheduled" | "ended";

/** Mock / API funnel — unique users per step (illustrative). */
export interface DashboardQuestFunnelCounts {
  viewed: number;
  joined: number;
  tasksStarted: number;
  fullyCompleted: number;
}

export interface DashboardQuestRow {
  id: string;
  status: string;
  rewardStatus: string;
  startDate: string;
  endDate: string;
  taskCount: number;
  /** Enrolled users (mock leaderboard size). */
  participantCount: number;
  lifecycle: DashboardQuestLifecycle;
  /** Quest schedule overlaps the dashboard insight window */
  overlapsSelectedRange: boolean;
  funnel: DashboardQuestFunnelCounts;
  activeParticipants: number;
  pointsIssued: number;
  taskOfferCount: number;
  taskMerchantCount: number;
  conditionalTaskCount: number;
  /** Conversions attributed to this quest in the insight period (mock heuristic). */
  attributedConversions: number;
  attributedGmv: number;
  attributedPayout: number;
  /** Promotional surfaces enabled (Facebook / Line / any banner). */
  channelFacebook: boolean;
  channelLine: boolean;
  channelBanner: boolean;
  /** Days until schedule end; negative after end; null if dates invalid. */
  daysUntilEnd: number | null;
}

export interface DashboardQuestEngagementTotals {
  enrolledInOverlapping: number;
  activeInOverlapping: number;
  fullCompletesInOverlapping: number;
  pointsIssuedInOverlapping: number;
}

export interface DashboardQuestAttributionTotals {
  attributedConversionsInPeriod: number;
  attributedGmvInPeriod: number;
  attributedPayoutInPeriod: number;
  /** Attributed conversions as a share of all conversions in the insight period. */
  shareOfPeriodConversionsPct: number | null;
}

export interface DashboardQuestTaskMix {
  offerTasks: number;
  merchantTasks: number;
  conditionalTasks: number;
}

export interface DashboardQuestChannelTotals {
  questsWithFacebook: number;
  questsWithLine: number;
  questsWithBanner: number;
}

export interface DashboardQuestTimelineBar {
  id: string;
  shortId: string;
  startDate: string;
  endDate: string;
  lifecycle: DashboardQuestLifecycle;
  /** 0–100 where “today” sits in [start,end]; clamped for ended/scheduled. */
  progressThroughSchedulePct: number;
}

export interface DashboardQuestLeaderboardRow {
  rank: number;
  label: string;
  points: number;
}

export interface DashboardQuestMetrics {
  totalQuests: number;
  liveNow: number;
  scheduled: number;
  ended: number;
  overlappingSelectedRange: number;
  totalParticipantsInOverlapping: number;
  rows: DashboardQuestRow[];
  engagement: DashboardQuestEngagementTotals;
  attribution: DashboardQuestAttributionTotals;
  funnelTotals: DashboardQuestFunnelCounts;
  taskMix: DashboardQuestTaskMix;
  channels: DashboardQuestChannelTotals;
  timeline: DashboardQuestTimelineBar[];
  /** Preview for the largest overlapping quest by enrollment (mock). */
  leaderboardPreview: {
    questId: string;
    questShortId: string;
    rows: DashboardQuestLeaderboardRow[];
  } | null;
}

export interface DashboardInsightsResponse {
  lastUpdated: string;
  range: DashboardInsightRange | string;
  /** Financial values are THB-only; commercial conversion counts span currencies. */
  currency: "THB";
  availability: DashboardAnalyticsAvailability;
  period: { from: string; to: string };
  kpis: DashboardKpiBlock;
  withdrawByStatus: DashboardSummaryResponse["withdrawByStatus"];
  withdrawMetrics: DashboardWithdrawMetrics;
  /** Additive v1 insight blocks are optional during rolling API/Admin deploys. */
  growth?: DashboardGrowth;
  conversionHealth?: DashboardConversionHealth;
  currencyBreakdown?: DashboardCurrencyRow[];
  intent?: DashboardIntent;
  rewards?: DashboardRewards;
  catalogHealth?: DashboardCatalogHealth;
  withdrawQueue?: DashboardWithdrawQueue;
  dataQuality?: DashboardDataQuality;
  conversionsByStatus: Record<string, number>;
  payoutRatio: number | null;
  topOffers: DashboardTopOfferRow[];
  networkBreakdown: DashboardNetworkRow[];
  commissionHealth: DashboardCommissionHealth;
  alerts: DashboardAlert[];
  insightSummary: string;
  statistics: DashboardStatisticsByTab;
  quests: DashboardQuestMetrics;
}

/**
 * Admin-controlled offer card / listing tags (app merchandising).
 * Canonical contract + normalizer live in @gogocash/contracts (#19 P4-1);
 * re-exported here so existing "@/types/api" import sites keep working.
 */
import type { OfferDisplayTags } from "@gogocash/contracts";

export type { OfferDisplayTags };
export {
  DEFAULT_OFFER_DISPLAY_TAGS,
  normalizeOfferDisplayTags,
} from "@gogocash/contracts";

/** One product-type row on an offer (display name + commission details for admins). */
export interface OfferProductTypeEntry {
  name: string;
  /** Which payout this line uses (default: cashback). */
  pay_in?: "cashback" | "cash";
  /** Cashback %: saved net commission (after −30% fee), as a string. */
  commission_info: string;
  /**
   * The same rate under the key the affiliate feed and the API's `ProductTypeDto`
   * use. Read as a fallback for `commission_info` on load and written alongside it
   * on save (#516) — the API stores `product_type` as a free-form string map with
   * no row validation, so a key the admin omits is dropped from the document.
   */
  minimum?: string;
  /** Raw partner number the admin typed; editing-only, derived from `commission_info` on load and dropped on save. */
  commission_raw?: string;
  /** Cash pay-in: fixed amount paid out. */
  amount?: number | null;
  /** Cash pay-in: currency code (e.g. THB, USD). */
  currency?: string;
  /** Optional app tracking link for this brand / product line. */
  deeplink?: string;
  /** Optional free-text subtitle shown under the name in admin product-type tables. */
  description?: string;
  /** Upsize lines only, editing-only: true = `description` is a re-written override
   *  for the promo window; false/absent = use the product type's default description. */
  description_rewrite?: boolean;
  /** Upsize lines only, editing-only: true = "Others" — `name` is free-text rather
   *  than a product type chosen from the offer's list. */
  is_others?: boolean;
  /** When true, this is a plain-text heading/tagline that groups the rows below it (no commission). */
  is_tagline?: boolean;
}

/**
 * Coerce API/mock payloads to typed rows. Older data may still use `string[]`.
 */
export function normalizeOfferProductTypes(
  value: unknown,
): OfferProductTypeEntry[] {
  if (!Array.isArray(value)) return [];
  return value.map((item): OfferProductTypeEntry => {
    if (typeof item === "string") {
      return { name: item.trim(), pay_in: "cashback", commission_info: "" };
    }
    if (item && typeof item === "object") {
      const o = item as Record<string, unknown>;
      const amountNum =
        o.amount == null || o.amount === "" ? null : Number(o.amount);
      return {
        name: String(o.name ?? "").trim(),
        pay_in: o.pay_in === "cash" ? "cash" : "cashback",
        // The affiliate feed writes the rate as `minimum`; the admin form models
        // the same value as `commission_info` (#516). Read either, preferring the
        // admin key so an edited value is never overwritten by a stale feed one.
        commission_info: String(
          o.commission_info ?? (o as { minimum?: unknown }).minimum ?? "",
        ).trim(),
        amount:
          typeof amountNum === "number" && Number.isFinite(amountNum)
            ? amountNum
            : null,
        currency: String(o.currency ?? "").trim(),
        deeplink: String(o.deeplink ?? "").trim(),
        description: String(o.description ?? "").trim(),
        // Non-empty saved description ⇒ rewrite was on (#467 load).
        ...(o.description_rewrite === true || String(o.description ?? "").trim()
          ? { description_rewrite: true }
          : {}),
        ...(o.is_others === true ? { is_others: true } : {}),
        ...(o.is_tagline === true ? { is_tagline: true } : {}),
      };
    }
    return { name: "", pay_in: "cashback", commission_info: "" };
  });
}

/**
 * POST `/offer` — create a merchant row from affiliate feed data and optional app tracking link (mock + future API).
 * The admin UI submits a `FormData` with string fields plus optional files (`logo_desktop`, `logo_mobile`, `logo_circle`, `banner`, `banner_mobile`).
 * Additional keys mirror offer edit: `disabled`, `extra_store`, `commission_entry_mode` (`manual`|`auto`), `commission_store` (manual only),
 * `all_product_types`, `product_types` (JSON array), `max_cap`, `note_to_user`, `offer_display_tags` (JSON), `policy_category_id`, `custom_terms`.
 */
export interface CreateBrandFromAffiliatePayload {
  brand_name: string;
  affiliate_network_id: string;
  /** Partner / network tracking or destination URL for this brand line. */
  affiliate_tracking_link: string;
  /** GoGoCash in-app open URL; stored as commission tracking link mapping for the new offer. */
  app_deeplink?: string;
  countries?: string;
  currency?: string;
  deeplink_store_id?: string;
  /** URL slug segment for `open/offer/{lookup}`; auto-generated if omitted. */
  lookup_value?: string;
  description?: string;
  /** Shown as partner rate hint; optional when `commission_entry_mode` is `manual`. */
  commission_store?: number | null;
  /**
   * When `true`, the brand is visible to customers worldwide, regardless of their country.
   * Customers in countries without a specific variant are routed to `default_country`'s tracking link.
   * When `false` (default), the brand is only shown to customers whose country matches `countries`.
   */
  is_global?: boolean;
  /**
   * When `true`, this brand is a marketplace/platform (e.g. Shopee, Lazada,
   * TikTok Shop) whose related suggestions should be its own shops/products
   * rather than similar brands. When `false` (default) it is a single brand.
   * See #503.
   */
  is_platform?: boolean;
  /**
   * Fallback country (matches `countries` value, e.g. `Thailand`) used when a global brand
   * is opened by a customer whose country has no dedicated variant.
   */
  default_country?: string;
}

/** Why an offer cannot mint a cashback link, or `"ok"`. Mirrors the API union. */
export type MintabilityReason =
  | "ok"
  | "no_provider_for_source"
  | "disabled"
  | "pending_review"
  | "rejected"
  | "partner_unavailable";

/**
 * `can_mint` is authoritative — the API derives it from MongoDB evaluating the
 * same liveness rule the affiliate mint's own query uses, ANDed with a
 * registered provider for the row's source. `reason` is advisory, for display.
 */
/**
 * Which hostnames an offer's product URLs are checked against. `"preview_url_fallback"`
 * means no reviewed `merchant_domains`, so the mint authorizes against the
 * partner-supplied preview link alone — the state of all 262 production offers
 * when #1835 was raised.
 *
 * Optional: an older API build omits it, and absent renders no badge.
 */
export type ProductAuthority = "reviewed" | "preview_url_fallback";

export type Mintability = {
  can_mint: boolean;
  reason: MintabilityReason;
  product_authority?: ProductAuthority;
};

export type InvolveTrackingHopClass =
  | "merchant"
  | "paused_interstitial"
  | "identity_remap"
  | "unknown"
  | "never_probed";

export type TrackingLivenessRow = {
  _id: string;
  offer_id: number;
  merchant_id: number;
  offer_name: string;
  offer_name_display?: string;
  source: "involve" | "accesstrade" | "optimise" | "impact";
  tracking_link_host: string | null;
  preview_host: string | null;
  provider_offer_id: number | null;
  provider_merchant_id: number | null;
  partner_availability: "unknown" | "available" | "unavailable";
  mintability?: Mintability;
  hop_class: InvolveTrackingHopClass;
  hop_probed_at: string | null;
  hop_status: number | null;
  hop_host: string | null;
  hop_error: string | null;
  remap_previous_offer_id: number | null;
  remap_next_offer_id: number | null;
  relinked_at: string | null;
  relink_from_offer_id: number | null;
  relink_to_offer_id: number | null;
  applied_by_type: "admin" | "system" | null;
  applied_by_label: string | null;
  applied_at: string | null;
  unhide_override_reason: string | null;
  /** #3112 S1: why the hide in force was made; null when not hidden. */
  hidden_reason?: "partner_dropped" | "link_paused" | "mint_failures" | null;
  hidden_at?: string | null;
  hidden_by_type?: "admin" | "system" | null;
  hidden_by_label?: string | null;
  skip_auto_hide: boolean;
  can_relink: boolean;
  can_unhide: boolean;
};

export type TrackingLivenessRun = {
  _id: string;
  kind: "catalog_probe" | "relink_scan" | "catalog_sync";
  status: "queued" | "running" | "succeeded" | "failed";
  total: number;
  completed: number;
  counts: Partial<
    Record<
      | "merchant"
      | "paused_interstitial"
      | "identity_remap"
      | "unknown"
      | "hidden"
      | "relinked",
      number
    >
  >;
  error_code: string | null;
  started_at: string | null;
  finished_at: string | null;
  progressed_at: string | null;
  actor_type: "admin" | "system";
  actor_label: string;
};

export type TrackingLivenessListResponse = {
  data: TrackingLivenessRow[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  summary?: Record<string, number | string | null> & {
    merchant?: number;
    paused_interstitial?: number;
    identity_remap?: number;
    unknown?: number;
    never_probed?: number;
    unavailable_count?: number;
    last_catalog_probe_at?: string | null;
  };
};

/**
 * #3112 accept this list: the short-list guard's state for one partner
 * (`GET /admin/partner-lists`). List sizes and dates only.
 */
export type PartnerListStatus = {
  source: "involve" | "optimise";
  partner: string;
  last_good_count: number | null;
  last_good_at: string | null;
  /** The smallest list that may hide brands today. */
  minimum_count: number | null;
  /** The latest refused list, only while no good run has followed it. */
  refused: {
    count: number;
    at: string;
    why: "short_list" | "feed_incomplete";
  } | null;
  can_accept: boolean;
  cannot_accept_reason:
    "nothing_refused" | "feed_incomplete" | "empty_list" | null;
  last_accepted: {
    count: number | null;
    previous_count: number | null;
    at: string | null;
    by_label: string | null;
  } | null;
};

/** `POST /admin/partner-lists/:source/accept/preview` (super admin). */
export type PartnerListAcceptPreview = PartnerListStatus & {
  accept: {
    refused_count: number;
    refused_at: string;
    new_last_good_count: number;
    new_minimum_count: number;
  } | null;
};

/** `POST /admin/partner-lists/:source/accept` (super admin). */
export type PartnerListAcceptResult = {
  status: "accepted" | "already_accepted";
  source: "involve" | "optimise";
  last_good_count: number | null;
  previous_last_good_count: number | null;
  accepted_at: string | null;
  accepted_by_label: string | null;
};

export const OFFER_COMPETITOR_PLATFORMS = ["shopback", "magpie"] as const;
export type OfferCompetitorPlatform =
  (typeof OFFER_COMPETITOR_PLATFORMS)[number];

export const OFFER_COMPETITOR_CAVEATS = [
  "none",
  "in_app_only",
  "web_excluded",
] as const;
export type OfferCompetitorCaveat = (typeof OFFER_COMPETITOR_CAVEATS)[number];

/** Admin-entered customer-facing competitor net for GoGoCompare. */
export type OfferCompetitorRate = {
  platform: OfferCompetitorPlatform;
  net_rate_percent: number;
  as_of: string;
  caveat: OfferCompetitorCaveat;
};

// Offer Types (from /offer endpoint)
export interface Offer {
  _id: string;
  offer_id: number;
  /**
   * Admin-only, and optional: the API drops the field when its supplementary
   * liveness query fails, rather than failing the whole list. Absent means
   * "unknown", which renders no badge.
   */
  mintability?: Mintability;
  __v: number;
  categories: string;
  /** The tracking model (CPS, CPA...), as the partner feed gives it. */
  commission_tracking: string;
  /**
   * The stored GoGoCash app link: written on save and by the Commission page
   * (PATCH /admin/commission-management/deeplink). Absent on a program never
   * saved since the field was added (#5522).
   */
  app_deeplink?: string;
  // Involve-style partner rows ({ Commission: "2.80%" }) or legacy plain strings —
  // collectPercentsFromPartnerRates handles both shapes.
  commissions: Array<string | Record<string, string>>;
  countries: string;
  countries_iso?: string[];
  /** Set when this offer (programme) is grouped under a Brand. */
  brand_id?: string | null;
  currency: string;
  datetime_created: Date;
  datetime_updated: Date;
  description: string;
  directory_page: string;
  is_require_approval: number;
  logo: string;
  lookup_value: string;
  marketplace_store_offer: boolean;
  merchant_id: number;
  offer_name: string;
  payment_terms: number;
  preview_url: string;
  special_commissions: unknown[];
  tracking_link: string;
  /** Admin-reviewed hostname-only advertiser authority for product-level redirects; never derived from tracking or preview URLs. */
  merchant_domains?: string[];
  /**
   * #3054: the product page a Shop now opens instead of the partner's default
   * link. Must be on `merchant_domains`; the API checks it on save.
   */
  shop_now_url?: string | null;
  /**
   * Which integration the row came from. Mirrors `OfferSource` in the API
   * schema. The admin list branch of `findAll` applies no projection, so this
   * has always been on the wire; it was simply never declared here.
   *
   * Optional because legacy rows predate the field. It is load-bearing for
   * merchant-authority copy (#1835): accesstrade's authority fallback is
   * deliberately empty rather than `preview_url`, so any message naming
   * preview_url is wrong for that source.
   */
  source?: "involve" | "optimise" | "manual" | "accesstrade" | "impact";
  /** Network name on synced drafts before an admin sets the display name. */
  partner_display_name?: string;
  partner_availability?: "unknown" | "available" | "unavailable";
  tracking_hop_class?:
    "merchant" | "paused_interstitial" | "identity_remap" | "unknown";
  tracking_hop_probed_at?: string | Date;
  tracking_type: string;
  validation_terms: number;
  /** Cashback tracking-period config; see the per-window modes below. */
  tracking_period_mode?: "auto" | "manual";
  tracking_mode?: "auto" | "manual";
  confirm_mode?: "auto" | "manual";
  tracking_days?: number | null;
  confirm_days?: number | null;
  /** Step-strip flow: 3-step (Purchase→Tracking→Confirm) or combined 2-step. */
  flow_type?: "three_step" | "two_step";
  /** Editable step captions; blank falls back to the platform defaults. */
  tracking_subtitle?: string | null;
  confirm_subtitle?: string | null;
  /**
   * API-derived windows (public GET /offer/:id attaches this and STRIPS the
   * raw fields above — the /brands/[id] route seeds from it instead).
   */
  tracking_period?: {
    tracking_days: number;
    confirm_days: number;
    /** Combined; prefer the per-window sources below. */
    source: "partner" | "manual" | "default";
    tracking_source?: "partner" | "manual" | "default";
    confirm_source?: "partner" | "manual" | "default";
    flow_type?: "three_step" | "two_step";
    tracking_subtitle?: string;
    confirm_subtitle?: string;
  };
  logo_desktop: string;
  logo_mobile: string;
  banner: string;
  logo_circle: string;
  disabled: boolean;
  offer_name_display: string;
  commission_store: number | null;
  /**
   * #4969 (BE-26 fee): the program's GoGoCash fee mode, on the admin program
   * read and the `PATCH /admin/update-offer/:id` save. `manual`: members get
   * exactly `commission_store` as typed. Absent means `auto` (a program that
   * never saved one); `adminV2ProgramFeeModeOf` reads it.
   */
  fee_mode?: AdminV2ProgramFeeMode;
  /** Admin-entered competitor nets for GoGoCompare. Absent on public GET /offer. */
  competitor_rates?: OfferCompetitorRate[];
  /** Admin-configured cap (editable in this form). */
  max_cap: number | null;
  /** Max cap as supplied by the partner / network feed (read-only). */
  partner_max_cap?: number | string | null;
  banner_mobile: string;
  /** When true, treat as top-brand placement (API field name: extra_store). */
  extra_store: boolean;
  /**
   * When `true`, this offer's brand is a marketplace/platform (Shopee, Lazada,
   * TikTok Shop, …). Mirrors the brand-level flag; edited via the offer form.
   * See #503.
   */
  is_platform?: boolean;
  /** Quest task bonus points. Values > 1 show on the customer Quest task list in legacy mode. */
  extra_point?: number;
  /** Active policy (from category; optional if API provides it) */
  active_policy?: string | null;
  /** When set, T&C for this offer come from this category’s policy (Policy Management). Empty = use offer category name to resolve. */
  policy_category_id?: string | null;
  /** Merchant/offer-specific terms shown in addition to (not instead of) the category policy unless the app merges them. */
  custom_terms?: string | null;
  /** Upsize event (optional, from API) */
  upsize_start_date?: string | null;
  upsize_end_date?: string | null;
  /** Promo start/end clock time (HH:mm), paired with the start/end dates. */
  upsize_start_time?: string | null;
  upsize_end_time?: string | null;
  upsize_special_commission?: number | null;
  upsize_max_cap?: number | null;
  /**
   * #5438 slice 2: the currency this program's caps were typed in, recorded
   * when a partner sync kept or moved its currency while it had a cap. Read
   * a saved cap's currency with `adminV2ProgramCapCurrency`, which falls back
   * to `maxCapCurrency` of `currency` when none is recorded.
   */
  cap_currency?: "THB" | "USD" | null;
  /**
   * #5438 slice 3: the partner currency a partner sync kept this capped
   * program out of. Read it with `adminV2PartnerCurrencyHeldOf`, which drops
   * a record a later sync made stale.
   */
  partner_currency_held?: AdminV2PartnerCurrencyHeld | null;
  /** Upsize promo scope: one rate for all products (true) vs per-product-line (false). */
  upsize_all_product_types?: boolean;
  /** Per–product-line commission copy for the upsize promo period (optional). */
  upsize_product_types?: OfferProductTypeEntry[];
  /** Product types for this offer (optional, from API / mock). */
  product_types?: OfferProductTypeEntry[];
  /**
   * Persisted API field (singular). Admin edit form maps this into
   * `product_types` when the plural key is absent (#428).
   */
  product_type?: OfferProductTypeEntry[];
  /** When true, admin treats this offer as covering all product lines (single tracking link / commission setup). */
  all_product_types?: boolean;
  /** Admin-entered commission notes or tiers (e.g. internal deals); separate from partner feed. */
  admin_commission_info?: string[];
  /** Short message from admin shown to end users for this offer (e.g. app offer detail). */
  note_to_user?: string | null;
  /** Optional backend publication state; `disabled` remains the admin hide/live switch. */
  status?: string | null;
  /**
   * #3112: "Partner allows cashback". `true` Yes, `false` No (never served),
   * `null` not answered yet (new partner rows). Missing on rows from before
   * the question. The API refuses to approve or switch a programme on until
   * it is answered, so the admin shows null and missing as not answered.
   */
  cashback_allowed?: boolean | null;
  /** Affiliate / performance network name (e.g. Involve Asia). Optional; UI may derive from offer id in mock. */
  affiliate_partner?: string | null;
  /** Admin-selected advertiser line (e.g. `shopee_cps`, `shopee_cps_new`); sent as store= in URL. */
  deeplink_store_id?: string | null;
  /** Pills / labels for offer discovery (category, promos, expiry messaging). */
  offer_display_tags?: OfferDisplayTags;
  /**
   * When `true`, the brand is visible to all customers regardless of country.
   * When `false` (default), only customers whose `country` is listed in `countries` see this brand.
   * See `CreateBrandFromAffiliatePayload.is_global` for the full visibility rule.
   */
  is_global?: boolean;
  /** Fallback country variant when a global brand is opened by a user whose country has no dedicated variant. */
  default_country?: string | null;
}

export interface OfferRequestForm {
  logo_desktop: File | null;
  logo_mobile: File | null;
  banner: File | null;
  logo_circle: File | null;
  offer_name_display: string;
  /** Lookup slug used in app-open URLs (persisted as `Offer.lookup_value`). */
  lookup_value: string;
  disabled: boolean;
  max_cap: number | null;
  commission_store: number | null;
  /** GoGoCompare competitor nets. Empty array clears stored rates. */
  competitor_rates: OfferCompetitorRate[];
  /** Manual entry vs. derived from partner API with −30% (see Commission Management fetch-best). */
  commission_entry_mode: "manual" | "auto";
  id: string;
  banner_mobile: File | null;
  /** Top brands toggle (persisted as extra_store). */
  extra_store: boolean;
  /** Platform/marketplace brand flag (Shopee/Lazada/TikTok Shop). See #503. */
  is_platform?: boolean;
  /** #3112: "Partner allows cashback" answer; null = not answered. */
  cashback_allowed?: boolean | null;
  /** Upsize event */
  upsize_start_date: string | null;
  upsize_end_date: string | null;
  upsize_start_time: string | null;
  upsize_end_time: string | null;
  upsize_special_commission: number | null;
  upsize_max_cap: number | null;
  /** Upsize promo scope: one rate for all products (true) vs per-product-line (false). */
  upsize_all_product_types: boolean;
  /** Product lines + commission messaging for the upsize promo (same shape as Product Type rows). */
  upsize_product_types?: OfferProductTypeEntry[];
  /** Product types (name + commission info per row) for this offer */
  product_types?: OfferProductTypeEntry[];
  /** When true, one setup applies to all product types (per-line rows ignored on save). */
  all_product_types: boolean;
  /** Admin commission lines (saved with offer; not from partner API). */
  admin_commission_info?: string[];
  /** Category whose terms & conditions apply; empty string = default (match offer category). */
  policy_category_id: string;
  /** Extra T&C copy for this offer/merchant, additive to category policy. */
  custom_terms: string;
  /** Shown to users in the app; empty = no message. */
  note_to_user: string;
  /** Affiliate network id (`involve_asia`, `optimise`, `accesstrade`, …). */
  affiliate_network_id: string;
  /** Advertiser / market for tracking link targeting (see `DEEPLINK_STORE_OPTIONS`). */
  deeplink_store_id: string;
  offer_display_tags: OfferDisplayTags;
  /**
   * LEGACY shared switch. Superseded by the per-window modes below, which fall
   * back to it when absent so pre-split offers keep their behaviour.
   */
  tracking_period_mode: "auto" | "manual";
  /** Per-window: auto mirrors validation_terms / payment_terms respectively. */
  tracking_mode: "auto" | "manual";
  confirm_mode: "auto" | "manual";
  tracking_days: number | null;
  confirm_days: number | null;
  /** Step-strip flow: 3-step (Purchase→Tracking→Confirm) or combined 2-step. */
  flow_type: "three_step" | "two_step";
  /** Editable step captions; null/empty saves clear back to the defaults. */
  tracking_subtitle: string | null;
  confirm_subtitle: string | null;
}

export interface OffersQuery {
  search?: string;
  limit?: number;
  page?: number;
  category?: string;
  status?: string;
  type?: string;
  country?: string;
  /**
   * #1890 — the operator's launch-market scope (TH | VN | PH | LA).
   *
   * Deliberately distinct from `country` above: `country` is the free-form
   * catalogue browse the customer app also uses, `market` is the console
   * scope. An offer carries no `market` of its own — the API resolves it from
   * `countries_iso` (with the legacy `countries` regex as a fallback) and
   * keeps International/Global brands visible in every market.
   */
  market?: string;
}

export interface WithdrawQuery {
  search?: string;
  limit?: number;
  page?: number;
  /** Server-side filter: pending | approved | rejected */
  status?: string;
  /** Server-side filter: e.g. bank_transfer, web3, crypto */
  method?: string;
  /**
   * #1890 — server-side launch-market scope (TH | VN | PH | LA). An
   * unsupported value is IGNORED by the API (full list returned), never 400'd
   * and never folded to TH.
   */
  market?: string;
  /**
   * Server-side "everything except these" filter (comma-separated). The
   * withdraw screen's handled table asks for `pending` to be left out, since
   * the standalone Pending queue above it already owns those rows.
   *
   * IGNORED by the API when `status` is also set — an exact status is the
   * more specific request.
   */
  excludeStatus?: string;
  /**
   * #3524 — `oldest` lists the longest-waiting request first (Page 2's
   * "To review"). Absent means newest first, the API default.
   */
  sort?: "oldest" | "newest";
}

/** One method bucket of `GET /admin/withdraw-summary` (#3523). */
export interface WithdrawSummaryMethod {
  key: "bank" | "promptpay" | "crypto";
  count: number;
  /** THB; non-THB legs converted with the API FX module. */
  totalThb: number;
  /** True when any leg was converted, so the UI prefixes "≈". */
  approx: boolean;
}

/**
 * `GET /admin/withdraw-summary` (#3523): totals across the whole
 * market-scoped dataset, not one page of rows. `byMethod` splits the
 * transferred (settled) requests only.
 */
export interface WithdrawSummary {
  pending: {
    count: number;
    totalThb: number;
    approx: boolean;
    /** ISO timestamp of the longest-waiting pending request. */
    oldestAt: string | null;
  };
  transferred: { count: number; totalThb: number; approx: boolean };
  byMethod: WithdrawSummaryMethod[];
}

export interface ConversionQuery {
  search?: string;
  limit?: number;
  page?: number;
  status?: string;
  key?: string;
  /**
   * #1890 — server-side launch-market scope (TH | VN | PH | LA), matched
   * against the denormalised `conversions.market`. Unsupported values are
   * ignored by the API rather than rejected.
   */
  market?: string;
}

export interface OffersResponse {
  data: Offer[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface TopBrandConfigEntry {
  /** Offer Mongo `_id` — the identity curated by the admin panel. */
  offerId: string;
  /** Customer-facing cashback copy shown on the Expo homepage card. */
  cashback: string;
}

/** Curated homepage top-brand rail (admin). Mock: in-memory ordered entries. */
export interface TopBrandsAdminResponse {
  /** Legacy alias of desktop order. */
  order: string[];
  orderDesktop: string[];
  orderMobile: string[];
  /** Legacy alias of brandsDesktop. */
  brands: TopBrandConfigEntry[];
  brandsDesktop: TopBrandConfigEntry[];
  brandsMobile: TopBrandConfigEntry[];
  items: Offer[];
  maxBrands: number;
}

export interface SaveTopBrandsPayload {
  brandsDesktop: TopBrandConfigEntry[];
  brandsMobile: TopBrandConfigEntry[];
}

export interface SaveTopBrandsResponse {
  success: boolean;
  brands: TopBrandConfigEntry[];
  brandsDesktop?: TopBrandConfigEntry[];
  brandsMobile?: TopBrandConfigEntry[];
  message?: string;
}

/** One curated homepage landing rail (admin view). */
export interface LandingRailAdmin {
  railId: string;
  title: string;
  emoji: string;
  link: string;
  cardVariant: string;
  position: number;
  enabled: boolean;
  orderDesktop: string[];
  orderMobile: string[];
  brandsDesktop: TopBrandConfigEntry[];
  brandsMobile: TopBrandConfigEntry[];
}

export interface LandingRailsAdminResponse {
  rails: LandingRailAdmin[];
  /** Resolved offer catalog for every curated offerId across all rails. */
  items: Offer[];
  maxRails: number;
  maxBrands: number;
}

/** One rail in a save payload. Brand lists reuse the Top brands entry shape. */
export interface SaveLandingRailPayload {
  railId: string;
  title?: string;
  emoji?: string;
  link?: string;
  cardVariant?: string;
  position?: number;
  enabled?: boolean;
  brandsDesktop?: TopBrandConfigEntry[];
  brandsMobile?: TopBrandConfigEntry[];
}

export interface SaveLandingRailsPayload {
  rails: SaveLandingRailPayload[];
}

export interface SaveLandingRailsResponse {
  success: boolean;
  rails: LandingRailAdmin[];
  message?: string;
}

export interface ResponseWithdraws {
  data: DataWithdrawsList[];
  pagination: Pagination;
}

export interface UserID {
  _id: string;
  address: string;
  email: string;
  username: string;
}
export interface DataWithdrawsList {
  user_id: UserID;
  _id: string;
  /**
   * #1890 — denormalised launch market, stamped at creation. Absent on every
   * row written before the field existed; render those as unknown, not TH.
   */
  market?: string;
  address: string;
  account_number: string;
  account_name: string;
  bank_name: string;
  amount_total: number;
  amount_net: number;
  percent_fee: number;
  status: string;
  method: string;
  tx_hash: string;
  conversion_id: number[];
  /**
   * Linked MyCashback account ids. Non-empty ONLY on the MyCashback companion
   * row — the API itself selects GoGoCash withdrawals with `mycashback_id: []`,
   * so this is the canonical GGC-vs-MCB discriminator. `conversion_id` is not:
   * a GoGoCash row may legitimately carry no conversion ids.
   * Optional: legacy API builds that predate the field omit it.
   */
  mycashback_id?: string[];
  /** Set on the MyCashback companion row, pointing at its GoGoCash parent. */
  parent_withdraw_id?: string;
  /**
   * The MyCashback leg of THIS request, folded in by `getWithdrawAll` so one
   * table row states the whole payout. Absent when the request had no MCB leg.
   */
  mycashback_companion?: { amount_total?: number } | null;
  currency: string;
  createdAt: Date;
  updatedAt: Date;
  __v: number;
  slip_file: string;
  payout_correction_fields?: string[];
  payout_correction_note?: string;
  /** When an admin asked the member to fix their payout details. */
  payout_correction_requested_at?: string | Date;
  /**
   * #3473: the deadline the daily expiry job stored, the first instant after
   * the last day the member can update on. Absent until the job stamps it, and
   * never stamped for a member the job cannot email.
   */
  payout_correction_expires_at?: string | null;
  /** The admin's reason, on a rejected request. */
  rejection_reason?: string;
  /** Why the system ended the request, when it did (#3473). */
  rejection_code?: WithdrawRejectionCode;
  /**
   * #3113 — set when the bank sent a confirmed transfer back. Reason and
   * evidence are admin-only: the API returns them on the admin list only.
   */
  returned_at?: string | Date;
  return_reason?: string;
  return_evidence_file?: string;
  return_fixed_at?: string | Date | null;
  /** "auto" — user signed on-chain; "manual" — MiniPay request, admin pays. */
  withdraw_mode?: "auto" | "manual";
  chain?: string;
  paid_by?: string;
  paid_at?: string | Date;
  /** Server-computed bank-transfer fee breakdown (optional on legacy rows). */
  withdraw_fee_base?: number;
  withdraw_fee_discount?: number;
  withdraw_fee_final?: number;
  coupon_code?: string;
}

export interface ResponseConversion {
  status: string;
  message: string;
  data: DataConversion[];
  pagination: Pagination;
}

export interface DataConversionAll {
  page: number;
  limit: number;
  count: number;
  nextPage: null;
  data: DataConversion[];
}

export interface DataConversion {
  conversion_id: number;
  offer_id: number;
  aff_sub1: null | string;
  aff_sub2: null;
  aff_sub3: null;
  aff_sub4: null;
  aff_sub5: null;
  adv_sub1: string;
  adv_sub2: string;
  adv_sub3: string;
  adv_sub4: null | string;
  adv_sub5: string;
  datetime_conversion: Date;
  conversion_status: string;
  /**
   * #1874 — why the row was flagged. Present on quarantined rows; the release
   * control keys on `unmatched_attribution` so it never offers to release a
   * quarantine raised for a different threat.
   */
  flag_reason?: string | null;
  /**
   * #1874 — the status a release would RESTORE, preserved by
   * `quarantineConversion` at `raw.original_conversion_status`. Not the
   * operator's choice; surfaced so they can see whether releasing makes the
   * row payable (`approved`) or returns it to validation (`pending`).
   */
  original_conversion_status?: string | null;
  /**
   * #1874 leftover honesty — present after a reviewed release refused
   * (`original_status_not_releasable`, `lifecycle_quarantined`, or
   * `lifecycle_rejected`). The Release control must not offer a retry that
   * will fail the same way.
   */
  release_refused_reason?: string | null;
  /**
   * #3107 follow-up 6: `true` only while paid-only withdrawals are on and the
   * partner approved this order but has not paid GoGoCash yet, so it is not
   * withdrawable. Absent otherwise.
   */
  awaiting_partner_payment?: true;
  /**
   * #3107 D3-B: `true` only while the partner's take-back of this order is
   * open: the partner reversed it after it was Confirmed, a take-back line on
   * the member's balance offsets its cashback, and it stays approved. Absent
   * otherwise.
   */
  partner_reversal_open?: true;
  affiliate_remarks: string | null;
  currency: string;
  sale_amount: string;
  payout: string;
  base_payout: string;
  bonus_payout: string;
  merchant_id: number;
  offer_name: string;
  user?: UserID;
  createdAt: Date;
  updatedAt: Date;
  remark?: string;
  /**
   * #1890 — denormalised launch market, copied from `user.market` at ingest.
   * Absent on rows written before the field existed and on rows the ingest
   * could not attribute to a user; render those as unknown, not TH.
   */
  market?: string;
  /**
   * #1953 — ingest FX pin. Present only when a non-ledger currency was
   * converted to USD at ingest. Ledger THB/USD rows omit these.
   */
  original_currency?: string | null;
  original_sale_amount?: number | null;
  original_payout?: number | null;
  original_base_payout?: number | null;
  original_bonus_payout?: number | null;
  ingest_fx_rate?: number | null;
  ingest_fx_at?: Date | string | null;
  /** #3097 — which rate priced the pin; absent on rows priced before it was kept. */
  ingest_fx_source?: string | null;
  ingest_fx_bot_day?: string | null;
  ingest_fx_last_good?: boolean | null;
}

/** Max-cap mode for global or per-region fee rules. */
export type GlobalMaxCapMode = "percent" | "fixed";

/** Shared per-country fee rule: cashback cap plus withdrawal override. */
export interface FeeWithdrawRegion {
  id: string;
  /** ISO 3166-1 alpha-2 */
  countryCode: string;
  /** ISO 4217 */
  currency: string;
  feeWithdraw: number;
  minimumWithdraw: number;
  /** Regional max cap for offers/brands in this market (optional until API returns it). */
  max_cap_mode?: GlobalMaxCapMode;
  max_cap_percent?: number;
  max_cap_amount?: number;
  max_cap_currency?: string;
}

export interface ResponseFee {
  _id: string;
  system: number;
  // store:            number;
  createdAt: Date;
  updatedAt: Date;
  __v: number;
  minimum_withdraw_thb: number;
  minimum_withdraw_usd: number;
  fee_withdraw_usd: number;
  fee_withdraw_thb: number;
  /** When present, preferred source for multi-country configuration. */
  withdraw_regions?: FeeWithdrawRegion[];
  /** Platform-wide max cap mode (optional until API returns it). */
  global_max_cap_mode?: GlobalMaxCapMode;
  /** When mode is `percent`, cap as a percentage (e.g. 10 for 10%). */
  global_max_cap_percent?: number;
  /** When mode is `fixed`, cap as a monetary amount in `global_max_cap_currency`. */
  global_max_cap_amount?: number;
  /** ISO 4217; used when mode is `fixed`. */
  global_max_cap_currency?: string;
  /** Global withdrawal defaults used when no country override applies. */
  global_withdraw_fee?: number;
  global_minimum_withdraw?: number;
  global_withdraw_currency?: string;
  /** Referrer earns this % of a referred friend's approved cashback (0-100). */
  referral_bonus_percent?: number;
  /** Member withdrawal processing time in business days, lower bound (1-30). */
  withdraw_processing_days_min?: number;
  /** Member withdrawal processing time in business days, upper bound (2-30). */
  withdraw_processing_days_max?: number;
}

/** One network row from `GET /admin/affiliate/catalog-coverage`. */
export interface AffiliateCatalogSourceCoverage {
  source: string;
  enabled: boolean;
  total: number;
  approved: number;
  pending_review: number;
  rejected: number;
  last_synced_at: string | null;
}

export type AffiliateSyncProviderResult =
  | { source: string; status: "upserted"; upserted: number }
  | { source: string; status: "skipped"; reason: "disabled" }
  | { source: string; status: "failed"; error: string };

export interface AffiliateSyncOffersResponse {
  providers: AffiliateSyncProviderResult[];
  pendingReviewAlerted: number;
  coverage: AffiliateCatalogSourceCoverage[];
}

/** Why `/admin/affiliate/stuck-reservations/clear` refused one row. */
export type ClearRefusal =
  | "not_stuck"
  | "provider_status_code_present"
  | "deeplink_exists"
  | "deeplink_review_required"
  | "auto_adoption_not_proven"
  | "not_found";

/** One row from `GET /admin/affiliate/stuck-reservations`. */
export interface StuckReservationRow {
  reservation_id: string;
  user_id: string;
  offer_id: number;
  merchant_id: number;
  lease_expires_at: string;
  stuck_for_hours: number;
  provider_status_code: number | null;
  has_deeplink: boolean;
  deeplink_evidence: "missing" | "exact_trusted" | "review_required";
  clearable: boolean;
}

export interface FeeSettingsForm {
  system: number;
  // store:            number;
  // minimum_withdraw: number;
  id: string;
  minimum_withdraw_thb: number;
  minimum_withdraw_usd: number;
  fee_withdraw_usd: number;
  fee_withdraw_thb: number;
  withdraw_regions?: FeeWithdrawRegion[];
  global_max_cap_mode: GlobalMaxCapMode;
  global_max_cap_percent: number;
  global_max_cap_amount: number;
  global_max_cap_currency: string;
  global_withdraw_fee: number;
  global_minimum_withdraw: number;
  global_withdraw_currency: string;
  /** Referrer earns this % of a referred friend's approved cashback (0-100). */
  referral_bonus_percent: number;
  /** Member withdrawal processing time in business days, lower bound (1-30). */
  withdraw_processing_days_min?: number;
  /** Member withdrawal processing time in business days, upper bound (2-30). */
  withdraw_processing_days_max?: number;
}

/**
 * A partial `PATCH /admin/update-fee-rate/:id` body. The redesigned Fee
 * structure page saves one section at a time and sends only that section's
 * fields, so a save never rewrites values another section owns.
 */
export type FeeRatePatch = Partial<
  Omit<FeeSettingsForm, "id" | "referral_bonus_percent">
>;

/** A country row as a fee change records it when it is added or removed. */
export interface FeeRegionSnapshot {
  currency: string;
  feeWithdraw: number;
  minimumWithdraw: number;
}

/**
 * One value an admin moved (#3962). `field` is the stored path: a top-level
 * fee field (`system`, `global_withdraw_fee`, ...), `withdraw_regions` for a
 * country row added (`from` null) or removed (`to` null), or
 * `withdraw_regions.<key>` for one value of the row named by `country`.
 * Units are `%` or a currency code, per side.
 */
export interface FeeRateChange {
  field: string;
  country?: string;
  from: number | string | null | FeeRegionSnapshot;
  to: number | string | null | FeeRegionSnapshot;
  from_unit?: string;
  to_unit?: string;
}

/** One saved fee change: who, when, and every value it moved. */
export interface FeeRateHistoryEntry {
  id: string;
  occurred_at: string | null;
  actor: { id: string | null; label: string | null; role: string | null };
  changes: FeeRateChange[];
}

/** `GET /admin/fee-rate-history`: one page, newest first. */
export interface FeeRateHistoryResponse {
  data: FeeRateHistoryEntry[];
  total: number;
  page: number;
  limit: number;
}

/** A brand's Max cap and member rate as a terms version records them (#3106). */
export interface OfferTerms {
  /** Above 0 is On; 0, below 0 or null is Off (the platform-wide cap applies). */
  max_cap: number | null;
  /** `commission_store`, a percent. */
  member_rate: number | null;
  /**
   * #5438: the currency the Max cap was typed in, when the version recorded
   * it (null, or absent on a version from before).
   */
  cap_currency?: "THB" | "USD" | null;
}

/** One saved change to a brand's Max cap or member rate (#3106). */
export interface OfferTermsHistoryEntry {
  id: string;
  /** When the change took effect: the save time. */
  effective_from: string | null;
  actor: { id: string | null; label: string | null; role: string | null };
  before: OfferTerms;
  after: OfferTerms;
}

/** `GET /admin/offer/:id/terms-history`: the newest 50 listed changes, newest first. */
export interface OfferTermsHistoryResponse {
  data: OfferTermsHistoryEntry[];
  total: number;
}
