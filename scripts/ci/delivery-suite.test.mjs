import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { deliverySegments, parseShard, SCRIPT_NAME } from './delivery-suite.mjs';

test('deliverySegments keeps every node --test run and its files, in order', () => {
  assert.deepEqual(
    deliverySegments('node --test scripts/a.test.mjs scripts/b.test.mjs && node --test scripts/c.test.mjs'),
    [['scripts/a.test.mjs', 'scripts/b.test.mjs'], ['scripts/c.test.mjs']],
  );
});

test('deliverySegments refuses a part that is not node --test over test files', () => {
  assert.throws(() => deliverySegments(''), /missing or empty/);
  assert.throws(() => deliverySegments('node --test'), /expected "node --test <files>"/);
  assert.throws(() => deliverySegments('node --test a.test.mjs && bash x.sh'), /expected "node --test <files>"/);
  assert.throws(() => deliverySegments('node --test --test-concurrency=2 a.test.mjs'), /is not a test file/);
  assert.throws(() => deliverySegments('node --test a.mjs'), /is not a test file/);
});

test('the real delivery suite parses, so both CI shards run it', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const segments = deliverySegments(pkg.scripts[SCRIPT_NAME]);
  assert.ok(segments.flat().length >= 20, 'expected the delivery suite to cover many scripts');
});

test('parseShard takes index/total and refuses anything else', () => {
  assert.deepEqual(parseShard('1/2'), { index: 1, total: 2 });
  assert.deepEqual(parseShard('2/2'), { index: 2, total: 2 });
  for (const bad of [undefined, '', '0/2', '3/2', '1', '1/0', 'a/b', '1/2/3']) {
    assert.throws(() => parseShard(bad), /--shard must be/, String(bad));
  }
});

test('the runner\'s two shards together run every file of every node --test part exactly once', () => {
  // The fixture root has its own package.json, so this runs
  // delivery-suite.mjs itself: its parsing, its option order and its loop
  // over the && parts.
  const dir = mkdtempSync(join(tmpdir(), 'delivery-suite-'));
  for (let i = 1; i <= 5; i += 1) {
    writeFileSync(join(dir, `f${i}.test.mjs`), `import test from 'node:test';\ntest('file ${i}', () => {});\n`);
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    scripts: { [SCRIPT_NAME]: 'node --test f1.test.mjs f2.test.mjs f3.test.mjs && node --test f4.test.mjs f5.test.mjs' },
  }));
  // A child of a node --test run inherits NODE_TEST_CONTEXT and reports to the
  // parent instead of printing, so the child gets an env without it.
  const env = { ...process.env, DELIVERY_SUITE_ROOT: dir };
  delete env.NODE_TEST_CONTEXT;
  const runner = fileURLToPath(new URL('./delivery-suite.mjs', import.meta.url));
  const ran = [];
  for (const shard of ['1/2', '2/2']) {
    const run = spawnSync(process.execPath, [runner, '--shard', shard], { encoding: 'utf8', env });
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    // Node 23 and later print the spec format when stdout is not a TTY too;
    // older versions print TAP. Read either.
    ran.push(...[...run.stdout.matchAll(/^(?:ok \d+ - |\u2714 )(file \d+)\b/gm)].map((m) => m[1]));
  }
  assert.deepEqual(ran.sort(), ['file 1', 'file 2', 'file 3', 'file 4', 'file 5']);
});

test('the runner fails when a shard fails', () => {
  const dir = mkdtempSync(join(tmpdir(), 'delivery-suite-fail-'));
  writeFileSync(join(dir, 'f1.test.mjs'), "import test from 'node:test';\ntest('fails', () => { throw new Error('boom'); });\n");
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { [SCRIPT_NAME]: 'node --test f1.test.mjs' } }));
  const env = { ...process.env, DELIVERY_SUITE_ROOT: dir };
  delete env.NODE_TEST_CONTEXT;
  const runner = fileURLToPath(new URL('./delivery-suite.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [runner, '--shard', '1/1'], { encoding: 'utf8', env });
  assert.notEqual(run.status, 0);
});
