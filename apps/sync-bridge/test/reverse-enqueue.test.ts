// The reverse-mirror capture suite on PGlite (one fresh in-memory database
// per test), plus the generator's fail-closed spec checks, which need no
// database (#3016 V1).

import assert from "node:assert/strict";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import {
  enqueueTriggerStatements,
  MirrorSpecError,
  type MirrorSpec,
  type TableColumns,
} from "../src/reverse/enqueue-trigger.ts";
import { pgliteSqlClient } from "./support/pglite.ts";
import { ACCOUNTS_SPEC, reverseEnqueueSuite } from "./support/reverse-enqueue-suite.ts";

reverseEnqueueSuite(async () => {
  const db = new PGlite();
  return {
    sql: pgliteSqlClient(db),
    roles: { app: "app_rw", bridge: "bridge_rw" },
    close: () => db.close(),
  };
}, "pglite");

// ------------------------------------------------------- spec validation

const PARENT_COLUMNS = [
  "id",
  "tier",
  "balance",
  "score",
  "displayName",
  "email",
  "email_state",
  "prefs",
  "tags",
  "links_state",
  "_null_present",
  "_extra_ejson",
  "_extra",
  "_src_ts",
  "_image_source",
  "_migrated_at",
  "_row_hash",
];
const CHILD_COLUMNS = ["parent_id", "ordinal", "url", "_null_present", "_extra_ejson"];

const columnsOf = (
  parent: readonly string[] = PARENT_COLUMNS,
  child: readonly string[] | null = CHILD_COLUMNS,
): TableColumns =>
  new Map<string, readonly string[]>([
    ["accounts", parent],
    ...(child === null ? [] : [["accounts__links", child] as [string, readonly string[]]]),
  ]);

/** ACCOUNTS_SPEC with its groups (and anything else) replaced. */
const specWith = (patch: Partial<MirrorSpec>): MirrorSpec => ({ ...ACCOUNTS_SPEC, ...patch });

const groupsWith = (
  replace: Readonly<Record<string, Partial<MirrorSpec["groups"][number]>>>,
): MirrorSpec["groups"] =>
  ACCOUNTS_SPEC.groups.map((group) => ({ ...group, ...(replace[group.name] ?? {}) }));

function refuses(spec: MirrorSpec, code: string, columns: TableColumns = columnsOf()): void {
  assert.throws(
    () => enqueueTriggerStatements(spec, columns),
    (error: unknown) => error instanceof MirrorSpecError && error.code === code,
    code,
  );
}

test("the generator accepts the synthetic spec and names no role", () => {
  const statements = enqueueTriggerStatements(ACCOUNTS_SPEC, columnsOf());
  assert.ok(statements.length > 0);
  const text = statements.join("\n");
  assert.doesNotMatch(text, /session_user|current_user|bridge_rw/);
  // One statement per entry: nothing a caller must split.
  for (const statement of statements) assert.doesNotMatch(statement, /;\s*$/);
  // Deterministic: the same spec gives the same SQL.
  assert.deepEqual(enqueueTriggerStatements(ACCOUNTS_SPEC, columnsOf()), statements);
});

test("the generator fails closed on an unknown, unassigned, reserved or doubly assigned column", () => {
  refuses(specWith({ groups: groupsWith({ profile: { columns: ["displayName", "nickname"] } }) }), "column-unknown");
  // email, email_state, prefs and tags belong to no group.
  refuses(specWith({ groups: groupsWith({ profile: { columns: ["displayName"], presenceNames: ["displayName"] } }) }), "column-unassigned");
  refuses(specWith({ groups: groupsWith({ core: { columns: ["id", "tier", "balance", "score", "_extra_ejson", "_extra", "_src_ts"] } }) }), "column-reserved");
  refuses(specWith({ groups: groupsWith({ core: { columns: ["id", "tier", "balance", "score", "_extra_ejson", "_extra", "_null_present"] } }) }), "column-reserved");
  refuses(specWith({ groups: groupsWith({ links: { columns: ["links_state", "tier"] } }) }), "column-in-two-groups");
});

test("the generator fails closed on group names, empty groups and the id column", () => {
  refuses(specWith({ groups: [] }), "groups-missing");
  refuses(specWith({ groups: groupsWith({ links: { columns: [] } }) }), "group-empty");
  for (const name of ["Profile", "pro-file", "", "1profile", "a".repeat(64), "profile;"]) {
    refuses(specWith({ groups: groupsWith({ profile: { name } }) }), "group-name");
  }
  refuses(specWith({ groups: [...ACCOUNTS_SPEC.groups, { name: "core", columns: ["tier"] }] }), "group-duplicate");
  refuses(specWith({ idColumn: "missing_id" }), "id-column");
});

test("the generator fails closed on presence names", () => {
  refuses(specWith({ groups: groupsWith({ profile: { presenceNames: ["displayName", "tier"] } }) }), "presence-in-two-groups");
  for (const name of ["", "it's", "back\\slash", "tab\tname", "nul\u0000name"]) {
    refuses(specWith({ groups: groupsWith({ profile: { presenceNames: [name] } }) }), "presence-name");
  }
  refuses(
    ACCOUNTS_SPEC,
    "presence-without-column",
    columnsOf(PARENT_COLUMNS.filter((column) => column !== "_null_present")),
  );
});

test("the generator fails closed on child tables", () => {
  refuses(specWith({ children: [{ table: "accounts__links", group: "links", parentColumn: "owner_id" }] }), "child-parent-column");
  refuses(specWith({ children: [{ table: "accounts__links", group: "wallets" }] }), "child-group-unknown");
  refuses(specWith({ children: [{ table: "accounts", group: "links" }] }), "child-table");
  refuses(
    specWith({
      children: [
        { table: "accounts__links", group: "links" },
        { table: "accounts__links", group: "links" },
      ],
    }),
    "child-table",
  );
  refuses(ACCOUNTS_SPEC, "table-missing", columnsOf(PARENT_COLUMNS, null));
});

test("the generator fails closed on a malformed namespace or a missing table", () => {
  for (const ns of ["accounts", "gogocash.", ".accounts", "gogo'cash.accounts", "gogocash.acc ounts"]) {
    refuses(specWith({ ns }), "ns-shape");
  }
  refuses(specWith({ table: "nope" }), "table-missing");
});

test("two tables whose joined names look alike get different functions", () => {
  const functionOf = (schema: string, table: string) => {
    const spec: MirrorSpec = { ns: "gogocash.t", schema, table, groups: [{ name: "all", columns: ["id"] }] };
    const statement = enqueueTriggerStatements(spec, new Map([[table, ["id"]]]))[0]!;
    return /^CREATE OR REPLACE FUNCTION (\S+)\(\)/.exec(statement)?.[1];
  };
  const a = functionOf("app", "accounts__links");
  const b = functionOf("app__accounts", "links");
  assert.ok(a !== undefined && b !== undefined);
  assert.notEqual(a, b);
  assert.equal(functionOf("app", "accounts__links"), a);
});

test("a spec error names the rule and identifiers only", () => {
  try {
    enqueueTriggerStatements(specWith({ groups: groupsWith({ profile: { columns: ["displayName", "nickname"] } }) }), columnsOf());
    assert.fail("expected a MirrorSpecError");
  } catch (error) {
    assert.ok(error instanceof MirrorSpecError);
    assert.equal(error.message, "column-unknown accounts.nickname");
  }
});
