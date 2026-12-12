import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

test('the two shards together run every test file exactly once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'delivery-suite-'));
  const files = [];
  for (let i = 1; i <= 5; i += 1) {
    const file = join(dir, `f${i}.test.mjs`);
    writeFileSync(file, `import test from 'node:test';\ntest('file ${i}', () => {});\n`);
    files.push(file);
  }
  // A child of a node --test run inherits NODE_TEST_CONTEXT and reports to the
  // parent instead of printing, so the child gets an env without it. Node 23
  // and later print the spec format by default, so the child asks for TAP.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const ran = [];
  for (const shard of ['1/2', '2/2']) {
    const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', `--test-shard=${shard}`, ...files], { encoding: 'utf8', env });
    assert.equal(run.status, 0, run.stderr);
    ran.push(...[...run.stdout.matchAll(/^ok \d+ - (file \d+)$/gm)].map((m) => m[1]));
  }
  assert.deepEqual(ran.sort(), ['file 1', 'file 2', 'file 3', 'file 4', 'file 5']);
});
