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
// U+0085 (NEL): Rust's trim removes it, JavaScript's trim() does not.
const NEL = String.fromCodePoint(0x85);
// What the script says of a named ignore that holds one of Squawk's aliases.
const ALIAS_REFUSED =
  "names require-timeout-settings, which is not the name of what Squawk ignores for it: " +
  "name require-lock-timeout and require-statement-timeout";
const SPELLING_REFUSED =
  "names prefer-timestamptz, which is not the name of what Squawk ignores for it: name prefer-timestamp-tz";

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

test("the settings file is pinned: PostgreSQL 19, each file in one transaction, prefer-bigint-over-int off", () => {
  assert.equal(
    readFileSync(join(toolDir, "squawk.toml"), "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "" && !line.startsWith("#"))
      .join("\n"),
    [
      'pg_version = "19.0"',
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

test("reads every directive word in the file, strings included, and refuses each one that names no rule", async () => {
  const { scanDirectives } = await loadLinter();
  const refused = (text) => scanDirectives(text).filter((found) => found.refused).map((found) => found.line);
  const listed = (text) =>
    scanDirectives(text)
      .filter((found) => !found.refused)
      .map((found) => `${found.line} ${found.directive}`);
  // The comments Squawk obeys
  assert.deepEqual(refused("-- squawk-ignore\n"), [1]);
  assert.deepEqual(refused("select 1;\n  --   squawk-ignore-file  \n"), [2]);
  assert.deepEqual(refused("/*squawk-ignore*/\n"), [1]);
  assert.deepEqual(refused("-- squawk-ignore-file -- why\n"), [1]);
  assert.deepEqual(refused("-- squawk-ignore-file"), [1], "at the end of the file");
  assert.deepEqual(refused("-- squawk-disable-assume-in-transaction\n"), [1]);
  assert.deepEqual(listed("-- squawk-ignore ban-drop-table\n"), ["1 squawk-ignore ban-drop-table"]);
  assert.deepEqual(
    listed("-- squawk-ignore-file ban-drop-table, renaming-column -- why\n"),
    ["1 squawk-ignore-file ban-drop-table, renaming-column"],
  );
  assert.deepEqual(scanDirectives("-- SQUAWK-IGNORE\n"), [], "Squawk matches the prefix case-sensitively");
  // A misspelt list is Squawk's to report: it prints unused-ignore and the
  // rule still fires.
  assert.deepEqual(listed("-- squawk-ignored for now\n"), ["1 squawk-ignored for now"]);
  // The rule list ends where a Squawk list can end, or sooner: at a line end
  // (`\n`, or `\r`, which ends a `--` comment), at `--`, or at `*/`.
  assert.deepEqual(refused("-- squawk-ignore-file\nCREATE INDEX a ON b (c);\n"), [1], "\\n");
  assert.deepEqual(refused("-- squawk-ignore-file\rCREATE INDEX a ON b (c);\n"), [1], "\\r");
  assert.deepEqual(refused("/* squawk-ignore-file */ CREATE INDEX a ON b (c);\n"), [1], "*/");
  assert.deepEqual(refused("-- squawk-ignore-file--why\n"), [1], "--");
  // Where a regex reading of the comments missed a directive Squawk obeyed
  // (#6845 review, F1)
  assert.deepEqual(refused("SELECT '--'; -- squawk-ignore-file\n"), [1], "a -- inside a string");
  assert.deepEqual(refused("SELECT '/*';\n-- squawk-ignore-file\nSELECT '*/';\n"), [2], "a /* inside a string");
  assert.deepEqual(refused("SELECT $$ -- $$; -- squawk-ignore-file\n"), [1], "a -- inside a dollar-quoted body");
  assert.deepEqual(refused('SELECT 1 AS "--"; -- squawk-ignore-file\n'), [1], "a -- inside a quoted name");
  assert.deepEqual(refused("-- setup\r-- squawk-ignore-file\n"), [1], "a -- comment ends at \\r");
  assert.deepEqual(refused(`--${NEL}squawk-ignore-file\n`), [1], "Rust trims U+0085 before the word");
  assert.deepEqual(refused(`-- squawk-ignore-file${NEL}\n`), [1], "and after it");
  // The safe side: a word inside a string literal is read too.
  assert.deepEqual(refused("INSERT INTO notes (body) VALUES ('squawk-ignore-file\n');\n"), [1]);
  // No character of a listed directive is invisible.
  assert.deepEqual(
    listed(`-- squawk-ignore-file${String.fromCodePoint(0x200b)}\n`),
    [`1 squawk-ignore-file${"\\"}u{200b}`],
  );
});

test("lists a named ignore only on one -- line, where the listing is every rule Squawk reads (#6845 re-check, F4)", async () => {
  const { scanDirectives } = await loadLinter();
  const listed = (text) =>
    scanDirectives(text)
      .filter((found) => !found.refused)
      .map((found) => `${found.line} ${found.directive}`);
  const refusedForm = (text) =>
    scanDirectives(text)
      .filter((found) => found.refused?.endsWith("write the ignore on one `--` line"))
      .map((found) => `${found.line} ${found.directive}`);
  // On one -- line, Squawk's list ends where the script's does: at the line end
  // or at the first --.
  assert.deepEqual(listed("SELECT '--'; -- squawk-ignore ban-drop-table\n"), ["1 squawk-ignore ban-drop-table"], "anything before the --");
  assert.deepEqual(listed("--\tsquawk-ignore ban-drop-table\n"), ["1 squawk-ignore ban-drop-table"], "a tab after the --");
  assert.deepEqual(listed("-- squawk-ignore ban-drop-table -- why */\n"), ["1 squawk-ignore ban-drop-table"], "a */ in the reason");
  assert.deepEqual(listed("/* setup */\r-- squawk-ignore ban-drop-table\n"), ["1 squawk-ignore ban-drop-table"], "a line that starts after \\r");
  // Every other form is refused, with the list the script read.
  assert.deepEqual(
    refusedForm("/* squawk-ignore-file ban-drop-table,\n   renaming-column */\n"),
    ["1 squawk-ignore-file ban-drop-table,"],
    "a block comment, which Squawk reads past the line end",
  );
  assert.deepEqual(refusedForm("/* squawk-ignore-file ban-drop-table */\n"), ["1 squawk-ignore-file ban-drop-table"], "a block comment on one line");
  assert.deepEqual(refusedForm("/* squawk-ignore ban-drop-table\r, renaming-column */\n"), ["1 squawk-ignore ban-drop-table"], "a list that goes on after \\r");
  assert.deepEqual(refusedForm("-- squawk-ignore ban-drop-table */ renaming-column\n"), ["1 squawk-ignore ban-drop-table"], "a */ before the line end");
  assert.deepEqual(refusedForm(`--${NEL}squawk-ignore ban-drop-table\n`), ["1 squawk-ignore ban-drop-table"], "only spaces or tabs after the --");
  assert.deepEqual(
    refusedForm(`--${String.fromCodePoint(0xa0)}squawk-ignore ban-drop-table\n`),
    ["1 squawk-ignore ban-drop-table"],
    "not a no-break space",
  );
  assert.deepEqual(refusedForm("--\n   squawk-ignore ban-drop-table\n"), ["2 squawk-ignore ban-drop-table"], "not a line end");
  assert.deepEqual(refusedForm("-- note: squawk-ignore ban-drop-table\n"), ["1 squawk-ignore ban-drop-table"], "other words after the --");
  assert.deepEqual(refusedForm("SELECT 'squawk-ignore' || '-file';\n"), ["1 squawk-ignore' || '-file';"], "a word inside a string");
});

test("refuses an alias, a name that is not what Squawk ignores for it, however the list spells it (#6845 re-check 2, F5)", async () => {
  const { scanDirectives } = await loadLinter();
  const listed = (text) =>
    scanDirectives(text)
      .filter((found) => !found.refused)
      .map((found) => `${found.line} ${found.directive}`);
  const refusedAlias = (text) =>
    scanDirectives(text)
      .filter((found) => found.refused === ALIAS_REFUSED)
      .map((found) => `${found.line} ${found.directive}`);
  // Squawk splits the rule list on commas, trims each name with Rust's
  // whitespace set and matches it exactly (find_ignores, Rule::try_from). Then
  // it adds what Rule::expands_to gives for the name.
  assert.deepEqual(refusedAlias("-- squawk-ignore require-timeout-settings\n"), ["1 squawk-ignore require-timeout-settings"]);
  assert.deepEqual(refusedAlias("-- squawk-ignore-file require-timeout-settings -- why\n"), ["1 squawk-ignore-file require-timeout-settings"]);
  assert.deepEqual(
    refusedAlias("-- squawk-ignore-filerequire-timeout-settings\n"),
    ["1 squawk-ignore-filerequire-timeout-settings"],
    "no space after the word",
  );
  assert.deepEqual(
    refusedAlias("-- squawk-ignore ban-drop-table,require-timeout-settings\n"),
    ["1 squawk-ignore ban-drop-table,require-timeout-settings"],
    "not the first name",
  );
  assert.deepEqual(
    refusedAlias("-- squawk-ignore ban-drop-table ,\trequire-timeout-settings\t, renaming-column\n"),
    ["1 squawk-ignore ban-drop-table ,\\u{9}require-timeout-settings\\u{9}, renaming-column"],
    "tabs around the name",
  );
  assert.deepEqual(
    refusedAlias(`-- squawk-ignore ban-drop-table,${NEL}require-timeout-settings${String.fromCodePoint(0xa0)}\n`),
    ["1 squawk-ignore ban-drop-table,\\u{85}require-timeout-settings"],
    "Rust's whitespace around the name",
  );
  assert.deepEqual(refusedAlias("-- squawk-ignore ,require-timeout-settings,\n"), ["1 squawk-ignore ,require-timeout-settings,"], "empty names");
  assert.deepEqual(
    refusedAlias("SELECT '--'; -- squawk-ignore require-timeout-settings\n"),
    ["1 squawk-ignore require-timeout-settings"],
    "after SQL on the line",
  );
  // The second spelling of a rule name is an alias too: Squawk prints the rule
  // as prefer-timestamp-tz, never as prefer-timestamptz.
  assert.deepEqual(
    scanDirectives("-- squawk-ignore ban-drop-table, prefer-timestamptz\n").map((found) => `${found.directive} ${found.refused}`),
    [`squawk-ignore ban-drop-table, prefer-timestamptz ${SPELLING_REFUSED}`],
  );
  // The first alias in the list is the one named.
  assert.deepEqual(
    scanDirectives("-- squawk-ignore prefer-timestamptz, require-timeout-settings\n").map((found) => found.refused),
    [SPELLING_REFUSED],
  );
  // The printed names are listed: that is what each refusal asks for.
  assert.deepEqual(
    listed("-- squawk-ignore-file require-lock-timeout, require-statement-timeout, prefer-timestamp-tz\n"),
    ["1 squawk-ignore-file require-lock-timeout, require-statement-timeout, prefer-timestamp-tz"],
  );
  // A name that is not the alias to Squawk is listed as before: Squawk reports
  // it as an unknown name (unused-ignore) and ignores nothing for it.
  for (const [text, directive, why] of [
    ["-- squawk-ignore require-timeout-settings-too\n", "squawk-ignore require-timeout-settings-too", "a longer name"],
    ["-- squawk-ignore Require-Timeout-Settings\n", "squawk-ignore Require-Timeout-Settings", "Squawk matches the case"],
    ["-- squawk-ignore require-timeout-settings ban-drop-table\n", "squawk-ignore require-timeout-settings ban-drop-table", "two words are one unknown name"],
    [
      `-- squawk-ignore require-timeout-settings${String.fromCodePoint(0x200b)}\n`,
      "squawk-ignore require-timeout-settings\\u{200b}",
      "U+200B is not whitespace to Rust",
    ],
  ]) {
    assert.deepEqual(listed(text), [`1 ${directive}`], why);
    assert.deepEqual(refusedAlias(text), [], why);
  }
  // In any other form the ignore is refused for its form, as before.
  assert.deepEqual(
    scanDirectives("/* squawk-ignore-file require-timeout-settings */\n").map((found) => found.refused),
    ["may ignore more rules than the script can list: write the ignore on one `--` line"],
  );
});

// The probes of #6845's re-check (F4). In a block comment Squawk reads the rule
// list on past the line end and ignores require-concurrent-index-creation, while
// the script listed only the first line, printed "clean" and exited 0.
for (const [probe, what, text, read] of [
  [
    "n6b",
    "a list wrapped onto the next line",
    `${TIMEOUTS}/* squawk-ignore-file prefer-robust-stmts,\n                      require-concurrent-index-creation */\n${INDEX_ON_EXISTING_TABLE}`,
    "squawk-ignore-file prefer-robust-stmts,",
  ],
  [
    "n6a",
    "a list wrapped after another rule",
    `${TIMEOUTS}/* squawk-ignore-file adding-field-with-default,\n                      require-concurrent-index-creation */\n${INDEX_ON_EXISTING_TABLE}`,
    "squawk-ignore-file adding-field-with-default,",
  ],
  [
    "n3e",
    "a list that goes on after \\r",
    `${TIMEOUTS}/* squawk-ignore-file adding-field-with-default\r, require-concurrent-index-creation */\n${INDEX_ON_EXISTING_TABLE}`,
    "squawk-ignore-file adding-field-with-default",
  ],
  [
    "n6c",
    "a line ignore wrapped onto the index's line",
    `${TIMEOUTS}/* squawk-ignore adding-field-with-default,\n   require-concurrent-index-creation */ ${INDEX_ON_EXISTING_TABLE}`,
    "squawk-ignore adding-field-with-default,",
  ],
]) {
  test(`refuses a named ignore in a block comment, ${what} (#6845 re-check probe ${probe})`, () => {
    const { status, out } = lint([scratchFile(`probe-${probe}.sql`, text)]);
    assert.equal(status, 1, out);
    assert.ok(
      out.includes(`probe-${probe}.sql:3 ${read} may ignore more rules than the script can list: write the ignore on one \`--\` line`),
      out,
    );
  });
}

// The probes of #6845's re-check 2 (F5). Squawk 2.72.0 reads the alias
// require-timeout-settings as require-lock-timeout and require-statement-timeout
// and ignores both, while the script listed the alias as written, printed
// "clean" and exited 0. Each test first shows that Squawk does so: it reports
// nothing for the probe, and the rules named here for a control copy whose
// directive word is neutralised (`squawk-` to `squawk_`, the same length). The
// last probe is the second spelling of prefer-timestamp-tz, found the same way.
const NO_TIMEOUTS = "ALTER TABLE members ADD COLUMN nickname text;\n";
for (const [title, probe, text, read, ignored, refused = ALIAS_REFUSED] of [
  [
    "refuses Squawk's alias require-timeout-settings in a file ignore (#6845 re-check probe g1)",
    "g1",
    `-- squawk-ignore-file require-timeout-settings\n${NO_TIMEOUTS}`,
    "squawk-ignore-file require-timeout-settings",
    ["require-lock-timeout@2", "require-statement-timeout@2"],
  ],
  [
    "refuses Squawk's alias require-timeout-settings in a line ignore (#6845 re-check probe g1b)",
    "g1b",
    `-- squawk-ignore require-timeout-settings\n${NO_TIMEOUTS}`,
    "squawk-ignore require-timeout-settings",
    ["require-lock-timeout@2", "require-statement-timeout@2"],
  ],
  [
    "refuses Squawk's alias require-timeout-settings next to another rule (#6845 re-check probe g1c)",
    "g1c",
    `-- squawk-ignore-file require-timeout-settings, require-concurrent-index-creation\n${INDEX_ON_EXISTING_TABLE}`,
    "squawk-ignore-file require-timeout-settings, require-concurrent-index-creation",
    ["require-concurrent-index-creation@2", "require-lock-timeout@2", "require-statement-timeout@2"],
  ],
  [
    "refuses prefer-timestamptz, the second spelling of prefer-timestamp-tz (#6845 fix round 3, probe d7)",
    "d7",
    `-- squawk-ignore-file prefer-timestamptz\n${TIMEOUTS}CREATE TABLE notes (id bigint PRIMARY KEY, written_at timestamp);\n`,
    "squawk-ignore-file prefer-timestamptz",
    ["prefer-timestamp-tz@4"],
    SPELLING_REFUSED,
  ],
]) {
  test(title, async () => {
    const { lintMigrations } = await loadLinter();
    const file = scratchFile(`probe-${probe}.sql`, text);
    const control = scratchFile(`probe-${probe}-control.sql`, text.replaceAll("squawk-", "squawk_"));
    const squawkReports = (target) =>
      lintMigrations({ files: [target] })
        .findings.map((finding) => `${finding.rule}@${finding.line}`)
        .sort();
    assert.deepEqual(squawkReports(file), [], "Squawk obeys the alias");
    assert.deepEqual(squawkReports(control), ignored, "and these are the rules it ignores for it");
    const { status, out } = lint([file]);
    assert.equal(status, 1, out);
    assert.ok(out.includes(`probe-${probe}.sql:1 ${read} ${refused}\n`), out);
    assert.doesNotMatch(out, /ignore in use/);
  });
}

test("lists an ignore that names the two timeout rules, as the alias refusal asks", () => {
  const file = scratchFile(
    "named-timeout-rules.sql",
    `-- squawk-ignore-file require-lock-timeout, require-statement-timeout -- the runner sets both\n${NO_TIMEOUTS}`,
  );
  const { status, out } = lint([file]);
  assert.equal(status, 0, out);
  assert.match(
    out,
    /ignore in use: \S*named-timeout-rules\.sql:1 squawk-ignore-file require-lock-timeout, require-statement-timeout\n/,
  );
});

// The probes of #6845's review (F1). Raw Squawk reports nothing for any of
// these files, because it obeys the directive, while a regex reading of the
// comments missed it: the script printed "clean" and exited 0.
for (const [probe, what, text, line] of [
  ["p2", "a -- inside a string", `${TIMEOUTS}SELECT '--'; -- squawk-ignore-file\n${INDEX_ON_EXISTING_TABLE}`, 3],
  [
    "p3",
    "a /* inside a string, with a block comment later",
    `${TIMEOUTS}INSERT INTO routes (pattern) VALUES ('/api/*');\n-- squawk-ignore-file\n${INDEX_ON_EXISTING_TABLE}/* routes for the new API */\n`,
    4,
  ],
  [
    "p4",
    "a /* inside a string, with a cron string later",
    `${TIMEOUTS}INSERT INTO routes (pattern) VALUES ('/api/*');\n-- squawk-ignore-file\n${INDEX_ON_EXISTING_TABLE}INSERT INTO jobs (schedule) VALUES ('*/5 * * * *');\n`,
    4,
  ],
  ["p11", "U+0085 before the word", `${TIMEOUTS}--${NEL}squawk-ignore-file\n${INDEX_ON_EXISTING_TABLE}`, 3],
  ["p12", "U+0085 after the word", `${TIMEOUTS}-- squawk-ignore-file${NEL}\n${INDEX_ON_EXISTING_TABLE}`, 3],
  ["p13", "a -- comment that ends at \\r", `${TIMEOUTS}-- setup\r-- squawk-ignore-file\n${INDEX_ON_EXISTING_TABLE}`, 3],
]) {
  test(`refuses a bare squawk-ignore-file after ${what} (#6845 review probe ${probe})`, () => {
    const { status, out } = lint([scratchFile(`probe-${probe}.sql`, text)]);
    assert.equal(status, 1, out);
    assert.match(
      out,
      new RegExp(`probe-${probe}\\.sql:${line} squawk-ignore-file names no rule, so Squawk ignores every rule in the file`),
    );
  });
}

test("refuses squawk-disable-assume-in-transaction after a -- inside a string (#6845 review probe p8)", () => {
  const file = scratchFile(
    "probe-p8.sql",
    `${TIMEOUTS}SELECT '--'; -- squawk-disable-assume-in-transaction\nBEGIN;\nCREATE TABLE audit_notes (id bigint PRIMARY KEY);\nCOMMIT;\n`,
  );
  const { status, out } = lint([file]);
  assert.equal(status, 1, out);
  assert.match(out, /probe-p8\.sql:3 squawk-disable-assume-in-transaction says the file runs outside a transaction/);
});

test("lists a named ignore after a -- inside a string (#6845 review probe p9)", () => {
  const file = scratchFile(
    "probe-p9.sql",
    `${TIMEOUTS}SELECT '--'; -- squawk-ignore require-concurrent-index-creation\n${INDEX_ON_EXISTING_TABLE}`,
  );
  const { status, out } = lint([file]);
  assert.equal(status, 0, out);
  assert.match(out, /ignore in use: \S*probe-p9\.sql:3 squawk-ignore require-concurrent-index-creation\n/);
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

// A tools/squawk stand-in: its shim reports the pinned version, and for any
// other call prints `stdout` and exits with `status`.
function fakeSquawk(name, stdout, status) {
  const dir = join(scratch, `fake-squawk-${name}`);
  mkdirSync(join(dir, "node_modules/squawk-cli/js/bin"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ devDependencies: { "squawk-cli": "2.72.0" } }));
  writeFileSync(
    join(dir, "node_modules/squawk-cli/js/bin/squawk"),
    [
      'if (process.argv.includes("--version")) console.log("squawk 2.72.0");',
      `else { process.stdout.write(${JSON.stringify(stdout)}); process.exitCode = ${status}; }`,
      "",
    ].join("\n"),
  );
  return dir;
}

test("a Squawk report that disagrees with Squawk's exit code stops the run, never reads as clean", async () => {
  const { lintMigrations } = await loadLinter();
  // Squawk exits 0 with an empty report and 1 with findings; any other pair is
  // not a report.
  const finding = JSON.stringify([
    { file: "safe.sql", line: 0, column: 0, rule_name: "require-concurrent-index-creation", message: "m", help: null },
  ]);
  for (const [name, stdout, status] of [
    ["empty-exit-3", "[]", 3],
    ["empty-exit-1", "[]", 1],
    ["finding-exit-0", finding, 0],
    ["finding-exit-2", finding, 2],
  ]) {
    assert.throws(
      () => lintMigrations({ files: [join(fixtures, "safe.sql")], toolDir: fakeSquawk(name, stdout, status), install: false }),
      new RegExp(`Squawk 2\\.72\\.0 gave no report \\(exit ${status}\\)`),
      name,
    );
  }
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

test("stops on a Squawk pin the alias table was not read at (#6845 re-check 2, F5)", async () => {
  const { ensureSquawk } = await loadLinter();
  // A bumped tool folder whose binary reports the new pin: all that is stale is
  // the script's table of Squawk's aliases, read from Squawk's source at 2.72.0.
  const bumped = join(scratch, "bumped-pin");
  mkdirSync(join(bumped, "node_modules/squawk-cli/js/bin"), { recursive: true });
  writeFileSync(join(bumped, "package.json"), JSON.stringify({ devDependencies: { "squawk-cli": "2.73.0" } }));
  writeFileSync(join(bumped, "node_modules/squawk-cli/js/bin/squawk"), 'console.log("squawk 2.73.0");\n');
  assert.throws(
    () => ensureSquawk({ toolDir: bumped, install: false }),
    /pins squawk-cli 2\.73\.0, but the script read Squawk's aliases at 2\.72\.0: read them again/,
  );
});
