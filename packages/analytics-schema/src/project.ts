/**
 * Runtime payload safety.
 *
 * `EventPayloadMap` (index.ts) is a compile-time contract — it only protects
 * call sites that are actually typed against it. Anything that builds a
 * props bag dynamically (spreads, `Record<string, unknown>` fences,
 * hand-rolled webhooks) can still ship an unknown key, a PII field, or an
 * unbounded string straight to a vendor SDK. `projectEventPayload` is the
 * runtime seam that catches that before `adapter.track` / `client.capture`.
 */

import { ACTIVATION_DETAIL_PAYLOAD_KEYS } from "./activation-detail.ts";
// From `metadata.ts`, not the barrel: `index.ts` re-exports this module, so
// importing EVENT_METADATA from there closed a require cycle.
import { EVENT_METADATA } from "./metadata.ts";
import type { EventName } from "./index.ts";

export type ProjectionSide = "client" | "server";

export interface ProjectEventPayloadOptions {
  side: ProjectionSide;
}

/** `null` marks an event whose payload is intentionally unconstrained (PostHog autocapture). */
type EventPayloadKeyList = readonly string[] | null;

const MAX_STRING_LENGTH = 256;

/**
 * Forbidden regardless of an event's declared schema — defense in depth so a
 * call site can never accidentally ship raw PII even if it happens to name a
 * field the same as a legitimate schema key (e.g. `consent_id`).
 */
export const FORBIDDEN_PII_KEYS: ReadonlySet<string> = new Set([
  "email",
  "phone",
  "username",
  "name",
  "consent_id",
  "search_term",
  // Activation-detail defense: minted / merchant URLs must never ride a
  // spread into PostHog even if a caller names them.
  "destination_url",
  "href",
  "deeplink",
  "tracking_link",
  // Coupon codes are bearer secrets (v2 Daily Rewards free-withdrawal
  // coupon). No event declares these keys; listing them keeps a future
  // schema edit from shipping one.
  "code",
  "coupon_code",
  // In-app support chat + updates (plan §13 T11 / §15): message text, push
  // copy, attachment names and links, and in-app routes must never ride a
  // spread into PostHog. `path` is safe to forbid: no catalogued event
  // declares it (routes travel as `page_path` / `page_type`), and a push
  // payload's `path` / `body` are exactly what a careless spread would carry.
  "message",
  "body",
  "text",
  "preview",
  "caption",
  "file_name",
  "attachment_url",
  "signed_url",
  "path",
]);

/** PostHog specials that ride alongside a typed payload — never part of `EventPayloadMap`. */
export const ALWAYS_ALLOWED_EXTRA_KEYS: ReadonlySet<string> = new Set([
  "$set",
  "$set_once",
  "$insert_id",
]);

/**
 * Client global super properties (`GlobalSuperProperties`, bus.ts) merged
 * with server-computed request context fields (`analytics-context.ts` /
 * `analytics.service.ts` `capture()`). A client payload never carries the
 * server-only keys and vice versa, so one allowlist keeps the projector
 * simple instead of branching the whole function on `side`.
 *
 * Standard server context helpers (PH-1.1 item 5) — documented here because
 * this is the single place both `apps/api` and `apps/app` route through:
 *  - `environment` — deployment environment (production/staging/development),
 *    the server-side mirror of the client `env` super property.
 *  - `surface`     — the server subsystem/route family emitting the event
 *    (e.g. "withdraw", "gototrack", "pdpa"). Populate from
 *    `AnalyticsContext.surface` when a service wants a stable funnel facet
 *    that survives a handler being renamed or moved.
 *  - `release`     — deployed API version/build tag, for correlating a
 *    metric shift with a specific deploy.
 */
export const ALLOWED_SUPER_PROP_KEYS: ReadonlySet<string> = new Set([
  // Client (GlobalSuperProperties)
  "platform",
  "app_version",
  "app_build",
  "env",
  "locale",
  "region",
  "login_state",
  // The member's launch market (TH/VN/PH/LA). Distinct from `region`, which is
  // the freely-flippable browse filter: `market` is server-authoritative and
  // decides the ledger currency and payout rail, so it is the dimension a
  // per-market funnel must be cut on. Without this entry the tracker's
  // `setAnalyticsMarket` call is silently dropped before it reaches PostHog
  // (#1912 item 7).
  "market",
  "session_id",
  "analytics_session_id",
  "is_telegram_miniapp",
  "network_type",
  "consent_purposes",
  "schema_version",
  // Server (AnalyticsContext / analytics.service.ts capture())
  "authenticated_user_id",
  "request_distinct_id",
  "anonymous_id",
  "environment",
  "surface",
  "release",
]);

/**
 * Allowed payload keys per event, generated from `EventPayloadMap` in
 * index.ts. `null` means the event's payload is intentionally free-form
 * (PostHog autocapture events whose shape PostHog itself controls).
 *
 * Regenerate by re-deriving from `EventPayloadMap` whenever a payload
 * interface changes — this list is the runtime mirror of that compile-time
 * contract and the two must not drift.
 *
 * Exported read-only for contract tests; deliberately not re-exported from
 * the `index.ts` barrel.
 */
export const EVENT_PAYLOAD_KEYS: Readonly<
  Record<EventName, EventPayloadKeyList>
> = {
  app_installed: ["install_source", "utm_source", "utm_medium", "utm_campaign", "referrer_code", "is_reinstall"],
  app_opened: ["open_source", "time_since_last_open_h"],
  onboarding_started: ["entry_point", "variant"],
  onboarding_step_viewed: ["step_index", "step_name", "total_steps"],
  onboarding_completed: ["duration_s", "steps_skipped", "exit_action"],
  onboarding_abandoned: ["last_step_name", "duration_s", "abandon_reason"],
  launch_variant_shown: ["variant", "reason", "motion", "decision_ms"],
  launch_variant_skipped: ["variant", "phase", "at_ms"],
  launch_variant_completed: ["variant", "reason", "motion", "duration_ms", "wait_ms", "capped", "skipped"],
  signup_started: ["auth_provider", "source_section"],
  complete_registration: ["auth_provider", "source_section", "referrer_code", "time_to_signup_s"],
  user_login: ["auth_provider", "is_first_login_on_device", "days_since_last_login"],
  login_failed: ["auth_provider", "failure_reason", "attempt_number"],
  logout: ["session_duration_s", "trigger"],
  consent_banner_shown: ["banner_variant", "platform"],
  consent_granted: ["purposes", "method", "consent_id", "cross_border_ack"],
  consent_denied: ["purposes_denied", "method"],
  consent_revoked: ["purposes_revoked", "days_since_grant"],
  privacy_center_viewed: ["entry_point"],
  data_export_requested: ["request_id"],
  data_deletion_requested: ["request_id", "scope"],
  page_view: ["page_type", "page_path", "referrer_page_type", "load_time_ms"],
  home_rail_viewed: ["rail_id", "rail_type", "rail_position", "item_count"],
  home_rail_scrolled: ["rail_id", "max_index_seen", "scroll_depth_pct"],
  brand_list_viewed: ["list_type", "item_count", "filter_applied", "sort_order"],
  brand_viewed: ["brand_id", "brand_name", "category", "cashback_rate", "position", "source_section"],
  brand_detail_opened: ["brand_id", "source_section", "journey_id"],
  merchant_category_select: ["merchant_category", "source_section"],
  shop_view: ["shop_count", "source_section", "country"],
  shop_click: ["shop_id", "cashback", "shop_position", "source_section", "is_xtra"],
  search_open: ["source_section"],
  search_submit: ["query_length_band", "source_section", "result_count", "has_results"],
  search_submitted: ["query_length_band", "source_section"],
  search_result_clicked: ["query_length_band", "result_id", "result_position", "result_type"],
  search_abandoned: ["query_length_band", "result_count", "dwell_ms"],
  filter_applied: ["filter_type", "filter_value", "result_count_before", "result_count_after"],
  favorite_added: ["brand_id", "source_section"],
  favorite_removed: ["brand_id", "source_section"],
  select_promotion: ["promotion_id", "promotion_name", "creative_slot", "destination"],
  coupon_viewed: ["coupon_id", "brand_id", "discount_type", "source_section"],
  coupon_copied: ["coupon_id", "brand_id", "discount_type", "source_section"],
  cashback_activation_started: ["brand_id", "offer_id", "cashback_rate", "source_section", "journey_id", ...ACTIVATION_DETAIL_PAYLOAD_KEYS],
  affiliate_deeplink_generated: ["brand_id", "offer_id", "merchant_id", "network", "aff_sub", "link_type", "generation_ms", "source_flow", "journey_id", ...ACTIVATION_DETAIL_PAYLOAD_KEYS],
  affiliate_link_opened: ["brand_id", "open_method", "time_to_open_ms", "activation_event_id", "journey_id", ...ACTIVATION_DETAIL_PAYLOAD_KEYS],
  live_activity_started: ["brand_id", "open_method", "tracking_days", "locale", "journey_id"],
  live_activity_ended: ["brand_id", "end_reason", "journey_id"],
  live_activity_blocked: ["brand_id", "blocked_reason", "journey_id"],
  affiliate_link_failed: ["brand_id", "brand_name", "failure_stage", "failure_reason", "journey_id"],
  cashback_activation_confirmed: ["brand_id", "confirmation_method", "elapsed_ms", "journey_id"],
  cashback_activation_abandoned: ["brand_id", "last_stage", "elapsed_ms", "journey_id"],
  store_return_detected: ["brand_id", "away_duration_s", "purchase_intent_signal"],
  compare_kit_open: ["kit_id"],
  compare_rank_view: [
    "kit_id",
    "item_count",
    "matched_count",
    "has_winner",
    "has_competitor_rate",
    "gogocash_net_beats_competitor",
  ],
  compare_winner_click: [
    "kit_id",
    "brand_token",
    "has_competitor_rate",
    "gogocash_net_beats_competitor",
  ],
  golink_paste_resolved: [
    "status",
    "brand_token",
    "unmatched_reason",
    "is_xtra",
    "was_short_link",
  ],
  conversion_recorded: ["brand_id", "offer_id", "network", "amount_band", "commission_band", "currency", "status", "source", "has_user", "days_click_to_conversion", "ingest_mode", "occurred_at", "conversion_id_hash", "affiliate_click_id_hash"],
  conversion_status_changed: ["from_status", "to_status", "days_in_previous_status", "reason", "amount_band", "ingest_mode", "occurred_at", "conversion_id_hash"],
  conversion_rejected: ["brand_id", "network", "rejection_reason", "amount_band"],
  conversion_orphaned: ["network", "reason", "offer_id", "merchant_id", "amount_band"],
  analytics_consent_suppressed: ["suppressed_event", "destination", "deny_reason"],
  missing_conversion_reported: ["brand_id", "days_since_purchase", "has_receipt"],
  spend_import_started: ["mapper"],
  spend_import_completed: ["mapper", "row_ok"],
  spend_import_failed: ["mapper", "error_code", "row_ok"],
  spend_tx_added: ["source"],
  points_granted: ["points", "reason", "source", "balance_band_after"],
  points_clawed_back: ["points", "reason", "source"],
  involve_xtra_sync: ["source", "pages", "fetched", "upserted", "skipped", "soft_deleted"],
  quest_started: ["quest_id", "quest_type", "source_section", "difficulty"],
  quest_task_viewed: ["quest_id", "task_id", "task_index", "task_type"],
  quest_task_clicked: ["quest_id", "task_id", "task_index", "task_type", "task_state", "has_destination", "source_section", "config_revision"],
  quest_task_completed: ["quest_id", "task_id", "time_to_complete_s", "attempt_count"],
  quest_task_failed: ["quest_id", "task_id", "failure_reason"],
  quest_completed: ["quest_id", "total_duration_h", "points_awarded", "tasks_completed"],
  quest_abandoned: ["quest_id", "last_task_index", "completion_pct", "hours_since_start"],
  leaderboard_viewed: ["leaderboard_type", "user_rank_band", "period"],
  streak_continued: ["streak_length", "streak_type"],
  streak_broken: ["streak_length", "streak_type"],
  wallet_viewed: ["balance_band", "pending_band", "has_pending_conversions"],
  withdraw_started: ["balance_band", "entry_point"],
  withdraw_method_selected: ["withdraw_method", "is_first_time"],
  withdraw_form_error: ["field_name", "error_type", "attempt_number"],
  withdraw_requested: ["amount_band", "withdraw_method", "currency", "balance_band_after", "withdrawal_id_hash"],
  withdraw_blocked: ["block_reason", "amount_band"],
  cashback_withdraw_success: ["amount_band", "withdraw_method", "processing_duration_h", "withdrawal_id_hash"],
  withdraw_failed: ["failure_reason", "amount_band", "retry_eligible", "withdrawal_id_hash"],
  kyc_started: ["kyc_level", "rejection_reason", "duration_h"],
  kyc_submitted: ["kyc_level", "rejection_reason", "duration_h"],
  kyc_approved: ["kyc_level", "rejection_reason", "duration_h"],
  kyc_rejected: ["kyc_level", "rejection_reason", "duration_h"],
  gototrack_prompt_shown: ["merchant_id", "prompt_type", "trigger_source"],
  gototrack_prompt_accepted: ["merchant_id", "time_to_action_ms"],
  gototrack_prompt_dismissed: ["merchant_id", "time_to_action_ms"],
  gototrack_permission_requested: ["permission_type", "is_reprompt"],
  gototrack_permission_granted: ["permission_type", "is_reprompt"],
  gototrack_permission_denied: ["permission_type", "is_reprompt"],
  gototrack_merchant_detected: ["merchant_id", "detection_method", "confidence"],
  gototrack_activation_completed: ["merchant_id", "elapsed_ms", "offer_id", "network_merchant_id", "source", "activation_event_id", "conversation_id", ...ACTIVATION_DETAIL_PAYLOAD_KEYS],
  gototrack_agent_merchant_matched: ["merchant_id", "match_confidence", "matched", "conversation_id"],
  gototrack_disabled: ["days_active", "disable_reason"],
  gototrack_battery_warning_shown: ["os_version"],
  push_permission_requested: ["prompt_context", "is_reprompt"],
  push_permission_granted: ["prompt_context", "is_reprompt"],
  push_permission_denied: ["prompt_context", "is_reprompt"],
  system_permission_outcome: [
    "permission",
    "outcome",
    "prompt_context",
    "is_reprompt",
    "open_settings_result",
    "open_settings_method",
  ],
  push_received: ["campaign_id", "notification_type", "hours_since_sent"],
  push_opened: ["campaign_id", "notification_type", "hours_since_sent"],
  referral_link_shared: ["share_channel", "source_section"],
  referral_invite_landed: ["link_shape"],
  referral_inviter_named: ["source", "outcome"],
  referral_signup_attached: ["referrer_cohort", "signup_source"],
  referral_signup_attributed: ["referrer_cohort", "days_from_share"],
  membership_tier_changed: ["from_tier", "to_tier", "direction", "trigger"],
  subscription_started: ["plan_id", "price_band", "cancel_reason"],
  subscription_cancelled: ["plan_id", "price_band", "cancel_reason"],
  gogopass_entry_viewed: ["surface"],
  gogopass_entry_tapped: ["surface"],
  gogopass_paywall_viewed: ["surface", "trial_eligible", "value_card_shown"],
  gogopass_period_toggled: ["period"],
  gogopass_purchase_started: ["period", "trial"],
  gogopass_purchase_result: ["outcome", "error_code"],
  gogopass_restore_result: ["outcome", "error_code"],
  gogopass_manage_opened: ["store"],
  gogopass_plan_change_result: ["from", "to", "outcome", "error_code"],
  gogopass_precancel_choice: ["choice"],
  gogopass_upsell_dismissed: ["surface"],
  gogopass_state_changed: ["from", "to", "period_type", "product", "store"],
  gogopass_benefit_redeemed: ["benefit", "amount_bucket"],
  app_backgrounded: ["session_duration_s", "screens_viewed"],
  app_foregrounded: ["session_duration_s", "screens_viewed"],
  chat_hub_opened: ["entry_point", "support_unread_band", "updates_unread_band"],
  support_chat_opened: ["entry_point", "has_context"],
  support_message_sent: ["kind", "length_band", "has_attachment", "is_retry"],
  support_message_failed: ["error_code"],
  support_topic_selected: ["topic"],
  support_self_serve_outcome: ["topic", "outcome"],
  support_csat_submitted: ["score", "reason_code"],
  updates_feed_opened: ["entry_point", "unread_band"],
  update_viewed: ["campaign_id", "category"],
  update_cta_tapped: ["campaign_id", "category", "state"],
  $rageclick: null,
  dead_click: null,
  $exception: ["exception_type", "page_type", "is_fatal"],
  api_request_failed: ["endpoint_group", "status_code", "error_class", "latency_ms", "retry_count", "suppressed_count"],
  api_slow_response: ["endpoint_group", "latency_ms", "threshold_ms", "suppressed_count"],
  screen_load_slow: ["page_type", "load_ms", "threshold_ms"],
  form_field_error: ["form_name", "field_name", "error_type", "attempt_number"],
  form_abandoned: ["form_name", "last_field", "fields_completed", "dwell_s"],
  empty_state_shown: ["page_type", "empty_reason"],
  error_screen_shown: ["page_type", "error_type", "is_retryable"],
  retry_attempted: ["action_type", "attempt_number", "succeeded"],
  stuck_state_detected: ["page_type", "stuck_signal", "dwell_s"],
  web_vitals: ["lcp_ms", "inp_ms", "cls", "ttfb_ms", "page_type"],
  admin_page_viewed: ["page_path", "admin_role"],
  admin_report_viewed: ["report_id", "filters_applied", "date_range_days"],
  admin_action_performed: ["action_type", "entity_type", "bulk_count"],
  admin_export_downloaded: ["export_type", "row_count"],
  admin_search_performed: ["search_scope", "result_count"],
  cms_content_published: ["collection", "locale", "time_to_publish_h"],
  // v2 Home engagement
  daily_reward_viewed: ["state", "cycle_day"],
  daily_reward_claim_tapped: ["cycle_day"],
  daily_reward_boost_tapped: ["cycle_day"],
  daily_reward_coupon_use_tapped: [],
  withdraw_fee_coupon_issued: ["source", "discount_mode"],
  home_feed_item_clicked: ["item_kind", "position", "page_index"],
  home_feed_end_reached: ["items_seen", "pages", "reason"],
  flash_sale_viewed: ["campaign_id", "status"],
  flash_sale_item_clicked: ["campaign_id", "item_kind", "position"],
  floating_widget_viewed: ["widget_id"],
  floating_widget_clicked: ["widget_id", "destination_kind"],
  floating_widget_dismissed: ["widget_id"],
  home_services_customized: ["action", "service_id", "count"],
};

function truncateValue(value: unknown): unknown {
  if (typeof value === "string") {
    return value.length > MAX_STRING_LENGTH
      ? value.slice(0, MAX_STRING_LENGTH)
      : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => truncateValue(item));
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
        key,
        truncateValue(entry),
      ]),
    );
  }
  return value;
}

/**
 * Runtime guard between a call site's payload and the vendor SDK
 * (posthog-js / posthog-react-native / posthog-node). Complements the
 * compile-time `EventPayloadMap` contract:
 *
 *  - Refuses `lifecycle: "planned"` events (catalogued, but no producer is
 *    wired yet). Throws on the server so a stray emit fails loudly instead
 *    of silently landing in PostHog; no-ops with a console warning on the
 *    client so telemetry can never crash a user flow.
 *  - Refuses a client-side emit of a `source: "server"` event (no-op —
 *    server-sourced events have no legitimate client call site).
 *  - Projects the payload down to known keys only: the event's own schema
 *    (`EVENT_PAYLOAD_KEYS`), the shared super-prop allowlist
 *    (`ALLOWED_SUPER_PROP_KEYS`), and the PostHog specials
 *    (`$set` / `$set_once` / `$insert_id`). Anything else is dropped — this
 *    is the schema-drift guard.
 *  - Strips `FORBIDDEN_PII_KEYS` unconditionally, even when a key happens to
 *    be part of an event's declared schema (e.g. `consent_granted.consent_id`
 *    is a legitimate audit-trail field internally, but must never reach a
 *    third-party vendor).
 *  - Truncates string values — including inside `$set` / `$set_once` — to
 *    `MAX_STRING_LENGTH` so a caller bug can't ship an unbounded blob.
 *
 * Returns `null` only for the two client no-op cases above; the server path
 * always either returns a projected object or throws.
 */
export function projectEventPayload<TName extends EventName>(
  event: TName,
  props: Record<string, unknown>,
  options: ProjectEventPayloadOptions,
): Record<string, unknown> | null {
  const meta = EVENT_METADATA[event];

  if (!meta) {
    throw new Error(
      `[analytics] Unknown event "${String(event)}" has no catalog metadata`,
    );
  }

  if (meta.lifecycle === "planned") {
    const message = `[analytics] Event "${String(
      event,
    )}" is lifecycle="planned" — refusing to emit until a producer lands`;
    if (options.side === "client") {
      console.warn(message);
      return null;
    }
    throw new Error(message);
  }

  if (options.side === "client" && meta.source === "server") {
    console.warn(
      `[analytics] Event "${String(
        event,
      )}" is source="server" — refusing client-side emit`,
    );
    return null;
  }

  const allowedEventKeys = EVENT_PAYLOAD_KEYS[event];
  const allowedKeySet = allowedEventKeys ? new Set(allowedEventKeys) : null;

  const projected: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (FORBIDDEN_PII_KEYS.has(key)) continue;

    const known =
      ALWAYS_ALLOWED_EXTRA_KEYS.has(key) ||
      ALLOWED_SUPER_PROP_KEYS.has(key) ||
      allowedKeySet === null ||
      allowedKeySet.has(key);

    if (!known) continue;

    projected[key] = truncateValue(value);
  }

  return projected;
}
