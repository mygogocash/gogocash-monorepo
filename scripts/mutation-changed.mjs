#!/usr/bin/env node
// Mutation testing on the files a branch changed (#6454).
//
//   npm run mutation:changed
//   npm run mutation:changed -- --budget-minutes 10
//   npm run mutation:changed -- --files apps/api/src/audit/script-inventory.ts
//
// Takes the names from `git diff --name-only origin/main...HEAD` (or --files),
// keeps the API source files in scope (audit, withdraw, point), pairs each with
// its own spec files, and runs StrykerJS (Jest runner, incremental) on those
// files only, from apps/api. With nothing in scope it exits 0 at once.
//
// Exit codes: 0 the run finished (whatever the score: it reports, it does not
// block) or nothing was in scope; Stryker's own code when it failed; 2 a usage
// or git error; 124 the run went over the time budget and was stopped.
//
// How to read a surviving mutant: knowledge/testing/mutation.md.
import { spawn, spawnSync } from 'node:child_process';
import { readdirSync, rmSync } from 'node:fs';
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
/** Relative to apps/api; the folder is git-ignored. */
export const INCREMENTAL_FILE = '../../.stryker-reports/incremental.json';
export const DEFAULT_BUDGET_MINUTES = 20;
export const EXIT_OVER_BUDGET = 124;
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

/** A changed spec in scope stands for the source file it belongs to. */
function sourceFor(file, listDir) {
  if (!inScopeDir(file) || !isUsableSpecName(file)) return file;
  const dir = path.posix.dirname(file);
  const owner = ownerOf(path.posix.basename(file), listDir(dir));
  return owner ? `${dir}/${owner}.ts` : file;
}

/** What to mutate and which specs to run, as paths relative to apps/api. */
export function planRun(changedFiles, { listDir }) {
  const mutate = [];
  const specs = new Set();
  const noSpec = [];
  const candidates = new Set(changedFiles.map((file) => sourceFor(file, listDir)));
  for (const file of [...candidates].filter(isInScope).sort()) {
    const dir = path.posix.dirname(file);
    const names = listDir(dir);
    const name = path.posix.basename(file);
    if (!names.includes(name)) continue; // deleted on this branch
    const owned = specsOwnedBy(name, names);
    if (owned.length === 0) {
      noSpec.push(file);
      continue;
    }
    mutate.push(path.posix.relative(API_DIR, file));
    for (const spec of owned) specs.add(path.posix.relative(API_DIR, `${dir}/${spec}`));
  }
  return { mutate, specs: [...specs].sort(), noSpec };
}

function usage(message) {
  return new Error(
    `mutation-changed: ${message}\n` +
      'usage: node scripts/mutation-changed.mjs [--budget-minutes N] [--files a.ts,b.ts]',
  );
}

export function parseArgs(argv) {
  const options = { budgetMinutes: DEFAULT_BUDGET_MINUTES, files: null };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === '--budget-minutes') {
      const minutes = Number(value);
      if (!Number.isFinite(minutes) || minutes <= 0) throw usage('--budget-minutes needs a positive number');
      options.budgetMinutes = minutes;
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
  removeTempDir = () =>
    rmSync(path.resolve(repoRoot, API_DIR, TEMP_DIR_NAME), { recursive: true, force: true }),
}) {
  const plan = planRun(changedFiles, { listDir });
  for (const file of plan.noSpec) {
    log(`mutation: ${file} has no spec file of its own next to it; not mutated`);
  }
  if (plan.mutate.length === 0) {
    const status = plan.noSpec.length > 0 ? 'no-specs' : 'nothing-in-scope';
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
    INCREMENTAL_FILE,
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
      spawnStryker: ({ args, cwd, env }) =>
        spawn(process.execPath, [strykerBin(), ...args], { cwd, env, stdio: 'inherit' }),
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
