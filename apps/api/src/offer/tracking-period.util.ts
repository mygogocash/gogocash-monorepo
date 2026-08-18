/**
 * Cashback tracking-period resolution — the single source of truth for the
 * customer-facing "Tracking within N day / Confirm within N day" windows.
 *
 * Each window resolves INDEPENDENTLY, so an admin can pin one by hand while the
 * other keeps following the partner feed.
 *
 * Modes (default 'auto' for both):
 * - auto:   the window mirrors its partner-feed counterpart, refreshed on every
 *           feed sync. `tracking_days` <- validation_terms,
 *           `confirm_days` <- payment_terms. Per the product owner these are the
 *           same facts as the customer-facing Tracking / Confirm windows, just
 *           worded for customers; an earlier revision of this file treated
 *           payment_terms as payout timing and drove `confirm_days` from
 *           validation_terms instead. Changing this mapping moves a
 *           customer-facing promise AND the activation-receipt retention window
 *           below, which is deliberate: retention must cover whatever window the
 *           customer was promised.
 * - manual: admin-entered day count from the Brands panel, for that window only.
 *
 * `tracking_mode` / `confirm_mode` are per-window. Both fall back to the legacy
 * shared `tracking_period_mode` when absent, so every offer written before the
 * split keeps resolving exactly as its single switch said.
 *
 * Day counts are only trusted when they are integers in [1, 365]; anything
 * else (0 means "unset" on partner feeds, like commission_store) falls back
 * to the defaults.
 */

import { BadRequestException } from '@nestjs/common';

export const DEFAULT_TRACKING_DAYS = 30;
export const DEFAULT_CONFIRM_DAYS = 30;
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

const MIN_TRACKING_PERIOD_DAYS = 1;
const MAX_TRACKING_PERIOD_DAYS = 365;

/**
 * Admin-supplied day count from a write path (create or update). Absent/blank
 * means "not supplied" -> undefined, so the schema default applies. Anything
 * supplied but outside [1, 365] or non-integer is a 400: an admin who typed a
 * number must never be told the save succeeded while their value was quietly
 * swapped for a default.
 *
 * Shared by the admin update controller and admin offer creation so the two
 * write paths cannot drift apart on what counts as a valid window.
 */
export function coerceOptionalDayCount(
  value: unknown,
  label: string,
): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') {
    const normalized = value.trim();
    if (!normalized || normalized === 'undefined') return undefined;
    value = Number(normalized);
  }
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < MIN_TRACKING_PERIOD_DAYS ||
    value > MAX_TRACKING_PERIOD_DAYS
  ) {
    throw new BadRequestException(
      `Invalid ${label}: expected a whole number of days between ${MIN_TRACKING_PERIOD_DAYS} and ${MAX_TRACKING_PERIOD_DAYS}`,
    );
  }
  return value;
}

/**
 * Flow shape of the customer strip: 'three_step' renders Purchase → Tracking →
 * Confirm; 'two_step' collapses the last two into a combined "Tracking and
 * confirm" step. Editable per-step subtitles default to the copy below.
 */
const DEFAULT_FLOW_TYPE = 'three_step';
const DEFAULT_TRACKING_SUBTITLE = 'from the following month';
const DEFAULT_CONFIRM_SUBTITLE = 'after validation';

export type TrackingPeriodSource = 'partner' | 'manual' | 'default';

export type TrackingPeriodFlowType = 'three_step' | 'two_step';

export type ResolvedTrackingPeriod = {
  tracking_days: number;
  confirm_days: number;
  /**
   * Combined provenance, kept for existing consumers: 'manual' when EITHER
   * window is admin-pinned, otherwise 'partner' when either came from the feed.
   * Prefer the per-window fields below — a single value cannot describe two
   * independently resolved windows.
   */
  source: TrackingPeriodSource;
  tracking_source: TrackingPeriodSource;
  confirm_source: TrackingPeriodSource;
  flow_type: TrackingPeriodFlowType;
  tracking_subtitle: string;
  confirm_subtitle: string;
};

export type TrackingPeriodFields = {
  /** Legacy shared switch; the per-window modes below take precedence. */
  tracking_period_mode?: string;
  tracking_mode?: string;
  confirm_mode?: string;
  tracking_days?: number;
  confirm_days?: number;
  validation_terms?: number;
  payment_terms?: number;
  flow_type?: string;
  tracking_subtitle?: string;
  confirm_subtitle?: string;
};

function isValidDayCount(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_TRACKING_PERIOD_DAYS &&
    value <= MAX_TRACKING_PERIOD_DAYS
  );
}

function resolveFlowType(value: unknown): TrackingPeriodFlowType {
  return value === 'two_step' ? 'two_step' : DEFAULT_FLOW_TYPE;
}

/** Stored trimmed non-empty subtitle wins; anything else is the default copy. */
function resolveSubtitle(value: unknown, fallback: string): string {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed) return trimmed;
  }
  return fallback;
}

export function resolveTrackingPeriod(
  offer: TrackingPeriodFields,
): ResolvedTrackingPeriod {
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

  const tracking = resolveWindow({
    mode: offer.tracking_mode ?? offer.tracking_period_mode,
    manualDays: offer.tracking_days,
    partnerDays: offer.validation_terms,
    fallback: DEFAULT_TRACKING_DAYS,
  });
  const confirm = resolveWindow({
    mode: offer.confirm_mode ?? offer.tracking_period_mode,
    manualDays: offer.confirm_days,
    partnerDays: offer.payment_terms,
    fallback: DEFAULT_CONFIRM_DAYS,
  });

  return {
    tracking_days: tracking.days,
    confirm_days: confirm.days,
    source: combineSources(tracking.source, confirm.source),
    tracking_source: tracking.source,
    confirm_source: confirm.source,
    ...flowFields,
  };
}

/**
 * One window. `manual` trusts the admin value; `auto` mirrors the partner field.
 * Either way an untrustworthy number (non-integer, out of range, or 0 — which
 * means "unset" on partner feeds) falls back to the platform default rather than
 * showing a customer a window nobody chose.
 */
function resolveWindow(input: {
  mode?: string;
  manualDays?: number;
  partnerDays?: number;
  fallback: number;
}): { days: number; source: TrackingPeriodSource } {
  if (input.mode === 'manual') {
    return isValidDayCount(input.manualDays)
      ? { days: input.manualDays, source: 'manual' }
      : { days: input.fallback, source: 'default' };
  }
  return isValidDayCount(input.partnerDays)
    ? { days: input.partnerDays, source: 'partner' }
    : { days: input.fallback, source: 'default' };
}

/**
 * Collapse two window provenances into the legacy single `source`. 'manual'
 * outranks 'partner' outranks 'default', so the combined value never
 * under-reports that a human pinned one of the windows.
 */
function combineSources(
  a: TrackingPeriodSource,
  b: TrackingPeriodSource,
): TrackingPeriodSource {
  if (a === 'manual' || b === 'manual') return 'manual';
  if (a === 'partner' || b === 'partner') return 'partner';
  return 'default';
}

/**
 * Manual activation receipts must remain available for every postback that can
 * arrive inside the customer-facing Tracking -> Confirm promise. Keeping the
 * full sequential window avoids quarantining a late-but-valid conversion while
 * retaining a finite TTL for the user-linked click URL.
 */
export function resolveManualActivationRetentionMs(
  offer: TrackingPeriodFields,
): number {
  const period = resolveTrackingPeriod(offer);
  const retentionDays =
    period.flow_type === 'two_step'
      ? period.confirm_days
      : period.tracking_days + period.confirm_days;
  return retentionDays * MILLISECONDS_PER_DAY;
}
