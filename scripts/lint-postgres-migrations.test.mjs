// Tests for scripts/lint-postgres-migrations.mjs, the Postgres migration
// linter (#6408 Part 4). The script runs Squawk, installed in tools/squawk from
// that folder's own lockfile, on the SQL files the migration runner applies
// (apps/api/src/data-access/postgres/migrations), with the repository's
// settings in tools/squawk/squawk.toml.
//
// Run: npm run test:postgres-migration-lint
// The first run installs tools/squawk (npm ci from its lockfile, scripts off).
//
// The fixture tests run the script the way CI does, as a command. The other
// tests import it inside the test body, so each test fails on its own while the
// script is missing.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(repoRoot, "scripts/lint-postgres-migrations.mjs");
const fixtures = join(repoRoot, "scripts/fixtures/postgres-migrations");
const migrationsDir = join(
  repoRoot,
  "apps/api/src/data-access/postgres/migrations",
);
const toolDir = join(repoRoot, "tools/squawk");

const scratch = mkdtempSync(join(tmpdir(), "lint-postgres-migrations-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

function lint(args, { cwd = repoRoot } = {}) {
  const run = spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: "utf8",
  });
  return { status: run.status, out: `${run.stdout}${run.stderr}` };
}

function loadLinter() {
  return import(pathToFileURL(script).href);
}

function scratchFile(name, text) {
  const file = join(scratch, name);
  writeFileSync(file, text);
  return file;
}

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

const TIMEOUTS =
  "SET LOCAL lock_timeout = '5s';\nSET LOCAL statement_timeout = '60s';\n";
const INDEX_ON_EXISTING_TABLE =
  "CREATE INDEX members_email_idx ON members (email);\n";

// The fixtures: what takes a table lock is refused, a safe file passes

test("refuses an index built on an existing table without CONCURRENTLY", () => {
  const { status, out } = lint([join(fixtures, "index-without-concurrently.sql")]);
  assert.equal(status, 1, out);
  assert.match(
    out,
    /index-without-concurrently\.sql:6:1 require-concurrent-index-creation: /,
  );
});

test("refuses a column added with a volatile default, which rewrites the table", () => {
  const { status, out } = lint([join(fixtures, "volatile-default.sql")]);
  assert.equal(status, 1, out);
  assert.match(out, /volatile-default\.sql:6:58 adding-field-with-default: /);
});

test("refuses a lock taken with no lock_timeout and no statement_timeout", () => {
  const { status, out } = lint([join(fixtures, "no-lock-timeout.sql")]);
  assert.equal(status, 1, out);
  assert.match(out, /no-lock-timeout\.sql:3:1 require-lock-timeout: /);
  assert.match(out, /no-lock-timeout\.sql:3:1 require-statement-timeout: /);
});

test("refuses a file that opens or ends a transaction: the runner already runs each file in one", () => {
  const { status, out } = lint([join(fixtures, "own-transaction.sql")]);
  assert.equal(status, 1, out);
  assert.match(out, /own-transaction\.sql:5:1 transaction-nesting: /);
  assert.match(out, /own-transaction\.sql:7:1 transaction-nesting: /);
});

test("passes a safe migration, integer counts included", () => {
  const { status, out } = lint([join(fixtures, "safe.sql")]);
  assert.equal(status, 0, out);
  assert.match(out, /Squawk 2\.72\.0 checked 1 file\(s\): clean\./);
  assert.doesNotMatch(out, /safe\.sql:\d+:\d+ /);
});

test("run through a symlink, it still checks: no silent exit 0", () => {
  // Node runs the main module from its real path, while process.argv[1] keeps
  // the link, so a plain path comparison would skip main() and exit 0.
  const link = join(scratch, "lint-through-a-link.mjs");
  symlinkSync(script, link);
  const run = spawnSync(
    process.execPath,
    [link, join(fixtures, "index-without-concurrently.sql")],
    { cwd: repoRoot, encoding: "utf8" },
  );
  const out = `${run.stdout}${run.stderr}`;
  assert.equal(run.status, 1, out);
  assert.match(out, /require-concurrent-index-creation: /);
});

test("one refused file fails a run that also checks a safe one", () => {
  const { status, out } = lint([
    join(fixtures, "safe.sql"),
    join(fixtures, "index-without-concurrently.sql"),
  ]);
  assert.equal(status, 1, out);
  assert.match(out, /require-concurrent-index-creation/);
  assert.match(out, /1 problem\(s\) in the 2 file\(s\) checked\./);
});

// The settings are the repository's, whoever runs it and from where

test("the settings file is pinned: PostgreSQL 18, each file in one transaction, prefer-bigint-over-int off", () => {
  assert.equal(
    readFileSync(join(toolDir, "squawk.toml"), "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "" && !line.startsWith("#"))
      .join("\n"),
    [
      'pg_version = "18.0"',
      "assume_in_transaction = true",
      'excluded_rules = ["prefer-bigint-over-int"]',
    ].join("\n"),
  );
});

test("a .squawk.toml in the working directory changes nothing", () => {
  const decoy = join(scratch, "decoy");
  mkdirSync(decoy);
  writeFileSync(
    join(decoy, ".squawk.toml"),
    'excluded_rules = ["require-concurrent-index-creation", "transaction-nesting"]\nassume_in_transaction = false\n',
  );
  for (const [fixture, rule] of [
    ["index-without-concurrently.sql", "require-concurrent-index-creation"],
    ["own-transaction.sql", "transaction-nesting"],
  ]) {
    const { status, out } = lint([join(fixtures, fixture)], { cwd: decoy });
    assert.equal(status, 1, `${fixture}: ${out}`);
    assert.match(out, new RegExp(`${rule}: `), `${fixture}: ${out}`);
  }
});

// The comments that would switch the linter off

test("refuses an ignore comment that names no rule, and the comment that drops the transaction", () => {
  for (const [name, comment] of [
    ["bare-ignore.sql", "-- squawk-ignore\n"],
    ["bare-ignore-file.sql", "-- squawk-ignore-file\n"],
    ["bare-ignore-block.sql", "/* squawk-ignore-file */\n"],
    ["bare-ignore-tight.sql", "--squawk-ignore\n"],
    ["bare-ignore-with-reason.sql", "-- squawk-ignore -- a reason but no rule\n"],
    ["disable-transaction.sql", "-- squawk-disable-assume-in-transaction\n"],
  ]) {
    const file = scratchFile(name, TIMEOUTS + comment + INDEX_ON_EXISTING_TABLE);
    const { status, out } = lint([file]);
    assert.equal(status, 1, `${name}: ${out}`);
    assert.match(out, new RegExp(`${name.replace(".", "\\.")}:3 `), `${name}: ${out}`);
  }
});

test("allows an ignore comment that names its rules, and lists it", () => {
  const file = scratchFile(
    "named-ignore.sql",
    `${TIMEOUTS}-- squawk-ignore require-concurrent-index-creation -- members is empty at launch\n${INDEX_ON_EXISTING_TABLE}`,
  );
  const { status, out } = lint([file]);
  assert.equal(status, 0, out);
  assert.match(
    out,
    /ignore in use: \S*named-ignore\.sql:3 squawk-ignore require-concurrent-index-creation/,
  );
});

test("finds the directives the way Squawk reads comments", async () => {
  const { directiveProblems } = await loadLinter();
  const lines = (text) => directiveProblems(text).map((problem) => problem.line);
  assert.deepEqual(lines("-- squawk-ignore\n"), [1]);
  assert.deepEqual(lines("select 1;\n  --   squawk-ignore-file  \n"), [2]);
  assert.deepEqual(lines("/*squawk-ignore*/\n"), [1]);
  assert.deepEqual(lines("-- squawk-ignore-file -- why\n"), [1]);
  assert.deepEqual(lines("-- squawk-disable-assume-in-transaction\n"), [1]);
  assert.deepEqual(lines("-- squawk-ignore ban-drop-table\n"), []);
  assert.deepEqual(lines("-- squawk-ignore-file ban-drop-table, renaming-column\n"), []);
  assert.deepEqual(lines("-- SQUAWK-IGNORE\n"), [], "Squawk matches the prefix case-sensitively");
  // A misspelt list is Squawk's to report: it prints unused-ignore and the
  // rule still fires.
  assert.deepEqual(lines("-- squawk-ignored for now\n"), []);
});

// Arguments

test("refuses unknown options, paths that are not .sql, missing files and glob patterns", () => {
  const indexFixture = join(fixtures, "index-without-concurrently.sql");
  for (const [args, reason] of [
    [["--exclude=require-concurrent-index-creation", indexFixture], /unknown option/],
    [["--config=/dev/null", indexFixture], /unknown option/],
    [["-e", "require-concurrent-index-creation", indexFixture], /unknown option/],
    [[script], /not a \.sql file/],
    [[join(scratch, "missing.sql")], /no such file/],
    [[join(fixtures, "*.sql")], /glob/],
    [[join(fixtures, "[a]fe.sql")], /glob/],
  ]) {
    const { status, out } = lint(args);
    assert.equal(status, 2, `${args.join(" ")}: ${out}`);
    assert.match(out, reason, `${args.join(" ")}: ${out}`);
  }
});

// Every migration the runner applies, and the files from before the linter

test("checks every migration the runner applies, skipping only the recorded files whose bytes match", () => {
  const baseline = JSON.parse(readFileSync(join(toolDir, "baseline.json"), "utf8"));
  const all = readdirSync(migrationsDir).filter((name) => name.endsWith(".sql"));
  const recorded = baseline.files.map((entry) => entry.name);
  const { status, out } = lint([]);
  assert.equal(status, 0, out);
  assert.match(
    out,
    new RegExp(`checked ${all.length - recorded.length} file\\(s\\): clean\\.`),
  );
  assert.match(
    out,
    new RegExp(`Skipped ${recorded.length} file\\(s\\) recorded before the linter`),
  );
});

test("the baseline holds only files from before the linter, and what Squawk reports for each", async () => {
  const { lintMigrations } = await loadLinter();
  const baseline = JSON.parse(readFileSync(join(toolDir, "baseline.json"), "utf8"));
  assert.ok(baseline.files.length > 0);
  for (const entry of baseline.files) {
    assert.match(entry.name, /^000[1-7]_[a-z0-9_]+\.sql$/, "only 0001 to 0007 predate the linter");
    const file = join(migrationsDir, entry.name);
    assert.equal(sha256(file), entry.sha256, entry.name);
    const result = lintMigrations({ files: [file], noBaseline: true });
    assert.deepEqual(
      result.findings.map((finding) => `${finding.rule}@${finding.line}`),
      entry.findings,
      entry.name,
    );
    assert.ok(entry.findings.length > 0, `${entry.name} is clean, so it needs no entry`);
  }
});

test("--no-baseline checks the recorded files too", () => {
  const { status, out } = lint(["--no-baseline"]);
  assert.equal(status, 1, out);
  assert.match(out, /0005_core_users\.sql:48:3 ban-create-domain-with-constraint: /);
  assert.doesNotMatch(out, /Skipped/);
});

test("a recorded file whose bytes changed is checked in full", async () => {
  const { lintMigrations } = await loadLinter();
  const dir = join(scratch, "changed");
  mkdirSync(dir);
  const original = join(migrationsDir, "0003_points.sql");
  const copy = join(dir, "0003_points.sql");
  writeFileSync(copy, `${readFileSync(original, "utf8")}-- edited after it was recorded\n`);
  const baselinePath = scratchFile(
    "baseline-changed.json",
    JSON.stringify({
      files: [
        {
          name: "0003_points.sql",
          sha256: sha256(original),
          findings: ["require-lock-timeout@105", "require-statement-timeout@105"],
        },
      ],
    }),
  );
  const result = lintMigrations({ migrationsDir: dir, baselinePath });
  assert.deepEqual(result.skipped, []);
  assert.deepEqual(
    result.refusals.map((refusal) => refusal.message),
    ["changed since it was recorded in the baseline: a migration that may have run must not change"],
  );
  assert.deepEqual(
    result.findings.map((finding) => finding.rule),
    ["require-lock-timeout", "require-statement-timeout"],
  );
});

test("a baseline entry whose file is gone fails a full run", async () => {
  const { lintMigrations } = await loadLinter();
  const dir = join(scratch, "gone");
  mkdirSync(dir);
  writeFileSync(join(dir, "0001_safe.sql"), readFileSync(join(fixtures, "safe.sql")));
  const baselinePath = scratchFile(
    "baseline-gone.json",
    JSON.stringify({ files: [{ name: "0002_gone.sql", sha256: "0".repeat(64), findings: [] }] }),
  );
  const result = lintMigrations({ migrationsDir: dir, baselinePath });
  assert.deepEqual(
    result.refusals.map((refusal) => `${refusal.file}: ${refusal.message}`),
    [`${join(dir, "0002_gone.sql")}: is in the baseline but not in the migrations folder`],
  );
});

test("a baseline that is missing or malformed stops the run", async () => {
  const { lintMigrations } = await loadLinter();
  for (const [name, text] of [
    ["baseline-missing.json", null],
    ["baseline-not-json.json", "{"],
    ["baseline-no-files.json", "{}"],
    ["baseline-bad-sha.json", JSON.stringify({ files: [{ name: "0001_a.sql", sha256: "abc", findings: [] }] })],
  ]) {
    const baselinePath = text === null ? join(scratch, name) : scratchFile(name, text);
    assert.throws(
      () => lintMigrations({ files: [join(fixtures, "safe.sql")], baselinePath }),
      new RegExp(name.replace(".", "\\.")),
      name,
    );
  }
});

test("an empty migrations folder is refused, never passed", async () => {
  const { lintMigrations } = await loadLinter();
  const dir = join(scratch, "empty");
  mkdirSync(dir);
  assert.throws(() => lintMigrations({ migrationsDir: dir }), /no \.sql file/);
});

// The tool itself

test("installs tools/squawk with the root packageManager's npm, from the lockfile, with install scripts off", async () => {
  const { npmInstallCommand, installEnv } = await loadLinter();
  const root = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
  assert.deepEqual(npmInstallCommand(root), {
    command: "npx",
    args: [
      "--yes",
      root.packageManager,
      "ci",
      "--include=dev",
      "--include=optional",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
    ],
  });
  for (const packageManager of ["npm@^12.0.1", "npm@12", "pnpm@9.15.4", undefined]) {
    assert.throws(() => npmInstallCommand({ packageManager }), /exact npm version/);
  }
  // `npm run` hands the root project's settings to its children as npm_config_*
  // (npm reads them in either case); the tool install reads only its own .npmrc.
  assert.deepEqual(
    installEnv({
      PATH: "/bin",
      HOME: "/h",
      npm_config_omit: "dev",
      NPM_CONFIG_IGNORE_SCRIPTS: "false",
      npm_package_name: "gogocash-monorepo",
      npm_lifecycle_event: "lint:postgres-migrations",
    }),
    { PATH: "/bin", HOME: "/h" },
  );
});

test("a Squawk run that gives no report stops the run, never reads as clean", async () => {
  const { lintMigrations } = await loadLinter();
  // Squawk prints "Configuration error" and no JSON when it cannot read its settings.
  assert.throws(
    () => lintMigrations({ files: [join(fixtures, "safe.sql")], configPath: join(scratch, "no-such-settings.toml") }),
    /gave no report \(exit 1\): Configuration error/,
  );
});

test("fails closed when Squawk is not installed, or reports another version", async () => {
  const { ensureSquawk } = await loadLinter();
  const missing = join(scratch, "no-tool");
  mkdirSync(missing);
  assert.throws(() => ensureSquawk({ toolDir: missing, install: false }), /package\.json/);

  const other = join(scratch, "other-version");
  mkdirSync(join(other, "node_modules/squawk-cli/js/bin"), { recursive: true });
  writeFileSync(join(other, "package.json"), JSON.stringify({ devDependencies: { "squawk-cli": "2.72.0" } }));
  writeFileSync(join(other, "node_modules/squawk-cli/js/bin/squawk"), 'console.log("squawk 2.71.0");\n');
  assert.throws(() => ensureSquawk({ toolDir: other, install: false }), /squawk 2\.71\.0/);

  const installed = ensureSquawk({ toolDir });
  assert.equal(installed.version, "2.72.0");
});
