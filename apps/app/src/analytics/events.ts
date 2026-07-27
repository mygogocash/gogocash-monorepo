// Mobile analytics event vocabulary — mirrors the web app
// (gogocash_app-staging/src/lib/analytics.ts) PostHog/GA4 events EXACTLY: same
// event names and the same snake_case property keys, so cross-platform
// dashboards/funnels stay comparable. The ONE intentional divergence is
// platform: "mobile" in the identify payload (web sends "web").
//
// Only events whose payloads do NOT depend on the parked merchant/offer data
// model (DataOffer/commissions, consumed by the web's mapMerchantToItem) are
// ported here. view_item / select_item / view_item_list stay parked until the
// live-data layer lands, so we never fabricate item shapes.
//
// Stage-1 migration (D2): helpers keep the MobileAnalyticsClient argument for
// call-site compatibility but IGNORE it and delegate to trackClientEvent so
// production traffic hits the bus/schema path. Stage-3 deletes this file.

import { amountBand, type EventName } from "@gogocash/analytics-schema";

import { setAnalyticsLoginState } from "@mobile/analytics/analyticsAmbient";
import {
  identifyClientUser,
  resetClientUser,
  trackClientEvent,
} from "@mobile/analytics/bus";

export const ANALYTICS_EVENTS = {
  pageView: "page_view",
  categorySelect: "merchant_category_select",
  selectPromotion: "select_promotion",
  questStarted: "quest_started",
  cashbackWithdrawSuccess: "cashback_withdraw_success",
  completeRegistration: "complete_registration",
  searchOpen: "search_open",
  searchSubmit: "search_submit",
  // #586 — Involve Commission Xtra shops surface (Explore Shops directory).
  // Coarse, PDPA-safe props only (numeric shop id / rate, no PII).
  xtraShopView: "shop_view",
  xtraShopClick: "shop_click",
  // D9 — affiliate click-out (shop detail / GoLink).
  cashbackActivationStarted: "cashback_activation_started",
  cashbackActivationAbandoned: "cashback_activation_abandoned",
  affiliateDeeplinkGenerated: "affiliate_deeplink_generated",
  affiliateLinkOpened: "affiliate_link_opened",
  affiliateLinkFailed: "affiliate_link_failed",
  // D9 — withdraw funnel (customer money action).
  withdrawStarted: "withdraw_started",
  withdrawMethodSelected: "withdraw_method_selected",
  withdrawFormError: "withdraw_form_error",
  withdrawRequested: "withdraw_requested",
  withdrawBlocked: "withdraw_blocked",
  withdrawFailed: "withdraw_failed",
  // D9 — auth funnel.
  signupStarted: "signup_started",
  loginFailed: "login_failed",
  logout: "logout",
  // D9 — friction / errors.
  exception: "$exception",
  apiRequestFailed: "api_request_failed",
  apiSlowResponse: "api_slow_response",
  emptyStateShown: "empty_state_shown",
  errorScreenShown: "error_screen_shown",
  // D9 — favorites / referral / coupons.
  favoriteAdded: "favorite_added",
  favoriteRemoved: "favorite_removed",
  referralLinkShared: "referral_link_shared",
  couponViewed: "coupon_viewed",
  couponCopied: "coupon_copied",
} as const satisfies Record<string, EventName>;

export type AnalyticsEventName =
  (typeof ANALYTICS_EVENTS)[keyof typeof ANALYTICS_EVENTS];

export type LoginState = "authenticated" | "guest";
export type AppLocale = "en" | "th";

export interface MobileAnalyticsClient {
  capture: (event: string, properties?: Record<string, unknown>) => void;
  identify?: (distinctId: string, properties?: Record<string, unknown>) => void;
  reset?: () => void;
}

type AnalyticsProps = Record<string, unknown>;

/** Drop undefined/null/"" keys so optional schema fields stay compact. */
function compact<T extends AnalyticsProps>(props: T): T {
  return Object.fromEntries(
    Object.entries(props).filter(
      ([, v]) => v !== undefined && v !== null && v !== "",
    ),
  ) as T;
}

export function trackPageView(
  _client: MobileAnalyticsClient | null | undefined,
  args: {
    pageType: string;
    pagePath: string;
    loginState?: LoginState;
    referrerPageType?: string;
  },
): void {
  if (args.loginState) {
    setAnalyticsLoginState(args.loginState);
  }
  trackClientEvent(
    ANALYTICS_EVENTS.pageView,
    compact({
      page_type: args.pageType,
      page_path: args.pagePath,
      referrer_page_type: args.referrerPageType,
    }),
  );
}

export function trackCategorySelect(
  _client: MobileAnalyticsClient | null | undefined,
  args: { categoryName: string; source: string },
): void {
  trackClientEvent(ANALYTICS_EVENTS.categorySelect, {
    merchant_category: args.categoryName,
    source_section: args.source,
  });
}

export function trackXtraShopView(
  _client: MobileAnalyticsClient | null | undefined,
  args: { count: number; source: string; country?: string },
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.xtraShopView,
    compact({
      shop_count: args.count,
      source_section: args.source,
      country: args.country,
    }),
  );
}

export function trackXtraShopClick(
  _client: MobileAnalyticsClient | null | undefined,
  args: {
    shopId: string;
    cashback?: string;
    position?: number;
    source: string;
    isXtra?: boolean;
  },
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.xtraShopClick,
    compact({
      shop_id: args.shopId,
      cashback: args.cashback,
      shop_position: args.position,
      source_section: args.source,
      is_xtra: args.isXtra,
    }),
  );
}

export function trackCashbackActivationStarted(
  _client: MobileAnalyticsClient | null | undefined,
  args: {
    brandId: string;
    offerId?: string | number;
    cashbackRate?: string;
    source?: string;
  },
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.cashbackActivationStarted,
    compact({
      brand_id: args.brandId,
      offer_id:
        args.offerId === undefined || args.offerId === null
          ? undefined
          : String(args.offerId),
      cashback_rate: args.cashbackRate,
      source_section: args.source,
    }),
  );
}

export function trackCashbackActivationAbandoned(
  _client: MobileAnalyticsClient | null | undefined,
  args: {
    brandId: string;
    lastStage: string;
    elapsedMs?: number;
  },
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.cashbackActivationAbandoned,
    compact({
      brand_id: args.brandId,
      last_stage: args.lastStage,
      elapsed_ms: args.elapsedMs,
    }),
  );
}

export function trackAffiliateDeeplinkGenerated(
  _client: MobileAnalyticsClient | null | undefined,
  args: {
    brandId?: string;
    offerId?: string | number;
    merchantId?: string | number;
    network?: string;
    affSub?: string;
    linkType?: string;
    generationMs?: number;
    sourceFlow?: string;
  },
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.affiliateDeeplinkGenerated,
    compact({
      brand_id: args.brandId,
      offer_id: args.offerId,
      merchant_id: args.merchantId,
      network: args.network,
      aff_sub: args.affSub,
      link_type: args.linkType,
      generation_ms: args.generationMs,
      source_flow: args.sourceFlow,
    }),
  );
}

export function trackAffiliateLinkOpened(
  _client: MobileAnalyticsClient | null | undefined,
  args: {
    brandId: string;
    openMethod: "inapp_browser" | "external" | "app_deeplink";
    timeToOpenMs?: number;
  },
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.affiliateLinkOpened,
    compact({
      brand_id: args.brandId,
      open_method: args.openMethod,
      time_to_open_ms: args.timeToOpenMs,
    }),
  );
}

export function trackAffiliateLinkFailed(
  _client: MobileAnalyticsClient | null | undefined,
  args: {
    brandId: string;
    failureStage: string;
    failureReason: string;
  },
): void {
  trackClientEvent(ANALYTICS_EVENTS.affiliateLinkFailed, {
    brand_id: args.brandId,
    failure_stage: args.failureStage,
    failure_reason: args.failureReason,
  });
}

export function trackPromotionSelect(
  _client: MobileAnalyticsClient | null | undefined,
  args: {
    promotionId: string;
    promotionName: string;
    creativeSlot: string;
    destination?: string;
  },
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.selectPromotion,
    compact({
      promotion_id: args.promotionId,
      promotion_name: args.promotionName,
      creative_slot: args.creativeSlot,
      destination: args.destination,
    }),
  );
}

export function trackQuestStarted(
  _client: MobileAnalyticsClient | null | undefined,
  args: { questId: string; source?: string },
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.questStarted,
    compact({
      quest_id: args.questId,
      source_section: args.source,
    }),
  );
}

export function trackCashbackWithdrawSuccess(
  _client: MobileAnalyticsClient | null | undefined,
  args: { amount: number; currency: string; method: string; source?: string },
): void {
  // Call sites still pass amount/currency for wiring-test parity; the schema
  // path only ships amount_band + withdraw_method (PDPA-safe).
  void args.currency;
  void args.source;
  trackClientEvent(ANALYTICS_EVENTS.cashbackWithdrawSuccess, {
    amount_band: amountBand(args.amount),
    withdraw_method: args.method,
  });
}

export function trackWithdrawStarted(
  _client: MobileAnalyticsClient | null | undefined,
  args: { balance?: number; entryPoint?: string } = {},
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.withdrawStarted,
    compact({
      balance_band:
        args.balance === undefined ? undefined : amountBand(args.balance),
      entry_point: args.entryPoint,
    }),
  );
}

export function trackWithdrawMethodSelected(
  _client: MobileAnalyticsClient | null | undefined,
  args: { method: string; isFirstTime?: boolean },
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.withdrawMethodSelected,
    compact({
      withdraw_method: args.method,
      is_first_time: args.isFirstTime,
    }),
  );
}

export function trackWithdrawFormError(
  _client: MobileAnalyticsClient | null | undefined,
  args: {
    fieldName: string;
    errorType: string;
    attemptNumber?: number;
  },
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.withdrawFormError,
    compact({
      field_name: args.fieldName,
      error_type: args.errorType,
      attempt_number: args.attemptNumber,
    }),
  );
}

export function trackWithdrawRequested(
  _client: MobileAnalyticsClient | null | undefined,
  args: {
    amount: number;
    method: string;
    currency?: string;
    balanceAfter?: number;
  },
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.withdrawRequested,
    compact({
      amount_band: amountBand(args.amount),
      withdraw_method: args.method,
      currency: args.currency,
      balance_band_after:
        args.balanceAfter === undefined
          ? undefined
          : amountBand(args.balanceAfter),
    }),
  );
}

export function trackWithdrawBlocked(
  _client: MobileAnalyticsClient | null | undefined,
  args: {
    blockReason: "kyc" | "min_amount" | "cooldown" | "risk";
    amount?: number;
  },
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.withdrawBlocked,
    compact({
      block_reason: args.blockReason,
      amount_band:
        args.amount === undefined ? undefined : amountBand(args.amount),
    }),
  );
}

export function trackWithdrawFailed(
  _client: MobileAnalyticsClient | null | undefined,
  args: {
    failureReason: string;
    amount?: number;
    retryEligible?: boolean;
  },
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.withdrawFailed,
    compact({
      failure_reason: args.failureReason,
      amount_band:
        args.amount === undefined ? undefined : amountBand(args.amount),
      retry_eligible: args.retryEligible,
    }),
  );
}

export function trackCompleteRegistration(
  _client: MobileAnalyticsClient | null | undefined,
  args: {
    authProvider?: string;
    source?: string;
    referrerCode?: string;
    timeToSignupS?: number;
  } = {},
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.completeRegistration,
    compact({
      auth_provider: args.authProvider ?? "unknown",
      source_section: args.source,
      referrer_code: args.referrerCode,
      time_to_signup_s: args.timeToSignupS,
    }),
  );
}

export function trackSignupStarted(
  _client: MobileAnalyticsClient | null | undefined,
  args: { authProvider: string; source?: string },
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.signupStarted,
    compact({
      auth_provider: args.authProvider,
      source_section: args.source,
    }),
  );
}

export function trackLoginFailed(
  _client: MobileAnalyticsClient | null | undefined,
  args: {
    authProvider: string;
    failureReason: string;
    attemptNumber?: number;
  },
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.loginFailed,
    compact({
      auth_provider: args.authProvider,
      failure_reason: args.failureReason,
      attempt_number: args.attemptNumber,
    }),
  );
}

/** Client logout. Do NOT emit client `user_login` — schema marks it server-sourced. */
export function trackLogout(
  _client: MobileAnalyticsClient | null | undefined,
  args: { trigger: "user" | "expiry" | "forced"; sessionDurationS?: number },
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.logout,
    compact({
      trigger: args.trigger,
      session_duration_s: args.sessionDurationS,
    }),
  );
}

export function trackSearchOpen(
  _client: MobileAnalyticsClient | null | undefined,
  args: { source: string },
): void {
  trackClientEvent(ANALYTICS_EVENTS.searchOpen, {
    source_section: args.source,
  });
}

export function trackSearchSubmit(
  _client: MobileAnalyticsClient | null | undefined,
  args: {
    query: string;
    source: string;
    resultCount?: number;
    hasResults?: boolean;
  },
): void {
  // Interim defaults until search_submit moves to results-resolved (schema
  // requires result_count/has_results; keypress call sites cannot supply them).
  trackClientEvent(ANALYTICS_EVENTS.searchSubmit, {
    search_term: args.query,
    source_section: args.source,
    result_count: args.resultCount ?? 0,
    has_results: args.hasResults ?? false,
  });
}

/**
 * Identify the signed-in user — mirrors web PostHogAuthSync's identify payload
 * (region/locale/login_state/auth_flow) but sends platform: "mobile".
 * Delegates to the bus; the client argument is ignored (D2 stage 1).
 */
export function identifyUser(
  _client: MobileAnalyticsClient | null | undefined,
  userId: string,
  args: { region?: string; locale: AppLocale; authFlow?: string },
): void {
  try {
    identifyClientUser(
      userId,
      compact({
        region: args.region,
        locale: args.locale,
        login_state: "authenticated",
        platform: "mobile",
        auth_flow: args.authFlow,
      }),
    );
  } catch {
    // Swallowed — telemetry must not break auth flow.
  }
}

/** Clear PostHog identity on logout (mirrors web reset()). */
export function resetIdentity(
  _client: MobileAnalyticsClient | null | undefined,
): void {
  try {
    resetClientUser();
  } catch {
    // Swallowed.
  }
}

/** Handled / unhandled exception at the observability choke point. */
export function trackException(args: {
  exceptionType: string;
  sentryEventId?: string;
  pageType?: string;
  isFatal?: boolean;
}): void {
  trackClientEvent(
    ANALYTICS_EVENTS.exception,
    compact({
      exception_type: args.exceptionType,
      sentry_event_id: args.sentryEventId,
      page_type: args.pageType,
      is_fatal: args.isFatal,
    }),
  );
}

export function trackApiRequestFailed(args: {
  endpointGroup: string;
  statusCode: number;
  latencyMs?: number;
  retryCount?: number;
}): void {
  trackClientEvent(
    ANALYTICS_EVENTS.apiRequestFailed,
    compact({
      endpoint_group: args.endpointGroup,
      status_code: args.statusCode,
      latency_ms: args.latencyMs,
      retry_count: args.retryCount,
    }),
  );
}

export function trackApiSlowResponse(args: {
  endpointGroup: string;
  latencyMs: number;
  thresholdMs: number;
}): void {
  trackClientEvent(ANALYTICS_EVENTS.apiSlowResponse, {
    endpoint_group: args.endpointGroup,
    latency_ms: args.latencyMs,
    threshold_ms: args.thresholdMs,
  });
}

export function trackEmptyStateShown(args: {
  pageType: string;
  emptyReason?: string;
}): void {
  trackClientEvent(
    ANALYTICS_EVENTS.emptyStateShown,
    compact({
      page_type: args.pageType,
      empty_reason: args.emptyReason,
    }),
  );
}

export function trackErrorScreenShown(args: {
  pageType: string;
  errorType: string;
  isRetryable?: boolean;
}): void {
  trackClientEvent(
    ANALYTICS_EVENTS.errorScreenShown,
    compact({
      page_type: args.pageType,
      error_type: args.errorType,
      is_retryable: args.isRetryable,
    }),
  );
}

export function trackFavoriteAdded(
  _client: MobileAnalyticsClient | null | undefined,
  args: { brandId: string; sourceSection?: string },
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.favoriteAdded,
    compact({
      brand_id: args.brandId,
      source_section: args.sourceSection,
    }),
  );
}

export function trackFavoriteRemoved(
  _client: MobileAnalyticsClient | null | undefined,
  args: { brandId: string; sourceSection?: string },
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.favoriteRemoved,
    compact({
      brand_id: args.brandId,
      source_section: args.sourceSection,
    }),
  );
}

export function trackReferralLinkShared(
  _client: MobileAnalyticsClient | null | undefined,
  args: { shareChannel: string; sourceSection?: string },
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.referralLinkShared,
    compact({
      share_channel: args.shareChannel,
      source_section: args.sourceSection,
    }),
  );
}

export function trackCouponViewed(
  _client: MobileAnalyticsClient | null | undefined,
  args: {
    couponId: string;
    brandId: string;
    discountType?: string;
    sourceSection?: string;
  },
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.couponViewed,
    compact({
      coupon_id: args.couponId,
      brand_id: args.brandId,
      discount_type: args.discountType,
      source_section: args.sourceSection,
    }),
  );
}

export function trackCouponCopied(
  _client: MobileAnalyticsClient | null | undefined,
  args: {
    couponId: string;
    brandId: string;
    discountType?: string;
    sourceSection?: string;
  },
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.couponCopied,
    compact({
      coupon_id: args.couponId,
      brand_id: args.brandId,
      discount_type: args.discountType,
      source_section: args.sourceSection,
    }),
  );
}
