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
export type { SupportMessageLengthBand, UnreadCountBand } from "./bands.ts";
export {
  amountBand,
  ltvBand,
  pointsBand,
  queryLengthBand,
  referrerCohortBand,
  SUPPORT_MESSAGE_LENGTH_BANDS,
  supportMessageLengthBand,
  UNREAD_COUNT_BANDS,
  unreadCountBand,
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

import type { ConsentPurpose } from "./consent.ts";
import type { SupportMessageLengthBand, UnreadCountBand } from "./bands.ts";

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

/**
 * How a member left the Welcome screens: Get started (guest Home) or
 * I already have an account (sign-in). Welcome & Get started brief §9.
 */
export const ONBOARDING_EXIT_ACTIONS = ["get_started", "have_account"] as const;

export type OnboardingExitAction = (typeof ONBOARDING_EXIT_ACTIONS)[number];

export interface OnboardingCompletedProps {
  duration_s: number;
  steps_skipped?: number;
  exit_action: OnboardingExitAction;
}

export interface OnboardingAbandonedProps {
  last_step_name: string;
  duration_s: number;
  abandon_reason?: string;
}

/*
 * Launch V2 (splash brief §12): the first-run intro ("Coin Drop") and the
 * member launch ("Sink In"). Timings are monotonic ms taken in the overlay.
 * Consent-gated like any product event — the intro plays before a brand-new
 * user has answered the consent prompt, so its events are mostly dropped, by
 * design (owner decision 6, 2026-09-27). Never a legitimate-interest event.
 */
export const LAUNCH_VARIANT_NAMES = ["intro", "minimal"] as const;
export type LaunchVariantName = (typeof LAUNCH_VARIANT_NAMES)[number];

export const LAUNCH_REASONS = [
  "first_run",
  "signed_in",
  "signed_out_returning",
  "deep_link",
  "slow_decision",
] as const;
export type LaunchReasonName = (typeof LAUNCH_REASONS)[number];

export const LAUNCH_MOTIONS = ["full", "reduced", "lite"] as const;
export type LaunchMotionName = (typeof LAUNCH_MOTIONS)[number];

export const LAUNCH_INTRO_PHASES = [
  "inhale",
  "squeeze",
  "flip",
  "burst",
  "zoom",
  "hold",
] as const;
export type LaunchIntroPhaseName = (typeof LAUNCH_INTRO_PHASES)[number];

/** Intro only — the minimal launch sends just `launch_variant_completed`. */
export interface LaunchVariantShownProps {
  variant: "intro";
  reason: LaunchReasonName;
  motion: LaunchMotionName;
  /** Overlay first frame → variant decided. */
  decision_ms: number;
}

export interface LaunchVariantSkippedProps {
  variant: "intro";
  phase: LaunchIntroPhaseName;
  /** Intro start → the skip. */
  at_ms: number;
}

export interface LaunchVariantCompletedProps {
  variant: LaunchVariantName;
  reason: LaunchReasonName;
  motion: LaunchMotionName;
  /** Overlay first frame → unmount. */
  duration_ms: number;
  /** Time held for a destination (intro) or for data (minimal). */
  wait_ms: number;
  capped: boolean;
  skipped: boolean;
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

/**
 * Home sections that report `home_rail_viewed`. Expand-only: a new rail adds
 * its id here in the same PR as its producer. No producer existed before the
 * v2 More from GoGoCash feed, so narrowing from `string` broke no call site.
 */
export const HOME_RAIL_IDS = ["more_from_gogocash"] as const;
export type HomeRailId = (typeof HOME_RAIL_IDS)[number];

export const HOME_RAIL_TYPES = ["feed"] as const;
export type HomeRailType = (typeof HOME_RAIL_TYPES)[number];

/** Fired once per session per rail, when the rail first scrolls into view. */
export interface HomeRailViewedProps {
  rail_id: HomeRailId;
  rail_type: HomeRailType;
  /** 1-based order of the section on Home. */
  rail_position: number;
  /** Items rendered in the rail when it was first seen (never a server total). */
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
  // v2 Home engagement: More from GoGoCash cards and Flash Sale items.
  "home_feed",
  "flash_sale",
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

/**
 * UX-06-AC01 — the explicit user action. `search_submit` fires when results
 * resolve (a refresh alone can emit it); this fires on submission, before
 * results exist, so funnels can separate intent from render.
 */
export interface SearchSubmittedProps {
  /** Coarse query length band — never the raw search string. */
  query_length_band: string;
  source_section?: string;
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
  end_reason: "app_foregrounded" | "replaced_by_new_clickout" | "signed_out";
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
  return (CASHBACK_ACTIVATION_LAST_STAGES as readonly string[]).includes(value);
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

/**
 * #2587 slice 0 — how a GoGoLink paste resolved. One event per settled paste,
 * so the share of pastes that can earn is measurable. Mirrors the app's
 * `GoLinkResolutionState.status`, plus `invalid_url` for a paste rejected
 * before resolution and `sign_in_required` for a guest's valid paste stopped
 * at the sign-in gate (founder decision 2026-10-03). Never carries the pasted
 * or resolved URL.
 */
export const GOLINK_PASTE_STATUSES = [
  "matched",
  "unmatched",
  "product_not_covered",
  "coverage_check_failed",
  "link_unresolved",
  "invalid_url",
  "sign_in_required",
] as const;
export type GoLinkPasteStatus = (typeof GOLINK_PASTE_STATUSES)[number];

/** Why an `unmatched` paste found no offer — each points at a different fix. */
export const GOLINK_UNMATCHED_REASONS = [
  "no_brand_token",
  "no_catalog_match",
  "resolution_error",
] as const;
export type GoLinkUnmatchedReason = (typeof GOLINK_UNMATCHED_REASONS)[number];

export interface GoLinkPasteResolvedProps {
  status: GoLinkPasteStatus;
  /** Host-derived brand token (e.g. `shopee`); absent when none was derived. */
  brand_token?: string;
  unmatched_reason?: GoLinkUnmatchedReason;
  is_xtra?: boolean;
  /** The paste was a redirect-only share link that needed a server walk. */
  was_short_link?: boolean;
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

/**
 * Which grant path credited the points. Expand-only.
 *  - `conversion_approval` — `PointService.addPointsToUser` default.
 *  - `admin_grant`         — `PointService.adminCreatePoint`.
 *  - `ad_reward`           — rewarded-ad SSV mint (legacy `daily_bonus`), once
 *                            `addPointsToUser` takes an analytics source.
 *  - `daily_checkin`       — Daily Rewards claim and its ad boost; `reason`
 *                            carries the ledger action (`daily_checkin` or
 *                            `daily_checkin_boost`).
 */
export const POINTS_GRANTED_SOURCES = [
  "conversion_approval",
  "admin_grant",
  "ad_reward",
  "daily_checkin",
] as const;
export type PointsGrantedSource = (typeof POINTS_GRANTED_SOURCES)[number];

export interface PointsGrantedProps {
  points: number;
  /** The Point ledger action, e.g. `daily_checkin` or `daily_checkin_boost`. */
  reason?: string;
  source?: PointsGrantedSource;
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

/** Streak families with a producer. Expand-only. */
export const STREAK_TYPES = ["daily_checkin"] as const;
export type StreakType = (typeof STREAK_TYPES)[number];

/**
 * `streak_continued` / `streak_broken`, emitted by the Daily Rewards claim
 * after its transaction commits (never on a replayed claim):
 *  - `streak_continued` — the claim landed on the Bangkok day right after the
 *    previous claim. `streak_length` is the streak INCLUDING this claim.
 *  - `streak_broken`    — the claim came after one or more missed Bangkok days
 *    and restarted the cycle at Day 1. `streak_length` is the streak that was
 *    LOST (the previous claim's streak).
 * A member's very first claim emits neither.
 */
export interface StreakProps {
  streak_length: number;
  streak_type: StreakType;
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

/**
 * Cross-surface OS permission funnel (#2653 / epic #2646).
 * `platform` rides on GlobalSuperProperties — do not duplicate here.
 * Prefer this for grant/deny/open_settings dashboards; legacy
 * `push_permission_*` / `gototrack_permission_*` stay for existing insights.
 */
export type SystemPermissionKind =
  "notifications" | "camera" | "photos" | "usage_access";

export type SystemPermissionOutcomeValue = "grant" | "deny" | "open_settings";

export interface SystemPermissionOutcomeProps {
  permission: SystemPermissionKind;
  outcome: SystemPermissionOutcomeValue;
  prompt_context?: string;
  is_reprompt?: boolean;
  /** Present when outcome === open_settings */
  open_settings_result?: "opened" | "failed" | "unsupported";
  /** openAppSettings method id — enum-like, never a URL or package path blob */
  open_settings_method?: string;
}

/**
 * Which kind of push was received or tapped. Taken from the push `data`, never
 * from its title, body or `path` (all three are copy or routes, and
 * `FORBIDDEN_PII_KEYS` strips `body` / `path` / `text` anyway).
 * `transactional` covers the existing account notifications
 * (`NotificationService.dispatchPush`), so a tap on one is not mislabelled.
 */
export const PUSH_NOTIFICATION_TYPES = [
  "support_reply",
  "campaign",
  "transactional",
] as const;

export type PushNotificationType = (typeof PUSH_NOTIFICATION_TYPES)[number];

export interface PushEventProps {
  /** Opaque campaign ObjectId from push `data.campaign_id`; campaign pushes only. */
  campaign_id?: string;
  notification_type: PushNotificationType;
  /** Absent rather than guessed when the push carries no sent time. */
  hours_since_sent?: number;
}

export interface ReferralSharedProps {
  share_channel: string;
  source_section?: string;
}

export interface ReferralAttributedProps {
  referrer_cohort?: string;
  days_from_share?: number;
  /**
   * What the inviter was actually credited (#2610). Before this the event could
   * answer "how many bonuses were paid" and could not answer "how much did we
   * pay" — and referral is the one reward path with no other reporting.
   *
   * The inviter's own figure, not a cross-subject identifier, so the rule this
   * event keeps — never the referee id, only a banded cohort — is untouched.
   */
  bonus_amount?: number;
  /** Absent rather than guessed: a default would label other money as baht. */
  currency?: string;
}

/** How the invite arrived. Never the code or the referrer id (#2248). */
export type ReferralInviteLinkShape = "referral_id" | "ref" | "liff_state";

export interface ReferralInviteLandedProps {
  link_shape: ReferralInviteLinkShape;
}

/** Where the friend named their inviter by typing a code after sign-up. */
export type ReferralInviterNamedSource = "post_signup" | "referral_page";

/**
 * How naming the inviter ended. `named` credited the inviter; the refusals are
 * the API's own reasons; `refused` is a reason this app does not know yet;
 * `rate_limited` and `error` never reached a decision. `skipped` is the
 * post-signup card dismissed without an answer. Never the code or the inviter.
 */
export type ReferralInviterNamedOutcome =
  | "named"
  | "not_found"
  | "self_referral"
  | "already_referred"
  | "window_closed"
  | "referral_cycle"
  | "refused"
  | "rate_limited"
  | "error"
  | "skipped";

export interface ReferralInviterNamedProps {
  source: ReferralInviterNamedSource;
  outcome: ReferralInviterNamedOutcome;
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

// GoGoPass subscribe and upgrade (brief section 8) — definitions in gogopass.ts.
export type {
  GoGoPassAnalyticsPeriod,
  GoGoPassAnalyticsStore,
  GoGoPassBenefitRedeemedProps,
  GoGoPassEntryProps,
  GoGoPassEntrySurface,
  GoGoPassManageOpenedProps,
  GoGoPassPaywallSurface,
  GoGoPassPaywallViewedProps,
  GoGoPassPeriodToggledProps,
  GoGoPassPlanChangeResultOutcome,
  GoGoPassPlanChangeResultProps,
  GoGoPassPrecancelChoiceProps,
  GoGoPassPurchaseResultOutcome,
  GoGoPassPurchaseResultProps,
  GoGoPassPurchaseStartedProps,
  GoGoPassRestoreResultOutcome,
  GoGoPassRestoreResultProps,
  GoGoPassStateChangedProps,
  GoGoPassUpsellDismissedProps,
  GoGoPassUpsellSurface,
} from "./gogopass.ts";
export {
  GOGOPASS_CLIENT_EVENTS,
  GOGOPASS_ENTRY_SURFACES,
  GOGOPASS_PLANNED_EVENTS,
} from "./gogopass.ts";
import type {
  GoGoPassBenefitRedeemedProps,
  GoGoPassEntryProps,
  GoGoPassManageOpenedProps,
  GoGoPassPaywallViewedProps,
  GoGoPassPeriodToggledProps,
  GoGoPassPlanChangeResultProps,
  GoGoPassPrecancelChoiceProps,
  GoGoPassPurchaseResultProps,
  GoGoPassPurchaseStartedProps,
  GoGoPassRestoreResultProps,
  GoGoPassStateChangedProps,
  GoGoPassUpsellDismissedProps,
} from "./gogopass.ts";

export interface AppAppStateProps {
  session_duration_s?: number;
  screens_viewed?: number;
}

// Support chat & "GoGoCash updates"
// (docs/superpowers/plans/2026-09-27-in-app-support-chat.md §15). No message
// text, campaign copy, URLs or paths: only enums, bands, booleans and the
// opaque campaign id. The vocabularies below mirror the API contract in
// `@gogocash/contracts` (support-chat.ts / notification-campaign.ts); this
// package does not depend on contracts, so keep the two in step by hand.

/**
 * How the member reached a chat surface. `line_*` come from the free LINE
 * surfaces' `?src=` value, mapped by the app — never the raw `src` string
 * (use `isChatEntryPoint`).
 *
 * Owner decision 2026-09-27 ("for chat and activity feature please combine
 * together"): chat lives in the Activity tab (`/wallet`), so there is no Home
 * header icon and no `/chat` hub. `activity_tab` is the member opening the
 * Messages segment from the Activity tab themselves (reported on
 * `chat_hub_opened`, which now means "Messages segment shown");
 * `activity_messages` is a row inside that segment (the updates feed or the
 * support thread opened from it).
 */
export const CHAT_ENTRY_POINTS = [
  "activity_tab",
  "me_row",
  "faqs_footer",
  "missing_order_detail",
  "withdraw_detail",
  "push",
  "line_rich_menu",
  "line_greeting",
  "line_profile",
  "line_ack",
  "deep_link",
  "activity_messages",
] as const;

export type ChatEntryPoint = (typeof CHAT_ENTRY_POINTS)[number];

const CHAT_ENTRY_POINT_SET: ReadonlySet<string> = new Set(CHAT_ENTRY_POINTS);

export function isChatEntryPoint(value: unknown): value is ChatEntryPoint {
  return typeof value === "string" && CHAT_ENTRY_POINT_SET.has(value);
}

/** The kinds a member can send (`SendMemberSupportMessageDto.kind`, §5.3). */
export const SUPPORT_MESSAGE_SENT_KINDS = [
  "text",
  "topic",
  "context",
  "self_serve_outcome",
] as const;

export type SupportMessageSentKind =
  (typeof SUPPORT_MESSAGE_SENT_KINDS)[number];

/** Mirrors `SUPPORT_TOPICS` in `@gogocash/contracts`. */
export const SUPPORT_CHAT_TOPICS = [
  "missing_cashback",
  "withdrawal",
  "coupon",
  "account",
  "other",
] as const;

export type SupportChatTopic = (typeof SUPPORT_CHAT_TOPICS)[number];

export const SUPPORT_SELF_SERVE_OUTCOMES = ["helped", "need_help"] as const;

export type SupportSelfServeOutcome =
  (typeof SUPPORT_SELF_SERVE_OUTCOMES)[number];

/** `POST /support/chat/csat` `score` (§5.3). */
export const SUPPORT_CSAT_SCORES = ["helpful", "not_helpful"] as const;

export type SupportCsatScore = (typeof SUPPORT_CSAT_SCORES)[number];

/** `POST /support/chat/csat` `reason` (§5.3). */
export const SUPPORT_CSAT_REASON_CODES = [
  "not_solved",
  "too_slow",
  "unclear",
] as const;

export type SupportCsatReasonCode = (typeof SUPPORT_CSAT_REASON_CODES)[number];

/**
 * Why a support message (or its attachment upload) failed. The server codes
 * are the send/upload codes of §5.3; the last three are client-side:
 * `NETWORK_ERROR` (offline / timeout / no response), `SERVER_ERROR` (5xx
 * without a code) and `UNKNOWN_ERROR` (anything else). Always pass a raw
 * value through `toSupportMessageFailureCode`, never the error `message`.
 */
export const SUPPORT_MESSAGE_FAILURE_CODES = [
  "SUPPORT_CHAT_DISABLED",
  "MESSAGE_EMPTY",
  "MESSAGE_TOO_LONG",
  "KIND_FIELDS_MISMATCH",
  "CONTEXT_NOT_FOUND",
  "IDEMPOTENCY_KEY_REUSED",
  "SUPPORT_CHAT_PAUSED",
  "RATE_LIMITED",
  "ATTACHMENTS_DISABLED",
  "UNSUPPORTED_IMAGE",
  "IMAGE_TOO_LARGE",
  "TOO_MANY_FILES",
  "NETWORK_ERROR",
  "SERVER_ERROR",
  "UNKNOWN_ERROR",
] as const;

export type SupportMessageFailureCode =
  (typeof SUPPORT_MESSAGE_FAILURE_CODES)[number];

const SUPPORT_MESSAGE_FAILURE_CODE_SET: ReadonlySet<string> = new Set(
  SUPPORT_MESSAGE_FAILURE_CODES,
);

/** Exact-match a raw error code onto the enum; anything else is `UNKNOWN_ERROR`. */
export function toSupportMessageFailureCode(
  raw: unknown,
): SupportMessageFailureCode {
  return typeof raw === "string" && SUPPORT_MESSAGE_FAILURE_CODE_SET.has(raw)
    ? (raw as SupportMessageFailureCode)
    : "UNKNOWN_ERROR";
}

/** Mirrors `CAMPAIGN_CATEGORIES` in `@gogocash/contracts`. */
export const UPDATE_CATEGORIES = ["service", "promotional"] as const;

export type UpdateCategory = (typeof UPDATE_CATEGORIES)[number];

/** `CampaignUpdateItem.state` (§5.4). */
export const UPDATE_CTA_STATES = ["active", "expired"] as const;

export type UpdateCtaState = (typeof UPDATE_CTA_STATES)[number];

export interface ChatHubOpenedProps {
  entry_point: ChatEntryPoint;
  support_unread_band: UnreadCountBand;
  updates_unread_band: UnreadCountBand;
}

export interface SupportChatOpenedProps {
  entry_point: ChatEntryPoint;
  /** True when the thread opened with a missing-order / withdrawal context card. */
  has_context: boolean;
}

export interface SupportMessageSentProps {
  kind: SupportMessageSentKind;
  /** `supportMessageLengthBand(body.length)`; only for a message with a body (`kind: "text"`). */
  length_band?: SupportMessageLengthBand;
  has_attachment: boolean;
  /** True when the send reuses an earlier `client_message_id`. */
  is_retry: boolean;
}

export interface SupportMessageFailedProps {
  error_code: SupportMessageFailureCode;
}

export interface SupportTopicSelectedProps {
  topic: SupportChatTopic;
}

export interface SupportSelfServeOutcomeProps {
  topic: SupportChatTopic;
  outcome: SupportSelfServeOutcome;
}

export interface SupportCsatSubmittedProps {
  score: SupportCsatScore;
  reason_code?: SupportCsatReasonCode;
}

export interface UpdatesFeedOpenedProps {
  entry_point: ChatEntryPoint;
  unread_band: UnreadCountBand;
}

export interface UpdateViewedProps {
  /** Opaque campaign ObjectId; never the title, body or CTA path. */
  campaign_id: string;
  category: UpdateCategory;
}

export interface UpdateCtaTappedProps {
  /** Opaque campaign ObjectId; never the CTA label or path. */
  campaign_id: string;
  category: UpdateCategory;
  state: UpdateCtaState;
}

// Friction & Errors
export interface ExceptionProps {
  exception_type: string;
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

// v2 Home engagement (docs/superpowers/plans/2026-09-27-v2-engagement.md).
// Enums, ints and opaque server ids only. Never a coupon code, URL, admin copy
// (campaign title/subtitle, widget label), brand name, or amount.

/** Daily Rewards card state at first view. `guest` has no server cycle. */
export const DAILY_REWARD_VIEW_STATES = [
  "guest",
  "unclaimed",
  "claimed",
  "cycle_complete",
] as const;
export type DailyRewardViewState = (typeof DAILY_REWARD_VIEW_STATES)[number];

/**
 * Once per session, when the Daily Rewards card first renders real server
 * data. `cycle_day` is the server's `cycle.current_day` (1..7) and is required
 * for every signed-in state; a guest has no cycle, so it has no `cycle_day`.
 */
export type DailyRewardViewedProps =
  | { state: "guest"; cycle_day?: never }
  | {
      state: Exclude<DailyRewardViewState, "guest">;
      cycle_day: number;
    };

/** Claim / boost button taps. `cycle_day` is the server day being claimed (1..7). */
export interface DailyRewardCycleDayProps {
  cycle_day: number;
}

/**
 * "Use" on the Day-7 free-withdrawal coupon row. Deliberately carries no
 * props: the coupon code is a bearer secret and must never reach analytics.
 */
export type DailyRewardCouponUseTappedProps = Record<string, never>;

/** Coupon issue paths. Expand-only; absent in Mongo means admin-authored. */
export const WITHDRAW_FEE_COUPON_ISSUE_SOURCES = ["daily_checkin"] as const;
export type WithdrawFeeCouponIssueSource =
  (typeof WITHDRAW_FEE_COUPON_ISSUE_SOURCES)[number];

/**
 * Server, after the claim transaction commits and only for a freshly issued
 * coupon (never on a replay). No code, coupon id, currency amount or user id.
 */
export interface WithdrawFeeCouponIssuedProps {
  source: WithdrawFeeCouponIssueSource;
  discount_mode: "waive";
}

/** Server `HomeFeedItem` kinds on More from GoGoCash. */
export const HOME_FEED_ITEM_KINDS = ["coupon", "deal", "brand"] as const;
export type HomeFeedItemKind = (typeof HOME_FEED_ITEM_KINDS)[number];

/** A More from GoGoCash card tap (the card opens `/shop/{brandId}`). */
export interface HomeFeedItemClickedProps {
  item_kind: HomeFeedItemKind;
  /** 1-based slot of the card in the rendered feed (1..60). */
  position: number;
  /** 0-based page the card arrived on (page size 20). */
  page_index: number;
}

/** Why the feed stopped: the server had no more items, or the 60-item cap. */
export const HOME_FEED_END_REASONS = ["exhausted", "cap"] as const;
export type HomeFeedEndReason = (typeof HOME_FEED_END_REASONS)[number];

/** Once per feed session, when the footer ("You're all caught up") renders. */
export interface HomeFeedEndReachedProps {
  /** Cards rendered when the end was reached. */
  items_seen: number;
  /** Pages loaded, including the first. */
  pages: number;
  reason: HomeFeedEndReason;
}

/** Flash Sale statuses that render something. `none` is never viewed. */
export const FLASH_SALE_VIEW_STATUSES = ["upcoming", "live"] as const;
export type FlashSaleViewStatus = (typeof FLASH_SALE_VIEW_STATUSES)[number];

/** Once per campaign per session, when the Flash Sale bar first shows. */
export interface FlashSaleViewedProps {
  /** Opaque server campaign id — never the admin-authored title. */
  campaign_id: string;
  status: FlashSaleViewStatus;
}

/** Flash Sale item kinds, named as on the feed: a coupon or a brand card. */
export const FLASH_SALE_ITEM_KINDS = ["coupon", "brand"] as const;
export type FlashSaleItemKind = (typeof FLASH_SALE_ITEM_KINDS)[number];

/** A Flash Sale page item tap (the card opens `/shop/{brandId}`). */
export interface FlashSaleItemClickedProps {
  campaign_id: string;
  item_kind: FlashSaleItemKind;
  /** 1-based slot of the item on the Flash Sale page (1..12). */
  position: number;
}

/** Opaque server widget id only — never the label, image or link. */
export interface FloatingWidgetProps {
  widget_id: string;
}

export const FLOATING_WIDGET_DESTINATION_KINDS = ["app", "external"] as const;
export type FloatingWidgetDestinationKind =
  (typeof FLOATING_WIDGET_DESTINATION_KINDS)[number];

/** A widget tap that resolved a valid destination (invalid links never render). */
export interface FloatingWidgetClickedProps extends FloatingWidgetProps {
  destination_kind: FloatingWidgetDestinationKind;
}

/** Edits to "Your services" on All services (/services), the Home grid order. */
export const HOME_SERVICES_CUSTOMIZE_ACTIONS = ["add", "remove", "move", "reset"] as const;
export type HomeServicesCustomizeAction = (typeof HOME_SERVICES_CUSTOMIZE_ACTIONS)[number];

/** One saved edit to the member's Home services (device preference). */
export interface HomeServicesCustomizedProps {
  action: HomeServicesCustomizeAction;
  /**
   * Registry service id the edit touched (e.g. "travel", "gototrack") —
   * a fixed product id, never a label. Absent for `reset`.
   */
  service_id?: string;
  /** Services pinned on Home after the edit (1..7), More excluded. */
  count: number;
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
  launch_variant_shown: LaunchVariantShownProps;
  launch_variant_skipped: LaunchVariantSkippedProps;
  launch_variant_completed: LaunchVariantCompletedProps;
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
  search_submitted: SearchSubmittedProps;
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
  golink_paste_resolved: GoLinkPasteResolvedProps;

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
  system_permission_outcome: SystemPermissionOutcomeProps;
  push_received: PushEventProps;
  push_opened: PushEventProps;
  referral_link_shared: ReferralSharedProps;
  referral_invite_landed: ReferralInviteLandedProps;
  referral_inviter_named: ReferralInviterNamedProps;
  referral_signup_attached: ReferralSignupAttachedProps;
  referral_signup_attributed: ReferralAttributedProps;
  membership_tier_changed: MembershipTierChangedProps;
  subscription_started: SubscriptionProps;
  subscription_cancelled: SubscriptionProps;
  gogopass_entry_viewed: GoGoPassEntryProps;
  gogopass_entry_tapped: GoGoPassEntryProps;
  gogopass_paywall_viewed: GoGoPassPaywallViewedProps;
  gogopass_period_toggled: GoGoPassPeriodToggledProps;
  gogopass_purchase_started: GoGoPassPurchaseStartedProps;
  gogopass_purchase_result: GoGoPassPurchaseResultProps;
  gogopass_restore_result: GoGoPassRestoreResultProps;
  gogopass_manage_opened: GoGoPassManageOpenedProps;
  gogopass_plan_change_result: GoGoPassPlanChangeResultProps;
  gogopass_precancel_choice: GoGoPassPrecancelChoiceProps;
  gogopass_upsell_dismissed: GoGoPassUpsellDismissedProps;
  gogopass_state_changed: GoGoPassStateChangedProps;
  gogopass_benefit_redeemed: GoGoPassBenefitRedeemedProps;
  app_backgrounded: AppAppStateProps;
  app_foregrounded: AppAppStateProps;

  // Support chat & "GoGoCash updates"
  chat_hub_opened: ChatHubOpenedProps;
  support_chat_opened: SupportChatOpenedProps;
  support_message_sent: SupportMessageSentProps;
  support_message_failed: SupportMessageFailedProps;
  support_topic_selected: SupportTopicSelectedProps;
  support_self_serve_outcome: SupportSelfServeOutcomeProps;
  support_csat_submitted: SupportCsatSubmittedProps;
  updates_feed_opened: UpdatesFeedOpenedProps;
  update_viewed: UpdateViewedProps;
  update_cta_tapped: UpdateCtaTappedProps;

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

  // v2 Home engagement (Daily Rewards, More from GoGoCash, Flash Sale, Floating widget)
  daily_reward_viewed: DailyRewardViewedProps;
  daily_reward_claim_tapped: DailyRewardCycleDayProps;
  daily_reward_boost_tapped: DailyRewardCycleDayProps;
  daily_reward_coupon_use_tapped: DailyRewardCouponUseTappedProps;
  withdraw_fee_coupon_issued: WithdrawFeeCouponIssuedProps;
  home_feed_item_clicked: HomeFeedItemClickedProps;
  home_feed_end_reached: HomeFeedEndReachedProps;
  flash_sale_viewed: FlashSaleViewedProps;
  flash_sale_item_clicked: FlashSaleItemClickedProps;
  floating_widget_viewed: FloatingWidgetProps;
  floating_widget_clicked: FloatingWidgetClickedProps;
  floating_widget_dismissed: FloatingWidgetProps;
  home_services_customized: HomeServicesCustomizedProps;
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
  launch_variant_shown: ["PH"],
  launch_variant_skipped: ["PH"],
  launch_variant_completed: ["PH"],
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
  search_submitted: ["PH", "GA"],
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
  golink_paste_resolved: ["PH"],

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
  system_permission_outcome: ["PH"],
  push_received: ["PH"],
  push_opened: ["PH"],
  referral_link_shared: ["PH", "GA"],
  referral_invite_landed: ["PH"],
  referral_inviter_named: ["PH"],
  referral_signup_attached: ["PH", "GA"],
  // PostHog only, by the owner's call on 2026-09-13. The event now carries what
  // a referral COSTS GoGoCash, which is our own economics rather than customer
  // revenue — the other money events forward to Google because their amounts
  // are a customer's, not ours.
  referral_signup_attributed: ["PH"],
  membership_tier_changed: ["PH"],
  subscription_started: ["PH", "GA", "Ads"],
  subscription_cancelled: ["PH", "GA", "Ads"],
  // GoGoPass: product analytics only. Nothing reaches GA or Ads.
  gogopass_entry_viewed: ["PH"],
  gogopass_entry_tapped: ["PH"],
  gogopass_paywall_viewed: ["PH"],
  gogopass_period_toggled: ["PH"],
  gogopass_purchase_started: ["PH"],
  gogopass_purchase_result: ["PH"],
  gogopass_restore_result: ["PH"],
  gogopass_manage_opened: ["PH"],
  gogopass_plan_change_result: ["PH"],
  gogopass_precancel_choice: ["PH"],
  gogopass_upsell_dismissed: ["PH"],
  gogopass_state_changed: ["PH"],
  gogopass_benefit_redeemed: ["PH"],
  app_backgrounded: ["PH"],
  app_foregrounded: ["PH"],

  // PostHog only: support and in-app updates carry no conversion value and
  // must never feed ad targeting.
  chat_hub_opened: ["PH"],
  support_chat_opened: ["PH"],
  support_message_sent: ["PH"],
  support_message_failed: ["PH"],
  support_topic_selected: ["PH"],
  support_self_serve_outcome: ["PH"],
  support_csat_submitted: ["PH"],
  updates_feed_opened: ["PH"],
  update_viewed: ["PH"],
  update_cta_tapped: ["PH"],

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

  // v2 Home engagement — product analytics only; no GA/Ads forwarding.
  daily_reward_viewed: ["PH"],
  daily_reward_claim_tapped: ["PH"],
  daily_reward_boost_tapped: ["PH"],
  daily_reward_coupon_use_tapped: ["PH"],
  withdraw_fee_coupon_issued: ["PH"],
  home_feed_item_clicked: ["PH"],
  home_feed_end_reached: ["PH"],
  flash_sale_viewed: ["PH"],
  flash_sale_item_clicked: ["PH"],
  floating_widget_viewed: ["PH"],
  floating_widget_clicked: ["PH"],
  floating_widget_dismissed: ["PH"],
  // Home services customization — product analytics only.
  home_services_customized: ["PH"],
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
/*
 * The metadata layer lives in `metadata.ts` so that `project.ts` can read
 * `EVENT_METADATA` without importing this barrel, which re-exports it back.
 * See that file's header.
 */
export {
  DESTINATION_CONSENT_PURPOSE,
  EVENT_METADATA,
  EVENT_METADATA_RAW,
  enrichEventMetadata,
} from "./metadata.ts";
