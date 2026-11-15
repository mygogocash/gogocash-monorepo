#!/usr/bin/env node
// Mutation testing on the files a branch changed (#6454).
//
//   npm run mutation:changed
//   npm run mutation:changed -- --budget-minutes 10 --concurrency 4
//   npm run mutation:changed -- --files apps/api/src/audit/script-inventory.ts
//
// Takes the names from `git diff --name-only origin/main...HEAD` (or --files),
// keeps the API source files in scope (audit, withdraw, point), pairs each with
// its own spec files (in withdraw and point also the specs beside it that import
// it), and runs StrykerJS (Jest runner, incremental) on those files only, from
// apps/api, on half the cores unless --concurrency says otherwise. With nothing
// in scope it exits 0 at once; anything in scope it leaves out is named.
//
// Exit codes: 0 the run finished (whatever the score: it reports, it does not
// block) or nothing was in scope; Stryker's own code when it failed; 2 a usage
// or git error; 124 the run went over the time budget and was stopped.
//
// How to read a surviving mutant: knowledge/testing/mutation.md.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { SPEC_FILES_ENV, TEMP_DIR_NAME } from './mutation/stryker.config.mjs';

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
 * What to mutate and which specs to run, as paths relative to apps/api, and
 * what was left out and why (repo-relative): `noSpec` (a source with no spec of
 * its own), `orphanSpecs` (a changed spec with no source of its own), `unsafe`
 * (a name with characters Stryker cannot take) and `unpairedImporters` (specs
 * past the MAX_IMPORTING_SPECS bound).
 */
export function planRun(changedFiles, { listDir, readFile = () => '' }) {
  const mutate = [];
  const specs = new Set();
  const noSpec = [];
  const orphanSpecs = [];
  const unsafe = [];
  const unpairedImporters = [];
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
    const owned = specsOwnedBy(name, names);
    let importers = [];
    if (isImportPaired(file)) {
      const stem = name.slice(0, -'.ts'.length);
      // Past the bound, keep the specs named most like the file.
      importers = names
        .filter((spec) => isUsableSpecName(spec) && !owned.includes(spec))
        .filter((spec) => importsSibling(readFile(`${dir}/${spec}`), stem))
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
      noSpec.push(file);
      continue;
    }
    mutate.push(path.posix.relative(API_DIR, file));
    for (const spec of paired) specs.add(path.posix.relative(API_DIR, `${dir}/${spec}`));
  }
  return {
    mutate,
    specs: [...specs].sort(),
    noSpec,
    orphanSpecs: orphanSpecs.sort(),
    unsafe: unsafe.sort(),
    unpairedImporters,
  };
}

function usage(message) {
  return new Error(
    `mutation-changed: ${message}\n` +
      'usage: node scripts/mutation-changed.mjs [--budget-minutes N] [--concurrency N|N%] [--files a.ts,b.ts]',
  );
}

export function parseArgs(argv) {
  const options = { budgetMinutes: DEFAULT_BUDGET_MINUTES, files: null, concurrency: DEFAULT_CONCURRENCY };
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
  removeTempDir = () =>
    rmSync(path.resolve(repoRoot, API_DIR, TEMP_DIR_NAME), { recursive: true, force: true }),
}) {
  const plan = planRun(changedFiles, { listDir, readFile });
  for (const file of plan.unsafe) {
    log(`mutation: ${file} skipped: only letters, digits and _ . / - can be passed to Stryker`);
  }
  for (const file of plan.orphanSpecs) {
    log(`mutation: ${file} is a spec with no source file of its own next to it; nothing to mutate for it`);
  }
  for (const file of plan.noSpec) {
    log(`mutation: ${file} has no spec file of its own next to it; not mutated`);
  }
  for (const { file, count } of plan.unpairedImporters) {
    log(`mutation: ${file}: ${count} more spec(s) import it; only the first ${MAX_IMPORTING_SPECS} run`);
  }
  if (plan.mutate.length === 0) {
    let status = 'nothing-in-scope';
    if (plan.noSpec.length > 0) status = 'no-specs';
    else if (plan.orphanSpecs.length > 0) status = 'no-source';
    else if (plan.unsafe.length > 0) status = 'unsafe-names';
    if (status === 'nothing-in-scope') {
      log(`mutation: nothing in scope (${IN_SCOPE_DIRS.join(', ')}); nothing to run`);
    }
    return { code: 0, status, plan };
  }

  log(`mutation: ${plan.mutate.length} file(s): ${plan.mutate.join(', ')}`);
  log(`mutation: spec files: ${plan.specs.join(', ')}`);
  const minutes = Number((budgetMs / 60_000).toFixed(2));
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
      resolve({ ...result, plan });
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

function changedFilesFromGit(repoRoot) {
  const diff = spawnSync('git', ['diff', '--name-only', 'origin/main...HEAD'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  if (diff.status !== 0) {
    throw new Error(`mutation-changed: git diff origin/main...HEAD failed: ${diff.stderr.trim()}`);
  }
  return diff.stdout.split('\n').filter(Boolean);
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
  let changedFiles;
  try {
    options = parseArgs(argv);
    changedFiles = options.files ?? changedFilesFromGit(REPO_ROOT);
  } catch (error) {
    console.error(error.message);
    return 2;
  }
  let result;
  try {
    result = await runMutationChanged({
      changedFiles,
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
    return 2;
  }
  return result.code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
