/**
 * Cohort selection and per-row rules for the Involve conversion re-read
 * (#2092, #3098).
 *
 * Agreed rule (owner, 2 Oct 2026):
 * - Keep re-reading every Pending conversion until it is final, however old.
 * - Stop re-reading only Confirmed/Rejected (final) rows older than the
 *   final-status lookback (default 4 calendar months).
 *
 * In practice: always pull the recent lookback window, and also pull any
 * older monthly cohort that still has at least one Pending row. Inside an
 * older cohort only the rows that are still open locally (or that we have
 * never stored) are passed to the ingest path; final rows there are left
 * alone. In every cohort, a partner row that would move a final row back to
 * an open status is not passed on (statuses only move forward).
 */

export const INVOLVE_FINAL_STATUS_LOOKBACK_MONTHS = 4;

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

/** Stored statuses that are final: Confirmed (approved/paid) or Rejected. */
const FINAL_CONVERSION_STATUSES = new Set([
  'approved',
  'paid',
  'rejected',
  'reversed',
  'cancelled',
  'declined',
]);

const COHORT_RE = /^(\d{4})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** True when `value` is a calendar cohort `YYYY-MM` with month 01-12. */
export function isInvolveCohort(value: string): boolean {
  const match = COHORT_RE.exec(value);
  if (!match) return false;
  const month = Number(match[2]);
  return month >= 1 && month <= 12;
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

export type InvolveReReadDecision =
  | 'ingest'
  /** Final row in a cohort older than the lookback: not re-read (agreed rule). */
  | 'skip_final_outside_lookback'
  /** The partner row would move a final row back to an open status. */
  | 'skip_backwards';

function canonicalStatus(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/**
 * Whether one partner row from the re-read goes to the ingest path.
 *
 * @param storedStatus our row's status, or undefined when we have no row
 * @param partnerStatus the partner row's status (missing reads as pending,
 *   as the ingest normalizer does)
 * @param cohortInLookback whether the row's month is inside the lookback
 */
export function decideInvolveReRead(
  storedStatus: unknown,
  partnerStatus: unknown,
  cohortInLookback: boolean,
): InvolveReReadDecision {
  const stored = canonicalStatus(storedStatus);
  if (!FINAL_CONVERSION_STATUSES.has(stored)) return 'ingest';
  if (!cohortInLookback) return 'skip_final_outside_lookback';
  const partner = canonicalStatus(partnerStatus) || 'pending';
  return FINAL_CONVERSION_STATUSES.has(partner) ? 'ingest' : 'skip_backwards';
}
