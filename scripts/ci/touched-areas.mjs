#!/usr/bin/env node
/**
 * Shared path-area detector for pre-push and CI contract tests.
 *
 * Reads scripts/ci/areas.json (the single manifest) and reports which areas a
 * changed-file list touches. Used by:
 *   - .githooks/pre-push          (--shell)
 *   - npm run verify:changed      (--verify)
 *   - scripts/ci/touched-areas.test.mjs  (parity with ci.yml filters)
 *
 * Zero npm deps: Node built-ins only.
 */
import { spawnSync } from 'node:child_process';
import { scrubGitEnv } from '../lib/scrub-git-env.mjs';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { isatty } from 'node:tty';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');
const DEFAULT_MANIFEST = resolve(here, 'areas.json');

export function loadAreasManifest(path = DEFAULT_MANIFEST) {
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  if (!raw || !Array.isArray(raw.areas)) {
    throw new Error(`areas manifest missing areas[]: ${path}`);
  }
  return raw;
}

/** Areas that must appear in ci.yml's dorny paths-filter block. */
export function ciAreas(manifest = loadAreasManifest()) {
  return manifest.areas.filter((area) => area.ci === true);
}

const GLOB_REGEX_CACHE = new Map();

function compileDotGlob(pattern) {
  let cached = GLOB_REGEX_CACHE.get(pattern);
  if (cached) return cached;

  // Match picomatch/dorny paths-filter `dot: true` semantics without npm deps.
  let regex = '^';
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          regex += '(?:.*/)?';
          i += 3;
        } else {
          regex += '.*';
          i += 2;
        }
      } else {
        regex += '[^/]*';
        i += 1;
      }
    } else if (ch === '?') {
      regex += '[^/]';
      i += 1;
    } else {
      regex += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      i += 1;
    }
  }
  regex += '$';
  cached = new RegExp(regex);
  GLOB_REGEX_CACHE.set(pattern, cached);
  return cached;
}

export function pathMatches(file, pattern) {
  // Normalise to forward slashes; git diffs always use them.
  const normalised = file.replaceAll('\\', '/');
  return compileDotGlob(pattern).test(normalised);
}

export function areaMatches(file, area) {
  return area.paths.some((pattern) => pathMatches(file, pattern));
}

/**
 * Resolve touched area ids from a changed-file list.
 * Applies fanOutLocal (packages → api/app/admin, root → knowledge) and
 * fanOutLocalChecksOnly (root → api/app/admin, #6456): an area reached only
 * through a checks-only fan-out runs its typecheck and lint locally and leaves
 * its `kind: "test"` steps to CI, which runs them for the same paths (the
 * parity test in touched-areas.test.mjs reads ci.yml to prove it). A direct
 * change to the area, or a full fan-out from another touched area, keeps its
 * tests. `options.full` (PRE_PUSH_FULL=1) treats every fan-out as full.
 * Does not invent CI fan-out for packages/gototrack on root — that lives in
 * each job's `if:` expression in ci.yml.
 */
export function resolveTouchedAreas(files, manifest = loadAreasManifest(), options = {}) {
  const byId = new Map(manifest.areas.map((area) => [area.id, area]));
  const direct = new Set();

  for (const file of files) {
    if (!file || !String(file).trim()) continue;
    for (const area of manifest.areas) {
      if (areaMatches(file, area)) direct.add(area.id);
    }
  }

  const full = new Set(direct);
  for (const id of [...direct]) {
    const area = byId.get(id);
    for (const fan of area?.fanOutLocal ?? []) {
      full.add(fan);
    }
  }
  const checksOnly = new Set();
  for (const id of [...direct]) {
    for (const fan of byId.get(id)?.fanOutLocalChecksOnly ?? []) {
      if (full.has(fan)) continue;
      if (options.full) full.add(fan);
      else checksOnly.add(fan);
    }
  }
  const resolved = new Set([...full, ...checksOnly]);

  return {
    direct: [...direct].sort(),
    resolved: [...resolved].sort(),
    checksOnly: [...checksOnly].sort(),
    areas: [...resolved].sort().map((id) => byId.get(id)),
  };
}

/**
 * Shell KEY=0/1 lines for pre-push `eval`. Areas with shellKey, plus ROOT, then
 * KEY_TESTS=0/1 per area: 1 when the area runs its test steps here (it is
 * touched and not only through a checks-only fan-out).
 */
export function toShellFlags(resolvedIds, manifest = loadAreasManifest(), selection = {}) {
  const resolved = new Set(resolvedIds);
  const checksOnly = new Set(selection.checksOnly ?? []);
  const lines = [`ROOT=${resolved.has('root') ? '1' : '0'}`];
  for (const area of manifest.areas) {
    if (!area.shellKey) continue;
    lines.push(`${area.shellKey}=${resolved.has(area.id) ? '1' : '0'}`);
  }
  for (const area of manifest.areas) {
    if (!area.shellKey) continue;
    const tests = resolved.has(area.id) && !checksOnly.has(area.id);
    lines.push(`${area.shellKey}_TESTS=${tests ? '1' : '0'}`);
  }
  return `${lines.join('\n')}\n`;
}

/** Dorny-style YAML filter body (area → path list) for CI parity asserts. */
export function toDornyFiltersYaml(manifest = loadAreasManifest()) {
  const lines = [];
  for (const area of ciAreas(manifest)) {
    lines.push(`${area.id}:`);
    for (const pattern of area.paths) {
      lines.push(`  - '${pattern}'`);
    }
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Parse the dorny `filters: |` block out of ci.yml into { areaId: paths[] }.
 * Comments and blank lines inside the block are ignored.
 */
export function parseCiYmlFilters(ciYmlSource) {
  const start = ciYmlSource.indexOf('filters: |');
  if (start === -1) throw new Error('ci.yml missing filters: | block');
  const after = ciYmlSource.slice(start + 'filters: |'.length);
  // The filters block is indented under `with:`; stop at the next job or a
  // top-level (2-space) key that is not part of the filter list.
  const lines = after.split('\n');
  const block = [];
  for (const line of lines.slice(1)) {
    if (line === '') {
      // blank inside the block is fine; keep going until de-indent
      if (block.length > 0 && !/^\s/.test(lines[lines.indexOf(line) + 1] ?? ' ')) {
        // fall through — handled below
      }
    }
    // End when we hit a job-level key (`  name:`) or unindented content after
    // the filter entries. Filter entries are indented at least 12 spaces in
    // the current ci.yml (`            api:`).
    if (block.length > 0 && /^  [a-zA-Z0-9_-]+:/.test(line) && !line.startsWith('            ')) {
      break;
    }
    if (block.length > 0 && line !== '' && !/^\s/.test(line)) break;
    block.push(line);
  }

  // Trim trailing blanks
  while (block.length && block.at(-1).trim() === '') block.pop();

  const filters = {};
  let current = null;
  for (const line of block) {
    const area = /^ {12}([a-zA-Z0-9_-]+):\s*$/.exec(line);
    if (area) {
      current = area[1];
      filters[current] = [];
      continue;
    }
    if (/^\s*#/.test(line) || line.trim() === '') continue;
    const path = /^ {14}- '([^']+)'\s*$/.exec(line);
    if (path) {
      if (!current) throw new Error(`path entry before area key: ${line}`);
      filters[current].push(path[1]);
      continue;
    }
    // Ignore other indented noise inside the block.
  }
  return filters;
}

export function localCommandsFor(resolvedIds, manifest = loadAreasManifest(), selection = {}) {
  const commands = [];
  const checksOnly = new Set(selection.checksOnly ?? []);
  const byId = new Map(manifest.areas.map((area) => [area.id, area]));
  // Stable order follows manifest declaration order.
  for (const area of manifest.areas) {
    if (!resolvedIds.includes(area.id)) continue;
    for (const entry of area.localCommands ?? []) {
      if (entry.kind === 'test' && checksOnly.has(area.id)) continue;
      commands.push(entry);
    }
  }
  for (const entry of manifest.alwaysLocalCommands ?? []) {
    commands.push(entry);
  }
  // Silence unused — byId kept for future selective always-on.
  void byId;
  return commands;
}

function readChangedFilesFromStdin() {
  const input = readFileSync(0, 'utf8');
  return input.split(/\r?\n/).filter(Boolean);
}

function gitChangedFiles(baseRef) {
  const base = baseRef ?? defaultBase();
  if (!base) return null;
  const result = spawnSync('git', ['diff', '--name-only', `${base}...HEAD`], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: scrubGitEnv(),
  });
  if (result.status !== 0) {
    throw new Error(`git diff failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout.split(/\r?\n/).filter(Boolean);
}

function defaultBase() {
  for (const ref of ['origin/main', 'main']) {
    const check = spawnSync('git', ['rev-parse', '--verify', '--quiet', ref], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: scrubGitEnv(),
    });
    if (check.status === 0) {
      const mb = spawnSync('git', ['merge-base', 'HEAD', ref], {
        cwd: repoRoot,
        encoding: 'utf8',
        env: scrubGitEnv(),
      });
      if (mb.status === 0) return mb.stdout.trim();
    }
  }
  return null;
}

function runCommand(label, command) {
  process.stderr.write(`[verify:changed] ${label}\n`);
  const result = spawnSync(command, {
    cwd: repoRoot,
    encoding: 'utf8',
    shell: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.status !== 0) {
    if (result.stdout) process.stderr.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    process.stderr.write(`[verify:changed] FAILED: ${command}\n`);
    process.exit(result.status === null ? 1 : result.status);
  }
}

function printHelp() {
  process.stdout.write(`Usage: touched-areas.mjs [--shell|--json|--filters|--verify] [files...]

Reads changed paths from argv, else stdin (one path per line), else
git diff against the merge-base with origin/main.

  --shell     KEY=0/1 lines for pre-push eval
  --json      { direct, resolved } JSON (default)
  --filters   dorny-style YAML of ci:true areas (for parity checks)
  --verify    run localCommands for touched areas + always-on gates
  --base REF  git base for auto-diff (default: merge-base with origin/main)
`);
}

function main(argv) {
  const args = [...argv];
  if (args.includes('--help') || args.includes('-h')) {
    printHelp();
    return;
  }

  const mode = args.includes('--shell')
    ? 'shell'
    : args.includes('--filters')
      ? 'filters'
      : args.includes('--verify')
        ? 'verify'
        : 'json';

  let baseRef = null;
  const baseIdx = args.indexOf('--base');
  if (baseIdx !== -1) {
    baseRef = args[baseIdx + 1];
    args.splice(baseIdx, 2);
  }

  const flags = new Set(['--shell', '--json', '--filters', '--verify', '--help', '-h']);
  const positional = args.filter((arg) => !flags.has(arg));

  const manifest = loadAreasManifest();

  if (mode === 'filters') {
    process.stdout.write(toDornyFiltersYaml(manifest));
    return;
  }

  let files = positional;
  // isatty(0), not process.stdin.isTTY: touching process.stdin makes fd 0 non-blocking, and a
  // changed-file list longer than the 64 KB pipe buffer then fails with EAGAIN in readFileSync(0).
  if (files.length === 0 && !isatty(0)) {
    files = readChangedFilesFromStdin();
  }
  if (files.length === 0) {
    const fromGit = gitChangedFiles(baseRef);
    if (fromGit === null) {
      process.stderr.write(
        'touched-areas: no files given and no origin/main to diff — pass paths or --base\n',
      );
      process.exit(2);
    }
    files = fromGit;
  }

  // PRE_PUSH_FULL=1 runs every workspace's tests locally on a root change too.
  const selection = resolveTouchedAreas(files, manifest, {
    full: process.env.PRE_PUSH_FULL === '1',
  });
  const { direct, resolved, checksOnly } = selection;

  if (mode === 'shell') {
    process.stdout.write(toShellFlags(resolved, manifest, selection));
    return;
  }

  if (mode === 'verify') {
    process.stderr.write(
      `[verify:changed] areas: ${resolved.length ? resolved.join(', ') : '(none)'}\n`,
    );
    // Hidden-code first, matching pre-push (#2785).
    runCommand('repo · hidden code', 'node scripts/check-hidden-code.mjs');
    for (const entry of localCommandsFor(resolved, manifest, selection)) {
      runCommand(entry.label, entry.command);
    }
    process.stderr.write('[verify:changed] all gates passed\n');
    return;
  }

  process.stdout.write(`${JSON.stringify({ files, direct, resolved, checksOnly }, null, 2)}\n`);
}

const invokedAsCli =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedAsCli) {
  main(process.argv.slice(2));
}
