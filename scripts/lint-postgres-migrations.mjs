#!/usr/bin/env node
/**
 * lint-postgres-migrations: Squawk on the Postgres migrations (#6408 Part 4).
 *
 * WHAT. Runs Squawk (squawk-cli, pinned in tools/squawk) on the SQL files the
 * migration runner applies (apps/api/src/data-access/postgres/migrations), and
 * refuses a migration that takes a lock in a way that blocks traffic: an index
 * built on an existing table without CONCURRENTLY, a column added with a
 * volatile default (a table rewrite), a lock taken with no lock_timeout, a file
 * that opens or ends its own transaction, and the rest of Squawk's default
 * rules (https://squawkhq.com/docs/rules).
 *
 * SETTINGS. tools/squawk/squawk.toml, always passed with --config, so no other
 * .squawk.toml is read: PostgreSQL 19; each file runs in one transaction,
 * because the runner wraps it in one (apply-migration.ts), so a migration sets
 * its timeouts with SET LOCAL; and prefer-bigint-over-int is off, because the
 * money-core files keep counts as integer on purpose (0005_core_users.sql).
 *
 * WHAT IT REFUSES ITSELF. Squawk obeys comments that switch its rules off.
 * `squawk-ignore-file` with no rule after it ignores every rule in the file,
 * and `squawk-disable-assume-in-transaction` says the file runs outside a
 * transaction, which is never true here. Both are refused, and so is a bare
 * `squawk-ignore`: Squawk 2.72.0 ignores nothing with it, but it reads as
 * "ignore everything". An ignore that names its rules is allowed only on one
 * `--` line (`-- squawk-ignore <rule>, <rule> -- why`), and is then listed as
 * written: its whole rule list, as Squawk reads it. Any other named ignore is
 * refused: in a block comment Squawk reads the rule list on past the line end,
 * so a listing of the first line could hide a rule (#6845 re-check, F4).
 *
 * A listed name must also be the name of the rule Squawk ignores for it, as
 * Squawk prints that rule in a finding, so an alias is refused. Squawk 2.72.0
 * has two. For `require-timeout-settings` it ignores `require-lock-timeout` and
 * `require-statement-timeout`, and a listing of the alias would show neither
 * (#6845 re-check 2, F5). `prefer-timestamptz` is a second spelling of
 * `prefer-timestamp-tz`. The refusal says which names to write. With no alias,
 * each listed name is either the printed name of the one rule Squawk ignores
 * for it, or a name Squawk does not know: that one ignores nothing, and Squawk
 * reports it (`unused-ignore`).
 *
 * The script does not parse comments: a regex that tried missed directives
 * that Squawk's lexer reads (#6845 review, F1). It reads every occurrence of
 * the three words anywhere in the file, strings, quoted names and
 * dollar-quoted bodies included. After an ignore word, the rule list is the
 * text up to the first `\n`, `\r`, `--` or `*\/`, trimmed with Rust's
 * whitespace set (U+0085 included), as Squawk trims it. Squawk's own list for
 * that word ends at the same place or later, so a list that is empty to Squawk
 * is empty here too, and is refused. A list that is not empty is listed only
 * when the text before the word on its line ends in `--` and spaces or tabs,
 * and the list does not end at a `*\/`. If Squawk reads the word there at all,
 * it reads a `--` comment, which ends at the line end, so Squawk's list ends
 * exactly where the script's does. Refusing a word inside a string literal is
 * the safe side: reword the string.
 *
 * BASELINE. The files merged before the linter cannot change once they have run
 * (the runner records each file's SHA-256), and four of them have findings.
 * tools/squawk/baseline.json lists those four; one is skipped while its bytes
 * match, and checked in full once they change. --no-baseline checks them too.
 *
 * INSTALL. tools/squawk is outside the npm workspaces, so no image installs it
 * (apps/api/Dockerfile copies the root node_modules whole). The first run
 * installs it from its own lockfile, `npx --yes <root packageManager> ci`, with
 * install scripts off. Each binary ships inside its platform package's npm
 * tarball, so the lockfile's sha512 integrity covers it.
 *
 * USAGE.
 *   node scripts/lint-postgres-migrations.mjs                 # every migration
 *   node scripts/lint-postgres-migrations.mjs <file.sql>...   # these files
 *   node scripts/lint-postgres-migrations.mjs --no-baseline   # recorded ones too
 * Exit 0 clean, 1 a finding or a refused comment, 2 a usage or tool error.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS_DIR = path.join(REPO_ROOT, "apps/api/src/data-access/postgres/migrations");
const TOOL_DIR = path.join(REPO_ROOT, "tools/squawk");
const CONFIG_PATH = path.join(TOOL_DIR, "squawk.toml");
const BASELINE_PATH = path.join(TOOL_DIR, "baseline.json");
const SHIM = path.join("node_modules", "squawk-cli", "js", "bin", "squawk");

class UsageError extends Error {}
class ToolError extends Error {}

function display(file) {
  const relative = path.relative(REPO_ROOT, file);
  return relative.startsWith("..") || path.isAbsolute(relative) ? file : relative;
}

function parseArgs(argv) {
  let noBaseline = false;
  const files = [];
  for (const arg of argv) {
    if (arg === "--no-baseline") noBaseline = true;
    else if (arg.startsWith("-")) {
      throw new UsageError(`unknown option ${arg}: the settings are in tools/squawk/squawk.toml`);
    } else files.push(arg);
  }
  return { files, noBaseline };
}

// The three directive words. The longer ignore word comes first, so it is never
// read as `squawk-ignore` followed by `-file`.
const DIRECTIVE_WORDS = /squawk-ignore-file|squawk-ignore|squawk-disable-assume-in-transaction/g;
// The rule list after an ignore word: the text up to the first `\n`, `\r`, `--`
// or `*/`. Squawk ends a `--` comment at `\n` or `\r`, a block comment at its
// `*/` (nested ones later), and the list at the first `--` in it.
const RULE_LIST = /(?:(?!--|\*\/)[^\n\r])*/y;
// Rust's char::is_whitespace (Unicode White_Space), the set Squawk's str::trim
// removes. Unlike JavaScript's trim(), it removes U+0085 (NEL) and keeps
// U+FEFF. Code points, not escapes, so no editor turns them into raw characters.
const RUST_WHITESPACE = new Set([
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003,
  0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000,
]);

function rustTrim(text) {
  let start = 0;
  let end = text.length;
  while (start < end && RUST_WHITESPACE.has(text.charCodeAt(start))) start += 1;
  while (end > start && RUST_WHITESPACE.has(text.charCodeAt(end - 1))) end -= 1;
  return text.slice(start, end);
}

// Squawk's aliases: each name it accepts in an ignore that is not the name it
// prints for what it then ignores, with those printed names. There are two
// kinds, both in crates/squawk_linter/src/lib.rs: an arm of Rule::expands_to (a
// name that stands for other rules), and a name in TryFrom<&str> that Display
// prints differently (a second spelling). Read at the Squawk version below;
// ensureSquawk stops on any other pin, so a bump cannot skip reading them again
// (tools/squawk/README.md, "Bump the version").
const ALIASES_READ_AT = "2.72.0";
const RULE_ALIASES = new Map([
  ["require-timeout-settings", ["require-lock-timeout", "require-statement-timeout"]],
  ["prefer-timestamptz", ["prefer-timestamp-tz"]],
]);

// The first alias in a rule list, read as Squawk's find_ignores reads the list
// (crates/squawk_linter/src/ignore.rs): split on commas, each name trimmed with
// Rust's whitespace set and matched exactly, case included.
function aliasIn(rules) {
  return rules
    .split(",")
    .map(rustTrim)
    .find((name) => RULE_ALIASES.has(name));
}

// The one form whose rule list the script can show in full: `--` and then only
// spaces or tabs before the word (so on the word's line), and no `*/` where its
// list ends. If Squawk reads a directive there, it reads a `--` comment, which
// ends at the line end, so its list is the script's list. A block comment's
// body cannot start with the word when a `--` stands before it, and in a block
// comment Squawk reads on past the line end (#6845 re-check, F4).
function onOneDashDashLine(text, wordStart, listEnd) {
  return /--[ \t]*$/.test(text.slice(0, wordStart)) && !text.startsWith("*/", listEnd);
}

/** Shows each character outside printable ASCII as \u{...}, so no listed character is invisible. */
function visible(text) {
  return text.replace(/[^\x20-\x7e]/gu, (char) => `\\u{${char.codePointAt(0).toString(16)}}`);
}

/**
 * Every Squawk directive word in a file, wherever it stands (see WHAT IT
 * REFUSES ITSELF above): its line, the directive, and why it is refused, if it is.
 */
export function scanDirectives(text) {
  const directives = [];
  for (const match of text.matchAll(DIRECTIVE_WORDS)) {
    const [word] = match;
    const line = text.slice(0, match.index).split("\n").length;
    if (word === "squawk-disable-assume-in-transaction") {
      directives.push({ line, directive: word, refused: "says the file runs outside a transaction, but the runner always runs it in one" });
      continue;
    }
    RULE_LIST.lastIndex = match.index + word.length;
    const [rules] = RULE_LIST.exec(text);
    if (rustTrim(rules) === "") {
      directives.push({
        line,
        directive: word,
        refused:
          word === "squawk-ignore-file"
            ? "names no rule, so Squawk ignores every rule in the file: name the rules it ignores"
            : "names no rule: name the rules it ignores",
      });
      continue;
    }
    const directive = visible(rustTrim(`${word}${rules}`));
    if (!onOneDashDashLine(text, match.index, RULE_LIST.lastIndex)) {
      directives.push({
        line,
        directive,
        refused: "may ignore more rules than the script can list: write the ignore on one `--` line",
      });
      continue;
    }
    // On one `--` line the list is Squawk's list, so its names are Squawk's
    // names. A listed alias would stand for a rule the line does not show.
    const alias = aliasIn(rules);
    if (alias) {
      directives.push({
        line,
        directive,
        refused: `names ${alias}, which is not the name of what Squawk ignores for it: name ${RULE_ALIASES.get(alias).join(" and ")}`,
      });
      continue;
    }
    directives.push({ line, directive });
  }
  return directives;
}

/** The command that installs tools/squawk: its lockfile, the root's npm, no scripts. */
export function npmInstallCommand(rootManifest) {
  const packageManager = rootManifest?.packageManager;
  if (typeof packageManager !== "string" || !/^npm@\d+\.\d+\.\d+$/.test(packageManager)) {
    throw new ToolError(`the root packageManager must be an exact npm version, got ${JSON.stringify(packageManager)}`);
  }
  return {
    command: "npx",
    args: ["--yes", packageManager, "ci", "--include=dev", "--include=optional", "--ignore-scripts", "--no-audit", "--no-fund"],
  };
}

/** The environment for that install, without the npm_* settings `npm run` passes down. */
export function installEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !/^npm_/i.test(name)));
}

function reportedVersion(shim) {
  if (!existsSync(shim)) return "nothing: it is not installed";
  const run = spawnSync(process.execPath, [shim, "--version"], { encoding: "utf8", timeout: 30_000 });
  if (run.status === 0) return run.stdout.trim();
  return `exit ${run.status}: ${`${run.stderr}${run.stdout}`.trim()}`;
}

/** Squawk at the pinned version, installed from tools/squawk's lockfile if it is not. */
export function ensureSquawk({ toolDir = TOOL_DIR, install = true } = {}) {
  const manifestPath = path.join(toolDir, "package.json");
  if (!existsSync(manifestPath)) {
    throw new ToolError(`${display(manifestPath)} is missing: it pins the Squawk version`);
  }
  const pin = JSON.parse(readFileSync(manifestPath, "utf8")).devDependencies?.["squawk-cli"];
  if (!/^\d+\.\d+\.\d+$/.test(pin ?? "")) {
    throw new ToolError(`${display(manifestPath)} must pin squawk-cli to an exact version, got ${JSON.stringify(pin)}`);
  }
  if (pin !== ALIASES_READ_AT) {
    throw new ToolError(
      `${display(manifestPath)} pins squawk-cli ${pin}, but the script read Squawk's aliases at ${ALIASES_READ_AT}: ` +
        "read them again (tools/squawk/README.md, Bump the version)",
    );
  }
  const shim = path.join(toolDir, SHIM);
  let reported = reportedVersion(shim);
  if (reported !== `squawk ${pin}` && install) {
    const root = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
    const { command, args } = npmInstallCommand(root);
    console.error(`lint-postgres-migrations: installing ${display(toolDir)} from its lockfile: ${command} ${args.join(" ")}`);
    const run = spawnSync(command, args, { cwd: toolDir, env: installEnv(process.env), stdio: ["ignore", 2, 2] });
    if (run.error) throw new ToolError(`could not run ${command}: ${run.error.message}`);
    if (run.status !== 0) throw new ToolError(`${command} ${args.join(" ")} failed in ${display(toolDir)} with exit ${run.status}`);
    reported = reportedVersion(shim);
  }
  if (reported !== `squawk ${pin}`) {
    throw new ToolError(`${display(toolDir)} must run squawk ${pin}, but it reports ${reported}`);
  }
  return { shim, version: pin };
}

function checkTarget(file) {
  if (/[*?[\]{}]/.test(file)) throw new UsageError(`${display(file)} looks like a glob pattern: name each file`);
  if (!file.endsWith(".sql")) throw new UsageError(`${display(file)} is not a .sql file`);
  if (!existsSync(file)) throw new UsageError(`${display(file)}: no such file`);
  if (!statSync(file).isFile()) throw new UsageError(`${display(file)} is not a file`);
}

function listMigrations(dir) {
  const names = readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
  if (names.length === 0) throw new UsageError(`${display(dir)} holds no .sql file: there is nothing to check`);
  return names.map((name) => path.join(dir, name));
}

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function readBaseline(baselinePath) {
  let baseline;
  try {
    baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
  } catch (error) {
    throw new ToolError(`${display(baselinePath)} cannot be read: ${error.message}`);
  }
  const valid =
    Array.isArray(baseline?.files) &&
    baseline.files.every(
      (entry) =>
        /^\d{4}_[a-z0-9_]+\.sql$/.test(entry?.name) &&
        /^[0-9a-f]{64}$/.test(entry?.sha256) &&
        Array.isArray(entry?.findings),
    );
  if (!valid) throw new ToolError(`${display(baselinePath)} must list files as {name, sha256, findings}`);
  return baseline;
}

function runSquawk(files, { toolDir, configPath, install }) {
  const { shim, version } = ensureSquawk({ toolDir, install });
  const run = spawnSync(
    process.execPath,
    [shim, `--config=${configPath}`, "--reporter=json", "--", ...files],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 300_000 },
  );
  if (run.error) throw new ToolError(`could not run Squawk: ${run.error.message}`);
  let report;
  try {
    report = JSON.parse(run.stdout);
  } catch {
    report = undefined;
  }
  // Squawk exits 1 with findings and 0 without; anything else is not a report.
  if (!Array.isArray(report) || ![0, 1].includes(run.status) || (run.status === 0) !== (report.length === 0)) {
    throw new ToolError(`Squawk ${version} gave no report (exit ${run.status}): ${`${run.stderr}${run.stdout}`.trim().slice(0, 2000)}`);
  }
  const findings = report.map((finding) => ({
    file: finding.file,
    line: finding.line + 1,
    column: finding.column + 1,
    rule: finding.rule_name,
    message: finding.message,
    help: finding.help,
  }));
  return { findings, version };
}

/** Checks the files, or the whole migrations folder; returns what it found. */
export function lintMigrations({
  files = [],
  noBaseline = false,
  migrationsDir = MIGRATIONS_DIR,
  baselinePath = BASELINE_PATH,
  toolDir = TOOL_DIR,
  configPath = CONFIG_PATH,
  install = true,
} = {}) {
  const fullRun = files.length === 0;
  const targets = fullRun ? listMigrations(migrationsDir) : files.map((file) => path.resolve(file));
  for (const file of targets) checkTarget(file);

  const refusals = [];
  const ignores = [];
  for (const file of targets) {
    for (const { line, directive, refused } of scanDirectives(readFileSync(file, "utf8"))) {
      if (refused) refusals.push({ file, line, message: `${directive} ${refused}` });
      else ignores.push({ file, line, directive });
    }
  }

  const skipped = [];
  let checked = targets;
  if (!noBaseline) {
    const baseline = readBaseline(baselinePath);
    const recorded = new Map(baseline.files.map((entry) => [entry.name, entry]));
    checked = [];
    for (const file of targets) {
      const entry = path.dirname(file) === path.resolve(migrationsDir) ? recorded.get(path.basename(file)) : undefined;
      if (entry && sha256(file) === entry.sha256) {
        skipped.push(file);
        continue;
      }
      if (entry) {
        refusals.push({ file, message: "changed since it was recorded in the baseline: a migration that may have run must not change" });
      }
      checked.push(file);
    }
    if (fullRun) {
      for (const entry of baseline.files) {
        const file = path.join(migrationsDir, entry.name);
        if (!existsSync(file)) refusals.push({ file, message: "is in the baseline but not in the migrations folder" });
      }
    }
  }

  const { findings, version } =
    checked.length > 0 ? runSquawk(checked, { toolDir, configPath, install }) : { findings: [], version: undefined };
  return { checked, skipped, findings, refusals, ignores, version };
}

function main(argv) {
  let result;
  try {
    result = lintMigrations(parseArgs(argv));
  } catch (error) {
    if (!(error instanceof UsageError || error instanceof ToolError)) throw error;
    console.error(`lint-postgres-migrations: ${error.message}`);
    return 2;
  }
  for (const { file, line, directive } of result.ignores) {
    console.log(`ignore in use: ${display(file)}:${line} ${directive}`);
  }
  const problems = [
    ...result.refusals.map(({ file, line, message }) => `${display(file)}${line ? `:${line}` : ""}${line ? " " : ": "}${message}`),
    ...result.findings.flatMap(({ file, line, column, rule, message, help }) => [
      `${display(file)}:${line}:${column} ${rule}: ${message}`,
      ...(help ? [`  help: ${help}`] : []),
    ]),
  ];
  const count = result.refusals.length + result.findings.length;
  if (count > 0) {
    console.error(problems.join("\n"));
    console.error(
      `lint-postgres-migrations: ${count} problem(s) in the ${result.checked.length} file(s) checked. ` +
        "Rules: https://squawkhq.com/docs/rules",
    );
    return 1;
  }
  const skipped = result.skipped.length
    ? ` Skipped ${result.skipped.length} file(s) recorded before the linter and unchanged since ` +
      `(tools/squawk/baseline.json): ${result.skipped.map((file) => path.basename(file)).join(", ")}.`
    : "";
  const checked = result.version
    ? `Squawk ${result.version} checked ${result.checked.length} file(s): clean.`
    : "no file to check.";
  console.log(`lint-postgres-migrations: ${checked}${skipped}`);
  return 0;
}

// Node runs the main module from its real path while process.argv[1] keeps any
// symlink, so compare real paths: a plain comparison would skip main() and exit
// 0 when the script is run through a link (macOS /tmp is one).
function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  process.exitCode = main(process.argv.slice(2));
}
