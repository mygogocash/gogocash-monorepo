/**
 * Suggested main link per brand and country (#2879, phase 1: suggest only).
 *
 * Pure and read-only: it never changes which link customers get. The admin
 * switches with "Make main link", which is saved and logged as before.
 *
 * Owner rule (26 Sep 2026): best = the partner's main rate; when two rates are
 * within 0.1 point, the shorter total approval (tracking + confirm days) wins.
 *
 * No "main rate" field exists yet, so the rate used here is each link's Max %
 * (`commission_store`, the "Highest rate" the brand page already shows). It can
 * include category or boosted rates, and partners report it in different units,
 * which is why the page says so and marks mixed-partner comparisons.
 *
 * A link can be suggested only when customers could be sent through it today
 * and an admin has signed off on it: live in that country (which already rules
 * out `cashback_allowed: false`, #2874), "Partner allows cashback" answered Yes
 * (#3112: a missing or null answer is left out, although serving still treats
 * it as allowed), a member rate (`commission_store` above 0, the headline the
 * member-rate rule reads), taps below the mint circuit threshold, and not
 * reported missing by the partner at the last rate check.
 *
 * "Brand" here is the Brand record (the brand page's grouping), because the
 * suggestion sits next to the main-link pick stored on that record.
 */
import { BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD } from 'src/involve/brand-mint-circuit';
import { isCashbackAllowedAnswered } from 'src/offer/cashback-allowed';

import type { ProgrammeView } from './brand-page.util';

/** Rates this close (in percentage points) are a close call. */
export const CLOSE_CALL_POINTS = 0.1;
/** Float slack so 0.3 - 0.2 still counts as within 0.1. */
const EPSILON = 1e-9;

/**
 * The link's "Partner allows cashback" answer and its latest rate-check and
 * tap-failure fields, as stored on the offer.
 */
export type LinkHealth = {
  /** `true`/`false` once an admin answered; `null` or absent when not (#3112). */
  cashback_allowed?: unknown;
  partner_last_synced_at?: Date | string | null;
  partner_last_sync_state?: string | null;
  partner_last_sync_error?: string | null;
  consecutive_mint_failures?: number | null;
  mint_circuit_last_failure_at?: Date | string | null;
};

/**
 * Offer fields `LinkHealth` reads beyond the brand page's own projection
 * (which already carries `cashback_allowed`); loaded for the brand page only.
 */
export const LINK_HEALTH_FIELDS = [
  'partner_last_synced_at',
  'partner_last_sync_state',
  'partner_last_sync_error',
  'consecutive_mint_failures',
  'mint_circuit_last_failure_at',
].join(' ');

export type ExcludedReason =
  | 'cashback_not_allowed'
  | 'not_live'
  | 'cashback_unanswered'
  | 'no_member_rate'
  | 'taps_failing'
  | 'partner_not_listing';

export type CandidateWarning =
  'rate_check_failed' | 'rate_never_checked' | 'recent_tap_failures';

export type SuggestionReason =
  | 'highest_rate'
  | 'close_call_shorter_approval'
  | 'tie'
  | 'only_eligible_link'
  | 'no_eligible_link';

export type SuggestionCandidate = {
  offer_id: string;
  name: string;
  partner: string;
  source: string;
  rate: number | null;
  total_approval_days: number;
  approval_is_default: boolean;
  eligible: boolean;
  excluded_reason: ExcludedReason | null;
  warnings: CandidateWarning[];
  last_rate_check: {
    state: 'never' | 'succeeded' | 'failed';
    error: string | null;
    /** `partner_last_synced_at`: the last successful check (#2881). */
    last_success_at: string | null;
  };
  /** Failed taps in a row (Involve mint), 0 when none are recorded. */
  recent_tap_failures: number;
  last_tap_failure_at: string | null;
};

export type LinkSuggestion = {
  country: string;
  suggested_offer_id: string | null;
  current_main_offer_id: string | null;
  matches_main: boolean;
  reason: SuggestionReason;
  /** False when the eligible links come from different partners. */
  rates_comparable: boolean;
  /** Suggested first, then the other eligible links, then the left-out ones. */
  candidates: SuggestionCandidate[];
};

function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const t = new Date(value).getTime();
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

function checkState(
  health: LinkHealth,
): SuggestionCandidate['last_rate_check']['state'] {
  const s = health.partner_last_sync_state;
  return s === 'succeeded' || s === 'failed' ? s : 'never';
}

function candidate(
  link: ProgrammeView,
  health: LinkHealth,
): SuggestionCandidate {
  const state = checkState(health);
  const error = health.partner_last_sync_error ?? null;
  const failures = Math.max(0, Number(health.consecutive_mint_failures) || 0);

  let excluded: ExcludedReason | null = null;
  // The partner's terms (#2874) before the Live switch: KOL 5030 never wins.
  if (link.state === 'cashback_not_allowed') excluded = 'cashback_not_allowed';
  else if (link.state !== 'live') excluded = 'not_live';
  // #3112: only a link an admin answered Yes for. `false` is caught above.
  else if (!isCashbackAllowedAnswered(health.cashback_allowed))
    excluded = 'cashback_unanswered';
  // `highest_rate` is `commission_store` above 0: the member rate customers
  // see. Without it the app falls back to the partner's full rate.
  else if (link.highest_rate == null) excluded = 'no_member_rate';
  else if (failures >= BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD)
    excluded = 'taps_failing';
  else if (
    state === 'failed' &&
    error === 'provider_no_confirmed_commercial_data'
  )
    excluded = 'partner_not_listing';

  const warnings: CandidateWarning[] = [];
  if (!excluded) {
    if (state === 'failed') warnings.push('rate_check_failed');
    if (state === 'never') warnings.push('rate_never_checked');
    if (failures > 0) warnings.push('recent_tap_failures');
  }

  return {
    offer_id: link.offer_id,
    name: link.name,
    partner: link.partner,
    source: link.source,
    rate: link.highest_rate,
    total_approval_days: link.total_approval_days,
    approval_is_default: link.approval_is_default,
    eligible: excluded === null,
    excluded_reason: excluded,
    warnings,
    last_rate_check: {
      state,
      error,
      last_success_at: iso(health.partner_last_synced_at),
    },
    recent_tap_failures: failures,
    last_tap_failure_at: iso(health.mint_circuit_last_failure_at),
  };
}

const byName = (a: SuggestionCandidate, b: SuggestionCandidate) =>
  a.name.localeCompare(b.name) || a.offer_id.localeCompare(b.offer_id);

const byRate = (a: SuggestionCandidate, b: SuggestionCandidate) =>
  (b.rate ?? 0) - (a.rate ?? 0) ||
  a.total_approval_days - b.total_approval_days ||
  byName(a, b);

const byApproval = (a: SuggestionCandidate, b: SuggestionCandidate) =>
  a.total_approval_days - b.total_approval_days ||
  (b.rate ?? 0) - (a.rate ?? 0) ||
  byName(a, b);

export function suggestMainLink(input: {
  country: string;
  links: readonly ProgrammeView[];
  currentMainId: string | null;
  healthOf: (offerId: string) => LinkHealth;
}): LinkSuggestion {
  const all = input.links.map((l) => candidate(l, input.healthOf(l.offer_id)));
  const eligible = all.filter((c) => c.eligible).sort(byRate);
  const excluded = all.filter((c) => !c.eligible).sort(byName);

  let winner: SuggestionCandidate | null = null;
  let reason: SuggestionReason = 'no_eligible_link';
  if (eligible.length === 1) {
    winner = eligible[0];
    reason = 'only_eligible_link';
  } else if (eligible.length > 1) {
    const top = eligible[0].rate ?? 0;
    const close = eligible
      .filter((c) => (c.rate ?? 0) >= top - CLOSE_CALL_POINTS - EPSILON)
      .sort(byApproval);
    const best = close[0];
    winner = best;
    const rate = best.rate ?? 0;
    const sameRate = close
      .slice(1)
      .filter((o) => Math.abs((o.rate ?? 0) - rate) <= EPSILON);
    if (rate < top - EPSILON) {
      // A lower rate won on approval days.
      reason = 'close_call_shorter_approval';
    } else if (
      sameRate.some((o) => o.total_approval_days === best.total_approval_days)
    ) {
      reason = 'tie';
    } else {
      reason = sameRate.length ? 'close_call_shorter_approval' : 'highest_rate';
    }
  }

  const rest = eligible.filter((c) => c !== winner);
  return {
    country: input.country,
    suggested_offer_id: winner?.offer_id ?? null,
    current_main_offer_id: input.currentMainId,
    matches_main: !!winner && winner.offer_id === input.currentMainId,
    reason,
    rates_comparable: new Set(eligible.map((c) => c.source)).size <= 1,
    candidates: [...(winner ? [winner] : []), ...rest, ...excluded],
  };
}
