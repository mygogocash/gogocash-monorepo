// The reverse mirror's stray-write detector (#3016 V5a): the classifier,
// which needs no database, and the detector suite on PGlite, one fresh
// in-memory database per test. The pg tier runs the same suite on
// postgres:17.
//
// Every key and value is synthetic; nothing here prints a value or a hash.

import assert from "node:assert/strict";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import type { ChangeOp } from "../../../packages/data-model/src/index.ts";
import type { MirrorSpec } from "../src/reverse/enqueue-trigger.ts";
import {
  classifyStray,
  compileStrayNamespaces,
  StrayError,
  type StrayMode,
  type StrayNamespace,
  type StraySpec,
  type StrayVerdict,
} from "../src/reverse/stray/classify.ts";
import { createStrayDetector, createStrayIdHasher } from "../src/reverse/stray/detector.ts";
import { pgliteSqlClient } from "./support/pglite.ts";
import { ACCOUNTS_PATHS, ID_A, ID_B } from "./support/reverse-consumer-suite.ts";
import { assertValueFree, PLANTED } from "./support/reverse-echo-suite.ts";
import { ACCOUNTS_NS, ACCOUNTS_SPEC } from "./support/reverse-enqueue-suite.ts";
import { ID_KEY, reverseStraySuite } from "./support/reverse-stray-suite.ts";

reverseStraySuite(async () => {
  const db = new PGlite();
  return {
    sql: pgliteSqlClient(db),
    roles: { forward: "stray_forward" },
    close: () => db.close(),
  };
}, "pglite");

// --------------------------------------------------------- the classifier

const NAMESPACE: StrayNamespace = { mirror: ACCOUNTS_SPEC, paths: ACCOUNTS_PATHS };
const SPEC: StraySpec = compileStrayNamespaces([NAMESPACE]).get(ACCOUNTS_NS)!;
const PROFILE = [...ACCOUNTS_PATHS.profile!].sort();
const ALL = ["core", "profile", "links"];
const EVERY_PATH = ALL.flatMap((group) => ACCOUNTS_PATHS[group]!).sort();

interface Row {
  readonly name: string;
  readonly mode?: StrayMode;
  readonly owned: readonly string[];
  readonly op: ChangeOp | null;
  readonly paths: readonly string[];
  /** The groups whose echo the fake ledger finds. */
  readonly matching: readonly string[];
  readonly verdict: StrayVerdict;
  /** The groups matchEcho is asked about, in order. */
  readonly calls: readonly string[];
}

const NOT_PG_OWNED: StrayVerdict = { kind: "not-pg-owned" };
const echo = (...groups: string[]): StrayVerdict => ({ kind: "echo", groups });
const stray = (groups: string[], paths: string[]): StrayVerdict => ({ kind: "stray", groups, paths });

const TABLE: readonly Row[] = [
  // Route A, one group (profile) PG-owned.
  {
    name: "an update of Mongo-owned paths only",
    owned: ["profile"],
    op: "update",
    paths: ["tier", "score"],
    matching: [],
    verdict: NOT_PG_OWNED,
    calls: [],
  },
  {
    name: "an update of a PG-owned path, echoed",
    owned: ["profile"],
    op: "update",
    paths: ["displayName"],
    matching: ["profile"],
    verdict: echo("profile"),
    calls: ["profile"],
  },
  {
    name: "an update of a PG-owned path, unmatched",
    owned: ["profile"],
    op: "update",
    paths: ["displayName"],
    matching: [],
    verdict: stray(["profile"], ["displayName"]),
    calls: ["profile"],
  },
  {
    name: "an update of Mongo- and PG-owned paths, unmatched: only the PG-owned paths are reported",
    owned: ["profile"],
    op: "update",
    paths: ["tier", "email", "displayName", "links"],
    matching: [],
    verdict: stray(["profile"], ["displayName", "email"]),
    calls: ["profile"],
  },
  {
    name: "an undeclared field while core, the extras group, is Mongo-owned",
    owned: ["profile"],
    op: "update",
    paths: ["nickname"],
    matching: [],
    verdict: NOT_PG_OWNED,
    calls: [],
  },
  {
    name: "an insert equal to Postgres on the PG-owned paths, echoed (an upsert)",
    owned: ["profile"],
    op: "insert",
    paths: [],
    matching: ["profile"],
    verdict: echo("profile"),
    calls: ["profile"],
  },
  {
    name: "an insert equal to Postgres on the PG-owned paths, unmatched",
    owned: ["profile"],
    op: "insert",
    paths: [],
    matching: [],
    verdict: NOT_PG_OWNED,
    calls: ["profile"],
  },
  {
    name: "an insert that differs on a PG-owned path, unmatched",
    owned: ["profile"],
    op: "insert",
    paths: ["email", "tier"],
    matching: [],
    verdict: stray(["profile"], ["email"]),
    calls: ["profile"],
  },
  {
    name: "a replace that differs on a PG-owned path, echoed",
    owned: ["profile"],
    op: "replace",
    paths: ["prefs"],
    matching: ["profile"],
    verdict: echo("profile"),
    calls: ["profile"],
  },
  {
    name: "a replace that differs on a PG-owned path, unmatched",
    owned: ["profile"],
    op: "replace",
    paths: ["prefs", "tier"],
    matching: [],
    verdict: stray(["profile"], ["prefs"]),
    calls: ["profile"],
  },
  {
    name: "a replace that differs on Mongo-owned paths only, unmatched",
    owned: ["profile"],
    op: "replace",
    paths: ["tier"],
    matching: [],
    verdict: NOT_PG_OWNED,
    calls: ["profile"],
  },
  {
    name: "a delete, echoed",
    owned: ["profile"],
    op: "delete",
    paths: PROFILE,
    matching: ["profile"],
    verdict: echo("profile"),
    calls: ["profile"],
  },
  {
    name: "a delete, unmatched: every PG-owned path",
    owned: ["profile"],
    op: "delete",
    paths: [],
    matching: [],
    verdict: stray(["profile"], PROFILE),
    calls: ["profile"],
  },
  {
    name: "a folded upsert (no op) that differs on a PG-owned path, unmatched",
    owned: ["profile"],
    op: null,
    paths: ["tags"],
    matching: [],
    verdict: stray(["profile"], ["tags"]),
    calls: ["profile"],
  },
  {
    name: "a folded upsert (no op) equal to Postgres, echoed",
    owned: ["profile"],
    op: null,
    paths: [],
    matching: ["profile"],
    verdict: echo("profile"),
    calls: ["profile"],
  },
  // Route A, two groups PG-owned.
  {
    name: "an update over two PG-owned groups, one echoed: the other is the stray",
    owned: ["profile", "links"],
    op: "update",
    paths: ["links", "displayName"],
    matching: ["profile"],
    verdict: stray(["links"], ["links"]),
    calls: ["profile", "links"],
  },
  {
    name: "an update over two PG-owned groups, both echoed",
    owned: ["links", "profile"],
    op: "update",
    paths: ["links", "displayName"],
    matching: ["profile", "links"],
    verdict: echo("profile", "links"),
    calls: ["profile", "links"],
  },
  // Route A, every group PG-owned (whole ownership of one namespace).
  {
    name: "an undeclared field with the extras group PG-owned",
    owned: ALL,
    op: "update",
    paths: ["nickname", "other"],
    matching: [],
    verdict: stray(["core"], ["$undeclared"]),
    calls: ["core"],
  },
  {
    name: "an identical rewrite under whole ownership: no PG-owned difference",
    owned: ALL,
    op: "replace",
    paths: [],
    matching: [],
    verdict: NOT_PG_OWNED,
    calls: ALL,
  },
  {
    name: "no PG-owned group: nothing is asked",
    owned: [],
    op: "replace",
    paths: ["displayName"],
    matching: [],
    verdict: NOT_PG_OWNED,
    calls: [],
  },
  // Route B, the whole store PG-owned.
  {
    name: "Route B: a replace, every group echoed",
    mode: "whole-store",
    owned: ALL,
    op: "replace",
    paths: ["tier"],
    matching: ALL,
    verdict: echo(...ALL),
    calls: ALL,
  },
  {
    name: "Route B: an identical rewrite the mirror did not write",
    mode: "whole-store",
    owned: ALL,
    op: "replace",
    paths: [],
    matching: [],
    verdict: stray(ALL, EVERY_PATH),
    calls: ALL,
  },
  {
    name: "Route B: an update of one path",
    mode: "whole-store",
    owned: ALL,
    op: "update",
    paths: ["tier"],
    matching: [],
    verdict: stray(["core"], ["tier"]),
    calls: ALL,
  },
  {
    name: "Route B: a replace with one group unmatched",
    mode: "whole-store",
    owned: ALL,
    op: "replace",
    paths: [],
    matching: ["core", "links"],
    verdict: stray(["profile"], PROFILE),
    calls: ALL,
  },
  {
    name: "Route B: a delete, every group echoed",
    mode: "whole-store",
    owned: ALL,
    op: "delete",
    paths: EVERY_PATH,
    matching: ALL,
    verdict: echo(...ALL),
    calls: ALL,
  },
  {
    name: "Route B: an insert, unmatched",
    mode: "whole-store",
    owned: ALL,
    op: "insert",
    paths: ["email"],
    matching: [],
    verdict: stray(["profile"], ["email"]),
    calls: ALL,
  },
  {
    name: "Route B: an undeclared field",
    mode: "whole-store",
    owned: ALL,
    op: "update",
    paths: ["nickname"],
    matching: [],
    verdict: stray(["core"], ["$undeclared"]),
    calls: ALL,
  },
  {
    name: "Route B before the cutover: nothing PG-owned",
    mode: "whole-store",
    owned: [],
    op: "update",
    paths: ["tier"],
    matching: [],
    verdict: NOT_PG_OWNED,
    calls: [],
  },
];

/** A fake ledger: finds the echo of `matching` groups, records each question, and checks it was asked with the group's paths. */
function fakeMatch(matching: readonly string[]) {
  const calls: string[] = [];
  return {
    calls,
    matchEcho: async (group: string, paths: readonly string[]) => {
      calls.push(group);
      assert.deepEqual(paths, ACCOUNTS_PATHS[group], `matchEcho is asked with ${group}'s paths`);
      return matching.includes(group);
    },
  };
}

for (const row of TABLE) {
  test(`classify: ${row.name}`, async () => {
    const { calls, matchEcho } = fakeMatch(row.matching);
    const verdict = await classifyStray({
      mode: row.mode ?? "per-group",
      spec: SPEC,
      pgOwned: new Set(row.owned),
      event: { op: row.op, paths: row.paths },
      matchEcho,
    });
    assert.deepEqual(verdict, row.verdict);
    assert.deepEqual(calls, row.calls);
  });
}

async function rejectsStray(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof StrayError, `expected a StrayError ${code}, got ${String(error)}`);
    assert.equal(error.code, code);
    assertValueFree(error);
    return true;
  });
}

function throwsStray(fn: () => unknown, code: string): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof StrayError, `expected a StrayError ${code}, got ${String(error)}`);
    assert.equal(error.code, code);
    assertValueFree(error);
    return true;
  });
}

test("classify: fails closed on partial ownership in Route B, an ownership row no spec places, a bad event, and a failed match", async () => {
  const input = (overrides: Record<string, unknown>) =>
    classifyStray({
      mode: "per-group",
      spec: SPEC,
      pgOwned: new Set(["profile"]),
      event: { op: "update", paths: ["displayName"] },
      matchEcho: async () => false,
      ...overrides,
    } as Parameters<typeof classifyStray>[0]);

  await rejectsStray(input({ mode: "whole-store" }), "ownership-partial");
  await rejectsStray(input({ pgOwned: new Set(["profile", "ghost"]) }), "ownership-group-unknown");
  await rejectsStray(input({ mode: "report" }), "mode-invalid");
  await rejectsStray(input({ event: { op: "upsert", paths: [] } }), "event-invalid");
  await rejectsStray(input({ event: { op: "update", paths: "displayName" } }), "event-invalid");
  await rejectsStray(input({ event: { op: "update", paths: [1] } }), "event-invalid");
  // A ledger failure propagates, so the forward group halts rather than guessing.
  await assert.rejects(
    input({
      matchEcho: async () => {
        throw new Error("synthetic ledger failure");
      },
    }),
    /synthetic ledger failure/,
  );
  // A matchEcho answer that is not a boolean is refused rather than taken as true or false.
  await rejectsStray(input({ matchEcho: async () => "yes" }), "match-invalid");
});

// ------------------------------------------------------------ the specs

const spec = (overrides: Partial<MirrorSpec>): MirrorSpec => ({ ...ACCOUNTS_SPEC, ...overrides });

test("compile: a namespace the detector cannot place fails closed, value-free", () => {
  throwsStray(() => compileStrayNamespaces([{ mirror: spec({ ns: "not a namespace" }), paths: ACCOUNTS_PATHS }]), "ns-invalid");
  throwsStray(() => compileStrayNamespaces([NAMESPACE, NAMESPACE]), "ns-duplicate");
  const paths = (extra: Record<string, readonly string[]>) => ({ ...ACCOUNTS_PATHS, ...extra });
  throwsStray(() => compileStrayNamespaces([{ mirror: ACCOUNTS_SPEC, paths: paths({ links: [] }) }]), "paths-invalid");
  throwsStray(() => compileStrayNamespaces([{ mirror: ACCOUNTS_SPEC, paths: paths({ ghost: ["x"] }) }]), "paths-invalid");
  throwsStray(() => compileStrayNamespaces([{ mirror: ACCOUNTS_SPEC, paths: paths({ links: ["links", "tier"] }) }]), "paths-invalid");
  const { links: _links, ...missing } = ACCOUNTS_PATHS;
  throwsStray(() => compileStrayNamespaces([{ mirror: ACCOUNTS_SPEC, paths: missing }]), "paths-invalid");
  // A declared path must have the stored path shape, so a stray row can name it.
  for (const bad of ["first name", "a.b", "$set", "_id", "a,b", PLANTED, "x".repeat(65), "", "ñame"]) {
    throwsStray(() => compileStrayNamespaces([{ mirror: ACCOUNTS_SPEC, paths: paths({ links: [bad] }) }]), "paths-invalid");
  }
  // A stray row stores at most 512 names (the table's CHECK): every declared
  // path and $undeclared must fit, or a delete's row would fail on the hot path.
  const others = ACCOUNTS_PATHS.core!.length + ACCOUNTS_PATHS.profile!.length;
  const many = (count: number) => paths({ links: Array.from({ length: count }, (_, i) => `f${i}`) });
  assert.equal(compileStrayNamespaces([{ mirror: ACCOUNTS_SPEC, paths: many(511 - others) }]).get(ACCOUNTS_NS)!.groupOfPath.size, 511);
  throwsStray(() => compileStrayNamespaces([{ mirror: ACCOUNTS_SPEC, paths: many(512 - others) }]), "paths-invalid");
  // Exactly one group holds the extras columns: undeclared fields belong to it.
  const withoutExtras = spec({
    groups: ACCOUNTS_SPEC.groups.map((group) => ({ ...group, columns: group.columns.filter((column) => !column.startsWith("_extra")) })),
  });
  throwsStray(() => compileStrayNamespaces([{ mirror: withoutExtras, paths: ACCOUNTS_PATHS }]), "extras-invalid");
  const twoExtras = spec({
    groups: ACCOUNTS_SPEC.groups.map((group) =>
      group.name === "links" ? { ...group, columns: [...group.columns, "_extra_bson"] } : group,
    ),
  });
  throwsStray(() => compileStrayNamespaces([{ mirror: twoExtras, paths: ACCOUNTS_PATHS }]), "extras-invalid");

  assert.deepEqual(SPEC.groups, ALL);
  assert.equal(SPEC.extrasGroup, "core");
  assert.deepEqual(SPEC.paths.get("profile"), ACCOUNTS_PATHS.profile);
});

// ------------------------------------------------------------ the id HMAC

test("id HMAC: 32 keyed bytes over the namespace and the document key; the key is copied and checked", () => {
  const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
  const key = new Uint8Array(ID_KEY);
  const ids = createStrayIdHasher(key);
  const a = ids.hash(ACCOUNTS_NS, ID_A);
  assert.equal(a.length, 32);
  assert.equal(hex(ids.hash(ACCOUNTS_NS, ID_A)), hex(a));
  assert.notEqual(hex(ids.hash(ACCOUNTS_NS, ID_B)), hex(a));
  assert.notEqual(hex(ids.hash("gogocash.other", ID_A)), hex(a));
  assert.notEqual(hex(createStrayIdHasher(new Uint8Array(32).fill(0x3d)).hash(ACCOUNTS_NS, ID_A)), hex(a));
  // Not a plain hash of the key text: without the key it cannot be recomputed.
  assert.ok(!hex(a).includes(ID_A));
  // Later changes to the caller's buffer do not reach the hasher.
  key.fill(0);
  assert.equal(hex(ids.hash(ACCOUNTS_NS, ID_A)), hex(a));

  for (const bad of [new Uint8Array(31), "a".repeat(32), null]) {
    throwsStray(() => createStrayIdHasher(bad as unknown as Uint8Array), "key-invalid");
  }
  throwsStray(() => ids.hash("not a namespace", ID_A), "ns-invalid");
  throwsStray(() => ids.hash(ACCOUNTS_NS, PLANTED), "event-invalid");
});

test("detector: refuses a bad key or mode at construction, and an unconfigured namespace or malformed event before any statement", async () => {
  const report = () => {};
  throwsStray(() => createStrayDetector({ namespaces: [NAMESPACE], mode: "per-group", idKey: new Uint8Array(16), report }), "key-invalid");
  throwsStray(() => createStrayDetector({ namespaces: [NAMESPACE], mode: "report" as StrayMode, idKey: ID_KEY, report }), "mode-invalid");
  const detector = createStrayDetector({ namespaces: [NAMESPACE], mode: "per-group", idKey: ID_KEY, report });
  const statements: string[] = [];
  const tx = {
    query: async (text: string) => {
      statements.push(text);
      return { rows: [], rowCount: 0 };
    },
  };
  const token = new Uint8Array([5, 0, 0, 0, 0]);
  const event = { ns: ACCOUNTS_NS, docId: ID_A, op: "update" as const, token, paths: ["displayName"] };
  const never = async () => assert.fail("no match before the event is checked");
  await rejectsStray(detector.inspect(tx, { ...event, ns: "gogocash.other" }, never), "ns-unconfigured");
  await rejectsStray(detector.inspect(tx, { ...event, docId: "has space" }, never), "event-invalid");
  await rejectsStray(detector.inspect(tx, { ...event, token: new Uint8Array(4) }, never), "event-invalid");
  await rejectsStray(detector.inspect(tx, { ...event, token: new Uint8Array([6, 0, 0, 0, 0]) }, never), "event-invalid");
  await rejectsStray(detector.inspect(tx, { ...event, op: "upsert" as unknown as ChangeOp }, never), "event-invalid");
  assert.deepEqual(statements, []);
  // A well-formed event reads ownership in the caller's transaction; with none PG-owned, it asks nothing.
  assert.deepEqual(await detector.inspect(tx, event, never), { kind: "not-pg-owned" });
  assert.equal(statements.length, 1);
  assert.match(statements[0]!, /FROM sync\.ownership/);
});
