#!/usr/bin/env node
/**
 * Proof for #6667 Part 2: what git does when two Parts change the Mongo
 * feature rows file (`docs/migration/mongo-feature-inventory.rows.jsonl`).
 * Works only in a temporary clone of this repository (the working tree as it
 * is now, on top of HEAD), removed at the end. Needs git and node, no network.
 *
 * Run: `node apps/api/scripts/prove-mongo-inventory-merge.mjs`
 *
 * Each Part appends (or, for case 4, prepends) one function with an
 * `aggregate` call to a production file, runs the plain
 * `npm run audit:mongo-feature-inventory` generator and commits. X is merged
 * into Y. A clean merge is then compared with a regeneration of the merged
 * code: `regeneration changes nothing` means the merged rows file is right.
 *
 * Case 1: the rows of two files far apart (first and last row).
 * Case 2: two neighbouring rows.
 * Case 3: X adds a file that makes a new row between two rows that Y changes.
 * Case 4: both Parts change the same row (X at the end of the file, Y at the
 *         start, so the source files merge and only the row can conflict).
 */
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scrubGitEnv } from '../../../scripts/lib/scrub-git-env.mjs';

const SOURCE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
);
const ROWS = 'docs/migration/mongo-feature-inventory.rows.jsonl';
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

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    env: cmd === 'git' ? scrubGitEnv() : process.env,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}
function git(cwd, ...args) {
  const r = run('git', args, cwd);
  if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${r.out}`);
  return r.out.trim();
}

function makeClone(tmp) {
  const dir = path.join(tmp, 'clone');
  git(tmp, 'clone', '-q', '--shared', '--no-checkout', SOURCE, dir);
  git(dir, 'fetch', '-q', SOURCE, 'HEAD:refs/heads/base');
  git(dir, 'checkout', '-q', '-b', 'main-proof', 'base');
  const diff = run('git', ['diff', 'HEAD', '--binary'], SOURCE).out;
  if (diff.trim()) {
    writeFileSync(path.join(tmp, 'work.patch'), `${diff}\n`);
    git(dir, 'apply', path.join(tmp, 'work.patch'));
  }
  for (const f of git(SOURCE, 'ls-files', '-o', '--exclude-standard')
    .split('\n')
    .filter(Boolean)) {
    cpSync(path.join(SOURCE, f), path.join(dir, f), { recursive: true });
  }
  git(dir, 'add', '-A');
  git(dir, ...GIT_ID, 'commit', '-q', '--allow-empty', '-m', 'snapshot');
  for (const rel of ['node_modules', 'apps/api/node_modules']) {
    symlinkSync(path.join(SOURCE, rel), path.join(dir, rel));
  }
  return dir;
}

const generate = (dir) =>
  run(
    'node',
    [
      '-r',
      './scripts/register-swc-runtime.cjs',
      'scripts/generate-mongo-feature-inventory.ts',
    ],
    path.join(dir, 'apps/api'),
  );

const rowFiles = (dir) =>
  readFileSync(path.join(dir, ROWS), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line).file);

/** A function with one aggregation, named by `tag`, so two Parts write different lines. */
const snippet = (tag) =>
  `\nexport const proof_${tag} = (model: { aggregate: (p: object[]) => unknown }) =>\n  model.aggregate([{ $match: { proof: '${tag}' } }]);\n`;

function part(dir, from, branch, edits, tag) {
  git(dir, 'checkout', '-q', '-B', branch, from);
  for (const { file, at, newFile } of edits) {
    const target = path.join(dir, file);
    if (newFile) writeFileSync(target, snippet(tag).trimStart());
    else {
      const text = readFileSync(target, 'utf8');
      writeFileSync(
        target,
        at === 'start'
          ? `${snippet(tag).trimStart()}\n${text}`
          : text + snippet(tag),
      );
    }
  }
  const g = generate(dir);
  if (g.code !== 0) throw new Error(`generator failed: ${g.out}`);
  git(dir, 'add', '-A');
  git(dir, ...GIT_ID, 'commit', '-q', '-m', `part ${tag}`);
}

function mergeCase(dir, name, xEdits, yEdits) {
  const base = 'main-proof';
  const slug = name.split(' ')[0];
  part(dir, base, `x-${slug}`, xEdits, `x${slug}`);
  part(dir, base, `y-${slug}`, yEdits, `y${slug}`);
  git(dir, 'checkout', '-q', `y-${slug}`);
  const m = run('git', [...GIT_ID, 'merge', '--no-edit', `x-${slug}`], dir);
  const conflicted = run('git', ['diff', '--name-only', '--diff-filter=U'], dir)
    .out.split('\n')
    .filter(Boolean);
  let verdict;
  if (m.code === 0) {
    const g = generate(dir);
    const dirty = git(dir, 'status', '--porcelain', '--', ROWS);
    verdict =
      g.code === 0 && dirty === ''
        ? 'merge clean; regeneration changes nothing (merged rows are right)'
        : 'merge clean; regeneration CHANGES the rows file (merged rows are WRONG)';
    git(dir, 'checkout', '-q', '-f', '--', ROWS);
  } else {
    verdict = `merge CONFLICT in ${conflicted.join(', ') || '?'}`;
    git(dir, 'merge', '--abort');
  }
  git(dir, 'checkout', '-q', '-f', base);
  process.stdout.write(`  case ${name}: ${verdict}\n`);
}

function main() {
  const started = Date.now();
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'prove-mongo-merge-'));
  try {
    const dir = makeClone(tmp);
    const files = rowFiles(dir);
    const n = files.length;
    // Rows 2 and n-3: far apart; rows 5 and 6: neighbours; row 9 and 10 with a new row between.
    const far = [files[2], files[n - 3]];
    const near = [files[5], files[6]];
    const [low, high] = [files[9], files[10]];
    const between = `${low.replace(/\.ts$/, '')}.zz-proof.ts`;
    const walk = (a, b) => {
      const l = a.split('/');
      const r = b.split('/');
      for (let i = 0; i < Math.min(l.length, r.length); i += 1)
        if (l[i] !== r[i]) return l[i] < r[i] ? -1 : 1;
      return l.length - r.length;
    };
    if (!(walk(low, between) < 0 && walk(between, high) < 0))
      throw new Error(`no room between ${low} and ${high}`);
    process.stdout.write(`rows file has ${n} rows\n`);
    mergeCase(dir, '1 far apart', [{ file: far[0] }], [{ file: far[1] }]);
    mergeCase(dir, '2 neighbours', [{ file: near[0] }], [{ file: near[1] }]);
    mergeCase(
      dir,
      '3 a new row between two rows the other Part changes',
      [{ file: between, newFile: true }],
      [{ file: low }, { file: high }],
    );
    mergeCase(
      dir,
      '4 the same row in both Parts',
      [{ file: far[0] }],
      [{ file: far[0], at: 'start' }],
    );
    process.stdout.write(
      `rows used: far ${far.join(' + ')}; neighbours ${near.join(' + ')}; new row ${between} between ${low} and ${high}\n`,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  process.stdout.write(
    `took ${Math.round((Date.now() - started) / 1000)}s; temporary clone removed\n`,
  );
}

main();
