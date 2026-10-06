// K10 (#3017): revert by re-derive. After a night, the planted sync_canary
// documents are removed by re-deriving the same ids the planner used (plan
// section 7.4). This writes only those synthetic ids; it never connects to
// Mongo or Postgres. Who runs the deletes is founder item 3017-F-canary.
//
// The same night, database, seed and count as `canary plan` yield the same
// ids, byte for byte. Output is gogocash-compare-canary-revert/v1.

import { planCanaries, type CanaryPlanInput } from "./plan.ts";

export const REVERT_FORMAT = "gogocash-compare-canary-revert/v1";

export interface CanaryRevert {
  readonly ns: string;
  readonly ids: readonly string[];
  /** The revert file: deterministic in the night, the database, the seed and the count. */
  readonly revertText: string;
}

/** Re-derive the planted canary ids. Throws CanaryPlanError on a refused input. */
export function revertCanaries(input: Omit<CanaryPlanInput, "manifest">): CanaryRevert {
  const plan = planCanaries(input);
  const ids = plan.canaries.map((canary) => canary.id);
  return {
    ns: plan.ns,
    ids,
    revertText: `${JSON.stringify({
      format: REVERT_FORMAT,
      night: input.night,
      ns: plan.ns,
      ids,
    })}\n`,
  };
}
