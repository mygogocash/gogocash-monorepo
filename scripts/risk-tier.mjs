#!/usr/bin/env node
/**
 * risk-tier — suggest a PR risk tier from changed paths.
 *
 * Reads scripts/risk-tier.config.json (ordered glob → tier rules; first match
 * wins). Emits a suggested label name only — never applies GitHub labels.
 *
 * Exit 0 always for classification (advisory). Exit 2 only when the config or
 * git invocation itself is unusable.
 */
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const TIER_RANK = Object.freeze({ low: 0, medium: 1, high: 2 });
const TIERS = /** @type {const} */ (['low', 'medium', 'high']);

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

function parseArgs(argv) {
  const out = {
    base: process.env.RISK_TIER_BASE || 'origin/main',
    head: process.env.RISK_TIER_HEAD || 'HEAD',
    json: false,
    files: null,
    config: DEFAULT_CONFIG,
    warn: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') out.json = true;
    else if (arg === '--warn') out.warn = true;
    else if (arg === '--base') out.base = argv[++i];
    else if (arg === '--head') out.head = argv[++i];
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

export function main(argv = process.argv.slice(2), { stdout = process.stdout, stderr = process.stderr } = {}) {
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
        'Suggests a risk tier and label names from changed paths. Does not apply labels.\n',
    );
    return 0;
  }

  let config;
  try {
    config = loadConfig(args.config);
  } catch (err) {
    stderr.write(`${err.message}\n`);
    return 2;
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
