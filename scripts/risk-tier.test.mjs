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
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, posix, resolve } from 'node:path';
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
    ['.depot/**', 'scripts/risk-tier.*', 'scripts/ci/main-push-reuse.mjs', 'scripts/lib/scrub-git-env.mjs', 'scripts/ci/check-run-apps.mjs'],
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

// #7055 fix round 1: the lookup runs every repo file it imports, so a change
// to one of them changes the reuse decision as a change to the lookup does.
// Automerge locks each file of that import closure by its exact path, and the
// tests below compute the closure from the source, so a new import in the
// forms the walk reads fails here until it is locked. GATE_CODE_ROOTS lists
// the scripts whose closure must stay locked; the follow-up row adds the other
// gate scripts here.
const GATE_CODE_ROOTS = Object.freeze([MAIN_PUSH_REUSE]);
const SCRUB_GIT_ENV = 'scripts/lib/scrub-git-env.mjs';

// A name right before an operand: a `/` after it starts a regular expression.
const OPERAND_KEYWORDS = new Set([
  'await',
  'case',
  'default',
  'delete',
  'do',
  'else',
  'in',
  'instanceof',
  'new',
  'of',
  'return',
  'throw',
  'typeof',
  'void',
  'yield',
]);
const NAME = /[\p{ID_Start}$_#][\p{ID_Continue}$]*/uy;
const NUMBER = /\d[\w.]*/y;
// By code point, so this file holds no escape of them: LF, CR, LS and PS.
const isLineEnd = (code) => code === 0x0a || code === 0x0d || code === 0x2028 || code === 0x2029;

/**
 * The tokens of a JavaScript file that its imports are read from: names,
 * punctuators and string literals. Comments are dropped, and a template or a
 * regular expression literal is one token whose text is never read. A `/`
 * right after `)`, `]`, `}` or a name other than an operand keyword is read as
 * a division, so a regular expression after `if (...)` or a block is misread.
 * A file the lexer cannot finish throws, naming the file.
 */
function moduleTokens(source, file) {
  const tokens = [];
  const braces = []; // one per open `{`: true when it is a template's `${`
  let i = 0;
  const fail = (what) => {
    throw new Error(`${file}: ${what} at offset ${i}; the walk cannot read it`);
  };
  const punct = (value) => tokens.push({ type: 'punct', value });
  const isProperty = (k) => tokens[k - 1]?.type === 'punct' && ['.', '?.'].includes(tokens[k - 1].value);
  const operandNext = () => {
    const k = tokens.length - 1;
    if (k < 0) return true;
    if (tokens[k].type === 'name') return OPERAND_KEYWORDS.has(tokens[k].value) && !isProperty(k);
    return tokens[k].type === 'punct' && ![')', ']', '}'].includes(tokens[k].value);
  };
  // Template text from i to its closing backtick (one token) or its next `${`.
  const template = () => {
    for (;;) {
      if (i >= source.length) fail('an unterminated template literal');
      if (source[i] === '\\') {
        i += 2;
      } else if (source[i] === '`') {
        i += 1;
        tokens.push({ type: 'template' });
        return;
      } else if (source.startsWith('${', i)) {
        i += 2;
        braces.push(true);
        punct('${');
        return;
      } else {
        i += 1;
      }
    }
  };
  if (source.startsWith('#!')) while (i < source.length && !isLineEnd(source.charCodeAt(i))) i += 1;
  while (i < source.length) {
    const char = source[i];
    if (/\s/.test(char)) {
      i += 1;
    } else if (source.startsWith('//', i)) {
      while (i < source.length && !isLineEnd(source.charCodeAt(i))) i += 1;
    } else if (source.startsWith('/*', i)) {
      const end = source.indexOf('*/', i + 2);
      if (end < 0) fail('an unterminated comment');
      i = end + 2;
    } else if (char === "'" || char === '"') {
      const start = i + 1;
      for (i = start; source[i] !== char; i += source[i] === '\\' ? 2 : 1) {
        if (i >= source.length || source[i] === '\n' || source[i] === '\r') fail('an unterminated string');
      }
      tokens.push({ type: 'string', value: source.slice(start, i) });
      i += 1;
    } else if (char === '`') {
      i += 1;
      template();
    } else if (char === '/' && operandNext()) {
      let inClass = false;
      for (i += 1; inClass || source[i] !== '/'; i += 1) {
        if (i >= source.length || isLineEnd(source.charCodeAt(i))) fail('an unterminated regular expression');
        if (source[i] === '\\') i += 1;
        else if (source[i] === '[') inClass = true;
        else if (source[i] === ']') inClass = false;
      }
      i += 1;
      NAME.lastIndex = i; // the flags
      if (NAME.exec(source)) i = NAME.lastIndex;
      tokens.push({ type: 'regex' });
    } else if (char === '{') {
      braces.push(false);
      punct('{');
      i += 1;
    } else if (char === '}') {
      i += 1;
      if (braces.pop()) template();
      else punct('}');
    } else {
      NAME.lastIndex = i;
      NUMBER.lastIndex = i;
      if (NAME.exec(source)) {
        tokens.push({ type: 'name', value: source.slice(i, NAME.lastIndex) });
        i = NAME.lastIndex;
      } else if (NUMBER.exec(source)) {
        tokens.push({ type: 'number' });
        i = NUMBER.lastIndex;
      } else if (char === '\\') {
        fail('an escaped name');
      } else {
        const optional = source.startsWith('?.', i) && !/\d/.test(source[i + 2] ?? '');
        const value = source.startsWith('...', i) ? '...' : optional ? '?.' : char;
        punct(value);
        i += value.length;
      }
    }
  }
  return tokens;
}

/**
 * The specifiers a JavaScript file loads, in source order: `import ... from`,
 * `import '...'`, `export ... from`, and `import()` or `require()` of one
 * string literal. A use of those it cannot read, such as `import(name)`, and
 * `createRequire` throw, naming the file. A load it does not see as one of
 * these forms, such as `module.require` in a CommonJS file or an import its
 * lexer misreads, is not followed.
 */
function moduleSpecifiers(source, file) {
  const tokens = moduleTokens(source, file);
  const at = (k) => tokens[k] ?? { type: 'end' };
  const isPunct = (k, value) => at(k).type === 'punct' && at(k).value === value;
  const isName = (k, value) => at(k).type === 'name' && (value === undefined || at(k).value === value);
  const fail = (what) => {
    throw new Error(`${file}: ${what}; the walk cannot follow it`);
  };
  const specifiers = [];
  // The token at k must be a string literal with no escape in it.
  const specifier = (k, form) => {
    if (at(k).type !== 'string' || at(k).value.includes('\\')) fail(`${form} without a plain string literal`);
    specifiers.push(at(k).value);
  };
  // The index just past the `}` that closes the `{` at k.
  const pastBraces = (k) => {
    for (let j = k, depth = 0; j < tokens.length; j += 1) {
      if (isPunct(j, '{')) depth += 1;
      else if (isPunct(j, '}') && (depth -= 1) === 0) return j + 1;
    }
    return fail('an unclosed brace');
  };
  for (let k = 0; k < tokens.length; k += 1) {
    if (isName(k, 'createRequire')) fail('createRequire, whose require can take any name');
    if (!isName(k, 'import') && !isName(k, 'export') && !isName(k, 'require')) continue;
    // A property (`x.require`) or an object key (`{ import: 1 }`) loads nothing.
    if (isPunct(k - 1, '.') || isPunct(k - 1, '?.') || isPunct(k + 1, ':')) continue;
    if (isName(k, 'require')) {
      if (!isPunct(k + 1, '(')) continue; // a mention, such as `typeof require`
      specifier(k + 2, 'require()');
      if (!isPunct(k + 3, ')')) fail('require() of more than a string literal');
    } else if (isName(k, 'export')) {
      // `export * from`, `export * as name from` and `export { ... } from`
      // load a file; every other export declares a local name.
      if (isPunct(k + 1, '*')) {
        const from = isName(k + 2, 'as') ? k + 4 : k + 2;
        if (!isName(from, 'from')) fail('an export * it cannot read');
        specifier(from + 1, 'export * from');
      } else if (isPunct(k + 1, '{')) {
        const end = pastBraces(k + 1);
        if (isName(end, 'from')) specifier(end + 1, 'export { } from');
      }
    } else if (isPunct(k + 1, '(')) {
      specifier(k + 2, 'import()');
      if (!isPunct(k + 3, ')') && !isPunct(k + 3, ',')) fail('import() of more than a string literal');
    } else if (isPunct(k + 1, '.')) {
      // import.meta loads nothing.
    } else if (at(k + 1).type === 'string') {
      specifier(k + 1, "import '...'");
    } else {
      // import name, import * as name, import { ... }, or a name and then
      // one of the other two after a comma; then `from` and the specifier.
      let j = k + 1;
      const named = isName(j);
      if (named) j += 1;
      if (!named || isPunct(j, ',')) {
        if (named) j += 1;
        if (isPunct(j, '*') && isName(j + 1, 'as') && isName(j + 2)) j += 3;
        else if (isPunct(j, '{')) j = pastBraces(j);
        else fail('an import statement it cannot read');
      }
      if (!isName(j, 'from')) fail('an import statement it cannot read');
      specifier(j + 1, 'import ... from');
    }
  }
  return specifiers;
}

/**
 * Every repo file the roots load, the roots included, sorted: each import is
 * followed to the file it names, and that file's imports to theirs. A Node
 * built-in is not a repo file. Anything else the walk cannot follow, such as
 * a package, a missing file or a symbolic link, throws, naming the importer.
 */
function importClosure(roots, root = repoRoot) {
  const realRoot = realpathSync(root);
  const found = new Set();
  const pending = roots.map((path) => ({ path, via: `the root ${path}` }));
  while (pending.length > 0) {
    const { path, via } = pending.pop();
    if (found.has(path)) continue;
    const cannot = (why) => new Error(`${via}: ${why}; the walk cannot follow it`);
    if (path === '..' || path.startsWith('../') || posix.isAbsolute(path)) throw cannot(`${path} is outside the repository`);
    let real;
    try {
      real = realpathSync(join(root, path));
    } catch {
      throw cannot(`${path} does not exist`);
    }
    if (real !== join(realRoot, path)) throw cannot(`${path} is reached through a symbolic link`);
    if (!statSync(real).isFile()) throw cannot(`${path} is not a file`);
    found.add(path);
    if (path.endsWith('.json')) continue; // JSON imports nothing
    if (!/\.[cm]?js$/.test(path)) throw cannot(`${path} is not a JavaScript file, so its imports cannot be read`);
    for (const specifier of moduleSpecifiers(readFileSync(real, 'utf8'), path)) {
      if (isBuiltin(specifier)) continue;
      const how = `${path} imports ${JSON.stringify(specifier)}`;
      if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
        throw new Error(`${how}: not a relative path or a Node built-in; the walk cannot follow it`);
      }
      pending.push({ path: posix.normalize(posix.join(posix.dirname(path), specifier)), via: how });
    }
  }
  return [...found].sort();
}

/** Writes `files` (path to text) under a new temporary folder that is removed after the test. */
function fixtureRoot(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'gate-closure-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

test('the closure walk follows each import form to the file it loads, and nothing else (#7055)', (t) => {
  const gate = [
    '#!/usr/bin/env node',
    "import { readFileSync } from 'node:fs';",
    "import path from 'path';",
    "import first from './lib/default.mjs';",
    'import {',
    '  named as alias,',
    '  other,',
    "} from './named.mjs';",
    "import * as everything from './namespace.mjs';",
    "import './side-effect.mjs';",
    "export { reexported } from './export-named.mjs';",
    "export * from './export-star.mjs';",
    "export * as grouped from './export-namespace.mjs';",
    "const later = await import('./dynamic.mjs');",
    "const data = await import('./data.json', { with: { type: 'json' } });",
    "const legacy = require('./legacy.cjs');",
    // Text that names an import is not one: comments, a string, a regular
    // expression, template text, a division, object keys and import.meta.
    "// import commented from './comment.mjs';",
    "/* export * from './block-comment.mjs'; */",
    'const text = "import quoted from \'./string.mjs\'";',
    "const pattern = /import\\('.\\/regex.mjs'\\)/;",
    "const template = `export * from './template.mjs' ${alias}`;",
    "const half = later / 2; // import divided from './division.mjs';",
    'export const keys = { import: 1, require: 2, url: import.meta.url };',
    '',
  ].join('\n');
  const root = fixtureRoot(t, {
    'gate.mjs': gate,
    'lib/default.mjs': "export { shared as default } from '../shared.mjs';\n",
    'shared.mjs': 'export const shared = 1;\n',
    'named.mjs': 'export const named = 1;\nexport const other = 2;\n',
    'namespace.mjs': 'export const value = 1;\n',
    'side-effect.mjs': '',
    'export-named.mjs': 'export const reexported = 1;\n',
    'export-star.mjs': 'export const star = 1;\n',
    'export-namespace.mjs': 'export const value = 1;\n',
    'dynamic.mjs': 'export default 1;\n',
    'data.json': '{}\n',
    'legacy.cjs': 'module.exports = 1;\n',
    // Decoys: a walk that read any of these from the text above lists them.
    'comment.mjs': '',
    'block-comment.mjs': '',
    'string.mjs': '',
    'regex.mjs': '',
    'template.mjs': '',
    'division.mjs': '',
  });
  assert.deepEqual(importClosure(['gate.mjs'], root), [
    'data.json',
    'dynamic.mjs',
    'export-named.mjs',
    'export-namespace.mjs',
    'export-star.mjs',
    'gate.mjs',
    'legacy.cjs',
    'lib/default.mjs',
    'named.mjs',
    'namespace.mjs',
    'shared.mjs',
    'side-effect.mjs',
  ]);
});

// Each is an import the walk cannot follow to one repo file. The walk must
// fail and name the importing file, never skip the import.
const UNFOLLOWABLE_IMPORTS = [
  ['import(name)', "const name = './target.mjs';\nawait import(name);\n", /^gate\.mjs: import\(\) without a plain string literal; the walk cannot follow it$/],
  ['import() of a template', 'await import(`./target.mjs`);\n', /^gate\.mjs: import\(\) without a plain string literal/],
  ['import() of a sum', "await import('./target' + '.mjs');\n", /^gate\.mjs: import\(\) of more than a string literal/],
  ['require(name)', "const name = './target.mjs';\nrequire(name);\n", /^gate\.mjs: require\(\) without a plain string literal/],
  ['createRequire', "import { createRequire } from 'node:module';\nconst load = createRequire(import.meta.url);\n", /^gate\.mjs: createRequire/],
  ['an import it cannot read', "import type { Target } from './target.mjs';\n", /^gate\.mjs: an import statement it cannot read/],
  ['an export * it cannot read', "export * as\n", /^gate\.mjs: an export \* it cannot read/],
  ['an escaped specifier', "import target from './" + '\\' + "u0074arget.mjs';\n", /^gate\.mjs: import \.\.\. from without a plain string literal/],
  ['an unterminated string', "import target from './target.mjs;\n", /^gate\.mjs: an unterminated string/],
  ['a package', "import target from 'some-package';\n", /^gate\.mjs imports "some-package": not a relative path or a Node built-in/],
  ['a missing file', "import target from './missing.mjs';\n", /^gate\.mjs imports "\.\/missing\.mjs": missing\.mjs does not exist/],
  ['a path out of the repository', "import target from '../target.mjs';\n", /^gate\.mjs imports "\.\.\/target\.mjs": \.\.\/target\.mjs is outside the repository/],
  ['a folder', "import target from './folder';\n", /^gate\.mjs imports "\.\/folder": folder is not a file/],
  ['a symbolic link', "import target from './link.mjs';\n", /^gate\.mjs imports "\.\/link\.mjs": link\.mjs is reached through a symbolic link/],
  ['a TypeScript file', "import target from './target.ts';\n", /^gate\.mjs imports "\.\/target\.ts": target\.ts is not a JavaScript file/],
];

test('the closure walk fails, naming the file, on each import form it cannot follow (#7055)', (t) => {
  for (const [label, gate, error] of UNFOLLOWABLE_IMPORTS) {
    const root = fixtureRoot(t, { 'gate.mjs': gate, 'target.mjs': '', 'target.ts': '', 'folder/index.mjs': '' });
    symlinkSync('target.mjs', join(root, 'link.mjs'));
    assert.throws(() => importClosure(['gate.mjs'], root), { message: error }, label);
  }
});

test('every repo file the gate scripts load is locked for automerge, so a change to one cannot merge itself (#7055)', () => {
  const closure = importClosure(GATE_CODE_ROOTS);
  // The control: the walk found the lookup's own import, so the check is not empty.
  assert.ok(closure.includes(SCRUB_GIT_ENV), `the walk found only ${closure.join(', ')}`);
  const config = loadConfig(configPath);
  for (const file of closure) {
    assert.equal(
      evaluateFounderLock([file], config).blocked,
      true,
      `${file} is loaded by ${GATE_CODE_ROOTS.join(', ')} and automerge does not lock it: add its exact path to AUTOMERGE_LOCK_EXTRA_GLOBS`,
    );
  }
  // The gate as automerge runs it refuses a change to any of them, and names each one.
  const run = runFounderLock(['--files', 'knowledge/index.md', ...closure]);
  assert.equal(run.status, 1, `${run.stdout}\n${run.stderr}`);
  assert.equal(run.stdout, `${closure.join('\n')}\n`);
  assert.match(run.stderr, /^founder-locked path; founder merges$/m);
});

const SCRUB_GIT_ENV_UNLOCKED = [
  'scripts/scrub-git-env.test.mjs',
  'scripts/lib/scrub-git-env.test.mjs',
  'scripts/lib/another-helper.mjs',
];

test('the git environment helper entry is an exact path: its test and its neighbours stay unlocked', () => {
  const config = loadConfig(configPath);
  for (const path of SCRUB_GIT_ENV_UNLOCKED) {
    assert.equal(evaluateFounderLock([path], config).blocked, false, path);
    const run = runFounderLock(['--files', path]);
    assert.equal(run.status, 0, `${path}\n${run.stdout}\n${run.stderr}`);
    assert.match(run.stdout, /founder-lock: ok/);
  }
});

// #7062: the lookup imports scripts/ci/check-run-apps.mjs, so that path is
// locked too, by its exact path; the list it reads sits under .depot/**.
const CHECK_RUN_APPS_UNLOCKED = [
  'scripts/ci/check-run-apps.test.mjs',
  'scripts/ci/check-run-apps-notes.md',
  'scripts/lib/check-run-apps.mjs',
];

test('the check-run app list reader entry is an exact path: its near names stay unlocked', () => {
  const config = loadConfig(configPath);
  for (const path of CHECK_RUN_APPS_UNLOCKED) {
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
