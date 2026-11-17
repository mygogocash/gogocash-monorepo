// Tests for scripts/mutation-changed.mjs, the changed-files mutation run (#6454).
// Run: node --test scripts/mutation-changed.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  changedLinesFromGit,
  countMutantsWithStryker,
  EXIT_OVER_BUDGET,
  formatSummary,
  incrementalFileFor,
  IN_SCOPE_DIRS,
  MAX_IMPORTING_SPECS,
  MAX_LISTED_MUTANTS,
  MUTANTS_PER_RUNNER_MINUTE,
  mutantCapacity,
  mutantsWithStryker,
  rateFor,
  SPEC_FILES_ENV,
  isInScope,
  parseArgs,
  parseChangedLines,
  planRun,
  runMutationChanged,
  runnersFor,
  specsOwnedBy,
  splitFileRanges,
  strykerInItsOwnGroup,
  summarizeReport,
} from './mutation-changed.mjs';
import {
  buildStrykerConfig,
  JSON_REPORT_FILE,
  MUTANT_TIMEOUT_MS,
  specFilesFromEnv,
} from './mutation/stryker.config.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'mutation-changed.mjs');

const AUDIT = 'apps/api/src/audit';
const WITHDRAW = 'apps/api/src/withdraw';

/** A directory listing keyed by repo-relative directory. */
function fakeListDir(tree) {
  const calls = [];
  const listDir = (dir) => {
    calls.push(dir);
    return tree[dir] ?? [];
  };
  return { listDir, calls };
}

const TREE = {
  [AUDIT]: [
    'script-inventory.ts',
    'script-inventory.spec.ts',
    'transaction-inventory.ts',
    'transaction-inventory.spec.ts',
    'no-spec-scanner.ts',
  ],
  [WITHDRAW]: [
    'account-closure-payout.ts',
    'account-closure-payout.spec.ts',
    'account-closure-payout.sweep.spec.ts',
    'account-closure-payout.mongo.spec.ts',
    'account-closure-payout.controller.ts',
    'account-closure-payout.controller.spec.ts',
    'account-closure-payout.service.ts',
    'account-closure-payout.service.spec.ts',
    'account-closure-payout-answer.spec.ts',
  ],
};

/** A Stryker child that runs until the test makes it exit. */
function fakeSpawn() {
  const calls = [];
  const children = [];
  const spawnStryker = (request) => {
    calls.push(request);
    const child = new EventEmitter();
    child.signals = [];
    child.kill = (signal) => {
      child.signals.push(signal);
      return true;
    };
    children.push(child);
    return child;
  };
  return { spawnStryker, calls, children };
}

/** A clock and interval the test moves by hand. */
function fakeClock() {
  let now = 0;
  let tick = null;
  const state = { intervals: 0, cleared: 0 };
  return {
    state,
    now: () => now,
    setIntervalFn: (fn) => {
      state.intervals += 1;
      tick = fn;
      return Symbol('interval');
    },
    clearIntervalFn: () => {
      state.cleared += 1;
      tick = null;
    },
    advance(ms) {
      now += ms;
      if (tick) tick();
    },
  };
}

function quiet() {
  const lines = [];
  return { log: (line) => lines.push(String(line)), lines };
}

function baseRun(overrides = {}) {
  const spawn = fakeSpawn();
  const clock = fakeClock();
  const { listDir } = fakeListDir(TREE);
  const out = quiet();
  const removed = { count: 0 };
  const options = {
    changedFiles: [],
    repoRoot: '/repo',
    listDir,
    spawnStryker: spawn.spawnStryker,
    now: clock.now,
    setIntervalFn: clock.setIntervalFn,
    clearIntervalFn: clock.clearIntervalFn,
    budgetMs: 60_000,
    graceMs: 10_000,
    log: out.log,
    env: {},
    removeTempDir: () => {
      removed.count += 1;
    },
    // No count: the fit check has tests of its own, and the budget tests use
    // budgets of seconds that nothing would fit.
    countMutants: () => null,
    cpuCount: 8,
    ...overrides,
  };
  return { spawn, clock, out, options, removed };
}

test('no in-scope change: exits 0 at once and starts nothing', async () => {
  const { spawn, clock, options } = baseRun({
    changedFiles: [
      'apps/app/src/screens/Home.tsx',
      'apps/api/src/user/user.service.ts',
      'packages/contracts/src/money.ts',
      'README.md',
    ],
  });
  const result = await runMutationChanged(options);
  assert.equal(result.code, 0);
  assert.equal(result.status, 'nothing-in-scope');
  assert.equal(spawn.calls.length, 0, 'Stryker must not start');
  assert.equal(clock.state.intervals, 0, 'no budget timer either');
});

test('an empty diff exits 0 at once and starts nothing', async () => {
  const { spawn, options } = baseRun({ changedFiles: [] });
  const result = await runMutationChanged(options);
  assert.deepEqual([result.code, result.status], [0, 'nothing-in-scope']);
  assert.equal(spawn.calls.length, 0);
});

test('one in-scope file: only that file goes to --mutate, run from apps/api', async () => {
  const { spawn, options } = baseRun({
    changedFiles: [`${AUDIT}/script-inventory.ts`, 'apps/admin/src/app/page.tsx'],
  });
  const pending = runMutationChanged(options);
  assert.equal(spawn.calls.length, 1);
  const { args, cwd, env } = spawn.calls[0];
  assert.equal(cwd, '/repo/apps/api');
  const mutateAt = args.indexOf('--mutate');
  assert.notEqual(mutateAt, -1);
  assert.equal(args[mutateAt + 1], 'src/audit/script-inventory.ts');
  assert.equal(args.filter((a) => a === '--mutate').length, 1);
  assert.ok(args.includes('--incremental'));
  assert.equal(
    args[args.indexOf('--incrementalFile') + 1],
    incrementalFileFor(['src/audit/script-inventory.ts']),
  );
  assert.deepEqual(JSON.parse(env[SPEC_FILES_ENV]), ['src/audit/script-inventory.spec.ts']);
  spawn.children[0].emit('exit', 0, null);
  const result = await pending;
  assert.deepEqual([result.code, result.status], [0, 'done']);
});

test('concurrency goes to Stryker: half the cores unless given', async () => {
  for (const [given, expected] of [
    [undefined, '50%'],
    ['6', '6'],
  ]) {
    const { spawn, options } = baseRun({
      changedFiles: [`${AUDIT}/script-inventory.ts`],
      ...(given ? { concurrency: given } : {}),
    });
    const pending = runMutationChanged(options);
    const { args } = spawn.calls[0];
    assert.equal(args[args.indexOf('--concurrency') + 1], expected);
    assert.equal(args.filter((a) => a === '--concurrency').length, 1);
    spawn.children[0].emit('exit', 0, null);
    await pending;
  }
});

test('each set of files keeps its own incremental file', () => {
  // One shared file made a run on one branch report the files of an earlier
  // run too: Stryker keeps every file of the incremental report in its table.
  const one = incrementalFileFor(['src/audit/a.ts', 'src/point/b.ts']);
  assert.match(one, /^\.\.\/\.\.\/\.stryker-reports\/incremental-[0-9a-f]{12}\.json$/);
  assert.equal(incrementalFileFor(['src/point/b.ts', 'src/audit/a.ts']), one, 'order does not matter');
  assert.notEqual(incrementalFileFor(['src/audit/a.ts']), one);
  assert.notEqual(incrementalFileFor(['src/audit/a.ts', 'src/point/c.ts']), one);
});

test('the caller environment is passed through to Stryker', async () => {
  const { spawn, options } = baseRun({
    changedFiles: [`${AUDIT}/script-inventory.ts`],
    env: { NODE_OPTIONS: '--max-old-space-size=8192', KEEP: '1' },
  });
  const pending = runMutationChanged(options);
  const { env } = spawn.calls[0];
  assert.equal(env.NODE_OPTIONS, '--max-old-space-size=8192');
  assert.equal(env.KEEP, '1');
  spawn.children[0].emit('exit', 0, null);
  await pending;
});

test('out-of-scope files are dropped', () => {
  const inScope = [
    `${AUDIT}/script-inventory.ts`,
    `${WITHDRAW}/cut-money.ts`,
    `${WITHDRAW}/cronjob/payout.cron.ts`,
    'apps/api/src/point/tasksService.ts',
  ];
  const outOfScope = [
    `${AUDIT}/script-inventory.spec.ts`,
    `${WITHDRAW}/cut-money.mongo.spec.ts`,
    `${WITHDRAW}/types.d.ts`,
    `${AUDIT}/report.tsx`,
    `${AUDIT}/legacy.js`,
    'apps/api/src/auditor/x.ts',
    'apps/api/src/audit.ts',
    'apps/api/test/audit/x.ts',
    'apps/api/src/user/user.service.ts',
    'packages/contracts/src/money.ts',
    'packages/contracts/src/money-cut.ts',
    `${AUDIT}/has space.ts`,
    `"${AUDIT}/\\303\\251.ts"`,
    `${AUDIT}/a,b.ts`,
    'scripts/mutation-changed.mjs',
  ];
  for (const file of inScope) assert.equal(isInScope(file), true, file);
  for (const file of outOfScope) assert.equal(isInScope(file), false, file);

  const { listDir } = fakeListDir({
    ...TREE,
    [`${WITHDRAW}/cronjob`]: ['payout.cron.ts', 'payout.cron.spec.ts'],
  });
  // A spec is never mutated itself; the next tests cover the source it brings in.
  const unrelated = outOfScope.filter((file) => file !== `${AUDIT}/script-inventory.spec.ts`);
  const plan = planRun([...unrelated, `${WITHDRAW}/cronjob/payout.cron.ts`], { listDir });
  assert.deepEqual(plan.mutate, ['src/withdraw/cronjob/payout.cron.ts']);
});

test('a spec belongs to the longest source name it starts with', () => {
  const names = TREE[WITHDRAW];
  assert.deepEqual(specsOwnedBy('account-closure-payout.ts', names), [
    'account-closure-payout.spec.ts',
    'account-closure-payout.sweep.spec.ts',
  ]);
  assert.deepEqual(specsOwnedBy('account-closure-payout.service.ts', names), [
    'account-closure-payout.service.spec.ts',
  ]);
  assert.deepEqual(specsOwnedBy('account-closure-payout.controller.ts', names), [
    'account-closure-payout.controller.spec.ts',
  ]);
});

test('a real-Mongo spec is never picked, it needs a database', () => {
  const names = [
    'cut-money.ts',
    'cut-money.spec.ts',
    'cut-money.mongo.spec.ts',
    'cut-money.mongo.integration.spec.ts',
  ];
  assert.deepEqual(specsOwnedBy('cut-money.ts', names), ['cut-money.spec.ts']);
});

test('several files: each is mutated, the specs are the union, sorted', () => {
  const { listDir } = fakeListDir(TREE);
  const plan = planRun(
    [
      `${WITHDRAW}/account-closure-payout.ts`,
      `${AUDIT}/transaction-inventory.ts`,
      `${AUDIT}/transaction-inventory.ts`,
      `${AUDIT}/script-inventory.ts`,
    ],
    { listDir },
  );
  assert.deepEqual(plan.mutate, [
    'src/audit/script-inventory.ts',
    'src/audit/transaction-inventory.ts',
    'src/withdraw/account-closure-payout.ts',
  ]);
  assert.deepEqual(plan.specs, [
    'src/audit/script-inventory.spec.ts',
    'src/audit/transaction-inventory.spec.ts',
    'src/withdraw/account-closure-payout.spec.ts',
    'src/withdraw/account-closure-payout.sweep.spec.ts',
  ]);
});

test('an in-scope file without a spec of its own is reported, not mutated', async () => {
  const { spawn, clock, out, options } = baseRun({
    changedFiles: [`${AUDIT}/no-spec-scanner.ts`],
  });
  const result = await runMutationChanged(options);
  assert.deepEqual([result.code, result.status], [0, 'no-specs']);
  assert.deepEqual(result.plan.noSpec, [`${AUDIT}/no-spec-scanner.ts`]);
  assert.equal(spawn.calls.length, 0);
  assert.equal(clock.state.intervals, 0);
  assert.ok(out.lines.some((line) => line.includes(`${AUDIT}/no-spec-scanner.ts`)));
});

test('a changed spec brings in the source file it belongs to', () => {
  // A branch that only strengthens a test still gets its mutants run.
  const { listDir } = fakeListDir(TREE);
  const plan = planRun(
    [
      `${WITHDRAW}/account-closure-payout.sweep.spec.ts`,
      `${WITHDRAW}/account-closure-payout.service.spec.ts`,
      `${WITHDRAW}/account-closure-payout.mongo.spec.ts`,
      `${WITHDRAW}/account-closure-payout-answer.spec.ts`,
    ],
    { listDir },
  );
  assert.deepEqual(plan.mutate, [
    'src/withdraw/account-closure-payout.service.ts',
    'src/withdraw/account-closure-payout.ts',
  ]);
  assert.deepEqual(plan.noSpec, []);
});

// withdraw/ and point/ test a module from specs named after other modules too.
const POINT = 'apps/api/src/point';
const IMPORT_TREE = {
  [POINT]: [
    'cut-points.ts',
    'cut-points.spec.ts',
    'ledger.ts',
    'payout-flow.spec.ts',
    'payout-flow-x.spec.ts',
    'payout-flow.mongo.spec.ts',
    'other.spec.ts',
    'no-own-spec.ts',
    'uses-no-own-spec.spec.ts',
  ],
  [AUDIT]: ['scanner.ts', 'scanner.spec.ts', 'scanner-flow.spec.ts'],
};
const IMPORT_FILES = {
  [`${POINT}/payout-flow.spec.ts`]: "import { cutPoints } from './cut-points';\n",
  [`${POINT}/payout-flow-x.spec.ts`]: "jest.mock('./cut-points.ts');\nconst x = require(\"./ledger\");\n",
  [`${POINT}/payout-flow.mongo.spec.ts`]: "import { cutPoints } from './cut-points';\n",
  [`${POINT}/other.spec.ts`]: "import { a } from './cut-points-extra';\nimport b from '../cut-points';\n",
  [`${POINT}/uses-no-own-spec.spec.ts`]: "import { n } from './no-own-spec';\n",
  [`${AUDIT}/scanner-flow.spec.ts`]: "import { scan } from './scanner';\n",
};
const fakeReadFile = (files) => (file) => files[file] ?? '';

test('withdraw and point: specs in the folder that import ./<name> are paired too', () => {
  const { listDir } = fakeListDir(IMPORT_TREE);
  const plan = planRun([`${POINT}/cut-points.ts`, `${POINT}/no-own-spec.ts`], {
    listDir,
    readFile: fakeReadFile(IMPORT_FILES),
  });
  assert.deepEqual(plan.mutate, ['src/point/cut-points.ts', 'src/point/no-own-spec.ts']);
  assert.deepEqual(plan.specs, [
    'src/point/cut-points.spec.ts',
    'src/point/payout-flow-x.spec.ts',
    'src/point/payout-flow.spec.ts',
    'src/point/uses-no-own-spec.spec.ts',
  ]);
  assert.deepEqual(plan.noSpec, []);
});

test('other folders pair by name only', () => {
  const { listDir } = fakeListDir(IMPORT_TREE);
  const plan = planRun([`${AUDIT}/scanner.ts`], {
    listDir,
    readFile: fakeReadFile(IMPORT_FILES),
  });
  assert.deepEqual(plan.specs, ['src/audit/scanner.spec.ts']);
});

test('importing specs are bounded, and the rest are named', async () => {
  const names = ['hub.ts', 'hub.spec.ts'];
  const files = {};
  for (let i = 0; i < 11; i += 1) {
    const spec = `flow-${String(i).padStart(2, '0')}.spec.ts`;
    names.push(spec);
    files[`${POINT}/${spec}`] = "import { hub } from './hub';\n";
  }
  const { listDir } = fakeListDir({ [POINT]: names });
  const plan = planRun([`${POINT}/hub.ts`], { listDir, readFile: fakeReadFile(files) });
  assert.equal(plan.specs.length, 1 + MAX_IMPORTING_SPECS);
  assert.ok(plan.specs.includes('src/point/flow-00.spec.ts'));
  assert.ok(!plan.specs.includes('src/point/flow-10.spec.ts'));
  assert.deepEqual(plan.unpairedImporters, [
    { file: `${POINT}/hub.ts`, count: 11 - MAX_IMPORTING_SPECS },
  ]);

  const { spawn, out, options } = baseRun({
    changedFiles: [`${POINT}/hub.ts`],
    listDir,
    readFile: fakeReadFile(files),
  });
  const pending = runMutationChanged(options);
  spawn.children[0].emit('exit', 0, null);
  await pending;
  assert.ok(
    out.lines.some((line) => line.includes(`${POINT}/hub.ts`) && line.includes('3 more')),
    out.lines.join('\n'),
  );
});

test('withdraw and point: a changed spec with no source of its own brings in the sources it imports', () => {
  const { listDir } = fakeListDir(IMPORT_TREE);
  const readFile = fakeReadFile(IMPORT_FILES);
  const one = planRun([`${POINT}/payout-flow.spec.ts`], { listDir, readFile });
  assert.deepEqual(one.mutate, ['src/point/cut-points.ts']);
  assert.deepEqual(one.orphanSpecs, []);
  const two = planRun([`${POINT}/payout-flow-x.spec.ts`], { listDir, readFile });
  assert.deepEqual(two.mutate, ['src/point/cut-points.ts', 'src/point/ledger.ts']);
  assert.ok(two.specs.includes('src/point/payout-flow-x.spec.ts'));
  // other.spec.ts imports only './cut-points-extra' and '../cut-points'.
  const none = planRun([`${POINT}/other.spec.ts`], { listDir, readFile });
  assert.deepEqual([none.mutate, none.orphanSpecs], [[], [`${POINT}/other.spec.ts`]]);
  // Outside withdraw and point a spec stands only for the source it is named after.
  const audit = planRun([`${AUDIT}/scanner-flow.spec.ts`], { listDir, readFile });
  assert.deepEqual([audit.mutate, audit.orphanSpecs], [[], [`${AUDIT}/scanner-flow.spec.ts`]]);
});

test('the importing specs kept are those named most like the file, then alphabetical', () => {
  const names = ['hub.ts', 'hub-flow.spec.ts', 'hu-zz.spec.ts'];
  const files = {
    [`${POINT}/hub-flow.spec.ts`]: "import { hub } from './hub';\n",
    [`${POINT}/hu-zz.spec.ts`]: "import { hub } from './hub';\n",
  };
  for (let i = 0; i < 11; i += 1) {
    const spec = `a-${String(i).padStart(2, '0')}.spec.ts`;
    names.push(spec);
    files[`${POINT}/${spec}`] = "import { hub } from './hub';\n";
  }
  const { listDir } = fakeListDir({ [POINT]: names });
  const plan = planRun([`${POINT}/hub.ts`], { listDir, readFile: fakeReadFile(files) });
  assert.deepEqual(plan.specs, [
    'src/point/a-00.spec.ts',
    'src/point/a-01.spec.ts',
    'src/point/a-02.spec.ts',
    'src/point/a-03.spec.ts',
    'src/point/a-04.spec.ts',
    'src/point/a-05.spec.ts',
    'src/point/hu-zz.spec.ts',
    'src/point/hub-flow.spec.ts',
  ]);
  assert.deepEqual(plan.unpairedImporters, [{ file: `${POINT}/hub.ts`, count: 13 - MAX_IMPORTING_SPECS }]);
});

test('a changed spec with no source of its own is named as such, not as out of scope', async () => {
  const { spawn, out, options } = baseRun({
    changedFiles: [`${WITHDRAW}/account-closure-payout-answer.spec.ts`],
  });
  const result = await runMutationChanged(options);
  assert.deepEqual([result.code, result.status], [0, 'no-source']);
  assert.deepEqual(result.plan.orphanSpecs, [`${WITHDRAW}/account-closure-payout-answer.spec.ts`]);
  assert.equal(spawn.calls.length, 0);
  assert.ok(
    out.lines.some(
      (line) =>
        line.includes(`${WITHDRAW}/account-closure-payout-answer.spec.ts`) &&
        line.includes('no source file'),
    ),
  );
  assert.ok(!out.lines.some((line) => /nothing in scope/.test(line)), out.lines.join('\n'));
});

test('an in-scope name the run cannot pass to Stryker is named, not dropped silently', async () => {
  const odd = [`${AUDIT}/has space.ts`, `"${AUDIT}/\\303\\251.ts"`, `${AUDIT}/a,b.ts`];
  const { spawn, out, options } = baseRun({
    changedFiles: [...odd, 'apps/app/has space.tsx'],
  });
  const result = await runMutationChanged(options);
  assert.deepEqual([result.code, result.status], [0, 'unsafe-names']);
  assert.deepEqual(result.plan.unsafe, [...odd].sort());
  assert.equal(spawn.calls.length, 0);
  for (const name of odd) {
    assert.ok(out.lines.some((line) => line.includes(name) && line.includes('skipped')), name);
  }
  assert.ok(!out.lines.some((line) => line.includes('apps/app/has space.tsx')));
  assert.ok(!out.lines.some((line) => /nothing in scope/.test(line)));
});

test('a deleted file is dropped', () => {
  const { listDir } = fakeListDir(TREE);
  const plan = planRun([`${AUDIT}/deleted-scanner.ts`, `${AUDIT}/script-inventory.ts`], {
    listDir,
  });
  assert.deepEqual(plan.mutate, ['src/audit/script-inventory.ts']);
  assert.deepEqual(plan.noSpec, [], 'a deleted file is not reported as missing a spec');
});

test('the time budget is enforced with an injected clock', async () => {
  const { spawn, clock, out, options } = baseRun({
    changedFiles: [`${AUDIT}/script-inventory.ts`],
    budgetMs: 1_000,
  });
  const pending = runMutationChanged(options);
  const child = spawn.children[0];
  clock.advance(999);
  assert.deepEqual(child.signals, [], 'inside the budget nothing is stopped');
  clock.advance(2);
  assert.deepEqual(child.signals, ['SIGTERM']);
  clock.advance(1);
  assert.deepEqual(child.signals, ['SIGTERM'], 'SIGTERM is sent once');
  child.emit('exit', null, 'SIGTERM');
  const result = await pending;
  assert.deepEqual([result.code, result.status], [EXIT_OVER_BUDGET, 'over-budget']);
  assert.equal(clock.state.cleared, 1, 'the timer is cleared');
  assert.ok(out.lines.some((line) => /budget/.test(line)));
});

test('a stopped run leaves no sandbox behind', async () => {
  // Stryker saves a partial incremental report on SIGTERM but leaves its
  // sandbox copy of apps/api in place; the wrapper removes it.
  const { spawn, clock, options, removed } = baseRun({
    changedFiles: [`${AUDIT}/script-inventory.ts`],
    budgetMs: 1_000,
  });
  const pending = runMutationChanged(options);
  clock.advance(1_001);
  assert.equal(removed.count, 0, 'not while Stryker may still be using it');
  spawn.children[0].emit('exit', null, 'SIGTERM');
  await pending;
  assert.equal(removed.count, 1);
});

test('the budget is shown in the minutes given', async () => {
  const { spawn, out, options } = baseRun({
    changedFiles: [`${AUDIT}/script-inventory.ts`],
    budgetMs: 0.5 * 60_000,
  });
  const pending = runMutationChanged(options);
  spawn.children[0].emit('exit', 0, null);
  await pending;
  assert.ok(out.lines.includes('mutation: budget 0.5 min'), out.lines.join('\n'));
});

test('Stryker runs in its own process group, and the whole group is stopped', () => {
  // On a busy machine a SIGTERM to Stryker alone left a test runner worker
  // behind, orphaned under pid 1. Signals go to the group, and whatever is
  // left of it when Stryker exits is killed.
  const spawnCalls = [];
  const signals = [];
  const child = new EventEmitter();
  child.pid = 4242;
  const spawnFn = (command, args, options) => {
    spawnCalls.push({ command, args, options });
    return child;
  };
  const killFn = (pid, signal) => {
    signals.push([pid, signal]);
    if (signal === 'SIGKILL') throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
  };
  const started = strykerInItsOwnGroup({ spawnFn, killFn, bin: '/x/stryker.js' })({
    args: ['run'],
    cwd: '/repo/apps/api',
    env: { A: '1' },
  });
  assert.equal(spawnCalls[0].options.detached, true);
  assert.equal(spawnCalls[0].options.cwd, '/repo/apps/api');
  assert.deepEqual(spawnCalls[0].args, ['/x/stryker.js', 'run']);
  started.kill('SIGTERM');
  assert.deepEqual(signals, [[-4242, 'SIGTERM']]);
  child.emit('exit', null, 'SIGTERM');
  assert.deepEqual(signals, [
    [-4242, 'SIGTERM'],
    [-4242, 'SIGKILL'],
  ]);
});

test('a run that ignores SIGTERM gets SIGKILL after the grace period', async () => {
  const { spawn, clock, options } = baseRun({
    changedFiles: [`${AUDIT}/script-inventory.ts`],
    budgetMs: 1_000,
    graceMs: 500,
  });
  const pending = runMutationChanged(options);
  const child = spawn.children[0];
  clock.advance(1_001);
  clock.advance(499);
  assert.deepEqual(child.signals, ['SIGTERM']);
  clock.advance(1);
  assert.deepEqual(child.signals, ['SIGTERM', 'SIGKILL']);
  child.emit('exit', null, 'SIGKILL');
  const result = await pending;
  assert.equal(result.code, EXIT_OVER_BUDGET);
});

test('inside the budget, Stryker exit code is the result', async () => {
  for (const [exitCode, status] of [
    [0, 'done'],
    [1, 'failed'],
  ]) {
    const { spawn, clock, options } = baseRun({
      changedFiles: [`${AUDIT}/script-inventory.ts`],
    });
    const pending = runMutationChanged(options);
    clock.advance(30_000);
    spawn.children[0].emit('exit', exitCode, null);
    const result = await pending;
    assert.deepEqual([result.code, result.status], [exitCode, status]);
    assert.deepEqual(spawn.children[0].signals, []);
    assert.equal(clock.state.cleared, 1);
  }
});

test('a Stryker that cannot start exits 2', async () => {
  const { spawn, options } = baseRun({ changedFiles: [`${AUDIT}/script-inventory.ts`] });
  const pending = runMutationChanged(options);
  spawn.children[0].emit('error', new Error('spawn ENOENT'));
  const result = await pending;
  assert.deepEqual([result.code, result.status], [2, 'failed']);
});

test('arguments: budget minutes, named files, concurrency, refusals', () => {
  // 40 minutes: at half the cores the largest scanner PR measured took 18 min (#6372).
  assert.deepEqual(parseArgs([]), {
    budgetMinutes: 40,
    files: null,
    concurrency: '50%',
    summary: null,
  });
  assert.equal(parseArgs(['--budget-minutes', '5']).budgetMinutes, 5);
  assert.equal(parseArgs(['--summary', '/tmp/step-summary.md']).summary, '/tmp/step-summary.md');
  assert.deepEqual(parseArgs(['--files', `${AUDIT}/a.ts, ${AUDIT}/b.ts,`]).files, [
    `${AUDIT}/a.ts`,
    `${AUDIT}/b.ts`,
  ]);
  assert.equal(parseArgs(['--concurrency', '4']).concurrency, '4');
  assert.equal(parseArgs(['--concurrency', '75%']).concurrency, '75%');
  assert.equal(parseArgs(['--concurrency', '100%']).concurrency, '100%');
  for (const bad of [
    ['--budget-minutes'],
    ['--budget-minutes', '0'],
    ['--budget-minutes', 'ten'],
    ['--files'],
    ['--force'],
    ['--concurrency'],
    ['--concurrency', '0'],
    ['--concurrency', '-2'],
    ['--concurrency', '2.5'],
    ['--concurrency', '101%'],
    ['--concurrency', 'half'],
    ['--summary'],
  ]) {
    assert.throws(() => parseArgs(bad), /mutation-changed/, bad.join(' '));
  }
});

test('the sandbox and the incremental file live in git-ignored folders', () => {
  const config = buildStrykerConfig({ specFiles: [] });
  const apiDir = path.join(REPO_ROOT, 'apps', 'api');
  for (const target of [
    path.join(path.resolve(apiDir, config.tempDirName), 'sandbox-x', 'src', 'a.ts'),
    path.resolve(apiDir, incrementalFileFor(['src/audit/a.ts'])),
    path.resolve(apiDir, config.htmlReporter.fileName),
    path.resolve(apiDir, config.jsonReporter.fileName),
  ]) {
    const rel = path.relative(REPO_ROOT, target);
    assert.ok(!rel.startsWith('..'), `${rel} must stay inside the repo`);
    const check = spawnSync('git', ['check-ignore', '-q', rel], { cwd: REPO_ROOT });
    assert.equal(check.status, 0, `${rel} must be git-ignored`);
  }
});

test('the sandbox sits one level below the repo root, as apps/api sits two', () => {
  // The audit scanners find the repo root as `<api root>/../..`. Stryker puts
  // each sandbox at `<tempDirName>/sandbox-xxxx`, so the sandbox must be a
  // direct child of a direct child of the repo root for that to still hold.
  const config = buildStrykerConfig({ specFiles: [] });
  const apiDir = '/repo/apps/api';
  const sandbox = path.join(path.resolve(apiDir, config.tempDirName), 'sandbox-x');
  assert.equal(path.resolve(sandbox, '../..'), '/repo');
});

test('config: the Jest runner, the API Jest config, NODE_OPTIONS carried, nothing blocks', () => {
  const config = buildStrykerConfig({ specFiles: ['src/audit/x.spec.ts'] });
  assert.equal(config.testRunner, 'jest');
  assert.equal(config.coverageAnalysis, 'perTest');
  assert.equal(config.jest.projectType, 'custom');
  assert.equal(config.jest.configFile, 'package.json');
  assert.ok(config.testRunnerNodeArgs.includes('--experimental-vm-modules'));
  assert.equal(config.thresholds.break, null);
});

test("config: a mutant's timeout leaves room for a Jest reload on a busy CI runner (#6454 review)", () => {
  // Stryker's timer is 1.5 x the covering tests' net time + timeoutMS + the
  // dry run's overhead. With its default 5,000 ms, on depot-ubuntu-24.04-8 at 8
  // runners, 16 of the 21 withdraw sample mutants and 8 of 8 point sample
  // mutants timed out at 17.2 s and 13.0 s; with no practical timeout they
  // ran to the Mac's statuses exactly. Real hangs end sooner by other means:
  // Stryker's hit limit (an infinite loop, in under 0.5 s) and Jest's 5 s test
  // timeout (a promise that never settles).
  const config = buildStrykerConfig({ specFiles: [] });
  assert.equal(config.timeoutMS, MUTANT_TIMEOUT_MS);
  assert.equal(MUTANT_TIMEOUT_MS, 60_000);
  assert.equal(config.timeoutFactor, undefined, "Stryker's own factor (1.5) stays");
});

test('config: the sandbox copies of the sources stay byte for byte', () => {
  // swc does not type-check, so the `// @ts-nocheck` line Stryker would add
  // atop every file buys nothing. It would move every line by one and strip
  // `// @ts-` comments, and the audit scanners read those sources as text.
  const config = buildStrykerConfig({ specFiles: [] });
  assert.equal(config.disableTypeChecks, false);
  assert.deepEqual(config.checkers ?? [], []);
});

test('config: Jest only sees the planned spec files', () => {
  const regexes = buildStrykerConfig({
    specFiles: ['src/audit/x.spec.ts', 'src/withdraw/cut-money.sweep.spec.ts'],
  }).jest.config.testRegex.map((source) => new RegExp(source));
  const matches = (file) => regexes.some((re) => re.test(file));
  assert.ok(matches('/repo/.stryker-tmp/sandbox-1/src/audit/x.spec.ts'));
  assert.ok(matches('/repo/.stryker-tmp/sandbox-1/src/withdraw/cut-money.sweep.spec.ts'));
  for (const file of [
    '/repo/.stryker-tmp/sandbox-1/src/audit/ax.spec.ts',
    '/repo/.stryker-tmp/sandbox-1/src/audit/x.spec.tsx',
    '/repo/.stryker-tmp/sandbox-1/src/audit/xaspec.ts',
    '/repo/.stryker-tmp/sandbox-1/src/audit/x.spec.ts.bak',
    '/repo/.stryker-tmp/sandbox-1/src/withdraw/cut-money.spec.ts',
    '/repo/.stryker-tmp/sandbox-1/src/user/user.service.spec.ts',
  ]) {
    assert.equal(matches(file), false, file);
  }
});

test('config: with no planned spec files Jest sees none', () => {
  const regexes = buildStrykerConfig({ specFiles: [] }).jest.config.testRegex.map(
    (source) => new RegExp(source),
  );
  assert.ok(regexes.length > 0, 'an empty testRegex list would fall back to every spec');
  assert.equal(
    regexes.some((re) => re.test('/repo/apps/api/src/audit/x.spec.ts')),
    false,
  );
});

test('config: the spec list is read from the environment, junk reads as none', () => {
  assert.deepEqual(
    specFilesFromEnv({ [SPEC_FILES_ENV]: '["src/audit/x.spec.ts"]' }),
    ['src/audit/x.spec.ts'],
  );
  for (const junk of [undefined, '', 'nope', '{"a":1}', '[1,2]', '["src/a.ts"]']) {
    assert.deepEqual(specFilesFromEnv({ [SPEC_FILES_ENV]: junk }), [], String(junk));
  }
});

test('CLI: no in-scope change exits 0 at once', () => {
  const started = Date.now();
  const run = spawnSync(process.execPath, [SCRIPT, '--files', 'README.md,apps/app/package.json'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /nothing in scope/);
  assert.ok(Date.now() - started < 10_000, 'it must not start Stryker');
});

// --- #6454 Part 2: the score table for the CI job summary ---

function mutant(id, status, line = 1, column = 1, mutatorName = 'ConditionalExpression') {
  return {
    id,
    mutatorName,
    replacement: 'true',
    status,
    location: { start: { line, column }, end: { line, column: column + 4 } },
  };
}

/** The shape of Stryker's JSON report (mutation-testing-report-schema 3.x), cut down. */
const REPORT = {
  schemaVersion: '1.0',
  thresholds: { high: 80, low: 60, break: null },
  projectRoot: '/repo/apps/api',
  files: {
    'src/audit/b.ts': {
      language: 'typescript',
      source: '',
      mutants: [
        mutant('1', 'Killed', 10, 5),
        mutant('2', 'Timeout', 11, 5),
        mutant('3', 'Survived', 12, 3, 'BlockStatement'),
        mutant('4', 'NoCoverage', 20, 1, 'StringLiteral'),
        mutant('5', 'RuntimeError', 21, 1),
        mutant('6', 'CompileError', 22, 1),
        mutant('7', 'Ignored', 23, 1),
      ],
    },
    'src/audit/a.ts': {
      language: 'typescript',
      source: '',
      mutants: [
        mutant('8', 'Killed'),
        mutant('9', 'Killed'),
        mutant('10', 'Killed'),
        mutant('11', 'Survived', 2, 4, 'EqualityOperator'),
      ],
    },
  },
};

const DONE = {
  code: 0,
  status: 'done',
  elapsedMs: 90_000,
  plan: planRun([`${AUDIT}/script-inventory.ts`], fakeListDir(TREE)),
};

test("report: counts per file and in total, with Stryker's score", () => {
  const summary = summarizeReport(REPORT);
  assert.deepEqual(
    summary.files.map((row) => row.file),
    ['src/audit/a.ts', 'src/audit/b.ts'],
    'files are sorted',
  );
  // Score = (killed + timeout) / (killed + timeout + survived + no coverage).
  // Errors and ignored mutants are not counted, as in Stryker's own table.
  assert.deepEqual(summary.files[1], {
    file: 'src/audit/b.ts',
    killed: 1,
    timeout: 1,
    survived: 1,
    noCoverage: 1,
    errors: 2,
    score: 50,
  });
  assert.equal(summary.files[0].score, 75);
  assert.deepEqual(summary.total, {
    file: 'All files',
    killed: 4,
    timeout: 1,
    survived: 2,
    noCoverage: 1,
    errors: 2,
    score: 62.5,
  });
  assert.deepEqual(
    summary.undetected.map((m) => [m.file, m.line, m.column, m.mutatorName, m.status]),
    [
      ['src/audit/a.ts', 2, 4, 'EqualityOperator', 'Survived'],
      ['src/audit/b.ts', 12, 3, 'BlockStatement', 'Survived'],
      ['src/audit/b.ts', 20, 1, 'StringLiteral', 'NoCoverage'],
    ],
  );
});

test('report: a file with no valid mutant has no score, not 0 or 100', () => {
  const report = { files: { 'src/audit/x.ts': { mutants: [mutant('1', 'CompileError')] } } };
  const summary = summarizeReport(report);
  assert.equal(summary.files[0].score, null);
  assert.equal(summary.total.score, null);
  assert.match(formatSummary({ result: DONE, report }), /^\| `apps\/api\/src\/audit\/x\.ts` \| n\/a \|/m);
});

test('summary: a finished run shows the score table, repo-relative, and the undetected mutants', () => {
  const text = formatSummary({ result: DONE, report: REPORT, budgetMinutes: 35, concurrency: '100%' });
  assert.match(text, /^## Mutation report \(advisory\)$/m);
  assert.match(text, /1 file mutated in 1 min 30 s \(budget 35 min, concurrency 100%\)/);
  assert.match(text, /^\| File \| Score \| Killed \| Timed out \| Survived \| No coverage \| Errors \|$/m);
  assert.match(text, /^\| `apps\/api\/src\/audit\/a\.ts` \| 75\.0% \| 3 \| 0 \| 1 \| 0 \| 0 \|$/m);
  assert.match(text, /^\| `apps\/api\/src\/audit\/b\.ts` \| 50\.0% \| 1 \| 1 \| 1 \| 1 \| 2 \|$/m);
  assert.match(text, /^\| All files \| 62\.5% \| 4 \| 1 \| 2 \| 1 \| 2 \|$/m);
  assert.match(text, /^- `apps\/api\/src\/audit\/a\.ts:2:4` EqualityOperator, survived$/m);
  assert.match(text, /^- `apps\/api\/src\/audit\/b\.ts:20:1` StringLiteral, no coverage$/m);
  // It reports; nothing blocks on the score yet.
  assert.match(text, /Report only/);
  assert.match(text, /#6454/);
  assert.match(text, /knowledge\/testing\/mutation\.md/);
});

test('summary: timeouts are counted apart from kills, and the score says it counts them as Stryker does', () => {
  // REPORT: 4 killed and 1 timed out are the 5 detected mutants.
  const text = formatSummary({ result: DONE, report: REPORT, budgetMinutes: 30, concurrency: '100%' });
  assert.match(
    text,
    /^The score counts a timed-out mutant as detected, as Stryker does: killed 4, timed out 1, of 8 valid mutants\.$/m,
  );
  const none = formatSummary({
    result: DONE,
    report: { files: { 'src/audit/a.ts': { mutants: [mutant('1', 'Killed'), mutant('2', 'Survived')] } } },
  });
  assert.match(none, /: killed 1, timed out 0, of 2 valid mutants\.$/m);
});

test('summary: the undetected list is bounded, and says how many more there are', () => {
  const many = {
    files: {
      'src/audit/a.ts': {
        mutants: Array.from({ length: MAX_LISTED_MUTANTS + 7 }, (_, i) =>
          mutant(String(i), 'Survived', i + 1, 1),
        ),
      },
    },
  };
  const text = formatSummary({ result: DONE, report: many, budgetMinutes: 35, concurrency: '100%' });
  assert.equal(text.match(/^- `apps\/api\/src\/audit\/a\.ts:\d+:1` /gm).length, MAX_LISTED_MUTANTS);
  assert.match(text, /and 7 more/);
});

test('summary: every outcome without a score says why, and names what was left out', () => {
  const planWithGaps = planRun([`${AUDIT}/no-spec-scanner.ts`], fakeListDir(TREE));
  const cases = [
    [
      { code: 0, status: 'nothing-in-scope', plan: planRun(['README.md'], fakeListDir(TREE)) },
      /Nothing in scope/,
    ],
    [
      { code: 0, status: 'no-specs', plan: planWithGaps },
      /`apps\/api\/src\/audit\/no-spec-scanner\.ts` has no spec file of its own/,
    ],
    [{ ...DONE, code: EXIT_OVER_BUDGET, status: 'over-budget' }, /Stopped at the 35-minute budget: no score/],
    [{ ...DONE, code: 1, status: 'failed' }, /Stryker failed \(exit 1\): no score/],
    [
      { code: 2, status: 'git-error', error: 'git diff origin/main...HEAD failed: no merge base' },
      /Could not list the changed files: git diff origin\/main\.\.\.HEAD failed: no merge base/,
    ],
  ];
  for (const [result, expected] of cases) {
    const text = formatSummary({ result, report: null, budgetMinutes: 35, concurrency: '100%' });
    assert.match(text, /^## Mutation report \(advisory\)$/m, result.status);
    assert.match(text, expected, result.status);
    assert.doesNotMatch(text, /^\| File \|/m, `${result.status}: no table without a report`);
  }
});

test('summary: a finished run whose report cannot be read says so', () => {
  const text = formatSummary({
    result: DONE,
    report: null,
    reportError: 'ENOENT: no such file',
    budgetMinutes: 35,
    concurrency: '100%',
  });
  assert.match(text, /could not be read: ENOENT: no such file/);
});

test('a finished run reports how long Stryker ran', async () => {
  const { spawn, clock, options } = baseRun({ changedFiles: [`${AUDIT}/script-inventory.ts`] });
  const pending = runMutationChanged(options);
  clock.advance(42_000);
  spawn.children[0].emit('exit', 0, null);
  const result = await pending;
  assert.equal(result.elapsedMs, 42_000);
});

test('the JSON report the summary reads is the one the config writes', () => {
  assert.equal(buildStrykerConfig({ specFiles: [] }).jsonReporter.fileName, JSON_REPORT_FILE);
});

test("the CI path filter for the mutation job is the wrapper's scope", () => {
  // scripts/ci/areas.json drives the `mutation` filter in ci.yml (byte-equal,
  // asserted by scripts/ci/touched-areas.test.mjs). A folder added to the scope
  // without the filter would never start the CI job for it.
  const areas = JSON.parse(readFileSync(path.join(REPO_ROOT, 'scripts', 'ci', 'areas.json'), 'utf8'));
  const area = areas.areas.find((entry) => entry.id === 'mutation');
  assert.ok(area, 'scripts/ci/areas.json must declare the mutation area');
  assert.deepEqual(
    area.paths,
    IN_SCOPE_DIRS.map((dir) => `${dir}**`),
  );
});

test('CLI: --summary appends the report to the given file', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mutation-summary-'));
  try {
    const file = path.join(dir, 'summary.md');
    const run = spawnSync(process.execPath, [SCRIPT, '--files', 'README.md', '--summary', file], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equal(run.status, 0, run.stderr);
    const text = readFileSync(file, 'utf8');
    assert.match(text, /^## Mutation report \(advisory\)$/m);
    assert.match(text, /Nothing in scope/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- #6454 Part 2 review: a summary it cannot write is a failed run (F4) ---

test('CLI: a summary that cannot be written exits 2 and says so', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mutation-summary-'));
  try {
    // A directory cannot be appended to.
    const run = spawnSync(process.execPath, [SCRIPT, '--files', 'README.md', '--summary', dir], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equal(run.status, 2, run.stdout);
    assert.match(run.stderr, /could not write the summary to /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- #6454 Part 2 review: mutate only the changed lines (F1a) ---

const DIFF = [
  'diff --git a/apps/api/src/audit/script-inventory.ts b/apps/api/src/audit/script-inventory.ts',
  'index 1111111..2222222 100644',
  '--- a/apps/api/src/audit/script-inventory.ts',
  '+++ b/apps/api/src/audit/script-inventory.ts',
  '@@ -10,0 +11,3 @@ export function scan() {',
  '+  const a = 1;',
  '+  const b = 2;',
  // An added line that reads "++ /dev/null": content, not a deleted-file header.
  '+++ /dev/null',
  '@@ -20 +23 @@ export function scan() {',
  '-  return a;',
  '+  return b;',
  '@@ -24,0 +25,2 @@ export function scan() {',
  '+  x();',
  '+  y();',
  '@@ -25,0 +27 @@ export function scan() {',
  '+  z();',
  '@@ -40,2 +42,0 @@ export function scan() {',
  '-  gone();',
  '-  gone();',
  'diff --git a/apps/api/src/audit/transaction-inventory.ts b/apps/api/src/audit/transaction-inventory.ts',
  'index 3333333..4444444 100644',
  '--- a/apps/api/src/audit/transaction-inventory.ts',
  '+++ b/apps/api/src/audit/transaction-inventory.ts',
  '@@ -5,3 +4,0 @@ export const A = 1;',
  '-const x = 1;',
  '-const y = 2;',
  '-const z = 3;',
  'diff --git a/apps/api/src/point/old-name.ts b/apps/api/src/point/new-name.ts',
  'similarity index 100%',
  'rename from apps/api/src/point/old-name.ts',
  'rename to apps/api/src/point/new-name.ts',
  'diff --git a/apps/api/src/point/moved.ts b/apps/api/src/point/moved-and-changed.ts',
  'similarity index 90%',
  'rename from apps/api/src/point/moved.ts',
  'rename to apps/api/src/point/moved-and-changed.ts',
  'index 5555555..6666666 100644',
  '--- a/apps/api/src/point/moved.ts',
  '+++ b/apps/api/src/point/moved-and-changed.ts',
  '@@ -7 +7 @@ export class Moved {',
  '-  a();',
  '+  b();',
  'diff --git a/apps/api/src/point/brand-new.ts b/apps/api/src/point/brand-new.ts',
  'new file mode 100644',
  'index 0000000..7777777',
  '--- /dev/null',
  '+++ b/apps/api/src/point/brand-new.ts',
  '@@ -0,0 +1,4 @@',
  '+export const one = 1;',
  '+export const two = 2;',
  '+export const three = 3;',
  '+export const four = 4;',
  'diff --git a/apps/api/src/point/deleted.ts b/apps/api/src/point/deleted.ts',
  'deleted file mode 100644',
  'index 8888888..0000000',
  '--- a/apps/api/src/point/deleted.ts',
  '+++ /dev/null',
  '@@ -1,2 +0,0 @@',
  '-export const gone = 1;',
  '-export const gone2 = 2;',
  '',
].join('\n');

test('changed lines: added lines become ranges; deletions, renames and new files are handled', () => {
  const lines = parseChangedLines(DIFF);
  // Added lines only, merged when they touch; a line inside a hunk that
  // looks like a header is content.
  assert.deepEqual(lines.get('apps/api/src/audit/script-inventory.ts'), [
    [11, 13],
    [23, 23],
    [25, 27],
  ]);
  assert.deepEqual(lines.get('apps/api/src/audit/transaction-inventory.ts'), [], 'pure deletion: no line');
  assert.deepEqual(lines.get('apps/api/src/point/new-name.ts'), [], 'a rename with no change: no line');
  assert.equal(lines.has('apps/api/src/point/old-name.ts'), false, 'the old name of a rename is gone');
  assert.deepEqual(lines.get('apps/api/src/point/moved-and-changed.ts'), [[7, 7]], 'renamed and changed: the new name');
  assert.deepEqual(lines.get('apps/api/src/point/brand-new.ts'), [[1, 4]]);
  assert.equal(lines.has('apps/api/src/point/deleted.ts'), false, 'a deleted file has nothing to mutate');
  assert.equal(lines.size, 5);
});

test('changed lines: a changed source is mutated on those lines only', () => {
  const plan = planRun([`${AUDIT}/script-inventory.ts`], {
    ...fakeListDir(TREE),
    changedLines: new Map([[`${AUDIT}/script-inventory.ts`, [[11, 13], [23, 23]]]]),
  });
  assert.deepEqual(plan.mutate, [
    'src/audit/script-inventory.ts:11-13',
    'src/audit/script-inventory.ts:23-23',
  ]);
  assert.deepEqual(plan.targets.map((target) => [target.file, target.ranges]), [
    ['src/audit/script-inventory.ts', [[11, 13], [23, 23]]],
  ]);
  assert.deepEqual(plan.specs, ['src/audit/script-inventory.spec.ts']);
});

test('changed lines: a source with only deleted lines, or only renamed, is named and not mutated', { timeout: 10_000 }, async () => {
  const { spawn, out, options } = baseRun({
    changedFiles: [`${AUDIT}/script-inventory.ts`],
    changedLines: new Map([[`${AUDIT}/script-inventory.ts`, []]]),
  });
  const result = await runMutationChanged(options);
  assert.equal(spawn.calls.length, 0, 'nothing to mutate, so Stryker does not start');
  assert.deepEqual([result.code, result.status], [0, 'no-changed-lines']);
  assert.ok(
    out.lines.some((line) => /script-inventory\.ts has no added or changed line/.test(line)),
    out.lines.join('\n'),
  );
});

test('changed lines: a source brought in only by its changed spec is mutated whole', () => {
  const plan = planRun([`${AUDIT}/script-inventory.spec.ts`], {
    ...fakeListDir(TREE),
    changedLines: new Map([[`${AUDIT}/script-inventory.spec.ts`, [[3, 9]]]]),
  });
  assert.deepEqual(plan.mutate, ['src/audit/script-inventory.ts']);
  assert.deepEqual(plan.targets[0].ranges, null);
});

test('changed lines: Stryker gets one --mutate entry per range, and the incremental file keys on them', async () => {
  const { spawn, options } = baseRun({
    changedFiles: [`${AUDIT}/script-inventory.ts`],
    changedLines: new Map([[`${AUDIT}/script-inventory.ts`, [[11, 13], [23, 23]]]]),
  });
  const pending = runMutationChanged(options);
  await new Promise(setImmediate);
  const { args } = spawn.calls[0];
  const mutate = args[args.indexOf('--mutate') + 1];
  assert.equal(mutate, 'src/audit/script-inventory.ts:11-13,src/audit/script-inventory.ts:23-23');
  assert.equal(
    args[args.indexOf('--incrementalFile') + 1],
    incrementalFileFor(['src/audit/script-inventory.ts:11-13', 'src/audit/script-inventory.ts:23-23']),
  );
  // Other lines keep other results: Stryker carries a report's mutants outside
  // the current range into the score, so a range set never shares a file.
  assert.notEqual(
    incrementalFileFor(['src/audit/script-inventory.ts:11-13']),
    incrementalFileFor(['src/audit/script-inventory.ts:11-14']),
  );
  spawn.children[0].emit('exit', 0, null);
  const result = await pending;
  assert.match(
    formatSummary({ result, report: { files: {} }, budgetMinutes: 30, concurrency: '100%' }),
    /^1 file mutated, changed lines only, in 0 s \(budget 30 min, concurrency 100%\)\.$/m,
  );
});

test('--files takes a line range, and refuses a malformed one', () => {
  assert.deepEqual(parseArgs(['--files', `${AUDIT}/a.ts:10-20,${AUDIT}/b.ts`]).files, [
    `${AUDIT}/a.ts:10-20`,
    `${AUDIT}/b.ts`,
  ]);
  for (const bad of [`${AUDIT}/a.ts:20-10`, `${AUDIT}/a.ts:0-3`, `${AUDIT}/a.ts:x`, `${AUDIT}/a.ts:3`]) {
    assert.throws(() => parseArgs(['--files', bad]), /mutation-changed/, bad);
  }
  const { files, changedLines } = splitFileRanges([
    `${AUDIT}/a.ts:10-20`,
    `${AUDIT}/a.ts:30-31`,
    `${AUDIT}/b.ts`,
  ]);
  assert.deepEqual(files, [`${AUDIT}/a.ts`, `${AUDIT}/b.ts`]);
  assert.deepEqual(changedLines.get(`${AUDIT}/a.ts`), [[10, 20], [30, 31]]);
  assert.equal(changedLines.has(`${AUDIT}/b.ts`), false, 'no range: the whole file');
});

// --- #6454 Part 2 review: skip what cannot fit the budget (F1b) ---

test('fit check: the capacity is the measured rate times the runners times the usable budget', () => {
  // Measured on depot-ubuntu-24.04-8: audit/script-inventory.ts, 786 mutants
  // in 24 min 5 s at 8 runners with the 60 s mutant timeout, the slowest
  // rate seen (4.08 per runner-minute; 4.9 at Stryker's default timeout, which
  // cut slow runs short as timeouts).
  assert.equal(MUTANTS_PER_RUNNER_MINUTE, 4);
  assert.equal(runnersFor('100%', 8), 8);
  assert.equal(runnersFor('50%', 8), 4);
  assert.equal(runnersFor('50%', 1), 1, 'never fewer than one runner');
  assert.equal(runnersFor('6', 8), 6);
  // 30 min x 0.8 usable x 8 runners x 4 per runner-minute.
  assert.equal(mutantCapacity({ budgetMinutes: 30, runners: 8 }), 768);
});

test('fit check: withdraw/ runs at its own, slower rate (#6454 review 2)', () => {
  // withdraw.service.ts on depot-ubuntu-24.04-8: 21 mutants in an 80.6 s
  // mutant phase, and 287 mutants in 12 min 15 s, at 8 runners: about 2 per
  // runner-minute, half the audit rate.
  assert.equal(rateFor('src/withdraw/withdraw.service.ts'), 2);
  assert.equal(rateFor('apps/api/src/withdraw/withdraw.service.ts'), 2);
  assert.equal(rateFor('src/audit/script-inventory.ts'), MUTANTS_PER_RUNNER_MINUTE);
  assert.equal(rateFor('src/point/point.service.ts'), MUTANTS_PER_RUNNER_MINUTE);
  assert.equal(mutantCapacity({ budgetMinutes: 30, runners: 8, rate: 2 }), 384);
});

test('fit check: a withdraw/ file costs twice an audit file of the same count', async () => {
  // 30 min x 0.8 x 8 runners = 192 runner-minutes. The audit file's 300
  // mutants take 75 of them; the withdraw file's 300 take 150, so both do not
  // fit. At one rate for all, 75 + 75 would.
  const counts = new Map([
    ['src/audit/script-inventory.ts', 300],
    ['src/withdraw/account-closure-payout.service.ts', 300],
  ]);
  const { spawn, out, options } = baseRun({
    changedFiles: [`${AUDIT}/script-inventory.ts`, `${WITHDRAW}/account-closure-payout.service.ts`],
    budgetMs: 30 * 60_000,
    concurrency: '100%',
    countMutants: async () => counts,
  });
  const pending = runMutationChanged(options);
  await new Promise(setImmediate);
  const { args } = spawn.calls[0];
  assert.equal(args[args.indexOf('--mutate') + 1], 'src/audit/script-inventory.ts');
  assert.ok(
    out.lines.some((line) =>
      /account-closure-payout\.service\.ts: 300 mutants would not fit the 30-minute budget \(about 384 at 2 per runner-minute on 8 runners\)/.test(line),
    ),
    out.lines.join('\n'),
  );
  spawn.children[0].emit('exit', 0, null);
  await pending;
});

test('fit check: a file that cannot fit is named with its count; the rest still run', async () => {
  const counts = new Map([
    ['src/audit/script-inventory.ts', 5_000],
    ['src/audit/transaction-inventory.ts', 40],
  ]);
  const seen = [];
  const { spawn, out, options } = baseRun({
    changedFiles: [`${AUDIT}/script-inventory.ts`, `${AUDIT}/transaction-inventory.ts`],
    budgetMs: 30 * 60_000,
    concurrency: '100%',
    countMutants: async (targets) => {
      seen.push(...targets.map((target) => target.file));
      return counts;
    },
  });
  const pending = runMutationChanged(options);
  await new Promise(setImmediate);
  assert.deepEqual(seen.sort(), ['src/audit/script-inventory.ts', 'src/audit/transaction-inventory.ts']);
  const { args, env } = spawn.calls[0];
  assert.equal(args[args.indexOf('--mutate') + 1], 'src/audit/transaction-inventory.ts');
  assert.deepEqual(JSON.parse(env[SPEC_FILES_ENV]), ['src/audit/transaction-inventory.spec.ts']);
  assert.ok(
    out.lines.some((line) =>
      /apps\/api\/src\/audit\/script-inventory\.ts: 5000 mutants would not fit the 30-minute budget/.test(line),
    ),
    out.lines.join('\n'),
  );
  spawn.children[0].emit('exit', 0, null);
  const result = await pending;
  assert.deepEqual(result.plan.tooBig, [{ file: `${AUDIT}/script-inventory.ts`, count: 5_000 }]);
  const text = formatSummary({ result, report: { files: {} }, budgetMinutes: 30, concurrency: '100%' });
  assert.match(text, /`apps\/api\/src\/audit\/script-inventory\.ts`: 5000 mutants would not fit/);
});

test('fit check: files are kept smallest first until the capacity is used', async () => {
  // 5 min x 0.8 x 1 runner x 4 = 16 mutants.
  const counts = new Map([
    ['src/audit/script-inventory.ts', 10],
    ['src/audit/transaction-inventory.ts', 6],
  ]);
  const { spawn, options } = baseRun({
    changedFiles: [`${AUDIT}/script-inventory.ts`, `${AUDIT}/transaction-inventory.ts`],
    budgetMs: 5 * 60_000,
    concurrency: '1',
    countMutants: async () => counts,
  });
  const pending = runMutationChanged(options);
  await new Promise(setImmediate);
  const { args } = spawn.calls[0];
  assert.equal(
    args[args.indexOf('--mutate') + 1],
    'src/audit/script-inventory.ts,src/audit/transaction-inventory.ts',
    '16 of 16: exactly at the capacity still fits',
  );
  spawn.children[0].emit('exit', 0, null);
  await pending;
});

test('fit check: the smallest files go first, so more of them get a score', async () => {
  // withdraw/ files cost double: 10 min x 0.8 x 1 runner x 4 = room for 32, and
  // 6, 8 and 10 cost 12, 16 and 20. Smallest first, 12 + 16 fit; taking the
  // 20 first would leave room for the 12 only.
  const counts = new Map([
    ['src/withdraw/account-closure-payout.ts', 10],
    ['src/withdraw/account-closure-payout.controller.ts', 8],
    ['src/withdraw/account-closure-payout.service.ts', 6],
  ]);
  const { spawn, options } = baseRun({
    changedFiles: [
      `${WITHDRAW}/account-closure-payout.ts`,
      `${WITHDRAW}/account-closure-payout.controller.ts`,
      `${WITHDRAW}/account-closure-payout.service.ts`,
    ],
    budgetMs: 10 * 60_000,
    concurrency: '1',
    countMutants: async () => counts,
  });
  const pending = runMutationChanged(options);
  await new Promise(setImmediate);
  const { args } = spawn.calls[0];
  assert.equal(
    args[args.indexOf('--mutate') + 1],
    'src/withdraw/account-closure-payout.controller.ts,src/withdraw/account-closure-payout.service.ts',
  );
  spawn.children[0].emit('exit', 0, null);
  const result = await pending;
  assert.deepEqual(result.plan.tooBig, [{ file: `${WITHDRAW}/account-closure-payout.ts`, count: 10 }]);
});

test('fit check: when nothing fits, or the changed lines hold no mutant, Stryker does not start', { timeout: 10_000 }, async () => {
  for (const [count, status, pattern] of [
    [5_000, 'too-big', /would not fit/],
    [0, 'no-mutants', /no mutant in the lines to mutate/],
  ]) {
    const { spawn, out, options } = baseRun({
      changedFiles: [`${AUDIT}/script-inventory.ts`],
      budgetMs: 30 * 60_000,
      countMutants: async () => new Map([['src/audit/script-inventory.ts', count]]),
    });
    const result = await runMutationChanged(options);
    assert.equal(spawn.calls.length, 0, status);
    assert.deepEqual([result.code, result.status], [0, status]);
    assert.ok(out.lines.some((line) => pattern.test(line)), out.lines.join('\n'));
    const text = formatSummary({ result, report: null, budgetMinutes: 30, concurrency: '100%' });
    assert.match(text, /Nothing was mutated/);
    assert.match(text, pattern);
  }
});

test('fit check: a count that fails is logged, and the run goes on without the check', async () => {
  const { spawn, out, options } = baseRun({
    changedFiles: [`${AUDIT}/script-inventory.ts`],
    countMutants: async () => {
      throw new Error('instrumenter missing');
    },
  });
  const pending = runMutationChanged(options);
  await new Promise(setImmediate);
  assert.equal(spawn.calls.length, 1);
  assert.ok(out.lines.some((line) => /could not count the mutants: instrumenter missing/.test(line)));
  spawn.children[0].emit('exit', 0, null);
  await pending;
});

test("fit check: the count comes from Stryker's own instrumenter, whole file or ranges", async () => {
  // The same numbers Stryker printed for these files (#6454 Part 1 and Part 2).
  // script-inventory.ts gained three NOT_A_DATABASE_SCRIPT entries in #6767,
  // each one string mutant: 786 then, 789 now.
  const counts = await countMutantsWithStryker(
    [
      { file: 'src/audit/mixed-object-id-collections.ts', ranges: null },
      { file: 'src/audit/script-inventory.ts', ranges: null },
    ],
    { repoRoot: REPO_ROOT },
  );
  assert.equal(counts.get('src/audit/mixed-object-id-collections.ts'), 264);
  assert.equal(counts.get('src/audit/script-inventory.ts'), 789);
  const ranged = await countMutantsWithStryker(
    [{ file: 'src/audit/script-inventory.ts', ranges: [[1, 1]] }],
    { repoRoot: REPO_ROOT },
  );
  assert.ok(ranged.get('src/audit/script-inventory.ts') < 789, 'a range counts fewer mutants');
});

test('fit check: a range counts every mutant wholly inside its lines, up to the end of its last line', async () => {
  // Stryker reads `file:a-b` as line a, column 0 to line b, the end of it. A
  // multi-line mutant that ends on line b must count.
  const file = 'src/audit/script-inventory.ts';
  const whole = (await mutantsWithStryker([{ file, ranges: null }], { repoRoot: REPO_ROOT })).get(file);
  const multiLine = whole.find((m) => m.location.end.line > m.location.start.line && m.location.end.column > 0);
  assert.ok(multiLine, 'the file has a multi-line mutant');
  const [a, b] = [multiLine.location.start.line + 1, multiLine.location.end.line + 1];
  const inside = whole.filter((m) => m.location.start.line >= a - 1 && m.location.end.line <= b - 1);
  assert.ok(inside.includes(multiLine));
  const counts = await countMutantsWithStryker([{ file, ranges: [[a, b]] }], { repoRoot: REPO_ROOT });
  assert.equal(counts.get(file), inside.length);
});

test('changed lines from git: added lines only, renames followed, whatever the repo config says', () => {
  // A throwaway repo with origin/main at the base. diff.renames=false and a
  // three-line default context: the run must still pass -M and -U0 itself.
  const repo = mkdtempSync(path.join(tmpdir(), 'mutation-git-'));
  const git = (...args) => {
    const run = spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim();
  };
  try {
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'test');
    git('config', 'diff.renames', 'false');
    const body = Array.from({ length: 20 }, (_, i) => `export const v${i + 1} = ${i + 1};`);
    mkdirSync(path.join(repo, 'apps/api/src/point'), { recursive: true });
    writeFileSync(path.join(repo, 'apps/api/src/point/old-name.ts'), `${body.join('\n')}\n`);
    writeFileSync(path.join(repo, 'apps/api/src/point/same.ts'), `${body.join('\n')}\n`);
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    // Rename one file and change its line 10; change line 5 of the other.
    git('mv', 'apps/api/src/point/old-name.ts', 'apps/api/src/point/new-name.ts');
    const renamed = [...body];
    renamed[9] = 'export const v10 = 100;';
    writeFileSync(path.join(repo, 'apps/api/src/point/new-name.ts'), `${renamed.join('\n')}\n`);
    const same = [...body];
    same[4] = 'export const v5 = 50;';
    writeFileSync(path.join(repo, 'apps/api/src/point/same.ts'), `${same.join('\n')}\n`);
    git('add', '-A');
    git('commit', '-q', '-m', 'change');
    const lines = changedLinesFromGit(repo);
    assert.deepEqual(lines.get('apps/api/src/point/new-name.ts'), [[10, 10]], 'a rename keeps only its changed line');
    assert.deepEqual(lines.get('apps/api/src/point/same.ts'), [[5, 5]], 'no context lines');
    assert.equal(lines.has('apps/api/src/point/old-name.ts'), false);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

// --- #6454 Part 2 review: specs that break in Stryker's copy (F2) ---

const SANDBOX_TREE = {
  [WITHDRAW]: [
    'withdraw.service.ts',
    'withdraw.service.spec.ts',
    'withdraw.wallet-ledger.spec.ts',
    'withdraw-held-orders.spec.ts',
    'payout-identifier.contract-parity.spec.ts',
    'lonely.ts',
    'lonely.spec.ts',
  ],
  [AUDIT]: ['mixed-object-id-paths.ts', 'mixed-object-id-paths.spec.ts'],
};
const SANDBOX_FILES = {
  [`${WITHDRAW}/withdraw.service.spec.ts`]: "import { WithdrawService } from './withdraw.service';\n",
  // apps/app: one level up from apps/api, which is .stryker-tmp/ in the copy.
  [`${WITHDRAW}/withdraw.wallet-ledger.spec.ts`]:
    "import { WithdrawService } from './withdraw.service';\nimport { rows } from '../../../app/src/api/walletTransactions';\n",
  [`${WITHDRAW}/withdraw-held-orders.spec.ts`]:
    "jest.mock('./withdraw.service');\nconst t = require('../../../app/src/withdraw/payoutDetailCorrection');\n",
  // packages/: two levels up, the repo root in both places, so it resolves.
  [`${WITHDRAW}/payout-identifier.contract-parity.spec.ts`]:
    "import { WithdrawService } from './withdraw.service';\nimport { ids } from '../../../../packages/contracts/src/index';\n",
  [`${WITHDRAW}/lonely.spec.ts`]: "import { lonely } from './lonely';\nimport { x } from '../../../app/src/x';\n",
};

test('sandbox: specs importing outside the copy of apps/api are left out and named', () => {
  const plan = planRun([`${WITHDRAW}/withdraw.service.ts`, `${WITHDRAW}/lonely.ts`], {
    ...fakeListDir(SANDBOX_TREE),
    readFile: fakeReadFile(SANDBOX_FILES),
  });
  assert.deepEqual(plan.mutate, ['src/withdraw/withdraw.service.ts']);
  assert.deepEqual(plan.specs, [
    'src/withdraw/payout-identifier.contract-parity.spec.ts',
    'src/withdraw/withdraw.service.spec.ts',
  ]);
  assert.deepEqual(plan.sandboxBroken, [
    {
      spec: `${WITHDRAW}/lonely.spec.ts`,
      reason: 'import',
      detail: '../../../app/src/x',
    },
    {
      spec: `${WITHDRAW}/withdraw-held-orders.spec.ts`,
      reason: 'import',
      detail: '../../../app/src/withdraw/payoutDetailCorrection',
    },
    {
      spec: `${WITHDRAW}/withdraw.wallet-ledger.spec.ts`,
      reason: 'import',
      detail: '../../../app/src/api/walletTransactions',
    },
  ]);
  assert.deepEqual(plan.noRunnableSpec, [`${WITHDRAW}/lonely.ts`]);
});

test('sandbox: a left-out spec does not take one of the bounded importer places', () => {
  const names = ['hub.ts', 'hub.spec.ts'];
  const files = {};
  for (let i = 0; i < MAX_IMPORTING_SPECS; i += 1) {
    names.push(`flow-${i}.spec.ts`);
    files[`${POINT}/flow-${i}.spec.ts`] = "import { hub } from './hub';\n";
  }
  names.push('aaa-broken.spec.ts');
  files[`${POINT}/aaa-broken.spec.ts`] = "import { hub } from './hub';\nimport '../../../app/src/y';\n";
  const plan = planRun([`${POINT}/hub.ts`], {
    ...fakeListDir({ [POINT]: names }),
    readFile: fakeReadFile(files),
  });
  assert.equal(plan.specs.length, 1 + MAX_IMPORTING_SPECS);
  assert.deepEqual(plan.unpairedImporters, []);
  assert.deepEqual(plan.sandboxBroken.map((entry) => entry.spec), [`${POINT}/aaa-broken.spec.ts`]);
});

test('sandbox: the spec that reads its own location is left out by name', () => {
  const plan = planRun([`${AUDIT}/mixed-object-id-paths.ts`], { ...fakeListDir(SANDBOX_TREE) });
  assert.deepEqual(plan.mutate, []);
  assert.deepEqual(plan.sandboxBroken, [
    { spec: `${AUDIT}/mixed-object-id-paths.spec.ts`, reason: 'own-location', detail: null },
  ]);
  assert.deepEqual(plan.noRunnableSpec, [`${AUDIT}/mixed-object-id-paths.ts`]);
});

test('sandbox: the summary and the log name what was left out, and why', { timeout: 10_000 }, async () => {
  const { spawn, out, options } = baseRun({
    changedFiles: [`${WITHDRAW}/lonely.ts`],
    listDir: fakeListDir(SANDBOX_TREE).listDir,
    readFile: fakeReadFile(SANDBOX_FILES),
  });
  const result = await runMutationChanged(options);
  assert.equal(spawn.calls.length, 0);
  assert.equal(result.status, 'no-specs');
  assert.ok(
    out.lines.some((line) =>
      /lonely\.spec\.ts imports \.\.\/\.\.\/\.\.\/app\/src\/x, which Stryker's copy of apps\/api cannot resolve/.test(line),
    ),
    out.lines.join('\n'),
  );
  const text = formatSummary({ result, report: null, budgetMinutes: 30, concurrency: '100%' });
  assert.match(text, /`apps\/api\/src\/withdraw\/lonely\.ts` has no spec that can run in Stryker's copy/);
  assert.match(text, /`apps\/api\/src\/withdraw\/lonely\.spec\.ts` imports `\.\.\/\.\.\/\.\.\/app\/src\/x`/);
});

test('sandbox: the real in-scope specs left out are the four apps/app importers and the known one', () => {
  // Read from the repo: a new spec that imports apps/app must show up here.
  const left = new Set();
  for (const dir of IN_SCOPE_DIRS.map((d) => d.slice(0, -1))) {
    const names = readdirSync(path.join(REPO_ROOT, dir));
    const plan = planRun(
      names.filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts')).map((name) => `${dir}/${name}`),
      {
        listDir: (d) => readdirSync(path.join(REPO_ROOT, d)),
        readFile: (file) => readFileSync(path.join(REPO_ROOT, file), 'utf8'),
      },
    );
    for (const entry of plan.sandboxBroken) left.add(entry.spec);
  }
  assert.deepEqual([...left].sort(), [
    'apps/api/src/audit/mixed-object-id-paths.spec.ts',
    'apps/api/src/withdraw/member-withdraw.contract.spec.ts',
    'apps/api/src/withdraw/withdraw-held-orders.spec.ts',
    'apps/api/src/withdraw/withdraw-list-check-held-pending.spec.ts',
    'apps/api/src/withdraw/withdraw.wallet-ledger.spec.ts',
  ]);
});
