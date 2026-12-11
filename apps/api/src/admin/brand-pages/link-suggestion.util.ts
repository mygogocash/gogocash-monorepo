/**
 * Suggested main link per brand and country (#2879, phase 1: suggest only).
 *
 * Pure and read-only: it never changes which link customers get. The admin
 * switches with "Make main link", which is saved and logged as before. Where
 * nobody has chosen, the system applies the same rule by itself
 * (`autoPickMainLink`, #3883), behind MAIN_LINK_AUTO_PICK_ENABLED.
 *
 * Owner rule (26 Sep 2026): best = the partner's main rate; when two rates are
 * within 0.1 point, the shorter total approval (tracking + confirm days) wins.
 *
 * No "main rate" field exists yet (#2879 S2), so the rate used here is the
 * member rate the app shows (#3129, `memberCashbackRate`): `commission_store`
 * above 0, else the best product-type row. It can still include category or
 * boosted rates.
 *
 * A link can be suggested only when customers could be sent through it today
 * and an admin has signed off on it: live in that country (which already rules
 * out `cashback_allowed: false`, #2874), "Partner allows cashback" answered Yes
 * (#3112: a missing or null answer is left out, although serving still treats
 * it as allowed), a member rate the app shows, the mint circuit not currently
 * open (below the failure threshold or past its 6-hour cooldown), and not
 * reported missing by the partner at the last rate check.
 *
 * Rates are ranked only when they can be compared: every usable link from one
 * partner, each with a single percent. Partners report rates in different units
 * (#2879), and a fixed amount has no percent. Otherwise nothing is suggested
 * (`rates_not_comparable`), so an automatic pick (#3883) can never switch on
 * such a comparison.
 *
 * "Brand" here is the Brand record (the brand page's grouping), because the
 * suggestion sits next to the main-link pick stored on that record.
 */
import { brandMintCircuitIsOpen } from 'src/involve/brand-mint-circuit';
import { isCashbackAllowedAnswered } from 'src/offer/cashback-allowed';
import {
  memberCashbackPercent,
  memberCashbackRate,
} from 'src/offer/member-cashback-rate';
import { parsePartnerProgrammeName } from 'src/offer/offer-display-name';

import type { ProgrammeState, ProgrammeView } from './brand-page.util';
import { countryName } from './program-order.util';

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
  /**
   * The member-rate fields the app reads (#3129). The brand page's projection
   * carries `commission_store`; `product_type` comes with LINK_HEALTH_FIELDS.
   */
  commission_store?: unknown;
  product_type?: unknown;
  partner_last_synced_at?: Date | string | null;
  partner_last_sync_state?: string | null;
  partner_last_sync_error?: string | null;
  consecutive_mint_failures?: number | null;
  mint_circuit_last_failure_at?: Date | string | null;
  /**
   * #3883: the partner and display names, read by the auto-pick to tell a
   * sub-programme (KOL, Bonus, Non-deeplinkable). In the brand page's
   * projection already.
   */
  offer_name?: unknown;
  offer_name_display?: unknown;
};

/**
 * Offer fields `LinkHealth` reads beyond the brand page's own projection
 * (which already carries `cashback_allowed`, `commission_store` and, since
 * #4537, `consecutive_mint_failures`). Loaded for the brand page only, never
 * for the Brands list. `product_type` holds the member-rate rows (#3129); the
 * response never carries them.
 */
export const LINK_HEALTH_FIELDS = [
  'partner_last_synced_at',
  'partner_last_sync_state',
  'partner_last_sync_error',
  'mint_circuit_last_failure_at',
  'product_type',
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
  | 'no_eligible_link'
  | 'rates_not_comparable';

export type SuggestionCandidate = {
  offer_id: string;
  name: string;
  partner: string;
  source: string;
  /**
   * The member rate as a percent, for ranking (#3129). Null when the link has
   * no member rate, or it is a fixed amount, which has no single percent.
   */
  rate: number | null;
  /** The member rate exactly as the app shows it ("6.66%", "USD 6.37"), or null. */
  member_rate: string | null;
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
  /**
   * False when the eligible links cannot be ranked: several partners, or a link
   * with no single percent (a fixed amount). Then nothing is suggested.
   */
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
  now: Date,
): SuggestionCandidate {
  const state = checkState(health);
  const error = health.partner_last_sync_error ?? null;
  const failures = Math.max(0, Number(health.consecutive_mint_failures) || 0);
  // The member rate the app shows (#3129): the figure customers see.
  const shown = memberCashbackRate(health);

  let excluded: ExcludedReason | null = null;
  // The partner's terms (#2874) before the Live switch: KOL 5030 never wins.
  if (link.state === 'cashback_not_allowed') excluded = 'cashback_not_allowed';
  else if (link.state !== 'live') excluded = 'not_live';
  // #3112: only a link an admin answered Yes for. `false` is caught above.
  else if (!isCashbackAllowedAnswered(health.cashback_allowed))
    excluded = 'cashback_unanswered';
  // The gate follows the member rate the app shows (#3129). With none, the app
  // shows no figure at all, so the link is left out.
  else if (shown == null) excluded = 'no_member_rate';
  // Match `storedPickBrokenReason` and `brand-page.util.ts` (#4537/#3883):
  // once the 6-hour mint-circuit cooldown expires, a live link is half-open
  // and eligible again until a trial mint succeeds or fails.
  else if (brandMintCircuitIsOpen(health, now)) excluded = 'taps_failing';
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
    rate: memberCashbackPercent(health),
    member_rate: shown,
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
  /** Clock for checking the 6-hour mint-circuit cooldown. */
  now?: Date;
}): LinkSuggestion {
  const now = input.now ?? new Date();
  const all = input.links.map((l) =>
    candidate(l, input.healthOf(l.offer_id), now),
  );
  const eligible = all.filter((c) => c.eligible).sort(byRate);
  const excluded = all.filter((c) => !c.eligible).sort(byName);
  // Rates rank only when they can be compared: one partner, each with a single
  // percent. Units differ (#2879), and a fixed amount has no percent (#3883).
  const comparable =
    eligible.length <= 1 ||
    (new Set(eligible.map((c) => c.source)).size === 1 &&
      eligible.every((c) => c.rate != null));

  let winner: SuggestionCandidate | null = null;
  let reason: SuggestionReason = 'no_eligible_link';
  if (eligible.length === 1) {
    winner = eligible[0];
    reason = 'only_eligible_link';
  } else if (eligible.length > 1 && !comparable) {
    reason = 'rates_not_comparable';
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
    rates_comparable: comparable,
    candidates: [...(winner ? [winner] : []), ...rest, ...excluded],
  };
}

/**
 * The suggestion's winning reasons the system picks on. A tie that only the
 * name decides is left to an admin (#3883 review round 1).
 */
export type AutoPickReason = Exclude<
  SuggestionReason,
  'no_eligible_link' | 'rates_not_comparable' | 'tie'
>;

/** Why the system set no Primary in a country (#3883). */
export type AutoPickSkip =
  /** A saved order, or a working admin pick stored for the country or All tab. */
  | 'already_chosen'
  /** The system's own current pick is still the best link. */
  | 'already_best'
  /**
   * The system's own working pick is beaten only within the 0.1-point band;
   * kept to avoid daily flips (#3883 Option A).
   */
  | 'within_close_call'
  /** Fewer than two live links: one is used without a choice. */
  | 'not_a_choice'
  /**
   * Links from more than one partner (Lazada TH), counting every one that
   * can come back live without an admin: an admin chooses.
   */
  | 'several_partners'
  | 'no_eligible_link'
  | 'rates_not_comparable'
  /** The top two tie on rate and approval, so only the name would decide. */
  | 'name_tie'
  /** The winner is a sub-programme (KOL, Bonus, Non-deeplinkable). */
  | 'sub_programme'
  /** The winner's rate was never checked, or its last check failed. */
  | 'rate_unchecked';

/** Why a stored pick can no longer serve customers (#3883 Option A). */
export type StoredPickBrokenReason =
  | 'gone'
  | 'cashback_not_allowed'
  | 'not_live'
  | 'taps_failing'
  | 'partner_not_listing';

/** Why auto-pick replaced a previously stored pick (#3883 Option A). */
export type AutoPickReplaceReason = StoredPickBrokenReason | 'better_link';

/** The stored pick that auto-pick is replacing (#3883 Option A). */
export type AutoPickReplaced = {
  offer_id: string;
  name: string | null;
  by: 'admin' | 'system';
  reason: AutoPickReplaceReason;
};

/**
 * #3883 Option A: the existing choice stored for this country before auto-pick
 * runs.
 * - `saved_order`: an admin saved a program order (`program_orders`), which
 *   owns Primary and fallback; auto-pick never touches it.
 * - `stored_pick`: a stored `main_links` pick applies to this country (no saved
 *   order). `by: 'admin'` stays while working and is replaced when it stops
 *   working; `by: 'system'` is replaced when it stops working or another link
 *   now wins outside the 0.1-point band.
 * - `none`: nobody has chosen yet.
 */
export type AutoPickExisting =
  | { kind: 'none' }
  | { kind: 'saved_order' }
  | {
      kind: 'stored_pick';
      offer_id: string;
      by: 'admin' | 'system';
    };

/**
 * #3883 Option A: whether a stored pick has stopped working, checked directly
 * so a legacy admin pick whose "Partner allows cashback" is unanswered (which
 * still serves customers) is not treated as broken unless its taps fail or the
 * partner stopped listing it. Uses `brandMintCircuitIsOpen(health, now)` so a
 * link whose 6-hour mint-circuit cooldown passed (and `CatalogueAutoReturnService`
 * just brought back live) is not falsely treated as broken.
 */
export function storedPickBrokenReason(
  link: ProgrammeView | undefined,
  health: LinkHealth,
  now: Date = new Date(),
): StoredPickBrokenReason | null {
  if (!link) return 'gone';
  if (link.state === 'cashback_not_allowed') return 'cashback_not_allowed';
  if (link.state !== 'live') return 'not_live';
  if (brandMintCircuitIsOpen(health, now)) return 'taps_failing';
  if (
    checkState(health) === 'failed' &&
    (health.partner_last_sync_error ?? null) ===
      'provider_no_confirmed_commercial_data'
  ) {
    return 'partner_not_listing';
  }
  return null;
}

/**
 * #3883 review round 1: link states that never come back live by
 * themselves. Every other state (switched off, paused or hidden by the
 * partner, waiting for review) can, so such a link still counts as a partner
 * in the country.
 */
const NEVER_BACK_BY_ITSELF: ReadonlySet<ProgrammeState> = new Set([
  'rejected',
  'cashback_not_allowed',
]);

/**
 * A narrower sub-programme (KOL, Bonus, Non-deeplinkable), by the rule the
 * customer list uses to prefer the main programme (`offer-market-dedupe.ts`,
 * rule 5).
 */
function isSubProgramme(health: LinkHealth): boolean {
  const name = (value: unknown) => (typeof value === 'string' ? value : '');
  return (
    parsePartnerProgrammeName(name(health.offer_name)).limitedProgramme ||
    parsePartnerProgrammeName(name(health.offer_name_display)).limitedProgramme
  );
}

export type AutoPick =
  | {
      country: string;
      offer_id: string;
      reason: AutoPickReason;
      candidate: SuggestionCandidate;
      replaced: AutoPickReplaced | null;
      skipped: null;
    }
  | {
      country: string;
      offer_id: null;
      reason: null;
      candidate: null;
      replaced: null;
      skipped: AutoPickSkip;
    };

/**
 * #3883 (Option A, founder decision 11 Dec 2026): the program the system makes
 * the Primary of a country by the suggestion's own rule above.
 *
 * - A saved program order stays (it owns Primary and fallback).
 * - An admin's working pick stays (D13: the daily check only suggests). Once a
 *   stored pick stops working (gone, switched off, paused/hidden by partner,
 *   cashback not allowed, taps failing, or partner not listing), it may be
 *   replaced — including an admin's pick.
 * - The system's own prior pick is replaced when it stops working, becomes
 *   ineligible, or another link now wins outside the 0.1-point band (to avoid
 *   daily flips).
 * - Links from more than one partner: nothing, so the system never chooses
 *   a partner (founder, 30 Oct: Lazada TH keeps waiting and an admin is asked
 *   to choose). Every link that can come back live without an admin counts
 *   (switched off, paused, hidden, waiting for review); only a rejected link
 *   and one the partner does not allow cashback on do not (#3883 review round 1).
 * - Left to an admin until the founder relaxes them (review round 1): a tie
 *   that only the name decides, a sub-programme winner (KOL, Bonus,
 *   Non-deeplinkable), and a winner whose rate was never checked or whose
 *   last check failed.
 */
export function autoPickMainLink(input: {
  country: string;
  links: readonly ProgrammeView[];
  healthOf: (offerId: string) => LinkHealth;
  /** Existing choice stored for this country (#3883 Option A). */
  existing?: AutoPickExisting;
  /** Legacy shorthand when `existing` is omitted (`true` → `saved_order`). */
  chosen?: boolean;
  /** Clock for checking the 6-hour mint-circuit cooldown. */
  now?: Date;
}): AutoPick {
  const { country } = input;
  const now = input.now ?? new Date();
  const skip = (skipped: AutoPickSkip): AutoPick => ({
    country,
    offer_id: null,
    reason: null,
    candidate: null,
    replaced: null,
    skipped,
  });
  const existing: AutoPickExisting =
    input.existing ??
    (input.chosen ? { kind: 'saved_order' } : { kind: 'none' });
  if (existing.kind === 'saved_order') return skip('already_chosen');

  let existingLink: ProgrammeView | undefined;
  let existingBroken: StoredPickBrokenReason | null = null;
  if (existing.kind === 'stored_pick') {
    existingLink = input.links.find((l) => l.offer_id === existing.offer_id);
    existingBroken = storedPickBrokenReason(
      existingLink,
      existingLink ? input.healthOf(existingLink.offer_id) : {},
      now,
    );
    if (existing.by === 'admin' && existingBroken === null) {
      return skip('already_chosen');
    }
  }

  const live = input.links.filter((l) => l.state === 'live');
  if (live.length < 2) return skip('not_a_choice');
  const partners = new Set(
    input.links
      .filter((l) => !NEVER_BACK_BY_ITSELF.has(l.state))
      .map((l) => l.source),
  );
  if (partners.size > 1) return skip('several_partners');
  const suggestion = suggestMainLink({
    country,
    links: input.links,
    currentMainId: existing.kind === 'stored_pick' ? existing.offer_id : null,
    healthOf: input.healthOf,
    now,
  });
  const winner = suggestion.candidates[0];
  if (!suggestion.suggested_offer_id || !winner) {
    return skip(suggestion.reason as AutoPickSkip);
  }
  if (suggestion.reason === 'tie') return skip('name_tie');
  if (
    existing.kind === 'stored_pick' &&
    existingBroken === null &&
    winner.offer_id === existing.offer_id
  ) {
    return skip('already_best');
  }
  if (isSubProgramme(input.healthOf(winner.offer_id))) {
    return skip('sub_programme');
  }
  if (winner.last_rate_check.state !== 'succeeded') {
    return skip('rate_unchecked');
  }
  if (
    existing.kind === 'stored_pick' &&
    existing.by === 'system' &&
    existingBroken === null
  ) {
    const current = suggestion.candidates.find(
      (c) => c.offer_id === existing.offer_id,
    );
    if (
      current?.eligible &&
      current.rate != null &&
      winner.rate != null &&
      winner.rate - current.rate <= CLOSE_CALL_POINTS + EPSILON
    ) {
      return skip('within_close_call');
    }
  }
  const replaced: AutoPickReplaced | null =
    existing.kind === 'stored_pick'
      ? {
          offer_id: existing.offer_id,
          name: existingLink?.name ?? null,
          by: existing.by,
          reason: existingBroken ?? 'better_link',
        }
      : null;
  return {
    country,
    offer_id: suggestion.suggested_offer_id,
    reason: suggestion.reason as AutoPickReason,
    candidate: winner,
    replaced,
    skipped: null,
  };
}

const BROKEN_LABEL: Record<StoredPickBrokenReason, string> = {
  not_live: 'no longer live',
  cashback_not_allowed: 'cashback not allowed',
  taps_failing: 'taps failing',
  partner_not_listing: 'no longer listed by partner',
  gone: 'no longer part of this country',
};

/**
 * The brand history line for the system's pick:
 * - none chosen before: "Made Shopee TH - CPS primary in Thailand, where none
 *   was chosen: it has the highest member rate (15%)"
 * - broken pick replaced: "Made Shopee TH - CPS primary in Thailand (replaced
 *   Shopee TH - App, no longer live): it has the highest member rate (15%)"
 * - prior system pick replaced: "Made Shopee TH - CPS primary in Thailand
 *   (replaced the system's pick Shopee TH - App): it has the highest member
 *   rate (15%)"
 */
export function autoPickSummary(pick: {
  country: string;
  reason: AutoPickReason;
  candidate: Pick<
    SuggestionCandidate,
    'name' | 'member_rate' | 'total_approval_days'
  >;
  replaced?: AutoPickReplaced | null;
}): string {
  const { name, member_rate: rate, total_approval_days: days } = pick.candidate;
  const why: Record<AutoPickReason, string> = {
    highest_rate: `it has the highest member rate (${rate})`,
    close_call_shorter_approval: `its member rate (${rate}) is within ${CLOSE_CALL_POINTS} point of the highest and its approval is the shortest (${days} days)`,
    only_eligible_link: 'it is the only program there that can serve members',
  };
  const where = countryName(pick.country);
  if (!pick.replaced) {
    return `Made ${name} primary in ${where}, where none was chosen: ${why[pick.reason]}`;
  }
  const previous = pick.replaced.name ?? 'the previous primary';
  const context =
    pick.replaced.reason === 'better_link'
      ? pick.replaced.name
        ? `replaced the system's pick ${pick.replaced.name}`
        : "replaced the system's previous pick"
      : `replaced ${previous}, ${BROKEN_LABEL[pick.replaced.reason]}`;
  return `Made ${name} primary in ${where} (${context}): ${why[pick.reason]}`;
}
