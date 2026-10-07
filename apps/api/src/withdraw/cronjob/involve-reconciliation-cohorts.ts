/**
 * Cohort selection for Involve conversion re-reads (#2092, #3098, #3110).
 *
 * Agreed rule (owner, 2 Oct 2026 — #3110 / #3127 C2):
 * - Pending → re-read always, however old.
 * - Confirmed (`approved` / `paid`) → re-read for 30 days.
 * - Rejected → re-read for 90 days.
 * - Read whole purchase months back to the oldest open order or open claim.
 *
 * #3098 shipped Pending-forever plus a 4-month final-status blanket. This
 * module keeps that Pending rule and narrows final statuses to the 30d / 90d
 * windows above. `includeAllPending` remains a synonym for status-based
 * selection so older CLI callers keep working.
 */

export const INVOLVE_FINAL_STATUS_LOOKBACK_MONTHS = 4;

/** Confirmed (approved/paid) keep being re-read for this many days (#3110). */
export const CONFIRMED_REREAD_DAYS = 30;

/** Rejected keep being re-read for this many days (#3110). */
export const REJECTED_REREAD_DAYS = 90;

/** Involve / GGC statuses treated as Confirmed for the re-read window. */
export const CONFIRMED_CONVERSION_STATUSES = ['approved', 'paid'] as const;

/** Involve / GGC statuses treated as Rejected for the re-read window. */
export const REJECTED_CONVERSION_STATUSES = ['rejected'] as const;

/** Missing-order claim statuses that still need partner months pulled. */
export const OPEN_CLAIM_STATUSES = ['pending', 'under_review'] as const;

const COHORT_RE = /^(\d{4})-(\d{2})$/;

/** True when `value` is a calendar cohort `YYYY-MM` with month 01–12. */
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
  if (!Number.isFinite(months) || months < 1) {
    throw new Error(
      `INVALID_LOOKBACK_MONTHS: expected positive integer, got "${months}"`,
    );
  }
  const count = Math.floor(months);
  const cohorts: string[] = [];
  for (let m = count - 1; m >= 0; m -= 1) {
    const d = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - m, 1),
    );
    cohorts.push(
      `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`,
    );
  }
  return cohorts;
}

/**
 * Inclusive `YYYY-MM` range for one-off backfills (e.g. Jan–May 2026).
 */
export function involveCohortsBetween(from: string, to: string): string[] {
  if (!isInvolveCohort(from) || !isInvolveCohort(to)) {
    throw new Error(
      `INVALID_COHORT_RANGE: expected YYYY-MM..YYYY-MM, got "${from}".."${to}"`,
    );
  }
  const [fromY, fromM] = from.split('-').map(Number);
  const [toY, toM] = to.split('-').map(Number);
  let y = fromY;
  let m = fromM;
  const toIndex = toY * 12 + (toM - 1);
  let index = y * 12 + (m - 1);
  if (index > toIndex) {
    throw new Error(`INVALID_COHORT_RANGE: from "${from}" is after to "${to}"`);
  }
  const cohorts: string[] = [];
  while (index <= toIndex) {
    cohorts.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    index = y * 12 + (m - 1);
  }
  return cohorts;
}

/**
 * Cohorts the nightly / CLI reconcilers should pull (#3098 Pending forever).
 *
 * Prefer {@link selectStatusBasedReconciliationCohorts} for #3110. This older
 * helper remains for fixed lookback + Pending discovery callers.
 *
 * @param pendingCohorts months that still have Pending Involve rows
 * @param finalLookbackMonths always-pulled recent window (default 4)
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

export type StatusBasedCohortSources = {
  /** Purchase months with at least one Pending conversion. */
  readonly pendingCohorts: readonly string[];
  /**
   * Purchase months of Confirmed conversions whose status changed within the
   * Confirmed window (default 30 days).
   */
  readonly confirmedRecentCohorts: readonly string[];
  /**
   * Purchase months of Rejected conversions whose status changed within the
   * Rejected window (default 90 days).
   */
  readonly rejectedRecentCohorts: readonly string[];
  /** Purchase months of open missing-order claims (pending / under_review). */
  readonly openClaimCohorts: readonly string[];
};

/**
 * Status-based cohort set (#3110 / #3127 C2).
 *
 * Whole months only: each selected `YYYY-MM` is pulled 1st–last day. Months
 * with only old Confirmed (>30d) or old Rejected (>90d) and no Pending / open
 * claim are omitted.
 */
export function selectStatusBasedReconciliationCohorts(
  sources: StatusBasedCohortSources,
): string[] {
  const selected = new Set<string>();
  for (const cohort of [
    ...sources.pendingCohorts,
    ...sources.confirmedRecentCohorts,
    ...sources.rejectedRecentCohorts,
    ...sources.openClaimCohorts,
  ]) {
    if (isInvolveCohort(cohort)) {
      selected.add(cohort);
    }
  }
  return [...selected].sort();
}

/** UTC instant `days` before `now` (for Confirmed / Rejected windows). */
export function rereadWindowStart(now: Date, days: number): Date {
  if (!Number.isFinite(days) || days < 0) {
    throw new Error(
      `INVALID_REREAD_DAYS: expected non-negative, got "${days}"`,
    );
  }
  return new Date(now.getTime() - Math.floor(days) * 24 * 60 * 60 * 1000);
}

/**
 * `YYYY-MM` → the first and last calendar day of that month (UTC).
 * Shared by the monthly backstop, admin "Refresh from partner" (#2889), and
 * the archive dry-run (#3110).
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
