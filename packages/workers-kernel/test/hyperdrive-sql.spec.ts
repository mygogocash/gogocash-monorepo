import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { HYPERDRIVE_SQL_RULES, hyperdriveSqlProblems, lintSource } from "./support/hyperdrive-sql.ts";

// The negative fixture is TS text that is never imported, so tsc, knip and vitest ignore it.
const FIXTURE = "packages/workers-kernel/test/fixtures/hyperdrive-sql-negative.ts.txt";
const fixtureText = readFileSync(new URL("./fixtures/hyperdrive-sql-negative.ts.txt", import.meta.url), "utf8");

describe("hyperdriveSqlProblems (program §4, A1.9)", () => {
  it.each([
    ["SET app.user_id = '1'", ["session-set"]],
    ["SET TIME ZONE 'UTC'", ["session-set"]],
    ["SELECT 1; SET lock_timeout = '2s'", ["session-set"]],
    ["SET search_path TO DEFAULT", ["session-set"]],
    ['SET "search_path" = x', ["session-set"]],
    ["RESET search_path", ["reset"]],
    ["RESET SESSION AUTHORIZATION", ["reset"]],
    ["PREPARE TRANSACTION 'x'", ["prepare"]],
    ["DEALLOCATE PREPARE q", ["deallocate"]],
    ["SELECT pg_catalog.pg_advisory_unlock_all()", ["advisory-lock"]],
    ["SELECT pg_catalog.set_config('a', $1, $2)", ["set-config"]],
    ["SELECT set_config('a', 'b')", ["set-config"]],
    ['LISTEN "jobs"', ["listen"]],
    ["CREATE FUNCTION f() RETURNS void LANGUAGE sql AS $$ LISTEN jobs $$", ["listen"]],
    ["CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$ BEGIN EXECUTE format('SELECT 1'); END $$", ["execute"]],
    ["CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$ BEGIN EXECUTE 'SET search_path = x'; END $$", ["execute"]],
    ["CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$ BEGIN PERFORM set_config('a','b',false); END $$", ["set-config"]],
  ])("bans %s", (sql, problems) => {
    expect(hyperdriveSqlProblems(sql)).toEqual(problems);
  });

  it.each([
    "BEGIN; SET LOCAL statement_timeout = '5s'; SELECT 1; COMMIT",
    "set local role customer_rw",
    "ALTER FUNCTION s.f(text) SET search_path = pg_catalog, pg_temp",
    "CREATE FUNCTION f() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$ SET search_path = pg_catalog, pg_temp",
    'SELECT "listen", "set" FROM t',
    "SELECT 1 /* LISTEN x; NOTIFY y */",
    "SELECT id FROM users WHERE id = $1 FOR UPDATE",
    "SELECT CASE WHEN a THEN 'x' ELSE 'y' END FROM t",
    "Set-Cookie",
    "Set your PIN to continue",
    "Listen to the announcement",
    "Notify me when it is back",
    "Prepare your documents",
    "Execute the payment",
    "Discard changes?",
    "Deallocate the budget",
    "Then reset your password",
  ])("allows %s", (sql) => {
    expect(hyperdriveSqlProblems(sql)).toEqual([]);
  });

  it("keeps the known limits visible: prose that matches a rule's grammar", () => {
    expect(hyperdriveSqlProblems("Set it to zero")).toEqual(["session-set"]);
    expect(hyperdriveSqlProblems("Reset password")).toEqual(["reset"]);
  });
});

describe("the negative fixture", () => {
  const lines = fixtureText.split("\n");
  const marked = (pattern: RegExp) =>
    lines.flatMap((line, index) => {
      const match = pattern.exec(line);
      return match ? [{ line: index + 1, rule: match[1] }] : [];
    });

  it("reports exactly the marked rule on every marked line and nothing else", () => {
    const expected = marked(/\/\/ expect: ([a-z-]+)\s*$/).map(({ line, rule }) => `${FIXTURE}:${line}: ${rule}`);
    const exempt = marked(/\/\/ hyperdrive-sql: not-sql\s*$/).map(({ line }) => `${FIXTURE}:${line}`);
    expect(expected).toHaveLength(17);
    expect(exempt).toHaveLength(1);
    expect(lintSource(FIXTURE, fixtureText)).toEqual({ problems: expected, exempt });
  });

  it("exercises every rule", () => {
    const rules = new Set(marked(/\/\/ expect: ([a-z-]+)\s*$/).map(({ rule }) => rule));
    expect([...rules].sort()).toEqual(Object.keys(HYPERDRIVE_SQL_RULES).sort());
  });
});
