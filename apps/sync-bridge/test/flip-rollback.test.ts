// The rollback planner and executor on PGlite, one fresh in-memory database
// per test (#3016 V6c; ./support/rollback-suite.ts), plus the input refused
// before any query.

import assert from "node:assert/strict";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { MANIFEST_ROLES } from "../src/flip/grants.ts";
import { PlanError, type PlanErrorCode } from "../src/flip/plan.ts";
import { runRollback, type RollbackInput } from "../src/flip/rollback.ts";
import type { SqlClient } from "../src/sql/client.ts";
import { flipInput } from "./support/flip-suite.ts";
import { pgliteSqlClient } from "./support/pglite.ts";
import { ACCOUNTS_NS } from "./support/reverse-enqueue-suite.ts";
import { rollbackSuite } from "./support/rollback-suite.ts";

rollbackSuite(async () => {
  const db = new PGlite();
  return { sql: pgliteSqlClient(db), app: "app_rw", grants: MANIFEST_ROLES, close: () => db.close() };
}, "pglite");

/** A SqlClient that must never be reached: the input is checked before any query. */
const unreachable: SqlClient = {
  query: () => Promise.reject(new Error("unreachable")),
  transaction: () => Promise.reject(new Error("unreachable")),
};

const consumer: RollbackInput["consumer"] = { drain: () => Promise.reject(new Error("unreachable")) };

const VALID: RollbackInput = {
  environment: "production",
  pgFingerprint: "0123456789abcdef",
  operator: "ops.synthetic",
  route: "A",
  scope: { label: "w4", groups: [{ ns: ACCOUNTS_NS, group: "profile" }] },
  specs: flipInput({ sql: unreachable, app: "app_rw", grants: MANIFEST_ROLES, close: async () => {} }).specs,
  appRoles: ["app_rw"],
  fenceRoles: ["app_rw"],
  consumer,
  maxBatches: 100,
};

test("the input is refused before any query, naming the part and identifiers only", async () => {
  const cases: readonly (readonly [PlanErrorCode, Partial<RollbackInput>])[] = [
    ["environment", { environment: "staging" as RollbackInput["environment"] }],
    ["scope", { scope: { label: "w4", groups: [{ ns: ACCOUNTS_NS, group: "ghost" }] } }],
    ["roles", { appRoles: [] }],
    ["roles", { fenceRoles: [] }],
    ["roles", { fenceRoles: ["App Role"] }],
    // Fencing the forward bridge would stop the stream that resumes at T_rb.
    ["roles", { fenceRoles: ["app_rw", "bridge_rw"] }],
    ["consumer", { consumer: {} as RollbackInput["consumer"] }],
    ["consumer", { maxBatches: 0 }],
    ["consumer", { maxBatches: 1.5 }],
  ];
  for (const [code, overrides] of cases) {
    await assert.rejects(
      runRollback(unreachable, { ...VALID, ...overrides }),
      (error: unknown) => error instanceof PlanError && error.code === code,
      `${code} ${JSON.stringify(overrides)}`,
    );
  }
  await assert.rejects(
    runRollback(unreachable, VALID, { confirmPlanDigest: "ABC" }),
    (error: unknown) => error instanceof PlanError && error.code === "confirm-plan-digest",
  );
});
