// Contract for check-migration-sql.mjs (#3047).
//
// float8::numeric is lossy: PG's float8_numeric keeps 15 significant digits,
// so 0.30000000000000004 becomes 0.3. Plan I3 stores every money double as its
// shortest round-trip decimal and bans the cast in migration SQL. The allowed
// path goes through float8 text output, which is shortest round-trip:
// ((x::float8 + $1::float8)::text)::numeric.
//
// The last test runs the real script over this repository, so this file is
// the ban itself, not only a test of the scanner.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  findLossyCasts,
  isMigrationSqlTarget,
} from "./check-migration-sql.mjs";

const script = fileURLToPath(
  new URL("./check-migration-sql.mjs", import.meta.url),
);
const repoRoot = fileURLToPath(new URL("..", import.meta.url));

const lines = (text) => findLossyCasts(text).map((finding) => finding.line);

test("reports every spelling of a float cast straight into numeric", () => {
  for (const sql of [
    "SELECT amount::float8::numeric FROM t",
    "SELECT amount::double precision::numeric FROM t",
    "SELECT amount::FLOAT4::NUMERIC(12, 2) FROM t",
    "SELECT amount::real::decimal FROM t",
    "SELECT amount::float::numeric FROM t",
    "SELECT amount::pg_catalog.float8::numeric FROM t",
    "SELECT CAST(amount AS float8)::numeric FROM t",
    "SELECT CAST(amount AS double precision)::numeric FROM t",
    "SELECT (amount::float8)::numeric FROM t",
    "SELECT ((data->>'amount')::float8)::numeric FROM t",
    "SELECT (amount::float8 + 1)::numeric FROM t",
    "SELECT CAST(amount::float8 AS numeric) FROM t",
    "SELECT CAST(CAST(amount AS float8) AS numeric(20, 6)) FROM t",
    "SELECT '1.5'::float8::numeric",
    "SELECT amount::float(53)::numeric FROM t",
    "SELECT amounts::float8[]::numeric[] FROM t",
    "SELECT numeric(amount::float8) FROM t",
    "SELECT pg_catalog.numeric(CAST(amount AS float8)) FROM t",
  ]) {
    assert.deepEqual(lines(sql), [1], sql);
  }
});

test("reports the cast inside a TypeScript sql template", () => {
  const source = [
    "export const move = sql`",
    "  UPDATE balance",
    "  SET amount = ${next}::float8::numeric",
    "`;",
  ].join("\n");
  assert.deepEqual(findLossyCasts(source), [
    { line: 3, excerpt: "SET amount = ${next}::float8::numeric" },
  ]);
});

test("allows the shortest-text path and casts that are not float to numeric", () => {
  for (const sql of [
    "SET amount = ((amount::float8 + $1::float8)::text)::numeric",
    "SELECT CAST((amount::float8 + $1::float8)::text AS numeric)",
    "SELECT amount::numeric, $1::numeric, '12.34'::numeric FROM t",
    "SELECT amount::float8 FROM t",
    "SELECT amount::float8::text::numeric FROM t",
    "SELECT a::float8 + b::numeric FROM t",
    "SELECT CAST(amount AS numeric) FROM t",
    "CREATE TABLE t (amount numeric(20, 6), rate float8)",
    "SELECT CAST(amount AS numeric(20, 6)) FROM t",
    "SELECT amount::float8[] FROM t",
    "SELECT numeric(amount::text) FROM t",
  ]) {
    assert.deepEqual(lines(sql), [], sql);
  }
});

test("ignores the cast when it is only named in a comment", () => {
  const sql = [
    "-- never amount::float8::numeric: it keeps 15 digits",
    "/* nor CAST(x AS float8)::numeric */",
    "SELECT ((amount::float8 + $1::float8)::text)::numeric;",
  ].join("\n");
  assert.deepEqual(lines(sql), []);
  const source = "// float8::numeric is banned\nconst a = 1;\n";
  assert.deepEqual(lines(source), []);
});

const codeLines = (text) =>
  findLossyCasts(text, "packages/db/src/moves.ts").map(
    (finding) => finding.line,
  );

test("a comment marker inside a SQL literal does not hide the casts after it", () => {
  for (const [sql, expected] of [
    [
      [
        "INSERT INTO ledger (note, amount)",
        "SELECT 'imported -- from mongo', (doc->>'amount')::float8::numeric FROM staging;",
      ].join("\n"),
      [2],
    ],
    [
      [
        "SELECT '/*', 1;",
        "UPDATE t SET a = b::float8::numeric;",
        "UPDATE t SET c = d::float8::numeric;",
        "SELECT '*/';",
      ].join("\n"),
      [2, 3],
    ],
    ["SELECT E'it\\'s -- here', a::float8::numeric;", [1]],
    ['SELECT "a--b", c::float8::numeric FROM t;', [1]],
    ["SELECT $q$ -- data $q$, a::float8::numeric;", [1]],
  ]) {
    assert.deepEqual(lines(sql), expected, sql);
  }
});

test("SQL block comments nest, and dollar-quoted bodies are scanned", () => {
  const nested = [
    "/* outer /* inner */ still a::float8::numeric */",
    "SELECT b::float8::numeric;",
  ].join("\n");
  assert.deepEqual(lines(nested), [2]);
  const body = [
    "CREATE FUNCTION f() RETURNS trigger AS $fn$",
    "BEGIN",
    "  -- NEW.a := NEW.b::float8::numeric would be lossy",
    "  NEW.a := NEW.b::float8::numeric;",
    "  RETURN NEW;",
    "END",
    "$fn$ LANGUAGE plpgsql;",
  ].join("\n");
  assert.deepEqual(lines(body), [4]);
});

test("a comment marker inside a code literal does not hide the casts after it", () => {
  const glob = [
    'const MIGRATIONS_GLOB = "migrations/*.sql";',
    "export const move = sql`",
    "  UPDATE balance SET amount = ${next}::float8::numeric",
    "`;",
    "export const other = sql`UPDATE b SET a = ${n}::double precision::numeric`;",
    "/** Applies the moves. */",
    "export function apply() {}",
  ].join("\n");
  assert.deepEqual(codeLines(glob), [3, 5]);
  const flags = [
    'const args = ["--single-transaction"];',
    "for (let i = n; i > 0; i--) await sql`UPDATE t SET a = ${i}::float8::numeric`;",
  ].join("\n");
  assert.deepEqual(codeLines(flags), [2]);
  const regex = [
    "const stars = /[/*]/g;",
    "export const q = sql`SELECT a::float8::numeric`;",
    "/** doc */",
  ].join("\n");
  assert.deepEqual(codeLines(regex), [2]);
});

test("comments in code and in its sql templates are still ignored", () => {
  const source = [
    "// x::float8::numeric is banned",
    "/* so is CAST(x AS float8)::numeric */",
    "export const q = sql`",
    "  -- never ${x}::float8::numeric",
    "  /* nor ${y}::float8::numeric */",
    "  SELECT ${z}::numeric, ${label ? `${tag}` : '}'}",
    "`;",
  ].join("\n");
  assert.deepEqual(codeLines(source), []);
});

test("selects SQL anywhere and code only under the migration workspaces", () => {
  for (const path of [
    "packages/db/migrations/0001_init.sql",
    "apps/api/scripts/report.sql",
    "packages/db/src/encoder.ts",
    "packages/data-model/src/transform.ts",
    "apps/sync-bridge/src/apply.mjs",
    "apps/migration-compare/src/point/history.ts",
    "scripts/migration/backfill.mjs",
  ]) {
    assert.equal(isMigrationSqlTarget(path), true, path);
  }
  for (const path of [
    "apps/api/src/withdraw/withdraw.service.ts",
    "packages/money/src/scale.ts",
    "docs/migration/README.md",
    "scripts/check-migration-sql.test.mjs",
  ]) {
    assert.equal(isMigrationSqlTarget(path), false, path);
  }
});

test("scans the migration-loader workspace, which writes every row by COPY (#3022)", () => {
  for (const path of [
    "apps/migration-loader/bin/migration-loader.ts",
    "apps/migration-loader/src/ports/psql.ts",
    "apps/migration-loader/bench/load.ts",
  ]) {
    assert.equal(isMigrationSqlTarget(path), true, path);
  }
  assert.equal(isMigrationSqlTarget("apps/migration-loader/README.md"), false);
  assert.equal(isMigrationSqlTarget("apps/migration-loader-x/src/a.ts"), false);
});

function repo() {
  const root = mkdtempSync(join(tmpdir(), "migration-sql-"));
  execFileSync("git", [
    "-c",
    "init.defaultBranch=main",
    "init",
    "--quiet",
    root,
  ]);
  return root;
}

function track(root, relative, contents) {
  const full = join(root, relative);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, contents);
  execFileSync("git", ["-C", root, "add", "--", relative]);
}

test("the CLI fails on a tracked violation and names the file and line", () => {
  const root = repo();
  try {
    track(
      root,
      "packages/db/migrations/0001.sql",
      "SELECT 1;\nSELECT x::float8::numeric;\n",
    );
    track(
      root,
      "packages/db/src/ok.ts",
      "export const a = sql`SELECT $1::numeric`;\n",
    );
    // Lexed as code: `i--` is not a SQL comment here.
    track(
      root,
      "scripts/migration/backfill.mjs",
      "for (let i = n; i > 0; i--) await sql`SET a = ${i}::float8::numeric`;\n",
    );
    const run = spawnSync(process.execPath, [script], {
      cwd: root,
      encoding: "utf8",
    });
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stdout, /packages\/db\/migrations\/0001\.sql:2/);
    assert.match(run.stdout, /scripts\/migration\/backfill\.mjs:1/);
    assert.match(run.stdout, /scanned 3 files, 2 findings/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the CLI reports the scanned count when clean and exits 2 outside git", () => {
  const root = repo();
  try {
    const clean = spawnSync(process.execPath, [script], {
      cwd: root,
      encoding: "utf8",
    });
    assert.equal(clean.status, 0, clean.stderr);
    assert.match(clean.stdout, /scanned 0 files, 0 findings/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const outside = mkdtempSync(join(tmpdir(), "migration-sql-nogit-"));
  try {
    const run = spawnSync(process.execPath, [script], {
      cwd: outside,
      encoding: "utf8",
      env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(outside) },
    });
    assert.equal(run.status, 2, run.stdout);
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});

test("this repository has no float8::numeric in migration SQL", () => {
  const run = spawnSync(process.execPath, [script], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /scanned \d+ files, 0 findings/);
});
