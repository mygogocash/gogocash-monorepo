#!/usr/bin/env node
// Which apps/api unit specs a pull request's `api · tests` shard jobs run.
//
//   node scripts/ci/api-unit-affected.mjs plan --event <github.event_name> --out <file>
//   node scripts/ci/api-unit-affected.mjs jest-args --plan <file>
//
// `plan` decides the scope, writes it to <file> as JSON, and adds a line to
// the job summary. Every shard job and the join run it on the same checkout
// (the merge commit, fetched with its first parent), so they reach the same
// plan; the join's exactly-once check fails if a shard ran another list.
//
//   full      every spec jest finds (today's run). It is the scope of every
//             push to main, scheduled or manual run, and of a pull request
//             when any of these holds:
//               - the change cannot be read (no first parent, a git error);
//               - it deletes or renames a file under apps/api: a spec that
//                 still imports the old path has no edge to follow;
//               - a changed file can affect every spec without an import
//                 edge: the full-list rule of the real-MongoDB planner
//                 (fullListTriggers in ./mongo-specs.mjs: apps/api outside
//                 src and test, a file a jest config loads, the root
//                 package.json, package-lock.json or .npmrc, a workspace
//                 package apps/api depends on), or the api test pipeline
//                 itself (PIPELINE below);
//               - the affected specs are at least half of all specs, so the
//                 run costs about the same and the coverage thresholds can
//                 still be checked;
//               - the affected specs' absolute paths would not fit in one
//                 shell command (MAX_JEST_ARG_BYTES): npm run hands jest its
//                 arguments as one `sh -c` string, and Linux refuses a single
//                 argument over 128 KiB, so the shard dies before jest starts;
//               - fewer specs are affected than there are shards (SHARDS):
//                 jest ends a shard that finds no spec before its reporters
//                 write the files the join reads, and a change under
//                 apps/api nearly always selects its module folder's specs.
//   affected  the specs selectAffected in ./mongo-specs.mjs picks for the
//             changed files: the spec itself, every spec in a changed file's
//             module folder, every spec that imports a changed file directly
//             or through other files (runtime imports, require, jest.mock),
//             and every spec that names a changed file or folder by path
//             (fs reads of source, fixtures and docs). The shards skip
//             nothing else; the join checks that each of these files ran
//             exactly once and that no test failed, but not the coverage
//             thresholds, which hold for the whole suite only.
//
// An affected pull request run does not write CI gate's "tested commit" line,
// so the push to main that merges it runs every api spec again, with the
// thresholds (scripts/ci/main-push-reuse.mjs reuses only a run that wrote it).
//
// `jest-args` prints the arguments the shard step adds to jest, one per line:
// nothing for full; --runTestsByPath and each spec's absolute path for
// affected.
//
// Node built-ins only, so it runs before or without an install.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scrubGitEnv } from '../lib/scrub-git-env.mjs';
import { apiSpecFiles } from './api-test-shards.mjs';
import { apiGraph, fullListTriggers, moduleFileLookup, selectAffected } from './mongo-specs.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const API_PREFIX = 'apps/api/';
/** jest's rootDir for the unit specs, relative to apps/api (apps/api/package.json `jest.rootDir`). */
const SPEC_ROOT = 'src/';
/** The api test pipeline: a change here runs every spec. */
export const PIPELINE = [
  '.depot/workflows/ci.yml',
  'scripts/ci/api-unit-affected.mjs',
  'scripts/ci/api-test-shards.mjs',
  'scripts/ci/api-test-shard-reporter.mjs',
  'scripts/ci/mongo-specs.mjs',
  'scripts/lib/scrub-git-env.mjs',
];
/** At or above this share of all specs, a pull request runs them all. */
export const FULL_SHARE = 0.5;
/**
 * Above this many bytes of `--runTestsByPath` paths, a pull request runs every
 * spec. npm run joins a script and its arguments into one `sh -c` string and
 * Linux caps one argument at 128 KiB (MAX_ARG_STRLEN), so a longer list never
 * starts jest. The margin leaves room for the script's own text.
 */
export const MAX_JEST_ARG_BYTES = 100_000;
/** The api test shard jobs in .depot/workflows/ci.yml; every shard needs a spec. */
export const SHARDS = 3;
const SCOPES = ['full', 'affected'];

/**
 * The records of `git diff --name-status -z`: a status, then its path, each
 * ended by NUL, as `{ status, file }`. -z keeps every path as it is: without
 * it git quotes a path with a tab, a quote or a non-ASCII letter, and the
 * quoted path would not start with apps/api/.
 */
export function parseNameStatusZ(out) {
  const fields = out.split('\0');
  if (fields.at(-1) === '') fields.pop();
  if (fields.length % 2 !== 0) throw new Error('git diff --name-status -z gave an odd number of fields');
  const records = [];
  for (let i = 0; i < fields.length; i += 2) records.push({ status: fields[i], file: fields[i + 1] });
  return records;
}

/**
 * The files a merge commit changes against its first parent, from
 * `git diff --name-status -z --no-renames HEAD^1 HEAD` (statuses A, M, D, T;
 * --no-renames turns a rename into D and A).
 */
function changedAgainstFirstParent(repoRoot = REPO_ROOT) {
  const out = execFileSync('git', ['diff', '--name-status', '-z', '--no-renames', 'HEAD^1', 'HEAD'], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: scrubGitEnv(),
    maxBuffer: 64 * 1024 * 1024,
  });
  return parseNameStatusZ(out);
}

/**
 * The plan. `changed` is changedAgainstFirstParent's result, or null when the
 * change could not be read. `specs` are jest's spec files relative to
 * apps/api/src (apiSpecFiles); `graph` and `hasModuleFile` default to the
 * real tree. Returns { scope, reason, total, specs } with specs relative to
 * apps/api (`src/...`), empty for full.
 */
export function planUnitSpecs({
  event,
  changed,
  repoRoot = REPO_ROOT,
  specs = apiSpecFiles(repoRoot),
  graph,
  hasModuleFile,
}) {
  const all = specs.map((spec) => `${SPEC_ROOT}${spec}`);
  const total = all.length;
  const full = (reason) => ({ scope: 'full', reason, total, specs: [] });
  if (event !== 'pull_request') return full(`a ${event || 'manual'} run takes every spec`);
  if (!Array.isArray(changed)) return full('the change could not be read');
  const files = changed.map(({ file }) => file);
  const removed = changed.find(({ status, file }) => file.startsWith(API_PREFIX) && !['A', 'M', 'T'].includes(status));
  if (removed) return full(`${removed.file} is deleted or renamed`);
  const pipeline = files.find((file) => PIPELINE.includes(file));
  if (pipeline) return full(`${pipeline} is part of the api test pipeline`);
  const apiDir = join(repoRoot, 'apps/api');
  const realGraph = graph ?? apiGraph(apiDir);
  const triggers = fullListTriggers({ repoRoot, changed: files, graph: realGraph });
  if (triggers.length > 0) return full(`${triggers[0].file} changed: ${triggers[0].reason}`);
  const { selected } = selectAffected({
    specs: all,
    changed: files.filter((file) => file.startsWith(API_PREFIX)).map((file) => file.slice(API_PREFIX.length)),
    outside: files.filter((file) => !file.startsWith(API_PREFIX)),
    graph: realGraph,
    hasModuleFile: hasModuleFile ?? moduleFileLookup(apiDir),
  });
  const picked = selected.map(({ spec }) => spec);
  if (picked.length < SHARDS) return full(`${picked.length} spec(s) affected, fewer than the ${SHARDS} shards`);
  if (picked.length >= total * FULL_SHARE) {
    return full(`${picked.length} of ${total} specs are affected, at least ${FULL_SHARE * 100}%`);
  }
  const argBytes = Buffer.byteLength(jestArgs({ scope: 'affected', specs: picked }, repoRoot).join(' '), 'utf8');
  if (argBytes > MAX_JEST_ARG_BYTES) {
    return full(`${picked.length} of ${total} specs are affected, too many paths for one command (${argBytes} bytes)`);
  }
  return { scope: 'affected', reason: `${picked.length} of ${total} specs are affected`, total, specs: picked };
}

/** A plan file's contents, checked. Throws on anything a shard should not run. */
export function readPlan(file) {
  const plan = JSON.parse(readFileSync(file, 'utf8'));
  if (!SCOPES.includes(plan?.scope)) throw new Error(`the plan's scope "${plan?.scope}" is not full or affected`);
  if (!Array.isArray(plan.specs) || !plan.specs.every((spec) => typeof spec === 'string' && /^src\/[\w./@-]+\.spec\.ts$/.test(spec) && !spec.includes('..'))) {
    throw new Error('the plan lists a spec path that is not a plain apps/api/src spec file');
  }
  if (plan.scope === 'full' && plan.specs.length > 0) throw new Error('a full plan lists no specs');
  if (plan.scope === 'affected' && plan.specs.length < SHARDS) throw new Error(`an affected plan lists at least ${SHARDS} specs`);
  return plan;
}

/** The arguments a shard adds to jest for this plan, one per array item. */
export function jestArgs(plan, repoRoot = REPO_ROOT) {
  if (plan.scope === 'full') return [];
  return ['--runTestsByPath', ...plan.specs.map((spec) => join(repoRoot, 'apps/api', spec))];
}

function parseFlags(rest, allowed) {
  const args = {};
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i];
    if (!allowed.includes(flag) || rest[i + 1] === undefined) {
      throw new Error(`unknown or empty flag "${flag}": give ${allowed.join(' and ')}`);
    }
    args[flag.slice(2)] = rest[i + 1];
  }
  return args;
}

export function main(argv, { repoRoot = REPO_ROOT, env = process.env, log = console.log } = {}) {
  const [command, ...rest] = argv;
  if (command === 'plan') {
    const args = parseFlags(rest, ['--event', '--out']);
    if (!args.out) throw new Error('plan needs --out <file>');
    let changed = null;
    if (args.event === 'pull_request') {
      try {
        changed = changedAgainstFirstParent(repoRoot);
      } catch {
        changed = null;
      }
    }
    const plan = planUnitSpecs({ event: args.event, changed, repoRoot });
    writeFileSync(args.out, `${JSON.stringify(plan, null, 2)}\n`);
    const line = `api unit specs: ${plan.scope} (${plan.reason})`;
    log(line);
    if (env.GITHUB_STEP_SUMMARY) {
      appendFileSync(env.GITHUB_STEP_SUMMARY, `### api · tests scope: ${plan.scope}\n\n${plan.reason}.\n\n`);
    }
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `scope=${plan.scope}\n`);
    return 0;
  }
  if (command === 'jest-args') {
    const args = parseFlags(rest, ['--plan']);
    if (!args.plan) throw new Error('jest-args needs --plan <file>');
    for (const arg of jestArgs(readPlan(args.plan), repoRoot)) log(arg);
    return 0;
  }
  throw new Error(`unknown command "${command ?? ''}": give plan or jest-args`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (caught) {
    console.error(`::error::[api-unit-affected] ${caught?.message ?? caught}`);
    process.exitCode = 1;
  }
}
