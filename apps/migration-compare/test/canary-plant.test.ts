import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CanaryPlantError,
  plantActionsFromPlanText,
  plantReceiptOf,
  PLANT_FORMAT,
} from "../src/canary/plant.ts";
import { PLAN_FORMAT, planCanaries, seedOfHex } from "../src/canary/plan.ts";

const SEED = seedOfHex("ab".repeat(16))!;
const NIGHT = "2026-10-05";
const DATABASE = "gogocash";

test("plantActionsFromPlanText expands each mode into the right actions", () => {
  const plan = planCanaries({ night: NIGHT, database: DATABASE, seed: SEED, count: 3 });
  const planted = plantActionsFromPlanText(plan.planText);
  assert.equal(planted.ns, `${DATABASE}.sync_canary`);
  assert.equal(planted.night, NIGHT);
  assert.deepEqual(planted.counts, {
    "withheld-insert": 1,
    "withheld-update": 1,
    "withheld-delete": 1,
  });
  assert.equal(planted.actions.length, 5); // insert + (insert,update) + (insert,delete)
  assert.deepEqual(
    planted.actions.map((action) => action.kind),
    ["insert", "insert", "update", "insert", "delete"],
  );
  const receipt = plantReceiptOf(planted, planted.actions.length);
  assert.equal(receipt.format, PLANT_FORMAT);
  assert.equal(receipt.applied, 5);
  assert.equal(JSON.stringify(receipt).includes("$oid"), false);
});

test("a malformed plan is refused by code only", () => {
  assert.throws(() => plantActionsFromPlanText("{"), (error) => {
    assert.ok(error instanceof CanaryPlantError);
    assert.equal(error.code, "plan-malformed");
    assert.equal(error.message, "plan-malformed");
    return true;
  });
  assert.throws(
    () => plantActionsFromPlanText(JSON.stringify({ format: "other", night: NIGHT, ns: "a.b", canaries: [] })),
    (error) => error instanceof CanaryPlantError && error.code === "plan-format",
  );
  assert.throws(
    () =>
      plantActionsFromPlanText(
        JSON.stringify({ format: PLAN_FORMAT, night: NIGHT, ns: `${DATABASE}.sync_canary`, canaries: [] }),
      ),
    (error) => error instanceof CanaryPlantError && error.code === "plan-empty",
  );
});
