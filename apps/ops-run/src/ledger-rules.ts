/**
 * The #3043 ledger checker, reused rather than copied: `validateEntry` from
 * scripts/check-migration-ledger.mjs decides whether a ledger entry may land
 * in git. ops-run applies it before an irreversible apply, not after, so a
 * value that passes ops-run's own shape checks (a dump key or run id holding
 * an internal hostname or a 24-hex id) is refused while refusing is free.
 *
 * Importing the script runs nothing: it starts its CLI only when it is the
 * entry point. The S9 image must therefore ship it beside apps/ops-run.
 */
import { validateEntry } from "../../../scripts/check-migration-ledger.mjs";

/** Rule names `validateEntry` reports for a whole entry, never values. */
export function ledgerViolations(entry: string): string[] {
  return validateEntry(entry).map(String);
}

/**
 * Front matter with every required field set to an inert value, so the
 * checker reports only its value rules for the text that follows.
 */
const PROBE = `---
step_id: probe
environment: preview
plan_digest: 0000000000000000
operator: probe
approver: probe
approval_quote: "probe"
approved_at: 2026-01-01T00:00:00Z
pre_counts: none
post_counts: none
run_id: probe
result: PASS
---

`;

/** The checker's value rules that a single value breaks, by rule name only. */
export function ledgerValueViolations(value: string): string[] {
  return ledgerViolations(`${PROBE}${value}\n`);
}
