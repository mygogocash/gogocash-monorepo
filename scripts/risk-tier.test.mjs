/**
 * risk-tier — classify changed paths into high / medium / low, suggest labels.
 *
 * Suggest only: never auto-apply GitHub labels. High / founder-locked paths
 * must surface as warnings in the advisory CI job, which is not wired into
 * ci-gate.
 *
 * `--founder-locked` is the automerge refusal. It stays fail-closed: a locked
 * path, an unreadable file list, or more than 100 paths blocks. A later low
 * rule for tests or docs cannot exempt a founderLocked glob.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import {
  AUTOMERGE_LOCK_EXTRA_GLOBS,
  classifyPaths,
  evaluateFounderLock,
  FOUNDER_LOCKED_FILE_CAP,
  formatReport,
  loadConfig,
  matchGlob,
  pathsFromPullFileListing,
  suggestedLabels,
  TIER_RANK,
} from './risk-tier.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const script = resolve(here, 'risk-tier.mjs');
const configPath = resolve(here, 'risk-tier.config.json');

test('config maps protected money/auth/release paths to high', () => {
  const config = loadConfig(configPath);
  const highGlobs = new Set(config.rules.filter((r) => r.tier === 'high').map((r) => r.glob));
  for (const needle of [
    '**/withdraw/**',
    '**/referral/**',
    'apps/api/src/brand/brand.service.ts',
    'apps/api/src/auth/**',
    'apps/api/src/pdpa/**',
    'apps/api/src/catalog/**',
    '**/flagged-programme-hold*',
    '.depot/**',
    'scripts/check-commit-provenance*',
    'scripts/release-readiness*',
    'scripts/promote*',
  ]) {
    assert.ok(highGlobs.has(needle), `expected high rule glob ${needle}`);
  }
  assert.ok(
    config.rules.some((r) => r.tier === 'high' && r.founderLocked === true),
    'at least one high rule must be founder-locked',
  );
});

test('matchGlob supports **, *, and exact paths', () => {
  assert.equal(matchGlob('apps/api/src/withdraw/**', 'apps/api/src/withdraw/withdraw.controller.ts'), true);
  assert.equal(matchGlob('apps/api/src/brand/brand.service.ts', 'apps/api/src/brand/brand.service.ts'), true);
  assert.equal(matchGlob('apps/api/src/brand/brand.service.ts', 'apps/api/src/brand/brand.module.ts'), false);
  assert.equal(matchGlob('scripts/promote*', 'scripts/promote.sh'), true);
  assert.equal(matchGlob('scripts/promote*', 'scripts/promote-status.mjs'), true);
  assert.equal(matchGlob('**/*.test.mjs', 'scripts/risk-tier.test.mjs'), true);
  assert.equal(matchGlob('knowledge/**', 'apps/api/src/auth/auth.service.ts'), false);
});

test('withdraw / referral / brand.service / auth / PII classify as high + founder-locked where marked', () => {
  const config = loadConfig(configPath);
  const result = classifyPaths(
    [
      'apps/api/src/withdraw/withdraw.controller.ts',
      'apps/api/src/admin/referrals/referrals.service.ts',
      'apps/api/src/brand/brand.service.ts',
      'apps/api/src/auth/auth.service.ts',
      'apps/api/src/pdpa/pdpa-export.service.ts',
    ],
    config,
  );
  assert.equal(result.tier, 'high');
  assert.equal(result.founderLocked, true);
  assert.ok(result.hits.length >= 5);
  assert.ok(result.hits.every((h) => h.tier === 'high'));
});

test('the money grants\' reviewed-actor check stays founder-locked after its move out of withdraw (#3504 S1)', () => {
  const config = loadConfig(configPath);
  const result = classifyPaths(['apps/api/src/admin/activity/admin-activity.actor.ts'], config);
  assert.equal(result.tier, 'high');
  assert.equal(result.founderLocked, true);
  assert.equal(evaluateFounderLock(['apps/api/src/admin/activity/admin-activity.actor.ts'], config).blocked, true);
});

test('auto-pick, programme hold, catalog stock, ledger/wallet/payout, .depot, provenance scripts are high', () => {
  const config = loadConfig(configPath);
  const paths = [
    'apps/api/src/admin/brand-pages/link-suggestion.util.ts',
    'apps/api/src/affiliate/multi-link-brands.ts',
    'apps/api/src/involve/flagged-programme-hold.service.ts',
    'apps/api/src/catalog/catalog.service.ts',
    'apps/api/src/admin/wallets/wallets.service.ts',
    'apps/api/src/admin/payout-details-expiry/expiry.service.ts',
    'apps/api/src/point/point.controller.ts',
    '.depot/workflows/ci.yml',
    'scripts/check-commit-provenance.mjs',
    'scripts/release-readiness.mjs',
    'scripts/promote.sh',
  ];
  const result = classifyPaths(paths, config);
  assert.equal(result.tier, 'high');
  for (const path of paths) {
    const hit = result.hits.find((h) => h.path === path);
    assert.ok(hit, `missing hit for ${path}`);
    assert.equal(hit.tier, 'high', `${path} must be high`);
  }
});

test('unknown apps/api/src paths default to medium, never low', () => {
  const config = loadConfig(configPath);
  const result = classifyPaths(['apps/api/src/flash-sale/flash-sale.service.ts'], config);
  assert.equal(result.tier, 'medium');
  assert.notEqual(result.tier, 'low');
});

test('packages/contracts is medium; docs/knowledge/tests-only are low', () => {
  const config = loadConfig(configPath);
  assert.equal(classifyPaths(['packages/contracts/src/app-chrome.ts'], config).tier, 'medium');
  assert.equal(classifyPaths(['knowledge/ledger/wallet-state.md'], config).tier, 'low');
  assert.equal(classifyPaths(['docs/GITHUB-ACTIONS-RETIREMENT.md'], config).tier, 'low');
  assert.equal(classifyPaths(['scripts/eas-build-quota-check.test.mjs'], config).tier, 'low');
  assert.equal(
    classifyPaths(['apps/admin/src/components/ui/SomeStyle.module.css'], config).tier,
    'low',
  );
});

test('highest tier across files wins; empty diff is low', () => {
  const config = loadConfig(configPath);
  const mixed = classifyPaths(
    ['knowledge/index.md', 'apps/api/src/flash-sale/flash-sale.service.ts', 'apps/api/src/auth/auth.module.ts'],
    config,
  );
  assert.equal(mixed.tier, 'high');
  assert.ok(TIER_RANK.high > TIER_RANK.medium);
  assert.equal(classifyPaths([], config).tier, 'low');
  assert.equal(classifyPaths([], config).founderLocked, false);
});

test('suggestedLabels returns existing label names and never claims to apply them', () => {
  const config = loadConfig(configPath);
  const high = classifyPaths(['apps/api/src/withdraw/withdraw.service.ts'], config);
  assert.deepEqual(suggestedLabels(high, config), ['high-risk', 'proof-required']);
  const medium = classifyPaths(['apps/api/src/flash-sale/flash-sale.service.ts'], config);
  assert.deepEqual(suggestedLabels(medium, config), ['medium-risk']);
  const report = formatReport(high, config);
  assert.match(report, /SUGGEST/i);
  assert.match(report, /do not auto-apply/i);
  assert.doesNotMatch(report, /label (applied|created|updated)/i);
});

test('CLI --files prints JSON with tier, reasons, suggestedLabels', () => {
  const run = spawnSync(
    process.execPath,
    [
      script,
      '--files',
      'apps/api/src/withdraw/withdraw.controller.ts',
      'knowledge/index.md',
      '--json',
    ],
    { encoding: 'utf8', cwd: repoRoot },
  );
  assert.equal(run.status, 0, run.stderr);
  const payload = JSON.parse(run.stdout);
  assert.equal(payload.tier, 'high');
  assert.equal(payload.founderLocked, true);
  assert.ok(Array.isArray(payload.suggestedLabels));
  assert.ok(payload.suggestedLabels.includes('high-risk'));
  assert.equal(payload.appliedLabels, false);
});

test('CLI --warn emits ::warning:: on stderr for protected hits and stays exit 0', () => {
  const run = spawnSync(
    process.execPath,
    [script, '--files', 'apps/api/src/auth/auth.service.ts', '--warn'],
    { encoding: 'utf8', cwd: repoRoot },
  );
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /::warning::risk-tier high/);
  assert.match(run.stdout, /do not auto-apply/i);
});

test('advisory risk-tier job exists in ci.yml and is NOT wired into ci-gate', () => {
  const ci = readFileSync(resolve(repoRoot, '.depot/workflows/ci.yml'), 'utf8');
  assert.match(ci, /^\s{2}risk-tier:/m, 'ci.yml must define an advisory risk-tier job');
  assert.match(ci, /node scripts\/risk-tier\.mjs[^\n]*--warn/, 'risk-tier job must pass --warn (emits ::warning:: at runtime)');
  assert.match(ci, /never apply|suggestions only|do not apply/i, 'job must state labels are suggestions only');

  const gateStart = ci.search(/^\s{2}ci-gate:/m);
  assert.notEqual(gateStart, -1);
  const gateRest = ci.slice(gateStart);
  const nextJob = gateRest.slice(1).search(/^\s{2}[a-zA-Z0-9_-]+:/m);
  const gate = nextJob === -1 ? gateRest : gateRest.slice(0, 1 + nextJob);
  assert.doesNotMatch(gate, /\brisk-tier\b/, 'ci-gate must not depend on or inspect risk-tier');
});

test('PR template asks for risk tier + verification sections', () => {
  const body = readFileSync(resolve(repoRoot, '.github/pull_request_template.md'), 'utf8');
  assert.match(body, /Risk tier/i);
  assert.match(body, /Verification|Test-first|RED/i);
  assert.match(body, /Blast radius/i);
  assert.match(body, /Proof/i);
});

const REFUSAL = 'founder-locked path; founder merges';

function runFounderLock(args) {
  return spawnSync(process.execPath, [script, '--founder-locked', ...args], {
    encoding: 'utf8',
    cwd: repoRoot,
  });
}

test('founder-lock blocks a founder-locked file and the automerge extras', () => {
  const lockedPaths = [
    'apps/api/src/withdraw/withdraw.controller.ts',
    'apps/api/src/brand/brand.service.ts',
    'apps/api/src/withdraw/withdraw.service.test.ts',
    '.depot/workflows/automerge.yml',
    'scripts/risk-tier.mjs',
    'scripts/risk-tier.config.json',
    'scripts/risk-tier.test.mjs',
  ];
  for (const path of lockedPaths) {
    const run = runFounderLock(['--files', 'knowledge/index.md', path]);
    const output = `${run.stdout}\n${run.stderr}`;
    assert.notEqual(run.status, 0, `${path} must block automerge\n${output}`);
    assert.match(output, new RegExp(path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(output, new RegExp(REFUSAL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.doesNotMatch(run.stdout, /knowledge\/index\.md/, `${path} must not list an unlocked file`);
  }
});

test('founder-lock allows a non-locked file', () => {
  const run = runFounderLock([
    '--files',
    'knowledge/delivery/deploy-lanes.md',
    'apps/api/src/flash-sale/flash-sale.service.ts',
    'docs/depot.md',
  ]);
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /founder-lock: ok/);
  assert.doesNotMatch(`${run.stdout}\n${run.stderr}`, /founder-locked path; founder merges/);
});

test('founder-lock blocks when the changed-file list cannot be computed', () => {
  const run = runFounderLock(['--base', 'refs/does-not-exist-founder-lock', '--head', 'HEAD']);
  const output = `${run.stdout}\n${run.stderr}`;
  assert.notEqual(run.status, 0, output);
  assert.match(run.stderr, /founder-lock: unreadable/);
  assert.match(output, /founder-locked path; founder merges/);
});

test('founder-lock matches founderLocked globs even when an earlier rule is unlocked', () => {
  const config = loadConfig(configPath);
  assert.equal(evaluateFounderLock(null, config).reason, 'unreadable');
  assert.equal(evaluateFounderLock(['docs/depot.md'], config, { error: new Error('git failed') }).blocked, true);

  const reordered = {
    ...config,
    rules: [
      { glob: '**/*.test.ts', tier: 'low', reason: 'tests only' },
      { glob: '**/*.md', tier: 'low', reason: 'docs only' },
      ...config.rules.filter((rule) => rule.founderLocked === true),
    ],
  };
  const decision = evaluateFounderLock(
    ['apps/api/src/withdraw/withdraw.service.test.ts', 'docs/depot.md'],
    reordered,
  );
  assert.equal(decision.blocked, true);
  assert.equal(decision.reason, 'locked');
  assert.deepEqual(decision.locked, ['apps/api/src/withdraw/withdraw.service.test.ts']);

  const renamed = pathsFromPullFileListing(
    'docs/moved.md\tapps/api/src/withdraw/withdraw.service.ts\n',
  );
  const renameDecision = evaluateFounderLock(renamed, config);
  assert.equal(renameDecision.blocked, true);
  assert.ok(renameDecision.locked.includes('apps/api/src/withdraw/withdraw.service.ts'));
  assert.throws(() => pathsFromPullFileListing('not-tsv\n'), /malformed file list/);
});

test('founder-lock blocks when more than 100 files change and allows exactly 100', () => {
  assert.equal(FOUNDER_LOCKED_FILE_CAP, 100);
  assert.deepEqual(
    [...AUTOMERGE_LOCK_EXTRA_GLOBS],
    ['.depot/**', 'scripts/risk-tier.*', 'scripts/ci/main-push-reuse.mjs'],
  );
  const oneHundred = Array.from({ length: FOUNDER_LOCKED_FILE_CAP }, (_, i) => `docs/founder-lock-cap-${i}.md`);
  const allowed = runFounderLock(['--files', ...oneHundred]);
  assert.equal(allowed.status, 0, `${allowed.stdout}\n${allowed.stderr}`);

  const tooMany = runFounderLock(['--files', ...oneHundred, 'docs/founder-lock-cap-extra.md']);
  const output = `${tooMany.stdout}\n${tooMany.stderr}`;
  assert.notEqual(tooMany.status, 0, output);
  assert.match(tooMany.stderr, /founder-lock: too-many-files/);
  assert.match(output, /founder-locked path; founder merges/);
  assert.doesNotMatch(tooMany.stdout, /docs\/founder-lock-cap-0\.md/);
});

// #7040 first pass F7: the main push reuse lookup decides whether a push to
// main re-runs CI or reuses the pull request's result, so automerge refuses a
// change to it as it refuses gate code. The entry is one exact path.
const MAIN_PUSH_REUSE = 'scripts/ci/main-push-reuse.mjs';

const MAIN_PUSH_REUSE_UNLOCKED = [
  'scripts/ci/api-test-shards.mjs',
  'scripts/ci/main-push-reuse.test.mjs',
  'scripts/ci/main-push-reuse-notes.md',
];

test('founder-lock refuses a change to the main push reuse lookup, as it refuses gate code (#7040 F7)', () => {
  const run = runFounderLock(['--files', 'knowledge/index.md', MAIN_PUSH_REUSE]);
  const output = `${run.stdout}\n${run.stderr}`;
  assert.equal(run.status, 1, output);
  assert.equal(run.stdout, `${MAIN_PUSH_REUSE}\n`);
  assert.match(run.stderr, /^founder-locked path; founder merges$/m);
  assert.match(run.stderr, /^founder-lock: locked$/m);
  assert.deepEqual(evaluateFounderLock([MAIN_PUSH_REUSE], loadConfig(configPath)), {
    blocked: true,
    locked: [MAIN_PUSH_REUSE],
    reason: 'locked',
  });
});

test('the main push reuse entry is an exact path: its neighbours in scripts/ci/ stay unlocked', () => {
  const config = loadConfig(configPath);
  for (const path of MAIN_PUSH_REUSE_UNLOCKED) {
    assert.equal(evaluateFounderLock([path], config).blocked, false, path);
    const run = runFounderLock(['--files', path]);
    assert.equal(run.status, 0, `${path}\n${run.stdout}\n${run.stderr}`);
    assert.match(run.stdout, /founder-lock: ok/);
  }
});

const CI_REVIEWER_LOCKED_PATHS = [
  'scripts/ci-reviewer/runner.mjs',
  'scripts/ci-reviewer/accounts.json',
  'scripts/ci-reviewer/lib/x.mjs',
  'scripts/ci-workflows.test.mjs',
];

test('automerge gate locks the CI reviewer runner and the workflow contract test', () => {
  const run = spawnSync(
    process.execPath,
    [
      script,
      '--founder-locked',
      '--files',
      'scripts/ci-reviewer/runner.mjs',
      'scripts/ci-workflows.test.mjs',
    ],
    { encoding: 'utf8', cwd: repoRoot },
  );
  const output = `${run.stdout}\n${run.stderr}`;
  assert.equal(run.status, 1, output);
  assert.match(run.stdout, /^scripts\/ci-reviewer\/runner\.mjs$/m);
  assert.match(run.stdout, /^scripts\/ci-workflows\.test\.mjs$/m);
  assert.match(output, /founder-locked path; founder merges/);
});

test('CI reviewer files and the workflow contract test are tier high and founder-locked', () => {
  const config = loadConfig(configPath);
  for (const path of CI_REVIEWER_LOCKED_PATHS) {
    const result = classifyPaths([path], config);
    assert.equal(result.tier, 'high', path);
    assert.equal(result.founderLocked, true, path);
    const hit = result.hits.find((entry) => entry.path === path);
    assert.ok(hit, path);
    assert.equal(hit.tier, 'high', path);
    assert.equal(hit.founderLocked, true, path);
  }
});

test('CI reviewer lock globs do not lock a sibling note or the workflows script', () => {
  const config = loadConfig(configPath);
  for (const path of ['scripts/ci-reviewer-notes.md', 'scripts/ci-workflows.mjs']) {
    const result = classifyPaths([path], config);
    assert.equal(result.founderLocked, false, path);
    assert.equal(evaluateFounderLock([path], config).blocked, false, path);
    const run = runFounderLock(['--files', path]);
    assert.equal(run.status, 0, `${path}\n${run.stdout}\n${run.stderr}`);
    assert.match(run.stdout, /founder-lock: ok/);
  }
});

const HIDDEN_CODE_CHECK = 'scripts/check-hidden-code.mjs';

const HIDDEN_CODE_CHECK_UNLOCKED = [
  'scripts/check-hidden-code.test.mjs',
  'scripts/check-hidden-code-notes.md',
  'scripts/check-hidden.mjs',
  'scripts/check-hidden-codeX/a.mjs',
];

/** Scratch-copy mutant: RISK_TIER_CONFIG points these tests at a copy. Unset, they use the repo config. */
function hiddenCodeConfigPath() {
  return process.env.RISK_TIER_CONFIG ? resolve(process.env.RISK_TIER_CONFIG) : configPath;
}

function runHiddenCodeGate(file) {
  const args = [script, '--founder-locked'];
  if (process.env.RISK_TIER_CONFIG) args.push('--config', hiddenCodeConfigPath());
  args.push('--files', file);
  return spawnSync(process.execPath, args, { encoding: 'utf8', cwd: repoRoot });
}

test('automerge gate locks the hidden-code check the CI reviewer runs', () => {
  const run = runHiddenCodeGate(HIDDEN_CODE_CHECK);
  const output = `${run.stdout}\n${run.stderr}`;
  assert.equal(run.status, 1, output);
  assert.match(run.stdout, /^scripts\/check-hidden-code\.mjs$/m);
  assert.match(output, /founder-locked path; founder merges/);
});

test('the hidden-code check is tier high and founder-locked', () => {
  const config = loadConfig(hiddenCodeConfigPath());
  const result = classifyPaths([HIDDEN_CODE_CHECK], config);
  assert.equal(result.tier, 'high', HIDDEN_CODE_CHECK);
  assert.equal(result.founderLocked, true, HIDDEN_CODE_CHECK);
  const hit = result.hits.find((entry) => entry.path === HIDDEN_CODE_CHECK);
  assert.ok(hit, HIDDEN_CODE_CHECK);
  assert.equal(hit.tier, 'high', HIDDEN_CODE_CHECK);
  assert.equal(hit.founderLocked, true, HIDDEN_CODE_CHECK);
  assert.equal(hit.glob, HIDDEN_CODE_CHECK);
});

test('the hidden-code check glob does not lock a sibling test, note, or near name', () => {
  const config = loadConfig(hiddenCodeConfigPath());
  for (const path of HIDDEN_CODE_CHECK_UNLOCKED) {
    const result = classifyPaths([path], config);
    assert.equal(result.founderLocked, false, path);
    assert.equal(evaluateFounderLock([path], config).blocked, false, path);
    const run = runHiddenCodeGate(path);
    assert.equal(run.status, 0, `${path}\n${run.stdout}\n${run.stderr}`);
    assert.match(run.stdout, /founder-lock: ok/);
  }
});
