import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keywordHits, expandBraces, opusGlobsFromCodeRabbit, prFiles, route, rulesAtRef } from '../review-route.mjs';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'review-route.mjs');
const cli = (...argv) => spawnSync(process.execPath, [CLI, ...argv], { encoding: 'utf8' });

// The real rules: REPO_DIR, or the checkout this file sits in. No test skips without them
// (#7344 CodeRabbit): the first test fails instead.
const HERE = dirname(fileURLToPath(import.meta.url));
const TOP = spawnSync('git', ['-C', HERE, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
const REPO = process.env.REPO_DIR || (TOP.status === 0 ? TOP.stdout.trim() : '');
const RULES = ['scripts/risk-tier.mjs', 'scripts/risk-tier.config.json', '.coderabbit.yaml'];

test('the real rules are found (REPO_DIR or this checkout)', () => {
  assert.ok(REPO, 'set REPO_DIR to the primary checkout');
  for (const f of RULES) assert.ok(existsSync(join(REPO, f)), `${f} in ${REPO}`);
});

test('whole-word list does not fire inside other words', () => {
  assert.deepEqual(keywordHits('apps/api/src/health/endpoint.controller.ts'), []);
  assert.deepEqual(keywordHits('apps/api/src/ops/generate-report.operator.ts'), []);
  assert.deepEqual(keywordHits('apps/api/src/point/point.service.ts'), ['point']);
  assert.deepEqual(keywordHits('apps/api/src/search-terms/x.ts'), ['terms']);
});

test('docs and knowledge never trip the words', () => {
  assert.deepEqual(keywordHits('docs/agents/lessons/money/2026-11-01-wallet.md'), []);
  assert.deepEqual(keywordHits('knowledge/ledger/points.md'), []);
});

test('Neon money tables trip the words', () => {
  assert.ok(keywordHits('apps/api/src/data-access/postgres/migrations/0026_user_mycashbacks.sql').includes('cashback'));
  assert.ok(keywordHits('apps/api/src/data-access/postgres/migrations/0042_gogopass_billing.sql').includes('billing'));
  assert.ok(keywordHits('apps/api/src/user/user-erasure.mongo.adapter.ts').includes('erasure'));
});

test('braces expand, nested too', () => {
  assert.deepEqual(expandBraces('a/{b,c}/**'), ['a/b/**', 'a/c/**']);
  assert.deepEqual(expandBraces('x/{a,b}/{c,d}'), ['x/a/c', 'x/a/d', 'x/b/c', 'x/b/d']);
});

test('only path rules naming the Opus review are taken', () => {
  const yaml = [
    'reviews:',
    '  path_instructions:',
    '    - path: "apps/api/src/{withdraw,point}/**"',
    '      instructions: |',
    '        Money. This PR also needs the binding Claude Opus review.',
    '    - path: "apps/app/**"',
    '      instructions: |',
    '        App rules.',
    'chat:',
    '  auto_reply: true',
  ].join('\n');
  assert.deepEqual(opusGlobsFromCodeRabbit(yaml), ['apps/api/src/withdraw/**', 'apps/api/src/point/**']);
});

test('fails closed on an empty or oversized list', async () => {
  assert.equal((await route([], REPO)).route, 'opus');
  const many = Array.from({ length: 301 }, (_, i) => `docs/x${i}.md`);
  assert.equal((await route(many, REPO)).route, 'opus');
});

test('routes against the real repo config', async () => {
  assert.equal((await route(['docs/runbooks/x.md'], REPO)).route, 'bots');
  assert.equal((await route(['apps/api/src/brand/brand.service.ts'], REPO)).route, 'opus');
  assert.equal((await route(['apps/api/src/customer-billing/a.ts'], REPO)).route, 'opus');
  assert.equal((await route(['apps/app/src/auth/login.tsx'], REPO)).route, 'opus');
  assert.equal((await route(['.depot/workflows/ci.yml'], REPO)).route, 'opus');
  // Opus is the default: code off the bots-only list goes to Opus with no other reason.
  for (const f of ['apps/api/src/scheduler-health/a.ts', 'apps/admin/src/redesign/banners/page.tsx', 'apps/api/src/common/api-csp.ts',
    'apps/api/src/main.ts', 'apps/admin/src/lib/backendProxy.ts', 'apps/admin/src/proxy.ts', 'packages/admin-mcp/src/index.ts',
    'scripts/backup/run.sh', 'apps/api/src/admin/banners/banner.controller.ts']) {
    const r = await route([f], REPO);
    assert.equal(r.route, 'opus', f);
    assert.ok(r.reasons.some((x) => x.startsWith('not on the bots-only list: ')), f);
  }
  // Docs, tests, copy, styles and the UI kit may go to the bots alone.
  for (const f of ['apps/api/src/scheduler-health/a.spec.ts', 'apps/admin/src/redesign/ui/Button.tsx', 'apps/app/src/i18n/th.ts',
    'packages/i18n/messages/vi.json', 'apps/admin/src/redesign/banners/__tests__/page.test.tsx', 'apps/admin/public/logo.svg',
    'apps/app/src/theme/colors.ts', 'README.md']) {
    assert.equal((await route([f], REPO)).route, 'bots', f);
  }
  // One file off the list sends the whole PR to Opus.
  assert.equal((await route(['docs/x.md', 'apps/app/src/screens/Home.tsx'], REPO)).route, 'opus');
});

test('files that steer the reviewers, CI or agents go to Opus', async () => {
  for (const f of ['.coderabbit.yaml', 'greptile.json', '.github/workflows/x.yml', '.claude/skills/gogocash-card-delivery/scripts/bots-verdict.mjs',
    '.claude/settings.json', 'scripts/agent-hooks/guard-bash.mjs', 'CLAUDE.md', 'apps/api/CLAUDE.md', '.cursor/rules/x.mdc',
    // Lessons, agent conventions and knowledge/ (AGENTS.md is generated from it) steer later
    // agents too (#7344 Greptile round 6).
    'docs/agents/lessons/agents/x.md', 'docs/agents/LESSONS.md', 'docs/agents/claim-lock.md', 'knowledge/practice/x.md']) {
    const r = await route([f], REPO);
    assert.equal(r.route, 'opus', f);
    assert.ok(r.reasons.some((x) => x.startsWith('review, CI or agent config: ')), f);
  }
  // Other docs stay on the bots-only list.
  assert.equal((await route(['docs/runbooks/x.md', 'docs/agents-guide.md'], REPO)).route, 'bots');
});

test('UI kit files with secret, sign-in, request, money or member logic go to Opus', async () => {
  // Found in the kit by reading it (#7344 Greptile round 6, coordinator's call): a secret shown
  // once, a member lookup, the problem report sender, the sign-in and refusal error lines, a
  // payout card, amounts hidden or animated, a coupon's value. Their tests count too.
  for (const f of ['apps/admin/src/redesign/ui/KeyShownOnce.tsx', 'apps/admin/src/redesign/ui/MemberLookupField.tsx',
    'apps/admin/src/redesign/ui/problemReportSend.ts', 'apps/admin/src/redesign/ui/useReportAdmin.ts',
    'apps/admin/src/redesign/ui/ErrorLine.tsx', 'apps/admin/src/redesign/ui/errorCases.ts', 'apps/admin/src/redesign/ui/refusal.ts',
    'apps/admin/src/redesign/ui/ReviewCard.tsx', 'apps/admin/src/redesign/ui/ReviewCard.test.tsx',
    'apps/app/src/design/guide/GuideBlocks.tsx', 'apps/app/src/design/guide/useCountUp.ts',
    'apps/app/src/design/guide/GuideAnimatedNumber.tsx', 'apps/app/src/design/guide/GuideCouponCard.tsx',
    'apps/app/src/design/designMix.ts',
    // A new kit file whose name says the same.
    'apps/admin/src/components/ui/AmountCell.tsx', 'apps/app/src/theme/sessionBanner.ts', 'apps/app/src/design/SecretField.tsx']) {
    const r = await route([f], REPO);
    assert.equal(r.route, 'opus', f);
    assert.ok(r.reasons.some((x) => x.startsWith('UI kit file with secret, sign-in, request, money or member logic: ')), f);
  }
  // The rest of the kit stays bots-only, the DataTable's right-aligned money column included.
  for (const f of ['apps/admin/src/redesign/ui/DataTable.tsx', 'apps/admin/src/redesign/ui/Button.tsx',
    'apps/admin/src/redesign/ui/ConfirmDialog.tsx', 'apps/admin/src/components/ui/button/SearchBar.tsx',
    'apps/app/src/theme/ThemeProvider.tsx', 'apps/app/src/design/designMixBank.ts', 'apps/admin/src/redesign/ui/test-support/x.ts']) {
    assert.equal((await route([f], REPO)).route, 'bots', f);
  }
});

test('--ref reads the rules from a commit, not the working tree', async () => {
  // A throwaway repo whose committed .coderabbit.yaml has one more Opus path than its working
  // tree, so only rules read from the commit send that path to Opus (#7344 CodeRabbit).
  const tmp = mkdtempSync(join(tmpdir(), 'route-ref-'));
  const git = (...a) => {
    const r = spawnSync('git', ['-C', tmp, '-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  };
  const extra = '\n  - path: "apps/ref-only-7344/**"\n    instructions: |\n      Ask for the binding Claude Opus review.\n';
  const real = readFileSync(join(REPO, '.coderabbit.yaml'), 'utf8');
  try {
    git('init', '-q');
    for (const f of RULES) {
      mkdirSync(dirname(join(tmp, f)), { recursive: true });
      copyFileSync(join(REPO, f), join(tmp, f));
    }
    writeFileSync(join(tmp, '.coderabbit.yaml'), real + extra);
    git('add', '-A');
    git('commit', '-q', '-m', 'rules');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    writeFileSync(join(tmp, '.coderabbit.yaml'), real); // the working tree drops the extra rule
    const file = 'apps/ref-only-7344/a.test.ts';
    assert.equal((await route([file], tmp)).route, 'bots', 'working tree has no rule for it');
    const dir = rulesAtRef(tmp, 'HEAD');
    try {
      const r = await route([file], dir);
      assert.equal(r.route, 'opus');
      assert.match(r.reasons.join(' '), /CodeRabbit Opus path: apps\/ref-only-7344\/a\.test\.ts/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // The CLI reads origin/main when no ref is given; only --working-tree reads the checkout.
    assert.equal(JSON.parse(cli('--repo-dir', tmp, '--files', file).stdout).route, 'opus');
    assert.equal(JSON.parse(cli('--repo-dir', tmp, '--ref', 'HEAD', '--files', file).stdout).route, 'opus');
    assert.equal(JSON.parse(cli('--repo-dir', tmp, '--working-tree', '--files', file).stdout).route, 'bots');
    assert.equal(cli('--repo-dir', tmp, '--working-tree', '--ref', 'HEAD', '--files', file).status, 2);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('CLI: a bad ref fails closed, bad arguments exit 2', () => {
  const bad = cli('--repo-dir', REPO, '--ref', 'no-such-ref-7f3a', '--files', 'docs/x.md');
  assert.equal(bad.status, 0);
  const out = JSON.parse(bad.stdout);
  assert.equal(out.route, 'opus');
  assert.match(out.reasons[0], /^error: git show no-such-ref-7f3a:/);
  assert.equal(cli('--files', 'docs/x.md').status, 2);
});

test('a renamed file is judged by its old path too (#7344 Greptile P1)', async () => {
  const page = JSON.stringify([
    { filename: 'apps/api/src/payments/transfer.ts', previous_filename: 'apps/api/src/withdraw/withdraw.service.ts', status: 'renamed' },
    { filename: 'docs/x.md', status: 'modified' },
  ]);
  const files = prFiles(1, 'o/r', () => page);
  assert.deepEqual([...files].sort(), ['apps/api/src/payments/transfer.ts', 'apps/api/src/withdraw/withdraw.service.ts', 'docs/x.md']);
  const r = await route(files, REPO);
  assert.equal(r.route, 'opus');
  assert.ok(r.reasons.some((x) => x.includes('apps/api/src/withdraw/withdraw.service.ts')));
});

test('files pages: read until a short page; an unreadable page gives no list', () => {
  const seen = [];
  const full = JSON.stringify(Array.from({ length: 100 }, (_, i) => ({ filename: `a/${i}.ts` })));
  const files = prFiles(1, 'o/r', (path) => { seen.push(path); return seen.length === 1 ? full : JSON.stringify([{ filename: 'b.ts' }]); });
  assert.equal(files.length, 101);
  assert.deepEqual(seen, ['repos/o/r/pulls/1/files?per_page=100&page=1', 'repos/o/r/pulls/1/files?per_page=100&page=2']);
  assert.equal(prFiles(1, 'o/r', () => null), null);
  assert.equal(prFiles(1, 'o/r', () => '{"message":"Not Found"}'), null);
  assert.equal(prFiles(1, 'o/r', () => '[{"status":"added"}]'), null);
  assert.throws(() => prFiles(1, 'o/r', () => 'not json'));
});

// #7344 Greptile: partner ingest, API keys, guards and FX are money or sign-in code.
test('partner ingest, guards, API keys and FX go to Opus', async () => {
  for (const f of ['apps/api/src/partner/partner-credential.guard.ts', 'apps/api/src/partner/partner-ingest.controller.ts',
    'apps/api/src/fx/bot-fx-outage.service.ts', 'apps/api/src/common/api-key.guard.ts', 'apps/api/src/auth/jwt.strategy.ts',
    'apps/api/src/common/rate-limit.middleware.ts', 'apps/api/src/involve/postback.controller.ts']) {
    assert.ok(keywordHits(f).length > 0, f);
  }
  assert.deepEqual(keywordHits('apps/api/src/fx/bot-fx-outage.service.ts'), ['fx']);
  assert.deepEqual(keywordHits('apps/api/src/partner/partner.service.ts'), ['partner']);
  assert.deepEqual(keywordHits('apps/api/src/involve/conversion.service.ts'), ['conversion']);
  assert.deepEqual(keywordHits('apps/api/src/common/api-key.guard.ts'), ['api-key', 'guard']);
  assert.equal((await route(['apps/api/src/partner/partner-credential.guard.ts'], REPO)).route, 'opus');
  // Still no hit inside other words.
  assert.deepEqual(keywordHits('apps/admin/src/redesign/banners/page.tsx'), []);
  assert.deepEqual(keywordHits('apps/api/src/ops/effects.service.ts'), []);
  // Lockfiles, query keys and hash routes stay with the bots.
  for (const f of ['package-lock.json', 'apps/admin/src/lib/queryKeys.ts', 'apps/app/src/hooks/useHashRoute.ts']) assert.deepEqual(keywordHits(f), [], f);
});

// #7344 Greptile: Postgres migrations, the data-access layer and schema files go to Opus.
test('migrations, data access and schema files go to Opus', async () => {
  for (const f of ['apps/api/src/data-access/postgres/migrations/0005_core_users.sql',
    'apps/api/src/data-access/postgres/migrations/0010_tracking_test_orders.sql',
    'apps/api/src/data-access/postgres/migrations/0013_scheduler_health.sql',
    'apps/api/src/data-access/data-access.module.ts', 'apps/api/src/data-access/lease.mongo.adapter.ts',
    'apps/api/src/data-access/postgres/schema-snapshot.txt', 'apps/api/prisma/schema.prisma',
    'scripts/migration/prod-switches.cjs', 'apps/api/scripts/postgres-migrate.ts', 'scripts/fixtures/x/seed.sql']) {
    const r = await route([f], REPO);
    assert.equal(r.route, 'opus', f);
    assert.ok(r.reasons.some((x) => x.startsWith('database schema, migration or data access: ')), `${f}: ${r.reasons.join('; ')}`);
  }
  // Migration notes under docs/ stay with the bots, as all docs do.
  assert.equal((await route(['docs/migration/call-sites/user/user-account.mongo.adapter.ts.json'], REPO)).route, 'bots');
});
