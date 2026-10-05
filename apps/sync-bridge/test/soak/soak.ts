// The kill-and-resume soak (#3020 S5; done-when "a 1 h kill-and-resume is
// proven on rs0"). On a replica set and a fresh store (test/e2e/harness.ts):
//
//   1. a seeded synthetic workload writes continuously (./workload.ts);
//   2. one bridge process (test/support/stage-child.ts, the real composition)
//      streams it, and is SIGKILLed from outside at seeded random times
//      (./plan.ts killSchedule) and restarted at once;
//   3. at the end the writes stop, an end marker is written, the running
//      bridge is killed a last time, and a fresh one must catch up to the
//      marker and exit 0;
//   4. the e2e oracle checks the whole run: every source document byte-equal
//      in raw.docs (and under equivalentV1), typed rows, delete_log, exact
//      stream_counts, each expanded event once, a history that never goes
//      back or repeats a token, and the store STREAMING.
//
// The report is value-free (./plan.ts assertSoakReportValueFree) and carries
// the verdict. checkpoint_history.seq may have gaps: nextval is not rolled
// back by a killed transaction and crash recovery skips cached values, so the
// oracle checks order and tokens, never contiguous numbers.

import type { Rs0 } from "../rs0/replica-set.ts";
import {
  COLLECTIONS,
  ON_PG,
  oracle,
  openScenario,
  readReference,
  storeState,
  writeEnd,
  type ChildProcessHandle,
  type ChildResult,
  type Scenario,
} from "../e2e/harness.ts";
import { assertSoakReportValueFree, killSchedule, soakVerdict, type SoakReport } from "./plan.ts";
import { startWorkload } from "./workload.ts";

export interface SoakOptions {
  readonly durationS: number;
  readonly seed: number;
  readonly killMinS: number;
  readonly killMaxS: number;
  /** Workload operations per second (default 20). */
  readonly ratePerS?: number;
  /** How long the last bridge may take to reach the end marker (default 300 s). */
  readonly catchUpTimeoutS?: number;
  /** Progress lines, value-free. */
  readonly log?: (line: string) => void;
  /** Test seam: runs on the store after the catch-up and before the oracle. */
  readonly beforeOracle?: (scenario: Scenario) => Promise<void>;
}

const sleepUntil = (at: number) => new Promise((resolve) => setTimeout(resolve, Math.max(0, at - Date.now())));

/** "SIGKILL", the exit code, or "timeout". */
function howEnded(result: ChildResult): string {
  if (result.timedOut) return "timeout";
  return result.signal ?? String(result.code);
}

export async function runSoak(rs: Rs0, options: SoakOptions): Promise<SoakReport> {
  const log = options.log ?? (() => undefined);
  const plan = { seed: options.seed, durationS: options.durationS, minS: options.killMinS, maxS: options.killMaxS };
  const schedule = killSchedule(plan);
  // Images must outlive the run: a restart replays events up to a minute old.
  const scenario = await openScenario(rs, "soak", { imageExpiryS: options.durationS + 3600 });
  const childExits: Record<string, number> = {};
  const ended = (result: ChildResult) => {
    const how = howEnded(result);
    childExits[how] = (childExits[how] ?? 0) + 1;
  };
  let kills = 0;
  let restarts = 0;
  const workload = startWorkload(scenario.db, { seed: options.seed, ratePerS: options.ratePerS ?? 20 });
  let stopped: Awaited<ReturnType<typeof workload.stop>> | null = null;

  // A bridge that streams until it is killed; `done` tells whether it ended by itself.
  const childTimeoutMs = (options.durationS + 900) * 1000;
  const startBridge = () => {
    const handle: ChildProcessHandle = scenario.start(["run"], { timeoutMs: childTimeoutMs });
    const state = { handle, finished: false };
    void handle.done.then(() => (state.finished = true));
    return state;
  };
  let bridge = startBridge();

  /** SIGKILLs the running bridge (or records how it ended by itself). */
  const killBridge = async () => {
    if (!bridge.finished) {
      bridge.handle.kill();
      kills += 1;
    }
    ended(await bridge.handle.done);
  };

  try {
    const started = Date.now();
    for (const at of schedule) {
      await sleepUntil(started + at * 1000);
      await killBridge();
      bridge = startBridge();
      restarts += 1;
      log(`kill ${kills} at ${Math.round(at)} s`);
    }
    await sleepUntil(started + options.durationS * 1000);
    stopped = await workload.stop();
    log(`workload stopped: ${stopped.operations} operations, ${stopped.transactions} transactions, ${stopped.errors} errors`);

    const { end, tail } = await writeEnd(scenario.db);
    await killBridge();
    const catchUpStarted = Date.now();
    const last = await scenario.run(["run"], { until: end, timeoutMs: (options.catchUpTimeoutS ?? 300) * 1000 });
    restarts += 1;
    ended(last);
    const catchUpS = Math.round((Date.now() - catchUpStarted) / 1000);
    log(`catch-up ${howEnded(last)} in ${catchUpS} s`);

    await options.beforeOracle?.(scenario);
    const reference = await readReference(scenario.db, scenario.startAt, tail);
    const found = await oracle(scenario, reference, { final: end });
    const { state, reason } = await storeState(scenario);
    const base: SoakReport = {
      schema: "sync-bridge-soak/v1",
      seed: options.seed,
      durationS: options.durationS,
      killMinS: options.killMinS,
      killMaxS: options.killMaxS,
      backend: ON_PG ? "pg" : "pglite",
      plannedKills: schedule.length,
      kills,
      restarts,
      childExits,
      writes: stopped,
      caughtUp: last.code === 0 && !last.timedOut,
      catchUpS,
      finalState: state,
      finalReason: reason,
      oracle: {
        groups: found.groups,
        compared: found.compared,
        diffs: found.diffs,
        v1Diffs: found.v1Diffs,
        missing: found.missing,
        extra: found.extra,
        typedMismatches: found.typedMismatches,
        rebuilt: found.rebuilt,
        problems: found.problems,
      },
      namespaces: Object.keys(COLLECTIONS),
    };
    const report: SoakReport = { ...base, ...soakVerdict(base) };
    assertSoakReportValueFree(report);
    return report;
  } finally {
    if (stopped === null) await workload.stop();
    if (!bridge.finished) bridge.handle.kill();
    await bridge.handle.done.catch(() => undefined);
    await scenario.close();
  }
}
