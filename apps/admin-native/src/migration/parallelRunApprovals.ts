/**
 * Parallel-run approvals for money-path screens.
 *
 * WHY THIS IS A FILE AND NOT A RUNTIME SET
 *
 * resolveScreenTarget() accepts `parallelRunApproved` as a ReadonlySet, which
 * is fine as a mechanism and useless as a record: nothing captures who approved
 * a payout screen, when, or against what evidence. On this band that record IS
 * the control. An approval that leaves no trace cannot be reviewed, cannot be
 * revoked with confidence, and cannot answer "why was /withdraw live during
 * the incident window".
 *
 * Making approvals a committed artifact means granting one is a pull request
 * with a diff, a reviewer, and a date — the same weight as the change it
 * authorises.
 *
 * THE LIST IS EMPTY, AND THAT IS THE CURRENT STATE.
 *
 * No money-path screen has been approved for native serving. The plan requires
 * a parallel run in a non-payout window first, and no such window has been
 * scheduled. An empty list is not an oversight to be filled in later; it is the
 * accurate answer today.
 */

export type ParallelRunApproval = {
  /** Route exactly as it appears in SCREEN_REGISTRY. */
  route: string;
  /** ISO date the parallel run was completed. Not the date of the request. */
  approvedOn: string;
  /** Who accepted the risk. A person, not a team. */
  approvedBy: string;
  /**
   * What was actually compared, and against what data. "Looks fine" is not
   * evidence; "12 withdrawals reconciled against the web screen, staging
   * 2026-08-11" is.
   */
  evidence: string;
};

/**
 * Add an entry ONLY after a real parallel run. Every field is required — a
 * partial approval is an unapproved screen with extra ceremony.
 */
export const PARALLEL_RUN_APPROVALS: readonly ParallelRunApproval[] = [];

/** The set resolveScreenTarget() consumes, derived rather than hand-maintained. */
export function approvedRoutes(
  approvals: readonly ParallelRunApproval[] = PARALLEL_RUN_APPROVALS,
): ReadonlySet<string> {
  return new Set(
    approvals
      .filter(
        (a) =>
          a.route.trim() !== "" &&
          a.approvedOn.trim() !== "" &&
          a.approvedBy.trim() !== "" &&
          a.evidence.trim() !== "",
      )
      .map((a) => a.route),
  );
}
