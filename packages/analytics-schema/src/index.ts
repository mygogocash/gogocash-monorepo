/**
 * Customer Intelligence Platform — Unified Event Schema & Taxonomy Definitions
 *
 * Source-consumed (JIT) package shared by apps/app, apps/api, and apps/admin.
 * Prefer erasable TypeScript types and pure constants (no enums/classes).
 * Runtime helpers are intentional exceptions: consent purpose normalize,
 * PDPA-safe amount bands (`consent.ts`, `bands.ts`), and activation-detail
 * Bangkok clock / destination-host parse (`activation-detail.ts`).
 */

export type { ConsentPurpose } from "./consent.ts";
export {
  CONSENT_PURPOSES,
  LEGACY_PURPOSE_CODE_MAP,
  LEGITIMATE_INTEREST_EVENTS,
  normalizeConsentPurpose,
  purposeCodeAliases,
} from "./consent.ts";
export {
  amountBand,
  ltvBand,
  pointsBand,
  queryLengthBand,
  referrerCohortBand,
} from "./bands.ts";
export type { ProjectionSide, ProjectEventPayloadOptions } from "./project.ts";
export {
  ALLOWED_SUPER_PROP_KEYS,
  ALWAYS_ALLOWED_EXTRA_KEYS,
  FORBIDDEN_PII_KEYS,
  projectEventPayload,
} from "./project.ts";
export type {
  ActivationDestinationKind,
  ActivationDetailInput,
  ActivationDetailPayloadKey,
  ActivationDetailProperties,
  ActivationDetailProps,
  ActivationInventoryKind,
  ActivationTimeFacets,
} from "./activation-detail.ts";
export {
  ACTIVATION_DESTINATION_KINDS,
  ACTIVATION_DETAIL_PAYLOAD_KEYS,
  ACTIVATION_INVENTORY_KINDS,
  BANGKOK_ACTIVATION_UTC_OFFSET_MINUTES,
  activationDetailProperties,
  bangkokActivationTime,
  destinationHostFromUrl,
  destinationKindFromUrl,
} from "./activation-detail.ts";

import { LEGITIMATE_INTEREST_EVENTS, type ConsentPurpose } from "./consent.ts";

export type PlatformType = "web" | "ios" | "android" | "api" | "admin" | "cms";

export type EventDestination = "PH" | "GA" | "Ads";

export type EventSource = "client" | "server" | "both";

export type PiiClassification = "none" | "pseudonymous" | "gated_pii";

export interface GlobalSuperProperties {
  platform: PlatformType;
  app_version: string;
  app_build?: string;
  env: "production" | "staging" | "development";
  locale: "en" | "th" | "vi";
  /** Launch market (ISO-2, M2 SEA expansion); absent pre-market / signed out. */
  market?: string;
  region?: string;
  login_state: "authenticated" | "guest";
  session_id: string;
  /**
   * Alias of `session_id` under the schema's canonical name. `session_id`
   * stays for backward compatibility with dashboards already built on it;
   * new work should key off `analytics_session_id`. Both always carry the
   * same value — see `getGlobalSuperProperties` in apps/app/src/analytics/bus.ts.
   */
  analytics_session_id: string;
  is_telegram_miniapp?: boolean;
  network_type?: "wifi" | "cellular" | "unknown";
  consent_purposes: ConsentPurpose[];
  schema_version: number;
}

export interface PersonProperties {
  region?: string;
  locale?: string;
  platform?: PlatformType;
  login_state?: "authenticated" | "guest";
  auth_flow?: string;
  signup_date?: string;
  signup_source?: string;
  signup_campaign?: string;
  membership_tier?: string;
  /**
   * PH-2.3: banded, approved-only, 90-day-windowed cashback — never a precise
   * balance. Replaces the old unwindowed `lifetime_cashback_band`, which also
   * leaked pending/rejected amounts into what it called "lifetime".
   */
  approved_cashback_90d_band?: string;
  lifetime_points_band?: string;
  approved_conversion_count_90d?: number;
  last_approved_conversion_at?: string;
  days_since_last_conversion?: number;
  rfm_recency?: number;
  rfm_frequency?: number;
  rfm_monetary?: number;
  rfm_segment?: string;
  churn_risk_score?: number;
  predicted_ltv_band?: string;
  favourite_category_top1?: string;
  favourite_category_top2?: string;
  favourite_category_top3?: string;
  preferred_brand_top1?: string;
  preferred_brand_top2?: string;
  preferred_brand_top3?: string;
  gototrack_enabled?: boolean;
  gototrack_activation_count?: number;
  referral_count?: number;
  referred_by_cohort?: string;
  // Intentionally unpopulated (Workstream E / PDPA): never write email,
  // phone_e164, full_name, username, or their hashes to PostHog person profiles.
}

/** Group analytics targets */
export type GroupType = "brand" | "campaign" | "merchant_category";

/** Whether an event has a real producer yet, or is catalogued ahead of one landing. */
export type EventLifecycle = "active" | "planned" | "deprecated";

/** Coarse expected ingest rate — feeds cost/cardinality review, not exact SLOs. */
export type VolumeBand = "low" | "medium" | "high";

/**
 * How long/strictly an event's data should be retained:
 *  - `financial_audit` — money-path events; retained per finance/PDPA audit rules.
 *  - `product`         — ordinary product-analytics signal, no PII.
 *  - `ephemeral`        — short-lived operational/UX signal, safe to expire fastest.
 */
export type RetentionClass = "ephemeral" | "product" | "financial_audit";

/** How a destination should dedupe repeated sends of the same logical event. */
export type IdempotencyStrategy = "none" | "insert_id" | "dedupe_key";

/**
 * The 5 fields every event has always had. Kept as its own type so
 * `EVENT_METADATA_RAW` — the hand-authored entries — never needs to be
 * touched when the enriched `EventMetadata` contract grows a new field;
 * `enrichEventMetadata` fills the rest from policy, not per-event authoring.
 */
export interface EventMetadataRaw {
  source: EventSource;
  destinations: EventDestination[];
  pii: PiiClassification;
  owner: string;
  description: string;
}

export interface EventMetadata extends EventMetadataRaw {
  lifecycle: EventLifecycle;
  /** The product/business question this event answers — defaults to `description`. */
  business_question: string;
  /** PDPA purpose gating this event, or `"legitimate_interest"` for the consent-audit allowlist. */
  consent_purpose: ConsentPurpose | "legitimate_interest";
  volume_band: VolumeBand;
  retention_class: RetentionClass;
  idempotency: IdempotencyStrategy;
}

// -----------------------------------------------------------------------------
// EVENT DICTIONARY PAYLOAD DEFINITIONS
// -----------------------------------------------------------------------------

export interface AppInstalledProps {
  install_source?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  referrer_code?: string;
  is_reinstall?: boolean;
}

export interface AppOpenedProps {
  open_source: "cold" | "warm" | "deeplink" | "push" | "telegram";
  time_since_last_open_h?: number;
}

export interface OnboardingStartedProps {
  entry_point?: string;
  variant?: string;
}

export interface OnboardingStepViewedProps {
  step_index: number;
  step_name: string;
  total_steps: number;
}

export interface OnboardingCompletedProps {
  duration_s: number;
  steps_skipped?: number;
}

export interface OnboardingAbandonedProps {
  last_step_name: string;
  duration_s: number;
  abandon_reason?: string;
}

export interface SignupStartedProps {
  auth_provider: string;
  source_section?: string;
}

export interface CompleteRegistrationProps {
  auth_provider: string;
  source_section?: string;
  referrer_code?: string;
  time_to_signup_s?: number;
}

export interface UserLoginProps {
  auth_provider: string;
  is_first_login_on_device?: boolean;
  days_since_last_login?: number;
}

export interface LoginFailedProps {
  auth_provider: string;
  failure_reason: string;
  attempt_number?: number;
}

export interface LogoutProps {
  session_duration_s?: number;
  trigger: "user" | "expiry" | "forced";
}

// Consent Events
export interface ConsentBannerShownProps {
  banner_variant?: string;
  platform: PlatformType;
}

export interface ConsentGrantedProps {
  purposes: ConsentPurpose[];
  method: string;
  consent_id: string;
  cross_border_ack: boolean;
}

export interface ConsentDeniedProps {
  purposes_denied: ConsentPurpose[];
  method: string;
}

export interface ConsentRevokedProps {
  purposes_revoked: ConsentPurpose[];
  days_since_grant?: number;
}

export interface PrivacyCenterViewedProps {
  entry_point?: string;
}

export interface DataExportRequestedProps {
  request_id: string;
}

export interface DataDeletionRequestedProps {
  request_id: string;
  scope?: string;
}

// Discovery & Browse
export interface PageViewProps {
  page_type: string;
  page_path: string;
  referrer_page_type?: string;
  load_time_ms?: number;
}

export interface HomeRailViewedProps {
  rail_id: string;
  rail_type: string;
  rail_position: number;
  item_count: number;
}

export interface HomeRailScrolledProps {
  rail_id: string;
  max_index_seen: number;
  scroll_depth_pct: number;
}

export interface BrandListViewedProps {
  list_type: string;
  item_count: number;
  filter_applied?: string[];
  sort_order?: string;
}

export interface BrandViewedProps {
  brand_id: string;
  brand_name: string;
  category?: string;
  cashback_rate?: string;
  position?: number;
  source_section?: string;
}

export const BRAND_DETAIL_SOURCE_SECTIONS = [
  "home",
  "explore",
  "search",
  "favorites",
  "xtra",
] as const;

export type BrandDetailSourceSection =
  (typeof BRAND_DETAIL_SOURCE_SECTIONS)[number];

export interface BrandDetailOpenedProps {
  /** Bounded internal offer id only; never a merchant/Xtra id or URL. */
  brand_id: string;
  source_section: BrandDetailSourceSection;
  journey_id: string;
}

export interface MerchantCategorySelectProps {
  merchant_category: string;
  source_section?: string;
}

export interface ShopViewProps {
  shop_count: number;
  source_section?: string;
  country?: string;
}

export interface ShopClickProps {
  shop_id: string;
  cashback?: string;
  shop_position?: number;
  source_section?: string;
  is_xtra?: boolean;
}

export interface SearchOpenProps {
  source_section?: string;
}

export interface SearchSubmitProps {
  /** Coarse query length band — never the raw search string. */
  query_length_band: string;
  source_section?: string;
  result_count: number;
  has_results: boolean;
}

export interface SearchResultClickedProps {
  query_length_band?: string;
  result_id: string;
  result_position: number;
  result_type?: string;
}

export interface SearchAbandonedProps {
  query_length_band?: string;
  result_count: number;
  dwell_ms?: number;
}

export interface FilterAppliedProps {
  filter_type: string;
  filter_value: string;
  result_count_before?: number;
  result_count_after?: number;
}

export interface FavoriteChangedProps {
  brand_id: string;
  source_section?: string;
}

export interface SelectPromotionProps {
  promotion_id: string;
  promotion_name?: string;
  creative_slot?: string;
  destination?: string;
}

export interface CouponActionProps {
  coupon_id: string;
  brand_id: string;
  discount_type?: string;
  source_section?: string;
}

import type { ActivationDetailProps } from "./activation-detail.ts";

// Intent & Activation
export interface CashbackActivationStartedProps extends ActivationDetailProps {
  brand_id: string;
  offer_id?: string;
  cashback_rate?: string;
  source_section?: string;
  /** PH-2.1: client-generated UUID correlating one shopping intent end-to-end. */
  journey_id?: string;
}

export interface AffiliateDeeplinkGeneratedProps extends ActivationDetailProps {
  brand_id?: string;
  offer_id?: string | number;
  merchant_id?: string | number;
  network?: string;
  aff_sub?: string;
  link_type?: string;
  generation_ms?: number;
  source_flow?: string;
  /** PH-2.1: client-generated UUID correlating one shopping intent end-to-end. */
  journey_id?: string;
}

/**
 * iOS Live Activity (click-out session card) telemetry.
 *
 * A separate namespace from `affiliate_*` on purpose: this is a presentation
 * surface, not a step in the earning funnel, and folding it in would pollute
 * the money-path funnel with events that have no revenue meaning. It is also
 * not `gototrack_*`, which is the Android detection product.
 *
 * Correlate with the click-out it decorates via `journey_id`, which the bus
 * attaches automatically.
 */
export interface LiveActivityStartedProps {
  brand_id: string;
  /** Which click-out surface produced the card. */
  open_method: "inapp_browser" | "external" | "app_deeplink" | "web_same_tab";
  /** Tracking window printed on the card, in days. */
  tracking_days?: number;
  locale?: string;
}

export interface LiveActivityEndedProps {
  brand_id: string;
  /**
   * `app_foregrounded` is the ordinary path. `replaced_by_new_clickout` is the
   * single-session invariant firing. `signed_out` clears a personal signal off
   * the Lock Screen.
   */
  end_reason:
    | "app_foregrounded"
    | "replaced_by_new_clickout"
    | "signed_out";
}

export interface LiveActivityBlockedProps {
  brand_id: string;
  /**
   * Why no card appeared. `unsupported_surface` covers a click-out that never
   * left the app; `not_ios` and `feature_disabled` are the platform and flag
   * gates. Distinguishing them is what tells you whether low volume is a bug
   * or the gates working.
   */
  blocked_reason:
    | "not_ios"
    | "feature_disabled"
    | "unsupported_surface"
    | "missing_brand"
    | "start_failed";
}

export interface AffiliateLinkOpenedProps extends ActivationDetailProps {
  brand_id: string;
  /**
   * `web_same_tab` (#1405): the web click-out navigates the current tab via
   * `location.assign` instead of `window.open`, which iOS Safari blocks once
   * transient activation is lost across the awaited mint. `external` now means
   * a native `Linking.openURL` only.
   */
  open_method: "inapp_browser" | "external" | "app_deeplink" | "web_same_tab";
  time_to_open_ms?: number;
  // Phase B telemetry — GoGoTrack activation call sites reuse this event so
  // the affiliate funnel is one hop, not two. Optional so pre-existing
  // non-GoGoTrack deeplink emitters stay valid.
  activation_event_id?: string;
  /** PH-2.1: client-generated UUID correlating one shopping intent end-to-end. */
  journey_id?: string;
}

export interface AffiliateLinkFailedProps {
  brand_id: string;
  failure_stage: string;
  failure_reason: string;
  /** Optional merchant display name for brand-level failure grouping. */
  brand_name?: string;
  /** PH-2.1: client-generated UUID correlating one shopping intent end-to-end. */
  journey_id?: string;
}

export interface CashbackActivationConfirmedProps {
  brand_id: string;
  confirmation_method?: string;
  elapsed_ms?: number;
  /** PH-2.1: client-generated UUID correlating one shopping intent end-to-end. */
  journey_id?: string;
}

export const CASHBACK_ACTIVATION_LAST_STAGES = [
  "login_required",
  "mint_failed",
  "mint_failed_terms_review",
  "redirect_stalled",
  "redirect_left_screen",
] as const;

export type CashbackActivationLastStage =
  (typeof CASHBACK_ACTIVATION_LAST_STAGES)[number];

/** Retired first-shop last_stage. Must not re-enter the contract (GGC-281). */
export const CONTINUED_WITHOUT_CASHBACK_LAST_STAGE =
  "continued_without_cashback";

export function isCashbackActivationLastStage(
  value: string,
): value is CashbackActivationLastStage {
  return (CASHBACK_ACTIVATION_LAST_STAGES as readonly string[]).includes(
    value,
  );
}

export interface CashbackActivationAbandonedProps {
  brand_id: string;
  last_stage: CashbackActivationLastStage;
  elapsed_ms?: number;
  /** PH-2.1: client-generated UUID correlating one shopping intent end-to-end. */
  journey_id?: string;
}

export interface StoreReturnDetectedProps {
  brand_id: string;
  away_duration_s: number;
  purchase_intent_signal?: boolean;
}

export interface CompareKitOpenProps {
  kit_id: string;
}

export interface CompareRankViewProps {
  kit_id: string;
  item_count: number;
  matched_count: number;
  has_winner: boolean;
  has_competitor_rate?: boolean;
  gogocash_net_beats_competitor?: boolean;
}

export interface CompareWinnerClickProps {
  kit_id: string;
  brand_token?: string;
  has_competitor_rate?: boolean;
  gogocash_net_beats_competitor?: boolean;
}

// Attribution & Earning
export interface ConversionRecordedProps {
  brand_id?: string;
  offer_id?: string | number;
  network?: string;
  amount_band: string;
  commission_band?: string;
  currency?: string;
  status: string;
  source?: string;
  has_user?: boolean;
  days_click_to_conversion?: number;
  /** PH-2.2: 'live' = postback/routine pull, 'backfill' = admin/reconciliation/break-glass correction. */
  ingest_mode?: "live" | "backfill";
  /** PH-2.2: original (immutable) purchase/conversion time, ISO 8601 — distinct from when PostHog received the event. */
  occurred_at?: string;
  /** PH-2.1: HMAC-hashed conversion id — never the raw provider/order id. */
  conversion_id_hash?: string;
  /** PH-2.1: HMAC-hashed affiliate click id, when the originating click is known. */
  affiliate_click_id_hash?: string;
}

export interface ConversionStatusChangedProps {
  from_status: string;
  to_status: string;
  days_in_previous_status?: number;
  reason?: string;
  amount_band?: string;
  /** PH-2.2: 'live' = postback/routine pull, 'backfill' = admin/reconciliation/break-glass correction. */
  ingest_mode?: "live" | "backfill";
  /** PH-2.2: original (immutable) purchase/conversion time, ISO 8601. */
  occurred_at?: string;
  /** PH-2.1: HMAC-hashed conversion id — never the raw provider/order id. */
  conversion_id_hash?: string;
}

export interface ConversionRejectedProps {
  brand_id: string;
  network?: string;
  rejection_reason?: string;
  amount_band?: string;
}

/**
 * #1465 — the server consent gate denies silently.
 *
 * In enforce mode a denied event is dropped and the only trace is a log line,
 * so a zero in a money-path event is indistinguishable from "nothing happened".
 * This counts the drops so the two can be told apart.
 *
 * Deliberately carries NO member identity — it reports THAT something was
 * suppressed, never whose. It is emitted under the system distinct id.
 */
export interface AnalyticsConsentSuppressedProps {
  /** The event that was dropped. */
  suppressed_event: string;
  /** Which destination was denied (PH / GA / Ads). */
  destination: string;
  /** Why the gate denied it, e.g. purpose_denied / missing_link_row / missing_decision_row. */
  deny_reason: string;
}

export interface ConversionOrphanedProps {
  network: string;
  reason: string;
  /**
   * #incident-2026-08 — the merchant and the money.
   *
   * This event carried only `network` and `reason`, so 362 orphaned
   * conversions over six days could not be triaged without a database query:
   * an alert could say "orphans are elevated" but not which merchant or how
   * much. These three answer the first questions anyone asks.
   *
   * `offer_id`/`merchant_id` rather than `brand_id`: the ingest service
   * resolves those from the postback and never holds the catalogue's Mongo id.
   * `amount_band` rather than a raw figure: an orphan is unattributable, so it
   * is emitted under a shared system distinct id, and a bucket is enough to
   * size the loss without putting an exact sum on a person-less event.
   */
  offer_id?: string | number;
  merchant_id?: string | number;
  amount_band?: string;
}

export interface MissingConversionReportedProps {
  brand_id: string;
  days_since_purchase?: number;
  has_receipt?: boolean;
}

export interface SpendImportStartedProps {
  mapper: string;
}

export interface SpendImportCompletedProps {
  mapper: string;
  row_ok: number;
}

export interface SpendImportFailedProps {
  mapper: string;
  error_code: string;
  row_ok?: number;
}

export interface SpendTxAddedProps {
  source: string;
}

export interface PointsGrantedProps {
  points: number;
  reason?: string;
  source?: string;
  balance_band_after?: string;
}

export interface PointsClawedBackProps {
  points: number;
  reason?: string;
  source?: string;
}

export interface InvolveXtraSyncProps {
  source: string;
  pages: number;
  fetched: number;
  upserted: number;
  skipped: number;
  soft_deleted: number;
}

// Quests
export interface QuestStartedProps {
  quest_id: string;
  quest_type?: string;
  source_section?: string;
  difficulty?: string;
}

export interface QuestTaskViewedProps {
  quest_id: string;
  task_id: string;
  task_index: number;
  task_type?: string;
}

export interface QuestTaskClickedProps {
  quest_id: string;
  task_id: string;
  task_index: number;
  task_type?: string;
  task_state?: "not_started" | "in_progress" | "completed" | "compensated";
  has_destination?: boolean;
  source_section?: string;
  config_revision?: number;
}

export interface QuestTaskCompletedProps {
  quest_id: string;
  task_id: string;
  time_to_complete_s?: number;
  attempt_count?: number;
}

export interface QuestTaskFailedProps {
  quest_id: string;
  task_id: string;
  failure_reason: string;
}

export interface QuestCompletedProps {
  quest_id: string;
  total_duration_h?: number;
  points_awarded?: number;
  tasks_completed?: number;
}

export interface QuestAbandonedProps {
  quest_id: string;
  last_task_index: number;
  completion_pct: number;
  hours_since_start?: number;
}

export interface LeaderboardViewedProps {
  leaderboard_type: string;
  user_rank_band?: string;
  period?: string;
}

export interface StreakProps {
  streak_length: number;
  streak_type: string;
}

// Wallet & Withdrawal
export interface WalletViewedProps {
  balance_band?: string;
  pending_band?: string;
  has_pending_conversions?: boolean;
}

export interface WithdrawStartedProps {
  balance_band?: string;
  entry_point?: string;
}

export interface WithdrawMethodSelectedProps {
  withdraw_method: string;
  is_first_time?: boolean;
}

export interface WithdrawFormErrorProps {
  field_name: string;
  error_type: string;
  attempt_number?: number;
}

export interface WithdrawRequestedProps {
  amount_band: string;
  withdraw_method: string;
  currency?: string;
  balance_band_after?: string;
  /** PH-2.1: HMAC-hashed withdrawal id — never the raw withdrawal/order id. */
  withdrawal_id_hash?: string;
}

export interface WithdrawBlockedProps {
  block_reason: "kyc" | "min_amount" | "cooldown" | "risk";
  amount_band?: string;
}

export interface CashbackWithdrawSuccessProps {
  amount_band: string;
  withdraw_method: string;
  processing_duration_h?: number;
  /** PH-2.1: HMAC-hashed withdrawal id — never the raw withdrawal/order id. */
  withdrawal_id_hash?: string;
}

export interface WithdrawFailedProps {
  failure_reason: string;
  amount_band?: string;
  retry_eligible?: boolean;
  /** PH-2.1: HMAC-hashed withdrawal id — never the raw withdrawal/order id. */
  withdrawal_id_hash?: string;
}

export interface KycStatusProps {
  kyc_level: string;
  rejection_reason?: string;
  duration_h?: number;
}

// GoGoTrack
export interface GoGoTrackPromptProps {
  merchant_id: string;
  prompt_type?: string;
  trigger_source?: string;
}

export interface GoGoTrackPromptActionProps {
  merchant_id: string;
  time_to_action_ms?: number;
}

export interface GoGoTrackPermissionProps {
  permission_type: string;
  is_reprompt?: boolean;
}

export interface GoGoTrackMerchantDetectedProps {
  merchant_id: string;
  detection_method?: string;
  confidence?: number;
}

export interface GoGoTrackActivationCompletedProps extends ActivationDetailProps {
  merchant_id: string;
  elapsed_ms?: number;
  offer_id?: string | number;
  network_merchant_id?: string | number;
  source?: string;
  activation_event_id?: string;
  conversation_id?: string;
}

export interface GoGoTrackAgentMerchantMatchedProps {
  merchant_id?: string;
  match_confidence?: number;
  matched?: boolean;
  conversation_id?: string;
}

export interface GoGoTrackDisabledProps {
  days_active?: number;
  disable_reason?: string;
}

export interface GoGoTrackBatteryWarningShownProps {
  os_version?: string;
}

// Retention & Lifecycle
export interface PushPermissionProps {
  prompt_context?: string;
  is_reprompt?: boolean;
}

export interface PushEventProps {
  campaign_id?: string;
  notification_type?: string;
  hours_since_sent?: number;
}

export interface ReferralSharedProps {
  share_channel: string;
  source_section?: string;
}

export interface ReferralAttributedProps {
  referrer_cohort?: string;
  days_from_share?: number;
}

/** How the invite arrived. Never the code or the referrer id (#2248). */
export type ReferralInviteLinkShape = "referral_id" | "ref" | "liff_state";

export interface ReferralInviteLandedProps {
  link_shape: ReferralInviteLinkShape;
}

export interface ReferralSignupAttachedProps {
  referrer_cohort: string;
  signup_source?: string;
}

export interface MembershipTierChangedProps {
  from_tier: string;
  to_tier: string;
  direction: "upgrade" | "downgrade";
  trigger?: string;
}

export interface SubscriptionProps {
  plan_id: string;
  price_band?: string;
  cancel_reason?: string;
}

export interface AppAppStateProps {
  session_duration_s?: number;
  screens_viewed?: number;
}

// Friction & Errors
export interface ExceptionProps {
  exception_type: string;
  sentry_event_id?: string;
  page_type?: string;
  is_fatal?: boolean;
}

export interface ApiRequestFailedProps {
  endpoint_group: string;
  status_code: number;
  /** Low-cardinality class derived from status (auth/server/network/…). */
  error_class?: string;
  latency_ms?: number;
  retry_count?: number;
  /** Count of identical failures suppressed since the previous emit for this key. */
  suppressed_count?: number;
}

export interface ApiSlowResponseProps {
  endpoint_group: string;
  latency_ms: number;
  threshold_ms: number;
  /** Count of identical slow emits suppressed since the previous emit for this key. */
  suppressed_count?: number;
}

export interface ScreenLoadSlowProps {
  page_type: string;
  load_ms: number;
  threshold_ms: number;
}

export interface FormFieldErrorProps {
  form_name: string;
  field_name: string;
  error_type: string;
  attempt_number?: number;
}

export interface FormAbandonedProps {
  form_name: string;
  last_field?: string;
  fields_completed?: number;
  dwell_s?: number;
}

export interface EmptyStateShownProps {
  page_type: string;
  empty_reason?: string;
}

export interface ErrorScreenShownProps {
  page_type: string;
  error_type: string;
  is_retryable?: boolean;
}

export interface RetryAttemptedProps {
  action_type: string;
  attempt_number: number;
  succeeded?: boolean;
}

export interface StuckStateDetectedProps {
  page_type: string;
  stuck_signal: string;
  dwell_s: number;
}

export interface WebVitalsProps {
  lcp_ms?: number;
  inp_ms?: number;
  cls?: number;
  ttfb_ms?: number;
  page_type?: string;
}

// Admin & CMS
export interface AdminPageViewedProps {
  page_path: string;
  admin_role?: string;
}

export interface AdminReportViewedProps {
  report_id: string;
  filters_applied?: string[];
  date_range_days?: number;
}

export interface AdminActionPerformedProps {
  action_type: string;
  entity_type: string;
  bulk_count?: number;
}

export interface AdminExportDownloadedProps {
  export_type: string;
  row_count?: number;
}

export interface AdminSearchPerformedProps {
  search_scope: string;
  result_count: number;
}

export interface CmsContentPublishedProps {
  collection: string;
  locale: string;
  time_to_publish_h?: number;
}

// -----------------------------------------------------------------------------
// EVENT DICTIONARY MAP
// -----------------------------------------------------------------------------

export interface EventPayloadMap {
  // Acquisition & Onboarding
  app_installed: AppInstalledProps;
  app_opened: AppOpenedProps;
  onboarding_started: OnboardingStartedProps;
  onboarding_step_viewed: OnboardingStepViewedProps;
  onboarding_completed: OnboardingCompletedProps;
  onboarding_abandoned: OnboardingAbandonedProps;
  signup_started: SignupStartedProps;
  complete_registration: CompleteRegistrationProps;
  user_login: UserLoginProps;
  login_failed: LoginFailedProps;
  logout: LogoutProps;

  // Consent & Privacy
  consent_banner_shown: ConsentBannerShownProps;
  consent_granted: ConsentGrantedProps;
  consent_denied: ConsentDeniedProps;
  consent_revoked: ConsentRevokedProps;
  privacy_center_viewed: PrivacyCenterViewedProps;
  data_export_requested: DataExportRequestedProps;
  data_deletion_requested: DataDeletionRequestedProps;

  // Discovery & Browse
  page_view: PageViewProps;
  home_rail_viewed: HomeRailViewedProps;
  home_rail_scrolled: HomeRailScrolledProps;
  brand_list_viewed: BrandListViewedProps;
  brand_viewed: BrandViewedProps;
  brand_detail_opened: BrandDetailOpenedProps;
  merchant_category_select: MerchantCategorySelectProps;
  shop_view: ShopViewProps;
  shop_click: ShopClickProps;
  search_open: SearchOpenProps;
  search_submit: SearchSubmitProps;
  search_result_clicked: SearchResultClickedProps;
  search_abandoned: SearchAbandonedProps;
  filter_applied: FilterAppliedProps;
  favorite_added: FavoriteChangedProps;
  favorite_removed: FavoriteChangedProps;
  select_promotion: SelectPromotionProps;
  coupon_viewed: CouponActionProps;
  coupon_copied: CouponActionProps;

  // Intent & Activation
  cashback_activation_started: CashbackActivationStartedProps;
  affiliate_deeplink_generated: AffiliateDeeplinkGeneratedProps;
  affiliate_link_opened: AffiliateLinkOpenedProps;
  affiliate_link_failed: AffiliateLinkFailedProps;
  live_activity_started: LiveActivityStartedProps;
  live_activity_ended: LiveActivityEndedProps;
  live_activity_blocked: LiveActivityBlockedProps;
  cashback_activation_confirmed: CashbackActivationConfirmedProps;
  cashback_activation_abandoned: CashbackActivationAbandonedProps;
  store_return_detected: StoreReturnDetectedProps;
  compare_kit_open: CompareKitOpenProps;
  compare_rank_view: CompareRankViewProps;
  compare_winner_click: CompareWinnerClickProps;

  // Attribution & Earning
  conversion_recorded: ConversionRecordedProps;
  conversion_status_changed: ConversionStatusChangedProps;
  conversion_rejected: ConversionRejectedProps;
  conversion_orphaned: ConversionOrphanedProps;
  analytics_consent_suppressed: AnalyticsConsentSuppressedProps;
  missing_conversion_reported: MissingConversionReportedProps;
  spend_import_started: SpendImportStartedProps;
  spend_import_completed: SpendImportCompletedProps;
  spend_import_failed: SpendImportFailedProps;
  spend_tx_added: SpendTxAddedProps;
  points_granted: PointsGrantedProps;
  points_clawed_back: PointsClawedBackProps;
  involve_xtra_sync: InvolveXtraSyncProps;

  // Quests
  quest_started: QuestStartedProps;
  quest_task_viewed: QuestTaskViewedProps;
  quest_task_clicked: QuestTaskClickedProps;
  quest_task_completed: QuestTaskCompletedProps;
  quest_task_failed: QuestTaskFailedProps;
  quest_completed: QuestCompletedProps;
  quest_abandoned: QuestAbandonedProps;
  leaderboard_viewed: LeaderboardViewedProps;
  streak_continued: StreakProps;
  streak_broken: StreakProps;

  // Wallet & Withdrawal
  wallet_viewed: WalletViewedProps;
  withdraw_started: WithdrawStartedProps;
  withdraw_method_selected: WithdrawMethodSelectedProps;
  withdraw_form_error: WithdrawFormErrorProps;
  withdraw_requested: WithdrawRequestedProps;
  withdraw_blocked: WithdrawBlockedProps;
  cashback_withdraw_success: CashbackWithdrawSuccessProps;
  withdraw_failed: WithdrawFailedProps;
  kyc_started: KycStatusProps;
  kyc_submitted: KycStatusProps;
  kyc_approved: KycStatusProps;
  kyc_rejected: KycStatusProps;

  // GoGoTrack
  gototrack_prompt_shown: GoGoTrackPromptProps;
  gototrack_prompt_accepted: GoGoTrackPromptActionProps;
  gototrack_prompt_dismissed: GoGoTrackPromptActionProps;
  gototrack_permission_requested: GoGoTrackPermissionProps;
  gototrack_permission_granted: GoGoTrackPermissionProps;
  gototrack_permission_denied: GoGoTrackPermissionProps;
  gototrack_merchant_detected: GoGoTrackMerchantDetectedProps;
  gototrack_activation_completed: GoGoTrackActivationCompletedProps;
  gototrack_agent_merchant_matched: GoGoTrackAgentMerchantMatchedProps;
  gototrack_disabled: GoGoTrackDisabledProps;
  gototrack_battery_warning_shown: GoGoTrackBatteryWarningShownProps;

  // Retention & Lifecycle
  push_permission_requested: PushPermissionProps;
  push_permission_granted: PushPermissionProps;
  push_permission_denied: PushPermissionProps;
  push_received: PushEventProps;
  push_opened: PushEventProps;
  referral_link_shared: ReferralSharedProps;
  referral_invite_landed: ReferralInviteLandedProps;
  referral_signup_attached: ReferralSignupAttachedProps;
  referral_signup_attributed: ReferralAttributedProps;
  membership_tier_changed: MembershipTierChangedProps;
  subscription_started: SubscriptionProps;
  subscription_cancelled: SubscriptionProps;
  app_backgrounded: AppAppStateProps;
  app_foregrounded: AppAppStateProps;

  // Friction & Errors
  $rageclick: Record<string, unknown>;
  dead_click: Record<string, unknown>;
  $exception: ExceptionProps;
  api_request_failed: ApiRequestFailedProps;
  api_slow_response: ApiSlowResponseProps;
  screen_load_slow: ScreenLoadSlowProps;
  form_field_error: FormFieldErrorProps;
  form_abandoned: FormAbandonedProps;
  empty_state_shown: EmptyStateShownProps;
  error_screen_shown: ErrorScreenShownProps;
  retry_attempted: RetryAttemptedProps;
  stuck_state_detected: StuckStateDetectedProps;
  web_vitals: WebVitalsProps;

  // Admin & CMS
  admin_page_viewed: AdminPageViewedProps;
  admin_report_viewed: AdminReportViewedProps;
  admin_action_performed: AdminActionPerformedProps;
  admin_export_downloaded: AdminExportDownloadedProps;
  admin_search_performed: AdminSearchPerformedProps;
  cms_content_published: CmsContentPublishedProps;
}

export type EventName = keyof EventPayloadMap;

// -----------------------------------------------------------------------------
// CONSENT GATE
// -----------------------------------------------------------------------------

/**
 * PDPA purpose a visitor must have granted before an event may reach a destination.
 * `EVENT_ROUTING_POLICY` says where an event *may* go; this says whether consent
 * allows it. Both are consulted — routing intersected with granted purposes.
 *
 * `GA` is mapped to `marketing_analytics` rather than `product_analytics` because
 * GA4 properties are routinely linked to Google Ads, so data landing there can feed
 * ad targeting. That is the conservative reading; if the GoGoCash GA4 property is
 * never Ads-linked, remap `GA` to `product_analytics` — this constant is the single
 * place that decision lives.
 */
export const DESTINATION_CONSENT_PURPOSE: Record<
  EventDestination,
  ConsentPurpose
> = {
  PH: "product_analytics",
  GA: "marketing_analytics",
  Ads: "marketing_analytics",
};

// -----------------------------------------------------------------------------
// EVENT ROUTING POLICY CONSTANT
// -----------------------------------------------------------------------------

export const EVENT_ROUTING_POLICY: Record<EventName, EventDestination[]> = {
  app_installed: ["PH", "GA"],
  app_opened: ["PH"],
  onboarding_started: ["PH"],
  onboarding_step_viewed: ["PH"],
  onboarding_completed: ["PH", "GA"],
  onboarding_abandoned: ["PH"],
  signup_started: ["PH"],
  complete_registration: ["PH", "GA", "Ads"],
  user_login: ["PH"],
  login_failed: ["PH"],
  logout: ["PH"],

  consent_banner_shown: ["PH"],
  consent_granted: ["PH"],
  consent_denied: ["PH"],
  consent_revoked: ["PH"],
  privacy_center_viewed: ["PH"],
  data_export_requested: ["PH"],
  data_deletion_requested: ["PH"],

  page_view: ["PH", "GA"],
  home_rail_viewed: ["PH"],
  home_rail_scrolled: ["PH"],
  brand_list_viewed: ["PH"],
  brand_viewed: ["PH"],
  brand_detail_opened: ["PH"],
  merchant_category_select: ["PH"],
  shop_view: ["PH"],
  shop_click: ["PH", "GA"],
  search_open: ["PH"],
  search_submit: ["PH", "GA"],
  search_result_clicked: ["PH"],
  search_abandoned: ["PH"],
  filter_applied: ["PH"],
  favorite_added: ["PH"],
  favorite_removed: ["PH"],
  select_promotion: ["PH", "GA"],
  coupon_viewed: ["PH"],
  coupon_copied: ["PH"],

  cashback_activation_started: ["PH"],
  affiliate_deeplink_generated: ["PH"],
  affiliate_link_opened: ["PH", "GA"],
  live_activity_started: ["PH"],
  live_activity_ended: ["PH"],
  live_activity_blocked: ["PH"],
  affiliate_link_failed: ["PH"],
  cashback_activation_confirmed: ["PH"],
  cashback_activation_abandoned: ["PH"],
  store_return_detected: ["PH"],
  compare_kit_open: ["PH"],
  compare_rank_view: ["PH"],
  compare_winner_click: ["PH"],

  conversion_recorded: ["PH", "GA", "Ads"],
  conversion_status_changed: ["PH"],
  conversion_rejected: ["PH"],
  conversion_orphaned: ["PH"],
  analytics_consent_suppressed: ["PH"],
  missing_conversion_reported: ["PH"],
  spend_import_started: ["PH"],
  spend_import_completed: ["PH"],
  spend_import_failed: ["PH"],
  spend_tx_added: ["PH"],
  points_granted: ["PH"],
  points_clawed_back: ["PH"],
  involve_xtra_sync: ["PH"],

  quest_started: ["PH", "GA"],
  quest_task_viewed: ["PH"],
  quest_task_clicked: ["PH"],
  quest_task_completed: ["PH"],
  quest_task_failed: ["PH"],
  quest_completed: ["PH", "GA"],
  quest_abandoned: ["PH"],
  leaderboard_viewed: ["PH"],
  streak_continued: ["PH"],
  streak_broken: ["PH"],

  wallet_viewed: ["PH"],
  withdraw_started: ["PH"],
  withdraw_method_selected: ["PH"],
  withdraw_form_error: ["PH"],
  withdraw_requested: ["PH", "GA"],
  withdraw_blocked: ["PH"],
  cashback_withdraw_success: ["PH", "GA", "Ads"],
  withdraw_failed: ["PH"],
  kyc_started: ["PH"],
  kyc_submitted: ["PH"],
  kyc_approved: ["PH"],
  kyc_rejected: ["PH"],

  gototrack_prompt_shown: ["PH"],
  gototrack_prompt_accepted: ["PH"],
  gototrack_prompt_dismissed: ["PH"],
  gototrack_permission_requested: ["PH"],
  gototrack_permission_granted: ["PH"],
  gototrack_permission_denied: ["PH"],
  gototrack_merchant_detected: ["PH"],
  gototrack_activation_completed: ["PH"],
  gototrack_agent_merchant_matched: ["PH"],
  gototrack_disabled: ["PH"],
  gototrack_battery_warning_shown: ["PH"],

  push_permission_requested: ["PH"],
  push_permission_granted: ["PH"],
  push_permission_denied: ["PH"],
  push_received: ["PH"],
  push_opened: ["PH"],
  referral_link_shared: ["PH", "GA"],
  referral_invite_landed: ["PH"],
  referral_signup_attached: ["PH", "GA"],
  referral_signup_attributed: ["PH", "GA", "Ads"],
  membership_tier_changed: ["PH"],
  subscription_started: ["PH", "GA", "Ads"],
  subscription_cancelled: ["PH", "GA", "Ads"],
  app_backgrounded: ["PH"],
  app_foregrounded: ["PH"],

  $rageclick: ["PH"],
  dead_click: ["PH"],
  $exception: ["PH"],
  api_request_failed: ["PH"],
  api_slow_response: ["PH"],
  screen_load_slow: ["PH"],
  form_field_error: ["PH"],
  form_abandoned: ["PH"],
  empty_state_shown: ["PH"],
  error_screen_shown: ["PH"],
  retry_attempted: ["PH"],
  stuck_state_detected: ["PH"],
  web_vitals: ["PH"],

  admin_page_viewed: ["PH"],
  admin_report_viewed: ["PH"],
  admin_action_performed: ["PH"],
  admin_export_downloaded: ["PH"],
  admin_search_performed: ["PH"],
  cms_content_published: ["PH"],
};

// -----------------------------------------------------------------------------
// EVENT METADATA CONSTANT FOR CONTRACT VERIFICATION
// -----------------------------------------------------------------------------

/**
 * Events with a real, reviewed producer today. This is the allowlist
 * `enrichEventMetadata` uses to set `lifecycle: "active"` (everything else
 * defaults to `"planned"`). Two sources feed it:
 *  - Every key of `SERVER_EMITTER_COVERAGE` (schema-contract.test.ts) — the
 *    reviewed map of server call sites.
 *  - Every client event with a live call site under apps/app/src (event
 *    helpers in analytics/events.ts, gototrack/telemetry.ts,
 *    quest/questTaskTelemetry.ts), plus page_view/search_submit/
 *    api_request_failed/api_slow_response/$exception/app_opened/app_installed
 *    called out explicitly (D1.1).
 *
 * Update this set in the same PR that adds or retires a producer — it is
 * reviewed the same way SERVER_EMITTER_COVERAGE is, not auto-derived, so a
 * stray emit of a "planned" event fails loudly (see project.ts) instead of
 * silently landing in PostHog.
 */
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
  "coupon_viewed",
  "coupon_copied",
  "compare_kit_open",
  "compare_rank_view",
  "compare_winner_click",
  // apps/app/src/gototrack/telemetry.ts
  "gototrack_permission_requested",
  "gototrack_permission_granted",
  "gototrack_permission_denied",
  "gototrack_prompt_shown",
  "gototrack_prompt_accepted",
  "gototrack_disabled",
  // apps/app/src/quest/questTaskTelemetry.ts
  "quest_task_viewed",
  "leaderboard_viewed",
  "quest_task_clicked",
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
      "Search results resolved (bounded metadata only — no raw query string)",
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
    description: "Daily streak maintained",
  },
  streak_broken: {
    source: "server",
    destinations: ["PH"],
    pii: "none",
    owner: "gamification",
    description: "Daily streak lost",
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
    // "both": server fires the authoritative record (withdraw.service.ts);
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
};

export const EVENT_METADATA: Record<EventName, EventMetadata> =
  enrichEventMetadata(EVENT_METADATA_RAW);
