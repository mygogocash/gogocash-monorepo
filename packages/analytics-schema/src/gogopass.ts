/**
 * GoGoPass subscribe and upgrade analytics (GoGoPass brief section 8).
 *
 * Its own module so `metadata.ts` can read the event lists at runtime without
 * importing the barrel (see that file's header on the require cycle). The
 * `EventName` import below is TYPE-ONLY; keep it that way.
 *
 * Rules every payload here follows:
 *  - No PII, no RevenueCat app user id, no store transaction id or receipt.
 *  - No price or amount. Prices belong to the store; revenue and churn come
 *    from the server events, which are the source of truth. Value amounts
 *    are bucketed (`amount_bucket`), never exact baht.
 *  - `error_code` is a closed client error code (for example
 *    `payment_pending`), never a store or API message. It is not named `code`:
 *    `code` is a forbidden key (coupon codes are bearer secrets), so the
 *    projection would strip it.
 */

import type { EventName } from "./index.ts";

/** Where a member can reach the paywall from (brief section 2). */
export const GOGOPASS_ENTRY_SURFACES = [
  "more_tile",
  "me_card",
  "withdraw_fee",
  "quest_award",
] as const;

export type GoGoPassEntrySurface = (typeof GOGOPASS_ENTRY_SURFACES)[number];

/** `direct`: the paywall opened with no entry tap before it (deep link, push, typed URL). */
export type GoGoPassPaywallSurface = GoGoPassEntrySurface | "direct";

/** The two inline upsell moments; only these can be dismissed. */
export type GoGoPassUpsellSurface = "withdraw_fee" | "quest_award";

export type GoGoPassAnalyticsPeriod = "monthly" | "annual";

/** RevenueCat store classified by the app; `unknown` when the status gave none. */
export type GoGoPassAnalyticsStore =
  | "app_store"
  | "play_store"
  | "web"
  | "promotional"
  | "other"
  | "unknown";

export interface GoGoPassEntryProps {
  surface: GoGoPassEntrySurface;
}

/**
 * `platform` (ios/android/web) is not repeated here: the client bus stamps it
 * on every event as a global super property.
 */
export interface GoGoPassPaywallViewedProps {
  surface: GoGoPassPaywallSurface;
  /** The store says this member may start a free trial on the preselected plan. */
  trial_eligible: boolean;
  /** The personal value card (real 90-day history) was on screen. */
  value_card_shown: boolean;
}

export interface GoGoPassPeriodToggledProps {
  period: GoGoPassAnalyticsPeriod;
}

export interface GoGoPassPurchaseStartedProps {
  period: GoGoPassAnalyticsPeriod;
  /** The purchase starts a free trial. */
  trial: boolean;
}

export type GoGoPassPurchaseResultOutcome =
  | "active"
  | "pending"
  | "cancelled"
  | "error";

export interface GoGoPassPurchaseResultProps {
  outcome: GoGoPassPurchaseResultOutcome;
  error_code?: string;
}

export type GoGoPassRestoreResultOutcome = "restored" | "not_found" | "error";

export interface GoGoPassRestoreResultProps {
  outcome: GoGoPassRestoreResultOutcome;
  error_code?: string;
}

export interface GoGoPassManageOpenedProps {
  store: GoGoPassAnalyticsStore;
}

export type GoGoPassPlanChangeResultOutcome =
  | "changed"
  | "scheduled"
  | "confirming"
  | "cancelled"
  | "pending"
  | "error";

export interface GoGoPassPlanChangeResultProps {
  from: GoGoPassAnalyticsPeriod;
  to: GoGoPassAnalyticsPeriod;
  outcome: GoGoPassPlanChangeResultOutcome;
  error_code?: string;
}

export interface GoGoPassPrecancelChoiceProps {
  choice: "keep" | "continue";
}

export interface GoGoPassUpsellDismissedProps {
  surface: GoGoPassUpsellSurface;
}

/** Server: one membership state transition from the entitlement projection. */
export interface GoGoPassStateChangedProps {
  from: string;
  to: string;
  period_type?: "trial" | "intro" | "normal";
  /** Allowlisted store product id (not personal data). */
  product?: string;
  store?: GoGoPassAnalyticsStore;
}

/** Server: one benefit spent. `amount_bucket` is a band, never exact baht or points. */
export interface GoGoPassBenefitRedeemedProps {
  benefit: "withdraw_waiver" | "quest_boost" | "rating_boost";
  amount_bucket?: string;
}

/** Client events with a live producer in apps/app (lifecycle `active`). */
export const GOGOPASS_CLIENT_EVENTS = [
  "gogopass_entry_viewed",
  "gogopass_entry_tapped",
  "gogopass_paywall_viewed",
  "gogopass_period_toggled",
  "gogopass_purchase_started",
  "gogopass_purchase_result",
  "gogopass_restore_result",
  "gogopass_manage_opened",
  "gogopass_plan_change_result",
  "gogopass_upsell_dismissed",
] as const satisfies readonly EventName[];

/**
 * Catalogued ahead of a producer (lifecycle `planned`, refused at emit):
 *  - `gogopass_precancel_choice`: the optional pre-cancel screen is not built.
 *  - `gogopass_state_changed` / `gogopass_benefit_redeemed`: server events for
 *    the entitlement projection and the benefit redemption paths. In the PR
 *    that wires an emit, remove the event from this list and add it to
 *    `ACTIVE_EVENTS` (metadata.ts) and `SERVER_EMITTER_COVERAGE`
 *    (schema-contract.test.ts).
 */
export const GOGOPASS_PLANNED_EVENTS = [
  "gogopass_precancel_choice",
  "gogopass_state_changed",
  "gogopass_benefit_redeemed",
] as const satisfies readonly EventName[];
