import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { OFFERS_BY_IDS_SQL } from "../../db/src/ddl/offers-by-ids.ts";
import { ADMIN_SESSION_DEFINERS, ADMIN_SESSION_SNAPSHOT_QUERY, adminSessionSql } from "../../db/src/ddl/admin-session.ts";
import { W1_PUBLIC_READS, w1PublicReadsSql } from "../../db/src/ddl/w1-public-reads.ts";
import { W1_READS, w1ReadsSql } from "../../db/src/ddl/w1-reads.ts";
import {
  HYPERDRIVE_SQL_RULES,
  closureOf,
  hyperdriveSqlProblems,
  lintFiles,
  lintSource,
  lintWorkerSql,
  sqlLiterals,
  workerSqlFiles,
} from "./support/hyperdrive-sql.ts";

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
    ["SET search_path FROM CURRENT", ["session-set"]],
    ['SET "search_path" FROM CURRENT', ["session-set"]],
    ["SET app.user_id FROM CURRENT", ["session-set"]],
    ["DO $$ BEGIN SET statement_timeout FROM CURRENT; END $$", ["session-set"]],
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
    ["SET SCHEMA 'app'", ["session-set"]],
    ["SET SCHEMA app", ["session-set"]],
    ["SET NAMES 'UTF8'", ["session-set"]],
    ["SET XML OPTION DOCUMENT", ["session-set"]],
    ["RESET TIME ZONE", ["reset"]],
    ["DO $$ DECLARE q text; r text; BEGIN EXECUTE q INTO r; END $$", ["execute"]],
    ["DO $$ DECLARE q text; BEGIN EXECUTE q USING 1; END $$", ["execute"]],
    ["DO $$ DECLARE q text; BEGIN EXECUTE (q); END $$", ["execute"]],
    ["DO $$ DECLARE a text; BEGIN EXECUTE a || ' x'; END $$", ["execute"]],
    ["CREATE FUNCTION f() RETURNS SETOF int LANGUAGE plpgsql AS $$ BEGIN RETURN QUERY EXECUTE 'SELECT 1'; END $$", ["execute"]],
    ["DO $$ DECLARE q text; r int; BEGIN FOR r IN EXECUTE q LOOP END LOOP; END $$", ["execute"]],
    // pg_settings' update rule calls set_config(name, setting, false): a session SET.
    ["UPDATE pg_settings SET setting = 'x' WHERE name = 'search_path'", ["session-set"]],
    ["update pg_catalog.pg_settings set setting = '5s' where name = 'statement_timeout'", ["session-set"]],
    ['UPDATE "pg_settings" SET setting = 1', ["session-set"]],
    ["UPDATE ONLY pg_settings AS s SET setting = '1' WHERE s.name = 'x'", ["session-set"]],
    ["DO $$ BEGIN UPDATE pg_settings SET setting = 'x' WHERE name = 'y'; END $$", ["session-set"]],
    // A custom GUC whose first part is local, transaction or constraints is a session SET, not SET LOCAL.
    ["SET local.user_id = '1'", ["session-set"]],
    ["SET transaction.tag TO 'x'", ["session-set"]],
    ["SET constraints.mode = 'x'", ["session-set"]],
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
    "Reset your password",
    "Set names for your cards",
    "GRANT EXECUTE ON FUNCTION s.f(text) TO admin_rw",
    "DO $$ BEGIN GRANT EXECUTE ON FUNCTION s.f(text) TO admin_rw; REVOKE EXECUTE ON FUNCTION s.g() FROM PUBLIC; END $$",
    "DO $$ BEGIN GRANT SELECT, EXECUTE ON FUNCTION s.f(text) TO admin_rw; END $$",
    "CREATE FUNCTION f() RETURNS int LANGUAGE sql SET search_path FROM CURRENT AS $$ SELECT 1 $$",
    "ALTER FUNCTION f() SET search_path FROM CURRENT",
    "BEGIN; SET LOCAL search_path FROM CURRENT; COMMIT",
    "Set location from current position",
    "UPDATE app_config.settings SET value = $1 WHERE id = $2",
    "UPDATE pg_settings_audit SET seen = true",
    "UPDATE other.pg_settings SET setting = 'x'",
    "SET CONSTRAINTS ALL DEFERRED",
    "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE",
  ])("allows %s", (sql) => {
    expect(hyperdriveSqlProblems(sql)).toEqual([]);
  });

  it("keeps the known limits visible: prose that matches a rule's grammar", () => {
    expect(hyperdriveSqlProblems("Set it to zero")).toEqual(["session-set"]);
    expect(hyperdriveSqlProblems("Set it from current")).toEqual(["session-set"]);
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

describe("today's Worker SQL", () => {
  const files = workerSqlFiles();
  const sourceOf = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
  const reasons = () => Object.entries(HYPERDRIVE_SQL_RULES).map(([rule, why]) => `${rule}: ${why}`).join("\n");

  it("walks every module a Hyperdrive Worker bundles", () => {
    for (const path of [
      "packages/db/src/ddl/w1-reads.ts",
      "packages/db/src/ddl/w1-public-reads.ts",
      "packages/db/src/ddl/offers-by-ids.ts",
      "packages/db/src/ddl/admin-session.ts",
      "apps/customer-api/src/w1/countries.ts",
      "apps/admin-api/src/admin/session-snapshot.ts",
      "packages/workers-kernel/src/sql.ts",
      // Reached only through @gogocash/edge-kit's and @gogocash/contracts' re-exports, so each
      // edge of the walk is pinned: a workspace specifier or an export-from that stops being followed drops it.
      "packages/edge-kit/src/redact.ts",
      "packages/contracts/src/index.ts",
    ]) {
      expect(files, path).toContain(path);
    }
    // 113 today. A smaller closure means an import edge stopped being followed; lower this only in a reviewed change.
    expect(files.length).toBeGreaterThanOrEqual(113);
    expect(files.filter((path) => /\.spec\.[cm]?[jt]s$/.test(path))).toEqual([]);
    expect(files.filter((path) => path.includes("node_modules"))).toEqual([]);
    for (const path of ["packages/db/src/ddl/emit.ts", "packages/db/src/ddl/triggers.ts", "packages/db/src/ddl/mongo-key.ts"]) {
      expect(files, path).not.toContain(path);
    }
    for (const path of files) {
      expect(
        /^(?:packages\/|apps\/customer-api\/|apps\/admin-api\/)/.test(path),
        `a Hyperdrive Worker now bundles ${path}, which does not start the packages job: add it to ci.yml's packages filter, the pre-push PACKAGES triggers and this list in one change`,
      ).toBe(true);
    }
  });

  it("sees the statements it must lint", () => {
    const literalsOf = (path: string) => sqlLiterals(sourceOf(path)).map(({ text }) => text);
    expect(literalsOf("packages/db/src/ddl/w1-reads.ts")).toContain(W1_READS.countriesList.body);
    expect(literalsOf("apps/customer-api/src/w1/countries.ts")).toContain(W1_PUBLIC_READS.countriesList.body);
    expect(literalsOf("packages/db/src/ddl/admin-session.ts")).toContain(ADMIN_SESSION_SNAPSHOT_QUERY);
  });

  it("finds no banned construct and no exemption in any Worker string", () => {
    expect(lintWorkerSql(), reasons()).toEqual({ problems: [], exempt: [] });
  });

  it("finds none in what the Workers send or call at run time", () => {
    expect(Object.keys(W1_READS)).toHaveLength(15);
    expect(Object.keys(W1_PUBLIC_READS)).toHaveLength(10);
    expect(ADMIN_SESSION_DEFINERS).toHaveLength(2);
    const sent: string[] = [
      ...Object.values(W1_READS).flatMap((read) => [read.body, read.call]),
      ...Object.values(W1_PUBLIC_READS).flatMap((read) => [read.body, read.call]),
      ...ADMIN_SESSION_DEFINERS.map((definer) => definer.body),
      ADMIN_SESSION_SNAPSHOT_QUERY,
      OFFERS_BY_IDS_SQL,
      w1ReadsSql(),
      w1PublicReadsSql(),
      adminSessionSql(),
    ];
    expect(sent).toHaveLength(57);
    for (const statement of sent) {
      expect(hyperdriveSqlProblems(statement), statement).toEqual([]);
    }
  });
});

// Wrangler 4.146.0 bundles .sql, .txt and .html imports as Text modules (its DEFAULT_MODULE_RULES),
// so a Worker can send SQL from one. The importers are .txt, so tsc, knip and vitest ignore them.
describe("a Text module a Worker imports", () => {
  const FIXTURE_DIR = "packages/workers-kernel/test/fixtures/hyperdrive-sql-import";
  const IMPORTER = `${FIXTURE_DIR}/importer.ts.txt`;
  const IMPORTED_SQL = `${FIXTURE_DIR}/reads.sql`;
  const BINARY_IMPORTER = `${FIXTURE_DIR}/binary-importer.ts.txt`;

  it("is walked into, and its banned statements are reported at line 1", () => {
    expect(closureOf([IMPORTER])).toEqual([IMPORTED_SQL, IMPORTER].sort());
    expect(lintFiles(closureOf([IMPORTER]))).toEqual({
      problems: [`${IMPORTED_SQL}:1: session-set`, `${IMPORTED_SQL}:1: advisory-lock`],
      exempt: [],
    });
  });

  it("refuses an import the lint cannot read, instead of dropping it", () => {
    expect(() => closureOf([BINARY_IMPORTER])).toThrow(`${BINARY_IMPORTER}: cannot lint ./payload.bin`);
  });
});
