// One night of the exact compare (#3017, Amendment A1.4), over injected
// dependencies so every step and its order is testable without a service:
//
//   1. the run starts (nowUs);
//   2. the canary manifest is loaded for that start; an invalid one is null
//      and the night continues, so a real FAIL is still found;
//   3. the archive's meta pass: a sha256 other than the expected one is
//      refused ('archive-sha-mismatch');
//   4. no T0 in the archive's oplog is refused (NO_T0);
//   5. the compare point is chosen from sync.checkpoint_history (K1): a wait
//      or a refusal ends the night here;
//   6. the point is opened (K2) and its restored max(seq) checked; a wrong
//      or empty history is refused (SEQ_MISMATCH, HISTORY_EMPTY) and the
//      point is closed; otherwise the compare runs (K3) and the point closes;
//   7. the verdict (K4);
//   8. the outcome is recorded, and only then, for COUNTING or FAIL, the
//      dead-man is pinged (K5).
// Waits and refusals are recorded but never pinged. Any other error
// propagates: no record and no ping, so the heartbeat pages.

import type { OplogTs } from "../../../packages/data-model/src/archive/index.ts";
import type { CanaryManifest } from "./canary/manifest.ts";
import { verdictOf, type Verdict } from "./canary/verdict.ts";
import type { CompareReport, CompareRun } from "./compare/run-compare.ts";
import { shouldPing } from "./deadman.ts";
import { oplogTsKey, type CheckpointHistoryRow } from "./point/history.ts";
import {
  ComparePointError,
  withComparePoint,
  type ComparePointProvider,
} from "./point/provider.ts";
import { selectComparePoint } from "./point/select.ts";
import type { SqlQueryable } from "./sql/session.ts";

export type NightOutcome =
  | {
      readonly kind: "verdict";
      readonly verdict: Verdict;
      readonly report: CompareReport;
      /** The restored max(seq), as a decimal string. */
      readonly expectedSeq: string;
      /** The point in time read, in epoch microseconds, as a decimal string. */
      readonly targetUs: string;
    }
  | {
      readonly kind: "wait";
      readonly reason: "BRIDGE_BEHIND" | "TOO_RECENT";
      readonly retryAfterMs: number | null;
    }
  | { readonly kind: "refuse"; readonly reason: string };

export interface NightDeps {
  /** A fresh stream of the archive's bytes on every call. */
  archive(): AsyncIterable<Uint8Array>;
  archiveMeta(): Promise<{ readonly sha256: string; readonly t0: OplogTs | null }>;
  expectedSha256(): Promise<string>;
  history(t0Key: bigint): Promise<readonly CheckpointHistoryRow[]>;
  readonly provider: ComparePointProvider;
  /** The verified manifest, or null when it is missing or invalid. */
  manifest(runStartedAtMs: number): CanaryManifest | null;
  compare(
    archive: AsyncIterable<Uint8Array>,
    session: SqlQueryable,
    t0: OplogTs,
  ): Promise<CompareRun>;
  record(outcome: NightOutcome): Promise<void>;
  ping(): Promise<"PASS" | "FAIL">;
  nowUs(): bigint;
}

/** The ComparePointError codes that refuse the night instead of crashing it. */
const REFUSING_POINT_ERRORS: ReadonlySet<string> = new Set([
  "SEQ_MISMATCH",
  "HISTORY_EMPTY",
]);

async function judge(deps: NightDeps): Promise<NightOutcome> {
  const startedUs = deps.nowUs();
  const manifest = deps.manifest(Number(startedUs / 1000n));

  const meta = await deps.archiveMeta();
  if (meta.sha256 !== (await deps.expectedSha256())) {
    return { kind: "refuse", reason: "archive-sha-mismatch" };
  }
  const t0 = meta.t0;
  // Without a T0 there is no history to read; selectComparePoint refuses
  // NO_T0 (its rule 1) on the empty window, so the refusal has one source.
  const history = t0 === null ? [] : await deps.history(oplogTsKey(t0));
  const selection = selectComparePoint(history, t0, deps.nowUs());
  if (selection.kind !== "point") return selection;
  if (t0 === null) throw new TypeError("a compare point was chosen without T0");
  const { point } = selection;

  let run: CompareRun;
  try {
    run = await withComparePoint(deps.provider, point, (session) =>
      deps.compare(deps.archive(), session, t0),
    );
  } catch (error) {
    if (error instanceof ComparePointError && REFUSING_POINT_ERRORS.has(error.code)) {
      return { kind: "refuse", reason: error.code };
    }
    throw error;
  }

  return {
    kind: "verdict",
    verdict: verdictOf(run, manifest),
    report: run.report,
    expectedSeq: String(point.expectedSeq),
    targetUs: String(point.targetUs),
  };
}

export async function runNight(deps: NightDeps): Promise<NightOutcome> {
  const outcome = await judge(deps);
  await deps.record(outcome);
  if (shouldPing(outcome)) await deps.ping();
  return outcome;
}
