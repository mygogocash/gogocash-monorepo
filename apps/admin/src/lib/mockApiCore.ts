/**
 * Shared mock API implementation for `/api/mock/*`.
 * Used by the Next.js route (dev / Node) and by ApiClient in the browser when
 * `NEXT_PUBLIC_FIREBASE_STATIC=1` (Firebase static export has no API routes).
 */
import { cryptoRandomBase36 } from "@/lib/securityPrimitives";

import {
  mockAdminUsers,
  mockUsers,
  mockOffers,
  mockWithdraws,
  mockConversions,
  mockFee,
  mockFeeHistory,
  mockBanner,
  mockBannerHomeSmall,
  mockBannerAllBrandPage,
  mockBannerAllShopsPage,
  mockBannerProductDiscoveryPage,
  mockCategories,
  mockCreatedCategories,
  mockCoupons,
  mockMyCashback,
  mockWithdrawDetail,
  mockMCBDetail,
} from "@/app/api/mock/data";
import { isMockAdminPasswordAllowed } from "@/lib/mockAuthPolicy";
import {
  isValidDeeplinkStoreId,
  resolveDeeplinkStoreId,
} from "@/data/deeplinkStores";
import { COUNTRY_FILTER_TO_CODES } from "@/lib/offerCountryFilter";
import {
  AFFILIATE_NETWORKS,
  affiliateNetworkIdForOfferId,
  affiliateNetworkName,
  resolveAffiliateNetworkIdForOffer,
} from "@/data/affiliateNetworks";
import { bestPartnerRawFromCommissions } from "@/lib/autoCommissionFromPartner";
import {
  buildSuggestedAppDeeplink,
  resolveTopBrandCashbackLabel,
} from "@/lib/offerDeeplink";
import { CATEGORY_ICON_KEYS } from "@/components/policy/CategoryIcon";
import {
  normalizeOfferDisplayTags,
  normalizeOfferProductTypes,
  type ClearRefusal,
  type Offer,
  type StuckReservationRow,
  type TopBrandConfigEntry,
} from "@/types/api";
import type {
  CatalogBanner,
  CatalogProduct,
  CatalogShop,
  CommerceOrder,
} from "@/types/catalog";
import { DEFAULT_MOCK_ACCESS_TOKEN } from "@/lib/authTokens";
import { mockPhoneMatchKey } from "@/lib/mockMyCashbackContact";
import { parseAdminGeoScope, type AdminGeoScope } from "@/lib/rbac/geoScope";
import { sortUsers, type UserSort } from "@/lib/userSort";
// Customer inbox fixtures (LINE OA, Messenger, in-app) live in their own module.
import {
  mockCustomerInboxList,
  mockCustomerInboxThread,
  mockCustomerInboxWrite,
} from "@/lib/mockCustomerInbox";
// #3132 — linked search mock (compensations + order-number keys).
import {
  mockUniversalSearch,
  mockUniversalSearchBodyRefusal,
} from "@/lib/mockUniversalSearch";
import { filterUsers } from "@/lib/userFilter";
import {
  filterMyCashbackByBanned,
  filterMyCashbackByStatus,
  sortMyCashback,
  type MyCashbackSort,
} from "@/lib/myCashbackList";
import type { Permission } from "@/lib/rbac";
import {
  listRoles,
  getRoleDef,
  createRole,
  updateRole,
  deleteRole,
  roleCan,
} from "@/lib/rbac/roleStore";
import {
  buildDashboardInsights,
  buildDashboardSummaryExtended,
} from "@/lib/dashboardInsightsBuilder";
import { tryMockAdminFeaturesRequest } from "@/lib/mockAdminFeatures";
import { tryMockAdminV2SharedRequest } from "@/lib/mockAdminV2Shared";
import {
  mockAdminV2MemberDeletion,
  tryMockAdminV2MembersQuestRequest,
} from "@/lib/mockAdminV2MembersQuest";
import { tryMockAdminV2MemberMergeRequest } from "@/lib/mockAdminV2MemberMerge";
import { tryMockMemberMessagesRequest } from "@/lib/mockMemberMessages";
import { tryMockLegalDocumentsRequest } from "@/lib/mockLegalDocuments";
import { tryMockShopOrdersWatchRequest } from "@/lib/mockShopOrdersWatch";
import {
  listMockCouponRedemptions,
  tryMockCouponRedemptionsRequest,
} from "@/lib/mockCouponRedemptions";
import { tryMockTrackingTestOrdersRequest } from "@/lib/mockTrackingTestOrders";
import { tryMockAdminV2ConversionsPartnersRequest } from "@/lib/mockAdminV2ConversionsPartners";
import { tryMockAdminV2MoneyHomeRequest } from "@/lib/mockAdminV2MoneyHome";
import { tryMockAdminV2RewardsRequest } from "@/lib/mockAdminV2Rewards";
import { tryMockAdminV2SettingsInboxStoreRequest } from "@/lib/mockAdminV2SettingsInboxStore";
import { tryMockEmailCountsRequest } from "@/lib/mockEmailCounts";
import { tryMockProblemReportsRequest } from "@/lib/mockProblemReports";
import { tryMockAdminV2BrandsMarketingRequest } from "@/lib/mockAdminV2BrandsMarketing";
import { tryMockProgrammeRulesRequest } from "@/lib/mockProgrammeRules";
import { tryMockShopLinksRequest } from "@/lib/mockShopLinks";
import { tryMockBulkAttachTrackingRequest } from "@/lib/mockBulkAttachTracking";
import { tryMockHeldConversionsRequest } from "@/lib/mockHeldConversions";
import { tryMockBrandProgramOrderRequest } from "@/lib/mockBrandProgramOrder";
import { tryMockBrandGroupingRequest } from "@/lib/mockBrandGrouping";
import { tryMockUntaggedOrdersRequest } from "@/lib/mockUntaggedOrders";
import { tryMockLinkedRecordsRequest } from "@/lib/mockLinkedRecords";
import { tryMockInviteClaimsRequest } from "@/lib/mockInviteClaims";
import { tryMockReferralProgramRequest } from "@/lib/mockReferralProgram";
import { tryMockInviteFunnelRequest } from "@/lib/mockInviteFunnel";
import {
  SEND_CHANGED_MESSAGE as CAMPAIGN_SEND_CHANGED_MESSAGE,
  sameCampaignVersion,
  tryMockCampaignsRequest,
} from "@/lib/mockCampaigns";
import { tryMockContestedRequest } from "@/lib/mockContested";
import { deriveQuestStatus } from "@/lib/questStatus";
import {
  APP_OPEN_POPUP_DURATIONS,
  APP_OPEN_POPUP_PLATFORMS,
  HOME_MARKET,
  HOME_MARKET_ALWAYS_LAUNCHED_MESSAGE,
  MARKET_FEE_RULE_REQUIRED_TO_UNPAUSE_MESSAGE,
  MAX_APP_OPEN_POPUPS,
  SEEDED_COUNTRIES,
  SEEDED_COUNTRY_CODES,
  isAppOpenPopupPlatform,
  isCompleteHomeLayout,
  normalizeAppOpenPopupPlatforms,
  parseIso2,
  resolveAppChromeMatrix,
  resolveHomeLayout,
  resolveMarketAvailability,
  type AppOpenPopup,
  type AppOpenPopupDuration,
  violatesIosEquivalentLoginRule,
  IOS_EQUIVALENT_LOGIN_RULE_MESSAGE,
  type AppOpenPopupInput,
  type AuthPlatform,
  type AuthProviderAvailability,
  type AuthProviderId,
  type CountryRecord,
  type HomeLayoutModule,
  BANGKOK_UTC_OFFSET_MS,
  isSettledWithdrawStatus,
  checkAdminV2PartnerCurrencyAccept,
  checkAdminV2UpsizeMaxCapCurrency,
  sumMoneyLines,
  ADMIN_V2_PROGRAM_FEE_MODES,
  type AdminV2ProgramFeeMode,
  ADMIN_V2_REWARD_COMPENSATION_MESSAGE,
  adminV2CompensationNotForOrderProblem,
  ADMIN_V2_REFERRAL_HOLD_REASON_NEEDS_HOLD_MESSAGE,
  adminV2ReferralHoldReasonProblem,
  adminV2ReferralHoldReasonText,
  ADMIN_V2_ADMIN_ROLE_CHANGED_CODE,
  ADMIN_V2_ADMIN_ROLE_CHANGED_MESSAGE,
  ADMIN_V2_ADMIN_SCOPE_CHANGED_MESSAGE,
  adminV2AdminUpdateConflict,
  type AdminV2AdminGeoScope,
  type AdminV2AdminUpdateConflictCode,
} from "@gogocash/contracts";
import { resolveWithdrawAmountBreakdown } from "@/components/withdraw/withdrawAmountBreakdown";
import type { OfferTermsHistoryResponse, WithdrawSummary } from "@/types/api";

export type MockApiInput = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  /** Parsed JSON body for mutating methods */
  body: unknown | undefined;
  /** Caller's role id (from the NextAuth JWT), for server-side enforcement. */
  role?: string;
};

export type MockApiResult = { status: number; body: unknown };

const mockSpecificPageBanners: Record<string, Record<string, unknown>> = {
  "all-brands": mockBannerAllBrandPage,
  "all-shops": mockBannerAllShopsPage,
  "product-discovery": mockBannerProductDiscoveryPage,
};
const mockSpecificPageBannerOverlays: Record<
  string,
  Record<string, unknown>
> = {};

function mockCmsMarket(
  searchParams: URLSearchParams,
): { kind: "th" } | { kind: "named"; code: string } | { kind: "invalid" } {
  const market = (searchParams.get("market") ?? "").trim().toUpperCase();
  if (!market) return { kind: "th" };
  if (!(SEEDED_COUNTRY_CODES as readonly string[]).includes(market)) {
    return { kind: "invalid" };
  }
  if (market === "TH") return { kind: "th" };
  return { kind: "named", code: market };
}

function specificPageTargetFromPath(
  path: string[],
  joined: string,
): string | null {
  if (joined === "admin/banner-all-brand-page") return "all-brands";
  if (path[0] === "admin" && path[1] === "banner-specific-page") {
    const target = path[2] ?? "";
    return target in mockSpecificPageBanners ? target : null;
  }
  return null;
}
const archivedMockCouponIds = new Set<string>();

export function __resetCouponArchivesForTest() {
  archivedMockCouponIds.clear();
}

// ─── Partner Program mock store (#1060 Phase 3) ──────────────────────────────
//
// A tiny in-memory registry backing `/admin/partners*` in mock mode. This is
// deliberately minimal — the real registry lives on the API and is what the
// admin UI hits when NEXT_PUBLIC_API_URL is set. The mock exists purely so
// the UI can be built and reviewed offline without an API running.
//
// The seed matches what `/admin/partners/seed/minipay` writes on the API side
// (see partner-program.contract.MINIPAY_DRAFT_ACTIONS) so an admin viewing
// the page in mock mode sees a shape that reflects production reality.

type MockPartnerActionShape = {
  action_key: string;
  verification_mode: "first_party" | "partner_attested" | "chain_receipt";
  rank_bearing: boolean;
  value_kind: "count" | "amount_minor";
  settlement_hold_hours: number;
  per_user_cap: number | null;
  enabled: boolean;
};

type MockPartnerAppShape = {
  partner_key: string;
  display_name: string;
  status: "draft" | "sandbox" | "live" | "suspended";
  identity: { primary: "wallet_address" | "partner_user_id" | "phone_hash" };
  auth_mode: string;
  actions: MockPartnerActionShape[];
  chain_config: {
    chain_id: number;
    confirmations: number;
    token_allowlist: string[];
  } | null;
  ingest_limits: {
    max_batch: number;
    max_body_bytes: number;
    replay_window_hours: number;
  };
  deeplink_key: string;
  daily_point_cap: number | null;
  config_revision: number;
  created_at: string;
  updated_at: string;
};

const MOCK_MINIPAY_ACTIONS: MockPartnerActionShape[] = [
  {
    action_key: "signup",
    verification_mode: "first_party",
    rank_bearing: false,
    value_kind: "count",
    settlement_hold_hours: 0,
    per_user_cap: 1,
    enabled: true,
  },
  {
    action_key: "login",
    verification_mode: "first_party",
    rank_bearing: false,
    value_kind: "count",
    settlement_hold_hours: 0,
    per_user_cap: 1,
    enabled: true,
  },
  {
    action_key: "ecosystem_interaction",
    verification_mode: "partner_attested",
    rank_bearing: false,
    value_kind: "count",
    settlement_hold_hours: 24,
    per_user_cap: null,
    enabled: true,
  },
  ...(["transfer", "withdraw", "deposit", "pay", "stake"] as const).map(
    (key): MockPartnerActionShape => ({
      action_key: key,
      verification_mode: "chain_receipt",
      rank_bearing: true,
      value_kind: "amount_minor",
      settlement_hold_hours: 0,
      per_user_cap: null,
      enabled: true,
    }),
  ),
];

const mockPartners: MockPartnerAppShape[] = [
  {
    partner_key: "minipay",
    display_name: "MiniPay",
    status: "draft",
    identity: { primary: "wallet_address" },
    auth_mode: "hmac",
    actions: MOCK_MINIPAY_ACTIONS,
    chain_config: null,
    ingest_limits: {
      max_batch: 100,
      max_body_bytes: 262_144,
      replay_window_hours: 24,
    },
    deeplink_key: "minipay",
    daily_point_cap: null,
    config_revision: 0,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  },
];

type MockPartnerCredentialShape = {
  partner_key: string;
  credential_id: string;
  env: "sandbox" | "live";
  status: "active" | "revoked";
  created_at: string;
  last_used_at: string | null;
};

const mockPartnerCredentials: MockPartnerCredentialShape[] = [];

export function __resetPartnersForTest() {
  mockPartners.length = 0;
  mockPartners.push({
    partner_key: "minipay",
    display_name: "MiniPay",
    status: "draft",
    identity: { primary: "wallet_address" },
    auth_mode: "hmac",
    actions: MOCK_MINIPAY_ACTIONS,
    chain_config: null,
    ingest_limits: {
      max_batch: 100,
      max_body_bytes: 262_144,
      replay_window_hours: 24,
    },
    deeplink_key: "minipay",
    daily_point_cap: null,
    config_revision: 0,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
  mockPartnerCredentials.length = 0;
}

function mintMockCredential(
  partnerKey: string,
  env: "sandbox" | "live",
): { credential: MockPartnerCredentialShape; plaintext: string } {
  const credentialId = `pk_mock_${cryptoRandomBase36(8)}`;
  const plaintext = `sk_mock_${cryptoRandomBase36(22)}`;
  const credential: MockPartnerCredentialShape = {
    partner_key: partnerKey,
    credential_id: credentialId,
    env,
    status: "active",
    created_at: new Date().toISOString(),
    last_used_at: null,
  };
  mockPartnerCredentials.push(credential);
  return { credential, plaintext };
}

/**
 * Handle `/admin/partners*` request paths in mock mode. Returns `null` when
 * the path does not belong to the partner program so the main dispatcher can
 * continue as before. The permission gates come from `requiredWritePermission`
 * — this function trusts that pre-check.
 */
function tryMockPartnersRequest(input: MockApiInput): MockApiResult | null {
  const { method, path, body } = input;
  if (path[0] !== "admin" || path[1] !== "partners") return null;
  const m = method.toUpperCase();
  const p2 = path[2];
  const p3 = path[3];
  const p4 = path[4];

  // GET /admin/partners
  if (m === "GET" && path.length === 2) {
    return ok([...mockPartners]);
  }

  // POST /admin/partners/seed/minipay
  if (m === "POST" && p2 === "seed" && p3 === "minipay") {
    const existing = mockPartners.find((p) => p.partner_key === "minipay");
    if (existing) return ok({ partner: existing, created: false });
    __resetPartnersForTest();
    return ok({ partner: mockPartners[0]!, created: true });
  }

  // POST /admin/partners
  if (m === "POST" && path.length === 2) {
    const patch = (body ?? {}) as Partial<MockPartnerAppShape> & {
      partner_key?: string;
      display_name?: string;
    };
    const key = String(patch.partner_key ?? "")
      .trim()
      .toLowerCase();
    if (!key) return jsonErr(400, { message: "partner_key required" });
    if (mockPartners.some((p) => p.partner_key === key)) {
      return jsonErr(409, { message: `Partner "${key}" already exists.` });
    }
    const now = new Date().toISOString();
    const created: MockPartnerAppShape = {
      partner_key: key,
      display_name: String(patch.display_name ?? key),
      status: (patch.status as MockPartnerAppShape["status"]) ?? "draft",
      identity: patch.identity ?? { primary: "wallet_address" },
      auth_mode: patch.auth_mode ?? "hmac",
      actions: patch.actions ?? [],
      chain_config: patch.chain_config ?? null,
      ingest_limits: patch.ingest_limits ?? {
        max_batch: 100,
        max_body_bytes: 262_144,
        replay_window_hours: 24,
      },
      deeplink_key: patch.deeplink_key ?? key,
      daily_point_cap: patch.daily_point_cap ?? null,
      config_revision: 0,
      created_at: now,
      updated_at: now,
    };
    mockPartners.push(created);
    return ok(created);
  }

  // Routes with a partner key at path[2]
  if (p2 && path.length >= 3) {
    const idx = mockPartners.findIndex((p) => p.partner_key === p2);
    if (idx < 0) {
      return jsonErr(404, { message: `Partner "${p2}" not found.` });
    }
    const partner = mockPartners[idx]!;

    // GET /admin/partners/:key
    if (m === "GET" && path.length === 3) return ok(partner);

    // PATCH /admin/partners/:key
    if (m === "PATCH" && path.length === 3) {
      const patch = (body ?? {}) as Partial<MockPartnerAppShape>;
      Object.assign(partner, patch, {
        partner_key: partner.partner_key, // immutable
        config_revision: partner.config_revision + 1,
        updated_at: new Date().toISOString(),
      });
      return ok(partner);
    }

    // GET /admin/partners/:key/credentials
    if (m === "GET" && p3 === "credentials" && path.length === 4) {
      return ok(mockPartnerCredentials.filter((c) => c.partner_key === p2));
    }

    // POST /admin/partners/:key/credentials
    if (m === "POST" && p3 === "credentials" && path.length === 4) {
      const env =
        (body as { env?: string })?.env === "live" ? "live" : "sandbox";
      const activeCount = mockPartnerCredentials.filter(
        (c) => c.partner_key === p2 && c.env === env && c.status === "active",
      ).length;
      if (activeCount >= 2) {
        return jsonErr(409, {
          message: `Partner "${p2}" already has ${activeCount} active ${env} credentials. Revoke one before issuing another.`,
        });
      }
      const { credential, plaintext } = mintMockCredential(p2, env);
      return ok({ ...credential, plaintext_secret: plaintext });
    }

    // POST /admin/partners/:key/credentials/:id/revoke
    if (m === "POST" && p3 === "credentials" && p4 && path[5] === "revoke") {
      const cred = mockPartnerCredentials.find(
        (c) => c.partner_key === p2 && c.credential_id === p4,
      );
      if (!cred) {
        return jsonErr(404, {
          message: `Credential "${p4}" not found for partner "${p2}".`,
        });
      }
      cred.status = "revoked";
      return ok(cred);
    }
  }

  return null;
}

const ok = (body: unknown): MockApiResult => ({ status: 200, body });

function mockAffiliateCatalogCoverage() {
  const approved = mockOffers.filter(
    (o) => o.status !== "pending_review" && o.status !== "rejected",
  ).length;
  const pending = mockOffers.filter(
    (o) => o.status === "pending_review",
  ).length;
  const rejected = mockOffers.filter((o) => o.status === "rejected").length;
  return {
    sources: [
      {
        source: "involve",
        enabled: true,
        total: mockOffers.length,
        approved,
        pending_review: pending,
        rejected,
        last_synced_at: null,
      },
      {
        source: "optimise",
        enabled: false,
        total: 0,
        approved: 0,
        pending_review: 0,
        rejected: 0,
        last_synced_at: null,
      },
      {
        source: "accesstrade",
        enabled: false,
        total: 0,
        approved: 0,
        pending_review: 0,
        rejected: 0,
        last_synced_at: null,
      },
      {
        source: "impact",
        enabled: false,
        total: 0,
        approved: 0,
        pending_review: 0,
        rejected: 0,
        last_synced_at: null,
      },
      {
        source: "manual",
        enabled: false,
        total: 0,
        approved: 0,
        pending_review: 0,
        rejected: 0,
        last_synced_at: null,
      },
    ],
  };
}
const jsonErr = (status: number, body: unknown): MockApiResult => ({
  status,
  body,
});

/** #4969: a GoGoCash fee mode the API takes (`auto` or `manual`). */
const isProgramFeeMode = (value: unknown): value is AdminV2ProgramFeeMode =>
  (ADMIN_V2_PROGRAM_FEE_MODES as readonly unknown[]).includes(value);

const MAX_TOP_BRANDS = 30;

type CreatedConversionItem = {
  conversion_id: number;
  offer_id: number;
  offer_name: string;
  aff_sub1: string;
  adv_sub1: string;
  adv_sub2: string;
  adv_sub3: string;
  adv_sub4: string | null;
  adv_sub5: string;
  sale_amount: string;
  payout: string;
  currency: string;
  conversion_status: string;
  affiliate_remarks?: string | null;
  remark?: string;
  datetime_conversion: string;
  createdAt: string;
  updatedAt: string;
  user?: { _id: string; username?: string; email?: string };
};

type MockOffer = (typeof mockOffers)[number] & { extra_point?: number };

const MOCK_CREATED_CONVERSIONS_BASE = [
  {
    offer_id: 1001,
    offer_name: "Banana IT TH - CPS",
    aff_sub1: "u1",
    adv_sub2: "order_mock_001",
    sale_amount: "1500.00",
    payout: "75.00",
    currency: "THB",
    conversion_status: "approved" as const,
    remark: "Manual add - campaign",
  },
  {
    offer_id: 1002,
    offer_name: "Adidas TH - CPS",
    aff_sub1: "u1",
    adv_sub2: "order_mock_002",
    sale_amount: "3200.50",
    payout: "128.02",
    currency: "THB",
    conversion_status: "pending" as const,
    remark: "",
  },
  {
    offer_id: 1003,
    offer_name: "AirAsia Travel - CPS",
    aff_sub1: "u2",
    adv_sub2: "order_mock_003",
    sale_amount: "450.00",
    payout: "27.00",
    currency: "USD",
    conversion_status: "approved" as const,
    remark: "Hotel booking",
  },
  {
    offer_id: 1004,
    offer_name: "Banana IT TH Food - CPS",
    aff_sub1: "u2",
    adv_sub2: "order_mock_004",
    sale_amount: "280.00",
    payout: "8.40",
    currency: "THB",
    conversion_status: "rejected" as const,
    remark: "",
  },
  {
    offer_id: 1001,
    offer_name: "Banana IT TH - CPS",
    aff_sub1: "68bf99fed9667685c1637607",
    adv_sub2: "order_mock_005",
    sale_amount: "890.00",
    payout: "44.50",
    currency: "THB",
    conversion_status: "approved" as const,
    remark: "Created via admin",
  },
  {
    offer_id: 1002,
    offer_name: "Adidas TH - CPS",
    aff_sub1: "u3",
    adv_sub2: "order_mock_006",
    sale_amount: "2100.00",
    payout: "84.00",
    currency: "THB",
    conversion_status: "pending" as const,
    remark: "Flash sale",
  },
];

function buildMockCreatedConversions(): CreatedConversionItem[] {
  const now = new Date();
  const toIso = (d: Date) => d.toISOString();
  return MOCK_CREATED_CONVERSIONS_BASE.map((base, i) => {
    const created = new Date(now);
    created.setDate(created.getDate() - (i + 1));
    const createdIso = toIso(created);
    return {
      conversion_id: 600100 + i,
      offer_id: base.offer_id,
      offer_name: base.offer_name,
      aff_sub1: base.aff_sub1,
      adv_sub1: "order",
      adv_sub2: base.adv_sub2,
      adv_sub3: "",
      adv_sub4: null,
      adv_sub5: "",
      sale_amount: base.sale_amount,
      payout: base.payout,
      currency: base.currency,
      conversion_status: base.conversion_status,
      affiliate_remarks: base.remark || null,
      datetime_conversion: createdIso,
      createdAt: createdIso,
      updatedAt: toIso(now),
      user: { _id: base.aff_sub1 },
    };
  });
}

const createdConversionsList: CreatedConversionItem[] =
  buildMockCreatedConversions();

type MockQuestTaskBase = {
  task_key: string;
  task_type: "brand_purchase" | "friend_referral" | "spend_target";
  points: number;
  sort_order: number;
  enabled: boolean;
  wording?: string;
  wording_en?: string;
  wording_th?: string;
  notes?: string;
};

type MockBrandPurchaseQuestTask = MockQuestTaskBase & {
  task_type: "brand_purchase";
  offer: string | MockOffer;
  offer_id: number;
  merchant_id: number;
  extra_point: number;
};

type MockFriendReferralQuestTask = MockQuestTaskBase & {
  task_type: "friend_referral";
  completion_rule: "account_created" | "first_earning_conversion";
};

type MockSpendTargetQuestTask = MockQuestTaskBase & {
  task_type: "spend_target";
  spend_scope: "any_shop_via_ggc";
  target_thb_minor: number;
};

type MockQuestTask =
  | MockBrandPurchaseQuestTask
  | MockFriendReferralQuestTask
  | MockSpendTargetQuestTask;

type MockQuestReward = {
  rank: number;
  reward: number;
  currency: string;
};

type MockQuestRewardDistributionMode = "manual" | "campaign_end" | "after_days";

type MockQuest = {
  _id: string;
  revision_of?: string;
  revision_number?: number;
  revision_reason?: string;
  publication_status?: "draft" | "published";
  published_at?: string;
  blocked_decisions?: string[];
  campaign_revision?: number;
  config_revision?: number;
  reward_model?: "legacy_v1" | "task_v2";
  timezone?: "Asia/Bangkok";
  audience?: { kind: "all" } | { kind: "membership_tiers"; tier_ids: string[] };
  reward_caps?: {
    max_awards_per_user: number | null;
    max_referrals_per_user: number | null;
  };
  status: string;
  reward_status: boolean;
  reward_distribution_mode: MockQuestRewardDistributionMode;
  reward_distribution_delay_days: number;
  reward_distribution_scheduled_at: string | null;
  start_date: string;
  end_date: string;
  facebook_page: string;
  facebook_post: string;
  line: string;
  banner_en: string;
  banner_th: string;
  sub_banner_en: string;
  sub_banner_th: string;
  card_banner_en?: string;
  card_banner_th?: string;
  sub_banner_right_en?: string;
  sub_banner_right_th?: string;
  tasks: MockQuestTask[];
  rewards: MockQuestReward[];
  createdAt: string;
  updatedAt: string;
  __v: number;
};

const mockQuestRevisionCommands = new Map<
  string,
  { signature: string; questId: string }
>();

function mockQuestRevisionWorkflowEnabled() {
  return (
    process.env.NEXT_PUBLIC_MOCK_QUEST_REVISION_WORKFLOW_ENABLED === "true"
  );
}

function mockQuestTaskV2Enabled() {
  return process.env.NEXT_PUBLIC_MOCK_QUEST_TASK_V2_ENABLED === "true";
}

function mockQuestRevisionWorkflow(quest: MockQuest) {
  const workflowEnabled = mockQuestRevisionWorkflowEnabled();
  const taskV2Enabled = mockQuestTaskV2Enabled();
  const isDraft = quest.publication_status === "draft";
  const blockers = ["QUEST_REVISION_PUBLISH_NOT_READY"];
  if (!workflowEnabled) blockers.push("QUEST_REVISION_WORKFLOW_DISABLED");
  if (!taskV2Enabled) blockers.push("QUEST_TASK_V2_UNAVAILABLE");
  if (!isDraft) blockers.push("QUEST_REVISION_NOT_DRAFT");
  if (isDraft) blockers.push("QUEST_REVISION_PREFLIGHT_REQUIRED");
  if (
    quest.reward_model !== "task_v2" ||
    !quest.tasks.some((task) => task.enabled !== false)
  ) {
    blockers.push("QUEST_REVISION_TASKS_REQUIRED");
  }
  if (quest.rewards.length === 0) {
    blockers.push("QUEST_REVISION_REWARDS_REQUIRED");
  }
  if (
    ![
      quest.banner_en,
      quest.banner_th,
      quest.sub_banner_en,
      quest.sub_banner_th,
    ].every((value) => value.trim())
  ) {
    blockers.push("QUEST_REVISION_MEDIA_REQUIRED");
  }
  if ((quest.blocked_decisions ?? []).length > 0) {
    blockers.push("QUEST_REVISION_DECISION_REQUIRED");
  }
  // Mirrors `questRevisionContentBlockers` (#2246). Kept in step so the mock
  // never shows a publishable Quest the API would refuse.
  if (
    quest.tasks.some(
      (task) =>
        task.enabled !== false &&
        task.task_type === "friend_referral" &&
        task.completion_rule === "first_earning_conversion" &&
        Number(task.points) % 2 !== 0,
    )
  ) {
    blockers.push("QUEST_REVISION_REFERRAL_SPLIT_UNEVEN");
  }
  return {
    workflow_enabled: workflowEnabled,
    task_v2_enabled: taskV2Enabled,
    publish_ready: false,
    can_create_revision: workflowEnabled && !isDraft,
    can_publish: false,
    blockers,
  };
}

function mockQuestTaskFromOffer(
  offer: MockOffer,
  extraPoint: number,
  sortOrder: number,
): MockQuestTask {
  return {
    task_key: `task_mock_brand_${offer._id}_${sortOrder}`,
    task_type: "brand_purchase",
    points: extraPoint,
    offer,
    offer_id: offer.offer_id,
    merchant_id: offer.merchant_id,
    extra_point: extraPoint,
    sort_order: sortOrder,
    enabled: true,
    wording:
      offer.offer_name_display || offer.offer_name || `Offer ${offer.offer_id}`,
    notes: "",
  };
}

let mockQuestTaskKeySequence = 0;

function newMockQuestTaskKey() {
  mockQuestTaskKeySequence += 1;
  return `task_mock_generated_${Date.now().toString(36)}_${mockQuestTaskKeySequence.toString(36)}`;
}

function mockQuestTaskIdentity(task: MockQuestTask) {
  const common = {
    task_type: task.task_type,
    points: task.points,
    enabled: task.enabled,
  };
  if (task.task_type === "brand_purchase") {
    return {
      ...common,
      offer:
        typeof task.offer === "string" ? task.offer : String(task.offer._id),
      offer_id: task.offer_id,
      merchant_id: task.merchant_id,
    };
  }
  if (task.task_type === "friend_referral") {
    return { ...common, completion_rule: task.completion_rule };
  }
  return {
    ...common,
    spend_scope: task.spend_scope,
    target_thb_minor: task.target_thb_minor,
  };
}

function rewardDistributionScheduledAt(
  quest: Pick<MockQuest, "end_date">,
  mode: MockQuestRewardDistributionMode,
  delayDays: number,
): string | null {
  if (mode === "manual") return null;
  const endTime = new Date(quest.end_date).getTime();
  if (Number.isNaN(endTime)) return null;
  const normalizedDelay = mode === "after_days" ? delayDays : 0;
  return new Date(endTime + normalizedDelay * 86_400_000).toISOString();
}

const nowIso = new Date().toISOString();
const mockQuestRankPayouts = new Set<string>();

/** Test only: forget every credited quest rank, so tests do not share paid ranks. */
export function __resetQuestRankPayoutsForTest(): void {
  mockQuestRankPayouts.clear();
}

const mockQuestStore: MockQuest[] = [
  {
    _id: "q_open_2026_06",
    status: "open",
    campaign_revision: 0,
    config_revision: 0,
    reward_model: "legacy_v1",
    timezone: "Asia/Bangkok",
    audience: { kind: "all" },
    reward_caps: {
      max_awards_per_user: null,
      max_referrals_per_user: null,
    },
    reward_status: false,
    reward_distribution_mode: "after_days",
    reward_distribution_delay_days: 7,
    reward_distribution_scheduled_at: "2026-07-07T00:00:00.000Z",
    start_date: "2026-06-01T00:00:00.000Z",
    end_date: "2026-06-30T00:00:00.000Z",
    facebook_page: "https://www.facebook.com/gogocashofficial/",
    facebook_post: "https://www.facebook.com/share/p/mock",
    line: "https://lin.ee/mock",
    banner_en: "",
    banner_th: "",
    sub_banner_en: "",
    sub_banner_th: "",
    tasks: mockOffers
      .slice(0, 3)
      .map((offer, index) => mockQuestTaskFromOffer(offer, 50, index)),
    rewards: [
      { rank: 1, reward: 1200, currency: "THB" },
      { rank: 2, reward: 800, currency: "THB" },
      { rank: 3, reward: 500, currency: "THB" },
    ],
    createdAt: nowIso,
    updatedAt: nowIso,
    __v: 0,
  },
];
// App-open modal popup set (in-memory replace-set store, mirroring
// `/admin/app-open-popups` on the real API). Order is array position, 1-based,
// exactly as the Nest controller assigns it.
let appOpenPopupSet: AppOpenPopup[] = [];

function normalizeMockAppOpenPopup(
  raw: unknown,
  index: number,
): AppOpenPopup | null {
  if (!raw || typeof raw !== "object") return null;
  const input = raw as Partial<AppOpenPopupInput>;
  const duration = input.duration;
  if (!APP_OPEN_POPUP_DURATIONS.includes(duration as AppOpenPopupDuration)) {
    return null;
  }
  const str = (value: unknown): string =>
    typeof value === "string" ? value.trim() : "";
  const endForever = input.endForever !== false;
  return {
    id: str(input.id) || `popup-mock-${index + 1}-${Date.now()}`,
    order: index + 1,
    imageDesktop: str(input.imageDesktop),
    imageMobile: str(input.imageMobile),
    link: str(input.link),
    duration: duration as AppOpenPopupDuration,
    startDate: str(input.startDate),
    endForever,
    endDate: endForever ? "" : str(input.endDate),
    enabled: input.enabled !== false,
    platforms: normalizeAppOpenPopupPlatforms(input.platforms),
  };
}

/**
 * #5117 — the API's platforms rule (ReplaceAppOpenPopupsDto): a list of known
 * platforms, at least one, none repeated. Null when valid, else the reason.
 */
function mockAppOpenPopupPlatformsError(raw: unknown): string | null {
  const platforms = (raw as { platforms?: unknown } | null)?.platforms;
  const allowed = APP_OPEN_POPUP_PLATFORMS.join(", ");
  if (!Array.isArray(platforms) || platforms.length === 0) {
    return `platforms must list at least one of ${allowed}`;
  }
  if (!platforms.every(isAppOpenPopupPlatform)) {
    return `platforms must contain only ${allowed}`;
  }
  if (new Set(platforms).size !== platforms.length) {
    return "platforms must not repeat a platform";
  }
  return null;
}

/** Test hook — reset the in-memory popup set between specs. */
export function __resetAppOpenPopupsForTest(): void {
  appOpenPopupSet = [];
}

// V2 policy store — per category, the saved `banner` and `terms` blocks
// (parsed JSON, as the real backend stores them). A block is only overwritten
// when the PUT includes it, so saving one block never clobbers the other.
const policyStore = new Map<string, { banner?: unknown; terms?: unknown }>();
// Categories created via Policy Management "Create New" (in-memory; resets on
// server restart, like the rest of the mock). Merged into the category lists.
type MockPolicyCategory = (typeof mockCategories)[number] & {
  icon_key?: string;
  name_normalized?: string;
  lifecycle_status?: "active" | "retired" | "purging";
  revision?: number;
};
// Kept in data.ts so the v2 Phase 3 category list (#4377) reads it too.
const createdCategories: MockPolicyCategory[] = mockCreatedCategories;

/**
 * Read state for the mock notification inbox. Module-level (not per-session) on
 * purpose: the real API shares read state across all admins, and local dev should
 * reproduce that rather than a more convenient per-tab behaviour.
 */
const mockReadNotificationKeys = new Set<string>();

/**
 * How many awaiting-review offers the mock bell surfaces. Fabricating rows is the
 * documented purpose of `/api/mock` — it is only reachable when
 * `NEXT_PUBLIC_API_URL` is unset, and the admin carries an "ALL DATA IS MOCK"
 * banner in that mode. NOT the same as the fixtures deleted from the bell itself,
 * which rendered in production.
 *
 * #2263 — these are now selected by `status`, not by position. `mockOffers` used
 * to be uniformly approved so a slice off the front was as good as any pick; now
 * that offers carry a real status and `GET /offer/admin?status=pending_review`
 * honours it, a positional slice advertises approved rows and the review screen
 * behind the link answers "no longer in the queue".
 */
const MOCK_PENDING_REVIEW_OFFER_COUNT = 2;

/**
 * Derives the notification inbox the way the real service does — pending
 * withdrawals plus pending-review offers, merged newest-first — so local dev
 * exercises the real code shape instead of a bespoke payload.
 */
function buildMockAdminNotificationInbox(
  filter: "unread" | "all",
  limit: number,
) {
  const BUCKET = 50;
  const safeLimit =
    Number.isFinite(limit) && limit > 0 ? Math.min(limit, 100) : 50;

  const pendingWithdrawals = mockWithdraws
    .filter((w) => w.status === "pending")
    .slice(0, BUCKET);
  const pendingOffers = mockOffers
    .filter((o) => String(o.status ?? "approved") === "pending_review")
    .slice(0, MOCK_PENDING_REVIEW_OFFER_COUNT);

  const iso = (value: unknown): string => {
    const date = value instanceof Date ? value : new Date(String(value ?? ""));
    return Number.isNaN(date.getTime())
      ? new Date(0).toISOString()
      : date.toISOString();
  };

  const items = [
    ...pendingWithdrawals.map((w) => {
      const entityId = String(w._id);
      const amount = Number(w.amount_net ?? Number.NaN);
      const currency = String(w.currency ?? "").trim();
      return {
        key: `w:${entityId}`,
        kind: "withdrawal_pending" as const,
        entityId,
        title: "New withdrawal request",
        primary:
          (typeof w.user_id === "object" && w.user_id
            ? String((w.user_id as { username?: string }).username ?? "")
            : "") || "Unknown member",
        secondary: Number.isFinite(amount)
          ? `${amount.toLocaleString("en-US", { maximumFractionDigits: 2 })}${currency ? ` ${currency}` : ""}`
          : "Amount unavailable",
        occurredAt: iso(w.createdAt),
        href: "/withdraw",
        read: mockReadNotificationKeys.has(`w:${entityId}`),
      };
    }),
    ...pendingOffers.map((o) => {
      const entityId = String(o._id);
      return {
        key: `o:${entityId}`,
        kind: "offer_pending_review" as const,
        entityId,
        title: "New brand pending review",
        primary:
          String(
            (o as { offer_name_display?: string }).offer_name_display ?? "",
          ).trim() ||
          String((o as { offer_name?: string }).offer_name ?? "").trim() ||
          "Untitled offer",
        secondary:
          String((o as { source?: string }).source ?? "").trim() ||
          "unknown source",
        // `mockOffers` has no `createdAt`; `datetime_created` is its real one.
        // Falling through to epoch sorted every offer behind all 50 pending
        // withdrawals, which pushed them past the slice — the offers half of
        // the bell rendered nothing at all.
        occurredAt: iso(
          (o as { createdAt?: unknown }).createdAt ??
            (o as { datetime_created?: unknown }).datetime_created,
        ),
        href: `/brands/pending/${entityId}`,
        read: mockReadNotificationKeys.has(`o:${entityId}`),
      };
    }),
  ].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));

  const unreadCount = items.filter((i) => !i.read).length;
  const visible = filter === "unread" ? items.filter((i) => !i.read) : items;
  return {
    items: visible.slice(0, safeLimit),
    unreadCount,
    hasMore: pendingWithdrawals.length >= BUCKET || visible.length > safeLimit,
  };
}
const policyAggregateCommands = new Map<
  string,
  { signature: string; response: Record<string, unknown> }
>();

/** Mock OTP for admin verification when adding emails / phones on withdraw user (internal demo). */
const MOCK_USER_CONTACT_OTP = "123456";
/** Session keys `userId|channel|target` → expiry ms */
const userContactOtpSessions = new Map<string, number>();
const mycashbackClaimOtpSessions = new Map<string, number>();

function userContactOtpKey(
  userId: string,
  channel: string,
  normalizedTarget: string,
) {
  return `${userId}|${channel}|${normalizedTarget}`;
}

/** In-memory edits for withdraw detail user profile (mock only). */
type WithdrawDetailUserPatch = Partial<{
  email: string;
  mobile: string;
  emails: string[];
  mobiles: string[];
  username: string;
  gender: string;
  birthdate: string;
  wallet: string;
  gogopassActive: boolean;
  hasLinkedMyCashback: boolean;
}>;
const withdrawDetailUserEdits: Record<string, WithdrawDetailUserPatch> = {};

function seedMockMyCashbackOwners(): Map<string, string> {
  const owners = new Map<string, string>();
  for (const row of mockMyCashback) {
    const match = /^mcb(\d+)$/i.exec(String(row._id));
    if (!match) continue;
    const n = Number(match[1]);
    if (n % 2 === 1) owners.set(String(row._id), `u${n}`);
  }
  return owners;
}

/** Odd `mcbN` rows start owned by `uN` so mock verify can surface unique-index conflicts. */
let mockMyCashbackOwners = seedMockMyCashbackOwners();

export function __resetWithdrawDetailUserEditsForTest() {
  for (const key of Object.keys(withdrawDetailUserEdits)) {
    delete withdrawDetailUserEdits[key];
  }
  mycashbackClaimOtpSessions.clear();
  mockMyCashbackOwners = seedMockMyCashbackOwners();
  mockMyCashback.forEach((row, index) => {
    row.hasLinkedGoGoCashUser = index % 2 === 0;
  });
}

/** Odd `uN` rows stay linked (u1 Linked badge). Even rows are unlinked so the Link card is clickable locally. */
function mockUserHasLinkedMyCashback(userId: string): boolean {
  const match = /^u(\d+)$/i.exec(userId.trim());
  if (!match) return false;
  return Number(match[1]) % 2 === 1;
}

function findMockMyCashback(
  channel: "email" | "phone",
  target: string,
): (typeof mockMyCashback)[number] | undefined {
  if (channel === "email") {
    return mockMyCashback.find(
      (row) => String(row.email ?? "").toLowerCase() === target,
    );
  }
  const want = mockPhoneMatchKey(target);
  if (!want) return undefined;
  return mockMyCashback.find(
    (row) => mockPhoneMatchKey(String(row.phoneNumber ?? "")) === want,
  );
}
function fullNameFromUsername(username: string): string {
  const parts = username.split("_");
  const last = parts[parts.length - 1];
  const core = last && /^\d+$/.test(last) ? parts.slice(0, -1) : parts;
  return core
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase())
    .join(" ");
}

/** URL may be `/withdraw/u3` (user) or `/withdraw/w5` (withdraw doc); API path uses the same segment. */
function resolveWithdrawRouteSegmentToUserId(routeSegment: string): string {
  const raw = routeSegment.trim();
  if (raw.startsWith("w")) {
    const row = mockWithdraws.find((x) => x._id === raw);
    const uid =
      row?.user_id && typeof row.user_id === "object" && "_id" in row.user_id
        ? String((row.user_id as { _id: string })._id)
        : "";
    if (uid) return uid;
  }
  /** MyCashBack profile ids (`mcb1` …) align 1:1 with GoGoCash user ids (`u1` …) in mock data. */
  const mcb = /^mcb(\d+)$/i.exec(raw);
  if (mcb) return `u${mcb[1]}`;
  return raw || "u1";
}

function namesFromUsername(username: string): {
  fullName: string;
  firstName: string;
  lastName: string;
} {
  const fullName = fullNameFromUsername(username);
  const parts = fullName.split(" ").filter(Boolean);
  return {
    fullName,
    firstName: parts[0] ?? "",
    lastName: parts.slice(1).join(" "),
  };
}

function buildWithdrawDetailUser(userId: string) {
  const edits = withdrawDetailUserEdits[userId];
  const linked = { hasLinkedMyCashback: mockUserHasLinkedMyCashback(userId) };
  // #4379: the deletion fields come from the Phase 5 module, which owns
  // POST /withdraw/delete-user-data. The API always sends all three.
  const deletion = mockAdminV2MemberDeletion(userId);
  if (deletion.anonymizedAt) return anonymizedWithdrawDetailUser(userId);
  // u1 keeps the canonical Alice fixture. Spreading it onto other users leaked
  // her name and legacy MyCashback email onto unlinked members (Bob as Alice).
  if (userId === "u1") {
    return { ...mockWithdrawDetail.user, ...linked, ...deletion, ...edits };
  }
  const u = mockUsers.find((x) => x._id === userId);
  if (!u) {
    return { _id: userId, ...linked, ...deletion, ...edits };
  }
  const genderLabel =
    u.gender === "female" ? "Female" : u.gender === "male" ? "Male" : "";
  return {
    _id: u._id,
    username: u.username,
    email: u.email,
    mobile: u.mobile,
    emails: [u.email],
    mobiles: u.mobile ? [u.mobile] : [],
    ...namesFromUsername(u.username),
    gender: genderLabel,
    birthdate: u.birthdate ?? "",
    wallet: u.address,
    country: u.country,
    subscriptionPlan: u.subscriptionPlan,
    creditScore: u.creditScore,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
    ...linked,
    ...deletion,
    ...edits,
  };
}

/**
 * #4066, #4379: the member summary once the nightly purge has anonymized the
 * member, as `buildWithdrawUserSummary` (apps/api) sends it. The purge
 * (`UserService.purgeDueAccountDeletions`) removes the email and mobile and
 * blanks the username, wallet, postal address, city, zip code, birth date,
 * gender and legacy MyCashback email, so the summary leaves them out; it sets
 * the credit score to 0, drops the verified phone and releases the MyCashback
 * link. `country`, `createdAt`, `email_verified` and both deletion dates stay;
 * `updatedAt` moves to the purge. The mock-only extras (names, contact lists,
 * plan, sign-in log) are personal data and go too, and stored edits are not
 * shown: the API refuses edits to an erased member (#4422).
 */
function anonymizedWithdrawDetailUser(userId: string) {
  const u = mockUsers.find((x) => x._id === userId);
  const deletion = mockAdminV2MemberDeletion(userId);
  return {
    _id: userId,
    country: u?.country,
    creditScore: 0,
    // The purge keeps `email_verified`; the fixture member never verified one.
    emailVerified: false,
    phoneVerified: false,
    createdAt: u?.createdAt,
    updatedAt: deletion.anonymizedAt,
    hasLinkedMyCashback: false,
    ...deletion,
  };
}

function mockWithdrawDetailForUser(userId: string) {
  const withdrawList = mockWithdraws
    .filter((w) => w.user_id._id === userId)
    .slice(0, 40)
    .flatMap((w) => {
      const row = {
        _id: w._id,
        address: w.address,
        account_number: w.account_number,
        account_name: w.account_name,
        bank_name: w.bank_name,
        amount_total: w.amount_total,
        amount_net: w.amount_net,
        percent_fee: w.percent_fee,
        ...("withdraw_fee_final" in w
          ? { withdraw_fee_final: w.withdraw_fee_final }
          : {}),
        status: w.status,
        method: w.method,
        tx_hash: w.tx_hash,
        tx_hash_record: "",
        user_id: w.user_id._id,
        conversion_id: w.conversion_id,
        currency: w.currency,
        mycashback_id: [] as string[],
        createdAt: w.createdAt,
        updatedAt: w.updatedAt,
        __v: w.__v,
        slip_file: w.slip_file,
      };
      // The API returns the MyCashback leg of a GGC + MCB request as its own
      // row pointing at its GoGoCash parent; only the Withdraw queue folds it.
      const { mycashback_companion: companion } = w as {
        mycashback_companion?: { amount_total?: number };
      };
      const mcb = companion?.amount_total ?? 0;
      return mcb > 0
        ? [
            row,
            {
              ...row,
              _id: `${w._id}-mcb`,
              amount_total: mcb,
              amount_net: mcb,
              withdraw_fee_final: 0,
              mycashback_id: [`mcb-${w._id}`],
              parent_withdraw_id: w._id,
            },
          ]
        : [row];
    });

  const allConversions = mockConversions
    .filter((c) => c.aff_sub1 === userId)
    .slice(0, 60)
    .map((c) => ({
      _id: `ac${c.conversion_id}`,
      conversion_id: c.conversion_id,
      __v: 0,
      adv_sub1: c.adv_sub1,
      adv_sub2: c.adv_sub2 ?? "",
      adv_sub3: c.adv_sub3 ?? "",
      adv_sub4: c.adv_sub4 ?? "",
      adv_sub5: c.adv_sub5 ?? "",
      aff_sub1: c.aff_sub1,
      aff_sub2: c.aff_sub2,
      aff_sub3: c.aff_sub3,
      aff_sub4: c.aff_sub4,
      aff_sub5: c.aff_sub5,
      affiliate_remarks: c.affiliate_remarks ?? "",
      base_payout: Number(c.base_payout),
      bonus_payout: Number(c.bonus_payout),
      conversion_status: c.conversion_status,
      createdAt: c.createdAt,
      currency: c.currency,
      datetime_conversion: c.datetime_conversion,
      merchant_id: c.merchant_id,
      offer_id: c.offer_id,
      offer_name: c.offer_name,
      payout: Number(c.payout),
      sale_amount: Number(c.sale_amount),
      updatedAt: c.updatedAt,
    }));

  return {
    ...mockWithdrawDetail,
    // #4379: the purge deletes an anonymized member's saved payout accounts
    // and keeps the money records (the withdrawals and conversions above).
    ...(mockAdminV2MemberDeletion(userId).anonymizedAt
      ? { withdrawMethods: [] }
      : {}),
    withdrawList,
    allConversions,
    user: buildWithdrawDetailUser(userId),
  };
}

/** Admin-set app tracking link per offer (commission management). */
const commissionAppDeeplinkByOfferId = new Map<string, string>();

/** Homepage top-brand rails (mock; in-memory). Dual lists for #378 Phase 2. */
const DEFAULT_TOP_BRANDS: TopBrandConfigEntry[] = [
  { offerId: "o1", cashback: "Up to 12%" },
  { offerId: "o2", cashback: "Up to 10%" },
  { offerId: "o3", cashback: "Travel deals" },
  { offerId: "o5", cashback: "Limited time" },
];
let topBrandHomepageBrandsDesktop: TopBrandConfigEntry[] =
  DEFAULT_TOP_BRANDS.map((entry) => ({ ...entry }));
let topBrandHomepageBrandsMobile: TopBrandConfigEntry[] =
  DEFAULT_TOP_BRANDS.map((entry) => ({ ...entry }));

const MAX_LANDING_RAILS = 12;

/** In-memory landing rails for mock mode, seeded from the customer fixture. */
type MockLandingRail = {
  railId: string;
  title: string;
  emoji: string;
  link: string;
  cardVariant: string;
  position: number;
  enabled: boolean;
  brandsDesktop: TopBrandConfigEntry[];
  brandsMobile: TopBrandConfigEntry[];
};

let mockLandingRails: MockLandingRail[] = [
  { railId: "trending", title: "Trending Brands", emoji: "", link: "/brand" },
  {
    railId: "travel",
    title: "Travel Deals are Here!",
    emoji: "✈️",
    link: "/category/Travel",
  },
  {
    railId: "makeup",
    title: "Makeup Must Have!",
    emoji: "💄",
    link: "/category/Health & Beauty",
  },
].map((rail, index) => ({
  ...rail,
  cardVariant: "brandLogoBadge",
  position: index,
  enabled: true,
  brandsDesktop: [] as TopBrandConfigEntry[],
  brandsMobile: [] as TopBrandConfigEntry[],
}));

function normalizeMockTopBrands(raw: unknown): TopBrandConfigEntry[] {
  const brands = Array.isArray(raw)
    ? raw.map((entry) => ({
        cashback: "",
        offerId: String((entry as { offerId?: unknown }).offerId ?? "").trim(),
      }))
    : [];
  const seen = new Set<string>();
  const next: TopBrandConfigEntry[] = [];
  for (const entry of brands) {
    if (
      !entry.offerId ||
      !mockOffers.some((o) => o._id === entry.offerId) ||
      seen.has(entry.offerId)
    ) {
      continue;
    }
    seen.add(entry.offerId);
    next.push({ offerId: entry.offerId, cashback: "" });
    if (next.length >= MAX_TOP_BRANDS) break;
  }
  return next;
}

function liveMockTopBrands(entries: TopBrandConfigEntry[]) {
  return entries.map((entry) => {
    const offer = mockOffers.find((row) => row._id === entry.offerId);
    return {
      offerId: entry.offerId,
      cashback: resolveTopBrandCashbackLabel(offer, ""),
    };
  });
}

function allocateNewOfferIds(): {
  _id: string;
  offer_id: number;
  merchant_id: number;
} {
  let maxSeq = 0;
  let maxOfferId = 0;
  let maxMerchant = 0;
  for (const o of mockOffers) {
    const seqMatch = /^o(\d+)$/.exec(o._id);
    if (seqMatch) maxSeq = Math.max(maxSeq, parseInt(seqMatch[1], 10));
    maxOfferId = Math.max(maxOfferId, o.offer_id);
    maxMerchant = Math.max(maxMerchant, o.merchant_id);
  }
  const seq = maxSeq + 1;
  return {
    _id: `o${seq}`,
    offer_id: maxOfferId + 1,
    merchant_id: maxMerchant + 1,
  };
}

function paginate<T>(items: T[], page = 1, limit = 10) {
  const start = (page - 1) * limit;
  return {
    data: items.slice(start, start + limit),
    pagination: {
      page,
      limit,
      total: items.length,
      totalPages: Math.ceil(items.length / limit),
    },
  };
}

/**
 * `GET /admin/withdraw-summary` (#3523) over the mock rows, with the API's
 * rules: pending and settled only, the per-row transfer amount, non-THB at
 * the API's 34 THB per USD fallback with `approx`, and the method split over
 * settled rows (PromptPay is a bank transfer whose bank name starts with
 * "PromptPay").
 */
function buildMockWithdrawSummary(
  rows: readonly {
    status?: string;
    method?: string;
    bank_name?: string;
    currency?: string;
    createdAt?: unknown;
    amount_total?: number;
    percent_fee?: number;
    withdraw_fee_final?: number;
  }[],
): WithdrawSummary {
  const summary: WithdrawSummary = {
    pending: { count: 0, totalThb: 0, approx: false, oldestAt: null },
    transferred: { count: 0, totalThb: 0, approx: false },
    byMethod: [
      { key: "bank", count: 0, totalThb: 0, approx: false },
      { key: "promptpay", count: 0, totalThb: 0, approx: false },
      { key: "crypto", count: 0, totalThb: 0, approx: false },
    ],
  };
  for (const row of rows) {
    const status = String(row.status ?? "")
      .trim()
      .toLowerCase();
    const { total } = resolveWithdrawAmountBreakdown(row);
    const currency = String(row.currency || "THB").toUpperCase();
    const isThb = currency === "THB";
    const thb = isThb ? total : Math.trunc(total * 34 * 100) / 100;
    if (status === "pending") {
      summary.pending.count += 1;
      summary.pending.totalThb = sumMoneyLines([summary.pending.totalThb, thb]);
      if (!isThb) summary.pending.approx = true;
      const created = new Date(String(row.createdAt));
      if (!Number.isNaN(created.getTime())) {
        const iso = created.toISOString();
        if (!summary.pending.oldestAt || iso < summary.pending.oldestAt) {
          summary.pending.oldestAt = iso;
        }
      }
      continue;
    }
    if (!isSettledWithdrawStatus(status)) continue;
    summary.transferred.count += 1;
    summary.transferred.totalThb = sumMoneyLines([
      summary.transferred.totalThb,
      thb,
    ]);
    if (!isThb) summary.transferred.approx = true;
    const bucket =
      row.method === "bank_transfer"
        ? /^PromptPay/i.test(String(row.bank_name ?? ""))
          ? summary.byMethod[1]
          : summary.byMethod[0]
        : summary.byMethod[2];
    bucket.count += 1;
    bucket.totalThb = sumMoneyLines([bucket.totalThb, thb]);
    if (!isThb) bucket.approx = true;
  }
  return summary;
}

/**
 * Three unclaimed orders, in the shape of GET
 * /admin/money-operations/unclaimed (#3108 slice 3): one a member claimed,
 * one nobody claimed, one two members claimed. Dates count back from today.
 */
function buildMockUnclaimedConversions(searchParams: URLSearchParams) {
  const day = 24 * 60 * 60 * 1000;
  const at = (daysAgo: number) =>
    new Date(Date.now() - daysAgo * day).toISOString();
  // Claim ids and order numbers are the missing-orders mock's own seeded
  // claims, so a claim link opens a claim that mock can return.
  const claim = (
    id: string,
    user: string,
    order: string,
    programme = "Shopee TH",
  ) => ({
    claim_id: id,
    user_id: user,
    order_number: order,
    status: "pending" as const,
    programme,
    provider_offer_id: 5030,
    filed_at: at(2),
  });
  const base = {
    source: "involve",
    offer_id: 5030,
    offer_name: "Shopee TH",
    market: "TH",
    currency: "THB",
    partner_status: "approved",
    awaiting_fx: false,
  };
  const rows = [
    {
      ...base,
      conversion_id: "90501",
      payout: "42.10",
      sale_amount: "1290.00",
      ordered_at: at(9),
      held_since: at(8),
      order_numbers: ["250927ABCD1234"],
      claims: [
        claim(
          "665f0c0ffee00000000000c1",
          "64b7f0c2a1e4d5f6a7b8c9d0",
          "250927ABCD1234",
        ),
      ],
      claimant_ids: ["64b7f0c2a1e4d5f6a7b8c9d0"],
      attach_block: null,
    },
    {
      ...base,
      conversion_id: "90512",
      payout: "18.75",
      sale_amount: "620.00",
      partner_status: "pending",
      ordered_at: at(6),
      held_since: at(5),
      order_numbers: ["240918EFGH02"],
      claims: [],
      claimant_ids: [],
      attach_block: null,
    },
    {
      ...base,
      conversion_id: "90527",
      payout: "7.30",
      sale_amount: "240.00",
      ordered_at: at(3),
      held_since: at(2),
      order_numbers: ["LZ-88812", "AG-1"],
      claims: [
        claim(
          "665f0c0ffee00000000000c2",
          "64b7f0c2a1e4d5f6a7b8c9d1",
          "LZ-88812",
          "Lazada TH",
        ),
        claim(
          "665f0c0ffee00000000000c3",
          "64b7f0c2a1e4d5f6a7b8c9d2",
          "AG-1",
          "Agoda",
        ),
      ],
      claimant_ids: ["64b7f0c2a1e4d5f6a7b8c9d1", "64b7f0c2a1e4d5f6a7b8c9d2"],
      attach_block: "claims_conflict",
    },
  ];
  // As UnclaimedListQueryDto: page from 1, limit 1 to 100 (default 50); the
  // payout sum covers only the rows on this page, per currency.
  const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10) || 1);
  const limit = Math.min(
    100,
    Math.max(1, parseInt(searchParams.get("limit") || "50", 10) || 50),
  );
  const pageRows = rows.slice((page - 1) * limit, page * limit);
  const satang: Record<string, number> = {};
  for (const row of pageRows) {
    const [whole, part = ""] = row.payout.split(".");
    satang[row.currency] =
      (satang[row.currency] ?? 0) +
      Number(whole) * 100 +
      Number(part.padEnd(2, "0").slice(0, 2));
  }
  const payout_by_currency: Record<string, string> = {};
  for (const [currency, minor] of Object.entries(satang)) {
    payout_by_currency[currency] =
      `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, "0")}`;
  }
  return {
    rows: pageRows,
    page,
    limit,
    total: rows.length,
    claims_complete: true,
    payout_by_currency,
  };
}

/**
 * Four held conversions, the dashboard board's "4 conversions · held since …"
 * row (Dashboard.dc.html), in the shape of GET
 * /admin/money-operations/held-conversions. Dates count back from today.
 */
function buildMockHeldConversions() {
  const day = 24 * 60 * 60 * 1000;
  const held = [
    { id: 90411, offer: "Shopee TH", payout: "128.40", daysAgo: 12 },
    { id: 90418, offer: "Lazada TH", payout: "96.20", daysAgo: 10 },
    { id: 90452, offer: "Agoda", payout: "141.00", daysAgo: 6 },
    { id: 90467, offer: "Klook", payout: "47.00", daysAgo: 3 },
  ];
  const rows = held.map((row) => ({
    conversion_id: row.id,
    offer_id: null,
    offer_name: row.offer,
    member_ref: `member-${row.id}`,
    market: "TH",
    payout: row.payout,
    currency: "THB",
    flag_reason: "unmatched_attribution",
    awaiting_fx: false,
    held_since: new Date(Date.now() - row.daysAgo * day).toISOString(),
    evidence: "same_offer",
    open_hold: true,
    original_conversion_status: "approved",
    release: { possible: true, restores_to: "approved", refusal: null },
    release_refused_reason: null,
    kept: null,
  }));
  const total = held.reduce((sum, row) => sum + Number(row.payout), 0);
  return {
    rows,
    total: rows.length,
    truncated: false,
    evidence: {
      same_offer: rows.length,
      same_brand_other_offer: 0,
      other_brand_only: 0,
      no_deeplink: 0,
      no_user: 0,
    },
    by_reason: { unmatched_attribution: rows.length },
    payout_by_currency: { THB: total.toFixed(2) },
  };
}

function paginateFlat<T>(items: T[], page = 1, limit = 10) {
  const start = (page - 1) * limit;
  return {
    data: items.slice(start, start + limit),
    page,
    limit,
    total: items.length,
    totalPages: Math.ceil(items.length / limit),
  };
}

function mockBodyField(body: unknown, key: string): string {
  if (
    body &&
    typeof body === "object" &&
    "get" in body &&
    typeof (body as { get: (name: string) => unknown }).get === "function"
  ) {
    const value = (body as { get: (name: string) => unknown }).get(key);
    return typeof value === "string" ? value : "";
  }
  const value = (body as Record<string, unknown> | undefined)?.[key];
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function mockBodyHasField(body: unknown, key: string): boolean {
  if (!body || typeof body !== "object") return false;
  if (
    "has" in body &&
    typeof (body as { has: (name: string) => unknown }).has === "function"
  ) {
    return Boolean((body as { has: (name: string) => unknown }).has(key));
  }
  return Object.prototype.hasOwnProperty.call(body, key);
}

/**
 * #3106: sample terms versions for one brand page, newest first. Each side
 * carries its caps' currency, as the API sends it (#5438).
 */
function mockOfferTermsHistory(offerId: string): OfferTermsHistoryResponse {
  const data = [
    {
      id: `${offerId}-terms-2`,
      effective_from: "2026-10-28T03:15:00.000Z",
      actor: { id: "a1", label: "admin@gogocash.co", role: "superadmin" },
      before: { max_cap: null, member_rate: 7, cap_currency: "THB" as const },
      after: { max_cap: 10, member_rate: 7, cap_currency: "THB" as const },
    },
    {
      id: `${offerId}-terms-1`,
      effective_from: "2026-10-21T08:00:00.000Z",
      actor: { id: "a1", label: "admin@gogocash.co", role: "superadmin" },
      before: { max_cap: null, member_rate: 5, cap_currency: "THB" as const },
      after: { max_cap: null, member_rate: 7, cap_currency: "THB" as const },
    },
  ];
  return { data, total: data.length };
}

function handleMockGET(
  path: string[],
  joined: string,
  searchParams: URLSearchParams,
): MockApiResult {
  const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10) || 1);
  const limit = Math.min(
    100,
    Math.max(1, parseInt(searchParams.get("limit") || "10", 10) || 10),
  );
  const search = searchParams.get("search") || "";

  if (joined === "admin/login") {
    return ok({
      _id: "a1",
      username: "admin",
      email: "admin@gogocash.co",
      password: "hashed",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      __v: 0,
      scope: { kind: "hq" },
      countrySet: "all",
      token: DEFAULT_MOCK_ACCESS_TOKEN,
    });
  }

  if (joined === "admin/emails/members") {
    const deliverable = mockUsers.slice(0, 8).map((user) => ({
      id: user._id,
      email: user.email,
      market: "TH",
      country: user.country,
      membership_tier: user.membershipTier,
    }));
    const start = (page - 1) * limit;
    return ok({
      members: deliverable.slice(start, start + limit),
      pagination: { page, limit, total: deliverable.length },
    });
  }

  if (joined === "admin/emails/catalog") {
    return ok({
      events: [
        {
          key: "withdrawal.paid",
          label: "Withdrawal paid",
          category: "money",
          channels: ["email", "push"],
          always_send: false,
        },
        {
          key: "security.email_changed",
          label: "Account email changed",
          category: "security",
          channels: ["email"],
          always_send: true,
        },
      ],
    });
  }

  if (joined === "admin/emails/ops-routing") {
    return ok({
      shared_mailbox_configured: true,
      events: [
        {
          key: "ops.withdrawal.requested",
          roles: ["superadmin", "approver"],
        },
      ],
      admin_emails: mockAdminUsers
        .filter(
          (admin) => admin.role === "super_admin" || admin.role === "admin",
        )
        .map((admin) => ({ email: admin.email, role: admin.role })),
    });
  }

  if (joined === "admin/money-operations/held-conversions") {
    return ok(buildMockHeldConversions());
  }

  if (joined === "admin/money-operations/unclaimed") {
    return ok(buildMockUnclaimedConversions(searchParams));
  }

  if (joined === "admin/regions") {
    return ok([
      {
        slug: "sea",
        label: "Southeast Asia",
        countryCodes: ["TH", "VN", "PH", "LA"],
      },
    ]);
  }

  if (joined === "admin") {
    let filtered = mockAdminUsers;
    if (search) {
      const s = search.toLowerCase();
      filtered = filtered.filter(
        (u) =>
          u.username.toLowerCase().includes(s) ||
          u.email.toLowerCase().includes(s),
      );
    }
    // GET /admin reads with .select('-password'): no hash leaves the API, not
    // even a mock one.
    const rows = filtered.map(({ password: _password, ...row }) => row);
    return ok(paginate(rows, page, limit));
  }

  if (joined === "admin/profile") {
    const user = mockAdminUsers[0];
    return ok({
      _id: user._id,
      username: user.username,
      email: user.email,
      role: user.role,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      scope: user.scope,
      countrySet: user.countrySet,
      permissions: getRoleDef(user.role)?.permissions ?? [],
    });
  }

  if (path[0] === "admin" && path.length === 2) {
    const user = mockAdminUsers.find((u) => u._id === path[1]);
    if (user) return ok(user);
  }

  if (joined === "admin/top-brands") {
    const orderDesktop = topBrandHomepageBrandsDesktop.map(
      (entry) => entry.offerId,
    );
    const orderMobile = topBrandHomepageBrandsMobile.map(
      (entry) => entry.offerId,
    );
    const unionIds = [...new Set([...orderDesktop, ...orderMobile])];
    const offerById = new Map(mockOffers.map((o) => [o._id, o] as const));
    const items = unionIds
      .map((id) => offerById.get(id))
      .filter((o) => o != null);
    const brandsDesktop = liveMockTopBrands(topBrandHomepageBrandsDesktop);
    const brandsMobile = liveMockTopBrands(topBrandHomepageBrandsMobile);
    return ok({
      order: orderDesktop,
      orderDesktop,
      orderMobile,
      brands: brandsDesktop,
      brandsDesktop,
      brandsMobile,
      items,
      maxBrands: MAX_TOP_BRANDS,
    });
  }

  if (joined === "admin/landing-rails") {
    const unionIds = [
      ...new Set(
        mockLandingRails.flatMap((rail) => [
          ...rail.brandsDesktop.map((e) => e.offerId),
          ...rail.brandsMobile.map((e) => e.offerId),
        ]),
      ),
    ];
    const offerById = new Map(mockOffers.map((o) => [o._id, o] as const));
    const items = unionIds
      .map((id) => offerById.get(id))
      .filter((o) => o != null);
    return ok({
      rails: mockLandingRails
        .slice()
        .sort((a, b2) => a.position - b2.position)
        .map((rail) => ({
          railId: rail.railId,
          title: rail.title,
          emoji: rail.emoji,
          link: rail.link,
          cardVariant: rail.cardVariant,
          position: rail.position,
          enabled: rail.enabled,
          orderDesktop: rail.brandsDesktop.map((e) => e.offerId),
          orderMobile: rail.brandsMobile.map((e) => e.offerId),
          brandsDesktop: rail.brandsDesktop.map((e) => ({ ...e })),
          brandsMobile: rail.brandsMobile.map((e) => ({ ...e })),
        })),
      items,
      maxRails: MAX_LANDING_RAILS,
      maxBrands: MAX_TOP_BRANDS,
    });
  }

  if (joined === "dashboard/stats") {
    return ok({
      gogocashUsers: mockUsers.length,
      mycashbackUsers: mockMyCashback.length,
    });
  }

  if (joined === "dashboard/summary") {
    return ok(buildDashboardSummaryExtended());
  }

  if (joined === "dashboard/insights") {
    return ok(buildDashboardInsights(searchParams));
  }

  // Founder, 10 Dec 2026: GET /user?deletion=pending, the deletion requests
  // list. The API's own filter (`UserService.findPendingDeletions`): a
  // scheduled deletion that is not done, soonest first, the projection's
  // fields only; any other `deletion` value is a 400. The API also leaves out
  // merged accounts that follow a member's deletion; the mock stamps only the
  // member it is asked to delete, so it has none to leave out. Both cut at
  // 500 rows and say `truncated` past that; above the cap the API keeps the
  // first rows in store order and the mock the soonest.
  if (joined === "user" && searchParams.has("deletion")) {
    if (searchParams.get("deletion") !== "pending") {
      return jsonErr(400, { message: 'deletion must be "pending".' });
    }
    const needle = search.trim().toLowerCase();
    // The API's market filter (`parseMarketListFilter`, then
    // `marketListFilterMatch`): a two-letter code keeps that market's
    // members, and Thailand also those with no market; anything else filters
    // nothing. Mock members carry no market, so only Thailand's list holds
    // them (CodeRabbit on #8892).
    const market = parseIso2(searchParams.get("market"));
    const inMarket = market === undefined || market === "TH";
    const rows = mockUsers
      .map((user) => ({ user, deletion: mockAdminV2MemberDeletion(user._id) }))
      .filter(
        ({ deletion }) =>
          inMarket &&
          deletion.deletionScheduledFor !== null &&
          !deletion.anonymizedAt,
      )
      // The fields the API searches (CodeRabbit on #8892). Its exact
      // ObjectId match cannot differ here: mock ids are u1 to u550.
      .filter(
        ({ user }) =>
          !needle ||
          user.username.toLowerCase().includes(needle) ||
          user.email.toLowerCase().includes(needle) ||
          user.address.toLowerCase().includes(needle) ||
          user.mobile.toLowerCase().includes(needle),
      )
      .sort(
        (a, b) =>
          Date.parse(a.deletion.deletionScheduledFor ?? "") -
            Date.parse(b.deletion.deletionScheduledFor ?? "") ||
          a.user._id.localeCompare(b.user._id),
      )
      .map(({ user, deletion }) => ({
        _id: user._id,
        username: user.username,
        email: user.email,
        // Mock members carry no launch market.
        market: null,
        deletion_requested_at: deletion.deletionRequestedAt,
        deletion_scheduled_for: deletion.deletionScheduledFor,
      }));
    // The API's PENDING_DELETION_READ_CAP; the parity test pins both.
    const cap = 500;
    return ok({
      ...paginate(rows.slice(0, cap), page, limit),
      truncated: rows.length > cap,
    });
  }

  if (joined === "user") {
    let filtered = mockUsers;
    if (search) {
      const s = search.toLowerCase();
      filtered = filtered.filter(
        (u) =>
          u.username.toLowerCase().includes(s) ||
          u.email.toLowerCase().includes(s),
      );
    }
    filtered = filterUsers(filtered, {
      tier: searchParams.get("tier") || undefined,
      membership: searchParams.get("membership") || undefined,
      subscription: searchParams.get("subscription") || undefined,
    });
    const sorted = sortUsers(
      filtered,
      (searchParams.get("sort") as UserSort) || "newest",
    );
    return ok(paginate(sorted, page, limit));
  }

  if (path[0] === "user" && path.length === 2) {
    const id = path[1];
    const user = mockUsers.find((u) => u._id === id);
    return user ? ok(user) : jsonErr(404, { message: "Not found" });
  }

  if (joined === "offer/admin") {
    let filtered = mockOffers;
    if (search) {
      const s = search.toLowerCase();
      filtered = filtered.filter((o) => {
        const partner =
          o.affiliate_partner?.trim() ||
          affiliateNetworkName(affiliateNetworkIdForOfferId(o._id));
        const lookup = String(o.lookup_value ?? "").toLowerCase();
        const countries = String(o.countries ?? "").toLowerCase();
        return (
          o.offer_name.toLowerCase().includes(s) ||
          o.offer_name_display.toLowerCase().includes(s) ||
          partner.toLowerCase().includes(s) ||
          lookup.includes(s) ||
          countries.includes(s) ||
          o._id.toLowerCase().includes(s) ||
          String(o.offer_id).includes(s)
        );
      });
    }
    // Country filter: dropdown sends a country name; match against the offer's
    // ISO codes in `countries` (e.g. "TH" / "TH,US"). Previously ignored, so the
    // dropdown had no effect on results.
    const country = searchParams.get("country") || "";
    if (country) {
      const codes = COUNTRY_FILTER_TO_CODES[country] ?? [country];
      filtered = filtered.filter((o) => {
        const offerCodes = String(o.countries || "")
          .split(",")
          .map((c) => c.trim());
        return codes.some((code) => offerCodes.includes(code));
      });
    }
    // #2263 — curation status, the scope the offers ops-alert CTA links to.
    // Matched exactly, the way the API does (`filter.status = adminFilters.status`),
    // so an unknown value returns nothing here too instead of quietly showing
    // the full catalogue under a URL that claims a filter.
    const status = searchParams.get("status") || "";
    if (status) {
      filtered = filtered.filter(
        (o) => String(o.status ?? "approved") === status,
      );
    }
    return ok(paginateFlat(filtered, page, limit));
  }

  // Brand detail. `offer/admin` above is the LIST; the edit screen
  // (BrandDetailRouteClient) fetches `offer/admin/:id`. Without this branch the
  // whole brand-edit route renders its "Brand not found" dead-end in mock mode.
  if (path[0] === "offer" && path[1] === "admin" && path.length === 3) {
    const offer = mockOffers.find((o) => o._id === path[2]);
    return offer
      ? ok(offer)
      : jsonErr(404, { message: `Offer ${path[2]} not found` });
  }

  if (joined === "point/admin-get-quest") {
    return ok(
      mockQuestStore.map((quest) => ({
        ...quest,
        status:
          quest.status === "close"
            ? "close"
            : deriveQuestStatus(quest.start_date, quest.end_date),
      })),
    );
  }

  if (joined === "point/admin-quest-capabilities") {
    const revisionWorkflowEnabled = mockQuestRevisionWorkflowEnabled();
    return ok({
      revision_workflow_enabled: revisionWorkflowEnabled,
      direct_create_enabled: !revisionWorkflowEnabled,
    });
  }

  if (
    path[0] === "point" &&
    path[1] === "admin-quest" &&
    path[3] === "effective-tasks"
  ) {
    const quest = mockQuestStore.find((q) => q._id === path[2]);
    if (!quest) return jsonErr(404, { message: "Quest not found" });

    const derivedStatus =
      quest.status === "close"
        ? "close"
        : deriveQuestStatus(quest.start_date, quest.end_date);
    const isPublishedRevision = Boolean(
      quest.revision_of && quest.publication_status === "published",
    );
    const economicsEditable =
      derivedStatus === "scheduled" && !isPublishedRevision;
    const hasStoredTasks = quest.tasks.length > 0;
    const allowLegacyCompatibility =
      derivedStatus === "open" && quest.publication_status !== "draft";
    const isLegacyQuest = (quest.reward_model ?? "legacy_v1") !== "task_v2";
    const useLegacyOfferCompatibility =
      !hasStoredTasks && isLegacyQuest && allowLegacyCompatibility;
    const canonicalTasks = quest.tasks
      .filter((task) => task.enabled !== false)
      .map((task) => {
        const offer =
          task.task_type === "brand_purchase"
            ? typeof task.offer === "string"
              ? mockOffers.find((item) => item._id === task.offer)
              : task.offer
            : undefined;
        const target =
          task.task_type === "brand_purchase"
            ? { kind: "purchase" as const, required_purchases: 1 as const }
            : task.task_type === "friend_referral"
              ? {
                  kind: "referral" as const,
                  completion_rule: task.completion_rule,
                }
              : {
                  kind: "spend_thb_minor" as const,
                  spend_scope: task.spend_scope,
                  target_thb_minor: task.target_thb_minor,
                };
        return {
          task_key: task.task_key,
          task_kind: task.task_type,
          points: task.points,
          sort_order: task.sort_order,
          target,
          offer: offer
            ? {
                id: offer._id,
                name:
                  offer.offer_name_display || offer.offer_name || "Merchant",
                href: `/shop/${offer._id}`,
              }
            : undefined,
          wording_en: task.wording_en ?? task.wording,
          wording_th: task.wording_th ?? "",
          source: "quest_task",
          editable_fields: economicsEditable
            ? [
                "task_type",
                "offer",
                "points",
                "sort_order",
                "enabled",
                "wording_en",
                "wording_th",
                "notes",
              ]
            : ["wording_en", "wording_th", "notes"],
        };
      });
    const legacyOfferTasks = !useLegacyOfferCompatibility
      ? []
      : (mockOffers as MockOffer[])
          .filter(
            (offer) =>
              offer.disabled !== true && Number(offer.extra_point ?? 0) > 1,
          )
          .map((offer, index) => ({
            task_key: `legacy:offer:${offer._id}`,
            task_kind: "brand_purchase",
            points: Number(offer.extra_point),
            sort_order: index,
            target: { kind: "purchase", required_purchases: 1 },
            offer: {
              id: offer._id,
              name: offer.offer_name_display || offer.offer_name,
              href: `/shop/${offer._id}`,
            },
            wording_en: `Shop at ${offer.offer_name_display || offer.offer_name}`,
            wording_th: "",
            source: "legacy_offer_fallback",
            editable_fields: [],
          }));
    const legacySystemTasks =
      !isLegacyQuest || !allowLegacyCompatibility
        ? []
        : [
            {
              task_key: "legacy:points-threshold:300",
              task_kind: "points_threshold_bonus",
              points: 50,
              sort_order:
                [...canonicalTasks, ...legacyOfferTasks].reduce(
                  (highest, task) => Math.max(highest, Number(task.sort_order)),
                  -1,
                ) + 1,
              target: {
                kind: "quest_points_threshold",
                threshold_points: 300,
              },
              wording_en: "Reach 300 quest points",
              wording_th: "สะสมคะแนนเควสต์ให้ครบ 300 คะแนน",
              source: "legacy_system_rule",
              editable_fields: [],
            },
          ];
    const effectiveTasks = [
      ...canonicalTasks,
      ...legacyOfferTasks,
      ...legacySystemTasks,
    ];

    return ok({
      contract_version: 1,
      quest_id: quest._id,
      config_revision: Number(quest.config_revision ?? 0),
      catalog_source: hasStoredTasks
        ? "canonical"
        : effectiveTasks.length > 0
          ? "legacy_compatibility"
          : "none",
      stored_task_count: quest.tasks.length,
      effective_task_count: effectiveTasks.length,
      capabilities: {
        can_edit_campaign_economics: economicsEditable,
        can_edit_task_economics: economicsEditable,
        can_edit_rewards: economicsEditable,
        can_edit_presentation: true,
        can_create_revision:
          mockQuestRevisionWorkflow(quest).can_create_revision,
        freeze_reason: economicsEditable
          ? null
          : isPublishedRevision
            ? "QUEST_REVISION_PUBLISHED"
            : "QUEST_ALREADY_STARTED",
      },
      revision_workflow: mockQuestRevisionWorkflow(quest),
      tasks: effectiveTasks,
    });
  }

  if (
    path[0] === "point" &&
    path[1] === "admin-quest" &&
    path[3] === "task-deeplinks"
  ) {
    const quest = mockQuestStore.find((q) => q._id === path[2]);
    if (!quest) return jsonErr(404, { message: "Quest not found" });
    return ok({
      data: quest.tasks
        .filter(
          (task): task is MockBrandPurchaseQuestTask =>
            task.task_type === "brand_purchase" && task.enabled,
        )
        .map((task) => {
          const offer =
            typeof task.offer === "string"
              ? mockOffers.find((o) => o._id === task.offer)
              : task.offer;
          const offerId = offer?._id ?? String(task.offer);
          return {
            offer: offerId,
            offer_id: task.offer_id,
            merchant_id: task.merchant_id,
            offer_name:
              offer?.offer_name_display || offer?.offer_name || "Merchant",
            extra_point: task.points,
            sort_order: task.sort_order,
            tracking_link: offer?.tracking_link ?? "",
            customer_path: `/shop/${offerId}`,
            generated_count: task.sort_order + 1,
            latest_click: new Date().toISOString(),
            sample_deeplink: `https://invl.me/mock-${task.offer_id}`,
          };
        }),
    });
  }

  if (
    path[0] === "point" &&
    path[1] === "admin-quest" &&
    path[3] === "leaderboard"
  ) {
    const quest = mockQuestStore.find((q) => q._id === path[2]);
    if (!quest) return jsonErr(404, { message: "Quest not found" });

    const rewards = [...quest.rewards].sort((a, b) => a.rank - b.rank);
    const data = mockMyCashback.slice(0, 5).map((user, index) => {
      const rank = index + 1;
      const reward = rewards.find((item) => item.rank === rank);
      const extraPointReceived = Math.max(
        0,
        quest.tasks
          .filter((task) => task.enabled !== false)
          .reduce((sum, task) => sum + task.points, 0) -
          index * 20,
      );
      const payoutKey = `${quest._id}:${rank}:${user._id}`;
      const paid = mockQuestRankPayouts.has(payoutKey);
      return {
        rank,
        user_id: user._id,
        username: `${user.firstName} ${user.lastName}`.trim(),
        email: user.email,
        point: 2100 - index * 260,
        extra_point_received: extraPointReceived,
        extra_point_referral: index === 0 ? 50 : 0,
        point_social_reward: index < 2 ? 25 : 0,
        bonus_over_300_received: index === 0 ? 300 : 0,
        reward: reward?.reward ?? 0,
        currency: reward?.currency ?? "THB",
        payout_status:
          (reward?.reward ?? 0) > 0 ? (paid ? "paid" : "unpaid") : "not_funded",
        payout_conversion_id: paid ? `mock-payout-${payoutKey}` : null,
        payout_conversion_number: paid ? -(index + 1) * 1000 - rank : null,
      };
    });

    return ok({
      data_source: "quest_range",
      quest: {
        _id: quest._id,
        start_date: quest.start_date,
        end_date: quest.end_date,
        status: quest.status,
        reward_status: quest.reward_status,
        reward_distribution_mode: quest.reward_distribution_mode,
        reward_distribution_delay_days: quest.reward_distribution_delay_days,
        reward_distribution_scheduled_at:
          quest.reward_distribution_scheduled_at,
      },
      rewards,
      source_start_date: quest.start_date.slice(0, 10),
      source_end_date: quest.end_date.slice(0, 10),
      data,
    });
  }

  // Admin reads the full category record from the admin route (#2842); the
  // public route answers with the same rows here for simplicity.
  if (
    joined === "offer/admin/category/list" ||
    joined === "offer/get-category/list"
  ) {
    let filtered = [...mockCategories, ...createdCategories].filter(
      (category) =>
        !("lifecycle_status" in category) ||
        category.lifecycle_status == null ||
        category.lifecycle_status === "active",
    );
    if (search) {
      const s = search.toLowerCase();
      filtered = filtered.filter((c) => c.name.toLowerCase().includes(s));
    }
    return ok(filtered);
  }

  if (path[0] === "policy") {
    if (path[1] === "list") {
      return ok(Object.fromEntries(policyStore));
    }
    if (path[1] === "category-list") {
      // PolicyListEntry[] — category id + its saved banner/terms blocks.
      return ok(
        [...policyStore.entries()].map(([category_id, blocks]) => ({
          category_id,
          ...blocks,
        })),
      );
    }
    const categoryId = searchParams.get("categoryId");
    if (!categoryId) {
      return jsonErr(400, { message: "categoryId is required" });
    }
    return ok(policyStore.get(categoryId) ?? {});
  }

  if (path[0] === "offer" && path[1] === "get-coupon-id") {
    const offerId = path[2];
    const coupons = mockCoupons.filter(
      (coupon) =>
        coupon.offer_id._id === offerId &&
        !archivedMockCouponIds.has(coupon._id),
    );
    return ok(coupons);
  }

  if (path[0] === "offer" && path[1] === "coupons" && path[3] === "insights") {
    const coupon = mockCoupons.find((item) => item._id === path[2]);
    if (!coupon) return jsonErr(404, { message: "Coupon not found." });
    // #4237: uses recorded through the Record-a-use mock module.
    const recorded = listMockCouponRedemptions(path[2] ?? "");
    const usageAmount = Math.max(coupon.quantity_used ?? 0, recorded.length);
    const totalPages =
      recorded.length === 0
        ? 0
        : Math.max(1, Math.ceil(recorded.length / limit));
    return ok({
      coupon: {
        code: coupon.code,
        discount: coupon.discount,
        id: coupon._id,
        name: coupon.name,
        offerName:
          coupon.offer_id.offer_name_display ?? coupon.offer_id.offer_name,
      },
      metrics: {
        codeCopies: 0,
        copyRate: 0,
        detailViews: 0,
        usageAmount,
        usageUnit: "redemptions",
      },
      redemptions: {
        data: recorded.slice((page - 1) * limit, page * limit),
        limit,
        page,
        total: recorded.length,
        totalPages,
      },
    });
  }

  if (joined === "offer/get-coupon") {
    let filtered = mockCoupons.filter(
      (coupon) => !archivedMockCouponIds.has(coupon._id),
    );
    if (search) {
      const s = search.toLowerCase();
      filtered = filtered.filter(
        (c) =>
          c.name.toLowerCase().includes(s) ||
          c.code.toLowerCase().includes(s) ||
          c.description.toLowerCase().includes(s) ||
          c.offer_id.offer_name.toLowerCase().includes(s),
      );
    }
    const status = searchParams.get("status") ?? "";
    if (status === "active") {
      filtered = filtered.filter((c) => !c.disabled);
    } else if (status === "inactive") {
      filtered = filtered.filter((c) => c.disabled);
    }
    return ok(paginateFlat(filtered, page, limit));
  }

  if (path[0] === "offer" && path.length === 2) {
    const id = path[1];
    const offer = mockOffers.find((o) => o._id === id);
    return offer ? ok(offer) : jsonErr(404, { message: "Not found" });
  }

  // Admin notification inbox, derived from the same sources the real API uses.
  if (
    joined === "admin/notifications" ||
    joined === "admin/notifications/unread-count"
  ) {
    const inbox = buildMockAdminNotificationInbox(
      searchParams.get("filter") === "all" ? "all" : "unread",
      Number(searchParams.get("limit") ?? 50),
    );
    return ok(
      joined === "admin/notifications"
        ? inbox
        : { unreadCount: inbox.unreadCount, hasMore: inbox.hasMore },
    );
  }

  if (joined === "admin/withdraw-all") {
    let filtered = mockWithdraws;
    if (search) {
      const s = search.toLowerCase();
      filtered = filtered.filter(
        (w) =>
          String(w._id).toLowerCase().includes(s) ||
          (w.account_name && w.account_name.toLowerCase().includes(s)) ||
          (w.bank_name && w.bank_name.toLowerCase().includes(s)) ||
          (typeof w.user_id === "object" &&
            w.user_id &&
            ((w.user_id as { username?: string }).username
              ?.toLowerCase()
              .includes(s) ||
              (w.user_id as { email?: string }).email
                ?.toLowerCase()
                .includes(s))),
      );
    }
    const statusFilter = searchParams.get("status")?.trim().toLowerCase() ?? "";
    if (statusFilter) {
      filtered = filtered.filter(
        (w) => (w.status || "").toLowerCase() === statusFilter,
      );
    } else {
      // Mirror the API's `excludeStatus`: the withdraw screen's handled table is
      // the full list minus the standalone Pending queue above it. Without this
      // the mock repeats every pending row in both tables — and because mock is
      // what the preview and local dev run on, the split looks broken there
      // while the real API behaves correctly.
      //
      // In the `else` for the same reason the API puts it there: an exact status
      // is the more specific request and wins.
      const excluded = (searchParams.get("excludeStatus") ?? "")
        .split(",")
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean);
      if (excluded.length) {
        // Matches Mongo's $nin: a row with no status at all is NOT excluded, so
        // legacy rows stay visible instead of vanishing from both tables.
        filtered = filtered.filter(
          (w) => !excluded.includes((w.status || "").toLowerCase()),
        );
      }
    }
    const methodFilter = searchParams.get("method")?.trim() ?? "";
    if (methodFilter) {
      filtered = filtered.filter((w) => {
        const m = w.method || "";
        // #3524 method groups, as the API: PromptPay is a bank transfer whose
        // bank name starts with "PromptPay"; crypto is every non-bank method.
        const promptPay = /^PromptPay/i.test(String(w.bank_name ?? ""));
        if (methodFilter === "promptpay")
          return m === "bank_transfer" && promptPay;
        if (methodFilter === "bank") return m === "bank_transfer" && !promptPay;
        if (methodFilter === "crypto") return m !== "bank_transfer";
        if (methodFilter === "web3") return m === "web3" || m === "crypto";
        return m === methodFilter;
      });
    }
    if (searchParams.get("sort") === "oldest") {
      filtered = [...filtered].sort(
        (a, b) =>
          new Date(String(a.createdAt)).getTime() -
          new Date(String(b.createdAt)).getTime(),
      );
    }
    return ok(paginate(filtered, page, limit));
  }

  if (joined === "admin/withdraw-summary") {
    return ok(buildMockWithdrawSummary(mockWithdraws));
  }

  if (joined === "admin/created-conversions") {
    const result = paginate(createdConversionsList, page, limit);
    return ok({
      status: "success",
      message: "Created conversions retrieved",
      data: result.data,
      pagination: result.pagination,
    });
  }

  if (joined === "admin/conversion-all") {
    const status = searchParams.get("status") || "";
    let filtered = mockConversions;
    if (status) {
      filtered = filtered.filter((c) => c.conversion_status === status);
    }
    if (search) {
      const s = search.toLowerCase();
      filtered = filtered.filter(
        (c) =>
          c.offer_name.toLowerCase().includes(s) ||
          String(c.conversion_id).includes(s),
      );
    }
    return ok({
      status: "success",
      message: "Conversions retrieved",
      ...paginate(filtered, page, limit),
    });
  }

  // #3132 — linked search (mock preview). Exact conversion id and order-number
  // key matches; every chain carries compensations (see mockUniversalSearch).
  // The admin now sends the POST (handleMockPOST); this GET is for an older
  // build during the rollout (#5862 P-L4).
  if (joined === "admin/universal-search") {
    return mockUniversalSearch(
      searchParams.get("q") || search || "",
      mockConversions,
    );
  }

  if (joined === "admin/get-fee-rate") {
    return ok(mockFee);
  }

  // #3962: the fee change history, newest first. Sample rows only; the mock
  // does not re-derive changes from its own saves (the server owns that).
  if (joined === "admin/fee-rate-history") {
    const page = Math.max(1, Number(searchParams.get("page")) || 1);
    const limit = Math.min(
      50,
      Math.max(1, Number(searchParams.get("limit")) || 10),
    );
    const start = (page - 1) * limit;
    return ok({
      data: mockFeeHistory.slice(start, start + limit),
      total: mockFeeHistory.length,
      page,
      limit,
    });
  }

  // #3106: one brand's terms history, newest first. Sample rows only; the
  // mock does not record versions from its own saves (the server owns that).
  if (
    path.length === 4 &&
    path[0] === "admin" &&
    path[1] === "offer" &&
    path[2] &&
    path[3] === "terms-history"
  ) {
    return ok(mockOfferTermsHistory(path[2]));
  }

  /*
   * The referral card's wording. Mutable so the Referral programme page behaves
   * here the way it does against the real API — an operator reviewing this
   * screen locally has to be able to type, save, and see the preview follow.
   *
   * The mock deliberately does NOT re-implement the wording rules. Those are
   * server-side truth, and a mock that accepted a sentence the real API refuses
   * would make the guardrail look optional right up until staging.
   */
  if (joined === "point/admin-referral-programme") {
    return ok({
      referral_bonus_percent:
        mockReferralReward.inviter_reward_percent ?? mockReferralBonusPercent(),
      copy: { ...mockReferralProgrammeCopy },
      reward: {
        ...mockReferralReward,
        ...mockReferralSwitches,
        ...MOCK_NO_BONUS_PERIOD,
        ...mockReferralCampaign,
      },
      errors: [],
    });
  }

  /*
   * The open read the app's referral card and Referral payouts' rule line use
   * (`ReferralProgrammeService.getForApp`): the rate the engine pays, its
   * conversion limit and window, and whether a new sign-up earns a bonus, from
   * the same numbers the admin page above saves. `copy` is the API's resolved
   * overrides; the mock does not re-implement the wording rules (see above),
   * so it answers none, which is the API's answer before any are saved.
   */
  if (joined === "point/referral-programme") {
    return ok({
      referral_bonus_percent:
        mockReferralReward.inviter_reward_percent ?? mockReferralBonusPercent(),
      inviter_max_conversions: mockReferralReward.inviter_max_conversions ?? 10,
      friend_purchase_window_days:
        mockReferralReward.friend_purchase_window_days ?? 90,
      referral_bonus_enabled:
        mockReferralSwitches.referral_bonus_enabled ?? false,
      copy: { en: {}, th: {} },
    });
  }

  if (joined === "admin/banner-home") {
    const market = (searchParams.get("market") ?? "").trim().toUpperCase();
    if (
      market &&
      !(SEEDED_COUNTRY_CODES as readonly string[]).includes(market)
    ) {
      return jsonErr(400, {
        message: "market must be TH or a registered country",
      });
    }
    if (market && market !== "TH") {
      return ok(null);
    }
    return ok(mockBanner);
  }

  if (joined === "admin/banner-home-small") {
    return ok(mockBannerHomeSmall);
  }

  // Whole set, including disabled and expired — matches the guarded admin GET.
  if (joined === "admin/app-open-popups") {
    const market = (searchParams.get("market") ?? "").trim().toUpperCase();
    if (
      market &&
      !(SEEDED_COUNTRY_CODES as readonly string[]).includes(market)
    ) {
      return jsonErr(400, {
        message: "market must be TH or a registered country",
      });
    }
    if (market && market !== "TH") {
      return ok({ popups: [] });
    }
    return ok({ popups: appOpenPopupSet });
  }

  const specificPageTarget = specificPageTargetFromPath(path, joined);
  if (specificPageTarget) {
    const parsed = mockCmsMarket(searchParams);
    if (parsed.kind === "invalid") {
      return jsonErr(400, {
        message: "market must be TH or a registered country",
      });
    }
    if (parsed.kind === "named") {
      return ok(
        mockSpecificPageBannerOverlays[
          `${specificPageTarget}:${parsed.code}`
        ] ?? null,
      );
    }
    return ok(mockSpecificPageBanners[specificPageTarget] ?? null);
  }

  if (path[0] === "admin" && path[1] === "get-mycashback-user") {
    const id = path[2]?.trim();
    if (!id) {
      return ok(mockMyCashback);
    }
    if (id.startsWith("mcb")) {
      const row = mockMyCashback.find((u) => u._id === id);
      return ok(row ? [row] : []);
    }
    const m = /^u(\d+)$/i.exec(id);
    if (m) {
      const n = parseInt(m[1], 10);
      const idx = (n - 1) % mockMyCashback.length;
      const row = mockMyCashback[idx];
      if (!row) return ok([]);
      if (mockMyCashbackOwners.get(String(row._id)) !== `u${n}`) {
        return ok([]);
      }
      return ok([row]);
    }
    return ok([]);
  }

  if (joined === "auth/profile") {
    const user = mockAdminUsers[0];
    return ok({
      _id: user._id,
      username: user.username,
      email: user.email,
      role: user.role,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      scope: user.scope,
      countrySet: user.countrySet,
    });
  }

  if (joined === "involve") {
    return ok(mockOffers);
  }

  if (joined === "admin/affiliate/catalog-coverage") {
    return ok(mockAffiliateCatalogCoverage());
  }

  if (joined === "admin/affiliate/stuck-reservations") {
    // Wrapped, not bare — getStuckReservations() reads `data.rows`.
    return ok({ rows: mockStuckReservations });
  }

  if (joined === "admin/auth-provider-availability") {
    const key = authProviderAvailabilityKey(searchParams.get("market"));
    // A market with no document recorded is "no opinion", i.e. {} — NOT the
    // base matrix. Falling back to base here would paint a country screen with
    // the global answer and hide that nothing has been configured for it.
    return ok(mockAuthProviderAvailability[key] ?? {});
  }

  if (joined === "admin/catalog/banners") {
    return ok(mockCatalogBanners);
  }

  if (joined === "admin/catalog/shops") {
    return ok(mockCatalogShops);
  }

  // #3112: each partner's short-list guard (`PartnerListsService.status`), as
  // the API answers with a good run on record and no list refused: the
  // minimum is 80% of the last good list, rounded up (`shortListMinimum`), and
  // there is nothing to accept. Every admin may read it.
  if (joined === "admin/partner-lists") {
    return ok({
      data: [
        { source: "involve", partner: "Involve", count: 1240 },
        { source: "optimise", partner: "Optimise", count: 310 },
      ].map(({ source, partner, count }) => ({
        source,
        partner,
        last_good_count: count,
        last_good_at: "2026-11-06T19:00:00.000Z",
        minimum_count: Math.ceil((count * 80) / 100),
        refused: null,
        can_accept: false,
        cannot_accept_reason: "nothing_refused",
        last_accepted: null,
      })),
    });
  }

  // Every brand, not shops only (#4255, `listAdminBrands`): Store shops' Make
  // a shop picker, so a brand with no shop link can still be chosen.
  if (joined === "admin/catalog/brands") {
    return ok([...mockCatalogShops, ...mockCatalogBrandsWithoutShop]);
  }

  // A quest's per-task clicks and views (`QuestTaskInsightsService
  // .getInsights`). The mock records no first-party events, so it answers as
  // the API does for a quest nobody has opened yet: no task rows, zero totals,
  // and no click-through rate (no views).
  if (
    path.length === 4 &&
    path[0] === "point" &&
    path[1] === "quest-tasks" &&
    path[3] === "insights"
  ) {
    return ok({
      tasks: [],
      totals: {
        clicks: 0,
        clickPeople: 0,
        clickPeopleAuthed: 0,
        views: 0,
        viewPeople: 0,
        clickThroughRatePct: null,
      },
    });
  }

  if (joined === "admin/catalog/products") {
    return ok(mockCatalogProducts);
  }

  if (joined === "admin/commerce/orders") {
    return ok(mockCommerceOrders);
  }

  if (joined === "admin/activity") {
    const page = Number(searchParams.get("page") ?? 1) || 1;
    const limit = Number(searchParams.get("limit") ?? 25) || 25;
    const search = (searchParams.get("search") ?? "").trim().toLowerCase();
    const action = searchParams.get("action") ?? "";
    const entityType = searchParams.get("entity_type") ?? "";
    let rows = mockAdminActivity();
    if (action) rows = rows.filter((r) => r.action === action);
    if (entityType) rows = rows.filter((r) => r.entity_type === entityType);
    if (search) {
      rows = rows.filter((r) =>
        [r.summary, r.actor_label, r.action, r.entity_type]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(search)),
      );
    }
    const start = (page - 1) * limit;
    // Envelope, not a bare array: PlatformActivityTable reads `data.data` and
    // `data.total` to drive its pager.
    return ok({
      data: rows.slice(start, start + limit),
      total: rows.length,
      page,
      limit,
    });
  }

  if (joined === "admin/commission-management/networks") {
    return ok({ data: AFFILIATE_NETWORKS });
  }

  if (joined === "admin/commission-management/brands") {
    const networkFilter = searchParams.get("networkId")?.trim() || null;
    const seen = new Set<number>();
    const data: Array<{
      id: string;
      name: string;
      merchantId: number;
      currency: string;
      partnerRates: string[];
      adminCommission: number | null;
      maxCap: number | null;
      partnerMaxCap: number | null;
      trackingLink: string;
      appDeeplink: string;
      affiliateNetworkId: string;
      affiliateNetworkName: string;
    }> = [];
    for (const o of mockOffers) {
      if (seen.has(o.merchant_id)) continue;
      const nwId = affiliateNetworkIdForOfferId(o._id);
      if (networkFilter && networkFilter !== nwId) continue;
      seen.add(o.merchant_id);
      const rawPC = o.partner_max_cap;
      const partnerMaxCapNum =
        typeof rawPC === "number"
          ? rawPC
          : rawPC != null && String(rawPC).trim() !== ""
            ? Number(rawPC)
            : NaN;
      data.push({
        id: o._id,
        name: o.offer_name_display || o.offer_name,
        merchantId: o.merchant_id,
        currency: o.currency,
        partnerRates: o.commissions ?? [],
        adminCommission: o.commission_store,
        maxCap: o.max_cap ?? null,
        partnerMaxCap: Number.isFinite(partnerMaxCapNum)
          ? partnerMaxCapNum
          : null,
        trackingLink: o.tracking_link,
        appDeeplink:
          commissionAppDeeplinkByOfferId.get(o._id) ??
          buildSuggestedAppDeeplink(
            o,
            resolveAffiliateNetworkIdForOffer(o),
            o.commission_store,
            resolveDeeplinkStoreId(o),
          ),
        affiliateNetworkId: nwId,
        affiliateNetworkName: affiliateNetworkName(nwId),
      });
      if (data.length >= 80) break;
    }
    return ok({ data });
  }

  if (path[0] === "admin" && path[1] === "market-availability") {
    return ok(mockMarketAvailabilityView());
  }

  if (path[0] === "admin" && path[1] === "app-chrome") {
    return ok(mockAppChromeView());
  }

  if (path[0] === "admin" && path[1] === "customer-inbox") {
    if (path.length === 2) {
      return mockCustomerInboxList(searchParams);
    }
    if (path.length === 3) {
      return mockCustomerInboxThread(path[2], searchParams);
    }
  }

  if (path[0] === "admin" && path[1] === "product-access") {
    if (path.length === 2) {
      return ok(mockProductAccessView());
    }
    if (path[3] === "grants" && path.length === 4) {
      const product = path[2];
      if (product !== "compare") {
        return jsonErr(404, { message: "Unknown product" });
      }
      const q = String(searchParams.get("q") ?? "")
        .trim()
        .toLowerCase();
      const grants = mockProductAccessGrants[product].filter((row) => {
        if (!q) return true;
        return (
          row.user_id.includes(q) ||
          (row.email ?? "").toLowerCase().includes(q) ||
          (row.phone ?? "").toLowerCase().includes(q)
        );
      });
      return ok({ grants });
    }
  }

  if (path[0] === "admin" && path[1] === "countries") {
    return ok({ countries: mockCountries.map((row) => ({ ...row })) });
  }

  if (path[0] === "admin" && path[1] === "home-layout") {
    const market = String(searchParams.get("market") ?? "").toUpperCase();
    if (!mockCountries.some((row) => row.iso2 === market)) {
      return jsonErr(400, {
        message:
          "Name a market. An unscoped read would hide which country this layout belongs to.",
      });
    }
    return ok(mockHomeLayoutView(market));
  }

  if (path[0] === "admin" && path[1] === "withdraw-fee-coupons") {
    const page = Math.max(1, Number(searchParams.get("page") || 1));
    const limit = Math.min(
      100,
      Math.max(1, Number(searchParams.get("limit") || 20)),
    );
    const q = String(searchParams.get("search") ?? "")
      .trim()
      .toLowerCase();
    const filtered = mockWithdrawFeeCoupons.filter((row) => {
      if (!q) return true;
      return (
        row.code.toLowerCase().includes(q) || row.name.toLowerCase().includes(q)
      );
    });
    const start = (page - 1) * limit;
    return ok({
      data: filtered.slice(start, start + limit),
      total: filtered.length,
      page,
      limit,
    });
  }

  if (path[0] === "admin" && path[1] === "access-requests") {
    if (path.length === 2) {
      return ok({ items: [] });
    }
    if (path.length === 3 && path[2] === "mine") {
      return ok({ request: null });
    }
  }

  return jsonErr(404, { message: `Mock endpoint not found: GET /${joined}` });
}

/**
 * The API's `requireInviteAdminGeoScope`
 * (apps/api/src/admin/scope/admin-geo-scope.ts), with its words, for the
 * invite and PATCH /admin/:id bodies: an unknown kind, a region scope with no
 * region and a country scope with no country are refused, never widened.
 */
function mockAdminGeoScopeFromBody(
  value: unknown,
): { scope: AdminGeoScope } | { error: string } {
  const raw = (value !== null && typeof value === "object" ? value : {}) as {
    kind?: unknown;
    regionIds?: unknown;
    countryCodes?: unknown;
  };
  const listOf = (items: unknown): string[] =>
    Array.isArray(items)
      ? items
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.trim())
          .filter(Boolean)
      : [];
  if (raw.kind === "hq") return { scope: { kind: "hq" } };
  if (raw.kind === "region") {
    const regionIds = listOf(raw.regionIds);
    return regionIds.length > 0
      ? { scope: { kind: "region", regionIds } }
      : { error: "A region scope requires at least one region" };
  }
  if (raw.kind === "country") {
    const countryCodes = listOf(raw.countryCodes);
    return countryCodes.length > 0
      ? { scope: { kind: "country", countryCodes } }
      : { error: "A country scope requires at least one ISO-2 country" };
  }
  return { error: "Invite scope must be hq, region, or country" };
}

/**
 * #5705: what the API's UpdateAdminDto refuses in `expectedRole` and
 * `expectedScope` (null or left out is no check), or null.
 */
function mockAdminExpectedFieldsProblem(
  body: Record<string, unknown>,
): string | null {
  const { expectedRole, expectedScope } = body;
  if (
    expectedRole != null &&
    (typeof expectedRole !== "string" || expectedRole.length > 64)
  ) {
    return "expectedRole must be a string of at most 64 characters";
  }
  if (expectedScope == null) return null;
  const raw = (typeof expectedScope === "object" ? expectedScope : {}) as {
    kind?: unknown;
  };
  if (raw.kind !== "hq" && raw.kind !== "region" && raw.kind !== "country") {
    return "expectedScope.kind must be one of the following values: hq, region, country";
  }
  return null;
}

/**
 * #5705: the API's check of a save made from an older read. The stored and
 * expected countries are normalized as the API's `parseAdminGeoScope` does
 * (no scope is head office, codes in upper case), then the contract's
 * `adminV2AdminUpdateConflict` decides, as it does on the server.
 */
function mockAdminUpdateConflict(
  stored: { role?: unknown; scope?: unknown },
  body: Record<string, unknown>,
): AdminV2AdminUpdateConflictCode | null {
  const normalized = (value: unknown): AdminV2AdminGeoScope => {
    const scope = parseAdminGeoScope(value);
    if (scope.kind === "region") {
      return {
        kind: "region",
        regionIds: (scope.regionIds ?? [])
          .map((id) => id.trim())
          .filter(Boolean),
      };
    }
    if (scope.kind === "country") {
      return {
        kind: "country",
        countryCodes: (scope.countryCodes ?? [])
          .map((code) => code.trim().toUpperCase())
          .filter(Boolean),
      };
    }
    return { kind: "hq" };
  };
  const { expectedRole, expectedScope } = body;
  return adminV2AdminUpdateConflict(
    { role: stored.role, scope: normalized(stored.scope) },
    {
      expectedRole: typeof expectedRole === "string" ? expectedRole : null,
      expectedScope: expectedScope == null ? null : normalized(expectedScope),
    },
  );
}

async function handleMockPOST(
  path: string[],
  joined: string,
  body: unknown,
  searchParams: URLSearchParams,
): Promise<MockApiResult> {
  const specificPageTarget = specificPageTargetFromPath(path, joined);

  // #5862 P-L4: the linked search as the admin sends it, the search in the
  // body; the same answer as the older GET below.
  if (joined === "admin/universal-search") {
    const q = (body as { q?: unknown } | null | undefined)?.q;
    return mockUniversalSearch(typeof q === "string" ? q : "", mockConversions);
  }

  if (joined === "admin/change-password") {
    const b = (body || {}) as {
      currentPassword?: unknown;
      password?: unknown;
    };
    const currentPassword = String(b.currentPassword ?? "");
    const password = String(b.password ?? "");
    if (!currentPassword || password.length < 8) {
      return jsonErr(400, {
        message:
          "Current password and a new password of at least 8 characters are required",
      });
    }
    if (currentPassword === password) {
      return jsonErr(400, {
        message: "New password must be different from the current password",
      });
    }
    if (currentPassword !== "1234" && currentPassword !== "hashed") {
      return jsonErr(400, { message: "Current password is incorrect" });
    }
    return ok({ message: "Password updated. Please sign in again." });
  }

  if (joined === "admin/mycashback-claim/request") {
    const b = (body || {}) as {
      userId?: unknown;
      channel?: unknown;
      target?: unknown;
    };
    const userId = String(b.userId ?? "").trim();
    const channel = b.channel === "phone" ? "phone" : "email";
    const raw = String(b.target ?? "").trim();
    if (!userId || !raw) {
      return jsonErr(400, { message: "userId and target are required" });
    }
    const target = channel === "email" ? raw.toLowerCase() : raw;
    const match = findMockMyCashback(channel, target);
    if (!match) {
      return ok({
        success: true,
        message:
          "If a MyCashback account matches that contact, a verification code was sent to its email. SMS is not available.",
      });
    }
    if (channel === "phone" && !String(match.email ?? "").trim()) {
      return jsonErr(400, {
        message:
          "Cannot send a phone code: this MyCashback account has no single email. Use the email channel, or the adjudication CLI for contested accounts.",
      });
    }
    mycashbackClaimOtpSessions.set(
      `${userId}|${channel}|${target}`,
      Date.now() + 10 * 60 * 1000,
    );
    const hint =
      channel === "email"
        ? `${target.slice(0, 1)}***@${target.split("@")[1] ?? ""}`
        : `${String(match.email).slice(0, 1)}***@${String(match.email).split("@")[1] ?? ""}`;
    return ok({
      success: true,
      message:
        channel === "phone"
          ? `Verification code sent to the email on that MyCashback account (${hint}). SMS is not available.`
          : `Verification code sent to ${hint}.`,
    });
  }

  if (joined === "admin/mycashback-claim/verify") {
    const b = (body || {}) as {
      userId?: unknown;
      channel?: unknown;
      target?: unknown;
      code?: unknown;
    };
    const userId = String(b.userId ?? "").trim();
    const channel = b.channel === "phone" ? "phone" : "email";
    const raw = String(b.target ?? "").trim();
    const code = String(b.code ?? "").trim();
    const target = channel === "email" ? raw.toLowerCase() : raw;
    const expires = mycashbackClaimOtpSessions.get(
      `${userId}|${channel}|${target}`,
    );
    if (!expires || expires < Date.now()) {
      return jsonErr(400, { message: "No active code. Request a new one." });
    }
    if (code !== MOCK_USER_CONTACT_OTP) {
      return jsonErr(400, { message: "Invalid code" });
    }
    const match = findMockMyCashback(channel, target);
    mycashbackClaimOtpSessions.delete(`${userId}|${channel}|${target}`);
    if (!match?._id) {
      return jsonErr(404, {
        message: "No MyCashback account matches that contact.",
      });
    }
    const mcbId = String(match._id);
    const owner = mockMyCashbackOwners.get(mcbId);
    if (owner === userId) {
      return ok({
        success: true,
        linked: [],
        conflicted: [],
        alreadyLinked: [mcbId],
      });
    }
    if (owner) {
      return ok({
        success: true,
        linked: [],
        conflicted: [mcbId],
        alreadyLinked: [],
      });
    }
    mockMyCashbackOwners.set(mcbId, userId);
    match.hasLinkedGoGoCashUser = true;
    withdrawDetailUserEdits[userId] = {
      ...withdrawDetailUserEdits[userId],
      hasLinkedMyCashback: true,
    };
    return ok({
      success: true,
      linked: [mcbId],
      conflicted: [],
      alreadyLinked: [],
    });
  }

  // Customer inbox writes: link, send (idempotent on client_request_id),
  // close, read.
  if (path[0] === "admin" && path[1] === "customer-inbox") {
    const inboxHit = mockCustomerInboxWrite(path, body);
    if (inboxHit) return inboxHit;
  }

  // Notification inbox read-state. Shared across admins, exactly as the real API
  // behaves, so a module-level Set is the correct model rather than per-session.
  if (
    path[0] === "admin" &&
    path[1] === "product-access" &&
    path[3] === "grants" &&
    path.length === 4
  ) {
    const product = path[2];
    if (product !== "compare") {
      return jsonErr(404, { message: "Unknown product" });
    }
    const userId = String(
      (body as { user_id?: unknown } | null)?.user_id ?? "",
    ).trim();
    if (!/^[a-f0-9]{24}$/i.test(userId)) {
      return jsonErr(400, { message: "Bad user id" });
    }
    if (
      !mockProductAccessGrants[product].some(
        (row) => row.user_id === userId.toLowerCase(),
      )
    ) {
      mockProductAccessGrants[product].push({
        user_id: userId.toLowerCase(),
        email: null,
        phone: null,
        granted_by: "mock-operator",
        granted_at: new Date().toISOString(),
      });
    }
    return ok({ product, user_id: userId.toLowerCase() });
  }

  if (path[0] === "admin" && path[1] === "withdraw-fee-coupons") {
    const b = (body ?? {}) as Record<string, unknown>;
    const code = String(b.code ?? "")
      .trim()
      .toUpperCase();
    if (!/^[A-Z0-9]{3,32}$/.test(code)) {
      return jsonErr(400, { message: "code must be alphanumeric" });
    }
    if (mockWithdrawFeeCoupons.some((row) => row.code === code)) {
      return jsonErr(409, { message: `Coupon code ${code} already exists` });
    }
    const discountMode = String(b.discount_mode ?? "fixed");
    if (
      discountMode !== "fixed" &&
      discountMode !== "percent" &&
      discountMode !== "waive"
    ) {
      return jsonErr(400, { message: "Bad discount_mode" });
    }
    const usage = Number(b.usage_per_user ?? 1);
    if (!Number.isInteger(usage) || usage < 1 || usage > 1000) {
      return jsonErr(400, { message: "usage_per_user must be 1–1000" });
    }
    const created: MockWithdrawFeeCoupon = {
      _id: `wfc-mock-${mockWithdrawFeeCouponSeq++}`,
      code,
      name: String(b.name ?? code).trim() || code,
      discount_mode: discountMode,
      discount_value:
        discountMode === "waive" ? 0 : Number(b.discount_value ?? 0),
      currency: "THB",
      start_at: String(b.start_at ?? new Date().toISOString()),
      end_at: String(
        b.end_at ?? new Date(Date.now() + 30 * 86400000).toISOString(),
      ),
      disabled: Boolean(b.disabled),
      quantity: b.unlimited_quantity === false ? Number(b.quantity) : undefined,
      quantity_used: 0,
      unlimited_quantity: b.unlimited_quantity !== false,
      usage_per_user: usage,
    };
    mockWithdrawFeeCoupons = [created, ...mockWithdrawFeeCoupons];
    return ok(created);
  }

  if (joined === "admin/notifications/read") {
    const b = body as { keys?: unknown } | null;
    const keys = Array.isArray(b?.keys) ? b.keys : [];
    let marked = 0;
    for (const key of keys) {
      if (typeof key !== "string") continue;
      if (!/^[wo]:[0-9a-zA-Z_-]{1,64}$/.test(key)) continue;
      if (!mockReadNotificationKeys.has(key)) {
        mockReadNotificationKeys.add(key);
        marked += 1;
      }
    }
    return ok({ marked });
  }
  if (joined === "admin/notifications/read-all") {
    const { items } = buildMockAdminNotificationInbox("unread", 200);
    let marked = 0;
    for (const item of items) {
      if (!mockReadNotificationKeys.has(item.key)) {
        mockReadNotificationKeys.add(item.key);
        marked += 1;
      }
    }
    return ok({ marked });
  }
  // Mirrors POST /admin/create-category (PolicyTable's "New category" flow).
  if (joined === "admin/create-category") {
    const b = body as { data?: { name?: string }; name?: string } | null;
    const name = (b?.data?.name ?? b?.name ?? "").trim();
    if (!name) return jsonErr(400, { message: "name is required" });
    const now = new Date().toISOString();
    const created = {
      _id: `cat_${Date.now()}`,
      name,
      image: "",
      banner: "",
      createdAt: now,
      updatedAt: now,
    };
    createdCategories.push(created);
    return ok(created);
  }
  if (joined === "admin/countries") {
    const payload = (body ?? {}) as Record<string, unknown>;
    const iso2 = String(payload.iso2 ?? "")
      .trim()
      .toUpperCase();
    if (!/^[A-Z]{2}$/.test(iso2)) {
      return jsonErr(400, {
        message: "iso2 must be a two-letter country code",
      });
    }
    if (mockCountries.some((row) => row.iso2 === iso2)) {
      return jsonErr(409, {
        message: "A country with this ISO-2 already exists.",
      });
    }
    mockCountries.push({
      iso2,
      name: String(payload.name ?? "").trim() || iso2,
      timezone: String(payload.timezone ?? "").trim() || "Asia/Bangkok",
      locale_ids: Array.isArray(payload.locale_ids)
        ? (payload.locale_ids as CountryRecord["locale_ids"])
        : ["en"],
      payout_rails: Array.isArray(payload.payout_rails)
        ? (payload.payout_rails as CountryRecord["payout_rails"])
        : ["crypto"],
      fee_lane: payload.fee_lane === "THB" ? "THB" : "USD",
    });
    return ok({ countries: mockCountries.map((row) => ({ ...row })) });
  }

  if (joined === "admin/login") {
    const b = body as { email?: string; password?: string };
    const password = b?.password ?? "";
    if (password !== "1234") {
      return jsonErr(401, { message: "Invalid credentials" });
    }
    if (!isMockAdminPasswordAllowed()) {
      return jsonErr(401, { message: "Invalid credentials" });
    }
    const email = (b?.email ?? "").trim().toLowerCase();
    const admin =
      mockAdminUsers.find((u) => u.email.toLowerCase() === email) ??
      mockAdminUsers[0];
    return ok({
      _id: admin._id,
      username: admin.username,
      email: admin.email,
      password: "hashed",
      createdAt: admin.createdAt,
      updatedAt: admin.updatedAt,
      __v: 0,
      role: admin.role,
      scope: admin.scope ?? { kind: "hq" },
      countrySet: admin.countrySet ?? "all",
      token: DEFAULT_MOCK_ACCESS_TOKEN,
    });
  }

  if (joined === "admin/register") {
    const b = body as { name?: string; email?: string };
    return ok({
      id: "a_new",
      name: b.name,
      email: b.email,
      message: "User registered successfully",
    });
  }

  if (
    path[0] === "point" &&
    path[1] === "admin-quest" &&
    path[2] &&
    path[3] === "revisions"
  ) {
    if (!mockQuestRevisionWorkflowEnabled()) {
      return jsonErr(503, {
        code: "QUEST_REVISION_WORKFLOW_DISABLED",
        message: "Quest revision workflow is disabled.",
      });
    }
    const source = mockQuestStore.find((quest) => quest._id === path[2]);
    if (!source) return jsonErr(404, { message: "Quest not found" });
    if (source.publication_status === "draft") {
      return jsonErr(400, {
        message:
          "Create a revision from a published or legacy quest, not a draft.",
      });
    }
    const input = (body ?? {}) as Record<string, unknown>;
    const requestKey = String(input.request_key ?? "").trim();
    const startDate = String(input.start_date ?? "");
    const endDate = String(input.end_date ?? "");
    const reason = String(input.reason ?? "").trim();
    const signature = JSON.stringify({
      source: source._id,
      expected_campaign_revision: Number(input.expected_campaign_revision ?? 0),
      expected_config_revision: Number(input.expected_config_revision ?? 0),
      start_date: startDate,
      end_date: endDate,
      reason,
    });
    const replay = mockQuestRevisionCommands.get(requestKey);
    if (replay) {
      if (replay.signature !== signature) {
        return jsonErr(409, {
          message:
            "request_key was already used for a different quest revision",
        });
      }
      const replayQuest = mockQuestStore.find(
        (quest) => quest._id === replay.questId,
      );
      if (!replayQuest) {
        return jsonErr(409, {
          message: "Quest revision creation lost its idempotency fence",
        });
      }
      return ok({
        quest: replayQuest,
        revision_workflow: mockQuestRevisionWorkflow(replayQuest),
        warnings: [],
        blocked_decisions: replayQuest.blocked_decisions ?? [],
      });
    }
    if (
      Number(input.expected_campaign_revision ?? 0) !==
        Number(source.campaign_revision ?? 0) ||
      Number(input.expected_config_revision ?? 0) !==
        Number(source.config_revision ?? 0)
    ) {
      return jsonErr(409, {
        code: "QUEST_CONFIG_REVISION_CONFLICT",
        message: "Quest changed. Reload and try again.",
      });
    }
    const startTime = new Date(startDate).getTime();
    const endTime = new Date(endDate).getTime();
    if (
      !Number.isFinite(startTime) ||
      !Number.isFinite(endTime) ||
      startTime <= Date.now() ||
      endTime <= startTime
    ) {
      return jsonErr(400, {
        message: "Quest revision requires a valid future, non-empty window.",
      });
    }
    if (reason.length < 4 || reason.length > 500 || requestKey.length < 8) {
      return jsonErr(400, { message: "Invalid quest revision request." });
    }
    const blockedDecisions =
      (source.reward_model ?? "legacy_v1") === "legacy_v1"
        ? ["legacy_points_threshold_semantics"]
        : [];
    const clonedTasks =
      source.tasks.length > 0
        ? source.tasks
            .filter((task) => task.enabled !== false)
            .map((task) => ({ ...task }))
        : (mockOffers as MockOffer[])
            .filter(
              (offer) =>
                offer.disabled !== true && Number(offer.extra_point ?? 0) > 1,
            )
            .map((offer, index) =>
              mockQuestTaskFromOffer(offer, Number(offer.extra_point), index),
            );
    const revisionId = `q_revision_${requestKey
      .replace(/[^A-Za-z0-9]/g, "")
      .slice(-32)}`;
    const nextRevisionNumber =
      Math.max(
        Number(source.revision_number ?? 0),
        ...mockQuestStore
          .filter((quest) => quest.revision_of === source._id)
          .map((quest) => Number(quest.revision_number ?? 0)),
      ) + 1;
    const revision: MockQuest = {
      ...source,
      _id: revisionId,
      revision_of: source._id,
      revision_number: nextRevisionNumber,
      revision_reason: reason,
      publication_status: "draft",
      blocked_decisions: blockedDecisions,
      campaign_revision: 0,
      config_revision: 0,
      reward_model: "task_v2",
      status: "scheduled",
      reward_status: false,
      start_date: new Date(startTime).toISOString(),
      end_date: new Date(endTime).toISOString(),
      tasks: clonedTasks,
      rewards: source.rewards.map((reward) => ({ ...reward })),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      __v: 0,
    };
    mockQuestStore.unshift(revision);
    mockQuestRevisionCommands.set(requestKey, {
      signature,
      questId: revision._id,
    });
    return ok({
      quest: revision,
      revision_workflow: mockQuestRevisionWorkflow(revision),
      warnings: blockedDecisions.length
        ? [
            {
              code: "LEGACY_POINTS_THRESHOLD_NOT_MATERIALIZED",
              message:
                "The legacy 300-point bonus was not copied because its future business semantics are unconfirmed.",
            },
          ]
        : [],
      blocked_decisions: blockedDecisions,
    });
  }

  if (
    path[0] === "point" &&
    path[1] === "admin-quest" &&
    path[2] &&
    path[3] === "publish"
  ) {
    if (!mockQuestRevisionWorkflowEnabled()) {
      return jsonErr(503, {
        code: "QUEST_REVISION_WORKFLOW_DISABLED",
        message: "Quest revision workflow is disabled.",
      });
    }
    return jsonErr(503, {
      code: "QUEST_REVISION_PUBLISH_NOT_READY",
      message:
        "Quest revision publication is disabled until the publication lock rollout is accepted.",
    });
  }

  if (joined === "point/create-quest") {
    const id = mockBodyField(body, "_id");
    if (!id && mockQuestRevisionWorkflowEnabled()) {
      return jsonErr(409, {
        code: "QUEST_DIRECT_CREATE_DISABLED",
        message:
          "Direct Quest creation is disabled while revision workflow is enabled. Create a future revision from an existing Quest.",
      });
    }
    const existing = id ? mockQuestStore.find((q) => q._id === id) : undefined;
    const now = new Date().toISOString();
    const quest: MockQuest = existing ?? {
      _id: `q_${Date.now()}`,
      status: "open",
      reward_status: false,
      reward_distribution_mode: "campaign_end",
      reward_distribution_delay_days: 0,
      reward_distribution_scheduled_at: null,
      start_date: "",
      end_date: "",
      facebook_page: "",
      facebook_post: "",
      line: "",
      banner_en: "",
      banner_th: "",
      sub_banner_en: "",
      sub_banner_th: "",
      createdAt: now,
      updatedAt: now,
      __v: 0,
      tasks: [],
      rewards: [],
    };

    quest.start_date = mockBodyField(body, "start_date") || quest.start_date;
    quest.end_date = mockBodyField(body, "end_date") || quest.end_date;
    if (!existing) {
      quest.status = deriveQuestStatus(quest.start_date, quest.end_date);
    }
    quest.facebook_page = mockBodyField(body, "facebook_page");
    quest.facebook_post = mockBodyField(body, "facebook_post");
    quest.line = mockBodyField(body, "line");
    quest.banner_en = quest.banner_en ?? "";
    quest.banner_th = quest.banner_th ?? "";
    quest.sub_banner_en = quest.sub_banner_en ?? "";
    quest.sub_banner_th = quest.sub_banner_th ?? "";
    quest.reward_distribution_scheduled_at = rewardDistributionScheduledAt(
      quest,
      quest.reward_distribution_mode,
      quest.reward_distribution_delay_days,
    );
    quest.updatedAt = now;

    if (!existing) mockQuestStore.unshift(quest);
    return ok(quest);
  }

  if (joined === "admin/list-mycashback-users") {
    const b = body as {
      page?: number;
      limit?: number;
      search?: string;
      sort?: string;
      status?: string;
      banned?: string;
    };
    const page = Math.max(1, Number(b.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(b.limit) || 12));
    const search = String(b.search ?? "")
      .trim()
      .toLowerCase();
    let filtered = mockMyCashback;
    if (search) {
      filtered = mockMyCashback.filter((u) => {
        const hay = [
          u._id,
          u.email,
          u.phoneNumber,
          u.buyerId,
          u.publisherId,
          u.firstName,
          u.lastName,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        return hay.includes(search);
      });
    }
    filtered = filterMyCashbackByStatus(filtered, String(b.status ?? ""));
    filtered = filterMyCashbackByBanned(filtered, String(b.banned ?? ""));
    filtered = sortMyCashback(filtered, (b.sort as MyCashbackSort) || "newest");
    return ok({
      status: "success",
      message: "ok",
      ...paginate(filtered, page, limit),
    });
  }

  if (path[0] === "withdraw" && path[1] === "list-check-admin") {
    const segment = path[2]?.trim() || "u1";
    const userId = resolveWithdrawRouteSegmentToUserId(segment);
    return ok(mockWithdrawDetailForUser(userId));
  }

  if (path[0] === "withdraw" && path[1] === "update-withdraw-user") {
    const b = body as Record<string, unknown>;
    const userId = String(b.userId ?? "").trim();
    if (!userId) {
      return jsonErr(400, { message: "userId is required" });
    }
    const currentUser = buildWithdrawDetailUser(userId) as {
      email?: string;
      emails?: string[];
    };
    const currentEmails = new Set(
      (Array.isArray(currentUser.emails) && currentUser.emails.length > 0
        ? currentUser.emails
        : currentUser.email
          ? [currentUser.email]
          : []
      )
        .map((x) => String(x).trim().toLowerCase())
        .filter(Boolean),
    );
    const requestedEmails = Array.isArray(b.emails)
      ? (b.emails as unknown[])
          .map((x) => String(x).trim().toLowerCase())
          .filter(Boolean)
      : typeof b.email === "string"
        ? b.email.trim()
          ? [b.email.trim().toLowerCase()]
          : []
        : null;
    if (
      requestedEmails !== null &&
      requestedEmails.some((email) => !currentEmails.has(email))
    ) {
      return jsonErr(400, {
        code: "ADMIN_EMAIL_SAVE_DISABLED",
        message:
          "Adding or changing a member email from admin is disabled (#6335). You can clear an email or edit other profile fields.",
      });
    }
    const patch: WithdrawDetailUserPatch = {
      ...withdrawDetailUserEdits[userId],
    };
    if (Array.isArray(b.emails)) {
      const list = (b.emails as unknown[])
        .map((x) => String(x).trim())
        .filter(Boolean);
      patch.emails = list;
      patch.email = list[0] ?? "";
    } else if (typeof b.email === "string") {
      const t = b.email.trim();
      patch.email = t;
      patch.emails = t ? [t] : [];
    }
    if (Array.isArray(b.mobiles)) {
      const list = (b.mobiles as unknown[])
        .map((x) => String(x).trim())
        .filter(Boolean);
      patch.mobiles = list;
      patch.mobile = list[0] ?? "";
    } else if (typeof b.mobile === "string") {
      const t = b.mobile.trim();
      patch.mobile = t;
      patch.mobiles = t ? [t] : [];
    }
    // As the API does (#5314): `fullName` is stored as the username, and a
    // blank one leaves the username as it is.
    const username = typeof b.fullName === "string" ? b.fullName.trim() : "";
    if (username) patch.username = username;
    if (typeof b.gender === "string") patch.gender = b.gender.trim();
    if (typeof b.birthdate === "string") patch.birthdate = b.birthdate.trim();
    if (typeof b.wallet === "string") patch.wallet = b.wallet.trim();
    if (typeof b.gogopassActive === "boolean")
      patch.gogopassActive = b.gogopassActive;
    withdrawDetailUserEdits[userId] = patch;
    return ok({
      success: true,
      message: "User profile updated",
      user: buildWithdrawDetailUser(userId),
    });
  }

  if (path[0] === "withdraw" && path[1] === "send-user-contact-otp") {
    const b = body as Record<string, unknown>;
    const userId = String(b.userId ?? "").trim();
    const channel = b.channel === "mobile" ? "mobile" : "email";
    const raw = String(b.target ?? "").trim();
    if (!userId || !raw) {
      return jsonErr(400, { message: "userId and target are required" });
    }
    const target = channel === "email" ? raw.toLowerCase() : raw;
    if (channel === "email") {
      return jsonErr(400, {
        code: "ADMIN_EMAIL_SAVE_DISABLED",
        message:
          "Adding or changing a member email from admin is disabled (#6335). You can clear an email or edit other profile fields.",
      });
    } else if (raw.replace(/\D/g, "").length < 8) {
      return jsonErr(400, {
        message: "Enter a valid phone number (at least 8 digits)",
      });
    }
    const key = userContactOtpKey(userId, channel, target);
    userContactOtpSessions.set(key, Date.now() + 10 * 60 * 1000);
    return ok({
      success: true,
      message: "OTP sent",
      demoCode: MOCK_USER_CONTACT_OTP,
    });
  }

  if (path[0] === "withdraw" && path[1] === "verify-user-contact-otp") {
    const b = body as Record<string, unknown>;
    const userId = String(b.userId ?? "").trim();
    const channel = b.channel === "mobile" ? "mobile" : "email";
    const raw = String(b.target ?? "").trim();
    const otp = String(b.otp ?? "").trim();
    if (!userId || !raw || !otp) {
      return jsonErr(400, { message: "userId, target, and otp are required" });
    }
    const target = channel === "email" ? raw.toLowerCase() : raw;
    const key = userContactOtpKey(userId, channel, target);
    const exp = userContactOtpSessions.get(key);
    if (!exp || exp < Date.now()) {
      return jsonErr(400, { message: "No active OTP. Click Send OTP first." });
    }
    if (otp !== MOCK_USER_CONTACT_OTP) {
      return jsonErr(400, { message: "Invalid OTP" });
    }
    userContactOtpSessions.delete(key);
    return ok({ success: true, verified: true });
  }

  if (path[0] === "withdraw" && path[1] === "check-my-cashback-admin") {
    return ok(mockMCBDetail);
  }

  // "GoGoCash withdrawable" tile on the withdraw detail page. Static like its
  // MyCashBack sibling above; a real number matters only in that the tile must
  // not read "Unavailable" for every user in mock mode.
  if (path[0] === "withdraw" && path[1] === "check-admin") {
    return ok({ netAmountTHB: 1250.75 });
  }

  if (path[0] === "withdraw" && path[1] === "distribute-quest-rank") {
    const b = (body && typeof body === "object" ? body : {}) as {
      quest_id?: string;
      rank?: number;
      user?: string;
      expected_amount?: number;
      expected_currency?: string;
    };
    const questId = String(b.quest_id ?? "").trim();
    const userId = String(b.user ?? "").trim();
    const rank = Number(b.rank);
    const amount = Number(b.expected_amount);
    if (!questId || !userId || !Number.isSafeInteger(rank) || rank < 1) {
      return jsonErr(400, { message: "Invalid request" });
    }
    const quest = mockQuestStore.find((item) => item._id === questId);
    if (!quest) return jsonErr(404, { message: "Quest not found" });
    const now = Date.now();
    const end = new Date(quest.end_date).getTime();
    if (!Number.isFinite(end) || now <= end) {
      return jsonErr(409, {
        code: "QUEST_WINNERS_NOT_FINAL",
        message: "This round is still running, so ranks can still change.",
      });
    }
    const scheduled = quest.reward_distribution_scheduled_at
      ? new Date(quest.reward_distribution_scheduled_at).getTime()
      : NaN;
    const delayDays =
      typeof quest.reward_distribution_delay_days === "number"
        ? quest.reward_distribution_delay_days
        : 7;
    const opensAt = Number.isFinite(scheduled)
      ? scheduled
      : end + delayDays * 86_400_000;
    if (now < opensAt) {
      return jsonErr(409, {
        code: "QUEST_WINNERS_NOT_FINAL",
        message: "This round is still settling late approvals.",
      });
    }
    const rewards = [...quest.rewards].sort((a, b) => a.rank - b.rank);
    const configured = rewards.find((item) => item.rank === rank);
    const currency = String(b.expected_currency ?? "THB")
      .trim()
      .toUpperCase();
    if (
      !configured ||
      Number(configured.reward) !== amount ||
      String(configured.currency ?? "THB").toUpperCase() !== currency
    ) {
      return jsonErr(409, {
        code: "QUEST_REWARD_MISMATCH",
        message:
          "The prize on that rank no longer matches the amount reviewed.",
      });
    }
    const boardUser = mockMyCashback[rank - 1];
    if (!boardUser || boardUser._id !== userId) {
      return jsonErr(409, {
        code: "QUEST_RANK_HOLDER_CHANGED",
        message:
          "That rank now belongs to a different member. Reload the list.",
      });
    }
    const rankPrefix = `${questId}:${rank}:`;
    for (const existing of mockQuestRankPayouts) {
      if (!existing.startsWith(rankPrefix)) continue;
      if (existing === `${rankPrefix}${userId}`) {
        return ok({
          conversion_id: Date.now(),
          offer_name: "reward_conversion_quest",
          conversion_status: "approved",
          quest_synthetic_reward: true,
          payout: amount,
          currency,
          user_id: userId,
          adv_sub3: questId,
          adv_sub5: String(rank),
        });
      }
      return jsonErr(409, {
        code: "QUEST_RANK_ALREADY_PAID",
        message:
          "This rank already has a prize conversion that does not match.",
      });
    }
    const payoutKey = `${questId}:${rank}:${userId}`;
    mockQuestRankPayouts.add(payoutKey);
    return ok({
      conversion_id: Date.now(),
      offer_name: "reward_conversion_quest",
      conversion_status: "approved",
      quest_synthetic_reward: true,
      payout: amount,
      currency: String(b.expected_currency ?? "THB"),
      user_id: userId,
      adv_sub3: questId,
      adv_sub5: String(rank),
    });
  }

  if (path[0] === "withdraw" && path[1] === "create-conversion-reward") {
    const b = (body && typeof body === "object" ? body : {}) as {
      reward_type?: string;
      reward_amount?: number | string;
      reward_currency?: string;
      user?: string;
      reward_kind?: unknown;
      reason?: unknown;
      reference?: unknown;
      not_for_order?: unknown;
      order_partner?: unknown;
      order_shop_offer_id?: unknown;
      order_number?: unknown;
    };
    const userInput = String(b.user ?? "").trim();
    const rewardType = String(b.reward_type ?? "").trim();
    if (!userInput || !rewardType) {
      return jsonErr(400, { message: "Invalid request" });
    }
    let mobileLookup = userInput;
    if (!userInput.includes("@") && userInput.startsWith("0")) {
      mobileLookup = `+66${userInput.slice(1)}`;
    }
    const found = mockUsers.find(
      (u) =>
        u.email === userInput ||
        u.mobile === userInput ||
        u.mobile === mobileLookup,
    );
    if (!found) {
      return jsonErr(400, { message: "User not found" });
    }
    const currency = String(b.reward_currency ?? "THB")
      .trim()
      .toUpperCase();
    if (currency !== "THB" && currency !== "USD") {
      return jsonErr(400, { message: "Invalid currency" });
    }
    // #4179: the API's checks of the not-for-an-order mark, with its words.
    const notForOrderProblem = adminV2CompensationNotForOrderProblem(b);
    if (notForOrderProblem) return jsonErr(400, notForOrderProblem);
    const rewardKind =
      typeof b.reward_kind === "string"
        ? b.reward_kind.trim().toLowerCase()
        : "";
    if (rewardKind === "compensation" && b.not_for_order !== true) {
      return jsonErr(400, {
        code: "COMPENSATION_FROM_MEMBER_WALLET",
        message: `${ADMIN_V2_REWARD_COMPENSATION_MESSAGE} Nothing was credited.`,
      });
    }
    if (rewardKind === "compensation") {
      // As the API with its reward record switch on: the record, with the
      // mark and the ticket (the check above proved `reference` is one).
      return ok({
        record: "wallet_adjustment",
        _id: `mock-reward-${Date.now()}`,
        user_id: found._id,
        type: "credit",
        amount: Number(b.reward_amount) || 0,
        currency,
        reason: typeof b.reason === "string" ? b.reason.trim() : rewardType,
        reward_kind: "compensation",
        reference: String(b.reference).trim(),
        not_for_order: true,
      });
    }
    return ok({
      conversion_id: Date.now(),
      offer_name: "reward_conversion_quest",
      currency,
      payout: Number(b.reward_amount) || 0,
    });
  }

  if (path[0] === "point" && path[1] === "admin-create-point") {
    const b = (body && typeof body === "object" ? body : {}) as {
      point_name?: string;
      point_amount?: number | string;
      user?: string;
    };
    const userInput = String(b.user ?? "").trim();
    const pointName = String(b.point_name ?? "").trim();
    if (!userInput || !pointName) {
      return jsonErr(400, { message: "Invalid request" });
    }
    let mobileLookup = userInput;
    if (!userInput.includes("@") && userInput.startsWith("0")) {
      mobileLookup = `+66${userInput.slice(1)}`;
    }
    const found = mockUsers.find(
      (u) =>
        u.email === userInput ||
        u.mobile === userInput ||
        u.mobile === mobileLookup,
    );
    if (!found) {
      return jsonErr(400, { message: "User not found" });
    }
    return ok({
      point_id: Date.now(),
      point_name: pointName,
      point: Number(b.point_amount) || 0,
      user_id: found._id,
    });
  }

  if (joined === "admin/getConversionInWithdraw") {
    return ok({
      status: "success",
      message: "ok",
      data: { page: 1, limit: 10, count: 0, nextPage: null, data: [] },
    });
  }

  // Artwork upload. The mock has no object store, so it hands back a stable
  // absolute placeholder URL — enough for the admin form to store a real string
  // on imageDesktop/imageMobile instead of silently dropping the file.
  if (joined === "admin/app-open-popups/media") {
    return ok({
      url: `https://mock.gogocash.local/app-open-popups/${Date.now()}-${cryptoRandomBase36(7)}.png`,
    });
  }

  if (
    joined === "admin/banner-home" ||
    joined === "admin/banner-home-small" ||
    specificPageTarget != null
  ) {
    if (joined === "admin/banner-home") {
      const bannerMarket = (searchParams.get("market") ?? "")
        .trim()
        .toUpperCase();
      if (
        bannerMarket &&
        !(SEEDED_COUNTRY_CODES as readonly string[]).includes(bannerMarket)
      ) {
        return jsonErr(400, {
          message: "market must be TH or a registered country",
        });
      }
      if (bannerMarket && bannerMarket !== "TH") {
        return ok({ message: "Update banner home success" });
      }
    }
    let specificPageWriteTarget: Record<string, unknown> | null = null;
    if (specificPageTarget) {
      const parsed = mockCmsMarket(searchParams);
      if (parsed.kind === "invalid") {
        return jsonErr(400, {
          message: "market must be TH or a registered country",
        });
      }
      if (parsed.kind === "named") {
        const overlayKey = `${specificPageTarget}:${parsed.code}`;
        mockSpecificPageBannerOverlays[overlayKey] ??= {
          target: specificPageTarget,
        };
        specificPageWriteTarget = mockSpecificPageBannerOverlays[overlayKey];
      } else {
        specificPageWriteTarget = mockSpecificPageBanners[specificPageTarget];
      }
    }
    const target =
      joined === "admin/banner-home"
        ? mockBanner
        : joined === "admin/banner-home-small"
          ? mockBannerHomeSmall
          : specificPageWriteTarget!;
    const raw = (body && typeof body === "object" ? body : {}) as Record<
      string,
      unknown
    >;

    const readBodyField = (key: string): unknown => {
      if (
        typeof body === "object" &&
        body !== null &&
        "get" in body &&
        typeof (body as { get: (name: string) => unknown }).get === "function"
      ) {
        const value = (body as { get: (name: string) => unknown }).get(key);
        if (value !== null) return value;
        return undefined;
      }

      return raw[key];
    };

    const readBodyBoolean = (key: string): boolean | undefined => {
      const value = readBodyField(key);
      if (typeof value === "boolean") return value;
      if (typeof value === "string") {
        const trimmed = value.trim().toLowerCase();
        if (trimmed === "true") return true;
        if (trimmed === "false") return false;
      }
      return undefined;
    };

    const isUploadBlob = (value: unknown): value is Blob | File =>
      (typeof Blob !== "undefined" && value instanceof Blob) ||
      (typeof File !== "undefined" && value instanceof File);

    const mockDriveIdFromUpload = (key: string, file: Blob | File): string => {
      const name =
        typeof File !== "undefined" && file instanceof File
          ? file.name
          : "upload";
      const safeName = name.replace(/[^a-zA-Z0-9._-]/g, "_") || "upload";
      return `mock-drive-${key}-${Date.now()}-${safeName}`;
    };

    for (let i = 1; i <= 5; i++) {
      const lk = `link_${i}`;
      const linkValue = readBodyField(lk);
      if (typeof linkValue === "string") {
        (target as Record<string, unknown>)[lk] = linkValue;
      }
      // #1412 follow-up — mock mode dropped the destination discriminator, so a
      // slot saved as an in-app destination read back as a pasted link and the
      // editor looked broken even when the real API was behaving.
      const linkKindKey = `link_kind_${i}`;
      const linkKindValue = readBodyField(linkKindKey);
      if (typeof linkKindValue === "string") {
        (target as Record<string, unknown>)[linkKindKey] =
          linkKindValue === "app" ? "app" : "external";
      }
      const clearImageKey = `clear_image_${i}`;
      const clearImageValue = readBodyBoolean(clearImageKey);
      const ik = `image_${i}`;
      const imageValue = readBodyField(ik);
      if (clearImageValue) {
        (target as Record<string, unknown>)[ik] = null;
      } else if (isUploadBlob(imageValue)) {
        (target as Record<string, unknown>)[ik] = mockDriveIdFromUpload(
          ik,
          imageValue,
        );
      } else if (typeof imageValue === "string") {
        const s = imageValue.trim();
        (target as Record<string, unknown>)[ik] = s.length > 0 ? s : null;
      }
      const enabledKey = `enabled_${i}`;
      const enabledValue = readBodyBoolean(enabledKey);
      if (enabledValue !== undefined) {
        (target as Record<string, unknown>)[enabledKey] = enabledValue;
      }
      const startDateKey = `start_date_${i}`;
      const startDateValue = readBodyField(startDateKey);
      if (typeof startDateValue === "string") {
        (target as Record<string, unknown>)[startDateKey] = startDateValue;
      }
      const endDateKey = `end_date_${i}`;
      const endDateValue = readBodyField(endDateKey);
      if (typeof endDateValue === "string") {
        (target as Record<string, unknown>)[endDateKey] = endDateValue;
      }
    }
    return ok({ success: true, message: "Banner updated", ...target });
  }

  if (joined === "offer") {
    const b = body as Record<string, unknown>;
    const brandName = String(b.brand_name ?? "").trim();
    if (brandName) {
      const trackingLink = String(
        b.affiliate_tracking_link ?? b.tracking_link ?? "",
      ).trim();
      if (!trackingLink) {
        return jsonErr(400, { message: "affiliate_tracking_link is required" });
      }
      let networkId = String(b.affiliate_network_id ?? "involve_asia").trim();
      if (!AFFILIATE_NETWORKS.some((n) => n.id === networkId)) {
        networkId = "involve_asia";
      }
      let storeId = String(b.deeplink_store_id ?? "global").trim();
      if (!isValidDeeplinkStoreId(storeId)) storeId = "global";
      const rawLookup = String(b.lookup_value ?? "").trim();
      const lookup =
        rawLookup
          .replace(/[^\w-]/g, "_")
          .replace(/_+/g, "_")
          .replace(/^_|_$/g, "")
          .toLowerCase() || `brand_${Date.now()}`;
      const countries = String(b.countries ?? "Thailand").trim() || "Thailand";
      const currency = String(b.currency ?? "THB").trim() || "THB";
      const description =
        String(b.description ?? "").trim() ||
        `Created from affiliate feed. Network: ${affiliateNetworkName(networkId)}.`;
      const entryMode = String(b.commission_entry_mode ?? "manual").trim();
      let commissionStore: number | null = null;
      if (entryMode !== "auto") {
        if (
          typeof b.commission_store === "number" &&
          !Number.isNaN(b.commission_store)
        ) {
          commissionStore = b.commission_store;
        } else if (
          typeof b.commission_store === "string" &&
          b.commission_store.trim()
        ) {
          const n = parseFloat(b.commission_store);
          commissionStore = Number.isNaN(n) ? null : n;
        }
      }
      const parseBool = (v: unknown, fallback: boolean): boolean => {
        if (typeof v === "boolean") return v;
        if (typeof v === "string") {
          const s = v.trim().toLowerCase();
          if (s === "true") return true;
          if (s === "false") return false;
        }
        return fallback;
      };

      // The API creates every programme switched off, without extra store
      // (#3825), whatever the request asks for.
      const allProductTypes = parseBool(b.all_product_types, true);

      let productTypesParsed: ReturnType<typeof normalizeOfferProductTypes> =
        [];
      if (typeof b.product_types === "string" && b.product_types.trim()) {
        try {
          productTypesParsed = normalizeOfferProductTypes(
            JSON.parse(b.product_types) as unknown,
          );
        } catch {
          productTypesParsed = [];
        }
      }

      let maxCap: number | null = null;
      if (typeof b.max_cap === "number" && !Number.isNaN(b.max_cap)) {
        maxCap = b.max_cap;
      } else if (typeof b.max_cap === "string" && b.max_cap.trim()) {
        const n = parseFloat(b.max_cap);
        maxCap = Number.isNaN(n) ? null : n;
      }

      const noteToUserRaw = String(b.note_to_user ?? "").trim();
      const noteToUser = noteToUserRaw.length > 0 ? noteToUserRaw : null;

      let offerDisplayTags = normalizeOfferDisplayTags(undefined);
      if (
        typeof b.offer_display_tags === "string" &&
        b.offer_display_tags.trim()
      ) {
        try {
          offerDisplayTags = normalizeOfferDisplayTags(
            JSON.parse(b.offer_display_tags) as unknown,
          );
        } catch {
          /* keep default */
        }
      }

      const customTermsRaw = String(b.custom_terms ?? "").trim();
      const customTerms = customTermsRaw.length > 0 ? customTermsRaw : null;

      const policyCategoryRaw = String(b.policy_category_id ?? "").trim();
      const policyCategoryId =
        policyCategoryRaw.length > 0 ? policyCategoryRaw : null;
      let activePolicy: string | null = "Shopping";
      if (policyCategoryId) {
        const cat = mockCategories.find((c) => c._id === policyCategoryId);
        activePolicy = cat?.name ?? policyCategoryId;
      }

      const { _id, offer_id, merchant_id } = allocateNewOfferIds();
      const ts = new Date();
      const newOffer: Offer = {
        _id,
        offer_id,
        __v: 0,
        categories: "Shopping",
        commission_tracking: "CPS",
        // #5125: as the API, Create Brand stores no partner rate; the typed
        // member rate goes only to `commission_store`.
        commissions: [],
        countries,
        currency,
        datetime_created: ts,
        datetime_updated: ts,
        description,
        directory_page: trackingLink,
        is_require_approval: 0,
        logo: "/images/merchant-logos/gadgethub-th.png",
        logo_desktop: "/images/merchant-logos/gadgethub-th.png",
        logo_mobile: "/images/merchant-logos/gadgethub-th-mobile.png",
        banner: "/images/merchant-logos/gadgethub-th.png",
        logo_circle: "/images/merchant-logos/gadgethub-th-mobile.png",
        marketplace_store_offer: true,
        merchant_id,
        offer_name: `${brandName} - CPS`,
        offer_name_display: brandName,
        payment_terms: 60,
        preview_url: trackingLink,
        special_commissions: [],
        tracking_link: trackingLink,
        tracking_type: "link",
        validation_terms: 30,
        disabled: true,
        commission_store: commissionStore,
        max_cap: maxCap,
        partner_max_cap: null,
        banner_mobile: "",
        extra_store: false,
        lookup_value: lookup,
        affiliate_partner: affiliateNetworkName(networkId),
        deeplink_store_id: storeId,
        offer_display_tags: offerDisplayTags,
        all_product_types: allProductTypes,
        product_types: allProductTypes
          ? undefined
          : productTypesParsed.length
            ? productTypesParsed
            : undefined,
        note_to_user: noteToUser,
        policy_category_id: policyCategoryId,
        active_policy: activePolicy,
        custom_terms: customTerms,
      };

      const trackingPeriodMode = String(b.tracking_period_mode ?? "").trim();
      if (trackingPeriodMode === "auto" || trackingPeriodMode === "manual") {
        newOffer.tracking_period_mode = trackingPeriodMode;
      }
      if (trackingPeriodMode === "manual") {
        const parseDay = (v: unknown): number | undefined => {
          const n = Number(v);
          if (Number.isInteger(n) && n >= 1 && n <= 365) return n;
          return undefined;
        };
        const td = parseDay(b.tracking_days);
        const cd = parseDay(b.confirm_days);
        if (td !== undefined) newOffer.tracking_days = td;
        if (cd !== undefined) newOffer.confirm_days = cd;
      }
      const flowType = String(b.flow_type ?? "").trim();
      if (flowType === "two_step" || flowType === "three_step") {
        newOffer.flow_type = flowType;
      }
      if (typeof b.tracking_subtitle === "string") {
        newOffer.tracking_subtitle = b.tracking_subtitle.trim();
      }
      if (typeof b.confirm_subtitle === "string") {
        newOffer.confirm_subtitle = b.confirm_subtitle.trim();
      }

      const pickPath = (key: string) => {
        const v = b[key];
        return typeof v === "string" && v.trim().length > 0
          ? String(v).trim()
          : undefined;
      };
      const logoDesktopPath = pickPath("logo_desktop");
      const logoMobilePath = pickPath("logo_mobile");
      const logoCirclePath = pickPath("logo_circle");
      const bannerPath = pickPath("banner");
      const bannerMobilePath = pickPath("banner_mobile");
      if (logoDesktopPath) {
        newOffer.logo_desktop = logoDesktopPath;
        newOffer.logo = logoDesktopPath;
      }
      if (logoMobilePath) {
        newOffer.logo_mobile = logoMobilePath;
        if (!logoDesktopPath) newOffer.logo = logoMobilePath;
      }
      if (logoCirclePath) {
        newOffer.logo_circle = logoCirclePath;
      }
      if (bannerPath) {
        newOffer.banner = bannerPath;
      }
      if (bannerMobilePath) {
        newOffer.banner_mobile = bannerMobilePath;
      }
      (mockOffers as unknown as Offer[]).push(newOffer);
      const appDeeplink = String(b.app_deeplink ?? "").trim();
      if (appDeeplink) {
        commissionAppDeeplinkByOfferId.set(_id, appDeeplink);
      }
      return ok(newOffer);
    }
    return ok({ _id: "o_new", ...(body as object) });
  }

  if (joined === "admin") {
    return ok({ _id: "a_new", ...(body as object) });
  }

  if (joined === "admin/add-conversion") {
    // #3114 S1: the real POST /admin/add-conversion is frozen and answers 410
    // ADD_CONVERSION_FROZEN for every body. Mirror it, so mock mode cannot
    // create a row a production admin no longer can.
    return jsonErr(410, {
      statusCode: 410,
      code: "ADD_CONVERSION_FROZEN",
      message:
        "Adding a conversion by hand is switched off. Orders come only from partner records. To pay a member by hand, use Create Reward.",
    });
  }

  if (joined === "admin/invite") {
    const b = body as {
      email?: string;
      role?: string;
      scope?: {
        kind?: string;
        regionIds?: string[];
        countryCodes?: string[];
      };
    };
    const email = (b?.email || "").trim();
    if (!email) {
      return jsonErr(400, { message: "Email is required" });
    }
    const existing = mockAdminUsers.some(
      (u) => u.email.toLowerCase() === email.toLowerCase(),
    );
    if (existing) {
      return jsonErr(400, { message: "User with this email already exists" });
    }
    // AdminInviteService.invite: an omitted scope is head office and a sent
    // one must be complete. It stores an invite token, not an admin: the
    // account is created when the invite is accepted, so no row is added.
    const invitedScope =
      b.scope === undefined ? null : mockAdminGeoScopeFromBody(b.scope);
    if (invitedScope && "error" in invitedScope) {
      return jsonErr(400, { message: invitedScope.error });
    }
    return ok({ message: `Invitation sent to ${email}` });
  }

  // POST /admin/forgot-password is public on the API and answers the same
  // words whether or not the email holds an admin account.
  if (joined === "admin/forgot-password") {
    if (!mockBodyField(body, "email").trim()) {
      return jsonErr(400, { message: "email must be an email" });
    }
    return ok({
      message: "If that email is registered, a reset link has been sent.",
    });
  }

  if (joined === "user") {
    return ok({ _id: "u_new", ...(body as object) });
  }

  if (joined === "admin/affiliate/stuck-reservations/clear") {
    const ids = Array.isArray(
      (body as { reservation_ids?: unknown })?.reservation_ids,
    )
      ? (body as { reservation_ids: unknown[] }).reservation_ids.map(String)
      : [];
    const refused: Array<{ reservation_id: string; reason: ClearRefusal }> = [];
    let cleared = 0;
    for (const id of ids) {
      const index = mockStuckReservations.findIndex(
        (row) => row.reservation_id === id,
      );
      if (index === -1) {
        refused.push({ reservation_id: id, reason: "not_found" });
        continue;
      }
      const row = mockStuckReservations[index];
      // Mirror the API's refusal reasons rather than clearing everything asked
      // for: a reservation with provider evidence must not be silently dropped.
      if (!row.clearable) {
        refused.push({
          reservation_id: id,
          reason:
            row.deeplink_evidence === "review_required"
              ? "deeplink_review_required"
              : "provider_status_code_present",
        });
        continue;
      }
      mockStuckReservations.splice(index, 1);
      cleared += 1;
    }
    return ok({ cleared, refused });
  }

  if (joined === "admin/affiliate/sync-offers") {
    const coverage = mockAffiliateCatalogCoverage();
    return ok({
      providers: [
        {
          source: "involve",
          status: "upserted",
          upserted: coverage.sources[0]?.total ?? 0,
        },
        { source: "optimise", status: "skipped", reason: "disabled" },
        { source: "accesstrade", status: "skipped", reason: "disabled" },
        { source: "impact", status: "skipped", reason: "disabled" },
      ],
      pendingReviewAlerted: 0,
      coverage: coverage.sources,
    });
  }

  if (joined === "admin/commission-management/fetch-best") {
    const b = body as { offerId?: string; affiliateNetworkId?: string };
    const id = (b.offerId ?? "").trim();
    const offer = mockOffers.find((o) => o._id === id);
    if (!offer) {
      return jsonErr(404, { message: "Offer not found" });
    }
    const expectedNw = affiliateNetworkIdForOfferId(offer._id);
    const requestedNw = (b.affiliateNetworkId ?? "").trim();
    if (requestedNw && requestedNw !== expectedNw) {
      return jsonErr(400, {
        message: `This merchant is on ${affiliateNetworkName(expectedNw)}. Select that network above, then fetch again.`,
      });
    }
    const affiliateNetworkId = requestedNw || expectedNw;
    // #5125: as the API, the partner rate only, 0 when none is on file. Never
    // `commission_store` (the member rate): Auto takes the fee off this number.
    // #5491: as the API, the rows on file read as the member-rate limit reads
    // them, and the rate exactly as read, never cut or rounded: Auto takes the
    // fee off it once and lands on the limit. No made-up feed variance on top:
    // a number above the rows on file is one no limit check would agree with.
    // #5491 review: with the program's network, as the API reads the row's
    // `source`. Mock offers carry no `source`, so their network stands in:
    // AccessTrade and Impact, the networks that write a percent with its
    // sign, have one name for both.
    const bestRatePercent = bestPartnerRawFromCommissions(
      offer.commissions ?? [],
      affiliateNetworkId,
    );
    const suggestedDeeplink = buildSuggestedAppDeeplink(
      offer,
      affiliateNetworkId,
      offer.commission_store,
      resolveDeeplinkStoreId(offer),
    );
    const rawPartnerCap = offer.partner_max_cap;
    const partnerMaxCapNum =
      typeof rawPartnerCap === "number"
        ? rawPartnerCap
        : rawPartnerCap != null && String(rawPartnerCap).trim() !== ""
          ? Number(rawPartnerCap)
          : NaN;
    const partnerMaxCap = Number.isFinite(partnerMaxCapNum)
      ? partnerMaxCapNum
      : null;
    return ok({
      bestRatePercent,
      currency: offer.currency,
      suggestedDeeplink,
      trackingModel: offer.commission_tracking,
      partnerRates: offer.commissions ?? [],
      offerName: offer.offer_name_display || offer.offer_name,
      affiliateNetworkId,
      affiliateNetworkName: affiliateNetworkName(affiliateNetworkId),
      partnerMaxCap,
      adminMaxCap: offer.max_cap ?? null,
    });
  }

  return jsonErr(404, { message: `Mock endpoint not found: POST /${joined}` });
}

async function handleMockPUT(
  path: string[],
  joined: string,
  body: unknown,
  searchParams: URLSearchParams,
): Promise<MockApiResult> {
  const b = body as Record<string, unknown> & {
    categoryId?: string;
    content?: string;
  };

  if (joined === "policy/aggregate") {
    const requestKey = mockBodyField(body, "request_key");
    const categoryIdInput = mockBodyField(body, "category_id");
    const categoryName = mockBodyField(body, "category_name")
      .normalize("NFKC")
      .trim()
      .replace(/\s+/g, " ");
    const iconKey = mockBodyField(body, "icon_key");
    const rawPolicy = mockBodyField(body, "policy");
    const formValue = (key: string): unknown =>
      body &&
      typeof body === "object" &&
      "get" in body &&
      typeof (body as { get: (name: string) => unknown }).get === "function"
        ? (body as { get: (name: string) => unknown }).get(key)
        : (b as Record<string, unknown>)[key];
    const defaultBanner = formValue("default_banner");
    if (!requestKey || !categoryName || !rawPolicy) {
      return jsonErr(400, {
        message: "request_key, category_name, and policy are required",
      });
    }
    // Single admin allow-list — keep API category.schema.ts + app categoryIcons
    // in sync (enforced by CategoryIcon.sync.test.ts).
    if (!(CATEGORY_ICON_KEYS as readonly string[]).includes(iconKey)) {
      return jsonErr(400, { message: "icon_key is invalid" });
    }
    let policy: Record<string, unknown>;
    try {
      const decoded = JSON.parse(rawPolicy) as unknown;
      if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
        throw new Error("invalid policy");
      }
      policy = decoded as Record<string, unknown>;
    } catch {
      return jsonErr(400, { message: "policy must contain valid JSON" });
    }
    const fileIdentity =
      typeof File !== "undefined" && defaultBanner instanceof File
        ? {
            name: defaultBanner.name,
            size: defaultBanner.size,
            type: defaultBanner.type,
            lastModified: defaultBanner.lastModified,
          }
        : null;
    const signature = JSON.stringify({
      category_id: categoryIdInput || null,
      category_name: categoryName,
      icon_key: iconKey,
      policy,
      default_banner: fileIdentity,
    });
    const replay = policyAggregateCommands.get(requestKey);
    if (replay) {
      return replay.signature === signature
        ? ok(replay.response)
        : jsonErr(409, {
            message:
              "request_key was already used for a different policy payload",
          });
    }

    const normalizedName = categoryName.toLocaleLowerCase("en-US");
    const allCategories = [
      ...(mockCategories as MockPolicyCategory[]),
      ...createdCategories,
    ];
    let category = categoryIdInput
      ? allCategories.find((item) => item._id === categoryIdInput)
      : undefined;
    if (categoryIdInput && !category) {
      return jsonErr(404, { message: "Category not found or inactive" });
    }
    if (
      allCategories.some(
        (item) =>
          item._id !== categoryIdInput &&
          item.name
            .normalize("NFKC")
            .trim()
            .replace(/\s+/g, " ")
            .toLocaleLowerCase("en-US") === normalizedName,
      )
    ) {
      return jsonErr(409, {
        message: `A category named "${categoryName}" already exists.`,
      });
    }
    const categoryId = categoryIdInput || `cat_${Date.now()}`;
    const existingPolicy = policyStore.get(categoryId);
    if (!existingPolicy && (!policy.terms || policy.clear_terms)) {
      return jsonErr(400, {
        message: "Terms & conditions are required for a new policy.",
      });
    }
    if (!categoryIdInput && (!policy.banner || policy.clear_banner)) {
      return jsonErr(400, {
        message: "Localized policy banner text is required for a new category.",
      });
    }
    if (
      (policy.terms !== undefined && policy.clear_terms) ||
      (policy.banner !== undefined && policy.clear_banner)
    ) {
      return jsonErr(400, {
        message: "A policy block and its clear flag cannot be sent together.",
      });
    }

    const now = new Date().toISOString();
    const banner =
      typeof File !== "undefined" && defaultBanner instanceof File
        ? `category-banner/${categoryId}/${defaultBanner.name}`
        : (category?.banner ?? "");
    if (!category) {
      category = {
        _id: categoryId,
        name: categoryName,
        image: "",
        banner,
        icon_key: iconKey,
        name_normalized: normalizedName,
        lifecycle_status: "active",
        revision: 1,
        createdAt: now,
        updatedAt: now,
      } as MockPolicyCategory;
      createdCategories.push(category);
    } else {
      Object.assign(category, {
        name: categoryName,
        name_normalized: normalizedName,
        icon_key: iconKey,
        lifecycle_status: "active",
        revision: (category.revision ?? 1) + 1,
        ...(banner ? { banner } : {}),
        updatedAt: now,
      });
    }

    const savedPolicy = { ...existingPolicy };
    if (policy.banner !== undefined) savedPolicy.banner = policy.banner;
    if (policy.terms !== undefined) savedPolicy.terms = policy.terms;
    if (policy.clear_banner) delete savedPolicy.banner;
    if (policy.clear_terms) delete savedPolicy.terms;
    policyStore.set(categoryId, savedPolicy);
    const response = {
      request_key: requestKey,
      category: { ...category },
      policy: { category_id: categoryId, ...savedPolicy },
    };
    policyAggregateCommands.set(requestKey, { signature, response });
    return ok(response);
  }

  if (joined === "admin/top-brands") {
    const hasDeviceLists =
      b?.brandsDesktop !== undefined || b?.brandsMobile !== undefined;
    if (
      (Array.isArray(b?.brandsDesktop) &&
        b.brandsDesktop.length > MAX_TOP_BRANDS) ||
      (Array.isArray(b?.brandsMobile) &&
        b.brandsMobile.length > MAX_TOP_BRANDS) ||
      (Array.isArray(b?.brands) && b.brands.length > MAX_TOP_BRANDS)
    ) {
      return jsonErr(400, {
        message: `Top brands is limited to ${MAX_TOP_BRANDS} offers.`,
      });
    }
    // #479 — mirror API: refuse disabled / missing offers instead of silently
    // persisting them in mock mode.
    const rawEntries = [
      ...(Array.isArray(b?.brandsDesktop) ? b.brandsDesktop : []),
      ...(Array.isArray(b?.brandsMobile) ? b.brandsMobile : []),
      ...(Array.isArray(b?.brands) ? b.brands : []),
    ];
    const badIds = [
      ...new Set(
        rawEntries
          .map((entry) =>
            String((entry as { offerId?: unknown }).offerId ?? "").trim(),
          )
          .filter(Boolean)
          .filter((offerId) => {
            const offer = mockOffers.find((row) => row._id === offerId) as
              { disabled?: boolean; status?: string } | undefined;
            if (!offer || offer.disabled === true) return true;
            const status = String(offer.status ?? "")
              .trim()
              .toLowerCase();
            return status === "pending_review" || status === "rejected";
          }),
      ),
    ];
    if (badIds.length > 0) {
      return jsonErr(400, {
        message: `Disabled or missing offers cannot be top brands: ${badIds.join(", ")}`,
      });
    }
    if (hasDeviceLists) {
      const nextDesktop = normalizeMockTopBrands(b?.brandsDesktop ?? b?.brands);
      const nextMobile = normalizeMockTopBrands(b?.brandsMobile ?? b?.brands);
      topBrandHomepageBrandsDesktop = nextDesktop;
      topBrandHomepageBrandsMobile = nextMobile;
      return ok({
        success: true,
        brands: nextDesktop.map((entry) => ({ ...entry })),
        brandsDesktop: nextDesktop.map((entry) => ({ ...entry })),
        brandsMobile: nextMobile.map((entry) => ({ ...entry })),
        message: "Top brand homepage config saved (mock).",
      });
    }
    const next = normalizeMockTopBrands(b?.brands);
    topBrandHomepageBrandsDesktop = next;
    topBrandHomepageBrandsMobile = next.map((entry) => ({ ...entry }));
    return ok({
      success: true,
      brands: next.map((entry) => ({ ...entry })),
      brandsDesktop: next.map((entry) => ({ ...entry })),
      brandsMobile: next.map((entry) => ({ ...entry })),
      message: "Top brand homepage config saved (mock).",
    });
  }

  if (joined === "admin/landing-rails") {
    const rawRails = Array.isArray(b?.rails) ? b.rails : [];
    if (rawRails.length > MAX_LANDING_RAILS) {
      return jsonErr(400, {
        message: `You can create up to ${MAX_LANDING_RAILS} rails.`,
      });
    }
    const seen = new Set<string>();
    const next: MockLandingRail[] = [];
    rawRails.forEach((rail: Record<string, unknown>, index: number) => {
      const railId = String(rail?.railId ?? "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
      if (!railId || seen.has(railId)) return;
      seen.add(railId);
      const desktop = normalizeMockTopBrands(
        (rail?.brandsDesktop as unknown) ?? rail?.brands,
      );
      const mobile = normalizeMockTopBrands(
        (rail?.brandsMobile as unknown) ?? rail?.brands,
      );
      next.push({
        railId,
        title: String(rail?.title ?? "").trim(),
        emoji: String(rail?.emoji ?? "").trim(),
        link: String(rail?.link ?? "").trim(),
        cardVariant: String(rail?.cardVariant ?? "").trim() || "brandLogoBadge",
        position: Number(rail?.position ?? index) || index,
        enabled: rail?.enabled !== false,
        brandsDesktop: desktop,
        brandsMobile: mobile,
      });
    });
    mockLandingRails = next.sort((a, b2) => a.position - b2.position);
    return ok({
      success: true,
      rails: mockLandingRails.map((rail) => ({
        railId: rail.railId,
        title: rail.title,
        emoji: rail.emoji,
        link: rail.link,
        cardVariant: rail.cardVariant,
        position: rail.position,
        enabled: rail.enabled,
        orderDesktop: rail.brandsDesktop.map((e) => e.offerId),
        orderMobile: rail.brandsMobile.map((e) => e.offerId),
        brandsDesktop: rail.brandsDesktop.map((e) => ({ ...e })),
        brandsMobile: rail.brandsMobile.map((e) => ({ ...e })),
      })),
      message: "Landing rails saved (mock).",
    });
  }

  if (path[0] === "offer" && path.length === 2) {
    const idx = mockOffers.findIndex((o) => o._id === path[1]);
    if (idx === -1) return jsonErr(404, { message: "Offer not found" });
    Object.assign(mockOffers[idx], b, {
      datetime_updated: new Date().toISOString(),
    });
    return ok(mockOffers[idx]);
  }

  // Replace-set save for app-open modal popups. Mirrors the real endpoint's
  // cap + duration-enum rejection so the admin form's error path is exercised
  // in mock mode too. MUST stay above the generic `admin/:id` admin-user
  // updater below, which would otherwise swallow this path and echo the body.
  if (joined === "admin/app-open-popups") {
    const popupMarket = (searchParams.get("market") ?? "").trim().toUpperCase();
    if (
      popupMarket &&
      !(SEEDED_COUNTRY_CODES as readonly string[]).includes(popupMarket)
    ) {
      return jsonErr(400, {
        message: "market must be TH or a registered country",
      });
    }
    if (popupMarket && popupMarket !== "TH") {
      return ok({ popups: [] });
    }
    const raw = (b as { popups?: unknown }).popups;
    if (!Array.isArray(raw)) {
      return jsonErr(400, { message: "popups must be an array" });
    }
    if (raw.length > MAX_APP_OPEN_POPUPS) {
      return jsonErr(400, {
        message: `At most ${MAX_APP_OPEN_POPUPS} app-open popups may be configured.`,
      });
    }
    const normalized: AppOpenPopup[] = [];
    for (const [index, entry] of raw.entries()) {
      const popup = normalizeMockAppOpenPopup(entry, index);
      if (!popup) {
        return jsonErr(400, {
          message: `popups[${index}] is invalid: duration must be one of ${APP_OPEN_POPUP_DURATIONS.join(", ")}.`,
        });
      }
      const platformsError = mockAppOpenPopupPlatformsError(entry);
      if (platformsError) {
        return jsonErr(400, {
          message: `popups[${index}] is invalid: ${platformsError}.`,
        });
      }
      normalized.push(popup);
    }
    appOpenPopupSet = normalized;
    return ok({ popups: appOpenPopupSet });
  }

  if (path[0] === "admin" && path.length === 2) {
    const idx = mockAdminUsers.findIndex((u) => u._id === path[1]);
    if (idx === -1) return ok({ ...b });
    const patch: Partial<(typeof mockAdminUsers)[number]> = {};
    if (typeof b.role === "string") patch.role = b.role;
    if (typeof b.username === "string") patch.username = b.username;
    if (typeof b.email === "string") patch.email = b.email;
    if (typeof b.status === "string")
      patch.status = b.status as "active" | "pending";
    if (b.scope && typeof b.scope === "object") {
      const nextScope = b.scope as (typeof mockAdminUsers)[number]["scope"];
      patch.scope = nextScope;
      if (nextScope?.kind === "hq") patch.countrySet = "all";
      if (nextScope?.kind === "country") {
        patch.countrySet = nextScope.countryCodes ?? [];
      }
    }
    mockAdminUsers[idx] = {
      ...mockAdminUsers[idx],
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    return ok(mockAdminUsers[idx]);
  }

  if (path[0] === "user" && path.length === 2) {
    const idx = mockUsers.findIndex((u) => u._id === path[1]);
    if (idx === -1) return jsonErr(404, { message: "User not found" });
    Object.assign(mockUsers[idx], b, { updatedAt: new Date().toISOString() });
    return ok(mockUsers[idx]);
  }

  if (joined === "policy") {
    // Real admin sends the DTO flat. Retain legacy `data` unwrapping so older
    // static builds can still exercise mock mode during a staged rollout.
    const payload = (
      b && typeof b === "object" && "data" in b
        ? (b as { data: unknown }).data
        : b
    ) as {
      category_id?: string;
      categoryId?: string;
      banner?: unknown;
      terms?: unknown;
      clear_banner?: boolean;
      clear_terms?: boolean;
    } | null;
    const categoryId = payload?.category_id ?? payload?.categoryId;
    if (!categoryId) {
      return jsonErr(400, { message: "category_id is required" });
    }
    const existing = policyStore.get(String(categoryId));
    if (!existing && (!payload?.terms || payload.clear_terms)) {
      return jsonErr(400, {
        message: "Terms & conditions are required for a new policy.",
      });
    }
    if (
      (payload?.terms !== undefined && payload.clear_terms) ||
      (payload?.banner !== undefined && payload.clear_banner)
    ) {
      return jsonErr(400, {
        message: "A policy block and its clear flag cannot be sent together.",
      });
    }
    // Merge so an omitted block keeps its previously-saved value.
    const merged = existing ?? {};
    policyStore.set(String(categoryId), {
      ...merged,
      ...(payload?.banner !== undefined ? { banner: payload.banner } : {}),
      ...(payload?.terms !== undefined ? { terms: payload.terms } : {}),
    });
    const saved = policyStore.get(String(categoryId));
    if (payload?.clear_banner) delete saved?.banner;
    if (payload?.clear_terms) delete saved?.terms;
    return ok({ success: true, message: "Policy saved", categoryId });
  }

  if (joined === "admin/home-layout") {
    const market = String(b.market ?? "").toUpperCase();
    if (!mockCountries.some((row) => row.iso2 === market)) {
      return jsonErr(400, {
        message: `Unknown country ${market}. Create it in Markets first.`,
      });
    }
    const modules = Array.isArray(b.modules) ? b.modules : [];
    if (!isCompleteHomeLayout(modules)) {
      return jsonErr(400, {
        message:
          "Home layout must name every catalog module once. Admin can hide a module, not delete it from the catalog.",
      });
    }
    mockHomeLayoutByMarket[market] = {
      modules: modules.map((row) => ({ id: row.id, state: row.state })),
      updated_at: new Date().toISOString(),
      updated_by: "mock-operator",
    };
    return ok(mockHomeLayoutView(market));
  }

  return jsonErr(404, { message: `Mock endpoint not found: PUT /${joined}` });
}

/**
 * Market availability rows (#1898), seeded to the state production actually had
 * when this mock was written: TH/VN/PH open, VN and PH braked, LA never opened.
 * Mutable so the panel's toggles behave like the real PATCH.
 */
const mockMarketAvailabilityRows: {
  market: string;
  launched?: boolean;
  withdrawals_enabled?: boolean;
  hold_reason?: string;
  updated_at?: string;
  updated_by?: string;
}[] = [
  {
    market: "TH",
    launched: true,
    updated_at: "2026-08-16T15:03:00.000Z",
    updated_by: "backfill:market-availability",
  },
  {
    market: "VN",
    launched: true,
    withdrawals_enabled: false,
    updated_at: "2026-08-16T15:03:00.000Z",
    updated_by: "backfill:market-availability",
  },
  {
    market: "PH",
    launched: true,
    withdrawals_enabled: false,
    updated_at: "2026-08-16T15:03:00.000Z",
    updated_by: "backfill:market-availability",
  },
];

/**
 * Calls the real resolver rather than mirroring it.
 *
 * An earlier version re-derived the defaults here with a comment saying it
 * mirrored `resolveMarketAvailability`. That comment was the only thing keeping
 * the two in sync — and this mock is the ONLY surface the panel can be reviewed
 * on locally, so a resolver change would have left the preview demonstrating a
 * launch/brake state the API would never produce, with every test green.
 */
const mockAppChromeRows: {
  market: string;
  slot: string;
  destination: string;
  updated_at?: string;
  updated_by?: string;
}[] = [
  {
    market: "VN",
    slot: "bottom_nav_4",
    destination: "favorites",
    updated_at: "2026-08-23T00:00:00.000Z",
    updated_by: "seed:app-chrome",
  },
  {
    market: "PH",
    slot: "bottom_nav_4",
    destination: "favorites",
    updated_at: "2026-08-23T00:00:00.000Z",
    updated_by: "seed:app-chrome",
  },
];

function mockCountryCodes(): string[] {
  return mockCountries.map((row) => row.iso2);
}

function mockAppChromeView() {
  return {
    chrome: resolveAppChromeMatrix(mockAppChromeRows, mockCountryCodes()),
    recorded: mockAppChromeRows.map((row) => ({ ...row })),
  };
}

const mockProductAccessModes: {
  compare: "off" | "allowlist" | "everyone";
} = { compare: "off" };

const mockProductAccessGrants: Record<
  "compare",
  Array<{
    user_id: string;
    email: string | null;
    phone: string | null;
    granted_by: string;
    granted_at: string | null;
  }>
> = { compare: [] };

type MockWithdrawFeeCoupon = {
  _id: string;
  code: string;
  name: string;
  discount_mode: "fixed" | "percent" | "waive";
  discount_value: number;
  currency: string;
  start_at: string;
  end_at: string;
  disabled: boolean;
  quantity?: number;
  quantity_used: number;
  unlimited_quantity: boolean;
  usage_per_user: number;
};

function seedWithdrawFeeCoupons(): MockWithdrawFeeCoupon[] {
  return [
    {
      _id: "wfc-team-12",
      code: "FREEWD12",
      name: "12 free withdrawals",
      discount_mode: "waive",
      discount_value: 0,
      currency: "THB",
      start_at: new Date().toISOString(),
      end_at: new Date(Date.now() + 365 * 86400000).toISOString(),
      disabled: false,
      quantity_used: 0,
      unlimited_quantity: true,
      usage_per_user: 12,
    },
  ];
}

let mockWithdrawFeeCouponSeq = 1;
let mockWithdrawFeeCoupons: MockWithdrawFeeCoupon[] = seedWithdrawFeeCoupons();

export function __resetWithdrawFeeCouponsForTest() {
  mockWithdrawFeeCouponSeq = 1;
  mockWithdrawFeeCoupons = seedWithdrawFeeCoupons();
}

function mockProductAccessView() {
  return {
    compare: {
      product: "compare" as const,
      mode: mockProductAccessModes.compare,
      grant_count: mockProductAccessGrants.compare.length,
      api_brake_on: false,
    },
  };
}

const mockCountries: CountryRecord[] = SEEDED_COUNTRIES.map((row) => ({
  ...row,
}));

/**
 * Social-login availability matrix, keyed by market ("base" is the omit-market
 * document). Partial on purpose: an absent provider means "no opinion
 * recorded", not "disabled" — see packages/contracts auth-provider-availability.
 */
const mockAuthProviderAvailability: Record<string, AuthProviderAvailability> = {
  base: {
    ios: { apple: true, google: true, facebook: false, line: true },
    android: { google: true, facebook: true, line: true },
    web: { google: true, facebook: true, line: true },
    miniapp: { line: true },
  },
};

function authProviderAvailabilityKey(market: string | null): string {
  const trimmed = (market ?? "").trim().toUpperCase();
  return trimmed || "base";
}

/**
 * Append-only platform activity log. Generated rather than hand-listed so the
 * pager has more than one page to move through.
 */
function mockAdminActivity() {
  const actions = [
    { action: "withdraw.approve", entity_type: "withdraw" },
    { action: "offer.update", entity_type: "offer" },
    { action: "admin.invite", entity_type: "admin_user" },
    { action: "fee.update", entity_type: "fee" },
    { action: "conversion.create", entity_type: "conversion" },
  ] as const;
  const actors = [
    { actor_type: "admin" as const, actor_id: "a1", actor_label: "admin" },
    { actor_type: "admin" as const, actor_id: "a2", actor_label: "ops" },
    {
      actor_type: "system" as const,
      actor_id: undefined,
      actor_label: "system",
    },
  ];
  return Array.from({ length: 64 }, (_, i) => {
    const a = actions[i % actions.length];
    const actor = actors[i % actors.length];
    return {
      _id: `act${i + 1}`,
      occurred_at: new Date(Date.now() - i * 3600_000).toISOString(),
      actor_type: actor.actor_type,
      actor_id: actor.actor_id,
      actor_label: actor.actor_label,
      action: a.action,
      entity_type: a.entity_type,
      entity_id: `${a.entity_type}-${1000 + i}`,
      summary: `${actor.actor_label} performed ${a.action} on ${a.entity_type}-${1000 + i}`,
      metadata: { source: "mock" },
    };
  });
}

/** Affiliate mint reservations whose lease is still held past expiry (#1504). */
const mockStuckReservations: StuckReservationRow[] = [
  {
    reservation_id: "rsv_8f31c2",
    user_id: "u1",
    offer_id: 1001,
    merchant_id: 2001,
    lease_expires_at: new Date(Date.now() - 3 * 3600_000).toISOString(),
    stuck_for_hours: 3,
    provider_status_code: 504,
    has_deeplink: false,
    deeplink_evidence: "missing",
    clearable: true,
  },
  {
    reservation_id: "rsv_4b90ae",
    user_id: "u2",
    offer_id: 1002,
    merchant_id: 2002,
    lease_expires_at: new Date(Date.now() - 26 * 3600_000).toISOString(),
    stuck_for_hours: 26,
    provider_status_code: null,
    has_deeplink: true,
    deeplink_evidence: "review_required",
    clearable: false,
  },
  {
    reservation_id: "rsv_1d77f0",
    user_id: "u3",
    offer_id: 1003,
    merchant_id: 2003,
    lease_expires_at: new Date(Date.now() - 9 * 3600_000).toISOString(),
    stuck_for_hours: 9,
    provider_status_code: 200,
    has_deeplink: true,
    deeplink_evidence: "exact_trusted",
    clearable: true,
  },
];

const mockCatalogBanners: CatalogBanner[] = [
  {
    _id: "cb1",
    title: "Songkran double cashback",
    subtitle: "13-15 April",
    image_url: "https://placehold.co/640x200/e2e8f0/64748b.png?text=Songkran",
    placement: "home_hero",
    locale: "th",
    device: "all",
    cta_type: "shop",
    cta_value: "gadgethub-th",
    priority: 1,
    status: "published",
  },
  {
    _id: "cb2",
    title: "New arrivals",
    image_url: "https://placehold.co/640x200/e2e8f0/64748b.png?text=Arrivals",
    placement: "home_grid",
    device: "mobile",
    cta_type: "url",
    cta_value: "https://www.gogocash.co",
    priority: 2,
    status: "draft",
  },
];

const mockCatalogShops: CatalogShop[] = [
  {
    _id: "cs1",
    brand_name: "GadgetHub TH",
    brand_slug: "gadgethub-th",
    logo: "/images/merchant-logos/gadgethub-th.png",
    logo_circle: "/images/merchant-logos/gadgethub-th-mobile.png",
    shop_slug: "gadgethub",
    shop_status: "published",
    shop_visible: true,
    fulfillment_owner: "gogocash",
    support_email: "support@gogocash.co",
  },
  {
    _id: "cs2",
    brand_name: "StyleMart ID",
    brand_slug: "stylemart-id",
    logo: "/images/merchant-logos/stylemart-id.png",
    logo_circle: "/images/merchant-logos/stylemart-id-mobile.png",
    shop_slug: "stylemart",
    shop_status: "draft",
    shop_visible: false,
    fulfillment_owner: "gogocash",
  },
];

/** Brands with no shop link yet: off the shops list, on the brands list. */
const mockCatalogBrandsWithoutShop: CatalogShop[] = [
  {
    _id: "cs3",
    brand_name: "BookNook TH",
    brand_slug: "booknook-th",
  },
];

const mockCatalogProducts: CatalogProduct[] = [
  {
    _id: "cp_sku1",
    title: "Wireless earbuds",
    slug: "wireless-earbuds",
    brand_id: "cs1",
    shop_slug: "gadgethub",
    default_sku: "GH-EAR-001",
    price_amount: 149000,
    currency: "THB",
    inventory_quantity: 42,
    reserved_quantity: 3,
    images: ["https://placehold.co/96x96/e2e8f0/64748b.png?text=Earbuds"],
    variants: [
      {
        sku: "GH-EAR-001",
        title: "Black",
        price_amount: 149000,
        currency: "THB",
        inventory_quantity: 42,
        reserved_quantity: 3,
        active: true,
      },
    ],
    status: "published",
  },
  {
    _id: "cp_sku2",
    title: "Cotton tote bag",
    slug: "cotton-tote-bag",
    brand_id: "cs2",
    shop_slug: "stylemart",
    default_sku: "SM-TOTE-002",
    price_amount: 39000,
    currency: "THB",
    inventory_quantity: 0,
    reserved_quantity: 0,
    images: [],
    variants: [],
    status: "draft",
  },
];

const mockCommerceOrders: CommerceOrder[] = [
  {
    _id: "co1",
    order_number: "GG-100241",
    user_id: "u1",
    status: "paid",
    payment_status: "paid",
    currency: "THB",
    total_amount: 149000,
    checkout_session_id: "cs_test_100241",
    createdAt: new Date(Date.now() - 2 * 86400_000).toISOString(),
    items: [
      {
        title: "Wireless earbuds",
        variant_sku: "GH-EAR-001",
        quantity: 1,
        unit_amount: 149000,
        currency: "THB",
      },
    ],
  },
  {
    _id: "co2",
    order_number: "GG-100242",
    user_id: "u2",
    status: "pending_payment",
    payment_status: "unpaid",
    currency: "THB",
    total_amount: 39000,
    createdAt: new Date(Date.now() - 5 * 3600_000).toISOString(),
    items: [
      {
        title: "Cotton tote bag",
        variant_sku: "SM-TOTE-002",
        quantity: 1,
        unit_amount: 39000,
        currency: "THB",
      },
    ],
  },
];

const mockHomeLayoutByMarket: Record<
  string,
  {
    modules: HomeLayoutModule[];
    updated_at: string;
    updated_by: string;
  }
> = {};

function mockHomeLayoutView(market: string) {
  const recorded = mockHomeLayoutByMarket[market];
  return {
    market,
    modules: resolveHomeLayout(recorded?.modules),
    source: recorded ? ("recorded" as const) : ("compiled" as const),
    updated_at: recorded?.updated_at,
    updated_by: recorded?.updated_by,
  };
}

function mockMarketAvailabilityView() {
  const availability = resolveMarketAvailability(
    mockMarketAvailabilityRows,
    mockCountryCodes(),
  );

  const readiness: Array<{
    market: string;
    feeRule: "ready" | "lane-default" | "missing" | "not-required";
    feeRuleCurrency?: string;
    legalVariants: number;
  }> = mockCountries.map((country) => {
    if (country.iso2 === "TH") {
      return {
        market: "TH",
        feeRule: "not-required",
        legalVariants: 0,
      };
    }
    return {
      market: country.iso2,
      feeRule: "ready",
      feeRuleCurrency: "USD",
      legalVariants: country.iso2 === "VN" ? 1 : 0,
    };
  });

  return {
    availability,
    recorded: mockMarketAvailabilityRows.map((row) => ({ ...row })),
    readiness,
  };
}

async function handleMockPATCH(
  path: string[],
  joined: string,
  body: unknown,
  searchParams: URLSearchParams,
): Promise<MockApiResult> {
  const b = (body || {}) as Record<string, unknown>;

  // #6498: the upsize-only save. Like the API it takes upsize fields only
  // (anything else is a 400) and then saves exactly as update-offer does.
  if (
    path[0] === "admin" &&
    path[1] === "offer" &&
    path[2] &&
    path[3] === "upsize" &&
    path.length === 4
  ) {
    const stray = Object.keys(b).filter((key) => !key.startsWith("upsize_"));
    if (stray.length > 0) {
      return jsonErr(400, {
        statusCode: 400,
        message: stray.map((key) => `property ${key} should not exist`),
      });
    }
    return handleMockPATCH(
      ["admin", "update-offer", path[2]],
      `admin/update-offer/${path[2]}`,
      b,
      searchParams,
    );
  }

  /**
   * Approve / reject a withdrawal — the action behind the Check Request modal.
   *
   * Mirrors the REAL API's refusals rather than just accepting anything, because
   * mock is what the preview and local dev run on: a mock that says yes to a
   * reasonless rejection would make the server-side rule look optional right up
   * until it fired in staging.
   */
  if (path[0] === "admin" && path[1] === "update-request-withdraw") {
    const id = String(b.id ?? "").trim();
    const status = String(b.status ?? "")
      .trim()
      .toLowerCase();
    const row = mockWithdraws.find((w) => w._id === id) as
      | (Record<string, unknown> & { method?: string; status?: string })
      | undefined;

    if (!row) {
      return jsonErr(404, { message: "Withdrawal request not found." });
    }
    if (!["approved", "rejected", "pending"].includes(status)) {
      return jsonErr(400, { message: "The status you provided is not valid." });
    }
    if (row.method !== "bank_transfer") {
      return jsonErr(409, {
        message:
          "This endpoint can update bank-transfer withdrawals only. Use the dedicated settlement action for other payout methods.",
      });
    }

    if (status === "rejected") {
      const reason = String(b.rejection_reason ?? "").trim();
      // Same wording as the API so the toast an operator sees while testing is
      // the toast they would see in production.
      if (!reason) {
        return jsonErr(400, {
          message: "A reason is required when rejecting a withdrawal request.",
        });
      }
      if (reason.length > 500) {
        return jsonErr(400, {
          message: "The rejection reason you provided is not valid.",
        });
      }
      row.rejection_reason = reason;
    }

    row.status = status;
    // The client sends the slip as `file`; PATCH has already turned an uploaded
    // File into a stored path string.
    if (typeof b.file === "string" && b.file) {
      row.slip_file = b.file;
    }
    row.updatedAt = new Date().toISOString();
    return ok(row);
  }

  if (joined === "admin/auth-provider-availability") {
    const key = authProviderAvailabilityKey(searchParams.get("market"));
    const current = mockAuthProviderAvailability[key] ?? {};
    // Merge per cell, never replace the document: two admins editing different
    // platforms in separate tabs must not clobber each other's untouched cells.
    const next: AuthProviderAvailability = {};
    for (const platform of Object.keys(current) as AuthPlatform[]) {
      next[platform] = { ...current[platform] };
    }
    for (const [platform, providers] of Object.entries(b)) {
      if (!providers || typeof providers !== "object") continue;
      const slot = (next[platform as AuthPlatform] ??= {});
      for (const [provider, enabled] of Object.entries(
        providers as Record<string, unknown>,
      )) {
        if (typeof enabled === "boolean") {
          slot[provider as AuthProviderId] = enabled;
        }
      }
    }
    // The App Store 4.8 rail, enforced here because the real API answers 409
    // with this exact message and the matrix surfaces it verbatim.
    if (violatesIosEquivalentLoginRule(next.ios ?? {})) {
      return jsonErr(409, { message: IOS_EQUIVALENT_LOGIN_RULE_MESSAGE });
    }
    mockAuthProviderAvailability[key] = next;
    return ok(next);
  }

  if (path[0] === "admin" && path[1] === "market-availability") {
    const market = String(b.market ?? "").toUpperCase();
    if (!mockCountries.some((row) => row.iso2 === market)) {
      return jsonErr(400, {
        message: `Unknown country ${market}. Create it in Markets first.`,
      });
    }
    const launched = typeof b.launched === "boolean" ? b.launched : undefined;
    const withdrawalsEnabled =
      typeof b.withdrawalsEnabled === "boolean"
        ? b.withdrawalsEnabled
        : undefined;
    const holdReason =
      typeof b.holdReason === "string" ? b.holdReason : undefined;
    if (
      launched === undefined &&
      withdrawalsEnabled === undefined &&
      holdReason === undefined
    ) {
      return jsonErr(400, {
        message:
          "Name at least one of launched, withdrawalsEnabled, or holdReason. An empty edit would record an audit row for a change that did not happen.",
      });
    }
    // The API's 409, using the contract's own message rather than a paraphrase —
    // the earlier hand-written copy had already dropped its final sentence, so
    // the preview showed different operator guidance than production.
    if (market === HOME_MARKET && launched === false) {
      return jsonErr(409, { message: HOME_MARKET_ALWAYS_LAUNCHED_MESSAGE });
    }
    if (withdrawalsEnabled === true) {
      const feeRule = mockMarketAvailabilityView().readiness.find(
        (row) => row.market === market,
      )?.feeRule;
      if (
        feeRule !== "ready" &&
        feeRule !== "lane-default" &&
        feeRule !== "not-required"
      ) {
        return jsonErr(409, {
          message: MARKET_FEE_RULE_REQUIRED_TO_UNPAUSE_MESSAGE,
        });
      }
    }
    const index = mockMarketAvailabilityRows.findIndex(
      (row) => row.market === market,
    );
    const existing = index >= 0 ? mockMarketAvailabilityRows[index] : undefined;
    const next = {
      market,
      launched: launched ?? existing?.launched,
      withdrawals_enabled: withdrawalsEnabled ?? existing?.withdrawals_enabled,
      hold_reason:
        holdReason !== undefined ? holdReason.trim() : existing?.hold_reason,
      updated_at: new Date().toISOString(),
      updated_by: "mock-operator",
    };
    if (index >= 0) {
      mockMarketAvailabilityRows[index] = next;
    } else {
      mockMarketAvailabilityRows.push(next);
    }
    return ok(mockMarketAvailabilityView());
  }

  if (path[0] === "admin" && path[1] === "app-chrome") {
    const market = String(b.market ?? "").toUpperCase();
    if (!mockCountries.some((row) => row.iso2 === market)) {
      return jsonErr(400, {
        message: `Unknown country ${market}. Create it in Markets first.`,
      });
    }
    const features =
      b.features && typeof b.features === "object"
        ? (b.features as Record<string, unknown>)
        : {};
    const cells: { slot: string; destination: string }[] = [];
    if (b.bottom_nav_4 !== undefined) {
      const destination = String(b.bottom_nav_4);
      if (!["quest", "favorites", "hidden"].includes(destination)) {
        return jsonErr(400, {
          message: "bottom_nav_4 must be quest, favorites, or hidden",
        });
      }
      cells.push({ slot: "bottom_nav_4", destination });
    }
    if (features.golink !== undefined) {
      const destination = String(features.golink);
      if (!["hidden", "coming_soon", "live"].includes(destination)) {
        return jsonErr(400, {
          message: "features.golink must be hidden, coming_soon, or live",
        });
      }
      cells.push({ slot: "feature.golink", destination });
    }
    if (features.quest !== undefined) {
      const destination = String(features.quest);
      if (!["hidden", "live"].includes(destination)) {
        return jsonErr(400, {
          message: "features.quest must be hidden or live",
        });
      }
      cells.push({ slot: "feature.quest", destination });
    }
    for (const key of [
      "gogopass",
      "gototrack",
      "referral",
      "credit_score",
      "missing_order",
      "compare",
      "onboarding",
      "chat",
      "support_chat",
    ] as const) {
      if (features[key] === undefined) continue;
      const destination = String(features[key]);
      if (!["hidden", "live"].includes(destination)) {
        return jsonErr(400, {
          message: `features.${key} must be hidden or live`,
        });
      }
      cells.push({ slot: `feature.${key}`, destination });
    }
    const badges =
      b.feature_badges && typeof b.feature_badges === "object"
        ? (b.feature_badges as Record<string, unknown>)
        : {};
    const badgeKeys = [
      "golink",
      "quest",
      "gogopass",
      "gototrack",
      "referral",
      "credit_score",
      "missing_order",
      "compare",
      "onboarding",
    ] as const;
    for (const key of badgeKeys) {
      if (badges[key] === undefined) continue;
      const badge = String(badges[key]);
      if (!["none", "beta"].includes(badge)) {
        return jsonErr(400, {
          message: `feature_badges.${key} must be none or beta`,
        });
      }
      const slot = `feature.${key}`;
      const existing = cells.find((cell) => cell.slot === slot);
      if (existing) {
        (existing as { badge?: string }).badge = badge;
      } else {
        // Badge-only edit: keep resolved destination for that market
        const resolved = resolveAppChromeMatrix(mockAppChromeRows)[market];
        const destination = resolved?.features[key] ?? "live";
        cells.push({
          slot,
          destination: String(destination),
          badge,
        } as { slot: string; destination: string; badge?: string });
      }
    }
    if (b.mobile_density !== undefined) {
      const destination = String(b.mobile_density);
      if (!["3", "5"].includes(destination)) {
        return jsonErr(400, {
          message: "mobile_density must be 3 or 5",
        });
      }
      cells.push({ slot: "mobile.density", destination });
    }
    if (cells.length === 0) {
      return jsonErr(400, {
        message:
          "Name at least one of bottom_nav_4, features, feature_badges, or mobile_density.",
      });
    }
    const resolved = resolveAppChromeMatrix(mockAppChromeRows)[market];
    const nextTab =
      cells.find((cell) => cell.slot === "bottom_nav_4")?.destination ??
      resolved.bottom_nav_4;
    const nextQuest =
      cells.find((cell) => cell.slot === "feature.quest")?.destination ??
      resolved.features.quest;
    if (nextTab === "quest" && nextQuest === "hidden") {
      return jsonErr(409, {
        message:
          "Cannot put Quest on the 4th tab while GoGoQuest is off for this country.",
      });
    }
    for (const cell of cells) {
      const index = mockAppChromeRows.findIndex(
        (row) => row.market === market && row.slot === cell.slot,
      );
      const next = {
        market,
        slot: cell.slot,
        destination: cell.destination,
        ...("badge" in cell && (cell as { badge?: string }).badge !== undefined
          ? { badge: (cell as { badge?: string }).badge }
          : {}),
        updated_at: new Date().toISOString(),
        updated_by: "mock-operator",
      };
      if (index >= 0) {
        mockAppChromeRows[index] = next;
      } else {
        mockAppChromeRows.push(next);
      }
    }
    return ok(mockAppChromeView());
  }

  if (path[0] === "admin" && path[1] === "update-conversion" && path[2]) {
    const conversionId = parseInt(path[2], 10);
    if (Number.isNaN(conversionId)) {
      return jsonErr(400, { message: "Invalid conversion ID" });
    }
    const item = mockConversions.find(
      (conversion) => conversion.conversion_id === conversionId,
    );
    if (!item) {
      return jsonErr(404, { message: "Conversion not found" });
    }
    // Production treats this endpoint as a provider re-pull and accepts no
    // editable fields. The mock deliberately leaves the row unchanged instead
    // of inventing an approval/status mutation contract.
    return ok({
      message: "Conversion refresh simulated",
      conversion_id: conversionId,
    });
  }

  if (
    path[0] === "point" &&
    path[1] === "admin-quest" &&
    path[2] &&
    path[3] === "campaign"
  ) {
    const quest = mockQuestStore.find((q) => q._id === path[2]);
    if (!quest) return jsonErr(404, { message: "Quest not found" });

    const expectedCampaignRevision = Number(
      mockBodyField(body, "campaign_revision"),
    );
    const currentCampaignRevision = Number(quest.campaign_revision ?? 0);
    if (
      !Number.isSafeInteger(expectedCampaignRevision) ||
      expectedCampaignRevision < 0 ||
      expectedCampaignRevision !== currentCampaignRevision
    ) {
      return jsonErr(409, {
        code: "QUEST_CONFIG_REVISION_CONFLICT",
        message: "This quest changed while you were editing. Reload and retry.",
      });
    }

    quest.start_date = mockBodyField(body, "start_date") || quest.start_date;
    quest.end_date = mockBodyField(body, "end_date") || quest.end_date;
    quest.facebook_page = mockBodyField(body, "facebook_page");
    quest.facebook_post = mockBodyField(body, "facebook_post");
    quest.line = mockBodyField(body, "line");
    for (const field of [
      "banner_en",
      "banner_th",
      "sub_banner_en",
      "sub_banner_th",
    ] as const) {
      if (mockBodyHasField(body, field)) {
        quest[field] = mockBodyField(body, field);
      }
    }
    quest.campaign_revision = currentCampaignRevision + 1;
    quest.updatedAt = new Date().toISOString();
    return ok(quest);
  }

  if (
    path[0] === "point" &&
    path[1] === "admin-quest" &&
    path[2] &&
    path[3] === "rewards"
  ) {
    const quest = mockQuestStore.find((q) => q._id === path[2]);
    if (!quest) return jsonErr(404, { message: "Quest not found" });

    const rawRewards = Array.isArray((b as { rewards?: unknown[] }).rewards)
      ? ((b as { rewards: unknown[] }).rewards as Array<
          Record<string, unknown>
        >)
      : [];
    const seenRanks = new Set<number>();
    const rewards: MockQuestReward[] = [];
    for (const raw of rawRewards) {
      const rank = Number(raw.rank);
      const reward = Number(raw.reward);
      const currency = String(raw.currency ?? "THB")
        .trim()
        .toUpperCase();
      if (!Number.isInteger(rank) || rank < 1 || rank > 1000) {
        return jsonErr(400, { message: "Invalid reward rank" });
      }
      if (seenRanks.has(rank)) {
        return jsonErr(400, { message: "Duplicate reward rank" });
      }
      if (!Number.isFinite(reward) || reward < 0 || reward > 1000000) {
        return jsonErr(400, { message: "Invalid reward amount" });
      }
      if (!currency || currency.length > 12) {
        return jsonErr(400, { message: "Invalid reward currency" });
      }
      seenRanks.add(rank);
      rewards.push({ rank, reward, currency });
    }

    const mode = String(
      (b as { reward_distribution_mode?: unknown }).reward_distribution_mode ??
        quest.reward_distribution_mode,
    ) as MockQuestRewardDistributionMode;
    if (!["manual", "campaign_end", "after_days"].includes(mode)) {
      return jsonErr(400, { message: "Invalid reward distribution mode" });
    }
    const delayDays =
      mode === "after_days"
        ? Number(
            (b as { reward_distribution_delay_days?: unknown })
              .reward_distribution_delay_days ??
              quest.reward_distribution_delay_days ??
              7,
          )
        : 0;
    if (
      !Number.isInteger(delayDays) ||
      delayDays < (mode === "after_days" ? 1 : 0) ||
      delayDays > 365
    ) {
      return jsonErr(400, { message: "Invalid reward distribution delay" });
    }

    quest.rewards = rewards.sort((a, b) => a.rank - b.rank);
    quest.reward_distribution_mode = mode;
    quest.reward_distribution_delay_days = delayDays;
    quest.reward_distribution_scheduled_at = rewardDistributionScheduledAt(
      quest,
      mode,
      delayDays,
    );
    quest.updatedAt = new Date().toISOString();
    return ok(quest);
  }

  if (
    path[0] === "point" &&
    path[1] === "admin-quest" &&
    path[2] &&
    path[3] === "tasks"
  ) {
    const quest = mockQuestStore.find((q) => q._id === path[2]);
    if (!quest) return jsonErr(404, { message: "Quest not found" });
    const expectedConfigRevision = Number(b.expected_config_revision);
    const currentConfigRevision = Number(quest.config_revision ?? 0);
    if (
      !Number.isSafeInteger(expectedConfigRevision) ||
      expectedConfigRevision < 0 ||
      expectedConfigRevision !== currentConfigRevision
    ) {
      return jsonErr(409, {
        code: "QUEST_CONFIG_REVISION_CONFLICT",
        message: "Quest task configuration changed. Reload and try again.",
      });
    }
    const rewardModel = String(
      b.reward_model ?? quest.reward_model ?? "legacy_v1",
    );
    if (rewardModel !== "legacy_v1" && rewardModel !== "task_v2") {
      return jsonErr(400, { message: "Invalid quest reward model" });
    }
    const timezone = String(b.timezone ?? quest.timezone ?? "Asia/Bangkok");
    if (timezone !== "Asia/Bangkok") {
      return jsonErr(400, { message: "Quest timezone must be Asia/Bangkok" });
    }
    const rawTasks = Array.isArray((b as { tasks?: unknown[] }).tasks)
      ? ((b as { tasks: unknown[] }).tasks as Array<Record<string, unknown>>)
      : [];
    const existingTasksByKey = new Map(
      quest.tasks.map((task) => [task.task_key, task]),
    );
    const seenOffers = new Set<string>();
    const seenTaskKeys = new Set<string>();
    const tasks: MockQuestTask[] = [];
    for (const raw of rawTasks) {
      const taskType = String(raw.task_type ?? "");
      if (
        taskType !== "brand_purchase" &&
        taskType !== "friend_referral" &&
        taskType !== "spend_target"
      ) {
        return jsonErr(400, { message: "Quest task_type is invalid" });
      }
      if (rewardModel === "legacy_v1" && taskType !== "brand_purchase") {
        return jsonErr(400, {
          message: "legacy_v1 quests support only brand_purchase tasks",
        });
      }
      const points = Number(raw.points ?? raw.extra_point);
      if (!Number.isSafeInteger(points) || points < 2 || points > 10000) {
        return jsonErr(400, { message: "Invalid quest task points" });
      }
      const requestedTaskKey = String(raw.task_key ?? "").trim();
      const existingTask = requestedTaskKey
        ? existingTasksByKey.get(requestedTaskKey)
        : undefined;
      if (requestedTaskKey && !existingTask) {
        return jsonErr(400, {
          message:
            "Quest task task_key is server-owned and does not belong to this quest",
        });
      }
      if (requestedTaskKey && seenTaskKeys.has(requestedTaskKey)) {
        return jsonErr(400, { message: "Duplicate quest task key" });
      }

      const wordingEn = String(raw.wording_en ?? raw.wording ?? "").trim();
      const wordingTh = String(raw.wording_th ?? "").trim();
      if (!wordingEn && !wordingTh) {
        return jsonErr(400, {
          message:
            "Quest task requires customer-visible wording in English or Thai",
        });
      }
      const common = {
        task_key: requestedTaskKey || newMockQuestTaskKey(),
        points,
        sort_order: tasks.length,
        enabled: raw.enabled !== false,
        wording: wordingEn || wordingTh,
        wording_en: wordingEn,
        wording_th: wordingTh,
        notes: String(raw.notes ?? "").trim(),
      };

      let normalizedTask: MockQuestTask;
      if (taskType === "brand_purchase") {
        const offerId = String(raw.offer ?? "");
        const offer = (mockOffers as MockOffer[]).find(
          (item) => item._id === offerId && item.disabled !== true,
        );
        if (!offer) {
          return jsonErr(400, {
            message: "Quest task offer is not valid",
          });
        }
        if (seenOffers.has(offerId)) {
          return jsonErr(400, { message: "Duplicate quest task offer" });
        }
        seenOffers.add(offerId);
        normalizedTask = {
          ...common,
          task_type: "brand_purchase",
          offer,
          offer_id: Number(offer.offer_id),
          merchant_id: Number(offer.merchant_id),
          extra_point: points,
        };
      } else if (taskType === "friend_referral") {
        const completionRule = String(raw.completion_rule ?? "");
        if (
          completionRule !== "account_created" &&
          completionRule !== "first_earning_conversion"
        ) {
          return jsonErr(400, {
            message: "Quest referral completion_rule is invalid",
          });
        }
        normalizedTask = {
          ...common,
          task_type: "friend_referral",
          completion_rule: completionRule,
        };
      } else {
        const target = Number(raw.target_thb_minor);
        if (
          raw.spend_scope !== "any_shop_via_ggc" ||
          !Number.isSafeInteger(target) ||
          target < 1
        ) {
          return jsonErr(400, { message: "Quest spend target is invalid" });
        }
        normalizedTask = {
          ...common,
          task_type: "spend_target",
          spend_scope: "any_shop_via_ggc",
          target_thb_minor: target,
        };
      }

      if (
        existingTask &&
        JSON.stringify(mockQuestTaskIdentity(existingTask)) !==
          JSON.stringify(mockQuestTaskIdentity(normalizedTask))
      ) {
        normalizedTask.task_key = newMockQuestTaskKey();
      }
      if (seenTaskKeys.has(normalizedTask.task_key)) {
        return jsonErr(400, { message: "Duplicate quest task key" });
      }
      seenTaskKeys.add(normalizedTask.task_key);
      tasks.push(normalizedTask);
    }

    const previousTaskOfferIds = new Set(
      quest.tasks
        .filter(
          (task): task is MockBrandPurchaseQuestTask =>
            task.task_type === "brand_purchase",
        )
        .map((task) =>
          typeof task.offer === "string" ? task.offer : task.offer._id,
        ),
    );
    for (const offer of mockOffers as MockOffer[]) {
      if (previousTaskOfferIds.has(offer._id)) offer.extra_point = 1;
    }
    for (const task of tasks.filter(
      (item): item is MockBrandPurchaseQuestTask =>
        item.task_type === "brand_purchase",
    )) {
      const offer =
        typeof task.offer === "string"
          ? (mockOffers as MockOffer[]).find((o) => o._id === task.offer)
          : task.offer;
      if (offer && task.enabled) offer.extra_point = task.points;
    }

    quest.tasks = tasks;
    quest.reward_model = rewardModel;
    quest.timezone = "Asia/Bangkok";
    if (b.audience && typeof b.audience === "object") {
      quest.audience = b.audience as MockQuest["audience"];
    }
    if (b.reward_caps && typeof b.reward_caps === "object") {
      quest.reward_caps = b.reward_caps as MockQuest["reward_caps"];
    }
    quest.config_revision = currentConfigRevision + 1;
    quest.updatedAt = new Date().toISOString();
    return ok(quest);
  }

  if (path[0] === "admin" && path[1] === "update-fee-rate") {
    const patch = b as Record<string, unknown>;
    Object.assign(mockFee[0], patch, { updatedAt: new Date().toISOString() });
    return ok({ ...mockFee[0] });
  }

  if (path[0] === "admin" && path[1] === "update-category" && path[2]) {
    const categoryId = path[2];
    // Look up seeded AND runtime-created categories (Policy Management "Create
    // New" pushes into createdCategories) so their icon/banner can be edited.
    const cat =
      mockCategories.find((c) => c._id === categoryId) ??
      createdCategories.find((c) => c._id === categoryId);
    if (!cat) {
      return jsonErr(404, { message: "Category not found" });
    }
    const readCategoryField = (key: "name" | "image" | "banner") => {
      const value =
        body &&
        typeof body === "object" &&
        "get" in body &&
        typeof (body as { get: (name: string) => unknown }).get === "function"
          ? (body as { get: (name: string) => unknown }).get(key)
          : (b as Record<string, unknown>)[key];
      if (typeof File !== "undefined" && value instanceof File) {
        return value.size > 0
          ? `${key === "banner" ? "category-banner" : "category"}/${categoryId}/${Date.now()}-${value.name}`
          : "";
      }
      return typeof value === "string" ? value : "";
    };
    const name = readCategoryField("name");
    const image = readCategoryField("image");
    const banner = readCategoryField("banner");
    if (name.trim().length > 0) {
      cat.name = name.trim();
    }
    if (image.length > 0) {
      cat.image = image;
    }
    if (banner.length > 0) {
      cat.banner = banner;
    }
    cat.updatedAt = new Date().toISOString();
    return ok({
      success: true,
      message: "Category updated successfully",
      data: cat,
    });
  }

  // #5438 slice 3: the program page's one-step accept of a held partner
  // currency, by the contract rule the API applies: the held currency and
  // the caps typed again in one write, the 409 with its code when the
  // program holds no such currency, and the 400 for a cap not typed again.
  if (
    path[0] === "admin" &&
    path[1] === "offer" &&
    path[2] &&
    path[3] === "partner-currency" &&
    path.length === 4
  ) {
    const offer = mockOffers.find((o) => o._id === path[2]) as
      Offer | undefined;
    if (!offer) {
      return jsonErr(404, { statusCode: 404, message: "Offer not found" });
    }
    // The mock has no switch: it serves a held record as the API does at 1.
    const check = checkAdminV2PartnerCurrencyAccept({
      program: offer,
      body: b,
      guardOn: true,
    });
    if (check.ok === false) {
      return jsonErr(check.status, {
        statusCode: check.status,
        ...(check.code ? { code: check.code } : {}),
        message: check.message,
      });
    }
    offer.currency = check.write.currency;
    (offer as Offer & { cap_currency?: string }).cap_currency =
      check.write.cap_currency;
    if (check.write.max_cap !== undefined) offer.max_cap = check.write.max_cap;
    if (check.write.upsize_max_cap !== undefined) {
      offer.upsize_max_cap = check.write.upsize_max_cap;
    }
    delete offer.partner_currency_held;
    return ok(offer);
  }

  if (path[0] === "admin" && path[1] === "update-offer" && path[2]) {
    // #4969 (BE-26 fee): the GoGoCash fee mode, checked first, as the API's
    // DTO checks it before the program is read: `auto` or `manual` is stored,
    // a save that sends none leaves the stored one, and any other value
    // (null too) is the API's 400 and changes nothing.
    const sentFeeMode = (body as Record<string, unknown> | null | undefined)
      ?.fee_mode;
    if (sentFeeMode !== undefined && !isProgramFeeMode(sentFeeMode)) {
      return jsonErr(400, {
        statusCode: 400,
        message: `fee_mode must be one of the following values: ${ADMIN_V2_PROGRAM_FEE_MODES.join(", ")}`,
      });
    }
    const offerId = path[2];
    const offer = mockOffers.find((o) => o._id === offerId) as
      Offer | undefined;
    if (!offer) {
      return jsonErr(404, { message: "Offer not found" });
    }
    const b = body as Record<string, string | undefined>;
    // #4365: the upsize Max cap's currency, checked by the API's rule before
    // anything changes and never stored (read it from the program currency).
    // A positive cap sent with none is refused with the API's code too.
    const upsizeCurrency = checkAdminV2UpsizeMaxCapCurrency({
      sentCap:
        b.upsize_max_cap === undefined
          ? undefined
          : b.upsize_max_cap === "" || b.upsize_max_cap == null
            ? null
            : Number(b.upsize_max_cap),
      sentCurrency:
        b.upsize_max_cap_currency === undefined
          ? undefined
          : (b.upsize_max_cap_currency ?? null),
      storedCap: offer.upsize_max_cap,
      programCurrency: offer.currency,
    });
    if (!upsizeCurrency.ok) {
      return jsonErr(400, {
        ...(upsizeCurrency.code ? { code: upsizeCurrency.code } : {}),
        message: upsizeCurrency.message,
      });
    }
    if (b.offer_name_display != null) {
      offer.offer_name_display = b.offer_name_display;
    }
    if (b.lookup_value !== undefined) {
      offer.lookup_value = (b.lookup_value ?? "").trim();
    }
    if (b.disabled != null) {
      offer.disabled = b.disabled === "true";
    }
    if (b.commission_store != null && b.commission_store !== "") {
      const n = Number(b.commission_store);
      if (Number.isFinite(n)) offer.commission_store = n;
    }
    if (isProgramFeeMode(sentFeeMode)) {
      offer.fee_mode = sentFeeMode;
    }
    if (b.competitor_rates != null && b.competitor_rates !== "") {
      try {
        const parsed: unknown = JSON.parse(String(b.competitor_rates));
        if (Array.isArray(parsed)) {
          offer.competitor_rates = parsed as Offer["competitor_rates"];
        }
      } catch {
        // Ignore invalid JSON so a mock save cannot store garbage.
      }
    }
    if (b.max_cap != null && b.max_cap !== "") {
      const n = Number(b.max_cap);
      if (Number.isFinite(n)) offer.max_cap = n;
    }
    if (b.extra_store != null) {
      offer.extra_store = b.extra_store === "true";
    }
    if (b.upsize_start_date !== undefined) {
      offer.upsize_start_date = b.upsize_start_date || null;
    }
    if (b.upsize_end_date !== undefined) {
      offer.upsize_end_date = b.upsize_end_date || null;
    }
    if (b.upsize_start_time !== undefined) {
      offer.upsize_start_time = b.upsize_start_time || null;
    }
    if (b.upsize_end_time !== undefined) {
      offer.upsize_end_time = b.upsize_end_time || null;
    }
    if (b.upsize_all_product_types != null) {
      offer.upsize_all_product_types = b.upsize_all_product_types === "true";
    }
    if (b.upsize_special_commission !== undefined) {
      offer.upsize_special_commission =
        b.upsize_special_commission === "" ||
        b.upsize_special_commission == null
          ? null
          : Number(b.upsize_special_commission);
    }
    if (b.upsize_max_cap !== undefined) {
      offer.upsize_max_cap =
        b.upsize_max_cap === "" || b.upsize_max_cap == null
          ? null
          : Number(b.upsize_max_cap);
    }
    if (b.upsize_product_types != null) {
      try {
        const parsed: unknown = JSON.parse(b.upsize_product_types);
        offer.upsize_product_types = normalizeOfferProductTypes(parsed);
      } catch {
        /* ignore invalid JSON */
      }
    }
    if (b.product_types != null) {
      try {
        const parsed: unknown = JSON.parse(b.product_types);
        offer.product_types = normalizeOfferProductTypes(parsed);
      } catch {
        /* ignore invalid JSON */
      }
    }
    if (b.all_product_types != null) {
      offer.all_product_types = b.all_product_types === "true";
    }
    if (b.admin_commission_info != null) {
      try {
        const parsed = JSON.parse(b.admin_commission_info) as string[];
        offer.admin_commission_info = Array.isArray(parsed)
          ? parsed.map((s) => String(s).trim()).filter(Boolean)
          : [];
      } catch {
        /* ignore invalid JSON */
      }
    }
    if (b.logo_desktop) offer.logo_desktop = b.logo_desktop;
    if (b.logo_mobile) offer.logo_mobile = b.logo_mobile;
    if (b.banner) offer.banner = b.banner;
    if (b.banner_mobile) offer.banner_mobile = b.banner_mobile;
    if (b.logo_circle) offer.logo_circle = b.logo_circle;

    if (b.policy_category_id !== undefined) {
      const id = (b.policy_category_id ?? "").trim();
      offer.policy_category_id = id || null;
      if (id) {
        const cat = mockCategories.find((c) => c._id === id);
        offer.active_policy = cat?.name ?? id;
      } else {
        offer.active_policy = offer.categories;
      }
    }
    if (b.custom_terms !== undefined) {
      const t = (b.custom_terms ?? "").trim();
      offer.custom_terms = t.length > 0 ? t : null;
    }
    if (b.note_to_user !== undefined) {
      const t = (b.note_to_user ?? "").trim();
      offer.note_to_user = t.length > 0 ? t : null;
    }
    // Cashback tracking period (mirrors the real API: absent key = no change).
    if (b.tracking_period_mode !== undefined) {
      offer.tracking_period_mode =
        b.tracking_period_mode === "manual" ? "manual" : "auto";
    }
    if (b.tracking_days !== undefined) {
      const n = Number(b.tracking_days);
      if (Number.isInteger(n) && n >= 1 && n <= 365) offer.tracking_days = n;
    }
    if (b.confirm_days !== undefined) {
      const n = Number(b.confirm_days);
      if (Number.isInteger(n) && n >= 1 && n <= 365) offer.confirm_days = n;
    }
    if (b.affiliate_network_id !== undefined) {
      const id = (b.affiliate_network_id ?? "").trim();
      if (id && AFFILIATE_NETWORKS.some((n) => n.id === id)) {
        offer.affiliate_partner = affiliateNetworkName(id);
      }
    }
    if (b.deeplink_store_id !== undefined) {
      // Match production: free-text advertiser line (input+datalist), not a
      // curated allow-list. Empty string clears back to unset.
      const sid = (b.deeplink_store_id ?? "").trim();
      offer.deeplink_store_id = sid.length > 0 ? sid : null;
    }
    // #1203 — partner-info save posts tracking_link; ignoring it made local
    // mock saves look successful while the URL snapped back on refresh.
    if (b.tracking_link !== undefined) {
      const link = (b.tracking_link ?? "").trim();
      if (link.length > 0) {
        offer.tracking_link = link;
      }
    }
    // #3054: the mock stores the page and does not check it (the API does).
    // An empty value clears it, as the API does.
    if (b.shop_now_url !== undefined) {
      const page = (b.shop_now_url ?? "").trim();
      offer.shop_now_url = page.length > 0 ? page : null;
    }
    if (b.offer_display_tags != null) {
      try {
        const parsed: unknown = JSON.parse(b.offer_display_tags);
        offer.offer_display_tags = normalizeOfferDisplayTags(parsed);
      } catch {
        /* ignore invalid JSON */
      }
    }

    offer.datetime_updated = new Date();
    return ok({ success: true, message: "Offer updated", data: offer });
  }

  if (
    path[0] === "admin" &&
    path[1] === "commission-management" &&
    path[2] === "deeplink"
  ) {
    const raw = body as { offerId?: string; deeplink?: string };
    const id = (raw.offerId ?? "").trim();
    const deeplink = (raw.deeplink ?? "").trim();
    if (!id || !deeplink) {
      return jsonErr(400, {
        message: "offerId and tracking link URL are required",
      });
    }
    const offer = mockOffers.find((o) => o._id === id);
    if (!offer) {
      return jsonErr(404, { message: "Offer not found" });
    }
    commissionAppDeeplinkByOfferId.set(id, deeplink);
    return ok({ success: true, data: { offerId: id, deeplink } });
  }

  if (joined === "admin/profile") {
    const username = String(b.username ?? "").trim();
    if (username.length < 2 || username.length > 80) {
      return jsonErr(400, {
        message: "Display name must be between 2 and 80 characters",
      });
    }
    mockAdminUsers[0] = {
      ...mockAdminUsers[0],
      username,
      updatedAt: new Date().toISOString(),
    };
    const user = mockAdminUsers[0];
    return ok({
      _id: user._id,
      username: user.username,
      email: user.email,
      role: user.role,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      scope: user.scope,
      countrySet: user.countrySet,
      permissions: getRoleDef(user.role)?.permissions ?? [],
    });
  }

  if (path[0] === "admin" && path.length === 2) {
    // #5705: the API's DTO checks the expected role and countries before the
    // service reads anything.
    const expectedProblem = mockAdminExpectedFieldsProblem(b);
    if (expectedProblem) return jsonErr(400, { message: expectedProblem });
    // AdminService.update reads the role before anything else and refuses a
    // body without one, so a scope-only PATCH is a 400 here too.
    const role = typeof b.role === "string" ? b.role.trim() : "";
    if (!role || role.length > 64) {
      return jsonErr(400, {
        message: "The admin role you provided is not valid.",
      });
    }
    const idx = mockAdminUsers.findIndex((u) => u._id === path[1]);
    if (idx === -1) return jsonErr(404, { message: "Admin user not found" });
    const patch: Partial<(typeof mockAdminUsers)[number]> = { role };
    if (typeof b.username === "string") patch.username = b.username;
    if (typeof b.email === "string") patch.email = b.email;
    if (typeof b.status === "string")
      patch.status = b.status as "active" | "pending";
    if (b.scope !== undefined) {
      const parsedScope = mockAdminGeoScopeFromBody(b.scope);
      if ("error" in parsedScope) {
        return jsonErr(400, { message: parsedScope.error });
      }
      patch.scope = parsedScope.scope;
      if (parsedScope.scope.kind === "hq") patch.countrySet = "all";
      if (parsedScope.scope.kind === "country") {
        patch.countrySet = parsedScope.scope.countryCodes ?? [];
      }
    }
    // #5705: the API's AdminService.update refuses a save made from an older
    // read (the role or countries the page read are no longer stored), with
    // the same contract rule and words, and writes nothing.
    const conflict = mockAdminUpdateConflict(mockAdminUsers[idx], b);
    if (conflict) {
      return jsonErr(409, {
        statusCode: 409,
        code: conflict,
        message:
          conflict === ADMIN_V2_ADMIN_ROLE_CHANGED_CODE
            ? ADMIN_V2_ADMIN_ROLE_CHANGED_MESSAGE
            : ADMIN_V2_ADMIN_SCOPE_CHANGED_MESSAGE,
      });
    }
    mockAdminUsers[idx] = {
      ...mockAdminUsers[idx],
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    return ok(mockAdminUsers[idx]);
  }

  if (
    path[0] === "admin" &&
    path[1] === "product-access" &&
    path.length === 3
  ) {
    const product = path[2];
    if (product !== "compare") {
      return jsonErr(404, { message: "Unknown product" });
    }
    const mode = String(b.mode ?? "");
    if (mode !== "off" && mode !== "allowlist" && mode !== "everyone") {
      return jsonErr(400, { message: "Bad mode" });
    }
    mockProductAccessModes[product] = mode;
    return ok({ product, mode });
  }

  if (
    path[0] === "admin" &&
    path[1] === "withdraw-fee-coupons" &&
    path.length === 3
  ) {
    const id = path[2];
    const idx = mockWithdrawFeeCoupons.findIndex((row) => row._id === id);
    if (idx < 0) {
      return jsonErr(404, { message: "Coupon not found" });
    }
    const current = mockWithdrawFeeCoupons[idx];
    const discountMode =
      typeof b.discount_mode === "string"
        ? b.discount_mode
        : current.discount_mode;
    if (
      discountMode !== "fixed" &&
      discountMode !== "percent" &&
      discountMode !== "waive"
    ) {
      return jsonErr(400, { message: "Bad discount_mode" });
    }
    const next: MockWithdrawFeeCoupon = {
      ...current,
      name:
        typeof b.name === "string" && b.name.trim()
          ? b.name.trim()
          : current.name,
      discount_mode: discountMode,
      discount_value:
        discountMode === "waive"
          ? 0
          : typeof b.discount_value === "number"
            ? b.discount_value
            : current.discount_value,
      start_at: typeof b.start_at === "string" ? b.start_at : current.start_at,
      end_at: typeof b.end_at === "string" ? b.end_at : current.end_at,
      disabled: typeof b.disabled === "boolean" ? b.disabled : current.disabled,
      unlimited_quantity:
        typeof b.unlimited_quantity === "boolean"
          ? b.unlimited_quantity
          : current.unlimited_quantity,
      // As the API (#5157): an edit that changes only Total uses sends
      // `quantity` alone.
      quantity: typeof b.quantity === "number" ? b.quantity : current.quantity,
      usage_per_user:
        typeof b.usage_per_user === "number"
          ? b.usage_per_user
          : current.usage_per_user,
    };
    mockWithdrawFeeCoupons[idx] = next;
    return ok(next);
  }

  if (joined === "point/admin-referral-programme") {
    /*
     * #5239: the API's refusals in its own words and order: the DTO's field
     * rules (the global pipe runs first), then the payouts hold saved on its
     * own, then the service's period rules on the record the save would leave
     * behind.
     */
    const fieldRefusal = mockBonusPeriodFieldRefusal(b);
    if (fieldRefusal) return jsonErr(400, { message: fieldRefusal });
    // #3960: the optional Pause and Resume reason, in the DTO's one answer
    // (the contract's rule: text, 500 code points, no control or direction marks).
    const holdReasonProblem = adminV2ReferralHoldReasonProblem(b.hold_reason);
    if (holdReasonProblem) {
      return jsonErr(400, { message: holdReasonProblem });
    }
    if (
      typeof b.referral_bonus_paused === "boolean" &&
      Object.keys(b).some(
        (field) =>
          field !== "referral_bonus_paused" &&
          field !== "hold_reason" &&
          b[field] !== undefined,
      )
    ) {
      return jsonErr(400, { message: MOCK_REFERRAL_HOLD_ALONE_MESSAGE });
    }
    // A reason belongs to a Pause or a Resume (a blank one is none), and is
    // saved to Platform activity only, never to the programme (#3960).
    if (
      adminV2ReferralHoldReasonText(b.hold_reason) !== null &&
      typeof b.referral_bonus_paused !== "boolean"
    ) {
      return jsonErr(400, {
        message: ADMIN_V2_REFERRAL_HOLD_REASON_NEEDS_HOLD_MESSAGE,
      });
    }
    const ruleRefusal = mockBonusPeriodRuleRefusal(b);
    if (ruleRefusal) return jsonErr(400, { message: ruleRefusal });

    for (const [field, value] of Object.entries(b)) {
      // #3960: the reason is not a programme field; it never reaches the copy.
      if (field === "hold_reason") continue;
      /*
       * The campaign fields are the only ones here that can be CLEARED, so
       * they cannot ride the copy/number loop below: that loop reads an empty
       * value as "no change", which would leave yesterday's campaign quietly
       * running after an operator emptied the boxes to switch it off. Dates
       * are kept as the API answers them, ISO instants.
       */
      if (field.startsWith("bonus_period_")) {
        if (value === null) delete mockReferralCampaign[field];
        else if (typeof value === "string") {
          // #5239: a day is the whole Bangkok day, answered in Bangkok time.
          mockReferralCampaign[field] = mockBonusPeriodInstant(
            field === "bonus_period_starts_at" ? "start" : "end",
            value,
          );
        } else mockReferralCampaign[field] = value as number;
        continue;
      }
      // #5239: the two switches, kept as booleans the way the API keeps them.
      if (
        field === "referral_bonus_enabled" ||
        field === "referral_bonus_paused"
      ) {
        if (typeof value === "boolean") mockReferralSwitches[field] = value;
        continue;
      }
      if (typeof value === "number" && field.startsWith("inviter_")) {
        mockReferralReward[field] = value;
        continue;
      }
      if (typeof value !== "string") continue;
      const text = value.trim();
      if (text) mockReferralProgrammeCopy[field] = text;
      else delete mockReferralProgrammeCopy[field];
    }
    return ok({
      referral_bonus_percent:
        mockReferralReward.inviter_reward_percent ?? mockReferralBonusPercent(),
      copy: { ...mockReferralProgrammeCopy },
      reward: {
        ...mockReferralReward,
        ...mockReferralSwitches,
        ...MOCK_NO_BONUS_PERIOD,
        ...mockReferralCampaign,
      },
      errors: [],
    });
  }

  return jsonErr(404, { message: `Mock endpoint not found: PATCH /${joined}` });
}

/**
 * Whatever an operator has typed into the Referral programme page in this
 * process. Empty by default, which is the real starting state: nothing
 * overridden, and the card showing the copy that ships in the app.
 */
const mockReferralProgrammeCopy: Record<string, string> = {};

/**
 * The inviter reward numbers, in this process. Seeded with the shipped
 * defaults so the section opens on the same values a fresh environment runs.
 */
const mockReferralReward: Record<string, number> = {
  inviter_reward_percent: 15,
  inviter_max_cap: 0,
  inviter_max_conversions: 10,
};

/**
 * The special bonus period, in this process. Empty by default, which is the
 * real starting state: no campaign set, and the everyday numbers above in
 * force on their own.
 *
 * Held apart from mockReferralReward because these are not all numbers — two
 * are dates — and because every one of them can be absent, which is a
 * meaningful state here rather than a missing value. Absent means "the
 * everyday number applies inside the window too".
 */
const mockReferralCampaign: Record<string, string | number> = {};

/**
 * #5239: the two switches, in this process, as booleans the way the API keeps
 * them. Seeded with the API's defaults: the bonus off and payouts running.
 */
const mockReferralSwitches: Record<string, boolean> = {
  referral_bonus_enabled: false,
  referral_bonus_paused: false,
};

/** The period as the API answers it when none is set: four nulls (#5239). */
const MOCK_NO_BONUS_PERIOD = {
  bonus_period_starts_at: null,
  bonus_period_ends_at: null,
  bonus_period_max_conversions: null,
  bonus_period_max_cap: null,
};

/** SaveReferralProgrammeDto's words (apps/api/src/point/dto/save-referral-programme.dto.ts). */
const MOCK_BONUS_PERIOD_WORDS = {
  starts:
    "bonus_period_starts_at must be a date like 2026-11-01, or null to clear it",
  ends: "bonus_period_ends_at must be a date like 2026-11-30, or null to clear it",
  conversions:
    "bonus_period_max_conversions must be a whole number of 0 or more (0 means no limit), or null",
  conversionsCeiling: "bonus_period_max_conversions cannot be more than 1000",
  cap: "bonus_period_max_cap must be an amount of 0 or more (0 means no ceiling), or null",
  capDecimals: "bonus_period_max_cap can have at most 2 decimal places",
  capNegative: "bonus_period_max_cap cannot be negative. Use 0 for no ceiling.",
  capCeiling: "bonus_period_max_cap cannot be more than 100000000",
};

/** ReferralProgrammeService's words (apps/api/src/point/referral-programme.service.ts). */
const MOCK_REFERRAL_HOLD_ALONE_MESSAGE =
  "Nothing was saved. Pausing or resuming payouts must be saved on its own, without other changes. Reload the page and try again.";
const MOCK_BONUS_PERIOD_NOT_SAVED = "The special bonus period was not saved.";

const MOCK_BONUS_PERIOD_DATE =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

/** A real calendar day, in one of the two shapes the API takes. */
function mockIsBonusPeriodDate(value: unknown): boolean {
  if (typeof value !== "string" || !MOCK_BONUS_PERIOD_DATE.test(value)) {
    return false;
  }
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  const calendar = new Date(Date.UTC(year, month - 1, day));
  return (
    calendar.getUTCFullYear() === year &&
    calendar.getUTCMonth() === month - 1 &&
    calendar.getUTCDate() === day &&
    !Number.isNaN(new Date(value).getTime())
  );
}

/** hasAtMostDecimalPlaces from apps/api/src/common/admin-money-amount.ts. */
function mockHasAtMostDecimalPlaces(value: number, maximum: number): boolean {
  const [coefficient, exponentRaw] = value.toString().toLowerCase().split("e");
  const fractionLength = coefficient.split(".")[1]?.length ?? 0;
  const exponent = exponentRaw === undefined ? 0 : Number(exponentRaw);
  return (
    Number.isSafeInteger(exponent) &&
    Math.max(0, fractionLength - exponent) <= maximum
  );
}

/**
 * The DTO's refusal of a period field, in its words, or null. A value of the
 * wrong type gets the type rule only; the API also lists its other rules.
 */
function mockBonusPeriodFieldRefusal(
  body: Record<string, unknown>,
): string | null {
  const words: string[] = [];
  const sent = (field: string) =>
    body[field] !== undefined && body[field] !== null;
  if (
    sent("bonus_period_starts_at") &&
    !mockIsBonusPeriodDate(body.bonus_period_starts_at)
  ) {
    words.push(MOCK_BONUS_PERIOD_WORDS.starts);
  }
  if (
    sent("bonus_period_ends_at") &&
    !mockIsBonusPeriodDate(body.bonus_period_ends_at)
  ) {
    words.push(MOCK_BONUS_PERIOD_WORDS.ends);
  }
  const conversions = body.bonus_period_max_conversions;
  if (sent("bonus_period_max_conversions")) {
    if (
      typeof conversions !== "number" ||
      !Number.isInteger(conversions) ||
      conversions < 0
    ) {
      words.push(MOCK_BONUS_PERIOD_WORDS.conversions);
    } else if (conversions > 1000) {
      words.push(MOCK_BONUS_PERIOD_WORDS.conversionsCeiling);
    }
  }
  const cap = body.bonus_period_max_cap;
  if (sent("bonus_period_max_cap")) {
    if (typeof cap !== "number" || !Number.isFinite(cap)) {
      words.push(MOCK_BONUS_PERIOD_WORDS.cap);
    } else {
      if (!mockHasAtMostDecimalPlaces(cap, 2)) {
        words.push(MOCK_BONUS_PERIOD_WORDS.capDecimals);
      }
      if (cap < 0) words.push(MOCK_BONUS_PERIOD_WORDS.capNegative);
      if (cap > 100000000) words.push(MOCK_BONUS_PERIOD_WORDS.capCeiling);
    }
  }
  return words.length > 0 ? words.join(", ") : null;
}

/** The service's period rules on the record the save would leave, or null. */
function mockBonusPeriodRuleRefusal(
  body: Record<string, unknown>,
): string | null {
  const dateAfter = (
    field: "bonus_period_starts_at" | "bonus_period_ends_at",
  ) => {
    const value =
      body[field] !== undefined ? body[field] : mockReferralCampaign[field];
    return typeof value === "string"
      ? Date.parse(
          mockBonusPeriodInstant(
            field === "bonus_period_starts_at" ? "start" : "end",
            value,
          ),
        )
      : null;
  };
  const from = dateAfter("bonus_period_starts_at");
  const to = dateAfter("bonus_period_ends_at");
  if ((from === null) !== (to === null)) {
    return `${MOCK_BONUS_PERIOD_NOT_SAVED} A special bonus period needs both dates. One on its own does nothing at all.`;
  }
  if (from !== null && to !== null && to < from) {
    return `${MOCK_BONUS_PERIOD_NOT_SAVED} The period cannot end before it starts.`;
  }
  return null;
}

/**
 * #5239: a period date as the API stores and answers it. A day alone is the
 * whole Bangkok day: 00:00 Bangkok time for a start, 23:59:59.999 for an end.
 * A date-time with its zone is that instant. Written in Bangkok time, as the
 * API's GET writes it (2026-11-01T00:00:00.000+07:00).
 */
function mockBonusPeriodInstant(edge: "start" | "end", value: string): string {
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? Date.parse(
        `${value}T${edge === "start" ? "00:00:00.000" : "23:59:59.999"}+07:00`,
      )
    : Date.parse(value);
  if (Number.isNaN(ms)) return value;
  return `${new Date(ms + BANGKOK_UTC_OFFSET_MS).toISOString().slice(0, -1)}+07:00`;
}

/**
 * The rate the preview quotes. Read off the mock fee singleton when it carries
 * one, so the page never shows a reviewer a friendlier number than the engine
 * would pay; 15 is REFERRAL_BONUS_DEFAULT_PERCENT, the API's own fallback.
 */
function mockReferralBonusPercent(): number {
  const value = (mockFee[0] as { referral_bonus_percent?: unknown } | undefined)
    ?.referral_bonus_percent;
  return typeof value === "number" && Number.isFinite(value) ? value : 15;
}

function handleMockDELETE(path: string[], joined: string): MockApiResult {
  if (
    path[0] === "admin" &&
    path[1] === "product-access" &&
    path[3] === "grants" &&
    path.length === 5
  ) {
    const product = path[2];
    const userId = path[4]?.toLowerCase();
    if (product !== "compare") {
      return jsonErr(404, { message: "Unknown product" });
    }
    mockProductAccessGrants[product] = mockProductAccessGrants[product].filter(
      (row) => row.user_id !== userId,
    );
    return ok({ ok: true });
  }

  if (path[0] === "offer" && path[1] === "coupons" && path.length === 3) {
    const id = path[2];
    const coupon = mockCoupons.find((item) => item._id === id);
    if (!coupon) {
      return jsonErr(404, { message: "Coupon not found." });
    }
    const alreadyArchived = archivedMockCouponIds.has(id);
    archivedMockCouponIds.add(id);
    return ok({
      alreadyArchived,
      archived: true,
      id,
      message: alreadyArchived
        ? "Coupon was already deleted."
        : "Coupon deleted successfully.",
    });
  }

  if (path[0] === "offer" && path.length === 2) {
    const id = path[1];
    const idx = mockOffers.findIndex((o) => o._id === id);
    if (idx === -1) {
      return jsonErr(404, { message: "Offer not found" });
    }
    mockOffers.splice(idx, 1);
    for (let i = topBrandHomepageBrandsDesktop.length - 1; i >= 0; i -= 1) {
      if (topBrandHomepageBrandsDesktop[i].offerId === id) {
        topBrandHomepageBrandsDesktop.splice(i, 1);
      }
    }
    for (let i = topBrandHomepageBrandsMobile.length - 1; i >= 0; i -= 1) {
      if (topBrandHomepageBrandsMobile[i].offerId === id) {
        topBrandHomepageBrandsMobile.splice(i, 1);
      }
    }
    return ok({ message: "Offer deleted successfully" });
  }

  if (path[0] === "admin" && path.length === 2) {
    const id = path[1];
    const index = mockAdminUsers.findIndex((u) => u._id === id);
    if (index !== -1) {
      mockAdminUsers.splice(index, 1);
    }
    return ok({ message: `Deleted admin ${id}` });
  }

  return jsonErr(404, {
    message: `Mock endpoint not found: DELETE /${joined}`,
  });
}

function tryRolesRequest(input: MockApiInput): MockApiResult | null {
  const { method, path, body } = input;
  const m = method.toUpperCase();
  if (path[0] !== "admin" || path[1] !== "roles") return null;
  const id = path[2];

  if (m === "GET") {
    if (id) {
      const r = getRoleDef(id);
      return r ? ok(r) : jsonErr(404, { message: "Role not found" });
    }
    return ok({ data: listRoles() });
  }

  const b = (body ?? {}) as {
    label?: string;
    description?: string;
    permissions?: Permission[];
  };
  const perms = Array.isArray(b.permissions) ? b.permissions : [];

  if (m === "POST" && !id) {
    if (!b.label?.trim()) {
      return jsonErr(400, { message: "Role name is required" });
    }
    return ok(
      createRole({
        label: b.label,
        description: b.description,
        permissions: perms,
      }),
    );
  }
  if ((m === "PUT" || m === "PATCH") && id) {
    const updated = updateRole(id, {
      label: b.label,
      description: b.description,
      permissions: b.permissions === undefined ? undefined : perms,
    });
    return updated ? ok(updated) : jsonErr(404, { message: "Role not found" });
  }
  if (m === "DELETE" && id) {
    const res = deleteRole(id);
    if (res.ok) {
      // Reassign anyone holding the deleted role to viewer (avoids dangling ids).
      let moved = 0;
      for (const u of mockAdminUsers) {
        if (u.role === id) {
          u.role = "viewer";
          moved += 1;
        }
      }
      return ok({
        message: `Deleted role ${id}${moved ? ` — ${moved} user(s) moved to Viewer` : ""}`,
      });
    }
    return jsonErr(res.reason === "system_role" ? 400 : 404, {
      message:
        res.reason === "system_role"
          ? "System roles cannot be deleted"
          : "Role not found",
    });
  }
  return null;
}

/**
 * POST endpoints that are reads or pre-auth — they mutate nothing, so they are
 * never gated by a write permission.
 */
const WRITE_READ_ALLOWLIST = new Set<string>([
  "admin/login",
  // @Public() on the API: a signed-out admin asks for a reset link.
  "admin/forgot-password",
  "admin/list-mycashback-users",
  "admin/getConversionInWithdraw",
  "admin/commission-management/fetch-best",
  "admin/notification-campaigns/preview",
  // #5796: the palette lookup is a read sent as a POST so the search stays
  // out of the address; mockAdminV2Shared checks its roles as the API does.
  "admin/lookup",
  // #5862 P-L4: the linked search is a read sent as a POST for the same
  // reason; viewer and up, as the API's GET and POST.
  "admin/universal-search",
]);

/**
 * Same as WRITE_READ_ALLOWLIST, but these routes carry a trailing `:userId`, so
 * they are matched on their first two segments. Exact-matching them against the
 * full joined path never fires — every caller appends an id
 * (WithdrawDetail.tsx posts `/withdraw/list-check-admin/${id}`), which is why
 * they sat here as dead entries and left a viewer unable to open a withdraw
 * detail page.
 */
const WRITE_READ_PREFIX_ALLOWLIST = new Set<string>([
  "withdraw/list-check-admin",
  "withdraw/check-my-cashback-admin",
  "withdraw/check-admin",
]);

/**
 * The permission a mutating request requires, or null when the request is a
 * read / pre-auth endpoint that shouldn't be gated here. Gating is by resource
 * (path root) so new sub-routes within a resource are covered automatically.
 * Unmatched `admin/*` writes fail closed (require adminUsers:manage) so a new
 * admin mutation can never ship ungated by omission; unknown non-admin writes
 * fall through to the 404 handler.
 */
function requiredWritePermission(
  m: string,
  path: string[],
  joined: string,
): Permission | null {
  if (m === "GET") return null;
  if (WRITE_READ_ALLOWLIST.has(joined)) return null;
  if (WRITE_READ_PREFIX_ALLOWLIST.has(path.slice(0, 2).join("/"))) return null;
  // Self-service identity: any signed-in admin, matching GET /admin/profile.
  if (joined === "admin/profile" || joined === "admin/change-password") {
    return null;
  }

  const p0 = path[0];
  const p1 = path[1];

  // Admin-user & role management (create/invite/register/roles). Note: a bare
  // `admin/:id` write (editing an admin-user record) is NOT matched here — it
  // falls through to the fail-closed admin rule below, so it can't shadow the
  // specific admin verb routes (admin/add-conversion, admin/update-fee-rate…).
  if (
    joined === "admin" ||
    joined === "admin/invite" ||
    joined === "admin/register" ||
    (p0 === "admin" && p1 === "roles")
  ) {
    return "adminUsers:manage";
  }

  // Withdrawals: PII edits, deletes, contact-OTP, payouts.
  // Notification inbox read-state. Shared across admins, so it is a real
  // mutation — but it clears a queue, it does not manage admin users. Without
  // this the fail-closed `admin` rule below would demand "adminUsers:manage",
  // over-restricting a route the API itself gates at `support`.
  if (p0 === "admin" && p1 === "notifications") return "withdraw:manage";

  // Approving/rejecting a payout is a withdrawal action, not admin-user
  // management. Without this the fail-closed `admin` rule below demands
  // "adminUsers:manage", so an operator who may settle withdrawals but not
  // manage admins would be refused here and nowhere else.
  //
  // #3113: `withdraw:manage`, not `withdraw:approve`. The API admits Super
  // Admin and Admin to these by rank, and they no longer list
  // `withdraw:approve`; the Accountant-only flag is an API concern the mock
  // does not model.
  if (p0 === "admin" && p1 === "update-request-withdraw")
    return "withdraw:manage";
  if (p0 === "admin" && p1 === "mycashback-claim") return "withdraw:manage";

  // #4379: the deletion's roles are checked by mockAdminV2MembersQuest with the
  // API's words (Super Admin only), as for the quest prize credit below.
  if (m === "POST" && joined === "withdraw/delete-user-data") return null;
  // #4379: mockAdminV2MembersQuest checks the quest prize credit's roles with
  // the API's words (a Super Admin, and the Accountant through
  // `@MoneyApproval()`). Skipping the classic withdraw:manage check here keeps
  // an editor or a viewer from getting the classic refusal body instead.
  if (m === "POST" && joined === "withdraw/distribute-quest-rank") return null;
  if (p0 === "withdraw") return "withdraw:manage";

  // End-user data & lifecycle (incl. credit score, membership, subscription,
  // referrals, wallets).
  if (p0 === "user") return "users:manage";
  if (
    p0 === "admin" &&
    (p1 === "credit-scores" ||
      p1 === "membership" ||
      p1 === "subscription" ||
      p1 === "referral" ||
      p1 === "referrals" ||
      p1 === "wallets")
  ) {
    return "users:manage";
  }

  // Conversions & transactions.
  if (
    p0 === "admin" &&
    (p1 === "add-conversion" ||
      p1 === "update-conversion" ||
      p1 === "transactions")
  ) {
    return "conversion:manage";
  }

  // Fee settings.
  if (p0 === "admin" && p1 === "update-fee-rate") return "fee:manage";

  // Coupon creation/update/archive is separate from general brand management.
  if (p0 === "offer" && (p1 === "coupons" || p1 === "update-coupon")) {
    return "coupon:manage";
  }
  if (p0 === "admin" && p1 === "withdraw-fee-coupons") {
    return "coupon:manage";
  }

  if (p0 === "point" && (p1 === "create-quest" || p1 === "admin-quest")) {
    return "quest:manage";
  }

  // #4377 BE-18: Send back uses the same bar as Approve (before the compose
  // gate below, which would otherwise demand notification:manage).
  if (
    p0 === "admin" &&
    p1 === "notification-campaigns" &&
    path[3] === "send-back"
  ) {
    return "notification:approve";
  }
  // Push notification campaigns: compose, send, cancel.
  if (p0 === "admin" && p1 === "notification-campaigns") {
    return "notification:manage";
  }
  if (p0 === "admin" && p1 === "emails") {
    return "notification:manage";
  }

  // Banners (incl. the app-open modal popup set and its artwork upload, and
  // the v2 Home Flash Sale campaigns and floating widget set, which the API
  // gates at banner:manage too).
  if (
    joined === "admin/banner-home" ||
    joined === "admin/banner-home-small" ||
    joined === "admin/banner-all-brand-page" ||
    (p0 === "admin" && p1 === "banner-specific-page") ||
    (p0 === "admin" && p1 === "app-open-popups") ||
    (p0 === "admin" && p1 === "flash-sales") ||
    (p0 === "admin" && p1 === "floating-widget")
  ) {
    return "banner:manage";
  }

  // #6498: the upsize-only save is open to every brand manager.
  if (p0 === "admin" && p1 === "offer" && path[3] === "upsize") {
    return "brands:manage";
  }

  // Brands domain: offers, categories, top brands, commission management,
  // policy, missing orders, discover & search config.
  if (p0 === "offer" || p0 === "policy") return "brands:manage";
  if (
    p0 === "admin" &&
    (p1 === "top-brands" ||
      p1 === "update-offer" ||
      p1 === "update-category" ||
      p1 === "commission-management" ||
      p1 === "missing-orders" ||
      p1 === "tracking-liveness" ||
      p1 === "discover" ||
      p1 === "search")
  ) {
    return "brands:manage";
  }

  // Partner Program (#1060). Credential mint/revoke is separately gated
  // by `partner:credentials` because it hands out the shared secret; every
  // other partner write goes through `partner:manage`.
  if (p0 === "admin" && p1 === "partners") {
    if (path[3] === "credentials") return "partner:credentials";
    return "partner:manage";
  }

  // GoGoQuest Sponsor MVP-E (#2464).
  if (p0 === "admin" && p1 === "sponsors") {
    return "sponsor:manage";
  }

  if (p0 === "admin" && p1 === "legal-documents") {
    if (
      path.includes("publish") ||
      path.includes("cancel") ||
      path.includes("archive")
    ) {
      return "legal:publish";
    }
    return "legal:manage";
  }

  // #4376: rejection note types. The API is approver + conversion:manage; the
  // v2 mock module also refuses an editor, whom the API refuses on rank.
  if (p0 === "admin" && p1 === "rejection-reasons") return "conversion:manage";

  // #3133 B4: the test-order log. The API floor is support (Editor), which
  // holds conversion:manage here; without this the fail-closed rule below
  // would demand adminUsers:manage and refuse an Editor.
  if (p0 === "admin" && p1 === "tracking-test-orders") {
    return "conversion:manage";
  }

  // #4380: store writes. The API is approver + catalog:manage for products
  // and shops, and approver + orders:manage for an order's status; the v2
  // mock module also checks the rank.
  if (p0 === "admin" && p1 === "catalog") return "catalog:manage";
  if (p0 === "admin" && p1 === "commerce") return "orders:manage";
  // #4380: customer inbox writes are support + inbox:manage on the API; the
  // v2 mock module also checks the rank.
  if (p0 === "admin" && p1 === "customer-inbox") return "inbox:manage";

  // #4377: the category order members see. The API is support +
  // brands:manage, head office only, as update-category.
  if (p0 === "admin" && p1 === "category-order") return "brands:manage";
  // #3890: Find campaign from a pasted tracking link — support + brands:manage
  // like Create brand. Without this the fail-closed admin rule would demand
  // adminUsers:manage.
  if (p0 === "admin" && p1 === "find-campaign") return "brands:manage";
  // #5486 slice B: the brand match per country is Find's bar.
  if (p0 === "admin" && p1 === "brand-match") return "brands:manage";
  // #5486 slice C: mockAdminV2BrandsMarketing checks the join and its Undo
  // (Super Admin, no permission, as brand grouping). Skipping the fail-closed
  // adminUsers:manage check keeps every other role on that module's envelope.
  if (m === "POST" && p0 === "admin" && p1 === "brand-join") return null;
  // #5705 review round 1, L2: mockBrandGrouping checks a grouping's Undo the
  // same way (Super Admin, no permission).
  if (
    m === "POST" &&
    p0 === "admin" &&
    p1 === "brand-grouping" &&
    path.length === 4 &&
    path[3] === "undo"
  ) {
    return null;
  }
  // #4377: search clash dry-run and brand country list write.
  if (
    p0 === "admin" &&
    p1 === "search" &&
    path[2] === "rules" &&
    path[3] === "clash-check"
  ) {
    return "brands:manage";
  }
  if (p0 === "brand" && path[2] === "countries") return "brands:manage";

  // #4379 slice 4: mockAdminV2MemberMerge checks the merge (Super Admin only).
  // Skipping the fail-closed adminUsers:manage check keeps every other role
  // on that module's envelope.
  if (m === "POST" && joined === "admin/member-merges") return null;

  // #4378 BE-12: mockAdminV2Rewards checks the list give and the cancel of a
  // later payout with the API's guard (a Super Admin, or the Accountant
  // through `@MoneyApproval()`). Skipping the fail-closed adminUsers:manage
  // check keeps the Accountant allowed and every other role on that module's
  // envelope.
  if (m === "POST" && joined === "admin/rewards/give") return null;
  if (
    m === "POST" &&
    p0 === "admin" &&
    p1 === "rewards" &&
    path[2] === "scheduled" &&
    path[4] === "cancel" &&
    path.length === 5
  ) {
    return null;
  }

  // #4227: mockShopLinks checks Super Admin with the API's words. Skipping the
  // fail-closed adminUsers:manage check keeps a viewer/editor on that
  // module's refusal body instead of the wrong permission message.
  if (p0 === "admin" && p1 === "shop-links") return null;

  // Fail closed for any other admin mutation; let unknown non-admin writes 404.
  if (p0 === "admin") return "adminUsers:manage";
  return null;
}

/**
 * Handle `/admin/sponsors*` in mock mode (#2464). Empty in-memory lists so
 * the ops console mounts without NEXT_PUBLIC_API_URL.
 */
type MockCampaignRow = {
  id: string;
  market: string;
  name: string;
  status:
    | "draft"
    | "scheduled"
    | "review_required"
    | "sending"
    | "sent"
    | "cancelled";
  copy: {
    en: { title: string; body: string };
    th?: { title: string; body: string };
    vi?: { title: string; body: string };
  };
  audience: {
    markets?: string[];
    countries?: string[];
    membership_tiers?: string[];
  };
  channels: Array<"push" | "email">;
  path?: string;
  scheduled_at?: string | null;
  sent_at?: string | null;
  recipient_count?: number;
  scheduled_recipient_count?: number;
  created_at: string;
  updated_at: string;
};

const mockNotificationCampaigns: MockCampaignRow[] = [];
let mockCampaignSeq = 1;

function mockCampaignChannels(raw: unknown): Array<"push" | "email"> {
  const seen = new Set<"push" | "email">();
  if (Array.isArray(raw)) {
    for (const value of raw) {
      if (value === "push" || value === "email") seen.add(value);
    }
  }
  if (seen.size === 0) return ["push"];
  return (["push", "email"] as const).filter((channel) => seen.has(channel));
}

function mockDeliverableMemberEmails() {
  return mockUsers.slice(0, 8).map((user) => ({
    id: user._id,
    email: user.email,
    market: "TH",
    country: user.country,
    membership_tier: user.membershipTier,
  }));
}

function mockAudienceCount(audience: {
  countries?: unknown;
  membership_tiers?: unknown;
}): number {
  const countries = Array.isArray(audience.countries)
    ? audience.countries.map((value) => String(value).trim().toUpperCase())
    : [];
  const tiers = Array.isArray(audience.membership_tiers)
    ? audience.membership_tiers.map((value) =>
        String(value).trim().toLowerCase(),
      )
    : [];
  return mockUsers.filter((user) => {
    if (countries.length > 0 && !countries.includes(String(user.country))) {
      return false;
    }
    if (
      tiers.length > 0 &&
      !tiers.includes(String(user.membershipTier).toLowerCase())
    ) {
      return false;
    }
    return true;
  }).length;
}

function mockCampaignPreview(
  audience: { countries?: unknown; membership_tiers?: unknown },
  listEmails: boolean,
) {
  const recipientCount = mockAudienceCount(audience);
  const emails = mockDeliverableMemberEmails().slice(
    0,
    Math.min(8, recipientCount),
  );
  return {
    recipient_count: recipientCount,
    reachable_count: Math.floor(recipientCount * 0.2),
    email_reachable_count: emails.length,
    ...(listEmails
      ? { emails, emails_next_cursor: null as string | null }
      : {}),
  };
}

function parseCampaignSave(body: unknown):
  | { error: string }
  | {
      value: Omit<
        MockCampaignRow,
        | "id"
        | "market"
        | "status"
        | "created_at"
        | "updated_at"
        | "recipient_count"
        | "sent_at"
      > & {
        scheduled_recipient_count?: number;
        expected_recipient_count?: number;
        scheduled_at: string | null;
      };
    } {
  const raw = (body ?? {}) as Record<string, unknown>;
  const name = String(raw.name ?? "").trim();
  const copy = (raw.copy ?? {}) as {
    en?: { title?: unknown; body?: unknown };
    th?: { title?: unknown; body?: unknown };
    vi?: { title?: unknown; body?: unknown };
  };
  const title = String(copy.en?.title ?? "").trim();
  const bodyText = String(copy.en?.body ?? "").trim();
  if (!name) return { error: "name is required" };
  if (!title || !bodyText) {
    return { error: "English title and body are required" };
  }
  const audience = (raw.audience ?? {}) as MockCampaignRow["audience"];
  const scheduledAt =
    raw.scheduled_at == null || raw.scheduled_at === ""
      ? null
      : String(raw.scheduled_at);
  const expected =
    typeof raw.expected_recipient_count === "number"
      ? raw.expected_recipient_count
      : undefined;
  if (scheduledAt && expected === undefined) {
    return {
      error: "expected_recipient_count is required when scheduling a campaign",
    };
  }
  const optionalCopy = (
    entry: { title?: unknown; body?: unknown } | undefined,
  ) => {
    const t = String(entry?.title ?? "").trim();
    const b = String(entry?.body ?? "").trim();
    return t && b ? { title: t, body: b } : undefined;
  };
  const th = optionalCopy(copy.th);
  const vi = optionalCopy(copy.vi);
  const path = String(raw.path ?? "").trim();
  return {
    value: {
      name,
      copy: {
        en: { title, body: bodyText },
        ...(th ? { th } : {}),
        ...(vi ? { vi } : {}),
      },
      audience,
      channels: mockCampaignChannels(raw.channels),
      ...(path ? { path } : {}),
      scheduled_at: scheduledAt,
      ...(expected !== undefined
        ? {
            scheduled_recipient_count: expected,
            expected_recipient_count: expected,
          }
        : {}),
    },
  };
}

function publicCampaign(row: MockCampaignRow) {
  const { market, ...campaign } = row;
  void market;
  return campaign;
}

/**
 * Handle `/admin/notification-campaigns*` in mock mode so the Notifications
 * hub can compose, preview, and "send" without a live API.
 */
function tryMockNotificationCampaignsRequest(
  input: MockApiInput,
): MockApiResult | null {
  const { method, path, body, searchParams } = input;
  if (path[0] !== "admin" || path[1] !== "notification-campaigns") return null;
  const m = method.toUpperCase();
  const marketRaw = (searchParams.get("market") ?? "TH").trim().toUpperCase();
  const market = marketRaw || "TH";

  if (m === "GET" && path.length === 2) {
    return ok({
      campaigns: mockNotificationCampaigns
        .filter((row) => row.market === market)
        .map(publicCampaign),
    });
  }

  if (m === "GET" && path.length === 3) {
    const row = mockNotificationCampaigns.find(
      (campaign) => campaign.id === path[2] && campaign.market === market,
    );
    if (!row) return jsonErr(404, { message: "Campaign not found" });
    return ok({ campaign: publicCampaign(row) });
  }

  if (m === "POST" && path[2] === "preview" && path.length === 3) {
    const raw = (body ?? {}) as {
      audience?: { countries?: unknown; membership_tiers?: unknown };
      list_emails?: unknown;
    };
    return ok(
      mockCampaignPreview(raw.audience ?? {}, raw.list_emails === true),
    );
  }

  if (m === "POST" && path.length === 2) {
    const parsed = parseCampaignSave(body);
    if ("error" in parsed) return jsonErr(400, { message: parsed.error });
    const now = new Date().toISOString();
    const row: MockCampaignRow = {
      id: `nc${mockCampaignSeq++}`,
      market,
      status: parsed.value.scheduled_at ? "scheduled" : "draft",
      name: parsed.value.name,
      copy: parsed.value.copy,
      audience: parsed.value.audience,
      channels: parsed.value.channels,
      scheduled_at: parsed.value.scheduled_at,
      recipient_count: 0,
      created_at: now,
      updated_at: now,
      ...(parsed.value.path ? { path: parsed.value.path } : {}),
      ...(parsed.value.scheduled_recipient_count !== undefined
        ? { scheduled_recipient_count: parsed.value.scheduled_recipient_count }
        : {}),
    };
    mockNotificationCampaigns.unshift(row);
    return ok({ campaign: publicCampaign(row) });
  }

  if (m === "PUT" && path.length === 3) {
    const row = mockNotificationCampaigns.find(
      (campaign) => campaign.id === path[2] && campaign.market === market,
    );
    if (!row) return jsonErr(404, { message: "Campaign not found" });
    if (!["draft", "scheduled", "review_required"].includes(row.status)) {
      return jsonErr(409, {
        message: `This campaign is already ${row.status}.`,
      });
    }
    const parsed = parseCampaignSave(body);
    if ("error" in parsed) return jsonErr(400, { message: parsed.error });
    row.name = parsed.value.name;
    row.copy = parsed.value.copy;
    row.audience = parsed.value.audience;
    row.channels = parsed.value.channels;
    row.path = parsed.value.path;
    row.status = parsed.value.scheduled_at ? "scheduled" : "draft";
    row.scheduled_at = parsed.value.scheduled_at;
    row.scheduled_recipient_count = parsed.value.scheduled_recipient_count;
    row.updated_at = new Date().toISOString();
    return ok({ campaign: publicCampaign(row) });
  }

  if (m === "POST" && path[3] === "send" && path.length === 4) {
    const row = mockNotificationCampaigns.find(
      (campaign) => campaign.id === path[2] && campaign.market === market,
    );
    if (!row) return jsonErr(404, { message: "Campaign not found" });
    if (!["draft", "scheduled", "review_required"].includes(row.status)) {
      return jsonErr(409, {
        message: `This campaign is already ${row.status}.`,
      });
    }
    // The version on the sender's screen, after the status and before the
    // count, as the API does (#5265). Without one, the count alone.
    const shown = (body as { expected_updated_at?: unknown } | undefined)
      ?.expected_updated_at;
    if (
      typeof shown === "string" &&
      !sameCampaignVersion(shown, row.updated_at)
    ) {
      return jsonErr(409, {
        statusCode: 409,
        code: "CAMPAIGN_CHANGED",
        message: CAMPAIGN_SEND_CHANGED_MESSAGE,
      });
    }
    const expected = Number(
      (body as { expected_recipient_count?: unknown } | undefined)
        ?.expected_recipient_count,
    );
    const actual = mockAudienceCount(row.audience);
    if (expected !== actual) {
      return jsonErr(409, {
        message: `The audience now resolves to ${actual} member(s), not the ${expected} you confirmed. Review the audience and try again.`,
      });
    }
    row.status = actual === 0 ? "sent" : "sending";
    row.recipient_count = actual;
    row.sent_at = actual === 0 ? new Date().toISOString() : null;
    row.updated_at = new Date().toISOString();
    return ok({ campaign: publicCampaign(row) });
  }

  if (m === "POST" && path[3] === "cancel" && path.length === 4) {
    const row = mockNotificationCampaigns.find(
      (campaign) => campaign.id === path[2] && campaign.market === market,
    );
    if (!row) return jsonErr(404, { message: "Campaign not found" });
    if (
      !["draft", "scheduled", "review_required", "sending"].includes(row.status)
    ) {
      return jsonErr(409, {
        message: `This campaign is already ${row.status}.`,
      });
    }
    row.status = "cancelled";
    row.updated_at = new Date().toISOString();
    return ok({ campaign: publicCampaign(row) });
  }

  return jsonErr(404, {
    message: `Mock endpoint not found: ${m} /${path.join("/")}`,
  });
}

function tryMockSponsorsRequest(input: MockApiInput): MockApiResult | null {
  const { method, path } = input;
  if (path[0] !== "admin" || path[1] !== "sponsors") return null;
  const m = method.toUpperCase();
  if (m === "GET") {
    return ok([]);
  }
  return jsonErr(501, {
    message:
      "Sponsor writes require a live API (NEXT_PUBLIC_API_URL). Mock mode is read-empty only.",
  });
}

const MOCK_FLASH_SALE_UNAVAILABLE_MESSAGE =
  "Flash Sale is not available in mock mode. Point NEXT_PUBLIC_API_URL at a live API to save, change or delete campaigns.";
const MOCK_FLOATING_WIDGET_UNAVAILABLE_MESSAGE =
  "Floating widgets are not available in mock mode. Point NEXT_PUBLIC_API_URL at a live API to save widgets or upload their art.";

/**
 * v2 Home engagement admin surfaces (`/admin/flash-sales*`,
 * `/admin/floating-widget*`) in mock mode. Reads answer an empty,
 * contract-shaped set so the pages mount; every write is refused with an
 * explicit 501. Nothing is stored, so a save can never look like it worked.
 */
function tryMockEngagementRequest(input: MockApiInput): MockApiResult | null {
  const { method, path, searchParams } = input;
  if (path[0] !== "admin") return null;
  const m = method.toUpperCase();

  if (path[1] === "flash-sales") {
    if (m !== "GET") {
      return jsonErr(501, { message: MOCK_FLASH_SALE_UNAVAILABLE_MESSAGE });
    }
    if (path.length !== 2) {
      return jsonErr(404, {
        message: `Mock endpoint not found: GET /${path.join("/")}`,
      });
    }
    const rawMarket = searchParams.get("market");
    if (rawMarket !== null && !parseIso2(rawMarket)) {
      return jsonErr(400, {
        message: "market must be a two-letter country code",
      });
    }
    return ok({ campaigns: [] });
  }

  if (path[1] === "floating-widget") {
    if (m !== "GET") {
      return jsonErr(501, {
        message: MOCK_FLOATING_WIDGET_UNAVAILABLE_MESSAGE,
      });
    }
    const market = path.length === 3 ? parseIso2(path[2]) : undefined;
    if (!market) {
      return jsonErr(400, {
        message: "market must be a two-letter country code",
      });
    }
    return ok({ market, widgets: [] });
  }

  return null;
}

export async function handleMockApiRequest(
  input: MockApiInput,
): Promise<MockApiResult> {
  const { method, path, searchParams, body } = input;
  const joined = path.join("/");
  const m = method.toUpperCase();

  // RBAC: enforce the write permission BEFORE any handler dispatch (including
  // the admin-features module) so no mutating route can run ungated.
  const callerRoleId = input.role ?? "viewer";
  if (
    m === "DELETE" &&
    path[0] === "offer" &&
    path[1] === "coupons" &&
    !["admin", "super_admin"].includes(callerRoleId)
  ) {
    return jsonErr(403, {
      message:
        'Forbidden: coupon deletion requires an "admin" or "super_admin" role.',
    });
  }
  const writePermission = requiredWritePermission(m, path, joined);
  if (writePermission && !roleCan(callerRoleId, writePermission)) {
    return jsonErr(403, {
      message: `Forbidden: this action requires the "${writePermission}" permission.`,
    });
  }

  // Admin redesign v2 Phase 4 BE-12 (#4378): the list give, the cancel of a
  // later payout, and the Given rewards list `GET admin/rewards` (with or
  // without the NEW `status`; without it, `given`, as the API). Before Phase
  // 1 and mockAdminFeatures, which used to answer that list; it returns null
  // for everything else, the givers and the summary included.
  const adminV2RewardsHit = tryMockAdminV2RewardsRequest(input);
  if (adminV2RewardsHit) return adminV2RewardsHit;

  // Admin redesign v2 Phase 1 contracts (#4375). Before the older modules,
  // because it owns routes they also answer; it returns null for everything
  // else.
  const adminV2SharedHit = tryMockAdminV2SharedRequest(input);
  if (adminV2SharedHit) return adminV2SharedHit;

  // Admin redesign v2 Phase 5 contracts (#4379). Before the older modules,
  // because it owns routes they also answer (the classic credit-score detail
  // matches the history path; the classic tier delete, points grant and quest
  // prize credit); it returns null for everything else and shares no routes
  // with Phases 1, 2 and 6, so their order does not matter. The quest prize
  // credit reads the quest fixture and marks the leaderboard's paid ranks
  // through the source passed here, since the module cannot import this file.
  const adminV2MembersQuestHit = tryMockAdminV2MembersQuestRequest(input, {
    quest: (id) => mockQuestStore.find((quest) => quest._id === id) ?? null,
    paid: mockQuestRankPayouts,
  });
  if (adminV2MembersQuestHit) return adminV2MembersQuestHit;

  // #4379 slice 4. Its own module so the GoGoPass reads can keep editing the
  // members-quest mock. No shared routes, so this order does not matter.
  const adminV2MemberMergeHit = tryMockAdminV2MemberMergeRequest(input);
  if (adminV2MemberMergeHit) return adminV2MemberMergeHit;

  // #5723 slice 2.4: the member page's Messages tab. Its own module, one
  // route no other module answers, so this order does not matter.
  const memberMessagesHit = tryMockMemberMessagesRequest(input);
  if (memberMessagesHit) return memberMessagesHit;

  // Admin redesign v2 Phase 2 contracts (#4376). Before the older modules,
  // because it owns routes they also answer; it returns null for everything
  // else. It shares no routes with Phase 1, so their order does not matter.
  const adminV2ConversionsPartnersHit =
    tryMockAdminV2ConversionsPartnersRequest(input);
  if (adminV2ConversionsPartnersHit) return adminV2ConversionsPartnersHit;

  // Admin redesign v2 Phase 4 contracts (#4378). Before the older modules,
  // because it owns `GET admin/transactions`, which mockAdminFeatures also
  // answers; it returns null for everything else and shares no routes with
  // Phases 1 and 2.
  const adminV2MoneyHomeHit = tryMockAdminV2MoneyHomeRequest(input);
  if (adminV2MoneyHomeHit) return adminV2MoneyHomeHit;

  // Admin redesign v2 Phase 6 contracts (#4380). Before the older modules,
  // because it owns routes they also answer (roles, the legal list, the
  // message catalog, store lists); it shares no routes with Phases 1 and 2.
  const adminV2SettingsInboxStoreHit =
    tryMockAdminV2SettingsInboxStoreRequest(input);
  if (adminV2SettingsInboxStoreHit) return adminV2SettingsInboxStoreHit;

  // #5723 slice 2.3: Transactional emails' 30-day counts. Its own module, one
  // route no other module answers, so this order does not matter.
  const emailCountsHit = tryMockEmailCountsRequest(input);
  if (emailCountsHit) return emailCountsHit;

  // #5710 E7: Send to Super Admin (the address setting and the send). Its own
  // module and paths under /admin/problem-reports, which no other module
  // answers, so this order does not matter.
  const problemReportsHit = tryMockProblemReportsRequest(input);
  if (problemReportsHit) return problemReportsHit;

  // Admin redesign v2 Phase 3 contracts (#4377). Before the older modules,
  // because it owns a route they also answer (the admin category list); it
  // returns null for everything else and shares no route with Phases 1 and 2.
  const adminV2BrandsMarketingHit = tryMockAdminV2BrandsMarketingRequest(input);
  if (adminV2BrandsMarketingHit) return adminV2BrandsMarketingHit;

  // #4537: the brand page and its program order (Primary, 2nd, 3rd), for the
  // fixture brands only; null for everything else.
  const brandProgramOrderHit = tryMockBrandProgramOrderRequest(input);
  if (brandProgramOrderHit) return brandProgramOrderHit;

  // #5705: Group links into a brand's recent groupings and Untagged orders'
  // weekly report. One route each that no other module answers, so this
  // order does not matter.
  const brandGroupingHit = tryMockBrandGroupingRequest(input);
  if (brandGroupingHit) return brandGroupingHit;
  const untaggedOrdersHit = tryMockUntaggedOrdersRequest(input);
  if (untaggedOrdersHit) return untaggedOrdersHit;

  // #4225: Program rules report for the redesign page (empty / error / refused
  // via NEXT_PUBLIC_ADMIN_V2_MOCK=program-rules:<state>).
  const programmeRulesHit = tryMockProgrammeRulesRequest(input);
  if (programmeRulesHit) return programmeRulesHit;

  // #4227: Marketplace shops (`/admin/shop-links*`) — empty / error / refused
  // via NEXT_PUBLIC_ADMIN_V2_MOCK=marketplace-shops:<state>.
  const shopLinksHit = tryMockShopLinksRequest(input);
  if (shopLinksHit) return shopLinksHit;

  // #4231: Bulk attach Impact links dry run and apply (Super Admin), with
  // empty / error / refused via NEXT_PUBLIC_ADMIN_V2_MOCK=bulk-attach:<state>.
  const bulkAttachHit = tryMockBulkAttachTrackingRequest(input);
  if (bulkAttachHit) return bulkAttachHit;

  // #4202: Held conversions board, empty, error and refused states for the
  // redesign page (NEXT_PUBLIC_ADMIN_V2_MOCK=held-conversions:<state>).
  const heldConversionsHit = tryMockHeldConversionsRequest(input);
  if (heldConversionsHit) return heldConversionsHit;

  // #4236: Invite claims board, empty, error and refused states for the
  // redesign page (NEXT_PUBLIC_ADMIN_V2_MOCK=invite-claims:<state>). Before
  // mockAdminFeatures, which answers the same two routes for the classic page.
  const inviteClaimsHit = tryMockInviteClaimsRequest(input);
  if (inviteClaimsHit) return inviteClaimsHit;

  // #4235: Invite funnel empty, error and refused states for the redesign
  // page (NEXT_PUBLIC_ADMIN_V2_MOCK=invite-funnel:<state>). Before
  // mockAdminFeatures, which answers the same route for the classic page.
  const inviteFunnelHit = tryMockInviteFunnelRequest(input);
  if (inviteFunnelHit) return inviteFunnelHit;

  // #4233: Referral program, the Super Admin only rules, the pause and the
  // drawn states for the redesign page
  // (NEXT_PUBLIC_ADMIN_V2_MOCK=referral-program:<state>). Before
  // mockAdminFeatures, which answers the frames, the table and one referral
  // for the classic page, and before the core's own programme handlers.
  const referralProgramHit = tryMockReferralProgramRequest(input);
  if (referralProgramHit) return referralProgramHit;

  // #4239: Campaigns and email, the drawn states for the redesign page
  // (NEXT_PUBLIC_ADMIN_V2_MOCK=campaigns:<state>): the campaign list with its
  // switches, Approve, and the boards' writes. Before the core's own campaign
  // handler, which answers the classic page.
  const campaignsPageHit = tryMockCampaignsRequest(input);
  if (campaignsPageHit) return campaignsPageHit;

  // #4197: MyCashback contested, the preview and Link (adjudicate) for the
  // redesign page (NEXT_PUBLIC_ADMIN_V2_MOCK=contested-link:<state>). Nothing
  // else answers these two writes; the list stays with mockAdminV2MoneyHome.
  const contestedHit = tryMockContestedRequest(input);
  if (contestedHit) return contestedHit;

  const adminFeatureHit = tryMockAdminFeaturesRequest(input);
  if (adminFeatureHit) return adminFeatureHit;

  const legalHit = tryMockLegalDocumentsRequest(input);
  if (legalHit) return legalHit;

  const rolesHit = tryRolesRequest(input);
  if (rolesHit) return rolesHit;

  const partnersHit = tryMockPartnersRequest(input);
  if (partnersHit) return partnersHit;

  const sponsorsHit = tryMockSponsorsRequest(input);
  if (sponsorsHit) return sponsorsHit;

  const engagementHit = tryMockEngagementRequest(input);
  if (engagementHit) return engagementHit;

  const campaignsHit = tryMockNotificationCampaignsRequest(input);
  if (campaignsHit) return campaignsHit;

  // #3133 B4: the test-order log (Conversion Management, Test orders tab).
  const testOrdersHit = tryMockTrackingTestOrdersRequest(input);
  if (testOrdersHit) return testOrdersHit;

  // #3133 F2: the saved shop orders watch runs (Conversion Management, Shop orders watch tab).
  const shopOrdersWatchHit = tryMockShopOrdersWatchRequest(input);
  if (shopOrdersWatchHit) return shopOrdersWatchHit;

  // #4237: brand-coupon Record a use (POST /offer/coupons/:id/redemptions).
  const couponRedemptionsHit = tryMockCouponRedemptionsRequest(input);
  if (couponRedemptionsHit) return couponRedemptionsHit;

  // #5862 review L4: the linked search POST refuses the bodies the API's DTO
  // refuses, before any answer (the samples below included).
  if (m === "POST" && joined === "admin/universal-search") {
    const refusal = mockUniversalSearchBodyRefusal(body);
    if (refusal) return refusal;
  }

  // #4208: Find linked records sample searches (1A whole chain, 1E part not
  // read). Before the GET switch, which answers every other linked search.
  const linkedRecordsHit = tryMockLinkedRecordsRequest(input);
  if (linkedRecordsHit) return linkedRecordsHit;

  switch (m) {
    case "GET":
      return handleMockGET(path, joined, searchParams);
    case "POST":
      return handleMockPOST(path, joined, body, searchParams);
    case "PUT":
      return handleMockPUT(path, joined, body, searchParams);
    case "PATCH":
      return handleMockPATCH(path, joined, body, searchParams);
    case "DELETE":
      return handleMockDELETE(path, joined);
    default:
      return jsonErr(405, { message: `Method not allowed: ${method}` });
  }
}
