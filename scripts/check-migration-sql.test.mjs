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

test("selects SQL anywhere and code only under the migration workspaces", () => {
  for (const path of [
    "packages/db/migrations/0001_init.sql",
    "apps/api/scripts/report.sql",
    "packages/db/src/encoder.ts",
    "packages/data-model/src/transform.ts",
    "apps/sync-bridge/src/apply.mjs",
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
    const run = spawnSync(process.execPath, [script], {
      cwd: root,
      encoding: "utf8",
    });
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stdout, /packages\/db\/migrations\/0001\.sql:2/);
    assert.match(run.stdout, /scanned 2 files, 1 finding/);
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
