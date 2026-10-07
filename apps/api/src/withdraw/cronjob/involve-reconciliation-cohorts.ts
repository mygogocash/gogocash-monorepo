/**
 * Cohort selection for Involve conversion re-reads (#2092, #3098).
 *
 * Agreed rule (owner, 2 Oct 2026):
 * - Keep re-reading every Pending conversion until it is final, however old.
 * - Stop re-reading only Confirmed/Rejected (final) rows older than the
 *   final-status lookback (default 4 calendar months).
 *
 * Operationally that means: always pull the recent lookback window, and also
 * pull any older monthly cohort that still has at least one Pending row.
 * Months older than the lookback with only final statuses are skipped.
 */

export const INVOLVE_FINAL_STATUS_LOOKBACK_MONTHS = 4;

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
    throw new Error(
      `INVALID_COHORT_RANGE: from "${from}" is after to "${to}"`,
    );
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
 * Cohorts the nightly / CLI reconcilers should pull.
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
