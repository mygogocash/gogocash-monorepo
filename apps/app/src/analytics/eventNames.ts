/**
 * The event-name table, split out of `events.ts`.
 *
 * It lives alone so that a module which only needs a NAME does not have to
 * import the tracker that uses those names. `events.ts` imports
 * `liveactivity/notifyClickout`, which reaches
 * `liveactivity/clickoutLiveActivityTelemetry`, which needed
 * `ANALYTICS_EVENTS` — a require cycle Metro reported on every boot
 * ("Require cycles are allowed, but can result in uninitialized values").
 * Under that cycle `ANALYTICS_EVENTS` could be observed as `undefined`
 * depending on which module the bundler happened to evaluate first.
 *
 * Nothing else belongs here. This file must import only TYPES, or the cycle
 * comes back through a different door.
 */

import type { EventName } from "@gogocash/analytics-schema";

export const ANALYTICS_EVENTS = {
  pageView: "page_view",
  categorySelect: "merchant_category_select",
  selectPromotion: "select_promotion",
  questStarted: "quest_started",
  cashbackWithdrawSuccess: "cashback_withdraw_success",
  completeRegistration: "complete_registration",
  searchOpen: "search_open",
  searchSubmit: "search_submit",
  searchSubmitted: "search_submitted",
  searchResultClicked: "search_result_clicked",
  walletViewed: "wallet_viewed",
  appInstalled: "app_installed",
  appOpened: "app_opened",
  appBackgrounded: "app_backgrounded",
  appForegrounded: "app_foregrounded",
  // Launch V2 overlay (splash brief §12): first-run intro + member launch.
  launchVariantShown: "launch_variant_shown",
  launchVariantSkipped: "launch_variant_skipped",
  launchVariantCompleted: "launch_variant_completed",
  // #586 — Involve Commission Xtra shops surface (Explore Shops directory).
  // Coarse, PDPA-safe aggregate impression props only.
  xtraShopView: "shop_view",
  brandDetailOpened: "brand_detail_opened",
  // D9 — affiliate click-out (shop detail / GoLink).
  cashbackActivationStarted: "cashback_activation_started",
  cashbackActivationAbandoned: "cashback_activation_abandoned",
  affiliateDeeplinkGenerated: "affiliate_deeplink_generated",
  affiliateLinkOpened: "affiliate_link_opened",
  affiliateLinkFailed: "affiliate_link_failed",
  // iOS Live Activity click-out card. Presentation telemetry, deliberately
  // outside the affiliate_* funnel so it cannot dilute money-path metrics.
  liveActivityStarted: "live_activity_started",
  liveActivityEnded: "live_activity_ended",
  liveActivityBlocked: "live_activity_blocked",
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
  referralInviteLanded: "referral_invite_landed",
  referralInviterNamed: "referral_inviter_named",
  couponViewed: "coupon_viewed",
  couponCopied: "coupon_copied",
  compareKitOpen: "compare_kit_open",
  compareRankView: "compare_rank_view",
  compareWinnerClick: "compare_winner_click",
  // #2587 slice 0 — one event per settled GoGoLink paste.
  goLinkPasteResolved: "golink_paste_resolved",
} as const satisfies Record<string, EventName>;

export type AnalyticsEventName =
  (typeof ANALYTICS_EVENTS)[keyof typeof ANALYTICS_EVENTS];
