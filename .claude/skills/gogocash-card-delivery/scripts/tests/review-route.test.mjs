import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keywordHits, expandBraces, opusGlobsFromCodeRabbit, route, rulesAtRef } from '../review-route.mjs';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'review-route.mjs');
const cli = (...argv) => spawnSync(process.execPath, [CLI, ...argv], { encoding: 'utf8' });

const REPO = process.env.REPO_DIR;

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
  assert.equal((await route([], REPO ?? '.')).route, 'opus');
  const many = Array.from({ length: 301 }, (_, i) => `docs/x${i}.md`);
  assert.equal((await route(many, REPO ?? '.')).route, 'opus');
});

test('routes against the real repo config', { skip: !REPO }, async () => {
  assert.equal((await route(['docs/agents/lessons/CI/x.md'], REPO)).route, 'bots');
  assert.equal((await route(['apps/api/src/brand/brand.service.ts'], REPO)).route, 'opus');
  assert.equal((await route(['apps/api/src/customer-billing/a.ts'], REPO)).route, 'opus');
  assert.equal((await route(['apps/app/src/auth/login.tsx'], REPO)).route, 'opus');
  assert.equal((await route(['.depot/workflows/ci.yml'], REPO)).route, 'opus');
  assert.equal((await route(['apps/api/src/scheduler-health/a.ts'], REPO)).route, 'bots');
  assert.equal((await route(['apps/admin/src/redesign/banners/page.tsx'], REPO)).route, 'bots');
});

test('files that steer the reviewers, CI or agents go to Opus', { skip: !REPO }, async () => {
  for (const f of ['.coderabbit.yaml', 'greptile.json', '.github/workflows/x.yml', '.claude/skills/gogocash-card-delivery/scripts/bots-verdict.mjs',
    '.claude/settings.json', 'scripts/agent-hooks/guard-bash.mjs', 'CLAUDE.md', 'apps/api/CLAUDE.md', '.cursor/rules/x.mdc']) {
    const r = await route([f], REPO);
    assert.equal(r.route, 'opus', f);
    assert.ok(r.reasons.some((x) => x.startsWith('review, CI or agent config: ')), f);
  }
  assert.equal((await route(['docs/agents/lessons/agents/x.md'], REPO)).route, 'bots');
});

test('--ref reads the rules from a commit, not the working tree', { skip: !REPO }, async () => {
  const dir = rulesAtRef(REPO, 'HEAD');
  try {
    for (const f of ['scripts/risk-tier.mjs', 'scripts/risk-tier.config.json', '.coderabbit.yaml']) assert.ok(existsSync(join(dir, f)), f);
    assert.equal((await route(['apps/api/src/point/a.ts'], dir)).route, 'opus');
    assert.equal((await route(['apps/api/src/scheduler-health/a.ts'], dir)).route, 'bots');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI: a bad ref fails closed, bad arguments exit 2', { skip: !REPO }, () => {
  const bad = cli('--repo-dir', REPO, '--ref', 'no-such-ref-7f3a', '--files', 'docs/x.md');
  assert.equal(bad.status, 0);
  const out = JSON.parse(bad.stdout);
  assert.equal(out.route, 'opus');
  assert.match(out.reasons[0], /^error: git show no-such-ref-7f3a:/);
  assert.equal(cli('--files', 'docs/x.md').status, 2);
});
