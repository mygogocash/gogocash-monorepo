// The kill-and-resume soak's pure parts (#3020 S5): the seeded kill
// schedule, the report shape, the verdict and the value-free check every
// report passes before it is written. No I/O here.

export interface KillPlan {
  readonly seed: number;
  /** Seconds of workload; kills fall in (0, durationS]. */
  readonly durationS: number;
  /** The shortest and longest gap between kills, in seconds. */
  readonly minS: number;
  readonly maxS: number;
}

/** A small seeded PRNG (mulberry32): the same seed gives the same run. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function checkPlan(plan: KillPlan): void {
  const { durationS, minS, maxS } = plan;
  if (![durationS, minS, maxS, plan.seed].every(Number.isFinite)) throw new RangeError("the kill plan needs finite numbers");
  if (durationS <= 0) throw new RangeError("the soak needs a positive duration");
  if (minS < 1) throw new RangeError("kills need at least 1 s between them");
  if (minS > maxS) throw new RangeError("the shortest gap between kills is longer than the longest");
}

/** At least this many kills fit: each gap is at most maxS. */
export function minimumKills(plan: Pick<KillPlan, "durationS" | "maxS">): number {
  return Math.floor(plan.durationS / plan.maxS);
}

/**
 * When to SIGKILL the bridge, in seconds from the start: each gap is drawn
 * from [minS, maxS] by the seeded PRNG, until the next one would pass the
 * duration.
 */
export function killSchedule(plan: KillPlan): number[] {
  checkPlan(plan);
  const random = mulberry32(plan.seed);
  const schedule: number[] = [];
  let at = 0;
  for (;;) {
    const next = at + plan.minS + random() * (plan.maxS - plan.minS);
    if (next > plan.durationS) return schedule;
    schedule.push(next);
    at = next;
  }
}

/** What the end-of-run oracle found (test/e2e/harness.ts OracleReport, value-free fields only). */
export interface SoakOracle {
  readonly groups: number;
  readonly compared: number;
  readonly diffs: number;
  readonly v1Diffs: number;
  readonly missing: number;
  readonly extra: number;
  readonly typedMismatches: number;
  readonly rebuilt: number;
  readonly problems: readonly string[];
}

export interface SoakReport {
  readonly schema: "sync-bridge-soak/v1";
  readonly seed: number;
  readonly durationS: number;
  readonly killMinS: number;
  readonly killMaxS: number;
  readonly backend: "pglite" | "pg";
  readonly plannedKills: number;
  /** SIGKILLs sent to a running bridge. */
  readonly kills: number;
  /** Bridges started after a kill. */
  readonly restarts: number;
  /** How each bridge process ended: "SIGKILL", an exit code, or "timeout". */
  readonly childExits: Readonly<Record<string, number>>;
  readonly writes: { readonly operations: number; readonly transactions: number; readonly errors: number };
  /** The last bridge reached the end marker and exited 0. */
  readonly caughtUp: boolean;
  readonly catchUpS: number;
  readonly finalState: string;
  readonly finalReason: string | null;
  readonly oracle: SoakOracle;
  /** The workload's collection names. */
  readonly namespaces: readonly string[];
  readonly verdict?: "PASS" | "FAIL";
  readonly reasons?: readonly string[];
}

/**
 * PASS only when the mirror equals the source with 0 diffs, nothing is
 * missing or extra, the typed rows match, the oracle's history and count
 * checks hold, a delta rebuild ran, the store is STREAMING, no bridge halted
 * or asked for a re-seed, every kill was followed by a restart, the planned
 * minimum of kills happened, the bridge caught up, and no write failed.
 */
export function soakVerdict(report: SoakReport): { verdict: "PASS" | "FAIL"; reasons: string[] } {
  const reasons: string[] = [];
  const { oracle } = report;
  if (oracle.diffs > 0) reasons.push(`${oracle.diffs} documents differ from the source`);
  if (oracle.missing > 0) reasons.push(`${oracle.missing} source documents are missing`);
  if (oracle.extra > 0) reasons.push(`${oracle.extra} mirrored documents are not in the source`);
  if (oracle.typedMismatches > 0) reasons.push(`${oracle.typedMismatches} typed rows do not match raw.docs`);
  for (const problem of oracle.problems) reasons.push(`oracle: ${problem}`);
  if (oracle.compared === 0) reasons.push("no document was compared");
  if (oracle.rebuilt === 0) reasons.push("no group was applied through the delta rebuild");
  if (report.finalState !== "STREAMING") reasons.push(`the store is ${report.finalState}`);
  for (const [how, count] of Object.entries(report.childExits)) {
    if (how !== "SIGKILL" && how !== "0") reasons.push(`${count} bridge processes ended with ${how}`);
  }
  if ((report.childExits["0"] ?? 0) !== 1) reasons.push("the catch-up run did not end with exit 0 exactly once");
  const minimum = minimumKills({ durationS: report.durationS, maxS: report.killMaxS });
  if (report.kills < minimum) reasons.push(`${report.kills} kills, fewer than the schedule minimum of ${minimum}`);
  if (report.restarts !== report.kills) reasons.push(`${report.restarts} restarts for ${report.kills} kills`);
  if (!report.caughtUp) reasons.push("the bridge did not catch up to the end marker in time");
  if (report.writes.errors > 0) reasons.push(`${report.writes.errors} workload writes failed`);
  return { verdict: reasons.length === 0 ? "PASS" : "FAIL", reasons };
}

const KEYS: Readonly<Record<string, readonly string[]>> = {
  "": [
    "schema",
    "seed",
    "durationS",
    "killMinS",
    "killMaxS",
    "backend",
    "plannedKills",
    "kills",
    "restarts",
    "childExits",
    "writes",
    "caughtUp",
    "catchUpS",
    "finalState",
    "finalReason",
    "oracle",
    "namespaces",
    "verdict",
    "reasons",
  ],
  writes: ["operations", "transactions", "errors"],
  oracle: ["groups", "compared", "diffs", "v1Diffs", "missing", "extra", "typedMismatches", "rebuilt", "problems"],
};
/** Codes, counts, namespaces and plain words; no quote, @ or "//", so no URI or quoted value. */
const SAFE_TEXT = /^(?!.*\/\/)[A-Za-z0-9 ._:,()=<>/-]{0,200}$/;
/** An ObjectId's hex (or any longer hex run) is an identifier, never a code. */
const HEX_ID = /[0-9a-f]{24}/i;
const EXIT_KEY = /^(?:SIG[A-Z]{2,10}|timeout|[0-9]{1,3})$/;

function checkValue(value: unknown, where: string): void {
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`${where} is not a finite number`);
    return;
  }
  if (typeof value === "string") {
    if (!SAFE_TEXT.test(value) || HEX_ID.test(value)) throw new Error(`${where} is not a value-free string`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      if (typeof item === "object" && item !== null) throw new Error(`${where}[${index}] is not a scalar`);
      checkValue(item, `${where}[${index}]`);
    });
    return;
  }
  throw new Error(`${where} is not a scalar`);
}

/**
 * Throws unless the report has only the allowlisted keys and its strings are
 * codes, counts and names: never an ObjectId, a connection string or a
 * document value. Checked before a report is written or printed.
 */
export function assertSoakReportValueFree(report: unknown): void {
  const walk = (value: unknown, path: string) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${path || "the report"} is not an object`);
    for (const [key, child] of Object.entries(value)) {
      const where = path === "" ? key : `${path}.${key}`;
      if (path === "childExits") {
        if (!EXIT_KEY.test(key)) throw new Error(`${where} is not an exit`);
        checkValue(child, where);
        continue;
      }
      if (!(KEYS[path] ?? []).includes(key)) throw new Error(`${where} is not an allowlisted key`);
      if (key === "childExits" || ((key === "writes" || key === "oracle") && path === "")) walk(child, key);
      else checkValue(child, where);
    }
  };
  walk(report, "");
}
