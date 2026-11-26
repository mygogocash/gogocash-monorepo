#!/usr/bin/env node
/**
 * risk-tier — suggest a PR risk tier from changed paths.
 *
 * Reads scripts/risk-tier.config.json (ordered glob → tier rules; first match
 * wins). Emits a suggested label name only — never applies GitHub labels.
 *
 * Exit 0 always for classification (advisory). Exit 2 only when the config or
 * git invocation itself is unusable.
 *
 * `--founder-locked` is the automerge gate, not the advisory classifier.
 * It exits 0 only when the changed-file list was computed, contains at most
 * 100 paths, and none of those paths match a `founderLocked: true` glob.
 * `.depot/**`, `scripts/risk-tier.*`, `scripts/ci/main-push-reuse.mjs` and
 * every repo file the reuse script imports are locked even when their config
 * rule is not `founderLocked`: the reuse script decides whether a push to
 * main re-runs CI or reuses the pull request's result, and that decision runs
 * the files it imports. A test in risk-tier.test.mjs computes those imports
 * from the source and fails when one is not locked; no CI job runs it yet.
 * An unreadable list or a longer list exits non-zero (fail closed). Matching
 * is any founderLocked glob, not first-match, so a later low rule cannot
 * exempt a locked path.
 */
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const TIER_RANK = Object.freeze({ low: 0, medium: 1, high: 2 });
const TIERS = /** @type {const} */ (['low', 'medium', 'high']);

/** Automerge refuses when the inspected path list is longer than this. */
export const FOUNDER_LOCKED_FILE_CAP = 100;

/**
 * Locked for automerge even when the config rule is not `founderLocked`.
 * Keeps a PR from editing the gate or the classifier and then merging itself
 * while `main`'s copy of this script is what automerge runs.
 * `scripts/ci/main-push-reuse.mjs` decides whether a push to main re-runs CI
 * or reuses the pull request's result, so a change to it is gate code too
 * (#7040 F7). The reuse decision also runs every repo file that script
 * imports, so each of those is locked by its exact path as well (#7055). The
 * closure test in risk-tier.test.mjs computes those imports from the source
 * and fails when one is not locked. The reuse script and each file it imports
 * are exact paths: the rest of `scripts/ci/` and `scripts/lib/` stays unlocked.
 */
export const AUTOMERGE_LOCK_EXTRA_GLOBS = Object.freeze([
  '.depot/**',
  'scripts/risk-tier.*',
  'scripts/ci/main-push-reuse.mjs',
  // Imported by scripts/ci/main-push-reuse.mjs: the reuse decision runs it
  // to build the environment of every git call the script makes.
  'scripts/lib/scrub-git-env.mjs',
  // Imported by scripts/ci/main-push-reuse.mjs: the reuse decision runs it
  // to load the accepted check-run app list (.depot/check-run-apps.json) and
  // to decide which check runs count.
  'scripts/ci/check-run-apps.mjs',
]);

const FOUNDER_LOCK_REFUSAL = 'founder-locked path; founder merges';

const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_CONFIG = resolve(here, 'risk-tier.config.json');

/** Escape a string for use inside a RegExp character class / literal. */
function escapeRegExp(raw) {
  return String(raw).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Minimal gitignore-style glob → RegExp. Supports `**`, `*`, and `?`.
 * Patterns without `/` still match anywhere in the path (basename or segment).
 */
export function matchGlob(pattern, filePath) {
  const norm = String(filePath).replaceAll('\\', '/');
  const pat = String(pattern).replaceAll('\\', '/');

  let regexSource = '^';
  for (let i = 0; i < pat.length; ) {
    if (pat.startsWith('**/', i)) {
      regexSource += '(?:.*/)?';
      i += 3;
      continue;
    }
    if (pat.startsWith('**', i)) {
      regexSource += '.*';
      i += 2;
      continue;
    }
    if (pat[i] === '*') {
      regexSource += '[^/]*';
      i += 1;
      continue;
    }
    if (pat[i] === '?') {
      regexSource += '[^/]';
      i += 1;
      continue;
    }
    regexSource += escapeRegExp(pat[i]);
    i += 1;
  }
  regexSource += '$';
  return new RegExp(regexSource).test(norm);
}

export function loadConfig(configPath = DEFAULT_CONFIG) {
  const raw = JSON.parse(readFileSync(configPath, 'utf8'));
  if (!raw || !Array.isArray(raw.rules) || raw.rules.length === 0) {
    throw new Error(`risk-tier config at ${configPath} must declare a non-empty rules array`);
  }
  for (const rule of raw.rules) {
    if (!rule.glob || !TIERS.includes(rule.tier)) {
      throw new Error(`invalid risk-tier rule: ${JSON.stringify(rule)}`);
    }
  }
  return {
    labels: {
      high: raw.labels?.high ?? 'high-risk',
      medium: raw.labels?.medium ?? 'medium-risk',
      low: raw.labels?.low ?? 'low-risk',
    },
    rules: raw.rules,
  };
}

function firstMatchingRule(path, rules) {
  for (const rule of rules) {
    if (matchGlob(rule.glob, path)) return rule;
  }
  return null;
}

/**
 * @param {string[]} paths
 * @param {{ rules: Array<{glob:string,tier:string,founderLocked?:boolean,reason?:string}>, labels: Record<string,string> }} config
 */
export function classifyPaths(paths, config) {
  const hits = [];
  let tier = 'low';
  let founderLocked = false;

  for (const path of paths) {
    const norm = String(path).replaceAll('\\', '/');
    const rule = firstMatchingRule(norm, config.rules);
    if (!rule) {
      hits.push({
        path: norm,
        tier: 'low',
        founderLocked: false,
        reason: 'no matching rule (default low)',
        glob: null,
      });
      continue;
    }
    const hit = {
      path: norm,
      tier: rule.tier,
      founderLocked: rule.founderLocked === true,
      reason: rule.reason ?? rule.glob,
      glob: rule.glob,
    };
    hits.push(hit);
    if (TIER_RANK[hit.tier] > TIER_RANK[tier]) tier = hit.tier;
    if (hit.founderLocked) founderLocked = true;
  }

  const reasons = [
    ...new Set(hits.filter((h) => TIER_RANK[h.tier] === TIER_RANK[tier]).map((h) => h.reason)),
  ];

  return {
    tier,
    founderLocked,
    reasons,
    hits,
    protectedHits: hits.filter((h) => h.tier === 'high' || h.founderLocked),
  };
}

function pathIsFounderLocked(filePath, config) {
  for (const rule of config.rules) {
    if (rule.founderLocked === true && matchGlob(rule.glob, filePath)) return true;
  }
  for (const glob of AUTOMERGE_LOCK_EXTRA_GLOBS) {
    if (matchGlob(glob, filePath)) return true;
  }
  return false;
}

/**
 * Automerge decision for an already-computed path list.
 * `opts.error` or a non-array list is unreadable (fail closed).
 * More than FOUNDER_LOCKED_FILE_CAP unique paths is too-many-files (fail closed)
 * and does not return a partial allow-list.
 * @param {string[] | null | undefined} paths
 * @param {{ rules: Array<{glob:string,founderLocked?:boolean}> }} config
 * @param {{ error?: unknown }} [opts]
 */
export function evaluateFounderLock(paths, config, opts = {}) {
  if (opts.error || !Array.isArray(paths)) {
    return { blocked: true, locked: [], reason: 'unreadable' };
  }
  const unique = [];
  const seen = new Set();
  for (const path of paths) {
    const norm = String(path).replaceAll('\\', '/').replace(/^\.\//, '');
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    unique.push(norm);
  }
  if (unique.length > FOUNDER_LOCKED_FILE_CAP) {
    return { blocked: true, locked: [], reason: 'too-many-files' };
  }
  const locked = unique.filter((filePath) => pathIsFounderLocked(filePath, config)).sort();
  return {
    blocked: locked.length > 0,
    locked,
    reason: locked.length > 0 ? 'locked' : 'ok',
  };
}

export function suggestedLabels(result, config) {
  const labels = [config.labels[result.tier] ?? `risk:${result.tier}`];
  if (result.founderLocked) labels.push('proof-required');
  return [...new Set(labels)];
}

export function formatReport(result, config) {
  const labels = suggestedLabels(result, config);
  const lines = [
    `Risk tier: ${result.tier}`,
    `Founder-locked path hit: ${result.founderLocked ? 'yes' : 'no'}`,
    `SUGGESTED labels (do not auto-apply): ${labels.join(', ')}`,
    'Reasons:',
  ];
  if (result.reasons.length === 0) {
    lines.push('  (no changed paths)');
  } else {
    for (const reason of result.reasons) lines.push(`  - ${reason}`);
  }
  if (result.protectedHits.length > 0) {
    lines.push('Protected / high paths:');
    for (const hit of result.protectedHits) {
      lines.push(`  - ${hit.path} (${hit.reason}${hit.founderLocked ? '; founder-locked' : ''})`);
    }
  }
  lines.push('appliedLabels: false');
  return lines.join('\n');
}

function changedPathsFromGit({ base, head }) {
  const range = `${base}...${head}`;
  const run = spawnSync('git', ['diff', '--name-only', range], {
    encoding: 'utf8',
    cwd: resolve(here, '..'),
  });
  if (run.status !== 0) {
    const err = (run.stderr || run.stdout || '').trim() || `git diff failed for ${range}`;
    throw new Error(err);
  }
  return run.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

function changedPathsFromPullRequest({ repo, pr }) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(String(repo || ''))) {
    throw new Error('founder-lock: unreadable (invalid repo)');
  }
  if (!/^[0-9]+$/.test(String(pr || ''))) {
    throw new Error('founder-lock: unreadable (invalid pr)');
  }
  const run = spawnSync(
    'gh',
    [
      'api',
      '--paginate',
      `repos/${repo}/pulls/${pr}/files?per_page=100`,
      '--jq',
      '.[] | [.filename, (.previous_filename // "")] | @tsv',
    ],
    { encoding: 'utf8', cwd: resolve(here, '..') },
  );
  if (run.error) throw new Error(run.error.message);
  if (run.status !== 0) {
    const err = (run.stderr || run.stdout || '').trim() || `gh api failed for PR ${pr}`;
    throw new Error(err);
  }
  return pathsFromPullFileListing(run.stdout);
}

/** TSV rows from `gh api --jq` pulls/files: filename, then previous_filename. */
export function pathsFromPullFileListing(stdout) {
  const paths = [];
  for (const line of String(stdout).split('\n')) {
    if (!line.trim()) continue;
    const tab = line.indexOf('\t');
    if (tab === -1) throw new Error('founder-lock: unreadable (malformed file list)');
    const filename = line.slice(0, tab).trim();
    const previous = line.slice(tab + 1).trim();
    if (!filename) throw new Error('founder-lock: unreadable (missing filename)');
    paths.push(filename);
    if (previous && previous !== filename) paths.push(previous);
  }
  return paths;
}

function parseArgs(argv) {
  const out = {
    base: process.env.RISK_TIER_BASE || 'origin/main',
    head: process.env.RISK_TIER_HEAD || 'HEAD',
    json: false,
    files: null,
    config: DEFAULT_CONFIG,
    warn: false,
    founderLocked: false,
    repo: process.env.REPO || '',
    pr: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') out.json = true;
    else if (arg === '--warn') out.warn = true;
    else if (arg === '--founder-locked') out.founderLocked = true;
    else if (arg === '--base') out.base = argv[++i];
    else if (arg === '--head') out.head = argv[++i];
    else if (arg === '--repo') out.repo = argv[++i];
    else if (arg === '--pr') out.pr = argv[++i];
    else if (arg === '--config') out.config = argv[++i];
    else if (arg === '--files') {
      out.files = [];
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        out.files.push(argv[++i]);
      }
    } else if (arg === '--help' || arg === '-h') {
      out.help = true;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return out;
}

function main(argv = process.argv.slice(2), { stdout = process.stdout, stderr = process.stderr } = {}) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    stderr.write(`${err.message}\n`);
    return 2;
  }
  if (args.help) {
    stdout.write(
      'Usage: node scripts/risk-tier.mjs [--base REF] [--head REF] [--files PATH...] [--json] [--warn]\n' +
        '       node scripts/risk-tier.mjs --founder-locked [--files PATH... | --pr N --repo OWNER/NAME | --base REF --head REF]\n' +
        'Suggests a risk tier and label names from changed paths. Does not apply labels.\n' +
        '--founder-locked exits non-zero when a path is founder-locked, the file list cannot be computed, or it exceeds 100 paths.\n',
    );
    return 0;
  }

  let config;
  try {
    config = loadConfig(args.config);
  } catch (err) {
    if (args.founderLocked) {
      stderr.write(`${FOUNDER_LOCK_REFUSAL}\n`);
      stderr.write('founder-lock: unreadable\n');
    }
    stderr.write(`${err.message}\n`);
    return 2;
  }

  if (args.founderLocked) {
    let paths;
    try {
      if (args.files) paths = args.files;
      else if (args.pr) paths = changedPathsFromPullRequest({ repo: args.repo, pr: args.pr });
      else paths = changedPathsFromGit({ base: args.base, head: args.head });
    } catch (err) {
      stderr.write(`${FOUNDER_LOCK_REFUSAL}\n`);
      stderr.write('founder-lock: unreadable\n');
      stderr.write(`${err.message}\n`);
      return 2;
    }
    const decision = evaluateFounderLock(paths, config);
    if (decision.blocked) {
      stderr.write(`${FOUNDER_LOCK_REFUSAL}\n`);
      stderr.write(`founder-lock: ${decision.reason}\n`);
      if (decision.locked.length > 0) stdout.write(`${decision.locked.join('\n')}\n`);
      return decision.reason === 'unreadable' ? 2 : 1;
    }
    stdout.write('founder-lock: ok\n');
    return 0;
  }

  let paths;
  try {
    paths = args.files ?? changedPathsFromGit({ base: args.base, head: args.head });
  } catch (err) {
    stderr.write(`${err.message}\n`);
    return 2;
  }

  const result = classifyPaths(paths, config);
  const labels = suggestedLabels(result, config);
  const payload = {
    tier: result.tier,
    founderLocked: result.founderLocked,
    reasons: result.reasons,
    suggestedLabels: labels,
    appliedLabels: false,
    protectedHits: result.protectedHits,
    hits: result.hits,
  };

  if (args.json) {
    stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    stdout.write(`${formatReport(result, config)}\n`);
  }

  if (args.warn && result.protectedHits.length > 0) {
    for (const hit of result.protectedHits) {
      stderr.write(
        `::warning::risk-tier ${hit.tier}${hit.founderLocked ? ' (founder-locked)' : ''}: ${hit.path} — ${hit.reason}. Suggested labels only; do not auto-apply.\n`,
      );
    }
  }

  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
