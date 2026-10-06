// The §7.4 withheld-event hook (#3017): load the canary plan, refuse anything
// that is not `<database>.sync_canary`, and match one event per canary.
// Synthetic plans and ids only; nothing here prints a value.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { BSON, Int32, ObjectId } from "mongodb";

import {
  CANARY_PLAN_FORMAT,
  CanaryWithholdError,
  canaryDocumentKey,
  loadCanaryWithhold,
  loadCanaryWithholdFromConfig,
  opOfMode,
  type CanaryMode,
  type CanaryWithholdErrorCode,
} from "../src/canary/withhold.ts";
import type { BridgeChange } from "../src/capture/fold.ts";

const NIGHT = "2026-10-06";
const DB = "gogocash";
const NS = `${DB}.sync_canary`;
const INSERT_HEX = "aa".repeat(12);
const UPDATE_HEX = "bb".repeat(12);
const DELETE_HEX = "cc".repeat(12);

let dir: string;
before(() => {
  dir = mkdtempSync(join(tmpdir(), "canary-withhold-"));
});
after(() => rmSync(dir, { recursive: true, force: true }));

function expectOf(mode: CanaryMode): { target: "raw"; path: string; kind: string } {
  switch (mode) {
    case "withheld-insert":
      return { target: "raw", path: "", kind: "missing-in-target" };
    case "withheld-update":
      return { target: "raw", path: "v", kind: "value" };
    case "withheld-delete":
      return { target: "raw", path: "", kind: "extra-in-target" };
    default: {
      const exhaustive: never = mode;
      return exhaustive;
    }
  }
}

function planText(
  ns: string,
  canaries: readonly { id: string; mode: CanaryMode }[],
): string {
  return `${JSON.stringify({
    format: CANARY_PLAN_FORMAT,
    night: NIGHT,
    ns,
    canaries: canaries.map((canary, k) => ({
      id: canary.id,
      mode: canary.mode,
      document: {
        _id: { $oid: canary.id.slice("objectId:".length) },
        night: NIGHT,
        n: { $numberInt: String(k) },
        v: { $numberInt: "0" },
      },
      update: canary.mode === "withheld-update" ? { $set: { v: { $numberInt: "1" } } } : null,
      expect: expectOf(canary.mode),
    })),
  })}\n`;
}

const THREE: readonly { id: string; mode: CanaryMode }[] = [
  { id: `objectId:${INSERT_HEX}`, mode: "withheld-insert" },
  { id: `objectId:${UPDATE_HEX}`, mode: "withheld-update" },
  { id: `objectId:${DELETE_HEX}`, mode: "withheld-delete" },
];

function writePlan(name: string, text: string): string {
  const path = join(dir, name);
  writeFileSync(path, text);
  return path;
}

function codeOf(fn: () => unknown): CanaryWithholdErrorCode {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof CanaryWithholdError, `expected a CanaryWithholdError, got ${String(error)}`);
    assert.ok(error.message === error.code || error.message.startsWith(`${error.code}: `));
    return error.code;
  }
  assert.fail("expected the loader to refuse");
}

function change(ns: string, hex: string, op: BridgeChange["op"]): BridgeChange {
  return {
    op,
    ns,
    documentKey: canaryDocumentKey(`objectId:${hex}`)!,
    postImage: op === "delete" ? null : BSON.serialize({ _id: new ObjectId(hex), v: new Int32(0) }),
    updateDescription: null,
  };
}

test("opOfMode maps each planted mode to the one CRUD op the hook withholds", () => {
  assert.equal(opOfMode("withheld-insert"), "insert");
  assert.equal(opOfMode("withheld-update"), "update");
  assert.equal(opOfMode("withheld-delete"), "delete");
});

test("a plan for the bridge database withholds exactly the three modes' events", () => {
  const path = writePlan("ok.json", planText(NS, THREE));
  const hook = loadCanaryWithhold(path, { database: DB });
  assert.equal(hook.ns, NS);
  assert.equal(hook.count, 3);
  assert.equal(hook.matches(change(NS, INSERT_HEX, "insert")), true);
  assert.equal(hook.matches(change(NS, INSERT_HEX, "update")), false, "a later write on a withheld-insert is out of contract");
  assert.equal(hook.matches(change(NS, UPDATE_HEX, "insert")), false);
  assert.equal(hook.matches(change(NS, UPDATE_HEX, "update")), true);
  assert.equal(hook.matches(change(NS, UPDATE_HEX, "delete")), false);
  assert.equal(hook.matches(change(NS, DELETE_HEX, "delete")), true);
  assert.equal(hook.matches(change(NS, DELETE_HEX, "insert")), false);
  assert.equal(hook.matches(change(`${DB}.users`, INSERT_HEX, "insert")), false);
  assert.equal(hook.matches(change(NS, "dd".repeat(12), "insert")), false);
});

test("unset, loadCanaryWithholdFromConfig returns null; a path loads against the URI database", () => {
  assert.equal(
    loadCanaryWithholdFromConfig({ canaryPlanFile: null, mongo: { database: DB } }),
    null,
  );
  const path = writePlan("from-config.json", planText(NS, THREE.slice(0, 1)));
  const hook = loadCanaryWithholdFromConfig({ canaryPlanFile: path, mongo: { database: DB } });
  assert.equal(hook?.count, 1);
  assert.equal(hook?.matches(change(NS, INSERT_HEX, "insert")), true);
});

test("a plan whose ns is not the bridge database.sync_canary is refused", () => {
  const cases: [string, string][] = [
    ["other.json", planText("other.sync_canary", THREE)],
    ["users.json", planText(`${DB}.users`, THREE)],
    ["nested.json", planText(`${DB}.sync_canary.x`, THREE)],
    ["admin.json", planText("admin.sync_canary", THREE)],
  ];
  for (const [name, text] of cases) {
    assert.equal(codeOf(() => loadCanaryWithhold(writePlan(name, text), { database: DB })), "canary-plan-ns", name);
  }
});

test("malformed, empty, duplicate and unreadable plans are refused with a code, never an id", () => {
  const SENTINEL = INSERT_HEX;
  assert.equal(codeOf(() => loadCanaryWithhold(join(dir, "absent.json"), { database: DB })), "canary-plan-unreadable");
  try {
    loadCanaryWithhold(join(dir, "missing-plan.json"), { database: DB });
    assert.fail("expected unreadable");
  } catch (error) {
    assert.ok(error instanceof CanaryWithholdError);
    assert.equal(error.message, "canary-plan-unreadable: missing-plan.json");
    assert.ok(!error.message.includes(dir));
  }
  assert.equal(
    codeOf(() => loadCanaryWithhold(writePlan("not-json.json", "{"), { database: DB })),
    "canary-plan-malformed",
  );
  assert.equal(
    codeOf(() =>
      loadCanaryWithhold(writePlan("format.json", planText(NS, THREE).replace(CANARY_PLAN_FORMAT, "other/v1")), {
        database: DB,
      }),
    ),
    "canary-plan-format",
  );
  assert.equal(
    codeOf(() => loadCanaryWithhold(writePlan("empty.json", planText(NS, [])), { database: DB })),
    "canary-plan-empty",
  );
  assert.equal(
    codeOf(() =>
      loadCanaryWithhold(writePlan("dup.json", planText(NS, [THREE[0]!, THREE[0]!])), { database: DB }),
    ),
    "canary-plan-duplicate",
  );
  const stringId = planText(NS, THREE).replace(`objectId:${INSERT_HEX}`, "string:6161");
  assert.equal(
    codeOf(() => loadCanaryWithhold(writePlan("string-id.json", stringId), { database: DB })),
    "canary-plan-entry",
  );
  for (const text of [
    codeOf(() => loadCanaryWithhold(writePlan("dup.json", planText(NS, [THREE[0]!, THREE[0]!])), { database: DB })),
  ]) {
    assert.ok(!String(text).includes(SENTINEL));
  }
  try {
    loadCanaryWithhold(writePlan("dup2.json", planText(NS, [THREE[0]!, THREE[0]!])), { database: DB });
    assert.fail("expected duplicate to throw");
  } catch (error) {
    assert.ok(error instanceof CanaryWithholdError);
    assert.ok(!error.message.includes(SENTINEL));
    assert.ok(!JSON.stringify(error).includes(SENTINEL));
  }
});
