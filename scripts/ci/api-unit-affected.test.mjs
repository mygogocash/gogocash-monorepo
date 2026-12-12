// scripts/ci/api-unit-affected.mjs: which apps/api unit specs a pull
// request's api test shards run. Node built-ins only, on this checkout's tree.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { FULL_SHARE, MAX_JEST_ARG_BYTES, PIPELINE, SHARDS, jestArgs, main, parseNameStatusZ, planUnitSpecs, readPlan } from './api-unit-affected.mjs';
import { apiSpecFiles, planErrors } from './api-test-shards.mjs';
import { apiGraph, moduleFileLookup } from './mongo-specs.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const apiDir = join(repoRoot, 'apps/api');
const specs = apiSpecFiles(repoRoot);
const graph = apiGraph(apiDir);
const hasModuleFile = moduleFileLookup(apiDir);
const plan = (event, changed) => planUnitSpecs({ event, changed, repoRoot, specs, graph, hasModuleFile });
const modified = (...files) => files.map((file) => ({ status: 'M', file }));
const read = (file) => readFileSync(join(repoRoot, file), 'utf8');

test('a push, a schedule or a manual run takes every spec', () => {
  for (const event of ['push', 'schedule', 'workflow_dispatch', '']) {
    const result = plan(event, modified('apps/api/src/common/register-api-body-parsers.ts'));
    assert.equal(result.scope, 'full', event);
    assert.deepEqual(result.specs, []);
    assert.equal(result.total, specs.length);
  }
});

test('a pull request whose affected paths would not fit in one shell command takes every spec', () => {
  const change = modified('apps/api/src/common/register-api-body-parsers.ts');
  const affected = plan('pull_request', change);
  assert.equal(affected.scope, 'affected', affected.reason);
  // A checkout path long enough that the same specs' absolute paths pass the cap.
  const longRoot = `/${'x'.repeat(Math.ceil(MAX_JEST_ARG_BYTES / affected.specs.length))}`;
  assert.ok(jestArgs(affected, longRoot).join(' ').length > MAX_JEST_ARG_BYTES);
  const result = planUnitSpecs({ event: 'pull_request', changed: change, repoRoot: longRoot, specs, graph, hasModuleFile });
  assert.equal(result.scope, 'full');
  assert.deepEqual(result.specs, []);
  assert.match(result.reason, /too many paths for one command/);
  // The cap stays under Linux's 128 KiB limit on one argument.
  assert.ok(MAX_JEST_ARG_BYTES < 128 * 1024);
});

test('the path cap counts UTF-8 bytes, so a checkout path in Thai is measured in full', () => {
  const change = modified('apps/api/src/common/register-api-body-parsers.ts');
  const affected = plan('pull_request', change);
  // Thai letters are 3 bytes each: under the cap in UTF-16 units, over it in bytes.
  const perSpec = Math.ceil(MAX_JEST_ARG_BYTES / affected.specs.length / 2);
  const thaiRoot = `/${'ก'.repeat(perSpec)}`;
  const joined = jestArgs(affected, thaiRoot).join(' ');
  assert.ok(joined.length <= MAX_JEST_ARG_BYTES, `${joined.length} units`);
  assert.ok(Buffer.byteLength(joined, 'utf8') > MAX_JEST_ARG_BYTES);
  const result = planUnitSpecs({ event: 'pull_request', changed: change, repoRoot: thaiRoot, specs, graph, hasModuleFile });
  assert.equal(result.scope, 'full');
});

test('a pull request whose change cannot be read takes every spec', () => {
  assert.equal(plan('pull_request', null).scope, 'full');
});

test('a pull request that changes one source file runs that module folder and its importers, not the whole suite', () => {
  const result = plan('pull_request', modified('apps/api/src/common/register-api-body-parsers.ts'));
  assert.equal(result.scope, 'affected', result.reason);
  assert.ok(result.specs.includes('src/common/register-api-body-parsers.spec.ts'), 'the file\'s own spec');
  // An importer outside the module folder: this spec imports ../../common/register-api-body-parsers.
  assert.match(read('apps/api/src/email/resend-webhook/resend-webhook.http.spec.ts'), /from '\.\.\/\.\.\/common\/register-api-body-parsers'/);
  assert.ok(result.specs.includes('src/email/resend-webhook/resend-webhook.http.spec.ts'), 'a spec that imports the changed file');
  assert.ok(result.specs.length >= SHARDS && result.specs.length < specs.length * FULL_SHARE, `${result.specs.length} of ${specs.length}`);
  assert.ok(result.specs.every((spec) => spec.startsWith('src/') && spec.endsWith('.spec.ts')));
  assert.equal(new Set(result.specs).size, result.specs.length, 'no spec twice');
  assert.match(result.reason, new RegExp(`^${result.specs.length} of ${specs.length} specs are affected$`));
});

test('a changed spec runs, and a change outside apps/api that nothing names runs no extra spec', () => {
  const alone = plan('pull_request', modified('apps/api/src/common/register-api-body-parsers.spec.ts'));
  const withDocs = plan('pull_request', modified('apps/api/src/common/register-api-body-parsers.spec.ts', 'docs/some-note-nobody-reads.md'));
  assert.equal(alone.scope, 'affected');
  assert.ok(alone.specs.includes('src/common/register-api-body-parsers.spec.ts'));
  assert.deepEqual(withDocs.specs, alone.specs);
});

test('a deletion or rename under apps/api takes every spec: a spec that still imports the old path has no edge', () => {
  for (const status of ['D', 'R100']) {
    const result = plan('pull_request', [{ status, file: 'apps/api/src/common/register-api-body-parsers.ts' }]);
    assert.equal(result.scope, 'full', status);
    assert.match(result.reason, /is deleted or renamed$/);
  }
  // A deletion outside apps/api does not.
  assert.equal(plan('pull_request', [{ status: 'D', file: 'docs/gone.md' }, ...modified('apps/api/src/common/register-api-body-parsers.ts')]).scope, 'affected');
});

test('the api test pipeline, the install files, apps/api outside src and test, and a jest-loaded file take every spec', () => {
  for (const file of [
    ...PIPELINE,
    'package-lock.json',
    'package.json',
    'apps/api/package.json',
    'apps/api/.swcrc',
    'apps/api/tsconfig.json',
    'apps/api/src/test-support/neutralize-dotenv.ts',
  ]) {
    const result = plan('pull_request', modified('apps/api/src/common/register-api-body-parsers.ts', file));
    assert.equal(result.scope, 'full', file);
    assert.match(result.reason, new RegExp(file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), file);
  }
});

test('a change that reaches half the specs or more takes every spec, and so does one that reaches fewer than the shards', () => {
  const half = Math.ceil(specs.length * FULL_SHARE);
  const many = specs.slice(0, half).map((spec) => `apps/api/src/${spec}`);
  const wide = plan('pull_request', modified(...many));
  assert.equal(wide.scope, 'full');
  assert.match(wide.reason, /specs are affected, at least 50%$/);
  // Two spec files changed in a folder with only them: fewer specs than shards.
  const few = planUnitSpecs({
    event: 'pull_request',
    changed: modified('apps/api/src/zz/one.spec.ts', 'apps/api/src/zz/two.spec.ts'),
    repoRoot,
    specs: ['zz/one.spec.ts', 'zz/two.spec.ts', ...Array.from({ length: 10 }, (_, i) => `yy/s${i}.spec.ts`)],
    graph: { dependents: new Map(), imports: new Map(), folders: new Map(), paths: new Map() },
    hasModuleFile: () => false,
  });
  assert.equal(few.scope, 'full');
  assert.match(few.reason, /fewer than the 3 shards$/);
});

test('jest-args: nothing for a full plan; --runTestsByPath and absolute paths for an affected one', () => {
  assert.deepEqual(jestArgs({ scope: 'full', specs: [] }, '/repo'), []);
  assert.deepEqual(jestArgs({ scope: 'affected', specs: ['src/a.spec.ts', 'src/b/c.spec.ts', 'src/d.spec.ts'] }, '/repo'), [
    '--runTestsByPath',
    '/repo/apps/api/src/a.spec.ts',
    '/repo/apps/api/src/b/c.spec.ts',
    '/repo/apps/api/src/d.spec.ts',
  ]);
});

test('a plan file is refused unless its scope and paths are ones a shard can run safely', () => {
  const dir = mkdtempSync(join(tmpdir(), 'api-unit-plan-'));
  try {
    const file = join(dir, 'plan.json');
    const check = (value) => {
      writeFileSync(file, JSON.stringify(value));
      return () => readPlan(file);
    };
    const three = ['src/a.spec.ts', 'src/b.spec.ts', 'src/c.spec.ts'];
    assert.doesNotThrow(check({ scope: 'full', specs: [] }));
    assert.doesNotThrow(check({ scope: 'affected', specs: three }));
    assert.throws(check({ scope: 'some', specs: [] }), /not full or affected/);
    assert.throws(check({ scope: 'full', specs: three }), /a full plan lists no specs/);
    assert.throws(check({ scope: 'affected', specs: three.slice(0, 2) }), /at least 3 specs/);
    for (const bad of ['src/../../etc/x.spec.ts', 'test/a.spec.ts', 'src/a.ts', 'src/a b.spec.ts', 'src/$(x).spec.ts', '--all']) {
      assert.throws(check({ scope: 'affected', specs: [...three, bad] }), /not a plain apps\/api\/src spec file/, bad);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the join\'s plan check: a full plan lists nothing, an affected plan is exactly jest\'s list', () => {
  assert.deepEqual(planErrors({ scope: 'full', specs: [] }, ['a.spec.ts']), []);
  assert.deepEqual(planErrors({ scope: 'full', specs: ['src/a.spec.ts'] }, ['a.spec.ts']), ['a full plan must list no specs']);
  assert.deepEqual(planErrors({ scope: 'some' }, []), ['the plan\'s scope "some" is not full or affected']);
  // A plan file holding JSON null fails the check too; the join runs it on any value that parsed.
  assert.deepEqual(planErrors(null, ['a.spec.ts']), ['the plan\'s scope "undefined" is not full or affected']);
  assert.match(read('scripts/ci/api-test-shards.mjs'), /if \(plan !== undefined\) errors\.push\(\.\.\.planErrors\(plan, listed\)\);/);
  assert.deepEqual(planErrors({ scope: 'affected', specs: ['src/a.spec.ts', 'src/b.spec.ts'] }, ['a.spec.ts', 'b.spec.ts']), []);
  assert.deepEqual(planErrors({ scope: 'affected', specs: ['src/a.spec.ts', 'src/c.spec.ts'] }, ['a.spec.ts', 'b.spec.ts']), [
    'the plan picks c.spec.ts, but jest does not list it',
    'jest lists b.spec.ts, but the plan does not pick it',
  ]);
});

test('plan writes the file, the step output and the job summary; jest-args prints one argument a line', () => {
  const dir = mkdtempSync(join(tmpdir(), 'api-unit-main-'));
  try {
    const out = join(dir, 'plan.json');
    const output = join(dir, 'output');
    const summary = join(dir, 'summary');
    writeFileSync(output, '');
    writeFileSync(summary, '');
    const lines = [];
    const env = { GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary };
    assert.equal(main(['plan', '--event', 'push', '--out', out], { repoRoot, env, log: (line) => lines.push(line) }), 0);
    assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')), { scope: 'full', reason: 'a push run takes every spec', total: specs.length, specs: [] });
    assert.equal(readFileSync(output, 'utf8'), 'scope=full\n');
    assert.match(readFileSync(summary, 'utf8'), /^### api · tests scope: full\n\na push run takes every spec\.\n/);
    assert.deepEqual(lines, ['api unit specs: full (a push run takes every spec)']);

    writeFileSync(out, JSON.stringify({ scope: 'affected', specs: ['src/a.spec.ts', 'src/b.spec.ts', 'src/c.spec.ts'] }));
    const args = [];
    assert.equal(main(['jest-args', '--plan', out], { repoRoot, env: {}, log: (line) => args.push(line) }), 0);
    assert.deepEqual(args, ['--runTestsByPath', ...['a', 'b', 'c'].map((name) => join(repoRoot, `apps/api/src/${name}.spec.ts`))]);
    assert.throws(() => main(['plan', '--event', 'push'], { repoRoot, env: {} }), /plan needs --out/);
    assert.throws(() => main(['other'], { repoRoot, env: {} }), /unknown command/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the change reader keeps every path as git stores it, a Thai name or a tab included', () => {
  const thai = 'apps/api/src/catalog/fixtures/\u0e44\u0e17\u0e22.json';
  assert.deepEqual(parseNameStatusZ(`D\0${thai}\0M\0apps/api/src/a\tb.ts\0`), [
    { status: 'D', file: thai },
    { status: 'M', file: 'apps/api/src/a\tb.ts' },
  ]);
  assert.deepEqual(parseNameStatusZ(''), []);
  assert.throws(() => parseNameStatusZ('M\0'), /odd number of fields/);
  // So a deleted Thai-named file under apps/api takes every spec.
  const result = plan('pull_request', [...parseNameStatusZ(`D\0${thai}\0`), ...modified('apps/api/src/common/register-api-body-parsers.ts')]);
  assert.equal(result.scope, 'full');
  assert.match(result.reason, /is deleted or renamed$/);
});
