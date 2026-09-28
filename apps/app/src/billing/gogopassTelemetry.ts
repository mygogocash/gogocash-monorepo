import type {
  GoGoPassAnalyticsPeriod,
  GoGoPassAnalyticsStore,
  GoGoPassEntrySurface,
  GoGoPassPaywallSurface,
  GoGoPassPlanChangeResultProps,
  GoGoPassPurchaseResultProps,
  GoGoPassRestoreResultProps,
  GoGoPassUpsellSurface,
} from "@gogocash/analytics-schema";
import { normalizeGoGoPassStore } from "@gogocash/contracts";

import { trackClientEvent } from "@mobile/analytics/bus";

/**
 * GoGoPass analytics map (GoGoPass brief section 8, slice B5).
 *
 * The only place the app turns its billing answers into `gogopass_*` events.
 * Every payload is closed: a surface, a period, an outcome and a closed error
 * code. Never a price, product id, RevenueCat app user id, transaction id,
 * receipt or store message. The bus applies PDPA consent (product_analytics)
 * and stamps `platform`, so neither is decided here.
 *
 * Client outcomes are funnel signals only; revenue and churn come from the
 * server's `gogopass_state_changed`.
 */

/** A closed client error code (`GoGoPassUiErrorCode` and friends), never a message. */
type ErrorCode = string | null | undefined;

// ---------------------------------------------------------------------------
// Entry attribution
// ---------------------------------------------------------------------------

/** An entry tap attributes a paywall view only if the paywall opens soon after. */
const ENTRY_ATTRIBUTION_TTL_MS = 10 * 60_000;

let pendingEntry: { readonly surface: GoGoPassEntrySurface; readonly at: number } | null =
  null;

/** The entry that led to the paywall now opening, or `direct`. Pure: never clears. */
export function peekGoGoPassEntrySurface(now: number = Date.now()): GoGoPassPaywallSurface {
  if (!pendingEntry) return "direct";
  const age = now - pendingEntry.at;
  return age >= 0 && age <= ENTRY_ATTRIBUTION_TTL_MS ? pendingEntry.surface : "direct";
}

/** The paywall consumed the attribution (or left): a later deep link is `direct`. */
export function clearGoGoPassEntrySurface(): void {
  pendingEntry = null;
}

export function trackGoGoPassEntryViewed(surface: GoGoPassEntrySurface): void {
  trackClientEvent("gogopass_entry_viewed", { surface });
}

export function trackGoGoPassEntryTapped(
  surface: GoGoPassEntrySurface,
  now: number = Date.now(),
): void {
  pendingEntry = { surface, at: now };
  trackClientEvent("gogopass_entry_tapped", { surface });
}

/** What the upsell rows report (slice B4's `GoGoPassUpsellEvent`). */
export function trackGoGoPassUpsellEvent(
  event: { readonly surface: GoGoPassUpsellSurface; readonly type: "dismissed" | "opened" | "shown" },
  now: number = Date.now(),
): void {
  if (event.type === "shown") trackGoGoPassEntryViewed(event.surface);
  else if (event.type === "opened") trackGoGoPassEntryTapped(event.surface, now);
  else trackClientEvent("gogopass_upsell_dismissed", { surface: event.surface });
}

// ---------------------------------------------------------------------------
// Paywall
// ---------------------------------------------------------------------------

export function trackGoGoPassPaywallViewed(input: {
  readonly surface: GoGoPassPaywallSurface;
  readonly trialEligible: boolean;
  readonly valueCardShown: boolean;
}): void {
  trackClientEvent("gogopass_paywall_viewed", {
    surface: input.surface,
    trial_eligible: input.trialEligible,
    value_card_shown: input.valueCardShown,
  });
}

export function trackGoGoPassPeriodToggled(period: GoGoPassAnalyticsPeriod): void {
  trackClientEvent("gogopass_period_toggled", { period });
}

export function trackGoGoPassPurchaseStarted(input: {
  readonly period: GoGoPassAnalyticsPeriod;
  readonly trial: boolean;
}): void {
  trackClientEvent("gogopass_purchase_started", {
    period: input.period,
    trial: input.trial,
  });
}

// ---------------------------------------------------------------------------
// Outcomes
// ---------------------------------------------------------------------------

/** The store took the order but the entitlement is not confirmed yet. */
function isPendingCode(code: ErrorCode): boolean {
  return code === "payment_pending" || code === "entitlement_pending";
}

function withCode<T extends object>(props: T, code: ErrorCode): T & { error_code?: string } {
  return code ? { ...props, error_code: code } : props;
}

export function trackGoGoPassPurchaseResult(
  outcome: "active" | "already_active" | "cancelled" | "error",
  errorCode: ErrorCode,
): void {
  let props: GoGoPassPurchaseResultProps;
  if (outcome === "active") props = { outcome: "active" };
  else if (outcome === "already_active") props = { outcome: "active", error_code: "already_active" };
  else if (outcome === "cancelled") props = { outcome: "cancelled" };
  else props = withCode({ outcome: isPendingCode(errorCode) ? "pending" : "error" }, errorCode);
  trackClientEvent("gogopass_purchase_result", props);
}

/**
 * `entitlement_pending` after a restore means the store had nothing active
 * for this account: the paywall shows "No active GoGoPass purchase was found".
 */
export function trackGoGoPassRestoreResult(restored: boolean, errorCode: ErrorCode): void {
  const props: GoGoPassRestoreResultProps = restored
    ? { outcome: "restored" }
    : withCode(
        { outcome: errorCode === "entitlement_pending" ? "not_found" : "error" },
        errorCode,
      );
  trackClientEvent("gogopass_restore_result", props);
}

export function trackGoGoPassPlanChangeResult(input: {
  readonly to: GoGoPassAnalyticsPeriod;
  readonly outcome: "cancelled" | "changed" | "confirming" | "error" | "scheduled";
  readonly code: ErrorCode;
}): void {
  // One tier with two periods: a change to one always comes from the other.
  const from: GoGoPassAnalyticsPeriod = input.to === "annual" ? "monthly" : "annual";
  const props: GoGoPassPlanChangeResultProps =
    input.outcome === "error"
      ? withCode(
          { from, to: input.to, outcome: isPendingCode(input.code) ? "pending" : "error" },
          input.code,
        )
      : { from, to: input.to, outcome: input.outcome };
  trackClientEvent("gogopass_plan_change_result", props);
}

/** `store` is the raw RevenueCat id from the status response. */
export function trackGoGoPassManageOpened(store: string | null | undefined): void {
  const classified: GoGoPassAnalyticsStore = normalizeGoGoPassStore(store) ?? "unknown";
  trackClientEvent("gogopass_manage_opened", { store: classified });
}
