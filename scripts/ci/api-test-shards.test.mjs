// Pins the `api · tests` split (./api-test-shards.mjs and
// ./api-test-shard-reporter.mjs) to jest itself: its own spec list, its own
// --shard, its own coverage threshold check, and the shard command in
// .depot/workflows/ci.yml run for real. These need node_modules and keep the
// CPU busy for about 40 s, so they run alone, in `npm run test:api-test-shards`
// (CI's delivery-api-shards job, and pre-push's delivery block). They are not
// in the delivery suite's parallel run, where they starved a mongo-r2-backup
// timing test (#6994), nor in the install-free workflow contract job, which
// tests the same modules without jest (scripts/ci-workflows.test.mjs).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { SHARD_REPORT } from './api-test-shard-reporter.mjs';
import { apiJestConfig, apiSpecFiles, enforceThresholds, hitErrors, jestShard, main, reportErrors } from './api-test-shards.mjs';
// The plan of the shards (./api-unit-affected.mjs) and the join's check of it.
// They run here, in their own job, and not in the delivery suite: building the
// api import graph takes seconds of CPU beside that suite's timing tests.
import './api-unit-affected.test.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const { rootDir } = apiJestConfig(repoRoot);
const SHARDS = 3;
const fromRoot = (root, file) => relative(root, file).split(sep).join('/');

/** Jest's own list of the api spec files, from test:ci plus `flags`, relative to its rootDir. */
const jestList = (flags) => {
  const dir = mkdtempSync(join(tmpdir(), 'api-spec-list-'));
  try {
    const out = join(dir, 'list.json');
    const run = spawnSync(
      'npm',
      ['run', 'test:ci', '-w', 'gogocash-api', '--', '--listTests', '--json', `--outputFile=${out}`, ...flags],
      { cwd: repoRoot, encoding: 'utf8' },
    );
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(readFileSync(out, 'utf8'))
      .map((file) => fromRoot(rootDir, file))
      .sort();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/**
 * One file's coverage: `total` statements two to a line, the first of each
 * line hit and then `covered - total / 2` of the seconds, so every line is
 * covered; one function and a two-way branch, all hit.
 */
const fileCoverage = (path, total, covered) => {
  const at = (line, column) => ({ start: { line, column }, end: { line, column: column + 5 } });
  const statements = Array.from({ length: total }, (_, k) => at(Math.floor(k / 2) + 1, (k % 2) * 10));
  const hits = statements.map((_, k) => (k % 2 === 0 || (k - 1) / 2 < covered - total / 2 ? 1 : 0));
  return {
    path,
    statementMap: Object.fromEntries(statements.map((loc, k) => [String(k), loc])),
    fnMap: { 0: { name: 'f', decl: at(1, 0), loc: at(1, 0), line: 1 } },
    branchMap: { 0: { type: 'if', loc: at(1, 0), locations: [at(1, 0), at(1, 10)], line: 1 } },
    s: Object.fromEntries(hits.map((hit, k) => [String(k), hit])),
    f: { 0: 1 },
    b: { 0: [1, 1] },
  };
};

test("jest's own --listTests is the spec list the contract test splits", () => {
  assert.deepEqual(jestList([]), apiSpecFiles(repoRoot));
});

test("jest's own --shard=<i>/3 is the split jestShard ports, and the slices hold every spec file once", () => {
  const all = apiSpecFiles(repoRoot);
  const slices = [];
  for (let index = 1; index <= SHARDS; index += 1) {
    const slice = jestList([`--shard=${index}/${SHARDS}`]);
    assert.deepEqual(slice, jestShard(all, index, SHARDS).sort(), `jest's shard ${index}/${SHARDS}`);
    slices.push(...slice);
  }
  assert.deepEqual(slices.sort(), all);
});

test("the join enforces apps/api's thresholds with jest's own check: met passes, one metric under fails", () => {
  assert.equal(enforceThresholds({ 'full.ts': fileCoverage('/x/full.ts', 100, 100) }, repoRoot), undefined);
  // Jest fails a metric only below its threshold (statements: 70).
  assert.equal(enforceThresholds({ 'edge.ts': fileCoverage('/x/edge.ts', 100, 70) }, repoRoot), undefined);
  const error = enforceThresholds({ 'low.ts': fileCoverage('/x/low.ts', 100, 69) }, repoRoot);
  assert.equal(error?.message, 'Jest: Coverage for statements (69%) does not meet "global" threshold (70%)');
});

test('the join passes three consistent shards whose merged coverage meets the thresholds, and fails once it does not', () => {
  const dir = mkdtempSync(join(tmpdir(), 'api-shards-join-'));
  try {
    const runnerRoot = '/runner/apps/api/src';
    const list = join(dir, 'list.json');
    writeFileSync(list, JSON.stringify(['a.spec.ts', 'b.spec.ts', 'c.spec.ts'].map((file) => join(rootDir, file))));
    const plan = join(dir, 'plan.json');
    const fullPlan = JSON.stringify({ scope: 'full', reason: 'a push run takes every spec', total: 3, specs: [] });
    const affectedPlan = (specs) => JSON.stringify({ scope: 'affected', reason: `${specs.length} of 3392 specs are affected`, total: 3392, specs });
    writeFileSync(plan, fullPlan);
    const counts = {
      numTotalTestSuites: 1,
      numPassedTestSuites: 1,
      numFailedTestSuites: 0,
      numPendingTestSuites: 0,
      numRuntimeErrorTestSuites: 0,
      numTotalTests: 2,
      numPassedTests: 2,
      numFailedTests: 0,
      numPendingTests: 0,
      numTodoTests: 0,
      snapshotFailure: false,
      wasInterrupted: false,
      runExecError: null,
    };
    // x.ts: shard 1 hits the first 60 of 100 statements, shard 3 the other
    // 40, shard 2 never loads it. y.ts: no shard loads it; its 2 statements
    // (no function, no branch) stay at zero, so 100 of 102 are hit in all.
    const writeShard = (index, spec, xHits) => {
      const folder = join(dir, `api-test-shard-${index}`);
      mkdirSync(folder, { recursive: true });
      const y = { ...fileCoverage(`${runnerRoot}/y.ts`, 2, 1), fnMap: {}, branchMap: {}, s: { 0: 0, 1: 0 }, f: {}, b: {} };
      const coverage = { [`${runnerRoot}/y.ts`]: y };
      if (xHits !== null) {
        const x = fileCoverage(`${runnerRoot}/x.ts`, 100, 100);
        x.s = Object.fromEntries(Object.keys(x.s).map((k) => [k, xHits(Number(k))]));
        coverage[`${runnerRoot}/x.ts`] = x;
      }
      const loaded = xHits === null ? [] : ['x.ts'];
      writeFileSync(
        join(folder, SHARD_REPORT),
        JSON.stringify({ shard: { index, count: 3 }, rootDir: runnerRoot, results: counts, testFiles: [spec], loadedFiles: loaded }),
      );
      writeFileSync(join(folder, 'coverage-final.json'), JSON.stringify(coverage));
    };
    const run = () => {
      const lines = [];
      const code = main(['join', '--shards', '3', '--dir', dir, '--list', list, '--plan', plan], {
        repoRoot,
        log: (line) => lines.push(line),
        error: (line) => lines.push(line),
      });
      return { code, out: lines.join('\n') };
    };
    writeShard(1, 'a.spec.ts', (k) => (k < 60 ? 1 : 0));
    writeShard(2, 'b.spec.ts', null);
    writeShard(3, 'c.spec.ts', (k) => (k >= 60 ? 1 : 0));
    let result = run();
    assert.equal(result.code, 0, result.out);
    assert.match(result.out, /jest lists 3 spec files; each ran in exactly one shard: yes/);

    // Shard 3 now hits only 8 of its 40: 68 of 102 statements in all.
    writeShard(3, 'c.spec.ts', (k) => (k >= 60 && k < 68 ? 1 : 0));
    result = run();
    assert.equal(result.code, 1);
    assert.match(result.out, /::error::the merged coverage misses apps\/api's coverageThreshold: Jest: Coverage for statements/);

    // The same shards under an affected plan of their three specs pass: the
    // thresholds hold for the whole suite, so the push to main checks them.
    writeFileSync(plan, affectedPlan(['src/a.spec.ts', 'src/b.spec.ts', 'src/c.spec.ts']));
    result = run();
    assert.equal(result.code, 0, result.out);
    assert.match(result.out, /every shard passed and every affected spec file ran exactly once/);
    assert.doesNotMatch(result.out, /meets the thresholds/);
    // An affected plan must be exactly jest's list.
    writeFileSync(plan, affectedPlan(['src/a.spec.ts', 'src/b.spec.ts', 'src/d.spec.ts']));
    result = run();
    assert.equal(result.code, 1, result.out);
    assert.match(result.out, /::error::the plan picks d\.spec\.ts, but jest does not list it/);
    assert.match(result.out, /::error::jest lists c\.spec\.ts, but the plan does not pick it/);
    writeFileSync(plan, fullPlan);

    // Shard 3 hits 60 to 99 again, but its map has no count for statement
    // 99. Summed with `+=`, that count was NaN, which istanbul took as one
    // uncovered statement (99 of 102), so the join passed. It must refuse.
    writeShard(3, 'c.spec.ts', (k) => (k >= 60 ? 1 : 0));
    const third = join(dir, 'api-test-shard-3', 'coverage-final.json');
    const coverage = JSON.parse(readFileSync(third, 'utf8'));
    delete coverage[`${runnerRoot}/x.ts`].s['99'];
    writeFileSync(third, JSON.stringify(coverage));
    result = run();
    assert.equal(result.code, 1, result.out);
    assert.match(result.out, /::error::x\.ts: the coverage of shard 3 s does not count exactly the ids of statementMap/);
    assert.doesNotMatch(result.out, /meets the thresholds/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the shard command in ci.yml runs under jest and writes the report and coverage the join reads', () => {
  const lines = readFileSync(join(repoRoot, '.depot/workflows/ci.yml'), 'utf8').split('\n');
  const at = lines.indexOf(`      - name: Run shard 1 of ${SHARDS}`);
  assert.equal(lines[at + 1], '        run: |');
  const script = [];
  for (const line of lines.slice(at + 2)) {
    if (!line.startsWith('          ')) break;
    script.push(line.slice(10));
  }
  // The workflow's command on three small spec files (shard 1 of their 3).
  const command = script.join('\n');
  const specs = ['src/common/escape-regex.spec.ts', 'src/common/multer-limits.spec.ts', 'src/common/minipay-gate.spec.ts'];
  const small = command.replace('gogocash-api -- ', `gogocash-api -- ${specs.join(' ')} `);
  assert.notEqual(small, command);
  const temp = mkdtempSync(join(tmpdir(), 'api-shard-run-'));
  try {
    // The plan step's file for a push: every spec, so the step adds nothing.
    writeFileSync(join(temp, 'api-unit-plan.json'), JSON.stringify({ scope: 'full', reason: 'a push run takes every spec', total: 3392, specs: [] }));
    const run = spawnSync('bash', ['-e', '-c', small], {
      cwd: repoRoot,
      env: { ...process.env, RUNNER_TEMP: temp },
      encoding: 'utf8',
    });
    // One spec's coverage is far under the thresholds: a shard passes only
    // because it skips them.
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    const report = JSON.parse(readFileSync(join(temp, 'api-test-shard', SHARD_REPORT), 'utf8'));
    assert.deepEqual(reportErrors(report, 1, SHARDS), []);
    assert.equal(report.rootDir, rootDir);
    assert.deepEqual(report.testFiles, jestShard(specs.map((spec) => spec.replace('src/', '')), 1, SHARDS));
    const coverage = JSON.parse(readFileSync(join(temp, 'api-test-shard', 'coverage-final.json'), 'utf8'));
    const covered = new Set(Object.keys(coverage).map((file) => fromRoot(report.rootDir, file)));
    assert.ok(report.loadedFiles.length > 0, 'the shard loaded source files');
    assert.deepEqual(report.loadedFiles.filter((file) => !covered.has(file)), [], 'every loaded file has its coverage');
    assert.ok(covered.size > report.loadedFiles.length, 'the files no test loaded are there too, with zero hits');
    // The merge's hit check accepts jest's own maps, loaded and zero-hit.
    for (const [file, data] of Object.entries(coverage)) assert.deepEqual(hitErrors(data), [], file);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
