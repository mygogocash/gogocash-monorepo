/**
 * The event-metadata layer, moved out of `index.ts`.
 *
 * `index.ts` re-exports `projectEventPayload` from `project.ts`, and
 * `project.ts` needs `EVENT_METADATA`. While that table lived in the barrel the
 * two modules required each other, and Metro warned on every boot:
 *
 *   Require cycle: index.ts -> project.ts -> index.ts
 *   Require cycles are allowed, but can result in uninitialized values.
 *
 * It was benign in practice — `EVENT_METADATA` is only read inside
 * `projectEventPayload`, at call time, never during module evaluation — but it
 * is the kind of benign that stops being benign the first time someone reads
 * the table at module scope.
 *
 * Sitting below the barrel breaks it: `index.ts` imports this file, this file
 * imports nobody who imports back. The `EventName`/`EventMetadata` imports
 * below are TYPE-ONLY and erased at build, so they add no runtime edge — keep
 * them that way, or the cycle returns silently.
 */

import { LEGITIMATE_INTEREST_EVENTS } from "./consent.ts";
import type { ConsentPurpose } from "./consent.ts";
import { GOGOPASS_CLIENT_EVENTS } from "./gogopass.ts";
import type {
  EventDestination,
  EventMetadata,
  EventMetadataRaw,
  EventName,
  IdempotencyStrategy,
  RetentionClass,
  VolumeBand,
} from "./index.ts";

export const DESTINATION_CONSENT_PURPOSE: Record<
  EventDestination,
  ConsentPurpose
> = {
  PH: "product_analytics",
  GA: "marketing_analytics",
  Ads: "marketing_analytics",
};

const ACTIVE_EVENTS: ReadonlySet<EventName> = new Set<EventName>([
  // SERVER_EMITTER_COVERAGE (packages/analytics-schema/src/__tests__/schema-contract.test.ts)
  "user_login",
  "complete_registration",
  "withdraw_requested",
  "withdraw_blocked",
  "cashback_withdraw_success",
  "withdraw_failed",
  "points_granted",
  "points_clawed_back",
  "quest_task_completed",
  "quest_completed",
  "referral_signup_attributed",
  "referral_signup_attached",
  "conversion_recorded",
  "conversion_status_changed",
  "conversion_rejected",
  "conversion_orphaned",
  "analytics_consent_suppressed",
  "affiliate_deeplink_generated",
  "involve_xtra_sync",
  "gototrack_merchant_detected",
  "gototrack_activation_completed",
  "gototrack_agent_merchant_matched",
  "missing_conversion_reported",
  "spend_import_started",
  "spend_import_completed",
  "spend_import_failed",
  "spend_tx_added",
  "consent_banner_shown",
  "consent_granted",
  "consent_denied",
  "consent_revoked",
  "data_export_requested",
  "data_deletion_requested",
  // Explicit client-active call-outs (D1.1)
  "page_view",
  "brand_detail_opened",
  "search_submit",
  // UX-06-AC01 — explicit-submission signal, distinct from results-resolved.
  "search_submitted",
  "api_request_failed",
  "api_slow_response",
  "$exception",
  "app_opened",
  "app_installed",
  // PH-2.4 — apps/app/src/analytics/AppLifecycleTracker.tsx (typed native
  // lifecycle; native SDK captureAppLifecycleEvents disabled) + wallet/search
  // producers wired directly on their screens (events.ts).
  "app_backgrounded",
  "app_foregrounded",
  "wallet_viewed",
  "search_result_clicked",
  // apps/app/src/analytics/events.ts (ANALYTICS_EVENTS map + helpers)
  "merchant_category_select",
  "select_promotion",
  "quest_started",
  "search_open",
  "shop_view",
  "cashback_activation_started",
  "cashback_activation_abandoned",
  "affiliate_link_opened",
  "affiliate_link_failed",
  "live_activity_started",
  "live_activity_ended",
  "live_activity_blocked",
  "withdraw_started",
  "withdraw_method_selected",
  "withdraw_form_error",
  "signup_started",
  "login_failed",
  "logout",
  "empty_state_shown",
  "error_screen_shown",
  "favorite_added",
  "favorite_removed",
  "referral_link_shared",
  "referral_invite_landed",
  "referral_inviter_named",
  "coupon_viewed",
  "coupon_copied",
  "compare_kit_open",
  "compare_rank_view",
  "compare_winner_click",
  // apps/app/src/features/useGoLinkResolution.ts (#2587 slice 0)
  "golink_paste_resolved",
  // apps/app/src/gototrack/telemetry.ts
  "gototrack_permission_requested",
  "gototrack_permission_granted",
  "gototrack_permission_denied",
  "gototrack_prompt_shown",
  "gototrack_prompt_accepted",
  "gototrack_disabled",
  // apps/app/src/push/pushPermissionTelemetry.ts + consent/systemPermissionTelemetry.ts (#2653)
  "push_permission_requested",
  "push_permission_granted",
  "push_permission_denied",
  "system_permission_outcome",
  // apps/app/src/quest/questTaskTelemetry.ts
  "quest_task_viewed",
  "leaderboard_viewed",
  "quest_task_clicked",
  // apps/app/src/billing/gogopassTelemetry.ts (GoGoPass brief section 8).
  // The planned GoGoPass events (GOGOPASS_PLANNED_EVENTS) stay out until
  // their producers land.
  ...GOGOPASS_CLIENT_EVENTS,
  // v2 Home engagement (docs/superpowers/plans/2026-09-27-v2-engagement.md).
  // Producers land in the same stacked PR, each behind a default-off flag:
  //  - server: apps/api/src/daily-checkin/daily-checkin.service.ts
  //    (streak_*, withdraw_fee_coupon_issued; see SERVER_EMITTER_COVERAGE)
  //  - client: apps/app/src/rewards/dailyCheckin + screens/home/HomeV2DailyRewardsCard (daily_reward_*)
  //  - client: apps/app/src/screens/home/moreFeed (home_rail_viewed, home_feed_*)
  //  - client: apps/app/src/screens/home/flashSale + screens/v2/flashSale (flash_sale_*)
  //  - client: apps/app/src/screens/home/floatingWidget (floating_widget_*)
  "streak_continued",
  "streak_broken",
  "withdraw_fee_coupon_issued",
  "daily_reward_viewed",
  "daily_reward_claim_tapped",
  "daily_reward_boost_tapped",
  "daily_reward_coupon_use_tapped",
  "home_rail_viewed",
  "home_feed_item_clicked",
  "home_feed_end_reached",
  "flash_sale_viewed",
  "flash_sale_item_clicked",
  "floating_widget_viewed",
  "floating_widget_clicked",
  "floating_widget_dismissed",
  // apps/app/src/screens/v2/services/CustomerServicesV2Screen.tsx — "Your
  // services" edit mode (add / remove / move / reset of the Home grid order).
  "home_services_customized",
  // apps/app/src/onboarding/** — Welcome & Get started v2 (brief §9). Consent
  // still gates delivery: bus.ts drops these before the member answers.
  "onboarding_started",
  "onboarding_step_viewed",
  "onboarding_completed",
  "onboarding_abandoned",
  // apps/app/src/launch/LaunchOverlay.tsx via events.ts — Launch V2 (splash
  // brief §12). Consent-gated like the rest; the intro's mostly drop, by design.
  "launch_variant_shown",
  "launch_variant_skipped",
  "launch_variant_completed",
  // apps/app/src/chat/chatTelemetry.ts (in-app support chat plan §15, slice S8:
  // Activity tab Messages segment + "GoGoCash updates" feed)
  "chat_hub_opened",
  "updates_feed_opened",
  "update_viewed",
  "update_cta_tapped",
  // apps/app/src/push/pushOpenedTelemetry.ts (trackPushOpened), called once per
  // tap from PushNotificationBridge.native.tsx (plan §15, slice S9). Carries
  // notification_type and the opaque campaign_id only. push_received has no
  // producer yet and stays planned.
  "push_opened",
]);

/** conversion_, withdraw_, points_ — the money-path events (D1.1 volume/retention/idempotency rules). */
function isMoneyPathEvent(name: EventName): boolean {
  return (
    name.startsWith("conversion") ||
    name.startsWith("withdraw") ||
    name.startsWith("points")
  );
}

function computeConsentPurpose(
  name: EventName,
  raw: EventMetadataRaw,
): ConsentPurpose | "legitimate_interest" {
  if (LEGITIMATE_INTEREST_EVENTS.has(name)) return "legitimate_interest";
  const firstDestination = raw.destinations[0] ?? "PH";
  return DESTINATION_CONSENT_PURPOSE[firstDestination];
}

function computeVolumeBand(name: EventName): VolumeBand {
  if (name === "page_view" || name.startsWith("api_")) return "high";
  if (isMoneyPathEvent(name)) return "low";
  return "medium";
}

function computeRetentionClass(
  name: EventName,
  raw: EventMetadataRaw,
): RetentionClass {
  if (isMoneyPathEvent(name)) return "financial_audit";
  return raw.pii === "none" ? "product" : "ephemeral";
}

function computeIdempotency(name: EventName): IdempotencyStrategy {
  return isMoneyPathEvent(name) ? "insert_id" : "none";
}

/**
 * Fills the 5-field `EVENT_METADATA_RAW` entries out to the full
 * `EventMetadata` contract from policy (ACTIVE_EVENTS / consent / naming
 * convention), so the hand-authored entries never need per-event edits
 * when the contract grows a field.
 */
export function enrichEventMetadata(
  raw: Record<EventName, EventMetadataRaw>,
): Record<EventName, EventMetadata> {
  const enriched = {} as Record<EventName, EventMetadata>;
  for (const name of Object.keys(raw) as EventName[]) {
    const entry = raw[name];
    enriched[name] = {
      ...entry,
      lifecycle: ACTIVE_EVENTS.has(name) ? "active" : "planned",
      business_question: entry.description,
      consent_purpose: computeConsentPurpose(name, entry),
      volume_band: computeVolumeBand(name),
      retention_class: computeRetentionClass(name, entry),
      idempotency: computeIdempotency(name),
    };
  }
  return enriched;
}

export const EVENT_METADATA_RAW: Record<EventName, EventMetadataRaw> = {
  app_installed: {
    source: "client",
    destinations: ["PH", "GA"],
    pii: "none",
    owner: "growth",
    description: "First launch after installation",
  },
  app_opened: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "App session entry",
  },
  onboarding_started: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "Onboarding flow started",
  },
  onboarding_step_viewed: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "Onboarding slide viewed",
  },
  onboarding_completed: {
    source: "client",
    destinations: ["PH", "GA"],
    pii: "none",
    owner: "growth",
    description: "Onboarding finished",
  },
  onboarding_abandoned: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "Onboarding exited early",
  },
  launch_variant_shown: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "First-run launch intro decided and started",
  },
  launch_variant_skipped: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "First-run launch intro skipped by tap or back",
  },
  launch_variant_completed: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "Launch overlay finished (intro or minimal)",
  },
  signup_started: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "Registration flow opened",
  },
  complete_registration: {
    source: "both",
    destinations: ["PH", "GA", "Ads"],
    pii: "none",
    owner: "growth",
    description: "User registered",
  },
  user_login: {
    source: "server",
    destinations: ["PH"],
    pii: "none",
    owner: "auth",
    description: "User authenticated",
  },
  login_failed: {
    source: "both",
    destinations: ["PH"],
    pii: "none",
    owner: "auth",
    description: "Authentication error",
  },
  logout: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "auth",
    description: "Session ended by logout",
  },

  consent_banner_shown: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "pdpa",
    description: "PDPA banner displayed",
  },
  consent_granted: {
    source: "both",
    destinations: ["PH"],
    pii: "none",
    owner: "pdpa",
    description: "Consent purposes accepted",
  },
  consent_denied: {
    source: "both",
    destinations: ["PH"],
    pii: "none",
    owner: "pdpa",
    description: "Consent purposes rejected",
  },
  consent_revoked: {
    source: "both",
    destinations: ["PH"],
    pii: "none",
    owner: "pdpa",
    description: "Consent revoked in settings",
  },
  privacy_center_viewed: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "pdpa",
    description: "Privacy Center opened",
  },
  data_export_requested: {
    source: "server",
    destinations: ["PH"],
    pii: "none",
    owner: "pdpa",
    description: "DSAR export requested",
  },
  data_deletion_requested: {
    source: "server",
    destinations: ["PH"],
    pii: "none",
    owner: "pdpa",
    description: "DSAR deletion requested",
  },

  page_view: {
    source: "client",
    destinations: ["PH", "GA"],
    pii: "none",
    owner: "product",
    description: "Screen or web page loaded",
  },
  home_rail_viewed: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "product",
    description: "Home section scrolled into view",
  },
  home_rail_scrolled: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "product",
    description: "Home section scrolled horizontally",
  },
  brand_list_viewed: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "product",
    description: "Brand directory page viewed",
  },
  brand_viewed: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "product",
    description: "Brand details page viewed",
  },
  brand_detail_opened: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "product",
    description: "Internal brand detail opened from a known product surface",
  },
  merchant_category_select: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "product",
    description: "Category filter selected",
  },
  shop_view: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "product",
    description: "Shop list viewed",
  },
  shop_click: {
    source: "client",
    destinations: ["PH", "GA"],
    pii: "none",
    owner: "product",
    description: "Shop item selected",
  },
  search_open: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "product",
    description: "Search UI opened",
  },
  search_submit: {
    source: "client",
    destinations: ["PH", "GA"],
    pii: "none",
    owner: "product",
    description:
      "Search results resolved (bounded metadata only — no raw query string). Results signal only: use search_submitted for the explicit user submission.",
  },
  search_submitted: {
    source: "client",
    destinations: ["PH", "GA"],
    pii: "none",
    owner: "product",
    description:
      "Explicit search submission, before results exist (bounded metadata only — no raw query string)",
  },
  search_result_clicked: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "product",
    description: "Search result item selected",
  },
  search_abandoned: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "product",
    description: "Search exited without click",
  },
  filter_applied: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "product",
    description: "Filter option toggled",
  },
  favorite_added: {
    source: "both",
    destinations: ["PH"],
    pii: "none",
    owner: "product",
    description: "Brand added to favorites",
  },
  favorite_removed: {
    source: "both",
    destinations: ["PH"],
    pii: "none",
    owner: "product",
    description: "Brand removed from favorites",
  },
  select_promotion: {
    source: "client",
    destinations: ["PH", "GA"],
    pii: "none",
    owner: "marketing",
    description: "Promo banner tapped",
  },
  coupon_viewed: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "product",
    description: "Coupon detail viewed",
  },
  coupon_copied: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "product",
    description: "Coupon code copied",
  },

  cashback_activation_started: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "Cashback click-out initiated",
  },
  affiliate_deeplink_generated: {
    source: "server",
    destinations: ["PH"],
    pii: "pseudonymous",
    owner: "backend",
    description: "Affiliate link generated",
  },
  affiliate_link_opened: {
    source: "client",
    destinations: ["PH", "GA"],
    pii: "none",
    owner: "growth",
    description: "Affiliate link handoff completed",
  },
  affiliate_link_failed: {
    source: "both",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "Affiliate link generation/open failed",
  },
  live_activity_started: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "iOS Live Activity click-out card shown",
  },
  live_activity_ended: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "iOS Live Activity click-out card ended",
  },
  live_activity_blocked: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "iOS Live Activity click-out card suppressed by a gate",
  },
  cashback_activation_confirmed: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "Click-out confirmed by user",
  },
  cashback_activation_abandoned: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "Click-out abandoned before open",
  },
  store_return_detected: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "User returned from merchant app",
  },
  compare_kit_open: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "GoGoCompare kit or paste surface opened",
  },
  compare_rank_view: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "GoGoCompare rank result rendered",
  },
  compare_winner_click: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "GoGoCompare winner Shop Now tapped",
  },
  golink_paste_resolved: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "GoGoLink paste settled on a resolution status (funnel measure)",
  },

  conversion_recorded: {
    source: "server",
    destinations: ["PH", "GA", "Ads"],
    pii: "pseudonymous",
    owner: "finance",
    description: "Affiliate conversion recorded",
  },
  conversion_status_changed: {
    source: "server",
    destinations: ["PH"],
    pii: "none",
    owner: "finance",
    description: "Pending/approved status updated",
  },
  conversion_rejected: {
    source: "server",
    destinations: ["PH"],
    pii: "none",
    owner: "finance",
    description: "Conversion rejected by merchant",
  },
  conversion_orphaned: {
    source: "server",
    destinations: ["PH"],
    pii: "none",
    owner: "finance",
    description: "Conversion with no click match",
  },
  analytics_consent_suppressed: {
    source: "server",
    destinations: ["PH"],
    pii: "none",
    owner: "core",
    description: "Server consent gate dropped an event",
  },
  missing_conversion_reported: {
    source: "both",
    destinations: ["PH"],
    pii: "none",
    owner: "support",
    description: "User reported missing cashback",
  },
  spend_import_started: {
    source: "both",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "GoGoSpend CSV import queued",
  },
  spend_import_completed: {
    source: "server",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "GoGoSpend CSV import succeeded",
  },
  spend_import_failed: {
    source: "server",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "GoGoSpend CSV import failed closed",
  },
  spend_tx_added: {
    source: "both",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "GoGoSpend manual transaction added",
  },
  points_granted: {
    source: "server",
    destinations: ["PH"],
    pii: "none",
    owner: "gamification",
    description: "Points added to account",
  },
  points_clawed_back: {
    source: "server",
    destinations: ["PH"],
    pii: "none",
    owner: "gamification",
    description: "Points removed from account (compensating ledger)",
  },
  involve_xtra_sync: {
    source: "server",
    destinations: ["PH"],
    pii: "none",
    owner: "backend",
    description: "Involve Asia Xtra sync complete",
  },

  quest_started: {
    source: "both",
    destinations: ["PH", "GA"],
    pii: "none",
    owner: "gamification",
    description: "Quest joined",
  },
  quest_task_viewed: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "gamification",
    description: "Quest step details opened",
  },
  quest_task_clicked: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "gamification",
    description: "Quest task row tapped",
  },
  quest_task_completed: {
    source: "server",
    destinations: ["PH"],
    pii: "none",
    owner: "gamification",
    description: "Quest step finished",
  },
  quest_task_failed: {
    source: "both",
    destinations: ["PH"],
    pii: "none",
    owner: "gamification",
    description: "Quest step failed",
  },
  quest_completed: {
    source: "server",
    destinations: ["PH", "GA"],
    pii: "none",
    owner: "gamification",
    description: "All quest steps finished",
  },
  quest_abandoned: {
    source: "server",
    destinations: ["PH"],
    pii: "none",
    owner: "gamification",
    description: "Quest expired or abandoned",
  },
  leaderboard_viewed: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "gamification",
    description: "Leaderboard opened",
  },
  streak_continued: {
    source: "server",
    destinations: ["PH"],
    pii: "none",
    owner: "gamification",
    description:
      "Daily streak maintained: a Daily Rewards claim landed on the Bangkok day after the previous claim",
  },
  streak_broken: {
    source: "server",
    destinations: ["PH"],
    pii: "none",
    owner: "gamification",
    description:
      "Daily streak lost: a Daily Rewards claim after a missed Bangkok day restarted the cycle at Day 1",
  },

  wallet_viewed: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "finance",
    description: "Wallet screen opened",
  },
  withdraw_started: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "finance",
    description: "Withdrawal flow initiated",
  },
  withdraw_method_selected: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "finance",
    description: "Payout channel chosen",
  },
  withdraw_form_error: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "finance",
    description: "Form validation error",
  },
  withdraw_requested: {
    // "both": server fires the authoritative record (withdraw-telemetry.service.ts);
    // trackWithdrawRequested (events.ts) also fires an optimistic client-side
    // copy so Ads/GA conversion pixels attach to the browser session that
    // holds the click ID — PH-1.2 runtime projection allows source:"both"
    // from either side.
    source: "both",
    destinations: ["PH", "GA"],
    pii: "none",
    owner: "finance",
    description: "Payout requested",
  },
  withdraw_blocked: {
    // "both" — see withdraw_requested; trackWithdrawBlocked fires client-side.
    source: "both",
    destinations: ["PH"],
    pii: "none",
    owner: "finance",
    description: "Payout blocked by risk/kyc/limit",
  },
  cashback_withdraw_success: {
    // "both" — see withdraw_requested; trackCashbackWithdrawSuccess fires
    // client-side (needed for Ads conversion attribution).
    source: "both",
    destinations: ["PH", "GA", "Ads"],
    pii: "none",
    owner: "finance",
    description: "Payout processed successfully",
  },
  withdraw_failed: {
    // "both" — see withdraw_requested; trackWithdrawFailed fires client-side.
    source: "both",
    destinations: ["PH"],
    pii: "none",
    owner: "finance",
    description: "Payout processing error",
  },
  kyc_started: {
    source: "both",
    destinations: ["PH"],
    pii: "none",
    owner: "compliance",
    description: "KYC verification started",
  },
  kyc_submitted: {
    source: "both",
    destinations: ["PH"],
    pii: "none",
    owner: "compliance",
    description: "KYC docs uploaded",
  },
  kyc_approved: {
    source: "both",
    destinations: ["PH"],
    pii: "none",
    owner: "compliance",
    description: "KYC verified",
  },
  kyc_rejected: {
    source: "both",
    destinations: ["PH"],
    pii: "none",
    owner: "compliance",
    description: "KYC rejected",
  },

  gototrack_prompt_shown: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "gototrack",
    description: "GoGoTrack detection prompt shown",
  },
  gototrack_prompt_accepted: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "gototrack",
    description: "GoGoTrack prompt accepted",
  },
  gototrack_prompt_dismissed: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "gototrack",
    description: "GoGoTrack prompt dismissed",
  },
  gototrack_permission_requested: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "gototrack",
    description: "Usage stats permission asked",
  },
  gototrack_permission_granted: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "gototrack",
    description: "Usage stats permission granted",
  },
  gototrack_permission_denied: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "gototrack",
    description: "Usage stats permission denied",
  },
  gototrack_merchant_detected: {
    source: "server",
    destinations: ["PH"],
    pii: "none",
    owner: "gototrack",
    description: "Merchant app launch detected",
  },
  gototrack_activation_completed: {
    source: "both",
    destinations: ["PH"],
    pii: "none",
    owner: "gototrack",
    description:
      "GoGoTrack activation complete — server mint is authoritative; the client also captures so PostHog Surveys can trigger on-device",
  },
  gototrack_agent_merchant_matched: {
    source: "server",
    destinations: ["PH"],
    pii: "none",
    owner: "gototrack",
    description: "GoGoTrack AI agent matched merchant",
  },
  gototrack_disabled: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "gototrack",
    description: "GoGoTrack feature turned off",
  },
  gototrack_battery_warning_shown: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "gototrack",
    description: "Battery optimization warning shown",
  },

  push_permission_requested: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "Push permission asked",
  },
  push_permission_granted: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "Push permission granted",
  },
  push_permission_denied: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "Push permission denied",
  },
  system_permission_outcome: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description:
      "OS permission grant, deny, or open_settings across push / camera / photos / usage_access",
  },
  push_received: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "Push notification delivered",
  },
  push_opened: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "Push notification tapped",
  },
  referral_link_shared: {
    source: "client",
    destinations: ["PH", "GA"],
    pii: "none",
    owner: "growth",
    description: "Referral link shared",
  },
  referral_invite_landed: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "Friend opened an invite link (no referrer identity)",
  },
  referral_inviter_named: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description:
      "Friend named their inviter by code after sign-up (source + outcome only; no code or inviter)",
  },
  referral_signup_attached: {
    source: "server",
    destinations: ["PH", "GA"],
    pii: "pseudonymous",
    owner: "growth",
    description: "New account created with a referrer attached",
  },
  referral_signup_attributed: {
    source: "server",
    destinations: ["PH", "GA", "Ads"],
    pii: "pseudonymous",
    owner: "growth",
    description: "Referral attributed to referee",
  },
  membership_tier_changed: {
    source: "server",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "GoGoPass tier updated",
  },
  subscription_started: {
    source: "server",
    destinations: ["PH", "GA", "Ads"],
    pii: "none",
    owner: "growth",
    description: "GoGoPass tier subscribed",
  },
  subscription_cancelled: {
    source: "server",
    destinations: ["PH", "GA", "Ads"],
    pii: "none",
    owner: "growth",
    description: "GoGoPass subscription cancelled",
  },
  gogopass_entry_viewed: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description:
      "A GoGoPass entry offered to a non-member came into view (Me card promo or win-back, withdrawal-fee or Quest-award upsell row)",
  },
  gogopass_entry_tapped: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description:
      "A GoGoPass entry was tapped (More tile, Me card offer, upsell row); attributes the next paywall view",
  },
  gogopass_paywall_viewed: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description:
      "The GoGoPass paywall showed store prices, with the entry surface, trial eligibility and whether the personal value card showed",
  },
  gogopass_period_toggled: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "Monthly | Yearly toggle changed on the GoGoPass paywall",
  },
  gogopass_purchase_started: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description:
      "GoGoPass subscribe CTA pressed (period, and whether it starts a free trial); no price",
  },
  gogopass_purchase_result: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description:
      "Client view of a GoGoPass purchase outcome (active, pending, cancelled, error with a closed code); the server events are the revenue truth",
  },
  gogopass_restore_result: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "Restore purchases outcome (restored, not_found, error)",
  },
  gogopass_manage_opened: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description:
      "An active member opened subscription management (Customer Center or the web manage page), by store",
  },
  gogopass_plan_change_result: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "Monthly and yearly plan change outcome, from and to period",
  },
  gogopass_precancel_choice: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description:
      "Pre-cancel screen choice (keep or continue); planned, the screen is not built",
  },
  gogopass_upsell_dismissed: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "A GoGoPass upsell row was dismissed (withdrawal fee or Quest award)",
  },
  gogopass_state_changed: {
    source: "server",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description:
      "GoGoPass membership state transition from the entitlement projection; revenue and churn source of truth",
  },
  gogopass_benefit_redeemed: {
    source: "server",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description:
      "A GoGoPass benefit was spent (withdrawal-fee waiver, Quest boost, rating boost), amount bucketed",
  },
  app_backgrounded: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "core",
    description: "App moved to background",
  },
  app_foregrounded: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "core",
    description: "App restored to foreground",
  },

  // Support chat & "GoGoCash updates" (in-app support chat plan §15). S8 made
  // chat_hub_opened and the three updates events active; the support_* events
  // stay planned until S9/S12/S13/S16 land their producers and add them to
  // ACTIVE_EVENTS.
  chat_hub_opened: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "support",
    description:
      "Activity tab Messages segment shown (the in-app chat hub; unread counts banded)",
  },
  support_chat_opened: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "support",
    description: "In-app support thread opened",
  },
  support_message_sent: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "support",
    description: "Member sent an in-app support message (kind and length band only, never text)",
  },
  support_message_failed: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "support",
    description: "In-app support message failed to send (stable error code only)",
  },
  support_topic_selected: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "support",
    description: "Member picked a support topic chip",
  },
  support_self_serve_outcome: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "support",
    description: "Self-serve answer marked helped or need_help",
  },
  support_csat_submitted: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "support",
    description: "Member rated a closed support thread",
  },
  updates_feed_opened: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "GoGoCash updates feed opened (unread count banded)",
  },
  update_viewed: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "GoGoCash update card viewed",
  },
  update_cta_tapped: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "growth",
    description: "GoGoCash update CTA tapped (campaign id and state only, never the path)",
  },

  $rageclick: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "ux",
    description: "Rapid repeated clicks on element",
  },
  dead_click: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "ux",
    description: "Click on non-interactive element",
  },
  $exception: {
    source: "both",
    destinations: ["PH"],
    pii: "none",
    owner: "core",
    description: "Unhandled exception caught",
  },
  api_request_failed: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "core",
    description: "Client HTTP call failed",
  },
  api_slow_response: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "core",
    description: "Client HTTP call latency high",
  },
  screen_load_slow: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "core",
    description: "Screen render load time high",
  },
  form_field_error: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "ux",
    description: "Input field validation error",
  },
  form_abandoned: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "ux",
    description: "Form exited with unfilled fields",
  },
  empty_state_shown: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "ux",
    description: "Empty list or search screen rendered",
  },
  error_screen_shown: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "ux",
    description: "Full-page error component displayed",
  },
  retry_attempted: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "ux",
    description: "User tapped retry button",
  },
  stuck_state_detected: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "ux",
    description: "Composite friction heuristic fired",
  },
  web_vitals: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "core",
    description: "LCP/INP/CLS/TTFB metric",
  },

  admin_page_viewed: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "admin",
    description: "Admin panel route loaded",
  },
  admin_report_viewed: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "admin",
    description: "Admin report viewed",
  },
  admin_action_performed: {
    source: "both",
    destinations: ["PH"],
    pii: "none",
    owner: "admin",
    description: "Admin operation executed",
  },
  admin_export_downloaded: {
    source: "server",
    destinations: ["PH"],
    pii: "none",
    owner: "admin",
    description: "Admin CSV/Excel export downloaded",
  },
  admin_search_performed: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "admin",
    description: "Admin search executed",
  },
  cms_content_published: {
    source: "server",
    destinations: ["PH"],
    pii: "none",
    owner: "cms",
    description: "Payload CMS article published",
  },

  // v2 Home engagement (docs/superpowers/plans/2026-09-27-v2-engagement.md)
  daily_reward_viewed: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "gamification",
    description:
      "Daily Rewards card first shown this session, with its state and server cycle day",
  },
  daily_reward_claim_tapped: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "gamification",
    description: "Daily Rewards claim button tapped",
  },
  daily_reward_boost_tapped: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "gamification",
    description: "Daily Rewards optional ad boost tapped after a claim",
  },
  daily_reward_coupon_use_tapped: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "gamification",
    description:
      "Day-7 free-withdrawal coupon Use tapped (no code; redemption stays on withdraw_requested)",
  },
  withdraw_fee_coupon_issued: {
    source: "server",
    destinations: ["PH"],
    pii: "none",
    owner: "finance",
    description:
      "System-issued withdraw fee coupon created (Daily Rewards Day 7); the only cash-cost engagement grant",
  },
  home_feed_item_clicked: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "product",
    description: "More from GoGoCash feed card tapped",
  },
  home_feed_end_reached: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "product",
    description:
      "More from GoGoCash feed reached its end (server exhausted or 60-item cap)",
  },
  flash_sale_viewed: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "marketing",
    description: "Flash Sale bar first shown this session for a campaign",
  },
  flash_sale_item_clicked: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "marketing",
    description: "Flash Sale page item tapped",
  },
  floating_widget_viewed: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "marketing",
    description: "Floating Home widget first shown this session",
  },
  floating_widget_clicked: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "marketing",
    description: "Floating Home widget tapped (app or external destination)",
  },
  floating_widget_dismissed: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "marketing",
    description: "Floating Home widget dismissed until the next Bangkok day",
  },
  home_services_customized: {
    source: "client",
    destinations: ["PH"],
    pii: "none",
    owner: "product",
    description:
      "Member edited Your services on All services (add, remove, move or reset of the Home grid order)",
  },
};

export const EVENT_METADATA: Record<EventName, EventMetadata> =
  enrichEventMetadata(EVENT_METADATA_RAW);
