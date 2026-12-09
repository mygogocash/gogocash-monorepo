// Tests for scripts/perf-budgets.mjs, the size check of #3359. Zero npm deps:
// every fixture is a throwaway export or .next folder written here.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { MIN_BYTES, precompressWebAssets } from '../apps/app/scripts/precompress-web-assets.mjs';
import {
  asyncChunkLists,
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

/** A Metro module definition whose dependency map carries these async-import lists. */
const metroModule = (id, paths) =>
  `__d(function(g,r,i,a,m,e,d){},${id},{"0":1,"paths":${JSON.stringify(paths).replace(/</g, '\\u003c')}});\n`;
const url = (name) => `/${JS}/${name}`;

/**
 * A small legacy customer web export (one shared file that index.html loads):
 * two scripts in index.html, a Home route chunk, a tabs layout chunk, a wallet
 * chunk, a component whose file is also named index.tsx, and a lazy chunk no
 * route loads at start. Metro's legacy lists name one chunk each, as a string.
 * With rootLayoutChunk the root layout sits in a chunk of its own instead of
 * the entry chunk.
 */
function webExport(t, { maps = true, rootLayoutChunk = false } = {}) {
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
    'entry-bb.js': {
      body: `${noise(6000, 2)}${metroModule(1, {
        10: url('index-cc.js'),
        11: url('_layout-dd.js'),
        12: url('wallet-ee.js'),
        13: url('Purchases-ff.js'),
        ...(rootLayoutChunk ? { 4: url('_layout-hh.js') } : {}),
      })}`,
      sources: [...(rootLayoutChunk ? [] : ['/repo/apps/app/app/_layout.tsx']), '/repo/node_modules/react-dom/index.js'],
    },
    'index-cc.js': { body: noise(3000, 3), sources: ['/apps/app/app/(tabs)/index.tsx'], sections: true },
    '_layout-dd.js': { body: noise(2000, 4), sources: ['/repo/apps/app/app/(tabs)/_layout.tsx'] },
    'wallet-ee.js': { body: noise(2500, 5), sources: ['/repo/apps/app/app/(tabs)/wallet.tsx'] },
    'Purchases-ff.js': { body: noise(9000, 6), sources: ['/repo/node_modules/@revenuecat/purchases-js/dist/index.js'] },
    // Shares Home's file name (index.tsx) but is not a route file.
    'Foo-gg.js': { body: noise(1500, 7), sources: ['/repo/apps/app/src/components/Foo/index.tsx'] },
    ...(rootLayoutChunk ? { '_layout-hh.js': { body: noise(1800, 8), sources: ['/repo/apps/app/app/_layout.tsx'] } } : {}),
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
  const edge = fileSizes(Buffer.from('x'.repeat(1024)), { gzipLevel: 6 });
  assert.equal(edge.raw, 1024);
  assert.ok(edge.gzip < 100 && edge.brotli < 100, `a file of exactly 1,024 bytes is compressed (got ${edge.gzip} / ${edge.brotli})`);
  const large = fileSizes(Buffer.from('x'.repeat(4096)), { gzipLevel: 6 });
  assert.equal(large.raw, 4096);
  assert.ok(large.gzip < 200, `gzip compresses a repeated run (got ${large.gzip})`);
  assert.ok(large.brotli < 200, `Brotli compresses a repeated run (got ${large.brotli})`);
});

test('Brotli sizes equal the twins production writes, with the same 1,024-byte floor (#3929)', (t) => {
  // apps/app/scripts/precompress-web-assets.mjs writes the .br files nginx
  // serves. A different quality or floor here would size bytes no user
  // downloads.
  assert.equal(MIN_BYTES, 1024);
  const dist = tempDir(t);
  const files = { 'under.js': noise(1023 - 10, 51), 'edge.js': noise(1024 - 10, 52), 'big.js': noise(20_000, 53) };
  for (const [name, body] of Object.entries(files)) write(dist, `${JS}/${name}`, body);
  assert.equal(readFileSync(join(dist, JS, 'under.js')).length, 1023);
  assert.equal(readFileSync(join(dist, JS, 'edge.js')).length, 1024);
  precompressWebAssets(dist);
  for (const name of Object.keys(files)) {
    const file = join(dist, JS, name);
    const sizes = fileSizes(readFileSync(file), { gzipLevel: 1 });
    if (existsSync(`${file}.br`)) {
      assert.equal(sizes.brotli, statSync(`${file}.br`).size, `${name}: Brotli bytes must equal production's twin`);
    } else {
      assert.equal(name, 'under.js', `${name}: production compresses it, so the check must too`);
      assert.equal(sizes.brotli, sizes.raw, `${name}: no twin, so it is sent raw`);
    }
  }
});

test('gzip uses nginx\'s settings: the 1,024-byte floor and the default level 1', () => {
  const nginx = readFileSync(join(repoRoot, 'apps/app/nginx.conf.template'), 'utf8');
  assert.match(nginx, /^\s*gzip_min_length\s+1024;/m, 'the floor the check uses');
  assert.doesNotMatch(nginx, /^\s*gzip_comp_level/m, 'nginx sends gzip at its default level 1, the level the check uses');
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
  assert.equal(web.indexScripts.gzip, runtime.gzip + entry.gzip, 'gzip at nginx\'s default level 1');

  const all = ['__expo-metro-runtime-aa.js', 'entry-bb.js', 'index-cc.js', '_layout-dd.js', 'wallet-ee.js', 'Purchases-ff.js', 'Foo-gg.js'];
  assert.equal(web.allJs.files.length, 7, 'every .js file, never a .map or a .br twin');
  assert.equal(web.allJs.raw, sum(all.map((name) => sized(dist, name)), 'raw'));

  // Home = index.html scripts + its route chunk + the (tabs) layout chunk. The
  // root layout already ships in entry, so it is not counted twice. The wallet
  // and Purchases chunks are not part of Home's first load, and neither is
  // Foo/index.tsx, whose file name is the same as Home's.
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

test('customer web: a root layout in a chunk of its own counts for every route', (t) => {
  const { dist } = webExport(t, { rootLayoutChunk: true });
  const web = measureWeb(dist, { routes: ['app/(tabs)/index.tsx', 'app/(tabs)/wallet.tsx'] });
  assert.deepEqual(web.routes['app/(tabs)/index.tsx'].files, [
    `${JS}/__expo-metro-runtime-aa.js`,
    `${JS}/_layout-dd.js`,
    `${JS}/_layout-hh.js`,
    `${JS}/entry-bb.js`,
    `${JS}/index-cc.js`,
  ]);
  assert.ok(web.routes['app/(tabs)/wallet.tsx'].files.includes(`${JS}/_layout-hh.js`), 'app/_layout.tsx sits above every route');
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

/**
 * A small granular export (Expo experiments.chunking.mode "granular", #4148):
 * index.html loads only the runtime and the entry. The entry's dependency map
 * lists, per route and layout module, the chunk that holds it first and then
 * the __shared chunks it needs. No __shared chunk holds a route or layout
 * file, so only those lists say a route needs it.
 */
function granularExport(t, { lists: patch = {}, sharedBytes = 4000 } = {}) {
  const dist = tempDir(t);
  write(
    dist,
    'index.html',
    `<!DOCTYPE html><html><head>
<script src="/${JS}/__expo-metro-runtime-aa.js" defer></script>
<script src="/${JS}/entry-bb.js" defer></script>
</head><body></body></html>`,
  );
  const lists = {
    4: ['_layout-root.js', '__shared-aa.js'], // app/_layout.tsx
    10: ['index-cc.js', '__shared-aa.js', '__shared-bb.js'], // Home
    11: ['_layout-dd.js', '__shared-cc.js'], // app/(tabs)/_layout.tsx
    12: ['wallet-ee.js', '__shared-dd.js'], // wallet
    // Another screen whose list names Home's chunk second: it loads only when
    // that screen opens, so it is not part of Home's first load.
    14: ['promo-ii.js', 'index-cc.js', '__shared-ee.js'],
    ...patch,
  };
  const paths = Object.fromEntries(
    Object.entries(lists)
      .filter(([, list]) => list)
      .map(([id, list]) => [id, list.map(url)]),
  );
  const lib = (name) => [`/repo/node_modules/${name}/index.js`];
  const chunks = {
    '__expo-metro-runtime-aa.js': { body: 'var r=1;\n', sources: lib('expo') },
    'entry-bb.js': { body: `${noise(5000, 61)}${metroModule(1, paths)}`, sources: lib('expo-router') },
    '_layout-root.js': { body: noise(1800, 62), sources: ['/repo/apps/app/app/_layout.tsx'] },
    // Home lazy-loads Purchases when a button is pressed: not first load.
    'index-cc.js': {
      body: `${noise(3000, 63)}${metroModule(10, { 20: [url('Purchases-ff.js'), url('__shared-ff.js')] })}`,
      sources: ['/repo/apps/app/app/(tabs)/index.tsx'],
    },
    '_layout-dd.js': { body: noise(2000, 64), sources: ['/repo/apps/app/app/(tabs)/_layout.tsx'] },
    'wallet-ee.js': { body: noise(2500, 65), sources: ['/repo/apps/app/app/(tabs)/wallet.tsx'] },
    'promo-ii.js': { body: noise(2200, 66), sources: ['/repo/apps/app/src/promo/PromoScreen.tsx'] },
    'Purchases-ff.js': { body: noise(9000, 67), sources: lib('@revenuecat/purchases-js') },
    '__shared-aa.js': { body: noise(7000, 71), sources: lib('react-native-web') },
    '__shared-bb.js': { body: noise(sharedBytes, 72), sources: ['/repo/apps/app/src/home/HomeFeed.tsx', ...lib('big-chart')] },
    '__shared-cc.js': { body: noise(3500, 73), sources: ['/repo/apps/app/src/components/TabBar.tsx'] },
    '__shared-dd.js': { body: noise(3300, 74), sources: lib('wallet-lib') },
    '__shared-ee.js': { body: noise(3100, 75), sources: lib('promo-lib') },
    '__shared-ff.js': { body: noise(2900, 76), sources: lib('purchases-dep') },
  };
  for (const [name, chunk] of Object.entries(chunks)) {
    write(dist, `${JS}/${name}`, `${chunk.body}//# sourceMappingURL=/${JS}/${name}.map\n//# debugId=0000-2222\n`);
    const map = { version: 3, sections: [{ offset: { line: 0, column: 0 }, map: { version: 3, sources: chunk.sources, mappings: '' } }] };
    write(dist, `${JS}/${name}.map`, JSON.stringify(map));
  }
  return dist;
}

const HOME_GRANULAR = [
  '__expo-metro-runtime-aa.js',
  '__shared-aa.js',
  '__shared-bb.js',
  '__shared-cc.js',
  '_layout-dd.js',
  '_layout-root.js',
  'entry-bb.js',
  'index-cc.js',
];

test('customer web, granular export: a route counts the __shared chunks its load list names (#3359 review r2 H2)', (t) => {
  const dist = granularExport(t);
  const web = measureWeb(dist, { routes: ['app/(tabs)/index.tsx', 'app/(tabs)/wallet.tsx'] });
  assert.deepEqual(
    web.indexScripts.files,
    [`${JS}/__expo-metro-runtime-aa.js`, `${JS}/entry-bb.js`],
    'index.html loads only the runtime and the entry',
  );
  const home = web.routes['app/(tabs)/index.tsx'];
  // Home = index.html scripts + the lists of app/_layout.tsx, the (tabs)
  // layout and Home itself. Not the wallet's list, not the promo screen's list
  // (it names Home's chunk, but loads only when that screen opens), and not
  // Purchases, which Home imports lazily.
  assert.deepEqual(home.files, HOME_GRANULAR.map((name) => `${JS}/${name}`));
  const parts = HOME_GRANULAR.map((name) => sized(dist, name));
  assert.equal(home.brotli, sum(parts, 'brotli'));
  assert.equal(home.raw, sum(parts, 'raw'));
  assert.ok(home.brotli > sized(dist, '__shared-bb.js').brotli + web.indexScripts.brotli, 'the route counts far more than index.html');

  const wallet = web.routes['app/(tabs)/wallet.tsx'];
  assert.deepEqual(
    wallet.files,
    ['__expo-metro-runtime-aa.js', '__shared-aa.js', '__shared-cc.js', '__shared-dd.js', '_layout-dd.js', '_layout-root.js', 'entry-bb.js', 'wallet-ee.js'].map(
      (name) => `${JS}/${name}`,
    ),
    'the wallet counts its own __shared chunk, never Home\'s',
  );
});

test('customer web, granular export: a large dependency in a __shared chunk turns the route red', (t) => {
  // The real-build demo of criterion 2 in miniature: the package lands in a
  // __shared chunk that only the route's load list names.
  const small = measureWeb(granularExport(t), { routes: ['app/(tabs)/index.tsx'] }).routes['app/(tabs)/index.tsx'];
  const dist = granularExport(t, { sharedBytes: 120_000 });
  const dir = tempDir(t);
  const budgetsFile = write(
    dir,
    'budgets.json',
    JSON.stringify({ ...BUDGETS, budgets: [{ ...BUDGETS.budgets[1], budgetBytes: small.brotli + 5000 }] }),
  );
  const run = runCli(['--budgets', budgetsFile, '--web-dist', dist]);
  assert.equal(run.status, 1, `${run.stdout}${run.stderr}`);
  assert.match(run.stdout, /\| Home \(Brotli\) \|.*\*\*Over by /);
});

test('customer web, granular export: a route or layout chunk no list loads fails, never passes short (exit 2)', (t) => {
  for (const [id, chunk] of [
    [10, 'index-cc.js'],
    [11, '_layout-dd.js'],
    [4, '_layout-root.js'],
  ]) {
    const dist = granularExport(t, { lists: { [id]: null } });
    assert.throws(
      () => measureWeb(dist, { routes: ['app/(tabs)/index.tsx'] }),
      new RegExp(`${chunk.replace('.', '\\.')} is split into __shared chunks, but no async-import "paths" list`),
      `${chunk} without its list`,
    );
    const budgetsFile = write(tempDir(t), 'budgets.json', JSON.stringify({ ...BUDGETS, budgets: [BUDGETS.budgets[1]] }));
    const run = runCli(['--budgets', budgetsFile, '--web-dist', dist]);
    assert.equal(run.status, 2, `${chunk}: ${run.stdout}${run.stderr}`);
    assert.match(run.stderr, /^perf-budgets: .*no async-import "paths" list/m);
  }
  // Index scripts and all-JS still need no list.
  const dist = granularExport(t, { lists: { 10: null } });
  assert.ok(measureWeb(dist, { routes: [] }).allJs.raw > 0);
});

test('customer web, legacy export: a route is the index.html scripts plus its chunk and layouts; its one-chunk list adds nothing', (t) => {
  const { dist } = webExport(t, { rootLayoutChunk: true });
  assert.ok(!readdirSync(join(dist, JS)).some((name) => name.startsWith('__shared-')), 'a legacy export has no __shared chunk');
  const home = measureWeb(dist, { routes: ['app/(tabs)/index.tsx'] }).routes['app/(tabs)/index.tsx'];
  assert.deepEqual(
    home.files,
    ['__expo-metro-runtime-aa.js', '_layout-dd.js', '_layout-hh.js', 'entry-bb.js', 'index-cc.js'].map((name) => `${JS}/${name}`),
  );
  // A legacy layout chunk without a list is still counted, as before.
  const entry = join(dist, JS, 'entry-bb.js');
  writeFileSync(entry, readFileSync(entry, 'utf8').replace(/"paths":\{[^}]*\}/, '"paths":{}'));
  assert.deepEqual(measureWeb(dist, { routes: ['app/(tabs)/index.tsx'] }).routes['app/(tabs)/index.tsx'].files, home.files);
});

test('Metro async-import lists: granular arrays, legacy strings, and anything else', () => {
  const src = [
    metroModule(1, { 4: [url('_layout-a.js'), url('__shared-b.js?v=1')], 9: url('legacy-c.js') }),
    metroModule(2, {}),
    // Not Metro's: a library's own "paths" object, valid JSON or not.
    'var schema={"paths":{"/users":{"get":{}}}};',
    'var x={"paths":{a:1}};',
  ].join('');
  assert.deepEqual(asyncChunkLists(src), [[`${JS}/_layout-a.js`, `${JS}/__shared-b.js`], [`${JS}/legacy-c.js`]]);
  assert.deepEqual(asyncChunkLists('var a=1;'), []);
  // A Metro list this cannot read fails, so a format change cannot shrink the check.
  for (const bad of [{ 4: [] }, { 4: [42] }, { 4: ['https://cdn.example.com/x.js'] }, { 4: { chunk: url('a.js') } }]) {
    assert.throws(() => asyncChunkLists(metroModule(3, bad), 'entry.js'), /entry\.js: the async-import list of module 4/, JSON.stringify(bad));
  }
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
  // The table names the baseline, so a file without one is refused up front
  // (#3359 review L1), not with a stack trace after measuring.
  const { baseline, ...noBaseline } = BUDGETS;
  assert.throws(() => validateBudgets(noBaseline), /baseline/);
  assert.throws(() => validateBudgets({ ...BUDGETS, baseline: { ...baseline, commit: 42 } }), /baseline/);
  assert.throws(() => validateBudgets({ ...BUDGETS, baseline: { ...baseline, commit: 'main' } }), /baseline/);
  assert.throws(() => validateBudgets({ ...BUDGETS, baseline: { ...baseline, issue: '' } }), /baseline/);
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

test('CLI: runs from a symlinked folder or a path with a space, "#" or Thai, never exits 0 doing nothing', (t) => {
  // Node gives import.meta.url the real path but process.argv[1] the path as
  // typed; comparing them as written skipped the check and exited 0
  // (same class as #4148's check-web-chunks.mjs and #5307).
  const dir = tempDir(t);
  const link = join(dir, 'link to scripts #ไทย');
  symlinkSync(dirname(SCRIPT), link, 'dir');
  const run = spawnSync(process.execPath, [join(link, 'perf-budgets.mjs')], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(run.status, 2, `no app to measure must exit 2 (${run.stdout}${run.stderr})`);
  assert.match(run.stderr, /^perf-budgets: Nothing to measure/m);
});

test('CLI: no app to measure, or a measurement that fails, exits 2', (t) => {
  assert.equal(runCli([]).status, 2);
  const dist = tempDir(t);
  const run = runCli(['--web-dist', dist]);
  assert.equal(run.status, 2);
  assert.match(run.stderr, /index\.html/);
});

test('CLI: a budget file without a baseline, or a summary it cannot write, exits 2, never 1 (over budget)', (t) => {
  const { dist } = webExport(t);
  const dir = tempDir(t);
  const { baseline, ...noBaseline } = BUDGETS;
  const within = (config) => ({ ...config, budgets: BUDGETS.budgets.slice(0, 1).map((b) => ({ ...b, budgetBytes: 10_000_000 })) });
  const noBaselineFile = write(dir, 'no-baseline.json', JSON.stringify(within(noBaseline)));
  const refused = runCli(['--budgets', noBaselineFile, '--web-dist', dist]);
  assert.equal(refused.status, 2, refused.stderr);
  assert.match(refused.stderr, /^perf-budgets: .*baseline/m);
  assert.doesNotMatch(refused.stderr, /\n\s+at /, 'a reason, not a stack trace');

  const budgetsFile = write(dir, 'budgets.json', JSON.stringify(within({ baseline })));
  const unwritable = join(dir, 'summary-is-a-folder');
  mkdirSync(unwritable);
  const run = runCli(['--budgets', budgetsFile, '--web-dist', dist, '--summary', unwritable]);
  assert.equal(run.status, 2, run.stderr);
  assert.match(run.stderr, /^perf-budgets: .*summary/m);
  assert.doesNotMatch(run.stderr, /\n\s+at /, 'a reason, not a stack trace');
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

// The budget rule (#3359 review r2 H2): each budget is the bytes measured on a
// named commit (on main, or the head of the pull request that reset it) plus
// 5%, rounded up to the next 5 KB. After #4148 the
// customer web was measured again on its granular build, so the web budgets
// sit on that build and not on the single-file #3346 numbers.
test('perf-budgets.json: every budget is its measured bytes plus 5%, rounded up to the next 5 KB, on a named commit', () => {
  const config = JSON.parse(readFileSync(join(repoRoot, 'perf-budgets.json'), 'utf8'));
  for (const app of ['web', 'admin']) {
    assert.match(
      config.measured?.[app]?.commit ?? '',
      /^[0-9a-f]{40}$/,
      `measured.${app}.commit names the commit its numbers come from: on main, or the head of the pull request that reset them`,
    );
    // A squash merge never puts a pull request's head on main, so numbers
    // taken there say which pull request (#5748 review round 3, L5).
    const note = config.measured[app].note ?? '';
    if (/pull request/i.test(note)) {
      assert.match(note, /\bPR #\d+/, `measured.${app}.note names the pull request whose head it measured`);
    }
  }
  for (const budget of config.budgets) {
    assert.ok(Number.isInteger(budget.measuredBytes) && budget.measuredBytes > 0, `${budget.id}: measuredBytes`);
    assert.equal(budget.budgetBytes, Math.ceil((budget.measuredBytes * 1.05) / 5000) * 5000, `${budget.id}: budgetBytes follows the rule`);
  }
  const doc = readFileSync(join(repoRoot, 'docs/frontend/perf-baseline.md'), 'utf8');
  assert.match(
    doc,
    new RegExp(`\`${config.measured.web.commit.slice(0, 9)}\`, granular`),
    'the baseline doc names the granular build the web budgets come from',
  );
});
