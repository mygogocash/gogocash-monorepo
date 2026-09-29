/**
 * Compile-time payload contracts for currently client-emitted events.
 * `tsc --noEmit` fails if a literal drifts from EventPayloadMap.
 */
import type { EventPayloadMap } from "@gogocash/analytics-schema";

const page_view = {
  page_type: "home",
  page_path: "/",
} satisfies EventPayloadMap["page_view"];

const merchant_category_select = {
  merchant_category: "fashion",
  source_section: "home",
} satisfies EventPayloadMap["merchant_category_select"];

const shop_view = {
  shop_count: 12,
  source_section: "explore",
  country: "TH",
} satisfies EventPayloadMap["shop_view"];

const brand_detail_opened = {
  brand_id: "offer-42",
  source_section: "explore",
  journey_id: "j_42",
} satisfies EventPayloadMap["brand_detail_opened"];

const shop_click = {
  shop_id: "42",
  cashback: "5%",
  shop_position: 1,
  source_section: "explore",
  is_xtra: true,
} satisfies EventPayloadMap["shop_click"];

const search_open = {
  source_section: "header",
} satisfies EventPayloadMap["search_open"];

const search_submit = {
  query_length_band: "6-10",
  source_section: "header",
  result_count: 3,
  has_results: true,
} satisfies EventPayloadMap["search_submit"];

const select_promotion = {
  promotion_id: "promo-1",
  promotion_name: "Weekend",
  creative_slot: "home_banner",
  destination: "/shops",
} satisfies EventPayloadMap["select_promotion"];

const quest_started = {
  quest_id: "quest-1",
  source_section: "home",
} satisfies EventPayloadMap["quest_started"];

const cashback_withdraw_success = {
  amount_band: "100-500",
  withdraw_method: "bank_transfer",
} satisfies EventPayloadMap["cashback_withdraw_success"];

const complete_registration = {
  auth_provider: "phone",
  source_section: "login",
  time_to_signup_s: 42,
} satisfies EventPayloadMap["complete_registration"];

const withdraw_started = {
  balance_band: "1000-5000",
  entry_point: "wallet",
} satisfies EventPayloadMap["withdraw_started"];

const withdraw_method_selected = {
  withdraw_method: "bank_transfer",
  is_first_time: true,
} satisfies EventPayloadMap["withdraw_method_selected"];

const withdraw_form_error = {
  field_name: "amount",
  error_type: "min_amount",
} satisfies EventPayloadMap["withdraw_form_error"];

const withdraw_requested = {
  amount_band: "500-1000",
  withdraw_method: "bank_transfer",
  currency: "THB",
} satisfies EventPayloadMap["withdraw_requested"];

const withdraw_blocked = {
  block_reason: "min_amount",
  amount_band: "0-100",
} satisfies EventPayloadMap["withdraw_blocked"];

const withdraw_failed = {
  failure_reason: "network",
  amount_band: "500-1000",
  retry_eligible: true,
} satisfies EventPayloadMap["withdraw_failed"];

const signup_started = {
  auth_provider: "phone",
  source_section: "register",
} satisfies EventPayloadMap["signup_started"];

const login_failed = {
  auth_provider: "email",
  failure_reason: "wrong-password",
} satisfies EventPayloadMap["login_failed"];

const logout = {
  trigger: "user" as const,
  session_duration_s: 60,
} satisfies EventPayloadMap["logout"];

const cashback_activation_started = {
  brand_id: "shop-1",
  offer_id: "42",
  cashback_rate: "5%",
  source_section: "shop_detail",
} satisfies EventPayloadMap["cashback_activation_started"];

const gototrack_activation_completed = {
  merchant_id: "shopee",
  activation_event_id: "act-42",
  source: "gototrack",
  inventory_kind: "gototrack",
} satisfies EventPayloadMap["gototrack_activation_completed"];

const cashback_activation_abandoned = {
  brand_id: "shop-1",
  last_stage: "login_required",
  elapsed_ms: 10,
} satisfies EventPayloadMap["cashback_activation_abandoned"];

const affiliate_deeplink_generated = {
  brand_id: "shop-1",
  offer_id: 42,
  merchant_id: 7,
  generation_ms: 120,
  source_flow: "shop_detail",
  link_type: "minted",
} satisfies EventPayloadMap["affiliate_deeplink_generated"];

const affiliate_link_opened = {
  brand_id: "shop-1",
  open_method: "external",
  time_to_open_ms: 200,
} satisfies EventPayloadMap["affiliate_link_opened"];

// #1405 — the web click-out navigates the current tab instead of opening a
// popup iOS Safari blocks. Pinned here so the union widening cannot be reverted
// without a compile failure.
const affiliate_link_opened_web = {
  brand_id: "shop-1",
  open_method: "web_same_tab",
  time_to_open_ms: 200,
} satisfies EventPayloadMap["affiliate_link_opened"];

const affiliate_link_failed = {
  brand_id: "shop-1",
  failure_stage: "mint",
  failure_reason: "timeout",
} satisfies EventPayloadMap["affiliate_link_failed"];

const exception = {
  exception_type: "TypeError",
  page_type: "wallet",
  is_fatal: false,
} satisfies EventPayloadMap["$exception"];

const api_request_failed = {
  endpoint_group: "withdraw/check",
  status_code: 502,
  latency_ms: 120,
  retry_count: 0,
} satisfies EventPayloadMap["api_request_failed"];

const api_slow_response = {
  endpoint_group: "offer",
  latency_ms: 3200,
  threshold_ms: 3000,
} satisfies EventPayloadMap["api_slow_response"];

const empty_state_shown = {
  page_type: "favorite",
  empty_reason: "no_favorites",
} satisfies EventPayloadMap["empty_state_shown"];

const error_screen_shown = {
  page_type: "wallet",
  error_type: "error",
  is_retryable: true,
} satisfies EventPayloadMap["error_screen_shown"];

const favorite_added = {
  brand_id: "shop-1",
  source_section: "shop_detail",
} satisfies EventPayloadMap["favorite_added"];

const favorite_removed = {
  brand_id: "shop-1",
  source_section: "home",
} satisfies EventPayloadMap["favorite_removed"];

const referral_link_shared = {
  share_channel: "copy",
  source_section: "referral",
} satisfies EventPayloadMap["referral_link_shared"];

const referral_invite_landed = {
  link_shape: "ref",
} satisfies EventPayloadMap["referral_invite_landed"];

const referral_inviter_named = {
  source: "post_signup",
  outcome: "named",
} satisfies EventPayloadMap["referral_inviter_named"];

const coupon_viewed = {
  coupon_id: "coupon-1",
  brand_id: "shop-1",
  discount_type: "percent",
  source_section: "shop_detail",
} satisfies EventPayloadMap["coupon_viewed"];

const coupon_copied = {
  coupon_id: "coupon-1",
  brand_id: "shop-1",
  discount_type: "cash",
  source_section: "shop_detail",
} satisfies EventPayloadMap["coupon_copied"];

// GoGoPass (billing/gogopassTelemetry.ts) — closed values only, no price or ids.
const gogopass_entry_viewed = {
  surface: "withdraw_fee",
} satisfies EventPayloadMap["gogopass_entry_viewed"];

const gogopass_entry_tapped = {
  surface: "more_tile",
} satisfies EventPayloadMap["gogopass_entry_tapped"];

const gogopass_paywall_viewed = {
  surface: "direct",
  trial_eligible: true,
  value_card_shown: false,
} satisfies EventPayloadMap["gogopass_paywall_viewed"];

const gogopass_period_toggled = {
  period: "annual",
} satisfies EventPayloadMap["gogopass_period_toggled"];

const gogopass_purchase_started = {
  period: "monthly",
  trial: true,
} satisfies EventPayloadMap["gogopass_purchase_started"];

const gogopass_purchase_result = {
  outcome: "pending",
  error_code: "payment_pending",
} satisfies EventPayloadMap["gogopass_purchase_result"];

const gogopass_restore_result = {
  outcome: "not_found",
  error_code: "entitlement_pending",
} satisfies EventPayloadMap["gogopass_restore_result"];

const gogopass_manage_opened = {
  store: "app_store",
} satisfies EventPayloadMap["gogopass_manage_opened"];

const gogopass_plan_change_result = {
  from: "monthly",
  to: "annual",
  outcome: "changed",
} satisfies EventPayloadMap["gogopass_plan_change_result"];

const gogopass_upsell_dismissed = {
  surface: "quest_award",
} satisfies EventPayloadMap["gogopass_upsell_dismissed"];

void [
  page_view,
  merchant_category_select,
  shop_view,
  brand_detail_opened,
  shop_click,
  search_open,
  search_submit,
  select_promotion,
  quest_started,
  cashback_withdraw_success,
  complete_registration,
  withdraw_started,
  withdraw_method_selected,
  withdraw_form_error,
  withdraw_requested,
  withdraw_blocked,
  withdraw_failed,
  signup_started,
  login_failed,
  logout,
  cashback_activation_started,
  gototrack_activation_completed,
  cashback_activation_abandoned,
  affiliate_deeplink_generated,
  affiliate_link_opened,
  affiliate_link_opened_web,
  affiliate_link_failed,
  exception,
  api_request_failed,
  api_slow_response,
  empty_state_shown,
  error_screen_shown,
  favorite_added,
  favorite_removed,
  referral_link_shared,
  referral_invite_landed,
  referral_inviter_named,
  coupon_viewed,
  coupon_copied,
  gogopass_entry_viewed,
  gogopass_entry_tapped,
  gogopass_paywall_viewed,
  gogopass_period_toggled,
  gogopass_purchase_started,
  gogopass_purchase_result,
  gogopass_restore_result,
  gogopass_manage_opened,
  gogopass_plan_change_result,
  gogopass_upsell_dismissed,
];
