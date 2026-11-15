/**
 * Tests for scripts/lint-model-injection.mjs (#6395 Part 1): in a module that
 * has moved behind the data-access layer, only its `.mongo.adapter.ts` files
 * may reach MongoDB.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { EXCEPTIONS, MODULES_BEHIND_THE_LAYER, findViolations } from './lint-model-injection.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, 'lint-model-injection.mjs');

function fixture(files) {
  const root = mkdtempSync(path.join(tmpdir(), 'lint-model-injection-'));
  for (const [rel, text] of Object.entries(files)) {
    const full = path.join(root, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
  return root;
}

const SERVICE_WITH_MODEL = `import { InjectModel } from '@nestjs/mongoose';
export class WidgetService {
  constructor(@InjectModel(Widget.name) private readonly model: Model<Widget>) {}
}
`;

test('a model injected outside an adapter in a listed module is refused, with its line', () => {
  const root = fixture({ 'widget/widget.service.ts': SERVICE_WITH_MODEL });
  try {
    assert.deepEqual(findViolations({ srcRoot: root, modules: ['widget'] }), [
      { file: 'widget/widget.service.ts', line: 3, token: '@InjectModel(' },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('every way to reach MongoDB is caught: connection and model tokens too', () => {
  const root = fixture({
    'widget/a.service.ts': 'constructor(@InjectConnection() c: Connection) {}\n',
    'widget/b.module.ts': 'providers: [{ provide: getModelToken(Widget.name), useValue: {} }]\n',
    'widget/c.provider.ts': 'inject: [getConnectionToken()]\n',
  });
  try {
    const tokens = findViolations({ srcRoot: root, modules: ['widget'] }).map((f) => f.token).sort();
    assert.deepEqual(tokens, ['@InjectConnection(', 'getConnectionToken(', 'getModelToken(']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an adapter, a test file and a comment are allowed', () => {
  const root = fixture({
    'widget/widget.mongo.adapter.ts': SERVICE_WITH_MODEL,
    'widget/widget.service.spec.ts': SERVICE_WITH_MODEL,
    'widget/nested/widget.mongo.adapter.ts': SERVICE_WITH_MODEL,
    'widget/widget.service.ts': '// was @InjectModel(Widget.name) before the move\n/* getModelToken( */\nexport class WidgetService {}\n',
  });
  try {
    assert.deepEqual(findViolations({ srcRoot: root, modules: ['widget'] }), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a module that is not listed is not checked', () => {
  const root = fixture({ 'other/other.service.ts': SERVICE_WITH_MODEL });
  try {
    assert.deepEqual(findViolations({ srcRoot: root, modules: [] }), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a named exception excuses that file and that call only', () => {
  const root = fixture({
    'ads/ads.service.ts': [
      'export class AdsService {',
      '  constructor(',
      '    @InjectModel(Point.name) private readonly points: Model<Point>,',
      '    @InjectModel(RewardedAdPermit.name) private readonly permits: Model<Permit>,',
      '  ) {}',
      '}',
      'const t = getModelToken(Point.name);',
      '',
    ].join('\n'),
    'ads/other.service.ts': SERVICE_WITH_MODEL,
  });
  try {
    const found = findViolations({
      srcRoot: root,
      modules: ['ads'],
      exceptions: [{ file: 'ads/ads.service.ts', call: '@InjectModel(Point.name)', ticket: '#6403', why: 'test' }],
    });
    assert.deepEqual(
      found.map((f) => `${f.file}:${f.line}:${f.token}`).sort(),
      ['ads/ads.service.ts:4:@InjectModel(', 'ads/ads.service.ts:7:getModelToken(', 'ads/other.service.ts:3:@InjectModel('],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a listed module whose folder is missing is a finding, not a pass', () => {
  const root = fixture({ 'present/x.ts': '' });
  try {
    assert.deepEqual(findViolations({ srcRoot: root, modules: ['gone'] }), [
      { file: 'gone', line: 0, token: 'missing module folder' },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the command line exits 1 with one line per finding, and 0 when clean', () => {
  const root = fixture({ 'widget/widget.service.ts': SERVICE_WITH_MODEL, 'clean/clean.service.ts': 'export {}\n' });
  try {
    const bad = spawnSync(process.execPath, [script, '--root', root, '--module', 'widget'], { encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.equal(
      bad.stderr.trim(),
      'lint-model-injection: widget/widget.service.ts:3 uses @InjectModel( outside a .mongo.adapter.ts file',
    );
    const good = spawnSync(process.execPath, [script, '--root', root, '--module', 'clean'], { encoding: 'utf8' });
    assert.equal(good.status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the repository passes with its own list, and every exception names a ticket', () => {
  const run = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  for (const mod of MODULES_BEHIND_THE_LAYER) assert.match(mod, /^[a-z0-9-]+$/);
  for (const e of EXCEPTIONS) {
    assert.match(e.ticket, /^#\d+$/);
    assert.ok(e.why && e.file && e.call);
  }
});

test('an exception that no longer matches anything is a finding', () => {
  const root = fixture({ 'ads/ads.service.ts': 'export class AdsService {}\n' });
  try {
    assert.deepEqual(
      findViolations({
        srcRoot: root,
        modules: ['ads'],
        exceptions: [{ file: 'ads/ads.service.ts', call: '@InjectModel(Point.name)', ticket: '#6403', why: 'test' }],
      }),
      [{ file: 'ads/ads.service.ts', line: 0, token: 'unused exception @InjectModel(Point.name)' }],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a /* or // inside a string or a comment does not hide the code after it', () => {
  const root = fixture({
    'widget/a.service.ts': [
      '// GET /countries/*',
      "const ACCEPT = 'image/*';",
      "const URL = 'http://x'; const t = getModelToken(Widget.name);",
      'export class A {',
      '  constructor(@InjectModel(Widget.name) private readonly m: Model<Widget>) {}',
      '}',
      '/** a JSDoc that ends here */',
      '',
    ].join('\n'),
  });
  try {
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ['widget'] }).map((f) => `${f.line}:${f.token}`),
      ['3:getModelToken(', '5:@InjectModel('],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a token inside a string or template literal is not a call', () => {
  const root = fixture({
    'widget/a.service.ts': "const help = 'use @InjectModel( only in adapters';\nconst t = `getModelToken(${x})`;\n",
  });
  try {
    assert.deepEqual(findViolations({ srcRoot: root, modules: ['widget'] }), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('.tsx, .js, .mts and .cts files are scanned; .d.ts and adapters in any of them are not', () => {
  const root = fixture({
    'widget/a.tsx': SERVICE_WITH_MODEL,
    'widget/b.js': SERVICE_WITH_MODEL,
    'widget/c.mts': SERVICE_WITH_MODEL,
    'widget/d.cts': SERVICE_WITH_MODEL,
    'widget/e.d.ts': 'export declare const x: typeof getModelToken;\n',
    'widget/f.mongo.adapter.js': SERVICE_WITH_MODEL,
    'widget/g.spec.tsx': SERVICE_WITH_MODEL,
  });
  try {
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ['widget'] }).map((f) => f.file).sort(),
      ['widget/a.tsx', 'widget/b.js', 'widget/c.mts', 'widget/d.cts'],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a regular expression cannot hide a call (the legal-documents case)', () => {
  const root = fixture({
    'widget/a.service.ts': [
      'const FENCE = /^\\s*(?:```|~~~)/mu;',
      "const TRAIL = /\\/*$/;",
      "const QUOTE = /'/;",
      'const URL = /^https?:\\/\\//;',
      'export class A {',
      '  constructor(@InjectModel(Widget.name) private readonly m: Model<Widget>) {}',
      '}',
      '/** a JSDoc */',
      '',
    ].join('\n'),
  });
  try {
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ['widget'] }).map((f) => `${f.line}:${f.token}`),
      ['6:@InjectModel('],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an alias, a namespace member, a bare call and a split decorator are calls', () => {
  const root = fixture({
    'widget/a.service.ts': [
      "import { InjectModel as IM, getModelToken as gmt } from '@nestjs/mongoose';",
      "import * as nm from '@nestjs/mongoose';",
      'export class A {',
      '  constructor(',
      '    @IM(Widget.name) private readonly a: Model<Widget>,',
      '    @nm.InjectConnection() private readonly c: Connection,',
      '    @InjectModel (',
      '      Other.name,',
      '    ) private readonly b: Model<Other>,',
      '  ) {}',
      '}',
      'const t = gmt(Widget.name);',
      'const d = InjectModel(Widget.name);',
      '',
    ].join('\n'),
  });
  try {
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ['widget'] }).map((f) => `${f.line}:${f.token}`),
      ['5:@InjectModel(', '6:@InjectConnection(', '7:@InjectModel(', '12:getModelToken(', '13:InjectModel('],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('one exception excuses one call, not every copy of it', () => {
  const root = fixture({
    'ads/ads.service.ts': 'const a = getModelToken(Point.name);\nconst b = getModelToken(Point.name);\n',
  });
  try {
    assert.deepEqual(
      findViolations({
        srcRoot: root,
        modules: ['ads'],
        exceptions: [{ file: 'ads/ads.service.ts', call: 'getModelToken(Point.name)', ticket: '#6403', why: 'test' }],
      }).map((f) => `${f.line}:${f.token}`),
      ['2:getModelToken('],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('nested folders are scanned', () => {
  const root = fixture({ 'widget/deep/er/x.service.ts': SERVICE_WITH_MODEL });
  try {
    assert.equal(findViolations({ srcRoot: root, modules: ['widget'] }).length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('only the .mongo.adapter suffix and real test files are exempt', () => {
  const root = fixture({
    'widget/widget.adapter.ts': SERVICE_WITH_MODEL,
    'widget/latest-widget.service.ts': SERVICE_WITH_MODEL,
    'widget/mongo.helpers.ts': SERVICE_WITH_MODEL,
  });
  try {
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ['widget'] }).map((f) => f.file).sort(),
      ['widget/latest-widget.service.ts', 'widget/mongo.helpers.ts', 'widget/widget.adapter.ts'],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
