import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// The compare reads two tables the sync bridge owns. Its test schema is a
// copy, so a bridge change that is not mirrored here would let the compare
// pass against tables production no longer has.
const BRIDGE = new URL("../../sync-bridge/src/state/sync-schema.sql", import.meta.url);
const COPY = new URL("./support/sync-schema.sql", import.meta.url);
const TABLES = ["sync.checkpoint_history", "raw.docs"];

/** Each CREATE statement naming `table`, with comments and spacing normalised. */
function statementsFor(sql: string, table: string): string[] {
  const statements: string[] = [];
  for (const statement of sql.replace(/--[^\n]*/g, "").split(/;\s*\n/)) {
    const text = statement.replace(/\s+/g, " ").trim();
    if (/^CREATE (?:TABLE|UNIQUE INDEX|INDEX)\b/.test(text) && new RegExp(`\\b${table.replace(".", "\\.")}\\b`).test(text)) {
      statements.push(text);
    }
  }
  return statements;
}

test("the test schema repeats the sync bridge's checkpoint_history and raw.docs DDL exactly", () => {
  const bridge = readFileSync(BRIDGE, "utf8");
  const copy = readFileSync(COPY, "utf8");
  for (const table of TABLES) {
    const expected = statementsFor(bridge, table);
    assert.ok(expected.length > 0, `the bridge schema must create ${table}`);
    assert.deepEqual(statementsFor(copy, table), expected, `${table} drifted from apps/sync-bridge`);
  }
});
