#!/usr/bin/env node
/**
 * Performance budgets for the customer web and the admin (#3359).
 *
 * Measures the JavaScript a first visit downloads, the way
 * docs/frontend/perf-baseline.md measured the #3346 baseline, compares it with
 * the committed perf-budgets.json, prints a size table, and fails when a
 * number is over its budget.
 *
 * Usage:
 *   node scripts/perf-budgets.mjs --web-dist <expo web export folder>
 *   node scripts/perf-budgets.mjs --admin-dir apps/admin
 *   Options: --budgets <file> (default perf-budgets.json at the repo root)
 *            --summary <file> (append the table, e.g. "$GITHUB_STEP_SUMMARY")
 *
 * Customer web: build with `npm run export:web` and WEB_EXPORT_SOURCE_MAPS=1.
 * The maps say which chunk holds each route file and layout; their comment
 * lines are removed before sizing, so the sizes match a build without maps.
 * A route's first load is the index.html scripts plus every chunk of the
 * async-import lists that load its route and layout chunks: with Expo's
 * granular chunking (#4148) most of a route's code sits in __shared chunks
 * that only those lists name.
 * Admin: any `next build` (Turbopack writes .next/diagnostics/route-bundle-stats.json).
 *
 * Exit codes: 0 within every budget, 1 over a budget, 2 could not measure or
 * report (a bad budget file, a failed build output, a summary it cannot write).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

/** Below this size nginx (gzip_min_length) and Next.js send a file uncompressed. */
const MIN_COMPRESS_BYTES = 1024;
/** nginx default gzip_comp_level (apps/app/nginx.conf.template sets none). */
const WEB_GZIP_LEVEL = 1;
/** The compression middleware inside the Next.js server: zlib's default level. */
const ADMIN_GZIP_LEVEL = 6;
const WEB_JS_DIR = '_expo/static/js';

const METRICS = {
  web: ['index-scripts', 'route', 'all-js'],
  admin: ['shared', 'median-page', 'heaviest-page'],
};
const ENCODINGS = ['raw', 'gzip', 'brotli'];
const ENCODING_LABEL = { raw: 'raw', gzip: 'gzip', brotli: 'Brotli' };

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Drop the `//# sourceMappingURL=` and `//# debugId=` lines a source-map build adds. */
export function stripSourceMapComments(buffer) {
  const text = buffer.toString('utf8');
  const stripped = text.replace(/^\/\/# (?:sourceMappingURL|debugId)=.*(?:\r?\n)?/gm, '');
  return stripped === text ? buffer : Buffer.from(stripped, 'utf8');
}

/** Raw, gzip and Brotli bytes of one file, as the server would send it. */
export function fileSizes(buffer, { gzipLevel }) {
  const raw = buffer.length;
  if (raw < MIN_COMPRESS_BYTES) return { raw, gzip: raw, brotli: raw };
  const gzip = zlib.gzipSync(buffer, { level: gzipLevel }).length;
  // The settings of apps/app/scripts/precompress-web-assets.mjs.
  const brotli = zlib.brotliCompressSync(buffer, {
    params: {
      [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
      [zlib.constants.BROTLI_PARAM_QUALITY]: zlib.constants.BROTLI_MAX_QUALITY,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw,
    },
  }).length;
  return { raw, gzip, brotli };
}

function sizer(root, gzipLevel) {
  const cache = new Map();
  return (rel) => {
    if (!cache.has(rel)) {
      const file = path.join(root, rel);
      if (!fs.existsSync(file)) throw new Error(`${rel} is listed but not in ${root}.`);
      cache.set(rel, fileSizes(stripSourceMapComments(fs.readFileSync(file)), { gzipLevel }));
    }
    return cache.get(rel);
  };
}

function total(files, size) {
  const sum = { files: [...files].sort(), raw: 0, gzip: 0, brotli: 0 };
  for (const file of sum.files) {
    const s = size(file);
    sum.raw += s.raw;
    sum.gzip += s.gzip;
    sum.brotli += s.brotli;
  }
  return sum;
}

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

const toPosix = (p) => p.split(path.sep).join('/');

/** True when a source-map source is this repo-relative app file, never a library's. */
function sourceIs(source, rel) {
  const s = source.replaceAll('\\', '/');
  if (s.includes('/node_modules/') || s.startsWith('node_modules/')) return false;
  return s === rel || s.endsWith(`/${rel}`);
}

/** Every source a map names; Metro writes indexed maps whose sources sit in sections. */
function mapSources(map) {
  return [...(map.sources ?? []), ...(map.sections ?? []).flatMap((section) => mapSources(section.map ?? {}))];
}

/** Index of the brace or bracket that closes the JSON value opening at `start`, or -1. */
function jsonValueEnd(text, start) {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i += 1) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i += 1;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{' || c === '[') depth += 1;
    else if (c === '}' || c === ']') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Metro's async-import chunk lists in one bundle. Each module's dependency map
 * carries `"paths":{"<module id>":[...]}`: the chunks to fetch before that
 * module runs. With Expo's granular chunking (#4148) a list names the chunk
 * that holds the module first, then every `__shared-*` chunk it needs; a
 * legacy export names one chunk as a string. Returns export-relative paths,
 * first entry first. A "paths" object whose keys are not module ids is not
 * Metro's (library code can hold one) and is skipped; a Metro list this cannot
 * read throws, so a format change fails the check instead of shrinking it.
 */
export function asyncChunkLists(source, file = 'a bundle') {
  const lists = [];
  const key = '"paths":';
  for (let at = source.indexOf(`${key}{`); at !== -1; at = source.indexOf(`${key}{`, at + 1)) {
    const start = at + key.length;
    const end = jsonValueEnd(source, start);
    let paths;
    try {
      paths = end === -1 ? undefined : JSON.parse(source.slice(start, end + 1));
    } catch {
      paths = undefined;
    }
    const ids = paths ? Object.keys(paths) : [];
    if (ids.length === 0 || !ids.every((id) => /^\d+$/.test(id))) continue;
    for (const id of ids) {
      const value = paths[id];
      const list = Array.isArray(value) ? value : [value];
      const rels = list.map((url) => (typeof url === 'string' ? url.split(/[?#]/)[0] : ''));
      if (rels.length === 0 || !rels.every((rel) => rel.startsWith(`/${WEB_JS_DIR}/`))) {
        throw new Error(
          `${file}: the async-import list of module ${id} is ${JSON.stringify(value)}, not a list of files under /${WEB_JS_DIR}/.`,
        );
      }
      lists.push(rels.map((rel) => rel.slice(1)));
    }
  }
  return lists;
}

/** The route file plus every expo-router layout above it. */
function routeSources(route) {
  const parts = route.split('/');
  const layouts = [];
  for (let i = 1; i < parts.length; i += 1) {
    const dir = parts.slice(0, i).join('/');
    for (const ext of ['tsx', 'ts', 'jsx', 'js']) layouts.push(`${dir}/_layout.${ext}`);
  }
  return { route, layouts };
}

/**
 * Customer web numbers from an Expo web export folder.
 * routes: route files such as "app/(tabs)/index.tsx" (paths inside apps/app).
 */
export function measureWeb(dist, { routes }) {
  const indexFile = path.join(dist, 'index.html');
  if (!fs.existsSync(indexFile)) throw new Error(`No index.html in ${dist}. Is this an Expo web export?`);
  const html = fs.readFileSync(indexFile, 'utf8');
  const indexScripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)]
    .map((m) => m[1].split(/[?#]/)[0])
    .filter((src) => src.startsWith(`/${WEB_JS_DIR}/`))
    .map((src) => src.slice(1));
  if (indexScripts.length === 0) throw new Error(`index.html lists no script under /${WEB_JS_DIR}/ in ${dist}.`);

  const jsRoot = path.join(dist, WEB_JS_DIR);
  if (!fs.existsSync(jsRoot)) throw new Error(`No ${WEB_JS_DIR} folder in ${dist}.`);
  const allFiles = walk(jsRoot)
    .filter((file) => file.endsWith('.js'))
    .map((file) => toPosix(path.relative(dist, file)));
  const size = sizer(dist, WEB_GZIP_LEVEL);

  const result = { indexScripts: total(indexScripts, size), allJs: total(allFiles, size), routes: {} };
  if (routes.length === 0) return result;

  const sourcesOf = new Map();
  for (const file of allFiles) {
    const map = path.join(dist, `${file}.map`);
    if (!fs.existsSync(map)) continue;
    sourcesOf.set(file, mapSources(JSON.parse(fs.readFileSync(map, 'utf8'))));
  }
  if (sourcesOf.size === 0) {
    throw new Error('Per-route budgets need source maps: export with WEB_EXPORT_SOURCE_MAPS=1.');
  }
  // With granular chunking a route's code is split over __shared chunks that
  // hold neither the route file nor a layout file. The loader fetches the
  // whole list Metro wrote for the route module and for each layout module,
  // so a route's first load is the index.html scripts plus those lists.
  const granular = allFiles.some((file) => path.posix.basename(file).startsWith('__shared-'));
  const loadLists = new Map();
  for (const file of allFiles) {
    for (const list of asyncChunkLists(fs.readFileSync(path.join(dist, file), 'utf8'), file)) {
      loadLists.set(list[0], [...(loadLists.get(list[0]) ?? []), list]);
    }
  }
  for (const route of routes) {
    const { layouts } = routeSources(route);
    const holds = (file, rel) => (sourcesOf.get(file) ?? []).some((source) => sourceIs(source, rel));
    const routeChunks = allFiles.filter((file) => holds(file, route));
    if (routeChunks.length === 0) throw new Error(`Route ${route}: no chunk in the export holds it.`);
    const layoutChunks = allFiles.filter((file) => layouts.some((layout) => holds(file, layout)));
    const files = new Set([...indexScripts, ...routeChunks, ...layoutChunks]);
    for (const chunk of new Set([...routeChunks, ...layoutChunks])) {
      // A legacy export keeps the shared code in a __common file that
      // index.html loads, so a chunk there needs no list.
      if (indexScripts.includes(chunk)) continue;
      const lists = loadLists.get(chunk) ?? [];
      if (granular && lists.length === 0) {
        throw new Error(
          `Route ${route}: ${chunk} is split into __shared chunks, but no async-import "paths" list in the export loads it, so its first load cannot be counted.`,
        );
      }
      for (const list of lists) for (const file of list) files.add(file);
    }
    result.routes[route] = total(files, size);
  }
  return result;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/** Admin numbers from a Next.js project folder after `next build`. */
export function measureAdmin(adminDir) {
  const statsFile = path.join(adminDir, '.next/diagnostics/route-bundle-stats.json');
  if (!fs.existsSync(statsFile)) throw new Error(`No ${statsFile}. Run next build (Turbopack) first.`);
  const stats = JSON.parse(fs.readFileSync(statsFile, 'utf8'));
  if (!Array.isArray(stats) || stats.length === 0) throw new Error(`${statsFile} lists no page.`);
  const size = sizer(adminDir, ADMIN_GZIP_LEVEL);

  const pages = stats.map((row) => {
    const files = new Set((row.firstLoadChunkPaths ?? []).filter((file) => file.endsWith('.js')));
    if (files.size === 0) throw new Error(`${row.route}: route-bundle-stats.json lists no JavaScript for it.`);
    return { route: row.route, ...total(files, size) };
  });
  const shared = pages
    .map((page) => new Set(page.files))
    .reduce((common, files) => new Set([...common].filter((file) => files.has(file))));
  const heaviest = pages.reduce((max, page) => (page.gzip > max.gzip ? page : max));
  return {
    pages,
    shared: total(shared, size),
    median: Object.fromEntries(ENCODINGS.map((enc) => [enc, median(pages.map((page) => page[enc]))])),
    heaviest: { route: heaviest.route, raw: heaviest.raw, gzip: heaviest.gzip, brotli: heaviest.brotli },
  };
}

/** Throws with the reason when the budget file is malformed. */
export function validateBudgets(config) {
  const baseline = config?.baseline;
  if (typeof baseline?.issue !== 'string' || baseline.issue === '' || !/^[0-9a-f]{7,40}$/.test(baseline?.commit)) {
    throw new Error('The budget file needs a baseline: an issue such as "#3346" and the commit SHA it measured.');
  }
  const budgets = config?.budgets;
  if (!Array.isArray(budgets) || budgets.length === 0) throw new Error('The budget file has no budgets.');
  const seen = new Set();
  for (const budget of budgets) {
    const id = budget?.id;
    const fail = (why) => {
      throw new Error(`Budget ${id ?? '(no id)'}: ${why}`);
    };
    if (typeof id !== 'string' || id === '') fail('needs a string id');
    if (seen.has(id)) fail(`duplicate id ${id}`);
    seen.add(id);
    if (!METRICS[budget.app]) fail(`app must be one of ${Object.keys(METRICS).join(', ')}`);
    if (!METRICS[budget.app].includes(budget.metric)) {
      fail(`metric must be one of ${METRICS[budget.app].join(', ')} for app ${budget.app}`);
    }
    if (!ENCODINGS.includes(budget.encoding)) fail(`encoding must be one of ${ENCODINGS.join(', ')}`);
    if (budget.metric === 'route' && (typeof budget.route !== 'string' || !budget.route.startsWith('app/'))) {
      fail('a route budget needs route, a file under app/ such as app/(tabs)/index.tsx');
    }
    if (typeof budget.label !== 'string' || budget.label === '') fail('needs a label');
    for (const key of ['baselineBytes', 'budgetBytes']) {
      if (!Number.isInteger(budget[key]) || budget[key] <= 0) fail(`${key} must be a positive whole number of bytes`);
    }
  }
}

/** One row per budget of each measured app; `over` is true only above the budget. */
export function evaluateBudgets(config, measured) {
  return config.budgets
    .filter((budget) => measured[budget.app])
    .map((budget) => {
      const app = measured[budget.app];
      let value;
      let note;
      if (budget.metric === 'index-scripts') value = app.indexScripts;
      else if (budget.metric === 'all-js') value = app.allJs;
      else if (budget.metric === 'route') value = app.routes[budget.route];
      else if (budget.metric === 'shared') value = app.shared;
      else if (budget.metric === 'median-page') value = app.median;
      else if (budget.metric === 'heaviest-page') {
        value = app.heaviest;
        note = app.heaviest.route;
      }
      const actualBytes = value?.[budget.encoding];
      if (!Number.isInteger(actualBytes)) throw new Error(`Budget ${budget.id}: nothing was measured for it.`);
      return { ...budget, actualBytes, note, over: actualBytes > budget.budgetBytes };
    });
}

const kb = (bytes) =>
  `${(bytes / 1000).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} KB`;
const signedKb = (bytes) => `${bytes >= 0 ? '+' : '-'}${kb(Math.abs(bytes))}`;
const rowName = (row) => `${row.label} (${ENCODING_LABEL[row.encoding]})${row.note ? `, \`${row.note}\`` : ''}`;

/** The size table, in Markdown, for the job log and the job summary. */
export function formatTable(config, rows) {
  const lines = [
    `Baseline: ${config.baseline.issue}, commit \`${config.baseline.commit.slice(0, 9)}\`. 1 KB = 1,000 bytes.`,
    '',
    '| Budget | Baseline | Budget | Now | Change since baseline | Result |',
    '| --- | ---: | ---: | ---: | ---: | --- |',
  ];
  for (const row of rows) {
    const result = row.over ? `**Over by ${kb(row.actualBytes - row.budgetBytes)}**` : 'Within budget';
    lines.push(
      `| ${rowName(row)} | ${kb(row.baselineBytes)} | ${kb(row.budgetBytes)} | ${kb(row.actualBytes)} | ${signedKb(row.actualBytes - row.baselineBytes)} | ${result} |`,
    );
  }
  return lines.join('\n');
}

function parseArgs(argv) {
  const args = { budgets: path.join(repoRoot, 'perf-budgets.json') };
  const keys = { '--budgets': 'budgets', '--web-dist': 'webDist', '--admin-dir': 'adminDir', '--summary': 'summary' };
  for (let i = 0; i < argv.length; i += 1) {
    const key = keys[argv[i]];
    if (!key || argv[i + 1] === undefined) throw new Error(`Unknown or incomplete option: ${argv[i]}`);
    args[key] = argv[i + 1];
    i += 1;
  }
  if (!args.webDist && !args.adminDir) throw new Error('Nothing to measure: pass --web-dist and/or --admin-dir.');
  return args;
}

function main(argv) {
  let args;
  let rows;
  let table;
  const measured = {};
  try {
    args = parseArgs(argv);
    const config = JSON.parse(fs.readFileSync(args.budgets, 'utf8'));
    validateBudgets(config);
    if (args.webDist) {
      const routes = config.budgets.filter((b) => b.app === 'web' && b.metric === 'route').map((b) => b.route);
      measured.web = measureWeb(path.resolve(args.webDist), { routes });
    }
    if (args.adminDir) measured.admin = measureAdmin(path.resolve(args.adminDir));
    rows = evaluateBudgets(config, measured);
    table = formatTable(config, rows);
  } catch (error) {
    console.error(`perf-budgets: ${error.message}`);
    console.error('Usage: node scripts/perf-budgets.mjs [--budgets <file>] [--web-dist <dir>] [--admin-dir <dir>] [--summary <file>]');
    return 2;
  }

  const over = rows.filter((row) => row.over);
  const report = [
    `## Performance budgets (${Object.keys(measured).join(' + ')})`,
    '',
    table,
    '',
    over.length === 0
      ? 'Within budget.'
      : `${over.length} over budget. Make the change smaller, or raise the budget in perf-budgets.json in this pull request and say why. Budgets only go down after an optimisation, in the pull request that wins the bytes (#3359).`,
    '',
  ].join('\n');
  console.log(report);
  if (process.env.CI) {
    for (const row of over) {
      console.log(
        `::error::${rowName(row)} is ${kb(row.actualBytes)}, over its ${kb(row.budgetBytes)} budget by ${kb(row.actualBytes - row.budgetBytes)}.`,
      );
    }
  }
  if (args.summary) {
    try {
      fs.appendFileSync(args.summary, `${report}\n`);
    } catch (error) {
      // The job summary is where reviewers read the table; losing it is a
      // failed run, not a pass.
      console.error(`perf-budgets: could not write the summary to ${args.summary}: ${error.message}`);
      return 2;
    }
  }
  return over.length === 0 ? 0 : 1;
}

/**
 * True when node runs this file, by whatever path. Node gives import.meta.url
 * the real path but process.argv[1] the path as typed, so a plain comparison
 * did nothing and exited 0 when run through a symlinked folder (#4148 review,
 * same fix as apps/app/scripts/check-web-chunks.mjs).
 */
function isEntryPoint() {
  try {
    return fs.realpathSync(process.argv[1] ?? '') === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  process.exitCode = main(process.argv.slice(2));
}
