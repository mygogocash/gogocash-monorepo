// The flip planner and executor on PGlite, one fresh in-memory database per
// test (#3016 V6b; ./support/flip-suite.ts), plus what needs no database: the
// input refused before any query, the plan digest, the confirmation rule and
// the ledger draft's checks.

import assert from "node:assert/strict";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { runFlip, type FlipInput } from "../src/flip/flip.ts";
import { MANIFEST_ROLES } from "../src/flip/grants.ts";
import {
  confirmationRefusal,
  planDigestOf,
  PlanError,
  renderLedgerDraft,
  type LedgerDraftInput,
  type PlanErrorCode,
} from "../src/flip/plan.ts";
import type { SqlClient } from "../src/sql/client.ts";
import { flipInput, flipSuite, NOTES_NS } from "./support/flip-suite.ts";
import { pgliteSqlClient } from "./support/pglite.ts";
import { ACCOUNTS_NS } from "./support/reverse-enqueue-suite.ts";

flipSuite(async () => {
  const db = new PGlite();
  return { sql: pgliteSqlClient(db), app: "app_rw", grants: MANIFEST_ROLES, close: () => db.close() };
}, "pglite");

/** A SqlClient that must never be reached: the input is checked before any query. */
const unreachable: SqlClient = {
  query: () => Promise.reject(new Error("unreachable")),
  transaction: () => Promise.reject(new Error("unreachable")),
};

const VALID: FlipInput = flipInput({ sql: unreachable, app: "app_rw", grants: MANIFEST_ROLES, close: async () => {} });

const ALL_GROUPS = [
  ...["core", "profile", "links"].map((group) => ({ ns: ACCOUNTS_NS, group })),
  { ns: NOTES_NS, group: "all" },
];

test("the input is refused before any query, naming the part and identifiers only", async () => {
  const profile = [{ ns: ACCOUNTS_NS, group: "profile" }];
  const cases: readonly (readonly [PlanErrorCode, Partial<FlipInput>])[] = [
    ["environment", { environment: "staging" as FlipInput["environment"] }],
    ["pg-fingerprint", { pgFingerprint: "postgres://synthetic" }],
    ["operator", { operator: "Operator Name" }],
    ["route", { route: "C" as FlipInput["route"] }],
    ["specs", { specs: [] }],
    ["scope", { scope: { label: "w8", groups: profile } }],
    ["scope", { scope: { label: "all", groups: profile } }],
    ["scope", { scope: { label: "w4", groups: [] } }],
    ["scope", { scope: { label: "w4", groups: [{ ns: ACCOUNTS_NS, group: "ghost" }] } }],
    ["scope", { scope: { label: "w4", groups: [...profile, ...profile] } }],
    // Route B moves every group of every namespace.
    ["scope", { route: "B", dmlRole: "app_rw", scope: { label: "all", groups: profile } }],
    ["roles", { appRoles: [] }],
    ["roles", { appRoles: ["App Role"] }],
    ["roles", { dmlRole: "app_rw" }],
    ["roles", { route: "B", dmlRole: "other_rw", scope: { label: "all", groups: ALL_GROUPS } }],
    ["constraints", { constraints: { statements: [] } }],
    ["constraints", { constraints: { statements: ["DROP TABLE app.accounts"] } }],
    ["constraints", { constraints: { statements: ["ALTER TABLE app.accounts ADD CONSTRAINT c FOREIGN KEY (id) REFERENCES app.notes ON DELETE CASCADE"] } }],
    ["constraints", { constraints: { statements: ["ALTER TABLE app.accounts VALIDATE CONSTRAINT c; DROP TABLE app.notes"] } }],
    ["barrier", { barrier: null as unknown as FlipInput["barrier"] }],
  ];
  for (const [code, overrides] of cases) {
    await assert.rejects(
      runFlip(unreachable, { ...VALID, ...overrides }),
      (error: unknown) => error instanceof PlanError && error.code === code,
      `${code} ${JSON.stringify(overrides)}`,
    );
  }
  await assert.rejects(
    runFlip(unreachable, VALID, { confirmPlanDigest: "not-a-digest" }),
    (error: unknown) => error instanceof PlanError && error.code === "confirm-plan-digest",
  );
  // A value-shaped scope entry is not echoed.
  await assert.rejects(
    runFlip(unreachable, { ...VALID, scope: { label: "w4", groups: [{ ns: "secret value@example.invalid", group: "x y" }] } }),
    (error: unknown) => error instanceof PlanError && !error.message.includes("secret"),
  );
});

test("the plan digest is order-free over keys and changes with any fact", () => {
  const facts = { a: "1", b: ["x", "y"], c: null, d: true };
  const digest = planDigestOf(facts);
  assert.match(digest, /^[0-9a-f]{16}$/);
  assert.equal(planDigestOf({ d: true, c: null, b: ["x", "y"], a: "1" }), digest);
  for (const changed of [{ ...facts, a: "2" }, { ...facts, b: ["y", "x"] }, { ...facts, c: "0" }, { ...facts, d: false }]) {
    assert.notEqual(planDigestOf(changed), digest);
  }
});

test("production needs the digest confirmed; preview checks one when given", () => {
  assert.equal(confirmationRefusal("production", "aaaaaaaaaaaaaaaa", undefined), "confirmation-required");
  assert.equal(confirmationRefusal("production", "aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb"), "plan-digest-mismatch");
  assert.equal(confirmationRefusal("production", "aaaaaaaaaaaaaaaa", "aaaaaaaaaaaaaaaa"), null);
  assert.equal(confirmationRefusal("preview", "aaaaaaaaaaaaaaaa", undefined), null);
  assert.equal(confirmationRefusal("preview", "aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb"), "plan-digest-mismatch");
});

test("the ledger draft refuses a wrong-shaped field or a value the ledger checker rejects, naming fields and rules only", () => {
  const draft: LedgerDraftInput = {
    stepId: "cutover-switch",
    environment: "production",
    scope: "w4",
    planDigest: "0123456789abcdef",
    operator: "ops.synthetic",
    preCounts: "scope_pg_owned=0/1, outbox=0",
    postCounts: "scope_pg_owned=1/1, outbox=0",
    appliedAt: "2026-10-05T10:20:00Z",
    summary: `sync-bridge flip moved scope w4 (${NOTES_NS}).`,
  };
  assert.match(renderLedgerDraft(draft), /^scope: w4$/m);
  assert.throws(() => renderLedgerDraft({ ...draft, scope: "w9" }), /scope: wrong shape/);
  assert.throws(() => renderLedgerDraft({ ...draft, stepId: "flip-w4" as LedgerDraftInput["stepId"] }), /step_id: wrong shape/);
  assert.throws(() => renderLedgerDraft({ ...draft, preCounts: "one" }), /pre_counts: wrong shape/);
  assert.throws(
    () => renderLedgerDraft({ ...draft, summary: "a document 65b0000000000000000000a1 moved" }),
    (error: unknown) => error instanceof TypeError && /24-hex id/.test(error.message) && !error.message.includes("65b0"),
  );
});
