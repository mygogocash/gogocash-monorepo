#!/usr/bin/env node
// Mutation testing on the files a branch changed (#6454).
//
//   npm run mutation:changed
//   npm run mutation:changed -- --budget-minutes 10 --concurrency 4
//   npm run mutation:changed -- --files apps/api/src/audit/script-inventory.ts
//   npm run mutation:changed -- --files apps/api/src/point/point.service.ts:534-554
//   npm run mutation:changed -- --summary "$GITHUB_STEP_SUMMARY"
//
// Takes the names from `git diff --name-only origin/main...HEAD` (or --files),
// keeps the API source files in scope (audit, withdraw, point), pairs each with
// its own spec files (in withdraw and point also the specs beside it that import
// it), and runs StrykerJS (Jest runner, incremental) on those files only, from
// apps/api, on half the cores unless --concurrency says otherwise. A changed
// source is mutated on the lines the diff adds (`git diff -U0`); a source a
// changed spec brings in, or a --files entry with no range, is mutated whole.
// The mutants are counted first, and a file that cannot fit the budget is
// skipped. Specs that cannot run in Stryker's copy of apps/api are left out.
// With nothing in scope it exits 0 at once; anything in scope it leaves out is
// named. --summary appends the outcome and the score table, in Markdown, to a
// file (the CI job summary, #6454 Part 2).
//
// Exit codes: 0 the run finished (whatever the score: it reports, it does not
// block) or nothing was in scope; Stryker's own code when it failed; 2 a usage
// or git error, or a summary it could not write; 124 the run went over the time
// budget and was stopped.
//
// How to read a surviving mutant: knowledge/testing/mutation.md.
import { spawn, spawnSync } from 'node:child_process';
import { scrubGitEnv } from './lib/scrub-git-env.mjs';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { JSON_REPORT_FILE, SPEC_FILES_ENV, TEMP_DIR_NAME } from './mutation/stryker.config.mjs';

export const API_DIR = 'apps/api';
/** Folders whose changed files are mutated. packages/contracts is out: its tests are not Jest. */
export const IN_SCOPE_DIRS = Object.freeze([
  'apps/api/src/audit/',
  'apps/api/src/withdraw/',
  'apps/api/src/point/',
]);
export { SPEC_FILES_ENV };
/**
 * The incremental file for one set of files, relative to apps/api (the folder is
 * git-ignored). One file per set: Stryker keeps every file of an incremental
 * report in its score table, so a shared file mixed an earlier run's files into
 * this one's score. A rerun on the same set reuses its results.
 */
export function incrementalFileFor(mutate) {
  const key = createHash('sha256').update([...mutate].sort().join('\n')).digest('hex').slice(0, 12);
  return `../../.stryker-reports/incremental-${key}.json`;
}
/** At half the cores the largest scanner PR measured (#6372) took 18 minutes. */
export const DEFAULT_BUDGET_MINUTES = 40;
/** Half the cores leaves the machine usable; Stryker's own default is all but one. */
export const DEFAULT_CONCURRENCY = '50%';
export const EXIT_OVER_BUDGET = 124;
/** withdraw/ and point/: at most this many extra specs that import a changed file. */
export const MAX_IMPORTING_SPECS = 8;
/** --summary lists at most this many undetected mutants; the log and the HTML report have all. */
export const MAX_LISTED_MUTANTS = 30;
const GRACE_MS = 30_000;
const POLL_MS = 1_000;

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_FILE = path.join(REPO_ROOT, 'scripts', 'mutation', 'stryker.config.mjs');

/** Plain path characters only: git quotes odd names, and Stryker splits --mutate on commas. */
const SAFE_PATH = /^[\w./-]+$/;
const REAL_MONGO_SPEC = /\.mongo(\.integration)?\.spec\.ts$/;

function isSourceName(name) {
  return name.endsWith('.ts') && !name.endsWith('.spec.ts') && !name.endsWith('.d.ts');
}

function inScopeDir(file) {
  return SAFE_PATH.test(file) && IN_SCOPE_DIRS.some((dir) => file.startsWith(dir));
}

export function isInScope(file) {
  return inScopeDir(file) && isSourceName(file);
}

function isUsableSpecName(name) {
  return name.endsWith('.spec.ts') && !REAL_MONGO_SPEC.test(name);
}

/**
 * The source file (name without `.ts`) a spec belongs to: the longest source name
 * in the same directory that the spec's name starts with. So in withdraw/
 * `account-closure-payout.service.spec.ts` goes to `account-closure-payout.service`,
 * not to `account-closure-payout`.
 */
function ownerOf(specName, names) {
  const specStem = specName.slice(0, -'.spec.ts'.length);
  return names
    .filter(isSourceName)
    .map((name) => name.slice(0, -'.ts'.length))
    .filter((stem) => specStem === stem || specStem.startsWith(`${stem}.`))
    .sort((a, b) => b.length - a.length)[0];
}

/** The spec files in a directory listing that belong to one source file. Real-Mongo specs need a database and are never picked. */
export function specsOwnedBy(sourceName, names) {
  const stem = sourceName.slice(0, -'.ts'.length);
  return names
    .filter((name) => isUsableSpecName(name) && ownerOf(name, names) === stem)
    .sort();
}

/** withdraw/ and point/ also test a module from specs named after other modules. */
const IMPORT_PAIRED_DIRS = Object.freeze(['apps/api/src/withdraw/', 'apps/api/src/point/']);

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Whether a source text imports, requires or mocks `./<stem>` (with or without an extension). */
function importsSibling(source, stem) {
  const target = escapeRegExp(`./${stem}`);
  const lead = String.raw`(?:\bfrom\s*|\bimport\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bjest\.mock\s*\(\s*)`;
  return new RegExp(`${lead}['"]${target}(?:\\.[cm]?[jt]s)?['"]`).test(source);
}

function isImportPaired(file) {
  return IMPORT_PAIRED_DIRS.some((prefix) => file.startsWith(prefix));
}

function commonPrefixLength(a, b) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  return i;
}

/** A name in an in-scope folder that cannot be passed to Stryker as it is (git quotes odd names). */
function isUnsafeInScope(file) {
  const unquoted = file.replace(/^"(.*)"$/, '$1');
  return !SAFE_PATH.test(file) && IN_SCOPE_DIRS.some((dir) => unquoted.startsWith(dir));
}

/**
 * Specs that cannot run in Stryker's copy of apps/api for a reason no import
 * check sees, by repo path.
 */
const SANDBOX_BROKEN_SPECS = Object.freeze({
  // Matches stack frames against apps/api/src/; in the copy the path is
  // .stryker-tmp/sandbox-xxxx/src/, so the initial test run fails.
  'apps/api/src/audit/mixed-object-id-paths.spec.ts': 'own-location',
});

/** Where a spec's relative imports land in Stryker's copy (a sandbox has apps/api's depth). */
const SANDBOX_API_DIR = path.posix.join(path.posix.normalize(path.posix.join(API_DIR, TEMP_DIR_NAME)), 'sandbox');
const RELATIVE_IMPORT =
  /(?:\bfrom\s*|\bimport\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bjest\.(?:mock|requireActual)\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g;

/**
 * Why a spec cannot run in Stryker's copy of apps/api, or null. A relative
 * import resolves to another place in the copy when it climbs out of apps/api
 * but not to the repo root: `../../../app/src/x` from apps/api/src/withdraw is
 * apps/app/src/x here and .stryker-tmp/app/src/x there (MODULE_NOT_FOUND). An
 * import of `../../../../packages/...` reaches the repo root from both, so it
 * still resolves.
 */
function sandboxBreakage(spec, source) {
  if (SANDBOX_BROKEN_SPECS[spec]) return { reason: SANDBOX_BROKEN_SPECS[spec], detail: null };
  const dir = path.posix.dirname(spec);
  const sandboxDir = path.posix.join(SANDBOX_API_DIR, path.posix.relative(API_DIR, dir));
  for (const [, specifier] of source.matchAll(RELATIVE_IMPORT)) {
    const real = path.posix.join(dir, specifier);
    const expected = real.startsWith(`${API_DIR}/`)
      ? path.posix.join(SANDBOX_API_DIR, path.posix.relative(API_DIR, real))
      : real;
    if (path.posix.join(sandboxDir, specifier) !== expected) return { reason: 'import', detail: specifier };
  }
  return null;
}

/** Stryker's --mutate entries for planned targets: the file, or one entry per line range. */
function mutatePatterns(targets) {
  return targets.flatMap(({ file, ranges }) =>
    ranges ? ranges.map(([start, end]) => `${file}:${start}-${end}`) : [file],
  );
}

/** The plan with only these targets: --mutate and the spec list follow them. */
function withTargets(plan, targets) {
  return {
    ...plan,
    targets,
    mutate: mutatePatterns(targets),
    specs: [...new Set(targets.flatMap((target) => target.specs))].sort(),
  };
}

/**
 * What to mutate and which specs to run, as paths relative to apps/api, and
 * what was left out and why (repo-relative): `noSpec` (a source with no spec of
 * its own), `orphanSpecs` (a changed spec with no source of its own), `unsafe`
 * (a name with characters Stryker cannot take), `unpairedImporters` (specs
 * past the MAX_IMPORTING_SPECS bound), `sandboxBroken` (specs that cannot run
 * in Stryker's copy of apps/api), `noRunnableSpec` (a source whose specs all
 * are such) and `noChangedLines` (a changed source with no added line).
 *
 * `changedLines` (repo path to added-line ranges, from the diff) narrows a
 * changed source to those lines; a source it does not list, such as one a
 * changed spec brings in, is mutated whole. Without it every file is whole.
 */
export function planRun(changedFiles, { listDir, readFile = () => '', changedLines = null }) {
  const targets = [];
  const noSpec = [];
  const orphanSpecs = [];
  const unsafe = [];
  const unpairedImporters = [];
  const noRunnableSpec = [];
  const noChangedLines = [];
  const broken = new Map();
  const runnable = (spec) => {
    if (!broken.has(spec)) broken.set(spec, sandboxBreakage(spec, readFile(spec)));
    return broken.get(spec) === null;
  };
  const candidates = new Set();
  for (const file of new Set(changedFiles)) {
    if (isUnsafeInScope(file)) {
      unsafe.push(file);
    } else if (inScopeDir(file) && isUsableSpecName(file)) {
      // A changed spec stands for the source file it belongs to; in withdraw/
      // and point/, failing that, for the sources beside it that it imports.
      const dir = path.posix.dirname(file);
      const names = listDir(dir);
      const owner = ownerOf(path.posix.basename(file), names);
      if (owner) {
        candidates.add(`${dir}/${owner}.ts`);
      } else if (names.includes(path.posix.basename(file))) {
        const imported = isImportPaired(file)
          ? names
              .filter(isSourceName)
              .filter((name) => importsSibling(readFile(file), name.slice(0, -'.ts'.length)))
          : [];
        if (imported.length === 0) orphanSpecs.push(file);
        for (const name of imported) candidates.add(`${dir}/${name}`);
      }
    } else {
      candidates.add(file);
    }
  }
  for (const file of [...candidates].filter(isInScope).sort()) {
    const dir = path.posix.dirname(file);
    const names = listDir(dir);
    const name = path.posix.basename(file);
    if (!names.includes(name)) continue; // deleted on this branch
    const ranges = changedLines?.has(file) ? changedLines.get(file) : null;
    if (ranges && ranges.length === 0) {
      noChangedLines.push(file);
      continue;
    }
    const allOwned = specsOwnedBy(name, names);
    const owned = allOwned.filter((spec) => runnable(`${dir}/${spec}`));
    let importers = [];
    let allImporters = [];
    if (isImportPaired(file)) {
      const stem = name.slice(0, -'.ts'.length);
      // Past the bound, keep the specs named most like the file. A spec that
      // cannot run in the copy takes no place.
      allImporters = names
        .filter((spec) => isUsableSpecName(spec) && !allOwned.includes(spec))
        .filter((spec) => importsSibling(readFile(`${dir}/${spec}`), stem));
      importers = allImporters
        .filter((spec) => runnable(`${dir}/${spec}`))
        .sort(
          (a, b) =>
            commonPrefixLength(b, stem) - commonPrefixLength(a, stem) || (a < b ? -1 : a > b ? 1 : 0),
        );
      if (importers.length > MAX_IMPORTING_SPECS) {
        unpairedImporters.push({ file, count: importers.length - MAX_IMPORTING_SPECS });
        importers = importers.slice(0, MAX_IMPORTING_SPECS);
      }
    }
    const paired = [...owned, ...importers];
    if (paired.length === 0) {
      if (allOwned.length + allImporters.length > 0) noRunnableSpec.push(file);
      else noSpec.push(file);
      continue;
    }
    targets.push({
      file: path.posix.relative(API_DIR, file),
      ranges,
      specs: paired.map((spec) => path.posix.relative(API_DIR, `${dir}/${spec}`)),
    });
  }
  const sandboxBroken = [...broken]
    .filter(([, why]) => why !== null)
    .map(([spec, why]) => ({ spec, ...why }))
    .sort((a, b) => (a.spec < b.spec ? -1 : a.spec > b.spec ? 1 : 0));
  return withTargets(
    {
      noSpec,
      orphanSpecs: orphanSpecs.sort(),
      unsafe: unsafe.sort(),
      unpairedImporters,
      sandboxBroken,
      noRunnableSpec,
      noChangedLines,
      tooBig: [],
      noMutants: [],
    },
    targets,
  );
}

/**
 * Added lines per file from `git diff -U0` output, as merged [start, end]
 * ranges keyed by the new repo path. A changed file with no added line (only
 * deletions, a rename, a mode change) maps to []; a deleted file is absent.
 * Lines are only read as headers before a file's first hunk, so a content line
 * that starts with "+++" is not mistaken for one. A name git quotes (spaces,
 * odd characters) is left to the unsafe-name check.
 */
export function parseChangedLines(diff) {
  const lines = new Map();
  let file = null;
  let inHeader = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const names = /^diff --git a\/\S+ b\/(\S+)$/.exec(line);
      file = names ? names[1] : null;
      if (file && !lines.has(file)) lines.set(file, []);
      inHeader = true;
    } else if (inHeader && (line.startsWith('deleted file mode') || line === '+++ /dev/null')) {
      if (file) lines.delete(file);
      file = null;
    } else if (line.startsWith('@@ ')) {
      inHeader = false;
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
      const count = hunk ? Number(hunk[2] ?? 1) : 0;
      if (file && count > 0) {
        const start = Number(hunk[1]);
        const ranges = lines.get(file);
        const last = ranges.at(-1);
        if (last && last[1] + 1 >= start) last[1] = Math.max(last[1], start + count - 1);
        else ranges.push([start, start + count - 1]);
      }
    }
  }
  return lines;
}

const FILE_RANGE = /^(.+):([1-9]\d*)-([1-9]\d*)$/;

/** `--files` entries split into file names and the line ranges some of them carry. */
export function splitFileRanges(entries) {
  const files = [];
  const changedLines = new Map();
  for (const entry of entries) {
    const match = FILE_RANGE.exec(entry);
    const file = match ? match[1] : entry;
    if (!files.includes(file)) files.push(file);
    if (match) {
      if (!changedLines.has(file)) changedLines.set(file, []);
      changedLines.get(file).push([Number(match[2]), Number(match[3])]);
    }
  }
  return { files, changedLines };
}

/**
 * Mutants per test runner per minute, the slowest rate measured on the CI
 * runner (depot-ubuntu-24.04-8, 15 Nov 2026, with the 60 s mutant timeout):
 * audit/script-inventory.ts, 786 mutants in 24 min 5 s at 8 runners (4.08).
 * Mostly static mutants, which reload the module and run every test.
 */
export const MUTANTS_PER_RUNNER_MINUTE = 4;
/**
 * withdraw/ runs slower: withdraw.service.ts pairs with up to nine specs and
 * 535 tests. Measured there: 21 mutants in an 80.6 s mutant phase, and 287 in
 * 12 min 15 s, at 8 runners (about 2 to 2.3).
 */
export const WITHDRAW_MUTANTS_PER_RUNNER_MINUTE = 2;

/** The rate the fit check assumes for a file (repo or apps/api path). */
export function rateFor(file) {
  return file.includes('src/withdraw/') ? WITHDRAW_MUTANTS_PER_RUNNER_MINUTE : MUTANTS_PER_RUNNER_MINUTE;
}

/** The rest of the budget goes to instrumenting, the initial test run and the reports. */
const USABLE_SHARE = 0.8;

/** The test runners Stryker starts for a --concurrency value (its own rule for a share). */
export function runnersFor(concurrency, cpuCount) {
  const share = /^(\d+)%$/.exec(String(concurrency));
  if (share) return Math.max(1, Math.round((cpuCount * Number(share[1])) / 100));
  return Math.max(1, Number(concurrency));
}

/** How many mutants fit the budget at a rate (the default rate unless given). */
export function mutantCapacity({ budgetMinutes, runners, rate = MUTANTS_PER_RUNNER_MINUTE }) {
  return Math.floor(rate * runners * budgetMinutes * USABLE_SHARE);
}

const SILENT_LOGGER = Object.freeze(
  Object.fromEntries(
    ['trace', 'debug', 'info', 'warn', 'error', 'fatal'].flatMap((level) => [
      [level, () => {}],
      [`is${level[0].toUpperCase()}${level.slice(1)}Enabled`, () => false],
    ]),
  ),
);

/**
 * The mutants Stryker would make in each target, from Stryker's own
 * instrumenter (well under a second for the largest in-scope file). The
 * instrumenter is resolved through @stryker-mutator/core, which pins it to its
 * own version, so it is not a dependency of its own here.
 */
export async function countMutantsWithStryker(targets, { repoRoot = REPO_ROOT } = {}) {
  const mutants = await mutantsWithStryker(targets, { repoRoot });
  return new Map([...mutants].map(([file, list]) => [file, list.length]));
}

/** The mutants themselves, per target, as Stryker's instrumenter makes them. */
export async function mutantsWithStryker(targets, { repoRoot = REPO_ROOT } = {}) {
  const fromRoot = createRequire(path.join(repoRoot, 'package.json'));
  const fromCore = createRequire(fromRoot.resolve('@stryker-mutator/core/package.json'));
  const manifest = fromCore.resolve('@stryker-mutator/instrumenter/package.json');
  const { Instrumenter } = await import(pathToFileURL(path.join(path.dirname(manifest), 'dist/src/index.js')).href);
  const instrumenter = new Instrumenter(SILENT_LOGGER);
  const mutants = new Map();
  for (const { file, ranges } of targets) {
    const name = path.join(repoRoot, API_DIR, file);
    const mutate = ranges
      ? ranges.map(([start, end]) => ({
          start: { line: start - 1, column: 0 },
          end: { line: end - 1, column: Number.MAX_SAFE_INTEGER },
        }))
      : true;
    const result = await instrumenter.instrument([{ name, content: readFileSync(name, 'utf8'), mutate }], {
      plugins: null,
      excludedMutations: [],
      ignorers: [],
    });
    mutants.set(file, result.mutants);
  }
  return mutants;
}

/**
 * What the run left out, one sentence each; `name` formats a path (plain in the
 * log, a code span in the summary).
 */
function leftOutMessages(plan, name = (file) => file) {
  return [
    ...plan.unsafe.map(
      (file) => `${name(file)} skipped: only letters, digits and _ . / - can be passed to Stryker`,
    ),
    ...plan.orphanSpecs.map(
      (file) => `${name(file)} is a spec with no source file of its own next to it; nothing to mutate for it`,
    ),
    ...(plan.noChangedLines ?? []).map(
      (file) => `${name(file)} has no added or changed line (only deletions, or a rename); nothing to mutate`,
    ),
    ...(plan.sandboxBroken ?? []).map(({ spec, reason, detail }) =>
      reason === 'import'
        ? `${name(spec)} imports ${name(detail)}, which Stryker's copy of apps/api cannot resolve; left out of the run`
        : `${name(spec)} reads its own location, which differs in Stryker's copy of apps/api; left out of the run`,
    ),
    ...(plan.noRunnableSpec ?? []).map(
      (file) => `${name(file)} has no spec that can run in Stryker's copy of apps/api; not mutated`,
    ),
    ...plan.noSpec.map((file) => `${name(file)} has no spec file of its own next to it; not mutated`),
    ...plan.unpairedImporters.map(
      ({ file, count }) =>
        `${name(file)}: ${count} more spec(s) import it; only the first ${MAX_IMPORTING_SPECS} run`,
    ),
    ...(plan.noMutants ?? []).map((file) => `${name(file)}: no mutant in the lines to mutate; not mutated`),
    ...(plan.tooBig ?? []).map(({ file, count }) => {
      const rate = rateFor(file);
      const fit = mutantCapacity({ budgetMinutes: plan.fit.budgetMinutes, runners: plan.fit.runners, rate });
      return (
        `${name(file)}: ${count} mutants would not fit the ${plan.fit.budgetMinutes}-minute budget ` +
        `(about ${fit} at ${rate} per runner-minute on ${plan.fit.runners} ` +
        `runner${plan.fit.runners === 1 ? '' : 's'}); not mutated`
      );
    }),
  ];
}

function usage(message) {
  return new Error(
    `mutation-changed: ${message}\n` +
      'usage: node scripts/mutation-changed.mjs [--budget-minutes N] [--concurrency N|N%] [--files a.ts,b.ts] [--summary FILE]',
  );
}

export function parseArgs(argv) {
  const options = {
    budgetMinutes: DEFAULT_BUDGET_MINUTES,
    files: null,
    concurrency: DEFAULT_CONCURRENCY,
    summary: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === '--budget-minutes') {
      const minutes = Number(value);
      if (!Number.isFinite(minutes) || minutes <= 0) throw usage('--budget-minutes needs a positive number');
      options.budgetMinutes = minutes;
      i += 1;
    } else if (flag === '--concurrency') {
      // Stryker's own forms: a worker count, or a share of the cores.
      if (!/^([1-9]\d*|(100|[1-9]?\d)%)$/.test(value ?? '') || value === '0%') {
        throw usage('--concurrency needs a worker count such as 4, or a share such as 50%');
      }
      options.concurrency = value;
      i += 1;
    } else if (flag === '--files') {
      if (!value) throw usage('--files needs a comma-separated list');
      options.files = value
        .split(',')
        .map((file) => file.trim())
        .filter(Boolean);
      for (const entry of options.files) {
        const range = FILE_RANGE.exec(entry);
        if (entry.includes(':') && (!range || Number(range[3]) < Number(range[2]))) {
          throw usage(`--files ${entry}: a line range is file:start-end, both from 1, start <= end`);
        }
      }
      i += 1;
    } else if (flag === '--summary') {
      if (!value) throw usage('--summary needs a file to append the report to');
      options.summary = value;
      i += 1;
    } else {
      throw usage(`unknown argument ${flag}`);
    }
  }
  return options;
}

/**
 * Plans the run, starts Stryker unless nothing is in scope, and stops it when it
 * goes over the budget. Every side effect is injected, so the tests drive the
 * clock and the child process by hand.
 */
export async function runMutationChanged({
  changedFiles,
  repoRoot = REPO_ROOT,
  listDir,
  spawnStryker,
  now = Date.now,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  budgetMs = DEFAULT_BUDGET_MINUTES * 60_000,
  graceMs = GRACE_MS,
  log = console.log,
  env = process.env,
  readFile = () => '',
  concurrency = DEFAULT_CONCURRENCY,
  changedLines = null,
  countMutants = (targets) => countMutantsWithStryker(targets, { repoRoot }),
  cpuCount = availableParallelism(),
  removeTempDir = () =>
    rmSync(path.resolve(repoRoot, API_DIR, TEMP_DIR_NAME), { recursive: true, force: true }),
}) {
  const minutes = Number((budgetMs / 60_000).toFixed(2));
  let plan = planRun(changedFiles, { listDir, readFile, changedLines });
  if (plan.targets.length > 0) {
    // A counter may answer null: no count, no fit check (a test seam).
    let counts = null;
    try {
      const answer = countMutants(plan.targets);
      // Awaited only when it is a promise: a synchronous counter (the tests')
      // keeps the start synchronous.
      counts = typeof answer?.then === 'function' ? await answer : answer;
    } catch (error) {
      log(`mutation: could not count the mutants: ${error.message}; running without the fit check`);
    }
    if (counts) plan = fitToBudget(plan, counts, { concurrency, cpuCount, minutes, log });
  }
  for (const message of leftOutMessages(plan)) log(`mutation: ${message}`);
  if (plan.mutate.length === 0) {
    let status = 'nothing-in-scope';
    if (plan.noSpec.length > 0 || plan.noRunnableSpec.length > 0) status = 'no-specs';
    else if (plan.orphanSpecs.length > 0) status = 'no-source';
    else if (plan.unsafe.length > 0) status = 'unsafe-names';
    else if (plan.noChangedLines.length > 0) status = 'no-changed-lines';
    else if (plan.tooBig.length > 0) status = 'too-big';
    else if (plan.noMutants.length > 0) status = 'no-mutants';
    if (status === 'nothing-in-scope') {
      log(`mutation: nothing in scope (${IN_SCOPE_DIRS.join(', ')}); nothing to run`);
    }
    return { code: 0, status, plan };
  }

  log(`mutation: ${plan.targets.length} file(s): ${plan.mutate.join(', ')}`);
  log(`mutation: spec files: ${plan.specs.join(', ')}`);
  log(`mutation: budget ${minutes} min`);

  const args = [
    'run',
    CONFIG_FILE,
    '--mutate',
    plan.mutate.join(','),
    '--incremental',
    '--incrementalFile',
    incrementalFileFor(plan.mutate),
    '--concurrency',
    String(concurrency),
  ];
  const child = spawnStryker({
    args,
    cwd: path.join(repoRoot, API_DIR),
    env: { ...env, [SPEC_FILES_ENV]: JSON.stringify(plan.specs) },
  });

  const startedAt = now();
  let stopped = false;
  let killed = false;
  const timer = setIntervalFn(() => {
    const elapsed = now() - startedAt;
    if (!stopped && elapsed > budgetMs) {
      stopped = true;
      log(`mutation: over the ${minutes}-minute budget; stopping Stryker`);
      child.kill('SIGTERM');
    } else if (stopped && !killed && elapsed > budgetMs + graceMs) {
      killed = true;
      child.kill('SIGKILL');
    }
  }, POLL_MS);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearIntervalFn(timer);
      resolve({ ...result, plan, elapsedMs: now() - startedAt });
    };
    child.on('error', (error) => {
      log(`mutation: could not start Stryker: ${error.message}`);
      finish({ code: 2, status: 'failed' });
    });
    child.on('exit', (code) => {
      // Stryker removes its sandbox after a run it finishes, not after a signal.
      removeTempDir();
      if (stopped) {
        log(`mutation: stopped, no result. Rerun with a larger --budget-minutes or fewer --files.`);
        finish({ code: EXIT_OVER_BUDGET, status: 'over-budget' });
      } else if (code === 0) {
        finish({ code: 0, status: 'done' });
      } else {
        finish({ code: code ?? 1, status: 'failed' });
      }
    });
  });
}

/**
 * Keeps, smallest first, the targets whose mutants fit the budget at the
 * measured rate; the rest is named with its count, and a target whose lines
 * hold no mutant is dropped. (When the count itself fails the plan stays as it
 * is, and the budget still stops the run.)
 */
function fitToBudget(plan, counts, { concurrency, cpuCount, minutes, log }) {
  const runners = runnersFor(concurrency, cpuCount);
  // In mutants at the default rate: a file at half the rate costs double.
  const capacity = mutantCapacity({ budgetMinutes: minutes, runners });
  const repoPath = (target) => path.posix.join(API_DIR, target.file);
  const noMutants = plan.targets.filter((target) => counts.get(target.file) === 0).map(repoPath);
  const counted = plan.targets
    .filter((target) => counts.get(target.file) !== 0)
    .map((target) => {
      const count = counts.get(target.file) ?? 0;
      return { target, count, cost: (count * MUTANTS_PER_RUNNER_MINUTE) / rateFor(target.file) };
    })
    .sort((a, b) => a.cost - b.cost || (a.target.file < b.target.file ? -1 : 1));
  const kept = new Set();
  const tooBig = [];
  let mutants = 0;
  let used = 0;
  for (const { target, count, cost } of counted) {
    if (used + cost <= capacity) {
      kept.add(target);
      used += cost;
      mutants += count;
    } else {
      tooBig.push({ file: repoPath(target), count });
    }
  }
  log(
    `mutation: ${mutants} mutant(s) to run, about ${Math.ceil(used / (MUTANTS_PER_RUNNER_MINUTE * runners))} ` +
      `of ${minutes} min on ${runners} runner(s) at the measured rates`,
  );
  return withTargets(
    {
      ...plan,
      noMutants,
      tooBig: tooBig.sort((a, b) => (a.file < b.file ? -1 : 1)),
      fit: { budgetMinutes: minutes, capacity, runners },
    },
    plan.targets.filter((target) => kept.has(target)),
  );
}

const UNDETECTED = Object.freeze({ Survived: 'survived', NoCoverage: 'no coverage' });

function countRow(file, mutants) {
  const count = (...statuses) => mutants.filter((mutant) => statuses.includes(mutant.status)).length;
  const row = {
    file,
    killed: count('Killed'),
    timeout: count('Timeout'),
    survived: count('Survived'),
    noCoverage: count('NoCoverage'),
    errors: count('RuntimeError', 'CompileError'),
  };
  // Stryker's mutation score: detected over valid. Errors, ignored and pending
  // mutants are not valid.
  const valid = row.killed + row.timeout + row.survived + row.noCoverage;
  return { ...row, score: valid > 0 ? ((row.killed + row.timeout) / valid) * 100 : null };
}

/**
 * The score table of a Stryker JSON report (mutation-testing-report-schema):
 * one row per file, sorted, a total, and the undetected mutants (survived or no
 * coverage) by file, line and column. Paths stay as the report has them,
 * relative to apps/api.
 */
export function summarizeReport(report) {
  const entries = Object.entries(report?.files ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const files = entries.map(([file, result]) => countRow(file, result.mutants ?? []));
  const total = countRow(
    'All files',
    entries.flatMap(([, result]) => result.mutants ?? []),
  );
  const undetected = entries
    .flatMap(([file, result]) =>
      (result.mutants ?? [])
        .filter((mutant) => Object.hasOwn(UNDETECTED, mutant.status))
        .map((mutant) => ({
          file,
          line: mutant.location?.start?.line ?? 0,
          column: mutant.location?.start?.column ?? 0,
          mutatorName: mutant.mutatorName,
          status: mutant.status,
        })),
    )
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || a.column - b.column));
  return { files, total, undetected };
}

/** A code span; a backtick in the text would end it early. */
function code(text) {
  return `\`${String(text).replaceAll('`', "'")}\``;
}

function percent(score) {
  return score === null ? 'n/a' : `${score.toFixed(1)}%`;
}

function duration(ms) {
  const seconds = Math.round(ms / 1000);
  return seconds >= 60 ? `${Math.floor(seconds / 60)} min ${seconds % 60} s` : `${seconds} s`;
}

function scoreTable(summary) {
  const row = (name, r) =>
    `| ${name} | ${percent(r.score)} | ${r.killed} | ${r.timeout} | ${r.survived} | ${r.noCoverage} | ${r.errors} |`;
  return [
    '| File | Score | Killed | Timed out | Survived | No coverage | Errors |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...summary.files.map((r) => row(code(path.posix.join(API_DIR, r.file)), r)),
    row('All files', summary.total),
    '',
    // A timeout is a hang or a run too slow for its timer; it is not a kill
    // seen, so the counts are shown apart.
    `The score counts a timed-out mutant as detected, as Stryker does: killed ${summary.total.killed}, ` +
      `timed out ${summary.total.timeout}, of ${
        summary.total.killed + summary.total.timeout + summary.total.survived + summary.total.noCoverage
      } valid mutants.`,
  ];
}

function undetectedList(summary) {
  if (summary.undetected.length === 0) return ['No mutant survived.'];
  const listed = summary.undetected.slice(0, MAX_LISTED_MUTANTS);
  const more = summary.undetected.length - listed.length;
  return [
    'Undetected mutants (survived, or no test runs the line), by file and line:',
    '',
    ...listed.map(
      (m) =>
        `- ${code(`${path.posix.join(API_DIR, m.file)}:${m.line}:${m.column}`)} ${m.mutatorName}, ${UNDETECTED[m.status]}`,
    ),
    ...(more > 0 ? [`- and ${more} more: see the log or the HTML report`] : []),
  ];
}

/**
 * The run's outcome in Markdown, for --summary (the CI job summary). Every
 * outcome says what happened; a finished run adds the score table and the
 * undetected mutants, and what was left out is always named.
 */
export function formatSummary({ result, report = null, reportError, budgetMinutes, concurrency }) {
  const minutes = budgetMinutes === undefined ? undefined : Number(budgetMinutes.toFixed(2));
  const settings = [
    minutes === undefined ? null : `budget ${minutes} min`,
    concurrency ? `concurrency ${concurrency}` : null,
  ].filter(Boolean);
  const lines = ['## Mutation report (advisory)', ''];
  const targets = result.plan?.targets ?? [];
  const ranged = targets.filter((target) => target.ranges).length;
  let scope = '';
  if (ranged > 0) scope = ranged === targets.length ? ', changed lines only,' : ` (${ranged} on changed lines only)`;
  let table = null;
  switch (result.status) {
    case 'done': {
      lines.push(
        `${targets.length} file${targets.length === 1 ? '' : 's'} mutated${scope} in ${duration(result.elapsedMs ?? 0)}` +
          `${settings.length > 0 ? ` (${settings.join(', ')})` : ''}.`,
      );
      if (report) {
        table = summarizeReport(report);
      } else {
        lines.push(
          '',
          `Stryker finished, but its JSON report (${code('.stryker-reports/mutation.json')}) could not be read: ${reportError ?? 'no report'}`,
        );
      }
      break;
    }
    case 'nothing-in-scope':
      lines.push(`Nothing in scope (${IN_SCOPE_DIRS.map(code).join(', ')}): nothing ran.`);
      break;
    case 'no-specs':
    case 'no-source':
    case 'unsafe-names':
    case 'no-changed-lines':
    case 'too-big':
    case 'no-mutants':
      lines.push('Nothing was mutated: see what was left out below.');
      break;
    case 'over-budget':
      lines.push(
        `Stopped at the ${minutes}-minute budget: no score. Run ${code('npm run mutation:changed')} locally ` +
          `with a larger ${code('--budget-minutes')}, or fewer ${code('--files')}.`,
      );
      break;
    case 'failed':
      lines.push(`Stryker failed (exit ${result.code}): no score. See the log.`);
      break;
    case 'git-error':
      lines.push(`Could not list the changed files: ${result.error}`);
      break;
    default:
      lines.push(`The run stopped (${result.status}, exit ${result.code}): ${result.error ?? 'see the log'}`);
  }
  if (table) lines.push('', ...scoreTable(table), '', ...undetectedList(table));
  const leftOut = result.plan ? leftOutMessages(result.plan, code) : [];
  if (leftOut.length > 0) lines.push('', 'Left out:', '', ...leftOut.map((message) => `- ${message}`));
  lines.push(
    '',
    `Report only: no score blocks a merge until Fronk sets a threshold (#6454). ` +
      `How to read a surviving mutant: ${code('knowledge/testing/mutation.md')}.`,
  );
  return `${lines.join('\n')}\n`;
}

function readJsonReport(repoRoot) {
  try {
    return { report: JSON.parse(readFileSync(path.resolve(repoRoot, API_DIR, JSON_REPORT_FILE), 'utf8')) };
  } catch (error) {
    return { report: null, reportError: error.message };
  }
}

function gitDiff(repoRoot, args) {
  const diff = spawnSync('git', ['diff', ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    env: scrubGitEnv(),
  });
  if (diff.status !== 0) {
    throw new Error(`mutation-changed: git diff origin/main...HEAD failed: ${(diff.stderr ?? '').trim()}`);
  }
  return diff.stdout;
}

function changedFilesFromGit(repoRoot) {
  return gitDiff(repoRoot, ['--name-only', 'origin/main...HEAD']).split('\n').filter(Boolean);
}

/** The added lines of the in-scope files, from the same merge-base diff. */
export function changedLinesFromGit(repoRoot) {
  const scope = IN_SCOPE_DIRS.map((dir) => dir.slice(0, -1));
  return parseChangedLines(
    gitDiff(repoRoot, ['--no-color', '--no-ext-diff', '-U0', '-M', 'origin/main...HEAD', '--', ...scope]),
  );
}

/**
 * Starts Stryker as the leader of its own process group. Stopping it signals the
 * whole group, and whatever is left of the group when Stryker exits is killed:
 * on a busy machine a SIGTERM to Stryker alone left a test runner worker behind,
 * orphaned under pid 1.
 */
export function strykerInItsOwnGroup({ spawnFn = spawn, killFn = process.kill, bin = strykerBin() } = {}) {
  return ({ args, cwd, env }) => {
    const child = spawnFn(process.execPath, [bin, ...args], {
      cwd,
      env,
      stdio: 'inherit',
      detached: true,
    });
    const signalGroup = (signal) => {
      try {
        killFn(-child.pid, signal);
      } catch {
        // The group is already gone.
      }
    };
    child.on('exit', () => signalGroup('SIGKILL'));
    return Object.assign(child, { kill: (signal) => signalGroup(signal) });
  };
}

function strykerBin() {
  const require = createRequire(import.meta.url);
  const manifest = require.resolve('@stryker-mutator/core/package.json');
  return path.join(path.dirname(manifest), 'bin', 'stryker.js');
}

async function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(error.message);
    return 2;
  }
  const result = await runFromCli(options);
  if (options.summary) {
    const { report = null, reportError } = result.status === 'done' ? readJsonReport(REPO_ROOT) : {};
    const text = formatSummary({
      result,
      report,
      reportError,
      budgetMinutes: options.budgetMinutes,
      concurrency: options.concurrency,
    });
    try {
      appendFileSync(options.summary, text);
    } catch (error) {
      // The summary is where the CI job's reader finds the score; losing it is
      // a failed run, not a quiet one.
      console.error(`mutation-changed: could not write the summary to ${options.summary}: ${error.message}`);
      return 2;
    }
  }
  return result.code;
}

async function runFromCli(options) {
  let changedFiles;
  let changedLines;
  try {
    if (options.files) {
      ({ files: changedFiles, changedLines } = splitFileRanges(options.files));
    } else {
      changedFiles = changedFilesFromGit(REPO_ROOT);
      changedLines = changedLinesFromGit(REPO_ROOT);
    }
  } catch (error) {
    console.error(error.message);
    return { code: 2, status: 'git-error', error: error.message.replace(/^mutation-changed: /, '') };
  }
  try {
    return await runMutationChanged({
      changedFiles,
      changedLines,
      listDir: (dir) => {
        try {
          return readdirSync(path.join(REPO_ROOT, dir));
        } catch {
          return [];
        }
      },
      readFile: (file) => {
        try {
          return readFileSync(path.join(REPO_ROOT, file), 'utf8');
        } catch {
          return '';
        }
      },
      concurrency: options.concurrency,
      spawnStryker: (request) => {
        const child = strykerInItsOwnGroup()(request);
        // Its own group does not get the terminal's Ctrl-C; pass it on.
        for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
          process.on(signal, () => child.kill(signal));
        }
        return child;
      },
      budgetMs: options.budgetMinutes * 60_000,
    });
  } catch (error) {
    console.error(`mutation-changed: ${error.message}`);
    return { code: 2, status: 'error', error: error.message };
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
