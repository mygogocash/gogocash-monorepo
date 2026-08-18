/**
 * Admin-side ADVISORY preview of the cashback tracking period.
 *
 * The customer-facing truth is resolved by the API
 * (apps/api/src/offer/tracking-period.util.ts — resolveTrackingPeriod) and
 * served as `tracking_period` on GET /offer/:id. This file is a deliberately
 * tiny mirror (same 30/30 defaults, same 1–365 validity rule, same
 * three_step/two_step flow + subtitle defaults) used ONLY for the read-mode
 * preview inside the Brands form; keep the two in sync.
 *
 * Mirrors the API's per-window rules: each window resolves independently,
 * `tracking_days` <- validation_terms and `confirm_days` <- payment_terms, with
 * `tracking_mode` / `confirm_mode` falling back to the legacy shared
 * `tracking_period_mode`. If this file and the API ever disagree, the admin shows
 * a number the customer will not see — which is the whole reason it is a mirror
 * and not a second opinion.
 */

export const DEFAULT_TRACKING_DAYS = 30;
export const DEFAULT_CONFIRM_DAYS = 30;
export const MIN_TRACKING_PERIOD_DAYS = 1;
export const MAX_TRACKING_PERIOD_DAYS = 365;

export const DEFAULT_FLOW_TYPE = "three_step";
export const DEFAULT_TRACKING_SUBTITLE = "from the following month";
export const DEFAULT_CONFIRM_SUBTITLE = "after validation";

export type TrackingPeriodSource = "partner" | "manual" | "default";

export type TrackingPeriodFlowType = "three_step" | "two_step";

export type TrackingPeriodPreview = {
  tracking_days: number;
  confirm_days: number;
  /** Combined: 'manual' if either window is pinned, else 'partner' if either is fed. */
  source: TrackingPeriodSource;
  tracking_source: TrackingPeriodSource;
  confirm_source: TrackingPeriodSource;
  flow_type: TrackingPeriodFlowType;
  tracking_subtitle: string;
  confirm_subtitle: string;
};

export type TrackingPeriodOfferFields = {
  /** Legacy shared switch; the per-window modes below take precedence. */
  tracking_period_mode?: string | null;
  tracking_mode?: string | null;
  confirm_mode?: string | null;
  tracking_days?: number | null;
  confirm_days?: number | null;
  validation_terms?: number | null;
  payment_terms?: number | null;
  flow_type?: string | null;
  tracking_subtitle?: string | null;
  confirm_subtitle?: string | null;
};

export function isValidTrackingDayCount(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= MIN_TRACKING_PERIOD_DAYS &&
    value <= MAX_TRACKING_PERIOD_DAYS
  );
}

/**
 * Normalize the manual editor into the API's existing two-number contract.
 *
 * The customer two-step flow consumes `confirm_days` as its one combined
 * window. A valid hidden `tracking_days` value is retained for a later switch
 * back to three-step; a newly created two-step offer mirrors the combined
 * value into that hidden field so both API day-count invariants remain valid.
 */
export function resolveManualTrackingPeriodDays(fields: {
  flow_type: TrackingPeriodFlowType;
  tracking_days: number | null | undefined;
  confirm_days: number | null | undefined;
}): { tracking_days: number; confirm_days: number } | null {
  if (!isValidTrackingDayCount(fields.confirm_days)) {
    return null;
  }
  if (fields.flow_type === "two_step") {
    return {
      tracking_days: isValidTrackingDayCount(fields.tracking_days)
        ? fields.tracking_days
        : fields.confirm_days,
      confirm_days: fields.confirm_days,
    };
  }
  if (!isValidTrackingDayCount(fields.tracking_days)) {
    return null;
  }
  return {
    tracking_days: fields.tracking_days,
    confirm_days: fields.confirm_days,
  };
}

function resolveFlowType(value: unknown): TrackingPeriodFlowType {
  return value === "two_step" ? "two_step" : DEFAULT_FLOW_TYPE;
}

/** Stored trimmed non-empty subtitle wins; anything else is the default copy. */
function resolveSubtitle(value: unknown, fallback: string): string {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed) return trimmed;
  }
  return fallback;
}

export function resolveTrackingPeriodPreview(
  offer: TrackingPeriodOfferFields,
  // The /brands/[id] route loads offers via the public detail endpoint, which
  // strips raw validation_terms but attaches the API-derived tracking_period —
  // use it so the auto preview still shows the true partner window there.
  derivedFallback?: {
    tracking_days: number;
    confirm_days: number;
    source: string;
    tracking_source?: string;
    confirm_source?: string;
  } | null,
): TrackingPeriodPreview {
  const flowFields = {
    flow_type: resolveFlowType(offer.flow_type),
    tracking_subtitle: resolveSubtitle(
      offer.tracking_subtitle,
      DEFAULT_TRACKING_SUBTITLE,
    ),
    confirm_subtitle: resolveSubtitle(
      offer.confirm_subtitle,
      DEFAULT_CONFIRM_SUBTITLE,
    ),
  };

  const tracking = resolvePreviewWindow({
    mode: offer.tracking_mode ?? offer.tracking_period_mode,
    manualDays: offer.tracking_days,
    partnerDays: offer.validation_terms,
    derivedDays: derivedFallback?.tracking_days,
    derivedIsPartner:
      (derivedFallback?.tracking_source ?? derivedFallback?.source) ===
      "partner",
    fallback: DEFAULT_TRACKING_DAYS,
  });
  const confirm = resolvePreviewWindow({
    mode: offer.confirm_mode ?? offer.tracking_period_mode,
    manualDays: offer.confirm_days,
    partnerDays: offer.payment_terms,
    derivedDays: derivedFallback?.confirm_days,
    derivedIsPartner:
      (derivedFallback?.confirm_source ?? derivedFallback?.source) ===
      "partner",
    fallback: DEFAULT_CONFIRM_DAYS,
  });

  return {
    tracking_days: tracking.days,
    confirm_days: confirm.days,
    source: combinePreviewSources(tracking.source, confirm.source),
    tracking_source: tracking.source,
    confirm_source: confirm.source,
    ...flowFields,
  };
}

/**
 * One window. In `auto` the raw partner field wins; the API-derived value is the
 * fallback for routes whose payload strips the raw terms (see `derivedFallback`
 * above), and is only trusted when the API said that window came from the feed.
 */
function resolvePreviewWindow(input: {
  mode?: string | null;
  manualDays?: number | null;
  partnerDays?: number | null;
  derivedDays?: number | null;
  derivedIsPartner: boolean;
  fallback: number;
}): { days: number; source: TrackingPeriodSource } {
  if (input.mode === "manual") {
    return isValidTrackingDayCount(input.manualDays)
      ? { days: input.manualDays, source: "manual" }
      : { days: input.fallback, source: "default" };
  }
  if (isValidTrackingDayCount(input.partnerDays)) {
    return { days: input.partnerDays, source: "partner" };
  }
  if (input.derivedIsPartner && isValidTrackingDayCount(input.derivedDays)) {
    return { days: input.derivedDays, source: "partner" };
  }
  return { days: input.fallback, source: "default" };
}

function combinePreviewSources(
  a: TrackingPeriodSource,
  b: TrackingPeriodSource,
): TrackingPeriodSource {
  if (a === "manual" || b === "manual") return "manual";
  if (a === "partner" || b === "partner") return "partner";
  return "default";
}

/** Customer copy parity: the app renders exactly `within ${n} day`. */
export function formatTrackingDays(days: number): string {
  return `within ${days} day`;
}
