// Tests for scripts/perf-budgets.mjs, the size check of #3359. Zero npm deps:
// every fixture is a throwaway export or .next folder written here.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  evaluateBudgets,
  fileSizes,
  formatTable,
  measureAdmin,
  measureWeb,
  stripSourceMapComments,
  validateBudgets,
} from './perf-budgets.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(repoRoot, 'scripts/perf-budgets.mjs');

/** Text that does not compress much, so sizes stay far apart in assertions. */
function noise(bytes, seed = 1) {
  let x = seed;
  let out = '';
  while (out.length < bytes) {
    x = (x * 1103515245 + 12345) % 2147483648;
    out += x.toString(36);
  }
  return `var a=${JSON.stringify(out.slice(0, bytes))};\n`;
}

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'perf-budgets-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function write(root, rel, body) {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  return file;
}

const JS = '_expo/static/js/web';

/**
 * A small customer web export: two scripts in index.html, a Home route chunk,
 * a tabs layout chunk, a wallet chunk, and a lazy chunk no route loads at start.
 */
function webExport(t, { maps = true } = {}) {
  const dist = tempDir(t);
  write(
    dist,
    'index.html',
    `<!DOCTYPE html><html><head>
<script src="/${JS}/__expo-metro-runtime-aa.js" defer></script>
<script src="/${JS}/entry-bb.js" defer></script>
<script src="https://www.googletagmanager.com/gtag/js" async></script>
</head><body></body></html>`,
  );
  const chunks = {
    '__expo-metro-runtime-aa.js': { body: 'var r=1;\n', sources: ['../../node_modules/expo/metro-runtime.js'] },
    'entry-bb.js': { body: noise(6000, 2), sources: ['/repo/apps/app/app/_layout.tsx', '/repo/node_modules/react-dom/index.js'] },
    'index-cc.js': { body: noise(3000, 3), sources: ['/apps/app/app/(tabs)/index.tsx'], sections: true },
    '_layout-dd.js': { body: noise(2000, 4), sources: ['/repo/apps/app/app/(tabs)/_layout.tsx'] },
    'wallet-ee.js': { body: noise(2500, 5), sources: ['/repo/apps/app/app/(tabs)/wallet.tsx'] },
    'Purchases-ff.js': { body: noise(9000, 6), sources: ['/repo/node_modules/@revenuecat/purchases-js/dist/index.js'] },
  };
  for (const [name, chunk] of Object.entries(chunks)) {
    const tail = maps ? `//# sourceMappingURL=/${JS}/${name}.map\n//# debugId=0000-1111\n` : '';
    write(dist, `${JS}/${name}`, `${chunk.body}${tail}`);
    if (maps) {
      // Metro writes indexed maps: the sources sit inside sections. Use both shapes.
      const map = chunk.sections
        ? { version: 3, sections: [{ offset: { line: 0, column: 0 }, map: { version: 3, sources: chunk.sources, mappings: '' } }] }
        : { version: 3, sources: chunk.sources, mappings: '' };
      write(dist, `${JS}/${name}.map`, JSON.stringify(map));
    }
  }
  // Brotli twins and maps are not JavaScript the browser runs.
  write(dist, `${JS}/entry-bb.js.br`, 'binary');
  return { dist, chunks };
}

const sized = (dist, name) =>
  fileSizes(stripSourceMapComments(readFileSync(join(dist, JS, name))), { gzipLevel: 1 });
const sum = (parts, key) => parts.reduce((total, part) => total + part[key], 0);

test('a file under 1,024 bytes counts at its raw size, as nginx and Next.js send it', () => {
  const small = fileSizes(Buffer.from('x'.repeat(1023)), { gzipLevel: 6 });
  assert.deepEqual(small, { raw: 1023, gzip: 1023, brotli: 1023 });
  const large = fileSizes(Buffer.from('x'.repeat(4096)), { gzipLevel: 6 });
  assert.equal(large.raw, 4096);
  assert.ok(large.gzip < 200, `gzip compresses a repeated run (got ${large.gzip})`);
  assert.ok(large.brotli < 200, `Brotli compresses a repeated run (got ${large.brotli})`);
});

test('the source map lines a measuring build adds are removed before sizing', () => {
  const body = 'var a=1;\n//# sourceMappingURL=/x.js.map\n//# debugId=abc-123\n';
  assert.equal(stripSourceMapComments(Buffer.from(body)).toString(), 'var a=1;\n');
  const kept = 'var u="//# not a comment";\n';
  assert.equal(stripSourceMapComments(Buffer.from(kept)).toString(), kept);
});

test('customer web: index.html scripts, every JavaScript file, and each route', (t) => {
  const { dist } = webExport(t);
  const web = measureWeb(dist, { routes: ['app/(tabs)/index.tsx', 'app/(tabs)/wallet.tsx'] });

  const runtime = sized(dist, '__expo-metro-runtime-aa.js');
  const entry = sized(dist, 'entry-bb.js');
  // The map lines are stripped, so a file is smaller than on disk.
  const onDisk = readFileSync(join(dist, JS, 'entry-bb.js')).length;
  assert.ok(entry.raw < onDisk);

  assert.deepEqual(web.indexScripts.files, [`${JS}/__expo-metro-runtime-aa.js`, `${JS}/entry-bb.js`]);
  assert.equal(web.indexScripts.brotli, runtime.brotli + entry.brotli, 'only the local scripts in index.html');

  const all = ['__expo-metro-runtime-aa.js', 'entry-bb.js', 'index-cc.js', '_layout-dd.js', 'wallet-ee.js', 'Purchases-ff.js'];
  assert.equal(web.allJs.files.length, 6, 'every .js file, never a .map or a .br twin');
  assert.equal(web.allJs.raw, sum(all.map((name) => sized(dist, name)), 'raw'));

  // Home = index.html scripts + its route chunk + the (tabs) layout chunk. The
  // root layout already ships in entry, so it is not counted twice. The wallet
  // and Purchases chunks are not part of Home's first load.
  const home = web.routes['app/(tabs)/index.tsx'];
  assert.deepEqual(home.files, [
    `${JS}/__expo-metro-runtime-aa.js`,
    `${JS}/_layout-dd.js`,
    `${JS}/entry-bb.js`,
    `${JS}/index-cc.js`,
  ]);
  const homeParts = ['__expo-metro-runtime-aa.js', 'entry-bb.js', 'index-cc.js', '_layout-dd.js'].map((n) => sized(dist, n));
  assert.equal(home.brotli, sum(homeParts, 'brotli'));
  assert.equal(home.raw, sum(homeParts, 'raw'));

  const wallet = web.routes['app/(tabs)/wallet.tsx'];
  assert.ok(wallet.files.includes(`${JS}/wallet-ee.js`));
  assert.ok(!wallet.files.includes(`${JS}/index-cc.js`));
});

test('customer web: a route no chunk holds fails instead of passing quietly', (t) => {
  const { dist } = webExport(t);
  assert.throws(
    () => measureWeb(dist, { routes: ['app/shop/[id].tsx'] }),
    /app\/shop\/\[id\]\.tsx.*no chunk/,
  );
});

test('customer web: per-route numbers need the source maps', (t) => {
  const { dist } = webExport(t, { maps: false });
  assert.throws(() => measureWeb(dist, { routes: ['app/(tabs)/index.tsx'] }), /source maps.*WEB_EXPORT_SOURCE_MAPS=1/);
  // Without route budgets the maps are not needed.
  const web = measureWeb(dist, { routes: [] });
  assert.ok(web.indexScripts.brotli > 0);
});

test('customer web: a library path that ends like a route file is not the route', (t) => {
  const { dist } = webExport(t);
  write(
    dist,
    `${JS}/index-cc.js.map`,
    JSON.stringify({ version: 3, sources: ['/repo/node_modules/some-lib/app/(tabs)/index.tsx'], mappings: '' }),
  );
  assert.throws(() => measureWeb(dist, { routes: ['app/(tabs)/index.tsx'] }), /no chunk/);
});

test('customer web: an export with no script in index.html is refused', (t) => {
  const dist = tempDir(t);
  write(dist, 'index.html', '<html><head></head></html>');
  write(dist, `${JS}/entry.js`, 'var a=1;');
  assert.throws(() => measureWeb(dist, { routes: [] }), /index\.html lists no script/);
});

/** A small admin build: three pages, two shared chunks. */
function adminBuild(t, pages) {
  const dir = tempDir(t);
  const files = new Map();
  const chunk = (name, size, seed) => {
    if (!files.has(name)) {
      write(dir, `.next/static/chunks/${name}`, noise(size, seed));
      files.set(name, `.next/static/chunks/${name}`);
    }
    return files.get(name);
  };
  const rows = pages.map(({ route, extra }) => ({
    route,
    firstLoadUncompressedJsBytes: 0,
    firstLoadChunkPaths: [
      chunk('shared-a.js', 5000, 11),
      chunk('shared-b.js', 900, 12),
      ...extra.map(([name, size, seed]) => chunk(name, size, seed)),
    ],
  }));
  write(dir, '.next/diagnostics/route-bundle-stats.json', JSON.stringify(rows));
  return dir;
}

const adminSized = (dir, name) => fileSizes(readFileSync(join(dir, '.next/static/chunks', name)), { gzipLevel: 6 });

test('admin: shared files, the median page and the heaviest page, gzip as Next.js sends it', (t) => {
  const dir = adminBuild(t, [
    { route: '/signin', extra: [['p1.js', 1000, 21]] },
    { route: '/withdraw/[id]', extra: [['p2.js', 8000, 22], ['p3.js', 4000, 23]] },
    { route: '/dashboard', extra: [['p4.js', 3000, 24]] },
  ]);
  const admin = measureAdmin(dir);
  const shared = ['shared-a.js', 'shared-b.js'].map((n) => adminSized(dir, n));
  assert.equal(admin.shared.gzip, sum(shared, 'gzip'));
  assert.equal(admin.shared.files.length, 2);
  assert.equal(adminSized(dir, 'shared-b.js').gzip, 900 + 'var a="";\n'.length, 'under 1,024 bytes counts raw');

  const page = (extra) => sum([...shared, ...extra.map((n) => adminSized(dir, n))], 'gzip');
  assert.equal(admin.heaviest.route, '/withdraw/[id]');
  assert.equal(admin.heaviest.gzip, page(['p2.js', 'p3.js']));
  assert.equal(admin.median.gzip, page(['p4.js']), 'odd count: the middle page');
  assert.equal(admin.pages.length, 3);
});

test('admin: with an even number of pages the median is the mean of the two middle pages', (t) => {
  const dir = adminBuild(t, [
    { route: '/a', extra: [['p1.js', 1000, 31]] },
    { route: '/b', extra: [['p2.js', 2000, 32]] },
  ]);
  const admin = measureAdmin(dir);
  const [a, b] = admin.pages.map((p) => p.gzip).sort((x, y) => x - y);
  assert.equal(admin.median.gzip, Math.round((a + b) / 2));
});

test('admin: a chunk the stats name but the build did not write fails', (t) => {
  const dir = adminBuild(t, [{ route: '/a', extra: [['p1.js', 1000, 41]] }]);
  rmSync(join(dir, '.next/static/chunks/p1.js'));
  assert.throws(() => measureAdmin(dir), /p1\.js/);
});

test('admin: a build without route-bundle-stats.json is refused', (t) => {
  const dir = tempDir(t);
  assert.throws(() => measureAdmin(dir), /route-bundle-stats\.json/);
});

const BUDGETS = {
  baseline: { issue: '#3346', commit: '2f54bbfb3cef020094535621c4498cac39bb41d7' },
  budgets: [
    { id: 'web-index', app: 'web', metric: 'index-scripts', encoding: 'brotli', label: 'Index', baselineBytes: 1000, budgetBytes: 1100 },
    { id: 'web-home', app: 'web', metric: 'route', route: 'app/(tabs)/index.tsx', encoding: 'brotli', label: 'Home', baselineBytes: 1000, budgetBytes: 1100 },
    { id: 'web-all', app: 'web', metric: 'all-js', encoding: 'raw', label: 'All', baselineBytes: 5000, budgetBytes: 5500 },
    { id: 'admin-shared', app: 'admin', metric: 'shared', encoding: 'gzip', label: 'Shared', baselineBytes: 300, budgetBytes: 330 },
    { id: 'admin-median', app: 'admin', metric: 'median-page', encoding: 'gzip', label: 'Median', baselineBytes: 400, budgetBytes: 440 },
    { id: 'admin-heaviest', app: 'admin', metric: 'heaviest-page', encoding: 'gzip', label: 'Heaviest', baselineBytes: 500, budgetBytes: 550 },
  ],
};

test('budgets: over budget only when the measured bytes exceed it; equal is within', () => {
  const web = {
    indexScripts: { brotli: 1100 },
    routes: { 'app/(tabs)/index.tsx': { brotli: 1101 } },
    allJs: { raw: 4000 },
  };
  const rows = evaluateBudgets(BUDGETS, { web });
  assert.deepEqual(
    rows.map((r) => [r.id, r.actualBytes, r.over]),
    [
      ['web-index', 1100, false],
      ['web-home', 1101, true],
      ['web-all', 4000, false],
    ],
    'only the measured app is checked',
  );
  const admin = {
    shared: { gzip: 331 },
    median: { gzip: 1 },
    heaviest: { gzip: 550, route: '/withdraw/[id]' },
  };
  const adminRows = evaluateBudgets(BUDGETS, { admin });
  assert.deepEqual(adminRows.map((r) => r.over), [true, false, false]);
  assert.equal(adminRows[2].note, '/withdraw/[id]', 'the heaviest page is named');
});

test('budgets: the table names each budget, its numbers, and how far over it is', () => {
  const rows = evaluateBudgets(BUDGETS, {
    admin: { shared: { gzip: 345_600 }, median: { gzip: 1 }, heaviest: { gzip: 1, route: '/x' } },
  });
  const table = formatTable(BUDGETS, rows);
  assert.match(table, /^\| Budget \| Baseline \| Budget \| Now \| Change since baseline \| Result \|$/m);
  assert.match(table, /\| Shared \(gzip\) \| 0\.3 KB \| 0\.3 KB \| 345\.6 KB \| \+345\.3 KB \| \*\*Over by 345\.3 KB\*\* \|/);
  assert.match(table, /\| Heaviest \(gzip\), `\/x` \|/);
  assert.match(table, /2f54bbfb3/, 'the baseline commit is named');
});

test('budgets: a malformed budget file is refused with the reason', () => {
  const bad = (patch) => ({ ...BUDGETS, budgets: [{ ...BUDGETS.budgets[0], ...patch }] });
  assert.throws(() => validateBudgets(bad({ metric: 'nope' })), /web-index.*metric/);
  assert.throws(() => validateBudgets(bad({ budgetBytes: 10.5 })), /web-index.*budgetBytes/);
  assert.throws(() => validateBudgets(bad({ encoding: 'zstd' })), /web-index.*encoding/);
  assert.throws(() => validateBudgets(bad({ app: 'api' })), /web-index.*app/);
  assert.throws(() => validateBudgets(bad({ metric: 'route', route: undefined })), /web-index.*route/);
  assert.throws(() => validateBudgets(bad({ metric: 'shared' })), /web-index.*metric/, 'an admin metric on the web app');
  assert.throws(
    () => validateBudgets({ ...BUDGETS, budgets: [BUDGETS.budgets[0], BUDGETS.budgets[0]] }),
    /duplicate.*web-index/,
  );
  assert.throws(() => validateBudgets({ ...BUDGETS, budgets: [] }), /no budgets/);
  assert.doesNotThrow(() => validateBudgets(BUDGETS));
});

function runCli(args, env = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, ...env },
  });
}

test('CLI: within budget exits 0, prints the table and appends it to the summary', (t) => {
  const { dist } = webExport(t);
  const dir = tempDir(t);
  const budgetsFile = write(
    dir,
    'budgets.json',
    JSON.stringify({ ...BUDGETS, budgets: BUDGETS.budgets.slice(0, 3).map((b) => ({ ...b, budgetBytes: 10_000_000 })) }),
  );
  const summary = write(dir, 'summary.md', '# earlier\n');
  const run = runCli(['--budgets', budgetsFile, '--web-dist', dist, '--summary', summary]);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /\| Home \(Brotli\) \|/);
  assert.match(run.stdout, /Within budget/);
  const written = readFileSync(summary, 'utf8');
  assert.match(written, /^# earlier\n/, 'appends, never overwrites');
  assert.match(written, /\| Index \(Brotli\) \|/);
});

test('CLI: over budget exits 1 and says which budget and by how much', (t) => {
  const { dist } = webExport(t);
  const dir = tempDir(t);
  const budgetsFile = write(
    dir,
    'budgets.json',
    JSON.stringify({ ...BUDGETS, budgets: [{ ...BUDGETS.budgets[0], budgetBytes: 10 }] }),
  );
  const run = runCli(['--budgets', budgetsFile, '--web-dist', dist], { CI: 'true' });
  assert.equal(run.status, 1);
  assert.match(run.stdout, /\*\*Over by /);
  assert.match(run.stdout, /::error::Index \(Brotli\) is [\d.,]+ KB, over its 0\.0 KB budget by [\d.,]+ KB/);
  assert.match(run.stdout, /perf-budgets\.json/, 'says where budgets live');
});

test('CLI: no app to measure, or a measurement that fails, exits 2', (t) => {
  assert.equal(runCli([]).status, 2);
  const dist = tempDir(t);
  const run = runCli(['--web-dist', dist]);
  assert.equal(run.status, 2);
  assert.match(run.stderr, /index\.html/);
});

// The committed budget file: valid, and every baseline traced to the #3346
// table in docs/frontend/perf-baseline.md for the commit it names.
test('perf-budgets.json is valid and every baseline matches the #3346 baseline table', () => {
  const config = JSON.parse(readFileSync(join(repoRoot, 'perf-budgets.json'), 'utf8'));
  validateBudgets(config);
  assert.equal(config.baseline.commit, '2f54bbfb3cef020094535621c4498cac39bb41d7');
  assert.equal(config.baseline.issue, '#3346');

  const doc = readFileSync(join(repoRoot, 'docs/frontend/perf-baseline.md'), 'utf8');
  assert.match(doc, new RegExp(`\`${config.baseline.commit}\``), 'the baseline doc names the same commit');
  const section = doc.slice(doc.indexOf('### For #3359, budgets in CI'), doc.indexOf('### For #3343'));
  const table = new Map(
    [...section.matchAll(/^\| (.+?) \| ([\d,]+) KB \|$/gm)].map((m) => [m[1].replaceAll('`', ''), Number(m[2].replaceAll(',', '')) * 1000]),
  );
  assert.ok(table.size >= 9, 'the #3359 table must be readable');
  const apps = new Set();
  for (const budget of config.budgets) {
    apps.add(budget.app);
    assert.ok(table.has(budget.baselineRow), `${budget.id}: baselineRow must name a row of the #3359 table`);
    assert.equal(budget.baselineBytes, table.get(budget.baselineRow), `${budget.id}: baselineBytes must equal the table`);
  }
  assert.deepEqual([...apps].sort(), ['admin', 'web'], 'both the customer web and the admin carry budgets');
});
