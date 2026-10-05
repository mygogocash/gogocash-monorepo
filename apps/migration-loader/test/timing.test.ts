import assert from "node:assert/strict";
import { test } from "node:test";

import { budgetCheck, FREEZE_WINDOW_MS, timed } from "../src/timing.ts";

const MINUTE = 60_000;

test("the default freeze window is 30 minutes and its budget is a third of it", () => {
  assert.equal(FREEZE_WINDOW_MS, 1_800_000);
  const result = budgetCheck({ t_etl_ms: 6 * MINUTE, t_verify_ms: 4 * MINUTE });
  assert.deepEqual(result, {
    budget_ms: 600_000,
    total_ms: 600_000,
    result: "PASS",
  });
});

test("one millisecond over the budget fails", () => {
  const result = budgetCheck({
    t_etl_ms: 6 * MINUTE,
    t_verify_ms: 4 * MINUTE + 1,
  });
  assert.equal(result.budget_ms, 600_000);
  assert.equal(result.total_ms, 600_001);
  assert.equal(result.result, "FAIL");
});

test("a custom freeze window sets its own budget, rounded down", () => {
  assert.deepEqual(
    budgetCheck({ t_etl_ms: 10 * MINUTE, t_verify_ms: 5 * MINUTE }, 45 * MINUTE),
    { budget_ms: 900_000, total_ms: 900_000, result: "PASS" },
  );
  assert.equal(
    budgetCheck({ t_etl_ms: 0, t_verify_ms: 33_334 }, 100_000).result,
    "FAIL",
  );
  assert.equal(budgetCheck({ t_etl_ms: 0, t_verify_ms: 0 }, 100_000).budget_ms, 33_333);
});

test("non-finite or negative input throws", () => {
  const bad: readonly unknown[] = [NaN, Infinity, -Infinity, -1, "600000", null, undefined];
  for (const value of bad) {
    assert.throws(
      () => budgetCheck({ t_etl_ms: value as number, t_verify_ms: 0 }),
      RangeError,
    );
    assert.throws(
      () => budgetCheck({ t_etl_ms: 0, t_verify_ms: value as number }),
      RangeError,
    );
    // An explicit undefined window is the default window, by JS default
    // parameter rules; it is asserted below instead.
    if (value === undefined) continue;
    assert.throws(
      () => budgetCheck({ t_etl_ms: 0, t_verify_ms: 0 }, value as number),
      RangeError,
    );
  }
  assert.equal(
    budgetCheck({ t_etl_ms: 0, t_verify_ms: 0 }, undefined).budget_ms,
    600_000,
  );
  assert.throws(() => budgetCheck({ t_etl_ms: 0, t_verify_ms: 0 }, 0), RangeError);
});

test("timed measures one call with the given clock", async () => {
  const ticks = [1_000, 1_250];
  const clock = () => ticks.shift()!;
  const { value, ms } = await timed(clock, async () => "done");
  assert.equal(value, "done");
  assert.equal(ms, 250);
});

test("timed rethrows and never returns a timing for a failed call", async () => {
  let reads = 0;
  const clock = () => (reads += 1) * 10;
  await assert.rejects(
    timed(clock, async () => {
      throw new Error("boom");
    }),
    /boom/,
  );
});
