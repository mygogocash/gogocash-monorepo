// Contract tests for the reintroduced GitHub Actions workflows.
//
// WHY THIS EXISTS: GitHub Actions was retired for cost on 2026-07-25
// (docs/GITHUB-ACTIONS-RETIREMENT.md). These workflows are the cost-lean
// reintroduction. This test is the drift guard that keeps them lean and
// secret-safe. It is wired into .githooks/pre-push (a change under .github/ or to
// this file re-runs it), because there is no CI behind the hook. It asserts
// structure by TEXT with ZERO dependencies, so it runs even in a worktree that
// never ran `npm install`.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(resolve(repoRoot, rel), 'utf8');
const exists = (rel) => existsSync(resolve(repoRoot, rel));

const CI = '.github/workflows/ci.yml';
const SETUP = '.github/actions/setup-node-monorepo/action.yml';
const VERIFY = '.github/workflows/pre-deploy-verify.yml';
const BACKUP = '.github/workflows/mongo-r2-backup.yml';
const DRILL = '.github/workflows/mongo-restore-drill.yml';

test('all reintroduced workflow files exist', () => {
  for (const f of [CI, SETUP, VERIFY, BACKUP, DRILL]) {
    assert.ok(exists(f), `missing workflow file: ${f}`);
  }
});

test('ci.yml gates pull requests into main', () => {
  const ci = read(CI);
  assert.match(ci, /pull_request:/, 'ci.yml must trigger on pull_request');
  assert.match(
    ci,
    /branches:\s*\[\s*main\s*\]|branches:[\s\S]*?-\s*main/,
    'ci.yml must target the main branch',
  );
});

test('ci.yml exposes a single ci-gate aggregation job', () => {
  assert.match(
    read(CI),
    /^\s{2}ci-gate:/m,
    'ci.yml must define a ci-gate job (the one status check to require)',
  );
});

test('ci.yml uses non-mutating lint:ci, never the auto-fixing lint', () => {
  const ci = read(CI);
  assert.match(ci, /lint:ci/, 'ci.yml must use lint:ci');
  assert.doesNotMatch(
    ci,
    /run:\s*npm run lint(?!:ci)\b/,
    'ci.yml must not run the mutating `npm run lint`',
  );
});

test('ci.yml stays lean — none of the heavy jobs that made CI too expensive', () => {
  // Strip YAML comments first: the guard must inspect real steps, not the header
  // prose that *names* the excluded jobs. A grep that also matches comments is not
  // a receipt (knowledge/practice/accuracy-and-migrations.md).
  const ci = read(CI)
    .split('\n')
    .map((line) => line.replace(/(^|\s)#.*$/, '$1'))
    .join('\n');
  const heavy = [
    /docker build/i,
    /mongodump/i,
    /image:\s*mongo/i,
    /next build/i,
    /expo export/i,
    /eas build/i,
    /runs-on:\s*macos/i,
  ];
  for (const h of heavy) {
    assert.doesNotMatch(ci, h, `ci.yml must not contain a heavy step matching ${h}`);
  }
});

test('setup-node composite pins Node 26 and installs with npm ci', () => {
  const s = read(SETUP);
  assert.match(s, /node-version:\s*["']?26["']?/, 'composite must pin Node 26');
  assert.match(s, /npm ci/, 'composite must install via npm ci');
});

test('pre-deploy-verify runs on preview + production and reuses the acceptance script', () => {
  const v = read(VERIFY);
  assert.match(v, /-\s*preview/, 'must trigger on the preview branch');
  assert.match(v, /-\s*production/, 'must trigger on the production branch');
  assert.match(v, /railway-acceptance\.sh/, 'must reuse scripts/railway-acceptance.sh');
});

test('pre-deploy-verify preview lane smokes Railway *-preview host pairs', () => {
  // webExportEnvGuard pairs preview.gogocash.co with api-preview.gogocash.co.
  // *-staging are CF aliases; expecting api-staging while FRONTEND_URL is
  // preview.gogocash.co fails the hosted web export (#1026).
  const v = read(VERIFY);
  assert.match(v, /echo "api_url=https:\/\/api-preview\.gogocash\.co"/);
  assert.match(v, /echo "admin_url=https:\/\/admin-preview\.gogocash\.co"/);
  assert.match(v, /echo "app_web_url=https:\/\/preview\.gogocash\.co"/);
});

test('pre-deploy-verify production lane smokes canonical hosts after Railway cutover', () => {
  // *-beta hosts are aliases on the same Railway production services; builds
  // inline api.gogocash.co. Expecting api-beta fails the env-manifest guard (#646)
  // even when the deploy is healthy (Actions run 30254679088).
  const v = read(VERIFY);
  assert.match(v, /echo "api_url=https:\/\/api\.gogocash\.co"/);
  assert.match(v, /echo "admin_url=https:\/\/admin\.gogocash\.co"/);
  assert.match(v, /echo "app_web_url=https:\/\/app\.gogocash\.co"/);
  assert.doesNotMatch(
    v,
    /echo "api_url=https:\/\/api-beta\.gogocash\.co"/,
    'production lane must not treat api-beta as its own API host',
  );
});

for (const [name, file] of [
  ['backup', BACKUP],
  ['restore-drill', DRILL],
]) {
  test(`${name} workflow is scheduled and never inlines a real Mongo credential`, () => {
    const w = read(file);
    assert.match(w, /schedule:/, `${name} must be scheduled`);
    assert.match(w, /\$\{\{\s*secrets\./, `${name} must reference repository secrets by name`);
    // Secret-leak guards: no Atlas srv URI, and no credentialed mongodb URI
    // (user:pass@host). A bare mongodb://localhost target is allowed.
    assert.doesNotMatch(w, /mongodb\+srv:\/\//, `${name} must not inline an Atlas srv URI`);
    assert.doesNotMatch(
      w,
      /mongodb:\/\/[^\s"'/]*@/,
      `${name} must not inline a credentialed Mongo URI`,
    );
    // Dedicated backup-scoped R2 secrets ONLY — never the app's public catalog/media
    // bucket names (R2_BUCKET etc.), or the Mongo archive (PII) could be written to a
    // public origin. Guards the fix from Codex review of #946.
    assert.match(
      w,
      /secrets\.MONGO_BACKUP_R2_/,
      `${name} must use dedicated MONGO_BACKUP_R2_* secrets`,
    );
    for (const publicName of [
      'R2_BUCKET',
      'R2_ACCESS_KEY_ID',
      'R2_SECRET_ACCESS_KEY',
      'R2_ACCOUNT_ID',
    ]) {
      assert.doesNotMatch(
        w,
        new RegExp(`secrets\\.${publicName}\\b`),
        `${name} must not reuse the app's public-media secret secrets.${publicName}`,
      );
    }
  });
}
