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

import {
  BRAND_DETAIL_SOURCE_SECTIONS,
  activationDetailProperties,
  amountBand,
  queryLengthBand,
  type ActivationDetailInput,
  type BrandDetailSourceSection,
  type CashbackActivationLastStage,
  type GoLinkPasteStatus,
  type GoLinkUnmatchedReason,
  type ReferralInviterNamedOutcome,
  type ReferralInviterNamedSource,
} from "@gogocash/analytics-schema";

import { setAnalyticsLoginState } from "@mobile/analytics/analyticsAmbient";
import type {
  LaunchVariantCompletedArgs,
  LaunchVariantShownArgs,
  LaunchVariantSkippedArgs,
} from "@mobile/launch/launchContract";
import {
  decideApiRequestFailedEmit,
  decideApiSlowResponseEmit,
} from "@mobile/analytics/apiTelemetryBudget";
import { notifyClickoutForLiveActivity } from "@mobile/liveactivity/notifyClickout";
import { noteCashbackClickOut } from "@mobile/push/firstClickOutPrompt";
import {
  identifyClientUser,
  resetClientUser,
  startBrandDetailJourney,
  startCashbackActivationJourney,
  trackClientEvent,
} from "@mobile/analytics/bus";

/*
 * Re-exported, not defined here: the table lives in `eventNames.ts` so that
 * `clickoutLiveActivityTelemetry` can take a name without importing this
 * module, which imports it back. See that file's header.
 */
export {
  ANALYTICS_EVENTS,
  type AnalyticsEventName,
} from "@mobile/analytics/eventNames";
// Imported as well as re-exported: `export ... from` forwards the binding
// without introducing it locally, and the trackers below use it by name.
import { ANALYTICS_EVENTS } from "@mobile/analytics/eventNames";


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

const BRAND_DETAIL_OFFER_ID_MAX_LENGTH = 128;
const BRAND_DETAIL_OFFER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

function normalizeBrandDetailOfferId(value: string): string | null {
  const trimmed = value.trim();
  if (
    trimmed !== value ||
    trimmed.length === 0 ||
    trimmed.length > BRAND_DETAIL_OFFER_ID_MAX_LENGTH ||
    !BRAND_DETAIL_OFFER_ID_PATTERN.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

export function trackBrandDetailOpened(
  _client: MobileAnalyticsClient | null | undefined,
  args: {
    brandId: string;
    sourceSection: BrandDetailSourceSection;
  },
): boolean {
  const brandId = normalizeBrandDetailOfferId(args.brandId);
  if (!brandId || !BRAND_DETAIL_SOURCE_SECTIONS.includes(args.sourceSection)) {
    return false;
  }

  const journeyId = startBrandDetailJourney(brandId);
  trackClientEvent(
    ANALYTICS_EVENTS.brandDetailOpened,
    {
      brand_id: brandId,
      source_section: args.sourceSection,
      journey_id: journeyId,
    },
  );
  return true;
}

export type CashbackActivationDetailArgs = ActivationDetailInput;

export function trackCashbackActivationStarted(
  _client: MobileAnalyticsClient | null | undefined,
  args: {
    brandId: string;
    offerId?: string | number;
    cashbackRate?: string;
    source?: string;
  } & CashbackActivationDetailArgs,
): void {
  // #1500: the first activation after a same-brand detail navigation consumes
  // that journey. Repeat, deep-link, cross-brand, and reset cases mint fresh.
  startCashbackActivationJourney(args.brandId);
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
      ...activationDetailProperties(args),
    }),
  );
}

export function trackCashbackActivationAbandoned(
  _client: MobileAnalyticsClient | null | undefined,
  args: {
    brandId: string;
    lastStage: CashbackActivationLastStage;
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
    openMethod: "inapp_browser" | "external" | "app_deeplink" | "web_same_tab";
    timeToOpenMs?: number;
  } & CashbackActivationDetailArgs,
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.affiliateLinkOpened,
    compact({
      brand_id: args.brandId,
      open_method: args.openMethod,
      time_to_open_ms: args.timeToOpenMs,
      ...activationDetailProperties(args),
    }),
  );

  // The one chokepoint for the iOS click-out Live Activity. This helper is
  // called from exactly four places, all inside the `outcome.ok` branch of
  // `openTrackedDestination`, so hooking here covers every affiliate surface
  // and cannot fire over a failed mint. The callee is fail-closed (flag,
  // platform, open method, blank brand) and never throws.
  //
  // Precedent for a side effect in this file: trackCashbackActivationStarted
  // already calls startCashbackActivationJourney.
  notifyClickoutForLiveActivity({
    brandId: args.brandId,
    brandName: args.brandName,
    openMethod: args.openMethod,
  });
  // Same chokepoint, same guarantees: arms the first click-out push
  // pre-prompt (push/firstClickOutPrompt.ts). Never throws, and runs whether
  // or not analytics consent was given, because it is not analytics.
  noteCashbackClickOut();
}

export function trackAffiliateLinkFailed(
  _client: MobileAnalyticsClient | null | undefined,
  args: {
    brandId: string;
    brandName?: string;
    failureStage: string;
    failureReason: string;
  },
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.affiliateLinkFailed,
    compact({
      brand_id: args.brandId,
      brand_name: args.brandName,
      failure_stage: args.failureStage,
      failure_reason: args.failureReason,
    }),
  );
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
    source: string;
    resultCount: number;
    hasResults: boolean;
    queryLength: number;
  },
): void {
  // Results-resolved only — never send the raw search string (PDPA).
  trackClientEvent(ANALYTICS_EVENTS.searchSubmit, {
    query_length_band: queryLengthBand(args.queryLength),
    source_section: args.source,
    result_count: args.resultCount,
    has_results: args.hasResults,
  });
}

/**
 * UX-06-AC01 — the explicit submission signal. Fires on user submit, before
 * results exist; `trackSearchSubmit` stays the results-resolved signal. Bands
 * only, never the raw query string (PDPA).
 */
export function trackSearchSubmitted(
  _client: MobileAnalyticsClient | null | undefined,
  args: {
    source: string;
    queryLength: number;
  },
): void {
  trackClientEvent(ANALYTICS_EVENTS.searchSubmitted, {
    query_length_band: queryLengthBand(args.queryLength),
    source_section: args.source,
  });
}

export function trackSearchResultClicked(
  _client: MobileAnalyticsClient | null | undefined,
  args: {
    resultId: string;
    position: number;
    queryLength: number;
    resultType?: string;
  },
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.searchResultClicked,
    compact({
      result_id: args.resultId,
      result_position: args.position,
      query_length_band: queryLengthBand(args.queryLength),
      result_type: args.resultType,
    }),
  );
}

export function trackWalletViewed(
  _client: MobileAnalyticsClient | null | undefined,
  args: { balanceTHB: number; pendingTHB: number },
): void {
  trackClientEvent(ANALYTICS_EVENTS.walletViewed, {
    balance_band: amountBand(args.balanceTHB),
    pending_band: amountBand(args.pendingTHB),
    has_pending_conversions: args.pendingTHB > 0,
  });
}

/**
 * Typed native app lifecycle producers (PH-2.4). PostHog's automatic
 * `Application *` capture is disabled (captureAppLifecycleEvents: false in
 * createPostHogClient.native.ts) — AppLifecycleTracker is the ONLY caller of
 * these four. No _client param: these have no legacy MobileAnalyticsClient
 * call sites to stay compatible with (D2 stage-1 pattern doesn't apply).
 */
export function trackAppInstalled(args: {
  installSource?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  referrerCode?: string;
  isReinstall?: boolean;
}): void {
  trackClientEvent(
    ANALYTICS_EVENTS.appInstalled,
    compact({
      install_source: args.installSource,
      utm_source: args.utmSource,
      utm_medium: args.utmMedium,
      utm_campaign: args.utmCampaign,
      referrer_code: args.referrerCode,
      is_reinstall: args.isReinstall,
    }),
  );
}

export function trackAppOpened(args: {
  openSource: "cold" | "warm" | "deeplink" | "push" | "telegram";
  timeSinceLastOpenH?: number;
}): void {
  trackClientEvent(
    ANALYTICS_EVENTS.appOpened,
    compact({
      open_source: args.openSource,
      time_since_last_open_h: args.timeSinceLastOpenH,
    }),
  );
}

export function trackAppBackgrounded(args: {
  sessionDurationS?: number;
  screensViewed?: number;
}): void {
  trackClientEvent(
    ANALYTICS_EVENTS.appBackgrounded,
    compact({
      session_duration_s: args.sessionDurationS,
      screens_viewed: args.screensViewed,
    }),
  );
}

export function trackAppForegrounded(args: {
  sessionDurationS?: number;
  screensViewed?: number;
}): void {
  trackClientEvent(
    ANALYTICS_EVENTS.appForegrounded,
    compact({
      session_duration_s: args.sessionDurationS,
      screens_viewed: args.screensViewed,
    }),
  );
}

/**
 * Launch V2 overlay (splash brief §12). Called only by `LaunchOverlay`. The bus
 * drops all three without `product_analytics` consent — brand-new installs see
 * the intro before the consent prompt, so its events mostly never send, and
 * nothing is stored for replay (owner decision 6). Timings round to whole ms.
 */
export function trackLaunchVariantShown(args: LaunchVariantShownArgs): void {
  trackClientEvent(ANALYTICS_EVENTS.launchVariantShown, {
    variant: args.variant,
    reason: args.reason,
    motion: args.motion,
    decision_ms: Math.round(args.decisionMs),
  });
}

export function trackLaunchVariantSkipped(
  args: LaunchVariantSkippedArgs,
): void {
  trackClientEvent(ANALYTICS_EVENTS.launchVariantSkipped, {
    variant: args.variant,
    phase: args.phase,
    at_ms: Math.round(args.atMs),
  });
}

export function trackLaunchVariantCompleted(
  args: LaunchVariantCompletedArgs,
): void {
  trackClientEvent(ANALYTICS_EVENTS.launchVariantCompleted, {
    variant: args.variant,
    reason: args.reason,
    motion: args.motion,
    duration_ms: Math.round(args.durationMs),
    wait_ms: Math.round(args.waitMs),
    capped: args.capped,
    skipped: args.skipped,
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
  pageType?: string;
  isFatal?: boolean;
}): void {
  trackClientEvent(
    ANALYTICS_EVENTS.exception,
    compact({
      exception_type: args.exceptionType,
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
  const decision = decideApiRequestFailedEmit({
    endpointGroup: args.endpointGroup,
    statusCode: args.statusCode,
  });
  if (!decision.emit) {
    return;
  }

  trackClientEvent(
    ANALYTICS_EVENTS.apiRequestFailed,
    compact({
      endpoint_group: args.endpointGroup,
      status_code: args.statusCode,
      error_class: decision.errorClass,
      latency_ms: args.latencyMs,
      retry_count: args.retryCount,
      suppressed_count:
        decision.suppressedCount > 0 ? decision.suppressedCount : undefined,
    }),
  );
}

export function trackApiSlowResponse(args: {
  endpointGroup: string;
  latencyMs: number;
  thresholdMs: number;
}): void {
  const decision = decideApiSlowResponseEmit({
    endpointGroup: args.endpointGroup,
  });
  if (!decision.emit) {
    return;
  }

  trackClientEvent(
    ANALYTICS_EVENTS.apiSlowResponse,
    compact({
      endpoint_group: args.endpointGroup,
      latency_ms: args.latencyMs,
      threshold_ms: args.thresholdMs,
      suppressed_count:
        decision.suppressedCount > 0 ? decision.suppressedCount : undefined,
    }),
  );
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

export function trackReferralInviteLanded(
  _client: MobileAnalyticsClient | null | undefined,
  args: { linkShape: "referral_id" | "ref" | "liff_state" },
): void {
  trackClientEvent(
    ANALYTICS_EVENTS.referralInviteLanded,
    compact({
      link_shape: args.linkShape,
    }),
  );
}

/**
 * A friend named (or tried to name) their inviter by code after sign-up. The
 * source and how it ended only: never the typed code or who it belongs to.
 */
export function trackReferralInviterNamed(args: {
  source: ReferralInviterNamedSource;
  outcome: ReferralInviterNamedOutcome;
}): void {
  trackClientEvent(ANALYTICS_EVENTS.referralInviterNamed, {
    source: args.source,
    outcome: args.outcome,
  });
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

const COMPARE_KIT_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const COMPARE_BRAND_TOKEN_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;

function sanitizeCompareKitId(value: string): string {
  const trimmed = value.trim().toLowerCase();
  return COMPARE_KIT_ID_PATTERN.test(trimmed) ? trimmed : "paste";
}

export function trackCompareKitOpen(args: { kitId: string }): void {
  trackClientEvent(ANALYTICS_EVENTS.compareKitOpen, {
    kit_id: sanitizeCompareKitId(args.kitId),
  });
}

export function trackCompareRankView(args: {
  kitId: string;
  itemCount: number;
  matchedCount: number;
  hasWinner: boolean;
  hasCompetitorRate?: boolean;
  gogocashNetBeatsCompetitor?: boolean;
}): void {
  trackClientEvent(ANALYTICS_EVENTS.compareRankView, {
    kit_id: sanitizeCompareKitId(args.kitId),
    item_count: args.itemCount,
    matched_count: args.matchedCount,
    has_winner: args.hasWinner,
    has_competitor_rate: Boolean(args.hasCompetitorRate),
    gogocash_net_beats_competitor: Boolean(args.gogocashNetBeatsCompetitor),
  });
}

export function trackCompareWinnerClick(args: {
  kitId: string;
  brandToken?: string | null;
  hasCompetitorRate?: boolean;
  gogocashNetBeatsCompetitor?: boolean;
}): void {
  const token = args.brandToken?.trim().toLowerCase() ?? "";
  trackClientEvent(
    ANALYTICS_EVENTS.compareWinnerClick,
    compact({
      kit_id: sanitizeCompareKitId(args.kitId),
      brand_token: COMPARE_BRAND_TOKEN_PATTERN.test(token) ? token : undefined,
      has_competitor_rate: Boolean(args.hasCompetitorRate),
      gogocash_net_beats_competitor: Boolean(args.gogocashNetBeatsCompetitor),
    }),
  );
}

/**
 * #2587 slice 0 — one event per settled GoGoLink paste, so the share of pastes
 * that can earn is measurable and the next slice is chosen on data. The brand
 * token is host-derived; the pasted and resolved URLs never ride on the event.
 */
export function trackGoLinkPasteResolved(args: {
  status: GoLinkPasteStatus;
  brandToken?: string | null;
  unmatchedReason?: GoLinkUnmatchedReason;
  isXtra?: boolean;
  wasShortLink?: boolean;
}): void {
  const token = args.brandToken?.trim().toLowerCase() ?? "";
  trackClientEvent(
    ANALYTICS_EVENTS.goLinkPasteResolved,
    compact({
      status: args.status,
      brand_token: COMPARE_BRAND_TOKEN_PATTERN.test(token) ? token : undefined,
      unmatched_reason: args.unmatchedReason,
      is_xtra: args.isXtra,
      was_short_link: args.wasShortLink,
    }),
  );
}
