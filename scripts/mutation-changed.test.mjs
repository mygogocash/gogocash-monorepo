// Tests for scripts/mutation-changed.mjs, the changed-files mutation run (#6454).
// Run: node --test scripts/mutation-changed.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  EXIT_OVER_BUDGET,
  incrementalFileFor,
  MAX_IMPORTING_SPECS,
  SPEC_FILES_ENV,
  isInScope,
  parseArgs,
  planRun,
  runMutationChanged,
  specsOwnedBy,
  strykerInItsOwnGroup,
} from './mutation-changed.mjs';
import {
  buildStrykerConfig,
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
  assert.deepEqual(parseArgs([]), { budgetMinutes: 40, files: null, concurrency: '50%' });
  assert.equal(parseArgs(['--budget-minutes', '5']).budgetMinutes, 5);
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

// ── The API image must not carry Stryker (#6454 review) ─────────────────────
// apps/api/Dockerfile installs with --include=dev and copies node_modules into
// the runtime image, which Trivy scans before a promote. Every package that only
// Stryker needs is deleted in the build stage. The list there is checked here
// against the lockfile, so a Stryker bump that adds or drops a package fails.

const STRYKER_ROOTS = ['@stryker-mutator/core', '@stryker-mutator/jest-runner'];

/** Node's lookup over lockfile paths: own node_modules, each ancestor's, then the root. */
function resolveInLock(lock, fromPath, name) {
  let base = fromPath;
  for (;;) {
    const candidate = base ? `${base}/node_modules/${name}` : `node_modules/${name}`;
    if (lock[candidate]) return candidate;
    if (!base) return null;
    const at = base.lastIndexOf('/node_modules/');
    base = at === -1 ? '' : base.slice(0, at);
  }
}

/** Every lockfile path reachable from the starting paths (dependencies, optional and peer). */
function reachable(lock, starts, { skipRootDeps = new Set() } = {}) {
  const seen = new Set();
  const queue = [...starts];
  while (queue.length > 0) {
    let current = queue.shift();
    if (seen.has(current)) continue;
    seen.add(current);
    let meta = lock[current];
    if (meta?.link) {
      current = meta.resolved;
      meta = lock[current];
      if (!seen.has(current)) seen.add(current);
    }
    if (!meta) continue;
    const isProject = !current.startsWith('node_modules/') && !current.includes('/node_modules/');
    const names = new Set([
      ...Object.keys(meta.dependencies ?? {}),
      ...Object.keys(meta.optionalDependencies ?? {}),
      ...Object.keys(meta.peerDependencies ?? {}),
      ...(isProject ? Object.keys(meta.devDependencies ?? {}) : []),
    ]);
    for (const name of names) {
      if (current === '' && skipRootDeps.has(name)) continue;
      const resolved = resolveInLock(lock, current, name);
      if (resolved && !seen.has(resolved)) queue.push(resolved);
    }
  }
  return seen;
}

/** The node_modules folders that hold only what Stryker needs, as the Dockerfile names them. */
function strykerOnlyFolders(lock) {
  const projects = Object.keys(lock).filter(
    (key) => !key.startsWith('node_modules/') && !key.includes('/node_modules/'),
  );
  const others = reachable(lock, projects, { skipRootDeps: new Set(STRYKER_ROOTS) });
  const stryker = reachable(
    lock,
    STRYKER_ROOTS.map((name) => `node_modules/${name}`),
  );
  const only = [...stryker].filter((key) => !others.has(key));
  const outside = only.filter((key) => !key.startsWith('node_modules/'));
  assert.deepEqual(outside, [], 'a Stryker-only package outside the root node_modules');
  const folderOf = (key) => /^node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(key)[1];
  const folders = new Set(only.map(folderOf));
  for (const key of only) {
    assert.ok(folders.has(folderOf(key)), key);
  }
  // A nested package is gone with its folder; it must not sit inside a shared one.
  for (const key of [...stryker]) {
    if (!others.has(key)) continue;
    assert.ok(!folders.has(folderOf(key)), `${key} is shared but its folder would be deleted`);
  }
  // A scope whose every top-level package is Stryker-only is deleted whole.
  const scopes = new Map();
  for (const key of Object.keys(lock)) {
    const match = /^node_modules\/(@[^/]+)\/[^/]+$/.exec(key);
    if (!match) continue;
    const list = scopes.get(match[1]) ?? [];
    list.push(folderOf(key));
    scopes.set(match[1], list);
  }
  const result = new Set();
  for (const folder of folders) {
    const scope = folder.startsWith('@') ? folder.split('/')[0] : null;
    if (scope && scopes.get(scope).every((name) => folders.has(name))) result.add(scope);
    else result.add(folder);
  }
  return [...result].sort();
}

/** The folders the Dockerfile's Stryker prune deletes. */
function prunedByDockerfile(dockerfile) {
  const joined = dockerfile.replace(/\\\n/g, ' ');
  const run = joined
    .split('\n')
    .find((line) => /^RUN rm -rf /.test(line) && line.includes('/app/node_modules/@stryker-mutator'));
  assert.ok(run, 'apps/api/Dockerfile has no RUN rm -rf line for @stryker-mutator');
  return [...run.matchAll(/\/app\/node_modules\/(\S+)/g)].map((m) => m[1]).sort();
}

test('the API image drops every package that only Stryker needs, and nothing else', () => {
  const lock = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8')).packages;
  const expected = strykerOnlyFolders(lock);
  assert.ok(expected.includes('@stryker-mutator'));
  assert.ok(expected.length > 10, 'the walk must find the Stryker subtree');
  const dockerfile = readFileSync(path.join(REPO_ROOT, 'apps', 'api', 'Dockerfile'), 'utf8');
  assert.deepEqual(prunedByDockerfile(dockerfile), expected);
});

test('the Stryker prune runs in the build stage, which the runtime copies from', () => {
  // A runtime-stage delete is lost on Railway (whiteouts dropped, #3872); the
  // build stage is pruned before `COPY --from=build /app/node_modules`.
  const dockerfile = readFileSync(path.join(REPO_ROOT, 'apps', 'api', 'Dockerfile'), 'utf8');
  const prune = dockerfile.indexOf('/app/node_modules/@stryker-mutator');
  const runtimeStage = dockerfile.indexOf('# ── Stage 2');
  const build = dockerfile.indexOf('RUN npm run build -w gogocash-api');
  assert.ok(prune > build, 'after the build, which needs nothing from Stryker');
  assert.ok(prune < runtimeStage, 'in the build stage');
});
