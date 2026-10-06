// K4 (#3017): the night's verdict. The exact-window diff set must equal the
// canary manifest exactly, as a set of (target, ns, HMAC id, path, kind)
// tuples; a manifest id maps to its HMAC id through the run's own idOfKey,
// so the per-run key never leaves memory.
//
// Precedence, first match wins (`reasons` lists every condition that held):
//   1. the run is incomplete: VOID, because diffs read at a wrong point or
//      over an unindexed window may be false;
//   2. an exact diff the manifest does not plan, a truncated diff list, or a
//      raw.docs row that relation v1 calls equal to the truth but whose bytes
//      differ from it: FAIL (with no manifest every exact diff is unplanned).
//      Invariant I2 asks for applyDisposition(archive BSON) = raw.docs byte
//      for byte; under the default v1 options the only such row is a NaN
//      whose payload bits changed, which only a re-encoding writer produces;
//   3. no valid manifest: VOID;
//   4. a planned canary not among the exact diffs: VOID, the compare was
//      blind to it;
//   5. any document the dump window leaves unresolved: VOID, the night
//      proves nothing about it;
//   6. otherwise COUNTING: the diff set equals the manifest.

import type { CompareDiff, CompareRun } from "../compare/run-compare.ts";
import { canaryKey, type CanaryManifest } from "./manifest.ts";

export type VerdictKind = "COUNTING" | "FAIL" | "VOID";

export type VerdictReason =
  | "incomplete"
  | "unplanned-diff"
  | "diffs-truncated"
  | "raw-bytes-differ"
  | "manifest-invalid"
  | "missed-canary"
  | "window-unresolved";

export interface Verdict {
  readonly kind: VerdictKind;
  /** Every condition that held, in precedence order. */
  readonly reasons: readonly VerdictReason[];
  readonly planned: number;
  readonly found: number;
  readonly missed: number;
  /** Distinct exact diff tuples the manifest does not plan. */
  readonly unplanned: number;
  /** Documents the dump window left unresolved (the report's count). */
  readonly unresolved: number;
}

const tupleOf = (
  target: string,
  ns: string,
  id: string | null,
  path: string,
  kind: string,
) => JSON.stringify([target, ns, id, path, kind]);

const diffTuple = (diff: CompareDiff) =>
  tupleOf(diff.target, diff.ns, diff.id, diff.path, diff.kind);

export function verdictOf(
  run: Pick<CompareRun, "report" | "diffs" | "idOfKey">,
  manifest: CanaryManifest | null,
): Verdict {
  const { report, diffs } = run;
  const exact = new Set(
    diffs.filter((diff) => diff.window === "exact").map(diffTuple),
  );
  const planned = new Set(
    (manifest?.entries ?? []).map((entry) =>
      tupleOf(
        entry.target,
        entry.ns,
        run.idOfKey(canaryKey(entry.id)),
        entry.path,
        entry.kind,
      ),
    ),
  );
  const found = [...planned].filter((tuple) => exact.has(tuple)).length;
  const unplanned = [...exact].filter((tuple) => !planned.has(tuple)).length;
  const missed = planned.size - found;
  const unresolved = report.window.unresolved;
  const anyUnresolved =
    unresolved > 0 || diffs.some((diff) => diff.window === "unresolved");

  const held: [VerdictReason, boolean][] = [
    ["incomplete", !report.complete],
    ["unplanned-diff", unplanned > 0],
    ["diffs-truncated", report.diffs_truncated],
    ["raw-bytes-differ", report.raw_bytes_differ > 0],
    ["manifest-invalid", manifest === null],
    ["missed-canary", missed > 0],
    ["window-unresolved", anyUnresolved],
  ];
  const reasons = held.filter(([, holds]) => holds).map(([reason]) => reason);
  const has = (reason: VerdictReason) => reasons.includes(reason);

  const failed =
    has("unplanned-diff") || has("diffs-truncated") || has("raw-bytes-differ");
  let kind: VerdictKind;
  if (has("incomplete")) kind = "VOID";
  else if (failed) kind = "FAIL";
  else if (reasons.length > 0) kind = "VOID";
  else kind = "COUNTING";

  return {
    kind,
    reasons,
    planned: planned.size,
    found,
    missed,
    unplanned,
    unresolved,
  };
}
