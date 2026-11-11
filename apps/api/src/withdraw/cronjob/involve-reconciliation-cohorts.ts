/**
 * Cohort selection and per-row rules for the Involve conversion re-read
 * (#2092, #3098, #3110).
 *
 * Agreed rule (owner, 2 Oct 2026):
 * - Keep re-reading every Pending conversion until it is final, however old.
 * - Stop re-reading only Confirmed/Rejected (final) rows older than the
 *   final-status lookback (default 4 calendar months).
 * - #3110: Confirmed keeps being re-read for 30 days after it last changed,
 *   Rejected for 90 days, and the purchase month of an open missing-order
 *   claim is read too, however old. The 4-month window still re-reads every
 *   row in it; these windows only reach older months, and only when the
 *   caller asks (`includeByStatus`).
 *
 * In practice: always pull the recent lookback window, and also pull any
 * older monthly cohort that still has at least one Pending row. Inside an
 * older cohort only the rows that are still open locally (or that we have
 * never stored) are passed to the ingest path; final rows there are left
 * alone. In every cohort, a partner row that would move a final row back to
 * an open status is not passed on (statuses only move forward). The rule
 * itself lives in `movesFinalConversionStatusBackwards`, which the conversion
 * lifecycle also applies to every partner notice (#3107).
 *
 * #4157: a row we have never stored is imported only from
 * `INVOLVE_NEVER_STORED_FLOOR_COHORT` on. Rows we hold are re-read in every
 * month as above.
 *
 * #3107: an approved Involve order is re-read until Involve marks it paid (only
 * the pull records `paid` since D36), and an older month also stays in the
 * re-read while it holds an open row that is not exactly `pending` but that the
 * pull can settle. See `isAwaitingPartnerPayment` and
 * `openNotPendingConversionMongoMatch`; the nightly run applies them unless
 * `INVOLVE_REREAD_UNTIL_PAID_ENABLED=false`.
 */

import mongoose from 'mongoose';
import {
  isFinalConversionStatus,
  movesFinalConversionStatusBackwards,
} from 'src/common/conversion-status';
import {
  isPartnerPaidConversion,
  isPartnerPaidSource,
} from 'src/common/partner-paid';
import {
  POSTBACK_TRUST_QUARANTINE_REASONS,
  QUARANTINE_STATUS,
} from 'src/involve/postback-attribution';
import {
  isSyntheticPayoutConversion,
  notASyntheticPayoutFilter,
} from 'src/withdraw/synthetic-payout-conversion';

export const INVOLVE_FINAL_STATUS_LOOKBACK_MONTHS = 4;

/**
 * #4157: the first month in which a partner row we have never stored is
 * imported, whatever its status. The partner's history before it belongs to
 * the legacy programmes (conversion dates September 2025 to early January
 * 2026). None of it names a member, and importing it quarantined 32,874 rows
 * between 23 and 27 Oct 2026. The floor is a month, so never-stored legacy
 * rows dated 1 to 7 January 2026 can still come in; a floor on the row's own
 * date would exclude them.
 */
export const INVOLVE_NEVER_STORED_FLOOR_COHORT = '2026-01';

/**
 * Per-run limits, so a large backlog cannot make one cron run unbounded.
 * The recent window keeps the behaviour it had before #3098 apart from the
 * page cap; the older-Pending cohorts carry all four limits.
 */
export const INVOLVE_RECONCILIATION_BOUNDS = {
  /** Largest recent window, and largest explicit cohort list, per run. */
  maxLookbackMonths: 24,
  /** Older Pending cohorts pulled per run; the rest rotate in on later days. */
  maxOlderCohortsPerRun: 6,
  /** Pages of 100 rows per cohort (50,000 rows); a safety net, not a quota. */
  maxPagesPerCohort: 500,
  /** Wall-clock budget for the older-Pending cohorts, checked per page. */
  olderCohortsBudgetMs: 30 * 60 * 1000,
  /** Consecutive row failures that end a cohort (likely a systemic fault). */
  maxConsecutiveRowFailures: 20,
} as const;

/** #3110: a Confirmed row is re-read for this many days after it changed. */
export const CONFIRMED_REREAD_DAYS = 30;

/** #3110: a Rejected row is re-read for this many days after it changed. */
export const REJECTED_REREAD_DAYS = 90;

/** Stored spellings of Confirmed (legacy rows may still say `paid`). */
export const CONFIRMED_CONVERSION_STATUSES = ['approved', 'paid'] as const;

/** Stored spellings of Rejected: every final status that is not Confirmed. */
export const REJECTED_CONVERSION_STATUSES = [
  'rejected',
  'reversed',
  'cancelled',
  'declined',
] as const;

/** Missing-order claims still waiting for the partner's answer (#3115). */
export const OPEN_CLAIM_STATUSES = ['pending', 'under_review'] as const;

/**
 * #3107: Involve TH pays GGC about 45 days after it approves an order. An
 * approved order still unpaid this many days after its stamped approval goes
 * on the daily payment-overdue list: 30 days more than the terms, so one
 * monthly payment run and the nightly re-read that records it never alert.
 */
export const INVOLVE_PAYMENT_OVERDUE_DAYS = 75;

/**
 * #3107: purchases from this instant on (1 October 2026 UTC, a month start in
 * the calendar the months use) are re-read until paid even without an approval
 * stamp. #4458 began stamping approvals in October 2026; an approved order
 * bought earlier without a stamp was approved before the stamp existed, and is
 * left to the windows above, so this rule never re-reads, and so never
 * re-prices, an order settled long ago.
 */
const AWAITING_PAYMENT_PURCHASE_FLOOR_MS = Date.UTC(2026, 9, 1);

const COHORT_RE = /^(\d{4})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** True when `value` is a calendar cohort `YYYY-MM` with month 01-12. */
export function isInvolveCohort(value: string): boolean {
  const match = COHORT_RE.exec(value);
  if (!match) return false;
  const month = Number(match[2]);
  return month >= 1 && month <= 12;
}

/**
 * `YYYY-MM` → the first and last calendar day of that month (UTC), the range
 * the cohort re-read pulls. Re-exported by JobService for the admin "Refresh
 * from partner" screen (#2889), so its preview names the same days, and used
 * by the monthly archive script (#3110).
 */
export function involveCohortRange(cohort: string): {
  start_date: string;
  end_date: string;
} {
  if (!isInvolveCohort(cohort)) {
    throw new Error(`INVALID_COHORT: expected YYYY-MM, got "${cohort}"`);
  }
  const year = Number(cohort.slice(0, 4));
  const month = Number(cohort.slice(5, 7));
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    start_date: `${cohort}-01`,
    end_date: `${cohort}-${String(lastDay).padStart(2, '0')}`,
  };
}

/** The instant `days` whole days before `now` (#3110 status windows). */
export function rereadWindowStart(now: Date, days: number): Date {
  if (!Number.isFinite(days) || days < 0) {
    throw new Error(
      `INVALID_REREAD_DAYS: expected non-negative, got "${days}"`,
    );
  }
  return new Date(now.getTime() - Math.floor(days) * DAY_MS);
}

function trimmedLower(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/**
 * #3110: whether a stored final row is still inside its re-read window at
 * `now`: Confirmed for 30 days and Rejected for 90 days after `changedAt`
 * (the row's last write). An open row, an unknown status, or a missing or
 * unreadable date never opens a window; open rows follow the Pending rule.
 */
export function finalStatusWindowOpen(
  status: unknown,
  changedAt: unknown,
  now: Date,
): boolean {
  const normalized = trimmedLower(status);
  const days = (CONFIRMED_CONVERSION_STATUSES as readonly string[]).includes(
    normalized,
  )
    ? CONFIRMED_REREAD_DAYS
    : (REJECTED_CONVERSION_STATUSES as readonly string[]).includes(normalized)
      ? REJECTED_REREAD_DAYS
      : undefined;
  if (days === undefined) return false;
  const at =
    changedAt instanceof Date
      ? changedAt
      : typeof changedAt === 'string' || typeof changedAt === 'number'
        ? new Date(changedAt)
        : undefined;
  if (!at || Number.isNaN(at.getTime())) return false;
  return at.getTime() >= rereadWindowStart(now, days).getTime();
}

/** The months each #3110 lookup found, before the per-run limit. */
export type StatusBasedCohortSources = {
  /** Months with at least one Pending row. */
  readonly pendingCohorts: readonly string[];
  /** Months with a Confirmed row changed inside the 30-day window. */
  readonly confirmedRecentCohorts: readonly string[];
  /** Months with a Rejected row changed inside the 90-day window. */
  readonly rejectedRecentCohorts: readonly string[];
  /** Purchase months of open missing-order claims. */
  readonly openClaimCohorts: readonly string[];
  /** #3107: months with an open row that is not exactly Pending. */
  readonly openCohorts?: readonly string[];
  /** #3107: months with an approved row still waiting for Involve's payment. */
  readonly awaitingPaymentCohorts?: readonly string[];
};

/**
 * #3110: every month the status rule asks for, once each, oldest first.
 * Whole months only; malformed labels are dropped. The caller still applies
 * the per-run limit ({@link pickOlderPendingCohorts}).
 */
export function selectStatusBasedReconciliationCohorts(
  sources: StatusBasedCohortSources,
): string[] {
  return [
    ...new Set(
      [
        ...sources.pendingCohorts,
        ...sources.confirmedRecentCohorts,
        ...sources.rejectedRecentCohorts,
        ...sources.openClaimCohorts,
        ...(sources.openCohorts ?? []),
        ...(sources.awaitingPaymentCohorts ?? []),
      ].filter(isInvolveCohort),
    ),
  ].sort();
}

/** Last `months` calendar months ending at `now`'s UTC month, oldest first. */
export function recentInvolveCohorts(
  now: Date,
  months: number = INVOLVE_FINAL_STATUS_LOOKBACK_MONTHS,
): string[] {
  if (
    !Number.isInteger(months) ||
    months < 1 ||
    months > INVOLVE_RECONCILIATION_BOUNDS.maxLookbackMonths
  ) {
    throw new Error(
      `INVALID_LOOKBACK_MONTHS: expected an integer 1-${INVOLVE_RECONCILIATION_BOUNDS.maxLookbackMonths}, got "${months}"`,
    );
  }
  const cohorts: string[] = [];
  for (let m = months - 1; m >= 0; m -= 1) {
    const d = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - m, 1),
    );
    cohorts.push(
      `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`,
    );
  }
  return cohorts;
}

/** Inclusive `YYYY-MM` range for one-off re-reads (e.g. Jan-May 2026). */
export function involveCohortsBetween(from: string, to: string): string[] {
  if (!isInvolveCohort(from) || !isInvolveCohort(to)) {
    throw new Error(
      `INVALID_COHORT_RANGE: expected YYYY-MM..YYYY-MM, got "${from}".."${to}"`,
    );
  }
  const [fromY, fromM] = from.split('-').map(Number);
  const [toY, toM] = to.split('-').map(Number);
  const fromIndex = fromY * 12 + (fromM - 1);
  const toIndex = toY * 12 + (toM - 1);
  if (fromIndex > toIndex) {
    throw new Error(`INVALID_COHORT_RANGE: from "${from}" is after to "${to}"`);
  }
  const cohorts: string[] = [];
  for (let index = fromIndex; index <= toIndex; index += 1) {
    const year = Math.floor(index / 12);
    const month = (index % 12) + 1;
    cohorts.push(`${year}-${String(month).padStart(2, '0')}`);
  }
  return cohorts;
}

/**
 * Every cohort the nightly rule would pull, ignoring the per-run cap: the
 * recent window plus every month that still has Pending rows.
 */
export function selectInvolveReconciliationCohorts(
  now: Date,
  pendingCohorts: readonly string[],
  finalLookbackMonths: number = INVOLVE_FINAL_STATUS_LOOKBACK_MONTHS,
): string[] {
  const selected = new Set(recentInvolveCohorts(now, finalLookbackMonths));
  for (const cohort of pendingCohorts) {
    if (isInvolveCohort(cohort)) {
      selected.add(cohort);
    }
  }
  return [...selected].sort();
}

/**
 * Picks at most `max` older Pending cohorts for this run. When there are more,
 * the choice rotates by UTC day, so every month is reached within
 * ceil(count / max) days and a month that never settles at the partner cannot
 * starve the others. Both lists come back oldest first.
 */
export function pickOlderPendingCohorts(
  olderPendingCohorts: readonly string[],
  max: number,
  now: Date,
): { selected: string[]; deferred: string[] } {
  const sorted = [
    ...new Set(olderPendingCohorts.filter(isInvolveCohort)),
  ].sort();
  const limit = Number.isInteger(max) && max > 0 ? max : 0;
  if (sorted.length <= limit) return { selected: sorted, deferred: [] };
  const day = Math.floor(now.getTime() / DAY_MS);
  const start = (day * limit) % sorted.length;
  const chosen = new Set<string>();
  for (let i = 0; i < limit; i += 1) {
    chosen.add(sorted[(start + i) % sorted.length]);
  }
  return {
    selected: sorted.filter((cohort) => chosen.has(cohort)),
    deferred: sorted.filter((cohort) => !chosen.has(cohort)),
  };
}

/** A real Date, the only stored value a Mongo `$type: 'date'` matches. */
function storedDate(value: unknown): Date | null {
  return value instanceof Date && Number.isFinite(value.getTime())
    ? value
    : null;
}

/**
 * #3107: an open take-back the Refresh re-read follows at any age. A string
 * marker does not count, matching {@link storedDate}.
 */
export function hasOpenTakeBackDate(value: unknown): boolean {
  return storedDate(value) !== null;
}

/**
 * #3107 D3-B (review r2 LOW 6): the oldest take-back the until-paid re-read
 * still follows. Involve reversed such an order after it was Confirmed, so it
 * will not pay it; it stays approved only so its take-back line and the order
 * cancel. It is re-read for the window a rejected order gets
 * (`REJECTED_REREAD_DAYS`, #3110), counted from the take-back, so a partner
 * re-approval inside it is read and the line restored; after it, the order
 * leaves the until-paid re-read, as a rejected order leaves the status
 * windows. An admin Refresh from partner still re-reads it at any time.
 */
function takeBackRereadFrom(now: Date): Date {
  return rereadWindowStart(now, REJECTED_REREAD_DAYS);
}

/**
 * #3107: an approved Involve order (or one with no source) that Involve has not
 * yet marked paid, which the nightly re-read keeps reading until it is paid or
 * rejected. Exact `approved` only (a legacy `paid` row is paid), a real partner
 * id, a real purchase date, and either an approval stamp or a purchase from 1
 * October 2026 on. A payout GoGoCash minted is never waiting for Involve: a
 * referral bonus row has a negative id, but a Create Reward or quest rank payout
 * has a positive one (a hash, plus one), so the id test does not exclude it and
 * the payout check does. Twin of {@link awaitingPartnerPaymentMongoMatch}; the
 * spec checks they agree. An order with an open take-back line counts only
 * while the take-back is inside the re-read window ({@link takeBackRereadFrom});
 * `now` is the instant the run judges it at.
 */
export function isAwaitingPartnerPayment(
  row: Record<string, unknown>,
  now: Date,
): boolean {
  if (row.conversion_status !== 'approved') return false;
  if (!isPartnerPaidSource(row.source)) return false;
  if (isSyntheticPayoutConversion(row)) return false;
  if (typeof row.conversion_id !== 'number' || !(row.conversion_id > 0)) {
    return false;
  }
  if (isPartnerPaidConversion(row)) return false;
  // #3107 D3-B: an open take-back older than the re-read window is not
  // waiting for Involve any more (`takeBackRereadFrom`).
  const takenBackAt = storedDate(row.partner_reversal_open_at);
  if (
    takenBackAt &&
    takenBackAt.getTime() < takeBackRereadFrom(now).getTime()
  ) {
    return false;
  }
  const purchasedAt = storedDate(row.datetime_conversion);
  if (!purchasedAt) return false;
  if (storedDate(row.partner_approved_at)) return true;
  return purchasedAt.getTime() >= AWAITING_PAYMENT_PURCHASE_FLOOR_MS;
}

/**
 * The Mongo twin of {@link isAwaitingPartnerPayment}, for the month lookup. One
 * clause per branch, and the payout exclusion is the filter the purchase queries
 * share (`notASyntheticPayoutFilter`). Built fresh on every call, because
 * Mongoose mutates filters. `partner_paid_at: null` matches a missing or null
 * field.
 */
export function awaitingPartnerPaymentMongoMatch(
  now: Date,
): Record<string, unknown> {
  return {
    conversion_status: 'approved',
    source: mongoose.trusted({ $in: ['involve', null] }),
    conversion_id: mongoose.trusted({ $gt: 0 }),
    partner_paid_at: null,
    partner_status: mongoose.trusted({ $ne: 'paid' }),
    datetime_conversion: mongoose.trusted({ $type: 'date' }),
    // #3107 D3-B: no take-back, or one inside the re-read window. `$not`
    // also matches a missing, null or non-date marker, as `storedDate` reads
    // them.
    partner_reversal_open_at: mongoose.trusted({
      $not: { $lt: takeBackRereadFrom(now) },
    }),
    ...notASyntheticPayoutFilter,
    $or: [
      { partner_approved_at: mongoose.trusted({ $type: 'date' }) },
      {
        datetime_conversion: mongoose.trusted({
          $gte: new Date(AWAITING_PAYMENT_PURCHASE_FLOOR_MS),
        }),
      },
    ],
  };
}

/**
 * #3107: the daily payment-overdue list. Approved Involve orders not yet marked
 * paid whose stamped approval is at or before `approvedBy`. An order without a
 * stamp has no approval time to judge and is not listed (the re-read still
 * reads it). An order with an open take-back line is never listed. Built fresh
 * on every call.
 */
export function partnerPaymentOverdueMongoMatch(
  approvedBy: Date,
): Record<string, unknown> {
  return {
    conversion_status: 'approved',
    source: mongoose.trusted({ $in: ['involve', null] }),
    conversion_id: mongoose.trusted({ $gt: 0 }),
    partner_paid_at: null,
    partner_status: mongoose.trusted({ $ne: 'paid' }),
    // #3107 D3-B (review r2 LOW 6): Involve reversed an order with an open
    // take-back line, so it will not pay it: never overdue.
    partner_reversal_open_at: mongoose.trusted({ $not: { $type: 'date' } }),
    ...notASyntheticPayoutFilter,
    partner_approved_at: mongoose.trusted({
      $type: 'date',
      $lte: new Date(approvedBy.getTime()),
    }),
  };
}

/**
 * #3107 (#4483 review): open Involve rows that are not exactly `pending` but
 * that the pull can still settle, so their month stays in the re-read: legacy
 * `processing`, a blank or missing status, and a hold only the pull or an admin
 * releases (`predates_mint`, `unconfirmed_first_approval`). Since D36 a postback
 * approval waits for the pull on such a row. Other holds wait for a person and
 * are not included. Built fresh on every call.
 */
export function openNotPendingConversionMongoMatch(): Record<string, unknown> {
  return {
    source: mongoose.trusted({ $in: ['involve', null] }),
    conversion_id: mongoose.trusted({ $gt: 0 }),
    datetime_conversion: mongoose.trusted({ $type: 'date' }),
    $or: [
      {
        conversion_status: mongoose.trusted({ $in: ['processing', '', null] }),
      },
      {
        conversion_status: QUARANTINE_STATUS,
        flag_reason: mongoose.trusted({
          $in: [...POSTBACK_TRUST_QUARANTINE_REASONS],
        }),
      },
    ],
  };
}

export type InvolveReReadDecision =
  | 'ingest'
  /** Final row in a cohort older than the lookback: not re-read (agreed rule). */
  | 'skip_final_outside_lookback'
  /** The partner row would move a final row back to an open status. */
  | 'skip_backwards'
  /** #4157: a row we have never stored, in a month before the floor. */
  | 'skip_never_stored_before_floor';

/**
 * Whether one partner row from the re-read goes to the ingest path.
 *
 * @param storedStatus our row's status, or undefined when we have no row
 * @param partnerStatus the partner row's status (missing reads as pending,
 *   as the ingest normalizer does)
 * @param cohortInLookback whether a final row may be re-read here: its month
 *   is inside the lookback, or (#3110) its own status window is still open
 * @param neverStoredCohort the month being re-read, passed only for a row we
 *   have never stored (#4157)
 */
export function decideInvolveReRead(
  storedStatus: unknown,
  partnerStatus: unknown,
  cohortInLookback: boolean,
  neverStoredCohort?: string,
): InvolveReReadDecision {
  if (
    neverStoredCohort !== undefined &&
    neverStoredCohort < INVOLVE_NEVER_STORED_FLOOR_COHORT
  ) {
    return 'skip_never_stored_before_floor';
  }
  if (!isFinalConversionStatus(storedStatus)) return 'ingest';
  if (!cohortInLookback) return 'skip_final_outside_lookback';
  return movesFinalConversionStatusBackwards(storedStatus, partnerStatus)
    ? 'skip_backwards'
    : 'ingest';
}
