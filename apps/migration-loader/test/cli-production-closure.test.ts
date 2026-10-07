// The production install has no devDependencies: the Dockerfile and the
// rehearsal workflow both run `npm ci --omit=dev`, so @electric-sql/pglite
// (the test adapter's database) is absent there. These tests run the real
// executable in a child Node whose resolve hook refuses that package, as the
// production closure would, and require `load` and `verify` to work for
// --target psql: the PGlite adapter may only load when --target pglite is
// chosen.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { EXPECT_DB, REPO_ROOT } from "./support/loader-archive.ts";

const root = mkdtempSync(join(tmpdir(), "cli-closure-"));
test.after(() => rmSync(root, { recursive: true, force: true }));

const BIN = join(REPO_ROOT, "apps/migration-loader/bin/migration-loader.ts");
// A key stamped far in the future, so a purge or backfill ledgered later
// never makes the archive rule refuse it.
const KEY = "mongo/railway-2099-01-01T000000Z.archive.gz";
const DEV_ONLY = "@electric-sql/pglite";

// The hook throws the error Node throws for a package that is not installed.
const HOOK = join(root, "no-dev-dependencies.mjs");
writeFileSync(
  HOOK,
  [
    'import { registerHooks } from "node:module";',
    "registerHooks({",
    "  resolve(specifier, context, nextResolve) {",
    `    if (specifier === ${JSON.stringify(DEV_ONLY)} || specifier.startsWith(${JSON.stringify(`${DEV_ONLY}/`)})) {`,
    "      const error = new Error(`Cannot find package '${specifier}'`);",
    '      error.code = "ERR_MODULE_NOT_FOUND";',
    "      throw error;",
    "    }",
    "    return nextResolve(specifier, context);",
    "  },",
    "});",
    "",
  ].join("\n"),
);

function withoutDevDependencies(args: readonly string[]) {
  const result = spawnSync(process.execPath, ["--import", pathToFileURL(HOOK).href, ...args], {
    cwd: root,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: root },
    timeout: 60_000,
  });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

const common = (out: string) => [
  "--archive", join(root, "not-fetched.archive.gz"),
  "--archive-key", KEY,
  "--expect-db", EXPECT_DB,
  "--target", "psql",
  "--psql", join(root, "psql"),
  "--register-status", "any",
  "--out", join(root, out),
  "--check-args",
];

test("the resolve hook makes the PGlite package unresolvable, as in the --omit=dev install", () => {
  const adapter = pathToFileURL(join(REPO_ROOT, "apps/migration-loader/src/ports/pglite.ts")).href;
  const result = withoutDevDependencies(["--input-type=module", "-e", `await import(${JSON.stringify(adapter)});`]);
  assert.notEqual(result.code, 0);
  assert.match(result.err, /ERR_MODULE_NOT_FOUND/);
});

test("load --check-args --target psql runs without the PGlite package", () => {
  const result = withoutDevDependencies([BIN, "load", ...common("load")]);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /^load: arguments ok$/m);
});

test("verify --check-args --target psql runs without the PGlite package", () => {
  const report = join(root, "load-report.json");
  writeFileSync(report, JSON.stringify({ version: 1, relation: "v1", namespaces: [] }));
  const result = withoutDevDependencies([BIN, "verify", ...common("verify"), "--load-report", report]);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /^verify: arguments ok$/m);
});

test("archive-meta --check-args runs without the PGlite package", () => {
  const result = withoutDevDependencies([BIN, "archive-meta", "--archive", join(root, "not-fetched.archive.gz"), "--check-args"]);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /^archive-meta: arguments ok$/m);
});

test("apply-uniques --check-args --target psql runs without the PGlite package", () => {
  const report = join(root, "apply-load-report.json");
  writeFileSync(report, JSON.stringify({ version: 1, relation: "v1", namespaces: [], constraints: [] }));
  const result = withoutDevDependencies([BIN, "apply-uniques", ...common("apply"), "--load-report", report]);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /^apply-uniques: arguments ok$/m);
});

test("a load run reaches the psql port without the PGlite package, and stops at the missing PG* environment", () => {
  // No PG* variable is set, so the psql adapter refuses before it connects
  // or spawns anything; reaching that refusal proves the run path imported
  // the adapter and pg without PGlite.
  const archive = join(root, "empty.archive");
  writeFileSync(archive, "");
  const argv = common("run").filter((arg) => arg !== "--check-args");
  argv[argv.indexOf("--archive") + 1] = archive;
  const result = withoutDevDependencies([BIN, "load", ...argv]);
  assert.equal(result.code, 2, result.err);
  assert.match(result.err, /^load: connection-env$/m);
});
