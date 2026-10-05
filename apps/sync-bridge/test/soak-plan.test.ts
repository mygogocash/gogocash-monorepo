// The soak's pure parts (#3020 S5): the seeded kill schedule, the verdict and
// the value-free report check. The soak itself runs in the rs0 tier
// (test/rs0/soak.rs0.test.ts) and as `npm run soak`.

import assert from "node:assert/strict";
import { test } from "node:test";

import { assertSoakReportValueFree, killSchedule, minimumKills, mulberry32, soakVerdict, type SoakReport } from "./soak/plan.ts";

test("mulberry32 is deterministic per seed, in [0, 1), and differs across seeds", () => {
  const a = mulberry32(7);
  const b = mulberry32(7);
  const c = mulberry32(8);
  const xs = Array.from({ length: 50 }, () => a());
  assert.deepEqual(xs, Array.from({ length: 50 }, () => b()));
  assert.notDeepEqual(xs, Array.from({ length: 50 }, () => c()));
  for (const x of xs) assert.ok(x >= 0 && x < 1);
  assert.ok(new Set(xs).size > 40);
});

test("the kill schedule is deterministic per seed, every gap is within [min, max], and it fills the duration", () => {
  for (const plan of [
    { seed: 7, durationS: 40, minS: 5, maxS: 12 },
    { seed: 2026, durationS: 3600, minS: 60, maxS: 720 },
    { seed: 1, durationS: 30, minS: 10, maxS: 10 },
  ]) {
    const schedule = killSchedule(plan);
    assert.deepEqual(killSchedule(plan), schedule);
    assert.ok(schedule.length >= minimumKills(plan), `${schedule.length} kills for ${JSON.stringify(plan)}`);
    assert.equal(minimumKills(plan), Math.floor(plan.durationS / plan.maxS));
    let previous = 0;
    for (const at of schedule) {
      assert.ok(at - previous >= plan.minS - 1e-9 && at - previous <= plan.maxS + 1e-9, `gap ${at - previous}`);
      assert.ok(at <= plan.durationS);
      previous = at;
    }
    // No room for one more kill before the end.
    assert.ok(plan.durationS - previous < plan.maxS + 1e-9);
  }
  assert.notDeepEqual(killSchedule({ seed: 7, durationS: 3600, minS: 60, maxS: 720 }), killSchedule({ seed: 8, durationS: 3600, minS: 60, maxS: 720 }));
});

test("the kill schedule refuses a minimum under 1 s, a minimum over the maximum, and a non-positive duration", () => {
  for (const plan of [
    { seed: 1, durationS: 60, minS: 0.5, maxS: 10 },
    { seed: 1, durationS: 60, minS: 20, maxS: 10 },
    { seed: 1, durationS: 0, minS: 5, maxS: 10 },
    { seed: 1, durationS: Number.NaN, minS: 5, maxS: 10 },
  ]) {
    assert.throws(() => killSchedule(plan), RangeError, JSON.stringify(plan));
  }
});

/** A clean report: PASS. Each failure below changes one field. */
function clean(): SoakReport {
  return {
    schema: "sync-bridge-soak/v1",
    seed: 7,
    durationS: 40,
    killMinS: 5,
    killMaxS: 12,
    backend: "pglite",
    plannedKills: 4,
    kills: 4,
    restarts: 4,
    childExits: { SIGKILL: 4, "0": 1 },
    writes: { operations: 400, transactions: 30, errors: 0 },
    caughtUp: true,
    catchUpS: 3,
    finalState: "STREAMING",
    finalReason: null,
    oracle: {
      groups: 380,
      compared: 250,
      diffs: 0,
      v1Diffs: 0,
      missing: 0,
      extra: 0,
      typedMismatches: 0,
      rebuilt: 20,
      problems: [],
    },
    namespaces: ["docs", "plain", "siwenonces", "rate_limit_hits"],
  };
}

const withOracle = (patch: Record<string, unknown>) => ({ ...clean(), oracle: { ...clean().oracle, ...patch } }) as SoakReport;

test("the verdict is PASS only when everything is clean", () => {
  assert.deepEqual(soakVerdict(clean()), { verdict: "PASS", reasons: [] });
  const failures: Array<[string, SoakReport]> = [
    ["diffs", withOracle({ diffs: 1 })],
    ["missing", withOracle({ missing: 1 })],
    ["extra", withOracle({ extra: 2 })],
    ["typed", withOracle({ typedMismatches: 1 })],
    ["problems", withOracle({ problems: ["history-regressed at row 7"] })],
    ["nothing compared", withOracle({ compared: 0 })],
    ["no rebuild", withOracle({ rebuilt: 0 })],
    ["state", { ...clean(), finalState: "HALTED", finalReason: "sql-error" }],
    ["reseed", { ...clean(), finalState: "RESEED_REQUIRED", finalReason: "ChangeStreamHistoryLost" }],
    ["a halt", { ...clean(), childExits: { SIGKILL: 4, "4": 1, "0": 1 } }],
    ["a re-seed exit", { ...clean(), childExits: { SIGKILL: 4, "3": 1, "0": 1 } }],
    ["too few kills", { ...clean(), kills: 2, restarts: 2, childExits: { SIGKILL: 2, "0": 1 } }],
    ["restarts", { ...clean(), restarts: 3 }],
    ["catch-up", { ...clean(), caughtUp: false }],
    ["write errors", { ...clean(), writes: { operations: 400, transactions: 30, errors: 1 } }],
  ];
  for (const [what, report] of failures) {
    const verdict = soakVerdict(report);
    assert.equal(verdict.verdict, "FAIL", what);
    assert.ok(verdict.reasons.length > 0, what);
    // A FAIL report must still pass the value-free check, or it could not be written.
    assertSoakReportValueFree({ ...report, ...verdict });
  }
});

test("a report is value-free: allowlisted keys, counts, codes and namespace names only", () => {
  assertSoakReportValueFree(clean());
  assertSoakReportValueFree({ ...clean(), verdict: "PASS", reasons: [] });
  const leaks: Array<[string, unknown]> = [
    ["an unknown key", { ...clean(), document: { a: 1 } }],
    ["an ObjectId", withOracle({ problems: ["row 65a0000000000000000000a1 differs"] })],
    ["a Mongo URI", { ...clean(), backend: "mongodb://127.0.0.1:27017/x" }],
    ["a Postgres URL", withOracle({ problems: ["postgres://postgres@127.0.0.1/x"] })],
    ["a nested unknown key", withOracle({ sample: "x" })],
    ["a long string", withOracle({ problems: ["x".repeat(300)] })],
    ["a quoted value", withOracle({ problems: ['nonce "abc"'] })],
  ];
  for (const [what, report] of leaks) {
    assert.throws(() => assertSoakReportValueFree(report), what);
  }
});
