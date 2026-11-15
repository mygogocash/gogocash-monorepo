// Tests for scripts/mutation-changed.mjs, the changed-files mutation run (#6454).
// Run: node --test scripts/mutation-changed.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  EXIT_OVER_BUDGET,
  INCREMENTAL_FILE,
  SPEC_FILES_ENV,
  isInScope,
  parseArgs,
  planRun,
  runMutationChanged,
  specsOwnedBy,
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
  assert.equal(args[args.indexOf('--incrementalFile') + 1], INCREMENTAL_FILE);
  assert.deepEqual(JSON.parse(env[SPEC_FILES_ENV]), ['src/audit/script-inventory.spec.ts']);
  spawn.children[0].emit('exit', 0, null);
  const result = await pending;
  assert.deepEqual([result.code, result.status], [0, 'done']);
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

test('arguments: budget minutes, named files, refusals', () => {
  assert.deepEqual(parseArgs([]), { budgetMinutes: 20, files: null });
  assert.deepEqual(parseArgs(['--budget-minutes', '5']), { budgetMinutes: 5, files: null });
  assert.deepEqual(parseArgs(['--files', `${AUDIT}/a.ts, ${AUDIT}/b.ts,`]), {
    budgetMinutes: 20,
    files: [`${AUDIT}/a.ts`, `${AUDIT}/b.ts`],
  });
  for (const bad of [
    ['--budget-minutes'],
    ['--budget-minutes', '0'],
    ['--budget-minutes', 'ten'],
    ['--files'],
    ['--force'],
  ]) {
    assert.throws(() => parseArgs(bad), /mutation-changed/, bad.join(' '));
  }
});

test('the sandbox and the incremental file live in git-ignored folders', () => {
  const config = buildStrykerConfig({ specFiles: [] });
  const apiDir = path.join(REPO_ROOT, 'apps', 'api');
  for (const target of [
    path.join(path.resolve(apiDir, config.tempDirName), 'sandbox-x', 'src', 'a.ts'),
    path.resolve(apiDir, INCREMENTAL_FILE),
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
