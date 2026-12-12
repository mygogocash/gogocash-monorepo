// The join of the `api · tests` shard jobs in .depot/workflows/ci.yml.
//
// Each shard job runs apps/api's test:ci with jest's --shard=<index>/<count>
// and skips only the coverage thresholds. It uploads its coverage-final.json
// and the api-test-shard.json its reporter (./api-test-shard-reporter.mjs)
// wrote. The join job downloads every shard's files and runs
//
//   node scripts/ci/api-test-shards.mjs join --shards <count> --dir <downloads> --list <file> --plan <plan>
//
// where <file> is jest's `--listTests --json` output for the same test:ci
// command without --shard, and <plan> the shards' plan from
// ./api-unit-affected.mjs. The join fails unless:
//   - each shard's report is there, says it is that shard of <count>, and
//     jest's counts in it show no failed test, failed suite or run error;
//   - every spec file jest lists ran in exactly one shard, and no shard ran a
//     file jest does not list;
//   - every coverage map counts each of its statements, functions and branch
//     locations with a whole number (hitErrors); some shard's tests loaded a
//     source file, and the merged map holds a file (emptyCoverageErrors);
//   - the shards' coverage, merged as one unsharded run builds it
//     (mergeCoverage), meets apps/api's jest coverageThreshold, checked by
//     jest's own CoverageReporter. A full plan only: the thresholds hold for
//     the whole suite. An affected plan's list must be exactly its specs
//     instead (planErrors), and the push to main reruns them all.
// It prints the merged coverage table and summary, and every shard's counts.
//
// Only the threshold check needs node_modules: the rest is plain node, so
// scripts/ci-workflows.test.mjs imports it without an install.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RESULT_COUNTS, SHARD_REPORT } from './api-test-shard-reporter.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const API_DIR = 'apps/api';
/** The artifact (and download folder) of shard <index>: `${SHARD_ARTIFACT}<index>`. */
export const SHARD_ARTIFACT = 'api-test-shard-';
const COVERAGE_FILE = 'coverage-final.json';
const MAX_ERRORS = 50;

const posix = (path) => path.split(sep).join('/');

/** apps/api's jest block and its rootDir, from package.json as jest reads them. */
export function apiJestConfig(repoRoot = REPO_ROOT) {
  const apiDir = join(repoRoot, API_DIR);
  const config = JSON.parse(readFileSync(join(apiDir, 'package.json'), 'utf8')).jest;
  return { apiDir, config, rootDir: resolve(apiDir, config.rootDir) };
}

/**
 * The spec files jest finds in apps/api, relative to its rootDir: every file
 * below the rootDir, outside node_modules, whose path matches testRegex.
 * scripts/ci/api-test-shards.test.mjs pins this list to jest's own
 * `--listTests`.
 */
export function apiSpecFiles(repoRoot = REPO_ROOT) {
  const { config, rootDir } = apiJestConfig(repoRoot);
  const patterns = [config.testRegex].flat().map((pattern) => new RegExp(pattern));
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(path);
      } else if (entry.isFile() && patterns.some((pattern) => pattern.test(path))) {
        files.push(posix(relative(rootDir, path)));
      }
    }
  };
  walk(rootDir);
  return files.sort();
}

/**
 * Jest 30's --shard=<index>/<count>, ported from @jest/test-sequencer
 * (TestSequencer#shard and #_shardPosition): sort the files by the sha1 of
 * their path relative to jest's rootDir, then cut the list into `count`
 * slices whose sizes differ by at most one, the larger slices first.
 * scripts/ci/api-test-shards.test.mjs pins this port to jest's own
 * `--listTests --shard`.
 */
export function jestShard(files, index, count) {
  const position = (shards) => {
    let at = 0;
    for (let shard = 0; shard < shards; shard += 1) {
      at += shard < files.length % count ? Math.ceil(files.length / count) : Math.floor(files.length / count);
    }
    return at;
  };
  return files
    .map((file) => ({ file, hash: createHash('sha1').update(file).digest('hex') }))
    .sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0))
    .slice(position(index - 1), position(index))
    .map(({ file }) => file);
}

/**
 * What is wrong with one shard's report: another shard's index or count, a
 * count jest did not give, any failure, or a file list jest's count disagrees
 * with. An empty list means the shard passed.
 */
export function reportErrors(report, index, count) {
  const name = `shard ${index}/${count}`;
  const errors = [];
  if (report?.shard?.index !== index || report?.shard?.count !== count) {
    errors.push(`${name}: its report is for shard ${report?.shard?.index}/${report?.shard?.count}`);
  }
  const results = report?.results ?? {};
  for (const key of RESULT_COUNTS) {
    if (!Number.isInteger(results[key])) errors.push(`${name}: the report has no ${key}`);
  }
  for (const key of ['numFailedTests', 'numFailedTestSuites', 'numRuntimeErrorTestSuites']) {
    if (results[key] !== 0) errors.push(`${name}: ${key} is ${results[key]}`);
  }
  if (results.snapshotFailure !== false) errors.push(`${name}: a snapshot failed`);
  if (results.wasInterrupted !== false) errors.push(`${name}: the run was interrupted`);
  if (results.runExecError !== null) errors.push(`${name}: the run failed: ${results.runExecError}`);
  if (!Array.isArray(report?.testFiles) || !Array.isArray(report?.loadedFiles)) {
    errors.push(`${name}: the report has no testFiles or loadedFiles list`);
  } else if (report.testFiles.length !== results.numTotalTestSuites) {
    errors.push(
      `${name}: it lists ${report.testFiles.length} spec files, but jest counted ${results.numTotalTestSuites} suites`,
    );
  }
  return errors;
}

/**
 * The exactly-once check. `listed` is jest's list of every spec file;
 * `shards` holds each shard's index and the spec files it ran. Every listed
 * file must have run in exactly one shard, and no shard may have run a file
 * jest does not list.
 */
export function partitionErrors(listed, shards) {
  const ranIn = new Map();
  for (const { index, testFiles } of shards) {
    for (const file of testFiles) ranIn.set(file, [...(ranIn.get(file) ?? []), index]);
  }
  const errors = [];
  for (const file of listed) {
    const where = ranIn.get(file) ?? [];
    if (where.length === 0) errors.push(`${file} ran in no shard`);
    if (where.length > 1) errors.push(`${file} ran ${where.length} times, in shards ${where.join(', ')}`);
  }
  const known = new Set(listed);
  for (const [file, where] of ranIn) {
    if (!known.has(file)) errors.push(`${file} ran in shard ${where.join(', ')}, but jest does not list it`);
  }
  return errors;
}

const MAPS = ['statementMap', 'fnMap', 'branchMap'];
const HITS = ['s', 'f', 'b', 'bT'];
// bT (istanbul's reportLogic counts) is on some binary-expression branches
// only, so two maps with the same branchMap can still differ in it.
const logicIds = (data) => Object.keys(data.bT ?? {}).sort().join();
const sameMaps = (a, b) =>
  MAPS.every((key) => JSON.stringify(a[key]) === JSON.stringify(b[key])) && logicIds(a) === logicIds(b);
const sameHits = (a, b) => HITS.every((key) => JSON.stringify(a[key]) === JSON.stringify(b[key]));
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isCount = (hits) => Number.isInteger(hits) && hits >= 0;
// JSON would print NaN and Infinity as null.
const shown = (value) => {
  if (value === undefined) return 'missing';
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return `[${value.map(shown).join(', ')}]`;
  return JSON.stringify(value) ?? String(value);
};

/**
 * What is wrong with one file's hit counts, which addHits sums and istanbul
 * totals. `s` and `f` must count exactly the ids of statementMap and fnMap;
 * `b` exactly the ids of branchMap, and `bT` (when there) some of them, each
 * with one count per branch location; and every count must be a whole number
 * of at least 0. A missing count adds up to NaN, a string concatenates, and
 * istanbul counts a file's statements from the keys of `s`, so the merge
 * refuses such a map: it never sums it or checks it against the thresholds.
 */
export function hitErrors(data) {
  if (!isRecord(data)) return [`is ${shown(data)}, not a coverage map`];
  const errors = [];
  for (const [key, mapKey] of [['s', 'statementMap'], ['f', 'fnMap'], ['b', 'branchMap'], ['bT', 'branchMap']]) {
    if (key === 'bT' && data.bT === undefined) continue;
    if (!isRecord(data[mapKey]) || !isRecord(data[key])) {
      errors.push(`has no ${isRecord(data[mapKey]) ? key : mapKey}`);
      continue;
    }
    const ids = Object.keys(data[key]);
    const mapIds = Object.keys(data[mapKey]);
    const inMap = (id) => Object.hasOwn(data[mapKey], id);
    if (key === 'bT' ? !ids.every(inMap) : ids.length !== mapIds.length || !ids.every(inMap)) {
      errors.push(`${key} does not count ${key === 'bT' ? 'only' : 'exactly'} the ids of ${mapKey}`);
    }
    // An id the map does not have is reported above; check the counts of the rest.
    const bad = Object.entries(data[key]).filter(
      ([id, hits]) =>
        inMap(id) &&
        (key === 's' || key === 'f'
          ? !isCount(hits)
          : !Array.isArray(hits) || hits.length !== data[mapKey][id]?.locations?.length || !hits.every(isCount)),
    );
    if (bad.length > 0) {
      const [id, hits] = bad[0];
      const want = key === 's' || key === 'f' ? 'a whole number of at least 0' : 'one such count per branch location';
      errors.push(`${key} has ${bad.length} bad count${bad.length === 1 ? '' : 's'}: ${key}.${id} is ${shown(hits)}, not ${want}`);
    }
  }
  return errors;
}

const addHits = (into, from) => {
  for (const key of ['s', 'f']) {
    for (const id of Object.keys(into[key])) into[key][id] += from[key][id];
  }
  for (const key of ['b', 'bT']) {
    for (const id of Object.keys(into[key] ?? {})) into[key][id] = into[key][id].map((hits, i) => hits + from[key][id][i]);
  }
};

/**
 * The shards' coverage, merged into the map one unsharded run builds.
 * `shards` holds each shard's index, its coverage-final.json keyed by paths
 * relative to jest's rootDir, and the set of files its tests loaded.
 *
 * In one run, jest merges the hits of every test that loaded a file, then
 * adds each file no test loaded with zero hits, built from ES module output.
 * A shard does the same over its own tests, so a file one shard loads is a
 * zero-hit file in the others, and the two kinds of map do not line up. So:
 *   - a file some shard loaded takes the maps of the shards that loaded it,
 *     which have the same statements, functions and branches, and adds their
 *     hits index by index. A loaded file none of them has a map for (nothing
 *     in it maps back to the source) is left out, as one run leaves it out.
 *   - a file no shard loaded takes the zero-hit map every shard built.
 * Anything else (a map whose hit counts do not fit it (hitErrors), maps that
 * differ where they must match, a loaded file only some of its shards have)
 * is an error, never a guess.
 */
export function mergeCoverage(shards) {
  const errors = [];
  const coverage = {};
  const files = [...new Set(shards.flatMap((shard) => Object.keys(shard.coverage)))].sort();
  for (const file of files) {
    const malformed = shards.flatMap((shard) =>
      Object.hasOwn(shard.coverage, file)
        ? hitErrors(shard.coverage[file]).map((problem) => `${file}: the coverage of shard ${shard.index} ${problem}`)
        : [],
    );
    if (malformed.length > 0) {
      errors.push(...malformed);
      continue;
    }
    const loadedBy = shards.filter((shard) => shard.loaded.has(file));
    if (loadedBy.length === 0) {
      const [first, ...others] = shards.map((shard) => shard.coverage[file]).filter(Boolean);
      if (others.some((other) => !sameMaps(first, other) || !sameHits(first, other))) {
        errors.push(`${file}: no shard loaded it, but the shards' zero-hit maps differ`);
      }
      coverage[file] = first;
      continue;
    }
    const maps = loadedBy.map((shard) => shard.coverage[file]);
    if (maps.every((map) => map === undefined)) continue;
    if (maps.some((map) => map === undefined)) {
      const indexes = loadedBy.map((shard) => shard.index).join(', ');
      errors.push(`${file}: shards ${indexes} loaded it, but only some of them have its coverage`);
      continue;
    }
    const [first, ...others] = maps;
    const merged = structuredClone(first);
    for (const other of others) {
      if (!sameMaps(first, other)) {
        errors.push(`${file}: the shards that loaded it built different coverage maps`);
        break;
      }
      addHits(merged, other);
    }
    coverage[file] = merged;
  }
  return { coverage, errors };
}

/**
 * Why the merged coverage measures nothing: no shard's tests loaded a source
 * file, or the merged map holds no file. Jest's threshold check cannot fail
 * either one: its global group checks nothing when the map has no files (the
 * `if (coverage)` guard in CoverageReporter#_checkThreshold), and a file with
 * no statements counts as 100%. So the join refuses both before that check.
 */
function emptyCoverageErrors(shards, coverage) {
  const errors = [];
  if (shards.every((shard) => shard.loaded.size === 0)) {
    errors.push('no shard loaded a source file: the tests measured no coverage');
  }
  if (Object.keys(coverage).length === 0) {
    errors.push('the merged coverage has no files: there is nothing to check the thresholds on');
  }
  return errors;
}

/**
 * Enforces apps/api's coverageThreshold on the merged coverage with jest's own
 * CoverageReporter, the code that enforces it in a whole run, from the jest
 * apps/api runs. Prints jest's coverage table and summary first. Returns
 * jest's error, or undefined when the thresholds are met.
 */
export function enforceThresholds(coverage, repoRoot = REPO_ROOT) {
  const { apiDir, config, rootDir } = apiJestConfig(repoRoot);
  // The chain jest itself loads: apps/api's jest, its @jest/core, that
  // core's @jest/reporters, and the istanbul modules of those reporters.
  const fromJest = createRequire(createRequire(join(apiDir, 'package.json')).resolve('jest'));
  const fromCore = createRequire(fromJest.resolve('@jest/core'));
  const { CoverageReporter } = fromCore('@jest/reporters');
  const fromReporters = createRequire(fromCore.resolve('@jest/reporters'));
  const map = fromReporters('istanbul-lib-coverage').createCoverageMap(
    Object.fromEntries(
      Object.entries(coverage).map(([file, data]) => {
        const path = join(rootDir, file);
        return [path, { ...data, path }];
      }),
    ),
  );
  const context = fromReporters('istanbul-lib-report').createContext({
    coverageMap: map,
    dir: join(tmpdir(), 'api-test-shards-coverage'),
  });
  const reports = fromReporters('istanbul-reports');
  reports.create('text', { maxCols: process.stdout.columns || Number.POSITIVE_INFINITY }).execute(context);
  reports.create('text-summary').execute(context);
  const reporter = new CoverageReporter({ coverageThreshold: config.coverageThreshold }, {});
  if (typeof reporter._checkThreshold !== 'function') {
    return new Error("this jest's CoverageReporter has no _checkThreshold: update scripts/ci/api-test-shards.mjs");
  }
  // npm runs jest in apps/api, and jest resolves path thresholds from there.
  const cwd = process.cwd();
  process.chdir(apiDir);
  try {
    reporter._checkThreshold(map);
  } finally {
    process.chdir(cwd);
  }
  return reporter.getLastError();
}

const readJson = (path, errors, what) => {
  if (!existsSync(path)) {
    errors.push(`${what} is missing: ${path}`);
    return undefined;
  }
  return JSON.parse(readFileSync(path, 'utf8'));
};

/** Paths of `paths` relative to `rootDir`, with an error for any outside it. */
const underRoot = (paths, rootDir, errors, what) =>
  paths.map((path) => {
    const file = posix(relative(rootDir, path));
    if (file.startsWith('../') || isAbsolute(file)) errors.push(`${what}: ${path} is outside ${rootDir}`);
    return file;
  });

/**
 * What is wrong with the plan (./api-unit-affected.mjs) for jest's list:
 * its scope must be full or affected; a full plan lists no specs, and an
 * affected plan's specs (relative to apps/api) are exactly jest's list
 * (relative to jest's rootDir, apps/api/src).
 */
export function planErrors(plan, listed) {
  if (plan?.scope === 'full') {
    return Array.isArray(plan.specs) && plan.specs.length === 0 ? [] : ['a full plan must list no specs'];
  }
  if (plan?.scope !== 'affected') return [`the plan's scope "${plan?.scope}" is not full or affected`];
  if (!Array.isArray(plan.specs) || plan.specs.length === 0) return ['an affected plan must list its specs'];
  const planned = plan.specs.map((spec) => (spec.startsWith('src/') ? spec.slice('src/'.length) : `not under src: ${spec}`));
  const want = new Set(planned);
  const have = new Set(listed);
  const errors = [];
  for (const file of planned) if (!have.has(file)) errors.push(`the plan picks ${file}, but jest does not list it`);
  for (const file of listed) if (!want.has(file)) errors.push(`jest lists ${file}, but the plan does not pick it`);
  return errors;
}

const totals = (results) =>
  `${results.numTotalTestSuites} suites (${results.numPassedTestSuites} passed, ${results.numPendingTestSuites} skipped), ` +
  `${results.numTotalTests} tests (${results.numPassedTests} passed, ${results.numPendingTests} skipped, ${results.numTodoTests} todo)`;

function join_(args, { repoRoot, log, error }) {
  const count = Number(args.shards);
  if (!Number.isInteger(count) || count < 2) throw new Error(`--shards must be an integer of at least 2, not ${args.shards}`);
  if (!args.dir || !args.list || !args.plan) {
    throw new Error('join needs --dir <downloads>, --list <jest --listTests --json file> and --plan <the shards\' plan>');
  }
  const dir = resolve(args.dir);
  const errors = [];
  const shards = [];
  for (let index = 1; index <= count; index += 1) {
    const folder = join(dir, `${SHARD_ARTIFACT}${index}`);
    const report = readJson(join(folder, SHARD_REPORT), errors, `the report of shard ${index}/${count}`);
    const raw = readJson(join(folder, COVERAGE_FILE), errors, `the coverage of shard ${index}/${count}`);
    if (!report || !raw) continue;
    errors.push(...reportErrors(report, index, count));
    const paths = Object.keys(raw);
    const files = underRoot(paths, report.rootDir, errors, `the coverage of shard ${index}/${count}`);
    const coverage = Object.fromEntries(files.map((file, i) => [file, raw[paths[i]]]));
    shards.push({ index, report, coverage, loaded: new Set(report.loadedFiles ?? []), testFiles: report.testFiles ?? [] });
    log(`shard ${index}/${count}: ${totals(report.results ?? {})}, ${(report.loadedFiles ?? []).length} source files loaded`);
  }
  const expected = new Set(Array.from({ length: count }, (_, i) => `${SHARD_ARTIFACT}${i + 1}`));
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    if (name.startsWith(SHARD_ARTIFACT) && !expected.has(name)) errors.push(`${name} is not one of the ${count} shards`);
  }
  const { rootDir } = apiJestConfig(repoRoot);
  const listed = underRoot(readJson(resolve(args.list), errors, "jest's list of spec files") ?? [], rootDir, errors, "jest's list");
  if (listed.length === 0) errors.push("jest's list of spec files is empty");
  const plan = readJson(resolve(args.plan), errors, "the shards' plan");
  // Any value that parsed, null included, must pass the check: only a file
  // that did not read (already an error) skips it.
  if (plan !== undefined) errors.push(...planErrors(plan, listed));
  const full = plan?.scope === 'full';
  log(`plan: ${plan?.scope} (${plan?.reason})`);
  const partition = partitionErrors(listed, shards);
  errors.push(...partition);
  if (shards.length === count) {
    const sum = (key) => shards.reduce((total, shard) => total + shard.report.results[key], 0);
    log(`all ${count} shards: ${totals(Object.fromEntries(RESULT_COUNTS.map((key) => [key, sum(key)])))}`);
  }
  log(`jest lists ${listed.length} spec files; each ran in exactly one shard: ${partition.length === 0 ? 'yes' : 'no'}`);
  if (errors.length === 0) {
    const merged = mergeCoverage(shards);
    errors.push(...merged.errors);
    if (merged.errors.length === 0) errors.push(...emptyCoverageErrors(shards, merged.coverage));
    if (errors.length === 0) {
      const loaded = new Set(shards.flatMap((shard) => [...shard.loaded]));
      log(`merged coverage: ${Object.keys(merged.coverage).length} files; the tests loaded ${loaded.size} source files`);
      if (full) {
        const thresholdError = enforceThresholds(merged.coverage, repoRoot);
        if (thresholdError) errors.push(`the merged coverage misses apps/api's coverageThreshold: ${thresholdError.message}`);
      } else {
        log('affected specs only: the coverage thresholds are checked on the full run of the push to main');
      }
    }
  }
  // A lost shard reports each of its files: name the first ones, count the rest.
  for (const message of errors.slice(0, MAX_ERRORS)) error(`::error::${message}`);
  if (errors.length > MAX_ERRORS) error(`::error::and ${errors.length - MAX_ERRORS} more errors like these`);
  if (errors.length > 0) return 1;
  log(
    full
      ? `api · tests: every shard passed, every spec file ran exactly once, and the merged coverage meets the thresholds`
      : `api · tests: every shard passed and every affected spec file ran exactly once`,
  );
  return 0;
}

export function main(argv, { repoRoot = REPO_ROOT, log = console.log, error = console.error } = {}) {
  const [command, ...rest] = argv;
  if (command !== 'join') throw new Error(`unknown command "${command ?? ''}": give join`);
  const args = {};
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i];
    if (!['--shards', '--dir', '--list', '--plan'].includes(flag) || rest[i + 1] === undefined) {
      throw new Error(`unknown or empty flag "${flag}": give --shards, --dir, --list and --plan`);
    }
    args[flag.slice(2)] = rest[i + 1];
  }
  return join_(args, { repoRoot, log, error });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (caught) {
    console.error(`::error::[api-test-shards] ${caught?.message ?? caught}`);
    process.exitCode = 1;
  }
}
