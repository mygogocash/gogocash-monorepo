#!/usr/bin/env node
/**
 * Proof for #6667: two Parts that touch different modules must merge without a
 * conflict, and the guard specs must pass on the merge result with no
 * regeneration. Reads and writes only a temporary clone under the system temp
 * directory (removed at the end). Needs git and node, no network: the clone is
 * local and the old base is fetched from this repository's own refs.
 *
 * Run: `node apps/api/scripts/prove-inventory-merge.mjs [--only new|old] [--no-specs]
 *       [--replay <rev>]`
 *
 * For each layout (the working tree as it is now, the "new" layout; and the
 * merge base with `origin/main`, the "old" layout) and each of three cases it
 * makes branch X (one model call of module A is turned into a call the scanner
 * does not count, then the plain `npm run audit:call-sites` is run and
 * committed), branch Y (the same in module B), merges X into Y, and reports
 * clean or conflict, and the guard specs on a clean merge result.
 *
 * Case 1: two modules far apart in the sorted order. Case 2: two neighbours
 * in the sorted order. Case 3: the same module in both branches.
 *
 * With `--replay <rev>` it also undoes the non-generated changes of that
 * commit in a clone of each layout, regenerates with the plain command, and
 * counts the changed lines of the generated files of that layout (for the
 * shard layout, `docs/migration/call-sites/`).
 *
 * The edit turns `.find(` into `.findAll(` (any counted method): the scanner
 * reads the syntax tree and does not type-check, so this lowers the count
 * exactly as moving the call to a port does. The clone is never compiled.
 */
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = path.resolve(here, '../../..');
const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
const runSpecs = !args.includes('--no-specs');
const replay = args.includes('--replay')
  ? args[args.indexOf('--replay') + 1]
  : null;

// Modules in unlocked folders (never withdraw, point, referral, wallets,
// payout, rewards, analytics). Far apart, and neighbours, in sorted order
// of the module list; checked against that list at run time.
const CASES = [
  { name: '1 far apart', a: 'countries', b: 'play-integrity' },
  { name: '2 neighbours', a: 'admin/discover', b: 'admin/find-campaign' },
  { name: '3 same module', a: 'countries', b: 'countries', second: true },
];

const SPECS = [
  'src/audit/call-site-inventory.spec.ts',
  'src/audit/stage-1-modules.spec.ts',
];

/** process.env with every GIT_* variable removed. A hook exports GIT_DIR, and cwd does not override it. */
function gitSafeEnv() {
  return Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  );
}
function run(cmd, cmdArgs, cwd, extraEnv = {}) {
  const r = spawnSync(cmd, cmdArgs, {
    cwd,
    encoding: 'utf8',
    env: { ...gitSafeEnv(), ...extraEnv },
    maxBuffer: 64 * 1024 * 1024,
  });
  return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}
function git(cwd, ...a) {
  const r = run('git', a, cwd, {
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
  });
  if (r.code !== 0) throw new Error(`git ${a.join(' ')}: ${r.out}`);
  return r.out.trim();
}

const GIT_ID = [
  '-c',
  'user.name=proof',
  '-c',
  'user.email=proof@example.invalid',
  '-c',
  'commit.gpgsign=false',
  '-c',
  'core.hooksPath=/dev/null',
];

/** A clone of this repository at `rev`, with the dirty working tree of this repository on top when `snapshot`. */
function makeClone(tmp, label, rev, snapshot) {
  const dir = path.join(tmp, label);
  git(tmp, 'clone', '-q', '--shared', '--no-checkout', SOURCE, dir);
  git(dir, 'fetch', '-q', SOURCE, `${rev}:refs/heads/base-${label}`);
  git(dir, 'checkout', '-q', '-b', `main-${label}`, `base-${label}`);
  if (snapshot) {
    const diff = run('git', ['diff', 'HEAD', '--binary'], SOURCE).out;
    if (diff.trim()) {
      writeFileSync(path.join(tmp, `${label}.patch`), `${diff}\n`);
      git(dir, 'apply', path.join(tmp, `${label}.patch`));
    }
    const untracked = git(SOURCE, 'ls-files', '-o', '--exclude-standard')
      .split('\n')
      .filter(Boolean);
    for (const f of untracked) {
      cpSync(path.join(SOURCE, f), path.join(dir, f), { recursive: true });
    }
    git(dir, 'add', '-A');
    git(dir, ...GIT_ID, 'commit', '-q', '--allow-empty', '-m', 'snapshot');
  }
  symlinkSync(
    path.join(SOURCE, 'node_modules'),
    path.join(dir, 'node_modules'),
  );
  symlinkSync(
    path.join(SOURCE, 'apps/api/node_modules'),
    path.join(dir, 'apps/api/node_modules'),
  );
  return dir;
}

const generate = (dir) =>
  run(
    'node',
    [
      '-r',
      './scripts/register-swc-runtime.cjs',
      'scripts/generate-call-sites.ts',
    ],
    path.join(dir, 'apps/api'),
  );

/** The sites of a module, services before adapters, from the scanner of the clone itself. */
function sitesOf(dir, module) {
  const code = `
    const { scanCallSites, LOCKED_PATH } = require('./src/audit/call-site-inventory');
    const sites = scanCallSites().sites.filter(
      (s) => s.module === ${JSON.stringify(module)} && !LOCKED_PATH.test(s.file) &&
        !/withdraw|point|referral|wallets|payout|rewards|analytics/.test(s.file));
    const adapter = (s) => /\\.mongo\\.adapter\\.ts$/.test(s.file);
    sites.sort((a, b) => adapter(a) - adapter(b) || a.line - b.line);
    process.stdout.write(JSON.stringify(sites.map(({file,line,method}) => ({file,line,method}))));`;
  const r = run(
    'node',
    ['-r', './scripts/register-swc-runtime.cjs', '-e', code],
    path.join(dir, 'apps/api'),
  );
  if (r.code !== 0) throw new Error(`scan failed: ${r.out}`);
  return JSON.parse(r.out.slice(r.out.indexOf('[')));
}

/** Turn the call of `site` into one the scanner does not count. */
function dropCall(dir, site) {
  const file = path.join(dir, site.file);
  const text = readFileSync(file, 'utf8');
  const lineStart = text
    .split('\n')
    .slice(0, site.line - 1)
    .reduce((n, l) => n + l.length + 1, 0);
  const needle = `.${site.method}(`;
  const at = text.indexOf(needle, lineStart);
  if (at < 0) throw new Error(`no ${needle} after ${site.file}:${site.line}`);
  writeFileSync(
    file,
    `${text.slice(0, at)}.${site.method}All(${text.slice(at + needle.length)}`,
  );
}

function branchEdit(dir, from, branch, module, which) {
  git(dir, 'checkout', '-q', '-B', branch, from);
  const sites = sitesOf(dir, module);
  if (sites.length === 0)
    throw new Error(`module ${module} has no editable site`);
  const site = which === 'last' ? sites[sites.length - 1] : sites[0];
  dropCall(dir, site);
  const g = generate(dir);
  if (g.code !== 0) throw new Error(`generator failed: ${g.out}`);
  git(dir, 'add', '-A');
  git(dir, ...GIT_ID, 'commit', '-q', '-m', `drop one call in ${module}`);
  return site;
}

/** Module names in code-unit order. Shards win when the folder has any JSON. */
function sortedNeighbours(dir) {
  const root = path.join(dir, 'docs/migration/call-sites');
  if (existsSync(root)) {
    const names = new Set();
    const walk = (current) => {
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.json')) {
          names.add(JSON.parse(readFileSync(full, 'utf8')).module);
        }
      }
    };
    walk(root);
    if (names.size > 0) {
      return [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    }
  }
  const file = path.join(dir, 'docs/migration/call-sites.rows.jsonl');
  if (!existsSync(file)) return null;
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l).module);
}

function proveLayout(tmp, label, rev, snapshot) {
  const dir = makeClone(tmp, label, rev, snapshot);
  const rows = sortedNeighbours(dir);
  const results = [];
  for (const c of CASES) {
    const started = Date.now();
    const base = `main-${label}`;
    branchEdit(dir, base, `x-${label}-${c.name[0]}`, c.a, 'first');
    branchEdit(
      dir,
      base,
      `y-${label}-${c.name[0]}`,
      c.b,
      c.second ? 'last' : 'first',
    );
    git(dir, 'checkout', '-q', `y-${label}-${c.name[0]}`);
    const m = run(
      'git',
      [...GIT_ID, 'merge', '--no-edit', `x-${label}-${c.name[0]}`],
      dir,
    );
    const conflicted = run(
      'git',
      ['diff', '--name-only', '--diff-filter=U'],
      dir,
    )
      .out.split('\n')
      .filter(Boolean);
    let guard = 'n/a (conflict)';
    if (m.code === 0 && runSpecs) {
      const s = run(
        'npx',
        ['jest', '--watchman=false', '--maxWorkers=3', ...SPECS],
        path.join(dir, 'apps/api'),
        { NODE_OPTIONS: '--experimental-vm-modules' },
      );
      guard =
        s.code === 0
          ? 'PASS'
          : `FAIL (${/Tests:\s+(.*)/.exec(s.out)?.[1] ?? 'see jest'})`;
    } else if (m.code === 0) guard = 'SKIPPED (--no-specs)';
    if (m.code !== 0) git(dir, 'merge', '--abort');
    results.push({
      case: c.name,
      modules: c.a === c.b ? c.a : `${c.a} + ${c.b}`,
      merge: m.code === 0 ? 'clean' : 'CONFLICT',
      files: conflicted.join(', ') || '-',
      guard,
      seconds: Math.round((Date.now() - started) / 1000),
    });
    git(dir, 'checkout', '-q', '-f', base);
  }
  if (rows) {
    for (const [a, b] of [[CASES[1].a, CASES[1].b]]) {
      const ia = rows.indexOf(a);
      const ib = rows.indexOf(b);
      results.push({
        note: `neighbour check: ${a} is row ${ia}, ${b} is row ${ib} of the module list`,
      });
    }
  }
  return results;
}

/** Changed lines (added plus deleted) in the generated lists after undoing `rev` and regenerating. */
function replayCount(tmp, label, rev, snapshot, generated) {
  const dir = makeClone(tmp, `${label}-replay`, rev, snapshot);
  const patch = run(
    'git',
    ['diff', '--binary', `${replay}^`, replay, '--', '.', ':!docs/migration'],
    SOURCE,
  ).out;
  const file = path.join(tmp, `${label}-replay.patch`);
  writeFileSync(file, `${patch}\n`);
  git(dir, 'apply', '-R', file);
  const g = generate(dir);
  if (g.code !== 0) throw new Error(g.out);
  const stat = git(dir, 'diff', '--numstat', '--', ...generated);
  let lines = 0;
  for (const l of stat.split('\n').filter(Boolean)) {
    const [add, del] = l.split('\t');
    lines += Number(add) + Number(del);
  }
  const untracked = git(
    dir,
    'ls-files',
    '-o',
    '--exclude-standard',
    '--',
    ...generated,
  );
  return { lines, stat, untracked };
}

function main() {
  const started = Date.now();
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'prove-inventory-merge-'));
  const report = [];
  try {
    const oldRev = git(SOURCE, 'merge-base', 'HEAD', 'origin/main');
    if (only !== 'old')
      report.push([
        'new layout (working tree)',
        proveLayout(tmp, 'new', 'HEAD', true),
      ]);
    if (only !== 'new')
      report.push([
        `old layout (${oldRev.slice(0, 9)})`,
        proveLayout(tmp, 'old', oldRev, false),
      ]);
    for (const [title, rows] of report) {
      process.stdout.write(`\n${title}\n`);
      for (const r of rows) {
        process.stdout.write(
          r.note
            ? `  ${r.note}\n`
            : `  case ${r.case}: ${r.modules}: merge ${r.merge}${r.files === '-' ? '' : ` in ${r.files}`}; guard specs ${r.guard} (${r.seconds}s)\n`,
        );
      }
    }
    if (replay) {
      const oldRows = [
        'docs/migration/call-sites.json',
        'docs/migration/call-sites.md',
        'docs/migration/stage-1-modules.json',
        'docs/migration/stage-1-modules.md',
      ];
      const newRows = ['docs/migration/call-sites'];
      const n = replayCount(tmp, 'new', 'HEAD', true, newRows);
      const o = replayCount(tmp, 'old', oldRev, false, oldRows);
      process.stdout.write(
        `\nreplay of ${replay} (its non-generated changes undone, then the plain command, lines added plus deleted in the lists of this Part)\n  new layout: ${n.lines} changed lines\n${n.stat.replace(/^/gm, '    ')}\n  old layout: ${o.lines} changed lines\n${o.stat.replace(/^/gm, '    ')}\n`,
      );
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  process.stdout.write(
    `\ntook ${Math.round((Date.now() - started) / 1000)}s; temporary clone removed\n`,
  );
}

main();
