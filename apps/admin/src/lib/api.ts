import type {
  BrandPageInfoInput,
  BrandPagesQuery,
  BrandPagesResponse,
  BrandPageView,
} from "@/types/brandPages";
import type {
  BrandGroupingApplyResult,
  BrandGroupingInput,
  BrandGroupingPreview,
  BrandGroupingRecord,
} from "@/types/brandGrouping";
import type {
  ShopLink,
  ShopLinkInput,
  ShopLinkPatch,
  ShopLinkProgrammeOption,
  ShopLinksQuery,
  ShopLinksResponse,
  ShopMarketplace,
  XtraImportPreview,
  XtraImportResult,
} from "@/types/shopLinks";
import type {
  AdminNotificationInboxResponse,
  AdminNotificationReadResponse,
  AdminNotificationUnreadCountResponse,
  AppChromeMatrix,
  BottomNav4Destination,
  GolinkFeatureState,
  CountryRecord,
  HomeLayoutModule,
  MarketAvailability,
  MobileNavDensity,
  QuestFeatureState,
  WithdrawMarket,
  AdminV2AdminUserUpdateRequest,
  AdminV2BrandProgramOrderRequest,
} from "@gogocash/contracts";
import {
  REQUEST_ID_HEADER,
  adminV2BrandProgramOrderPath,
  normalizeRequestId,
} from "@gogocash/contracts";
import type { AdminGeoScope, AdminRegionRecord } from "@/lib/rbac/geoScope";
import {
  LoginRequest,
  LoginResponse,
  AdminProfileResponse,
  RegisterRequest,
  RegisterResponse,
  ApiError,
  AdminUsersQuery,
  AdminUsersResponse,
  DataAdminUsers,
  AdminDeleteResponse,
  AdminCreateInput,
  RoleDef,
  RolesResponse,
  RegularUser,
  UsersQuery,
  UsersResponse,
  DashboardStatsResponse,
  DashboardSummaryResponse,
  DashboardInsightsResponse,
  DashboardInsightRange,
  Offer,
  OffersQuery,
  OffersResponse,
  TopBrandConfigEntry,
  TopBrandsAdminResponse,
  SaveTopBrandsPayload,
  SaveTopBrandsResponse,
  LandingRailsAdminResponse,
  SaveLandingRailsPayload,
  SaveLandingRailsResponse,
  WithdrawQuery,
  WithdrawSummary,
  ResponseWithdraws,
  ConversionQuery,
  ResponseConversion,
  ResponseFee,
  FeeSettingsForm,
  FeeRatePatch,
  FeeRateHistoryResponse,
  OfferTermsHistoryResponse,
} from "@/types/api";
import type { Permission } from "@/lib/rbac";
import { friendlyStatusMessage } from "@/lib/getApiErrorMessage";
import {
  shouldRedirectToSignInOn401,
  signInHrefFor,
} from "@/lib/axios/sessionRedirect";
import {
  resolveAdminApiBaseURL,
  resolveAdminRuntimeApiUrl,
} from "@/lib/backendProxy";
import {
  isAdminDirectApiEnabled,
  resolveAdminTransportBaseURL,
} from "@/lib/adminDirectApi";
import {
  logoutAdminSession,
  refreshAccessToken,
  withAccessToken,
} from "@/lib/adminSession";
import { answerMockApiInProcess } from "@/lib/inProcessMockApi";
import { isStaticHostingClient } from "@/lib/isStaticHostingClient";
import { multipartPostConfig } from "@/lib/multipartFormHeaders";
import type { AxiosError, AxiosRequestConfig } from "axios";
import { isValidRewardIdempotencyKey } from "@/lib/rewardGrantCommand";
import type {
  CustomerInboxThreadDetail,
  CustomerInboxListQuery,
  CustomerInboxThreadPage,
  CustomerInboxSendResult,
} from "@/lib/customerInboxTypes";
export type {
  CustomerInboxThread,
  CustomerInboxSnapshot,
  CustomerInboxContextSnapshot,
  CustomerInboxMessage,
  CustomerInboxThreadDetail,
  CustomerInboxListQuery,
  CustomerInboxThreadPage,
  CustomerInboxSendResult,
} from "@/lib/customerInboxTypes";

/** #2885 — `POST /involve/import-offer` result. Ids and names only. */
export type InvolveOfferImportResult = {
  outcome: "imported" | "already_in_admin";
  offer: {
    _id: string;
    offer_id: number;
    status: string | null;
    name: string | null;
  };
};

/** One market's recorded row, with the provenance the panel displays. */
export type MarketAvailabilityRecord = {
  market: string;
  launched?: boolean;
  withdrawals_enabled?: boolean;
  hold_reason?: string;
  updated_at?: string;
  updated_by?: string;
};

/**
 * Resolved state of every known market plus the rows actually recorded.
 *
 * `availability` is what the gate will enforce; `recorded` is only what an
 * operator explicitly set, so the panel can distinguish a deliberate decision
 * from an unrecorded default.
 */
/**
 * Whether a market has the supporting config a launch needs.
 *
 * Launch stays advisory. Unpause is enforced: PATCH withdrawalsEnabled true
 * 409s when feeRule is missing.
 */
export type MarketReadiness = {
  market: string;
  /** `not-required` for the home market, whose fee comes from the global lane. */
  feeRule: "ready" | "lane-default" | "missing" | "not-required";
  feeRuleCurrency?: string;
  /** Zero means "using the shared base documents", not "missing". */
  legalVariants: number;
};

export type AppChromeRecord = {
  market: string;
  slot: string;
  destination: string;
  updated_at?: string;
  updated_by?: string;
};

export type AppChromeView = {
  chrome: AppChromeMatrix;
  recorded: AppChromeRecord[];
};

/**
 * The one product the admin sets who can use (#6834 step 3). The API still
 * carries a second key for installed app builds until step 4 drops it; the
 * admin neither reads nor writes it, so no control can send that product's
 * mode, grants or app-chrome key.
 */
export type ProductAccessProduct = "compare";
export type ProductAccessMode = "off" | "allowlist" | "everyone";

export type ProductAccessView = {
  compare: {
    product: "compare";
    mode: ProductAccessMode;
    grant_count: number;
    api_brake_on: boolean;
  };
};

export type ProductAccessGrantRow = {
  user_id: string;
  email: string | null;
  phone: string | null;
  granted_by: string;
  granted_at: string | null;
};

export type ProductAccessGrantsView = {
  grants: ProductAccessGrantRow[];
};

export type HomeLayoutView = {
  market: string | null;
  modules: HomeLayoutModule[];
  source: "compiled" | "recorded";
  updated_at?: string;
  updated_by?: string;
};

export type MarketAvailabilityView = {
  /**
   * The contract's own type, not a widened `Record<string, …>`. Keying by
   * `WithdrawMarket` is what lets the panel drop its `?? market` fallbacks —
   * those could never fire against a correct server, so they were untestable
   * branches the type deletes.
   */
  availability: MarketAvailability;
  recorded: MarketAvailabilityRecord[];
  readiness: MarketReadiness[];
};

export type CanonicalBrand = {
  _id: string;
  brand_name: string;
  brand_slug: string;
  default_country?: string;
  is_global?: boolean;
  shop_slug?: string;
  shop_visible?: boolean;
  variants?: Array<{
    _id: string;
    offer_name?: string;
    offer_name_display?: string;
    source?: string;
    tracking_link?: string;
    disabled?: boolean;
    status?: string;
    countries?: string;
  }>;
};

export type CanonicalBrandListResponse = {
  data: CanonicalBrand[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
};

export type BulkAttachTrackingRow = {
  brand_name: string;
  campaign_id?: number;
  tracking_link?: string;
  match_confidence?: string;
  slug?: string;
  commission_type?: "percent" | "flat";
  default_rate?: number;
  currency?: string;
  max_rate?: number;
};

export type BulkAttachTrackingPreviewRow = {
  row_index: number;
  brand_name: string;
  campaign_id: number;
  tracking_link: string;
  match_confidence?: string;
  status:
    | "matched"
    | "unmatched"
    | "already-has-link"
    | "commission-update"
    | "invalid_link"
    | "invalid_commission"
    | "slug_blocked_visible"
    | "slug_conflict";
  brand_id?: string;
  existing_integration_id?: string;
  reason?: string;
  current_shop_slug?: string;
  proposed_shop_slug?: string;
  shop_visible?: boolean;
  will_attach_tracking?: boolean;
  will_update_slug?: boolean;
  will_update_commission?: boolean;
  commission_type?: "percent" | "flat";
  proposed_commission_store?: number;
  proposed_commissions?: Array<{ Commission: string }>;
  proposed_max_rate?: number;
  commission_note?: "flat – manual";
  fee_percent?: number;
  /**
   * #4969, #5466: with PROGRAM_MANUAL_FEE_ENABLED=1 on the API the program is
   * Manual, so the import writes the partner rate only and keeps the member
   * rate the admin typed (no `proposed_commission_store`).
   */
  member_rate_kept?: true;
};

export type BulkAttachTrackingPreviewResponse = {
  matched: BulkAttachTrackingPreviewRow[];
  unmatched: BulkAttachTrackingPreviewRow[];
  already_has_link: BulkAttachTrackingPreviewRow[];
  commission_update: BulkAttachTrackingPreviewRow[];
  invalid: BulkAttachTrackingPreviewRow[];
  slug_blocked_visible: BulkAttachTrackingPreviewRow[];
  slug_conflict: BulkAttachTrackingPreviewRow[];
  summary: {
    total: number;
    matched: number;
    unmatched: number;
    already_has_link: number;
    commission_update: number;
    invalid: number;
    slug_blocked_visible: number;
    slug_conflict: number;
    slug_updates: number;
  };
};

export type BulkAttachTrackingCommitResponse = {
  preview: BulkAttachTrackingPreviewResponse;
  attached: Array<{
    brand_id: string;
    brand_name: string;
    integration_id: string;
    campaign_id: number;
    tracking_link: string;
  }>;
  slug_updated: Array<{
    brand_id: string;
    brand_name: string;
    previous_shop_slug?: string;
    shop_slug: string;
  }>;
  commission_updated: Array<{
    brand_id: string;
    brand_name: string;
    integration_id: string;
    commission_type: "percent" | "flat";
    commission_store?: number;
    commissions: Array<{ Commission: string }>;
    note?: "flat – manual";
    /** #4969, #5466: a Manual program kept its typed member rate. */
    member_rate_kept?: true;
  }>;
  skipped: BulkAttachTrackingPreviewRow[];
  errors: Array<{
    row_index: number;
    brand_id?: string;
    brand_name: string;
    reason: string;
  }>;
};

export type AffiliateIntegrationCandidate = {
  _id: string;
  source: "involve" | "optimise" | "accesstrade" | "impact";
  offer_id: number;
  merchant_id: number;
  provider_external_id?: string;
  partner_display_name?: string;
  offer_name?: string;
  offer_name_display?: string;
  countries?: string;
  preview_url?: string;
  partner_availability?: "available" | "unavailable" | "unknown";
  status: "pending_review" | "approved" | "rejected";
  disabled?: boolean;
  /**
   * #3112: "Partner allows cashback". `null` or missing = not answered yet;
   * attaching needs an answer, stored or sent with the attach.
   */
  cashback_allowed?: boolean | null;
  /**
   * #3112 S4: whether the campaign has a member rate. Attaching puts it live,
   * which the API refuses (409 MEMBER_RATE_MISSING) without one. Missing on
   * an older API; then the API's answer to the attach is the only check.
   */
  has_member_rate?: boolean;
};

/**
 * #3112 S4: the member-rate rule for one programme, read only
 * (`GET /admin/offer/:id/member-rate-check`). The ceiling is partner x
 * (1 - Fee Structure fee), cut to 2 decimals (70% of the partner rate by
 * default). A rate above it is flagged, and refused on save while
 * `refuses_above` is true (#4939).
 */
export type MemberRateCheck = {
  fee_percent: number;
  member_share_percent: number;
  has_member_rate: boolean;
  above_partner: boolean;
  status:
    "ok" | "over_ceiling" | "fixed_amount_shown_as_percent" | "not_checkable";
  percent_ceiling: number | null;
  amount_ceilings: Record<string, number>;
  findings: Array<{
    field: string;
    member: string;
    ceiling: string | null;
    fix: string;
  }>;
  /**
   * #4939, #5176: true when the API refuses a save on this programme that
   * raises a member rate above the ceiling (409 MEMBER_RATE_ABOVE_PARTNER):
   * the refusal is on, the programme is not a Create Brand one, and a rate an
   * admin saves is above the ceiling (Xtra shops are never refused). Absent on
   * an older API.
   */
  refuses_above?: boolean;
};

export type AffiliateIntegrationSyncResult = {
  integration_id: string;
  source: "involve" | "optimise" | "accesstrade" | "impact";
  partner_availability: "unknown" | "available" | "unavailable";
  partner_last_synced_at: string;
  partner_last_sync_state: "succeeded" | "failed";
  partner_last_sync_error: string | null;
  commercial_fields_updated: string[];
};

export type AttachAffiliateIntegrationInput = {
  source: "involve" | "optimise" | "accesstrade" | "impact" | "manual";
  sync_mode: "manual" | "managed";
  integration_id?: string;
  tracking_link?: string;
  countries: string[];
  priority?: number;
  route_enabled?: boolean;
  currency?: string;
  commission_store?: number;
  max_cap?: number;
  affiliate_network_id?: string;
  /**
   * #3112: "Partner allows cashback" for a managed candidate that is not
   * answered yet. The API saves it only while the candidate is unanswered.
   */
  cashback_allowed?: boolean;
};

type DashboardEndpoint = "stats" | "summary" | "insights";

const DASHBOARD_UPGRADE_MESSAGE =
  "Dashboard data is temporarily unavailable during an API upgrade. Please retry after the API deployment completes.";

/**
 * Raised when Admin and API dashboard contracts do not belong to the same
 * release. Keeping this distinct from transport errors lets the UI fail closed
 * instead of presenting legacy fields as zero-valued business data.
 */
export class DashboardResponseCompatibilityError extends Error {
  readonly code = "DASHBOARD_API_INCOMPATIBLE";

  constructor(readonly endpoint: DashboardEndpoint) {
    super(DASHBOARD_UPGRADE_MESSAGE);
    this.name = "DashboardResponseCompatibilityError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function hasFiniteNumbers(value: unknown, keys: readonly string[]): boolean {
  return isRecord(value) && keys.every((key) => isFiniteNumber(value[key]));
}

function isNullableFiniteNumber(value: unknown): value is number | null {
  return value === null || isFiniteNumber(value);
}

function isPeriod(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.from === "string" &&
    typeof value.to === "string"
  );
}

function isWithdrawBucket(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasFiniteNumbers(value, ["count", "total"]) &&
    (value.oldestAt === undefined ||
      value.oldestAt === null ||
      typeof value.oldestAt === "string")
  );
}

function isWithdrawByStatus(value: unknown): boolean {
  return (
    isRecord(value) &&
    isWithdrawBucket(value.pending) &&
    isWithdrawBucket(value.approved) &&
    isWithdrawBucket(value.rejected)
  );
}

function isAvailabilityEntry(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.available === "boolean" &&
    typeof value.reason === "string"
  );
}

function isDashboardAvailability(value: unknown): boolean {
  return (
    isRecord(value) &&
    isAvailabilityEntry(value.clicks) &&
    isAvailabilityEntry(value.commissionHealth) &&
    isAvailabilityEntry(value.quests)
  );
}

function isKpiSnapshot(value: unknown): boolean {
  return hasFiniteNumbers(value, [
    "gogocashUsers",
    "mycashbackUsers",
    "conversionCount",
    "conversionTotalPayout",
    "conversionTotalSaleAmount",
  ]);
}

function isKpiBlock(value: unknown): boolean {
  return (
    isRecord(value) &&
    isKpiSnapshot(value.current) &&
    (value.prior === null || isKpiSnapshot(value.prior)) &&
    isFiniteNumber(value.newUsersInPeriod)
  );
}

function isStatisticsBundle(value: unknown): boolean {
  if (
    !isRecord(value) ||
    !Array.isArray(value.categories) ||
    !value.categories.every((category) => typeof category === "string") ||
    !Array.isArray(value.series) ||
    typeof value.description !== "string"
  ) {
    return false;
  }
  const expectedSeries = [
    "Clicks",
    "Conversions",
    "Sale Amount",
    "Estimated Earnings",
  ];
  const categoryCount = value.categories.length;
  return (
    value.series.length === expectedSeries.length &&
    value.series.every(
      (series, index) =>
        isRecord(series) &&
        series.name === expectedSeries[index] &&
        Array.isArray(series.data) &&
        series.data.length === categoryCount &&
        series.data.every(isFiniteNumber),
    )
  );
}

function isStatisticsByTab(value: unknown): boolean {
  return (
    isRecord(value) &&
    ["day", "week", "month", "quarter", "year"].every((tab) =>
      isStatisticsBundle(value[tab]),
    )
  );
}

function isNumberRecord(value: unknown): boolean {
  return isRecord(value) && Object.values(value).every(isFiniteNumber);
}

function isDashboardAlert(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    ["low", "medium", "high"].includes(String(value.severity)) &&
    typeof value.title === "string" &&
    typeof value.body === "string" &&
    typeof value.href === "string" &&
    (value.category === undefined ||
      ["commercial", "withdrawals", "catalog", "data-quality"].includes(
        String(value.category),
      )) &&
    (value.metric === undefined || typeof value.metric === "string") &&
    (value.evidence === undefined || typeof value.evidence === "string") &&
    (value.deltaPct === undefined || isFiniteNumber(value.deltaPct))
  );
}

function isDashboardTopOffer(value: unknown): boolean {
  return (
    isRecord(value) &&
    isFiniteNumber(value.offerId) &&
    typeof value.offerName === "string" &&
    isFiniteNumber(value.merchantId) &&
    typeof value.networkId === "string" &&
    typeof value.providerAccount === "string" &&
    hasFiniteNumbers(value, ["conversions", "gmv", "payout"]) &&
    value.currency === "THB"
  );
}

function isDashboardNetwork(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.networkId === "string" &&
    typeof value.networkName === "string" &&
    hasFiniteNumbers(value, ["offersCount", "conversions", "gmv", "payout"]) &&
    value.currency === "THB"
  );
}

function isOptionalDashboardBlock(
  value: unknown,
  validator: (candidate: unknown) => boolean,
): boolean {
  return value === undefined || validator(value);
}

function isStringCountRows(
  value: unknown,
  label: string,
  count: string,
): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (row) =>
        isRecord(row) &&
        typeof row[label] === "string" &&
        isFiniteNumber(row[count]),
    )
  );
}

function isDashboardGrowth(value: unknown): boolean {
  return (
    isRecord(value) &&
    isFiniteNumber(value.newGoGoCashUsers) &&
    isNullableFiniteNumber(value.newMyCashbackReach) &&
    isStringCountRows(value.registrations, "date", "users") &&
    isStringCountRows(value.providerMix, "provider", "users") &&
    isStringCountRows(value.countryMix, "country", "users")
  );
}

function isDashboardConversionHealth(value: unknown): boolean {
  return (
    isRecord(value) &&
    isNullableFiniteNumber(value.approvedRatePct) &&
    isNullableFiniteNumber(value.pendingRatePct) &&
    isNullableFiniteNumber(value.rejectedRatePct) &&
    (value.latestConversionAt === null ||
      typeof value.latestConversionAt === "string") &&
    isFiniteNumber(value.attributedConversions) &&
    isNullableFiniteNumber(value.attributionCoveragePct)
  );
}

function isDashboardCurrencyBreakdown(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (row) =>
        isRecord(row) &&
        typeof row.currency === "string" &&
        hasFiniteNumbers(row, ["conversions", "gmv", "payout"]),
    )
  );
}

function isDashboardIntent(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasFiniteNumbers(value, ["clicks", "uniqueClickers"]) &&
    (value.latestClickAt === null || typeof value.latestClickAt === "string") &&
    Array.isArray(value.topClickedOffers) &&
    value.topClickedOffers.every(
      (row) =>
        isRecord(row) &&
        hasFiniteNumbers(row, ["offerId", "merchantId", "clicks"]) &&
        typeof row.networkId === "string" &&
        typeof row.offerName === "string",
    ) &&
    Array.isArray(value.topFavoritedOffers) &&
    value.topFavoritedOffers.every(
      (row) =>
        isRecord(row) &&
        typeof row.offerId === "string" &&
        typeof row.offerName === "string" &&
        isFiniteNumber(row.favorites),
    )
  );
}

function isDashboardRewards(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasFiniteNumbers(value, ["events", "pointsIssued", "uniqueEarners"]) &&
    (value.revokedEvents === undefined ||
      isFiniteNumber(value.revokedEvents)) &&
    (value.pointsRevoked === undefined ||
      isFiniteNumber(value.pointsRevoked)) &&
    Array.isArray(value.byCategory) &&
    value.byCategory.every(
      (row) =>
        isRecord(row) &&
        typeof row.category === "string" &&
        hasFiniteNumbers(row, ["events", "pointsIssued"]),
    )
  );
}

function isDashboardCatalogHealth(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasFiniteNumbers(value, [
      "totalOffers",
      "liveOffers",
      "disabledOffers",
      "missingLogo",
      "missingBanner",
      "missingTrackingLink",
      "missingCommission",
    ]) &&
    // #1835 — checked as optional, NOT added to the list above. An admin deploy
    // that lands before the API would otherwise fail this validator outright
    // and blank the entire catalog block rather than omit two new numbers.
    (value.mintableOffers === undefined ||
      isFiniteNumber(value.mintableOffers)) &&
    (value.missingMerchantDomains === undefined ||
      isFiniteNumber(value.missingMerchantDomains)) &&
    Array.isArray(value.sources) &&
    value.sources.every(
      (row) =>
        isRecord(row) &&
        typeof row.source === "string" &&
        hasFiniteNumbers(row, ["total", "live"]),
    ) &&
    Array.isArray(value.categories) &&
    value.categories.every(
      (row) =>
        isRecord(row) &&
        typeof row.category === "string" &&
        hasFiniteNumbers(row, ["total", "live"]),
    )
  );
}

function isDashboardWithdrawQueue(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasFiniteNumbers(value.pendingAgeBuckets, [
      "under24h",
      "from24To48h",
      "over48h",
    ]) &&
    (value.oldestPendingAt === null ||
      typeof value.oldestPendingAt === "string") &&
    hasFiniteNumbers(value, [
      "pendingGross",
      "pendingNet",
      "approvedGross",
      "approvedNet",
      "feesCollected",
    ])
  );
}

function isDashboardDataQuality(value: unknown): boolean {
  return (
    isRecord(value) &&
    ["high", "limited"].includes(String(value.level)) &&
    Array.isArray(value.notices) &&
    value.notices.every((notice) => typeof notice === "string") &&
    (value.latestConversionAt === null ||
      typeof value.latestConversionAt === "string") &&
    (value.latestClickAt === null || typeof value.latestClickAt === "string") &&
    hasFiniteNumbers(value, [
      "attributedConversions",
      "unknownConversionStatuses",
      "unknownWithdrawalStatuses",
    ]) &&
    isNullableFiniteNumber(value.attributionCoveragePct)
  );
}

function isQuestFunnel(value: unknown): boolean {
  return hasFiniteNumbers(value, [
    "viewed",
    "joined",
    "tasksStarted",
    "fullyCompleted",
  ]);
}

function isQuestLifecycle(value: unknown): boolean {
  return ["live", "scheduled", "ended"].includes(String(value));
}

function isQuestRow(value: unknown): boolean {
  return (
    isRecord(value) &&
    ["id", "status", "rewardStatus", "startDate", "endDate"].every(
      (key) => typeof value[key] === "string",
    ) &&
    hasFiniteNumbers(value, [
      "taskCount",
      "participantCount",
      "activeParticipants",
      "pointsIssued",
      "taskOfferCount",
      "taskMerchantCount",
      "conditionalTaskCount",
      "attributedConversions",
      "attributedGmv",
      "attributedPayout",
    ]) &&
    isQuestLifecycle(value.lifecycle) &&
    typeof value.overlapsSelectedRange === "boolean" &&
    isQuestFunnel(value.funnel) &&
    typeof value.channelFacebook === "boolean" &&
    typeof value.channelLine === "boolean" &&
    typeof value.channelBanner === "boolean" &&
    isNullableFiniteNumber(value.daysUntilEnd)
  );
}

function isQuestTimelineRow(value: unknown): boolean {
  return (
    isRecord(value) &&
    ["id", "shortId", "startDate", "endDate"].every(
      (key) => typeof value[key] === "string",
    ) &&
    isQuestLifecycle(value.lifecycle) &&
    isFiniteNumber(value.progressThroughSchedulePct)
  );
}

function isQuestLeaderboard(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.questId === "string" &&
    typeof value.questShortId === "string" &&
    Array.isArray(value.rows) &&
    value.rows.every(
      (row) =>
        isRecord(row) &&
        isFiniteNumber(row.rank) &&
        typeof row.label === "string" &&
        isFiniteNumber(row.points),
    )
  );
}

function isQuestMetrics(value: unknown): boolean {
  if (
    !isRecord(value) ||
    !hasFiniteNumbers(value, [
      "totalQuests",
      "liveNow",
      "scheduled",
      "ended",
      "overlappingSelectedRange",
      "totalParticipantsInOverlapping",
    ]) ||
    !Array.isArray(value.rows) ||
    !value.rows.every(isQuestRow) ||
    !Array.isArray(value.timeline) ||
    !value.timeline.every(isQuestTimelineRow) ||
    !hasFiniteNumbers(value.engagement, [
      "enrolledInOverlapping",
      "activeInOverlapping",
      "fullCompletesInOverlapping",
      "pointsIssuedInOverlapping",
    ]) ||
    !isRecord(value.attribution) ||
    !hasFiniteNumbers(value.attribution, [
      "attributedConversionsInPeriod",
      "attributedGmvInPeriod",
      "attributedPayoutInPeriod",
    ]) ||
    !isNullableFiniteNumber(value.attribution.shareOfPeriodConversionsPct) ||
    !isQuestFunnel(value.funnelTotals) ||
    !hasFiniteNumbers(value.taskMix, [
      "offerTasks",
      "merchantTasks",
      "conditionalTasks",
    ]) ||
    !hasFiniteNumbers(value.channels, [
      "questsWithFacebook",
      "questsWithLine",
      "questsWithBanner",
    ])
  ) {
    return false;
  }
  return (
    value.leaderboardPreview === null ||
    isQuestLeaderboard(value.leaderboardPreview)
  );
}

function decodeDashboardStats(value: unknown): DashboardStatsResponse {
  if (!hasFiniteNumbers(value, ["gogocashUsers", "mycashbackUsers"])) {
    throw new DashboardResponseCompatibilityError("stats");
  }
  return value as unknown as DashboardStatsResponse;
}

function decodeDashboardSummary(value: unknown): DashboardSummaryResponse {
  const valid =
    isRecord(value) &&
    value.currency === "THB" &&
    hasFiniteNumbers(value, ["conversionCount", "conversionTotalPayout"]) &&
    (value.conversionTotalSaleAmount === undefined ||
      isFiniteNumber(value.conversionTotalSaleAmount)) &&
    isWithdrawByStatus(value.withdrawByStatus) &&
    (value.period === undefined || isPeriod(value.period)) &&
    (value.lastUpdated === undefined ||
      typeof value.lastUpdated === "string") &&
    (value.priorPeriod === undefined ||
      (isRecord(value.priorPeriod) &&
        hasFiniteNumbers(value.priorPeriod, [
          "conversionCount",
          "conversionTotalPayout",
        ]) &&
        (value.priorPeriod.conversionTotalSaleAmount === undefined ||
          isFiniteNumber(value.priorPeriod.conversionTotalSaleAmount))));
  if (!valid) throw new DashboardResponseCompatibilityError("summary");
  return value as unknown as DashboardSummaryResponse;
}

function decodeDashboardInsights(value: unknown): DashboardInsightsResponse {
  const valid =
    isRecord(value) &&
    typeof value.lastUpdated === "string" &&
    typeof value.range === "string" &&
    value.currency === "THB" &&
    isDashboardAvailability(value.availability) &&
    isPeriod(value.period) &&
    isKpiBlock(value.kpis) &&
    isWithdrawByStatus(value.withdrawByStatus) &&
    isRecord(value.withdrawMetrics) &&
    isNullableFiniteNumber(value.withdrawMetrics.approvalRatePct) &&
    isFiniteNumber(value.withdrawMetrics.pendingOver48hCount) &&
    isNullableFiniteNumber(value.withdrawMetrics.rejectedSharePct) &&
    isOptionalDashboardBlock(value.growth, isDashboardGrowth) &&
    isOptionalDashboardBlock(
      value.conversionHealth,
      isDashboardConversionHealth,
    ) &&
    isOptionalDashboardBlock(
      value.currencyBreakdown,
      isDashboardCurrencyBreakdown,
    ) &&
    isOptionalDashboardBlock(value.intent, isDashboardIntent) &&
    isOptionalDashboardBlock(value.rewards, isDashboardRewards) &&
    isOptionalDashboardBlock(value.catalogHealth, isDashboardCatalogHealth) &&
    isOptionalDashboardBlock(value.withdrawQueue, isDashboardWithdrawQueue) &&
    isOptionalDashboardBlock(value.dataQuality, isDashboardDataQuality) &&
    isNumberRecord(value.conversionsByStatus) &&
    isNullableFiniteNumber(value.payoutRatio) &&
    Array.isArray(value.topOffers) &&
    value.topOffers.every(isDashboardTopOffer) &&
    Array.isArray(value.networkBreakdown) &&
    value.networkBreakdown.every(isDashboardNetwork) &&
    hasFiniteNumbers(value.commissionHealth, [
      "missingAdminCap",
      "missingPartnerCap",
      "adminOverPartner",
    ]) &&
    Array.isArray(value.alerts) &&
    value.alerts.every(isDashboardAlert) &&
    typeof value.insightSummary === "string" &&
    isStatisticsByTab(value.statistics) &&
    isQuestMetrics(value.quests);
  if (!valid) throw new DashboardResponseCompatibilityError("insights");
  return value as unknown as DashboardInsightsResponse;
}

/** One response header by its lowercase name: axios's `AxiosHeaders` (`get`) or a plain object. */
function responseHeader(headers: unknown, name: string): unknown {
  if (typeof headers !== "object" || headers === null) return undefined;
  const get = (headers as { get?: unknown }).get;
  if (typeof get === "function") return get.call(headers, name);
  return Object.entries(headers).find(
    ([key]) => key.toLowerCase() === name,
  )?.[1];
}

/**
 * The API's correlation id on an axios answer (#5710 E2): its `x-request-id`
 * as a lowercase UUID, or null when none came or it is anything else. Every
 * method here that turns an axios failure into an `ApiError` reads it this
 * way (`request()` and `multipartFailure`), so each such failure keeps its
 * "Ref" once the response's headers are gone.
 */
function requestIdOfResponse(
  response: { headers?: unknown } | undefined,
): string | null {
  return normalizeRequestId(
    responseHeader(response?.headers, REQUEST_ID_HEADER),
  );
}

const NO_CONNECTION_MESSAGE =
  "Couldn't reach the server. Check your connection and try again.";

/**
 * The `ApiError` a FormData write throws when axios fails, for the writes
 * that call axios themselves instead of `request()`: the server's words,
 * else plain status-aware copy, else the connection line when no answer
 * came; the server's field errors when the write reads them; and the API's
 * correlation id (review round 1 on #5792, M1).
 */
function multipartFailure(
  err: AxiosError,
  options: { withErrors?: boolean } = {},
): ApiError {
  const response = err.response;
  const data = response?.data as
    { message?: string; errors?: unknown } | undefined;
  const requestId = requestIdOfResponse(response);
  return {
    message:
      data?.message ||
      (response
        ? friendlyStatusMessage(response.status)
        : NO_CONNECTION_MESSAGE),
    status: response?.status ?? 0,
    ...(options.withErrors
      ? { errors: data?.errors as ApiError["errors"] }
      : {}),
    ...(requestId ? { requestId } : {}),
  };
}

class ApiClient {
  private getRuntimeApiUrl(): string | undefined {
    const isBrowser = typeof window !== "undefined";
    return resolveAdminRuntimeApiUrl({
      isBrowser,
      publicApiUrl: process.env.NEXT_PUBLIC_API_URL,
      serverApiUrl: process.env["API_URL"],
    });
  }

  /** Dormant prototype; adminDirectApi currently hard-disables browser use. */
  private get directApi(): boolean {
    return isAdminDirectApiEnabled();
  }

  private getBaseURL(): string {
    const isBrowser = typeof window !== "undefined";
    const realApiUrl = this.getRuntimeApiUrl();
    if (this.directApi && isBrowser && realApiUrl) {
      return resolveAdminTransportBaseURL({
        realApiUrl,
        isBrowser,
        directApi: true,
        bffBaseUrl: "/api/backend",
        mockBaseUrl: "/api/mock",
      });
    }
    return resolveAdminApiBaseURL({
      realApiUrl,
      isBrowser,
      appOrigin: process.env.NEXTAUTH_URL || "http://localhost:3000",
    });
  }

  private get isRealApi(): boolean {
    return Boolean(this.getRuntimeApiUrl());
  }

  private async request<T>(
    endpoint: string,
    options: RequestInit = {},
  ): Promise<T> {
    const axios = await import("axios");
    const baseURL = this.getBaseURL();
    const url = `${baseURL}${endpoint}`;

    const method = (options.method || "GET").toUpperCase();
    let parsedBody: unknown = undefined;
    if (options.body) {
      try {
        parsedBody = JSON.parse(options.body as string);
      } catch {
        parsedBody = undefined;
      }
    }

    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json",
      ...options.headers,
    } as Record<string, string>;

    // Browser real-API traffic uses the BFF; never attach Bearer from getSession.
    if (typeof window !== "undefined" && this.isRealApi) {
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === "authorization") {
          delete headers[key];
        }
      }
    }

    // Direct mode: the BFF is out of the path, so this layer attaches the
    // short-lived access token itself. The token lives only in adminSession's
    // closure — it is never read from storage, and the Authorization header
    // above is still stripped first so a caller-supplied one cannot survive.
    const directBrowserCall =
      this.directApi && typeof window !== "undefined" && this.isRealApi;
    const apiOrigin = this.getRuntimeApiUrl();
    if (directBrowserCall && apiOrigin) {
      Object.assign(headers, await withAccessToken({}, apiOrigin));
    }

    const config = {
      url,
      method,
      headers,
      data: parsedBody,
      // Direct mode is cross-ORIGIN (admin.gogocash.co → api.gogocash.co) even
      // though it is same-SITE. Without this the browser neither stores the
      // refresh cookie that /admin/login returns nor sends it back, so the
      // session would silently last exactly one access token and then die.
      ...(directBrowserCall ? { withCredentials: true } : {}),
      // `redirect: "error"` (login): never follow a redirect, which would carry
      // the admin-forwarder secret to whatever host it names (FE-1).
      ...(options.redirect === "error" ? { maxRedirects: 0 } : {}),
    };

    if (
      !this.isRealApi &&
      typeof window !== "undefined" &&
      isStaticHostingClient()
    ) {
      const u = new URL(url, window.location.origin);
      const prefix = "/api/mock";
      const pathname = u.pathname;
      const rest = pathname.startsWith(prefix)
        ? pathname.slice(prefix.length).replace(/^\/+/, "")
        : pathname.replace(/^\/+/, "");
      const pathSegments = rest ? rest.split("/").filter(Boolean) : [];
      const result = await answerMockApiInProcess({
        method,
        path: pathSegments,
        searchParams: u.searchParams,
        body: parsedBody,
      });
      if (result.status >= 400) {
        const data = result.body as { message?: string; errors?: unknown };
        const apiError: ApiError = {
          message: data?.message || friendlyStatusMessage(result.status),
          status: result.status,
          errors: data?.errors as ApiError["errors"],
        };
        throw apiError;
      }
      return result.body as T;
    }

    try {
      const response = await axios.default(config as AxiosRequestConfig);
      return response.data;
    } catch (firstError) {
      // What the caller is told: the first failure, or the retry's below.
      let error: unknown = firstError;
      // Direct mode: a 401 is the expected steady state, not a dead session —
      // the access token lives 15 minutes. Refresh ONCE and retry before
      // bouncing the operator to sign-in. Exactly one retry: a second 401 means
      // the refresh cookie is spent, and looping would hammer the endpoint.
      if (
        directBrowserCall &&
        apiOrigin &&
        axios.default.isAxiosError(firstError) &&
        firstError.response?.status === 401
      ) {
        let renewed: string | null = null;
        try {
          renewed = await refreshAccessToken(apiOrigin);
        } catch {
          // No token: nothing is resent, and the first 401 stands.
        }
        if (renewed) {
          try {
            const retried = await axios.default({
              ...config,
              headers: { ...headers, Authorization: `Bearer ${renewed}` },
            } as AxiosRequestConfig);
            return retried.data;
          } catch (retryError) {
            // #5475: once the retry is SENT, its outcome is what happened,
            // never the first 401. A first send releases its Idempotency-Key on
            // a 401, so reporting the stale one after a retry that may have
            // reached the server could let the next send pay twice. A retry
            // with no answer maps to status 0 below, which keeps the key.
            error = retryError;
          }
        }
      }
      if (axios.default.isAxiosError(error) && error.response) {
        // Session-expiry recovery: a 401 through the BFF means the NextAuth
        // session is gone — send the browser back to sign-in (same behavior
        // as the shared axios client) instead of stranding the user among
        // inline error banners. The mapped error is still thrown for callers.
        if (
          typeof window !== "undefined" &&
          shouldRedirectToSignInOn401({
            status: error.response.status,
            realApi: this.isRealApi,
            isBrowser: true,
            pathname: window.location.pathname,
            data: error.response.data,
          })
        ) {
          // #2263 — keep the deep link across an expired-session bounce, the
          // same way lib/axios/client.ts does.
          window.location.assign(
            signInHrefFor(window.location.pathname, window.location.search),
          );
        }
        // Prefer the backend's own message (RolesGuard etc.); otherwise use
        // plain, status-aware copy — never a raw "HTTP Error 403".
        // Preserve Nest structured `code`/`reason` so getApiErrorMessage can
        // append ops-actionable detail for POLICY_* 503s (#407).
        const data = error.response.data as
          | {
              message?: string | string[];
              errors?: Record<string, string[]>;
              code?: string;
              reason?: string;
            }
          | undefined;
        const rawMessage = data?.message;
        const message = Array.isArray(rawMessage)
          ? rawMessage.filter((part) => typeof part === "string").join(", ") ||
            friendlyStatusMessage(error.response.status)
          : rawMessage || friendlyStatusMessage(error.response.status);
        // #5710 E2: the API's correlation id, so the error kit can show
        // "Ref: <id>" once the response's headers are gone.
        const requestId = requestIdOfResponse(error.response);
        throw Object.assign(new Error(message), {
          status: error.response.status,
          errors: data?.errors,
          ...(typeof data?.code === "string" ? { code: data.code } : {}),
          ...(typeof data?.reason === "string" ? { reason: data.reason } : {}),
          ...(requestId ? { requestId } : {}),
        } satisfies Partial<ApiError>);
      }

      // No HTTP response reached us (offline, DNS, CORS, timeout). Never surface
      // the raw transport string — show a friendly, actionable message. Still an
      // Error instance so `instanceof Error` narrowing / global handlers work.
      throw Object.assign(
        new Error(
          "Couldn't reach the server. Check your connection and try again.",
        ),
        {
          status: 0,
        } satisfies Partial<ApiError>,
      );
    }
  }

  // Authentication endpoints
  /**
   * `forwardHeaders` (server-side only) are the admin-forwarder pair from
   * adminForwarderHeaders, so the API can rate-limit per client (FE-1).
   */
  async login(
    credentials: LoginRequest,
    forwardHeaders: Record<string, string> = {},
  ): Promise<LoginResponse> {
    return this.request<LoginResponse>("/admin/login", {
      method: "POST",
      body: JSON.stringify(credentials),
      headers: forwardHeaders,
      redirect: "error",
    });
  }

  /** Revoke the direct-browser refresh chain before clearing local auth. */
  async logoutDirectAdminSession(): Promise<void> {
    const apiOrigin = this.getRuntimeApiUrl();
    if (!apiOrigin) {
      throw new Error(
        "The admin API URL is unavailable; sign-out was not confirmed.",
      );
    }
    await logoutAdminSession(apiOrigin);
  }

  /**
   * Revoke the stateless BFF bearer before NextAuth deletes its browser cookie.
   * A 401 is an authoritative success state for logout: the embedded bearer is
   * already unusable. Every ambiguous transport/5xx result remains retryable.
   */
  async logoutBffAdminSession(fetchImpl: typeof fetch = fetch): Promise<void> {
    // Static mock mode has no upstream bearer or customer-impacting session to
    // revoke. Keeping this a no-op preserves local UI development semantics.
    if (!this.isRealApi) return;

    let response: Response;
    try {
      response = await fetchImpl(
        `${this.getBaseURL()}/admin/session/bff/logout`,
        {
          method: "POST",
          headers: { Accept: "application/json" },
          credentials: "same-origin",
          cache: "no-store",
        },
      );
    } catch {
      throw Object.assign(
        new Error(
          "Couldn't confirm server sign-out. Check your connection and try again.",
        ),
        { status: 0 } satisfies Partial<ApiError>,
      );
    }

    if (response.ok || response.status === 401) return;
    throw Object.assign(
      new Error(
        "Server sign-out could not be confirmed. Your session was kept so you can retry.",
      ),
      { status: response.status } satisfies Partial<ApiError>,
    );
  }

  async register(userData: RegisterRequest): Promise<RegisterResponse> {
    return this.request<RegisterResponse>("/admin/register", {
      method: "POST",
      body: JSON.stringify(userData),
    });
  }

  async logout(token?: string): Promise<{ message: string }> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<{ message: string }>("/auth/logout", {
      method: "POST",
      headers,
    });
  }

  async getProfile(token?: string): Promise<AdminProfileResponse> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<AdminProfileResponse>("/admin/profile", {
      method: "GET",
      headers,
    });
  }

  async refreshToken(token: string): Promise<{ token: string }> {
    return this.request<{ token: string }>("/auth/refresh", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
  }

  // Password reset endpoints (admin accounts, backed by Resend emails)
  async requestPasswordReset(email: string): Promise<{ message: string }> {
    return this.request<{ message: string }>("/admin/forgot-password", {
      method: "POST",
      body: JSON.stringify({ email }),
    });
  }

  async resetPassword(data: {
    email: string;
    token: string;
    password: string;
    password_confirmation?: string;
  }): Promise<{ message: string }> {
    return this.request<{ message: string }>("/admin/reset-password", {
      method: "POST",
      body: JSON.stringify({
        email: data.email,
        token: data.token,
        password: data.password,
      }),
    });
  }

  // Accept an admin invite: create the account from an invite token.
  async acceptInvite(data: {
    email: string;
    token: string;
    password: string;
    username?: string;
  }): Promise<{ message: string }> {
    return this.request<{ message: string }>("/admin/accept-invite", {
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  /**
   * The referral card's wording. A PATCH rather than a PUT: the API judges the
   * record the save would leave behind, so it accepts whatever subset arrives —
   * though this screen always sends all eight boxes, which is what keeps a
   * half-translated card impossible from here.
   */
  async saveReferralProgramme<T>(
    copy: Record<string, string>,
    token?: string,
  ): Promise<T> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<T>("/point/admin-referral-programme", {
      method: "PATCH",
      headers,
      body: JSON.stringify(copy),
    });
  }

  async updateProfile(
    userData: { username: string },
    token?: string,
  ): Promise<AdminProfileResponse> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<AdminProfileResponse>("/admin/profile", {
      method: "PATCH",
      headers,
      body: JSON.stringify(userData),
    });
  }

  async changePassword(
    passwordData: {
      currentPassword: string;
      password: string;
    },
    token?: string,
  ): Promise<{ message: string }> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<{ message: string }>("/admin/change-password", {
      method: "POST",
      headers,
      body: JSON.stringify(passwordData),
    });
  }

  // Generic API method for custom endpoints
  async get<T>(endpoint: string, token?: string): Promise<T> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<T>(endpoint, {
      method: "GET",
      headers,
    });
  }

  async post<T>(
    endpoint: string,
    data: Record<string, unknown>,
    token?: string,
  ): Promise<T> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<T>(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(data),
    });
  }

  async put<T>(
    endpoint: string,
    data: Record<string, unknown>,
    token?: string,
  ): Promise<T> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<T>(endpoint, {
      method: "PUT",
      headers,
      body: JSON.stringify(data),
    });
  }

  async delete<T>(endpoint: string, token?: string): Promise<T> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<T>(endpoint, {
      method: "DELETE",
      headers,
    });
  }

  // Admin User Management
  async getAdminUsers(
    query: AdminUsersQuery = {},
    token?: string,
  ): Promise<AdminUsersResponse> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    // Build query parameters
    const params = new URLSearchParams();
    if (query.limit) params.append("limit", query.limit.toString());
    if (query.page) params.append("page", query.page.toString());
    if (query.search) params.append("search", query.search);
    if (query.role) params.append("role", query.role);
    if (query.status) params.append("status", query.status);

    const queryString = params.toString();
    const endpoint = queryString ? `/admin?${queryString}` : "/admin";

    return this.request<AdminUsersResponse>(endpoint, {
      method: "GET",
      headers,
    });
  }

  async getAdminUser(
    userId: string,
    token?: string,
  ): Promise<AdminUsersResponse> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<AdminUsersResponse>(`/admin/${userId}`, {
      method: "GET",
      headers,
    });
  }

  async createAdminUser(
    userData: AdminCreateInput,
    token?: string,
  ): Promise<DataAdminUsers> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<DataAdminUsers>("/admin", {
      method: "POST",
      headers,
      body: JSON.stringify(userData),
    });
  }

  /**
   * PATCH /admin/:id. #5705: `expectedRole` and `expectedScope` are the role
   * and countries the page read; when one is sent and the stored value
   * differs, the API saves nothing and answers 409 ADMIN_ROLE_CHANGED or
   * ADMIN_SCOPE_CHANGED with words to show. Left out, there is no check.
   */
  async updateAdminUser(
    userId: string,
    userData: Partial<
      Omit<DataAdminUsers, "_id" | "createdAt" | "updatedAt" | "__v">
    > &
      Pick<AdminV2AdminUserUpdateRequest, "expectedRole" | "expectedScope">,
    token?: string,
  ): Promise<DataAdminUsers> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<DataAdminUsers>(`/admin/${userId}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify(userData),
    });
  }

  async deleteAdminUser(
    userId: string,
    token?: string,
  ): Promise<AdminDeleteResponse> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<AdminDeleteResponse>(`/admin/${userId}`, {
      method: "DELETE",
      headers,
    });
  }

  async inviteAdminUser(
    email: string,
    role?: string,
    scope: AdminGeoScope = { kind: "hq" },
    token?: string,
  ): Promise<{ message: string }> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<{ message: string }>("/admin/invite", {
      method: "POST",
      headers,
      body: JSON.stringify({ email, role, scope }),
    });
  }

  async getAdminAccessRequests(
    status: "pending" | "approved" | "rejected" | "all" = "pending",
    limit = 50,
    token?: string,
  ): Promise<{
    items: Array<{
      id: string;
      email: string;
      displayName: string | null;
      purpose: string;
      requestedRole: string;
      requestedMarkets: string[];
      status: "pending" | "approved" | "rejected";
      reviewNote: string | null;
      reviewedAt: string | null;
      reviewedByLabel: string | null;
      grantedRole: string | null;
      grantedScopeKind: string | null;
      createdAt: string;
      updatedAt: string;
    }>;
  }> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    const qs = new URLSearchParams({ status, limit: String(limit) });
    return this.request(`/admin/access-requests?${qs.toString()}`, {
      method: "GET",
      headers,
    });
  }

  async approveAdminAccessRequest(
    id: string,
    payload: { role: string; scope?: AdminGeoScope; note?: string },
    token?: string,
  ) {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request(
      `/admin/access-requests/${encodeURIComponent(id)}/approve`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      },
    );
  }

  async rejectAdminAccessRequest(
    id: string,
    payload: { note?: string },
    token?: string,
  ) {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request(
      `/admin/access-requests/${encodeURIComponent(id)}/reject`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      },
    );
  }

  async getAdminRegions(token?: string): Promise<AdminRegionRecord[]> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<AdminRegionRecord[]>("/admin/regions", {
      method: "GET",
      headers,
    });
  }

  // Role Management (from /admin/roles endpoint)
  async getRoles(token?: string): Promise<RolesResponse> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<RolesResponse>("/admin/roles", {
      method: "GET",
      headers,
    });
  }

  async createRole(
    input: { label: string; description?: string; permissions: Permission[] },
    token?: string,
  ): Promise<RoleDef> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<RoleDef>("/admin/roles", {
      method: "POST",
      headers,
      body: JSON.stringify(input),
    });
  }

  async updateRole(
    id: string,
    input: { label?: string; description?: string; permissions?: Permission[] },
    token?: string,
  ): Promise<RoleDef> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<RoleDef>(`/admin/roles/${id}`, {
      method: "PUT",
      headers,
      body: JSON.stringify(input),
    });
  }

  async deleteRole(id: string, token?: string): Promise<{ message: string }> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<{ message: string }>(`/admin/roles/${id}`, {
      method: "DELETE",
      headers,
    });
  }

  // Market availability (#1898): which markets are open, and whether each one's
  // payouts are running. These were environment variables until the source of
  // truth moved into Mongo, which is why there is no older client method here.
  async getMarketAvailability(token?: string): Promise<MarketAvailabilityView> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<MarketAvailabilityView>("/admin/market-availability", {
      method: "GET",
      headers,
    });
  }

  /**
   * Change one market. Both flags are optional so the brake can be pulled
   * without restating the launch state; the API refuses a body naming neither.
   */
  async updateMarketAvailability(
    input: {
      market: string;
      launched?: boolean;
      withdrawalsEnabled?: boolean;
      /** Close / pause reason — stored and shown on the Platform activity row (#3960). */
      holdReason?: string;
    },
    token?: string,
  ): Promise<MarketAvailabilityView> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<MarketAvailabilityView>("/admin/market-availability", {
      method: "PATCH",
      headers,
      body: JSON.stringify(input),
    });
  }

  /**
   * `GET /admin/customer-inbox?paged=1` — keyset-paged thread list, newest
   * activity first. The legacy array response (no `paged`) is no longer read
   * by admin, so the API can drop it (plan §5.5 contract step).
   */
  async listCustomerInboxThreads(
    query: CustomerInboxListQuery = {},
    token?: string,
  ): Promise<CustomerInboxThreadPage> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    const params = new URLSearchParams({ paged: "1" });
    if (query.channel) params.set("channel", query.channel);
    if (query.status) params.set("status", query.status);
    if (query.unanswered) params.set("unanswered", "1");
    if (query.cursor) params.set("cursor", query.cursor);
    if (query.limit) params.set("limit", String(query.limit));
    return this.request<CustomerInboxThreadPage>(
      `/admin/customer-inbox?${params.toString()}`,
      { method: "GET", headers },
    );
  }

  /** `GET /admin/customer-inbox/:id?paged=1` — newest messages, then older via `before`. */
  async getCustomerInboxThread(
    threadId: string,
    page: { before?: string; limit?: number } = {},
    token?: string,
  ): Promise<CustomerInboxThreadDetail> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    const params = new URLSearchParams({ paged: "1" });
    if (page.before) params.set("before", page.before);
    if (page.limit) params.set("limit", String(page.limit));
    return this.request<CustomerInboxThreadDetail>(
      `/admin/customer-inbox/${encodeURIComponent(threadId)}?${params.toString()}`,
      { method: "GET", headers },
    );
  }

  async linkCustomerInboxThread(
    threadId: string,
    userId: string,
    token?: string,
  ): Promise<CustomerInboxThreadDetail> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<CustomerInboxThreadDetail>(
      `/admin/customer-inbox/${encodeURIComponent(threadId)}/link`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ userId }),
      },
    );
  }

  /**
   * Staff reply. `clientRequestId` is generated once per compose and reused on
   * retry, so a retried request never sends the reply twice (plan §5.5, T9).
   */
  async sendCustomerInboxReply(
    threadId: string,
    body: string,
    clientRequestId?: string,
    token?: string,
  ): Promise<CustomerInboxSendResult> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<CustomerInboxSendResult>(
      `/admin/customer-inbox/${encodeURIComponent(threadId)}/send`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(
          clientRequestId
            ? { body, client_request_id: clientRequestId }
            : { body },
        ),
      },
    );
  }

  /** `POST …/:id/close` — idempotent; the member's next message re-opens it. */
  async closeCustomerInboxThread(
    threadId: string,
    token?: string,
  ): Promise<void> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    await this.request<unknown>(
      `/admin/customer-inbox/${encodeURIComponent(threadId)}/close`,
      { method: "POST", headers, body: JSON.stringify({}) },
    );
  }

  /** `POST …/:id/read` — sets `staff_last_read_at = now` (idempotent). */
  async markCustomerInboxThreadRead(
    threadId: string,
    token?: string,
  ): Promise<void> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    await this.request<unknown>(
      `/admin/customer-inbox/${encodeURIComponent(threadId)}/read`,
      { method: "POST", headers, body: JSON.stringify({}) },
    );
  }

  async getProductAccess(token?: string): Promise<ProductAccessView> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<ProductAccessView>("/admin/product-access", {
      method: "GET",
      headers,
    });
  }

  async updateProductAccessMode(
    product: ProductAccessProduct,
    mode: ProductAccessMode,
    token?: string,
  ): Promise<{ product: ProductAccessProduct; mode: ProductAccessMode }> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request(`/admin/product-access/${product}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ mode }),
    });
  }

  async getProductAccessGrants(
    product: ProductAccessProduct,
    q?: string,
    token?: string,
  ): Promise<ProductAccessGrantsView> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    const suffix = q?.trim() ? `?q=${encodeURIComponent(q.trim())}` : "";
    return this.request<ProductAccessGrantsView>(
      `/admin/product-access/${product}/grants${suffix}`,
      { method: "GET", headers },
    );
  }

  async addProductAccessGrant(
    product: ProductAccessProduct,
    userId: string,
    token?: string,
  ): Promise<{ product: ProductAccessProduct; user_id: string }> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request(`/admin/product-access/${product}/grants`, {
      method: "POST",
      headers,
      body: JSON.stringify({ user_id: userId }),
    });
  }

  async removeProductAccessGrant(
    product: ProductAccessProduct,
    userId: string,
    token?: string,
  ): Promise<{ ok: true }> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request(`/admin/product-access/${product}/grants/${userId}`, {
      method: "DELETE",
      headers,
    });
  }

  async getAppChrome(token?: string): Promise<AppChromeView> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<AppChromeView>("/admin/app-chrome", {
      method: "GET",
      headers,
    });
  }

  /**
   * Change one market's features, 4th tab, and/or default density. One
   * market per request so two operators editing VN and PH cannot clobber
   * each other.
   */
  async updateAppChrome(
    input: {
      market: string;
      bottom_nav_4?: BottomNav4Destination;
      features?: {
        golink?: GolinkFeatureState;
        quest?: QuestFeatureState;
        gogopass?: "hidden" | "live";
        gototrack?: "hidden" | "live";
        referral?: "hidden" | "live";
        credit_score?: "hidden" | "live";
        missing_order?: "hidden" | "live";
        compare?: "hidden" | "live";
        onboarding?: "hidden" | "live";
        chat?: "hidden" | "live";
        support_chat?: "hidden" | "live";
      };
      feature_badges?: {
        golink?: "none" | "beta";
        quest?: "none" | "beta";
        gogopass?: "none" | "beta";
        gototrack?: "none" | "beta";
        referral?: "none" | "beta";
        credit_score?: "none" | "beta";
        missing_order?: "none" | "beta";
        compare?: "none" | "beta";
        onboarding?: "none" | "beta";
      };
      mobile_density?: MobileNavDensity;
    },
    token?: string,
  ): Promise<AppChromeView> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<AppChromeView>("/admin/app-chrome", {
      method: "PATCH",
      headers,
      body: JSON.stringify(input),
    });
  }

  async getHomeLayout(market: string, token?: string): Promise<HomeLayoutView> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<HomeLayoutView>(
      `/admin/home-layout?market=${encodeURIComponent(market)}`,
      {
        method: "GET",
        headers,
      },
    );
  }

  async listCountries(token?: string): Promise<{ countries: CountryRecord[] }> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<{ countries: CountryRecord[] }>("/admin/countries", {
      method: "GET",
      headers,
    });
  }

  async createCountry(
    input: CountryRecord,
    token?: string,
  ): Promise<{ countries: CountryRecord[] }> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<{ countries: CountryRecord[] }>("/admin/countries", {
      method: "POST",
      headers,
      body: JSON.stringify(input),
    });
  }

  async saveHomeLayout(
    input: { market: WithdrawMarket; modules: HomeLayoutModule[] },
    token?: string,
  ): Promise<HomeLayoutView> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<HomeLayoutView>("/admin/home-layout", {
      method: "PUT",
      headers,
      body: JSON.stringify(input),
    });
  }

  // Regular User Management (from /user endpoint)
  async getUsers(
    query: UsersQuery = {},
    token?: string,
  ): Promise<UsersResponse> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    // Build query parameters
    const params = new URLSearchParams();
    if (query.limit) params.append("limit", query.limit.toString());
    if (query.page) params.append("page", query.page.toString());
    if (query.search) params.append("search", query.search);
    if (query.role) params.append("role", query.role);
    if (query.status) params.append("status", query.status);
    if (query.sort) params.append("sort", query.sort);
    if (query.tier) params.append("tier", query.tier);
    if (query.membership) params.append("membership", query.membership);
    if (query.subscription) params.append("subscription", query.subscription);
    // #1890 — launch-market scope; the API ignores an unsupported value.
    if (query.market) params.append("market", query.market);

    const queryString = params.toString();
    const endpoint = queryString ? `/user?${queryString}` : "/user";

    return this.request<UsersResponse>(endpoint, {
      method: "GET",
      headers,
    });
  }

  async getUser(userId: string, token?: string): Promise<RegularUser> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<RegularUser>(`/user/${userId}`, {
      method: "GET",
      headers,
    });
  }

  async createUser(
    userData: Omit<RegularUser, "_id" | "createdAt" | "updatedAt" | "__v">,
    token?: string,
  ): Promise<RegularUser> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<RegularUser>("/user", {
      method: "POST",
      headers,
      body: JSON.stringify(userData),
    });
  }

  async updateUser(
    userId: string,
    userData: Partial<
      Omit<RegularUser, "_id" | "createdAt" | "updatedAt" | "__v">
    >,
    token?: string,
  ): Promise<RegularUser> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<RegularUser>(`/user/${userId}`, {
      method: "PUT",
      headers,
      body: JSON.stringify(userData),
    });
  }

  async deleteUser(
    userId: string,
    token?: string,
  ): Promise<{ message: string }> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<{ message: string }>(`/user/${userId}`, {
      method: "DELETE",
      headers,
    });
  }

  // Dashboard stats (user counts for homepage)
  async getDashboardStats(token?: string): Promise<DashboardStatsResponse> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const endpoint = this.isRealApi
      ? "/admin/dashboard/stats"
      : "/dashboard/stats";
    const response = await this.request<unknown>(endpoint, {
      method: "GET",
      headers,
    });
    return decodeDashboardStats(response);
  }

  // Dashboard summary (management insights: conversion + withdraw aggregates)
  async getDashboardSummary(token?: string): Promise<DashboardSummaryResponse> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const endpoint = this.isRealApi
      ? "/admin/dashboard/summary"
      : "/dashboard/summary";
    const response = await this.request<unknown>(endpoint, {
      method: "GET",
      headers,
    });
    return decodeDashboardSummary(response);
  }

  async getDashboardInsights(
    params: {
      range?: DashboardInsightRange | string;
      /**
       * #3678: one ISO 3166-1 alpha-2 market. The API narrows only within the
       * admin's own countries and refuses one outside them. Omit for all.
       */
      market?: string;
    } = {},
    token?: string,
  ): Promise<DashboardInsightsResponse> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const q = new URLSearchParams();
    if (params.range) q.set("range", params.range);
    if (params.market) q.set("market", params.market);
    const qs = q.toString();
    const endpoint = this.isRealApi
      ? "/admin/dashboard/insights"
      : "/dashboard/insights";
    const response = await this.request<unknown>(
      qs ? `${endpoint}?${qs}` : endpoint,
      { method: "GET", headers },
    );
    return decodeDashboardInsights(response);
  }

  // Offer Management (from /offer endpoint)
  async getOffers(query: OffersQuery = {}): Promise<OffersResponse> {
    // Build query parameters
    const params = new URLSearchParams();
    if (query.search) params.append("search", query.search);
    if (query.limit) params.append("limit", query.limit.toString());
    if (query.page) params.append("page", query.page.toString());
    if (query.category) params.append("category", query.category);
    if (query.status) params.append("status", query.status);
    if (query.type) params.append("type", query.type);
    if (query.country) params.append("country", query.country);
    // #1890 — launch-market scope. Composes with `country` as an AND; the API
    // resolves market membership from `countries_iso` and keeps
    // International/Global brands visible in every market.
    if (query.market) params.append("market", query.market);

    const queryString = params.toString();
    const endpoint = queryString
      ? `/offer/admin?${queryString}`
      : "/offer/admin";

    return this.request<OffersResponse>(endpoint, {
      method: "GET",
    });
  }

  async patchOfferCountryMembership(
    offerId: string,
    input: { market: string; op: "add" | "remove" },
  ): Promise<{ countries_iso: string[] }> {
    return this.request<{ countries_iso: string[] }>(
      `/admin/offer/${encodeURIComponent(offerId)}/country-membership`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  }

  // Shops inside Shopee / Lazada (#2835).
  async getShopLinks(query: ShopLinksQuery): Promise<ShopLinksResponse> {
    const params = new URLSearchParams();
    if (query.marketplace) params.append("marketplace", query.marketplace);
    if (query.country) params.append("country", query.country);
    if (query.search) params.append("search", query.search);
    if (query.enabled) params.append("enabled", query.enabled);
    if (query.page) params.append("page", String(query.page));
    if (query.limit) params.append("limit", String(query.limit));
    const qs = params.toString();
    return this.request<ShopLinksResponse>(
      `/admin/shop-links${qs ? `?${qs}` : ""}`,
      { method: "GET" },
    );
  }

  async getShopLinkProgrammes(
    marketplace: ShopMarketplace,
    country: string,
  ): Promise<{ data: ShopLinkProgrammeOption[] }> {
    const params = new URLSearchParams({ marketplace, country });
    return this.request<{ data: ShopLinkProgrammeOption[] }>(
      `/admin/shop-links/programmes?${params.toString()}`,
      { method: "GET" },
    );
  }

  async createShopLink(input: ShopLinkInput): Promise<ShopLink> {
    return this.request<ShopLink>("/admin/shop-links", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  }

  async updateShopLink(id: string, patch: ShopLinkPatch): Promise<ShopLink> {
    return this.request<ShopLink>(
      `/admin/shop-links/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      },
    );
  }

  /** What an Xtra import would create, update and skip. Writes nothing. */
  async previewXtraImport(country: string): Promise<XtraImportPreview> {
    return this.request<XtraImportPreview>(
      "/admin/shop-links/xtra-import/preview",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ country }),
      },
    );
  }

  /** Applies the previewed import; the API refuses if the plan changed. */
  async applyXtraImport(
    country: string,
    planHash: string,
  ): Promise<XtraImportResult> {
    return this.request<XtraImportResult>("/admin/shop-links/xtra-import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ country, plan_hash: planHash, confirm: true }),
    });
  }

  // Brand-country pages (Brands › country › brand › programmes).
  async getBrandPages(query: BrandPagesQuery): Promise<BrandPagesResponse> {
    const params = new URLSearchParams({ country: query.country });
    if (query.search) params.append("search", query.search);
    if (query.multi) params.append("multi", query.multi);
    if (query.status) params.append("status", query.status);
    // #3971: programme-state frame, partner source key, live-then-rate sort.
    if (query.state) params.append("state", query.state);
    if (query.partner) params.append("partner", query.partner);
    if (query.sort) params.append("sort", query.sort);
    if (query.page) params.append("page", String(query.page));
    if (query.limit) params.append("limit", String(query.limit));
    return this.request<BrandPagesResponse>(
      `/admin/brand-pages?${params.toString()}`,
      { method: "GET" },
    );
  }

  async getBrandPage(brandId: string, country: string): Promise<BrandPageView> {
    return this.request<BrandPageView>(
      `/admin/brand-pages/${encodeURIComponent(brandId)}/${encodeURIComponent(country)}`,
      { method: "GET" },
    );
  }

  async updateBrandPageInfo(
    brandId: string,
    country: string,
    input: BrandPageInfoInput,
  ): Promise<BrandPageView> {
    return this.request<BrandPageView>(
      `/admin/brand-pages/${encodeURIComponent(brandId)}/${encodeURIComponent(country)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  }

  async setBrandMainLink(
    brandId: string,
    country: string,
    offerId: string,
  ): Promise<BrandPageView> {
    return this.request<BrandPageView>(
      `/admin/brand-pages/${encodeURIComponent(brandId)}/${encodeURIComponent(country)}/main-link`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ offer_id: offerId }),
      },
    );
  }

  /**
   * #4537: move one program to a place in a country's order (0 = Primary).
   * Superadmin, like the main-link save. Answers the brand page.
   */
  async setBrandProgramOrder(
    brandId: string,
    country: string,
    offerId: string,
    place: number,
  ): Promise<BrandPageView> {
    const body: AdminV2BrandProgramOrderRequest = { offer_id: offerId, place };
    return this.request<BrandPageView>(
      adminV2BrandProgramOrderPath(brandId, country),
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
  }

  // Group links into a brand (#2875): preview, apply, undo. Superadmin only.
  async previewBrandGrouping(
    input: BrandGroupingInput,
  ): Promise<BrandGroupingPreview> {
    return this.request<BrandGroupingPreview>(`/admin/brand-grouping/preview`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  /** `requestId` makes a retried Apply return the first result. */
  async applyBrandGrouping(
    input: BrandGroupingInput,
    requestId: string,
    planHash?: string,
  ): Promise<BrandGroupingApplyResult> {
    return this.request<BrandGroupingApplyResult>(`/admin/brand-grouping`, {
      method: "POST",
      body: JSON.stringify({
        ...input,
        request_id: requestId,
        ...(planHash ? { plan_hash: planHash } : {}),
      }),
    });
  }

  async undoBrandGrouping(
    groupingId: string,
  ): Promise<{ grouping: BrandGroupingRecord }> {
    return this.request<{ grouping: BrandGroupingRecord }>(
      `/admin/brand-grouping/${encodeURIComponent(groupingId)}/undo`,
      { method: "POST" },
    );
  }

  /**
   * Delete (switch off) a brand. The API refuses with a 409
   * `BRAND_DELETE_BLOCKED` while the brand still has links or an active
   * grouping; `force` (superadmin only) deletes anyway and is audited (#2875).
   */
  async deleteBrand(
    brandId: string,
    options: { force?: boolean } = {},
  ): Promise<{ id: string; disabled: true; forced?: true }> {
    const query = options.force ? "?force=true" : "";
    return this.request<{ id: string; disabled: true; forced?: true }>(
      `/brand/${encodeURIComponent(brandId)}${query}`,
      { method: "DELETE" },
    );
  }

  /**
   * What deleting this brand would cost without blocking it (#2875): e.g.
   * an applied grouping that moved links out of it can no longer put them
   * back. Shown before the delete is confirmed.
   */
  async getBrandDeleteWarnings(
    brandId: string,
  ): Promise<{ warnings: string[] }> {
    return this.request<{ warnings: string[] }>(
      `/brand/${encodeURIComponent(brandId)}/delete-warnings`,
      { method: "GET" },
    );
  }

  async listBrandGroupings(
    country: string,
  ): Promise<{ data: BrandGroupingRecord[] }> {
    const params = new URLSearchParams({ country, limit: "20" });
    return this.request<{ data: BrandGroupingRecord[] }>(
      `/admin/brand-grouping?${params.toString()}`,
      { method: "GET" },
    );
  }

  /**
   * One logo and/or cover for the whole brand (`POST /brand/:id/media`); the
   * app shows it on every link of the brand.
   */
  async uploadBrandMedia(
    brandId: string,
    files: { logo: File | null; banner: File | null },
  ): Promise<void> {
    if (typeof window !== "undefined" && isStaticHostingClient()) {
      throw {
        message:
          "Saving a logo or cover needs a connected GoGoCash API; static demo mode cannot upload media.",
        status: 503,
      } satisfies ApiError;
    }
    const formData = new FormData();
    if (files.logo) formData.append("logo", files.logo);
    if (files.banner) formData.append("banner", files.banner);
    const axios = await import("axios");
    try {
      await axios.default.post(
        `${this.getBaseURL()}/brand/${encodeURIComponent(brandId)}/media`,
        formData,
        multipartPostConfig({ headers: { Accept: "application/json" } }),
      );
    } catch (err) {
      if (axios.isAxiosError(err)) throw multipartFailure(err);
      throw err;
    }
  }

  /**
   * Logo and/or cover of one link (`PATCH /admin/update-offer/:id`), the same
   * save as the link's Logos & media section.
   */
  async uploadOfferMedia(
    offerId: string,
    files: { logo: File | null; banner: File | null },
  ): Promise<void> {
    const formData = new FormData();
    if (files.logo) formData.append("logo_desktop", files.logo);
    if (files.banner) formData.append("banner", files.banner);
    const axios = await import("axios");
    try {
      await axios.default.patch(
        `${this.getBaseURL()}/admin/update-offer/${encodeURIComponent(offerId)}`,
        formData,
        multipartPostConfig({ headers: { Accept: "application/json" } }),
      );
    } catch (err) {
      if (axios.isAxiosError(err)) throw multipartFailure(err);
      throw err;
    }
  }

  async getTopBrands(market?: string): Promise<TopBrandsAdminResponse> {
    const query = market ? `?market=${encodeURIComponent(market)}` : "";
    return this.request<TopBrandsAdminResponse>(`/admin/top-brands${query}`, {
      method: "GET",
    });
  }

  async saveTopBrands(
    payload: SaveTopBrandsPayload | TopBrandConfigEntry[],
    market?: string,
  ): Promise<SaveTopBrandsResponse> {
    const body = Array.isArray(payload)
      ? { brands: payload }
      : {
          brandsDesktop: payload.brandsDesktop,
          brandsMobile: payload.brandsMobile,
          brands: payload.brandsDesktop,
        };
    const query = market ? `?market=${encodeURIComponent(market)}` : "";
    return this.request<SaveTopBrandsResponse>(`/admin/top-brands${query}`, {
      method: "PUT",
      body: JSON.stringify(body),
    });
  }

  async getLandingRails(market?: string): Promise<LandingRailsAdminResponse> {
    const query = market ? `?market=${encodeURIComponent(market)}` : "";
    return this.request<LandingRailsAdminResponse>(
      `/admin/landing-rails${query}`,
      {
        method: "GET",
      },
    );
  }

  async saveLandingRails(
    payload: SaveLandingRailsPayload,
    market?: string,
  ): Promise<SaveLandingRailsResponse> {
    const query = market ? `?market=${encodeURIComponent(market)}` : "";
    return this.request<SaveLandingRailsResponse>(
      `/admin/landing-rails${query}`,
      {
        method: "PUT",
        body: JSON.stringify(payload),
      },
    );
  }

  async getWithdraws(
    query: WithdrawQuery = {},
    token?: string,
  ): Promise<ResponseWithdraws> {
    // Build query parameters
    const params = new URLSearchParams();
    if (query.search) params.append("search", query.search);
    if (query.limit) params.append("limit", query.limit.toString());
    if (query.page) params.append("page", query.page.toString());
    if (query.status) params.append("status", query.status);
    if (query.method) params.append("method", query.method);
    if (query.market) params.append("market", query.market);
    // Only meaningful when `status` is absent — the API ignores it otherwise —
    // but it is sent unconditionally so the request mirrors the caller's query
    // rather than this method second-guessing it.
    if (query.excludeStatus)
      params.append("excludeStatus", query.excludeStatus);
    if (query.sort) params.append("sort", query.sort);

    const queryString = params.toString();
    const endpoint = queryString
      ? `/admin/withdraw-all?${queryString}`
      : "/admin/withdraw-all";

    return this.request<ResponseWithdraws>(endpoint, {
      method: "GET",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
  }

  /**
   * `GET /admin/withdraw-summary` (#3523): the Withdraw overview frames,
   * counted across every request in scope, not the loaded page. `market`
   * narrows it the same way it narrows `getWithdraws`.
   */
  async getWithdrawSummary(market?: string): Promise<WithdrawSummary> {
    const query = market ? `?market=${encodeURIComponent(market)}` : "";
    return this.request<WithdrawSummary>(`/admin/withdraw-summary${query}`, {
      method: "GET",
    });
  }

  // Admin notification inbox (the header bell). Derived server-side from pending
  // withdrawals + pending-review offers; only read state is persisted, and it is
  // SHARED across admins.
  async getAdminNotifications(
    query: { filter?: "unread" | "all"; limit?: number } = {},
  ): Promise<AdminNotificationInboxResponse> {
    const params = new URLSearchParams();
    if (query.filter) params.append("filter", query.filter);
    if (query.limit) params.append("limit", String(query.limit));
    const qs = params.toString();

    return this.request<AdminNotificationInboxResponse>(
      qs ? `/admin/notifications?${qs}` : "/admin/notifications",
      { method: "GET" },
    );
  }

  async getAdminNotificationUnreadCount(): Promise<AdminNotificationUnreadCountResponse> {
    return this.request<AdminNotificationUnreadCountResponse>(
      "/admin/notifications/unread-count",
      { method: "GET" },
    );
  }

  /** Requires API role `support`+; a viewer gets a 403 the UI renders inline. */
  async markAdminNotificationsRead(
    keys: readonly string[],
  ): Promise<AdminNotificationReadResponse> {
    return this.request<AdminNotificationReadResponse>(
      "/admin/notifications/read",
      { method: "POST", body: JSON.stringify({ keys }) },
    );
  }

  async markAllAdminNotificationsRead(): Promise<AdminNotificationReadResponse> {
    return this.request<AdminNotificationReadResponse>(
      "/admin/notifications/read-all",
      { method: "POST" },
    );
  }

  /**
   * Approve an offer awaiting review. `POST /admin/offer/:id/approve`,
   * `@Roles('approver')`. Pending offers are listed via
   * `getOffers({ status: "pending_review" })`.
   *
   * #3112: `cashbackAllowed` is the "Partner allows cashback" answer, saved
   * with the approval. The API refuses (409) to approve an unanswered offer.
   */
  async approveOffer(id: string, cashbackAllowed?: boolean): Promise<unknown> {
    return this.request<unknown>(
      `/admin/offer/${encodeURIComponent(id)}/approve`,
      {
        method: "POST",
        ...(typeof cashbackAllowed === "boolean"
          ? { body: JSON.stringify({ cashback_allowed: cashbackAllowed }) }
          : {}),
      },
    );
  }

  /** Reject an offer awaiting review. `POST /admin/offer/:id/reject`. */
  async rejectOffer(id: string, reason: string): Promise<unknown> {
    return this.request<unknown>(
      `/admin/offer/${encodeURIComponent(id)}/reject`,
      { method: "POST", body: JSON.stringify({ reason: reason.trim() }) },
    );
  }

  /**
   * Mark a manual (MiniPay) withdraw request as paid. Accepts the on-chain
   * tx hash of the admin-side payout. Backend endpoint is
   * `PATCH /withdraw/:id/mark-paid` (admin-guarded).
   */
  async markWithdrawPaid(
    id: string,
    acknowledgement: {
      txHash: string;
      chain: "CELO";
      currency: "USDT" | "USDC" | "cUSD";
      amount: number;
      recipient: string;
    },
    token?: string,
  ): Promise<{ success: boolean; data: unknown }> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<{ success: boolean; data: unknown }>(
      `/withdraw/${id}/mark-paid`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          tx_hash: acknowledgement.txHash,
          acknowledged_chain: acknowledgement.chain,
          acknowledged_currency: acknowledgement.currency,
          acknowledged_amount: acknowledgement.amount,
          acknowledged_recipient: acknowledgement.recipient,
        }),
      },
    );
  }

  async createConversionReward(
    body: {
      reward_type: string;
      reward_amount: number;
      reward_currency: string;
      user: string;
      // #3483: the one reward record (read by the API while its switch is on).
      reward_kind?: "prize" | "giveaway" | "compensation";
      reason?: string;
      reference?: string;
    },
    idempotencyKey: string,
    expectedAdminId: string,
    token?: string,
  ): Promise<unknown> {
    if (!isValidRewardIdempotencyKey(idempotencyKey)) {
      throw new Error(
        "A valid Idempotency-Key is required to create a reward.",
      );
    }
    const headers: Record<string, string> = {
      "Idempotency-Key": idempotencyKey,
    };
    const normalizedExpectedAdminId = expectedAdminId.trim();
    if (!normalizedExpectedAdminId || normalizedExpectedAdminId.length > 128) {
      throw new Error(
        "The reviewed reward must be bound to the signed-in admin.",
      );
    }
    headers["X-Expected-Admin-Id"] = normalizedExpectedAdminId;
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request(`/withdraw/create-conversion-reward`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  }

  async distributeQuestRank(
    body: {
      quest_id: string;
      rank: number;
      user: string;
      expected_amount: number;
      expected_currency: string;
      reason: string;
    },
    idempotencyKey: string,
    expectedAdminId: string,
    token?: string,
  ): Promise<unknown> {
    if (!isValidRewardIdempotencyKey(idempotencyKey)) {
      throw new Error(
        "A valid Idempotency-Key is required to distribute a quest prize.",
      );
    }
    const headers: Record<string, string> = {
      "Idempotency-Key": idempotencyKey,
    };
    const normalizedExpectedAdminId = expectedAdminId.trim();
    if (!normalizedExpectedAdminId || normalizedExpectedAdminId.length > 128) {
      throw new Error(
        "The reviewed prize must be bound to the signed-in admin.",
      );
    }
    headers["X-Expected-Admin-Id"] = normalizedExpectedAdminId;
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request(`/withdraw/distribute-quest-rank`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  }

  async createAdminPoint(
    body: {
      point_name: string;
      point_amount: number;
      user: string;
    },
    token?: string,
  ): Promise<unknown> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request(`/point/admin-create-point`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  }

  async getConversion(
    query: ConversionQuery = {},
    token?: string,
  ): Promise<ResponseConversion> {
    // Build query parameters
    const params = new URLSearchParams();
    if (query.search) params.append("search", query.search);
    if (query.limit) params.append("limit", query.limit.toString());
    if (query.page) params.append("page", query.page.toString());
    if (query.status) params.append("status", query.status);
    if (query.key) params.append("key", query.key);
    // #1890 — launch-market scope; the API ignores an unsupported value.
    if (query.market) params.append("market", query.market);

    const queryString = params.toString();
    const endpoint = queryString
      ? `/admin/conversion-all?${queryString}`
      : "/admin/conversion-all";

    return this.request<ResponseConversion>(endpoint, {
      method: "GET",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
  }

  async getCreatedConversions(
    query: ConversionQuery = {},
    token?: string,
  ): Promise<ResponseConversion> {
    const params = new URLSearchParams();
    if (query.search) params.append("search", query.search);
    if (query.limit) params.append("limit", query.limit.toString());
    if (query.page) params.append("page", query.page.toString());
    if (query.status) params.append("status", query.status);
    if (query.key) params.append("key", query.key);
    const queryString = params.toString();
    const endpoint = queryString
      ? `/admin/created-conversions?${queryString}`
      : "/admin/created-conversions";
    return this.request<ResponseConversion>(endpoint, {
      method: "GET",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
  }

  async getFee(token?: string): Promise<ResponseFee[]> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request(`/admin/get-fee-rate`, {
      method: "GET",
      headers,
    });
  }

  async updateFee(
    query: FeeSettingsForm,
    token?: string,
  ): Promise<ResponseFee> {
    const { id, ...dt } = query;
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<ResponseFee>(`/admin/update-fee-rate/${id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify(dt),
    });
  }

  /**
   * One section of the Fee structure, saved on its own: only the fields in
   * `patch` are sent, through the same validated endpoint as `updateFee`.
   */
  async patchFee(id: string, patch: FeeRatePatch): Promise<ResponseFee> {
    return this.request<ResponseFee>(
      `/admin/update-fee-rate/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      },
    );
  }

  /** #3962: saved fee changes, newest first (`viewer` and up, like `getFee`). */
  async getFeeRateHistory(
    query: { page?: number; limit?: number } = {},
  ): Promise<FeeRateHistoryResponse> {
    const params = new URLSearchParams();
    if (query.page) params.set("page", String(query.page));
    if (query.limit) params.set("limit", String(query.limit));
    const queryString = params.toString();
    return this.request<FeeRateHistoryResponse>(
      queryString
        ? `/admin/fee-rate-history?${queryString}`
        : "/admin/fee-rate-history",
      { method: "GET" },
    );
  }

  /** #3106: a brand's Max cap and member rate changes, newest first (`viewer` + `brands:view`). */
  async getOfferTermsHistory(
    offerId: string,
  ): Promise<OfferTermsHistoryResponse> {
    return this.request<OfferTermsHistoryResponse>(
      `/admin/offer/${encodeURIComponent(offerId)}/terms-history`,
      { method: "GET" },
    );
  }

  async getOffer(offerId: string): Promise<Offer> {
    return this.request<Offer>(`/offer/${offerId}`, {
      method: "GET",
    });
  }

  async updateListOffer(token?: string): Promise<Offer[]> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<Offer[]>(`/involve`, {
      method: "GET",
      headers,
    });
  }

  /**
   * #2885 — bring ONE Involve-approved brand into admin as a review draft.
   * `POST /involve/import-offer`, superadmin. Insert-only: a brand admin
   * already has comes back as `already_in_admin`, untouched.
   */
  async importInvolveOffer(offerId: number): Promise<InvolveOfferImportResult> {
    return this.request<InvolveOfferImportResult>(`/involve/import-offer`, {
      method: "POST",
      body: JSON.stringify({ offer_id: offerId }),
    });
  }

  /**
   * Registers a new brand/offer from affiliate tracking data, optional app link, and optional image assets.
   * Use `FormData`: text fields (brand_name, affiliate_network_id, …) plus optional files
   * `logo_desktop`, `logo_mobile`, `logo_circle`, `banner`, `banner_mobile` (same keys as offer edit).
   */
  async createBrandFromAffiliate(
    formData: FormData,
    token?: string,
  ): Promise<Offer> {
    const baseURL = this.getBaseURL();
    const endpoint = "/offer";
    const headers: Record<string, string> = { Accept: "application/json" };
    if (token && !(typeof window !== "undefined" && this.isRealApi)) {
      headers.Authorization = `Bearer ${token}`;
    }

    const formDataToMockBody = (fd: FormData): Record<string, string> => {
      const safeName = (name: string) => name.replace(/[^a-zA-Z0-9._-]/g, "_");
      const bodyObj: Record<string, string> = {};
      let fileSeq = 0;
      for (const [key, value] of fd.entries()) {
        if (value instanceof File) {
          if (value.size === 0) continue;
          fileSeq += 1;
          bodyObj[key] =
            `uploads/offer/create/${key}/${Date.now()}-${fileSeq}-${safeName(value.name)}`;
        } else {
          bodyObj[key] = String(value);
        }
      }
      return bodyObj;
    };

    if (typeof window !== "undefined" && isStaticHostingClient()) {
      const body = formDataToMockBody(formData);
      const result = await answerMockApiInProcess({
        method: "POST",
        path: ["offer"],
        searchParams: new URLSearchParams(),
        body,
      });
      if (result.status >= 400) {
        const data = result.body as { message?: string; errors?: unknown };
        const apiError: ApiError = {
          message: data?.message || friendlyStatusMessage(result.status),
          status: result.status,
          errors: data?.errors as ApiError["errors"],
        };
        throw apiError;
      }
      return result.body as Offer;
    }

    const axios = await import("axios");
    try {
      const response = await axios.default.post<Offer>(
        `${baseURL}${endpoint}`,
        formData,
        {
          headers,
        },
      );
      return response.data;
    } catch (err) {
      // Normalize to the same ApiError shape the rest of the client throws,
      // instead of leaking a raw AxiosError on this one endpoint. Never the
      // raw axios error string ("Request failed with status code 403").
      if (axios.isAxiosError(err)) {
        throw multipartFailure(err, { withErrors: true });
      }
      throw err;
    }
  }

  /**
   * Brand-owned creation path. The multipart request is sent through the
   * same-origin admin BFF in real deployments, keeping JWT credentials out of
   * browser JavaScript.
   */
  async listCanonicalBrands(params?: {
    page?: number;
    limit?: number;
    search?: string;
    without_offer?: boolean;
  }): Promise<CanonicalBrandListResponse> {
    const query = new URLSearchParams();
    if (params?.page) query.set("page", String(params.page));
    if (params?.limit) query.set("limit", String(params.limit));
    if (params?.search?.trim()) query.set("search", params.search.trim());
    if (params?.without_offer === true) query.set("without_offer", "true");
    if (params?.without_offer === false) query.set("without_offer", "false");
    const suffix = query.toString() ? `?${query.toString()}` : "";
    return this.request<CanonicalBrandListResponse>(`/brand${suffix}`, {
      method: "GET",
    });
  }

  async getCanonicalBrand(brandId: string): Promise<CanonicalBrand> {
    return this.request<CanonicalBrand>(`/brand/${brandId}`, {
      method: "GET",
    });
  }

  async updateCanonicalBrand(
    brandId: string,
    patch: {
      shop_slug?: string;
      shop_visible?: boolean;
      shop_status?: "draft" | "published" | "archived";
      brand_name?: string;
    },
  ): Promise<CanonicalBrand> {
    return this.request<CanonicalBrand>(`/brand/${brandId}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
  }

  async previewBulkAttachTracking(input: {
    rows: BulkAttachTrackingRow[];
    countries?: string[];
    priority?: number;
    confirm_visible_slug_overwrite?: boolean;
  }): Promise<BulkAttachTrackingPreviewResponse> {
    return this.request<BulkAttachTrackingPreviewResponse>(
      `/brand/bulk-attach-tracking/preview`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
  }

  async commitBulkAttachTracking(input: {
    rows: BulkAttachTrackingRow[];
    countries?: string[];
    priority?: number;
    confirm_visible_slug_overwrite?: boolean;
  }): Promise<BulkAttachTrackingCommitResponse> {
    return this.request<BulkAttachTrackingCommitResponse>(
      `/brand/bulk-attach-tracking/commit`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
  }

  async createCanonicalBrand(formData: FormData): Promise<CanonicalBrand> {
    if (typeof window !== "undefined" && isStaticHostingClient()) {
      throw {
        message:
          "Brand-owned creation needs a connected GoGoCash API; static demo mode cannot upload R2 media.",
        status: 503,
      } satisfies ApiError;
    }
    const axios = await import("axios");
    try {
      const response = await axios.default.post<CanonicalBrand>(
        `${this.getBaseURL()}/brand`,
        formData,
        { headers: { Accept: "application/json" } },
      );
      return response.data;
    } catch (err) {
      if (axios.isAxiosError(err)) throw multipartFailure(err);
      throw err;
    }
  }

  async getAffiliateIntegrationCandidates(
    source?: "involve" | "optimise" | "accesstrade" | "impact",
    search?: string,
  ): Promise<AffiliateIntegrationCandidate[]> {
    const params = new URLSearchParams();
    if (source) params.set("source", source);
    if (search?.trim()) params.set("search", search.trim());
    const suffix = params.toString() ? `?${params.toString()}` : "";
    return this.request<AffiliateIntegrationCandidate[]>(
      `/brand/integration-candidates${suffix}`,
      { method: "GET" },
    );
  }

  async attachAffiliateIntegration(
    brandId: string,
    input: AttachAffiliateIntegrationInput,
  ): Promise<Offer> {
    return this.request<Offer>(`/brand/${brandId}/integrations`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async syncAffiliateIntegration(
    brandId: string,
    integrationId: string,
  ): Promise<AffiliateIntegrationSyncResult> {
    return this.request<AffiliateIntegrationSyncResult>(
      `/brand/${brandId}/integrations/${integrationId}/sync`,
      { method: "POST" },
    );
  }

  // No generic updateOffer here on purpose. The old one sent PUT /offer/:id,
  // a route the API has never served (offer edits are PATCH
  // /admin/update-offer/:id, superadmin, multipart) — it 404ed for years and
  // nothing noticed because nothing called it. See OFFERS_API.md "Update Offer".

  async deleteOffer(
    offerId: string,
    token?: string,
  ): Promise<{ message: string }> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<{ message: string }>(`/offer/${offerId}`, {
      method: "DELETE",
      headers,
    });
  }
}

// Export singleton instance
export const apiClient = new ApiClient();
export default apiClient;
