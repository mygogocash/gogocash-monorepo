// Contract tests for native Depot CI workflows.
//
// WHY THIS EXISTS: GitHub Actions was retired for cost on 2026-07-25, then
// reintroduced lean on Depot runners, then cut over to *native* Depot CI so the
// private repo does not burn GitHub Actions minutes. This test is the drift
// guard that keeps .depot/workflows lean, Depot-sized, secret-safe, and the
// sole active scheduler. Wired into .githooks/pre-push. Zero npm deps.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import vm from 'node:vm';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(resolve(repoRoot, rel), 'utf8');
const exists = (rel) => existsSync(resolve(repoRoot, rel));
const repositoryPackageManager = JSON.parse(read('package.json')).packageManager;
const repositoryNpmVersion = repositoryPackageManager.replace(/^npm@/, '');
const escapeRegExp = (raw) => raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const stripComments = (body) =>
  body
    .split('\n')
    .map((line) => line.replace(/(^|\s)#.*$/, '$1'))
    .join('\n');
const jobBlock = (body, job) => {
  const source = stripComments(body);
  const startPattern = new RegExp(`^  ${escapeRegExp(job)}:\\s*$`, 'm');
  const start = source.search(startPattern);
  assert.notEqual(start, -1, `missing job block: ${job}`);
  const rest = source.slice(start + 1);
  const next = rest.search(/^  [a-zA-Z0-9_-]+:\s*$/m);
  return source.slice(start, next === -1 ? undefined : start + 1 + next);
};
const workflowStepScript = (body, stepName) => {
  const lines = body.split('\n');
  const start = lines.indexOf(`      - name: ${stepName}`);
  assert.notEqual(start, -1, `missing workflow step: ${stepName}`);
  // Single-line id: and if: keys, then a step-level env: block (its entries
  // and comments), may sit between the name and the script; the caller
  // supplies those env values itself.
  let runAt = start + 1;
  while (/^        (?:id|if): \S/.test(lines[runAt] ?? '')) runAt += 1;
  if (lines[runAt] === '        env:') {
    runAt += 1;
    while (runAt < lines.length && lines[runAt].startsWith('          ')) runAt += 1;
  }
  assert.equal(lines[runAt], '        run: |', `${stepName} must be a shell run step`);
  const script = [];
  for (const line of lines.slice(runAt + 1)) {
    // The next step, a comment between steps, or the next job ends the script.
    if (/^      (?:- name: |#)/.test(line) || /^  [a-zA-Z0-9_-]+:$/.test(line)) break;
    assert.ok(line === '' || line.startsWith('          '), `unexpected ${stepName} indentation`);
    script.push(line.slice(10));
  }
  return script.join('\n');
};
// The raw lines of one workflow step, from its `- name:` up to the next step,
// a comment between steps, or a job-level key, so pins can inspect its env:,
// with: and uses: keys.
const workflowStepBlock = (body, stepName) => {
  const lines = body.split('\n');
  const start = lines.indexOf(`      - name: ${stepName}`);
  assert.notEqual(start, -1, `missing workflow step: ${stepName}`);
  const end = lines.findIndex(
    (line, index) => index > start && (/^      (?:- name: |#)/.test(line) || /^  [a-zA-Z0-9_-]+:$/.test(line)),
  );
  return lines.slice(start, end === -1 ? undefined : end).join('\n');
};
const parseCanonicalTrivyExceptions = (policy) => {
  const lines = policy.trimEnd().split('\n');
  const validateCommentTail = (start) => {
    for (const line of lines.slice(start)) {
      assert.ok(line === '' || line.startsWith('#'), `unexpected content after Trivy policy: ${line.trim()}`);
    }
  };

  if (lines[0] === 'vulnerabilities: []') {
    validateCommentTail(1);
    return [];
  }
  assert.equal(lines[0], 'vulnerabilities:', 'Trivy policy must use the canonical vulnerabilities block');

  const entries = [];
  let index = 1;
  while (index < lines.length) {
    if (lines[index] === '') {
      index += 1;
      continue;
    }
    if (lines[index].startsWith('#')) {
      validateCommentTail(index);
      break;
    }

    const id = /^  - id:\s*(\S+)$/.exec(lines[index]);
    assert.ok(id, `Trivy policy must use one canonical vulnerability entry per block, got: ${lines[index].trim()}`);
    index += 1;
    assert.equal(lines[index], '    purls:', `Trivy exception ${id[1]} must declare canonical purls`);
    index += 1;

    const purls = [];
    while (index < lines.length && !/^\s{4}expired_at:/.test(lines[index])) {
      const purl = /^\s{6}-\s+"([^"]+)"$/.exec(lines[index]);
      assert.ok(purl, `Trivy purl must use one canonical quoted purl per line, got: ${lines[index].trim()}`);
      purls.push(purl[1]);
      index += 1;
    }
    assert.ok(purls.length > 0, `Trivy exception ${id[1]} must scope at least one purl`);

    const expiry = /^\s{4}expired_at:\s*(\S+)$/.exec(lines[index] ?? '');
    assert.ok(expiry, `Trivy exception ${id[1]} must declare canonical expired_at`);
    index += 1;
    assert.equal(lines[index], '    statement: >-', `Trivy exception ${id[1]} must carry a reviewed statement`);
    index += 1;

    let statementLines = 0;
    while (index < lines.length && !/^  - id:/.test(lines[index]) && !lines[index].startsWith('#')) {
      assert.ok(
        lines[index] === '' || lines[index].startsWith('      '),
        `Trivy policy must use one canonical vulnerability entry per block, got: ${lines[index].trim()}`,
      );
      if (lines[index] !== '') statementLines += 1;
      index += 1;
    }
    assert.ok(statementLines > 0, `Trivy exception ${id[1]} must explain the accepted risk`);
    entries.push({ id: id[1], purls, expiry: expiry[1] });
  }
  return entries;
};
const gateDependencies = (block) => {
  const match = /^\s+needs:\s*\[([^\]]+)\]\s*$/m.exec(block);
  assert.ok(match, 'gate must declare an inline needs list');
  const jobs = match[1].split(',').map((job) => job.trim());
  if (jobs.at(-1) === '') jobs.pop();
  assert.ok(jobs.length > 0 && jobs.every(Boolean), 'gate needs list must contain only named jobs');
  return jobs;
};
const gateResultReferences = (block) =>
  [...block.matchAll(/needs\.([a-zA-Z0-9_-]+)\.result/g)].map((match) => match[1]);

const CI = '.depot/workflows/ci.yml';
const SETUP = '.depot/actions/setup-node-monorepo/action.yml';
const RETIRED_GITHUB_SETUP = '.github/actions/setup-node-monorepo/action.yml';
const CLOUD_BUILD = 'cloudbuild/build-staging.yaml';
const VERIFY = '.depot/workflows/pre-deploy-verify.yml';
const RAILWAY_DEPLOYMENT_IDENTITY = 'scripts/railway-deployment-identity.mjs';
const SELECTIVE_BETA_SYNC = 'scripts/selective-sync-beta-db.sh';
const MYCASHBACK_LINK_WRITERS = [
  'apps/api/scripts/backfill-mycashback-links.ts',
  'apps/api/scripts/resolve-mycashback-link-gaps.ts',
];
const BACKUP = '.depot/workflows/mongo-r2-backup.yml';
const DRILL = '.depot/workflows/mongo-restore-drill.yml';
const CAPTURE_PROBES = '.depot/workflows/capture-probes.yml';
const SYNC_BRIDGE_CONFORMANCE = '.depot/workflows/sync-bridge-conformance.yml';
// Every-PR postgres:18.6 roles/extensions/pg@8.23 proof (A1.11).
const PG18_PROOF = '.depot/workflows/pg18-proof.yml';
// PR body lint: no closing keywords / do-not-merge prose (#3009, #3103).
const PR_BODY = '.depot/workflows/pr-body.yml';
const ARCHIVE_READER_RS0 = '.depot/workflows/archive-reader-rs0.yml';
const API_GOLDEN = '.depot/workflows/api-golden.yml';
// ops-run's rs0 tier and image smoke (#3042 S9).
const OPS_RUN_RS0 = '.depot/workflows/ops-run-rs0.yml';
// The sync-bridge image build and smoke (#3020 packaging).
const SYNC_BRIDGE_IMAGE = '.depot/workflows/sync-bridge-image.yml';
// The migration-compare image build, smoke and synthetic night (#3017 K8).
const MIGRATION_COMPARE_IMAGE = '.depot/workflows/migration-compare-image.yml';
// The migration-loader image build, smoke and synthetic load (#3022 L6).
const MIGRATION_LOADER_IMAGE = '.depot/workflows/migration-loader-image.yml';
// The rehearsal-branch age check skeleton (#3022 L9, Amendment A1).
const REHEARSAL_BRANCH_AGE = '.depot/workflows/rehearsal-branch-age.yml';
// The one publish path for the migration images (#3042 B3, #3020).
const MIGRATION_IMAGE_PUBLISH = '.depot/workflows/migration-image-publish.yml';
const WORKERS_DEPLOY = '.depot/workflows/workers-deploy.yml';
const MIGRATION_CENSUS = '.depot/workflows/migration-census.yml';
const PG_BACKUP_ROUNDTRIP = '.depot/workflows/pg-backup-roundtrip.yml';
const PG_RESTORE_DRILL = '.depot/workflows/pg-restore-drill.yml';
const PG_RESTORE_DRILL_PREVIEW = '.depot/workflows/pg-restore-drill-preview.yml';
// The one postgres:18 image both pg-backup workflows run (#3023): the OCI index
// digest that postgres:18.6 (and the floating postgres:18) resolved to in the
// registry on 2026-10-06.
const PG18_IMAGE = 'postgres:18.6@sha256:6737476511d43c91c7cee9aa027b5d30458b7ed0f3af663ff8715c14ce4355b6';
const MIGRATION_REHEARSAL = '.depot/workflows/migration-rehearsal.yml';
const D4P_DRESS_REHEARSAL = '.depot/workflows/d4p-dress-rehearsal.yml';
const MIGRATION_ROUNDTRIP = '.depot/workflows/migration-roundtrip.yml';
const DOCKER_CACHE = '.depot/workflows/docker-cache.yml';
const DEVSECOPS = '.depot/workflows/devsecops.yml';
const GITLEAKS_BASELINE = '.gitleaksignore';
const TRIVY_EXCEPTIONS = '.trivyignore.yaml';
const IMAGES = '.depot/workflows/images.yml';
const POSTHOG_CONTROL_PLANE = '.depot/workflows/posthog-control-plane.yml';
const DEPOT_WORKFLOWS_README = '.depot/workflows/README.md';
const RAILWAY_DRIFT = '.depot/workflows/railway-config-drift.yml';
const NATIVE_ANDROID = '.depot/workflows/native-android.yml';
const NATIVE_IOS = '.depot/workflows/native-ios.yml';
const AUTOMERGE = '.depot/workflows/automerge.yml';
const PROMOTE = '.depot/workflows/promote.yml';
const PRODUCTION_SMOKE = '.depot/workflows/production-smoke.yml';
const STAGING_SMOKE = '.depot/workflows/staging-smoke.yml';
const PREVIEW_PLAYWRIGHT = '.depot/workflows/preview-playwright.yml';
const DEPOT_JSON = 'depot.json';
const DOCKER_BAKE = 'docker-bake.hcl';
const GH_WORKFLOWS_DIR = '.github/workflows';
const GH_MACOS_IOS = '.github/workflows/native-ios-macos.yml';
const PRE_PUSH = '.githooks/pre-push';
const E2E_COMPOSE = 'docker-compose.e2e.yml';
const NODE_ALPINE_DIGEST = 'sha256:233761595746769ebfdb6090f44fc7cdf818ae0ce62d2b37e0367723b9823e36';
const NODE_SLIM_DIGEST = 'sha256:deae974a69e140f44f434ab29cb519fb5f8fe250fd364b8ca446bd0761acdc6a';

const ACTIVE_DEPOT = [
  CI,
  SETUP,
  VERIFY,
  DRILL,
  CAPTURE_PROBES,
  SYNC_BRIDGE_CONFORMANCE,
  PG18_PROOF,
  PR_BODY,
  OPS_RUN_RS0,
  SYNC_BRIDGE_IMAGE,
  MIGRATION_COMPARE_IMAGE,
  MIGRATION_LOADER_IMAGE,
  MIGRATION_IMAGE_PUBLISH,
  WORKERS_DEPLOY,
  MIGRATION_CENSUS,
  PG_BACKUP_ROUNDTRIP,
  PG_RESTORE_DRILL,
  PG_RESTORE_DRILL_PREVIEW,
  MIGRATION_REHEARSAL,
  D4P_DRESS_REHEARSAL,
  REHEARSAL_BRANCH_AGE,
  MIGRATION_ROUNDTRIP,
  DOCKER_CACHE,
  DEVSECOPS,
  IMAGES,
  POSTHOG_CONTROL_PLANE,
  RAILWAY_DRIFT,
  NATIVE_ANDROID,
  NATIVE_IOS,
  AUTOMERGE,
  PROMOTE,
  PRODUCTION_SMOKE,
  STAGING_SMOKE,
  PREVIEW_PLAYWRIGHT,
  API_GOLDEN,
];

test('all native Depot workflow files exist', () => {
  for (const f of [...ACTIVE_DEPOT, DEPOT_JSON, DOCKER_BAKE]) {
    assert.ok(exists(f), `missing workflow file: ${f}`);
  }
});

test('every third-party action in active Depot CI is pinned to an immutable commit', () => {
  for (const file of [...ACTIVE_DEPOT, RETIRED_GITHUB_SETUP]) {
    const actions = [...stripComments(read(file)).matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map(
      (match) => match[1],
    );
    for (const action of actions) {
      if (action.startsWith('./')) continue;
      assert.match(
        action,
        /^[^@\s]+@[0-9a-f]{40}$/,
        `${file} must pin ${action} to a full immutable commit SHA`,
      );
    }
  }
});

test('Node Docker builders pin the patched 26.5.1 images by multi-arch digest', () => {
  for (const file of ['apps/api/Dockerfile', 'apps/admin/Dockerfile.legacy-firebase']) {
    assert.match(read(file), new RegExp(`^FROM node:26\\.5\\.1-alpine@${NODE_ALPINE_DIGEST}`, 'm'));
  }
  for (const file of [
    'apps/admin/Dockerfile',
    'apps/app/Dockerfile.web.depot',
    'apps/app/Dockerfile.web.railway',
    'apps/sync-bridge/Dockerfile',
    'apps/migration-compare/Dockerfile',
  ]) {
    assert.match(read(file), new RegExp(`^FROM node:26\\.5\\.1-slim@${NODE_SLIM_DIGEST}`, 'm'));
  }
});

test('api node:alpine runtime upgrades Alpine openssl past CVE-2026-14456', () => {
  // gogocash-api enters the exact-image Trivy scan scope alongside app-web, so
  // its runtime must clear the same finding. node:26.5.1-alpine ships
  // libcrypto3/libssl3 3.5.7-r0; Alpine v3.24 published 3.5.8-r0 on 2026-08-25.
  //
  // This is the finding that reverted the api scan scope in #2357: the image
  // had always carried it, but nothing scanned the api image so nothing said
  // so. Restoring the scope without this upgrade just re-reverts.
  const source = read('apps/api/Dockerfile');
  const runtimeStart = source.lastIndexOf('\nFROM node:26.5.1-alpine');
  assert.notEqual(runtimeStart, -1, 'apps/api/Dockerfile must declare a node:alpine runtime stage');
  const runtime = source.slice(runtimeStart);

  const upgrade = runtime.search(/apk add --no-cache --upgrade libcrypto3 libssl3/);
  assert.notEqual(
    upgrade,
    -1,
    'apps/api/Dockerfile runtime must upgrade libcrypto3/libssl3 to 3.5.8-r0 (CVE-2026-14456)',
  );

  // apk needs root. Dropping first makes the upgrade fail the build rather than
  // silently skip, but assert it so the ordering is not rediscovered in CI.
  const userNode = runtime.search(/^USER node\s*$/m);
  if (userNode !== -1) {
    assert.ok(upgrade < userNode, 'apps/api/Dockerfile must upgrade openssl before dropping to USER node');
  }

  assert.match(
    runtime,
    /libuuid=2\.42\.3-r1/,
    'apps/api/Dockerfile runtime must pin libuuid=2.42.3-r1 (util-linux HIGH CVEs)',
  );
});

test('api runtime image ships no TypeScript compiler (its Go binary carries stdlib CVEs)', () => {
  /*
   * TypeScript 7 is written in Go, so `tsc` is a native binary and Trivy scans
   * it as a gobinary. It reported 10 HIGH against Go stdlib + golang.org/x/text
   * on this image, all under app/node_modules/@typescript/typescript-linux-x64.
   * They track the Go toolchain TypeScript was built with — unpatchable from
   * here and unreachable by any lockfile bump.
   *
   * Safe to delete because the runtime never compiles TypeScript: the build
   * stage uses `swc src -d dist`, and register-swc-runtime.cjs requires only
   * @swc/core. Do NOT generalise this into a devDependency prune — the
   * wholesale node_modules copy is what keeps @swc present for in-container
   * migrations, which is the whole reason apps/api/scripts ships at all.
   */
  const source = read('apps/api/Dockerfile');
  const runtimeStart = source.lastIndexOf('\nFROM node:26.5.1-alpine');
  const runtime = source.slice(runtimeStart);

  assert.match(
    runtime,
    /rm -rf[^\n]*\.\/node_modules\/@typescript/,
    'apps/api runtime must delete node_modules/@typescript (Go binary, 10 HIGH)',
  );
  assert.match(
    runtime,
    /apps\/api\/node_modules\/@typescript/,
    'the nested apps/api copy must go too, not just the hoisted one',
  );

  // @swc must survive — it is what runs the .ts operational scripts in-container.
  assert.doesNotMatch(
    runtime,
    /rm -rf[^\n]*@swc/,
    'must not remove @swc: register-swc-runtime.cjs depends on it',
  );
});

test('the iOS lane lets a new dispatch supersede a stuck one', () => {
  /*
   * 2026-09-03: three dispatches sat `queued` with jobs:0 for hours because no
   * depot-macos-26 runner was assigned. With cancel-in-progress:false each new
   * dispatch queued BEHIND them in the same concurrency group, and neither
   * escape hatch worked — `gh run cancel` said "already completed" while the
   * run still listed as queued, and `gh run delete` returned 403. The lane was
   * unrecoverable without this.
   *
   * It is a manual workflow_dispatch build lane, so a human dispatching again
   * is the intent to supersede.
   */
  const w = read('.github/workflows/native-ios-macos.yml');
  assert.match(w, /cancel-in-progress:\s*true/, 'iOS lane must let a new dispatch cancel a stuck predecessor');
  assert.match(w, /group:\s*native-ios-/, 'iOS lane must keep a per-ref/profile concurrency group');
});

test('api runtime image ships no npm (its vendored deps are unreachable by our lockfile)', () => {
  /*
   * The base image's npm carries its OWN bundled tar/brace-expansion/
   * ip-address/undici. Trivy flagged 8 there on the api image, one CRITICAL
   * (tar 7.5.16, CVE-2026-59873). package-lock.json pins tar 7.5.22 and cannot
   * reach them, and upgrading npm does not clear it — 12.0.2 still declares
   * tar ^7.5.19, short of the 7.5.21 fix. Removal is the only lever.
   *
   * If this fails because someone reinstated npm: the operational commands that
   * motivated it run fine as
   *   cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/<name>.ts
   * See the Dockerfile comment before reverting.
   */
  const source = read('apps/api/Dockerfile');
  const runtimeStart = source.lastIndexOf('\nFROM node:26.5.1-alpine');
  assert.notEqual(runtimeStart, -1, 'apps/api/Dockerfile must declare a node:alpine runtime stage');
  const runtime = source.slice(runtimeStart);

  const removal = runtime.search(/rm -rf \/usr\/local\/lib\/node_modules\/npm/);
  assert.notEqual(removal, -1, 'apps/api runtime must remove the base image npm (CVE-2026-59873 et al)');
  assert.match(runtime, /\/usr\/local\/bin\/npm/, 'must remove the npm shim too, not just the library');
  assert.match(runtime, /\/usr\/local\/bin\/npx/, 'must remove the npx shim too');

  // Needs root, same as the apk upgrade.
  const userNode = runtime.search(/^USER node\s*$/m);
  if (userNode !== -1) {
    assert.ok(removal < userNode, 'npm removal must happen before dropping to USER node');
  }

  // The start command must not depend on what we just deleted.
  const railway = read('apps/api/railway.json');
  assert.doesNotMatch(
    JSON.parse(railway).deploy?.startCommand ?? '',
    /\bnpm\b|\bnpx\b/,
    'apps/api/railway.json startCommand must not invoke npm',
  );
});

test('app-web nginx runtime upgrades Alpine openssl past CVE-2026-14456', () => {
  // Images.yml Trivy-scans only gogocash-app-web. nginx:alpine still ships
  // libcrypto3/libssl3 3.5.7-r0; Alpine v3.24 published 3.5.8-r0 on 2026-08-25.
  for (const file of [
    'apps/app/Dockerfile.web',
    'apps/app/Dockerfile.web.depot',
    'apps/app/Dockerfile.web.railway',
  ]) {
    const source = read(file);
    const lastFrom = source.lastIndexOf('\nFROM nginx:alpine\n');
    assert.notEqual(lastFrom, -1, `${file} must declare an nginx:alpine runtime stage`);
    const runtime = source.slice(lastFrom);
    assert.match(
      runtime,
      /apk add --no-cache --upgrade libcrypto3 libssl3/,
      `${file} runtime must upgrade libcrypto3/libssl3 to 3.5.8-r0 (CVE-2026-14456)`,
    );
    const userNginx = runtime.search(/^USER nginx\s*$/m);
    if (userNginx !== -1) {
      assert.ok(
        runtime.search(/apk add --no-cache --upgrade libcrypto3 libssl3/) < userNginx,
        `${file} must upgrade openssl before dropping to USER nginx`,
      );
    }
  }
});

test('app-web nginx runtime upgrades Alpine expat past CVE-2026-66046/76641', () => {
  // Trivy's database picked these up on 2026-09-01 and the app-web candidate
  // scan started failing between 14:09 and 14:46 Bangkok — nothing in the repo
  // changed. nginx:alpine ships libexpat 2.8.2-r0; Alpine v3.24 has 2.8.4-r0.
  //
  // A failed scan is not cosmetic: images.yml refuses to publish the digest, so
  // the preview app stops moving entirely and every later commit looks stuck.
  for (const file of [
    'apps/app/Dockerfile.web',
    'apps/app/Dockerfile.web.depot',
    'apps/app/Dockerfile.web.railway',
  ]) {
    const source = read(file);
    const lastFrom = source.lastIndexOf('\nFROM nginx:alpine\n');
    assert.notEqual(lastFrom, -1, `${file} must declare an nginx:alpine runtime stage`);
    const runtime = source.slice(lastFrom);
    assert.match(
      runtime,
      /apk add --no-cache --upgrade [^\n]*\blibexpat\b/,
      `${file} runtime must upgrade libexpat to 2.8.4-r0 (CVE-2026-66046, CVE-2026-76641)`,
    );
    const userNginx = runtime.search(/^USER nginx\s*$/m);
    if (userNginx !== -1) {
      assert.ok(
        runtime.search(/apk add --no-cache --upgrade [^\n]*\blibexpat\b/) < userNginx,
        `${file} must upgrade expat before dropping to USER nginx`,
      );
    }
  }
});

test('app-web nginx runtime pins a libexpat floor past CVE-2026-93990', () => {
  // The app-web candidate scan failed on every commit from 2026-09-24 07:16Z
  // with nothing in the repo changed: Trivy's database added HIGH
  // CVE-2026-93990 against libexpat 2.8.4-r0 (fixed 2.8.5-r0, already in
  // Alpine v3.24). A bare `libexpat` in the upgrade line did not help: the RUN
  // text never changed, so Depot reused the cached layer built before 2.8.5
  // existed, and the scanned image still carried 2.8.4-r0.
  //
  // A version floor changes the RUN text (busting that stale layer) and, unlike
  // an exact pin, keeps resolving when Alpine ships a later revision. It must be
  // quoted: an unquoted `>` in the RUN shell is a redirect.
  for (const file of [
    'apps/app/Dockerfile.web',
    'apps/app/Dockerfile.web.depot',
    'apps/app/Dockerfile.web.railway',
  ]) {
    const source = read(file);
    const runtime = source.slice(source.lastIndexOf('\nFROM nginx:alpine\n'));
    assert.match(
      runtime,
      /apk add --no-cache --upgrade [^\n]*"libexpat>=2\.8\.5-r0"/,
      `${file} runtime must upgrade libexpat to >=2.8.5-r0, quoted (CVE-2026-93990)`,
    );
    assert.doesNotMatch(
      runtime,
      /apk add[^\n]*[^"]libexpat>=/,
      `${file} must quote the libexpat floor so the shell does not redirect`,
    );
  }
});

test('app-web nginx runtime pins a pcre2 floor past CVE-2026-103111', () => {
  // The app-web candidate scan failed on 772615300 (2026-10-02) with nothing in
  // the repo changed: Trivy's database added HIGH CVE-2026-103111 (out-of-bounds
  // write) against pcre2 10.48-r0, which nginx:alpine ships. The fixed 10.49-r0
  // is already in Alpine v3.24 main on x86_64 and aarch64. With Images red the
  // repin is skipped, so preview stays on the last scanned digest.
  //
  // Same shape as the libexpat floor: a floor changes the RUN text (so Depot
  // cannot reuse a cached layer built before 10.49 existed) and keeps resolving
  // when Alpine ships a later revision. Quoted, because `>` is a redirect.
  for (const file of [
    'apps/app/Dockerfile.web',
    'apps/app/Dockerfile.web.depot',
    'apps/app/Dockerfile.web.railway',
  ]) {
    const source = read(file);
    const lastFrom = source.lastIndexOf('\nFROM nginx:alpine\n');
    assert.notEqual(lastFrom, -1, `${file} must declare an nginx:alpine runtime stage`);
    const runtime = source.slice(lastFrom);
    assert.match(
      runtime,
      /apk add --no-cache --upgrade [^\n]*"pcre2>=10\.49-r0"/,
      `${file} runtime must upgrade pcre2 to >=10.49-r0, quoted (CVE-2026-103111)`,
    );
    assert.doesNotMatch(
      runtime,
      /apk add[^\n]*[^"]pcre2>=/,
      `${file} must quote the pcre2 floor so the shell does not redirect`,
    );
    const userNginx = runtime.search(/^USER nginx\s*$/m);
    if (userNginx !== -1) {
      assert.ok(
        runtime.search(/"pcre2>=10\.49-r0"/) < userNginx,
        `${file} must upgrade pcre2 before dropping to USER nginx`,
      );
    }
  }
});

test('app-web nginx runtime pins a tiff floor past CVE-2026-4775', () => {
  // The app-web candidate scan has failed on every main and preview push since
  // 35bc9a233 (2026-10-09) with nothing in the image's own inputs at fault:
  // Trivy's database added HIGH CVE-2026-4775 (libtiff arbitrary code
  // execution or denial of service) against tiff 4.7.1-r0, which nginx:alpine
  // ships. The fixed 4.7.2-r0 is in Alpine v3.24 main on x86_64 and aarch64
  // (built 2026-10-08). The scan loop stops at app-web, so the api candidate
  // went unscanned and the preview repin was skipped for the whole window.
  //
  // Same shape as the pcre2 and libexpat floors: a floor changes the RUN text
  // (so Depot cannot reuse a cached layer built before 4.7.2 existed) and keeps
  // resolving when Alpine ships a later revision. Quoted, because `>` is a
  // redirect.
  for (const file of [
    'apps/app/Dockerfile.web',
    'apps/app/Dockerfile.web.depot',
    'apps/app/Dockerfile.web.railway',
  ]) {
    const source = read(file);
    const lastFrom = source.lastIndexOf('\nFROM nginx:alpine\n');
    assert.notEqual(lastFrom, -1, `${file} must declare an nginx:alpine runtime stage`);
    const runtime = source.slice(lastFrom);
    assert.match(
      runtime,
      /apk add --no-cache --upgrade [^\n]*"tiff>=4\.7\.2-r0"/,
      `${file} runtime must upgrade tiff to >=4.7.2-r0, quoted (CVE-2026-4775)`,
    );
    assert.doesNotMatch(
      runtime,
      /apk add[^\n]*[^"]tiff>=/,
      `${file} must quote the tiff floor so the shell does not redirect`,
    );
    const userNginx = runtime.search(/^USER nginx\s*$/m);
    if (userNginx !== -1) {
      assert.ok(
        runtime.search(/"tiff>=4\.7\.2-r0"/) < userNginx,
        `${file} must upgrade tiff before dropping to USER nginx`,
      );
    }
  }
});

test('app-web nginx runtime upgrades Alpine libuuid past util-linux CVEs', () => {
  // Images retry on 1fc90210 (2026-09-05) cleared the Trivy DB CDN blip, then
  // failed closed on seven HIGH findings in libuuid 2.42.1-r0. Alpine then
  // superseded 2.42.3-r0 with 2.42.3-r1 (Trivy still reports HIGH
  // CVE-2026-78408 against r0) and published r1 to v3.24 main on both x86_64
  // and aarch64, so the edge/main override is gone. The exact pin stays: it is
  // what busts a stale apk layer in the BuildKit cache when the package moves.
  for (const file of [
    'apps/app/Dockerfile.web',
    'apps/app/Dockerfile.web.depot',
    'apps/app/Dockerfile.web.railway',
  ]) {
    const source = read(file);
    const lastFrom = source.lastIndexOf('\nFROM nginx:alpine\n');
    assert.notEqual(lastFrom, -1, `${file} must declare an nginx:alpine runtime stage`);
    const runtime = source.slice(lastFrom);
    assert.match(
      runtime,
      /libuuid=2\.42\.3-r1/,
      `${file} runtime must pin libuuid=2.42.3-r1 (util-linux HIGH CVEs)`,
    );
    const userNginx = runtime.search(/^USER nginx\s*$/m);
    if (userNginx !== -1) {
      assert.ok(
        runtime.search(/libuuid=2\.42\.3-r1/) < userNginx,
        `${file} must upgrade libuuid before dropping to USER nginx`,
      );
    }
  }
});

test('local E2E Mongo pins the supported 8.0 patch and immutable image digest', () => {
  assert.match(
    read(E2E_COMPOSE),
    /image:\s*mongo:8\.0\.28@sha256:5351bff2b5d1563e3fa603a74b9be85ef9323e10aeb0b45cea933a93876e77fd/,
  );
});

test('capture probes run in their own lean, secret-free Depot workflow (#3045)', () => {
  // Plan §14.2-A: the change-stream probes need Docker and a replica set,
  // which ci.yml may never run ("ci.yml stays lean"), so they get their own
  // workflow. It gates PRs that touch the probes and can be dispatched; it
  // has no weekly schedule. The runner is ephemeral and the data synthetic,
  // but nothing it produces may leave as an artifact.
  const w = stripComments(read(CAPTURE_PROBES));
  const on = /^on:[ \t]*\n((?:[ \t]*\n|[ \t]+\S.*\n)*)/m.exec(w)?.[1] ?? '';
  assert.deepEqual(
    [...on.matchAll(/^  ([a-z_]+):/gm)].map((match) => match[1]),
    ['pull_request', 'workflow_dispatch'],
    'capture probes trigger on a PR and on dispatch only',
  );
  // The PR trigger may list more inputs (the E2E compose pin, the lockfile),
  // but it must include the probes and this workflow itself.
  const paths = [...on.matchAll(/^ {6}- "([^"]+)"[ \t]*$/gm)].map((match) => match[1]);
  // Probe 6 pipes its dump through the #3046 archive reader's CLI, so a PR
  // that changes the reader re-runs the probes.
  for (const required of [
    'scripts/migration/capture-probes/**',
    CAPTURE_PROBES,
    'packages/data-model/src/archive/**',
    'packages/data-model/bin/archive-meta.ts',
  ]) {
    assert.ok(paths.includes(required), `capture probes must run on a PR touching ${required}`);
  }
  assert.doesNotMatch(w, /^\s+(?:schedule|push):/m, 'capture probes have no schedule and no push trigger');

  // Every permissions block, top-level or job-level, is exactly contents: read.
  const lines = w.split('\n');
  const permissionBlocks = [];
  lines.forEach((line, index) => {
    const head = /^(\s*)permissions:(.*)$/.exec(line);
    if (!head) return;
    const body = [];
    for (const next of lines.slice(index + 1)) {
      if (next.trim() === '') continue;
      if (next.length - next.trimStart().length <= head[1].length) break;
      body.push(next.trim());
    }
    permissionBlocks.push({ indent: head[1].length, inline: head[2].trim(), body });
  });
  assert.ok(
    permissionBlocks.some((block) => block.indent === 0),
    'capture probes declare top-level permissions',
  );
  for (const block of permissionBlocks) {
    assert.equal(block.inline, '', 'a permissions block may not be inline (write-all, {})');
    assert.deepEqual(block.body, ['contents: read'], 'every permissions block is exactly contents: read');
  }
  assert.doesNotMatch(w, /\bsecrets\./, 'capture probes must not receive a secret');

  // Only the two pinned actions run: no local composite or reusable workflow,
  // no docker:// action. Checkout keeps no token, and setup-node restores no
  // cache.
  const uses = [...w.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map((match) => match[1]);
  assert.deepEqual(
    uses.map((ref) => ref.split('@')[0]).sort(),
    ['actions/checkout', 'actions/setup-node'],
    'capture probes use actions/checkout and actions/setup-node only',
  );
  for (const ref of uses) {
    assert.match(ref, /^actions\/(?:checkout|setup-node)@[0-9a-f]{40}$/, `${ref} must be pinned by SHA`);
  }
  const steps = w.slice(w.search(/^jobs:/m)).split(/^ {6}- /m).slice(1);
  const stepsUsing = (action) =>
    steps.filter((step) => new RegExp(`^\\s*uses:\\s*actions/${action}@`, 'm').test(step));
  assert.equal(stepsUsing('checkout').length, 1);
  for (const step of stepsUsing('checkout')) {
    assert.match(step, /^\s+persist-credentials:\s*false\s*$/m, 'checkout must not persist credentials');
    assert.equal(step.match(/persist-credentials:/g).length, 1, 'persist-credentials must be set exactly once');
  }
  assert.equal(stepsUsing('setup-node').length, 1);
  for (const step of stepsUsing('setup-node')) {
    assert.doesNotMatch(step, /^\s+cache(?:-dependency-path)?:/m, 'setup-node must not restore a cache');
    assert.match(
      step,
      /^\s+package-manager-cache:\s*false\s*$/m,
      'the pinned setup-node caches by default for a packageManager field; turn it off',
    );
  }
  assert.doesNotMatch(w, /github\.token/, 'capture probes must not reach the GitHub token');
  assert.doesNotMatch(w, /^\s*-\s*\{/m, 'flow-style steps would hide uses: from these checks');
  assert.doesNotMatch(w, /["']uses["']\s*:/, 'quoted uses: keys would hide actions from these checks');
  assert.doesNotMatch(w, /upload-artifact|actions\/cache/, 'no artifact or cache may carry probe data');
  assert.match(w, /runs-on:\s*depot-ubuntu-24\.04-4\b/);

  // Every image is tag@sha256, and the matrix runs the docker-compose.e2e.yml pin.
  const images = [...w.matchAll(/\bmongo:[^\s"']+/g)].map((match) => match[0]);
  assert.ok(images.length > 0, 'capture probes must name their Mongo image');
  for (const image of images) {
    assert.match(image, /^mongo:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/, `${image} must be pinned by digest`);
  }
  const e2ePin = /image:\s*(mongo:\S+)/.exec(read(E2E_COMPOSE))[1];
  assert.ok(images.includes(e2ePin), 'the probe matrix must run the local E2E pin');

  // Hidden code is scanned before the install, and the install runs no
  // lifecycle scripts.
  const scan = w.indexOf('node scripts/check-hidden-code.mjs');
  const install = w.indexOf('npm ci --ignore-scripts');
  assert.ok(scan > 0, 'capture probes must scan for hidden code');
  assert.ok(install > scan, 'the hidden-code scan must precede npm ci');
  assert.doesNotMatch(w, /npm ci(?! --ignore-scripts)/, 'every npm ci must pass --ignore-scripts');

  // Probes 1-6: probe 6 runs mongodump and mongorestore from the pinned image.
  assert.match(w, /npm run probes:capture -- --fresh-container --probes 1-6 /);
  // The summary carries the table and the validated results JSON (collapsed),
  // which is the only way the Linux rows reach the evidence doc.
  assert.match(
    w,
    /npm run --silent probes:report -- --in "\$RUNNER_TEMP\/capture-probes\.json" --json-details >> "\$GITHUB_STEP_SUMMARY"/,
  );
  // Expressions reach shells through env, never interpolated into a script.
  for (const line of w.split('\n').filter((l) => l.includes('${{'))) {
    assert.match(
      line,
      /^\s*(?:-\s+)?(?:[A-Z][A-Z0-9_]*|name|group):\s/,
      `a workflow expression may only feed env, a name or a group: ${line.trim()}`,
    );
  }
});

test('sync-bridge conformance runs in its own lean, secret-free Depot workflow', () => {
  // #3020: the rs0 and Postgres-engine tiers need Docker, which ci.yml may
  // never run, so they get their own workflow, built like capture-probes.yml.
  // It gates PRs that touch the workspace and can be dispatched; it has no
  // schedule. The data is synthetic, but nothing may leave as an artifact.
  // The tiers also bind against code outside the workspace: the pg and
  // mongodb driver closures in package-lock.json (pg's own dependencies are
  // caret ranges), the D2 transforms (packages/data-model), the D1 DDL
  // (packages/db) and the money codec (packages/money). A PR touching any of
  // them runs the tiers too. So does the migration scripts' code the bridge
  // imports: the archive-age helper (scripts/migration/lib) and the ledger
  // checker, which the rs0 clear-halt drill runs through main().
  const w = stripComments(read(SYNC_BRIDGE_CONFORMANCE));
  const on = /^on:[ \t]*\n((?:[ \t]*\n|[ \t]+\S.*\n)*)/m.exec(w)?.[1] ?? '';
  assert.deepEqual(
    [...on.matchAll(/^  ([a-z_]+):/gm)].map((match) => match[1]),
    ['pull_request', 'workflow_dispatch'],
    'sync-bridge conformance triggers on a PR and on dispatch only',
  );
  const paths = [...on.matchAll(/^ {6}- "([^"]+)"[ \t]*$/gm)].map((match) => match[1]);
  for (const required of [
    'apps/sync-bridge/**',
    SYNC_BRIDGE_CONFORMANCE,
    'package-lock.json',
    'packages/data-model/**',
    'packages/db/**',
    'packages/money/**',
    'scripts/migration/lib/**',
    'scripts/check-migration-ledger.mjs',
  ]) {
    assert.ok(paths.includes(required), `sync-bridge conformance must run on a PR touching ${required}`);
  }
  assert.doesNotMatch(w, /^\s+(?:schedule|push):/m, 'sync-bridge conformance has no schedule and no push trigger');

  // Every permissions block, top-level or job-level, is exactly contents: read.
  const lines = w.split('\n');
  const permissionBlocks = [];
  lines.forEach((line, index) => {
    const head = /^(\s*)permissions:(.*)$/.exec(line);
    if (!head) return;
    const body = [];
    for (const next of lines.slice(index + 1)) {
      if (next.trim() === '') continue;
      if (next.length - next.trimStart().length <= head[1].length) break;
      body.push(next.trim());
    }
    permissionBlocks.push({ indent: head[1].length, inline: head[2].trim(), body });
  });
  assert.ok(
    permissionBlocks.some((block) => block.indent === 0),
    'sync-bridge conformance declares top-level permissions',
  );
  for (const block of permissionBlocks) {
    assert.equal(block.inline, '', 'a permissions block may not be inline (write-all, {})');
    assert.deepEqual(block.body, ['contents: read'], 'every permissions block is exactly contents: read');
  }
  assert.doesNotMatch(w, /\bsecrets\./, 'sync-bridge conformance must not receive a secret');

  // Only the two pinned actions run. Checkout keeps no token, and setup-node
  // restores no cache.
  const uses = [...w.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map((match) => match[1]);
  assert.deepEqual(
    uses.map((ref) => ref.split('@')[0]).sort(),
    ['actions/checkout', 'actions/setup-node'],
    'sync-bridge conformance uses actions/checkout and actions/setup-node only',
  );
  for (const ref of uses) {
    assert.match(ref, /^actions\/(?:checkout|setup-node)@[0-9a-f]{40}$/, `${ref} must be pinned by SHA`);
  }
  const steps = w.slice(w.search(/^jobs:/m)).split(/^ {6}- /m).slice(1);
  const stepsUsing = (action) =>
    steps.filter((step) => new RegExp(`^\\s*uses:\\s*actions/${action}@`, 'm').test(step));
  assert.equal(stepsUsing('checkout').length, 1);
  for (const step of stepsUsing('checkout')) {
    assert.match(step, /^\s+persist-credentials:\s*false\s*$/m, 'checkout must not persist credentials');
    assert.equal(step.match(/persist-credentials:/g).length, 1, 'persist-credentials must be set exactly once');
  }
  assert.equal(stepsUsing('setup-node').length, 1);
  for (const step of stepsUsing('setup-node')) {
    assert.doesNotMatch(step, /^\s+cache(?:-dependency-path)?:/m, 'setup-node must not restore a cache');
    assert.match(
      step,
      /^\s+package-manager-cache:\s*false\s*$/m,
      'the pinned setup-node caches by default for a packageManager field; turn it off',
    );
    assert.match(step, /^\s+node-version:\s*"26\.5\.1"\s*$/m);
  }
  assert.doesNotMatch(w, /github\.token/, 'sync-bridge conformance must not reach the GitHub token');
  assert.doesNotMatch(w, /^\s*-\s*\{/m, 'flow-style steps would hide uses: from these checks');
  assert.doesNotMatch(w, /["']uses["']\s*:/, 'quoted uses: keys would hide actions from these checks');
  assert.doesNotMatch(w, /upload-artifact|actions\/cache/, 'no artifact or cache may carry test data');
  assert.match(w, /runs-on:\s*depot-ubuntu-24\.04-4\b/);

  // Every image is tag@sha256. Mongo is the docker-compose.e2e.yml pin.
  // Postgres is exactly the string below: the postgres:18 index digest Docker
  // Hub reported on 2026-10-06 (postgres:18 == postgres:18.6). The pin cannot
  // prove offline that a digest exists, so changing it means changing this
  // constant in the same review, and a well-known placeholder is refused here
  // as well.
  const PG18_IMAGE = 'postgres:18.6@sha256:6737476511d43c91c7cee9aa027b5d30458b7ed0f3af663ff8715c14ce4355b6';
  const pg18Digest = PG18_IMAGE.split('@sha256:')[1];
  assert.match(pg18Digest, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(pg18Digest, /^(.)\1{63}$/, 'the Postgres digest may not be one repeated character');
  assert.doesNotMatch(pg18Digest, /deadbeef|0123456789abcdef/, 'the Postgres digest may not be a placeholder');
  const mongoImages = [...w.matchAll(/\bmongo:[^\s"']+/g)].map((match) => match[0]);
  assert.ok(mongoImages.length > 0, 'sync-bridge conformance must name its Mongo image');
  const e2ePin = /image:\s*(mongo:\S+)/.exec(read(E2E_COMPOSE))[1];
  for (const image of mongoImages) {
    assert.equal(image, e2ePin, `${image} must be the docker-compose.e2e.yml pin`);
  }
  const postgresImages = [...w.matchAll(/\bpostgres:(?!\/\/)[^\s"']+/g)].map((match) => match[0]);
  assert.ok(postgresImages.length > 0, 'sync-bridge conformance must name its Postgres image');
  for (const image of postgresImages) {
    assert.equal(image, PG18_IMAGE, `${image} must be the pinned postgres:18.6 digest`);
  }

  // Both engines listen on the runner's loopback only. Postgres gets the C.UTF-8
  // builtin locale, and mongod a single-member replica set named rs0.
  const publishes = [...w.matchAll(/(?:^|\s)(?:-p|--publish)[ =](\S+)/g)].map((match) => match[1]);
  assert.equal(publishes.length, 2, 'one published port per engine');
  for (const publish of publishes) {
    assert.match(publish, /^127\.0\.0\.1:\d+:\d+$/, `${publish} must bind 127.0.0.1 only`);
  }
  assert.match(w, /docker run -d[^\n]*\n?[^\n]*mongo:[^\s"']+[^\n]*--replSet rs0/);
  assert.match(w, /POSTGRES_HOST_AUTH_METHOD=trust/);
  assert.match(w, /POSTGRES_INITDB_ARGS='--locale-provider=builtin --locale=C\.UTF-8 --encoding=UTF8'/);

  // Hidden code is scanned before the install, and the install runs no
  // lifecycle scripts.
  const scan = w.indexOf('node scripts/check-hidden-code.mjs');
  const npmPin = w.indexOf('npm install --global npm@12.0.1');
  const install = w.indexOf('npm ci --ignore-scripts');
  assert.ok(scan > 0, 'sync-bridge conformance must scan for hidden code');
  assert.ok(npmPin > scan, 'the npm pin comes after the hidden-code scan');
  assert.ok(install > npmPin, 'the hidden-code scan and the npm pin must precede npm ci');
  assert.doesNotMatch(w, /npm ci(?! --ignore-scripts)/, 'every npm ci must pass --ignore-scripts');
  assert.ok(w.indexOf('docker run -d') > install, 'the containers start after the install');

  // Both tiers run, and neither may pass by skipping.
  const rs0 = steps.find((step) => step.includes('npm run test:rs0 -w @gogocash/sync-bridge'));
  assert.ok(rs0, 'sync-bridge conformance must run the rs0 tier');
  assert.match(rs0, /SYNC_BRIDGE_TEST_MONGO_URI: "mongodb:\/\/127\.0\.0\.1:27017\/\?replicaSet=rs0&directConnection=true"/);
  assert.match(rs0, /SYNC_BRIDGE_TEST_MONGO_INITIATE: "1"/);
  assert.match(rs0, /SYNC_BRIDGE_REQUIRE_MONGO: "1"/);
  const pg = steps.find((step) => step.includes('npm run test:pg -w @gogocash/sync-bridge'));
  assert.ok(pg, 'sync-bridge conformance must run the Postgres tier');
  assert.match(pg, /SYNC_BRIDGE_TEST_PG_URL: "postgres:\/\/postgres@127\.0\.0\.1:5432\/postgres"/);
  assert.match(pg, /SYNC_BRIDGE_REQUIRE_PG: "1"/);
  // #3018: the crash tier needs both engines, requires both, and runs after
  // the Postgres tier.
  const e2e = steps.find((step) => step.includes('npm run test:e2e -w @gogocash/sync-bridge'));
  assert.ok(e2e, 'sync-bridge conformance must run the e2e crash tier');
  assert.match(e2e, /SYNC_BRIDGE_TEST_MONGO_URI: "mongodb:\/\/127\.0\.0\.1:27017\/\?replicaSet=rs0&directConnection=true"/);
  assert.match(e2e, /SYNC_BRIDGE_TEST_MONGO_INITIATE: "1"/);
  assert.match(e2e, /SYNC_BRIDGE_REQUIRE_MONGO: "1"/);
  assert.match(e2e, /SYNC_BRIDGE_TEST_PG_URL: "postgres:\/\/postgres@127\.0\.0\.1:5432\/postgres"/);
  assert.match(e2e, /SYNC_BRIDGE_REQUIRE_PG: "1"/);
  assert.ok(steps.indexOf(e2e) > steps.indexOf(pg), 'the e2e tier runs after the Postgres tier');
  assert.match(w, /^\s+timeout-minutes: 30$/m, 'the conformance job has room for the e2e tier');

  // The containers and their anonymous volumes go, whatever happened before.
  const cleanup = steps.filter((step) => step.includes('docker rm -f -v'));
  assert.equal(cleanup.length, 1, 'one cleanup step removes the containers');
  assert.match(cleanup[0], /^\s+if:\s*always\(\)\s*$/m, 'the cleanup step must run under if: always()');
  assert.ok(steps.indexOf(cleanup[0]) === steps.length - 1, 'the cleanup step runs last');

  // Expressions reach shells through env, never interpolated into a script.
  for (const line of w.split('\n').filter((l) => l.includes('${{'))) {
    assert.match(
      line,
      /^\s*(?:-\s+)?(?:[A-Z][A-Z0-9_]*|name|group):\s/,
      `a workflow expression may only feed env, a name or a group: ${line.trim()}`,
    );
  }

  assert.match(
    read(DEPOT_WORKFLOWS_README),
    /^\| `sync-bridge-conformance\.yml` \| [^|\n]+\| [^|\n]+\| none \|$/m,
    'the workflows README must list the conformance workflow, its trigger and that it has no secrets',
  );
});

test('postgres 18.6 proof runs in its own lean, secret-free Depot workflow on every PR', () => {
  // Founder 2026-10-06 11:49 ICT / A1.11: roles.sql, roles:diff, the plan
  // CREATE EXTENSION set, and pg@8.23 must hit a real postgres:18.6 on every
  // PR, not only PGlite 17.5. ci.yml may never run Docker, so this is a
  // sibling workflow with no path filter. Heavy PG18 suites stay in the
  // existing path-filtered conformance/image jobs.
  const w = stripComments(read(PG18_PROOF));
  const on = /^on:[ \t]*\n((?:[ \t]*\n|[ \t]+\S.*\n)*)/m.exec(w)?.[1] ?? '';
  assert.deepEqual(
    [...on.matchAll(/^  ([a-z_]+):/gm)].map((match) => match[1]),
    ['pull_request', 'workflow_dispatch'],
    'pg18-proof triggers on every PR and on dispatch only',
  );
  assert.doesNotMatch(on, /paths:/, 'pg18-proof has no path filter: it runs on every PR');
  assert.doesNotMatch(w, /^\s+(?:schedule|push):/m, 'pg18-proof has no schedule and no push trigger');

  const lines = w.split('\n');
  const permissionBlocks = [];
  lines.forEach((line, index) => {
    const head = /^(\s*)permissions:(.*)$/.exec(line);
    if (!head) return;
    const body = [];
    for (const next of lines.slice(index + 1)) {
      if (next.trim() === '') continue;
      if (next.length - next.trimStart().length <= head[1].length) break;
      body.push(next.trim());
    }
    permissionBlocks.push({ indent: head[1].length, inline: head[2].trim(), body });
  });
  assert.ok(
    permissionBlocks.some((block) => block.indent === 0),
    'pg18-proof declares top-level permissions',
  );
  for (const block of permissionBlocks) {
    assert.equal(block.inline, '', 'a permissions block may not be inline (write-all, {})');
    assert.deepEqual(block.body, ['contents: read'], 'every permissions block is exactly contents: read');
  }
  assert.doesNotMatch(w, /\bsecrets\./, 'pg18-proof must not receive a secret');

  const uses = [...w.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map((match) => match[1]);
  assert.deepEqual(
    uses.map((ref) => ref.split('@')[0]).sort(),
    ['actions/checkout', 'actions/setup-node'],
    'pg18-proof uses actions/checkout and actions/setup-node only',
  );
  for (const ref of uses) {
    assert.match(ref, /^actions\/(?:checkout|setup-node)@[0-9a-f]{40}$/, `${ref} must be pinned by SHA`);
  }
  const steps = w.slice(w.search(/^jobs:/m)).split(/^ {6}- /m).slice(1);
  const stepsUsing = (action) =>
    steps.filter((step) => new RegExp(`^\\s*uses:\\s*actions/${action}@`, 'm').test(step));
  assert.equal(stepsUsing('checkout').length, 1);
  for (const step of stepsUsing('checkout')) {
    assert.match(step, /^\s+persist-credentials:\s*false\s*$/m, 'checkout must not persist credentials');
    assert.equal(step.match(/persist-credentials:/g).length, 1, 'persist-credentials must be set exactly once');
  }
  assert.equal(stepsUsing('setup-node').length, 1);
  for (const step of stepsUsing('setup-node')) {
    assert.doesNotMatch(step, /^\s+cache(?:-dependency-path)?:/m, 'setup-node must not restore a cache');
    assert.match(
      step,
      /^\s+package-manager-cache:\s*false\s*$/m,
      'the pinned setup-node caches by default for a packageManager field; turn it off',
    );
    assert.match(step, /^\s+node-version:\s*"26\.5\.1"\s*$/m);
  }
  assert.doesNotMatch(w, /github\.token/, 'pg18-proof must not reach the GitHub token');
  assert.doesNotMatch(w, /^\s*-\s*\{/m, 'flow-style steps would hide uses: from these checks');
  assert.doesNotMatch(w, /["']uses["']\s*:/, 'quoted uses: keys would hide actions from these checks');
  assert.doesNotMatch(w, /upload-artifact|actions\/cache/, 'no artifact or cache may carry test data');
  assert.match(w, /runs-on:\s*depot-ubuntu-24\.04-4\b/);

  const job = jobBlock(w, 'proof');
  assert.match(
    job,
    new RegExp(`^ {4}env:\\n(?:[ \\t]*\\n)*? {6}PG_IMAGE: "${escapeRegExp(PG18_IMAGE)}"$`, 'm'),
  );
  const images = [...w.matchAll(/\bpostgres:(?!\/\/)[^\s"']+/g)].map((match) => match[0]);
  assert.deepEqual(images, [PG18_IMAGE], 'pg18-proof names exactly one postgres image, PG18_IMAGE');

  const hidden = steps.findIndex((step) => step.includes('node scripts/check-hidden-code.mjs'));
  const install = steps.findIndex((step) => step.includes('npm ci --ignore-scripts --include=dev'));
  const start = steps.findIndex((step) => step.includes('PG_CONTAINER_NAME='));
  const ready = steps.findIndex(
    (step) =>
      step.includes('cat /proc/1/comm') && step.includes('pg_isready --host=127.0.0.1'),
  );
  const version = steps.findIndex((step) => step.includes("SHOW server_version"));
  const extensions = steps.findIndex((step) => step.includes('CREATE EXTENSION IF NOT EXISTS pg_trgm'));
  const roles = steps.findIndex((step) => step.includes('packages/db/roles/roles.sql'));
  const diff = steps.findIndex((step) => step.includes('roles:diff -w @gogocash/db'));
  const loadWindow = steps.findIndex((step) => step.includes('etl-load-open.sql'));
  const hostReady = steps.findIndex((step) => step.includes('/dev/tcp/127.0.0.1/5432'));
  const driver = steps.findIndex((step) =>
    step.includes('node scripts/migration/pg18-driver-smoke.mjs'),
  );
  const cleanup = steps.findIndex((step) => step.includes('docker rm -f -v'));
  assert.ok(hidden === 2, 'hidden-code is the first run step after the two actions');
  assert.ok(hidden < install && install < start && start < ready);
  assert.ok(ready < version && version < extensions && extensions < roles);
  assert.ok(roles < diff && diff < loadWindow && loadWindow < hostReady && hostReady < driver && driver < cleanup);
  assert.match(steps[loadWindow], /etl-load-open\.sql/);
  assert.match(steps[loadWindow], /etl-load-defaults\.sql/);
  assert.match(steps[loadWindow], /etl-load-close\.sql/);
  assert.match(steps[loadWindow], /--dbname=postgres/);
  assert.match(steps[loadWindow], /--username=etl_loader/);
  assert.match(steps[loadWindow], /--username=verify_ro/);
  assert.equal(cleanup, steps.length - 1, 'the cleanup step runs last');
  assert.match(steps[start], /container="pg18-proof-\$\{GITHUB_RUN_ID\}-\$\{GITHUB_RUN_ATTEMPT\}"/);
  assert.match(steps[start], /PG_CONTAINER_NAME=/);
  assert.match(steps[start], /--name "\$container"/);
  assert.match(steps[start], /--publish 127\.0\.0\.1:5432:5432/);
  assert.match(steps[start], /POSTGRES_HOST_AUTH_METHOD=trust/);
  assert.match(steps[start], /--locale-provider=builtin --locale=C\.UTF-8 --encoding=UTF8/);
  assert.match(steps[start], /shared_preload_libraries=pg_stat_statements/);
  assert.match(steps[start], /"\$PG_IMAGE"/);
  assert.doesNotMatch(steps[start], /0\.0\.0\.0|--publish (?!127\.0\.0\.1:)/);
  assert.match(steps[ready], /cat \/proc\/1\/comm/);
  assert.match(steps[ready], /pg_isready --host=127\.0\.0\.1/);
  assert.match(steps[version], /18\.6\*/);
  for (const ext of ['pgcrypto', 'uuid-ossp', 'citext', 'pg_trgm', 'pg_stat_statements', 'unaccent']) {
    assert.ok(steps[extensions].includes(ext), `CREATE EXTENSION must name ${ext}`);
  }
  assert.match(steps[roles], /roles\.sql/);
  assert.match(steps[diff], /--print-query/);
  assert.match(steps[diff], /--snapshot/);
  assert.match(steps[hostReady], /\/dev\/tcp\/127\.0\.0\.1\/5432/);
  assert.match(steps[driver], /^\s+PG18_PROOF_URL: "postgres:\/\/postgres@127\.0\.0\.1:5432\/postgres"$/m);
  assert.match(steps[cleanup], /^\s+if:\s*always\(\)\s*$/m);
  assert.match(steps[cleanup], /docker rm -f -v "\$PG_CONTAINER_NAME"/);
  assert.match(steps[cleanup], /--filter "name=\^pg18-proof"/);

  assert.match(read(PG18_PROOF), /npm install --global npm@12\.0\.1/);
  assert.ok(exists('scripts/migration/pg18-driver-smoke.mjs'), 'the pg@8.23 smoke script must exist');
  assert.match(
    read('scripts/migration/pg18-driver-smoke.mjs'),
    /pgVersion !== "8\.23\.1"/,
  );
  assert.match(
    read('scripts/migration/pg18-driver-smoke.mjs'),
    /connectAttempts = 15/,
    'the smoke retries connect only; version and pin assertions stay single-shot',
  );
  const knip = JSON.parse(read('knip.json'));
  const knipRootEntry = knip.workspaces['.']?.entry ?? [];
  assert.ok(
    knipRootEntry.includes('scripts/migration/pg18-driver-smoke.mjs'),
    'knip must enter the pg@8.23 smoke: the workflow YAML is not an import graph',
  );
  assert.deepEqual(
    knip.ignoreIssues?.['scripts/migration/pg18-driver-smoke.mjs'],
    ['unlisted'],
    'the smoke createRequires pg from @gogocash/migration-loader (decision 17); knip must not demand a root pg',
  );

  for (const line of w.split('\n').filter((l) => l.includes('${{'))) {
    assert.match(
      line,
      /^\s*(?:-\s+)?(?:[A-Z][A-Z0-9_]*|name|group):\s/,
      `a workflow expression may only feed env, a name or a group: ${line.trim()}`,
    );
  }

  assert.match(
    read(DEPOT_WORKFLOWS_README),
    /^\| `pg18-proof\.yml` \| [^|\n]+\| [^|\n]+\| none \|$/m,
    'the workflows README must list pg18-proof, its trigger and that it has no secrets',
  );
});

test('D4-P dress rehearsal runs on loopback docker mongo rs0 + postgres 18.6, secret-free (#3014, #3022)', () => {
  const raw = read(D4P_DRESS_REHEARSAL);
  const w = stripComments(raw);
  assert.match(w, /^name: D4-P Dress Rehearsal$/m);
  const on = /^on:[ \t]*\n((?:[ \t]*\n|[ \t]+\S.*\n)*)/m.exec(w)?.[1] ?? '';
  assert.deepEqual(
    [...on.matchAll(/^  ([a-z_]+):/gm)].map((match) => match[1]),
    ['pull_request', 'workflow_dispatch'],
    'the dress rehearsal triggers on a PR and on dispatch only',
  );
  assert.doesNotMatch(w, /^\s+(?:schedule|push):/m, 'no schedule and no push');
  assert.doesNotMatch(w, /\bsecrets\./, 'no secret');
  assert.match(w, /^permissions:\n  contents: read\n  statuses: write\n  checks: write$/m);
  assert.match(w, /runs-on:\s*depot-ubuntu-24\.04-4\b/);
  assert.match(w, /node scripts\/check-hidden-code\.mjs/);
  assert.match(w, /npm ci --ignore-scripts --include=dev/);
  const e2ePin = /image:\s*(mongo:\S+)/.exec(read(E2E_COMPOSE))[1];
  assert.ok(w.includes(e2ePin), 'mongo pin matches docker-compose.e2e.yml');
  assert.ok(w.includes(PG18_IMAGE), 'postgres pin is PG18_IMAGE');
  assert.match(w, /node scripts\/migration\/d4p-dress-rehearsal\.mjs/);
  assert.match(w, /::error::/);
  assert.match(w, /d4p-dress-rehearsal:/);
  assert.match(w, /node scripts\/migration\/d4p-dress-report-failure\.mjs/);
  assert.match(w, /if:\s*failure\(\)/);
  assert.ok(w.includes('GH_TOKEN: ${{ github.token }}'), 'Depot does not inject GITHUB_TOKEN unless github.token is referenced');
  assert.equal((w.match(/github\.token/g) ?? []).length, 1, 'github.token may appear exactly once');
  assert.match(read('scripts/migration/d4p-dress-report-failure.mjs'), /d4p-dress-error/);
  assert.match(read('scripts/migration/d4p-dress-report-failure.mjs'), /env\.GITHUB_TOKEN \|\| env\.GH_TOKEN/);
  assert.ok(
    JSON.parse(read('knip.json')).workspaces['.']?.entry?.includes('scripts/migration/d4p-dress-report-failure.mjs'),
    'knip must enter the dress failure reporter: the workflow YAML is not an import graph',
  );
  assert.match(w, /2>"\$err"/);
  assert.doesNotMatch(w, /2> >\(/);
  assert.doesNotMatch(w, /node -e/);
  assert.doesNotMatch(w, /node <</);
  for (const line of w.split('\n').filter((l) => l.includes('${{'))) {
    assert.match(
      line,
      /^\s*(?:-\s+)?(?:[A-Z][A-Z0-9_]*|name|group):\s/,
      `a workflow expression may only feed env, a name or a group: ${line.trim()}`,
    );
  }
  assert.doesNotMatch(w, /planetscale|railway\.app|hyperdrive|gogocash-prod|NEON_/i);
  assert.match(w, /127\.0\.0\.1/);
  assert.match(w, /if:\s*always\(\)/);
  assert.match(w, /docker rm -f -v/);
  assert.match(
    read(DEPOT_WORKFLOWS_README),
    /^\| `d4p-dress-rehearsal\.yml` \| [^|\n]+\| [^|\n]+\| none \|$/m,
    'the workflows README must list the dress rehearsal, its trigger and that it has no secrets',
  );
});

test('sync-bridge conformance runs the bridge_cdc privilege test on an auth-enabled rs0 (#3020, #3015)', () => {
  // The rs0 tier's bridge_cdc privilege test needs a second mongod with
  // access control on and a keyFile, which holds no user until the harness
  // creates one over the localhost exception. A published port arrives from
  // the bridge gateway, which the exception does not cover, so this mongod
  // runs on the host network and binds 127.0.0.1 only. Its keyFile is made
  // inside the container from /dev/urandom; no credential, secret or env
  // value reaches it.
  const w = stripComments(read(SYNC_BRIDGE_CONFORMANCE));
  const steps = w.slice(w.search(/^jobs:/m)).split(/^ {6}- /m).slice(1);
  const starts = steps.filter((step) => step.includes('--name sync-bridge-mongo-auth'));
  assert.equal(starts.length, 1, 'one step starts the auth-enabled mongod');
  const start = starts[0];
  const run = /docker run -d --name sync-bridge-mongo-auth (.*)$/m.exec(start)?.[1] ?? '';
  const e2ePin = /image:\s*(mongo:\S+)/.exec(read(E2E_COMPOSE))[1];
  assert.ok(run.startsWith(`--network host --entrypoint bash ${e2ePin} -c '`), 'host network, the docker-compose.e2e.yml pin');
  for (const flag of ['--replSet rs0', '--bind_ip 127.0.0.1 ', '--port 27018', '--auth', '--keyFile /tmp/keyfile']) {
    assert.ok(run.includes(flag), `the auth-enabled mongod runs with ${flag.trim()}`);
  }
  assert.doesNotMatch(start, /--bind_ip_all|--publish|-p |0\.0\.0\.0/, 'on the host network it listens on loopback only');
  assert.match(run, /umask 077; head -c 48 \/dev\/urandom \| base64 -w0 > \/tmp\/keyfile; chown mongodb:mongodb \/tmp\/keyfile;/);
  assert.match(run, /exec docker-entrypoint\.sh mongod /, 'the image entrypoint drops to the mongodb user');
  assert.doesNotMatch(start, /^\s+env:/m, 'nothing from the environment reaches the container');
  assert.doesNotMatch(w, /createUser|MONGO_INITDB_/, 'the workflow creates no user; the harness does, with a random password');

  // The wait only pings, and both come before the rs0 tier that uses the URI.
  const wait = steps.find((step) => step.includes('docker exec sync-bridge-mongo-auth'));
  assert.ok(wait, 'a step waits for the auth-enabled mongod');
  assert.match(wait, /docker exec sync-bridge-mongo-auth mongosh --port 27018 --quiet --eval "db\.adminCommand\('ping'\)\.ok"/);
  const rs0 = steps.find((step) => step.includes('npm run test:rs0 -w @gogocash/sync-bridge'));
  assert.match(rs0, /^\s+SYNC_BRIDGE_TEST_AUTH_MONGO_URI: "mongodb:\/\/127\.0\.0\.1:27018\/\?directConnection=true"$/m);
  assert.ok(steps.indexOf(start) < steps.indexOf(wait) && steps.indexOf(wait) < steps.indexOf(rs0));

  // The container goes with the others: the cleanup filter names its prefix.
  const cleanup = steps.find((step) => step.includes('docker rm -f -v'));
  assert.match(cleanup, /--filter "name=\^sync-bridge-"/);
});

test('sync-bridge conformance gates the §14.2-B case registry and writes its value-free step summary (#3018)', () => {
  // The case registry (apps/sync-bridge/test/conformance/) maps every plan
  // §14.2-B case to conformance-tier tests. Its completeness test needs no
  // engine, so it runs before the containers start. Each tier also writes a
  // results file (file, test name and outcome per test, no value) through
  // the case reporter, and a final step turns the three files into the
  // per-case table the founder copies into the d4-conformance-14-2-b ledger
  // entry: the commit, the image pins, ids and counts.
  const w = stripComments(read(SYNC_BRIDGE_CONFORMANCE));
  const steps = w.slice(w.search(/^jobs:/m)).split(/^ {6}- /m).slice(1);
  const indexOf = (needle) => steps.findIndex((step) => step.includes(needle));

  const manifest = JSON.parse(read('apps/sync-bridge/package.json'));
  assert.equal(manifest.scripts['test:conformance'], 'node --test test/conformance/*.test.ts');
  const registry = indexOf('npm run test:conformance -w @gogocash/sync-bridge');
  assert.ok(registry >= 0, 'the registry completeness test runs');
  assert.doesNotMatch(steps[registry], /^\s+env:/m, 'it needs no engine and gets no target');
  assert.ok(registry > indexOf('npm ci --ignore-scripts'), 'after the install');
  assert.ok(registry < indexOf('docker run -d'), 'before any container starts');
  // The registry reads its cases from the plan, so a PR that rewords §14.2-B
  // runs the gate too, rather than failing the next sync-bridge PR.
  const on = /^on:[ \t]*\n((?:[ \t]*\n|[ \t]+\S.*\n)*)/m.exec(w)?.[1] ?? '';
  const paths = [...on.matchAll(/^ {6}- "([^"]+)"[ \t]*$/gm)].map((match) => match[1]);
  assert.ok(paths.includes('docs/migration/zero-loss-plan.md'), 'a PR touching the plan runs the registry gate');

  // The rs0 soak (model.seeded-randomized-mix) stores into a fresh database
  // on SYNC_BRIDGE_TEST_PG_URL when one is set, and into PGlite otherwise.
  // The rs0 tier gets the URL, so the model case runs on postgres:18 here.
  const rs0 = steps[indexOf('npm run test:rs0 -w @gogocash/sync-bridge')];
  assert.match(
    rs0,
    /^\s+SYNC_BRIDGE_TEST_PG_URL: "postgres:\/\/postgres@127\.0\.0\.1:5432\/postgres"$/m,
    'the rs0 soak runs on the Postgres container',
  );
  assert.ok(indexOf('pg_isready') < steps.indexOf(rs0), 'Postgres is ready before the rs0 tier');

  const tiers = ['rs0', 'pg', 'e2e'];
  for (const tier of tiers) {
    const step = steps[indexOf(`npm run test:${tier} -w @gogocash/sync-bridge`)];
    const exported = `export NODE_OPTIONS="--test-reporter=spec --test-reporter-destination=stdout --test-reporter=./test/conformance/case-reporter.ts --test-reporter-destination=$RUNNER_TEMP/conformance-${tier}.jsonl"`;
    const lines = step.split('\n').map((line) => line.trim());
    assert.ok(lines.includes('set -euo pipefail'), `the ${tier} tier runs under set -euo pipefail`);
    assert.ok(lines.includes(exported), `the ${tier} tier keeps spec on stdout and writes conformance-${tier}.jsonl`);
    assert.ok(
      lines.indexOf(exported) < lines.indexOf(`npm run test:${tier} -w @gogocash/sync-bridge`),
      `the ${tier} reporter is set before the tier runs`,
    );
  }

  const summaries = steps.filter((step) => step.includes('node apps/sync-bridge/test/conformance/summary.ts'));
  assert.equal(summaries.length, 1, 'one step writes the §14.2-B summary');
  const summary = summaries[0];
  assert.match(summary, /^\s+if:\s*always\(\)\s*$/m, 'the summary is written whatever the tiers did');
  assert.match(summary, /--commit "\$\(git rev-parse HEAD\)"/);
  assert.match(summary, /--mongo-image "\$\(image_of sync-bridge-mongo\)"/);
  assert.match(summary, /--pg-image "\$\(image_of sync-bridge-postgres\)"/);
  assert.match(summary, /image_of\(\) \{ docker inspect --format '\{\{\.Config\.Image\}\}' "\$1" 2>\/dev\/null \|\| echo unknown; \}/);
  for (const tier of tiers) {
    assert.ok(summary.includes(`--results "${tier}=$RUNNER_TEMP/conformance-${tier}.jsonl"`), `the summary reads the ${tier} file`);
  }
  assert.match(summary, />> "\$GITHUB_STEP_SUMMARY"\s*$/m, 'it appends to the step summary, and nothing else');
  assert.doesNotMatch(summary, /upload|curl|wget|gh /, 'the summary goes nowhere else');
  const summaryAt = steps.indexOf(summary);
  assert.ok(summaryAt > indexOf('npm run test:e2e -w @gogocash/sync-bridge'), 'after the last tier');
  assert.ok(summaryAt < indexOf('docker rm -f -v'), 'before the cleanup, while the containers can still be inspected');

  // SERVER-121912 parity with capture-probes.yml and the Railway start
  // command: every mongod the workflow starts has glibc.pthread.rseq=1, set
  // with --env or exported in the container's own command, and never rseq=0.
  const mongods = steps.filter((step) => /docker run -d[^\n]*\bmongo:/.test(step));
  assert.ok(mongods.length >= 2, 'the rs0 mongod and the auth-enabled one, at least');
  for (const step of mongods) {
    const run = /docker run -d .*$/m.exec(step)[0];
    assert.ok(
      run.includes('--env GLIBC_TUNABLES=glibc.pthread.rseq=1 ') || run.includes('export GLIBC_TUNABLES=glibc.pthread.rseq=1; exec '),
      `${/--name (\S+)/.exec(run)?.[1]} starts with GLIBC_TUNABLES=glibc.pthread.rseq=1`,
    );
  }
  assert.doesNotMatch(w, /rseq=0/, 'rseq=0 reproduces SERVER-121912');
});

test('the archive reader rs0 tier runs in its own lean, secret-free Depot workflow (#3046)', () => {
  // The mongodump archive reader's real-dump tier needs a replica set and the
  // database tools, which ci.yml may never run, so it gets its own workflow,
  // built like sync-bridge-conformance.yml. It gates PRs that touch the
  // workspace and can be dispatched; it has no schedule. The data is
  // synthetic, but nothing may leave as an artifact. The only token it sees is
  // the automatic read-only workflow token, and only in the provenance step.
  const w = stripComments(read(ARCHIVE_READER_RS0));
  const on = /^on:[ \t]*\n((?:[ \t]*\n|[ \t]+\S.*\n)*)/m.exec(w)?.[1] ?? '';
  assert.deepEqual(
    [...on.matchAll(/^  ([a-z_]+):/gm)].map((match) => match[1]),
    ['pull_request', 'workflow_dispatch'],
    'the archive reader rs0 workflow triggers on a PR and on dispatch only',
  );
  const paths = [...on.matchAll(/^ {6}- "([^"]+)"[ \t]*$/gm)].map((match) => match[1]);
  for (const required of ['packages/data-model/**', ARCHIVE_READER_RS0, 'package-lock.json', E2E_COMPOSE]) {
    assert.ok(paths.includes(required), `the archive reader rs0 workflow must run on a PR touching ${required}`);
  }
  assert.doesNotMatch(w, /^\s+(?:schedule|push):/m, 'the archive reader rs0 workflow has no schedule and no push trigger');

  // Every permissions block, top-level or job-level, is exactly contents: read.
  const lines = w.split('\n');
  const permissionBlocks = [];
  lines.forEach((line, index) => {
    const head = /^(\s*)permissions:(.*)$/.exec(line);
    if (!head) return;
    const body = [];
    for (const next of lines.slice(index + 1)) {
      if (next.trim() === '') continue;
      if (next.length - next.trimStart().length <= head[1].length) break;
      body.push(next.trim());
    }
    permissionBlocks.push({ indent: head[1].length, inline: head[2].trim(), body });
  });
  assert.ok(
    permissionBlocks.some((block) => block.indent === 0),
    'the archive reader rs0 workflow declares top-level permissions',
  );
  for (const block of permissionBlocks) {
    assert.equal(block.inline, '', 'a permissions block may not be inline (write-all, {})');
    assert.deepEqual(block.body, ['contents: read'], 'every permissions block is exactly contents: read');
  }
  assert.doesNotMatch(w, /\bsecrets\./, 'the archive reader rs0 workflow must not receive a secret');

  // One job, sized and bounded like the other conformance workflows.
  const job = jobBlock(w, 'rs0');
  assert.match(job, /^\s+runs-on:\s*depot-ubuntu-24\.04-4\s*$/m);
  assert.match(job, /^\s+timeout-minutes:\s*20\s*$/m);
  assert.deepEqual(
    [...w.slice(w.search(/^jobs:/m)).matchAll(/^  ([a-zA-Z0-9_-]+):\s*$/gm)].map((match) => match[1]),
    ['rs0'],
    'the archive reader rs0 workflow has exactly one job',
  );

  // Only the two pinned actions run. Checkout keeps no token, and setup-node
  // restores no cache.
  const uses = [...w.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map((match) => match[1]);
  assert.deepEqual(
    uses.map((ref) => ref.split('@')[0]).sort(),
    ['actions/checkout', 'actions/setup-node'],
    'the archive reader rs0 workflow uses actions/checkout and actions/setup-node only',
  );
  for (const ref of uses) {
    assert.match(ref, /^actions\/(?:checkout|setup-node)@[0-9a-f]{40}$/, `${ref} must be pinned by SHA`);
  }
  const steps = w.slice(w.search(/^jobs:/m)).split(/^ {6}- /m).slice(1);
  const stepsUsing = (action) =>
    steps.filter((step) => new RegExp(`^\\s*uses:\\s*actions/${action}@`, 'm').test(step));
  assert.equal(stepsUsing('checkout').length, 1);
  for (const step of stepsUsing('checkout')) {
    assert.match(step, /^\s+persist-credentials:\s*false\s*$/m, 'checkout must not persist credentials');
    assert.equal(step.match(/persist-credentials:/g).length, 1, 'persist-credentials must be set exactly once');
  }
  assert.equal(stepsUsing('setup-node').length, 1);
  for (const step of stepsUsing('setup-node')) {
    assert.doesNotMatch(step, /^\s+cache(?:-dependency-path)?:/m, 'setup-node must not restore a cache');
    assert.match(
      step,
      /^\s+package-manager-cache:\s*false\s*$/m,
      'the pinned setup-node caches by default for a packageManager field; turn it off',
    );
    assert.match(step, /^\s+node-version:\s*"26\.5\.1"\s*$/m);
  }
  assert.doesNotMatch(w, /^\s*-\s*\{/m, 'flow-style steps would hide uses: from these checks');
  assert.doesNotMatch(w, /["']uses["']\s*:/, 'quoted uses: keys would hide actions from these checks');
  assert.doesNotMatch(w, /upload-artifact|actions\/cache/, 'no artifact or cache may carry test data');
  assert.match(w, /runs-on:\s*depot-ubuntu-24\.04-4\b/);

  // The automatic token reaches exactly one place: the provenance step's env,
  // which runs node alone (a no-op on a PR, a lane audit on dispatch).
  assert.equal((w.match(/github\.token/g) ?? []).length, 1, 'github.token may appear exactly once');
  const provenance = steps.filter((step) => step.includes('node scripts/check-commit-provenance.mjs'));
  assert.equal(provenance.length, 1, 'one step runs the lane provenance audit');
  assert.match(provenance[0], /^name: Verify lane commit provenance\s*$/m);
  assert.match(provenance[0], /^\s+env:\s*$/m, 'the provenance step passes its inputs through env');
  assert.match(provenance[0], /^\s+GH_TOKEN:\s*\$\{\{ github\.token \}\}\s*$/m, 'the token goes to the provenance env');
  assert.match(provenance[0], /^\s+PROVENANCE_EVENT:\s*\$\{\{ github\.event_name \}\}\s*$/m);
  assert.match(provenance[0], /^\s+run:\s*node scripts\/check-commit-provenance\.mjs\s*$/m);

  // Every Mongo image is the docker-compose.e2e.yml pin, and that pin is the
  // digest the rs0 tier was written against. Changing either means changing
  // this constant in the same review.
  const MONGO_IMAGE = 'mongo:8.0.28@sha256:5351bff2b5d1563e3fa603a74b9be85ef9323e10aeb0b45cea933a93876e77fd';
  const mongoImages = [...w.matchAll(/\bmongo:[^\s"']+/g)].map((match) => match[0]);
  assert.ok(mongoImages.length > 0, 'the archive reader rs0 workflow must name its Mongo image');
  const e2ePin = /image:\s*(mongo:\S+)/.exec(read(E2E_COMPOSE))[1];
  assert.equal(e2ePin, MONGO_IMAGE, 'the docker-compose.e2e.yml pin is the image the rs0 tier was written against');
  for (const image of mongoImages) {
    assert.equal(image, e2ePin, `${image} must be the docker-compose.e2e.yml pin`);
    assert.equal(image, MONGO_IMAGE, `${image} must be the pinned mongo:8.0.28 digest`);
  }

  // mongod listens on the runner's loopback only, as a single-member replica
  // set named rs0, in a container whose name the cleanup filter matches.
  const publishes = [...w.matchAll(/(?:^|\s)(?:-p|--publish)[ =](\S+)/g)].map((match) => match[1]);
  assert.equal(publishes.length, 1, 'exactly one published port');
  for (const publish of publishes) {
    assert.match(publish, /^127\.0\.0\.1:\d+:\d+$/, `${publish} must bind 127.0.0.1 only`);
  }
  assert.match(w, /docker run -d --name archive-rs0-mongo [^\n]*mongo:[^\s"']+[^\n]*--replSet rs0/);

  // Hidden code is scanned first, then the lane provenance, then the npm pin,
  // the install (with no lifecycle scripts) and only then the container.
  const scan = w.indexOf('node scripts/check-hidden-code.mjs');
  const provenanceAt = w.indexOf('node scripts/check-commit-provenance.mjs');
  const npmPin = w.indexOf('npm install --global npm@12.0.1');
  const install = w.indexOf('npm ci --ignore-scripts');
  const container = w.indexOf('docker run -d');
  assert.ok(scan > 0, 'the archive reader rs0 workflow must scan for hidden code');
  assert.ok(provenanceAt > scan, 'the hidden-code scan precedes the provenance audit');
  assert.ok(npmPin > provenanceAt, 'the provenance audit precedes the npm pin');
  assert.ok(install > npmPin, 'the npm pin precedes npm ci');
  assert.ok(container > install, 'the container starts after the install');
  assert.doesNotMatch(w, /npm ci(?! --ignore-scripts)/, 'every npm ci must pass --ignore-scripts');

  // The pinned image must carry the database tools: the tier shells mongodump
  // inside the container, so a missing binary fails here, loudly, first.
  const toolsCheck = steps.findIndex((step) => step.includes('docker exec archive-rs0-mongo mongodump --version'));
  const tierAt = steps.findIndex((step) => step.includes('npm run test:rs0 -w @gogocash/data-model'));
  assert.ok(toolsCheck !== -1, 'a step must prove mongodump is in the pinned image');
  assert.ok(tierAt !== -1, 'the archive reader rs0 workflow must run the data-model rs0 tier');
  assert.ok(toolsCheck < tierAt, 'the database tools check runs before the tier');
  assert.match(steps[toolsCheck], /::error::/, 'a missing mongodump must fail with an error annotation');
  assert.match(steps[toolsCheck], /exit 1/);
  assert.match(steps[toolsCheck], />> "\$GITHUB_STEP_SUMMARY"/, 'the tools version goes to the step summary');

  // The tier runs against the container, and it cannot pass by skipping.
  const tier = steps[tierAt];
  assert.match(tier, /DATA_MODEL_TEST_MONGO_URI: "mongodb:\/\/127\.0\.0\.1:27017\/\?replicaSet=rs0&directConnection=true"/);
  assert.match(tier, /DATA_MODEL_TEST_MONGO_INITIATE: "1"/);
  assert.match(tier, /DATA_MODEL_TEST_MONGODUMP_CONTAINER: "archive-rs0-mongo"/);
  assert.match(tier, /DATA_MODEL_REQUIRE_RS0: "1"/);
  assert.match(tier, /DATA_MODEL_RS0_REPORT="\$RUNNER_TEMP\/archive-rs0\.json"/);
  // Nor can it pass by being made advisory: no step may continue on error,
  // and the tier command is the last line of its step, so nothing after it
  // (`|| true`, `; exit 0`) can swallow its exit code.
  assert.doesNotMatch(w, /continue-on-error/, 'no step of the archive reader rs0 workflow may be advisory');
  // An `if:` on the tier step (for example `if: false`) would skip it while
  // the job still reports success.
  assert.doesNotMatch(tier, /^\s+if:/m, 'the archive reader rs0 tier step must not be conditional');
  const tierLines = tier.split('\n').map((line) => line.trim()).filter((line) => line !== '');
  assert.equal(
    tierLines.filter((line) => line.includes('test:rs0')).length,
    1,
    'the tier step runs the data-model rs0 tier exactly once',
  );
  assert.equal(
    tierLines.at(-1),
    'npm run test:rs0 -w @gogocash/data-model',
    'the tier command ends its step, with nothing after it that could swallow its exit code',
  );

  // The value-free observations reach the step summary whatever happened.
  const observations = steps.filter((step) => /^name: Observations \(value-free\)\s*$/m.test(step));
  assert.equal(observations.length, 1, 'one step writes the observations to the step summary');
  assert.match(observations[0], /^\s+if:\s*always\(\)\s*$/m);
  assert.match(observations[0], /\$RUNNER_TEMP\/archive-rs0\.json/);
  assert.ok(steps.indexOf(observations[0]) > tierAt, 'the observations step follows the tier');

  // The container and its anonymous volumes go, whatever happened before.
  const cleanup = steps.filter((step) => step.includes('docker rm -f -v'));
  assert.equal(cleanup.length, 1, 'one cleanup step removes the container');
  assert.match(cleanup[0], /^\s+if:\s*always\(\)\s*$/m, 'the cleanup step must run under if: always()');
  assert.match(cleanup[0], /--filter "name=\^archive-rs0-"/);
  assert.ok(steps.indexOf(cleanup[0]) === steps.length - 1, 'the cleanup step runs last');

  // Expressions reach shells through env, never interpolated into a script.
  for (const line of w.split('\n').filter((l) => l.includes('${{'))) {
    assert.match(
      line,
      /^\s*(?:-\s+)?(?:[A-Z][A-Z0-9_]*|name|group):\s/,
      `a workflow expression may only feed env, a name or a group: ${line.trim()}`,
    );
  }

  // ci.yml stays lean, and pre-push never needs a replica set.
  for (const file of [CI, PRE_PUSH]) {
    assert.ok(!read(file).includes('test:rs0 -w @gogocash/data-model'), `${file} must not run the data-model rs0 tier`);
  }

  assert.match(
    read(DEPOT_WORKFLOWS_README),
    /^\| `archive-reader-rs0\.yml` \| [^|\n]+\| [^|\n]+\| none \|$/m,
    'the workflows README must list the archive reader rs0 workflow, its trigger and that it has no secrets',
  );
});

test('the ops-run rs0 tier and image smoke run in their own lean, secret-free Depot workflow (#3042 S9)', () => {
  // ops-run's rs0 suites need a replica set and its image needs a Docker
  // engine, which ci.yml may never run, so both get one workflow, built like
  // archive-reader-rs0.yml. It gates PRs that touch the workspace or the
  // repository files the image copies or runs, and can be dispatched; it has
  // no schedule. The image is built on the runner and never pushed. The only
  // token the workflow sees is the automatic read-only workflow token, and
  // only in the provenance step.
  const raw = read(OPS_RUN_RS0);
  const w = stripComments(raw);
  const on = /^on:[ \t]*\n((?:[ \t]*\n|[ \t]+\S.*\n)*)/m.exec(w)?.[1] ?? '';
  assert.deepEqual(
    [...on.matchAll(/^  ([a-z_]+):/gm)].map((match) => match[1]),
    ['pull_request', 'workflow_dispatch'],
    'the ops-run rs0 workflow triggers on a PR and on dispatch only',
  );
  assert.deepEqual(
    [...on.matchAll(/^ {6}- "([^"]+)"[ \t]*$/gm)].map((match) => match[1]),
    [
      'apps/ops-run/**',
      'scripts/check-migration-ledger.mjs',
      'scripts/check-hidden-code.mjs',
      'scripts/migration/install-closure.mjs',
      'scripts/migration/lib/install-closure.mjs',
      'scripts/migration/lib/g6-roles.mjs',
      'scripts/migration/lib/g6-ops-grants.mjs',
      'docs/migration/g6-plan.lock.json',
      OPS_RUN_RS0,
      'package-lock.json',
      '.npmrc',
      E2E_COMPOSE,
    ],
    'the workflow runs on a PR touching the workspace, a file the image copies or runs, itself, the install inputs or the mongo pin',
  );
  assert.doesNotMatch(w, /^\s+(?:schedule|push):/m, 'the ops-run rs0 workflow has no schedule and no push trigger');

  // Every permissions block, top-level or job-level, is exactly contents: read.
  const lines = w.split('\n');
  const permissionBlocks = [];
  lines.forEach((line, index) => {
    const head = /^(\s*)permissions:(.*)$/.exec(line);
    if (!head) return;
    const body = [];
    for (const next of lines.slice(index + 1)) {
      if (next.trim() === '') continue;
      if (next.length - next.trimStart().length <= head[1].length) break;
      body.push(next.trim());
    }
    permissionBlocks.push({ indent: head[1].length, inline: head[2].trim(), body });
  });
  assert.ok(permissionBlocks.some((block) => block.indent === 0), 'the workflow declares top-level permissions');
  for (const block of permissionBlocks) {
    assert.equal(block.inline, '', 'a permissions block may not be inline (write-all, {})');
    assert.deepEqual(block.body, ['contents: read'], 'every permissions block is exactly contents: read');
  }
  assert.doesNotMatch(w, /\bsecrets\./, 'the ops-run rs0 workflow must not receive a secret');

  // One job, sized and bounded like the other conformance workflows.
  const job = jobBlock(w, 'rs0');
  assert.match(job, /^\s+runs-on:\s*depot-ubuntu-24\.04-4\s*$/m);
  assert.match(job, /^\s+timeout-minutes:\s*20\s*$/m);
  assert.deepEqual(
    [...w.slice(w.search(/^jobs:/m)).matchAll(/^  ([a-zA-Z0-9_-]+):\s*$/gm)].map((match) => match[1]),
    ['rs0'],
    'the ops-run rs0 workflow has exactly one job',
  );

  // Only the two pinned actions run. Checkout keeps no token, and setup-node
  // restores no cache.
  const uses = [...w.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map((match) => match[1]);
  assert.deepEqual(uses.map((ref) => ref.split('@')[0]).sort(), ['actions/checkout', 'actions/setup-node']);
  for (const ref of uses) assert.match(ref, /^actions\/(?:checkout|setup-node)@[0-9a-f]{40}$/);
  const chunks = w.slice(w.search(/^jobs:/m)).split(/^ {6}- /m).slice(1);
  const usingAction = (action) => chunks.filter((step) => new RegExp(`^\\s*uses:\\s*actions/${action}@`, 'm').test(step));
  assert.equal(usingAction('checkout').length, 1);
  assert.match(usingAction('checkout')[0], /^\s+persist-credentials:\s*false\s*$/m, 'checkout must not persist credentials');
  assert.equal(usingAction('setup-node').length, 1);
  assert.match(usingAction('setup-node')[0], /^\s+package-manager-cache:\s*false\s*$/m);
  assert.match(usingAction('setup-node')[0], /^\s+node-version:\s*"26\.5\.1"\s*$/m);
  assert.doesNotMatch(usingAction('setup-node')[0], /^\s+cache(?:-dependency-path)?:/m);
  assert.doesNotMatch(w, /^\s*-\s*\{/m, 'flow-style steps would hide uses: from these checks');
  assert.doesNotMatch(w, /["']uses["']\s*:/, 'quoted uses: keys would hide actions from these checks');
  assert.doesNotMatch(w, /upload-artifact|actions\/cache/, 'no artifact or cache may carry test data');
  assert.doesNotMatch(w, /continue-on-error/, 'no step may be advisory');

  // The automatic token reaches exactly one place: the provenance step's env.
  assert.equal((w.match(/github\.token/g) ?? []).length, 1, 'github.token may appear exactly once');
  const steps = workflowSteps(raw);
  const named = (name) => {
    const step = steps.find((s) => s.name === name);
    assert.ok(step, `missing step: ${name}`);
    return step;
  };
  const provenance = named('Verify lane commit provenance').text;
  assert.match(provenance, /^\s+GH_TOKEN:\s*\$\{\{ github\.token \}\}\s*$/m);
  assert.match(provenance, /^\s+PROVENANCE_EVENT:\s*\$\{\{ github\.event_name \}\}\s*$/m);
  assert.match(provenance, /^\s+run:\s*node scripts\/check-commit-provenance\.mjs\s*$/m);

  // The tier needs only the ops-run closure (mongodb), installed with no
  // lifecycle scripts and proved by the shared install-closure CLI.
  assertInstallClosureStep(raw, 'Install only the ops-run dependency closure', ['@gogocash/ops-run']);

  // Hidden code first, then provenance, the npm pin, the install, the
  // replica set, the tier, the image build, the smoke and the cleanup.
  const order = [
    'Hidden code (before anything executes)',
    'Verify lane commit provenance',
    'Use repository npm version',
    'Install only the ops-run dependency closure',
    'Pull the pinned image',
    'Start mongod 8.0.28 as replica set rs0',
    'Wait for mongod and initiate rs0',
    'ops-run rs0 tier',
    'Build the ops-run image (no push, no registry login)',
    'Smoke the image through the ops-run wrapper',
    'Remove the containers and their volumes',
  ];
  assert.deepEqual(steps.map((s) => s.name), order, 'the steps run in this order, with nothing in between');
  assert.match(named(order[0]).text, /^\s+run:\s*node scripts\/check-hidden-code\.mjs\s*$/m);

  // Every Mongo image is the docker-compose.e2e.yml pin.
  const MONGO_IMAGE = 'mongo:8.0.28@sha256:5351bff2b5d1563e3fa603a74b9be85ef9323e10aeb0b45cea933a93876e77fd';
  assert.equal(/image:\s*(mongo:\S+)/.exec(read(E2E_COMPOSE))[1], MONGO_IMAGE);
  const mongoImages = [...w.matchAll(/\bmongo:[^\s"']+/g)].map((match) => match[0]);
  assert.ok(mongoImages.length > 0);
  for (const image of mongoImages) assert.equal(image, MONGO_IMAGE, `${image} must be the docker-compose.e2e.yml pin`);

  // mongod listens on the runner's loopback only, as the single-member
  // replica set rs0, with the server settings the rs0 suites need: test
  // commands for the oplog-window fail point, and a 1 s TTL monitor pass for
  // the GoGoTrack suites.
  const publishes = [...w.matchAll(/(?:^|\s)(?:-p|--publish)[ =](\S+)/g)].map((match) => match[1]);
  assert.deepEqual(publishes, ['127.0.0.1:27017:27017'], 'exactly one published port, on loopback');
  assert.ok(
    censusStepScript(raw, 'Start mongod 8.0.28 as replica set rs0').includes(
      `docker run -d --name ops-run-rs0-mongo --publish 127.0.0.1:27017:27017 ${MONGO_IMAGE} --replSet rs0 --bind_ip_all --setParameter enableTestCommands=1 --setParameter ttlMonitorSleepSecs=1\n`,
    ),
  );
  const initiate = censusStepScript(raw, 'Wait for mongod and initiate rs0');
  assert.match(initiate, /rs\.initiate\(\{_id: 'rs0', members: \[\{_id: 0, host: '127\.0\.0\.1:27017'\}\]\}\)/);
  assert.match(initiate, /db\.hello\(\)\.isWritablePrimary/);
  assert.match(initiate, /::error::/);

  // The tier runs against the replica set, and it cannot pass by skipping
  // (OPS_RUN_REQUIRE_MONGO) or by being made conditional.
  const tier = named('ops-run rs0 tier').text;
  assert.match(tier, /^ {10}OPS_RUN_TEST_MONGO_URI: "mongodb:\/\/127\.0\.0\.1:27017\/\?replicaSet=rs0"$/m);
  assert.match(tier, /^ {10}OPS_RUN_REQUIRE_MONGO: "1"$/m);
  assert.match(tier, /^ {8}run: npm run test:rs0 -w @gogocash\/ops-run$/m, 'the tier command is the whole run');
  assert.doesNotMatch(tier, /^\s+if:/m, 'the tier step must not be conditional');

  // The image is built on the runner from this commit and never leaves it.
  const buildStep = named('Build the ops-run image (no push, no registry login)').text;
  assert.match(buildStep, /^ {10}OPS_RUN_IMAGE_SHA: \$\{\{ github\.sha \}\}$/m);
  assert.deepEqual(
    stripComments(censusStepScript(raw, 'Build the ops-run image (no push, no registry login)')).split('\n').map((l) => l.trim()).filter(Boolean),
    ['set -euo pipefail', 'docker build --file apps/ops-run/Dockerfile --build-arg OPS_RUN_IMAGE_SHA --tag ops-run-rs0:smoke .'],
  );
  assert.doesNotMatch(w, /docker (?:push|login)|\bbuildx\b|--push\b|depot (?:build|bake)|ghcr\.io/i, 'the image is never pushed');

  // The smoke runs the image through the wrapper only: a dry-run that binds
  // the baked build id, the same digest with NODE_OPTIONS and a spoofed
  // OPS_RUN_IMAGE_SHA in the container environment, an apply refused by G4
  // (exit 4) that writes nothing, a non-root user and an idle main process
  // that exits 0 on SIGTERM.
  assert.match(named('Smoke the image through the ops-run wrapper').text, /^ {10}EXPECTED_IMAGE_SHA: \$\{\{ github\.sha \}\}$/m);
  const smoke = censusStepScript(raw, 'Smoke the image through the ops-run wrapper');
  const smokeCode = stripComments(smoke);
  assert.match(smokeCode, /^set -euo pipefail$/m);
  const runs = smokeCode.split('\n').filter((line) => /\bdocker run\b/.test(line));
  assert.ok(runs.length >= 5);
  for (const line of runs) {
    assert.doesNotMatch(line, /(?:^|\s)(?:-p|--publish)\b/, 'the image publishes no port');
    assert.doesNotMatch(line, /OPS_RUN_MONGO_URI=/, 'the connection string is passed by name, never as a value on a command line');
  }
  assert.doesNotMatch(smokeCode, /ops-run-rs0:smoke node\b|bin\/ops-run\.ts/, 'the smoke runs the wrapper, never node directly');
  assert.match(smokeCode, /docker exec ops-run-rs0-mongo mongosh --quiet --eval "db\.getSiblingDB\('ops_run_smoke'\)\.synthetic\.insertOne\(\{ n: 1 \}\)\.acknowledged"/);
  assert.match(smokeCode, /docker run --rm --network host --env OPS_RUN_MONGO_URI ops-run-rs0:smoke ops-run images-on --environment preview\)"/);
  assert.match(smokeCode, /grep -qx "image_sha: \$EXPECTED_IMAGE_SHA"/);
  assert.match(smokeCode, /--env NODE_OPTIONS=--require=\/nonexistent\/preload\.cjs/);
  assert.match(smokeCode, /--env OPS_RUN_IMAGE_SHA=0{40}/);
  assert.match(smokeCode, /ops-run images-on --apply --operator rs0-smoke --environment preview --confirm-plan-digest "\$digest"/);
  assert.match(smokeCode, /\[ "\$code" -eq 4 \]/);
  assert.match(smokeCode, /changeStreamPreAndPostImages/);
  assert.match(smokeCode, /docker run --rm ops-run-rs0:smoke id -u\)" = "10001"/);
  assert.match(smokeCode, /docker run -d --name ops-run-rs0-idle ops-run-rs0:smoke\n/);
  assert.match(smokeCode, /docker stop --time 10 ops-run-rs0-idle/);
  assert.match(smokeCode, /\{\{\.State\.ExitCode\}\}' ops-run-rs0-idle\)" = "0"/);
  assert.match(smokeCode, />> "\$GITHUB_STEP_SUMMARY"/);

  // The containers and their anonymous volumes go, whatever happened before.
  const cleanup = named('Remove the containers and their volumes').text;
  assert.match(cleanup, /^\s+if:\s*always\(\)\s*$/m);
  assert.match(cleanup, /--filter "name=\^ops-run-rs0-" \| xargs --no-run-if-empty docker rm -f -v/);

  // Expressions reach shells through env, never interpolated into a script.
  for (const line of w.split('\n').filter((l) => l.includes('${{'))) {
    assert.match(line, /^\s*(?:-\s+)?(?:[A-Z][A-Z0-9_]*|name|group):\s/, `a workflow expression may only feed env, a name or a group: ${line.trim()}`);
  }

  // ci.yml stays lean, and pre-push never needs a replica set or Docker.
  for (const file of [CI, PRE_PUSH]) {
    assert.ok(!read(file).includes('test:rs0 -w @gogocash/ops-run'), `${file} must not run the ops-run rs0 tier`);
    assert.ok(!read(file).includes('apps/ops-run/Dockerfile'), `${file} must not build the ops-run image`);
  }

  assert.match(
    read(DEPOT_WORKFLOWS_README),
    /^\| `ops-run-rs0\.yml` \| PR touching `apps\/ops-run\/\*\*`[^|\n]+\+ manual \| [^|\n]+\| none \|$/m,
    'the workflows README must list the ops-run rs0 workflow, its trigger and that it has no secrets',
  );
});

test('docker-bake.hcl builds ops-run in no group and pushes nowhere (#3042 S9)', () => {
  // Like migration-loader: only an explicit `depot bake ops-run` builds it,
  // into the Depot Registry. Publishing a digest-pinned image from a
  // provenance-checked main commit is the founder's deploy step.
  const bake = read(DOCKER_BAKE);
  const block = /^target "ops-run" \{\n([\s\S]*?)^\}/m.exec(bake);
  assert.ok(block, 'docker-bake.hcl declares target "ops-run"');
  assert.deepEqual(
    block[1].split('\n').map((line) => line.trim()).filter(Boolean),
    [
      'context    = "."',
      'dockerfile = "apps/ops-run/Dockerfile"',
      'platforms  = ["linux/amd64"]',
      'tags       = ["gogocash-ops-run-depot"]',
      'args = {',
      'OPS_RUN_IMAGE_SHA = "${COMMIT_SHA}"',
      '}',
    ],
    'the ops-run target builds one platform into one Depot Registry tag, with the commit as its build id',
  );
  for (const group of bake.matchAll(/^group "([^"]+)" \{\n([\s\S]*?)^\}/gm)) {
    assert.doesNotMatch(group[2], /"ops-run"/, `ops-run must not be in group ${group[1]}`);
  }
  const code = bake
    .replace(block[0], '')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n');
  assert.doesNotMatch(code, /ops-run/, 'nothing else names the ops-run target');
  for (const file of [IMAGES, DOCKER_CACHE]) {
    assert.doesNotMatch(read(file), /ops-run/, `${file} must not build or publish ops-run`);
  }
});

test('docker-bake.hcl builds sync-bridge in no group and pushes nowhere (#3020)', () => {
  // Like migration-loader and ops-run: only an explicit `depot bake
  // sync-bridge` builds it, into the Depot Registry. Publishing a
  // digest-pinned image and creating the Railway service are deploy steps
  // under #3012.
  const bake = read(DOCKER_BAKE);
  const block = /^target "sync-bridge" \{\n([\s\S]*?)^\}/m.exec(bake);
  assert.ok(block, 'docker-bake.hcl declares target "sync-bridge"');
  assert.deepEqual(
    block[1]
      .split('\n')
      .map((line) => line.trim().replace(/\s*=\s*/, ' = '))
      .filter(Boolean),
    [
      'context = "."',
      'dockerfile = "apps/sync-bridge/Dockerfile"',
      'platforms = ["linux/amd64"]',
      'tags = ["gogocash-sync-bridge-depot"]',
    ],
    'the sync-bridge target builds one platform into one Depot Registry tag, with no args',
  );
  assert.doesNotMatch(block[1], /\b(?:args|inherits|secret)\b|ghcr|GHCR_PREFIX/i, 'no build args, parent, secret or GHCR tag');
  for (const group of bake.matchAll(/^group "([^"]+)" \{\n([\s\S]*?)^\}/gm)) {
    assert.doesNotMatch(group[2], /"sync-bridge"/, `sync-bridge must not be in group ${group[1]}`);
  }
  const code = bake
    .replace(block[0], '')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n');
  assert.doesNotMatch(code, /sync-bridge/, 'nothing else names the sync-bridge target');
  for (const file of [IMAGES, DOCKER_CACHE]) {
    assert.doesNotMatch(read(file), /sync-bridge/, `${file} must not build or publish sync-bridge`);
  }
});

test('the sync-bridge image build and smoke run in their own lean, secret-free Depot workflow (#3020)', () => {
  // The image needs a Docker engine, which ci.yml may never run. The workflow
  // builds apps/sync-bridge/Dockerfile on the runner, never pushes it, and
  // smoke-tests it with no network and synthetic values only. ci.yml runs the
  // image's static contract (apps/sync-bridge/test/image.test.ts) in the unit
  // tier. The only token the workflow sees is the automatic read-only
  // workflow token, and only in the provenance step.
  const raw = read(SYNC_BRIDGE_IMAGE);
  const w = stripComments(raw);
  assert.match(w, /^name: Sync Bridge Image$/m);
  const on = /^on:[ \t]*\n((?:[ \t]*\n|[ \t]+\S.*\n)*)/m.exec(w)?.[1] ?? '';
  assert.deepEqual(
    [...on.matchAll(/^  ([a-z_]+):/gm)].map((match) => match[1]),
    ['pull_request', 'workflow_dispatch'],
    'the sync-bridge image workflow triggers on a PR and on dispatch only',
  );
  assert.deepEqual(
    [...on.matchAll(/^ {6}- "([^"]+)"[ \t]*$/gm)].map((match) => match[1]),
    [
      'apps/sync-bridge/**',
      'packages/data-model/**',
      'packages/db/**',
      'packages/money/**',
      'scripts/migration/lib/**',
      'scripts/migration/install-closure.mjs',
      'scripts/check-migration-ledger.mjs',
      'scripts/check-hidden-code.mjs',
      SYNC_BRIDGE_IMAGE,
      'package-lock.json',
      '.npmrc',
      // The build stage copies every workspace manifest (npm ci needs them
      // all to install the closure install-closure computes), so a change to
      // any of them can break the install and must rebuild the image.
      'apps/*/package.json',
      'packages/*/package.json',
    ],
    'the workflow runs on a PR touching the workspace, a file the image copies or runs, itself or the install inputs, every workspace manifest included',
  );
  assert.doesNotMatch(w, /^\s+(?:schedule|push):/m, 'the sync-bridge image workflow has no schedule and no push trigger');

  // Every permissions block, top-level or job-level, is exactly contents: read.
  const lines = w.split('\n');
  const permissionBlocks = [];
  lines.forEach((line, index) => {
    const head = /^(\s*)permissions:(.*)$/.exec(line);
    if (!head) return;
    const body = [];
    for (const next of lines.slice(index + 1)) {
      if (next.trim() === '') continue;
      if (next.length - next.trimStart().length <= head[1].length) break;
      body.push(next.trim());
    }
    permissionBlocks.push({ indent: head[1].length, inline: head[2].trim(), body });
  });
  assert.ok(permissionBlocks.some((block) => block.indent === 0), 'the workflow declares top-level permissions');
  for (const block of permissionBlocks) {
    assert.equal(block.inline, '', 'a permissions block may not be inline (write-all, {})');
    assert.deepEqual(block.body, ['contents: read'], 'every permissions block is exactly contents: read');
  }
  assert.doesNotMatch(w, /\bsecrets\./, 'the sync-bridge image workflow must not receive a secret');

  // One job, sized and bounded for a single image build and its scan.
  const job = jobBlock(w, 'image');
  assert.match(job, /^\s+runs-on:\s*depot-ubuntu-24\.04-4\s*$/m);
  assert.match(job, /^\s+timeout-minutes:\s*20\s*$/m);
  assert.match(job, /^ {4}env:\n {6}TRIVY_CACHE_DIR: \/tmp\/trivy-cache$/m);
  assert.deepEqual(
    [...w.slice(w.search(/^jobs:/m)).matchAll(/^  ([a-zA-Z0-9_-]+):\s*$/gm)].map((match) => match[1]),
    ['image'],
    'the sync-bridge image workflow has exactly one job',
  );

  // Only the two pinned actions run. Checkout keeps no token, and setup-node
  // restores no cache.
  const uses = [...w.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map((match) => match[1]);
  assert.deepEqual(uses.map((ref) => ref.split('@')[0]).sort(), ['actions/checkout', 'actions/setup-node']);
  for (const ref of uses) assert.match(ref, /^actions\/(?:checkout|setup-node)@[0-9a-f]{40}$/);
  const chunks = w.slice(w.search(/^jobs:/m)).split(/^ {6}- /m).slice(1);
  const usingAction = (action) => chunks.filter((step) => new RegExp(`^\\s*uses:\\s*actions/${action}@`, 'm').test(step));
  assert.equal(usingAction('checkout').length, 1);
  assert.match(usingAction('checkout')[0], /^\s+persist-credentials:\s*false\s*$/m, 'checkout must not persist credentials');
  assert.equal(usingAction('setup-node').length, 1);
  assert.match(usingAction('setup-node')[0], /^\s+package-manager-cache:\s*false\s*$/m);
  assert.match(usingAction('setup-node')[0], /^\s+node-version:\s*"26\.5\.1"\s*$/m);
  assert.doesNotMatch(usingAction('setup-node')[0], /^\s+cache(?:-dependency-path)?:/m);
  assert.doesNotMatch(w, /^\s*-\s*\{/m, 'flow-style steps would hide uses: from these checks');
  assert.doesNotMatch(w, /["']uses["']\s*:/, 'quoted uses: keys would hide actions from these checks');
  assert.doesNotMatch(w, /upload-artifact|actions\/cache/, 'no artifact or cache');
  assert.doesNotMatch(w, /continue-on-error/, 'no step may be advisory');
  assert.doesNotMatch(w, /\bnpm (?:ci|install|run|exec)\b|\bnpx\b/, 'the runner installs nothing: npm runs only inside the image build');

  // The automatic token reaches exactly one place: the provenance step's env.
  assert.equal((w.match(/github\.token/g) ?? []).length, 1, 'github.token may appear exactly once');
  const steps = workflowSteps(raw);
  const named = (name) => {
    const step = steps.find((s) => s.name === name);
    assert.ok(step, `missing step: ${name}`);
    return step;
  };
  const provenance = named('Verify lane commit provenance').text;
  assert.match(provenance, /^\s+GH_TOKEN:\s*\$\{\{ github\.token \}\}\s*$/m);
  assert.match(provenance, /^\s+PROVENANCE_EVENT:\s*\$\{\{ github\.event_name \}\}\s*$/m);
  assert.match(provenance, /^\s+run:\s*node scripts\/check-commit-provenance\.mjs\s*$/m);

  const order = [
    'Hidden code (before anything executes)',
    'Verify lane commit provenance',
    'Build the sync-bridge image (no push, no registry login)',
    'Smoke the image',
    'Install Trivy',
    'Warm Trivy vulnerability database',
    'Scan the image (HIGH/CRITICAL, report-only)',
    'Remove the smoke containers and image',
  ];
  assert.deepEqual(steps.map((s) => s.name), order, 'the steps run in this order, with nothing in between');
  assert.match(named(order[0]).text, /^\s+run:\s*node scripts\/check-hidden-code\.mjs\s*$/m);

  // The image is built on the runner's own engine and never leaves it.
  assert.deepEqual(
    stripComments(censusStepScript(raw, order[2])).split('\n').map((l) => l.trim()).filter(Boolean),
    ['set -euo pipefail', 'docker build --file apps/sync-bridge/Dockerfile --tag sync-bridge-image:smoke .'],
  );
  // ghcr.io appears only as the Trivy database's fallback repository.
  assert.doesNotMatch(
    w,
    /docker (?:push|login)|\bbuildx\b|--push\b|depot (?:build|bake)|ghcr\.io(?!\/aquasecurity\/trivy-db:2$)/im,
    'the image is never pushed',
  );

  // The smoke: no network, no published port, connection strings by name
  // only, synthetic values from the step env.
  const smokeStep = named('Smoke the image').text;
  assert.match(smokeStep, /^ {10}SYNC_BRIDGE_MONGO_URI: "mongodb:\/\/127\.0\.0\.1:1\/smoke"$/m);
  assert.match(smokeStep, /^ {10}SYNC_BRIDGE_PG_URL: "postgres:\/\/smoke:not-a-secret@127\.0\.0\.1:1\/smoke\?sslmode=verify-full"$/m);
  assert.doesNotMatch(smokeStep, /^\s+if:/m, 'the smoke step must not be conditional');
  const smoke = stripComments(censusStepScript(raw, 'Smoke the image'));
  assert.match(smoke, /^set -euo pipefail$/m);
  const runs = smoke.split('\n').filter((line) => /\bdocker run\b/.test(line));
  assert.ok(runs.length >= 8, 'every smoke case is its own docker run');
  for (const line of runs) {
    assert.match(line, /docker run --rm --network none /, `every smoke container runs with no network and is removed: ${line.trim()}`);
    assert.doesNotMatch(line, /(?:^|\s)(?:-p|--publish|-P|--publish-all)\b/, 'the image publishes no port');
    assert.doesNotMatch(line, /SYNC_BRIDGE_[A-Z_]+=/, 'a connection string is passed by name, never as a value on a command line');
    assert.doesNotMatch(line, /--privileged|--cap-add|--user\b|-u 0\b/, 'no smoke container gains privileges or changes user');
  }
  // The image config: uid 10001, nothing exposed, the exec-form entry and command.
  assert.match(smoke, /docker image inspect --format '\{\{json \.Config\.User\}\} \{\{json \.Config\.ExposedPorts\}\} \{\{json \.Config\.Entrypoint\}\} \{\{json \.Config\.Cmd\}\} \{\{json \.Config\.WorkingDir\}\}' sync-bridge-image:smoke/);
  assert.ok(
    smoke.includes(`'"10001:10001" null ["node","/app/apps/sync-bridge/bin/sync-bridge.ts"] ["run"] "/app/apps/sync-bridge"'`),
    'the inspected config must equal the pinned user, ports, entry, command and workdir',
  );
  assert.match(smoke, /docker run --rm --network none --entrypoint id sync-bridge-image:smoke -u\)" = "10001"/);
  // Refusals before any connection, each exit 2.
  assert.match(smoke, /docker run --rm --network none sync-bridge-image:smoke 2>"\$err"/, 'no environment at all');
  assert.match(smoke, /grep -q 'MONGO_URI_MISSING' "\$err"/);
  assert.match(smoke, /docker run --rm --network none sync-bridge-image:smoke --start now 2>"\$err"/);
  assert.match(smoke, /grep -q 'START_NOW_REFUSED' "\$err"/);
  assert.match(smoke, /docker run --rm --network none sync-bridge-image:smoke run "\$SYNC_BRIDGE_PG_URL" 2>"\$err"/, 'a URI as an argument');
  // Well-formed targets the container cannot reach: exit 4, no value echoed.
  assert.match(
    smoke,
    /docker run --rm --network none --env SYNC_BRIDGE_MONGO_URI --env SYNC_BRIDGE_PG_URL sync-bridge-image:smoke 2>"\$err"/,
  );
  assert.match(smoke, /grep -qF 'could not connect or prepare the targets \(MongoServerSelectionError\)' "\$err"/);
  assert.equal((smoke.match(/grep -q 'not-a-secret' "\$err"/g) ?? []).length, 2, 'both the argument and the env case check the marker');
  assert.match(smoke, /grep -q '127\\\.0\\\.0\\\.1' "\$err"/, 'no host is echoed either');
  for (const code of ['2', '4']) assert.match(smoke, new RegExp(`\\[ "\\$code" -eq ${code} \\]`));
  // The contracts and domain map load from the image layout.
  assert.match(
    smoke,
    /docker run --rm --network none --entrypoint node sync-bridge-image:smoke -e "import\('\/app\/apps\/sync-bridge\/src\/apply\/transform-registry\.ts'\)\.then\(\(m\) => \{ m\.createTransformRegistry\(\); \}\)"/,
  );
  assert.match(smoke, /docker run --rm --network none --entrypoint node sync-bridge-image:smoke \/app\/apps\/sync-bridge\/bin\/export-evidence\.ts 2>"\$err"/);
  assert.match(smoke, /grep -q '\^export-evidence: USAGE' "\$err"/);
  // What the runtime must not hold, and nothing under /app writable by uid 10001.
  assert.match(smoke, /docker run --rm --network none --entrypoint \/bin\/sh sync-bridge-image:smoke -c '/);
  for (const path of [
    '/app/apps/sync-bridge/test',
    '/app/package-lock.json',
    '/app/.npmrc',
    '/app/node_modules/typescript',
    '/app/node_modules/@electric-sql',
    '/app/scripts/check-hidden-code.mjs',
    '/app/scripts/migration/install-closure.mjs',
  ]) {
    assert.ok(smoke.includes(` ${path}`), `the smoke must check that ${path} is absent`);
  }
  assert.match(smoke, /find \/app -writable -print -quit/);
  assert.match(smoke, />> "\$GITHUB_STEP_SUMMARY"/);
  assert.doesNotMatch(smoke.split('\n').filter((l) => l.includes('GITHUB_STEP_SUMMARY')).join('\n'), /\$SYNC_BRIDGE|not-a-secret|\$err/, 'the summary line is value-free');

  // The PR run scans what it built, without pushing (#3020): images.yml's
  // pinned Trivy, line for line, then HIGH/CRITICAL on the runner's local
  // image with the shared exception policy and no --ignore-unfixed. It is
  // report-only (--exit-code 0) until the founder decides whether a finding
  // blocks a sync-bridge PR; the findings go to the step summary, and a
  // scanner or database failure still fails the job. The publish workflow's
  // scan of the exact digest is the blocking gate.
  const images = read(IMAGES);
  for (const name of ['Install Trivy', 'Warm Trivy vulnerability database']) {
    assert.equal(stripComments(censusStepScript(raw, name)), stripComments(censusStepScript(images, name)), `${name} is images.yml's step, line for line`);
  }
  const scan = stripComments(censusStepScript(raw, 'Scan the image (HIGH/CRITICAL, report-only)'));
  assert.match(scan, /^set -euo pipefail$/m);
  assert.deepEqual(commandArgs(scan, 'trivy image'), [
    '--severity',
    'CRITICAL,HIGH',
    '--exit-code',
    '0',
    '--cache-dir',
    '"$TRIVY_CACHE_DIR"',
    '--skip-db-update',
    '--ignorefile',
    '.trivyignore.yaml',
    '--image-src',
    'docker',
    '--output',
    '"$RUNNER_TEMP/sync-bridge-trivy.txt"',
    'sync-bridge-image:smoke',
  ]);
  assert.doesNotMatch(w, /--ignore-unfixed/, 'unfixed HIGH/CRITICAL findings are still reported');
  assert.equal((w.match(/\btrivy image --severity/g) ?? []).length, 1, 'one scan');
  assert.doesNotMatch(named('Scan the image (HIGH/CRITICAL, report-only)').text, /^\s+if:/m, 'the scan step must not be conditional');
  {
    // The scan step, run as written against a fake trivy.
    const root = mkdtempSync(join(tmpdir(), 'sync-bridge-image-scan-'));
    try {
      mkdirSync(join(root, 'bin'));
      writeFileSync(
        join(root, 'bin', 'trivy'),
        [
          '#!/usr/bin/env bash',
          'while [ "$#" -gt 0 ]; do if [ "$1" = "--output" ]; then out="$2"; fi; shift; done',
          'printf "Total: 1 (HIGH: 1, CRITICAL: 0)\\n" > "$out"',
          'exit "${FAKE_TRIVY_EXIT:-0}"',
          '',
        ].join('\n'),
      );
      chmodSync(join(root, 'bin', 'trivy'), 0o755);
      const summary = join(root, 'summary');
      const runScan = (extra = {}) => {
        writeFileSync(summary, '');
        return spawnSync('bash', ['-c', scan], {
          cwd: root,
          encoding: 'utf8',
          env: {
            PATH: `${join(root, 'bin')}:${process.env.PATH ?? ''}`,
            RUNNER_TEMP: root,
            TRIVY_CACHE_DIR: join(root, 'cache'),
            GITHUB_STEP_SUMMARY: summary,
            ...extra,
          },
        });
      };
      const reported = runScan();
      assert.equal(reported.status, 0, reported.stdout + reported.stderr);
      assert.match(readFileSync(summary, 'utf8'), /Total: 1 \(HIGH: 1, CRITICAL: 0\)/, 'the findings reach the step summary');
      assert.match(readFileSync(summary, 'utf8'), /report-only/);
      assert.equal(runScan({ FAKE_TRIVY_EXIT: '1' }).status, 1, 'a scanner failure fails the job');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  // The image and any container left by a cancelled run go, whatever happened before.
  const cleanup = named('Remove the smoke containers and image').text;
  assert.match(cleanup, /^\s+if:\s*always\(\)\s*$/m);
  const cleanupScript = stripComments(censusStepScript(raw, 'Remove the smoke containers and image'));
  assert.match(cleanupScript, /docker ps --all --quiet --filter "ancestor=sync-bridge-image:smoke" \| xargs --no-run-if-empty docker rm -f -v/);
  assert.match(cleanupScript, /docker image rm --force sync-bridge-image:smoke/);

  // Expressions reach shells through env, never interpolated into a script.
  for (const line of w.split('\n').filter((l) => l.includes('${{'))) {
    assert.match(line, /^\s*(?:-\s+)?(?:[A-Z][A-Z0-9_]*|name|group):\s/, `a workflow expression may only feed env, a name or a group: ${line.trim()}`);
  }

  // ci.yml stays lean, and pre-push never needs Docker.
  for (const file of [CI, PRE_PUSH]) {
    assert.ok(!read(file).includes('apps/sync-bridge/Dockerfile'), `${file} must not build the sync-bridge image`);
  }

  assert.match(
    read(DEPOT_WORKFLOWS_README),
    /^\| `sync-bridge-image\.yml` \| PR touching `apps\/sync-bridge\/\*\*`[^|\n]+\+ manual \| [^|\n]+\| none \|$/m,
    'the workflows README must list the sync-bridge image workflow, its trigger and that it has no secrets',
  );
});

test('docker-bake.hcl builds migration-compare in no group and pushes nowhere (#3017 K8)', () => {
  // Like sync-bridge: only an explicit `depot bake migration-compare` builds
  // it, into the Depot Registry. Publishing is a founder dispatch of
  // migration-image-publish.yml; the Railway service is a founder deploy step.
  const bake = read(DOCKER_BAKE);
  const block = /^target "migration-compare" \{\n([\s\S]*?)^\}/m.exec(bake);
  assert.ok(block, 'docker-bake.hcl declares target "migration-compare"');
  assert.deepEqual(
    block[1]
      .split('\n')
      .map((line) => line.trim().replace(/\s*=\s*/, ' = '))
      .filter(Boolean),
    [
      'context = "."',
      'dockerfile = "apps/migration-compare/Dockerfile"',
      'platforms = ["linux/amd64"]',
      'tags = ["gogocash-migration-compare-depot"]',
    ],
    'the migration-compare target builds one platform into one Depot Registry tag, with no args',
  );
  assert.doesNotMatch(block[1], /\b(?:args|inherits|secret)\b|ghcr|GHCR_PREFIX/i, 'no build args, parent, secret or GHCR tag');
  for (const group of bake.matchAll(/^group "([^"]+)" \{\n([\s\S]*?)^\}/gm)) {
    assert.doesNotMatch(group[2], /"migration-compare"/, `migration-compare must not be in group ${group[1]}`);
  }
  const code = bake
    .replace(block[0], '')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n');
  assert.doesNotMatch(code, /migration-compare/, 'nothing else names the migration-compare target');
  for (const file of [IMAGES, DOCKER_CACHE]) {
    assert.doesNotMatch(read(file), /migration-compare/, `${file} must not build or publish migration-compare`);
  }
});

test('the migration-compare image build, smoke and synthetic night run in their own lean, secret-free Depot workflow (#3017 K8)', () => {
  // The image needs a Docker engine, which ci.yml may never run. The workflow
  // builds apps/migration-compare/Dockerfile on the runner, never pushes it,
  // smoke-tests it with no network, and runs one synthetic COUNTING night
  // through it against a networkless postgres:18 sidecar. ci.yml runs the
  // image's static contract (apps/migration-compare/test/image.test.ts). The
  // only token the workflow sees is the automatic read-only workflow token,
  // and only in the provenance step.
  const raw = read(MIGRATION_COMPARE_IMAGE);
  const w = stripComments(raw);
  assert.match(w, /^name: Migration Compare Image$/m);
  const on = /^on:[ \t]*\n((?:[ \t]*\n|[ \t]+\S.*\n)*)/m.exec(w)?.[1] ?? '';
  assert.deepEqual(
    [...on.matchAll(/^  ([a-z_]+):/gm)].map((match) => match[1]),
    ['pull_request', 'workflow_dispatch'],
    'the migration-compare image workflow triggers on a PR and on dispatch only',
  );
  assert.deepEqual(
    [...on.matchAll(/^ {6}- "([^"]+)"[ \t]*$/gm)].map((match) => match[1]),
    [
      'apps/migration-compare/**',
      'packages/data-model/**',
      'packages/db/**',
      'packages/money/**',
      'scripts/migration/install-closure.mjs',
      'scripts/migration/lib/install-closure.mjs',
      'scripts/check-hidden-code.mjs',
      MIGRATION_COMPARE_IMAGE,
      'package-lock.json',
      '.npmrc',
      // The build stage copies every workspace manifest, as the sync-bridge
      // image's does, so any of them can break the install.
      'apps/*/package.json',
      'packages/*/package.json',
    ],
    'the workflow runs on a PR touching the workspace, a file the image copies or runs, itself or the install inputs',
  );
  assert.doesNotMatch(w, /^\s+(?:schedule|push):/m, 'the migration-compare image workflow has no schedule and no push trigger');

  // Every permissions block, top-level or job-level, is exactly contents: read.
  const permissionBlocks = permissionBlocksOf(w);
  assert.ok(permissionBlocks.some((block) => block.indent === 0), 'the workflow declares top-level permissions');
  for (const block of permissionBlocks) {
    assert.equal(block.inline, '', 'a permissions block may not be inline (write-all, {})');
    assert.deepEqual(block.body, ['contents: read'], 'every permissions block is exactly contents: read');
  }
  assert.doesNotMatch(w, /\bsecrets\./, 'the migration-compare image workflow must not receive a secret');

  // One job, sized and bounded for a build, a smoke, a night and a scan.
  const job = jobBlock(w, 'image');
  assert.match(job, /^\s+runs-on:\s*depot-ubuntu-24\.04-4\s*$/m);
  assert.match(job, /^\s+timeout-minutes:\s*25\s*$/m);
  // Comment lines inside the env block are blank once comments are stripped.
  assert.match(job, new RegExp(`^ {4}env:\\n {6}TRIVY_CACHE_DIR: /tmp/trivy-cache\\n(?:[ \\t]*\\n)* {6}PG_IMAGE: "${escapeRegExp(PG18_IMAGE)}"$`, 'm'));
  assert.deepEqual(
    [...w.slice(w.search(/^jobs:/m)).matchAll(/^  ([a-zA-Z0-9_-]+):\s*$/gm)].map((match) => match[1]),
    ['image'],
    'the migration-compare image workflow has exactly one job',
  );

  // Only the two pinned actions run. Checkout keeps no token, and setup-node
  // restores no cache.
  const uses = [...w.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map((match) => match[1]);
  assert.deepEqual(uses.map((ref) => ref.split('@')[0]).sort(), ['actions/checkout', 'actions/setup-node']);
  for (const ref of uses) assert.match(ref, /^actions\/(?:checkout|setup-node)@[0-9a-f]{40}$/);
  const chunks = w.slice(w.search(/^jobs:/m)).split(/^ {6}- /m).slice(1);
  const usingAction = (action) => chunks.filter((step) => new RegExp(`^\\s*uses:\\s*actions/${action}@`, 'm').test(step));
  assert.match(usingAction('checkout')[0], /^\s+persist-credentials:\s*false\s*$/m, 'checkout must not persist credentials');
  assert.match(usingAction('setup-node')[0], /^\s+package-manager-cache:\s*false\s*$/m);
  assert.match(usingAction('setup-node')[0], /^\s+node-version:\s*"26\.5\.1"\s*$/m);
  assert.doesNotMatch(w, /^\s*-\s*\{/m, 'flow-style steps would hide uses: from these checks');
  assert.doesNotMatch(w, /["']uses["']\s*:/, 'quoted uses: keys would hide actions from these checks');
  assert.doesNotMatch(w, /upload-artifact|actions\/cache/, 'no artifact or cache');
  assert.doesNotMatch(w, /continue-on-error/, 'no step may be advisory');
  assert.doesNotMatch(w, /\bnpm (?:ci|install|run|exec)\b|\bnpx\b/, 'the runner installs nothing: npm runs only inside the image build');

  // The automatic token reaches exactly one place: the provenance step's env.
  assert.equal((w.match(/github\.token/g) ?? []).length, 1, 'github.token may appear exactly once');
  const steps = workflowSteps(raw);
  const named = (name) => {
    const step = steps.find((s) => s.name === name);
    assert.ok(step, `missing step: ${name}`);
    return step;
  };
  const provenance = named('Verify lane commit provenance').text;
  assert.match(provenance, /^\s+GH_TOKEN:\s*\$\{\{ github\.token \}\}\s*$/m);
  assert.match(provenance, /^\s+PROVENANCE_EVENT:\s*\$\{\{ github\.event_name \}\}\s*$/m);
  assert.match(provenance, /^\s+run:\s*node scripts\/check-commit-provenance\.mjs\s*$/m);

  const order = [
    'Hidden code (before anything executes)',
    'Verify lane commit provenance',
    'Build the migration-compare image (no push, no registry login)',
    'Smoke the image',
    'Run a synthetic night through the image',
    'Install Trivy',
    'Warm Trivy vulnerability database',
    'Scan the image (HIGH/CRITICAL, report-only)',
    'Remove the smoke containers and image',
  ];
  assert.deepEqual(steps.map((s) => s.name), order, 'the steps run in this order, with nothing in between');
  assert.match(named(order[0]).text, /^\s+run:\s*node scripts\/check-hidden-code\.mjs\s*$/m);
  for (const name of [order[2], order[3], order[4]]) assert.doesNotMatch(named(name).text, /^\s+if:/m, `${name} must not be conditional`);

  // The image is built on the runner's own engine and never leaves it.
  assert.deepEqual(
    stripComments(censusStepScript(raw, order[2])).split('\n').map((l) => l.trim()).filter(Boolean),
    ['set -euo pipefail', 'docker build --file apps/migration-compare/Dockerfile --tag migration-compare-image:smoke .'],
  );
  // ghcr.io appears only as the Trivy database's fallback repository.
  assert.doesNotMatch(
    w,
    /docker (?:push|login)|\bbuildx\b|--push\b|depot (?:build|bake)|ghcr\.io(?!\/aquasecurity\/trivy-db:2$)/im,
    'the image is never pushed',
  );

  // Both run steps parse, and every container they start is bounded: no
  // published port, no privilege, no user change, and no secret-shaped value
  // on a command line (values reach docker by name only).
  const smoke = stripComments(censusStepScript(raw, 'Smoke the image'));
  const night = stripComments(censusStepScript(raw, 'Run a synthetic night through the image'));
  for (const [name, script] of [['smoke', smoke], ['night', night]]) {
    const parsed = spawnSync('bash', ['-n', '-c', script], { encoding: 'utf8' });
    assert.equal(parsed.status, 0, `the ${name} script must parse: ${parsed.stderr}`);
    assert.match(script, /^set -euo pipefail$/m);
    for (const line of script.split('\n').filter((l) => /\bdocker run\b/.test(l))) {
      assert.doesNotMatch(line, /(?:^|\s)(?:-p|--publish|-P|--publish-all)\b/, `no container publishes a port: ${line.trim()}`);
      assert.doesNotMatch(line, /--privileged|--cap-add|--user\b|-u 0\b|--network host/, `no container gains privileges, changes user or uses the host network: ${line.trim()}`);
      assert.doesNotMatch(line, /(?:COMPARE_PG_URL|COMPARE_R2_[A-Z_]+|POSTGRES_PASSWORD)=/, `a connection string or credential is passed by name only: ${line.trim()}`);
    }
  }

  // The smoke: no network, the synthetic connection string from the step env,
  // random R2 credentials generated in the script.
  const smokeStep = named('Smoke the image').text;
  assert.match(smokeStep, /^ {10}COMPARE_PG_URL: "postgres:\/\/smoke:not-a-secret@127\.0\.0\.1:1\/smoke\?sslmode=verify-full"$/m);
  assert.doesNotMatch(smokeStep, /^ {10}COMPARE_R2_(?:ACCOUNT_ID|ACCESS_KEY_ID|SECRET_ACCESS_KEY):/m, 'no R2 credential literal in the workflow');
  for (const name of ['COMPARE_R2_ACCOUNT_ID', 'COMPARE_R2_ACCESS_KEY_ID', 'COMPARE_R2_SECRET_ACCESS_KEY']) {
    assert.match(smoke, new RegExp(`^${name}="\\$\\(openssl rand -hex \\d+\\)"$`, 'm'), `${name} is random per run`);
  }
  const smokeRuns = smoke.split('\n').filter((line) => /\bdocker run\b/.test(line));
  assert.ok(smokeRuns.length >= 9, 'every smoke case is its own docker run');
  for (const line of smokeRuns) assert.match(line, /docker run --rm --network none /, `every smoke container runs with no network and is removed: ${line.trim()}`);
  // The image config, read as JSON: user, ports, entry, no command, workdir, env.
  assert.match(smoke, /docker image inspect --format '\{\{json \.Config\}\}' "\$image" \| node -e '/);
  assert.ok(smoke.includes('JSON.stringify(["node", "/app/apps/migration-compare/bin/migration-compare-nightly.ts"])'));
  for (const check of ['config.User !== "10001:10001"', 'config.ExposedPorts', 'config.Cmd && config.Cmd.length > 0', 'config.WorkingDir !== "/app/apps/migration-compare"', 'COMPARE_|AWS_|NODE_OPTIONS=']) {
    assert.ok(smoke.includes(check), `the config check must include ${check}`);
  }
  assert.match(smoke, /docker run --rm --network none --entrypoint id "\$image" -u\)" != "10001"/);
  assert.match(smoke, /docker run --rm --network none --entrypoint aws "\$image" --version 2>&1\)"/);
  assert.match(smoke, /"aws-cli\/2\.22\.35 "\*\) ;;/);
  // Refusals: no environment, an argument, a URL argument to the CLI, and
  // planetscale without its token config (exit 2).
  assert.match(smoke, /docker run --rm --network none "\$image" 2>"\$err"/, 'no environment at all');
  assert.match(smoke, /grep -qF 'migration-compare-nightly: COMPARE_PROVIDER is not set' "\$err"/);
  assert.match(smoke, /docker run --rm --network none "\$image" "\$COMPARE_PG_URL" 2>"\$err"/, 'an argument to the runner');
  assert.match(smoke, /grep -qF 'takes no arguments \(not echoed\)' "\$err"/);
  assert.match(smoke, /bin\/migration-compare\.ts night "\$COMPARE_PG_URL" 2>"\$err"/, 'a URL argument to the CLI');
  assert.match(smoke, /grep -qF 'a URL or connection string was passed as an argument \(not echoed\)' "\$err"/);
  assert.equal((smoke.match(/! grep -q 'not-a-secret' "\$err"/g) ?? []).length, 3, 'both argument cases and the missing canary key check the marker is not echoed');
  assert.match(smoke, /docker run --rm --network none --env COMPARE_PROVIDER=planetscale "\$image" 2>"\$err"/);
  assert.match(smoke, /grep -qE 'COMPARE_PROVIDER\|COMPARE_DATABASE\|COMPARE_PLANETSCALE\|COMPARE_SNAPSHOT\|COMPARE_ENVIRONMENT\|COMPARE_ARCHIVE\|COMPARE_MANIFEST\|COMPARE_PG_URL\|COMPARE_CANARY' "\$err"/);
  assert.match(smoke, /--out \/tmp\/outcome\.json --provider planetscale --database gogocash/);
  assert.match(smoke, /grep -qF 'COMPARE_PLANETSCALE_\*: config-missing' "\$err"/);
  assert.match(smoke, new RegExp('\\[ "\\$code" -eq 2 \\]'));
  assert.doesNotMatch(smoke, new RegExp('\\[ "\\$code" -eq 4 \\]'));
  // Main's variables are checked before the store: a full configuration
  // without the canary public key exits 2 with no record and no aws call.
  assert.match(smokeStep, /^ {10}COMPARE_CANARY_PUBLIC_KEY_FILE: "\/compare-key\/canary\.pub\.pem"$/m);
  assert.match(
    smoke,
    /\[ "\$code" -eq 2 \] && \[ ! -s "\$out" \] && grep -qF 'migration-compare-nightly: COMPARE_CANARY_PUBLIC_KEY_FILE is not set' "\$err"/,
  );
  // The synthetic public key: made by node with no private key on disk,
  // readable by uid 10001, mounted read-only only into the store run.
  assert.match(
    smoke,
    /^node -e 'process\.stdout\.write\(require\("node:crypto"\)\.generateKeyPairSync\("ed25519"\)\.publicKey\.export\(\{ type: "spki", format: "pem" \}\)\)' >"\$key\/canary\.pub\.pem"$/m,
  );
  assert.match(smoke, /^chmod 0644 "\$key\/canary\.pub\.pem"$/m);
  assert.equal((smoke.match(/--env COMPARE_CANARY_PUBLIC_KEY_FILE\b/g) ?? []).length, 1, 'only the store run gets the canary public key');
  assert.ok(
    smoke.indexOf("COMPARE_CANARY_PUBLIC_KEY_FILE is not set") < smoke.indexOf('--volume "$key:/compare-key:ro" --env COMPARE_CANARY_PUBLIC_KEY_FILE'),
    'the refusal without the key runs before the store run',
  );
  // The unreachable store: one record, exit 70, r2-list-failed, nothing echoed.
  assert.match(smoke, /if timeout 300 docker run --rm --network none \\\n\s+--volume "\$key:\/compare-key:ro" --env COMPARE_CANARY_PUBLIC_KEY_FILE \\$/m);
  assert.match(smoke, /record\.exit === 70 &&\n\s+record\.reason === "r2-list-failed" && record\.archive_key === null && record\.outcome === null;/);
  assert.match(smoke, /\|\| \[ "\$code" -ne 70 \]; then/);
  assert.match(
    smoke,
    /grep -qF -e "\$COMPARE_R2_ACCOUNT_ID" -e "\$COMPARE_R2_ACCESS_KEY_ID" -e "\$COMPARE_R2_SECRET_ACCESS_KEY" -e "\$COMPARE_R2_BUCKET" -e 'not-a-secret' "\$out" "\$err"/,
  );
  // What the runtime must not hold, nothing under /app writable, /tmp writable.
  assert.match(smoke, /docker run --rm --network none --entrypoint \/bin\/sh "\$image" -c '/);
  for (const path of [
    '/app/apps/migration-compare/test',
    '/app/apps/migration-compare/spike',
    '/app/package-lock.json',
    '/app/.npmrc',
    '/app/node_modules/typescript',
    '/app/node_modules/@electric-sql',
    '/app/node_modules/mongodb',
    '/app/scripts',
    '/usr/bin/curl',
    '/usr/bin/unzip',
  ]) {
    assert.ok(smoke.includes(` ${path}`), `the smoke must check that ${path} is absent`);
  }
  assert.match(smoke, /find \/app -writable -print -quit/);
  assert.match(smoke, /\[ ! -w \/tmp \]/);
  assert.match(smoke, />> "\$GITHUB_STEP_SUMMARY"/);
  const summaries = (script) => script.split('\n').filter((l) => l.includes('GITHUB_STEP_SUMMARY')).join('\n');
  assert.doesNotMatch(summaries(smoke), /\$COMPARE|not-a-secret|\$err|\$out/, 'the smoke summary line is value-free');

  // The night: the fixture's files and hold-session paths, written inside the
  // image with no network; a networkless postgres:18 sidecar with TLS; the
  // CLI's night on the local provider over verify-full, sharing only the
  // sidecar's loopback; COUNTING with EXACT evidence and nothing echoed.
  const nightStep = named('Run a synthetic night through the image').text;
  assert.match(nightStep, /^ {10}COMPARE_PG_URL: "postgres:\/\/postgres:not-a-secret@compare-pg:5432\/postgres\?sslmode=verify-full&sslrootcert=\/compare-ca\/ca\.crt"$/m);
  assert.match(nightStep, /^ {10}COMPARE_CANARY_PUBLIC_KEY_FILE: "\/compare-night\/canary\.pub\.pem"$/m);
  assert.match(nightStep, /^ {10}POSTGRES_PASSWORD: "not-a-secret"$/m);
  const fixture = read('apps/migration-compare/test/support/night-fixture.ts');
  const nightFiles = /export const NIGHT_FILES = \{\n([\s\S]*?)\n\} as const;/.exec(fixture)?.[1] ?? '';
  const files = Object.fromEntries([...nightFiles.matchAll(/^ {2}(\w+): "([^"]+)",$/gm)].map((m) => [m[1], m[2]]));
  assert.deepEqual(Object.keys(files), ['archive', 'sha256', 'manifest', 'signature', 'publicKey', 'seed', 'nextGroup', 'hold']);
  for (const role of Object.keys(files)) {
    if (role === 'publicKey') continue;
    assert.ok(night.includes(`/compare-night/${files[role]}`), `the night step reads the fixture's ${role} file, /compare-night/${files[role]}`);
  }
  assert.ok(nightStep.includes(`/compare-night/${files.publicKey}`), 'the canary public key is the fixture file');
  for (const path of ['/tmp/compare-snapshot', '/tmp/compare-night-done']) {
    assert.ok(fixture.includes(`"${path}"`), `the fixture's hold script uses ${path}`);
    assert.ok(night.includes(path), `the night step uses ${path}`);
  }
  assert.ok(night.includes('archive_key=mongo/gogocash-preview-2026-10-02T170000Z.archive.gz'));
  assert.ok(fixture.includes('export const ARCHIVE_KEY = `mongo/${ARCHIVE_LABEL}-${NIGHT}T170000Z.archive.gz`;'));
  assert.ok(fixture.includes('export const ARCHIVE_LABEL = "gogocash-preview";') && fixture.includes('export const NIGHT = "2026-10-02";'));
  // The writer: the image itself, no network, the two fixture directories read-only.
  assert.match(
    night,
    /docker run --rm --network none \\\n\s+--volume "\$GITHUB_WORKSPACE\/apps\/migration-compare\/test\/support:\/app\/apps\/migration-compare\/test\/support:ro" \\\n\s+--volume "\$GITHUB_WORKSPACE\/packages\/data-model\/test\/fixtures:\/app\/packages\/data-model\/test\/fixtures:ro" \\\n\s+--volume "\$night:\/compare-night" \\\n\s+--entrypoint node "\$image" \/app\/apps\/migration-compare\/test\/support\/night-fixture\.ts \/compare-night$/m,
  );
  // TLS from a throwaway CA, for the DNS name compare-pg. An IP SAN does not
  // match: node-postgres omits servername for an IP, and Node then checks localhost.
  assert.match(night, /'subjectAltName=DNS:compare-pg'/);
  assert.match(night, /127\.0\.0\.1 compare-pg localhost/);
  assert.match(night, /--volume "\$work\/hosts:\/etc\/hosts:ro"/);
  assert.match(night, /rm -f "\$tls\/ca\.key" "\$tls\/server\.csr" "\$ca\/ca\.srl"/);
  // The sidecar: the pinned postgres:18, no network, TLS on.
  assert.match(night, /docker run -d --name "\$pg" --network none \\$/m);
  assert.match(night, /"\$PG_IMAGE" postgres -c ssl=on \\$/m);
  assert.match(night, /^pg=compare-image-pg$/m);
  const nightRuns = night.split('\n').filter((line) => /\bdocker run\b/.test(line));
  assert.deepEqual(
    nightRuns.map((line) => line.trim().replace(/\s*\\$/, '').replace(/ --volume .*$/, '')),
    [
      'docker run --rm --network none',
      'docker run -d --name "$pg" --network none',
      'if docker run --rm --network "container:$pg"',
      'mode="$(docker run --rm --network none',
      'docker run --rm --network none',
    ],
    'the writer, the sidecar and the reads with no network, and the night on the sidecar\'s loopback only',
  );
  // The outcome and the evidence are private to the compare user, and read
  // back through the image as that user.
  assert.match(night, /--entrypoint stat "\$image" -c '%a %u' "\/compare-out\/\$file"\)"\n\s+if \[ "\$mode" != "600 10001" \]; then/);
  assert.match(night, /--volume "\$out:\/compare-out:ro" --entrypoint cat "\$image" "\/compare-out\/\$file" >"\$work\/\$file"/);
  // Order: seed, the held snapshot, group 2 after it, the night, then release.
  const at = (needle) => {
    const index = night.indexOf(needle);
    assert.notEqual(index, -1, `the night step must contain ${needle}`);
    return index;
  };
  const sequence = [
    'night-fixture.ts /compare-night',
    '-f /compare-night/seed.sql',
    'docker exec -d "$pg" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres -f /compare-night/hold.sql',
    'cat /tmp/compare-snapshot',
    '-f /compare-night/next-group.sql',
    'if docker run --rm --network "container:$pg"',
    'docker exec "$pg" touch /tmp/compare-night-done',
  ];
  for (let i = 1; i < sequence.length; i += 1) assert.ok(at(sequence[i - 1]) < at(sequence[i]), `${sequence[i - 1]} comes before ${sequence[i]}`);
  assert.match(night, /\[\[ "\$snapshot" =~ \^\[0-9A-F\]\{8\}-\[0-9A-F\]\{8\}-\[0-9\]\+\$ \]\]/);
  assert.match(night, /--provider local --snapshot "\$snapshot" --database gogocash \\$/m);
  assert.match(night, /--evidence-out "\/compare-out\/\$evidence" --environment preview \\$/m);
  assert.match(night, /--volume "\$night:\/compare-night:ro" --volume "\$ca:\/compare-ca:ro" --volume "\$out:\/compare-out" --volume "\$work\/hosts:\/etc\/hosts:ro" \\$/m);
  assert.match(night, /if \[ "\$code" -ne 0 \]; then/);
  assert.match(night, /grep -qF -e 'not-a-secret' -e '127\.0\.0\.1' -e 'compare-pg' "\$work\/night\.out" "\$work\/night\.err" "\$work\/outcome\.json" "\$work\/\$evidence"/);
  assert.match(night, /' "\$work\/night\.out" "\$work\/outcome\.json" "\$work\/\$evidence"$/m);
  for (const check of [
    'outcome.verdict?.kind === "COUNTING"',
    'written.verdict?.kind === "COUNTING"',
    'evidence.schema === "d4-compare-night/v1" && evidence.verdict === "EXACT"',
    'evidence.canaries_planted === 2 && evidence.canaries_found === 2 && evidence.unplanned_diffs === 0',
  ]) {
    assert.ok(night.includes(check), `the night must check ${check}`);
  }
  assert.match(night, />> "\$GITHUB_STEP_SUMMARY"/);
  assert.doesNotMatch(summaries(night), /\$COMPARE|not-a-secret|\$snapshot|\$work/, 'the night summary line is value-free');

  // The PR run scans what it built, report-only, with images.yml's Trivy:
  // the same contract as the sync-bridge image workflow.
  const images = read(IMAGES);
  for (const name of ['Install Trivy', 'Warm Trivy vulnerability database']) {
    assert.equal(stripComments(censusStepScript(raw, name)), stripComments(censusStepScript(images, name)), `${name} is images.yml's step, line for line`);
  }
  const scan = stripComments(censusStepScript(raw, 'Scan the image (HIGH/CRITICAL, report-only)'));
  assert.deepEqual(commandArgs(scan, 'trivy image'), [
    '--severity',
    'CRITICAL,HIGH',
    '--exit-code',
    '0',
    '--cache-dir',
    '"$TRIVY_CACHE_DIR"',
    '--skip-db-update',
    '--ignorefile',
    '.trivyignore.yaml',
    '--image-src',
    'docker',
    '--output',
    '"$RUNNER_TEMP/migration-compare-trivy.txt"',
    'migration-compare-image:smoke',
  ]);
  assert.doesNotMatch(w, /--ignore-unfixed/, 'unfixed HIGH/CRITICAL findings are still reported');
  assert.equal((w.match(/\btrivy image --severity/g) ?? []).length, 1, 'one scan');
  {
    // The scan step, run as written against a fake trivy.
    const root = mkdtempSync(join(tmpdir(), 'migration-compare-image-scan-'));
    try {
      mkdirSync(join(root, 'bin'));
      writeFileSync(
        join(root, 'bin', 'trivy'),
        [
          '#!/usr/bin/env bash',
          'while [ "$#" -gt 0 ]; do if [ "$1" = "--output" ]; then out="$2"; fi; shift; done',
          'printf "Total: 1 (HIGH: 1, CRITICAL: 0)\\n" > "$out"',
          'exit "${FAKE_TRIVY_EXIT:-0}"',
          '',
        ].join('\n'),
      );
      chmodSync(join(root, 'bin', 'trivy'), 0o755);
      const summary = join(root, 'summary');
      const runScan = (extra = {}) => {
        writeFileSync(summary, '');
        return spawnSync('bash', ['-c', scan], {
          cwd: root,
          encoding: 'utf8',
          env: { PATH: `${join(root, 'bin')}:${process.env.PATH ?? ''}`, RUNNER_TEMP: root, TRIVY_CACHE_DIR: join(root, 'cache'), GITHUB_STEP_SUMMARY: summary, ...extra },
        });
      };
      const reported = runScan();
      assert.equal(reported.status, 0, reported.stdout + reported.stderr);
      assert.match(readFileSync(summary, 'utf8'), /Total: 1 \(HIGH: 1, CRITICAL: 0\)/, 'the findings reach the step summary');
      assert.match(readFileSync(summary, 'utf8'), /report-only/);
      assert.equal(runScan({ FAKE_TRIVY_EXIT: '1' }).status, 1, 'a scanner failure fails the job');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  // The image, the sidecar and any container a cancelled run left go, whatever happened before.
  assert.match(named('Remove the smoke containers and image').text, /^\s+if:\s*always\(\)\s*$/m);
  const cleanup = stripComments(censusStepScript(raw, 'Remove the smoke containers and image'));
  assert.match(cleanup, /docker ps --all --quiet --filter "ancestor=migration-compare-image:smoke" \| xargs --no-run-if-empty docker rm -f -v/);
  assert.match(cleanup, /docker ps --all --quiet --filter "name=\^compare-image-pg\$" \| xargs --no-run-if-empty docker rm -f -v/);
  assert.match(cleanup, /docker image rm --force migration-compare-image:smoke/);

  // Expressions reach shells through env, never interpolated into a script.
  for (const line of w.split('\n').filter((l) => l.includes('${{'))) {
    assert.match(line, /^\s*(?:-\s+)?(?:[A-Z][A-Z0-9_]*|name|group):\s/, `a workflow expression may only feed env, a name or a group: ${line.trim()}`);
  }

  // ci.yml stays lean, and pre-push never needs Docker.
  for (const file of [CI, PRE_PUSH]) {
    assert.ok(!read(file).includes('apps/migration-compare/Dockerfile'), `${file} must not build the migration-compare image`);
    assert.ok(!read(file).includes('migration-compare-image'), `${file} must not run the image workflow's steps`);
  }

  assert.match(
    read(DEPOT_WORKFLOWS_README),
    /^\| `migration-compare-image\.yml` \| PR touching `apps\/migration-compare\/\*\*`[^|\n]+\+ manual \| [^|\n]+\| none \|$/m,
    'the workflows README must list the migration-compare image workflow, its trigger and that it has no secrets',
  );
});

// The migration-loader image proof (#3022 L6): built on the runner, never
// pushed, smoke-tested, then run end to end on the #3029 fixture's clean
// variant into a networkless postgres 18 over its unix socket.
const LOADER_IMAGE_TAG = 'migration-loader-image:smoke';
const LOADER_IMAGE_STEPS = [
  'Hidden code (before anything executes)',
  'Verify lane commit provenance',
  'Build the migration-loader image (no push, no registry login)',
  'Smoke the image',
  'Write the synthetic archive',
  'Start postgres 18 with no network',
  'Load, verify and record the synthetic archive in the image',
  'Install Trivy',
  'Warm Trivy vulnerability database',
  'Scan the image (HIGH/CRITICAL, report-only)',
  'Remove the containers, the image and the work directories',
];
// A fake docker for the smoke and load steps: it logs its argv and answers
// as the image would, or as FAKE_* tells it to fail.
const LOADER_FAKE_DOCKER = `
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_DOCKER_LOG, JSON.stringify(args) + '\\n');
const env = (name, fallback) => process.env[name] ?? fallback;
const out = (text) => process.stdout.write(text + '\\n');
const err = (text) => process.stderr.write(text + '\\n');
if (args[0] === 'image' && args[1] === 'inspect') {
  out(env('FAKE_META', '"mongodb:mongodb" ["/app/apps/migration-loader/docker/entrypoint.sh"] "/app"'));
  process.exit(0);
}
if (args[0] !== 'run') process.exit(0);
const at = args.indexOf('${LOADER_IMAGE_TAG}');
const opts = args.slice(1, at);
const command = args.slice(at + 1);
const entry = opts.includes('--entrypoint') ? opts[opts.indexOf('--entrypoint') + 1] : null;
const volumes = [];
opts.forEach((value, i) => {
  if (value === '--volume') volumes.push(opts[i + 1].split(':').slice(0, 2));
});
const onHost = (inside) => {
  for (const [host, mount] of volumes) if (inside === mount || inside.startsWith(mount + '/')) return host + inside.slice(mount.length);
  return null;
};
const flag = (name) => command[command.indexOf(name) + 1];
if (entry === 'id') {
  out(command[0] === '-un' ? env('FAKE_USER', 'mongodb') : env('FAKE_UID', '999'));
  process.exit(0);
}
if (entry === '/bin/sh' && command.join(' ').includes('entrypoint.sh')) {
  fs.accessSync(path.join(onHost('/probe'), 'node'), fs.constants.X_OK);
  if (env('FAKE_READY', '1') === '1') err('migration-loader: mongod ready on 127.0.0.1:27017 (dbpath /data/db, TTL monitor off)');
  out(env('FAKE_PROBE', '{"bindIp":"127.0.0.1","port":27017,"ttl":false}'));
  process.exit(0);
}
if (entry === '/bin/sh') process.exit(Number(env('FAKE_SH_EXIT', '0')));
if (entry === 'node') {
  out('fake archive bytes');
  process.exit(0);
}
if (command[0] === 'load' && command.includes('--check-args')) {
  if (command.length === 2) {
    err('load: flag-required --archive');
    process.exit(2);
  }
  if (flag('--out').startsWith('/app/')) {
    err('load: OUT_INSIDE_REPOSITORY ' + flag('--out') + ': loader outputs and data stay outside the repository');
    process.exit(Number(env('FAKE_OUT_EXIT', '2')));
  }
  if (!/^mongo\\/[a-z0-9-]+-\\d{4}-\\d{2}-\\d{2}T\\d{6}Z\\.archive\\.gz$/.test(flag('--archive-key'))) {
    err('load: ARCHIVE_KEY_INVALID the archive key is not an exact final backup key' + (process.env.FAKE_ECHO_KEY ? ' ' + flag('--archive-key') : ''));
    process.exit(2);
  }
  out(env('FAKE_CHECK_OUT', 'load: arguments ok'));
  process.exit(0);
}
if (command[0] === 'load') {
  // The report's post-load steps, as the default scope plans them.
  const report = onHost(flag('--out') + '/load-report.json');
  fs.mkdirSync(path.dirname(report), { recursive: true });
  const step = (kind, result) => ({ kind, name: kind, table: null, result, sqlstate: null, reason: null });
  fs.writeFileSync(
    report,
    JSON.stringify({ result: 'PASS', constraints: [step('index', 'PASS'), step('unique', 'PASS'), step('trigger', 'PASS'), step('write-rules', env('FAKE_WRITE_RULES', 'PASS'))] }),
  );
  out(env('FAKE_LOAD_OUT', 'load: PASS (8 namespaces, 25 documents, 31 rows, 0 failed constraints)'));
  out('load: wrote /work/load/load-report.json');
  process.exit(Number(env('FAKE_LOAD_EXIT', '0')));
}
if (command[0] === 'verify') {
  out(env('FAKE_VERIFY_OUT', 'verify: PASS (I1 PASS, I2 PASS; 0 SKIPPED; 24 documents, 24 checked) in 280 ms'));
  process.exit(Number(env('FAKE_VERIFY_EXIT', '0')));
}
if (command[0] === 'runbook') {
  if (env('FAKE_RUNBOOK_WRITE', '1') === '1') {
    const record = onHost(flag('--out'));
    fs.mkdirSync(path.dirname(record), { recursive: true });
    fs.writeFileSync(record, '# record\\n');
  }
  out('runbook: T_etl 265 ms, T_verify 280 ms');
  process.exit(Number(env('FAKE_RUNBOOK_EXIT', '0')));
}
err('fake docker: unexpected run ' + JSON.stringify(command));
process.exit(97);
`;

/** Runs a migration-loader-image step script as written, with fake docker and sudo on PATH. */
function runLoaderImageStep(stepName, extraEnv = {}) {
  const raw = read(MIGRATION_LOADER_IMAGE);
  const script = censusStepScript(raw, stepName);
  const root = mkdtempSync(join(tmpdir(), 'migration-loader-image-'));
  try {
    mkdirSync(join(root, 'bin'));
    writeFileSync(join(root, 'bin', 'docker'), `#!${process.execPath}\n${LOADER_FAKE_DOCKER}`);
    // The sandbox is not root: install -o/-g becomes a private mkdir, the
    // rest runs as given.
    writeFileSync(
      join(root, 'bin', 'sudo'),
      ['#!/bin/sh', 'if [ "$1" = install ]; then for last; do :; done; exec mkdir -p -m 0700 "$last"; fi', 'exec "$@"', ''].join('\n'),
    );
    chmodSync(join(root, 'bin', 'docker'), 0o755);
    chmodSync(join(root, 'bin', 'sudo'), 0o755);
    const env = {
      PATH: `${join(root, 'bin')}:${process.env.PATH ?? ''}`,
      RUNNER_TEMP: join(root, 'temp'),
      GITHUB_STEP_SUMMARY: join(root, 'summary'),
      FAKE_DOCKER_LOG: join(root, 'docker.log'),
      PGHOST: '/run/pgsock',
      PGUSER: 'postgres',
      PGDATABASE: 'postgres',
      ...extraEnv,
    };
    mkdirSync(env.RUNNER_TEMP);
    for (const file of [env.GITHUB_STEP_SUMMARY, env.FAKE_DOCKER_LOG]) writeFileSync(file, '');
    const result = spawnSync('bash', ['-c', script], { cwd: root, encoding: 'utf8', env });
    const text = (file) => readFileSync(file, 'utf8');
    return {
      ...result,
      summary: text(env.GITHUB_STEP_SUMMARY),
      runs: text(env.FAKE_DOCKER_LOG).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)),
      record: existsSync(join(env.RUNNER_TEMP, 'loader-work', 'record', 'rehearsal-record.md')),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('the migration-loader image proof runs in its own lean, secret-free Depot workflow, never pushed (#3022)', () => {
  // ci.yml may never run Docker engines, so the image is built here, never
  // pushed, and proven with no network and synthetic data only. ci.yml runs
  // the image's static contract (scripts/migration/test/loader-image.test.mjs).
  const raw = read(MIGRATION_LOADER_IMAGE);
  const w = stripComments(raw);
  assert.match(w, /^name: Migration Loader Image$/m);
  const on = /^on:[ \t]*\n((?:[ \t]*\n|[ \t]+\S.*\n)*)/m.exec(w)?.[1] ?? '';
  assert.deepEqual(
    [...on.matchAll(/^  ([a-z_]+):/gm)].map((match) => match[1]),
    ['pull_request', 'workflow_dispatch'],
    'the loader image workflow triggers on a PR and on dispatch only',
  );
  const paths = workflowTriggerPaths(raw, 'pull_request');
  assert.deepEqual(paths, [
    'apps/migration-loader/**',
    'packages/data-model/**',
    'packages/db/**',
    'packages/money/**',
    'scripts/migration/lib/archive-age.mjs',
    'scripts/migration/lib/uniqueness.mjs',
    'scripts/migration/lib/references.mjs',
    'scripts/migration/lib/money-rules.mjs',
    'scripts/migration/lib/engine.mjs',
    'scripts/migration/lib/hmac-ids.mjs',
    'scripts/migration/lib/walker.mjs',
    'scripts/migration/lib/reporter.mjs',
    'scripts/migration/lib/archive-identity.mjs',
    'scripts/migration/lib/types.mjs',
    'scripts/check-migration-ledger.mjs',
    'apps/api/scripts/money-field-inventory.ts',
    'docs/migration/disposition-register.json',
    'docs/migration/ledger/**',
    'scripts/migration/test/fixtures/synthetic-archive-writer.mjs',
    MIGRATION_LOADER_IMAGE,
    'package.json',
    'package-lock.json',
    '.npmrc',
  ]);
  // Every file the Dockerfile copies from the context, in any stage, is a
  // trigger, so a change to an image input always rebuilds the image.
  const covered = (file) =>
    paths.some((glob) => (glob.endsWith('/**') ? file === glob.slice(0, -3) || file.startsWith(glob.slice(0, -2)) : file === glob));
  const sources = read('apps/migration-loader/Dockerfile')
    .split('\n')
    .filter((line) => /^COPY\s/.test(line) && !/^COPY\s+--from=/.test(line))
    .flatMap((line) => line.trim().split(/\s+/).slice(1, -1));
  assert.ok(sources.length > 20, 'the Dockerfile copies the loader and its inputs');
  for (const source of sources) assert.ok(covered(source), `${source} is copied into the image but is not a trigger`);
  assert.doesNotMatch(w, /^\s+(?:schedule|push):/m, 'no schedule and no push trigger');

  assert.deepEqual(
    permissionBlocksOf(w).map(({ indent, inline, body }) => ({ indent, inline, body })),
    [{ indent: 0, inline: '', body: ['contents: read'] }],
    'one top-level permissions block, exactly contents: read',
  );
  assert.doesNotMatch(w, /\bsecrets\./, 'the loader image workflow receives no secret');

  const job = jobBlock(w, 'image');
  assert.match(job, /^\s+runs-on:\s*depot-ubuntu-24\.04-4\s*$/m);
  assert.match(job, /^\s+timeout-minutes:\s*30\s*$/m);
  assert.match(job, /^ {4}env:\n {6}TRIVY_CACHE_DIR: \/tmp\/trivy-cache$/m);
  assert.deepEqual(
    [...w.slice(w.search(/^jobs:/m)).matchAll(/^  ([a-zA-Z0-9_-]+):\s*$/gm)].map((match) => match[1]),
    ['image'],
    'exactly one job',
  );

  const uses = [...w.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map((match) => match[1]);
  assert.deepEqual(uses.map((ref) => ref.split('@')[0]).sort(), ['actions/checkout', 'actions/setup-node']);
  for (const ref of uses) assert.match(ref, /^actions\/(?:checkout|setup-node)@[0-9a-f]{40}$/);
  assert.match(w, /persist-credentials:\s*false/, 'checkout must not persist credentials');
  assert.match(w, /package-manager-cache:\s*false/);
  assert.match(w, /node-version:\s*"26\.5\.1"/);
  assert.doesNotMatch(w, /^\s*-\s*\{/m, 'flow-style steps would hide uses: from these checks');
  assert.doesNotMatch(w, /upload-artifact|actions\/cache/, 'no artifact or cache');
  assert.doesNotMatch(w, /continue-on-error/, 'no step may be advisory');
  assert.doesNotMatch(w, /\bnpm (?:ci|install|run|exec)\b|\bnpx\b/, 'the runner installs nothing: npm runs only inside the image build');

  assert.equal((w.match(/github\.token/g) ?? []).length, 1, 'github.token may appear exactly once');
  const steps = workflowSteps(raw);
  assert.deepEqual(steps.map((s) => s.name), LOADER_IMAGE_STEPS, 'the steps run in this order, with nothing in between');
  const named = (name) => steps.find((s) => s.name === name);
  assert.match(named(LOADER_IMAGE_STEPS[0]).text, /^\s+run:\s*node scripts\/check-hidden-code\.mjs\s*$/m);
  const provenance = named('Verify lane commit provenance').text;
  assert.match(provenance, /^\s+GH_TOKEN:\s*\$\{\{ github\.token \}\}\s*$/m);
  assert.match(provenance, /^\s+run:\s*node scripts\/check-commit-provenance\.mjs\s*$/m);

  // Built on the runner's own engine; nothing is pushed or published.
  assert.deepEqual(
    stripComments(censusStepScript(raw, LOADER_IMAGE_STEPS[2])).split('\n').map((l) => l.trim()).filter(Boolean),
    ['set -euo pipefail', `docker build --file apps/migration-loader/Dockerfile --tag ${LOADER_IMAGE_TAG} .`],
  );
  assert.doesNotMatch(
    w,
    /docker (?:push|login)|\bbuildx\b|--push\b|depot (?:build|bake)|ghcr\.io(?!\/aquasecurity\/trivy-db:2$)/im,
    'the image is never pushed',
  );
  for (const step of steps.slice(0, -1)) assert.doesNotMatch(step.text, /^\s+if:/m, `${step.name} must not be conditional`);

  // Every container: no network, no published port, no privilege, no user
  // change; the libpq variables reach docker by name only.
  const docker = stripComments(
    steps
      .filter((s) => s.text.includes('\n        run: |\n'))
      .map((s) => censusStepScript(raw, s.name))
      .join('\n'),
  );
  const runs = docker.split('\n').filter((line) => /\bdocker run\b/.test(line));
  assert.ok(runs.length >= 12, 'every smoke case and every loader command is its own docker run');
  for (const line of runs) {
    assert.match(line, /docker run (?:--rm|-d) --network none\b/, `every container runs with no network: ${line.trim()}`);
    assert.doesNotMatch(line, /(?:^|\s)(?:-p|--publish|-P|--publish-all|--privileged|--cap-add|--user|-u 0)\b/, line.trim());
  }
  assert.doesNotMatch(docker, /--env PG[A-Z]+=|-e PG[A-Z]+=/, 'a libpq variable is passed by name, never as a value');
  assert.equal(runs.filter((line) => /docker run -d\b/.test(line)).length, 1, 'only the postgres container is detached');

  // Expressions reach shells through env, never interpolated into a script.
  for (const line of w.split('\n').filter((l) => l.includes('${{'))) {
    assert.match(line, /^\s*(?:-\s+)?(?:[A-Z][A-Z0-9_]*|name|group):\s/, `a workflow expression may only feed env, a name or a group: ${line.trim()}`);
  }
  for (const file of [CI, PRE_PUSH, IMAGES, DOCKER_CACHE]) {
    assert.ok(!read(file).includes('apps/migration-loader/Dockerfile'), `${file} must not build the loader image`);
  }
  assert.match(
    read(DEPOT_WORKFLOWS_README),
    /^\| `migration-loader-image\.yml` \| PR touching `apps\/migration-loader\/\*\*`[^|\n]+\+ manual \| [^|\n]+\| none \|$/m,
    'the workflows README must list the loader image workflow, its trigger and that it has no secrets',
  );
});

test('the migration-loader image smoke pins the config, the absent files, the entrypoint mongod and the check-args refusals (#3022)', () => {
  const raw = read(MIGRATION_LOADER_IMAGE);
  const smoke = stripComments(censusStepScript(raw, 'Smoke the image'));
  assert.match(smoke, /^set -euo pipefail$/m);
  assert.ok(
    smoke.includes(`docker image inspect --format '{{json .Config.User}} {{json .Config.Entrypoint}} {{json .Config.WorkingDir}}' ${LOADER_IMAGE_TAG}`),
  );
  assert.ok(smoke.includes(`'"mongodb:mongodb" ["/app/apps/migration-loader/docker/entrypoint.sh"] "/app"'`), 'the pinned user, entry and workdir');
  for (const path of [
    '/app/apps/migration-loader/test',
    '/app/apps/migration-loader/bench',
    '/app/packages/data-model/test',
    '/app/package-lock.json',
    '/app/.npmrc',
    '/usr/local/bin/npm',
    '/app/node_modules/typescript',
    '/app/apps/migration-loader/node_modules/typescript',
    '/app/node_modules/@electric-sql',
  ]) {
    assert.ok(smoke.includes(` ${path}`), `the smoke must check that ${path} is absent`);
  }
  assert.match(smoke, /-name "\*\.test\.\*" -o -name "\*\.spec\.\*"/);
  assert.match(smoke, /find \/app -writable -print -quit/);
  // The probe stands in for node behind the real entrypoint.
  assert.match(smoke, /--volume "\$RUNNER_TEMP\/loader-probe:\/probe:ro" --entrypoint \/bin\/sh migration-loader-image:smoke -c 'PATH=\/probe:\$PATH exec \/app\/apps\/migration-loader\/docker\/entrypoint\.sh'/);
  assert.ok(smoke.includes(`'{"bindIp":"127.0.0.1","port":27017,"ttl":false}'`));
  assert.match(smoke, /getCmdLineOpts: 1/);
  assert.match(smoke, /getParameter: 1, ttlMonitorEnabled: 1/);
  for (const code of ['load: flag-required --archive', 'OUT_INSIDE_REPOSITORY', 'ARCHIVE_KEY_INVALID']) {
    assert.ok(smoke.includes(`grep -qF '${code}' "$err"`), `the smoke must expect ${code}`);
  }
  assert.equal((smoke.match(/\[ "\$code" -eq 2 \]/g) ?? []).length, 3, 'three refusals, each exit 2');

  // The step as written: a well-behaved image passes, and each defect fails it.
  const passed = runLoaderImageStep('Smoke the image');
  assert.equal(passed.status, 0, passed.stdout + passed.stderr);
  assert.match(passed.summary, /migration-loader image smoke: user mongodb/);
  for (const run of passed.runs.filter((args) => args[0] === 'run')) assert.deepEqual(run.slice(1, 4), ['--rm', '--network', 'none']);
  const failures = [
    [{ FAKE_META: '"root" ["/app/apps/migration-loader/docker/entrypoint.sh"] "/app"' }, /image config differs/],
    [{ FAKE_USER: 'root', FAKE_UID: '0' }, /not the mongodb user/],
    [{ FAKE_SH_EXIT: '1' }, /^/],
    [{ FAKE_PROBE: '{"bindIp":"0.0.0.0","port":27017,"ttl":false}' }, /entrypoint's mongod answered/],
    [{ FAKE_PROBE: '{"bindIp":"127.0.0.1","port":27017,"ttl":true}' }, /entrypoint's mongod answered/],
    [{ FAKE_READY: '0' }, /entrypoint did not report its asserted mongod/],
    [{ FAKE_OUT_EXIT: '0' }, /OUT_INSIDE_REPOSITORY/],
    [{ FAKE_ECHO_KEY: '1' }, /refused archive key was echoed/],
  ];
  for (const [env, message] of failures) {
    const failed = runLoaderImageStep('Smoke the image', env);
    assert.notEqual(failed.status, 0, `the smoke must fail for ${JSON.stringify(env)}`);
    assert.match(failed.stdout + failed.stderr, message);
    assert.equal(failed.summary, '', 'a failed smoke writes no summary line');
  }
});

test('the migration-loader image loads, verifies and records the synthetic archive into a networkless postgres 18 (#3022)', () => {
  const raw = read(MIGRATION_LOADER_IMAGE);
  // The archive: the #3029 fixture's clean variant, written by the image's
  // node with the fixture sources mounted read-only into that container only.
  const archive = stripComments(censusStepScript(raw, 'Write the synthetic archive'));
  for (const mount of ['apps/migration-loader/test/support', 'packages/data-model/test/fixtures', 'scripts/migration/test/fixtures']) {
    assert.ok(archive.includes(`--volume "$GITHUB_WORKSPACE/${mount}:/app/${mount}:ro"`), `${mount} is mounted read-only`);
  }
  assert.ok(archive.includes(`--entrypoint node ${LOADER_IMAGE_TAG} --input-type=module`));
  assert.ok(
    archive.includes(`import { archiveOf, cleanDocs } from "/app/apps/migration-loader/test/support/loader-archive.ts"; process.stdout.write(archiveOf(cleanDocs()));`),
  );
  assert.match(archive, /\| gzip -n > "\$RUNNER_TEMP\/loader-archive\/synthetic\.archive\.gz"/);
  assert.match(archive, /^gzip -t /m);
  // What the mounts bring in must exist, so the import cannot silently change.
  const support = read('apps/migration-loader/test/support/loader-archive.ts');
  assert.match(support, /^export function archiveOf\(/m);
  assert.match(support, /^export const cleanDocs = /m);

  // The rehearsal's postgres: the digest pin, builtin C.UTF-8, no network.
  const start = stripComments(censusStepScript(raw, 'Start postgres 18 with no network'));
  assert.ok(start.includes('docker run -d --network none'));
  assert.ok(start.includes(PG18_IMAGE), 'the postgres 18.6 digest the rehearsal pins');
  assert.ok(start.includes(read(MIGRATION_REHEARSAL).match(/postgres:18\.6@sha256:[0-9a-f]{64}/)[0]), 'the same digest as the rehearsal');
  assert.ok(start.includes(`--env POSTGRES_INITDB_ARGS='--locale-provider=builtin --locale=C.UTF-8 --encoding=UTF8'`));
  assert.match(start, /--volume "\$RUNNER_TEMP\/loader-pgsock:\/var\/run\/postgresql"/);
  assert.match(start, /"\$locale" != "b\|C\.UTF-8\|UTF8"/, 'the locale is asserted on the running server');
  // datlocprovider is "char". On postgres 18, "char" || unknown is ambiguous
  // and psql exits before the locale comparison.
  assert.match(start, /datlocprovider::text/);
  assert.doesNotMatch(start, /POSTGRES_PASSWORD|--publish|\s-p\s+\d/, 'no password and no port: the socket is the only way in');
  assert.match(start, /PG_CONTAINER_NAME=/);

  // The loader commands: each its own container of the image, the socket
  // directory as PGHOST, the same arguments for load and verify.
  const e2eStep = workflowSteps(raw).find((s) => s.name === 'Load, verify and record the synthetic archive in the image').text;
  assert.match(e2eStep, /^ {10}PGHOST: \/run\/pgsock$/m);
  assert.match(e2eStep, /^ {10}PGUSER: postgres$/m);
  assert.match(e2eStep, /^ {10}PGDATABASE: postgres$/m);
  const e2e = stripComments(censusStepScript(raw, 'Load, verify and record the synthetic archive in the image'));
  // The default scope (all), as migration-rehearsal.yml runs it: every
  // contract is planned, so the post-load steps include the write rules.
  assert.ok(
    e2e.includes('common=(--archive /archive/synthetic.archive.gz --archive-key "$archive_key" --expect-db gogocash --target psql --register-status any)'),
  );
  assert.doesNotMatch(stripComments(raw), /--scope\b/, 'no loader command narrows the scope');
  assert.ok(e2e.includes('sudo cat "$RUNNER_TEMP/loader-work/load/load-report.json" | node -e'), 'the load report is read after the load');
  assert.match(e2e, /archive_key="mongo\/synthetic-\$\(date -u \+%Y-%m-%dT%H%M%SZ\)\.archive\.gz"/);
  assert.match(e2e, /--volume "\$RUNNER_TEMP\/loader-archive:\/archive:ro"/);
  assert.match(e2e, /--volume "\$RUNNER_TEMP\/loader-pgsock:\/run\/pgsock"/);
  assert.match(e2e, /--env PGHOST --env PGUSER --env PGDATABASE/);
  assert.match(e2e, /sudo install -d -m 0700 -o "\$uid" -g "\$gid" "\$RUNNER_TEMP\/loader-work"/);

  // The step as written against a fake docker: every command must exit 0.
  const passed = runLoaderImageStep('Load, verify and record the synthetic archive in the image');
  assert.equal(passed.status, 0, passed.stdout + passed.stderr);
  assert.ok(passed.record, 'the runbook record is written');
  assert.match(passed.summary, /^load: PASS \(/m);
  assert.match(passed.summary, /^load post-load steps: 1 index, 1 unique, 1 trigger, 1 write-rules; write-rules PASS$/m);
  assert.match(passed.summary, /^verify: PASS \(/m);
  assert.match(passed.summary, /the #3029 fixture's clean variant through load --target psql/);
  const commands = passed.runs.filter((args) => args[0] === 'run').map((args) => args.slice(args.indexOf(LOADER_IMAGE_TAG) + 1));
  assert.deepEqual(
    commands.map((command) => (command.includes('--check-args') ? `${command[0]} --check-args` : command[0])),
    ['-u', '-g', 'load --check-args', 'load', 'verify', 'runbook'],
  );
  const flagOf = (command, name) => command[command.indexOf(name) + 1];
  const [, , checked, load, verify, runbook] = commands;
  assert.deepEqual(checked.filter((arg) => arg !== '--check-args'), load, 'the check-args run checks exactly the load arguments');
  assert.equal(flagOf(load, '--target'), 'psql');
  assert.equal(flagOf(load, '--archive-key'), flagOf(verify, '--archive-key'));
  assert.match(flagOf(load, '--archive-key'), /^mongo\/synthetic-\d{4}-\d{2}-\d{2}T\d{6}Z\.archive\.gz$/);
  assert.equal(flagOf(verify, '--load-report'), '/work/load/load-report.json');
  assert.deepEqual(
    [flagOf(runbook, '--rehearsal'), flagOf(runbook, '--target-kind'), flagOf(runbook, '--archive-key')],
    ['synthetic', 'ephemeral-postgres-17', flagOf(load, '--archive-key')],
  );
  for (const run of passed.runs.filter((args) => args[0] === 'run').slice(2)) {
    assert.deepEqual(run.slice(1, 4), ['--rm', '--network', 'none']);
    assert.ok(run.join(' ').includes('--env PGHOST --env PGUSER --env PGDATABASE'), 'the libpq environment by name');
  }

  // A FAIL load or verify, or a runbook that writes nothing, fails the step,
  // and nothing after the failure runs.
  const loadFailed = runLoaderImageStep('Load, verify and record the synthetic archive in the image', {
    FAKE_LOAD_EXIT: '1',
    FAKE_LOAD_OUT: 'load: FAIL (8 namespaces, 25 documents, 0 rows, 1 failed constraints)',
  });
  assert.notEqual(loadFailed.status, 0);
  assert.match(loadFailed.stdout, /::error::load exited 1; expected 0 \(PASS\)/);
  assert.ok(!loadFailed.runs.some((args) => args.includes('verify')), 'no verify after a failed load');
  // A narrowed plan skips the write rules (write-rule-tables-absent): the
  // load still exits 0 with PASS, so the report must fail the step.
  for (const result of ['SKIPPED', 'FAIL']) {
    const narrowed = runLoaderImageStep('Load, verify and record the synthetic archive in the image', { FAKE_WRITE_RULES: result });
    assert.notEqual(narrowed.status, 0, `write-rules ${result} must fail the step`);
    assert.match(narrowed.stdout, /::error::the load did not build the write rules/);
    assert.ok(!narrowed.runs.some((args) => args.includes('verify')), 'no verify after a narrowed load');
  }
  const verifyFailed = runLoaderImageStep('Load, verify and record the synthetic archive in the image', {
    FAKE_VERIFY_EXIT: '1',
    FAKE_VERIFY_OUT: 'verify: FAIL (I1 FAIL)',
  });
  assert.notEqual(verifyFailed.status, 0);
  assert.match(verifyFailed.stdout, /::error::verify exited 1; expected 0 \(PASS\)/);
  assert.ok(!verifyFailed.runs.some((args) => args.includes('runbook')), 'no record after a failed verify');
  // Exit 0 alone is not enough: each command's own verdict line gates too.
  for (const [env, message, next] of [
    [{ FAKE_CHECK_OUT: 'load: arguments refused' }, /::error::load --check-args exited 0; expected 0 \(arguments ok\)/, 'load'],
    [{ FAKE_LOAD_OUT: 'load: FAIL (8 namespaces, 25 documents, 0 rows, 1 failed constraints)' }, /::error::load exited 0; expected 0 \(PASS\)/, 'verify'],
    [{ FAKE_VERIFY_OUT: 'verify: FAIL (I1 FAIL)' }, /::error::verify exited 0; expected 0 \(PASS\)/, 'runbook'],
  ]) {
    const failed = runLoaderImageStep('Load, verify and record the synthetic archive in the image', env);
    assert.notEqual(failed.status, 0, `the step must fail for ${JSON.stringify(env)} at exit 0`);
    assert.match(failed.stdout, message);
    assert.ok(!failed.runs.some((args) => args.includes(next) && !args.includes('--check-args')), `no ${next} after ${JSON.stringify(env)}`);
  }
  const noRecord = runLoaderImageStep('Load, verify and record the synthetic archive in the image', { FAKE_RUNBOOK_WRITE: '0' });
  assert.notEqual(noRecord.status, 0);
  assert.match(noRecord.stdout, /::error::runbook exited 0 or wrote no record/);
});

test('the migration-loader image is scanned report-only with images.yml\'s Trivy, then everything is removed (#3022)', () => {
  const raw = read(MIGRATION_LOADER_IMAGE);
  const images = read(IMAGES);
  for (const name of ['Install Trivy', 'Warm Trivy vulnerability database']) {
    assert.equal(stripComments(censusStepScript(raw, name)), stripComments(censusStepScript(images, name)), `${name} is images.yml's step, line for line`);
  }
  const scan = stripComments(censusStepScript(raw, 'Scan the image (HIGH/CRITICAL, report-only)'));
  assert.deepEqual(commandArgs(scan, 'trivy image'), [
    '--severity',
    'CRITICAL,HIGH',
    '--exit-code',
    '0',
    '--cache-dir',
    '"$TRIVY_CACHE_DIR"',
    '--skip-db-update',
    '--ignorefile',
    '.trivyignore.yaml',
    '--image-src',
    'docker',
    '--output',
    '"$RUNNER_TEMP/migration-loader-trivy.txt"',
    LOADER_IMAGE_TAG,
  ]);
  assert.doesNotMatch(stripComments(raw), /--ignore-unfixed/, 'unfixed HIGH/CRITICAL findings are still reported');
  {
    // The scan step, run as written against a fake trivy.
    const root = mkdtempSync(join(tmpdir(), 'migration-loader-image-scan-'));
    try {
      mkdirSync(join(root, 'bin'));
      writeFileSync(
        join(root, 'bin', 'trivy'),
        [
          '#!/usr/bin/env bash',
          'while [ "$#" -gt 0 ]; do if [ "$1" = "--output" ]; then out="$2"; fi; shift; done',
          'printf "Total: 2 (HIGH: 2, CRITICAL: 0)\\n" > "$out"',
          'exit "${FAKE_TRIVY_EXIT:-0}"',
          '',
        ].join('\n'),
      );
      chmodSync(join(root, 'bin', 'trivy'), 0o755);
      const summary = join(root, 'summary');
      const runScan = (extra = {}) => {
        writeFileSync(summary, '');
        return spawnSync('bash', ['-c', scan], {
          cwd: root,
          encoding: 'utf8',
          env: { PATH: `${join(root, 'bin')}:${process.env.PATH ?? ''}`, RUNNER_TEMP: root, TRIVY_CACHE_DIR: join(root, 'cache'), GITHUB_STEP_SUMMARY: summary, ...extra },
        });
      };
      const reported = runScan();
      assert.equal(reported.status, 0, reported.stdout + reported.stderr);
      assert.match(readFileSync(summary, 'utf8'), /Total: 2 \(HIGH: 2, CRITICAL: 0\)/, 'the findings reach the step summary');
      assert.match(readFileSync(summary, 'utf8'), /migration-loader image: Trivy HIGH\/CRITICAL \(report-only\)/);
      assert.equal(runScan({ FAKE_TRIVY_EXIT: '1' }).status, 1, 'a scanner failure fails the job');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  const cleanupStep = workflowSteps(raw).find((s) => s.name === LOADER_IMAGE_STEPS.at(-1)).text;
  assert.match(cleanupStep, /^\s+if:\s*always\(\)\s*$/m);
  const cleanup = stripComments(censusStepScript(raw, LOADER_IMAGE_STEPS.at(-1)));
  assert.match(cleanup, /docker rm -f -v "\$PG_CONTAINER_NAME"/);
  assert.match(cleanup, /docker ps --all --quiet --filter "ancestor=migration-loader-image:smoke" \| xargs --no-run-if-empty docker rm -f -v/);
  assert.match(cleanup, /docker image rm --force migration-loader-image:smoke/);
  for (const dir of ['loader-work', 'loader-pgsock', 'loader-archive', 'loader-probe']) {
    assert.match(cleanup, new RegExp(`sudo rm -rf [^\\n]*"\\$RUNNER_TEMP/${dir}"`), `the cleanup removes ${dir}`);
  }
});

test('the rehearsal-branch age check is dispatch-only and refuses --live without a request (#3022)', () => {
  // Amendment A1's age check. The evaluator reads an injected listing. The
  // scheduled live run waits until the founder records the branch-list
  // source at G3, so the workflow has no schedule and no token, and its
  // check step runs --live (exit 4, no request) rather than PASS.
  const raw = read(REHEARSAL_BRANCH_AGE);
  const w = stripComments(raw);
  assert.match(w, /^name: Rehearsal Branch Age$/m);
  const on = /^on:[ \t]*\n((?:[ \t]*\n|[ \t]+\S.*\n)*)/m.exec(w)?.[1] ?? '';
  assert.deepEqual([...on.matchAll(/^  ([a-z_]+):/gm)].map((match) => match[1]), ['workflow_dispatch'], 'dispatch only until the founder records the branch-list source at G3');
  assert.doesNotMatch(w, /^\s+(?:schedule|push|pull_request):/m);
  assert.deepEqual(
    permissionBlocksOf(w).map(({ indent, inline, body }) => ({ indent, inline, body })),
    [{ indent: 0, inline: '', body: ['contents: read'] }],
  );
  assert.doesNotMatch(w, /\bsecrets\.|github\.token|PLANETSCALE_|PSCALE_/, 'no secret or token until the branch-list source is recorded at G3');
  const job = jobBlock(w, 'age');
  assert.match(job, /^\s+runs-on:\s*depot-ubuntu-24\.04\s*$/m);
  assert.match(job, /^\s+timeout-minutes:\s*5\s*$/m);
  const uses = [...w.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map((match) => match[1]);
  assert.deepEqual(uses.map((ref) => ref.split('@')[0]).sort(), ['actions/checkout', 'actions/setup-node']);
  assert.match(w, /persist-credentials:\s*false/);
  assert.match(w, /package-manager-cache:\s*false/);
  assert.doesNotMatch(w, /\bnpm (?:ci|install|run|exec)\b|\bnpx\b|upload-artifact|actions\/cache|continue-on-error/);
  const steps = workflowSteps(raw);
  assert.deepEqual(steps.map((s) => s.name), ['Hidden code (before anything executes)', 'Check rehearsal branch ages']);
  assert.match(steps[0].text, /^\s+run:\s*node scripts\/check-hidden-code\.mjs\s*$/m);
  const check = /^\s+run:\s*(node scripts\/migration\/rehearsal-branch-age\.mjs --live)\s*$/m.exec(steps[1].text);
  assert.ok(check, 'the check step runs the evaluator with --live and does not fetch');
  assert.doesNotMatch(steps[1].text, /^\s+if:/m);

  // The check step as written refuses, so no run reports an unchecked PASS.
  const result = spawnSync(process.execPath, check[1].split(' ').slice(1), { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(result.status, 4, result.stdout + result.stderr);
  assert.match(result.stderr, /PlanetScale branch-list API is UNVERIFIED \(G3 \/ spike S5\); no request was made/);
  assert.equal(result.stdout, '');

  // The evaluator's unit tests run in the migration scripts suite.
  assert.ok(exists('scripts/migration/test/rehearsal-branch-age.test.mjs'));
  assert.equal(JSON.parse(read('package.json')).scripts['test:migration-scripts'], 'node --test scripts/migration/test/*.test.mjs');
  assert.match(
    read(DEPOT_WORKFLOWS_README),
    /^\| `rehearsal-branch-age\.yml` \| manual; scheduled live run waits until the founder records the branch-list source at G3 \| [^|\n]+\| none \|$/m,
    'the workflows README must list the age check, its trigger and that it has no secrets',
  );
});

test('PR body lint runs in its own lean, secret-free Depot workflow on PR body events', () => {
  // #3009 / #3103: GitHub closing keywords (including negated forms) and
  // do-not-merge prose must fail the PR check so automerge stays red. The
  // event payload already carries body + labels — no API token, no npm.
  const raw = read(PR_BODY);
  const w = stripComments(raw);
  assert.match(w, /^name: PR Body$/m);
  const on = /^on:[ \t]*\n((?:[ \t]*\n|[ \t]+\S.*\n)*)/m.exec(w)?.[1] ?? '';
  assert.deepEqual(
    [...on.matchAll(/^  ([a-z_]+):/gm)].map((match) => match[1]),
    ['pull_request'],
    'pr-body triggers on pull_request only',
  );
  assert.match(
    on,
    /types:\s*\[opened,\s*edited,\s*synchronize,\s*reopened\]/,
    'pr-body must re-check when the body is edited',
  );
  assert.match(on, /branches:\s*\[main\]/);
  assert.doesNotMatch(w, /^\s+(?:schedule|push|workflow_dispatch):/m);

  assert.deepEqual(
    permissionBlocksOf(w).map(({ indent, inline, body }) => ({ indent, inline, body })),
    [{ indent: 0, inline: '', body: ['contents: read'] }],
    'pr-body is contents: read only — body and labels come from the event payload',
  );
  assert.doesNotMatch(w, /\bsecrets\.|github\.token|GH_TOKEN|pull-requests:/);

  const job = jobBlock(w, 'lint');
  assert.match(job, /^\s+runs-on:\s*depot-ubuntu-24\.04\s*$/m);
  assert.match(job, /^\s+timeout-minutes:\s*5\s*$/m);

  const uses = [...w.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map((match) => match[1]);
  assert.deepEqual(
    uses.map((ref) => ref.split('@')[0]).sort(),
    ['actions/checkout', 'actions/setup-node'],
  );
  for (const ref of uses) {
    assert.match(ref, /^actions\/(?:checkout|setup-node)@[0-9a-f]{40}$/, `${ref} must be pinned by SHA`);
  }
  assert.match(w, /persist-credentials:\s*false/);
  assert.match(w, /package-manager-cache:\s*false/);
  assert.doesNotMatch(
    w,
    /\bnpm (?:ci|install|run|exec)\b|\bnpx\b|upload-artifact|actions\/cache|continue-on-error/,
  );

  const steps = workflowSteps(raw);
  assert.deepEqual(steps.map((s) => s.name), [
    'Hidden code (before anything executes)',
    'Lint PR body',
  ]);
  assert.match(steps[0].text, /^\s+run:\s*node scripts\/check-hidden-code\.mjs\s*$/m);
  assert.match(steps[1].text, /^\s+run:\s*node scripts\/check-pr-body\.mjs\s*$/m);

  assert.ok(exists('scripts/check-pr-body.mjs'));
  assert.ok(exists('scripts/check-pr-body.test.mjs'));
  const manifest = JSON.parse(read('package.json'));
  assert.equal(manifest.scripts['test:pr-body'], 'node --test scripts/check-pr-body.test.mjs');
  assert.match(
    manifest.scripts['test:delivery-scripts'],
    /(?:^|\s)scripts\/check-pr-body\.test\.mjs(?:\s|$)/,
    'test:delivery-scripts must run the PR body unit tests',
  );
  assert.match(
    read(DEPOT_WORKFLOWS_README),
    /^\| `pr-body\.yml` \| PR → `main` \(opened, edited, synchronize, reopened\) \| [^|\n]+\| none \|$/m,
    'the workflows README must list pr-body, its trigger and that it has no secrets',
  );
});

// The one publish path for the migration images (#3042 B3, #3020): a founder
// dispatch from main with a bake target and a 40-hex main SHA. The image is
// pushed by digest only, Trivy scans that exact digest, and only then is it
// tagged; Railway is never touched. The pg-backup producer is not a target
// until the founder picks "image by digest" for #3023 S6
// (scripts/pg-backup/producer-image.test.mjs pins that only its round trip
// builds it).
const MIGRATION_PUBLISH_TARGETS = {
  'sync-bridge': 'gogocash-sync-bridge',
  'ops-run': 'gogocash-ops-run',
  'migration-loader': 'gogocash-migration-loader',
  // The compare service image (#3017 K8).
  'migration-compare': 'gogocash-migration-compare',
};
const MIGRATION_PUBLISH_VERIFY_STEPS = [
  'Guard the dispatch inputs',
  'Check out the main tip with full history',
  'Set up Node',
  'Prove the SHA is a main commit',
  'Hidden code (before anything executes)',
  'Verify lane commit provenance',
];
const MIGRATION_PUBLISH_STEPS = [
  'Check out the SHA',
  'Prove the checkout is the SHA',
  "Read main's Trivy policy",
  'Set up Node',
  'Resolve the image repository',
  'Set up Depot',
  'Require GHCR_TOKEN for Depot CI',
  'Login to GHCR',
  'Refuse a SHA already published for this image',
  'Install Trivy',
  'Warm Trivy vulnerability database',
  'Bake and push by digest (no tag)',
  'Resolve the pushed digest and its attestations',
  'Scan the exact digest (HIGH/CRITICAL block)',
  'Tag the scanned digest',
  'Print the digest to the step summary',
  'Logout from GHCR',
];
/** One job's raw text, from its key to the next job key or the end. */
const rawJob = (raw, job) => {
  const start = raw.indexOf(`\n  ${job}:\n`);
  assert.notEqual(start, -1, `missing job: ${job}`);
  const rest = raw.slice(start + 1);
  const next = rest.slice(1).search(/^ {2}[a-zA-Z0-9_-]+:\s*$/m);
  return next === -1 ? rest : rest.slice(0, next + 1);
};
/** The permissions blocks of a workflow, in order, each with its sorted entries. */
const permissionBlocksOf = (source) => {
  const lines = source.split('\n');
  const blocks = [];
  lines.forEach((line, index) => {
    const head = /^(\s*)permissions:(.*)$/.exec(line);
    if (!head) return;
    const body = [];
    for (const next of lines.slice(index + 1)) {
      if (next.trim() === '') continue;
      if (next.length - next.trimStart().length <= head[1].length) break;
      body.push(next.trim());
    }
    blocks.push({ indent: head[1].length, inline: head[2].trim(), body: body.sort() });
  });
  return blocks;
};
/**
 * A directory with a fake `docker` on PATH that answers from FAKE_* variables
 * and logs its argv, and a fake `git` whose `rev-parse HEAD` answers FAKE_HEAD.
 * A missing tag answers as buildx does (`ERROR: <ref>: not found`);
 * FAKE_INSPECT_ERROR replaces that answer with any other inspect failure.
 */
function fakeDockerSandbox() {
  const root = mkdtempSync(join(tmpdir(), 'migration-publish-docker-'));
  mkdirSync(join(root, 'bin'));
  writeFileSync(
    join(root, 'bin', 'docker'),
    [
      '#!/usr/bin/env bash',
      'printf "%s\\n" "$*" >> "$FAKE_DOCKER_LOG"',
      'case "$*" in',
      '  "buildx imagetools create "*) touch "$FAKE_STATE/created"; exit 0 ;;',
      '  *"{{json .SBOM}}"*) printf "%s" "$FAKE_SBOM"; exit 0 ;;',
      '  *"{{json .Provenance}}"*) printf "%s" "$FAKE_PROVENANCE"; exit 0 ;;',
      'esac',
      'ref="$4"',
      'case "$ref" in',
      '  *@sha256:*) printf \'{"digest":"%s"}\' "$FAKE_SERVED_DIGEST" ;;',
      '  *)',
      '    if [ -e "$FAKE_STATE/created" ]; then printf \'{"digest":"%s"}\' "$FAKE_PROMOTED_DIGEST"',
      '    elif [ "${FAKE_TAG_EXISTS:-0}" = "1" ]; then printf \'{"digest":"%s"}\' "$FAKE_PROMOTED_DIGEST"',
      '    elif [ -n "${FAKE_INSPECT_ERROR:-}" ]; then printf "%s\\n" "$FAKE_INSPECT_ERROR" >&2; exit 1',
      '    else echo "ERROR: ${ref}: not found" >&2; exit 1',
      '    fi',
      '    ;;',
      'esac',
      '',
    ].join('\n'),
  );
  chmodSync(join(root, 'bin', 'docker'), 0o755);
  writeFileSync(
    join(root, 'bin', 'git'),
    ['#!/usr/bin/env bash', 'if [ "$*" = "rev-parse HEAD" ]; then printf "%s\\n" "$FAKE_HEAD"; exit 0; fi', 'exit 1', ''].join('\n'),
  );
  chmodSync(join(root, 'bin', 'git'), 0o755);
  mkdirSync(join(root, 'state'));
  const digest = `sha256:${'d'.repeat(64)}`;
  const env = {
    PATH: `${join(root, 'bin')}:${process.env.PATH ?? ''}`,
    FAKE_DOCKER_LOG: join(root, 'docker.log'),
    FAKE_STATE: join(root, 'state'),
    FAKE_SERVED_DIGEST: digest,
    FAKE_PROMOTED_DIGEST: digest,
    FAKE_SBOM: '{"SPDX":{"spdxVersion":"SPDX-2.3"}}',
    FAKE_PROVENANCE: '{"SLSA":{"buildType":"https://mobyproject.org/buildkit@v1"}}',
    GITHUB_ENV: join(root, 'github-env'),
    GITHUB_OUTPUT: join(root, 'github-output'),
    GITHUB_STEP_SUMMARY: join(root, 'summary'),
    PUBLISH_REGISTRY: 'ghcr.io/mygogocash',
    PUBLISH_TARGET: 'sync-bridge',
    PUBLISH_SHA: 'a'.repeat(40),
    FAKE_HEAD: 'a'.repeat(40),
    IMAGE_REPO: 'ghcr.io/mygogocash/gogocash-sync-bridge',
    IMAGE_DIGEST: digest,
  };
  const run = (script, extra = {}) => {
    for (const file of [env.GITHUB_ENV, env.GITHUB_OUTPUT, env.GITHUB_STEP_SUMMARY, env.FAKE_DOCKER_LOG]) writeFileSync(file, '');
    rmSync(join(env.FAKE_STATE, 'created'), { force: true });
    const result = spawnSync('bash', ['-c', script], { cwd: root, encoding: 'utf8', env: { ...env, ...extra } });
    const out = (file) => readFileSync(file, 'utf8');
    return { ...result, githubEnv: out(env.GITHUB_ENV), output: out(env.GITHUB_OUTPUT), summary: out(env.GITHUB_STEP_SUMMARY), docker: out(env.FAKE_DOCKER_LOG) };
  };
  return { root, env, digest, run };
}
// Preloaded with --import, this replaces fetch for the provenance step's two
// node runs: every commit is GitHub-verified on main unless FAKE_UNVERIFIED
// names its ref, FAKE_MISSING refs answer 404, and each request path is
// logged to FAKE_FETCH_LOG. No request leaves the machine.
const PROVENANCE_FETCH_STUB = `import { appendFileSync } from 'node:fs';
const listed = (name) => new Set((process.env[name] ?? '').split(',').filter(Boolean));
const answer = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
globalThis.fetch = async (url) => {
  const { pathname, search } = new URL(url);
  appendFileSync(process.env.FAKE_FETCH_LOG, pathname + search + '\\n');
  const commit = /\\/commits\\/([^/]+)$/.exec(pathname);
  if (commit) {
    const ref = decodeURIComponent(commit[1]);
    if (listed('FAKE_MISSING').has(ref)) return answer({ message: 'Not Found' }, 404);
    const verified = !listed('FAKE_UNVERIFIED').has(ref);
    return answer({
      sha: /^[0-9a-f]{40}$/.test(ref) ? ref : 'c'.repeat(40),
      commit: { verification: { verified, reason: verified ? 'valid' : 'unsigned' }, committer: { name: 'Synthetic', email: 'synthetic@example.invalid' } },
      parents: [],
    });
  }
  if (pathname.includes('/compare/')) return answer({ status: 'identical', total_commits: 0, commits: [] });
  if (pathname.endsWith('/activity')) return answer([]);
  return answer({ message: 'unexpected request' }, 404);
};
`;

test('migration images publish only from a founder dispatch on main, never on a push, PR or schedule (#3042, #3020)', () => {
  const raw = read(MIGRATION_IMAGE_PUBLISH);
  const w = stripComments(raw);
  assert.match(w, /^name: Migration Image Publish$/m);
  const on = /^on:[ \t]*\n((?:[ \t]*\n|[ \t]+\S.*\n)*)/m.exec(w)?.[1] ?? '';
  assert.deepEqual([...on.matchAll(/^ {2}([a-z_]+):/gm)].map((match) => match[1]), ['workflow_dispatch'], 'the only trigger is a manual dispatch');
  assert.doesNotMatch(
    w,
    /^\s+(?:schedule|push|pull_request|pull_request_target|workflow_run|workflow_call|repository_dispatch):/m,
    'publishing is Gate-2: no push, PR, schedule or chained trigger',
  );
  // Two inputs: a target from the fixed list, and the SHA.
  assert.deepEqual([...on.matchAll(/^ {6}([a-z_]+):\s*$/gm)].map((match) => match[1]), ['target', 'sha']);
  const input = (name) => new RegExp(`^ {6}${name}:\\n((?: {8}.*\\n)+)`, 'm').exec(on)?.[1] ?? '';
  assert.match(input('target'), /^ {8}required: true$/m);
  assert.match(input('target'), /^ {8}type: choice$/m);
  assert.deepEqual([...input('target').matchAll(/^ {10}- (\S+)$/gm)].map((match) => match[1]), Object.keys(MIGRATION_PUBLISH_TARGETS));
  assert.match(input('sha'), /^ {8}required: true$/m);
  assert.match(input('sha'), /^ {8}type: string$/m);

  // Top-level and verify read the repository only; publish alone mints the
  // Depot OIDC token and holds packages: write.
  assert.deepEqual(
    [...w.slice(w.search(/^jobs:/m)).matchAll(/^ {2}([a-zA-Z0-9_-]+):\s*$/gm)].map((match) => match[1]),
    ['verify', 'publish'],
  );
  const top = permissionBlocksOf(w.slice(0, w.search(/^jobs:/m)));
  assert.deepEqual(top.map((block) => [block.indent, block.inline, block.body]), [[0, '', ['contents: read']]]);
  const verify = permissionBlocksOf(stripComments(rawJob(raw, 'verify')));
  assert.deepEqual(verify.map((block) => [block.indent, block.inline, block.body]), [[4, '', ['contents: read']]]);
  const publish = permissionBlocksOf(stripComments(rawJob(raw, 'publish')));
  assert.deepEqual(
    publish.map((block) => [block.indent, block.inline, block.body]),
    [[4, '', ['contents: read', 'id-token: write', 'packages: write']]],
  );
  assert.equal((w.match(/packages:\s*write/g) ?? []).length, 1, 'packages: write appears on the publish job only');
  assert.doesNotMatch(w, /write-all|permissions:\s*\{/, 'no blanket permissions');

  // verify has no job-level if:, so a dispatch from another branch reaches
  // its guard and fails with an annotated error instead of a silent skip;
  // publish skips any ref but main and runs only after verify passed.
  const verifyJob = jobBlock(w, 'verify');
  const publishJob = jobBlock(w, 'publish');
  assert.doesNotMatch(verifyJob, /^ {4}if:/m, 'verify must run, so its guard annotates a dispatch from another branch');
  assert.match(publishJob, /^ {4}if: github\.ref == 'refs\/heads\/main'$/m);
  assert.match(publishJob, /^ {4}needs: verify$/m);
  assert.match(verifyJob, /^ {4}runs-on: depot-ubuntu-24\.04$/m);
  assert.match(verifyJob, /^ {4}timeout-minutes: 10$/m);
  assert.match(publishJob, /^ {4}runs-on: depot-ubuntu-24\.04-4$/m);
  assert.match(publishJob, /^ {4}timeout-minutes: 45$/m);
  // At most one run per target is in progress, and it is never cancelled; a
  // newer dispatch replaces one still pending.
  assert.match(
    w,
    /^concurrency:\n {2}group: migration-image-publish-\$\{\{ inputs\.target \}\}\n {2}cancel-in-progress: false$/m,
    'one run in progress per target, never cancelled (a newer dispatch replaces a pending one)',
  );

  // The actions images.yml already runs, at the same pins.
  const images = read(IMAGES);
  const pinOf = (body, action) => new RegExp(`uses:\\s*${escapeRegExp(action)}@([0-9a-f]{40})`).exec(body)?.[1];
  const uses = [...w.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map((match) => match[1]);
  assert.deepEqual(
    [...new Set(uses.map((ref) => ref.split('@')[0]))].sort(),
    ['actions/checkout', 'actions/setup-node', 'depot/bake-action', 'depot/setup-action', 'docker/login-action'],
  );
  for (const ref of uses) {
    const [action, pin] = ref.split('@');
    assert.equal(pin, pinOf(images, action), `${action} must use the pin images.yml uses`);
  }
  const chunks = w.slice(w.search(/^jobs:/m)).split(/^ {6}- /m).slice(1);
  const usingAction = (action) => chunks.filter((step) => new RegExp(`^\\s*uses:\\s*${escapeRegExp(action)}@`, 'm').test(step));
  assert.equal(usingAction('actions/checkout').length, 2);
  for (const step of usingAction('actions/checkout')) assert.match(step, /^\s+persist-credentials:\s*false\s*$/m, 'no checkout keeps a token');
  for (const step of usingAction('actions/setup-node')) {
    assert.match(step, /^\s+node-version:\s*"26\.5\.1"\s*$/m);
    assert.match(step, /^\s+package-manager-cache:\s*false\s*$/m);
  }
  assert.doesNotMatch(w, /^\s*-\s*\{/m, 'flow-style steps would hide uses: from these checks');
  assert.doesNotMatch(w, /["']uses["']\s*:/, 'quoted uses: keys would hide actions from these checks');
  assert.doesNotMatch(w, /upload-artifact|actions\/cache/, 'no artifact or cache');
  assert.doesNotMatch(w, /continue-on-error/, 'no step may be advisory');
  assert.doesNotMatch(w, /\bnpm (?:ci|install|run|exec)\b|\bnpx\b/, 'the runner installs nothing from npm');

  // Expressions reach shells through env only; elsewhere they feed the
  // concurrency group, a checkout ref or an action input.
  for (const line of w.split('\n').filter((l) => l.includes('${{'))) {
    assert.match(
      line,
      /^\s*(?:-\s+)?(?:[A-Z][A-Z0-9_]*|group|ref|targets|username|password):\s|^ {12}\$\{\{ steps\.image\.outputs\.target \}\}\.(?:tags|output)=/,
      `a workflow expression may only feed env, the group, a checkout ref or an action input: ${line.trim()}`,
    );
  }

  // ci.yml and pre-push never publish.
  for (const file of [CI, PRE_PUSH, IMAGES, DOCKER_CACHE]) {
    assert.ok(!read(file).includes('migration-image-publish'), `${file} must not run the migration publish`);
  }
  assert.match(
    read(DEPOT_WORKFLOWS_README),
    /^\| `migration-image-publish\.yml` \| manual \(main only\)[^|\n]*\| [^|\n]+\| `GHCR_TOKEN`[^|\n]*\|$/m,
    'the workflows README must list the publish workflow, its trigger and GHCR_TOKEN',
  );
});

test('the publish proves the SHA is a main commit and runs the hidden-code and provenance gates before any build, with no secret (#3042)', () => {
  const raw = read(MIGRATION_IMAGE_PUBLISH);
  const verify = rawJob(raw, 'verify');
  const steps = workflowSteps(verify);
  assert.deepEqual(steps.map((s) => s.name), MIGRATION_PUBLISH_VERIFY_STEPS, 'the verify steps run in this order, with nothing in between');
  const step = (name) => steps.find((s) => s.name === name).text;
  assert.doesNotMatch(stripComments(verify), /\bsecrets\./, 'the verify job receives no secret');
  assert.match(verify, /^ {6}PUBLISH_TARGET: \$\{\{ inputs\.target \}\}$/m);
  assert.match(verify, /^ {6}PUBLISH_SHA: \$\{\{ inputs\.sha \}\}$/m);

  // The gates run from main's tip, the code this workflow trusts, with every
  // branch fetched so the SHA can be proven against main's history.
  const checkout = step('Check out the main tip with full history');
  assert.match(checkout, /^ {8}uses: actions\/checkout@[0-9a-f]{40} # v[0-9.]+$/m);
  assert.match(checkout, /^ {10}ref: \$\{\{ github\.sha \}\}$/m);
  assert.match(checkout, /^ {10}fetch-depth: 0$/m);
  assert.match(checkout, /^ {10}persist-credentials: false$/m);

  // npm run check:hidden-code and check:provenance, run with node directly:
  // the scan covers main's tree and the SHA's tree, read from the object
  // store, and the provenance audit always runs as a dispatch audit.
  const manifest = JSON.parse(read('package.json'));
  assert.equal(manifest.scripts['check:hidden-code'], 'node scripts/check-hidden-code.mjs');
  assert.equal(manifest.scripts['check:provenance'], 'node scripts/check-commit-provenance.mjs');
  assert.deepEqual(
    stripComments(censusStepScript(verify, 'Hidden code (before anything executes)')).split('\n').map((l) => l.trim()).filter(Boolean),
    ['set -euo pipefail', 'node scripts/check-hidden-code.mjs', 'node scripts/check-hidden-code.mjs --ref "$PUBLISH_SHA"'],
  );
  const provenance = step('Verify lane commit provenance');
  assert.match(provenance, /^ {10}GH_TOKEN: \$\{\{ github\.token \}\}$/m);
  assert.match(provenance, /^ {10}PROVENANCE_EVENT: workflow_dispatch$/m);
  assert.equal((stripComments(raw).match(/github\.token/g) ?? []).length, 1, 'the workflow token reaches the provenance step only');

  // The lane audit checks the lane tips and recorded force pushes, never the
  // dispatched SHA, and the push-time audit cannot stop a push, so the step
  // also requires GitHub's verification of that exact commit (#2785: the
  // forged commits on main's first-parent chain were unsigned). Run as
  // written against a stubbed GitHub API.
  const provenanceScript = censusStepScript(verify, 'Verify lane commit provenance');
  assert.deepEqual(stripComments(provenanceScript).split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 3), [
    'set -euo pipefail',
    'node scripts/check-commit-provenance.mjs',
    "node --input-type=module -e '",
  ]);
  assert.match(provenanceScript, /^ {2}import \{ githubApi \} from "\.\/scripts\/check-commit-provenance\.mjs";$/m);
  const stubDir = mkdtempSync(join(tmpdir(), 'migration-publish-provenance-'));
  try {
    const stub = join(stubDir, 'fetch-stub.mjs');
    writeFileSync(stub, PROVENANCE_FETCH_STUB);
    const fetchLog = join(stubDir, 'fetch.log');
    const sha = 'b'.repeat(40);
    const runProvenance = (extra = {}) => {
      writeFileSync(fetchLog, '');
      const result = spawnSync('bash', ['-c', provenanceScript], {
        cwd: repoRoot,
        encoding: 'utf8',
        timeout: 60_000,
        env: {
          PATH: process.env.PATH ?? '',
          NODE_OPTIONS: `--import=${pathToFileURL(stub).href}`,
          FAKE_FETCH_LOG: fetchLog,
          GITHUB_REPOSITORY: 'synthetic/repository',
          GH_TOKEN: 'synthetic-token',
          PROVENANCE_EVENT: 'workflow_dispatch',
          PUBLISH_SHA: sha,
          ...extra,
        },
      });
      return { ...result, requests: readFileSync(fetchLog, 'utf8').split('\n').filter(Boolean) };
    };
    const commitPath = (ref) => `/repos/synthetic/repository/commits/${ref}`;
    const clean = runProvenance();
    assert.equal(clean.status, 0, clean.stdout + clean.stderr);
    assert.ok(clean.requests.includes(commitPath('main')), 'the lane audit still runs');
    assert.equal(clean.requests.at(-1), commitPath(sha), 'the dispatched SHA itself is checked, after the lane audit');

    const forged = runProvenance({ FAKE_UNVERIFIED: sha });
    assert.equal(forged.status, 1, 'a main commit GitHub has not verified is refused (#2785)');
    assert.match(forged.stdout, new RegExp(`^::error::${sha} is not a GitHub-verified commit \\(unsigned\\)`, 'm'));

    const unreadable = runProvenance({ FAKE_MISSING: sha });
    assert.equal(unreadable.status, 2, 'a verification GitHub cannot answer fails closed');
    assert.match(unreadable.stdout, /^::error::Could not read the GitHub verification of /m);

    const lane = runProvenance({ FAKE_UNVERIFIED: 'main' });
    assert.equal(lane.status, 1, 'a lane violation still fails the step');
    assert.ok(!lane.requests.includes(commitPath(sha)), 'the lane audit runs first and stops the step');
  } finally {
    rmSync(stubDir, { recursive: true, force: true });
  }

  // The guard, run as written.
  const guard = censusStepScript(verify, 'Guard the dispatch inputs');
  const runGuard = (env) =>
    spawnSync('bash', ['-c', guard], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', GITHUB_REF: 'refs/heads/main', PUBLISH_TARGET: 'sync-bridge', PUBLISH_SHA: 'a'.repeat(40), ...env },
    });
  for (const target of Object.keys(MIGRATION_PUBLISH_TARGETS)) {
    const result = runGuard({ PUBLISH_TARGET: target });
    assert.equal(result.status, 0, `the guard accepts ${target}: ${result.stdout}${result.stderr}`);
  }
  for (const [env, why] of [
    [{ GITHUB_REF: 'refs/heads/feature' }, 'a dispatch from another branch'],
    [{ PUBLISH_TARGET: 'api' }, 'a target outside the list'],
    [{ PUBLISH_TARGET: 'pg-backup' }, 'the pg-backup producer, until #3023 S6 picks image by digest'],
    [{ PUBLISH_TARGET: 'sync-bridge\nops-run' }, 'a multi-line target'],
    [{ PUBLISH_SHA: 'a'.repeat(39) }, 'a short SHA'],
    [{ PUBLISH_SHA: 'A'.repeat(40) }, 'an upper-case SHA'],
    [{ PUBLISH_SHA: `${'a'.repeat(40)}\n${'b'.repeat(40)}` }, 'a multi-line SHA'],
    [{ PUBLISH_SHA: 'main' }, 'a ref name'],
  ]) {
    const result = runGuard(env);
    assert.equal(result.status, 1, `the guard must refuse ${why}`);
    assert.match(result.stdout, /^::error::/m, `the refusal of ${why} is an annotated error`);
  }

  // The main proof, run against a synthetic repository: a SHA main pointed
  // at passes; a merged branch's own commit and an unknown SHA do not; the
  // loader also needs main's ledger.
  const prove = censusStepScript(verify, 'Prove the SHA is a main commit');
  const root = mkdtempSync(join(tmpdir(), 'migration-publish-main-'));
  const runner = mkdtempSync(join(tmpdir(), 'migration-publish-runner-'));
  const env = {
    PATH: process.env.PATH ?? '',
    HOME: runner,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Synthetic',
    GIT_AUTHOR_EMAIL: 'synthetic@example.invalid',
    GIT_COMMITTER_NAME: 'Synthetic',
    GIT_COMMITTER_EMAIL: 'synthetic@example.invalid',
  };
  try {
    const git = (...args) => {
      const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', env });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    const commit = (file, message) => {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), `${message}\n`);
      git('add', file);
      git('commit', '--quiet', '--no-gpg-sign', '-m', message);
      return git('rev-parse', 'HEAD');
    };
    git('init', '--quiet', '--initial-branch=main');
    const base = commit('docs/migration/ledger/README.md', 'base');
    git('checkout', '--quiet', '-b', 'side');
    const side = commit('side.txt', 'side');
    git('checkout', '--quiet', 'main');
    git('merge', '--quiet', '--no-ff', '--no-gpg-sign', '-m', 'merge side', 'side');
    const merge = git('rev-parse', 'HEAD');
    const ledger = commit('docs/migration/ledger/entries/synthetic.md', 'ledger entry');
    const after = commit('other.txt', 'after the ledger entry');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const run = (target, sha) =>
      spawnSync('bash', ['-c', prove], { cwd: root, encoding: 'utf8', env: { ...env, RUNNER_TEMP: runner, PUBLISH_TARGET: target, PUBLISH_SHA: sha } });
    for (const sha of [base, merge, ledger, after]) {
      const result = run('sync-bridge', sha);
      assert.equal(result.status, 0, `a commit main pointed at passes: ${result.stdout}${result.stderr}`);
    }
    for (const [sha, why] of [
      [side, 'a merged branch commit main never pointed at'],
      ['f'.repeat(40), 'a SHA the repository does not have'],
    ]) {
      const result = run('sync-bridge', sha);
      assert.equal(result.status, 1, `the proof must refuse ${why}`);
      assert.match(result.stdout, /^::error::/m);
    }
    assert.equal(run('migration-loader', after).status, 0, 'the loader from a SHA whose ledger is main\'s');
    assert.equal(run('migration-loader', ledger).status, 0, 'the ledger entry itself is main\'s ledger');
    const stale = run('migration-loader', merge);
    assert.equal(stale.status, 1, 'the loader refuses a SHA whose ledger main has since changed');
    assert.match(stale.stdout, /^::error::The ledger changed on main after the SHA/m);
    assert.equal(run('ops-run', merge).status, 0, 'only the loader bakes the ledger');
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(runner, { recursive: true, force: true });
  }
});

test('the publish pushes by digest, scans that exact digest and only then tags it, never touching Railway (#3020, #3042)', () => {
  const raw = read(MIGRATION_IMAGE_PUBLISH);
  const w = stripComments(raw);
  const publish = rawJob(raw, 'publish');
  const steps = workflowSteps(publish);
  assert.deepEqual(steps.map((s) => s.name), MIGRATION_PUBLISH_STEPS, 'the publish steps run in this order, with nothing in between');
  const step = (name) => steps.find((s) => s.name === name).text;
  const script = (name) => stripComments(censusStepScript(publish, name));
  const at = (name) => MIGRATION_PUBLISH_STEPS.indexOf(name);

  // GHCR is the default registry, pending founder decision 3042-F1.
  assert.match(w, /^env:\n {2}PUBLISH_REGISTRY: ghcr\.io\/mygogocash$/m);
  for (const line of ['PUBLISH_TARGET: ${{ inputs.target }}', 'PUBLISH_SHA: ${{ inputs.sha }}', 'COMMIT_SHA: ${{ inputs.sha }}']) {
    assert.ok(publish.includes(`\n      ${line}\n`), `the publish job env sets ${line}`);
  }

  // The build context is the dispatched SHA, proven. Every branch is
  // fetched too, so main's scan policy can be read below.
  const checkout = step('Check out the SHA');
  assert.match(checkout, /^ {10}ref: \$\{\{ inputs\.sha \}\}$/m);
  assert.match(checkout, /^ {10}fetch-depth: 0$/m);
  assert.match(checkout, /^ {10}persist-credentials: false$/m);
  assert.match(script('Prove the checkout is the SHA'), /^if \[ "\$\(git rev-parse HEAD\)" != "\$PUBLISH_SHA" \]; then$/m);

  // The scan honours main's exception policy at the dispatched main tip (the
  // tree verify trusted), not the SHA's own copy, so an acceptance main has
  // revoked does not survive on an older SHA. The copy keeps the .yaml
  // suffix, which is how Trivy picks its YAML ignore-file parser.
  assert.match(step("Read main's Trivy policy"), /^ {10}MAIN_SHA: \$\{\{ github\.sha \}\}$/m);
  assert.deepEqual(script("Read main's Trivy policy").split('\n').map((l) => l.trim()).filter(Boolean), [
    'set -euo pipefail',
    'git show "${MAIN_SHA}:.trivyignore.yaml" > "$RUNNER_TEMP/trivyignore.yaml"',
  ]);
  {
    const root = mkdtempSync(join(tmpdir(), 'migration-publish-policy-'));
    const runner = mkdtempSync(join(tmpdir(), 'migration-publish-policy-runner-'));
    const env = {
      PATH: process.env.PATH ?? '',
      HOME: runner,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Synthetic',
      GIT_AUTHOR_EMAIL: 'synthetic@example.invalid',
      GIT_COMMITTER_NAME: 'Synthetic',
      GIT_COMMITTER_EMAIL: 'synthetic@example.invalid',
    };
    try {
      const git = (...args) => {
        const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', env });
        assert.equal(result.status, 0, result.stderr);
        return result.stdout.trim();
      };
      const commitPolicy = (body, message) => {
        writeFileSync(join(root, '.trivyignore.yaml'), body);
        git('add', '.trivyignore.yaml');
        git('commit', '--quiet', '--no-gpg-sign', '-m', message);
        return git('rev-parse', 'HEAD');
      };
      git('init', '--quiet', '--initial-branch=main');
      const old = commitPolicy('vulnerabilities:\n  - id: CVE-0000-0001\n', 'an acceptance');
      const tip = commitPolicy('vulnerabilities: []\n', 'the acceptance revoked');
      git('checkout', '--quiet', '--detach', old);
      const readPolicy = (mainSha) =>
        spawnSync('bash', ['-c', script("Read main's Trivy policy")], { cwd: root, encoding: 'utf8', env: { ...env, RUNNER_TEMP: runner, MAIN_SHA: mainSha } });
      const policy = readPolicy(tip);
      assert.equal(policy.status, 0, policy.stderr);
      assert.equal(readFileSync(join(runner, 'trivyignore.yaml'), 'utf8'), 'vulnerabilities: []\n', "the scan reads main's policy, not the checkout's");
      assert.notEqual(readPolicy('f'.repeat(40)).status, 0, 'a policy that cannot be read stops the publish');
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(runner, { recursive: true, force: true });
    }
  }

  // Every step before the logout runs unconditionally; the logout always.
  for (const s of steps.slice(0, -1)) assert.doesNotMatch(s.text, /^ {8}if:/m, `${s.name} must not be conditional`);
  assert.match(step('Logout from GHCR'), /^ {8}if: always\(\)$/m);

  // The secrets reach the GHCR guard and login only; nothing names Railway.
  assert.deepEqual(
    steps.filter((s) => /\bsecrets\./.test(stripComments(s.text))).map((s) => s.name),
    ['Require GHCR_TOKEN for Depot CI', 'Login to GHCR'],
  );
  assert.deepEqual([...new Set([...w.matchAll(/secrets\.([A-Z0-9_]+)/g)].map((match) => match[1]))].sort(), ['GHCR_TOKEN', 'GHCR_USERNAME']);
  assert.match(step('Login to GHCR'), /^ {10}password: \$\{\{ secrets\.GHCR_TOKEN \}\}$/m);
  assert.doesNotMatch(w, /GITHUB_TOKEN/, 'the workflow token never logs in to GHCR');
  assert.doesNotMatch(w, /railway/i, 'no Railway token, CLI, API or service name');

  // Trivy is images.yml's pinned build, installed and warmed before anything
  // is pushed, so a scanner outage leaves nothing behind.
  const images = read(IMAGES);
  for (const name of ['Install Trivy', 'Warm Trivy vulnerability database']) {
    assert.equal(script(name), stripComments(censusStepScript(images, name)), `${name} is images.yml's step, line for line`);
    assert.ok(at(name) < at('Bake and push by digest (no tag)'), `${name} runs before the bake`);
  }
  assert.ok(at('Refuse a SHA already published for this image') < at('Bake and push by digest (no tag)'));

  // The bake: COMMIT_SHA from the job env, one target, pushed by digest
  // only (tags is the bare repository, which the exporter takes as its
  // name), an SBOM and max provenance attached, and no push or save
  // shorthand (--push would push the target's own tags).
  const bake = step('Bake and push by digest (no tag)');
  assert.match(bake, /^ {8}id: bake$/m);
  assert.match(bake, /^ {8}uses: depot\/bake-action@[0-9a-f]{40} # v[0-9.]+$/m);
  const withLines = bake.slice(bake.indexOf('\n        with:\n') + '\n        with:\n'.length).split('\n').filter((line) => line.startsWith('          '));
  assert.deepEqual(
    withLines.filter((line) => /^ {10}\S/.test(line)).map((line) => line.trim()),
    [
      'project: 8jr212srbj',
      'files: docker-bake.hcl',
      'targets: ${{ steps.image.outputs.target }}',
      'sbom: true',
      'provenance: mode=max',
      'set: |',
    ],
  );
  assert.deepEqual(
    withLines.filter((line) => /^ {12}\S/.test(line)).map((line) => line.trim()),
    [
      '${{ steps.image.outputs.target }}.tags=${{ steps.image.outputs.repo }}',
      '${{ steps.image.outputs.target }}.output=type=image,push-by-digest=true,name-canonical=true,push=true',
    ],
  );

  // The target maps to its repository; anything else is refused.
  const sandbox = fakeDockerSandbox();
  try {
    // A checkout that is not the dispatched SHA stops the publish.
    const proveCheckout = script('Prove the checkout is the SHA');
    assert.equal(sandbox.run(proveCheckout).status, 0, 'the checkout is the SHA');
    const elsewhere = sandbox.run(proveCheckout, { FAKE_HEAD: 'b'.repeat(40) });
    assert.equal(elsewhere.status, 1, 'a checkout of another commit is refused');
    assert.match(elsewhere.stdout, /^::error::The checkout is not the dispatched SHA$/m);

    // No GHCR_TOKEN, no publish; a present one is never echoed.
    const requireToken = script('Require GHCR_TOKEN for Depot CI');
    for (const extra of [{ GHCR_TOKEN: '' }, {}]) {
      const missing = sandbox.run(requireToken, extra);
      assert.equal(missing.status, 1, 'an empty or unset GHCR_TOKEN is refused');
      assert.match(missing.stdout, /^::error::GHCR_TOKEN is required/m);
    }
    const present = sandbox.run(requireToken, { GHCR_TOKEN: 'synthetic-ghcr-marker' });
    assert.equal(present.status, 0, present.stderr);
    assert.doesNotMatch(present.stdout + present.stderr, /synthetic-ghcr-marker/, 'the token value is never printed');

    for (const [target, image] of Object.entries(MIGRATION_PUBLISH_TARGETS)) {
      const result = sandbox.run(script('Resolve the image repository'), { PUBLISH_TARGET: target });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.output, `repo=ghcr.io/mygogocash/${image}\ntarget=${target}\n`);
      assert.equal(result.githubEnv, `IMAGE_REPO=ghcr.io/mygogocash/${image}\n`);
    }
    assert.equal(sandbox.run(script('Resolve the image repository'), { PUBLISH_TARGET: 'pg-backup' }).status, 1);

    // A SHA already published for the image is refused before the build.
    // Only the registry's not-found answer counts as absent: an outage, a
    // rate limit or an auth error stops the run, so the tag check never
    // fails open.
    const refuse = script('Refuse a SHA already published for this image');
    assert.equal(sandbox.run(refuse).status, 0, 'an unpublished SHA proceeds');
    const taken = sandbox.run(refuse, { FAKE_TAG_EXISTS: '1' });
    assert.equal(taken.status, 1, 'a published tag is never moved');
    assert.match(taken.docker, new RegExp(`^buildx imagetools inspect ghcr\\.io/mygogocash/gogocash-sync-bridge:${'a'.repeat(40)}$`, 'm'));
    const tagRef = `ghcr.io/mygogocash/gogocash-sync-bridge:${'a'.repeat(40)}`;
    const absentAnswers = [`ERROR: ${tagRef}: MANIFEST_UNKNOWN: manifest unknown`];
    const unknownAnswers = [
      `ERROR: unexpected status from HEAD request to https://ghcr.io/v2/mygogocash/gogocash-sync-bridge/manifests/${'a'.repeat(40)}: 503 Service Unavailable`,
      'ERROR: failed to authorize: failed to fetch oauth token: unexpected status from GET request to https://ghcr.io/token: 401 Unauthorized',
      'ERROR: failed to authorize: failed to fetch anonymous token: unexpected status: 404 Not Found',
      'ERROR: toomanyrequests: retry-after: 1s',
    ];
    for (const answer of absentAnswers) {
      assert.equal(sandbox.run(refuse, { FAKE_INSPECT_ERROR: answer }).status, 0, `a not-found answer is absence: ${answer}`);
    }
    for (const answer of unknownAnswers) {
      const result = sandbox.run(refuse, { FAKE_INSPECT_ERROR: answer });
      assert.equal(result.status, 1, `an inspect failure that is not a not-found answer stops the publish: ${answer}`);
      assert.match(result.stdout, /^::error::Could not tell whether /m);
    }

    // The digest comes from the bake metadata, and the registry must serve
    // it with an SBOM and a provenance attestation.
    const resolveStep = step('Resolve the pushed digest and its attestations');
    assert.match(resolveStep, /^ {10}BAKE_METADATA: \$\{\{ steps\.bake\.outputs\.metadata \}\}$/m);
    const resolveScript = script('Resolve the pushed digest and its attestations');
    const metadata = (digest) => JSON.stringify({ 'sync-bridge': { 'containerimage.digest': digest }, 'depot.build': { buildID: 'synthetic' } });
    const ok = sandbox.run(resolveScript, { BAKE_METADATA: metadata(sandbox.digest), IMAGE_DIGEST: '' });
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.equal(ok.githubEnv, `IMAGE_DIGEST=${sandbox.digest}\n`);
    for (const call of ok.docker.trim().split('\n')) {
      assert.ok(call.startsWith(`buildx imagetools inspect ghcr.io/mygogocash/gogocash-sync-bridge@${sandbox.digest} --format `), `every check reads the exact digest: ${call}`);
    }
    for (const [extra, why] of [
      [{ BAKE_METADATA: '' }, 'no bake metadata'],
      [{ BAKE_METADATA: JSON.stringify({ 'ops-run': { 'containerimage.digest': sandbox.digest } }) }, 'metadata for another target'],
      [{ BAKE_METADATA: metadata('sha256:abc') }, 'a malformed digest'],
      [{ BAKE_METADATA: metadata(sandbox.digest), FAKE_SERVED_DIGEST: `sha256:${'e'.repeat(64)}` }, 'a registry that serves another digest'],
      [{ BAKE_METADATA: metadata(sandbox.digest), FAKE_SBOM: 'null' }, 'no SBOM attestation'],
      [{ BAKE_METADATA: metadata(sandbox.digest), FAKE_SBOM: '{}' }, 'an empty SBOM answer'],
      [{ BAKE_METADATA: metadata(sandbox.digest), FAKE_PROVENANCE: '' }, 'no provenance attestation'],
      [{ BAKE_METADATA: metadata(sandbox.digest), FAKE_PROVENANCE: '{"linux/amd64":{}}' }, 'a per-platform answer with no provenance'],
    ]) {
      const result = sandbox.run(resolveScript, { IMAGE_DIGEST: '', ...extra });
      assert.equal(result.status, 1, `the digest step must refuse ${why}`);
      assert.equal(result.githubEnv, '', `no digest is exported after ${why}`);
    }

    // The tag is added only to the scanned digest, never moves an existing
    // tag, and is proven to resolve to that digest.
    const tag = script('Tag the scanned digest');
    const tagged = sandbox.run(tag);
    assert.equal(tagged.status, 0, tagged.stdout + tagged.stderr);
    assert.match(
      tagged.docker,
      new RegExp(`^buildx imagetools create --tag ghcr\\.io/mygogocash/gogocash-sync-bridge:${'a'.repeat(40)} ghcr\\.io/mygogocash/gogocash-sync-bridge@${sandbox.digest}$`, 'm'),
    );
    const moved = sandbox.run(tag, { FAKE_TAG_EXISTS: '1' });
    assert.equal(moved.status, 1, 'a tag that appeared during the run is not moved');
    assert.doesNotMatch(moved.docker, /imagetools create/);
    for (const answer of absentAnswers) {
      assert.equal(sandbox.run(tag, { FAKE_INSPECT_ERROR: answer }).status, 0, `a not-found answer is absence: ${answer}`);
    }
    for (const answer of unknownAnswers) {
      const result = sandbox.run(tag, { FAKE_INSPECT_ERROR: answer });
      assert.equal(result.status, 1, `the re-check fails closed: ${answer}`);
      assert.match(result.stdout, /^::error::Could not tell whether /m);
      assert.doesNotMatch(result.docker, /imagetools create/, `no tag is created after: ${answer}`);
    }
    assert.equal(sandbox.run(tag, { FAKE_PROMOTED_DIGEST: `sha256:${'e'.repeat(64)}` }).status, 1, 'a tag that resolves elsewhere fails');

    // The digest, the image and the SHA go to the step summary.
    const summary = sandbox.run(script('Print the digest to the step summary'));
    assert.equal(summary.status, 0, summary.stderr);
    assert.ok(summary.summary.includes(`ghcr.io/mygogocash/gogocash-sync-bridge@${sandbox.digest}`), 'the summary prints the digest reference');
    assert.ok(summary.summary.includes('a'.repeat(40)), 'the summary names the source SHA');
  } finally {
    rmSync(sandbox.root, { recursive: true, force: true });
  }

  // The gate: one Trivy HIGH/CRITICAL scan of the exact digest, with the
  // shared exception policy, no --ignore-unfixed, before the only tag.
  assert.deepEqual(commandArgs(script('Scan the exact digest (HIGH/CRITICAL block)'), 'trivy image'), [
    '--severity',
    'CRITICAL,HIGH',
    '--exit-code',
    '1',
    '--cache-dir',
    '"$TRIVY_CACHE_DIR"',
    '--skip-db-update',
    '--ignorefile',
    '"$RUNNER_TEMP/trivyignore.yaml"',
    '"${IMAGE_REPO}@${IMAGE_DIGEST}"',
  ]);
  assert.doesNotMatch(w, /--ignore-unfixed/, 'unfixed HIGH/CRITICAL findings still block the publish');
  assert.equal((w.match(/\btrivy image --severity/g) ?? []).length, 1, 'one scan');
  assert.ok(at('Resolve the pushed digest and its attestations') < at('Scan the exact digest (HIGH/CRITICAL block)'));
  assert.ok(at('Scan the exact digest (HIGH/CRITICAL block)') < at('Tag the scanned digest'), 'the scan precedes the only tag');
  assert.equal((w.match(/imagetools create/g) ?? []).length, 1, 'only the tag step creates a tag');
  assert.equal((w.match(/--tag\b/g) ?? []).length, 1, 'only the tag step names a tag');
  assert.doesNotMatch(w, /docker (?:push|tag)\b|depot push|--push\b/, 'nothing else pushes or tags');

  // The targets stay in no group with no GHCR tag (only their Depot Registry
  // tag) in docker-bake.hcl; the publish supplies the repository, so a bare
  // `depot bake` publishes nothing (the per-target pins are above and in
  // loader-image.test.mjs).
  const bakeFile = read(DOCKER_BAKE);
  for (const target of Object.keys(MIGRATION_PUBLISH_TARGETS)) {
    const block = new RegExp(`^target "${escapeRegExp(target)}" \\{\\n([\\s\\S]*?)^\\}`, 'm').exec(bakeFile);
    assert.ok(block, `docker-bake.hcl declares target "${target}"`);
    assert.doesNotMatch(block[1], /ghcr|GHCR_PREFIX|PUBLISH_REGISTRY|output\s*=/i, `${target} has no GHCR tag or output of its own`);
  }
});

test('the capture-probe analyzers and report run in the delivery suite; the probes do not', () => {
  // The *.probe.mjs files need a replica set, so only the pure analyzers, the
  // harness guards and the value-free report contract run in CI and pre-push
  // (scripts/** already triggers both). The harness and report are the two
  // npm entry points.
  const manifest = JSON.parse(read('package.json'));
  const suite = manifest.scripts['test:delivery-scripts'];
  for (const file of ['analyze', 'harness', 'report']) {
    assert.match(
      suite,
      new RegExp(`(?:^|\\s)scripts/migration/capture-probes/${file}\\.test\\.mjs(?:\\s|$)`),
      `test:delivery-scripts must run ${file}.test.mjs`,
    );
  }
  assert.doesNotMatch(suite, /\.probe\.mjs/, 'the delivery suite must not run a probe');
  assert.equal(manifest.scripts['probes:capture'], 'node scripts/migration/capture-probes/harness.mjs');
  assert.equal(manifest.scripts['probes:report'], 'node scripts/migration/capture-probes/report.mjs');
});

test('every delivery-suite script triggers the delivery job in CI and pre-push', () => {
  // The enumerated filters drifted: 17 of the 27 targets in
  // `test:delivery-scripts` had no matching path, so editing the Android
  // signing fingerprint check, the Play production gate, or the OTA audience
  // guard skipped its own tests while the gate still reported green. Assert the
  // invariant instead of re-listing paths that will drift again.
  const manifest = JSON.parse(read('package.json'));
  // Every target, not only scripts/: a suite file that lives in a workspace
  // (apps/app/scripts/check-dappstore-apk.test.mjs, #2999) is outside the
  // scripts/** prefix and needs its own filter entries.
  const targets = manifest.scripts['test:delivery-scripts']
    .split(/\s+/)
    .filter((token) => token.endsWith('.test.mjs'));
  assert.ok(targets.length >= 20, 'expected the delivery suite to cover many scripts');
  assert.ok(
    targets.includes('apps/app/scripts/check-dappstore-apk.test.mjs'),
    'the dApp Store APK gate must stay in the delivery suite',
  );

  const ci = stripComments(read(CI));
  const deliveryFilterStart = ci.indexOf('\n            delivery:');
  const deliveryFilterEnd = ci.indexOf('\n            workflows:', deliveryFilterStart);
  const deliveryFilter = ci.slice(deliveryFilterStart, deliveryFilterEnd);
  const prePush = stripComments(read(PRE_PUSH));
  const prePushDeliveryStart = prePush.indexOf('\nDELIVERY_SCRIPTS=0');
  const prePushDeliveryEnd = prePush.indexOf('\n\nKNOWLEDGE=0', prePushDeliveryStart);
  const prePushDelivery = prePush.slice(prePushDeliveryStart, prePushDeliveryEnd);

  // A prefix rule is what makes this hold for every current and future target.
  assert.match(
    deliveryFilter,
    /^\s+- 'scripts\/\*\*'\s*$/m,
    'the Depot delivery filter must cover every script the suite runs',
  );
  assert.match(
    prePushDelivery,
    /^touched '\^scripts\/' && DELIVERY_SCRIPTS=1\s*$/m,
    'the pre-push delivery filter must cover every script the suite runs',
  );

  // And prove it actually covers each named target, not just that the rule exists.
  const ciPatterns = [...deliveryFilter.matchAll(/- '([^']+)'/g)].map((m) => m[1]);
  const prePushPatterns = [...prePushDelivery.matchAll(/touched '([^']+)'/g)].map((m) => m[1]);
  for (const target of targets) {
    const ciHit = ciPatterns.some(
      (pattern) => pattern === target || (pattern.endsWith('**') && target.startsWith(pattern.slice(0, -2))),
    );
    assert.ok(ciHit, `${target} must trigger the Depot delivery job`);
    const prePushHit = prePushPatterns.some((pattern) => new RegExp(pattern).test(target));
    assert.ok(prePushHit, `${target} must trigger the pre-push delivery gate`);
  }

  // Data a suite test reads, not only the test files: the dApp Store APK
  // gate's drift test parses the committed assetlinks files (#2999).
  for (const dataFile of [
    'apps/app/well-known/assetlinks.production.json',
    'apps/app/well-known/assetlinks.staging.json',
  ]) {
    assert.ok(
      ciPatterns.some((pattern) => pattern.endsWith('**') && dataFile.startsWith(pattern.slice(0, -2))),
      `${dataFile} must trigger the Depot delivery job`,
    );
    assert.ok(
      prePushPatterns.some((pattern) => new RegExp(pattern).test(dataFile)),
      `${dataFile} must trigger the pre-push delivery gate`,
    );
  }
});

test('every Wrangler config and workspace manifest triggers the Cloudflare config test in CI and pre-push (migration P1)', () => {
  // scripts/cloudflare-config.test.mjs reads these; an edit to one of them alone must run it,
  // or an exposing config or a direct-deploy script merges green.
  const filter = pathsFilterEntries('delivery');
  const triggers = prePushFlagTriggers('DELIVERY_SCRIPTS');
  const listed = spawnSync('git', ['ls-files', '--', '*wrangler*.json', '*wrangler*.jsonc', '*wrangler*.toml', 'apps/*/package.json', 'packages/*/package.json'], { cwd: repoRoot, encoding: 'utf8' }).stdout.split('\n');
  const inputs = listed.filter((p) => /(^|\/)wrangler[^/]*\.(json|jsonc|toml)$/.test(p) || /^(apps|packages)\/[^/]+\/package\.json$/.test(p));
  assert.ok(inputs.filter((p) => p.includes('wrangler')).length >= 7, 'expected the tracked Wrangler configs');
  const probes = [
    'wrangler.jsonc',
    'wrangler.toml',
    'apps/new-worker/wrangler.json',
    'package-lock.json',
    'infra/cloudflare/package.json',
    'infra/cloudflare/workers.json',
    'scripts/fixtures/cloudflare-config/negative-worker.jsonc',
    'packages/workers-kernel/test/hyperdrive-sql-roots.json',
    'docs/migration/ledger/entries/2026-10-14-example.md',
  ];
  const missing = [];
  for (const path of [...inputs, ...probes]) {
    if (!filter.some((glob) => pathFilterMatches(glob, path))) missing.push(`ci.yml delivery filter: ${path}`);
    if (!triggers.some((re) => re.test(path))) missing.push(`pre-push DELIVERY_SCRIPTS: ${path}`);
  }
  assert.deepEqual(missing, []);
});

test('the gateway re-runs when edge-kit changes, since its brakes import the sanitiser (migration P1 item 7)', () => {
  // infra/cloudflare/gateway/brakes.mjs imports packages/edge-kit's sanitiser, so an edit there
  // must run the delivery job and the DELIVERY_SCRIPTS lane, which run the gateway's tests.
  const filter = pathsFilterEntries('delivery');
  const triggers = prePushFlagTriggers('DELIVERY_SCRIPTS');
  const missing = [];
  for (const path of ['packages/edge-kit/src/redact.ts', 'packages/edge-kit/src/index.ts']) {
    if (!filter.some((glob) => pathFilterMatches(glob, path))) missing.push(`ci.yml delivery filter: ${path}`);
    if (!triggers.some((re) => re.test(path))) missing.push(`pre-push DELIVERY_SCRIPTS: ${path}`);
  }
  assert.deepEqual(missing, []);
});

test('the gateway maintenance, routing and edge client-IP tests re-run when what they read changes (P2 owner routing, P1 step 5)', () => {
  // Each gateway test reads these files, as text or as modules, so an edit to any of them must run
  // the delivery job and the DELIVERY_SCRIPTS lane. The three tests must stay in the delivery suite.
  const manifest = JSON.parse(read('package.json'));
  const suite = manifest.scripts['test:delivery-scripts'].split(/\s+/);
  const filter = pathsFilterEntries('delivery');
  const triggers = prePushFlagTriggers('DELIVERY_SCRIPTS');
  const reads = [
    'apps/api/src/common/maintenance.guard.ts',
    'apps/api/src/common/maintenance-mode.ts',
    'packages/contracts/src/maintenance.ts',
    'packages/workers-kernel/src/admin/maintenance.ts',
    'packages/admin-mcp/src/http.ts',
    'packages/api-contract/owners.json',
    'packages/api-contract/waves.json',
    'packages/api-contract/src/owner-workers.ts',
    'apps/api/src/auth/rate-limit.guard.ts',
    'apps/api/src/auth/__fixtures__/edge-client-ip.json',
  ];
  const missing = [];
  for (const path of reads) {
    if (!filter.some((glob) => pathFilterMatches(glob, path))) missing.push(`ci.yml delivery filter: ${path}`);
    if (!triggers.some((re) => re.test(path))) missing.push(`pre-push DELIVERY_SCRIPTS: ${path}`);
  }
  assert.deepEqual(missing, []);
  for (const file of ['maintenance', 'routing', 'edge-client-ip']) {
    assert.ok(suite.includes(`infra/cloudflare/gateway/${file}.test.mjs`), `${file}.test.mjs must stay in test:delivery-scripts`);
  }
});

test('the Hyperdrive SQL lint runs whenever a module it walks can change, in CI and pre-push (program §4, A1.9)', () => {
  // The lint's spec and roots file are read by this suite. Its seeds are the roots' sources, and
  // every module they import is walked, so a change to any of those must run the packages job.
  const lint = 'packages/workers-kernel/test';
  for (const path of [`${lint}/hyperdrive-sql.spec.ts`, `${lint}/support/hyperdrive-sql.ts`, `${lint}/hyperdrive-sql-roots.json`, `${lint}/fixtures/hyperdrive-sql-negative.ts.txt`]) {
    assert.ok(existsSync(join(repoRoot, path)), `${path} must exist`);
  }
  const roots = JSON.parse(read(`${lint}/hyperdrive-sql-roots.json`)).roots;
  assert.deepEqual(roots, [...roots].sort(), 'the lint roots must be sorted');
  for (const seed of ['apps/admin-api/src', 'apps/customer-api/src', 'packages/workers-kernel/src']) {
    assert.ok(roots.includes(seed), `${seed} must be a lint root`);
  }
  const missing = [];
  const packagesFilter = pathsFilterEntries('packages');
  const packagesTriggers = prePushFlagTriggers('PACKAGES');
  for (const path of [...roots.map((root) => `${root}/probe.ts`), 'packages/db/src/ddl/probe.ts']) {
    if (!packagesFilter.some((glob) => pathFilterMatches(glob, path))) missing.push(`ci.yml packages filter: ${path}`);
    if (!packagesTriggers.some((trigger) => trigger.test(path))) missing.push(`pre-push PACKAGES: ${path}`);
  }
  assert.ok(read(CI).includes('npm run test -w @gogocash/workers-kernel'), 'the packages job must run the kernel suite');
  const workflowsFilter = pathsFilterEntries('workflows');
  const workflowsTriggers = prePushFlagTriggers('CI_WORKFLOWS');
  for (const path of [`${lint}/hyperdrive-sql.spec.ts`, `${lint}/hyperdrive-sql-roots.json`]) {
    if (!workflowsFilter.some((glob) => pathFilterMatches(glob, path))) missing.push(`ci.yml workflows filter: ${path}`);
    if (!workflowsTriggers.some((trigger) => trigger.test(path))) missing.push(`pre-push CI_WORKFLOWS: ${path}`);
  }
  assert.deepEqual(missing, []);
});

test('the Cloudflare delivery tests stay registered in the delivery suite (migration P1)', () => {
  // approved-program P1 exit: `node --test scripts/cloudflare-config.test.mjs`. CI runs these only from this list.
  const suite = JSON.parse(read('package.json')).scripts['test:delivery-scripts'].split(/\s+/);
  for (const file of ['scripts/cloudflare-config.test.mjs', 'scripts/cloudflare-deployment-identity.test.mjs', 'scripts/cloudflare-rollback.test.mjs']) {
    assert.ok(suite.includes(file), `${file} must stay in test:delivery-scripts`);
  }
});

test('delivery source-map contract stays registered in the delivery suite', () => {
  const manifest = JSON.parse(read('package.json'));
  const ci = stripComments(read(CI));
  const deliveryFilterStart = ci.indexOf('\n            delivery:');
  const deliveryFilterEnd = ci.indexOf('\n            workflows:', deliveryFilterStart);
  const deliveryFilter = ci.slice(deliveryFilterStart, deliveryFilterEnd);
  const workflowFilterStart = ci.indexOf('\n            workflows:');
  const workflowFilterEnd = ci.indexOf('\n\n  api:', workflowFilterStart);
  const workflowFilter = ci.slice(workflowFilterStart, workflowFilterEnd);
  const prePush = stripComments(read(PRE_PUSH));
  const prePushDeliveryStart = prePush.indexOf('\nDELIVERY_SCRIPTS=0');
  const prePushDeliveryEnd = prePush.indexOf('\n\nKNOWLEDGE=0', prePushDeliveryStart);
  const prePushDelivery = prePush.slice(prePushDeliveryStart, prePushDeliveryEnd);

  assert.match(manifest.scripts['test:delivery-scripts'], /scripts\/posthog-web-sourcemaps\.test\.mjs/);
  for (const path of [
    'package.json',
    '.githooks/pre-push',
    '.depot/workflows/ci.yml',
    'scripts/posthog-web-sourcemaps.test.mjs',
    'apps/app/Dockerfile.web.railway',
    'apps/app/Dockerfile.web.depot',
    'docker-bake.hcl',
    '.depot/workflows/images.yml',
    'docs/posthog-web-sourcemaps.md',
  ]) {
    assert.match(
      deliveryFilter,
      new RegExp(`^\\s+- '${path.replaceAll('.', '\\.')}'\\s*$`, 'm'),
      `${path} must trigger the Depot delivery contract`,
    );
  }
  for (const pattern of [
    String.raw`\^package\\\.json\$`,
    String.raw`\^\\\.githooks/pre-push\$`,
    String.raw`\^\\\.depot/workflows/ci\\\.yml\$`,
    String.raw`\^scripts/posthog-web-sourcemaps\\\.test\\\.mjs\$`,
    String.raw`\^apps/app/Dockerfile\\\.web\\\.railway\$`,
    String.raw`\^apps/app/Dockerfile\\\.web\\\.depot\$`,
    String.raw`\^docker-bake\\\.hcl\$`,
    String.raw`\^\\\.depot/workflows/images\\\.yml\$`,
    String.raw`\^docs/posthog-web-sourcemaps\\\.md\$`,
  ]) {
    assert.match(
      prePushDelivery,
      new RegExp(`^touched '${pattern}' && DELIVERY_SCRIPTS=1\\s*$`, 'm'),
      `${pattern} must trigger the local delivery contract`,
    );
  }
  for (const path of ['package.json', '.githooks/pre-push']) {
    assert.match(
      workflowFilter,
      new RegExp(`^\\s+- '${path.replaceAll('.', '\\.')}'\\s*$`, 'm'),
      `${path} must trigger the independent workflow contract`,
    );
  }
  assert.match(
    prePush,
    /^touched '\^package\\\.json\$' && CI_WORKFLOWS=1\s*$/m,
    'package.json must trigger the independent local workflow contract',
  );
});

test('the Mongo auth census reducer stays registered in the delivery suite', () => {
  // #3030: the reducer reads production log lines, so its value-free contract
  // must run in CI and pre-push. Both trigger on `scripts/**` (pinned above),
  // so registration in the suite is the only thing that can drift.
  const manifest = JSON.parse(read('package.json'));
  assert.match(
    manifest.scripts['test:delivery-scripts'],
    /(?:^|\s)scripts\/migration\/mongo-auth-census\.test\.mjs(?:\s|$)/,
  );
});

test('the Solana keypair converter stays registered in the delivery suite', () => {
  // #3122: the converter writes signing keys for railway-apply-secrets.sh and
  // must never print them. Both filters trigger on `scripts/**` (pinned above),
  // so registration in the suite is the only thing that can drift.
  const manifest = JSON.parse(read('package.json'));
  assert.match(
    manifest.scripts['test:delivery-scripts'],
    /(?:^|\s)scripts\/solana-keypair-to-env\.test\.mjs(?:\s|$)/,
  );
});

test('the Solana preview-env generator stays registered, and its api contract spec runs on a change', () => {
  // The generator writes the preview rail settings railway-apply-secrets.sh
  // applies. Its node test must stay in the delivery suite, and
  // apps/api/src/withdraw/solana/solana-preview-env.contract.spec.ts (which
  // runs it and loads its output into the rail config loader) must run when
  // the generator or the file helpers it imports change: in CI (the api
  // filter's scripts/**/*.mjs) and in pre-push (API=1).
  const manifest = JSON.parse(read('package.json'));
  assert.match(
    manifest.scripts['test:delivery-scripts'],
    /(?:^|\s)scripts\/solana-preview-env\.test\.mjs(?:\s|$)/,
  );
  const api = /^\s{12}api:\n((?:\s{14}.*\n)+)/m.exec(read(CI));
  assert.ok(api, 'ci.yml must define an api path filter');
  assert.match(api[1], /^\s+- 'scripts\/\*\*\/\*\.mjs'$/m);
  const hook = stripComments(read(PRE_PUSH));
  const rule = /^\s*touched '(\^scripts\/[^']+)' && API=1\s*$/m.exec(hook);
  assert.ok(rule, 'pre-push must set API=1 for the Solana preview-env scripts');
  for (const file of ['scripts/solana-preview-env.mjs', 'scripts/solana-keypair-to-env.mjs']) {
    // The hook's own `touched` helper: grep -q over the changed paths.
    const grep = spawnSync('grep', ['-q', rule[1]], { input: `${file}\n` });
    assert.equal(grep.status, 0, `${file} must set API=1 in pre-push`);
  }
  const unrelated = spawnSync('grep', ['-q', rule[1]], { input: 'scripts/solana-preview-env.test.mjs\n' });
  assert.notEqual(unrelated.status, 0, 'the rule must not match the node test');
});

test('the Solana public export stays registered in the delivery suite', () => {
  // #3001: the export copies private code into the public repo, so its
  // allowlist, read-from-ref and disclosure tests must run in CI and pre-push,
  // not only by hand. Both filters trigger on `scripts/**` (pinned above), so
  // registration in the suite is the only thing that can drift.
  const manifest = JSON.parse(read('package.json'));
  assert.match(
    manifest.scripts['test:delivery-scripts'],
    /(?:^|\s)scripts\/export-solana-public\.test\.mjs(?:\s|$)/,
  );
  assert.equal(manifest.scripts['export:solana-public'], 'node scripts/export-solana-public.mjs');
});

test('the disposition register lint stays registered in the delivery suite', () => {
  // #3027: the lint is what stops a sensitive contract path from reaching the
  // target Postgres without a register row (plan §3.1), so it must run in CI
  // and pre-push, not only by hand. As above, registration is what can drift.
  const manifest = JSON.parse(read('package.json'));
  assert.match(
    manifest.scripts['test:delivery-scripts'],
    /(?:^|\s)scripts\/migration\/disposition-register\.test\.mjs(?:\s|$)/,
  );
});

test('the disposition register lint runs on every push, not behind a path filter', () => {
  // #3027 review: the delivery filters run the lint's tests on scripts/**, but
  // the lint's inputs are the register doc, apps/api/src/** (the schemas) and
  // packages/db/contracts/code/** (the contracts derived from them). A schema
  // change that adds a sensitive path touches none of scripts/**, so the lint
  // itself runs repo-wide, next to check:links, in CI and in pre-push.
  const manifest = JSON.parse(read('package.json'));
  assert.equal(
    manifest.scripts['check:disposition-register'],
    'node scripts/migration/disposition-register.mjs',
    'package.json must expose check:disposition-register',
  );
  const repoWide = jobBlock(read(CI), 'repo-wide');
  assert.doesNotMatch(repoWide, /^\s{4}if:/m, 'repo-wide must not be conditional');
  assert.match(
    repoWide,
    /^\s+- run: npm run check:disposition-register\s*$/m,
    'repo-wide must run the disposition register lint',
  );
  // A top-level `run` line: inside an `if` block it would be indented.
  assert.match(
    stripComments(read(PRE_PUSH)),
    /^run 'repo · [^']+'\s+npm run check:disposition-register\s*$/m,
    'pre-push must run the disposition register lint on every push',
  );
});

test('a change to the register notice rows runs the app pin that checks them', () => {
  // #3027: docs/migration/notice-section6.json lists the live notice rows a
  // register basis may cite, and an app test pins it to the rendered notice.
  // Editing only the JSON must still run that test, in CI and in pre-push.
  assert.match(
    read(CI),
    /^\s+app:\n\s+- 'apps\/app\/\*\*'\n(?:\s+#.*\n)*\s+- 'docs\/migration\/notice-section6\.json'$/m,
    'the CI app filter must include docs/migration/notice-section6.json',
  );
  assert.match(
    stripComments(read(PRE_PUSH)),
    /^\s+touched '\^docs\/migration\/notice-section6\\\.json\$' && APP=1$/m,
    'pre-push must run the app tests for docs/migration/notice-section6.json',
  );
});

test('the D0 census engine tests run in CI delivery and in pre-push (#3029)', () => {
  // The census reads restored production archives once G1 and G2 pass, so its
  // value-free reporter and every scan counter must stay under test. It imports
  // packages/data-model (walker, archive reader), packages/money (float
  // classifier), packages/db (validateContract, the code contracts), the money
  // field inventory and, in the uniqueness parity test, the mycashback link
  // resolver by relative path, so a change to any of them must re-run it too.
  const manifest = JSON.parse(read('package.json'));
  assert.equal(
    manifest.scripts['test:migration-scripts'],
    'node --test scripts/migration/test/*.test.mjs',
  );

  const ci = read(CI);
  assert.match(jobBlock(ci, 'delivery'), /- run: npm run test:migration-scripts/);
  const filters = stripComments(ci);
  const deliveryFilter = filters.slice(
    filters.indexOf('\n            delivery:'),
    filters.indexOf('\n            workflows:', filters.indexOf('\n            delivery:')),
  );
  for (const path of [
    'scripts/**',
    'packages/data-model/**',
    'packages/money/**',
    'packages/db/**',
    'apps/api/scripts/money-field-inventory.ts',
    'apps/api/src/user/mycashback-link.ts',
    // #3022: install-closure.test.mjs reads the real lockfile and .npmrc.
    'package-lock.json',
    '.npmrc',
  ]) {
    assert.match(
      deliveryFilter,
      new RegExp(`^\\s+- '${escapeRegExp(path)}'\\s*$`, 'm'),
      `${path} must trigger the delivery job that runs the census tests`,
    );
  }

  const prePush = stripComments(read(PRE_PUSH));
  assert.match(prePush, /^MIGRATION_SCRIPTS=0$/m);
  for (const pattern of [
    "touched '^scripts/migration/' && MIGRATION_SCRIPTS=1",
    "touched '^packages/data-model/' && MIGRATION_SCRIPTS=1",
    "touched '^packages/money/' && MIGRATION_SCRIPTS=1",
    "touched '^packages/db/' && MIGRATION_SCRIPTS=1",
    "touched '^apps/api/scripts/money-field-inventory\\.ts$' && MIGRATION_SCRIPTS=1",
    "touched '^apps/api/src/user/mycashback-link\\.ts$' && MIGRATION_SCRIPTS=1",
    'touched "$ROOT_CONFIG" && MIGRATION_SCRIPTS=1',
    "touched '^\\.npmrc$' && MIGRATION_SCRIPTS=1",
  ]) {
    assert.match(prePush, new RegExp(`^${escapeRegExp(pattern)}\\s*$`, 'm'), pattern);
  }
  const gate = prePush.slice(prePush.indexOf('if [ "$MIGRATION_SCRIPTS" = 1 ]; then'));
  assert.match(
    gate.slice(0, gate.indexOf('\nfi')),
    /run '[^']+' npm run test:migration-scripts/,
    'pre-push must run the census tests when their inputs change',
  );
});

test('the writer-map pins run on an API-only or freeze-manifest-only change (#3029)', () => {
  // writer-map.test.mjs reads apps/api/src and docs/migration/freeze-manifest.json
  // when it loads and pins live API facts. The delivery filter leaves out
  // apps/api/src (that would run the whole delivery job on every API PR), so
  // the api-test job, which the api filter already starts for both paths, runs
  // that one file; the delivery job lists the manifest so a manifest-only PR
  // runs the rest of test:migration-scripts too.
  const ci = read(CI);
  const apiTest = jobBlock(ci, 'api-test');
  assert.match(apiTest, /^\s{4}if:.*needs\.changes\.outputs\.api == 'true'/m);
  assert.match(
    apiTest,
    /^\s+- run: node --test scripts\/migration\/test\/writer-map\.test\.mjs\s*$/m,
    'api-test must run the writer-map pins',
  );
  // After the coverage run, so a failing pin never skips the API suite.
  const writerMapAt = apiTest.search(/^\s+- run: node --test scripts\/migration\/test\/writer-map\.test\.mjs\s*$/m);
  const coverageAt = apiTest.search(/^\s+- run: npm run test:cov -w gogocash-api\s*$/m);
  assert.notEqual(coverageAt, -1, 'api-test must run the API coverage suite');
  assert.ok(writerMapAt > coverageAt, 'api-test must run the writer-map pins after npm run test:cov');
  const api = /^\s{12}api:\n((?:\s{14}.*\n)+)/m.exec(ci);
  assert.ok(api, 'ci.yml must define an api path filter');
  assert.match(api[1], /^\s+- 'apps\/api\/\*\*'\s*$/m);
  assert.match(api[1], /^\s+- 'docs\/migration\/freeze-manifest\.json'\s*$/m);

  const filters = stripComments(ci);
  const deliveryAt = filters.indexOf('\n            delivery:');
  assert.notEqual(deliveryAt, -1, 'missing delivery path filter');
  assert.match(
    filters.slice(deliveryAt, filters.indexOf('\n            workflows:', deliveryAt)),
    /^\s+- 'docs\/migration\/freeze-manifest\.json'\s*$/m,
    'docs/migration/freeze-manifest.json must trigger the delivery job that runs the writer-map pins',
  );
});

test('the W1 S5 kit and edge-rule tests re-run when an input they read changes (P1 step 6, W1 S5)', () => {
  // The edge-rule generator, the S5 plan module and the runbook test read these
  // files. A change to any of them must reach the delivery job and the pre-push
  // migration-script trigger, or the drift checks run only by luck.
  const inputs = [
    'docs/migration/inbound-manifest.json',
    'docs/migration/webhook-edge-rules.md',
    'docs/migration/w1-s5-runbook.md',
    'apps/admin-api/env-parity.json',
    'apps/sync-bridge/src/state/sync-schema.sql',
    'apps/sync-bridge/src/state/control-schema.sql',
    'infra/cloudflare/workers.json',
    'scripts/railway-apply-secrets.sh',
    'scripts/migration/webhook-edge-rules.mjs',
    'scripts/migration/w1-s5/plan.mjs',
    'scripts/migration/test/w1-s5-runbook.test.mjs',
  ];
  const delivery = pathsFilterEntries('delivery');
  const triggers = prePushFlagTriggers('MIGRATION_SCRIPTS');
  for (const input of inputs) {
    assert.ok(delivery.some((glob) => pathFilterMatches(glob, input)), `the delivery filter reaches ${input}`);
    assert.ok(triggers.some((pattern) => pattern.test(input)), `pre-push reaches ${input}`);
  }
});

test('the G6 auth-enabled rs0 suite has its own script and never runs in CI (#3015)', () => {
  // The suite starts its own mongod with --auth and a keyFile to prove code 13,
  // so it runs by hand only; ci.yml stays lean, the same rule as the ops-run
  // rs0 tier. test:migration-scripts does not recurse into test/rs0. The glob
  // names the G6 files only, so a G6 run never reports the census mongod
  // tier (test:census-rs0, #3029) as skipped.
  const manifest = JSON.parse(read('package.json'));
  assert.equal(
    manifest.scripts['test:g6-rs0'],
    'node --test --test-concurrency=1 scripts/migration/test/rs0/g6-*.rs0.test.mjs',
  );
  assert.equal(manifest.scripts['test:migration-scripts'], 'node --test scripts/migration/test/*.test.mjs');
  assert.doesNotMatch(read(CI), /test:g6-rs0/);
});

test('the G6 ops-run coverage pin re-runs when ops-run steps, the command guard, manifests, the G6 runbook or the G6 plan lock change (#3015)', () => {
  // The G6 ops-role pin in test:migration-scripts reads the ops-run step
  // registry, the command guard (apps/ops-run/src) and the step manifests
  // (apps/ops-run/manifests), so a PR that only adds an ops-run step that
  // writes a new collection must still run it, in CI and in pre-push. Its
  // runbook pins read docs/migration/g6-identities.md, so a runbook-only edit
  // must run them too, and the G6 step 5 lock test regenerates
  // docs/migration/g6-plan.lock.json, so a lock-only edit must run it.
  const ci = read(CI);
  assert.match(jobBlock(ci, 'delivery'), /- run: npm run test:migration-scripts/);
  const filters = stripComments(ci);
  const deliveryAt = filters.indexOf('\n            delivery:');
  assert.notEqual(deliveryAt, -1, 'missing delivery path filter');
  const deliveryFilter = filters.slice(deliveryAt, filters.indexOf('\n            workflows:', deliveryAt));
  for (const path of [
    'apps/ops-run/src/**',
    'apps/ops-run/manifests/**',
    'docs/migration/g6-identities.md',
    'docs/migration/g6-plan.lock.json',
  ]) {
    assert.match(
      deliveryFilter,
      new RegExp(`^\\s+- '${escapeRegExp(path)}'\\s*$`, 'm'),
      `${path} must trigger the delivery job that runs the G6 ops-role pin`,
    );
  }

  const prePush = stripComments(read(PRE_PUSH));
  for (const pattern of [
    "touched '^apps/ops-run/src/' && MIGRATION_SCRIPTS=1",
    "touched '^apps/ops-run/manifests/' && MIGRATION_SCRIPTS=1",
    "touched '^docs/migration/g6-identities\\.md$' && MIGRATION_SCRIPTS=1",
    "touched '^docs/migration/g6-plan\\.lock\\.json$' && MIGRATION_SCRIPTS=1",
  ]) {
    assert.match(prePush, new RegExp(`^${escapeRegExp(pattern)}\\s*$`, 'm'), pattern);
  }
});

const CENSUS_LEDGER_STEP_IDS = ['g1-processor-transfer-update', 'g2-branch-protection', 'decision-1-d0-timing'];
const workflowSteps = (body) =>
  body
    .split('\n      - name: ')
    .slice(1)
    .map((chunk) => ({ name: chunk.slice(0, chunk.indexOf('\n')), text: chunk }));
// workflowStepScript wants `run:` right after the name; census steps also
// carry `id:` and `if:`, so read the run block wherever it sits in the step.
const censusStepScript = (body, stepName) => {
  const step = workflowSteps(body).find((s) => s.name === stepName);
  assert.ok(step, `missing census step: ${stepName}`);
  const lines = step.text.split('\n');
  const runAt = lines.indexOf('        run: |');
  assert.notEqual(runAt, -1, `${stepName} must be a shell run step`);
  const script = [];
  for (const line of lines.slice(runAt + 1)) {
    if (line !== '' && !line.startsWith('          ')) break;
    script.push(line.slice(10));
  }
  return script.join('\n');
};
const INSTALL_CLOSURE_CLI = 'node scripts/migration/install-closure.mjs';
/** The arguments of the command that starts a step-script line, continuation lines joined. */
const commandArgs = (script, command) => {
  const lines = stripComments(script).split('\n');
  const at = lines.findIndex((line) => line.trimStart().startsWith(`${command} `));
  assert.notEqual(at, -1, `the step must run ${command}`);
  const joined = [];
  for (const line of lines.slice(at)) {
    joined.push(line.replace(/\\\s*$/, ''));
    if (!/\\\s*$/.test(line)) break;
  }
  return joined.join(' ').split(/\s+/).filter(Boolean).slice(command.split(' ').length);
};
/** The values of the --workspace flags in a command's arguments, in order. */
const workspaceArgs = (args) => args.flatMap((arg, at) => (arg === '--workspace' ? [args[at + 1]] : []));
// #3022: both dispatch-only install steps assert the installed tree with the
// shared install-closure CLI, which derives the expected set from
// package-lock.json for exactly the workspaces npm ci installed, instead of an
// inline allowlist that misses what npm keeps under --omit=dev.
const assertInstallClosureStep = (raw, stepName, workspaces) => {
  const install = censusStepScript(raw, stepName);
  const commands = stripComments(install);
  assert.match(install, /^set -euo pipefail$/m, `${stepName} must stop on the first failure`);
  assert.doesNotMatch(install, /include-workspace-root|--include=dev/);
  const npmCi = commandArgs(install, 'npm ci');
  assert.deepEqual(workspaceArgs(npmCi), workspaces, `${stepName}: npm ci must install exactly these workspaces`);

  assert.equal(
    commands.split(INSTALL_CLOSURE_CLI).length - 1,
    1,
    `${stepName} must run ${INSTALL_CLOSURE_CLI} exactly once`,
  );
  assert.ok(
    commands.indexOf(INSTALL_CLOSURE_CLI) > commands.indexOf('npm ci '),
    `${stepName} must assert the closure after npm ci`,
  );
  const check = commandArgs(install, INSTALL_CLOSURE_CLI);
  assert.deepEqual(
    workspaceArgs(check),
    workspaceArgs(npmCi),
    `${stepName}: the closure check must name npm ci's workspaces, in the same order`,
  );
  assert.deepEqual(
    check,
    workspaces.flatMap((name) => ['--workspace', name]),
    `${stepName}: the closure check takes only --workspace <name> arguments`,
  );

  assert.doesNotMatch(install, /node --input-type=module/, `${stepName} must not carry an inline closure script`);
  assert.doesNotMatch(install, / -e '/, `${stepName} must not carry an inline closure script`);
  assert.doesNotMatch(
    install,
    /^\s*"[^"]+": "\d+\.\d+\.\d+[^"]*",?\s*$/m,
    `${stepName} must not carry an inline version allowlist`,
  );
  assert.ok(exists(INSTALL_CLOSURE_CLI.split(' ')[1]), `${INSTALL_CLOSURE_CLI.split(' ')[1]} must exist`);

  // The check blocks the job: nothing downgrades a failure to a warning or
  // skips the step.
  assert.doesNotMatch(
    stripComments(raw),
    /^\s*continue-on-error:/m,
    'no step or job of a privileged workflow may downgrade a failure to advisory success',
  );
  const step = workflowSteps(raw).find((s) => s.name === stepName);
  assert.doesNotMatch(stripComments(step.text), /^ {8}if:/m, `${stepName} must run unconditionally`);
  assertRepositoryNpmStep(raw, stepName);
};
// #3022: which packages `npm ci --omit=dev` keeps is arborist's decision, and
// the closure the CLI computes models one npm. The install therefore runs the
// repository's packageManager npm, bootstrapped outside the checkout (the root
// devEngines gate) right before the install, not whatever npm setup-node's
// Node bundles. Run as written against a fake npm.
const REPOSITORY_NPM_STEP = 'Use repository npm version';
const assertRepositoryNpmStep = (raw, installStepName) => {
  const steps = workflowSteps(raw);
  const names = steps.map((s) => s.name);
  assert.equal(names.filter((name) => name === REPOSITORY_NPM_STEP).length, 1, `one ${REPOSITORY_NPM_STEP} step`);
  assert.equal(
    names.indexOf(REPOSITORY_NPM_STEP) + 1,
    names.indexOf(installStepName),
    `${REPOSITORY_NPM_STEP} must run right before ${installStepName}`,
  );
  const step = steps.find((s) => s.name === REPOSITORY_NPM_STEP);
  assert.doesNotMatch(
    stripComments(step.text),
    /^ {8}(?:if|env):/m,
    `${REPOSITORY_NPM_STEP} runs unconditionally, with no env`,
  );
  const script = censusStepScript(raw, REPOSITORY_NPM_STEP);
  assert.match(script, /^set -euo pipefail$/m);
  assert.ok(
    script.includes(`npm install --global npm@${repositoryNpmVersion}`),
    `${REPOSITORY_NPM_STEP} must install npm@${repositoryNpmVersion}, the packageManager pin`,
  );

  const dir = mkdtempSync(join(tmpdir(), 'repository-npm-'));
  try {
    const bin = join(dir, 'bin');
    const runnerTemp = join(dir, 'runner-temp');
    const log = join(dir, 'npm.log');
    mkdirSync(bin);
    mkdirSync(runnerTemp);
    writeFileSync(
      join(bin, 'npm'),
      '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "$FAKE_NPM_VERSION"; exit 0; fi\n' +
        'printf "%s|%s\\n" "$(basename "$(pwd -P)")" "$*" >> "$NPM_LOG"\n',
    );
    chmodSync(join(bin, 'npm'), 0o755);
    const run = (version) => {
      rmSync(log, { force: true });
      // --noprofile/--norc: agent and developer shells often source ~/.bashrc
      // (nvm, cargo) which prepends to PATH and steals the fake npm below.
      return spawnSync('bash', ['--noprofile', '--norc', '-c', script], {
        cwd: repoRoot,
        encoding: 'utf8',
        env: {
          PATH: `${bin}:${process.env.PATH ?? ''}`,
          RUNNER_TEMP: runnerTemp,
          NPM_LOG: log,
          FAKE_NPM_VERSION: version,
        },
      });
    };
    const ok = run(repositoryNpmVersion);
    assert.equal(ok.status, 0, `${ok.stdout}${ok.stderr}`);
    assert.equal(
      readFileSync(log, 'utf8'),
      `runner-temp|install --global npm@${repositoryNpmVersion}\n`,
      'npm is bootstrapped once, from RUNNER_TEMP, outside the checkout',
    );
    for (const other of ['11.19.1', `${repositoryNpmVersion}.1`, '']) {
      const result = run(other);
      assert.notEqual(result.status, 0, `npm ${other || '(none)'} must stop the job`);
      assert.match(result.stdout, /^::error::/m);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('the migration census workflow is dispatch-only and waits on the G1, G2 and decision-1 ledger (#3029)', () => {
  // The census reads a restored production archive. It is written and pinned
  // now but never dispatched before G1 (#3031), G2 (#2785) and decision 1
  // (#3036) are ledgered, so no schedule, push or PR trigger may reach it,
  // and the dispatcher must type the acknowledgement.
  const census = read(MIGRATION_CENSUS);
  const source = stripComments(census);
  const on = /^on:\n((?: {2,}.*\n|\n)+)/m.exec(source);
  assert.ok(on, 'the census workflow must declare its triggers');
  assert.deepEqual(
    [...on[1].matchAll(/^ {2}([a-z_]+):/gm)].map((match) => match[1]),
    ['workflow_dispatch'],
    'workflow_dispatch must be the only trigger',
  );
  for (const input of ['archive_key', 'main_sha', 'ledger_ack']) {
    assert.match(
      on[1],
      new RegExp(`^ {6}${input}:\\n(?: {8}.*\\n)*? {8}required: true\\n`, 'm'),
      `${input} must be a required input`,
    );
  }
  assert.match(source, /^ {2}LEDGER_ACK_PHRASE: G1 G2 decision-1 ledgered$/m);
  // The typed acknowledgement is the second factor; the first is a signed
  // ledger entry per gate, by these step ids, which the runbook documents.
  assert.match(
    source,
    /^ {2}LEDGER_STEP_IDS: g1-processor-transfer-update g2-branch-protection decision-1-d0-timing$/m,
  );
  const runbook = read('docs/migration/census.md');
  for (const id of CENSUS_LEDGER_STEP_IDS) {
    assert.ok(runbook.includes(`\`${id}\``), `docs/migration/census.md must document the ${id} ledger step id`);
  }
  assert.match(
    read(DEPOT_WORKFLOWS_README),
    /^\| `migration-census\.yml` \| manual \(main only\)[^|\n]*\| [^|\n]+\| read-only `MONGO_BACKUP_R2_\*` \|$/m,
    'the workflows README must list the census workflow, its trigger and its secrets',
  );
  assert.match(source, /^permissions:\n {2}contents: read\n(?!\s{2}\S)/m);
  assert.doesNotMatch(source, /:\s*write\b/, 'the census needs no write permission');
  assert.match(source, /concurrency:\s*\n\s*group: migration-census\s*\n\s*cancel-in-progress: false/);
  assert.match(source, /^ {4}timeout-minutes: \d+$/m);

  const steps = workflowSteps(census);
  const guard = censusStepScript(census, steps[0].name);
  assert.equal(steps[0].name, 'Guard the dispatch inputs');
  assert.match(guard, /"\$GITHUB_REF" != "refs\/heads\/main"/);
  assert.match(guard, /"\$LEDGER_ACK" != "\$LEDGER_ACK_PHRASE"/);
  assert.match(guard, /\^\[0-9a-f\]\{40\}\$/);
  assert.match(guard, /archive\\\\\.gz\$/);
  // Inputs reach scripts through env only: a ${{ inputs.* }} inside run is
  // script injection.
  for (const step of steps) {
    const run = step.text.slice(step.text.indexOf('        run: |'));
    if (step.text.includes('        run: |')) {
      assert.doesNotMatch(run, /\$\{\{\s*(?:inputs|github\.event)\./, `${step.name} interpolates an input`);
    }
  }
  assert.ok(
    census.split('\n').every((line) => !/^ {6}- (?!name: )/.test(line)),
    'every census step must be named, so the step contracts below can find it',
  );
});

test('the census workflow runs the tripwires and the ledger gate at the pinned main SHA before a minimal --ignore-scripts install', () => {
  // Plan §2.3: any job that installs next to a restored archive first runs
  // check:hidden-code:branches and check:provenance, then npm ci
  // --ignore-scripts from a pinned main SHA. The ledger gate and the census
  // argument check also run before the archive is fetched, and only the
  // census's own closure is installed.
  const raw = read(MIGRATION_CENSUS);
  const census = stripComments(raw);
  const manifest = JSON.parse(read('package.json'));
  assert.match(census, /ref: \$\{\{ inputs\.main_sha \}\}/);
  assert.match(census, /fetch-depth: 0/);
  assert.match(census, /persist-credentials: false/);
  const order = [
    ['Guard the dispatch inputs', '"$LEDGER_ACK" != "$LEDGER_ACK_PHRASE"'],
    ['Prove the pinned SHA is on main', 'git merge-base --is-ancestor "$MAIN_SHA" refs/remotes/origin/main'],
    [
      'Prove the ledger at the pinned SHA matches main',
      'git diff --quiet "$MAIN_SHA" refs/remotes/origin/main -- docs/migration/ledger',
    ],
    ['Scan every branch for hidden code', manifest.scripts['check:hidden-code:branches']],
    ['Verify lane commit provenance', manifest.scripts['check:provenance']],
    ['Require the signed G1, G2 and decision-1 ledger entries', 'node scripts/check-migration-ledger.mjs'],
    [REPOSITORY_NPM_STEP, `npm install --global npm@${repositoryNpmVersion}`],
    ['Install only the census dependency closure', 'npm ci --ignore-scripts'],
    ['Check the census arguments at the pinned SHA', 'node scripts/migration/census.mjs --check-args'],
    ['Fetch the archive and verify its checksum', 'aws s3 cp'],
    ['Read the archive prelude and pick the mongod image', 'node packages/data-model/bin/archive-meta.ts'],
    ['Start mongod with the TTL monitor off, off the network', 'docker run'],
    ['Restore the archive into the disconnected mongod', 'mongorestore'],
    ['Run the census', 'node scripts/migration/census.mjs'],
  ];
  const names = workflowSteps(raw).map((step) => step.name);
  let last = -1;
  for (const [name, marker] of order) {
    const at = names.indexOf(name);
    assert.ok(at > last, `${name} must be a step after the one before it`);
    assert.ok(censusStepScript(raw, name).includes(marker), `${name} must run ${marker}`);
    last = at;
  }
  // The tripwires run with node alone, exactly as package.json defines them,
  // so no npm configuration from the checkout loads before they pass.
  assert.equal(manifest.scripts['check:hidden-code:branches'], 'node scripts/check-hidden-code.mjs --each-ref refs/remotes/origin/');
  assert.equal(manifest.scripts['check:provenance'], 'node scripts/check-commit-provenance.mjs');
  assert.match(census, /PROVENANCE_EVENT: workflow_dispatch/);

  const install = censusStepScript(read(MIGRATION_CENSUS), 'Install only the census dependency closure');
  assert.match(
    install,
    /npm ci --ignore-scripts --omit=dev --no-audit --no-fund \\\n\s+--workspace @gogocash\/data-model --workspace @gogocash\/db\n/,
  );
  assert.doesNotMatch(install, /include-workspace-root|--include=dev/);
  assertInstallClosureStep(raw, 'Install only the census dependency closure', ['@gogocash/data-model', '@gogocash/db']);
  // The runtime needs: bson for the archive reader and walker, ajv for
  // validateContract. The CLI derives the rest of the closure from the lockfile.
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.packages['node_modules/bson'].version, '7.3.1');
  assert.deepEqual(lock.packages['packages/data-model'].dependencies, { bson: '7.3.1' });
  assert.deepEqual(lock.packages['packages/db'].dependencies, { ajv: lock.packages['node_modules/ajv'].version });
  assert.doesNotMatch(census, /\bcurl\b|\bwget\b/, 'the census downloads no tool');
});

test('the census workflow gives MONGO_BACKUP_R2_* to the fetch step only', () => {
  const census = read(MIGRATION_CENSUS);
  const steps = workflowSteps(census);
  const withSecrets = steps.filter((step) => step.text.includes('secrets.MONGO_BACKUP_R2_'));
  assert.deepEqual(withSecrets.map((step) => step.name), ['Fetch the archive and verify its checksum']);
  const beforeSteps = census.slice(0, census.indexOf('\n    steps:'));
  assert.doesNotMatch(beforeSteps, /secrets\./, 'no workflow- or job-level secret');
  assert.match(withSecrets[0].text, /grep -Eq '\^\[0-9a-f\]\{64\}\$'/);
  assert.match(withSecrets[0].text, /sha256sum/);
});

test('the census ledger gate needs a signed PASS entry for each of G1, G2 and decision 1, and fails closed', () => {
  // The step runs the real ledger signature checker first; its own tests are
  // scripts/check-migration-ledger.test.mjs, so here a stand-in exits with a
  // chosen code and the step's id check runs over a temporary ledger.
  const raw = read(MIGRATION_CENSUS);
  const script = censusStepScript(raw, 'Require the signed G1, G2 and decision-1 ledger entries');
  assert.match(script, /^set -euo pipefail$/m);
  assert.match(script, /^node scripts\/check-migration-ledger\.mjs$/m);
  const ids = /^ {2}LEDGER_STEP_IDS: (.+)$/m.exec(stripComments(raw))?.[1].trim() ?? '';
  assert.deepEqual(ids.split(' '), CENSUS_LEDGER_STEP_IDS);

  const root = mkdtempSync(join(tmpdir(), 'census-ledger-gate-'));
  try {
    mkdirSync(join(root, 'scripts'));
    writeFileSync(
      join(root, 'scripts', 'check-migration-ledger.mjs'),
      'process.exit(Number(process.env.LEDGER_CHECK_EXIT ?? 0));\n',
    );
    const entries = join(root, 'docs', 'migration', 'ledger', 'entries');
    const gate = (files, env = {}) => {
      rmSync(entries, { recursive: true, force: true });
      mkdirSync(entries, { recursive: true });
      for (const [name, text] of Object.entries(files)) writeFileSync(join(entries, name), text);
      return spawnSync('bash', ['-c', script], {
        cwd: root,
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '', LEDGER_STEP_IDS: ids, ...env },
      });
    };
    const entry = (stepId, result) =>
      [
        '---',
        `step_id: ${stepId}`,
        'environment: production',
        'plan_digest: none',
        'operator: founder',
        'approver: founder',
        'approval_quote: "approved"',
        'approved_at: 2026-12-01T00:00:00Z',
        'pre_counts: none',
        'post_counts: none',
        'run_id: dashboard',
        `result: ${result}`,
        '---',
        '',
        'Recorded.',
        '',
      ].join('\n');
    const ledger = (stepIds, { unsigned = [], results = {} } = {}) => {
      const files = {};
      for (const id of stepIds) {
        files[`2026-12-01-${id}.md`] = entry(id, results[id] ?? 'PASS');
        if (!unsigned.includes(id)) files[`2026-12-01-${id}.md.sig`] = 'signature\n';
      }
      return files;
    };

    let result = gate(ledger(CENSUS_LEDGER_STEP_IDS));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^ledger: signed PASS entries for /m);

    result = gate({});
    assert.equal(result.status, 1, 'an empty ledger must fail closed');
    assert.match(result.stderr, new RegExp(`step id\\(s\\): ${CENSUS_LEDGER_STEP_IDS.join(', ')}$`, 'm'));

    for (const id of CENSUS_LEDGER_STEP_IDS) {
      result = gate(ledger(CENSUS_LEDGER_STEP_IDS.filter((other) => other !== id)));
      assert.equal(result.status, 1, `${id} missing`);
      assert.match(result.stderr, new RegExp(`step id\\(s\\): ${escapeRegExp(id)}$`, 'm'));
      result = gate(ledger(CENSUS_LEDGER_STEP_IDS, { unsigned: [id] }));
      assert.equal(result.status, 1, `${id} unsigned`);
      result = gate(ledger(CENSUS_LEDGER_STEP_IDS, { results: { [id]: 'FAIL' } }));
      assert.equal(result.status, 1, `${id} FAIL`);
    }

    // A failed or unverifiable signature check stops the step first.
    for (const code of ['1', '2']) {
      result = gate(ledger(CENSUS_LEDGER_STEP_IDS), { LEDGER_CHECK_EXIT: code });
      assert.equal(result.status, Number(code), `checker exit ${code}`);
      assert.doesNotMatch(result.stdout, /ledger: signed PASS/);
    }
    result = gate(ledger(CENSUS_LEDGER_STEP_IDS), { LEDGER_STEP_IDS: '' });
    assert.equal(result.status, 1, 'no configured step ids must fail closed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the census workflow checks its exact census arguments with the pinned census.mjs before the fetch', () => {
  // A dispatch whose census invocation the pinned census.mjs would refuse (a
  // bad --source, an --out it will not write, an archive not newer than the
  // last ledgered apply) stops before production bytes are fetched. Both
  // steps must pass the same arguments.
  const raw = read(MIGRATION_CENSUS);
  const argsOf = (stepName) => {
    const script = censusStepScript(raw, stepName);
    const at = script.indexOf('node scripts/migration/census.mjs');
    assert.notEqual(at, -1, `${stepName} must run the census CLI`);
    const lines = [];
    for (const line of script.slice(at).split('\n')) {
      lines.push(line.replace(/\\\s*$/, ''));
      if (!/\\\s*$/.test(line)) break;
    }
    return lines.join(' ').split(/\s+/).filter(Boolean).slice(2);
  };
  const checked = argsOf('Check the census arguments at the pinned SHA');
  const run = argsOf('Run the census');
  assert.equal(checked[0], '--check-args');
  assert.deepEqual(checked.slice(1), run, 'the check must pass exactly the arguments of the census run');
  assert.deepEqual(run, [
    '--archive',
    '"$CENSUS_WORK_DIR/backup.archive.gz"',
    '--archive-key',
    '"$ARCHIVE_KEY"',
    '--content-sha256',
    '"$CENSUS_CONTENT_SHA256"',
    '--expect-db',
    '"$CENSUS_EXPECT_DB"',
    '--source',
    '"$CENSUS_SOURCE"',
    '--out',
    '"$CENSUS_OUT_DIR"',
    '--mongod-checks',
    '"$CENSUS_WORK_DIR/mongod-checks.json"',
    '--canary-file',
    '"$CENSUS_CANARY_DIR/canary.bson"',
  ]);
  assert.match(stripComments(raw), /^ {2}CENSUS_SOURCE: live$/m);
  // The archive rule (#3027 S6) reads the key's stamp, so both steps take the
  // guarded input through env, never interpolated into the script, and hold
  // no secret: a stale archive is refused before the fetch step runs.
  for (const stepName of ['Check the census arguments at the pinned SHA', 'Run the census']) {
    const step = workflowSteps(raw).find((s) => s.name === stepName);
    assert.match(
      step.text,
      /^ {8}env:\n(?: {10}.*\n)*? {10}ARCHIVE_KEY: \$\{\{ inputs\.archive_key \}\}\n/m,
      `${stepName} must take ARCHIVE_KEY from inputs.archive_key in env`,
    );
    assert.doesNotMatch(step.text, /secrets\./, `${stepName} must not see a secret`);
  }
  assert.match(censusStepScript(raw, 'Check the census arguments at the pinned SHA'), /^set -euo pipefail$/m);
  const names = workflowSteps(raw).map((step) => step.name);
  assert.ok(
    names.indexOf('Check the census arguments at the pinned SHA') <
      names.indexOf('Fetch the archive and verify its checksum'),
    'the argument check must run before the fetch',
  );
});

test('the census workflow refuses a pinned SHA whose ledger is behind main (#3027)', () => {
  // The archive rule and the G1/G2 gate read the ledger of the checkout. An
  // older main SHA holds fewer applies, so a pre-purge archive would pass the
  // archive rule there: the run must use main's ledger, whatever SHA it pins.
  const raw = read(MIGRATION_CENSUS);
  const name = 'Prove the ledger at the pinned SHA matches main';
  const step = workflowSteps(raw).find((s) => s.name === name);
  assert.ok(step, `missing census step: ${name}`);
  assert.match(step.text, /^ {8}env:\n(?: {10}.*\n)*? {10}MAIN_SHA: \$\{\{ inputs\.main_sha \}\}\n/m);
  const script = censusStepScript(raw, name);
  assert.match(script, /^set -euo pipefail$/m);

  const root = mkdtempSync(join(tmpdir(), 'census-ledger-drift-'));
  // No global or system git config: no hooks, signing or templates leak in.
  const gitEnv = {
    PATH: process.env.PATH ?? '',
    HOME: root,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
  };
  const git = (...args) => {
    const result = spawnSync(
      'git',
      ['-c', 'user.name=ci', '-c', 'user.email=ci@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { cwd: root, encoding: 'utf8', env: gitEnv },
    );
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const commit = (file, text) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
    git('add', '--', file);
    git('commit', '-q', '-m', file);
    return git('rev-parse', 'HEAD');
  };
  try {
    git('init', '-q');
    const gates = commit('docs/migration/ledger/entries/.gitkeep', '');
    const purge = commit('docs/migration/ledger/entries/2026-12-02-purge-identity-documents.md', 'entry\n');
    const later = commit('README.md', 'later\n');
    git('update-ref', 'refs/remotes/origin/main', later);
    const run = (sha) =>
      spawnSync('bash', ['-c', script], { cwd: root, encoding: 'utf8', env: { ...gitEnv, MAIN_SHA: sha } });

    let result = run(gates);
    assert.equal(result.status, 1, 'a SHA from before the purge entry must fail');
    assert.match(result.stdout, /^::error::/m);
    for (const sha of [purge, later]) {
      result = run(sha);
      assert.equal(result.status, 0, result.stderr);
    }
    // An entry edited on main after the pinned SHA fails too.
    const edited = commit('docs/migration/ledger/entries/2026-12-02-purge-identity-documents.md', 'entry, signed\n');
    git('update-ref', 'refs/remotes/origin/main', edited);
    assert.equal(run(later).status, 1, 'a ledger edited after the pinned SHA must fail');
    // A SHA git cannot resolve fails closed.
    assert.notEqual(run('0'.repeat(40)).status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a ledger or register change runs the tests that read them (#3027)', () => {
  // archive-age.test.mjs reads the real ledger, and disposition-register's
  // parity tests read the committed register and export. Both suites run in
  // the delivery job, so a PR that touches only those documents must run it.
  // The archive rule and census.mjs import the ledger checker's parser, so a
  // change to the checker alone must run the migration scripts locally too.
  const ci = stripComments(read(CI));
  const deliveryFilter = ci.slice(
    ci.indexOf('\n            delivery:'),
    ci.indexOf('\n            workflows:', ci.indexOf('\n            delivery:')),
  );
  for (const path of [
    'docs/migration/ledger/**',
    'docs/migration/disposition-register.md',
    'docs/migration/disposition-register.json',
  ]) {
    assert.match(
      deliveryFilter,
      new RegExp(`^\\s+- '${escapeRegExp(path)}'\\s*$`, 'm'),
      `${path} must trigger the delivery job`,
    );
  }
  const prePush = stripComments(read(PRE_PUSH));
  for (const pattern of [
    "touched '^docs/migration/ledger/' && MIGRATION_SCRIPTS=1",
    "touched '^scripts/check-migration-ledger\\.mjs$' && MIGRATION_SCRIPTS=1",
    "touched '^packages/data-model/' && DELIVERY_SCRIPTS=1",
    "touched '^docs/migration/disposition-register\\.md$' && DELIVERY_SCRIPTS=1",
    "touched '^docs/migration/disposition-register\\.json$' && DELIVERY_SCRIPTS=1",
  ]) {
    assert.match(prePush, new RegExp(`^${escapeRegExp(pattern)}\\s*$`, 'm'), pattern);
  }
});

test('a change to the D4-P run runbook or checklist runs the test that reads them (#3014)', () => {
  const ci = stripComments(read(CI));
  const deliveryFilter = ci.slice(
    ci.indexOf('\n            delivery:'),
    ci.indexOf('\n            workflows:', ci.indexOf('\n            delivery:')),
  );
  for (const path of ['docs/migration/d4p-run-runbook.md', 'docs/migration/d4p-preview-checklist.md']) {
    assert.match(
      deliveryFilter,
      new RegExp(`^\\s+- '${escapeRegExp(path)}'\\s*$`, 'm'),
      `${path} must trigger the delivery job`,
    );
  }
  const prePush = stripComments(read(PRE_PUSH));
  for (const pattern of [
    "touched '^docs/migration/d4p-run-runbook\\.md$' && MIGRATION_SCRIPTS=1",
    "touched '^docs/migration/d4p-preview-checklist\\.md$' && MIGRATION_SCRIPTS=1",
  ]) {
    assert.match(prePush, new RegExp(`^${escapeRegExp(pattern)}\\s*$`, 'm'), pattern);
  }
});

test('a change to the D4 runbook or the migration index runs the test that reads them (#3012)', () => {
  // d4-production-runbook.test.mjs reads docs/migration/d4-production-runbook.md
  // and docs/migration/README.md. It runs in the migration scripts suite, which
  // the delivery job and the pre-push MIGRATION_SCRIPTS gate run, so a PR that
  // edits only those documents must run it there.
  const ci = stripComments(read(CI));
  const deliveryFilter = ci.slice(
    ci.indexOf('\n            delivery:'),
    ci.indexOf('\n            workflows:', ci.indexOf('\n            delivery:')),
  );
  for (const path of ['docs/migration/d4-production-runbook.md', 'docs/migration/README.md']) {
    assert.match(
      deliveryFilter,
      new RegExp(`^\\s+- '${escapeRegExp(path)}'\\s*$`, 'm'),
      `${path} must trigger the delivery job`,
    );
  }
  const prePush = stripComments(read(PRE_PUSH));
  for (const pattern of [
    "touched '^docs/migration/d4-production-runbook\\.md$' && MIGRATION_SCRIPTS=1",
    "touched '^docs/migration/README\\.md$' && MIGRATION_SCRIPTS=1",
  ]) {
    assert.match(prePush, new RegExp(`^${escapeRegExp(pattern)}\\s*$`, 'm'), pattern);
  }
});

test('a change to the cutover runbook runs the test that reads it (#3011)', () => {
  // cutover-runbook.test.mjs reads docs/migration/cutover-runbook.md (and the
  // migration index, already a trigger above). It runs in the migration
  // scripts suite, so a PR that edits only the runbook must run it there.
  const ci = stripComments(read(CI));
  const deliveryFilter = ci.slice(
    ci.indexOf('\n            delivery:'),
    ci.indexOf('\n            workflows:', ci.indexOf('\n            delivery:')),
  );
  assert.match(
    deliveryFilter,
    /^\s+- 'docs\/migration\/cutover-runbook\.md'\s*$/m,
    'docs/migration/cutover-runbook.md must trigger the delivery job',
  );
  const pattern = "touched '^docs/migration/cutover-runbook\\.md$' && MIGRATION_SCRIPTS=1";
  assert.match(
    stripComments(read(PRE_PUSH)),
    new RegExp(`^${escapeRegExp(pattern)}\\s*$`, 'm'),
    pattern,
  );
});

test('a change to the G3 post-create runbook runs the test that reads it (#3024)', () => {
  const ci = stripComments(read(CI));
  const deliveryFilter = ci.slice(
    ci.indexOf('\n            delivery:'),
    ci.indexOf('\n            workflows:', ci.indexOf('\n            delivery:')),
  );
  for (const path of [
    'docs/migration/gogocash-prod-post-create.md',
    'docs/migration/g3-checklist.md',
    'docs/migration/g3-create-prod-database-draft.md',
  ]) {
    assert.match(
      deliveryFilter,
      new RegExp(`^\\s+- '${escapeRegExp(path)}'\\s*$`, 'm'),
      `${path} must trigger the delivery job`,
    );
  }
  const prePush = stripComments(read(PRE_PUSH));
  for (const pattern of [
    "touched '^docs/migration/gogocash-prod-post-create\\.md$' && MIGRATION_SCRIPTS=1",
    "touched '^docs/migration/g3-checklist\\.md$' && MIGRATION_SCRIPTS=1",
    "touched '^docs/migration/g3-create-prod-database-draft\\.md$' && MIGRATION_SCRIPTS=1",
  ]) {
    assert.match(prePush, new RegExp(`^${escapeRegExp(pattern)}\\s*$`, 'm'), pattern);
  }
});

test('the census workflow restores and saves no package-manager cache', () => {
  const raw = read(MIGRATION_CENSUS);
  const setup = workflowSteps(raw).find((step) => step.name === 'Set up Node');
  assert.ok(setup, 'missing census step: Set up Node');
  assert.match(
    setup.text,
    /^ {8}uses: actions\/setup-node@[0-9a-f]{40} # v[0-9.]+\n {8}with:\n(?: {10}.*\n)*? {10}package-manager-cache: false\n/m,
  );
  assert.doesNotMatch(stripComments(raw), /^\s+cache:/m, 'no setup-node cache input');
  assert.doesNotMatch(raw, /actions\/cache@/, 'no cache action');
});

test('the census workflow picks mongod by the archive prelude server_version and fails closed', () => {
  // The census mongod must run the archive's own server version (plan §3).
  // Only 8.0.28 is proven; any other prelude version stops the job.
  const census = stripComments(read(MIGRATION_CENSUS));
  const script = censusStepScript(read(MIGRATION_CENSUS), 'Read the archive prelude and pick the mongod image');
  assert.match(script, /node packages\/data-model\/bin\/archive-meta\.ts/);
  assert.match(script, /server_version/);
  const arms = [...script.matchAll(/^\s+([^\s)]+)\) image="([^"]+)"/gm)].map((match) => [match[1], match[2]]);
  const e2e = /image: (mongo:8\.0\.28@sha256:[0-9a-f]{64})/.exec(read(E2E_COMPOSE));
  assert.ok(e2e, 'docker-compose.e2e.yml pins mongo:8.0.28 by digest');
  assert.deepEqual(arms, [['8.0.28', e2e[1]]]);
  assert.match(script, /^\s+\*\)\n\s+echo "::error::[^\n]+"\n\s+exit 1/m);
  assert.doesNotMatch(census, /mongo:[0-9.]+(?!@sha256:)[\s"]/, 'every mongod image is pinned by digest');
});

test('the census mongod runs with the TTL monitor off, asserted, off the network, and leaves no volume', () => {
  const census = read(MIGRATION_CENSUS);
  const start = censusStepScript(census, 'Start mongod with the TTL monitor off, off the network');
  assert.match(start, /--setParameter ttlMonitorEnabled=false/);
  assert.match(start, /getParameter: 1, ttlMonitorEnabled: 1/);
  assert.match(start, /if \[ "\$ttl" != "false" \]; then/);
  assert.match(start, /docker network disconnect bridge "\$container"/);
  assert.doesNotMatch(start, /--publish|\s-p\s+\d/, 'the census mongod publishes no port');
  assert.ok(
    start.indexOf('docker network disconnect bridge') < start.indexOf('getParameter'),
    'the network goes before anything else talks to mongod',
  );
  const restore = censusStepScript(census, 'Restore the archive into the disconnected mongod');
  assert.match(restore, /docker exec "\$MONGO_CONTAINER_NAME" mongorestore/);
  assert.doesNotMatch(
    restore,
    /\b(?:cat|tail|head|less)\b[^|\n]*(?:restore\.log|\$log\b)/,
    'mongorestore logs can quote values, so they are never printed',
  );
  const cleanup = censusStepScript(census, 'Shred the archive and remove the mongod with its volumes');
  assert.match(census, /- name: Shred the archive and remove the mongod with its volumes\n\s+if: \$\{\{ always\(\) \}\}/);
  assert.match(cleanup, /docker rm -f -v "\$MONGO_CONTAINER_NAME"/);
  assert.match(cleanup, /shred -u/);
});

test('the census workflow summary and artifact are value-free', () => {
  const census = read(MIGRATION_CENSUS);
  const summary = censusStepScript(census, 'Census summary');
  assert.match(census, /- name: Census summary\n\s+if: \$\{\{ always\(\) \}\}/);
  assert.doesNotMatch(summary, /census\.(?:json|md)|restore\.log|archive-meta|\bcat\b|\bjq\b/);
  for (const line of summary.split('\n').filter((l) => l.trim().startsWith('echo '))) {
    assert.match(line.trim(), /^echo "[^"$`]*(?:\$\{[A-Z_]+(?::-n\/a)?\}[^"$`]*)*"$/, `unexpected summary line: ${line}`);
  }
  const counts = censusStepScript(census, 'Run the census');
  assert.match(counts, /--source "\$CENSUS_SOURCE"/);
  assert.match(counts, /--out "\$CENSUS_OUT_DIR"/);
  assert.match(census, /retention-days: 7/);
  assert.match(census, /path: \/tmp\/census-out\//);
});

// The W0 canary-token scan (#3029; approved program §13 W0, plan §14.1). A
// per-run token rides through the census in synthetic documents
// (--canary-file); after every write and before the upload, every sink the
// run wrote is searched for it. scripts/migration/test/canary-scan.test.mjs
// proves the helper; these pin where the workflow plants, feeds and scans.
const CANARY_SCAN_STEP = 'Scan every census sink for the canary token';
const CANARY_SCAN_CLI = 'node scripts/migration/canary-scan.mjs';

test('the census workflow plants a per-run W0 canary before the argument check and feeds it to the census (#3029)', () => {
  const raw = read(MIGRATION_CENSUS);
  const source = stripComments(raw);
  assert.match(source, /^ {2}CENSUS_CANARY_DIR: \/tmp\/census-canary$/m);
  assert.match(source, /^ {2}CENSUS_SINK_DIR: \/tmp\/census-sinks$/m);

  const steps = workflowSteps(raw);
  const names = steps.map((step) => step.name);
  const plant = steps.find((step) => step.name === 'Plant the W0 canary');
  assert.ok(plant, 'missing census step: Plant the W0 canary');
  assert.match(plant.text, /^ {8}id: canary$/m);
  assert.doesNotMatch(plant.text, /^ {8}if:/m, 'the plant runs only when every gate before it passed');
  assert.doesNotMatch(plant.text, /secrets\./);
  const script = censusStepScript(raw, 'Plant the W0 canary');
  assert.match(script, /^set -euo pipefail$/m);
  assert.match(script, /^umask 077$/m);
  assert.match(script, /^mkdir -p "\$CENSUS_SINK_DIR"$/m);
  assert.match(script, new RegExp(`^${escapeRegExp(CANARY_SCAN_CLI)} plant --dir "\\$CENSUS_CANARY_DIR"$`, 'm'));
  assert.ok(
    names.indexOf('Install only the census dependency closure') < names.indexOf('Plant the W0 canary') &&
      names.indexOf('Plant the W0 canary') < names.indexOf('Check the census arguments at the pinned SHA'),
    'the canary is planted after the install and before the argument check reads it',
  );

  // Both census calls pass the planted file, so --check-args proves it usable
  // before the fetch.
  for (const stepName of ['Check the census arguments at the pinned SHA', 'Run the census']) {
    const args = commandArgs(censusStepScript(raw, stepName), 'node scripts/migration/census.mjs');
    assert.deepEqual(args.slice(-2), ['--canary-file', '"$CENSUS_CANARY_DIR/canary.bson"'], stepName);
  }

  // The census prints into a sink file, never straight into the job log: the
  // scan reads it first and prints it only when it holds no token.
  const run = censusStepScript(raw, 'Run the census');
  assert.match(run, /^\{\n {2}node scripts\/migration\/census\.mjs \\\n(?: {4}.*\\\n)* {4}.*\n\} >"\$CENSUS_SINK_DIR\/census-output\.log" 2>&1$/m);
  assert.doesNotMatch(stripComments(run), /\btee\b/);
  assert.match(run, /canary_documents=/, 'the census step reports how many canary documents the census counted');
});

test('the W0 canary scan runs after every census write and before the upload, and a hit withholds the upload, the summary and the output (#3029)', () => {
  const raw = read(MIGRATION_CENSUS);
  const steps = workflowSteps(raw);
  const names = steps.map((step) => step.name);
  const scanAt = names.indexOf(CANARY_SCAN_STEP);
  assert.notEqual(scanAt, -1, `missing census step: ${CANARY_SCAN_STEP}`);
  const scanStep = steps[scanAt];
  assert.match(scanStep.text, /^ {8}id: canary_scan$/m);
  assert.match(scanStep.text, /^ {8}if: \$\{\{ always\(\) && steps\.canary\.outcome == 'success' \}\}$/m);
  assert.doesNotMatch(scanStep.text, /secrets\./);
  const scan = censusStepScript(raw, CANARY_SCAN_STEP);
  assert.match(scan, /^set -euo pipefail$/m);
  assert.doesNotMatch(stripComments(scan), /set \+e|\|\| true/, 'a hit must fail the step');
  assert.deepEqual(commandArgs(scan, CANARY_SCAN_CLI), ['scan', '--dir', '"$CENSUS_CANARY_DIR"', '"${sinks[@]}"']);
  assert.match(scan, /^sinks=\("\$CENSUS_SINK_DIR"\)$/m);
  assert.match(scan, /^ {2}sinks\+=\("\$CENSUS_OUT_DIR"\)$/m);
  assert.ok(
    scan.indexOf(`${CANARY_SCAN_CLI} scan`) < scan.indexOf('cat "$CENSUS_SINK_DIR/census-output.log"'),
    'the captured census output is printed only after a clean scan',
  );

  // Every step that writes a sink runs before the scan; after it only the
  // upload, the summary publication and the cleanup touch them.
  const sinkWrite = /(?:>>?\s*"\$CENSUS_SINK_DIR\/|--out "\$CENSUS_OUT_DIR")/;
  const writers = steps.filter((step) => step.text.includes('        run: |') && sinkWrite.test(stripComments(censusStepScript(raw, step.name))));
  assert.deepEqual(
    writers.map((step) => step.name),
    ['Check the census arguments at the pinned SHA', 'Run the census', 'Census summary'],
  );
  for (const step of writers) assert.ok(names.indexOf(step.name) < scanAt, `${step.name} must run before the scan`);
  assert.deepEqual(names.slice(scanAt + 1), [
    'Upload the value-free census outputs',
    'Publish the census summary',
    'Fail when the census found blockers',
    'Shred the archive and remove the mongod with its volumes',
  ]);

  // The upload needs a clean scan; the step summary is staged, scanned, and
  // published only when the scan passed (or never ran, with no census run).
  const upload = steps.find((step) => step.name === 'Upload the value-free census outputs');
  assert.match(
    upload.text,
    /^ {8}if: \$\{\{ steps\.canary_scan\.outcome == 'success' && \(steps\.census\.outputs\.exit_code == '0' \|\| steps\.census\.outputs\.exit_code == '3'\) \}\}$/m,
  );
  const summary = censusStepScript(raw, 'Census summary');
  assert.match(summary, /^\} > "\$CENSUS_SINK_DIR\/summary\.md"$/m);
  assert.doesNotMatch(summary, /GITHUB_STEP_SUMMARY/, 'the summary is staged for the scan, not published');
  assert.deepEqual(
    steps.filter((step) => step.text.includes('GITHUB_STEP_SUMMARY')).map((step) => step.name),
    ['Publish the census summary'],
  );
  const publishStep = steps.find((step) => step.name === 'Publish the census summary');
  assert.match(publishStep.text, /^ {8}if: \$\{\{ always\(\) \}\}$/m);
  assert.match(publishStep.text, /^ {10}CANARY_SCAN: \$\{\{ steps\.canary_scan\.outcome \}\}$/m);

  const cleanup = censusStepScript(raw, 'Shred the archive and remove the mongod with its volumes');
  assert.match(cleanup, /^rm -rf "\$CENSUS_CANARY_DIR" "\$CENSUS_SINK_DIR"$/m);
});

test('the W0 canary steps pass a clean census run and stop a leaking one, naming only the sink file (#3029)', () => {
  // The real plant, summary, scan and publish scripts, run in order over a
  // temporary census run with stand-in outputs. The token is read only to
  // plant a leak; no assertion is handed a string that holds it.
  const raw = read(MIGRATION_CENSUS);
  const root = mkdtempSync(join(tmpdir(), 'census-canary-steps-'));
  try {
    const env = {
      PATH: process.env.PATH ?? '',
      CENSUS_CANARY_DIR: join(root, 'canary'),
      CENSUS_SINK_DIR: join(root, 'sinks'),
      CENSUS_OUT_DIR: join(root, 'out'),
      GITHUB_STEP_SUMMARY: join(root, 'step-summary.md'),
      GITHUB_SHA: 'c'.repeat(40),
    };
    const step = (name, extra = {}) =>
      spawnSync('bash', ['-c', censusStepScript(raw, name)], {
        cwd: repoRoot,
        encoding: 'utf8',
        env: { ...env, ...extra },
        timeout: 120_000,
      });
    let result = step('Plant the W0 canary');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'canary-scan: planted 3 canary documents\n');
    const token = readFileSync(join(env.CENSUS_CANARY_DIR, 'token'), 'utf8').trim();
    const holds = (text) => text.includes(token);

    // A census run that wrote its outputs and its captured output.
    mkdirSync(join(env.CENSUS_OUT_DIR, 'contracts'), { recursive: true });
    writeFileSync(join(env.CENSUS_OUT_DIR, 'census.json'), '{"totals":{"documents":34}}\n');
    writeFileSync(join(env.CENSUS_OUT_DIR, 'census.md'), '# Migration census\n');
    writeFileSync(join(env.CENSUS_OUT_DIR, 'contracts', 'gogocash.users.json'), '{}\n');
    writeFileSync(join(env.CENSUS_SINK_DIR, 'census-output.log'), 'census: wrote census.json (3 canary documents)\n');
    const counts = { CENSUS_EXIT: '3', NAMESPACES: '9', DOCUMENTS: '34', BLOCKERS: '2', CANARY_DOCUMENTS: '3', JOB_STATUS: 'success' };
    result = step('Census summary', counts);
    assert.equal(result.status, 0, result.stderr);

    result = step(CANARY_SCAN_STEP, counts);
    assert.equal(holds(result.stdout) || holds(result.stderr), false, 'the scan output must not hold the token');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^canary-scan: no sink holds the canary token \(5 files scanned\)\n/);
    assert.match(result.stdout, /census: wrote census\.json \(3 canary documents\)\n$/, 'a clean scan prints the census output');
    result = step('Publish the census summary', { CANARY_SCAN: 'success' });
    assert.equal(result.status, 0, result.stderr);
    const published = readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8');
    assert.match(published, /^## Migration census\n/);
    assert.match(published, /^- Canary documents: 3$/m);
    assert.match(published, /^- W0 canary scan: success$/m);

    // Outputs written but no canary document counted: the scan would prove
    // nothing, so it fails.
    result = step(CANARY_SCAN_STEP, { ...counts, CANARY_DOCUMENTS: '0' });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /^::error::The census counted no canary document/m);

    // A deliberately leaking reporter: the token in a contract, as upper-case
    // hex. The scan names that file only, and neither the census output nor
    // the summary is printed.
    const leak = join(env.CENSUS_OUT_DIR, 'contracts', 'gogocash.leaky.json');
    writeFileSync(leak, `{"path":"${Buffer.from(token).toString('hex').toUpperCase()}"}\n`);
    result = step(CANARY_SCAN_STEP, counts);
    assert.equal(holds(result.stdout) || holds(result.stderr), false, 'the scan output must not hold the token');
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(
      result.stderr,
      `canary-scan: the canary token is in ${leak}\ncanary-scan: 1 of 6 files hold the canary token\n`,
    );
    rmSync(leak);

    // A leak into the captured census output is a hit too, and is not printed.
    writeFileSync(join(env.CENSUS_SINK_DIR, 'census-output.log'), `census: ${token}\n`);
    result = step(CANARY_SCAN_STEP, counts);
    assert.equal(holds(result.stdout) || holds(result.stderr), false, 'the scan output must not hold the token');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^canary-scan: the canary token is in .*\/sinks\/census-output\.log$/m);

    writeFileSync(env.GITHUB_STEP_SUMMARY, '');
    result = step('Publish the census summary', { CANARY_SCAN: 'failure' });
    assert.equal(result.status, 0, result.stderr);
    const withheld = readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8');
    assert.match(withheld, /^- W0 canary scan: failure$/m);
    assert.doesNotMatch(withheld, /Census documents|Canary documents/, 'a failed scan withholds the staged summary');

    // With no census run (a gate failed), the scan reads the staged summary
    // alone and passes.
    rmSync(join(env.CENSUS_SINK_DIR, 'census-output.log'));
    result = step(CANARY_SCAN_STEP, { CENSUS_EXIT: '', CANARY_DOCUMENTS: '' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^canary-scan: no sink holds the canary token \(1 files scanned\)\n$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The census mongod-side checks (#3029): the committed mongosh script runs
// on the restored copy, and its real-engine tier runs in its own workflow.
const CENSUS_MONGOD_RS0 = '.depot/workflows/census-mongod-rs0.yml';
const CENSUS_MONGOD_SCRIPT = 'scripts/migration/mongod-checks/checks.mongosh.js';

test('the census mongod rs0 tier has its own script, outside ci.yml and pre-push (#3029)', () => {
  // The tier needs a mongod 8.0.28 (a local binary or the pinned image), so
  // it runs by hand or in census-mongod-rs0.yml; test:migration-scripts runs
  // the unit tier and does not recurse into test/rs0.
  const manifest = JSON.parse(read('package.json'));
  assert.equal(
    manifest.scripts['test:census-rs0'],
    'node --test --test-concurrency=1 scripts/migration/test/rs0/census-mongod.rs0.test.mjs',
  );
  assert.ok(exists('scripts/migration/test/rs0/census-mongod.rs0.test.mjs'));
  assert.ok(exists('scripts/migration/test/mongod-checks.test.mjs'), 'the unit tier runs in test:migration-scripts');
  assert.ok(exists(CENSUS_MONGOD_SCRIPT));
  for (const file of [CI, PRE_PUSH]) {
    assert.doesNotMatch(read(file), /test:census-rs0/, `${file} must not run the census mongod rs0 tier`);
  }
});

test('the census mongod rs0 tier runs in its own lean, secret-free Depot workflow on the pinned image (#3029)', () => {
  const raw = read(CENSUS_MONGOD_RS0);
  const w = stripComments(raw);
  const on = /^on:[ \t]*\n((?:[ \t]*\n|[ \t]+\S.*\n)*)/m.exec(w)?.[1] ?? '';
  assert.deepEqual(
    [...on.matchAll(/^  ([a-z_]+):/gm)].map((match) => match[1]),
    ['pull_request', 'workflow_dispatch'],
    'the census mongod rs0 workflow triggers on a PR and on dispatch only',
  );
  assert.deepEqual(
    [...on.matchAll(/^ {6}- "([^"]+)"[ \t]*$/gm)].map((match) => match[1]),
    [
      'scripts/migration/census.mjs',
      'scripts/migration/lib/**',
      'scripts/migration/mongod-checks/**',
      'scripts/migration/test/rs0/census-mongod*.mjs',
      'packages/db/contracts/code/**',
      'packages/data-model/src/**',
      CENSUS_MONGOD_RS0,
      'package.json',
      'package-lock.json',
      E2E_COMPOSE,
    ],
    'the workflow runs on a PR touching the census, its libraries, the script, the tier, the code contracts, the archive reader, itself, the manifests or the mongo pin',
  );
  assert.doesNotMatch(w, /^\s+(?:schedule|push):/m, 'the census mongod rs0 workflow has no schedule and no push trigger');

  // Every permissions block is exactly contents: read, and no secret reaches it.
  const lines = w.split('\n');
  const permissionBlocks = [];
  lines.forEach((line, index) => {
    const head = /^(\s*)permissions:(.*)$/.exec(line);
    if (!head) return;
    const body = [];
    for (const next of lines.slice(index + 1)) {
      if (next.trim() === '') continue;
      if (next.length - next.trimStart().length <= head[1].length) break;
      body.push(next.trim());
    }
    permissionBlocks.push({ indent: head[1].length, inline: head[2].trim(), body });
  });
  assert.ok(permissionBlocks.some((block) => block.indent === 0), 'the workflow declares top-level permissions');
  for (const block of permissionBlocks) {
    assert.equal(block.inline, '', 'a permissions block may not be inline (write-all, {})');
    assert.deepEqual(block.body, ['contents: read'], 'every permissions block is exactly contents: read');
  }
  assert.doesNotMatch(w, /\bsecrets\./, 'the census mongod rs0 workflow must not receive a secret');

  const job = jobBlock(w, 'rs0');
  assert.match(job, /^\s+runs-on:\s*depot-ubuntu-24\.04-4\s*$/m);
  assert.match(job, /^\s+timeout-minutes:\s*20\s*$/m);
  assert.deepEqual(
    [...w.slice(w.search(/^jobs:/m)).matchAll(/^  ([a-zA-Z0-9_-]+):\s*$/gm)].map((match) => match[1]),
    ['rs0'],
    'the census mongod rs0 workflow has exactly one job',
  );

  // Only the two pinned actions run; checkout keeps no token, setup-node no cache.
  const uses = [...w.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map((match) => match[1]);
  assert.deepEqual(uses.map((ref) => ref.split('@')[0]).sort(), ['actions/checkout', 'actions/setup-node']);
  for (const ref of uses) assert.match(ref, /^actions\/(?:checkout|setup-node)@[0-9a-f]{40}$/);
  const chunks = w.slice(w.search(/^jobs:/m)).split(/^ {6}- /m).slice(1);
  const usingAction = (action) => chunks.filter((step) => new RegExp(`^\\s*uses:\\s*actions/${action}@`, 'm').test(step));
  assert.equal(usingAction('checkout').length, 1);
  assert.match(usingAction('checkout')[0], /^\s+persist-credentials:\s*false\s*$/m, 'checkout must not persist credentials');
  assert.equal(usingAction('setup-node').length, 1);
  assert.match(usingAction('setup-node')[0], /^\s+package-manager-cache:\s*false\s*$/m);
  assert.match(usingAction('setup-node')[0], /^\s+node-version:\s*"26\.5\.1"\s*$/m);
  assert.doesNotMatch(usingAction('setup-node')[0], /^\s+cache(?:-dependency-path)?:/m);
  assert.doesNotMatch(w, /^\s*-\s*\{/m, 'flow-style steps would hide uses: from these checks');
  assert.doesNotMatch(w, /["']uses["']\s*:/, 'quoted uses: keys would hide actions from these checks');
  assert.doesNotMatch(w, /upload-artifact|actions\/cache/, 'no artifact or cache may carry test data');
  assert.doesNotMatch(w, /continue-on-error/, 'no step may be advisory');

  // The automatic token reaches exactly one place: the provenance step's env.
  assert.equal((w.match(/github\.token/g) ?? []).length, 1, 'github.token may appear exactly once');
  const provenance = chunks.filter((step) => step.includes('node scripts/check-commit-provenance.mjs'));
  assert.equal(provenance.length, 1);
  assert.match(provenance[0], /^\s+GH_TOKEN:\s*\$\{\{ github\.token \}\}\s*$/m);
  assert.match(provenance[0], /^\s+PROVENANCE_EVENT:\s*\$\{\{ github\.event_name \}\}\s*$/m);

  // Every Mongo image is the docker-compose.e2e.yml pin, the census's own.
  const e2ePin = /image:\s*(mongo:\S+)/.exec(read(E2E_COMPOSE))[1];
  const images = [...w.matchAll(/\bmongo:[^\s"']+/g)].map((match) => match[0]);
  assert.ok(images.length > 0);
  for (const image of images) assert.equal(image, e2ePin, `${image} must be the docker-compose.e2e.yml pin`);

  // The order: hidden code, provenance, the npm pin, npm ci with no lifecycle
  // scripts, and only then the container.
  const at = (text) => w.indexOf(text);
  assert.ok(at('node scripts/check-hidden-code.mjs') > 0);
  assert.ok(at('node scripts/check-commit-provenance.mjs') > at('node scripts/check-hidden-code.mjs'));
  assert.ok(at('npm install --global npm@12.0.1') > at('node scripts/check-commit-provenance.mjs'));
  assert.ok(at('npm ci --ignore-scripts') > at('npm install --global npm@12.0.1'));
  assert.ok(at('docker run -d') > at('npm ci --ignore-scripts'));
  assert.doesNotMatch(w, /npm ci(?! --ignore-scripts)/, 'every npm ci must pass --ignore-scripts');

  // mongod as the census runs it: standalone, TTL monitor off, on the
  // runner's loopback only, with the committed script directory read-only.
  const publishes = [...w.matchAll(/(?:^|\s)(?:-p|--publish)[ =](\S+)/g)].map((match) => match[1]);
  assert.deepEqual(publishes, ['127.0.0.1:27017:27017'], 'exactly one published port, on 127.0.0.1');
  const run = /docker run -d --name census-rs0-mongo [^\n]+/.exec(w)?.[0] ?? '';
  assert.match(run, /--setParameter ttlMonitorEnabled=false/);
  assert.match(run, /--volume "\$GITHUB_WORKSPACE\/scripts\/migration\/mongod-checks:\/census\/mongod-checks:ro"/);
  assert.doesNotMatch(run, /--replSet/);

  // The tools and the TTL monitor are proven before the tier, which cannot
  // pass by skipping and ends its step.
  const steps = workflowSteps(raw);
  const names = steps.map((step) => step.name);
  const tools = 'Database tools and the TTL monitor in the pinned image';
  const tierName = 'Census mongod rs0 tier';
  assert.ok(names.indexOf(tools) !== -1 && names.indexOf(tools) < names.indexOf(tierName));
  const toolsScript = censusStepScript(raw, tools);
  assert.match(toolsScript, /for tool in mongorestore mongosh; do/);
  assert.match(toolsScript, /getParameter: 1, ttlMonitorEnabled: 1/);
  assert.match(toolsScript, /if \[ "\$ttl" != "false" \]; then/);
  const tier = steps.find((step) => step.name === tierName);
  assert.doesNotMatch(tier.text, /^\s+if:/m, 'the tier step must not be conditional');
  assert.match(tier.text, /^ {10}CENSUS_MONGO_CONTAINER: "census-rs0-mongo"$/m);
  assert.match(tier.text, /^ {10}CENSUS_MONGO_URI: "mongodb:\/\/127\.0\.0\.1:27017\/\?directConnection=true"$/m);
  assert.match(tier.text, /^ {10}CENSUS_MONGOSH_SCRIPT: "\/census\/mongod-checks\/checks\.mongosh\.js"$/m);
  assert.match(tier.text, /^ {10}CENSUS_REQUIRE_MONGO: "1"$/m);
  const tierLines = censusStepScript(raw, tierName).split('\n').map((line) => line.trim()).filter(Boolean);
  assert.deepEqual(tierLines, ['set -euo pipefail', 'npm run test:census-rs0']);

  // The container and its anonymous volumes go last, whatever happened.
  assert.equal(names.at(-1), 'Remove the container and its volumes');
  assert.match(steps.at(-1).text, /^ {8}if: always\(\)$/m);
  assert.match(steps.at(-1).text, /--filter "name=\^census-rs0-"/);
  assert.match(steps.at(-1).text, /docker rm -f -v/);

  // Expressions reach shells through env, never interpolated into a script.
  for (const line of w.split('\n').filter((l) => l.includes('${{'))) {
    assert.match(line, /^\s*(?:-\s+)?(?:[A-Z][A-Z0-9_]*|name|group):\s/, `a workflow expression may only feed env, a name or a group: ${line.trim()}`);
  }

  assert.match(
    read(DEPOT_WORKFLOWS_README),
    /^\| `census-mongod-rs0\.yml` \| [^|\n]+\| [^|\n]+\| none \|$/m,
    'the workflows README must list the census mongod rs0 workflow, its trigger and that it has no secrets',
  );
});

// The mongod checks wired into the census workflow (#3029): after the
// restore, docker exec only, before the census reads their output.
const MONGOD_CHECKS_STEP = 'Run the mongod checks on the restored copy';
const MONGOD_CHECKS_OUTPUT = '"$CENSUS_WORK_DIR/mongod-checks.json"';
const MONGOD_BLOCKER_NAMES = ['validate_invalid_documents', 'count_mismatch', 'restored_index_mismatch', 'indexed_count_mismatch'];
const MONGOD_BLOCKER_OUTPUTS = MONGOD_BLOCKER_NAMES.map((name) => `mongod_${name}`);

test('the census workflow runs the mongod checks between the restore and the census, docker exec only (#3029)', () => {
  const raw = read(MIGRATION_CENSUS);
  const source = stripComments(raw);
  const steps = workflowSteps(raw);
  const names = steps.map((step) => step.name);

  // restore → mongod checks → census → (staged summary) → canary scan →
  // upload → published summary → shred.
  const order = [
    'Restore the archive into the disconnected mongod',
    MONGOD_CHECKS_STEP,
    'Run the census',
    'Census summary',
    CANARY_SCAN_STEP,
    'Upload the value-free census outputs',
    'Publish the census summary',
    'Shred the archive and remove the mongod with its volumes',
  ];
  let last = -1;
  for (const name of order) {
    const at = names.indexOf(name);
    assert.ok(at > last, `${name} must be a step after the one before it`);
    last = at;
  }
  assert.equal(names.indexOf(MONGOD_CHECKS_STEP), names.indexOf('Restore the archive into the disconnected mongod') + 1);
  assert.equal(names.indexOf('Run the census'), names.indexOf(MONGOD_CHECKS_STEP) + 1);

  // The step runs only when the restore passed, sees no secret, and reaches
  // mongod through docker exec alone: nothing reconnects the network.
  const step = steps.find((s) => s.name === MONGOD_CHECKS_STEP);
  assert.match(step.text, /^ {8}id: mongod_checks$/m);
  assert.doesNotMatch(step.text, /^ {8}(?:if|env):/m, 'the mongod checks step is unconditional and takes no env');
  assert.doesNotMatch(step.text, /secrets\.|MONGO_BACKUP_R2_|AWS_/);
  assert.doesNotMatch(source, /docker network connect|docker run[^\n]*--network/, 'the census mongod never rejoins a network');
  for (const s of steps) {
    if (s.name !== 'Fetch the archive and verify its checksum') {
      assert.doesNotMatch(s.text, /MONGO_BACKUP_R2_/, `${s.name} must not see MONGO_BACKUP_R2_*`);
    }
  }
  const script = censusStepScript(raw, MONGOD_CHECKS_STEP);
  assert.match(script, /^set -euo pipefail$/m);
  assert.match(script, /^umask 077$/m);
  assert.match(script, /^plan="\$\(node scripts\/migration\/census\.mjs --mongod-plan --expect-db "\$CENSUS_EXPECT_DB"\)"$/m);
  assert.match(
    script,
    /^CENSUS_MONGOD_PLAN="\$plan" docker exec --env CENSUS_MONGOD_PLAN "\$MONGO_CONTAINER_NAME" \\\n {2}mongosh --quiet --file \/census\/mongod-checks\/checks\.mongosh\.js \\\n {2}>"\$CENSUS_WORK_DIR\/mongod-checks\.json" 2>"\$CENSUS_WORK_DIR\/mongod-checks\.err"$/m,
  );
  assert.doesNotMatch(stripComments(script), /\b(?:cat|tail|head|less|tee)\b/, 'the line holds index specs and md5s, so it is never printed');
  assert.doesNotMatch(stripComments(script), /\bnpm\b|\bnpx\b/, 'the checks install nothing');

  // The script is the committed file, mounted read-only into the mongod.
  const start = censusStepScript(raw, 'Start mongod with the TTL monitor off, off the network');
  assert.match(start, /--volume "\$GITHUB_WORKSPACE\/scripts\/migration\/mongod-checks:\/census\/mongod-checks:ro"/);
  assert.ok(exists(CENSUS_MONGOD_SCRIPT));

  // The census reads the archive's documents and not its oplog, so the copy
  // must hold exactly those documents: replaying the oplog section would move
  // every collection written during the dump away from the archive's counts.
  const restore = censusStepScript(raw, 'Restore the archive into the disconnected mongod');
  assert.doesNotMatch(stripComments(restore), /--oplogReplay/, 'the census restore does not replay the oplog');

  // Both census invocations name the output; only the run reads it.
  for (const stepName of ['Check the census arguments at the pinned SHA', 'Run the census']) {
    const args = commandArgs(censusStepScript(raw, stepName), 'node scripts/migration/census.mjs');
    const at = args.indexOf('--mongod-checks');
    assert.notEqual(at, -1, `${stepName} must pass --mongod-checks`);
    assert.equal(args[at + 1], MONGOD_CHECKS_OUTPUT, stepName);
  }

  // The install closure is unchanged: the checks run the census CLI and the
  // image's own mongosh, and lib/mongod-checks.mjs imports nothing outside
  // node and the repository.
  assertInstallClosureStep(raw, 'Install only the census dependency closure', ['@gogocash/data-model', '@gogocash/db']);
  const imports = [...read('scripts/migration/lib/mongod-checks.mjs').matchAll(/^import [^;]*?from "([^"]+)";$/gms)].map((m) => m[1]);
  assert.ok(imports.length > 0);
  for (const specifier of imports) assert.match(specifier, /^(?:node:|\.)/, `lib/mongod-checks.mjs imports ${specifier}`);

  // Counts-only summary rows, and the new blockers in the job verdict.
  const run = censusStepScript(raw, 'Run the census');
  for (const output of ['mongod_compared', 'mongod_hinted', ...MONGOD_BLOCKER_OUTPUTS]) {
    assert.match(run, new RegExp(`${output}=`), `the census step reports ${output}`);
  }
  const summary = censusStepScript(raw, 'Census summary');
  for (const label of ['compared namespaces', 'hinted unique counts', ...MONGOD_BLOCKER_NAMES]) {
    assert.match(summary, new RegExp(`^ {2}echo "- Mongod ${escapeRegExp(label)}: \\$\\{[A-Z_]+:-n/a\\}"$`, 'm'), label);
  }
  const verdict = censusStepScript(raw, 'Fail when the census found blockers');
  for (const name of MONGOD_BLOCKER_NAMES) assert.match(verdict, new RegExp(`${name} \\$\\{[A-Z_]+:-n/a\\}`), name);
  assert.doesNotMatch(source, /in a later slice/, 'the header no longer defers the mongod checks');
  assert.match(read('docs/migration/census.md'), /mongod checks/i);
});

test('the mongod checks step writes the line next to the archive, never prints it, and fails closed (#3029)', () => {
  // The real step script, with stand-ins on PATH that check how they are
  // called: node answers the census CLI's --mongod-plan and docker answers
  // like mongosh. This file runs with no install, so the step never reaches
  // the census CLI, which needs the workspace packages; mongod-checks.test.mjs
  // proves the plan it prints. Nothing a stand-in prints may reach the step's
  // own output.
  const raw = read(MIGRATION_CENSUS);
  const script = censusStepScript(raw, MONGOD_CHECKS_STEP);
  const root = mkdtempSync(join(tmpdir(), 'census-mongod-step-'));
  try {
    const bin = join(root, 'bin');
    mkdirSync(bin);
    const plan = '{"schema":"census-mongod-plan/v1","databases":["gogocash"],"code_uniques":[]}';
    const dockerCalls = join(root, 'docker-calls');
    writeFileSync(
      join(bin, 'node'),
      [
        '#!/usr/bin/env bash',
        'set -u',
        '[ "$*" = "scripts/migration/census.mjs --mongod-plan --expect-db gogocash" ] || { echo "bad node args: $*" >&2; exit 92; }',
        'case "${FAKE_PLAN:-ok}" in',
        `  ok) printf '%s\\n' '${plan}' ;;`,
        "  big) head -c 100001 /dev/zero | tr '\\0' x ;;",
        'esac',
        '',
      ].join('\n'),
    );
    chmodSync(join(bin, 'node'), 0o755);
    writeFileSync(
      join(bin, 'docker'),
      [
        '#!/usr/bin/env bash',
        'set -u',
        `echo call >> '${dockerCalls}'`,
        '[ "$*" = "exec --env CENSUS_MONGOD_PLAN census-test mongosh --quiet --file /census/mongod-checks/checks.mongosh.js" ] || { echo "bad args: $*" >&2; exit 90; }',
        `[ "$CENSUS_MONGOD_PLAN" = '${plan}' ] || { echo "bad plan" >&2; exit 91; }`,
        'case "${FAKE_MONGOSH:-ok}" in',
        '  ok) echo "Notice: canary-notice"; echo \'{"schema":"census-mongod-checks/v1","canary":"canary-line-value"}\' ;;',
        '  fail) echo "canary-server-message dup key" >&2; exit 3 ;;',
        '  none) echo "canary-notice" ;;',
        'esac',
        '',
      ].join('\n'),
    );
    chmodSync(join(bin, 'docker'), 0o755);
    const work = join(root, 'work');
    mkdirSync(work);
    const step = (mode, planMode = 'ok') =>
      spawnSync('bash', ['--noprofile', '--norc', '-c', script], {
        cwd: repoRoot,
        encoding: 'utf8',
        env: {
          PATH: `${bin}:${process.env.PATH ?? ''}`,
          CENSUS_EXPECT_DB: 'gogocash',
          CENSUS_WORK_DIR: work,
          MONGO_CONTAINER_NAME: 'census-test',
          FAKE_MONGOSH: mode,
          FAKE_PLAN: planMode,
        },
        timeout: 120_000,
      });
    const leaked = (result) => /canary/.test(`${result.stdout}${result.stderr}`);

    let result = step('ok');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(leaked(result), false, 'the step printed what mongosh wrote');
    const line = readFileSync(join(work, 'mongod-checks.json'), 'utf8');
    assert.match(line, /^\{"schema":"census-mongod-checks\/v1","canary":"canary-line-value"\}$/m);

    result = step('fail');
    assert.equal(result.status, 3);
    assert.match(result.stdout, /^::error::mongosh exited 3/m);
    assert.equal(leaked(result), false, 'a failed mongosh is reported by its exit code only');

    result = step('none');
    assert.equal(result.status, 1);
    assert.match(result.stdout, /^::error::The mongod checks wrote 0 result lines, not one$/m);
    assert.equal(leaked(result), false);

    // A plan too large for one environment string stops the step before
    // docker runs.
    rmSync(dockerCalls, { force: true });
    result = step('ok', 'big');
    assert.equal(result.status, 1);
    assert.match(result.stdout, /^::error::The mongod checks plan is 100001 bytes, too large to pass through the environment$/m);
    assert.equal(exists(dockerCalls), false, 'docker ran with an oversized plan');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The D3 rehearsal workflow (#3022) follows the census template: it loads a
// restored production archive into an ephemeral postgres 18, so every gate
// the census runs before its fetch runs here too, in the same order.
const REHEARSAL_LEDGER_STEP_IDS = ['g1-processor-transfer-update', 'g2-branch-protection', 'decision-6-relation-v1'];
const REHEARSAL_POSTGRES_IMAGE =
  'postgres:18.6@sha256:6737476511d43c91c7cee9aa027b5d30458b7ed0f3af663ff8715c14ce4355b6';
const LOADER_CLI = 'node apps/migration-loader/bin/migration-loader.ts';
// [step name, a marker its run block must contain (null for a uses: step)].
const REHEARSAL_STEPS = [
  ['Guard the dispatch inputs', '"$LEDGER_ACK" != "$LEDGER_ACK_PHRASE"'],
  ['Check out the pinned main SHA', null],
  ['Set up Node', null],
  ['Prove the pinned SHA is on main', 'git merge-base --is-ancestor "$MAIN_SHA" refs/remotes/origin/main'],
  [
    'Prove the ledger at the pinned SHA matches main',
    'git diff --quiet "$MAIN_SHA" refs/remotes/origin/main -- docs/migration/ledger',
  ],
  ['Scan every branch for hidden code', 'node scripts/check-hidden-code.mjs --each-ref refs/remotes/origin/'],
  ['Verify lane commit provenance', 'node scripts/check-commit-provenance.mjs'],
  ['Require the signed G1, G2 and decision-6 ledger entries', 'node scripts/check-migration-ledger.mjs'],
  ['Use repository npm version', `npm install --global npm@${repositoryNpmVersion}`],
  ['Install only the loader dependency closure', 'npm ci --ignore-scripts --omit=dev --no-audit --no-fund'],
  ['Check the loader arguments at the pinned SHA', `${LOADER_CLI} load --check-args`],
  ['Fetch the archive and verify its checksum', 'aws s3 cp'],
  ['Start postgres 18 with no network', 'docker run -d --network none'],
  ['Load the archive', `${LOADER_CLI} load`],
  ['Verify the load', `${LOADER_CLI} verify`],
  ['Write the rehearsal record', `${LOADER_CLI} runbook`],
  ['Upload the value-free reports', null],
  ['Fail when the load or the verify failed', 'exit 1'],
  ['Remove the containers and shred the archive', 'docker rm -f -v'],
];
/** The arguments of the loader CLI call in a step, continuation lines joined. */
const loaderArgs = (raw, stepName) => {
  const script = censusStepScript(raw, stepName);
  const at = script.indexOf(LOADER_CLI);
  assert.notEqual(at, -1, `${stepName} must run the loader CLI`);
  const lines = [];
  for (const line of script.slice(at).split('\n')) {
    lines.push(line.replace(/\\\s*$/, ''));
    if (!/\\\s*$/.test(line)) break;
  }
  return lines.join(' ').split(/\s+/).filter(Boolean).slice(LOADER_CLI.split(' ').length);
};

test('the migration rehearsal workflow is dispatch-only and waits on the G1, G2 and decision-6 ledger (#3022)', () => {
  // Rehearsals 1 and 2 load a restored production archive. The workflow is
  // written and pinned now but never dispatched before G1 (#3031), G2 (#2785)
  // and decision 6 (#3036) are ledgered: no schedule, push or PR trigger may
  // reach it, and the dispatcher must type the acknowledgement.
  const raw = read(MIGRATION_REHEARSAL);
  const source = stripComments(raw);
  const on = /^on:\n((?: {2,}.*\n|\n)+)/m.exec(source);
  assert.ok(on, 'the rehearsal workflow must declare its triggers');
  assert.deepEqual(
    [...on[1].matchAll(/^ {2}([a-z_]+):/gm)].map((match) => match[1]),
    ['workflow_dispatch'],
    'workflow_dispatch must be the only trigger',
  );
  // `rehearsal` labels the record (1 or 2, the only rehearsals this workflow
  // runs); it is a choice, so no free text reaches a script from it.
  assert.deepEqual(
    [...on[1].matchAll(/^ {6}([a-z_]+):$/gm)].map((match) => match[1]),
    ['archive_key', 'main_sha', 'ledger_ack', 'rehearsal'],
    'exactly the four dispatch inputs',
  );
  assert.match(
    on[1],
    /^ {6}rehearsal:\n(?: {8}.*\n)*? {8}type: choice\n {8}options:\n {10}- "1"\n {10}- "2"\n/m,
    'rehearsal is a choice of 1 or 2',
  );
  for (const input of ['archive_key', 'main_sha', 'ledger_ack', 'rehearsal']) {
    assert.match(
      on[1],
      new RegExp(`^ {6}${input}:\\n(?: {8}.*\\n)*? {8}required: true\\n`, 'm'),
      `${input} must be a required input`,
    );
  }
  assert.match(source, /^ {2}LEDGER_ACK_PHRASE: G1 G2 decision-6 ledgered$/m);
  assert.match(
    source,
    /^ {2}LEDGER_STEP_IDS: g1-processor-transfer-update g2-branch-protection decision-6-relation-v1$/m,
  );
  assert.match(source, /^ {2}BACKUP_LABEL: railway$/m);
  assert.match(source, /^ {2}LOADER_EXPECT_DB: gogocash$/m);
  assert.match(source, /^ {2}FREEZE_WINDOW_MINUTES: 30$/m);
  assert.match(source, /^permissions:\n {2}contents: read\n(?!\s{2}\S)/m);
  assert.doesNotMatch(source, /:\s*write\b/, 'the rehearsal needs no write permission');
  assert.match(source, /concurrency:\s*\n\s*group: migration-rehearsal\s*\n\s*cancel-in-progress: false/);
  assert.match(source, /^ {4}timeout-minutes: \d+$/m);
  assert.match(source, /^ {4}runs-on: depot-ubuntu-24\.04(?:-\d+)?$/m);
  assert.match(
    read(DEPOT_WORKFLOWS_README),
    /^\| `migration-rehearsal\.yml` \| manual \(main only\)[^|\n]*\| [^|\n]+\| read-only `MONGO_BACKUP_R2_\*` \|$/m,
    'the workflows README must list the rehearsal workflow, its trigger and its secrets',
  );

  const steps = workflowSteps(raw);
  assert.ok(
    raw.split('\n').every((line) => !/^ {6}- (?!name: )/.test(line)),
    'every rehearsal step must be named, so the step contracts below can find it',
  );
  // Inputs reach scripts through env only: a ${{ inputs.* }} inside run is
  // script injection.
  for (const step of steps) {
    if (!step.text.includes('        run: |')) continue;
    const run = step.text.slice(step.text.indexOf('        run: |'));
    assert.doesNotMatch(run, /\$\{\{\s*(?:inputs|github\.event)\./, `${step.name} interpolates an input`);
  }

  // The guard, run as written: only main, the exact phrase, a 40-hex SHA and
  // an exact archive key get through.
  const guard = censusStepScript(raw, 'Guard the dispatch inputs');
  const good = {
    GITHUB_REF: 'refs/heads/main',
    LEDGER_ACK: 'G1 G2 decision-6 ledgered',
    LEDGER_ACK_PHRASE: 'G1 G2 decision-6 ledgered',
    MAIN_SHA: 'a'.repeat(40),
    ARCHIVE_KEY: 'mongo/railway-2026-10-01T044029Z.archive.gz',
    BACKUP_LABEL: 'railway',
    REHEARSAL: '1',
  };
  const runGuard = (env) =>
    spawnSync('bash', ['-c', guard], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', ...good, ...env } });
  assert.equal(runGuard({}).status, 0, runGuard({}).stdout);
  for (const bad of [
    { GITHUB_REF: 'refs/heads/feature' },
    { LEDGER_ACK: 'G1 G2 decision-1 ledgered' },
    { LEDGER_ACK: '' },
    { MAIN_SHA: 'a'.repeat(39) },
    { MAIN_SHA: 'A'.repeat(40) },
    { ARCHIVE_KEY: 'mongo/railway-2026-10-01T044029Z.archive.gz; touch x' },
    { ARCHIVE_KEY: 'mongo/other-2026-10-01T044029Z.archive.gz' },
    { ARCHIVE_KEY: '../mongo/railway-2026-10-01T044029Z.archive.gz' },
    { REHEARSAL: '3' },
    { REHEARSAL: '' },
    { REHEARSAL: '1; touch x' },
  ]) {
    const result = runGuard(bad);
    assert.equal(result.status, 1, `the guard must refuse ${JSON.stringify(bad)}`);
    assert.match(result.stdout, /^::error::/m);
  }
});

test('the D3 runbook documents the rehearsal ledger step ids (#3022)', () => {
  const runbook = read('docs/migration/d3-runbook.md');
  for (const id of REHEARSAL_LEDGER_STEP_IDS) {
    assert.ok(runbook.includes(`\`${id}\``), `docs/migration/d3-runbook.md must document the ${id} ledger step id`);
  }
});

test('rehearsal 3 runs an image whose baked ledger is main\'s, since the archive rule reads that copy (#3022)', () => {
  // The image copies docs/migration/ledger at build time (loader-image.test.mjs
  // pins the COPY) and the loader's archive rule reads that copy, so an apply
  // ledgered after the build is invisible to it. The workflow proves its
  // checkout's ledger is main's; the rehearsal-3 runbook must require the
  // same of the image.
  const runbook = read('docs/migration/d3-runbook.md');
  const start = runbook.indexOf('\n## Rehearsal 3');
  assert.notEqual(start, -1, 'the runbook must have a Rehearsal 3 section');
  // Prose wraps, so any run of whitespace stands for one space.
  const section = runbook.slice(start, runbook.indexOf('\n## ', start + 1)).replace(/\s+/g, ' ');
  const required = "built from a main SHA whose `docs/migration/ledger` equals main's";
  assert.ok(section.includes(required), `the Rehearsal 3 section must require an image ${required}`);
  assert.ok(section.includes('image digest and its source SHA'), 'the record names the image digest and its source SHA');
  assert.ok(section.indexOf(required) < section.indexOf('**Run the loader**'), 'the image check comes before the loader runs');
});

test('the rehearsal runs its steps in the census order: tripwires and the ledger gate before an --ignore-scripts install, arguments before the fetch', () => {
  const raw = read(MIGRATION_REHEARSAL);
  const source = stripComments(raw);
  const manifest = JSON.parse(read('package.json'));
  assert.deepEqual(
    workflowSteps(raw).map((step) => step.name),
    REHEARSAL_STEPS.map(([name]) => name),
    'the rehearsal steps, in this exact order',
  );
  for (const [name, marker] of REHEARSAL_STEPS) {
    if (marker !== null) assert.ok(censusStepScript(raw, name).includes(marker), `${name} must run ${marker}`);
  }
  // The tripwires run with node alone, exactly as package.json defines them,
  // so no npm configuration from the checkout loads before they pass.
  assert.equal(manifest.scripts['check:hidden-code:branches'], REHEARSAL_STEPS[5][1]);
  assert.equal(manifest.scripts['check:provenance'], REHEARSAL_STEPS[6][1]);
  assert.match(source, /PROVENANCE_EVENT: workflow_dispatch/);

  const checkout = workflowSteps(raw).find((step) => step.name === 'Check out the pinned main SHA');
  assert.match(checkout.text, /^ {8}uses: actions\/checkout@[0-9a-f]{40} # v[0-9.]+$/m);
  assert.match(checkout.text, /^ {10}ref: \$\{\{ inputs\.main_sha \}\}$/m);
  assert.match(checkout.text, /^ {10}fetch-depth: 0$/m);
  assert.match(checkout.text, /^ {10}persist-credentials: false$/m);
  const setup = workflowSteps(raw).find((step) => step.name === 'Set up Node');
  assert.match(
    setup.text,
    /^ {8}uses: actions\/setup-node@[0-9a-f]{40} # v[0-9.]+\n {8}with:\n(?: {10}.*\n)*? {10}package-manager-cache: false\n/m,
  );
  assert.match(setup.text, /^ {10}node-version: "26\.5\.1"$/m);
  assert.doesNotMatch(source, /^\s+cache:/m, 'no setup-node cache input');
  assert.doesNotMatch(raw, /actions\/cache@/, 'no cache action');
  for (const name of ['Prove the pinned SHA is on main', 'Prove the ledger at the pinned SHA matches main']) {
    const step = workflowSteps(raw).find((s) => s.name === name);
    assert.match(step.text, /^ {8}env:\n(?: {10}.*\n)*? {10}MAIN_SHA: \$\{\{ inputs\.main_sha \}\}\n/m);
    assert.match(censusStepScript(raw, name), /^set -euo pipefail$/m);
  }
  assert.doesNotMatch(source, /\bcurl\b|\bwget\b/, 'the rehearsal downloads no tool');
});

test('the rehearsal gives MONGO_BACKUP_R2_* to the fetch step only, and names no production database secret', () => {
  const raw = read(MIGRATION_REHEARSAL);
  const steps = workflowSteps(raw);
  const withSecrets = steps.filter((step) => /\bsecrets\./.test(stripComments(step.text)));
  assert.deepEqual(withSecrets.map((step) => step.name), ['Fetch the archive and verify its checksum']);
  for (const name of stripComments(withSecrets[0].text).matchAll(/secrets\.([A-Z0-9_]+)/g)) {
    assert.match(name[1], /^MONGO_BACKUP_R2_/, `the fetch step may read only MONGO_BACKUP_R2_*, saw ${name[1]}`);
  }
  assert.doesNotMatch(raw.slice(0, raw.indexOf('\n    steps:')), /secrets\./, 'no workflow- or job-level secret');
  assert.match(withSecrets[0].text, /grep -Eq '\^\[0-9a-f\]\{64\}\$'/);
  assert.match(withSecrets[0].text, /sha256sum/);
  for (const banned of [/gogocash-prod/i, /PLANETSCALE/i, /\bNEON_/, /DATABASE_URL/, /PGPASSWORD/, /railway\.app/]) {
    assert.doesNotMatch(raw, banned, `the rehearsal must not reference ${banned}`);
  }
});

test('the rehearsal ledger gate needs a signed PASS entry for each of G1, G2 and decision 6, and fails closed', () => {
  const raw = read(MIGRATION_REHEARSAL);
  const script = censusStepScript(raw, 'Require the signed G1, G2 and decision-6 ledger entries');
  assert.match(script, /^set -euo pipefail$/m);
  assert.match(script, /^node scripts\/check-migration-ledger\.mjs$/m);
  const ids = /^ {2}LEDGER_STEP_IDS: (.+)$/m.exec(stripComments(raw))?.[1].trim() ?? '';
  assert.deepEqual(ids.split(' '), REHEARSAL_LEDGER_STEP_IDS);

  const root = mkdtempSync(join(tmpdir(), 'rehearsal-ledger-gate-'));
  try {
    mkdirSync(join(root, 'scripts'));
    writeFileSync(
      join(root, 'scripts', 'check-migration-ledger.mjs'),
      'process.exit(Number(process.env.LEDGER_CHECK_EXIT ?? 0));\n',
    );
    const entries = join(root, 'docs', 'migration', 'ledger', 'entries');
    const gate = (files, env = {}) => {
      rmSync(entries, { recursive: true, force: true });
      mkdirSync(entries, { recursive: true });
      for (const [name, text] of Object.entries(files)) writeFileSync(join(entries, name), text);
      return spawnSync('bash', ['-c', script], {
        cwd: root,
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '', LEDGER_STEP_IDS: ids, ...env },
      });
    };
    const entry = (stepId, result) =>
      [
        '---',
        `step_id: ${stepId}`,
        'environment: production',
        'plan_digest: none',
        'operator: founder',
        'approver: founder',
        'approval_quote: "approved"',
        'approved_at: 2026-12-01T00:00:00Z',
        'pre_counts: none',
        'post_counts: none',
        'run_id: dashboard',
        `result: ${result}`,
        '---',
        '',
        'Recorded.',
        '',
      ].join('\n');
    const ledger = (stepIds, { unsigned = [], results = {} } = {}) => {
      const files = {};
      for (const id of stepIds) {
        files[`2026-12-01-${id}.md`] = entry(id, results[id] ?? 'PASS');
        if (!unsigned.includes(id)) files[`2026-12-01-${id}.md.sig`] = 'signature\n';
      }
      return files;
    };

    let result = gate(ledger(REHEARSAL_LEDGER_STEP_IDS));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^ledger: signed PASS entries for /m);

    result = gate({});
    assert.equal(result.status, 1, 'an empty ledger must fail closed');
    assert.match(result.stderr, new RegExp(`step id\\(s\\): ${REHEARSAL_LEDGER_STEP_IDS.join(', ')}$`, 'm'));

    // The census's decision-1 entry is not decision 6.
    result = gate(ledger([...REHEARSAL_LEDGER_STEP_IDS.slice(0, 2), 'decision-1-d0-timing']));
    assert.equal(result.status, 1, 'decision 1 does not stand in for decision 6');

    for (const id of REHEARSAL_LEDGER_STEP_IDS) {
      result = gate(ledger(REHEARSAL_LEDGER_STEP_IDS.filter((other) => other !== id)));
      assert.equal(result.status, 1, `${id} missing`);
      assert.match(result.stderr, new RegExp(`step id\\(s\\): ${escapeRegExp(id)}$`, 'm'));
      result = gate(ledger(REHEARSAL_LEDGER_STEP_IDS, { unsigned: [id] }));
      assert.equal(result.status, 1, `${id} unsigned`);
      result = gate(ledger(REHEARSAL_LEDGER_STEP_IDS, { results: { [id]: 'FAIL' } }));
      assert.equal(result.status, 1, `${id} FAIL`);
    }

    // A failed or unverifiable signature check stops the step first.
    for (const code of ['1', '2']) {
      result = gate(ledger(REHEARSAL_LEDGER_STEP_IDS), { LEDGER_CHECK_EXIT: code });
      assert.equal(result.status, Number(code), `checker exit ${code}`);
      assert.doesNotMatch(result.stdout, /ledger: signed PASS/);
    }
    result = gate(ledger(REHEARSAL_LEDGER_STEP_IDS), { LEDGER_STEP_IDS: '' });
    assert.equal(result.status, 1, 'no configured step ids must fail closed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the rehearsal installs only the loader closure and asserts it with the shared install-closure CLI', () => {
  // pg 8.23.1 (decision 17, this workspace only), bson for the archive reader
  // and ajv for validateContract are the runtime needs: no root workspace and
  // no lifecycle scripts. The CLI derives the exact installed set, including
  // what npm keeps under --omit=dev, from package-lock.json, and denies PGlite,
  // compilers and test runners.
  const raw = read(MIGRATION_REHEARSAL);
  const install = censusStepScript(raw, 'Install only the loader dependency closure');
  assert.match(
    install,
    /npm ci --ignore-scripts --omit=dev --no-audit --no-fund \\\n\s+--workspace @gogocash\/migration-loader --workspace @gogocash\/data-model --workspace @gogocash\/db\n/,
  );
  assert.doesNotMatch(install, /include-workspace-root|--include=dev/);
  assertInstallClosureStep(raw, 'Install only the loader dependency closure', [
    '@gogocash/migration-loader',
    '@gogocash/data-model',
    '@gogocash/db',
  ]);

  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(JSON.parse(read('apps/migration-loader/package.json')).dependencies?.pg, '8.23.1');
  assert.deepEqual(lock.packages['apps/migration-loader'].dependencies, { pg: '8.23.1' });
  assert.equal(lock.packages['node_modules/pg'].version, '8.23.1');
  assert.deepEqual(lock.packages['packages/data-model'].dependencies, { bson: '7.3.1' });
  assert.deepEqual(lock.packages['packages/db'].dependencies, { ajv: lock.packages['node_modules/ajv'].version });
});

test('the rehearsal checks the exact loader arguments, with a per-run HMAC key, before the fetch', () => {
  const raw = read(MIGRATION_REHEARSAL);
  const checked = loaderArgs(raw, 'Check the loader arguments at the pinned SHA');
  const load = loaderArgs(raw, 'Load the archive');
  assert.deepEqual(checked.slice(0, 2), ['load', '--check-args']);
  assert.deepEqual([checked[0], ...checked.slice(2)], load, 'the check must pass exactly the arguments of the load');
  assert.deepEqual(load, [
    'load',
    '--archive',
    '"$ARCHIVE_PATH"',
    '--archive-key',
    '"$ARCHIVE_KEY"',
    '--expect-db',
    '"$LOADER_EXPECT_DB"',
    '--target',
    'psql',
    '--psql',
    '"$RUNNER_TEMP/psql"',
    '--hmac-key-file',
    '"$RUNNER_TEMP/hmac.key"',
    '--out',
    '"$LOAD_OUT"',
  ]);
  const check = censusStepScript(raw, 'Check the loader arguments at the pinned SHA');
  assert.match(check, /^set -euo pipefail$/m);
  assert.match(check, /^umask 077$/m);
  assert.match(check, /^openssl rand -hex 32 > "\$RUNNER_TEMP\/hmac\.key"$/m);
  assert.ok(check.indexOf('umask 077') < check.indexOf('openssl rand'), 'the key file is private from creation');
  assert.ok(check.indexOf('openssl rand') < check.indexOf(LOADER_CLI), 'the key exists before the check reads it');
  for (const stepName of [
    'Check the loader arguments at the pinned SHA',
    'Load the archive',
    'Verify the load',
    'Write the rehearsal record',
  ]) {
    const step = workflowSteps(raw).find((s) => s.name === stepName);
    assert.match(
      step.text,
      /^ {8}env:\n(?: {10}.*\n)*? {10}ARCHIVE_KEY: \$\{\{ inputs\.archive_key \}\}\n/m,
      `${stepName} must take ARCHIVE_KEY from inputs.archive_key in env`,
    );
    assert.doesNotMatch(step.text, /secrets\./, `${stepName} must not see a secret`);
  }
  // The key is created by the check, read by the load and the verify, and
  // shredded by the cleanup; no step prints it or copies it anywhere. It is
  // the disposition key for hmac register rows, so the verify must use the
  // load's key to dispose the archive exactly as the load did. The report
  // ids use a separate fresh key in each command and never join.
  assert.deepEqual(
    workflowSteps(raw)
      .filter((step) => step.text.includes('hmac.key'))
      .map((step) => step.name),
    [
      'Check the loader arguments at the pinned SHA',
      'Load the archive',
      'Verify the load',
      'Remove the containers and shred the archive',
    ],
  );
  assert.equal((check.match(/hmac\.key/g) ?? []).length, 2, 'the check writes the key once and passes it once');
  assert.doesNotMatch(raw, /\b(?:cat|echo|printf|cp|mv|tee)\b[^\n]*hmac\.key/);
});

test('the rehearsal postgres 18 is digest-pinned, C.UTF-8 and has no network', () => {
  const raw = read(MIGRATION_REHEARSAL);
  const start = censusStepScript(raw, 'Start postgres 18 with no network');
  assert.match(start, /^set -euo pipefail$/m);
  assert.ok(start.includes('docker run -d --network none'), 'no network from the start');
  assert.ok(start.includes(REHEARSAL_POSTGRES_IMAGE), 'the sync-bridge postgres 18.6 digest');
  assert.ok(
    start.includes(`-e POSTGRES_INITDB_ARGS='--locale-provider=builtin --locale=C.UTF-8 --encoding=UTF8'`),
    'initdb with the builtin C.UTF-8 locale',
  );
  assert.match(start, /-v "\$RUNNER_TEMP\/pgsock:\/var\/run\/postgresql"/);
  assert.doesNotMatch(start, /--publish|\s-p\s+\d|--network(?!\s+none)\s|network connect/, 'no port and no network');
  assert.doesNotMatch(start, /POSTGRES_PASSWORD/, 'no password: the socket is the only way in');
  // The locale is asserted on the running server, not just requested.
  assert.match(start, /datlocprovider::text/, 'datlocprovider is "char"; cast it or || is ambiguous on postgres 18');
  assert.match(start, /C\.UTF-8/);
  // psql runs inside the container; the loader's pg client uses the socket.
  assert.match(start, /docker exec -i /);
  assert.match(start, /\$RUNNER_TEMP\/psql/);
  assert.match(start, /PGHOST=%s\\n' "\$RUNNER_TEMP\/pgsock"|PGHOST=\$RUNNER_TEMP\/pgsock/);
  assert.match(start, /PG_CONTAINER_NAME=/);
  for (const image of raw.matchAll(/\bpostgres:[0-9][^\s"']*/g)) {
    assert.equal(image[0], REHEARSAL_POSTGRES_IMAGE, 'every postgres image is the pinned digest');
  }
});

test('the rehearsal verifies the load, writes a value-free record and always cleans up', () => {
  const raw = read(MIGRATION_REHEARSAL);
  const verify = loaderArgs(raw, 'Verify the load');
  assert.equal(verify[0], 'verify');
  const pairs = (args) => {
    const out = {};
    for (let i = 1; i < args.length; i += 2) out[args[i]] = args[i + 1];
    return out;
  };
  // verify takes the load's common flags (a psql target needs the archive
  // key) plus the load report, and re-reads the same archive with the same
  // per-run disposition HMAC key, so it disposes the archive exactly as the
  // load did.
  const load = pairs(loaderArgs(raw, 'Load the archive'));
  const { '--out': loadOut, ...common } = load;
  assert.equal(loadOut, '"$LOAD_OUT"');
  assert.deepEqual(pairs(verify), {
    ...common,
    '--load-report': '"$LOAD_OUT/load-report.json"',
    '--out': '"$VERIFY_OUT"',
  });
  const record = loaderArgs(raw, 'Write the rehearsal record');
  assert.equal(record[0], 'runbook');
  // runbook writes one markdown file, named by --out.
  assert.deepEqual(Object.keys(pairs(record)).sort(), [
    '--archive-key',
    '--freeze-window-minutes',
    '--load-report',
    '--out',
    '--rehearsal',
    '--target-kind',
    '--verify-report',
  ]);
  assert.equal(pairs(record)['--load-report'], '"$LOAD_OUT/load-report.json"');
  assert.equal(pairs(record)['--verify-report'], '"$VERIFY_OUT/verify-report.json"');
  assert.equal(pairs(record)['--archive-key'], '"$ARCHIVE_KEY"');
  assert.equal(pairs(record)['--out'], '"$RECORD_OUT"');
  assert.match(stripComments(raw), /^ {2}RECORD_OUT: \/tmp\/rehearsal-out\/[a-z-]+\.md$/m);
  assert.equal(pairs(record)['--rehearsal'], '"$REHEARSAL"');
  const recordStep = workflowSteps(raw).find((step) => step.name === 'Write the rehearsal record');
  assert.match(recordStep.text, /^ {8}env:\n(?: {10}.*\n)*? {10}REHEARSAL: \$\{\{ inputs\.rehearsal \}\}\n/m);
  assert.equal(pairs(record)['--target-kind'], 'ephemeral-postgres-17');
  assert.equal(pairs(record)['--freeze-window-minutes'], '"$FREEZE_WINDOW_MINUTES"');

  const upload = workflowSteps(raw).find((step) => step.name === 'Upload the value-free reports');
  assert.match(
    upload.text,
    /^ {8}uses: actions\/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a # v7\.0\.1$/m,
  );
  assert.match(upload.text, /^ {10}retention-days: 7$/m);
  assert.match(upload.text, /^ {10}if-no-files-found: error$/m);
  const path = /^ {10}path: (\S+)$/m.exec(upload.text)?.[1];
  assert.ok(path, 'the upload names one directory');
  assert.doesNotMatch(path, /rehearsal\/|archive|hmac|pgsock|RUNNER_TEMP/, 'only the report directory is uploaded');

  const cleanup = workflowSteps(raw).find((step) => step.name === 'Remove the containers and shred the archive');
  assert.match(cleanup.text, /^ {8}if: \$\{\{ always\(\) \}\}$/m);
  const script = censusStepScript(raw, 'Remove the containers and shred the archive');
  assert.match(script, /docker rm -f -v "\$PG_CONTAINER_NAME"/);
  assert.match(script, /shred -u/);
  assert.match(script, /hmac\.key/, 'the per-run HMAC key is shredded too');
  assert.match(script, /rm -rf "\$REHEARSAL_WORK_DIR"/);
});

// The rehearsal's step scripts, run as written against a stub loader in a
// temporary root: the stub refuses an --out whose parent is missing, as the
// loader's guard does (OUT_PARENT_MISSING), and exits with STUB_EXIT.
const REHEARSAL_STUB_LOADER = `import { existsSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
const args = process.argv.slice(2);
const flag = (name) => args[args.indexOf(name) + 1];
let parent = null;
try {
  parent = statSync(dirname(flag('--out')));
} catch {}
if (parent === null || !parent.isDirectory()) {
  console.error(args[0] + ': OUT_PARENT_MISSING');
  process.exit(2);
}
if (args.includes('--hmac-key-file') && !existsSync(flag('--hmac-key-file'))) {
  console.error(args[0] + ': hmac-key-unreadable');
  process.exit(2);
}
console.log(args[0] + ': parent mode ' + (parent.mode & 0o777).toString(8));
process.exit(Number(process.env.STUB_EXIT ?? 0));
`;

/** The workflow env's /tmp paths, keyed by name. */
const rehearsalTmpEnv = (raw) =>
  Object.fromEntries(
    [...stripComments(raw).matchAll(/^ {2}([A-Z_]+): (\/tmp\/\S+)$/gm)].map((match) => [match[1], match[2].trim()]),
  );

/** A temporary root with the stub loader, and a runner for a rehearsal step script inside it. */
function rehearsalStepSandbox(raw) {
  const root = mkdtempSync(join(tmpdir(), 'rehearsal-steps-'));
  mkdirSync(join(root, 'apps', 'migration-loader', 'bin'), { recursive: true });
  writeFileSync(join(root, 'package.json'), '{"type":"module"}\n');
  writeFileSync(join(root, 'apps', 'migration-loader', 'bin', 'migration-loader.ts'), REHEARSAL_STUB_LOADER);
  mkdirSync(join(root, 'tmp'));
  mkdirSync(join(root, 'runner'));
  const env = { PATH: process.env.PATH ?? '', RUNNER_TEMP: join(root, 'runner'), GITHUB_OUTPUT: join(root, 'output') };
  for (const [name, value] of Object.entries(rehearsalTmpEnv(raw))) env[name] = join(root, value);
  env.ARCHIVE_KEY = 'mongo/railway-2026-10-01T044029Z.archive.gz';
  env.LOADER_EXPECT_DB = 'gogocash';
  const run = (stepName, extra = {}) => {
    writeFileSync(env.GITHUB_OUTPUT, '');
    const result = spawnSync('bash', ['-c', censusStepScript(raw, stepName)], {
      cwd: root,
      encoding: 'utf8',
      env: { ...env, ...extra },
    });
    return { ...result, output: readFileSync(env.GITHUB_OUTPUT, 'utf8') };
  };
  return { root, env, run };
}

test('the rehearsal creates its private report directory before the argument check, so every --out has its parent', () => {
  const raw = read(MIGRATION_REHEARSAL);
  const paths = rehearsalTmpEnv(raw);
  assert.ok(paths.REHEARSAL_OUT_DIR, 'REHEARSAL_OUT_DIR is a /tmp path');
  for (const name of ['LOAD_OUT', 'VERIFY_OUT', 'RECORD_OUT']) {
    assert.equal(dirname(paths[name]), paths.REHEARSAL_OUT_DIR, `${name} sits directly in REHEARSAL_OUT_DIR`);
  }
  const check = censusStepScript(raw, 'Check the loader arguments at the pinned SHA');
  assert.match(check, /^mkdir -p "\$REHEARSAL_OUT_DIR"$/m);
  assert.ok(check.indexOf('umask 077') < check.indexOf('mkdir -p "$REHEARSAL_OUT_DIR"'), 'the directory is private from creation');
  assert.ok(check.indexOf('mkdir -p "$REHEARSAL_OUT_DIR"') < check.indexOf(LOADER_CLI), 'it exists before the check');

  const sandbox = rehearsalStepSandbox(raw);
  try {
    const result = sandbox.run('Check the loader arguments at the pinned SHA');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^load: parent mode 700$/m);
  } finally {
    rmSync(sandbox.root, { recursive: true, force: true });
  }
});

test('a failed load or verify keeps its value-free reports: exit codes are step outputs, the upload still runs and a last step fails the job', () => {
  const raw = read(MIGRATION_REHEARSAL);
  const step = (name) => workflowSteps(raw).find((s) => s.name === name).text;
  assert.match(step('Load the archive'), /^ {8}id: load$/m);
  assert.match(step('Verify the load'), /^ {8}id: verify$/m);
  assert.match(step('Verify the load'), /^ {8}if: \$\{\{ steps\.load\.outputs\.exit_code == '0' \}\}$/m);
  assert.match(
    step('Write the rehearsal record'),
    /^ {8}if: \$\{\{ steps\.verify\.outputs\.exit_code == '0' \|\| steps\.verify\.outputs\.exit_code == '1' \}\}$/m,
  );
  // The census uploads on its findings exit; the rehearsal uploads whenever
  // the load wrote its report, PASS or FAIL, even after a later step failed.
  assert.match(
    step('Upload the value-free reports'),
    /^ {8}if: \$\{\{ always\(\) && \(steps\.load\.outputs\.exit_code == '0' \|\| steps\.load\.outputs\.exit_code == '1'\) \}\}$/m,
  );
  assert.match(
    step('Fail when the load or the verify failed'),
    /^ {8}if: \$\{\{ steps\.load\.outputs\.exit_code == '1' \|\| steps\.verify\.outputs\.exit_code == '1' \}\}$/m,
  );
  assert.match(censusStepScript(raw, 'Fail when the load or the verify failed'), /^exit 1$/m);

  // The load and verify scripts, run as written: exit 0 or 1 (a report was
  // written) is recorded and the step passes; anything else stops the job.
  const sandbox = rehearsalStepSandbox(raw);
  try {
    assert.equal(sandbox.run('Check the loader arguments at the pinned SHA').status, 0);
    for (const name of ['Load the archive', 'Verify the load']) {
      for (const [stubExit, stepStatus] of [
        ['0', 0],
        ['1', 0],
        ['2', 2],
      ]) {
        const result = sandbox.run(name, { STUB_EXIT: stubExit });
        assert.equal(result.status, stepStatus, `${name} with loader exit ${stubExit}: ${result.stderr}`);
        assert.equal(result.output, `exit_code=${stubExit}\n`, `${name} records loader exit ${stubExit}`);
      }
    }
  } finally {
    rmSync(sandbox.root, { recursive: true, force: true });
  }
});

test('the loader spool, which holds disposed rows in plaintext, lives under the work directory the cleanup shreds', () => {
  const raw = read(MIGRATION_REHEARSAL);
  const workDir = rehearsalTmpEnv(raw).REHEARSAL_WORK_DIR;
  assert.equal(workDir, '/tmp/rehearsal');
  for (const name of ['Load the archive', 'Verify the load']) {
    const step = workflowSteps(raw).find((s) => s.name === name);
    assert.match(step.text, new RegExp(`^ {8}env:\\n(?: {10}.*\\n)*? {10}TMPDIR: ${escapeRegExp(workDir)}\\n`, 'm'), `${name} spools under ${workDir}`);
  }
  assert.match(censusStepScript(raw, 'Fetch the archive and verify its checksum'), /^mkdir -p "\$REHEARSAL_WORK_DIR"$/m);
  const cleanup = censusStepScript(raw, 'Remove the containers and shred the archive');
  assert.match(cleanup, /^ {2}find "\$REHEARSAL_WORK_DIR" -type f -exec shred -u \{\} \+$/m);
});

// The D2 full-snapshot round trip (#3025) follows the census template: it
// reads a production archive, so every gate the census runs before its fetch
// runs here too, in the same order. The round trip itself runs the
// data-model test:roundtrip CLI in the repository's digest-pinned Node image
// with no network, and its W0 canary rides through the CLI (--canary-file).
const ROUNDTRIP_LEDGER_STEP_IDS = ['g1-processor-transfer-update', 'g2-branch-protection', 'decision-6-relation-v1'];
const ROUNDTRIP_CLI = 'node packages/data-model/bin/roundtrip.ts';
const ROUNDTRIP_NODE_IMAGE = `node:26.5.1-slim@${NODE_SLIM_DIGEST}`;
const ROUNDTRIP_RUN_STEP = 'Run the round trip with no network';
const ROUNDTRIP_SCAN_STEP = 'Scan every round-trip sink for the canary token';
// [step name, a marker its run block must contain (null for a uses: step)].
const ROUNDTRIP_STEPS = [
  ['Guard the dispatch inputs', '"$LEDGER_ACK" != "$LEDGER_ACK_PHRASE"'],
  ['Check out the pinned main SHA', null],
  ['Set up Node', null],
  ['Prove the pinned SHA is on main', 'git merge-base --is-ancestor "$MAIN_SHA" refs/remotes/origin/main'],
  [
    'Prove the ledger at the pinned SHA matches main',
    'git diff --quiet "$MAIN_SHA" refs/remotes/origin/main -- docs/migration/ledger',
  ],
  ['Scan every branch for hidden code', 'node scripts/check-hidden-code.mjs --each-ref refs/remotes/origin/'],
  ['Verify lane commit provenance', 'node scripts/check-commit-provenance.mjs'],
  ['Require the signed G1, G2 and decision-6 ledger entries', 'node scripts/check-migration-ledger.mjs'],
  [REPOSITORY_NPM_STEP, `npm install --global npm@${repositoryNpmVersion}`],
  ['Install only the round-trip dependency closure', 'npm ci --ignore-scripts'],
  ['Plant the W0 canary', `${CANARY_SCAN_CLI} plant`],
  ['Check the round-trip arguments at the pinned SHA', `${ROUNDTRIP_CLI} --check-args`],
  ['Pull the pinned Node image', 'docker pull'],
  ['Fetch the archive and verify its checksum', 'aws s3 cp'],
  [ROUNDTRIP_RUN_STEP, 'docker run'],
  ['Round-trip summary', '"$ROUNDTRIP_SINK_DIR/summary.md"'],
  [ROUNDTRIP_SCAN_STEP, `${CANARY_SCAN_CLI} scan`],
  ['Upload the value-free round-trip report', null],
  ['Publish the round-trip summary', 'GITHUB_STEP_SUMMARY'],
  ['Fail when the round trip found failures', 'exit 1'],
  ['Shred the archive and remove the container', 'shred -u'],
];

test('the migration round-trip workflow is dispatch-only and waits on the G1, G2 and decision-6 ledger (#3025)', () => {
  // The full-snapshot round trip reads a production archive. It is written
  // and pinned now but never dispatched before G1 (#3031), G2 (#2785) and
  // decision 6 (#3036) are ledgered: no schedule, push or PR trigger may
  // reach it, and the dispatcher must type the acknowledgement.
  const raw = read(MIGRATION_ROUNDTRIP);
  const source = stripComments(raw);
  const on = /^on:\n((?: {2,}.*\n|\n)+)/m.exec(source);
  assert.ok(on, 'the round-trip workflow must declare its triggers');
  assert.deepEqual(
    [...on[1].matchAll(/^ {2}([a-z_]+):/gm)].map((match) => match[1]),
    ['workflow_dispatch'],
    'workflow_dispatch must be the only trigger',
  );
  assert.deepEqual(
    [...on[1].matchAll(/^ {6}([a-z_]+):$/gm)].map((match) => match[1]),
    ['archive_key', 'main_sha', 'ledger_ack'],
    'exactly the three dispatch inputs',
  );
  for (const input of ['archive_key', 'main_sha', 'ledger_ack']) {
    assert.match(
      on[1],
      new RegExp(`^ {6}${input}:\\n(?: {8}.*\\n)*? {8}required: true\\n`, 'm'),
      `${input} must be a required input`,
    );
  }
  assert.match(source, /^ {2}LEDGER_ACK_PHRASE: G1 G2 decision-6 ledgered$/m);
  assert.match(source, new RegExp(`^ {2}LEDGER_STEP_IDS: ${ROUNDTRIP_LEDGER_STEP_IDS.join(' ')}$`, 'm'));
  assert.match(source, /^ {2}BACKUP_LABEL: railway$/m);
  assert.match(source, /^permissions:\n {2}contents: read\n(?!\s{2}\S)/m);
  assert.doesNotMatch(source, /:\s*write\b/, 'the round trip needs no write permission');
  assert.match(source, /concurrency:\s*\n\s*group: migration-roundtrip\s*\n\s*cancel-in-progress: false/);
  assert.match(source, /^ {4}timeout-minutes: \d+$/m);
  assert.match(source, /^ {4}runs-on: depot-ubuntu-24\.04(?:-\d+)?$/m);
  const jobs = source.slice(source.indexOf('\njobs:\n'));
  assert.deepEqual([...jobs.matchAll(/^ {2}([a-z0-9_-]+):\s*$/gm)].map((match) => match[1]), ['roundtrip'], 'one job');
  assert.match(
    read(DEPOT_WORKFLOWS_README),
    /^\| `migration-roundtrip\.yml` \| manual \(main only\)[^|\n]*\| [^|\n]+\| read-only `MONGO_BACKUP_R2_\*` \|$/m,
    'the workflows README must list the round-trip workflow, its trigger and its secrets',
  );
  const index = read('docs/migration/README.md');
  for (const id of ROUNDTRIP_LEDGER_STEP_IDS) {
    assert.ok(index.includes(`\`${id}\``), `docs/migration/README.md must document the ${id} ledger step id`);
  }

  const steps = workflowSteps(raw);
  assert.ok(
    raw.split('\n').every((line) => !/^ {6}- (?!name: )/.test(line)),
    'every round-trip step must be named, so the step contracts below can find it',
  );
  // Inputs reach scripts through env only: a ${{ inputs.* }} inside run is
  // script injection.
  for (const step of steps) {
    if (!step.text.includes('        run: |')) continue;
    const run = step.text.slice(step.text.indexOf('        run: |'));
    assert.doesNotMatch(run, /\$\{\{\s*(?:inputs|github\.event)\./, `${step.name} interpolates an input`);
  }

  // The guard, run as written: only main, the exact phrase, a 40-hex SHA and
  // an exact archive key get through.
  const guard = censusStepScript(raw, 'Guard the dispatch inputs');
  const good = {
    GITHUB_REF: 'refs/heads/main',
    LEDGER_ACK: 'G1 G2 decision-6 ledgered',
    LEDGER_ACK_PHRASE: 'G1 G2 decision-6 ledgered',
    MAIN_SHA: 'a'.repeat(40),
    ARCHIVE_KEY: 'mongo/railway-2026-10-01T044029Z.archive.gz',
    BACKUP_LABEL: 'railway',
  };
  const runGuard = (env) =>
    spawnSync('bash', ['-c', guard], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', ...good, ...env } });
  const ok = runGuard({});
  assert.equal(ok.status, 0, ok.stdout);
  for (const bad of [
    { GITHUB_REF: 'refs/heads/feature' },
    { LEDGER_ACK: 'G1 G2 decision-1 ledgered' },
    { LEDGER_ACK: '' },
    { MAIN_SHA: 'a'.repeat(39) },
    { MAIN_SHA: 'A'.repeat(40) },
    { ARCHIVE_KEY: 'mongo/railway-2026-10-01T044029Z.archive.gz; touch x' },
    { ARCHIVE_KEY: 'mongo/other-2026-10-01T044029Z.archive.gz' },
    { ARCHIVE_KEY: 'mongo/.incoming/railway-2026-10-01T044029Z.archive.gz' },
    { ARCHIVE_KEY: '../mongo/railway-2026-10-01T044029Z.archive.gz' },
  ]) {
    const result = runGuard(bad);
    assert.equal(result.status, 1, `the guard must refuse ${JSON.stringify(bad)}`);
    assert.match(result.stdout, /^::error::/m);
  }
});

test('the round trip runs the census gates in the census order: tripwires, the ledger and an --ignore-scripts install before the fetch (#3025)', () => {
  const raw = read(MIGRATION_ROUNDTRIP);
  const census = read(MIGRATION_CENSUS);
  const source = stripComments(raw);
  const manifest = JSON.parse(read('package.json'));
  assert.deepEqual(
    workflowSteps(raw).map((step) => step.name),
    ROUNDTRIP_STEPS.map(([name]) => name),
    'the round-trip steps, in this exact order',
  );
  for (const [name, marker] of ROUNDTRIP_STEPS) {
    if (marker !== null) assert.ok(censusStepScript(raw, name).includes(marker), `${name} must run ${marker}`);
  }
  // The tripwires run with node alone, exactly as package.json defines them,
  // so no npm configuration from the checkout loads before they pass.
  assert.equal(manifest.scripts['check:hidden-code:branches'], ROUNDTRIP_STEPS[5][1]);
  assert.equal(manifest.scripts['check:provenance'], ROUNDTRIP_STEPS[6][1]);
  assert.match(source, /PROVENANCE_EVENT: workflow_dispatch/);

  const checkout = workflowSteps(raw).find((step) => step.name === 'Check out the pinned main SHA');
  assert.match(checkout.text, /^ {8}uses: actions\/checkout@[0-9a-f]{40} # v[0-9.]+$/m);
  assert.match(checkout.text, /^ {10}ref: \$\{\{ inputs\.main_sha \}\}$/m);
  assert.match(checkout.text, /^ {10}fetch-depth: 0$/m);
  assert.match(checkout.text, /^ {10}persist-credentials: false$/m);
  const setup = workflowSteps(raw).find((step) => step.name === 'Set up Node');
  assert.match(
    setup.text,
    /^ {8}uses: actions\/setup-node@[0-9a-f]{40} # v[0-9.]+\n {8}with:\n(?: {10}.*\n)*? {10}package-manager-cache: false\n/m,
  );
  assert.match(setup.text, /^ {10}node-version: "26\.5\.1"$/m);
  assert.doesNotMatch(source, /^\s+cache:/m, 'no setup-node cache input');
  assert.doesNotMatch(raw, /actions\/cache@/, 'no cache action');
  assert.doesNotMatch(source, /\bcurl\b|\bwget\b/, 'the round trip downloads no tool');

  // The pinned-SHA, ledger-equality and ledger-gate scripts are the census's
  // word for word, so the census tests' behavioural proofs cover them here.
  for (const [mine, theirs] of [
    ['Prove the pinned SHA is on main', 'Prove the pinned SHA is on main'],
    ['Prove the ledger at the pinned SHA matches main', 'Prove the ledger at the pinned SHA matches main'],
    ['Require the signed G1, G2 and decision-6 ledger entries', 'Require the signed G1, G2 and decision-1 ledger entries'],
  ]) {
    assert.equal(censusStepScript(raw, mine), censusStepScript(census, theirs), `${mine} must run the census script`);
  }
  for (const name of ['Prove the pinned SHA is on main', 'Prove the ledger at the pinned SHA matches main']) {
    const step = workflowSteps(raw).find((s) => s.name === name);
    assert.match(step.text, /^ {8}env:\n(?: {10}.*\n)*? {10}MAIN_SHA: \$\{\{ inputs\.main_sha \}\}\n/m);
  }

  // data-model and db: the CLI checks every namespace's code contract with
  // packages/db's validateContract, which needs ajv, and data-model alone
  // installs no ajv (re-measured with npm 11.19.1 and 12.0.1: 28 packages
  // without ajv, 33 with db, the census fixture's set).
  assertInstallClosureStep(raw, 'Install only the round-trip dependency closure', ['@gogocash/data-model', '@gogocash/db']);
  assert.match(
    read('packages/data-model/src/roundtrip/namespaces.ts'),
    /^import \{ validateContract \} from "\.\.\/\.\.\/\.\.\/db\/src\/validate-contract\.ts";$/m,
  );
  assert.match(read('packages/db/src/validate-contract.ts'), /^import \{ Ajv2020 \} from "ajv\/dist\/2020\.js";$/m);
});

test('the round trip gives MONGO_BACKUP_R2_* to the fetch step only, and names no production database secret (#3025)', () => {
  const raw = read(MIGRATION_ROUNDTRIP);
  const steps = workflowSteps(raw);
  const withSecrets = steps.filter((step) => /\bsecrets\./.test(stripComments(step.text)));
  assert.deepEqual(withSecrets.map((step) => step.name), ['Fetch the archive and verify its checksum']);
  for (const name of stripComments(withSecrets[0].text).matchAll(/secrets\.([A-Z0-9_]+)/g)) {
    assert.match(name[1], /^MONGO_BACKUP_R2_/, `the fetch step may read only MONGO_BACKUP_R2_*, saw ${name[1]}`);
  }
  assert.doesNotMatch(raw.slice(0, raw.indexOf('\n    steps:')), /secrets\./, 'no workflow- or job-level secret');
  assert.match(withSecrets[0].text, /grep -Eq '\^\[0-9a-f\]\{64\}\$'/);
  assert.match(withSecrets[0].text, /sha256sum/);
  assert.match(censusStepScript(raw, 'Fetch the archive and verify its checksum'), /^mkdir -p "\$ROUNDTRIP_WORK_DIR"$/m);
  for (const banned of [/gogocash-prod/i, /PLANETSCALE/i, /\bNEON_/, /DATABASE_URL/, /PGPASSWORD/, /railway\.app/]) {
    assert.doesNotMatch(raw, banned, `the round trip must not reference ${banned}`);
  }
});

test('the round trip checks its exact arguments with the pinned CLI before the fetch, and runs test:roundtrip (#3025)', () => {
  // A dispatch whose invocation the pinned CLI would refuse (an archive not
  // newer than the last ledgered apply, an unusable canary file, a failing
  // self-test) stops before production bytes are fetched. Both steps pass
  // the same arguments.
  const raw = read(MIGRATION_ROUNDTRIP);
  const checked = commandArgs(censusStepScript(raw, 'Check the round-trip arguments at the pinned SHA'), ROUNDTRIP_CLI);
  const run = commandArgs(censusStepScript(raw, ROUNDTRIP_RUN_STEP), ROUNDTRIP_CLI);
  assert.equal(checked[0], '--check-args');
  assert.deepEqual(checked.slice(1), run, 'the check must pass exactly the arguments of the round trip');
  assert.deepEqual(run, [
    '--snapshot',
    '"$ARCHIVE_PATH"',
    '--archive-key',
    '"$ARCHIVE_KEY"',
    '--canary-file',
    '"$ROUNDTRIP_CANARY_DIR/canary.bson"',
    '--relation',
    'v1',
  ]);
  // packages/data-model's test:roundtrip (plan §14), run with node from the
  // repository root: npm inside the networkless container would be the
  // image's npm, which the root devEngines gate does not pin.
  const dataModel = JSON.parse(read('packages/data-model/package.json'));
  assert.equal(dataModel.scripts['test:roundtrip'], 'node bin/roundtrip.ts');
  const source = stripComments(raw);
  assert.match(source, /^ {2}ROUNDTRIP_WORK_DIR: \/tmp\/roundtrip$/m);
  assert.match(source, /^ {2}ARCHIVE_PATH: \/tmp\/roundtrip\/backup\.archive\.gz$/m);
  // The archive rule (#3027) reads the key's stamp, so both steps take the
  // guarded input through env and hold no secret.
  for (const stepName of ['Check the round-trip arguments at the pinned SHA', ROUNDTRIP_RUN_STEP]) {
    const step = workflowSteps(raw).find((s) => s.name === stepName);
    assert.match(
      step.text,
      /^ {8}env:\n(?: {10}.*\n)*? {10}ARCHIVE_KEY: \$\{\{ inputs\.archive_key \}\}\n/m,
      `${stepName} must take ARCHIVE_KEY from inputs.archive_key in env`,
    );
    assert.doesNotMatch(step.text, /secrets\./, `${stepName} must not see a secret`);
  }
  assert.match(censusStepScript(raw, 'Check the round-trip arguments at the pinned SHA'), /^set -euo pipefail$/m);
});

test('the round trip runs in the digest-pinned Node image with no network, read-only mounts and no privilege (#3025)', () => {
  const raw = read(MIGRATION_ROUNDTRIP);
  const source = stripComments(raw);
  assert.match(source, new RegExp(`^ {2}ROUNDTRIP_NODE_IMAGE: ${escapeRegExp(ROUNDTRIP_NODE_IMAGE)}$`, 'm'));
  assert.match(read('apps/sync-bridge/Dockerfile'), new RegExp(`^FROM ${escapeRegExp(ROUNDTRIP_NODE_IMAGE)}`, 'm'));

  // Pulled before the archive is on disk, and proven before it is used: its
  // Node is the setup-node version, and --network none leaves it no
  // interface but loopback.
  const pull = censusStepScript(raw, 'Pull the pinned Node image');
  assert.match(pull, /^set -euo pipefail$/m);
  assert.match(pull, /^docker pull --quiet "\$ROUNDTRIP_NODE_IMAGE" >\/dev\/null$/m);
  assert.match(pull, /"\$version" != "v26\.5\.1"/);
  assert.match(pull, /docker run --rm --network none "\$ROUNDTRIP_NODE_IMAGE" node -e /);
  const pullStep = workflowSteps(raw).find((s) => s.name === 'Pull the pinned Node image');
  assert.doesNotMatch(pullStep.text, /secrets\.|^ {8}(?:if|env):/m);

  const script = censusStepScript(raw, ROUNDTRIP_RUN_STEP);
  const docker = commandArgs(script, 'docker run');
  const image = docker.indexOf('"$ROUNDTRIP_NODE_IMAGE"');
  assert.notEqual(image, -1, 'the round trip runs in ROUNDTRIP_NODE_IMAGE');
  assert.deepEqual(docker.slice(0, image), [
    '--rm',
    '--name',
    '"$container"',
    '--network',
    'none',
    '--read-only',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--user',
    '"$runner_ids"',
    '--volume',
    '"$GITHUB_WORKSPACE:$GITHUB_WORKSPACE:ro"',
    '--volume',
    '"$ROUNDTRIP_WORK_DIR:$ROUNDTRIP_WORK_DIR:ro"',
    '--volume',
    // canary.bson only: the token file never enters the container.
    '"$ROUNDTRIP_CANARY_DIR/canary.bson:$ROUNDTRIP_CANARY_DIR/canary.bson:ro"',
    '--workdir',
    '"$GITHUB_WORKSPACE"',
  ]);
  assert.deepEqual(docker.slice(image + 1, image + 3), ROUNDTRIP_CLI.split(' '));
  assert.match(script, /^runner_ids="\$\(id -u\):\$\(id -g\)"$/m);
  assert.match(script, /^printf 'ROUNDTRIP_CONTAINER_NAME=%s\\n' "\$container" >> "\$GITHUB_ENV"$/m);
  // The report and stderr go to files, never to the job log: the canary scan
  // reads them first.
  assert.match(script, /^\} >"\$ROUNDTRIP_OUT_DIR\/roundtrip\.json" 2>"\$ROUNDTRIP_SINK_DIR\/roundtrip-stderr\.log"$/m);
  assert.doesNotMatch(stripComments(script), /\btee\b/);
  assert.equal((source.match(/docker run /g) ?? []).length, 3, 'two image checks and the round trip');
  for (const run of source.matchAll(/docker run [^\n]*/g)) {
    assert.match(run[0], /docker run --rm --(?:network none|name)/, 'every container is removed and networkless');
  }
  assert.doesNotMatch(source, /--publish|\s-p\s+\d|--privileged|--network(?:=| )(?!none)|--env\b|\s-e [A-Z_]+=|--add-host/);
  const cleanup = censusStepScript(raw, 'Shred the archive and remove the container');
  assert.match(cleanup, /^ {2}docker rm -f -v "\$ROUNDTRIP_CONTAINER_NAME" >\/dev\/null 2>&1 \|\| true$/m);
  assert.match(cleanup, /^ {2}find "\$ROUNDTRIP_WORK_DIR" -type f -exec shred -u \{\} \+$/m);
  assert.match(cleanup, /^rm -rf "\$ROUNDTRIP_OUT_DIR" "\$ROUNDTRIP_CANARY_DIR" "\$ROUNDTRIP_SINK_DIR"$/m);
  assert.match(raw, /- name: Shred the archive and remove the container\n\s+if: \$\{\{ always\(\) \}\}/);
});

test('the round-trip canary scan runs after every write and before the upload, and a hit withholds the report, the summary and stderr (#3025)', () => {
  const raw = read(MIGRATION_ROUNDTRIP);
  const source = stripComments(raw);
  assert.match(source, /^ {2}ROUNDTRIP_CANARY_DIR: \/tmp\/roundtrip-canary$/m);
  assert.match(source, /^ {2}ROUNDTRIP_SINK_DIR: \/tmp\/roundtrip-sinks$/m);
  assert.match(source, /^ {2}ROUNDTRIP_OUT_DIR: \/tmp\/roundtrip-out$/m);
  const steps = workflowSteps(raw);
  const names = steps.map((step) => step.name);
  const step = (name) => steps.find((s) => s.name === name).text;

  assert.match(step('Plant the W0 canary'), /^ {8}id: canary$/m);
  assert.doesNotMatch(step('Plant the W0 canary'), /^ {8}if:/m, 'the plant runs only when every gate before it passed');
  assert.equal(
    censusStepScript(raw, 'Plant the W0 canary'),
    'set -euo pipefail\numask 077\nmkdir -p "$ROUNDTRIP_SINK_DIR"\nnode scripts/migration/canary-scan.mjs plant --dir "$ROUNDTRIP_CANARY_DIR"\n',
  );
  assert.match(step(ROUNDTRIP_RUN_STEP), /^ {8}id: roundtrip$/m);

  const scanAt = names.indexOf(ROUNDTRIP_SCAN_STEP);
  assert.match(step(ROUNDTRIP_SCAN_STEP), /^ {8}id: canary_scan$/m);
  assert.match(step(ROUNDTRIP_SCAN_STEP), /^ {8}if: \$\{\{ always\(\) && steps\.canary\.outcome == 'success' \}\}$/m);
  const scan = censusStepScript(raw, ROUNDTRIP_SCAN_STEP);
  assert.match(scan, /^set -euo pipefail$/m);
  assert.doesNotMatch(stripComments(scan), /set \+e|\|\| true/, 'a hit must fail the step');
  assert.deepEqual(commandArgs(scan, CANARY_SCAN_CLI), ['scan', '--dir', '"$ROUNDTRIP_CANARY_DIR"', '"${sinks[@]}"']);
  assert.ok(
    scan.indexOf(`${CANARY_SCAN_CLI} scan`) < scan.indexOf('cat "$ROUNDTRIP_SINK_DIR/roundtrip-stderr.log"'),
    'the captured stderr is printed only after a clean scan',
  );
  assert.doesNotMatch(scan, /roundtrip\.json"?$/m, 'the report itself is never printed');

  // Every step that writes a sink runs before the scan; after it only the
  // upload, the summary publication, the failure gate and the cleanup.
  const sinkWrite = /(?:>>?\s*"\$ROUNDTRIP_(?:SINK|OUT)_DIR\/|2>"\$ROUNDTRIP_SINK_DIR\/)/;
  const writers = steps.filter(
    (s) => s.text.includes('        run: |') && sinkWrite.test(stripComments(censusStepScript(raw, s.name))),
  );
  assert.deepEqual(writers.map((s) => s.name), [ROUNDTRIP_RUN_STEP, 'Round-trip summary']);
  for (const writer of writers) assert.ok(names.indexOf(writer.name) < scanAt, `${writer.name} must run before the scan`);
  assert.deepEqual(names.slice(scanAt + 1), [
    'Upload the value-free round-trip report',
    'Publish the round-trip summary',
    'Fail when the round trip found failures',
    'Shred the archive and remove the container',
  ]);
  assert.match(
    step('Upload the value-free round-trip report'),
    /^ {8}if: \$\{\{ steps\.canary_scan\.outcome == 'success' && \(steps\.roundtrip\.outputs\.exit_code == '0' \|\| steps\.roundtrip\.outputs\.exit_code == '1'\) \}\}$/m,
  );
  assert.match(step('Upload the value-free round-trip report'), /^ {10}path: \/tmp\/roundtrip-out\/$/m);
  assert.match(step('Upload the value-free round-trip report'), /^ {10}retention-days: 7$/m);
  assert.match(step('Upload the value-free round-trip report'), /^ {10}if-no-files-found: error$/m);
  assert.deepEqual(
    steps.filter((s) => s.text.includes('GITHUB_STEP_SUMMARY')).map((s) => s.name),
    ['Publish the round-trip summary'],
  );
  assert.match(step('Round-trip summary'), /^ {8}if: \$\{\{ always\(\) \}\}$/m);
  assert.match(step('Publish the round-trip summary'), /^ {8}if: \$\{\{ always\(\) \}\}$/m);
  assert.match(step('Publish the round-trip summary'), /^ {10}CANARY_SCAN: \$\{\{ steps\.canary_scan\.outcome \}\}$/m);
  assert.match(
    step('Fail when the round trip found failures'),
    /^ {8}if: \$\{\{ steps\.roundtrip\.outputs\.exit_code == '1' \}\}$/m,
  );
  // Counts only on the job page.
  const summary = censusStepScript(raw, 'Round-trip summary');
  assert.doesNotMatch(summary, /roundtrip\.json|roundtrip-stderr|\bcat\b|\bjq\b/);
  for (const line of summary.split('\n').filter((l) => l.trim().startsWith('echo '))) {
    assert.match(line.trim(), /^echo "[^"$`]*(?:\$\{[A-Z_]+(?::-n\/a)?\}[^"$`]*)*"$/, `unexpected summary line: ${line}`);
  }
});

// A stand-in docker for the round-trip steps: it records every call, answers
// the image checks, and for the round trip itself prints FAKE_REPORT and
// FAKE_STDERR and exits FAKE_EXIT. The real CLI is proven in
// packages/data-model/test/roundtrip/cli.spec.ts; this file stays
// dependency-free.
const ROUNDTRIP_FAKE_DOCKER = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.DOCKER_LOG, JSON.stringify(args) + '\\n');
if (args[0] !== 'run') process.exit(0);
if (args.includes('--version')) {
  process.stdout.write((process.env.FAKE_NODE_VERSION ?? 'v26.5.1') + '\\n');
  process.exit(0);
}
if (args.includes('-e')) {
  process.stdout.write(process.env.FAKE_INTERFACES ?? 'lo');
  process.exit(0);
}
if (process.env.FAKE_REPORT) process.stdout.write(fs.readFileSync(process.env.FAKE_REPORT));
if (process.env.FAKE_STDERR) process.stderr.write(process.env.FAKE_STDERR);
process.exit(Number(process.env.FAKE_EXIT ?? 0));
`;

test('the round-trip steps record the CLI exit, stage counts only, and a leak stops the upload naming only the sink (#3025)', () => {
  // The real pull, plant, run, summary, scan and publish scripts, in order,
  // over a temporary run with the stand-in docker. The token is read only to
  // plant a leak; no assertion is handed a string that holds it.
  const raw = read(MIGRATION_ROUNDTRIP);
  const root = mkdtempSync(join(tmpdir(), 'roundtrip-steps-'));
  try {
    const bin = join(root, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'docker'), ROUNDTRIP_FAKE_DOCKER);
    chmodSync(join(bin, 'docker'), 0o755);
    const env = {
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      GITHUB_WORKSPACE: repoRoot,
      GITHUB_ENV: join(root, 'github-env'),
      GITHUB_OUTPUT: join(root, 'github-output'),
      GITHUB_STEP_SUMMARY: join(root, 'step-summary.md'),
      GITHUB_RUN_ID: '7',
      GITHUB_RUN_ATTEMPT: '1',
      GITHUB_SHA: 'c'.repeat(40),
      ARCHIVE_KEY: 'mongo/railway-2026-10-01T044029Z.archive.gz',
      ROUNDTRIP_NODE_IMAGE,
      DOCKER_LOG: join(root, 'docker.log'),
    };
    for (const [name, value] of Object.entries(rehearsalTmpEnv(raw))) env[name] = join(root, value);
    const step = (name, extra = {}) => {
      writeFileSync(env.GITHUB_OUTPUT, '');
      const result = spawnSync('bash', ['-c', censusStepScript(raw, name)], {
        cwd: repoRoot,
        encoding: 'utf8',
        env: { ...env, ...extra },
        timeout: 120_000,
      });
      const outputs = Object.fromEntries(
        readFileSync(env.GITHUB_OUTPUT, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
      );
      return { ...result, outputs };
    };

    let result = step('Pull the pinned Node image');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    for (const extra of [{ FAKE_NODE_VERSION: 'v26.5.0' }, { FAKE_INTERFACES: 'eth0,lo' }]) {
      result = step('Pull the pinned Node image', extra);
      assert.equal(result.status, 1, JSON.stringify(extra));
      assert.match(result.stdout, /^::error::/m);
    }
    // An empty interface list (loopback down) is as networkless as loopback alone.
    assert.equal(step('Pull the pinned Node image', { FAKE_INTERFACES: '' }).status, 0);

    result = step('Plant the W0 canary');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'canary-scan: planted 3 canary documents\n');
    const token = readFileSync(join(env.ROUNDTRIP_CANARY_DIR, 'token'), 'utf8').trim();
    const holds = (text) => text.includes(token);
    mkdirSync(env.ROUNDTRIP_WORK_DIR, { recursive: true });

    const reportFile = join(root, 'report.json');
    const report = (fields) =>
      writeFileSync(
        reportFile,
        `${JSON.stringify({
          schema: 'roundtrip/v1',
          self_test: { ok: true, types: [] },
          relation: 'v1',
          documents: 37,
          checked: 35,
          equal: 34,
          excluded: 2,
          failures: 1,
          key_check_rejects: 1,
          canary_documents: 3,
          oplog_entries: 4,
          namespaces: [{ ns: 'gogocash.users' }, { ns: 'sync_canary.roundtrip_w0' }],
          sample: [{ kind: 'not-equivalent', ns: 'gogocash.users', path: '<key:undeclared>' }],
          ...fields,
        })}\n`,
      );

    // Exit 1 wrote a report: the step records the exit and the counts and
    // passes, so the scan, the upload and the failure gate run.
    report({});
    result = step(ROUNDTRIP_RUN_STEP, {
      FAKE_REPORT: reportFile,
      FAKE_EXIT: '1',
      FAKE_STDERR: 'roundtrip: key_check_rejects 1: documents that round-trip but whose row key the D1 key CHECK refuses\n',
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(result.outputs, {
      exit_code: '1',
      documents: '37',
      checked: '35',
      failures: '1',
      excluded: '2',
      key_check_rejects: '1',
      canary_documents: '3',
      namespaces: '2',
      oplog_entries: '4',
    });
    assert.equal(result.stdout + result.stderr, '', 'the run step prints nothing of the report');
    const counts = result.outputs;
    assert.equal(readFileSync(env.GITHUB_ENV, 'utf8'), 'ROUNDTRIP_CONTAINER_NAME=gogocash-roundtrip-7-1\n');
    const calls = readFileSync(env.DOCKER_LOG, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    const roundtrip = calls.at(-1);
    assert.deepEqual(roundtrip.slice(0, 6), ['run', '--rm', '--name', 'gogocash-roundtrip-7-1', '--network', 'none']);
    assert.ok(roundtrip.includes(`${repoRoot}:${repoRoot}:ro`));
    const canaryBson = join(env.ROUNDTRIP_CANARY_DIR, 'canary.bson');
    assert.ok(roundtrip.includes(`${canaryBson}:${canaryBson}:ro`));
    assert.ok(!roundtrip.some((arg) => arg.includes(join(env.ROUNDTRIP_CANARY_DIR, 'token'))), 'the token is never mounted');
    assert.deepEqual(roundtrip.slice(-9), [
      'packages/data-model/bin/roundtrip.ts',
      '--snapshot',
      env.ARCHIVE_PATH,
      '--archive-key',
      env.ARCHIVE_KEY,
      '--canary-file',
      join(env.ROUNDTRIP_CANARY_DIR, 'canary.bson'),
      '--relation',
      'v1',
    ]);

    const summaryEnv = {
      ROUNDTRIP_EXIT: counts.exit_code,
      DOCUMENTS: counts.documents,
      CHECKED: counts.checked,
      FAILURES: counts.failures,
      EXCLUDED: counts.excluded,
      KEY_CHECK_REJECTS: counts.key_check_rejects,
      CANARY_DOCUMENTS: counts.canary_documents,
      NAMESPACES: counts.namespaces,
      OPLOG_ENTRIES: counts.oplog_entries,
      JOB_STATUS: 'success',
    };
    result = step('Round-trip summary', summaryEnv);
    assert.equal(result.status, 0, result.stderr);
    const scanEnv = { CANARY_DOCUMENTS: counts.canary_documents };
    result = step(ROUNDTRIP_SCAN_STEP, scanEnv);
    assert.equal(holds(result.stdout) || holds(result.stderr), false, 'the scan output must not hold the token');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      result.stdout,
      'canary-scan: no sink holds the canary token (3 files scanned)\n' +
        'roundtrip: key_check_rejects 1: documents that round-trip but whose row key the D1 key CHECK refuses\n',
      'a clean scan prints the captured stderr and never the report',
    );
    result = step('Publish the round-trip summary', { CANARY_SCAN: 'success' });
    assert.equal(result.status, 0, result.stderr);
    const published = readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8');
    assert.match(published, /^## Migration round trip\n/);
    assert.match(published, /^- Round-trip failures: 1$/m);
    assert.match(published, /^- Key-check rejects: 1$/m);
    assert.match(published, /^- Canary documents: 3$/m);
    assert.match(published, /^- W0 canary scan: success$/m);
    assert.doesNotMatch(published, /gogocash\.users|key:undeclared|not-equivalent/, 'no report content on the job page');

    // A report with no canary document: the scan would prove nothing.
    result = step(ROUNDTRIP_SCAN_STEP, { ...scanEnv, CANARY_DOCUMENTS: '0' });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /^::error::The round trip counted no canary document/m);

    // A deliberately leaking reporter: the token in the report, upper-case
    // hex. The scan names that file only and prints neither it nor stderr.
    report({ sample: [{ path: Buffer.from(token).toString('hex').toUpperCase() }] });
    result = step(ROUNDTRIP_RUN_STEP, { FAKE_REPORT: reportFile, FAKE_EXIT: '1', FAKE_STDERR: 'roundtrip: stderr line\n' });
    assert.equal(result.status, 0, result.stderr);
    result = step(ROUNDTRIP_SCAN_STEP, scanEnv);
    assert.equal(holds(result.stdout) || holds(result.stderr), false, 'the scan output must not hold the token');
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(
      result.stderr,
      `canary-scan: the canary token is in ${join(env.ROUNDTRIP_OUT_DIR, 'roundtrip.json')}\n` +
        'canary-scan: 1 of 3 files hold the canary token\n',
    );
    writeFileSync(env.GITHUB_STEP_SUMMARY, '');
    result = step('Publish the round-trip summary', { CANARY_SCAN: 'failure' });
    assert.equal(result.status, 0, result.stderr);
    const withheld = readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8');
    assert.match(withheld, /^- W0 canary scan: failure$/m);
    assert.doesNotMatch(withheld, /Round-trip documents|Canary documents/, 'a failed scan withholds the staged summary');

    // Exit 2, 3 or 4 wrote no report: the step stops the job with that exit
    // and prints neither stdout nor stderr; the scan still reads both sinks.
    for (const code of ['2', '3', '4']) {
      result = step(ROUNDTRIP_RUN_STEP, { FAKE_EXIT: code, FAKE_STDERR: `roundtrip: refused ${code}\n` });
      assert.equal(result.status, Number(code));
      assert.deepEqual(result.outputs, { exit_code: code });
      assert.match(result.stdout, new RegExp(`^::error::The round trip stopped without a report \\(exit ${code}\\)`, 'm'));
      assert.doesNotMatch(result.stdout + result.stderr, /refused/);
    }
    result = step(ROUNDTRIP_SCAN_STEP, { CANARY_DOCUMENTS: '' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^canary-scan: no sink holds the canary token/m);
    assert.match(result.stdout, /^roundtrip: refused 4$/m);

    // A report that is not one roundtrip/v1 object (here exit 1 from a
    // crash before main) fails without echoing it and records no count, so
    // the scan still runs and, when clean, prints stderr for the diagnosis.
    writeFileSync(reportFile, `not json ${'x'.repeat(40)}\n`);
    result = step(ROUNDTRIP_RUN_STEP, { FAKE_REPORT: reportFile, FAKE_EXIT: '1', FAKE_STDERR: 'node: crashed\n' });
    assert.equal(result.status, 1);
    assert.deepEqual(result.outputs, { exit_code: '1' });
    assert.match(result.stdout + result.stderr, /::error::The round-trip report is not one roundtrip\/v1 object/);
    assert.doesNotMatch(result.stdout + result.stderr, /not json|xxxx|crashed/);
    result = step(ROUNDTRIP_SCAN_STEP, { CANARY_DOCUMENTS: '' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^node: crashed$/m);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ci.yml, pre-push and knip gate the migration-loader workspace (#3022)', () => {
  // A mistyped filter output yields a permanently skipped job, and ci-gate's
  // `if: always()` reads skipped as green, so the output, the filter, the job
  // and the gate are pinned together, as for ops-run.
  const ci = stripComments(read(CI));
  assert.match(ci, /migrationLoader: \$\{\{ steps\.filter\.outputs\.migrationLoader \}\}/);
  const filter = /^\s{12}migrationLoader:\n((?:\s{14}.*\n)+)/m.exec(ci);
  assert.ok(filter, 'ci.yml must define a migrationLoader path filter');
  for (const path of [
    'apps/migration-loader/**',
    'packages/data-model/**',
    'packages/db/**',
    'docs/migration/disposition-register.json',
    'docs/migration/ledger/**',
    'scripts/migration/lib/archive-age.mjs',
    'scripts/migration/test/fixtures/**',
    'scripts/check-migration-ledger.mjs',
    // The media report's drift tests read the api's stored-media spec and
    // classifier and the production media origin, so an api-only change to
    // any of them must re-run the loader job that pins them.
    'apps/api/scripts/stored-media-targets.ts',
    'apps/api/src/media/stored-media.util.ts',
    'apps/api/src/media/media-folders.config.ts',
    'packages/contracts/src/production-domains.ts',
  ]) {
    assert.match(filter[1], new RegExp(`^\\s+- '${escapeRegExp(path)}'$`, 'm'), `${path} must trigger the loader job`);
  }
  const job = jobBlock(ci, 'migration-loader');
  assert.match(job, /name: migration-loader · typecheck \+ tests/);
  assert.match(job, /if: needs\.changes\.outputs\.migrationLoader == 'true' \|\| needs\.changes\.outputs\.root == 'true'/);
  assert.match(job, /- run: npm run typecheck -w @gogocash\/migration-loader/);
  assert.match(job, /- run: npm run test -w @gogocash\/migration-loader/);
  assert.doesNotMatch(job, /test:rs0|docker|secrets\./, 'the loader job is unit-only and secret-free');
  const gate = jobBlock(read(CI), 'ci-gate');
  assert.ok(gateDependencies(gate).includes('migration-loader'), 'ci-gate must require the migration-loader job');
  assert.ok(gateResultReferences(gate).includes('migration-loader'), 'ci-gate must inspect the migration-loader result');
  // loader-image.test.mjs runs in the delivery job (test:migration-scripts).
  const deliveryFilter = ci.slice(
    ci.indexOf('\n            delivery:'),
    ci.indexOf('\n            workflows:', ci.indexOf('\n            delivery:')),
  );
  for (const path of ['apps/migration-loader/**', 'docker-bake.hcl']) {
    assert.match(deliveryFilter, new RegExp(`^\\s+- '${escapeRegExp(path)}'\\s*$`, 'm'), `${path} must trigger delivery`);
  }

  // This file reads the D3 runbook, the loader manifest and knip.json, so a
  // change to any of them must re-run it in CI and in pre-push.
  const workflowsFilter = ci.slice(
    ci.indexOf('\n            workflows:'),
    ci.indexOf('\n\n', ci.indexOf('\n            workflows:')),
  );
  for (const path of ['docs/migration/d3-runbook.md', 'apps/migration-loader/package.json', 'knip.json']) {
    assert.match(workflowsFilter, new RegExp(`^\\s+- '${escapeRegExp(path)}'\\s*$`, 'm'), `${path} must trigger the workflows job`);
  }

  // pre-push runs `set -eu`, so MIGRATION_LOADER must be initialised first.
  const hook = stripComments(read(PRE_PUSH));
  assert.match(hook, /^MIGRATION_LOADER=0$/m);
  for (const pattern of [
    "touched '^apps/migration-loader/' && MIGRATION_LOADER=1",
    "touched '^packages/data-model/' && MIGRATION_LOADER=1",
    "touched '^packages/db/' && MIGRATION_LOADER=1",
    "touched '^docs/migration/disposition-register\\.json$' && MIGRATION_LOADER=1",
    "touched '^scripts/migration/lib/archive-age\\.mjs$' && MIGRATION_LOADER=1",
    "touched '^apps/api/scripts/stored-media-targets\\.ts$' && MIGRATION_LOADER=1",
    "touched '^apps/api/src/media/stored-media\\.util\\.ts$' && MIGRATION_LOADER=1",
    "touched '^apps/api/src/media/media-folders\\.config\\.ts$' && MIGRATION_LOADER=1",
    "touched '^packages/contracts/src/production-domains\\.ts$' && MIGRATION_LOADER=1",
    'touched "$ROOT_CONFIG" && MIGRATION_LOADER=1',
    "touched '^apps/migration-loader/' && MIGRATION_SCRIPTS=1",
    "touched '^docker-bake\\.hcl$' && MIGRATION_SCRIPTS=1",
    "touched '^docs/migration/d3-runbook\\.md$' && CI_WORKFLOWS=1",
    "touched '^apps/migration-loader/package\\.json$' && CI_WORKFLOWS=1",
    "touched '^knip\\.json$' && CI_WORKFLOWS=1",
  ]) {
    assert.match(hook, new RegExp(`^${escapeRegExp(pattern)}\\s*$`, 'm'), pattern);
  }
  const block = hook.slice(hook.indexOf('if [ "$MIGRATION_LOADER" = 1 ]; then'));
  assert.ok(block.startsWith('if [ "$MIGRATION_LOADER" = 1 ]; then'), 'pre-push must gate on MIGRATION_LOADER');
  const body = block.slice(0, block.indexOf('\nfi'));
  assert.match(body, /run 'loader · typecheck' +npm run typecheck -w @gogocash\/migration-loader/);
  assert.match(body, /run 'loader · tests' +npm run test -w @gogocash\/migration-loader/);

  // knip treats the binary, the bench and the tests as entries, so an unwired
  // export still fails dead-code.
  const knip = JSON.parse(read('knip.json'));
  assert.deepEqual(knip.workspaces['apps/migration-loader'], {
    entry: ['bin/migration-loader.ts', 'bench/*.ts', 'test/**/*.test.ts'],
    project: ['bin/**/*.ts', 'src/**/*.ts', 'test/**/*.ts', 'bench/**/*.ts'],
  });
});

test('the security rotation contract runs in a gate, not only by hand', () => {
  // Both of these existed and passed, but nothing invoked them: a repo-wide grep
  // for 'security-issue-1058' returned only the file itself. A regression that
  // deleted a rotation preseed line or reverted the runbook's Railway-canonical
  // wording would have been caught by nothing. #1058's closure rests on this
  // contract, so it needs a runner.
  const manifest = JSON.parse(read('package.json'));
  const securityScript = manifest.scripts['test:security'];
  assert.ok(securityScript, 'package.json must expose a test:security script');
  for (const file of [
    'scripts/security-issue-1058.test.mjs',
    'scripts/gitleaks-baseline.test.mjs',
    'scripts/image-size-reachability.test.mjs',
    'scripts/node-forge-reachability.test.mjs',
    'scripts/braces-reachability.test.mjs',
    'scripts/http-cache-semantics-reachability.test.mjs',
    'scripts/dependabot-dos-sep2026.test.mjs',
  ]) {
    assert.match(securityScript, new RegExp(file.replaceAll('.', '\\.')), `test:security must run ${file}`);
  }

  const prePush = stripComments(read(PRE_PUSH));
  assert.match(prePush, /npm run test:security/, 'pre-push must run the security contract locally');
  assert.match(prePush, /^SECURITY=0$/m, 'pre-push must scope the security contract to touched paths');
  for (const pattern of [
    String.raw`\^\\\.gitleaks`,
    String.raw`\^scripts/security-issue-1058`,
    String.raw`\^scripts/gitleaks-baseline`,
    String.raw`\^scripts/image-size-reachability`,
    String.raw`\^scripts/node-forge-reachability`,
    String.raw`\^scripts/braces-reachability`,
    String.raw`\^scripts/http-cache-semantics-reachability`,
    String.raw`\^scripts/dependabot-dos-sep2026`,
    String.raw`\^scripts/railway-apply-secrets\\\.sh\$`,
    String.raw`\^docs/secret-rotation-539\\\.md\$`,
  ]) {
    assert.match(
      prePush,
      new RegExp(`^touched '${pattern}[^']*' && SECURITY=1\\s*$`, 'm'),
      `${pattern} must trigger the local security contract`,
    );
  }

  // Server-side: invoked with node directly, never `npm run`. The devsecops
  // runner has no setup-node step, and npm would additionally enforce the
  // repo's devEngines pin against whatever npm the image ships.
  const devsecops = stripComments(read(DEVSECOPS));
  assert.match(
    devsecops,
    /node --test[^\n]*scripts\/gitleaks-baseline\.test\.mjs/,
    'devsecops must validate the baseline register',
  );
  assert.match(
    devsecops,
    /node --test[^\n]*scripts\/security-issue-1058\.test\.mjs/,
    'devsecops must validate the rotation contract',
  );
  // The Sep 2026 DoS batch is a lockfile-drift contract: it only has value if a
  // server-side gate runs it. Locally it rides the unconditional dependency lane
  // because no SECURITY=1 trigger covers package-lock.json.
  assert.match(
    devsecops,
    /node --test[^\n]*scripts\/dependabot-dos-sep2026\.test\.mjs/,
    'devsecops must re-derive the Sep 2026 DoS acceptance against the current lockfile',
  );
  // Presence is not enough: the whole defect being fixed was this suite sitting
  // behind SECURITY=1, so pin that it runs AFTER that block closes, in the same
  // unconditional region as the sibling dependency contract.
  // Newline-anchored, matching this file's existing idiom. A bare
  // indexOf('fi') is a substring search: one `config`/`verify`/`firebase` line
  // inside the block collapses the end offset back into it and every ordering
  // assertion below silently goes vacuous.
  const securityBlock = prePush.indexOf('if [ "$SECURITY" = 1 ]');
  const securityBlockEnd = prePush.indexOf('\nfi\n', securityBlock);
  const hygieneLane = prePush.indexOf('npm run test:dependency-hygiene');
  const dosLane = prePush.indexOf('npm run test:dos-acceptance');
  assert.ok(securityBlock >= 0, 'pre-push must keep the conditional security block');
  assert.ok(
    securityBlockEnd > securityBlock,
    'security block must close with a bare `fi` — an unclosed block makes every ordering assertion below vacuous at -1',
  );
  assert.ok(dosLane >= 0, 'pre-push must run the DoS acceptance contract');
  assert.ok(hygieneLane > securityBlockEnd, 'dependency hygiene must stay unconditional');
  assert.ok(
    dosLane > securityBlockEnd,
    'DoS acceptance must run unconditionally — SECURITY=1 never fires on a package-lock.json change, which is the only drift this contract detects',
  );
  assert.doesNotMatch(
    devsecops,
    /npm run test:security/,
    'devsecops must not depend on npm resolving the devEngines pin',
  );
});

test('ci.yml secret scan invokes gitleaks without npm', () => {
  // Same failure mode as the rotation contract above. `secrets` has no
  // setup-node, so `npm run secret-scan` dies on EBADDEVENGINES (image npm
  // 10.9.8 vs `>=11.17.0 <13`) and the clean-tree scan never runs. DevSecOps
  // already calls `gitleaks` directly; this job must match.
  const secrets = jobBlock(read(CI), 'secrets');
  assert.match(
    secrets,
    /gitleaks dir \./,
    'clean-tree scan must invoke gitleaks directly',
  );
  assert.doesNotMatch(
    secrets,
    /npm run secret-scan/,
    'secrets job must not depend on npm resolving the devEngines pin',
  );
  assert.doesNotMatch(
    secrets,
    /setup-node-monorepo/,
    'secrets must stay a clean tree — installing node_modules trips fixture false positives',
  );
});

test('the only GitHub Actions workflow is the Depot macOS iOS lane', () => {
  assert.ok(exists(`${GH_WORKFLOWS_DIR}/README.md`), 'GH workflows README must explain the cutover');
  const yml = readdirSync(resolve(repoRoot, GH_WORKFLOWS_DIR)).filter((f) => f.endsWith('.yml'));
  assert.deepEqual(
    yml,
    ['native-ios-macos.yml'],
    `only the Depot macOS iOS lane may live here (found: ${yml.join(', ') || 'none'}); everything else uses .depot/workflows`,
  );
  const body = stripComments(read(GH_MACOS_IOS));
  assert.match(body, /runs-on:\s*depot-macos-26\b/, 'iOS lane must run on Depot macOS, not a GitHub-hosted mac');
  assert.doesNotMatch(body, /runs-on:\s*macos/i, 'a GitHub-hosted macOS runner bills at a 10x multiplier');
  assert.match(body, /workflow_dispatch:/, 'release-only lane: manual dispatch');
  assert.doesNotMatch(body, /^\s*(pull_request|schedule):/m, 'this lane must never gate PRs or run on a timer');
  assert.match(body, /eas build --local/, 'compute must be ours; EAS supplies credentials only');
  assert.doesNotMatch(body, /EXPO_PUBLIC_/, 'never expose a token through the client-inlined prefix');
});

test('ci.yml gates pull requests into main', () => {
  const ci = read(CI);
  assert.match(ci, /pull_request:/, 'ci.yml must trigger on pull_request');
  assert.match(ci, /push:/, 'ci.yml must re-run on the exact main merge SHA');
  assert.match(ci, /branches:\s*\[\s*main\s*\]|branches:[\s\S]*?-\s*main/, 'ci.yml must target the main branch');
});

test('ci.yml change-detection uses git, not GET /pulls/:id/files', () => {
  const changes = jobBlock(read(CI), 'changes');
  assert.match(
    changes,
    /token:\s*''/,
    'paths-filter must set an empty token so it diffs git instead of calling the files REST route',
  );
  assert.match(
    changes,
    /fetch-depth:\s*2/,
    'checkout must fetch the merge-commit parents so the git-based filter can see the PR diff',
  );
});

test('exact-SHA promotion checks are produced on main after merge', () => {
  for (const workflow of [CI, DEVSECOPS]) {
    const body = read(workflow);
    assert.match(body, /push:/, `${workflow} must run on main after merge`);
    assert.match(
      body,
      /push:[\s\S]*?branches:\s*\[[^\]]*\bmain\b[^\]]*\]/,
      `${workflow} push trigger must target main`,
    );
  }
});

test('ci.yml exposes a single ci-gate aggregation job', () => {
  assert.match(read(CI), /^\s{2}ci-gate:/m, 'ci.yml must define a ci-gate job (the one status check to require)');
});

test('ci.yml and pre-push do not gate a removed admin-native workspace', () => {
  const ci = stripComments(read(CI));
  const hook = read(PRE_PUSH);

  // Founder 2026-10-07: Expo admin `apps/admin-native` is deleted. A leftover
  // path filter, job, or `set -eu` ADMIN_NATIVE flag would skip-green or
  // abort every push.
  assert.doesNotMatch(ci, /adminNative/);
  assert.doesNotMatch(ci, /apps\/admin-native/);
  assert.doesNotMatch(ci, /@gogocash\/admin-native/);
  assert.doesNotMatch(ci, /^\s{2}admin-native:/m);

  assert.doesNotMatch(hook, /ADMIN_NATIVE/);
  assert.doesNotMatch(hook, /apps\/admin-native/);
  assert.doesNotMatch(hook, /@gogocash\/admin-native/);
});

test('ci.yml runs the api specs when a pinned migration artifact changes (#3039)', () => {
  // inbound-manifest.json, freeze-manifest.json (#3011) and tx-sites.md are
  // pinned by api specs; a change to any one alone must still run them.
  const ci = read(CI);
  const api = /^\s{12}api:\n((?:\s{14}.*\n)+)/m.exec(ci);
  assert.ok(api, 'ci.yml must define an api path filter');
  assert.match(api[1], /- 'docs\/migration\/inbound-manifest\.json'/);
  assert.match(api[1], /- 'docs\/migration\/freeze-manifest\.json'/);
  assert.match(api[1], /- 'docs\/migration\/tx-sites\.md'/);
  assert.match(api[1], /- 'packages\/api-contract\/route-manifest\.json'/);
  assert.match(
    stripComments(read(PRE_PUSH)),
    /^\s+touched '\^docs\/migration\/freeze-manifest\\\.json\$' && API=1$/m,
    'pre-push must run the api tests for docs/migration/freeze-manifest.json',
  );
  // The offer-json-schema golden spec pins the descriptor the Workers admin API reads (W1 S2b).
  assert.match(api[1], /- 'apps\/admin-api\/src\/w1\/offer-schema\.json'/);
  assert.match(
    stripComments(read(PRE_PUSH)),
    /^\s+touched '\^apps\/admin-api\/src\/w1\/offer-schema\\\.json\$' && API=1$/m,
    'pre-push must run the api tests for apps/admin-api/src/w1/offer-schema.json',
  );
});

test('ci.yml runs the api specs when a root script that names a collection changes (#3044)', () => {
  // The data-contract drift sweep (apps/api) scans repo-root scripts for raw
  // .collection() names too, so a root-script-only change must still run it.
  const ci = read(CI);
  const api = /^\s{12}api:\n((?:\s{14}.*\n)+)/m.exec(ci);
  assert.ok(api, 'ci.yml must define an api path filter');
  for (const extension of ['mjs', 'cjs', 'js', 'ts']) {
    assert.ok(
      api[1].includes(`- 'scripts/**/*.${extension}'`),
      `the api filter must include scripts/**/*.${extension}`,
    );
  }
});

test('a dispatched restore drill never cancels the scheduled one (G4)', () => {
  // G4 (plan §2.1) needs a scheduled restore-drill PASS no older than 7 days
  // before every Gate-2 apply, and the drill runs weekly, so one cancelled
  // Monday blocks every apply for a week. With cancel-in-progress a G0-a
  // dispatch (#3038) could cancel the scheduled run, or the other way round.
  const drill = read(DRILL);
  assert.match(drill, /concurrency:\s*\n\s*group: mongo-restore-drill\s*\n\s*cancel-in-progress: false/);
});

test('ci.yml runs the standalone packages suites', () => {
  // `packages/**` used to fan out ONLY to api/app/admin, which covers the
  // source-consumed packages (contracts, i18n) but never ran the suites that
  // analytics-schema and brand-shell own — 144 tests in neither CI nor
  // .githooks/pre-push. gototrack-mcp was the only package with its own job.
  // Pinned here so the job cannot be dropped and quietly restore that hole.
  const ci = read(CI);
  assert.match(ci, /^\s{2}packages:/m, 'ci.yml must define a packages job');
  // Scoped to the packages job: a step moved into a job that never runs on a
  // packages/** change must not satisfy this pin.
  const job = jobBlock(ci, 'packages');
  for (const workspace of ['@gogocash/analytics-schema', '@gogocash/brand-shell', '@gogocash/data-model', '@gogocash/money', '@gogocash/db', '@gogocash/api-contract', '@gogocash/workers-kernel', '@gogocash/edge-kit', '@gogocash/customer-api', '@gogocash/api-contract-golden', '@gogocash/admin-api']) {
    assert.match(
      job,
      new RegExp(`npm run test -w ${escapeRegExp(workspace)}`),
      `packages job must run ${workspace} tests`,
    );
    assert.match(
      job,
      new RegExp(`npm run typecheck -w ${escapeRegExp(workspace)}`),
      `packages job must typecheck ${workspace}`,
    );
  }
  const gate = jobBlock(ci, 'ci-gate');
  assert.ok(
    gateDependencies(gate).includes('packages'),
    'ci-gate must require the packages job',
  );
  // Both halves: a job in `needs` whose result is never inspected still lets a
  // failure through the aggregation.
  assert.ok(
    gateResultReferences(gate).includes('packages'),
    'ci-gate must inspect the packages job result',
  );
});

test('ci.yml does not fan data-model into the Expo app job', () => {
  // The customer app imports analytics-schema, brand-shell, i18n and tsconfig.
  // data-model is migration-only. Fanning every packages/** change into the
  // 11-minute mobile coverage suite flakes fingerprint PRs (#3038).
  const ci = stripComments(read(CI));
  assert.match(ci, /appPackages: \$\{\{ steps\.filter\.outputs\.appPackages \}\}/);

  const filter = /^\s{12}appPackages:\n((?:\s{14}.*\n)+)/m.exec(ci);
  assert.ok(filter, 'ci.yml must define an appPackages path filter');
  assert.match(filter[1], /- 'packages\/analytics-schema\/\*\*'/);
  assert.match(filter[1], /- 'packages\/brand-shell\/\*\*'/);
  assert.match(filter[1], /- 'packages\/i18n\/\*\*'/);
  assert.match(filter[1], /- 'packages\/tsconfig\/\*\*'/);
  assert.doesNotMatch(filter[1], /data-model/);
  assert.doesNotMatch(filter[1], /packages\/money/);
  assert.doesNotMatch(filter[1], /packages\/db/);

  const job = jobBlock(ci, 'app');
  assert.match(
    job,
    /if: needs\.changes\.outputs\.app == 'true' \|\| needs\.changes\.outputs\.appPackages == 'true' \|\| needs\.changes\.outputs\.root == 'true'/,
  );
  assert.doesNotMatch(
    job,
    /needs\.changes\.outputs\.packages == 'true'/,
    'the Expo app job must not fan every packages/** change',
  );
});

test('ci.yml appPackages covers every @gogocash/* dep of apps/app', () => {
  // #3319 narrowed appPackages to a hand list so data-model PRs skip the
  // Expo suite. That list must stay a superset of every @gogocash/* package
  // apps/app declares (deps + devDeps), or a contracts change can break the
  // app while CI stays green. Exact path match only — no glob widen.
  const appPkg = JSON.parse(read('apps/app/package.json'));
  const declared = [
    ...Object.keys(appPkg.dependencies ?? {}),
    ...Object.keys(appPkg.devDependencies ?? {}),
  ].filter((name) => name.startsWith('@gogocash/'));
  const required = [...new Set(
    declared.map((name) => `packages/${name.slice('@gogocash/'.length)}/**`),
  )].sort();

  const ci = stripComments(read(CI));
  const filter = /^\s{12}appPackages:\n((?:\s{14}.*\n)+)/m.exec(ci);
  assert.ok(filter, 'ci.yml must define an appPackages path filter');
  const listed = [...filter[1].matchAll(/- '([^']+)'/g)].map((m) => m[1]).sort();

  const missing = required.filter((path) => !listed.includes(path));
  assert.deepEqual(
    missing,
    [],
    `appPackages must cover every @gogocash/* dep of apps/app.\n` +
      `  required: ${JSON.stringify(required)}\n` +
      `  listed:   ${JSON.stringify(listed)}\n` +
      `  missing:  ${JSON.stringify(missing)}`,
  );
});

test('ci.yml and pre-push gate admin-mcp with gototrack-mcp', () => {
  const ci = read(CI);
  const hook = read(PRE_PUSH);
  assert.match(ci, /packages\/admin-mcp\/\*\*/);
  assert.match(ci, /npm run test -w @gogocash\/admin-mcp/);
  assert.match(hook, /touched '\^packages\/admin-mcp\/' && MCP=1/);
  assert.match(hook, /npm run test -w @gogocash\/admin-mcp/);
});

test('pre-push runs the standalone packages suites', () => {
  // The hook is the always-on gate (CI is advisory on the Free plan), so the
  // same hole has to stay closed locally or a --no-verify-free push is the
  // only thing that ever exercises these packages.
  const hook = read(PRE_PUSH);
  for (const workspace of ['@gogocash/analytics-schema', '@gogocash/brand-shell', '@gogocash/data-model', '@gogocash/money', '@gogocash/db', '@gogocash/api-contract', '@gogocash/workers-kernel', '@gogocash/edge-kit', '@gogocash/customer-api', '@gogocash/api-contract-golden', '@gogocash/admin-api']) {
    assert.match(
      hook,
      new RegExp(`npm run test -w ${escapeRegExp(workspace)}`),
      `pre-push must run ${workspace} tests`,
    );
    assert.match(
      hook,
      new RegExp(`npm run typecheck -w ${escapeRegExp(workspace)}`),
      `pre-push must typecheck ${workspace}`,
    );
  }
});

// Every file outside a Workers API app (apps/customer-api, apps/admin-api)
// that its sources and specs import (types included: its tsc checks src and
// test and every file they import)
// or read as text through `new URL(…, import.meta.url)`, with the relative
// imports of each imported file outside packages/ followed in turn. A file
// read as text is not followed, since its imports never run. packages/**
// triggers the packages job as a whole, so the walk stops there. A template
// literal's `${…}` stays in the path, so a read built at run time has to sit
// under a `/**` entry. It returns every such file as `inputs`, and the files
// whose imports it followed as `followed`.
const CUSTOMER_API_SOURCE = /\.(?:[cm]?[jt]s|tsx)$/;
const RELATIVE_LITERAL = /['"`](\.\.?\/[^'"`\n]*)['"`]/g;
const RELATIVE_IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"](\.\.?\/[^'"\n]+)['"]/g;
const workspaceInputs = (dir) => {
  const workspace = resolve(repoRoot, dir);
  const packagesRoot = resolve(repoRoot, 'packages');
  const inputs = new Set();
  const followed = new Set();
  const queue = [];
  // apps/api imports without an extension: './market' is market.ts.
  const resolveModule = (from, specifier) => {
    const target = resolve(dirname(from), specifier);
    return [`${target}.ts`, join(target, 'index.ts')].find((candidate) => existsSync(candidate)) ?? target;
  };
  const visit = (file, everyLiteral) => {
    const text = readFileSync(file, 'utf8');
    const imports = new Set([...text.matchAll(RELATIVE_IMPORT)].map((match) => match[1]));
    const specifiers = everyLiteral ? [...text.matchAll(RELATIVE_LITERAL)].map((match) => match[1]) : [...imports];
    for (const specifier of specifiers) {
      const target = resolveModule(file, specifier);
      if (target.startsWith(`${workspace}${sep}`)) continue;
      inputs.add(relative(repoRoot, target).split(sep).join('/'));
      if (
        imports.has(specifier) &&
        !target.startsWith(`${packagesRoot}${sep}`) &&
        CUSTOMER_API_SOURCE.test(target) &&
        !followed.has(target)
      ) {
        followed.add(target);
        queue.push(target);
      }
    }
  };
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && CUSTOMER_API_SOURCE.test(entry.name)) visit(path, true);
    }
  };
  walk(join(workspace, 'src'));
  walk(join(workspace, 'test'));
  while (queue.length > 0) visit(queue.shift(), false);
  return {
    inputs: [...inputs].sort(),
    followed: [...followed].map((target) => relative(repoRoot, target).split(sep).join('/')).sort(),
  };
};

// The entries of one ci.yml paths filter, comments stripped.
const pathsFilterEntries = (output) => {
  const lines = stripComments(read(CI)).split('\n');
  const at = lines.indexOf(`            ${output}:`);
  assert.notEqual(at, -1, `ci.yml must declare the ${output} paths filter`);
  const entries = [];
  for (const line of lines.slice(at + 1)) {
    if (line.trim() === '') continue;
    const match = line.match(/^ {14}- '([^']+)'\s*$/);
    if (!match) break;
    entries.push(match[1]);
  }
  assert.ok(entries.length > 0, `the ${output} paths filter must not be empty`);
  return entries;
};

// dorny/paths-filter matches with picomatch. These filters use only literal
// text, `*` and `**`, which this reads the same way.
const pathFilterMatches = (glob, path) => {
  const source = glob
    .split(/(\*\*\/|\*\*|\*)/)
    .map((part) => {
      if (part === '**/') return '(?:[^/]*/)*';
      if (part === '**') return '.*';
      if (part === '*') return '[^/]*';
      return escapeRegExp(part);
    })
    .join('');
  return new RegExp(`^${source}$`).test(path);
};

// The pre-push `touched` patterns that set one flag. They are grep basic
// regular expressions, where `\(`, `\|` and `\)` group and alternate.
const prePushFlagTriggers = (flag) =>
  [...stripComments(read(PRE_PUSH)).matchAll(new RegExp(`^touched '([^']+)' && ${flag}=1\\s*$`, 'gm'))].map(
    ([, pattern]) => new RegExp(pattern.replace(/\\([()|])/g, '$1')),
  );

test('ci.yml and pre-push re-run customer-api when a file its specs import or read changes', () => {
  // customer-api's parity specs take Nest's own code as their oracle: they
  // import the CSP, CORS and URL helpers, the app-open-popup contract and the
  // strict CMS market parser, and read main.ts (helmet and the CORS
  // allowlist) and the app-open-popup service as text. A change to one of
  // them alone must run the packages job and the PACKAGES lane, or the drift
  // the specs exist to catch merges green.
  const { inputs, followed } = workspaceInputs('apps/customer-api');
  // The walk reaches a file read as text, an extensionless import two levels
  // down and a type-only import, and does not follow a file read as text.
  for (const reached of ['apps/api/src/main.ts', 'apps/api/src/utils/country.ts', 'apps/sync-bridge/src/sql/client.ts']) {
    assert.ok(inputs.includes(reached), `the walk must reach ${reached}`);
  }
  assert.ok(!inputs.includes('apps/api/src/app.module.ts'), 'main.ts is read as text, so its imports are not inputs');

  const packagesFilter = pathsFilterEntries('packages');
  const packagesTriggers = prePushFlagTriggers('PACKAGES');
  const missing = [];
  for (const path of inputs) {
    if (!packagesFilter.some((glob) => pathFilterMatches(glob, path))) missing.push(`ci.yml packages filter: ${path}`);
    if (!packagesTriggers.some((trigger) => trigger.test(path))) missing.push(`pre-push PACKAGES: ${path}`);
  }
  assert.deepEqual(missing, [], `every file customer-api's specs import or read must re-run them:\n${missing.join('\n')}`);

  // The walk reads customer-api's sources and specs, so a change there alone
  // must run this contract too.
  const workflowsFilter = pathsFilterEntries('workflows');
  const workflowsTriggers = prePushFlagTriggers('CI_WORKFLOWS');
  for (const example of ['apps/customer-api/src/app.ts', 'apps/customer-api/test/http.spec.ts']) {
    assert.ok(
      workflowsFilter.some((glob) => pathFilterMatches(glob, example)),
      `ci.yml's workflows filter must match ${example}`,
    );
    assert.ok(
      workflowsTriggers.some((trigger) => trigger.test(example)),
      `pre-push must set CI_WORKFLOWS=1 when ${example} changes`,
    );
  }

  // The walk follows the files outside customer-api that its imports reach. A
  // change to any of them alters what this contract reads, so each must re-run
  // it, as customer-api's own files do. A file it only reads as text is not
  // followed, so it is not listed here.
  const followedMissing = [];
  for (const path of followed) {
    if (!workflowsFilter.some((glob) => pathFilterMatches(glob, path))) {
      followedMissing.push(`ci.yml workflows filter: ${path}`);
    }
    if (!workflowsTriggers.some((trigger) => trigger.test(path))) {
      followedMissing.push(`pre-push CI_WORKFLOWS: ${path}`);
    }
  }
  assert.deepEqual(
    followedMissing,
    [],
    `every file the walk follows must re-run this contract:\n${followedMissing.join('\n')}`,
  );
});

test('ci.yml and pre-push re-run admin-api when a file its specs import or read changes', () => {
  // admin-api's specs load rows through the bridge's binder and checkpoint
  // store, pin the gateway's client-IP rule, and read the Nest sources that
  // name the settings it reads (env-parity.spec.ts). A change to one of them
  // alone must run the packages job and the PACKAGES lane.
  const { inputs, followed } = workspaceInputs('apps/admin-api');
  for (const reached of ['apps/sync-bridge/src/state/store.ts', 'infra/cloudflare/gateway/gateway.mjs', 'apps/api/src/common/maintenance-mode.ts']) {
    assert.ok(inputs.includes(reached), `the walk must reach ${reached}`);
  }
  const packagesFilter = pathsFilterEntries('packages');
  const packagesTriggers = prePushFlagTriggers('PACKAGES');
  const missing = [];
  for (const path of inputs) {
    if (!packagesFilter.some((glob) => pathFilterMatches(glob, path))) missing.push(`ci.yml packages filter: ${path}`);
    if (!packagesTriggers.some((trigger) => trigger.test(path))) missing.push(`pre-push PACKAGES: ${path}`);
  }
  assert.deepEqual(missing, [], `every file admin-api's specs import or read must re-run them:\n${missing.join('\n')}`);
  const workflowsFilter = pathsFilterEntries('workflows');
  const workflowsTriggers = prePushFlagTriggers('CI_WORKFLOWS');
  const followedMissing = [];
  for (const path of [...followed, 'apps/admin-api/src/app.ts', 'apps/admin-api/test/pipeline.spec.ts']) {
    if (!workflowsFilter.some((glob) => pathFilterMatches(glob, path))) followedMissing.push(`ci.yml workflows filter: ${path}`);
    if (!workflowsTriggers.some((trigger) => trigger.test(path))) followedMissing.push(`pre-push CI_WORKFLOWS: ${path}`);
  }
  assert.deepEqual(followedMissing, [], `every file the walk follows must re-run this contract:\n${followedMissing.join('\n')}`);
});

test('ci.yml, pre-push and knip gate the ops-run workspace (#3042)', () => {
  // ops-run is the only path for Gate-2 database writes, so its refusal
  // tests must run on every change to it. A mistyped filter output yields a
  // permanently skipped job, and ci-gate's `if: always()` reads skipped as
  // green, so the output, the filter, the job and the gate are pinned together.
  const ci = stripComments(read(CI));
  assert.match(ci, /opsRun: \$\{\{ steps\.filter\.outputs\.opsRun \}\}/);
  const filter = /^\s{12}opsRun:\n((?:\s{14}.*\n)+)/m.exec(ci);
  assert.ok(filter, 'ci.yml must define an opsRun path filter');
  assert.match(filter[1], /- 'apps\/ops-run\/\*\*'/);
  // ledger-draft.test.ts validates its output with the #3043 checker, so a
  // change to the checker alone must still run these tests.
  assert.match(filter[1], /- 'scripts\/check-migration-ledger\.mjs'/);
  // The g6-roles-drift check (#3015) imports the G6 generator, the ops grants
  // and the plan lock, so a change to any of them alone must run it.
  assert.match(filter[1], /- 'scripts\/migration\/lib\/g6-roles\.mjs'/);
  assert.match(filter[1], /- 'scripts\/migration\/lib\/g6-ops-grants\.mjs'/);
  assert.match(filter[1], /- 'docs\/migration\/g6-plan\.lock\.json'/);

  const job = jobBlock(ci, 'ops-run');
  assert.match(
    job,
    /if: needs\.changes\.outputs\.opsRun == 'true' \|\| needs\.changes\.outputs\.packages == 'true' \|\| needs\.changes\.outputs\.root == 'true'/,
  );
  assert.match(job, /npm run typecheck -w @gogocash\/ops-run/);
  assert.match(job, /npm run test -w @gogocash\/ops-run/);
  // The rs0 suites need a replica set; ci.yml stays lean (no `image: mongo`).
  assert.doesNotMatch(job, /test:rs0/);
  const gate = jobBlock(read(CI), 'ci-gate');
  assert.ok(gateDependencies(gate).includes('ops-run'), 'ci-gate must require the ops-run job');
  assert.ok(gateResultReferences(gate).includes('ops-run'), 'ci-gate must inspect the ops-run job result');

  // pre-push runs `set -eu`, so OPS_RUN must be initialised before any use.
  const hook = stripComments(read(PRE_PUSH));
  assert.match(hook, /^OPS_RUN=0$/m);
  assert.match(hook, /touched '\^apps\/ops-run\/' && OPS_RUN=1/);
  assert.match(hook, /touched '\^scripts\/check-migration-ledger\\\.mjs\$' && OPS_RUN=1/);
  assert.match(hook, /touched '\^scripts\/migration\/lib\/g6-roles\\\.mjs\$' && OPS_RUN=1/);
  assert.match(hook, /touched '\^scripts\/migration\/lib\/g6-ops-grants\\\.mjs\$' && OPS_RUN=1/);
  assert.match(hook, /touched '\^docs\/migration\/g6-plan\\\.lock\\\.json\$' && OPS_RUN=1/);
  assert.match(hook, /touched '\^packages\/tsconfig\/' && OPS_RUN=1/);
  assert.match(hook, /touched "\$ROOT_CONFIG" && OPS_RUN=1/);
  assert.match(hook, /npm run typecheck -w @gogocash\/ops-run/);
  assert.match(hook, /npm run test -w @gogocash\/ops-run/);

  // apps/api/src/migration/ops-run-purge-manifest.parity.spec.ts pins the purge
  // manifest to the reviewed API script, so a manifest-only change must still
  // run the api specs, in CI (the api filter) and in pre-push (API=1).
  const api = /^\s{12}api:\n((?:\s{14}.*\n)+)/m.exec(read(CI));
  assert.ok(api, 'ci.yml must define an api path filter');
  assert.match(api[1], /- 'apps\/ops-run\/manifests\/\*\*'/);
  assert.match(
    hook,
    /touched '\^apps\/api\/' && API=1\n(?:[ \t]*\n)*[ \t]*touched '\^apps\/ops-run\/manifests\/' && API=1/,
    'pre-push must set API=1 for a manifest change, next to the apps/api rule',
  );

  // knip treats the binary as an entry, so an unwired export still fails dead-code.
  const knip = JSON.parse(read('knip.json'));
  assert.ok(knip.workspaces['apps/ops-run']?.entry?.includes('bin/ops-run.ts'), 'knip must enter ops-run at bin/ops-run.ts');
});

test('ci.yml, pre-push and knip gate the sync-bridge workspace (#3020)', () => {
  // The bridge is the D4 live mirror, so its unit tests (config guards, exit
  // codes, the PGlite applier) gate every change to it. As for ops-run, the
  // output, the filter, the job and the gate are pinned together: a mistyped
  // output is a permanently skipped job, which ci-gate reads as green.
  const ci = stripComments(read(CI));
  assert.match(ci, /syncBridge: \$\{\{ steps\.filter\.outputs\.syncBridge \}\}/);
  const filter = /^\s{12}syncBridge:\n((?:\s{14}.*\n)+)/m.exec(ci);
  assert.ok(filter, 'ci.yml must define a syncBridge path filter');
  assert.match(filter[1], /- 'apps\/sync-bridge\/\*\*'/);
  // test/pg-url-copy.test.ts pins the bridge's copy of the migration-compare
  // Postgres URL rules (#3024), so a change to that file runs it too.
  assert.match(filter[1], /- 'apps\/migration-compare\/src\/sql\/pg-url\.ts'/);
  // The bridge imports the archive-age helper (scripts/migration/lib), its
  // evidence test feeds the D4 exit tracker, which imports the ledger
  // checker, so a change to any of them runs the bridge's tests too.
  assert.match(filter[1], /- 'scripts\/migration\/d4-exit-status\.mjs'/);
  assert.match(filter[1], /- 'scripts\/migration\/lib\/\*\*'/);
  assert.match(filter[1], /- 'scripts\/check-migration-ledger\.mjs'/);

  const job = jobBlock(ci, 'sync-bridge');
  assert.match(job, /name: sync-bridge · typecheck \+ tests/);
  assert.match(
    job,
    /if: needs\.changes\.outputs\.syncBridge == 'true' \|\| needs\.changes\.outputs\.packages == 'true' \|\| needs\.changes\.outputs\.root == 'true'/,
  );
  assert.match(job, /uses: \.\/\.depot\/actions\/setup-node-monorepo/);
  assert.match(job, /run: npm run typecheck -w @gogocash\/sync-bridge/);
  assert.match(job, /run: npm run test -w @gogocash\/sync-bridge/);
  // The rs0, Postgres-engine and e2e tiers need Docker; they run only in
  // sync-bridge-conformance.yml, never in the lean ci.yml.
  assert.doesNotMatch(ci, /test:(?:rs0|pg|e2e) -w @gogocash\/sync-bridge/);
  // The kill-and-resume soak (#3020 S5) is a manual command: its short form
  // runs inside the rs0 tier, and the 1 h run is an explicit opt-in.
  assert.doesNotMatch(ci, /\brun soak\b/);
  const gate = jobBlock(read(CI), 'ci-gate');
  assert.ok(gateDependencies(gate).includes('sync-bridge'), 'ci-gate must require the sync-bridge job');
  assert.ok(gateResultReferences(gate).includes('sync-bridge'), 'ci-gate must inspect the sync-bridge job result');

  // pre-push runs `set -eu`, so SYNC_BRIDGE must be initialised before any use.
  // The workspace imports packages/data-model and packages/db by relative
  // path, packages/money through data-model's toPg, and extends
  // packages/tsconfig, so a change to any of them re-runs it.
  const hook = stripComments(read(PRE_PUSH));
  const init = hook.search(/^SYNC_BRIDGE=0$/m);
  assert.ok(init > 0, 'pre-push must initialise SYNC_BRIDGE=0');
  for (const rule of [
    "touched '^apps/sync-bridge/' && SYNC_BRIDGE=1",
    "touched '^apps/migration-compare/src/sql/pg-url\\.ts$' && SYNC_BRIDGE=1",
    "touched '^packages/data-model/' && SYNC_BRIDGE=1",
    "touched '^packages/db/' && SYNC_BRIDGE=1",
    "touched '^packages/money/' && SYNC_BRIDGE=1",
    "touched '^packages/tsconfig/' && SYNC_BRIDGE=1",
    "touched '^scripts/migration/d4-exit-status\\.mjs$' && SYNC_BRIDGE=1",
    "touched '^scripts/migration/lib/' && SYNC_BRIDGE=1",
    "touched '^scripts/check-migration-ledger\\.mjs$' && SYNC_BRIDGE=1",
    'touched "$ROOT_CONFIG" && SYNC_BRIDGE=1',
  ]) {
    const at = hook.indexOf(`\n${rule}\n`);
    assert.ok(at > init, `pre-push must set SYNC_BRIDGE after initialising it: ${rule}`);
  }
  assert.match(
    hook,
    /^if \[ "\$SYNC_BRIDGE" = 1 \]; then\n\s+run '[^'\n]+'\s+npm run typecheck -w @gogocash\/sync-bridge\n\s+run '[^'\n]+'\s+npm run test -w @gogocash\/sync-bridge\nfi$/m,
  );
  assert.doesNotMatch(hook, /test:(?:rs0|pg|e2e) -w @gogocash\/sync-bridge/);
  assert.doesNotMatch(hook, /\brun soak\b/, 'pre-push must never run the soak');

  // knip enters at the binaries (the bridge, evidence export, flip/rollback,
  // erasure-replay, reseed) and the tests. The soak command is run directly,
  // and kill-child.ts and stage-child.ts are spawned as child processes, never
  // imported, so each is an entry of its own.
  const knip = JSON.parse(read('knip.json'));
  assert.deepEqual(knip.workspaces['apps/sync-bridge'], {
    entry: [
      'bin/erasure-replay.ts',
      'bin/export-evidence.ts',
      'bin/flip.ts',
      'bin/reseed.ts',
      'bin/sync-bridge.ts',
      'test/**/*.test.ts',
      'test/soak/kill-resume-soak.ts',
      'test/support/kill-child.ts',
      'test/support/stage-child.ts',
    ],
    project: ['bin/**/*.ts', 'src/**/*.ts', 'test/**/*.ts'],
  });

  // The unit glob is not recursive, so the e2e tier (#3018) never runs in
  // `npm run test`; it has its own script, serial because each test spawns
  // and kills bridge processes.
  const manifest = JSON.parse(read('apps/sync-bridge/package.json'));
  assert.equal(manifest.scripts.test, 'node --test test/*.test.ts');
  assert.equal(manifest.scripts['test:e2e'], 'node --test --test-concurrency=1 test/e2e/*.e2e.test.ts');
  assert.equal(manifest.scripts.soak, 'node test/soak/kill-resume-soak.ts');
  assert.doesNotMatch(read(SYNC_BRIDGE_CONFORMANCE), /\brun soak\b/, 'the conformance workflow never runs the soak command');
});

test('pg is allowed only in migration workspaces (decision 17)', () => {
  // Decision 17 (2026-10-03): node-postgres is the bridge's runtime driver,
  // pinned exactly, and no product workspace may take a Postgres driver
  // through the back door.
  const DRIVERS = ['pg', 'pg-pool', 'postgres'];
  const FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
  for (const workspace of ['apps/api', 'apps/app', 'apps/admin']) {
    const manifest = JSON.parse(read(`${workspace}/package.json`));
    for (const field of FIELDS) {
      for (const driver of DRIVERS) {
        assert.equal(
          Object.hasOwn(manifest[field] ?? {}, driver),
          false,
          `${workspace} must not list ${driver} in ${field} (decision 17)`,
        );
      }
    }
  }
  const bridge = JSON.parse(read('apps/sync-bridge/package.json'));
  assert.equal(bridge.name, '@gogocash/sync-bridge');
  assert.deepEqual(bridge.dependencies, { mongodb: '7.5.0', pg: '8.23.1' });
  // Extended 2026-10-10 (Route A): the Workers API reaches Postgres through
  // Hyperdrive with the same driver, at the same exact version, so the repo
  // never carries two.
  const customerApi = JSON.parse(read('apps/customer-api/package.json'));
  assert.equal(customerApi.dependencies.pg, bridge.dependencies.pg);
  // The admin API Worker (W1 S2) takes the same driver at the same version.
  const adminApi = JSON.parse(read('apps/admin-api/package.json'));
  assert.equal(adminApi.dependencies.pg, bridge.dependencies.pg);
});

test('ci.yml, pre-push and knip gate the migration-compare workspace (#3017)', () => {
  // The nightly compare's unit tier must run on every change to it or to the
  // packages it imports by relative path. A mistyped filter output yields a
  // permanently skipped job, and ci-gate's `if: always()` reads skipped as
  // green, so the output, the filter, the job and the gate are pinned together.
  const ci = stripComments(read(CI));
  assert.match(ci, /migrationCompare: \$\{\{ steps\.filter\.outputs\.migrationCompare \}\}/);
  const filter = /^\s{12}migrationCompare:\n((?:\s{14}.*\n)+)/m.exec(ci);
  assert.ok(filter, 'ci.yml must define a migrationCompare path filter');
  assert.match(filter[1], /- 'apps\/migration-compare\/\*\*'/);
  // Its tests pin their copy of the bridge's sync schema, so that file re-runs them.
  assert.match(filter[1], /- 'apps\/sync-bridge\/src\/state\/sync-schema\.sql'/);

  const job = jobBlock(ci, 'migration-compare');
  assert.match(job, /name: migration-compare · typecheck \+ tests/);
  assert.match(
    job,
    /if: needs\.changes\.outputs\.migrationCompare == 'true' \|\| needs\.changes\.outputs\.packages == 'true' \|\| needs\.changes\.outputs\.root == 'true'/,
  );
  assert.match(job, /runs-on: depot-ubuntu-24\.04-4\b/);
  assert.match(job, /timeout-minutes: 10\b/);
  assert.match(job, /uses: \.\/\.depot\/actions\/setup-node-monorepo/);
  assert.match(job, /npm run typecheck -w @gogocash\/migration-compare/);
  assert.match(job, /npm run test -w @gogocash\/migration-compare/);
  // The real-Postgres tier needs a container; ci.yml stays lean.
  assert.doesNotMatch(ci, /test:pg/, 'ci.yml must never run a test:pg tier');
  const gate = jobBlock(read(CI), 'ci-gate');
  assert.ok(gateDependencies(gate).includes('migration-compare'), 'ci-gate must require the migration-compare job');
  assert.ok(
    gateResultReferences(gate).includes('migration-compare'),
    'ci-gate must inspect the migration-compare job result',
  );

  // pre-push runs `set -eu`, so MIGRATION_COMPARE must be initialised before any use.
  const hook = stripComments(read(PRE_PUSH));
  assert.match(hook, /^MIGRATION_COMPARE=0$/m);
  assert.match(hook, /^touched '\^apps\/sync-bridge\/src\/state\/sync-schema\\\.sql\$' && MIGRATION_COMPARE=1$/m);
  for (const trigger of ["'\\^apps\\/migration-compare\\/'", "'\\^packages\\/data-model\\/'", "'\\^packages\\/db\\/'", "'\\^packages\\/money\\/'", "'\\^packages\\/tsconfig\\/'", '"\\$ROOT_CONFIG"']) {
    assert.match(hook, new RegExp(`touched ${trigger} && MIGRATION_COMPARE=1`), `pre-push must set MIGRATION_COMPARE for ${trigger}`);
  }
  assert.match(hook, /if \[ "\$MIGRATION_COMPARE" = 1 \]; then\n(?:.*\n){0,2}.*npm run typecheck -w @gogocash\/migration-compare/);
  assert.match(hook, /npm run test -w @gogocash\/migration-compare/);
  assert.doesNotMatch(hook, /test:pg/, 'pre-push must not run a test:pg tier');

  // knip treats both binaries (the CLI and the nightly runner the image runs,
  // #3017 K9) as entries, so an unwired export still fails dead-code.
  const knip = JSON.parse(read('knip.json'));
  const workspace = knip.workspaces['apps/migration-compare'];
  assert.deepEqual(workspace?.entry, ['bin/migration-compare.ts', 'bin/migration-compare-nightly.ts', 'test/**/*.test.ts']);
  assert.deepEqual(workspace?.project, ['bin/**/*.ts', 'src/**/*.ts', 'test/**/*.ts']);

  // Decision 17: pg 8.23.1 pinned exactly, and the compare never connects to
  // Mongo, so it has no mongodb dependency at all.
  const manifest = JSON.parse(read('apps/migration-compare/package.json'));
  assert.equal(manifest.name, '@gogocash/migration-compare');
  assert.equal(manifest.private, true);
  assert.equal(manifest.dependencies?.pg, '8.23.1');
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    assert.equal(manifest[section]?.mongodb, undefined, `migration-compare must not depend on mongodb (${section})`);
  }
  assert.equal(manifest.scripts.test, 'node --test test/*.test.ts');
  assert.equal(manifest.scripts['test:pg'], 'node --test --test-concurrency=1 test/pg/*.pg.test.ts');
});

test('the migration-compare postgres:18 tier runs in its own lean, secret-free workflow (#3017)', () => {
  const MIGRATION_COMPARE_CONFORMANCE = '.depot/workflows/migration-compare-conformance.yml';
  const w = stripComments(read(MIGRATION_COMPARE_CONFORMANCE));

  // A PR touching the workspace, this workflow or the lockfile, and dispatch;
  // no schedule and no push trigger.
  const on = /^on:[ \t]*\n((?:[ \t]*\n|[ \t]+\S.*\n)*)/m.exec(w)?.[1] ?? '';
  assert.deepEqual(
    [...on.matchAll(/^  ([a-z_]+):/gm)].map((match) => match[1]),
    ['pull_request', 'workflow_dispatch'],
  );
  const paths = [...on.matchAll(/^ {6}- "([^"]+)"[ \t]*$/gm)].map((match) => match[1]);
  assert.deepEqual(paths, ['apps/migration-compare/**', MIGRATION_COMPARE_CONFORMANCE, 'package-lock.json']);
  assert.doesNotMatch(w, /^\s+(?:schedule|push):/m);

  // Every permissions block is exactly contents: read, and no secret is read.
  const lines = w.split('\n');
  const permissionBlocks = [];
  lines.forEach((line, index) => {
    const head = /^(\s*)permissions:(.*)$/.exec(line);
    if (!head) return;
    const body = [];
    for (const next of lines.slice(index + 1)) {
      if (next.trim() === '') continue;
      if (next.length - next.trimStart().length <= head[1].length) break;
      body.push(next.trim());
    }
    permissionBlocks.push({ indent: head[1].length, inline: head[2].trim(), body });
  });
  assert.ok(permissionBlocks.some((block) => block.indent === 0), 'top-level permissions are declared');
  for (const block of permissionBlocks) {
    assert.equal(block.inline, '', 'a permissions block may not be inline');
    assert.deepEqual(block.body, ['contents: read'], 'every permissions block is exactly contents: read');
  }
  assert.doesNotMatch(w, /\bsecrets\./, 'the conformance tier must not receive a secret');
  assert.doesNotMatch(w, /github\.token/);
  assert.doesNotMatch(w, /upload-artifact|actions\/cache/, 'no artifact or cache may carry test data');

  // Only the two SHA-pinned actions; checkout keeps no token; setup-node restores no cache.
  const uses = [...w.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map((match) => match[1]);
  assert.deepEqual(uses.map((ref) => ref.split('@')[0]).sort(), ['actions/checkout', 'actions/setup-node']);
  for (const ref of uses) assert.match(ref, /^actions\/(?:checkout|setup-node)@[0-9a-f]{40}$/);
  assert.match(w, /^\s+persist-credentials:\s*false\s*$/m);
  assert.match(w, /^\s+package-manager-cache:\s*false\s*$/m);
  assert.doesNotMatch(w, /^\s+cache(?:-dependency-path)?:/m);

  // Order: hidden-code scan, then npm 12.0.1, then npm ci without lifecycle scripts.
  const scan = w.indexOf('node scripts/check-hidden-code.mjs');
  const npmPin = w.indexOf('npm install --global npm@12.0.1');
  const install = w.indexOf('npm ci --ignore-scripts --include=dev');
  assert.ok(scan > 0, 'the workflow must scan for hidden code');
  assert.ok(npmPin > scan, 'the npm pin must follow the hidden-code scan');
  assert.ok(install > npmPin, 'npm ci must follow the npm pin');
  assert.doesNotMatch(w, /npm ci(?! --ignore-scripts)/, 'every npm ci must pass --ignore-scripts');

  // The digest-pinned postgres:18 on loopback, waited on with pg_isready.
  const run = w.indexOf(
    'docker run -d --name compare-pg -e POSTGRES_HOST_AUTH_METHOD=trust -e LANG=C.UTF-8 -p 127.0.0.1:55432:5432 postgres:18@sha256:6737476511d43c91c7cee9aa027b5d30458b7ed0f3af663ff8715c14ce4355b6',
  );
  assert.ok(run > install, 'Postgres starts after the install, from the pinned digest');
  // Every image reference (not the postgres:// test URL) is tag@sha256.
  const images = [...w.matchAll(/\bpostgres:(?!\/\/)[^\s"']+/g)].map((match) => match[0]);
  assert.ok(images.length > 0, 'the workflow must name its Postgres image');
  for (const image of images) assert.match(image, /^postgres:18@sha256:[0-9a-f]{64}$/, `${image} must be pinned by digest`);
  const ready = w.indexOf('docker exec compare-pg pg_isready');
  assert.ok(ready > run, 'the tier waits on pg_isready inside the container');

  // The tier itself, required so it cannot pass by skipping.
  const tier = w.indexOf('npm run test:pg -w @gogocash/migration-compare');
  assert.ok(tier > ready);
  assert.match(w, /COMPARE_TEST_PG_URL: "postgres:\/\/postgres@127\.0\.0\.1:55432\/postgres"/);
  assert.match(w, /COMPARE_REQUIRE_PG: "1"/);

  // The container and its volumes are removed even when a step failed.
  const cleanup = jobBlock(w, 'conformance').split(/^ {6}- /m).find((step) => step.includes('docker rm -f -v compare-pg'));
  assert.ok(cleanup, 'the container must be removed with docker rm -f -v');
  assert.match(cleanup, /^\s+if: always\(\)\s*$/m);
  assert.ok(w.indexOf('docker rm -f -v compare-pg') > tier);

  // Expressions reach shells through env, never interpolated into a script.
  for (const line of w.split('\n').filter((l) => l.includes('${{'))) {
    assert.match(line, /^\s*(?:-\s+)?(?:[A-Z][A-Z0-9_]*|name|group):\s/, `expression outside env/name/group: ${line.trim()}`);
  }

  // Listed in the workflow README with no secrets.
  const readme = read(DEPOT_WORKFLOWS_README);
  const row = readme.split('\n').find((line) => line.startsWith('| `migration-compare-conformance.yml` |'));
  assert.ok(row, '.depot/workflows/README.md must list the conformance workflow');
  assert.match(row, /\| none \|$/);
});

test('the float8::numeric migration-SQL ban runs in a gate (#3047)', () => {
  // No migration SQL is tracked yet, so a ban that nothing runs would stay
  // green until the first lossy cast shipped. Repo-wide, not path-filtered:
  // its targets sit outside packages/** (apps/sync-bridge, scripts/migration).
  const manifest = JSON.parse(read('package.json'));
  assert.match(
    manifest.scripts['test:migration-sql'] ?? '',
    /scripts\/check-migration-sql\.test\.mjs/,
    'package.json must expose test:migration-sql',
  );
  assert.match(
    jobBlock(read(CI), 'repo-wide'),
    /npm run test:migration-sql/,
    'repo-wide must run the migration-SQL ban',
  );
  assert.match(
    stripComments(read(PRE_PUSH)),
    /npm run test:migration-sql/,
    'pre-push must run the migration-SQL ban',
  );
});

test('ci.yml runs targeted GoGoTrack suites (#953 Phase 6)', () => {
  const ci = read(CI);
  assert.match(ci, /^\s{2}gototrack:/m, 'ci.yml must define a gototrack targeted-suites job');
  assert.match(ci, /npm run test:gototrack -w @gogocash\/mobile/, 'gototrack job must run the mobile gototrack suite');
  assert.match(
    ci,
    /npm run test:gototrack:api -w @gogocash\/mobile/,
    'gototrack job must run the api gototrack suite via the mobile workspace script',
  );
  assert.match(
    ci,
    /gototrack:\s*\n(?:[^\n]*\n)*?\s+- 'apps\/api\/src\/gototrack\/\*\*'/,
    'changes filter must include apps/api/src/gototrack/**',
  );
});

test('aggregate gates enumerate every dependency explicitly and fail closed', () => {
  for (const [path, gate] of [
    [CI, 'ci-gate'],
    [DEVSECOPS, 'devsecops-gate'],
  ]) {
    const block = jobBlock(read(path), gate);
    assert.doesNotMatch(block, /join\(needs\.\*\.result/, `${path} must not rely on Depot wildcard needs expansion`);
    assert.deepEqual(
      gateResultReferences(block).sort(),
      gateDependencies(block).sort(),
      `${gate} must inspect every declared dependency exactly once`,
    );
  }
});

test('ci.yml uses non-mutating lint:ci, never the auto-fixing lint', () => {
  const ci = read(CI);
  assert.match(ci, /lint:ci/, 'ci.yml must use lint:ci');
  assert.doesNotMatch(ci, /run:\s*npm run lint(?!:ci)\b/, 'ci.yml must not run the mutating `npm run lint`');
});

test('ci.yml stays lean — none of the heavy jobs that made CI too expensive', () => {
  const ci = stripComments(read(CI));
  const heavy = [
    /docker build/i,
    /mongodump/i,
    /image:\s*mongo/i,
    /next build/i,
    /expo export/i,
    /eas build/i,
    /runs-on:\s*macos/i,
    /\btrivy\s+(?:fs|image|repo|config)\b/i,
    /\bsemgrep\s+scan\b/i,
    // #3023: the Postgres dump/restore round trip has its own workflow.
    /postgres:\d/i,
    /pg_dump|pg_restore/i,
    /synthetic-roundtrip/,
  ];
  for (const h of heavy) {
    assert.doesNotMatch(ci, h, `ci.yml must not contain a heavy step matching ${h}`);
  }
});

test('Depot workflows run on depot-ubuntu-24.04* runners', () => {
  const depotRunner = /runs-on:\s*depot-ubuntu-24\.04(?:-\d+)?\b/;
  for (const file of [
    CI,
    VERIFY,
    DRILL,
    CAPTURE_PROBES,
    PG18_PROOF,
    API_GOLDEN,
    PG_BACKUP_ROUNDTRIP,
    PG_RESTORE_DRILL,
    PG_RESTORE_DRILL_PREVIEW,
    DOCKER_CACHE,
    DEVSECOPS,
    IMAGES,
    POSTHOG_CONTROL_PLANE,
    RAILWAY_DRIFT,
    NATIVE_ANDROID,
    AUTOMERGE,
    PROMOTE,
    PRODUCTION_SMOKE,
    STAGING_SMOKE,
    PREVIEW_PLAYWRIGHT,
  ]) {
    const body = stripComments(read(file));
    assert.match(body, depotRunner, `${file} must use a depot-ubuntu-24.04* runner`);
    assert.doesNotMatch(body, /runs-on:\s*ubuntu-24\.04\b/, `${file} must not use GitHub-hosted ubuntu-24.04`);
  }
});

test('native-android.yml installs the Android SDK packages the app compiles against (#2993)', () => {
  // The lane died in "Setup Android SDK" before any build: setup-android v4
  // ships cmdline-tools 20.0, whose sdkmanager has no `tools` package, so
  // asking for it exits 1. The same line installed only platform 36 while
  // RN 0.88 compiles against 37. Derived from app.config.js, not node_modules,
  // because this suite also runs on runners with no npm install.
  const body = stripComments(read(NATIVE_ANDROID));
  const line = body.match(/^\s*packages:\s*"([^"]*)"/m);
  assert.ok(line, 'native-android.yml must list setup-android packages');
  const packages = line[1].split(/\s+/).filter(Boolean);
  assert.ok(!packages.includes('tools'), 'the obsolete `tools` package no longer exists in sdkmanager');
  const compileSdk = read('apps/app/app.config.js').match(/compileSdkVersion:\s*(\d+)/);
  assert.ok(compileSdk, 'app.config.js must pin compileSdkVersion');
  const api = compileSdk[1];
  assert.ok(
    packages.some((p) => p === `platforms;android-${api}` || p === `platforms;android-${api}.0`),
    `setup-android must install the compileSdk ${api} platform; got ${packages.join(' ')}`,
  );
  assert.ok(
    packages.some((p) => p.startsWith(`build-tools;${api}.`)),
    `setup-android must install build-tools ${api}.x; got ${packages.join(' ')}`,
  );
  assert.ok(packages.some((p) => p.startsWith('ndk;')), 'setup-android must install the NDK');
});

test('native-android.yml gives the Gradle daemon enough heap for R8 (#2993)', () => {
  // Run 5gn3wqtjml died in :app:minifyReleaseWithR8 with "the JVM garbage
  // collector is thrashing" at the project template's 2 GiB. The
  // ORG_GRADLE_PROJECT_org.gradle.jvmargs env only sets a project property;
  // the daemon reads its JVM args from gradle.properties, and the one in
  // GRADLE_USER_HOME outranks the project's file.
  const body = stripComments(read(NATIVE_ANDROID));
  const write = body.match(
    /org\.gradle\.jvmargs=-Xmx(\d+)g[^\n]*>>\s*"\$\{HOME\}\/\.gradle\/gradle\.properties"/,
  );
  assert.ok(write, 'native-android.yml must write org.gradle.jvmargs into ${HOME}/.gradle/gradle.properties');
  assert.ok(Number(write[1]) >= 6, `the daemon needs at least 6 GiB for R8; got ${write[1]} GiB`);
  assert.ok(
    body.indexOf(write[0]) < body.indexOf('eas build --local'),
    'the heap must be raised before eas build --local runs',
  );
});

test('native-android.yml runs eas build --local on 8-CPU Depot without leaking tokens', () => {
  const body = stripComments(read(NATIVE_ANDROID));
  assert.match(body, /runs-on:\s*depot-ubuntu-24\.04-8/, 'native Android needs 8-CPU Depot');
  assert.match(body, /eas build --local/, 'must use eas build --local');
  assert.match(body, /workflow_dispatch:/, 'native Android stays manual until Gate 3');
  assert.match(body, /secrets\.EXPO_TOKEN/, 'needs EXPO_TOKEN for EAS credentials');
  assert.match(body, /secrets\.DEPOT_TOKEN/, 'optional DEPOT_TOKEN for Gradle cache');
  assert.doesNotMatch(body, /EXPO_PUBLIC_.*DEPOT/, 'never inline DEPOT_TOKEN into the client bundle');
  assert.match(body, /enable_sccache/, 'sccache spike must be kill-switchable');
  assert.match(body, /eas-cli@21\.2\.0/, 'native builds must use the newest policy-eligible EAS CLI');
  assert.doesNotMatch(body, /eas-cli@latest/, 'native builds must never install a moving EAS CLI');
  assert.match(body, /SCCACHE_VERSION=0\.16\.0/, 'sccache must use the newest quarantined release');
  assert.match(
    body,
    /aec995a83ad3dff3d14b6314e08858b7b73d35ca85a5bcf3d3a9ec07dee35588/,
    'sccache archive must be verified against its official release checksum',
  );
  assert.match(
    body,
    /EAS_LOCAL_BUILD_ARTIFACTS_DIR/,
    'local build must write the AAB to a known directory',
  );
  assert.match(
    body,
    /uses:\s*actions\/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a/,
    'the AAB must be uploaded or it dies with the sandbox',
  );
  assert.doesNotMatch(
    body,
    /secrets\.DEPOT_ORG_TOKEN/,
    'DEPOT_ORG_TOKEN is environment-scoped and would resolve empty here',
  );
});

// #2995 — dappstore-devnet is the only dApp Store lane Depot may build: it signs
// with the EAS-managed Play upload key. production-dappstore uses
// credentialsSource "local" (the dApp Store keystore never leaves the founder's
// Mac), and dappstore-pilot must not exist as a CI option.
test('native-android.yml offers only EAS-credentialed profiles, including dappstore-devnet', () => {
  const body = read(NATIVE_ANDROID);
  const block = body.match(/^ {6}profile:\n[\s\S]*?^ {8}options:\n((?: {10}(?:- [\w-]+|#.*)\n)+)/m);
  assert.ok(block, 'native-android.yml must declare a profile choice with options');
  const options = block[1]
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('- '))
    .map((line) => line.slice(2));
  assert.deepEqual(options, ['preview', 'closedtest', 'beta', 'production', 'dappstore-devnet']);
  const eas = JSON.parse(read('apps/app/eas.json'));
  const resolved = (name, key) => {
    for (let p = eas.build[name]; p; p = p.extends ? eas.build[p.extends] : undefined) {
      if (p.android && Object.hasOwn(p.android, key)) return p.android[key];
    }
    return undefined;
  };
  for (const option of options) {
    assert.ok(Object.hasOwn(eas.build, option), `${option} must be an eas.json build profile`);
    assert.notEqual(
      resolved(option, 'credentialsSource'),
      'local',
      `${option} signs with a local keystore and must never build on Depot`,
    );
  }
  assert.ok(!options.includes('production-dappstore'), 'production-dappstore builds only on the founder Mac');
  assert.ok(!options.includes('dappstore-pilot'), 'dappstore-pilot must not be a Depot option');
});

test('admin job also runs on API-only changes (admin tests read apps/api/src)', () => {
  const ci = stripComments(read(CI));
  const admin = ci.match(/^\s{2}admin:\n([\s\S]*?)(?=^\s{2}[a-z][\w-]*:\n)/m);
  assert.ok(admin, 'admin job must exist');
  assert.match(
    admin[1],
    /^\s{4}if:.*needs\.changes\.outputs\.api == 'true'/m,
    'an API-only change must still run the admin suite',
  );
});

test('heavy CI jobs use 8-CPU Depot runners; docker-cache bakes on Depot', () => {
  const ci = stripComments(read(CI));
  // api-test is the split-out heavy leg; api-typecheck/api-lint ride -4.
  for (const job of ['api-test', 'app', 'admin', 'repo-wide']) {
    assert.match(
      ci,
      new RegExp(`^\\s{2}${job}:[\\s\\S]*?runs-on:\\s*depot-ubuntu-24\\.04-8`, 'm'),
      `${job} must run on depot-ubuntu-24.04-8`,
    );
  }
  const bake = stripComments(read(DOCKER_CACHE));
  assert.match(bake, /depot\/bake-action@/, 'docker-cache must use depot/bake-action');
  assert.match(bake, /docker-bake\.hcl/, 'docker-cache must bake docker-bake.hcl');
  assert.match(bake, /id-token:\s*write/, 'docker-cache needs OIDC for Depot');
  assert.match(read(DEPOT_JSON), /"id"\s*:\s*"8jr212srbj"/, 'depot.json must pin project 8jr212srbj');
});

test('setup-node composite pins Node 26.5.1 and installs with npm ci', () => {
  const s = read(SETUP);
  assert.match(s, /node-version:\s*["']?26\.5\.1["']?/, 'composite must pin patched Node 26.5.1');
  assert.match(s, new RegExp(escapeRegExp(repositoryPackageManager)), 'composite must use the repository npm version');
  assert.match(
    s,
    new RegExp(`node26-npm${escapeRegExp(repositoryNpmVersion)}-`),
    'node_modules cache must include npm identity',
  );
  assert.doesNotMatch(
    s,
    /name:\s*Use repository npm version\s*\n\s*if:/,
    'npm policy must be pinned even when node_modules is restored from cache',
  );
  assert.match(
    s,
    /working-directory:\s*\$\{\{\s*runner\.temp\s*\}\}/,
    'npm must bootstrap outside the devEngines-gated checkout',
  );
  assert.match(
    s,
    /name:\s*Verify repository npm version[\s\S]*?npm --version/,
    'the composite must verify the exact npm pin before repository installs',
  );
  assert.match(
    s,
    new RegExp(`expected=["']${escapeRegExp(repositoryNpmVersion)}["']`),
    'the verification must derive from the exact root packageManager pin',
  );
  assert.match(
    s,
    /if \[ "\$actual" != "\$expected" \]; then[\s\S]*?exit 1[\s\S]*?fi/,
    'an npm version mismatch must fail the composite',
  );
  assert.ok(
    s.indexOf('name: Verify repository npm version') < s.indexOf('run: npm ci'),
    'the exact npm verification must run before npm ci',
  );
  assert.match(s, /npm ci/, 'composite must install via npm ci');
});

test('retained build lanes use the repository npm pin with release-age support', () => {
  assert.match(
    read(RETIRED_GITHUB_SETUP),
    new RegExp(escapeRegExp(repositoryPackageManager)),
    'retained GitHub rollback action must not restore npm 10',
  );
  assert.match(
    read(CLOUD_BUILD),
    new RegExp(`_NPM_VERSION:\\s*["']${escapeRegExp(repositoryNpmVersion)}["']`),
    'retained Cloud Build rollback lane must enforce the repository npm policy',
  );
});

test('local push gates execute tools through the enforced npm binary', () => {
  const hook = read(PRE_PUSH);
  assert.doesNotMatch(hook, /\bnpx\b/, 'a stale standalone npx can bypass or conflict with devEngines');
  for (const tool of ['tsc', 'turbo', 'knip']) {
    assert.match(hook, new RegExp(`npm exec -- ${tool}\\b`), `${tool} must resolve through the repository npm`);
  }
});

test('ci.yml references the Depot-local setup-node composite', () => {
  assert.match(
    read(CI),
    /\.\/\.depot\/actions\/setup-node-monorepo/,
    'ci.yml must use ./.depot/actions/setup-node-monorepo',
  );
});

test('pre-deploy-verify runs on preview + production and reuses the acceptance script', () => {
  const v = read(VERIFY);
  assert.match(v, /-\s*preview/, 'must trigger on the preview branch');
  assert.match(v, /-\s*production/, 'must trigger on the production branch');
  assert.match(v, /railway-acceptance\.sh/, 'must reuse scripts/railway-acceptance.sh');
});

test('pre-deploy-verify passes the CF Access service token to the acceptance smoke', () => {
  const v = read(VERIFY);
  assert.match(
    v,
    /CF_ACCESS_CLIENT_ID:\s*\$\{\{\s*secrets\.CLOUDFLARE_ACCESS_CLIENT_ID\s*\}\}/,
    'admin hosts are Access-enforced; the smoke needs the service-token client id',
  );
  assert.match(
    v,
    /CF_ACCESS_CLIENT_SECRET:\s*\$\{\{\s*secrets\.CLOUDFLARE_ACCESS_CLIENT_SECRET\s*\}\}/,
    'admin hosts are Access-enforced; the smoke needs the service-token secret',
  );
});

test('pre-deploy-verify and scheduled DevSecOps pass the CF Access token to the public sourcemap probe', () => {
  const v = read(VERIFY);
  const d = read(DEVSECOPS);
  assert.match(
    v,
    /Hard-gate public source maps \(production\)[\s\S]*?CF_ACCESS_CLIENT_ID:\s*\$\{\{\s*secrets\.CLOUDFLARE_ACCESS_CLIENT_ID\s*\}\}[\s\S]*?CF_ACCESS_CLIENT_SECRET:\s*\$\{\{\s*secrets\.CLOUDFLARE_ACCESS_CLIENT_SECRET\s*\}\}[\s\S]*?probe-public-sourcemaps\.mjs/,
    'production sourcemap hard-gate must present the Access service token, not only the acceptance smoke',
  );
  assert.match(
    d,
    /Scheduled public source-map exposure probe[\s\S]*?CF_ACCESS_CLIENT_ID:\s*\$\{\{\s*secrets\.CLOUDFLARE_ACCESS_CLIENT_ID\s*\}\}[\s\S]*?CF_ACCESS_CLIENT_SECRET:\s*\$\{\{\s*secrets\.CLOUDFLARE_ACCESS_CLIENT_SECRET\s*\}\}[\s\S]*?probe-public-sourcemaps\.mjs/,
    'weekly sourcemap probe must present the Access service token',
  );
});

test('pre-deploy service filtering compares a promoted lane to its own pre-push commit', () => {
  const v = read(VERIFY);
  assert.match(
    v,
    /base:\s*\$\{\{\s*github\.event_name == 'push' && github\.ref \|\| 'HEAD'\s*\}\}/,
    'push verification must not compare preview or production to main after both refs converge',
  );
});

test('pre-deploy-verify preview lane smokes Railway *-preview host pairs', () => {
  const v = read(VERIFY);
  assert.match(v, /echo "api_url=https:\/\/api-preview\.gogocash\.co"/);
  assert.match(v, /echo "admin_url=https:\/\/admin-preview\.gogocash\.co"/);
  assert.match(v, /echo "app_web_url=https:\/\/preview\.gogocash\.co"/);
});

test('pre-deploy-verify production lane smokes canonical hosts after Railway cutover', () => {
  const v = read(VERIFY);
  assert.match(v, /echo "api_url=https:\/\/api\.gogocash\.co"/);
  assert.match(v, /echo "admin_url=https:\/\/admin\.gogocash\.co"/);
  assert.match(v, /echo "app_web_url=https:\/\/app\.gogocash\.co"/);
  assert.doesNotMatch(
    v,
    /echo "api_url=https:\/\/api-beta\.gogocash\.co"/,
    'production lane must not treat api-beta as its own API host',
  );
  assert.match(v, /echo "legacy_app_url="/);
  assert.match(v, /echo "legacy_admin_url="/);
  assert.match(v, /echo "legacy_api_url="/);
  assert.match(v, /LEGACY_APP_URL:.*legacy_app_url/);
  assert.match(v, /LEGACY_ADMIN_URL:.*legacy_admin_url/);
  assert.match(v, /LEGACY_API_URL:.*legacy_api_url/);
});

test('pre-deploy acceptance binds GitHub services to exact Railway commit identity', () => {
  const v = stripComments(read(VERIFY));
  const identity = stripComments(read(RAILWAY_DEPLOYMENT_IDENTITY));
  assert.match(v, /railway status/, 'must resolve live Railway deployment metadata');
  assert.match(v, /\.latestDeployment/, 'must inspect the latest deployment');
  assert.match(v, /\.meta\.commitHash/, 'must bind deployment evidence to the source SHA');
  assert.match(
    identity,
    /CONVERGED_DEPLOYMENT_STATUSES\s*=\s*new Set\(\["SUCCESS", "SLEEPING"\]\)/,
    'converged states are exactly SUCCESS and the scaled-to-zero SLEEPING that follows it',
  );
  assert.match(
    identity,
    /!CONVERGED_DEPLOYMENT_STATUSES\.has\(deployment\.status\)/,
    'must fail closed on every status outside the converged set',
  );
  assert.match(
    v,
    /RAILWAY_DEPLOYMENT_KIND="\$identity_kind"/,
    'must pass the delivery contract kind to the identity validator',
  );
  assert.match(
    v,
    /RAILWAY_EXPECTED_DEPLOYMENT_IDENTITY="\$expected_identity"/,
    'must pass the exact source commit or image digest to the validator',
  );
  assert.match(v, /railway-deployment-identity\.mjs/, 'must use the fixture-tested deployment identity validator');
  assert.match(v, /RAILWAY_DEPLOYMENT_ID/, 'acceptance envelope must carry deployment id');
  assert.match(v, /RAILWAY_DEPLOYMENT_STATUS/, 'acceptance envelope must carry deployment status');
  assert.match(
    v,
    /RAILWAY_(?:PRODUCTION|PREVIEW)_READ_TOKEN/,
    'deployment provenance must use environment-scoped read tokens',
  );
});

test('pre-deploy manually verifies the preview app exact image and release marker', () => {
  const v = stripComments(read(VERIFY));
  assert.match(v, /workflow_dispatch:/, 'exact-image acceptance must be dispatchable after image publication');
  assert.match(v, /expected_sha:/, 'manual acceptance must require the release SHA');
  assert.match(v, /app_image_ref:/, 'manual acceptance must require the authorized image reference');
  assert.match(
    v,
    /ghcr\\\.io\/mygogocash\/gogocash-app-web@sha256:\[0-9a-f\]\{64\}/,
    'manual input must be constrained to the immutable app-web package digest',
  );
  assert.match(v, /configuredImage:\s*\.node\.source\.image/);
  assert.match(v, /deployedImage:\s*\.node\.latestDeployment\.meta\.image/);
  assert.match(v, /gogocash-app\|gogocash-app-preview\|image/);
  assert.match(v, /EXPECTED_APP_IMAGE_REF/, 'image delivery must compare against the explicit authorized digest');
  assert.match(v, /env-manifest\.json/, 'image delivery must bind the served runtime back to the release SHA');
  assert.match(
    v,
    /EXPECTED_SHA:.*steps\.env\.outputs\.expected_sha/,
    'manual release identity must not silently fall back to workflow-code SHA',
  );
});

test('a deferred preview app never suppresses api/admin deployment verification', () => {
  // The deferral is unconditional on a push: a manual workflow_dispatch is
  // never part of a promotion, so whenever the app filter matches (and it
  // matches on package-lock.json alone) preview could only ever go red. Worse,
  // it exited BEFORE contracts were built, so the Railway wait loop never ran
  // and the api/admin that DID deploy were left unverified — a real regression
  // could hide behind a routine, expected red. 2026-08-07: the 04afdfcc
  // promotion produced no preview health evidence at all for exactly this
  // reason. An always-failing marker belongs at notice level.
  const v = stripComments(read(VERIFY));
  // Anchor on the LANE else at its exact indentation. A lazy `else` now stops at
  // the nested workflow_dispatch else and would silently shrink the span under
  // inspection to almost nothing.
  const previewContracts = v.match(/ENVIRONMENT"\s*=\s*"preview"[\s\S]*?\n {10}else\n/)?.[0] ?? '';
  assert.ok(previewContracts, 'preview contract block must be locatable');
  assert.match(previewContracts, /gogocash-admin-preview/, 'span must reach past the app block');

  assert.doesNotMatch(
    previewContracts,
    /Preview app delivery is deferred[\s\S]*?exit 1/,
    'a deferred preview app must not abort the job before api/admin are verified',
  );
  assert.match(
    previewContracts,
    /::notice::Preview app delivery is deferred/,
    'the deferral must still be reported, at notice level',
  );
  // The operator has to be able to act on it: name the manual path.
  assert.match(
    previewContracts,
    /::notice::Preview app delivery is deferred[^\n]*workflow_dispatch/,
    'the notice must name the manual dispatch that does deliver the app',
  );
  // Deferring the app must not silently drop the app contract on a real
  // manual dispatch — that path still verifies the exact image.
  assert.match(
    previewContracts,
    /EVENT_NAME"\s*=\s*"workflow_dispatch"[\s\S]*?gogocash-app\|gogocash-app-preview\|image/,
    'a manual dispatch must still add the exact-image app contract',
  );
});

test('pre-deploy verifies production backup deployments without inventing a preview service', () => {
  const v = stripComments(read(VERIFY));
  assert.match(
    v,
    /backup:\s*\n\s*-\s*['"]scripts\/backup\/\*\*['"]/,
    'the filter must mirror scripts/backup/railway.json watchPatterns',
  );
  assert.match(v, /BACKUP_CHANGED:\s*\$\{\{\s*steps\.filter\.outputs\.backup\s*\}\}/);
  // Backup is inside the production branch of the lane split (issue #1087);
  // the preview branch must not reference mongo-backup at all.
  assert.match(
    v,
    /BACKUP_CHANGED"\s*=\s*"true"[\s\S]*mongo-backup\|mongo-backup/,
    'backup deployment id, status, and commit must enter the release envelope',
  );
  // The preview contracts block must not mention mongo-backup. Match the
  // preview-only contract lines specifically rather than a greedy span that
  // would also see the production backup line later in the file.
  // Anchor on the LANE else by indentation: the app block now nests its own
  // workflow_dispatch else, and a lazy `else` would stop there — shrinking this
  // span so it no longer covers the whole preview branch it claims to check.
  const previewContracts = v.match(/ENVIRONMENT"\s*=\s*"preview"[\s\S]*?\n {10}else\n/)?.[0] ?? '';
  assert.match(previewContracts, /gogocash-api-preview/);
  assert.match(previewContracts, /gogocash-app\|gogocash-app-preview/, 'span must cover the app block');
  assert.doesNotMatch(previewContracts, /mongo-backup/, 'preview lane must not invent a mongo-backup service');
});

test('pre-deploy preview lane waits on dedicated -preview Railway services', () => {
  // Shared service IDs across environments cannot do exact-SHA isolation
  // (issue #1087). The preview wait list must name the dedicated services.
  const v = stripComments(read(VERIFY));
  assert.match(v, /gogocash-api\|gogocash-api-preview/);
  assert.match(v, /gogocash-admin\|gogocash-admin-preview/);
  assert.match(v, /gogocash-app\|gogocash-app-preview/);
  assert.match(v, /ENVIRONMENT"\s*=\s*"preview"/, 'dedicated preview service names must be gated on the preview lane');
});

test('Railway stays the sole backup producer — Depot dump workflow is retired', () => {
  assert.equal(exists(BACKUP), false, `${BACKUP} must not imply an external runner can reach private Railway Mongo`);
});

test('production smoke is scheduled twice daily and reuses railway-acceptance.sh', () => {
  const w = read(PRODUCTION_SMOKE);
  assert.match(w, /schedule:/, 'production smoke must stay scheduled');
  assert.match(w, /cron:\s*["']0 2,14 \* \* \*["']/, 'production smoke runs at 02:00 and 14:00 UTC');
  assert.match(w, /branches:\s*\[[^\]]*production/, 'production push must re-smoke after promote');
  assert.match(w, /workflow_dispatch:/, 'production smoke must support manual runs');
  assert.match(w, /railway-acceptance\.sh/, 'must reuse scripts/railway-acceptance.sh');
  assert.match(w, /API_URL:\s*https:\/\/api\.gogocash\.co/);
  assert.match(w, /ADMIN_URL:\s*https:\/\/admin\.gogocash\.co/);
  assert.match(w, /APP_WEB_URL:\s*https:\/\/app\.gogocash\.co/);
  assert.match(w, /FOREIGN_API_HOSTS:\s*api-staging\.gogocash\.co/);
  assert.match(
    w,
    /CF_ACCESS_CLIENT_ID:\s*\$\{\{\s*secrets\.CLOUDFLARE_ACCESS_CLIENT_ID\s*\}\}/,
    'admin hosts are Access-enforced; production smoke needs the service-token client id',
  );
  assert.match(
    w,
    /CF_ACCESS_CLIENT_SECRET:\s*\$\{\{\s*secrets\.CLOUDFLARE_ACCESS_CLIENT_SECRET\s*\}\}/,
    'admin hosts are Access-enforced; production smoke needs the service-token secret',
  );
  assert.match(w, /api\.gogocash\.co\/health/, 'API health must be a hard check after cutover');
  assert.doesNotMatch(w, /ubuntu-latest/, 'production smoke must not use GitHub-hosted runners');
});

test('production smoke verifies every production host serves only production assetlinks fingerprints (#2994)', () => {
  // The per-environment selection runs at export time. This is the post-deploy
  // proof: a staging file (it trusts the Play upload key) on a production host
  // must turn the smoke red, on every cron and on every push to production.
  const w = read(PRODUCTION_SMOKE);
  assert.match(
    w,
    /uses:\s*actions\/setup-node@[0-9a-f]{40}\b/,
    'the assetlinks check runs on a pinned setup-node',
  );
  assert.match(w, /node-version:\s*["']26\.5\.1["']/);
  assert.match(
    w,
    /run:\s*node scripts\/check-production-assetlinks\.mjs\s*$/m,
    'production smoke must run the assetlinks fingerprint check',
  );
  assert.ok(exists('scripts/check-production-assetlinks.mjs'));
});

test('staging smoke is scheduled twice daily and guards against production API hosts', () => {
  const w = read(STAGING_SMOKE);
  assert.match(w, /schedule:/, 'staging smoke must stay scheduled');
  assert.match(w, /cron:\s*["']0 2,14 \* \* \*["']/, 'staging smoke runs at 02:00 and 14:00 UTC');
  assert.match(w, /workflow_dispatch:/, 'staging smoke must support manual runs');
  assert.match(w, /railway-acceptance\.sh/, 'must reuse scripts/railway-acceptance.sh');
  // api-staging has no bound Railway service (edge 404 since 2026-09-07); the
  // staging lane's API is the preview service, which the staging fronts call.
  assert.match(w, /API_URL:\s*https:\/\/api-preview\.gogocash\.co/);
  assert.doesNotMatch(w, /API_URL:\s*https:\/\/api-staging\.gogocash\.co/);
  assert.match(w, /ADMIN_URL:\s*https:\/\/admin-staging\.gogocash\.co/);
  assert.match(w, /APP_WEB_URL:\s*https:\/\/app-staging\.gogocash\.co/);
  assert.match(w, /FOREIGN_API_HOSTS:\s*api\.gogocash\.co/);
  assert.match(w, /gototrack\/merchants/, 'staging smoke probes the GoGoTrack merchant catalog');
  assert.match(
    w,
    /INVOLVE_POSTBACK_TEST_TOKEN:\s*\$\{\{\s*secrets\.INVOLVE_POSTBACK_TEST_TOKEN\s*\}\}/,
    'Involve postback probe must stay optional via Depot secret',
  );
  assert.match(
    w,
    /CF_ACCESS_CLIENT_ID:\s*\$\{\{\s*secrets\.CLOUDFLARE_ACCESS_CLIENT_ID\s*\}\}/,
    'admin hosts are Access-enforced; staging smoke needs the service-token client id',
  );
  assert.match(
    w,
    /CF_ACCESS_CLIENT_SECRET:\s*\$\{\{\s*secrets\.CLOUDFLARE_ACCESS_CLIENT_SECRET\s*\}\}/,
    'admin hosts are Access-enforced; staging smoke needs the service-token secret',
  );
  assert.doesNotMatch(w, /ubuntu-latest/, 'staging smoke must not use GitHub-hosted runners');
});

test('preview Playwright is nightly + manual, preview-only, and secret-free until #2785', () => {
  const w = read(PREVIEW_PLAYWRIGHT);
  const on = w.match(/^on:\n([\s\S]*?)\npermissions:/m)?.[1] ?? '';
  assert.deepEqual(
    [...on.matchAll(/^  ([a-z_]+):/gm)].map((match) => match[1]),
    ['schedule', 'workflow_dispatch'],
    'preview Playwright is nightly plus manual only — never pull_request or production push',
  );
  assert.match(w, /cron:\s*"15 3 \* \* \*"/, 'nightly cron sits after the 02:00 UTC smoke');
  assert.match(w, /confirm_2785_closed:/);
  assert.match(w, /issue-2785-closed-and-keys-rotated/);
  assert.match(w, /E2E_API_URL:\s*https:\/\/api-preview\.gogocash\.co/);
  assert.match(w, /E2E_ADMIN_URL:\s*https:\/\/admin-preview\.gogocash\.co/);
  assert.match(w, /E2E_APP_URL:\s*https:\/\/preview\.gogocash\.co/);
  assert.match(w, /MOBILE_PLAYWRIGHT_BASE_URL:\s*https:\/\/preview\.gogocash\.co/);
  assert.doesNotMatch(w, /https:\/\/api\.gogocash\.co/);
  assert.doesNotMatch(w, /https:\/\/admin\.gogocash\.co/);
  assert.doesNotMatch(w, /https:\/\/app\.gogocash\.co(?!\/)/);
  assert.doesNotMatch(w, /secrets\./, 'no Depot secrets while #2785 is open');
  assert.doesNotMatch(w, /ubuntu-latest/, 'preview Playwright must not use GitHub-hosted runners');
  assert.match(w, /runs-on:\s*depot-ubuntu-24\.04-8/, 'browser suites need the heavy Depot runner');
  assert.match(w, /Hidden code \(before anything executes\)/);
  assert.match(w, /npm ci --ignore-scripts --include=dev/);
  assert.match(w, /persist-credentials:\s*false/);
  assert.match(w, /npx playwright test --config e2e\/playwright\.config\.ts/);
  assert.match(w, /npm run test:e2e -w gogocash-admin/);
  assert.match(
    w,
    /npm run test:e2e -w @gogocash\/mobile -- --project=backend-desktop --project=backend-mobile --project=commerce-checkout-webkit/,
  );
  assert.match(w, /npx playwright install --with-deps chromium webkit/);
  assert.match(w, /needs\.gate\.outputs\.run_suites == 'true'/);
  assert.match(w, /E2E_HOSTED_PREVIEW:\s*"1"/);
  const gate = jobBlock(w, 'gate');
  assert.match(
    gate,
    /^ {4}if: github\.ref == 'refs\/heads\/main'$/m,
    'the 2785 gate job is main-only in addition to the typed dispatch input',
  );
  const playwright = jobBlock(w, 'playwright');
  assert.match(
    playwright,
    /^ {4}if: github\.ref == 'refs\/heads\/main' && needs\.gate\.outputs\.run_suites == 'true'$/m,
    'suites stay main-only even after the typed #2785 lift input',
  );
});

test('hosted preview global setup still creates admin storage or records a skip reason', () => {
  const src = read('e2e/global-setup.ts');
  assert.match(src, /ensureHostedPreviewAdminStorage/);
  assert.match(src, /writeAdminStorageSkip/);
  assert.match(src, /ensureAdminStorageState/);
  assert.doesNotMatch(
    src,
    /E2E_HOSTED_PREVIEW === "1"\) \{\s*applySeedFile\(outPath\);\s*return;/,
    'hosted preview must not return before admin storage setup',
  );
  const adminSetup = read('apps/admin/e2e/global-setup.ts');
  assert.match(adminSetup, /E2E_HOSTED_PREVIEW === "1"/);
  assert.match(adminSetup, /writeAdminStorageSkip/);
});

test('the workflows README lists preview Playwright as secret-free and #2785-gated', () => {
  const readme = read(DEPOT_WORKFLOWS_README);
  assert.match(
    readme,
    /^\| `preview-playwright\.yml` \| cron nightly `15 3 \* \* \*` \+ manual \| [^|\n]+\| none \|$/m,
    'the workflows README must list preview Playwright, its trigger and that it has no secrets',
  );
  assert.match(readme, /#2785/);
});

test('restore drill is scheduled and accepts an exact manual archive key', () => {
  const w = read(DRILL);
  assert.match(w, /schedule:/, 'restore drill must stay scheduled');
  assert.match(w, /archive_key:/, 'manual restore must accept an exact immutable key');
  assert.match(w, /mongo:8\.3\.7/);
  assert.match(w, /MONGO_TOOLS_VERSION:\s*["']100\.17\.0["']/);
  assert.match(w, /BACKUP_LABEL:\s*railway/);
  assert.match(w, /MAX_ARCHIVE_AGE_HOURS:\s*["']36["']/);
  assert.match(w, /--stopOnError/);
  assert.match(w, /--oplogReplay/);
  assert.match(w, /failed=0|failed.*-ne 0/);
  assert.match(w, /offer_id/);
  assert.match(w, /offer_name/);
  assert.match(w, /RESTORE_DRILL_DEADMAN_URL/);
  assert.match(w, /--publish 127\.0\.0\.1:27017:27017/);
  assert.match(w, /MONGO_INITDB_ROOT_USERNAME/);
  assert.match(w, /MONGO_INITDB_ROOT_PASSWORD/);
  assert.doesNotMatch(w, /--network host/);
  assert.match(w, /backup\.archive\.gz\.sha256/);
  assert.match(w, /archive SHA-256 does not match producer sidecar/);
});

// G0-a (#3038, plan §2.1) proves usermycashbacks is frozen by comparing a
// fingerprint across historical archives. Under standing exception D-0 the
// drill may add only value-free outputs, so the step must never be able to
// print or upload anything but these fields. Widening the shape is a D-0
// change: it has to edit G0A_SHAPE_LINES below, where review sees it.
const G0A_STEP = 'G0-a value-free usermycashbacks fingerprint';
const G0A_UPLOAD_STEP = 'Upload G0-a fingerprint';
const G0A_KEYS = ['v', 'ns', 'count', 'max_id_time', 'max_createdAt', 'max_updatedAt', 'dbHash'];
const G0A_SHAPE_LINES = [
  `iso_or_null='("[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z"|null)'`,
  `shape='[{]"v":1,"ns":"gogocash[.]usermycashbacks","count":(0|[1-9][0-9]{0,15})'`,
  `shape+=',"max_id_time":'"$iso_or_null"',"max_createdAt":'"$iso_or_null"',"max_updatedAt":'"$iso_or_null"`,
  `shape+=',"dbHash":"[0-9a-f]{32}"[}]'`,
];
const G0A_HASH = '0123456789abcdef'.repeat(2);
const G0A_ARCHIVE = 'mongo/railway-2026-09-28T030000Z.archive.gz';
const G0A_ARCHIVE_SHA256 = 'ab'.repeat(32);
// Synthetic document values. None of them may ever reach the output.
const G0A_LEAKS = ['member.fixture@example.test', '+66800000001', 'zzzz-buyer-zzzz', 'legacy-string-id', '2099-12-31'];

const fixtureObjectId = (hex) => ({
  hex,
  getTimestamp: () => new Date(Number.parseInt(hex.slice(0, 8), 16) * 1000),
  toString: () => hex,
});
const G0A_DOCS = [
  {
    _id: fixtureObjectId('66a5f0c0aaaaaaaaaaaaaaaa'),
    email: G0A_LEAKS[0],
    phone: G0A_LEAKS[1],
    buyerToken: G0A_LEAKS[2],
    createdAt: new Date('2024-07-28T07:18:24.000Z'),
    updatedAt: new Date('2024-09-02T03:04:05.678Z'),
  },
  {
    _id: fixtureObjectId('66d0c2a0bbbbbbbbbbbbbbbb'),
    email: G0A_LEAKS[0],
    createdAt: new Date('2024-08-29T18:49:04.123Z'),
    updatedAt: new Date('2024-08-30T00:00:00.000Z'),
  },
  // A string _id and a string createdAt that sorts after every real date: the
  // fingerprint ignores both instead of printing them.
  { _id: G0A_LEAKS[3], createdAt: `${G0A_LEAKS[4]}T23:59:59.999Z`, updatedAt: new Date('2024-01-01T00:00:00.000Z') },
];

// The query passed to mongosh --eval, taken verbatim from the workflow.
const g0aQuery = () => {
  const script = workflowStepScript(read(DRILL), G0A_STEP);
  const match = /--eval '([^']*)' >"\$G0A_DIR\/mongosh\.out" 2>"\$G0A_DIR\/mongosh\.stderr"/.exec(script);
  assert.ok(match, 'the G0-a step must send both mongosh streams to files, never to the log');
  return match[1];
};

// Runs the query in node:vm against a fake mongosh: db, print and quit. The
// fake quit records its code and returns, so a query that kept running after
// quit would be caught printing.
const runG0aQuery = ({
  docs = G0A_DOCS,
  ttl = { ttlMonitorEnabled: false, ok: 1 },
  dbHash = { ok: 1, host: 'fixture-host.internal:27017', collections: { usermycashbacks: G0A_HASH }, md5: G0A_HASH },
} = {}) => {
  const printed = [];
  const quits = [];
  const same = (actual, expected, label) => assert.equal(JSON.stringify(actual), JSON.stringify(expected), label);
  const collection = {
    countDocuments(filter) {
      same(filter, {}, 'count every document');
      return docs.length;
    },
    find(filter, projection) {
      same(filter, { _id: { $type: 'objectId' } }, 'max _id time reads ObjectId ids only');
      same(projection, { _id: 1 }, 'max _id time projects nothing but _id');
      let ids = docs.map((doc) => doc._id).filter((id) => typeof id?.getTimestamp === 'function');
      const cursor = {
        sort(spec) {
          same(spec, { _id: -1 }, 'newest ObjectId first');
          ids = [...ids].sort((a, b) => (a.hex < b.hex ? 1 : -1));
          return cursor;
        },
        limit(n) {
          assert.equal(n, 1);
          ids = ids.slice(0, n);
          return cursor;
        },
        toArray: () => ids.map((_id) => ({ _id })),
      };
      return cursor;
    },
    aggregate(pipeline) {
      const field = Object.keys(pipeline[0]?.$match ?? {})[0];
      same(
        pipeline,
        [{ $match: { [field]: { $type: 'date' } } }, { $group: { _id: null, m: { $max: `$${field}` } } }],
        'max timestamps aggregate real dates only',
      );
      const dates = docs.map((doc) => doc[field]).filter((value) => value instanceof Date);
      const rows = dates.length ? [{ _id: null, m: new Date(Math.max(...dates.map(Number))) }] : [];
      return { toArray: () => rows };
    },
  };
  const database = {
    getCollection(name) {
      assert.equal(name, 'usermycashbacks');
      return collection;
    },
    runCommand(command) {
      same(command, { dbHash: 1, collections: ['usermycashbacks'] }, 'dbHash covers usermycashbacks only');
      return dbHash;
    },
  };
  const db = {
    adminCommand(command) {
      same(command, { getParameter: 1, ttlMonitorEnabled: 1 }, 'assert the TTL monitor through getParameter');
      return ttl;
    },
    getSiblingDB(name) {
      assert.equal(name, 'gogocash');
      return database;
    },
  };
  const context = vm.createContext({
    db,
    print: (...args) => printed.push(args.join(' ')),
    quit: (code) => quits.push(code),
  });
  vm.runInContext(g0aQuery(), context);
  return { printed, quits };
};

// Runs the workflow's G0-a shell step with a fake docker that plays mongosh.
const runG0aStep = ({ stdout = '', stderr = '', exit = 0, env = {} } = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'g0a-fingerprint-'));
  const bin = join(root, 'bin');
  const dir = join(root, 'g0a');
  const githubOutput = join(root, 'github-output');
  mkdirSync(bin);
  writeFileSync(join(root, 'stdout'), stdout);
  writeFileSync(join(root, 'stderr'), stderr);
  writeFileSync(githubOutput, '');
  writeFileSync(
    join(bin, 'docker'),
    `#!/usr/bin/env bash
cat "$FAKE_MONGOSH_STDOUT"
cat "$FAKE_MONGOSH_STDERR" >&2
exit "$FAKE_MONGOSH_EXIT"
`,
  );
  chmodSync(join(bin, 'docker'), 0o755);
  try {
    const result = spawnSync('bash', ['-c', workflowStepScript(read(DRILL), G0A_STEP)], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        FAKE_MONGOSH_STDOUT: join(root, 'stdout'),
        FAKE_MONGOSH_STDERR: join(root, 'stderr'),
        FAKE_MONGOSH_EXIT: String(exit),
        BACKUP_LABEL: 'railway',
        MONGO_CONTAINER_NAME: 'gogocash-restore-fixture',
        TARGET_URI: 'mongodb://fixture-target',
        G0A_DIR: dir,
        ARCHIVE_KEY: G0A_ARCHIVE,
        ARCHIVE_SHA256: G0A_ARCHIVE_SHA256,
        GITHUB_RUN_ID: '1234567',
        GITHUB_OUTPUT: githubOutput,
        ...env,
      },
    });
    const artifact = join(dir, 'fingerprint.json');
    return {
      ...result,
      log: `${result.stdout}${result.stderr}`,
      githubOutput: readFileSync(githubOutput, 'utf8'),
      artifact: existsSync(artifact) ? readFileSync(artifact, 'utf8') : null,
      leftovers: existsSync(dir) ? readdirSync(dir).sort() : [],
    };
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

test('restore drill runs a guarded, secret-free G0-a fingerprint step (#3038)', () => {
  const drill = read(DRILL);
  const order = ['Ping restore dead-man monitor', G0A_STEP, G0A_UPLOAD_STEP, 'Drill summary', 'Remove downloaded PII archive'];
  const positions = order.map((name) => drill.indexOf(`      - name: ${name}\n`));
  for (const [index, name] of order.entries()) assert.notEqual(positions[index], -1, `missing drill step: ${name}`);
  assert.deepEqual(
    [...positions].sort((a, b) => a - b),
    positions,
    'G0-a runs after the dead-man ping, uploads, and only then the summary and the PII cleanup run',
  );

  // Dispatch-only, on both steps: a scheduled run never fingerprints, so G4's
  // weekly PASS cannot depend on it, and the upload cannot fail on a missing file.
  assert.match(
    drill,
    /^      g0a_fingerprint:\n        description: [^\n]+\n        required: false\n        type: boolean\n        default: false$/m,
    'the G0-a fingerprint is an opt-in boolean dispatch input, off by default',
  );
  const DISPATCH_ONLY = /^        if: \$\{\{ inputs\.g0a_fingerprint == true \}\}$/m;

  const step = workflowStepBlock(drill, G0A_STEP);
  assert.match(step, DISPATCH_ONLY, 'the fingerprint step runs only when dispatched with g0a_fingerprint');
  assert.match(step, /^        id: fingerprint$/m);
  assert.doesNotMatch(step, /secrets\./, 'the fingerprint step never receives a secret');
  assert.match(step, /^          G0A_DIR: \/tmp\/g0a$/m);
  assert.match(step, /^          ARCHIVE_KEY: \$\{\{ steps\.fetch\.outputs\.archive \}\}$/m);
  assert.match(step, /^          ARCHIVE_SHA256: \$\{\{ steps\.fetch\.outputs\.archive_sha \}\}$/m);
  const script = workflowStepScript(drill, G0A_STEP);
  assert.doesNotMatch(script, /\$\{\{/, 'the script reads its inputs through env, never through ${{ }}');
  for (const line of G0A_SHAPE_LINES) {
    assert.ok(script.split('\n').includes(line), `the shape guard must keep the exact line: ${line}`);
  }
  assert.match(script, /grep -Eqx -- "\$1" <<<"\$2"/, 'the guard matches one whole line');
  assert.match(script, /if ! matches "\$shape" "\$fp"; then/);
  assert.match(script, /echo "::error::G0-a output failed the value-free shape check"/);
  assert.doesNotMatch(script, /cat "\$G0A_DIR\/mongosh\.(?:out|stderr)"\s*$/m, 'mongosh output is never printed');
  assert.ok(g0aQuery().length > 0);

  const upload = workflowStepBlock(drill, G0A_UPLOAD_STEP);
  assert.match(upload, /uses: actions\/upload-artifact@[0-9a-f]{40}\b/);
  assert.match(upload, /^          name: g0a-fingerprint-\$\{\{ github\.run_id \}\}$/m);
  assert.match(upload, /^          path: \/tmp\/g0a\/fingerprint\.json$/m, 'upload the fingerprint JSON and nothing else');
  assert.match(upload, /^          if-no-files-found: error$/m);
  assert.match(upload, /^          retention-days: 90$/m);
  assert.match(upload, DISPATCH_ONLY, 'upload exactly when the fingerprint step runs');
  assert.doesNotMatch(upload, /always\(\)|failure\(\)/, 'upload only after the shape guard passed');

  const summary = workflowStepBlock(drill, 'Drill summary');
  assert.match(summary, /^          G0A_FINGERPRINT: \$\{\{ steps\.fingerprint\.outputs\.fp \}\}$/m);
  const summaryScript = workflowStepScript(drill, 'Drill summary');
  assert.match(summaryScript, /G0-a fingerprint: \\`\$\{G0A_FINGERPRINT:-n\/a\}\\`/);
  assert.doesNotMatch(summaryScript, /steps\.fingerprint/, 'the summary reads the fingerprint through env');

  assert.match(
    workflowStepScript(drill, 'Remove downloaded PII archive'),
    /^rm -rf \/tmp\/g0a \/tmp\/archive-meta$/m,
  );
});

test('the G0-a query prints one value-free line from synthetic documents (#3038)', () => {
  const run = runG0aQuery();
  assert.deepEqual(run.quits, []);
  assert.equal(run.printed.length, 1, 'exactly one printed line');
  const [line] = run.printed;
  const fingerprint = JSON.parse(line);
  assert.deepEqual(Object.keys(fingerprint), G0A_KEYS);
  assert.deepEqual(fingerprint, {
    v: 1,
    ns: 'gogocash.usermycashbacks',
    count: 3,
    max_id_time: '2024-08-29T18:49:04.000Z',
    max_createdAt: '2024-08-29T18:49:04.123Z',
    max_updatedAt: '2024-09-02T03:04:05.678Z',
    dbHash: G0A_HASH,
  });
  for (const value of [...G0A_LEAKS, '66d0c2a0bbbbbbbbbbbbbbbb', '66a5f0c0aaaaaaaaaaaaaaaa', 'fixture-host']) {
    assert.ok(!line.includes(value), 'no document value, id or host reaches the output');
  }

  // An empty collection still has a well-formed fingerprint.
  const empty = runG0aQuery({ docs: [] });
  assert.deepEqual(JSON.parse(empty.printed[0]), {
    v: 1,
    ns: 'gogocash.usermycashbacks',
    count: 0,
    max_id_time: null,
    max_createdAt: null,
    max_updatedAt: null,
    dbHash: G0A_HASH,
  });

  // The real query output passes the real shell guard.
  const guarded = runG0aStep({ stdout: `${line}\n` });
  assert.equal(guarded.status, 0, guarded.log);
  assert.equal(guarded.githubOutput, `fp=${line}\n`);
});

test('the G0-a query refuses a live TTL monitor or a bad dbHash and prints nothing (#3038)', () => {
  // A TTL index could delete documents between restore and read, so the
  // fingerprint must come from a server whose TTL monitor is off.
  assert.match(read(DRILL), /^            mongo:8\.3\.7 --setParameter ttlMonitorEnabled=false >\/dev\/null$/m);
  for (const [label, override] of [
    ['TTL monitor on', { ttl: { ttlMonitorEnabled: true, ok: 1 } }],
    ['TTL parameter unknown', { ttl: { ok: 0, errmsg: 'no option found to get' } }],
    ['dbHash failed', { dbHash: { ok: 0, errmsg: 'fixture failure' } }],
    ['dbHash without the collection', { dbHash: { ok: 1, collections: {} } }],
    ['dbHash not hex', { dbHash: { ok: 1, collections: { usermycashbacks: G0A_LEAKS[0] } } }],
  ]) {
    const run = runG0aQuery(override);
    assert.deepEqual(run.printed, [], `${label}: nothing printed`);
    assert.equal(run.quits.length, 1, label);
    assert.ok(run.quits[0] > 0, `${label}: non-zero exit`);
  }
});

test('the G0-a shell guard fails closed on anything but the value-free shape (#3038)', () => {
  const good = JSON.stringify({
    v: 1,
    ns: 'gogocash.usermycashbacks',
    count: 1410613,
    max_id_time: '2026-07-25T01:02:03.000Z',
    max_createdAt: '2026-07-25T01:02:03.456Z',
    max_updatedAt: null,
    dbHash: G0A_HASH,
  });
  const [leak] = G0A_LEAKS;

  // mongosh stderr is captured to a file, never printed, and removed.
  const pass = runG0aStep({ stdout: `${good}\n`, stderr: `warning near ${leak}\n` });
  assert.equal(pass.status, 0, pass.log);
  assert.equal(pass.githubOutput, `fp=${good}\n`);
  assert.deepEqual(JSON.parse(pass.artifact), {
    ...JSON.parse(good),
    archive_key: G0A_ARCHIVE,
    archive_sha256: G0A_ARCHIVE_SHA256,
    run_id: '1234567',
  });
  assert.deepEqual(pass.leftovers, ['fingerprint.json']);
  assert.ok(!pass.log.includes(leak), 'captured stderr never reaches the log');

  const shapeError = '::error::G0-a output failed the value-free shape check\n';
  for (const [label, stdout] of [
    ['an extra field', good.replace(/}$/, `,"email":"${leak}"}`)],
    ['a string where a number belongs', good.replace('"count":1410613', `"count":"${leak}"`)],
    ['a document value', good.replace('"max_updatedAt":null', `"max_updatedAt":{"email":"${leak}"}`)],
    ['a non-ISO timestamp', good.replace('"max_id_time":"2026-07-25T01:02:03.000Z"', `"max_id_time":"${leak}"`)],
    ['a dbHash that is not 32 hex', good.replace(G0A_HASH, `${G0A_HASH}${leak}`)],
    ['reordered keys', good.replace('"v":1,"ns":"gogocash.usermycashbacks"', '"ns":"gogocash.usermycashbacks","v":1')],
    ['another namespace', good.replace('gogocash.usermycashbacks', 'gogocash.users')],
    ['a second line', `${good}\n${leak}\n`],
    ['no output', ''],
  ]) {
    const run = runG0aStep({ stdout, stderr: `${leak}\n` });
    assert.equal(run.status, 1, label);
    assert.equal(run.stdout, shapeError, `${label}: only the fixed error line`);
    assert.ok(!run.log.includes(leak), `${label}: the rejected output is never echoed`);
    assert.equal(run.githubOutput, '', `${label}: no step output`);
    assert.equal(run.artifact, null, `${label}: no artifact`);
    assert.deepEqual(run.leftovers, [], `${label}: no capture left behind`);
  }

  const failed = runG0aStep({ stdout: `${leak}\n`, stderr: `MongoServerError: ${leak}\n`, exit: 3 });
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, '::error::G0-a fingerprint query exited 3; its output is withheld\n');
  assert.ok(!failed.log.includes(leak));
  assert.deepEqual(failed.leftovers, []);

  for (const [label, env] of [
    ['an archive key outside the producer shape', { ARCHIVE_KEY: `${G0A_ARCHIVE}","x":"${leak}` }],
    ['a malformed archive digest', { ARCHIVE_SHA256: leak }],
    ['a run id with JSON in it', { GITHUB_RUN_ID: `1","x":"${leak}` }],
  ]) {
    const run = runG0aStep({ stdout: good, env });
    assert.equal(run.status, 1, label);
    assert.equal(run.stdout, '::error::G0-a evidence metadata failed the shape check\n', label);
    assert.equal(run.artifact, null, label);
    assert.ok(!run.log.includes(leak), label);
  }
});

// Runs the workflow's dead-man step with a fake curl that records its calls.
const runRestoreDeadmanStep = (env) => {
  const root = mkdtempSync(join(tmpdir(), 'restore-deadman-'));
  const bin = join(root, 'bin');
  const callLog = join(root, 'curl.log');
  mkdirSync(bin);
  writeFileSync(callLog, '');
  writeFileSync(join(bin, 'curl'), '#!/usr/bin/env bash\nprintf \'%s\\n\' "$*" >> "$CURL_CALL_LOG"\n');
  chmodSync(join(bin, 'curl'), 0o755);
  try {
    const result = spawnSync('bash', ['-c', workflowStepScript(read(DRILL), 'Ping restore dead-man monitor')], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, CURL_CALL_LOG: callLog, ...env },
    });
    const calls = readFileSync(callLog, 'utf8').split('\n').filter(Boolean);
    return { ...result, calls };
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

// Archive-meta evidence (#3038): every restore-drill run writes a value-free
// <key>.meta.json after download. Widening the shape is a D-0 change: edit
// META_SHAPE_LINES below, where review sees it.
const META_STEP = 'Write value-free archive-meta evidence';
const META_UPLOAD_STEP = 'Upload archive-meta evidence';
const META_SHAPE_LINES = [
  `ts='(\\{"t":(0|[1-9][0-9]{0,15}),"i":(0|[1-9][0-9]{0,15})\\}|null)'`,
  `shape='[{]"schema":"archive-meta/v1","server_version":"[0-9]+[.][0-9]+[.][0-9]+"'`,
  `shape+=',"oplog":[{]"first_ts":'"$ts"',"last_ts":'"$ts"'[}][}]'`,
];
const META_CLI_GOOD = JSON.stringify({
  schema: 'archive-meta/v1',
  format_version: 1,
  server_version: '8.0.28',
  tool_version: '100.17.0',
  concurrent_collections: false,
  bytes_compressed: 12,
  bytes_uncompressed: 34,
  sha256: 'ab'.repeat(32),
  namespaces: [{ db: 'gogocash', collection: 'users', type: 'collection', docs: 1, bytes: 10, max_doc_bytes: 10, eof: true }],
  oplog: { entries: 2, first_ts: { t: 100, i: 1 }, last_ts: { t: 200, i: 3 }, apply_ops_entries: 0, partial_txn_entries: 0 },
});

const runArchiveMetaStep = ({ stdout = META_CLI_GOOD, stderr = '', exit = 0, env = {} } = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'archive-meta-evidence-'));
  const bin = join(root, 'bin');
  const metaDir = join(root, 'archive-meta');
  const githubOutput = join(root, 'github-output');
  mkdirSync(bin);
  writeFileSync(join(root, 'stdout'), stdout.endsWith('\n') ? stdout : `${stdout}\n`);
  writeFileSync(join(root, 'stderr'), stderr);
  writeFileSync(githubOutput, '');
  writeFileSync(join(root, 'backup.archive.gz'), 'fixture-archive');
  const realNode = process.execPath;
  writeFileSync(
    join(bin, 'node'),
    `#!/usr/bin/env bash
set -euo pipefail
if [[ "$*" == *archive-meta.ts* ]]; then
  cat "$FAKE_CLI_STDOUT"
  cat "$FAKE_CLI_STDERR" >&2
  exit "$FAKE_CLI_EXIT"
fi
exec "${realNode}" "$@"
`,
  );
  chmodSync(join(bin, 'node'), 0o755);
  try {
    const result = spawnSync('bash', ['-c', workflowStepScript(read(DRILL), META_STEP)], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        FAKE_CLI_STDOUT: join(root, 'stdout'),
        FAKE_CLI_STDERR: join(root, 'stderr'),
        FAKE_CLI_EXIT: String(exit),
        BACKUP_LABEL: 'railway',
        ARCHIVE_PATH: join(root, 'backup.archive.gz'),
        ARCHIVE_KEY: G0A_ARCHIVE,
        ARCHIVE_SHA256: G0A_ARCHIVE_SHA256,
        META_DIR: metaDir,
        GITHUB_RUN_ID: '1234567',
        GITHUB_OUTPUT: githubOutput,
        ...env,
      },
    });
    const artifact = join(metaDir, `${G0A_ARCHIVE}.meta.json`);
    return {
      ...result,
      log: `${result.stdout}${result.stderr}`,
      githubOutput: readFileSync(githubOutput, 'utf8'),
      artifact: existsSync(artifact) ? readFileSync(artifact, 'utf8') : null,
      leftovers: existsSync(metaDir)
        ? readdirSync(metaDir, { recursive: true }).map(String).sort()
        : [],
    };
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

test('restore drill writes guarded archive-meta evidence after download (#3038)', () => {
  const drill = read(DRILL);
  const order = [
    'Guard required read-only R2 secrets',
    'Check out the immutable workflow SHA',
    'Set up Node',
    'Hidden code (before anything executes)',
    'Use repository npm version',
    'Install only the archive-meta dependency closure',
    'Start authenticated throwaway Mongo on loopback',
    'Install MongoDB Database Tools',
    'Select and download an immutable Railway archive',
    META_STEP,
    META_UPLOAD_STEP,
    'Restore with oplog replay',
  ];
  const positions = order.map((name) => drill.indexOf(`      - name: ${name}\n`));
  for (const [index, name] of order.entries()) assert.notEqual(positions[index], -1, `missing drill step: ${name}`);
  assert.deepEqual(
    [...positions].sort((a, b) => a - b),
    positions,
    'checkout and archive-meta install run before fetch; evidence runs after fetch and before restore',
  );

  assert.match(drill, /persist-credentials: false/);
  assert.match(drill, /package-manager-cache: false/);
  assert.match(drill, /npm ci --ignore-scripts --omit=dev/);
  assert.match(drill, /node scripts\/migration\/install-closure\.mjs/);
  assert.match(drill, /node scripts\/check-hidden-code\.mjs/);

  const step = workflowStepBlock(drill, META_STEP);
  assert.match(step, /^        id: archive_meta$/m);
  assert.doesNotMatch(step, /secrets\./, 'archive-meta never receives a secret');
  assert.doesNotMatch(step, /g0a_fingerprint/, 'archive-meta runs on every drill, not only G0-a');
  assert.match(step, /^          ARCHIVE_KEY: \$\{\{ steps\.fetch\.outputs\.archive \}\}$/m);
  assert.match(step, /^          ARCHIVE_SHA256: \$\{\{ steps\.fetch\.outputs\.archive_sha \}\}$/m);
  assert.match(step, /^          META_DIR: \/tmp\/archive-meta$/m);
  const script = workflowStepScript(drill, META_STEP);
  assert.doesNotMatch(script, /\$\{\{/, 'the script reads its inputs through env, never through ${{ }}');
  for (const line of META_SHAPE_LINES) {
    assert.ok(script.split('\n').includes(line), `the shape guard must keep the exact line: ${line}`);
  }
  assert.match(script, /echo "::error::archive-meta evidence failed the value-free shape check"/);
  assert.doesNotMatch(script, /cat "\$raw"\s*$/m, 'the full CLI line is never printed as its own step');
  assert.doesNotMatch(script, /\bnamespaces\b/, 'the evidence script must not name namespaces in shell');

  const upload = workflowStepBlock(drill, META_UPLOAD_STEP);
  assert.match(upload, /uses: actions\/upload-artifact@[0-9a-f]{40}\b/);
  assert.match(upload, /^          name: archive-meta-\$\{\{ github\.run_id \}\}$/m);
  assert.match(upload, /^          path: \/tmp\/archive-meta\/$/m);
  assert.match(upload, /^          if-no-files-found: error$/m);
  assert.match(upload, /^          retention-days: 90$/m);
  assert.doesNotMatch(upload, /g0a_fingerprint|always\(\)|failure\(\)/);

  const summary = workflowStepBlock(drill, 'Drill summary');
  assert.match(summary, /^          ARCHIVE_META_SERVER: \$\{\{ steps\.archive_meta\.outputs\.server_version \}\}$/m);
  const summaryScript = workflowStepScript(drill, 'Drill summary');
  assert.match(summaryScript, /Archive server_version: \$\{ARCHIVE_META_SERVER:-n\/a\}/);
  assert.doesNotMatch(summaryScript, /archive-meta\.ts|namespaces/);
});

test('archive-meta evidence keeps only server_version and oplog bounds (#3038)', () => {
  const ok = runArchiveMetaStep();
  assert.equal(ok.status, 0, ok.log);
  assert.match(ok.githubOutput, /^server_version=8\.0\.28$/m);
  assert.match(ok.githubOutput, /^first_ts=\{"t":100,"i":1\}$/m);
  assert.match(ok.githubOutput, /^last_ts=\{"t":200,"i":3\}$/m);
  assert.ok(ok.artifact, 'writes <key>.meta.json');
  const evidence = JSON.parse(ok.artifact);
  assert.deepEqual(Object.keys(evidence), [
    'schema',
    'server_version',
    'oplog',
    'archive_key',
    'archive_sha256',
    'run_id',
  ]);
  assert.deepEqual(evidence.oplog, { first_ts: { t: 100, i: 1 }, last_ts: { t: 200, i: 3 } });
  assert.equal(evidence.archive_key, G0A_ARCHIVE);
  for (const leak of ['users', 'gogocash', '100.17.0', 'fixture-archive', 'member.fixture@example.test']) {
    assert.ok(!ok.log.includes(leak), `log must not carry ${leak}`);
  }
  assert.deepEqual(
    ok.leftovers.filter((name) => name.endsWith('cli.out') || name.endsWith('cli.err')),
    [],
    'CLI capture files are deleted',
  );

  const emptyOplog = JSON.parse(META_CLI_GOOD);
  emptyOplog.oplog = { entries: 0, first_ts: null, last_ts: null, apply_ops_entries: 0, partial_txn_entries: 0 };
  const nullTs = runArchiveMetaStep({ stdout: JSON.stringify(emptyOplog) });
  assert.equal(nullTs.status, 0, nullTs.log);
  assert.deepEqual(JSON.parse(nullTs.artifact).oplog, { first_ts: null, last_ts: null });
});

test('archive-meta evidence fails closed on anything but the value-free shape (#3038)', () => {
  const badCli = runArchiveMetaStep({ exit: 1, stdout: '', stderr: 'archive-meta: invalid archive: cut at 1\n' });
  assert.equal(badCli.status, 1);
  assert.match(badCli.log, /archive-meta CLI exited 1; its output is withheld/);
  assert.equal(badCli.artifact, null);
  assert.ok(!badCli.log.includes('invalid archive'));

  const withNamespaces = runArchiveMetaStep({
    stdout: JSON.stringify({
      schema: 'archive-meta/v1',
      server_version: '8.0.28',
      oplog: { first_ts: { t: 1, i: 1 }, last_ts: { t: 1, i: 1 } },
      namespaces: [{ db: 'leak', collection: 'x' }],
    }),
  });
  // The reducer drops namespaces; a CLI that only emitted the subset still passes.
  assert.equal(withNamespaces.status, 0, withNamespaces.log);

  const inverted = JSON.parse(META_CLI_GOOD);
  inverted.oplog.first_ts = { t: 300, i: 1 };
  inverted.oplog.last_ts = { t: 200, i: 1 };
  const invertedRun = runArchiveMetaStep({ stdout: JSON.stringify(inverted) });
  assert.equal(invertedRun.status, 1);
  assert.match(invertedRun.log, /archive-meta evidence failed the value-free shape check/);
  assert.equal(invertedRun.artifact, null);

  const badVersion = JSON.parse(META_CLI_GOOD);
  badVersion.server_version = '8.0';
  const badVersionRun = runArchiveMetaStep({ stdout: JSON.stringify(badVersion) });
  assert.equal(badVersionRun.status, 1);
  assert.equal(badVersionRun.artifact, null);

  const twoLines = runArchiveMetaStep({ stdout: `${META_CLI_GOOD}\n${META_CLI_GOOD}\n` });
  assert.equal(twoLines.status, 1);
  assert.equal(twoLines.artifact, null);

  const leakInVersion = JSON.parse(META_CLI_GOOD);
  leakInVersion.server_version = 'member.fixture@example.test';
  const leakRun = runArchiveMetaStep({ stdout: JSON.stringify(leakInVersion) });
  assert.equal(leakRun.status, 1);
  assert.equal(leakRun.artifact, null);
  assert.ok(!leakRun.log.includes('member.fixture@example.test'));
});

test('only a newest-archive drill resets the restore dead-man (#3038)', () => {
  // A G0-a exact-key run restores a weeks-old archive and skips the 36 h
  // freshness check, so its ping would hide a broken newest archive for a week.
  const url = 'https://deadman.invalid/fixture';
  for (const env of [
    { REQUESTED_ARCHIVE_KEY: G0A_ARCHIVE, DEADMAN_URL: url },
    { REQUESTED_ARCHIVE_KEY: G0A_ARCHIVE, DEADMAN_URL: '' },
  ]) {
    const exact = runRestoreDeadmanStep(env);
    assert.equal(exact.status, 0, exact.stderr);
    assert.match(exact.stdout, /^::notice::/);
    assert.deepEqual(exact.calls, [], 'an exact-key run never pings');
  }

  const newest = runRestoreDeadmanStep({ REQUESTED_ARCHIVE_KEY: '', DEADMAN_URL: url });
  assert.equal(newest.status, 0, newest.stderr);
  assert.equal(newest.calls.length, 1);
  assert.ok(newest.calls[0].endsWith(url));

  const unset = runRestoreDeadmanStep({ REQUESTED_ARCHIVE_KEY: '', DEADMAN_URL: '' });
  assert.equal(unset.status, 1, 'a newest-archive run without the URL still fails closed');
  assert.match(unset.stdout, /::error::RESTORE_DRILL_DEADMAN_URL is required/);
  assert.deepEqual(unset.calls, []);

  const step = workflowStepBlock(read(DRILL), 'Ping restore dead-man monitor');
  assert.match(step, /^          REQUESTED_ARCHIVE_KEY: \$\{\{ inputs\.archive_key \}\}$/m);
  assert.match(step, /^          DEADMAN_URL: \$\{\{ secrets\.RESTORE_DRILL_DEADMAN_URL \}\}$/m);
  assert.doesNotMatch(step, /^        if:/m, 'decide in shell, not with an if: expression');
});

test('devsecops.yml scans secrets history and runs Semgrep + Trivy wiring', () => {
  const w = stripComments(read(DEVSECOPS));
  assert.match(w, /gitleaks/, 'devsecops must run gitleaks');
  assert.match(w, /semgrep/, 'devsecops must run Semgrep (CodeQL alternative without GHAS)');
  assert.match(w, /trivy/i, 'devsecops must reference Trivy for image/fs scanning');
  assert.match(w, /schedule:/, 'devsecops must have a weekly schedule');
  assert.match(w, /pull_request:/, 'devsecops must also gate PRs');
  assert.match(
    w,
    /push:[\s\S]*branches:\s*\[main,\s*preview,\s*production\]/,
    'direct deploy-branch pushes must also receive exact-SHA security results',
  );
});

test('devsecops gitleaks uses a pinned, redacted, deterministic HEAD baseline', () => {
  const w = stripComments(read(DEVSECOPS));
  assert.match(w, /VERSION=8\.30\.1/, 'gitleaks must stay pinned');
  assert.match(
    w,
    /ref:\s*\$\{\{\s*github\.event\.pull_request\.head\.sha\s*\|\|\s*github\.sha\s*\}\}/,
    'PR history scans must use the real head SHA, not GitHub synthetic merge SHA',
  );
  assert.doesNotMatch(w, /--baseline-path/, 'PII-bearing JSON reports must not be committed as scanner baselines');
  assert.match(w, /--log-opts=HEAD/, 'history scope must be commits reachable from HEAD');
  assert.match(w, /--redact=100/, 'history findings must be fully redacted');
  assert.match(w, /gitleaks-baseline\.test\.mjs/, 'baseline validator and canary must run');
  assert.ok(exists(GITLEAKS_BASELINE), 'exact fingerprint baseline must be committed');
  for (const file of [CI, DEVSECOPS]) {
    assert.match(
      read(file),
      /551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb/,
      `${file} must verify the gitleaks release archive checksum`,
    );
  }
});

/**
 * Every Trivy exception that has been reviewed and accepted, keyed by CVE.
 *
 * This list IS the contract. Adding a waiver to .trivyignore.yaml without
 * also adding it here fails the build, which is the point: a HIGH/CRITICAL
 * acceptance should cost a deliberate edit in two places, not one.
 *
 * Empty is the goal state — delete entries as fixes land or the dependency is
 * removed.
 */
/*
 * 2026-08-07: replaced both previous entries with one.
 *
 * CVE-2026-69152 (brace-expansion 2.1.3 / 5.0.8) and CVE-2026-18446 (fast-uri
 * 3.1.4) were retired because the versions they waived are no longer in the
 * tree — the override pins landed, which is exactly what each statement said to
 * do instead of extending it. A waiver for an absent version is dead weight
 * that silently widens the gate.
 *
 * GHSA-5p4m-2wfm-xmqj (js-yaml 4.3.0, CVE-2026-59870) was retired 2026-08-07,
 * for the same reason as the two above and exactly as its own statement
 * instructed: 4.3.1 cleared min-release-age=7 that afternoon, the overrides
 * block now pins the 4.x line to ^4.3.1, and the hoisted copy resolves to
 * 4.3.1. The waiver was replaced by the pin rather than extended.
 *
 * 2026-08-08: Trivy's fresh DB started reporting the two reviewed image-size
 * advisories and the newly published nanoid advisory. The image-size entries
 * are exact-version, build-time-only acceptances with a re-review deadline.
 *
 * GHSA-2v37-7h3g-55p8 (nanoid, CVE-2026-67213) was retired 2026-08-15, one day
 * before its stated 2026-08-16 expiry and for the same reason as js-yaml above:
 * 3.3.18 cleared min-release-age=7 on 2026-08-14T16:41:05Z, so the overrides
 * block pins nanoid to 3.3.18 and the waiver was replaced rather than extended.
 * The two no-fix image-size acceptances (CVE-2025-71329 / CVE-2025-71330)
 * were retired 2026-09-09: metro@0.84.5 dropped image-size, so the 1.2.1
 * purls are gone from the lock. Empty is the goal state.
 *
 * 2026-10-02: CVE-2026-85393 (GHSA-86w9-cpqp-85rv, node-forge <= 1.4.0) has
 * no fixed release, and 1.4.0 is the latest. The exact-version acceptance is
 * bounded to Expo developer and build tooling and expires 2026-10-16; its
 * reachability is re-derived by scripts/node-forge-reachability.test.mjs.
 *
 * 2026-10-03: CVE-2026-93687 (braces <= 3.0.3, stack overflow on a deeply
 * nested pattern) has no fixed release, and 3.0.3 is the latest. braces is in
 * the gogocash-api image only through the root devDependency repomix and
 * receives glob patterns from developer configuration, never request data. The
 * exact-version acceptance expires 2026-10-17; its reachability is re-derived
 * by scripts/braces-reachability.test.mjs. The sibling http-cache-semantics
 * finding (CVE-2026-93748) is not waived: the API build stage deletes its
 * dev-only chain, pinned by scripts/http-cache-semantics-reachability.test.mjs.
 *
 * 2026-10-13: both re-reviewed and extended to 2026-10-27. Neither advisory
 * lists a patched version, and node-forge 1.4.0 and braces 3.0.3 are still the
 * latest. Reachability was re-derived across every workspace and every image a
 * Trivy step scans with .trivyignore.yaml (gogocash-api, gogocash-app-web,
 * sync-bridge, ops-run, migration-loader, migration-compare): node-forge is in
 * none of them, and braces only in gogocash-api through repomix. Both suites
 * now fail if a new scan target, workspace path or server import appears.
 */
const ACCEPTED_TRIVY_EXCEPTIONS = [
  { id: 'CVE-2026-85393', purls: ['pkg:npm/node-forge@1.4.0'] },
  { id: 'CVE-2026-93687', purls: ['pkg:npm/braces@3.0.3'] },
];

test('Trivy exceptions are exactly the reviewed, unexpired set', () => {
  assert.ok(exists(TRIVY_EXCEPTIONS), 'Trivy exception policy must be reviewable');
  const policy = read(TRIVY_EXCEPTIONS);
  assert.doesNotMatch(policy, /paths:/, 'exception scope must be stable across source and image targets');
  const parsed = parseCanonicalTrivyExceptions(policy);

  const declared = parsed.map(({ id }) => id);
  assert.deepEqual(
    declared,
    ACCEPTED_TRIVY_EXCEPTIONS.map(({ id }) => id),
    'adding or removing a Trivy exception requires an explicit contract change here',
  );

  for (const [index, entry] of parsed.entries()) {
    assert.deepEqual(
      entry.purls,
      ACCEPTED_TRIVY_EXCEPTIONS[index].purls,
      `Trivy exception ${declared[index]} must stay scoped to the exact reviewed package versions`,
    );
  }

  // Each waiver must be time-boxed, and the box must still be open. Trivy
  // stops honouring an entry past expired_at and the scan then fails with a
  // raw CVE dump; failing here first says why, and makes each statement's
  // remove-or-re-review instruction mechanical rather than aspirational.
  const expiries = parsed.map(({ expiry }) => expiry);
  assert.equal(
    expiries.length,
    declared.length,
    'every Trivy exception must be time-boxed with expired_at',
  );
  for (const [index, raw] of expiries.entries()) {
    const at = Date.parse(raw);
    assert.ok(Number.isFinite(at), `expired_at for ${declared[index]} must be a date, got ${raw}`);
    assert.ok(
      at > Date.now(),
      `Trivy exception ${declared[index]} expired on ${raw} — resolve it or re-review the exception instead of silently extending it`,
    );
  }
});

test('Trivy exception parser rejects noncanonical purl entries instead of ignoring them', () => {
  assert.throws(
    () =>
      parseCanonicalTrivyExceptions(`vulnerabilities:
  - id: CVE-TEST
    purls:
      - "pkg:npm/reviewed@1.0.0"
      - pkg:npm/unparsed@9.9.9
    expired_at: 2099-01-01
    statement: >-
      Reviewed test entry.
`),
    /canonical quoted purl/,
  );
});

test('Trivy exception parser rejects flow-style vulnerability entries instead of ignoring them', () => {
  assert.throws(
    () =>
      parseCanonicalTrivyExceptions(`vulnerabilities:
  - { id: CVE-TEST, purls: ["pkg:npm/unparsed@9.9.9"], expired_at: 2099-01-01, statement: "hidden" }
`),
    /canonical vulnerability entry/,
  );
});

test('devsecops scanners are pinned, executable, blocking, and do not hide findings', () => {
  const w = stripComments(read(DEVSECOPS));
  assert.doesNotMatch(w, /continue-on-error:\s*true/, 'security findings must not be downgraded to advisory success');
  assert.match(
    w,
    /pipx run --spec semgrep==1\.171\.0 semgrep scan/,
    'Semgrep must be pinned to a reviewed CLI version',
  );
  assert.match(w, /--timeout=0/, 'Semgrep must not silently skip slow rules');
  assert.doesNotMatch(w, /pipx install semgrep/, 'Semgrep execution must not rely on stale PATH state');
  assert.match(
    w,
    /trivy fs[\s\S]*--scanners vuln,misconfig[\s\S]*--severity CRITICAL,HIGH[\s\S]*--exit-code 1/,
    'Trivy HIGH/CRITICAL findings must fail the job',
  );
  assert.match(w, /--ignorefile\s+\.trivyignore\.yaml/, 'Trivy must use the exact reviewed, expiring exception policy');
  assert.doesNotMatch(w, /--ignore-unfixed/, 'Trivy must report unfixed HIGH/CRITICAL findings instead of hiding them');
  for (const file of [DEVSECOPS, IMAGES]) {
    assert.match(
      read(file),
      /bbb64b9695866ce4a7a8f5c9592002c5961cab378577fa3f8a040df362b9b2ea/,
      `${file} must verify the Trivy release archive checksum`,
    );
  }
});

test('trivy DB availability is a retried prerequisite, not a security verdict', () => {
  // A transient registry/CDN failure while fetching trivy-db used to surface as
  // a failed security scan, which is indistinguishable from a real
  // HIGH/CRITICAL finding. Trivy's own multi-repository fallback does not cover
  // a mid-download layer 404, so the fetch is warmed in its own retried step
  // and the scan is pinned to that warmed cache.
  for (const [label, path] of [
    ['devsecops', DEVSECOPS],
    ['images', IMAGES],
  ]) {
    const w = stripComments(read(path));

    assert.match(w, /--download-db-only/, `${label} must warm the Trivy DB in its own step`);
    assert.match(
      w,
      /mirror\.gcr\.io\/aquasec\/trivy-db:2/,
      `${label} must declare the primary Trivy DB repository rather than inherit it`,
    );
    assert.match(
      w,
      /ghcr\.io\/aquasecurity\/trivy-db:2/,
      `${label} must declare the ghcr.io fallback Trivy DB repository`,
    );
    assert.match(w, /--cache-dir\s+\S+/, `${label} must pin an explicit cache dir so warm and scan share one cache`);
    assert.match(w, /--skip-db-update/, `${label} scans must read the warmed cache so a non-zero exit means findings`);
    assert.match(
      w,
      /::error::[^\n]*vulnerability database/i,
      `${label} must report an exhausted DB fetch as an infrastructure error`,
    );
    assert.doesNotMatch(w, /continue-on-error:\s*true/, `${label} must not downgrade any step to advisory success`);
  }

  // The misconfig scanner is the last mirror.gcr.io dependency in the gate: it
  // auto-updates a rego bundle from mirror.gcr.io/aquasec/trivy-checks:1, the
  // same host whose artifact cache 404s. Trivy ships its built-in checks inside
  // the pinned binary, so --skip-check-update keeps the full ruleset while
  // making misconfig results reproducible across re-runs. Verified against
  // Trivy 0.72.0: a cold cache with --skip-check-update still reports
  // "Tests: 20 (SUCCESSES: 18, FAILURES: 2)" on a root-user Dockerfile,
  // identical to a warm bundle.
  const devsecops = stripComments(read(DEVSECOPS));
  assert.match(
    devsecops,
    /--skip-check-update/,
    'misconfig scanning must use the pinned binary checks, not a mutable remote bundle',
  );
  assert.match(
    devsecops,
    /trivy fs[\s\S]*--scanners vuln,misconfig/,
    'pinning checks must not silently drop the misconfig scanner',
  );
});

test('Trivy consumers validate exact exceptions and image inputs before scanning or baking', () => {
  const devsecops = jobBlock(read(DEVSECOPS), 'trivy-fs');
  const images = jobBlock(read(IMAGES), 'publish');
  for (const [label, block, boundary] of [
    ['devsecops', devsecops, '- name: Install Trivy'],
    ['images', images, '- name: Bake immutable candidates'],
  ]) {
    const workflowContract = block.indexOf('node --test scripts/ci-workflows.test.mjs');
    const assetGuard = block.indexOf('scripts/image-asset-magic-bytes.test.mjs');
    const reachability = block.indexOf('scripts/image-size-reachability.test.mjs');
    const forgeReachability = block.indexOf('scripts/node-forge-reachability.test.mjs');
    const bracesReachability = block.indexOf('scripts/braces-reachability.test.mjs');
    const hcsReachability = block.indexOf('scripts/http-cache-semantics-reachability.test.mjs');
    const boundaryIndex = block.indexOf(boundary);
    assert.ok(workflowContract >= 0, `${label} must validate the exact Trivy exception contract`);
    assert.ok(assetGuard >= 0, `${label} must reject dangerous image magic bytes`);
    assert.ok(reachability >= 0, `${label} must re-derive image-size waiver reachability`);
    assert.ok(boundaryIndex >= 0, `${label} must expose the guarded execution boundary`);
    assert.ok(workflowContract < boundaryIndex, `${label} must validate exceptions before ${boundary}`);
    assert.ok(assetGuard < boundaryIndex, `${label} must validate image inputs before ${boundary}`);
    assert.ok(reachability < boundaryIndex, `${label} must re-derive image-size reachability before ${boundary}`);
    assert.ok(forgeReachability >= 0, `${label} must re-derive node-forge waiver reachability`);
    assert.ok(forgeReachability < boundaryIndex, `${label} must re-derive node-forge reachability before ${boundary}`);
    assert.ok(bracesReachability >= 0, `${label} must re-derive braces waiver reachability`);
    assert.ok(bracesReachability < boundaryIndex, `${label} must re-derive braces reachability before ${boundary}`);
    assert.ok(hcsReachability >= 0, `${label} must re-derive the http-cache-semantics image removal`);
    assert.ok(hcsReachability < boundaryIndex, `${label} must re-derive the http-cache-semantics removal before ${boundary}`);
  }

  const dockerCache = read(DOCKER_CACHE);
  const assetValidation = jobBlock(dockerCache, 'validate-assets');
  const cacheWarm = jobBlock(dockerCache, 'bake');
  assert.match(assetValidation, /scripts\/image-asset-magic-bytes\.test\.mjs/);
  assert.match(assetValidation, /permissions:\s*\n\s+contents:\s*read/);
  assert.doesNotMatch(assetValidation, /id-token:\s*write/, 'mutable PR validation must never receive OIDC authority');
  assert.match(cacheWarm, /needs:\s*\[validate-assets\]/, 'OIDC bake must wait for asset validation');
  assert.match(cacheWarm, /permissions:[\s\S]*?id-token:\s*write/, 'only the bake job receives Depot OIDC authority');
  assert.doesNotMatch(
    cacheWarm,
    /scripts\/image-asset-magic-bytes\.test\.mjs/,
    'OIDC-enabled bake job must not directly execute mutable PR validation code',
  );
});

test('waiver and asset-guard changes always trigger their local and CI contracts', () => {
  const ci = read(CI);
  const prePush = read(resolve(repoRoot, '.githooks/pre-push'));
  const dockerCache = read(DOCKER_CACHE);
  assert.match(ci, /workflows:[\s\S]*?\.trivyignore\.yaml/, 'waiver-only PRs must run the workflow contract job');
  assert.match(prePush, /touched '\^\\\.trivyignore\\\.yaml\$' && CI_WORKFLOWS=1/);
  assert.match(prePush, /touched '\^scripts\/image-asset-magic-bytes\\\.test\\\.mjs\$' && SECURITY=1/);
  assert.match(prePush, /touched '\^scripts\/image-size-reachability\\\.test\\\.mjs\$' && SECURITY=1/);
  assert.match(prePush, /touched '\^scripts\/braces-reachability\\\.test\\\.mjs\$' && SECURITY=1/);
  assert.match(prePush, /touched '\^scripts\/http-cache-semantics-reachability\\\.test\\\.mjs\$' && SECURITY=1/);
  // The reachability suites read package-lock.json, package.json,
  // apps/api/Dockerfile and .trivyignore.yaml, and no SECURITY=1 trigger covers
  // those inputs. Pin that pre-push runs them on every push, as a top-level
  // lane after the conditional security block closes.
  const reachabilityScript = JSON.parse(read('package.json')).scripts['test:reachability'];
  assert.ok(reachabilityScript, 'package.json must expose a test:reachability script');
  for (const file of [
    'scripts/node-forge-reachability.test.mjs',
    'scripts/image-size-reachability.test.mjs',
    'scripts/braces-reachability.test.mjs',
    'scripts/http-cache-semantics-reachability.test.mjs',
  ]) {
    assert.match(reachabilityScript, new RegExp(file.replaceAll('.', '\\.')), `test:reachability must run ${file}`);
  }
  const prePushCode = stripComments(prePush);
  const securityBlock = prePushCode.indexOf('if [ "$SECURITY" = 1 ]');
  const securityBlockEnd = prePushCode.indexOf('\nfi\n', securityBlock);
  const reachabilityLane = prePushCode.search(/^run 'repo · [^']+'\s+npm run test:reachability\s*$/m);
  assert.ok(securityBlock >= 0 && securityBlockEnd > securityBlock, 'pre-push must keep the closed security block');
  assert.ok(reachabilityLane >= 0, 'pre-push must run the waiver reachability suites on every push');
  assert.ok(
    reachabilityLane > securityBlockEnd,
    'waiver reachability must run unconditionally: SECURITY=1 never fires on the lockfile, Dockerfile or waiver file it checks',
  );
  assert.match(
    dockerCache,
    /paths:[\s\S]*?scripts\/image-asset-magic-bytes\.test\.mjs/,
    'asset-guard changes must exercise the cache-warm build boundary',
  );
});

// The `on.<event>:` block of a workflow, comments stripped. It ends at the next
// key indented two spaces or less, so the last event stops at the next
// top-level key.
const workflowTriggerBlock = (body, event) => {
  const source = stripComments(body);
  const start = source.search(new RegExp(`^  ${escapeRegExp(event)}:`, 'm'));
  assert.notEqual(start, -1, `missing workflow trigger: ${event}`);
  const bodyAt = source.indexOf('\n', start) + 1;
  const next = source.slice(bodyAt).search(/^ {0,2}[a-z_]+:/m);
  return source.slice(start, next === -1 ? undefined : bodyAt + next);
};

// The globs listed under `paths:` for one trigger event, in any YAML scalar
// form (double-quoted, single-quoted or plain). The list ends at the first line
// indented no deeper than `paths:`; any other line inside it fails, so an entry
// this parser cannot read is never silently dropped.
const workflowTriggerPaths = (body, event) => {
  const lines = workflowTriggerBlock(body, event).split('\n');
  const pathsAt = lines.findIndex((line) => /^\s+paths:\s*$/.test(line));
  assert.notEqual(pathsAt, -1, `${event} must declare paths`);
  const pathsIndent = lines[pathsAt].search(/\S/);
  const paths = [];
  for (const line of lines.slice(pathsAt + 1)) {
    if (line.trim() === '') continue;
    if (line.search(/\S/) <= pathsIndent) break;
    const match = line.match(/^\s+-\s+(?:"([^"]*)"|'([^']*)'|([^\s"'#][^#]*?))\s*$/);
    assert.ok(match, `${event} paths: cannot read the line "${line.trim()}"`);
    paths.push(match[1] ?? match[2] ?? match[3]);
  }
  assert.ok(paths.length > 0, `${event} paths must not be empty`);
  return paths;
};

test('workflowTriggerPaths reads every YAML scalar form and rejects a line it cannot read (#3192)', () => {
  // An entry the parser skipped would let the #3192 pin below pass while the
  // workflow still bakes on it, so every scalar form must be read and any
  // other line inside the list must fail rather than end the list.
  const workflow = [
    'on:',
    '  pull_request:',
    '    paths:',
    '      - "apps/api/Dockerfile"',
    '      # a comment line',
    "      - 'docker-bake.hcl'",
    '      - packages/** # trailing comment',
    '  push:',
    '    paths:',
    '      - "package.json"',
    '    branches: [main]',
    'jobs:',
  ].join('\n');
  assert.deepEqual(workflowTriggerPaths(workflow, 'pull_request'), [
    'apps/api/Dockerfile',
    'docker-bake.hcl',
    'packages/**',
  ]);
  assert.deepEqual(workflowTriggerPaths(workflow, 'push'), ['package.json']);
  assert.throws(
    () => workflowTriggerPaths(workflow.replace('      - packages/**', '      packages/**: true'), 'pull_request'),
    /cannot read/,
  );
});

// Workspaces whose Dockerfile docker-bake.hcl bakes in the cache-warm group:
// the directory of each target's dockerfile, when it holds a package.json. A
// Dockerfile outside a workspace (today only scripts/backup/Dockerfile) must
// not copy packages/ at all.
const imageWorkspaces = () => {
  const bake = stripComments(read(DOCKER_BAKE));
  const group = bake.match(/^group "cache-warm" \{\s*\n\s*targets\s*=\s*\[([^\]]*)\]/m);
  assert.ok(group, 'docker-bake.hcl must list the cache-warm group targets');
  const targets = [...group[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  assert.ok(targets.length > 0, 'the cache-warm group must bake at least one target');
  const workspaces = new Set();
  for (const target of targets) {
    const block = bake.match(new RegExp(`^target "${escapeRegExp(target)}" \\{([\\s\\S]*?)^\\}`, 'm'));
    assert.ok(block, `docker-bake.hcl must define the cache-warm target ${target}`);
    const dockerfile = block[1].match(/^\s*dockerfile\s*=\s*"([^"]+)"/m)?.[1];
    assert.ok(dockerfile, `cache-warm target ${target} must name its dockerfile`);
    const workspace = dirname(dockerfile);
    if (exists(`${workspace}/package.json`)) {
      workspaces.add(workspace);
    } else {
      assert.doesNotMatch(
        stripComments(read(dockerfile)),
        /^COPY\s+(?:--\S+\s+)*(?:packages\b|\.\s)/m,
        `${dockerfile} copies packages/ but is not in a workspace, so its packages are not derived`,
      );
    }
  }
  return [...workspaces].sort();
};

// Directories and files of an image workspace that never ship in an image.
const NON_SHIPPED_DIRS = new Set([
  'node_modules',
  'dist',
  '.next',
  '.expo',
  'coverage',
  'test-results',
  'ios',
  'android',
  'e2e',
  'test',
  '__tests__',
  '__mocks__',
  'docs',
  'evidence',
]);
const SHIPPED_SOURCE = /\.[cm]?[jt]sx?$/;
const NON_SHIPPED_SOURCE = /\.(?:spec|test)\.[cm]?[jt]sx?$|^(?:vitest|jest|playwright)\./;

// packages/<dir> reached by a relative path (for example
// '../../packages/money/src') from the shipped sources of one workspace, mapped
// to the first file that does it. Such an import compiles the package into the
// image without any manifest declaring it.
const relativePackageImports = (workspace) => {
  const packagesRoot = resolve(repoRoot, 'packages');
  const found = new Map();
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!NON_SHIPPED_DIRS.has(entry.name)) walk(path);
        continue;
      }
      if (!entry.isFile() || !SHIPPED_SOURCE.test(entry.name) || NON_SHIPPED_SOURCE.test(entry.name)) continue;
      for (const [, specifier] of readFileSync(path, 'utf8').matchAll(/['"`](\.\.?\/[^'"`\n]*)['"`]/g)) {
        const target = resolve(dir, specifier);
        if (!target.startsWith(`${packagesRoot}/`)) continue;
        const pkg = target.slice(packagesRoot.length + 1).split('/')[0];
        if (!found.has(pkg)) found.set(pkg, path.slice(repoRoot.length + 1));
      }
    }
  };
  walk(resolve(repoRoot, workspace));
  return found;
};

// packages/<dir>/** for every @gogocash/* package an image workspace depends on,
// closed over the dependencies and peerDependencies of packages/*. These are
// the packages compiled into a Railway image; the rest are only copied.
const imageCompiledPackageGlobs = () => {
  const manifests = new Map();
  for (const dir of readdirSync(resolve(repoRoot, 'packages'))) {
    const rel = `packages/${dir}/package.json`;
    if (!exists(rel)) continue;
    const manifest = JSON.parse(read(rel));
    manifests.set(manifest.name, { dir, manifest });
  }
  const internal = (manifest, fields) =>
    fields.flatMap((field) => Object.keys(manifest[field] ?? {})).filter((name) => name.startsWith('@gogocash/'));
  const pending = imageWorkspaces().flatMap((workspace) =>
    internal(JSON.parse(read(`${workspace}/package.json`)), ['dependencies', 'devDependencies']),
  );
  const seen = new Set();
  while (pending.length > 0) {
    const name = pending.pop();
    if (seen.has(name)) continue;
    seen.add(name);
    const entry = manifests.get(name);
    assert.ok(entry, `${name} must resolve to a packages/* workspace`);
    pending.push(...internal(entry.manifest, ['dependencies', 'peerDependencies']));
  }
  return [...seen].map((name) => `packages/${manifests.get(name).dir}/**`).sort();
};

test('docker-cache bakes image-compiled packages on PRs and every package on main (#3192)', () => {
  // #3192: a PR that touches only packages the images never compile (db,
  // data-model, money, the MCP servers) no longer bakes. ci.yml still tests
  // those packages on the PR, and the main-push bake below still covers every
  // packages/** change before images.yml publishes on preview.
  const dockerCache = read(DOCKER_CACHE);
  const pullRequest = workflowTriggerPaths(dockerCache, 'pull_request');
  const push = workflowTriggerPaths(dockerCache, 'push');
  // Every workspace manifest stays on PRs: the admin image runs `npm ci` with
  // lifecycle scripts after copying packages/, and a `prepare` script added to
  // a package manifest leaves package-lock.json unchanged.
  const packageManifests = 'packages/*/package.json';
  const keep = [
    'apps/api/Dockerfile',
    'apps/admin/Dockerfile',
    'apps/admin/next.config.ts',
    'apps/admin/package.json',
    'apps/admin/tsconfig.json',
    'apps/app/Dockerfile.web.railway',
    'apps/app/Dockerfile.web.depot',
    'scripts/backup/Dockerfile',
    'scripts/setup-git-hooks.mjs',
    'docker-bake.hcl',
    'package.json',
    'package-lock.json',
    '.npmrc',
    '.depot/workflows/docker-cache.yml',
    'scripts/image-asset-magic-bytes.test.mjs',
    packageManifests,
  ];
  const bakesOnPush = (path) => push.includes(path) || (path.startsWith('packages/') && push.includes('packages/**'));

  assert.ok(
    !pullRequest.includes('packages/**'),
    'PRs must not bake for every packages/** change; list the image-compiled packages instead (#3192)',
  );
  const compiled = imageCompiledPackageGlobs();
  assert.deepEqual(
    pullRequest.filter((path) => path.startsWith('packages/') && path !== packageManifests),
    compiled,
    'PR package globs must be exactly the packages an image workspace declares (directly or through ' +
      'another package), so a newly declared image dependency bakes on its PR',
  );
  // A relative import compiles a package into the image without a manifest
  // declaring it (sync-bridge and migration-compare already import packages
  // this way), so the declared list above would miss it.
  for (const workspace of imageWorkspaces()) {
    for (const [pkg, file] of relativePackageImports(workspace)) {
      assert.ok(
        compiled.includes(`packages/${pkg}/**`),
        `${file} imports packages/${pkg} by relative path, so it ships in the ${workspace} image. Declare its ` +
          `@gogocash/* package in ${workspace}/package.json so docker-cache bakes it on its PR (#3192).`,
      );
    }
  }
  for (const path of keep) {
    assert.ok(pullRequest.includes(path), `PRs must still bake when ${path} changes`);
  }
  assert.ok(push.includes('packages/**'), 'main pushes must still bake every packages/** change');
  for (const path of keep) {
    assert.ok(bakesOnPush(path), `main pushes must still bake when ${path} changes`);
  }
  for (const path of pullRequest) {
    assert.ok(bakesOnPush(path), `${path} bakes on PRs but would not bake on the main push`);
  }
  assert.match(
    workflowTriggerBlock(dockerCache, 'push'),
    /^\s+branches:\s*\[main\]\s*$/m,
    'the push bake stays main-only; images.yml owns preview and production',
  );
});

test('admin next-build typecheck cannot import files the Railway image does not copy', () => {
  // 2026-10-07: gogocash-admin-preview FAILED on 9524620 and cd0b795 with
  //   TS2307 Cannot find module '../../../e2e/helpers/admin-storage-skip'
  // after #3316 imported repo-root e2e/helpers from apps/admin/e2e/**.
  // `next build` typechecks include **/*.ts minus exclude, and the admin
  // Dockerfile never COPY repo-root e2e/. CI typecheck still passed: the
  // full checkout has that helper. `next build` is the only pre-merge
  // compile of admin, and it runs in this image. Keep Playwright e2e out
  // of that tsconfig so the image and tsc agree.
  const tsconfig = JSON.parse(read('apps/admin/tsconfig.json'));
  assert.ok(
    Array.isArray(tsconfig.exclude) && tsconfig.exclude.includes('e2e'),
    'apps/admin/tsconfig.json must exclude Playwright e2e from next build tsc',
  );

  const adminRoot = resolve(repoRoot, 'apps/admin');
  const imageRoots = [
    adminRoot,
    resolve(repoRoot, 'packages'),
    resolve(repoRoot, 'scripts'),
  ];
  const excluded = new Set(tsconfig.exclude);
  const skipDir = (name) =>
    name === 'node_modules' || name === '.next' || name === 'dist' || name === 'coverage' || excluded.has(name);
  const insideImage = (abs) => imageRoots.some((root) => abs === root || abs.startsWith(`${root}${sep}`));
  const resolveImport = (fromDir, specifier) => {
    const base = resolve(fromDir, specifier);
    const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.mjs`, join(base, 'index.ts')];
    return candidates.find((candidate) => existsSync(candidate)) ?? base;
  };
  const offenders = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!skipDir(entry.name)) walk(join(dir, entry.name));
        continue;
      }
      if (!entry.isFile() || !SHIPPED_SOURCE.test(entry.name)) continue;
      const file = join(dir, entry.name);
      for (const [, specifier] of readFileSync(file, 'utf8').matchAll(/from\s+['"](\.\.?\/[^'"]+)['"]/g)) {
        const target = resolveImport(dir, specifier);
        if (!insideImage(target)) {
          offenders.push(`${relative(repoRoot, file)} -> ${specifier}`);
        }
      }
    }
  };
  walk(adminRoot);
  assert.deepEqual(offenders, [], `next build typecheck imports outside the admin image COPY set:\n${offenders.join('\n')}`);
});

test('a change to an input of the docker-cache package list runs the workflow contract (#3192)', () => {
  // The PR package list above is derived from docker-bake.hcl and the image
  // workspace and package manifests. A PR that changes only one of them must
  // run this contract itself, or the list goes stale silently and the pin
  // fails later on an unrelated .depot/** change.
  const lines = stripComments(read(CI)).split('\n');
  const filterAt = lines.indexOf('            workflows:');
  assert.notEqual(filterAt, -1, 'ci.yml must declare the workflows paths filter');
  const ciFilter = [];
  for (const line of lines.slice(filterAt + 1)) {
    if (line.trim() === '') continue;
    const match = line.match(/^ {14}- '([^']+)'\s*$/);
    if (!match) break;
    ciFilter.push(match[1]);
  }
  // pre-push `touched` patterns are grep basic regular expressions.
  const prePushTriggers = [...stripComments(read(PRE_PUSH)).matchAll(/^touched '([^']+)' && CI_WORKFLOWS=1\s*$/gm)].map(
    ([, pattern]) => new RegExp(pattern.replace(/\\([()|])/g, '$1')),
  );
  const inputs = [
    ['docker-bake.hcl', 'docker-bake.hcl'],
    ['packages/*/package.json', 'packages/money/package.json'],
    ...imageWorkspaces().map((workspace) => [`${workspace}/package.json`, `${workspace}/package.json`]),
  ];
  for (const [glob, example] of inputs) {
    assert.ok(ciFilter.includes(glob), `ci.yml's workflows filter must include '${glob}'`);
    assert.ok(
      prePushTriggers.some((trigger) => trigger.test(example)),
      `.githooks/pre-push must set CI_WORKFLOWS=1 when ${example} changes`,
    );
  }
});

for (const [label, workflow] of [
  ['devsecops', DEVSECOPS],
  ['images', IMAGES],
]) {
  test(`trivy DB warm step falls through after an unhandled primary-registry error (${label})`, () => {
    const root = mkdtempSync(join(tmpdir(), `trivy-db-fallback-${label}-`));
    const bin = join(root, 'bin');
    const callLog = join(root, 'calls.log');
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'trivy'),
      `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$TRIVY_CALL_LOG"
case "$*" in
  *mirror.gcr.io/aquasec/trivy-db:2*) exit 22 ;;
  *ghcr.io/aquasecurity/trivy-db:2*) exit 0 ;;
  *) exit 64 ;;
esac
`,
    );
    writeFileSync(join(bin, 'sleep'), '#!/usr/bin/env bash\nexit 0\n');
    chmodSync(join(bin, 'trivy'), 0o755);
    chmodSync(join(bin, 'sleep'), 0o755);

    try {
      const result = spawnSync(
        'bash',
        ['-c', workflowStepScript(read(workflow), 'Warm Trivy vulnerability database')],
        {
          cwd: repoRoot,
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH ?? ''}`,
            TRIVY_CACHE_DIR: join(root, 'cache'),
            TRIVY_CALL_LOG: callLog,
          },
        },
      );

      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
      const calls = readFileSync(callLog, 'utf8').trim().split('\n');
      assert.equal(calls.length, 2);
      assert.match(calls[0], /--db-repository mirror\.gcr\.io\/aquasec\/trivy-db:2/);
      assert.doesNotMatch(calls[0], /ghcr\.io/);
      assert.match(calls[1], /--db-repository ghcr\.io\/aquasecurity\/trivy-db:2/);
      assert.doesNotMatch(calls[1], /mirror\.gcr\.io/);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
}

test('devsecops.yml exposes one fail-closed release-readiness aggregate', () => {
  const w = stripComments(read(DEVSECOPS));
  assert.match(w, /^\s{2}devsecops-gate:/m, 'must define a DevSecOps aggregate job');
  assert.match(w, /name:\s*Release readiness · DevSecOps/);
  assert.match(w, /if:\s*always\(\)/);
  assert.match(
    w,
    /needs:\s*\[\s*gitleaks,\s*semgrep,\s*trivy-fs,\s*hidden-code,\s*provenance\s*\]/,
    'release-readiness must include every DevSecOps scanner',
  );
  assert.match(
    w,
    /needs\.gitleaks\.result[\s\S]*needs\.semgrep\.result[\s\S]*needs\.trivy-fs\.result[\s\S]*needs\.hidden-code\.result[\s\S]*needs\.provenance\.result/,
    'release-readiness must inspect every included job result explicitly',
  );
  assert.match(w, /success\)\s*:/, 'release-readiness must accept only successful scanner jobs');
  assert.doesNotMatch(w, /success\|skipped/, 'a skipped security scanner must not produce a release-ready signal');
});

// #2785: a payload hidden in a build config ran on every runner, builder and
// laptop that loaded the config. The scan must precede anything that executes
// repository code, and a rewritten lane must fail release readiness.
test('hidden-code scan runs before anything executes repository code', () => {
  const changes = jobBlock(read(CI), 'changes');
  const scan = changes.indexOf('node scripts/check-hidden-code.mjs');
  assert.ok(scan > 0, 'ci.yml changes job must run the hidden-code scan');
  assert.ok(
    scan < changes.indexOf('dorny/paths-filter'),
    'the scan must run first in changes, which every other CI job needs',
  );
  assert.doesNotMatch(changes, /npm (ci|run|exec)/, 'changes must stay install-free so the scan runs before any npm');

  const hook = read(PRE_PUSH);
  const firstGate = hook.search(/^\s*run '/m);
  const hookScan = hook.indexOf('node scripts/check-hidden-code.mjs');
  assert.ok(hookScan > 0 && hookScan < firstGate, 'pre-push must scan before its first gate loads any config');
  assert.match(read('.githooks/pre-commit'), /check-hidden-code\.mjs" --staged/, 'pre-commit must scan the index');

  for (const [dockerfile, build] of [
    ['apps/admin/Dockerfile', 'npm run build:standalone'],
    ['apps/admin/Dockerfile', 'npm ci'],
    ['apps/app/Dockerfile.web.railway', 'npm run export:web'],
    ['apps/app/Dockerfile.web.depot', 'npm run export:web'],
  ]) {
    const body = stripComments(read(dockerfile));
    const guard = body.indexOf('RUN node scripts/check-hidden-code.mjs --dir');
    assert.ok(guard > 0, `${dockerfile} must scan its build context`);
    assert.ok(guard < body.indexOf(build), `${dockerfile} must scan before \`${build}\``);
  }
});

test('DevSecOps fails a lane push that no merge or promotion could produce', () => {
  const w = stripComments(read(DEVSECOPS));
  const provenance = jobBlock(w, 'provenance');
  assert.match(provenance, /node scripts\/check-commit-provenance\.mjs/);
  assert.match(provenance, /node --test scripts\/check-commit-provenance\.test\.mjs/);
  // #3043: the ledger signature check rides the same job, on every PR and lane push.
  assert.match(provenance, /node --test scripts\/check-migration-ledger\.test\.mjs/);
  assert.match(provenance, /node scripts\/check-migration-ledger\.mjs/);
  for (const input of [
    'PROVENANCE_EVENT: \\$\\{\\{ github\\.event_name \\}\\}',
    'PROVENANCE_REF: \\$\\{\\{ github\\.ref \\}\\}',
    'PROVENANCE_BEFORE: \\$\\{\\{ github\\.event\\.before \\}\\}',
    'PROVENANCE_AFTER: \\$\\{\\{ github\\.sha \\}\\}',
    'PROVENANCE_FORCED: \\$\\{\\{ github\\.event\\.forced \\}\\}',
    'GH_TOKEN: \\$\\{\\{ github\\.token \\}\\}',
  ]) {
    assert.match(provenance, new RegExp(input), `provenance must receive ${input.split(':')[0]} via env, never inline`);
  }
  assert.doesNotMatch(provenance, /run:[^\n]*\$\{\{/, 'workflow expressions must not be interpolated into a shell');
  const hiddenCode = jobBlock(w, 'hidden-code');
  assert.match(hiddenCode, /node scripts\/check-hidden-code\.mjs/);
  for (const block of [provenance, hiddenCode]) {
    assert.doesNotMatch(block, /npm |setup-node-monorepo/, 'lane checks must not install or run repository tooling');
  }
  assert.match(
    w,
    /push:\s*\n\s*branches:\s*\[main, preview, production\]/,
    'every lane push must be checked. See #3192: lane-mode provenance (evaluatePush) only runs on a lane push, ' +
      'so the preview and production triggers stay even though promotion evidence binds by SHA to the main run',
  );
});

// #2785 G2: the branch-protection verifier is the evidence that the lanes refuse
// a force-push. Its contract must run in a gate, like the hidden-code tests, so
// a regression cannot sit unnoticed until the founder relies on its PASS.
test('the branch-protection verifier contract runs in CI and pre-push', () => {
  const manifest = JSON.parse(read('package.json'));
  assert.equal(
    manifest.scripts['test:branch-protection'],
    'node --test scripts/security/check-branch-protection.test.mjs',
  );
  assert.equal(manifest.scripts['check:branch-protection'], 'node scripts/security/check-branch-protection.mjs');
  assert.match(jobBlock(read(CI), 'repo-wide'), /- run: npm run test:branch-protection/);
  const prePush = stripComments(read(PRE_PUSH));
  const delivery = prePush.slice(prePush.indexOf('if [ "$DELIVERY_SCRIPTS" = 1 ]; then'));
  assert.match(
    delivery.slice(0, delivery.indexOf('\nfi')),
    /run '[^']+' npm run test:branch-protection/,
    'pre-push must run it with the delivery guards, which any scripts/ change triggers',
  );
});

test('images.yml publishes env-tagged images to GHCR after bake', () => {
  const w = stripComments(read(IMAGES));
  assert.match(w, /depot\/bake-action@/, 'images must use depot/bake-action');
  assert.match(w, /ghcr\.io/, 'images must target GHCR');
  assert.match(w, /trivy/i, 'images must scan with Trivy before/with publish');
  assert.match(w, /VERSION=0\.72\.0/, 'images must pin a live Trivy release (0.58.x 404s)');
  assert.match(w, /branches:\s*\[preview,\s*production\]|-\s*preview/, 'images must trigger on preview');
  assert.match(w, /branches:\s*\[preview,\s*production\]|-\s*production/, 'images must trigger on production');
  assert.doesNotMatch(w, /schedule:/, 'images must not be on a cron (deploy-tied only)');
});

test('images.yml > Depot CI GHCR login > requires PAT secret, never GITHUB_TOKEN', () => {
  // Depot CI cannot authenticate to ghcr.io with GITHUB_TOKEN (GitHub App
  // tokens are rejected by Packages). Falling back caused Login to GHCR
  // "denied" on the 2026-07-29 preview promote Images run.
  const w = stripComments(read(IMAGES));
  assert.match(
    w,
    /Require GHCR_TOKEN for Depot CI/,
    'must fail closed before docker login when GHCR_TOKEN is missing',
  );
  assert.match(
    w,
    /password:\s*\$\{\{\s*secrets\.GHCR_TOKEN\s*\}\}/,
    'docker login must use only GHCR_TOKEN (PAT with write:packages)',
  );
  assert.doesNotMatch(
    w,
    /password:[\s\S]*GITHUB_TOKEN/,
    'GITHUB_TOKEN must never be used for GHCR auth on Depot CI',
  );
  assert.match(
    w,
    /username:\s*\$\{\{\s*secrets\.GHCR_USERNAME\s*!=\s*''\s*&&\s*secrets\.GHCR_USERNAME\s*\|\|\s*github\.actor\s*\}\}/,
    'username must be the PAT owner (GHCR_USERNAME or github.actor), not the org slug alone',
  );
});

test('images scan immutable candidates before exact-digest lane promotion', () => {
  const w = stripComments(read(IMAGES));
  const scan = w.indexOf('Resolve and scan immutable candidate digests');
  const promote = w.indexOf('Promote exact scanned digests to lane tags');
  assert.ok(scan >= 0 && promote > scan, 'candidate scan must precede tag promotion');
  assert.match(w, /candidate-\$\{COMMIT_SHA\}/, 'neutral images need immutable SHA candidates');
  assert.match(w, /imagetools create/, 'lane tags must be registry-side digest copies');
  assert.match(w, /promoted.*!=.*digest/s, 'promotion must verify the exact digest');
  assert.match(w, /public-build-config\.mjs/, 'public build config must fail closed before bake');
  assert.match(w, /release-envelope\.mjs/, 'image evidence must use the release envelope');
  assert.doesNotMatch(
    w,
    /if\s+!\s+trivy|advisory until baselined|::warning::Trivy/,
    'HIGH/CRITICAL image findings must block lane-tag promotion',
  );
  assert.match(w, /trivy image[\s\S]*--exit-code 1/, 'image scan must fail closed before promotion');
  assert.match(
    w,
    /trivy image[\s\S]*--ignorefile\s+\.trivyignore\.yaml/,
    'image and filesystem scans must share the exact reviewed exception policy',
  );
  assert.doesNotMatch(w, /--ignore-unfixed/, 'unfixed HIGH/CRITICAL base-image findings must still block promotion');
});

test('image publication cannot bypass the fast-forward promotion chain', () => {
  const w = stripComments(read(IMAGES));
  assert.match(w, /fetch-depth:\s*0/, 'image provenance must fetch the upstream promotion branch');
  assert.match(w, /REF.*refs\/heads\/\$lane/s, 'manual dispatch must run from the lane branch it mutates');
  assert.match(w, /preview\)\s+source_branch=main/, 'preview images must be sourced from the exact main SHA');
  assert.match(
    w,
    /production\)\s+source_branch=preview/,
    'production images must be sourced from the exact preview SHA',
  );
  assert.match(
    w,
    /COMMIT_SHA.*source_sha/s,
    'lane image publication must compare the exact commit to its source branch',
  );
  assert.match(
    w,
    /images=\(gogocash-app-web gogocash-api\)/,
    'exact-image evidence must include app-web and api',
  );
  assert.doesNotMatch(
    w.match(/Resolve and scan immutable candidate digests[\s\S]*?Promote exact scanned digests/)?.[0] ?? '',
    /images=\([^)]*(?:gogocash-admin|gogocash-mongo-backup)/,
    'unaccepted service candidates must not enter exact-image release evidence',
  );
});

// Plan §2.2 (#3043): a ledger entry is a founder approval, and automerge
// merges with the founder's own PAT, so a labeled PR touching the ledger could
// land an entry that looks founder-approved. The merge step must refuse it.
const runAutomergeStep = (changedFiles, { renamedFrom = null } = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'automerge-ledger-'));
  const bin = join(root, 'bin');
  const callLog = join(root, 'calls.log');
  mkdirSync(bin);
  const compare = {
    count: changedFiles.length,
    paths: renamedFrom ? [...changedFiles, renamedFrom] : changedFiles,
  };
  // Answers are the post---jq values the real gh would print.
  writeFileSync(
    join(bin, 'gh'),
    `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$GH_CALL_LOG"
case "$*" in
  "pr view 7 "*"--json isDraft,baseRefName,labels,state"*) echo '{"draft":false,"base":"main","state":"OPEN","labeled":true}' ;;
  "pr view 7 "*"--json headRefOid"*) echo 'abc123' ;;
  "api repos/o/r/compare/main...abc123"*) echo '${JSON.stringify(compare)}' ;;
  "api repos/o/r/commits/abc123/check-runs"*) echo '[{"name":"CI / CI gate","status":"completed","conclusion":"success"}]' ;;
  "pr merge 7 "*) exit 0 ;;
  *) echo "fake gh: unexpected $*" >&2; exit 64 ;;
esac
`,
  );
  writeFileSync(join(bin, 'sleep'), '#!/usr/bin/env bash\nexit 0\n');
  chmodSync(join(bin, 'gh'), 0o755);
  chmodSync(join(bin, 'sleep'), 0o755);
  try {
    const result = spawnSync('bash', ['-c', workflowStepScript(read(AUTOMERGE), 'Merge every green automerge PR')], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        GH_CALL_LOG: callLog,
        GH_TOKEN: 'fixture-app-token',
        AUTOMATION_PAT: 'fixture-pat',
        REPO: 'o/r',
        EVENT_PR: '7',
      },
    });
    const calls = readFileSync(callLog, 'utf8').trim().split('\n');
    return { ...result, calls };
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

test('automerge refuses a PR that touches the migration ledger', () => {
  for (const [files, renamedFrom] of [
    [['apps/api/src/x.ts', 'docs/migration/ledger/entries/2026-10-01-g5.md'], null],
    [['docs/migration/ledger/allowed_signers'], null],
    // A rename out of the ledger still rewrites it.
    [['docs/migration/elsewhere.md'], 'docs/migration/ledger/entries/old.md'],
    // macOS checkouts are case-insensitive.
    [['Docs/Migration/Ledger/entries/x.md'], null],
  ]) {
    const run = runAutomergeStep(files, { renamedFrom });
    const label = [...files, renamedFrom].filter(Boolean).join(', ');
    assert.notEqual(run.status, 0, `must fail visibly for ${label}`);
    assert.match(run.stdout, /::error::PR 7 touches docs\/migration\/ledger/, label);
    assert.ok(!run.calls.some((call) => call.startsWith('pr merge')), `merged a ledger PR: ${label}`);
  }
});

test('automerge refuses a PR whose file list it cannot see in full', () => {
  // The compare API lists at most 300 files; a ledger path could hide past it.
  const run = runAutomergeStep(Array.from({ length: 300 }, (_, i) => `apps/api/f${i}.ts`));
  assert.notEqual(run.status, 0);
  assert.match(run.stdout, /::error::PR 7 changes 300 or more files/);
  assert.ok(!run.calls.some((call) => call.startsWith('pr merge')));
});

test('automerge still merges a green PR that leaves the ledger alone', () => {
  const run = runAutomergeStep(['apps/api/src/x.ts', 'docs/migration/README.md']);
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.ok(run.calls.some((call) => call.startsWith('pr merge 7 ') && call.includes('--match-head-commit abc123')));
});

test('release automation never forces, never skips evidence, and keeps production human-triggered', () => {
  const automerge = stripComments(read(AUTOMERGE));
  assert.match(
    automerge,
    /label\.name == 'automerge'/,
    'automerge must be gated on the automerge label',
  );
  assert.match(
    automerge,
    /GH_AUTOMATION_PAT is not configured/,
    'automerge must fail closed without the automation PAT',
  );
  assert.match(
    automerge,
    /CI gate/,
    'automerge must require the CI gate check by name — all-green alone merges checkless PRs',
  );
  assert.match(automerge, /--squash/, 'automerge must squash-merge');
  assert.match(
    automerge,
    /contains\("Automerge"\) \| not/,
    'automerge must exclude its own check runs — the labeled-event run reports against the PR and would wait on itself, and a stale failure would poison the PR forever',
  );
  assert.match(
    automerge,
    /types: \[labeled, synchronize\]/,
    'new commits on a labeled PR must re-arm the merge attempt',
  );
  assert.match(
    automerge,
    /was not merged/,
    'a refusal must fail the job visibly — run #1 refused and reported green',
  );
  assert.doesNotMatch(automerge, /--admin/, 'automerge must never bypass requirements with --admin');
  assert.doesNotMatch(automerge, /--rebase|--merge\b/, 'automerge must never use non-squash strategies');

  const promote = stripComments(read(PROMOTE));
  assert.doesNotMatch(promote, /--force|\+refs\//, 'promote must never force-push a lane');
  assert.match(
    promote,
    /merge-base --is-ancestor origin\/preview origin\/main/,
    'preview promote must keep the fast-forward-only model',
  );
  assert.match(
    promote,
    /merge-base --is-ancestor origin\/production origin\/preview/,
    'production promote must keep the fast-forward-only model',
  );
  assert.match(
    promote,
    /release-readiness\.mjs --strict/,
    'unattended promotes must use strict readiness — the admin-author waiver "readied" queued checks on 2026-08-12',
  );

  const previewPromote = workflowStepScript(
    read(PROMOTE),
    'Fast-forward preview once release evidence exists',
  );
  assert.match(
    previewPromote,
    /for attempt in \$\(seq 1 40\); do[\s\S]*git fetch --quiet origin main/,
    'preview poll must re-fetch main so a newer push can no-op this run',
  );
  assert.match(
    previewPromote,
    /for attempt in \$\(seq 1 40\); do[\s\S]*main moved past/,
    'preview poll must exit 0 when origin/main moves past COMMIT_SHA',
  );
  assert.match(
    previewPromote,
    /readiness_status=/,
    'preview poll must capture release-readiness exit status',
  );
  assert.match(
    previewPromote,
    /readiness_status" -eq 0/,
    'preview poll must treat exit 0 as ready',
  );
  assert.match(
    previewPromote,
    /readiness_status" -ne 2/,
    'preview poll must treat non-2 failures as terminal (not 40 retries)',
  );
  assert.match(
    previewPromote,
    /::error::.*\$\{(?:error_text|last_readiness)\}/,
    'preview poll must put the last readiness output on the ::error:: line',
  );
  assert.match(
    promote,
    /persist-credentials: false/,
    'checkout must not persist the app token: its extraheader outranks the PAT helper and 403s the lane push',
  );
  assert.match(
    promote,
    /github\.event_name == 'workflow_dispatch'/,
    'production promote must be human-dispatched',
  );
  assert.match(
    promote,
    /\^\[0-9a-f\]\{40\}\$/,
    'production dispatch must validate the exact 40-hex preview SHA',
  );
  assert.match(
    promote,
    /Pre-deploy verify/,
    'production promote must require preview lane proof on the exact SHA',
  );
  assert.match(
    promote,
    /GH_AUTOMATION_PAT is not configured/,
    'promote must fail closed without the automation PAT',
  );
  // The production job must never trigger on push — only the preview job may.
  const productionJob = jobBlock(promote, 'production');
  assert.match(
    productionJob,
    /if:.*workflow_dispatch/,
    'the production job must be gated to workflow_dispatch',
  );
});

test('preview repin is the only Railway write and fails closed', () => {
  const w = stripComments(read(IMAGES));
  const repin = jobBlock(w, 'repin-preview');
  assert.ok(repin.length > 0, 'images.yml must define the repin-preview job');
  assert.match(repin, /needs:\s*publish/, 'repin must consume digests from the publish job it follows');
  assert.match(
    repin,
    /if:.*outputs\.lane == 'preview'/,
    'repin must be gated to the preview lane',
  );
  assert.match(
    repin,
    /RAILWAY_TOKEN:.*RAILWAY_PREVIEW_WRITE_TOKEN/,
    'repin must authenticate with the preview-scoped write token',
  );
  assert.doesNotMatch(
    repin,
    /RAILWAY_PRODUCTION/,
    'repin must never reference a production Railway token',
  );
  assert.match(
    repin,
    /railway-repin-preview-app\.mjs/,
    'repin must run the fail-closed repin script',
  );
  assert.match(
    repin,
    /RAILWAY_EXPECTED_PREVIEW_APP_IMAGE:.*outputs\.app_image_ref/,
    'the authorized digest must come from this run’s scanned evidence output',
  );

  // The publish job stays write-free: its only railway mention may be the
  // repin wiring in its outputs block, never a CLI or API call.
  const publish = jobBlock(w, 'publish');
  assert.doesNotMatch(
    publish,
    /railway (api|redeploy|variable|up)/,
    'the publish job must never write Railway',
  );

  const script = stripComments(read('scripts/railway-repin-preview-app.mjs'));
  assert.match(
    script,
    /serviceInstanceUpdate/,
    'repin must use the environment-scoped mutation; the service-level CLI silently drops the pin',
  );
  // The script's comments cite `railway service source connect` as the broken
  // path, so match the executable argv form, not the prose.
  assert.doesNotMatch(
    script,
    /"service",\s*"source",\s*"connect"/,
    'the CLI source-connect path echoed pins without persisting them (2026-08-12)',
  );
  // 2026-10-13: preview.gogocash.co is a separately uploaded Cloudflare Worker,
  // so the release marker must come from the app service's own Railway domain.
  assert.match(
    script,
    /RAILWAY_APP_DOMAIN = "[a-z0-9-]+\.up\.railway\.app"/,
    'repin must pin the app service\'s own Railway domain for the release marker',
  );
  assert.match(
    script,
    /appWebUrl = resolveRuntimeUrl\(environment\)/,
    'repin must read the release marker from resolveRuntimeUrl, which only accepts a Railway domain',
  );
  assert.doesNotMatch(
    script,
    /APP_WEB_URL \?\? "https:\/\/preview\.gogocash\.co"/,
    'the public host is the Cloudflare Worker; it must never be the release-marker default again',
  );
});

test('Railway drift lane is read-only and never exports raw status', () => {
  const w = stripComments(read(RAILWAY_DRIFT));
  assert.match(w, /railway status/, 'drift check must read Railway status');
  assert.match(w, /railway-config-drift\.mjs/, 'drift check must sanitize and compare status');
  assert.doesNotMatch(w, /railway variables/, 'drift workflow must never read service variables');
  assert.doesNotMatch(
    w,
    /railway (?:up|redeploy|restart|scale|delete|down)\b/,
    'drift workflow must not mutate Railway',
  );
  assert.doesNotMatch(w, /path:\s*\$\{?status_file/, 'raw status payload must never be uploaded');
});

test('secret-bearing manual workflows execute only immutable main code', () => {
  const posthog = stripComments(read(POSTHOG_CONTROL_PLANE));
  const planJob = posthog.match(/^\s{2}plan:\s*$[\s\S]*?(?=^\s{2}\S[^:\n]*:\s*$)/m)?.[0] ?? '';
  assert.match(
    planJob,
    /if:\s*inputs\.operation == 'plan' && github\.ref == 'refs\/heads\/main'/,
    'PostHog plan must reject dispatches from untrusted refs before loading its personal key',
  );
  assert.match(
    planJob,
    /ref:\s*\$\{\{\s*github\.sha\s*\}\}/,
    'PostHog plan must checkout the immutable trusted main SHA',
  );

  const railway = stripComments(read(RAILWAY_DRIFT));
  assert.match(
    railway,
    /^\s{2}drift:\s*$[\s\S]*?^\s{4}if:\s*github\.ref == 'refs\/heads\/main'\s*$/m,
    'Railway drift must reject manual dispatches from untrusted refs before loading tokens',
  );
  assert.match(
    railway,
    /actions\/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1\s*\n\s*with:\s*\n\s*ref:\s*\$\{\{\s*github\.sha\s*\}\}/,
    'Railway drift must checkout the immutable trusted main SHA',
  );

  const pgDrill = stripComments(read(PG_RESTORE_DRILL));
  assert.match(
    pgDrill,
    /^\s{2}restore-drill:\s*$[\s\S]*?^\s{4}if:\s*github\.ref == 'refs\/heads\/main'\s*$/m,
    'the pg restore drill must reject dispatches from untrusted refs before loading its R2 token',
  );
  assert.match(
    pgDrill,
    /actions\/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1\s*\n\s*with:\s*\n\s*ref:\s*\$\{\{\s*github\.sha\s*\}\}/,
    'the pg restore drill must checkout the immutable trusted main SHA',
  );
});

// Issue #2718: the apply lane documented a reviewer approval that never ran.
// Depot CI lists `jobs.<job_id>.environment` as unsupported and this org is on
// GitHub Free, so no approval gate is configurable — `environment:` only picks
// a secret variant. The replacement control is a plan digest the operator
// carries forward, and the docs must never re-promise the approval.
test('PostHog apply is gated on a plan digest, not an approval that cannot exist', () => {
  const posthog = stripComments(read(POSTHOG_CONTROL_PLANE));
  const applyJob = jobBlock(posthog, 'apply');

  assert.match(
    posthog,
    /confirm_plan_digest:/,
    'apply must expose the plan-digest confirmation as a dispatch input',
  );
  assert.match(
    applyJob,
    /CONFIRM_POSTHOG_PLAN_DIGEST:\s*\$\{\{\s*inputs\.confirm_plan_digest\s*\}\}/,
    'apply must pass the dispatched digest through to the apply script',
  );
  assert.match(
    applyJob,
    /environment:\s*posthog-\$\{\{\s*inputs\.target\s*\}\}-apply/,
    'the apply environment name is load-bearing for Depot secret scoping even though it gates nothing',
  );

  // The gate has to be enforced where the plan is computed, or live state can
  // move between a workflow-level check and the first write.
  const applyCli = read('packages/analytics-schema/posthog/bin/apply-cli.ts');
  const digestIndex = applyCli.indexOf('assertPlanDigestConfirmed(env, computePlanDigest(');
  const mutateIndex = applyCli.indexOf('await applyManifest(');
  assert.ok(digestIndex >= 0, 'apply-cli must verify the operator digest in-process');
  assert.ok(
    mutateIndex > digestIndex,
    'apply-cli must refuse on a stale digest before the first mutation',
  );

  const readme = read(DEPOT_WORKFLOWS_README);
  assert.doesNotMatch(
    readme,
    /Require reviewer approval/i,
    'the workflows README must not promise an approval Depot CI cannot enforce (#2718)',
  );
  assert.match(
    readme,
    /secret scopes, not approval gates/i,
    'the workflows README must say plainly what the PostHog environments do and do not do',
  );
});

// #3023 (Amendment A1): Postgres backups. Depot never holds the producer's
// database credential (zero-loss plan §2.3); where the producer runs is the
// founder's S6 decision. Depot runs only a synthetic round trip and a
// read-only restore drill. These pins cover the workflow, package and README text; the
// scripts themselves have their own fake-tool suites under scripts/pg-backup.
const PG_DRILL_STEPS = [
  'Guard the dispatch ref, the archive key and the required secrets',
  'Check out the immutable main SHA',
  'Set up Node',
  'Hidden code (before anything executes)',
  'Start a networkless throwaway Postgres 18',
  'Select and download the dump, checksum and manifest',
  'Restore and verify inside the networkless container',
  'Ping the restore-drill dead-man monitor',
  'Drill summary (value-free)',
  'Remove the dump, the sidecars and the throwaway container',
];
const PG_DRILL_R2_SECRETS = [
  'PG_BACKUP_R2_ACCOUNT_ID',
  'PG_BACKUP_R2_ACCESS_KEY_ID',
  'PG_BACKUP_R2_SECRET_ACCESS_KEY',
  'PG_BACKUP_R2_BUCKET',
];
const PG_DRILL_DEADMAN_SECRET = 'PG_RESTORE_DRILL_DEADMAN_URL';
const PG_DUMP_KEY = 'pg/gogocash-prod-2026-10-03T180000Z.dump';
const pgPermissionBlocks = (w) => {
  const lines = w.split('\n');
  const blocks = [];
  lines.forEach((line, index) => {
    const head = /^(\s*)permissions:(.*)$/.exec(line);
    if (!head) return;
    const body = [];
    for (const next of lines.slice(index + 1)) {
      if (next.trim() === '') continue;
      if (next.length - next.trimStart().length <= head[1].length) break;
      body.push(next.trim());
    }
    blocks.push({ indent: head[1].length, inline: head[2].trim(), body });
  });
  return blocks;
};
// Line continuations folded, so a multi-line command reads as one line.
const foldContinuations = (script) => script.replace(/[ \t]*\\\n[ \t]*/g, ' ');
// Runs one drill step's shell script with the given env and fake tools first
// on PATH. The step scripts are workflow text, so this is the only place
// their behaviour is exercised before a real dispatch.
const runPgDrillStep = (stepName, env, fakeTools = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'pg-drill-step-'));
  const bin = join(root, 'bin');
  const runnerTemp = join(root, 'runner-temp');
  mkdirSync(bin);
  mkdirSync(runnerTemp);
  for (const [name, body] of Object.entries(fakeTools)) {
    writeFileSync(join(bin, name), body);
    chmodSync(join(bin, name), 0o755);
  }
  const scriptPath = join(root, 'step.sh');
  writeFileSync(scriptPath, censusStepScript(read(PG_RESTORE_DRILL), stepName));
  const output = join(root, 'github-output');
  writeFileSync(output, '');
  const result = spawnSync('bash', [scriptPath], {
    cwd: root,
    encoding: 'utf8',
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: root,
      RUNNER_TEMP: runnerTemp,
      GITHUB_OUTPUT: output,
      GITHUB_REF: 'refs/heads/main',
      PG_BACKUP_LABEL: 'gogocash-prod',
      MAX_DUMP_AGE_HOURS: '36',
      ...env,
    },
  });
  return { root, runnerTemp, result, output: readFileSync(output, 'utf8') };
};
const pgDrillR2Env = {
  R2_ACCOUNT_ID: 'test-account',
  R2_ACCESS_KEY_ID: 'test-key-id',
  R2_SECRET_ACCESS_KEY: 'test-secret',
  R2_BUCKET: 'test-bucket',
};

test('the pg_dump round trip runs in its own lean, secret-free Depot workflow (#3023)', () => {
  // Two ephemeral digest-pinned postgres:18 containers need Docker, which
  // ci.yml may never run ("ci.yml stays lean"), so the synthetic round trip
  // gets its own path-filtered workflow, like capture-probes.yml.
  const w = stripComments(read(PG_BACKUP_ROUNDTRIP));
  assert.match(w, /^name: PG Backup Round Trip$/m);
  const on = /^on:[ \t]*\n((?:[ \t]*\n|[ \t]+\S.*\n)*)/m.exec(w)?.[1] ?? '';
  assert.deepEqual(
    [...on.matchAll(/^ {2}([a-z_]+):/gm)].map((match) => match[1]),
    ['pull_request', 'workflow_dispatch'],
    'the round trip triggers on a PR and on dispatch only',
  );
  assert.deepEqual(
    [...on.matchAll(/^ {6}- "([^"]+)"[ \t]*$/gm)].map((match) => match[1]),
    ['scripts/pg-backup/**', PG_BACKUP_ROUNDTRIP],
    'the round trip runs on a PR touching scripts/pg-backup or this workflow',
  );
  assert.doesNotMatch(w, /^\s+(?:schedule|push):/m, 'the round trip has no schedule and no push trigger');
  assert.doesNotMatch(on, /^ {4}inputs:/m, 'the round trip takes no dispatch input');

  const permissions = pgPermissionBlocks(w);
  assert.ok(permissions.some((block) => block.indent === 0), 'the round trip declares top-level permissions');
  for (const block of permissions) {
    assert.equal(block.inline, '', 'a permissions block may not be inline (write-all, {})');
    assert.deepEqual(block.body, ['contents: read'], 'every permissions block is exactly contents: read');
  }
  assert.match(
    w,
    /^concurrency:\n {2}group: pg-backup-roundtrip-\$\{\{ github\.ref \}\}\n {2}cancel-in-progress: true\n/m,
  );
  assert.doesNotMatch(w, /\bsecrets\./, 'the round trip must not receive a secret');
  assert.doesNotMatch(w, /github\.token/, 'the round trip must not reach the GitHub token');

  const job = jobBlock(w, 'roundtrip');
  assert.match(job, /^ {4}name: pg-backup · synthetic dump\/restore round trip$/m);
  assert.match(job, /^ {4}runs-on: depot-ubuntu-24\.04-4$/m);
  assert.match(job, /^ {4}timeout-minutes: 15$/m);
  assert.deepEqual(
    [...w.slice(w.search(/^jobs:/m)).matchAll(/^ {2}([a-zA-Z0-9_-]+):\s*$/gm)].map((match) => match[1]),
    ['roundtrip'],
    'the round trip is one job',
  );

  // Only the two pinned actions run, each once: checkout keeps no token and
  // setup-node restores no cache.
  const uses = [...w.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map((match) => match[1]);
  assert.deepEqual(uses, [
    'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
    'actions/setup-node@820762786026740c76f36085b0efc47a31fe5020',
  ]);
  const steps = w.slice(w.search(/^jobs:/m)).split(/^ {6}- /m).slice(1);
  const checkout = steps.find((step) => /^\s*uses:\s*actions\/checkout@/m.test(step));
  assert.match(checkout, /^\s+persist-credentials:\s*false\s*$/m, 'checkout must not persist credentials');
  const setupNode = steps.find((step) => /^\s*uses:\s*actions\/setup-node@/m.test(step));
  assert.match(setupNode, /^\s+node-version:\s*"26\.5\.1"\s*$/m);
  assert.match(setupNode, /^\s+package-manager-cache:\s*false\s*$/m);
  assert.doesNotMatch(setupNode, /^\s+cache(?:-dependency-path)?:/m, 'setup-node must not restore a cache');
  assert.doesNotMatch(w, /^\s*-\s*\{/m, 'flow-style steps would hide uses: from these checks');
  assert.doesNotMatch(w, /["']uses["']\s*:/, 'quoted uses: keys would hide actions from these checks');
  assert.doesNotMatch(w, /upload-artifact|actions\/cache/, 'no artifact or cache may carry round-trip data');
  assert.doesNotMatch(w, /\bnpm\s+(?:ci|install|i|run|exec)\b|\bnpx\b/, 'the round trip installs and runs nothing from npm');

  // One image, pinned by digest, and it is the shared PG18_IMAGE.
  assert.match(PG18_IMAGE, /^postgres:18\.\d+@sha256:[0-9a-f]{64}$/);
  assert.match(job, new RegExp(`^ {4}env:\\n(?:[ \\t]*\\n)*? {6}PG_IMAGE: "${escapeRegExp(PG18_IMAGE)}"$`, 'm'));
  const images = [...w.matchAll(/\bpostgres:[^\s"']+/g)].map((match) => match[0]);
  assert.deepEqual(images, [PG18_IMAGE], 'the round trip names exactly one postgres image, PG18_IMAGE');

  // S6a: the producer runs from scripts/pg-backup/Dockerfile, built on this
  // runner under a run-scoped local tag. It is never pushed, so no login,
  // registry, cache export or bake applies, and the job stays secret-free.
  assert.match(
    job,
    /^ {6}PRODUCER_IMAGE: pgrt-producer:depot-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}$/m,
    'the producer image is a run-scoped local tag in the job env',
  );
  assert.match(
    w,
    /- name: Build the producer image\n\s+run: docker build --file scripts\/pg-backup\/Dockerfile --tag "\$PRODUCER_IMAGE" \.\n/,
  );
  assert.equal([...w.matchAll(/\bdocker build\b/g)].length, 1, 'one image build');
  assert.doesNotMatch(
    w,
    /docker (?:push|login|tag|save)\b|buildx|--push\b|--output\b|--cache-(?:to|from)\b|imagetools|depot (?:build|bake)/,
    'the producer image never leaves the runner',
  );

  // The hidden-code scan runs before the image pull, the build and the round
  // trip: the build executes the Dockerfile's RUN steps.
  const scan = w.indexOf('run: node scripts/check-hidden-code.mjs');
  const pull = w.indexOf('docker pull --quiet "$PG_IMAGE"');
  const build = w.indexOf('docker build --file scripts/pg-backup/Dockerfile');
  const roundTrip = w.indexOf('bash scripts/pg-backup/synthetic-roundtrip.sh');
  assert.ok(scan > w.indexOf('actions/setup-node@'), 'the hidden-code scan follows setup-node');
  assert.ok(pull > scan, 'the hidden-code scan precedes the image pull');
  assert.ok(build > pull, 'the base image is pulled by digest before the build');
  assert.ok(roundTrip > build, 'the producer image is built before the round trip');
  assert.match(w, /- name: Hidden code \(before anything executes\)\n\s+run: node scripts\/check-hidden-code\.mjs\n/);
  assert.match(w, /^\s+PGRT_RUN_ID: depot-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}$/m);
  assert.match(w, /PGRT_SUMMARY_FILE="\$GITHUB_STEP_SUMMARY" bash scripts\/pg-backup\/synthetic-roundtrip\.sh/);
  assert.doesNotMatch(w, /--publish\b|\s-p\s|--network[= ]host|--net[= ]host/, 'the workflow publishes no port');

  // Cleanup always runs, and takes the anonymous PGDATA volumes and the
  // round-trip networks with the containers.
  const cleanup = steps.find((step) => step.includes('docker rm --force --volumes'));
  assert.ok(cleanup, 'the round trip must remove its containers');
  assert.match(cleanup, /^\s+if: always\(\)$/m);
  assert.match(
    cleanup,
    /docker ps -aq --filter name=\^pgrt- \| xargs --no-run-if-empty docker rm --force --volumes/,
  );
  assert.match(
    cleanup,
    /docker network ls -q --filter name=\^pgrt- \| xargs --no-run-if-empty docker network rm/,
  );

  // Expressions reach shells through env, never interpolated into a script.
  for (const line of w.split('\n').filter((l) => l.includes('${{'))) {
    assert.match(
      line,
      /^\s*(?:-\s+)?(?:[A-Z][A-Z0-9_]*|name|group):\s/,
      `a workflow expression may only feed env, a name or a group: ${line.trim()}`,
    );
  }
});

test('the pg restore drill is dispatch-only, main-only and networkless until S7 enables it (#3023)', () => {
  const raw = read(PG_RESTORE_DRILL);
  const w = stripComments(raw);
  assert.match(w, /^name: PG Restore Drill$/m);
  const on = /^on:\n((?: {2,}.*\n|\n)+)/m.exec(w);
  assert.ok(on, 'the drill must declare its triggers');
  assert.deepEqual(
    [...on[1].matchAll(/^ {2}([a-z_]+):/gm)].map((match) => match[1]),
    ['workflow_dispatch'],
    'workflow_dispatch must be the only trigger',
  );
  // S7's enabling PR adds the weekly schedule after the first exact-key PASS
  // is ledgered, and flips this assertion with it.
  assert.doesNotMatch(w, /^\s*schedule:/m, 'the drill has no schedule until the first restore-drill PASS is ledgered');
  assert.doesNotMatch(w, /push:|pull_request:/, 'the drill is never a push or PR job');
  assert.deepEqual([...on[1].matchAll(/^ {6}([a-z_]+):/gm)].map((match) => match[1]), ['archive_key']);
  assert.match(on[1], /^ {6}archive_key:\n(?: {8}.*\n)*? {8}required: false\n/m, 'archive_key is optional');
  assert.match(on[1], /^ {8}type: string$/m);

  assert.match(w, /^permissions:\n {2}contents: read\n(?!\s{2}\S)/m);
  for (const block of pgPermissionBlocks(w)) {
    assert.deepEqual(block.body, ['contents: read'], 'every permissions block is exactly contents: read');
  }
  assert.doesNotMatch(w, /:\s*write\b/, 'the drill needs no write permission');
  assert.match(w, /^concurrency:\n {2}group: pg-restore-drill\n {2}cancel-in-progress: false\n/m);
  for (const line of [
    '  PG_BACKUP_LABEL: gogocash-prod',
    '  MAX_DUMP_AGE_HOURS: "36"',
    '  AWS_DEFAULT_REGION: auto',
    '  AWS_REQUEST_CHECKSUM_CALCULATION: when_required',
    '  AWS_RESPONSE_CHECKSUM_VALIDATION: when_required',
  ]) {
    assert.match(w, new RegExp(`^${escapeRegExp(line)}$`, 'm'), `the drill env must set ${line.trim()}`);
  }

  const job = jobBlock(w, 'restore-drill');
  assert.match(job, /^ {4}if: github\.ref == 'refs\/heads\/main'$/m);
  assert.match(job, /^ {4}runs-on: depot-ubuntu-24\.04-4$/m);
  assert.match(job, /^ {4}timeout-minutes: \d+$/m);
  assert.match(job, new RegExp(`^ {6}PG_IMAGE: "${escapeRegExp(PG18_IMAGE)}"$`, 'm'));
  assert.deepEqual(
    [...w.matchAll(/\bpostgres:[^\s"']+/g)].map((match) => match[0]),
    [PG18_IMAGE],
    'the drill names exactly one postgres image, PG18_IMAGE',
  );
  assert.doesNotMatch(w, /\bnpm\s+(?:ci|install|i|run|exec)\b|\bnpx\b/, 'the drill installs nothing from npm');
  assert.doesNotMatch(w, /upload-artifact|actions\/cache/, 'no artifact or cache may carry a production dump');

  // Every step is named, in this order, so the step contracts can find them.
  assert.ok(
    raw.split('\n').every((line) => !/^ {6}- (?!name: )/.test(line)),
    'every drill step must be named',
  );
  const steps = workflowSteps(raw);
  assert.deepEqual(steps.map((step) => step.name), PG_DRILL_STEPS);
  const step = (name) => steps.find((s) => s.name === name).text;
  const script = (name) => censusStepScript(raw, name);

  // Checkout, setup-node and the hidden-code scan all run before the fetch.
  const checkout = stripComments(step('Check out the immutable main SHA'));
  assert.match(checkout, /uses: actions\/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1\s*\n\s+with:\n\s+ref: \$\{\{ github\.sha \}\}\n\s+persist-credentials: false\n/);
  const setupNode = stripComments(step('Set up Node'));
  assert.match(setupNode, /uses: actions\/setup-node@820762786026740c76f36085b0efc47a31fe5020/);
  assert.match(setupNode, /^\s+node-version: "26\.5\.1"$/m);
  assert.match(setupNode, /^\s+package-manager-cache: false$/m);
  assert.match(step('Hidden code (before anything executes)'), /^\s+run: node scripts\/check-hidden-code\.mjs$/m);

  // The throwaway server has no network at all, a per-run masked password
  // that never reaches a command line, and read-only mounts.
  const start = foldContinuations(script('Start a networkless throwaway Postgres 18'));
  assert.match(start, /^set -euo pipefail$/m);
  assert.match(start, /container="pgdrill-\$\{GITHUB_RUN_ID\}-\$\{GITHUB_RUN_ATTEMPT\}"/);
  assert.match(start, /password="\$\(openssl rand -hex 32\)"/);
  assert.match(start, /echo "::add-mask::\$password"/);
  assert.ok(
    start.indexOf('::add-mask::$password') < start.indexOf('docker run'),
    'the password is masked before the container starts',
  );
  assert.match(start, /POSTGRES_PASSWORD="\$password" docker run --detach /);
  assert.match(start, / --env POSTGRES_PASSWORD /, 'the password reaches docker from the environment');
  assert.doesNotMatch(start, /--env "?POSTGRES_PASSWORD=/, 'the password must not be a command-line argument');
  assert.match(start, / --network none /);
  assert.doesNotMatch(raw, /--publish\b|\s-p\s+\d|--network[= ]host|--net[= ]host/, 'nothing is published or host-networked');
  assert.match(start, /--volume "\$RUNNER_TEMP\/pgdrill:\/work:ro"/);
  assert.match(start, /--volume "\$GITHUB_WORKSPACE\/scripts\/pg-backup:\/pgb:ro"/);
  assert.match(start, /"\$PG_IMAGE"/);
  assert.match(start, /docker exec "\$container" pg_isready /);
  assert.match(start, /printf 'PGDRILL_CONTAINER=%s\\n' "\$container" >> "\$GITHUB_ENV"/);

  // The fetch selects, bounds and downloads; it has the id the ping gates on.
  const fetchStep = step('Select and download the dump, checksum and manifest');
  assert.match(fetchStep, /^\s+id: fetch$/m);
  const fetch = foldContinuations(script('Select and download the dump, checksum and manifest'));
  assert.match(
    fetch,
    /--query 'sort_by\(Contents\[\?ends_with\(Key, `\.dump`\)\] \|\| `\[\]`, &LastModified\)\[-1\]\.Key' --output json/,
    'the listing must be JSON: with text output the CLI applies --query per page',
  );
  assert.match(fetch, /MAX_DUMP_AGE_HOURS \* 3600/);
  assert.match(fetch, /aws s3api head-object /);
  assert.match(fetch, /"\$dump_size" -lt 1024/);
  assert.match(fetch, /^umask 077$/m);
  for (const [suffix, file] of [
    ['', 'backup.dump'],
    ['.sha256', 'backup.dump.sha256'],
    ['.manifest.json', 'backup.dump.manifest.json'],
  ]) {
    assert.ok(
      fetch.includes(`aws s3 cp "s3://\${R2_BUCKET}/\${dump_key}${suffix}" "$work/${file}" `),
      `the fetch downloads ${file}`,
    );
  }
  assert.match(fetch, /work="\$RUNNER_TEMP\/pgdrill"/);
  assert.ok(fetch.indexOf('umask 077') < fetch.indexOf('aws s3 cp'), 'umask 077 precedes every download');

  // The verifier runs inside the networkless container, over its socket.
  const verifyStep = step('Restore and verify inside the networkless container');
  assert.match(verifyStep, /^\s+id: verify$/m);
  const verify = foldContinuations(script('Restore and verify inside the networkless container'));
  assert.ok(
    verify.includes(
      'docker exec --env PGHOST=/var/run/postgresql --env PGUSER=postgres "$PGDRILL_CONTAINER" bash /pgb/pg-restore-verify.sh --dump /work/backup.dump --sha256 /work/backup.dump.sha256 --manifest /work/backup.dump.manifest.json --target-db restore_verify --require-rows --summary /tmp/s',
    ),
    'the drill must run pg-restore-verify.sh with the exact verify flags',
  );
  assert.doesNotMatch(raw, /PG_RESTORE_VERIFY_SHOW_ERRORS/, 'pg_restore error text can carry row values');

  // The dead-man pings only for a successful newest-dump run, and fails
  // closed without its URL.
  const ping = step('Ping the restore-drill dead-man monitor');
  assert.match(ping, /^\s+if: steps\.fetch\.outputs\.path == 'newest'$/m);
  assert.match(script('Ping the restore-drill dead-man monitor'), /curl -fsS --max-time 20 "\$DEADMAN_URL"/);

  const summary = step('Drill summary (value-free)');
  assert.match(summary, /^\s+if: always\(\)$/m);
  assert.match(script('Drill summary (value-free)'), />> "\$GITHUB_STEP_SUMMARY"/);

  const cleanupStep = step('Remove the dump, the sidecars and the throwaway container');
  assert.match(cleanupStep, /^\s+if: always\(\)$/m);
  const cleanup = script('Remove the dump, the sidecars and the throwaway container');
  assert.match(cleanup, /shred -u "\$work\/backup\.dump"/);
  assert.match(cleanup, /rm -f "\$work\/backup\.dump\.sha256" "\$work\/backup\.dump\.manifest\.json"/);
  assert.match(cleanup, /docker rm --force --volumes "\$PGDRILL_CONTAINER"/);

  // Inputs and every other expression reach scripts through env only.
  for (const s of steps) {
    if (!s.text.includes('        run: |')) continue;
    const run = censusStepScript(raw, s.name);
    assert.doesNotMatch(run, /\$\{\{/, `${s.name} interpolates an expression inside run`);
  }
  assert.doesNotMatch(raw, /\$\{\{\s*github\.event\./, 'the drill reads no github.event field');
});

test('the pg restore drill hands each secret only to the steps that need it (#3023)', () => {
  const raw = read(PG_RESTORE_DRILL);
  const beforeSteps = raw.slice(0, raw.indexOf('\n    steps:'));
  assert.doesNotMatch(beforeSteps, /secrets\./, 'no workflow- or job-level secret');
  const steps = workflowSteps(raw);
  const secretsOf = (text) => [...new Set([...text.matchAll(/secrets\.([A-Za-z0-9_]+)/g)].map((m) => m[1]))];
  assert.deepEqual(
    secretsOf(raw).sort(),
    [...PG_DRILL_R2_SECRETS, PG_DRILL_DEADMAN_SECRET].sort(),
    'the drill uses only the read-only PG_BACKUP_R2_* token and its own dead-man URL',
  );
  for (const name of PG_DRILL_R2_SECRETS) {
    assert.deepEqual(
      steps.filter((s) => s.text.includes(`secrets.${name}`)).map((s) => s.name),
      [PG_DRILL_STEPS[0], 'Select and download the dump, checksum and manifest'],
      `${name} reaches only the guard and the fetch`,
    );
  }
  assert.deepEqual(
    steps.filter((s) => s.text.includes(`secrets.${PG_DRILL_DEADMAN_SECRET}`)).map((s) => s.name),
    [PG_DRILL_STEPS[0], 'Ping the restore-drill dead-man monitor'],
    'the dead-man URL reaches only the guard and the ping',
  );
  // The fetch hands the read-only key to the AWS CLI under its own names.
  const fetch = steps.find((s) => s.name === 'Select and download the dump, checksum and manifest').text;
  assert.match(fetch, /AWS_ACCESS_KEY_ID: \$\{\{ secrets\.PG_BACKUP_R2_ACCESS_KEY_ID \}\}/);
  assert.match(fetch, /AWS_SECRET_ACCESS_KEY: \$\{\{ secrets\.PG_BACKUP_R2_SECRET_ACCESS_KEY \}\}/);
  for (const s of steps) {
    assert.match(
      s.text.split('\n').filter((line) => line.includes('${{')).join('\n') || 'none',
      /^(?:none|(?:\s+(?:[A-Z][A-Z0-9_]*|if|ref|name): .*\n?)+)$/,
      `${s.name} may use expressions only in env, if or ref lines`,
    );
  }
});

test('the pg restore drill guard accepts only exact dump keys from main and fails closed on missing secrets', () => {
  const guard = PG_DRILL_STEPS[0];
  const deadman = { DEADMAN_URL: 'https://deadman.invalid/ping' };
  const ok = (env) => {
    const { root, result } = runPgDrillStep(guard, env);
    rmSync(root, { recursive: true, force: true });
    return result;
  };
  // An exact key needs no dead-man URL: it never pings. The newest path does.
  assert.equal(ok({ ...pgDrillR2Env, REQUESTED_ARCHIVE_KEY: PG_DUMP_KEY }).status, 0);
  assert.equal(ok({ ...pgDrillR2Env, ...deadman }).status, 0);
  const newestWithoutDeadman = ok({ ...pgDrillR2Env });
  assert.notEqual(newestWithoutDeadman.status, 0);
  assert.match(newestWithoutDeadman.stdout, /PG_RESTORE_DRILL_DEADMAN_URL/);
  for (const name of Object.keys(pgDrillR2Env)) {
    const result = ok({ ...pgDrillR2Env, ...deadman, [name]: '' });
    assert.notEqual(result.status, 0, `a missing ${name} must fail the guard`);
    assert.match(result.stdout, new RegExp(name));
  }
  const fromBranch = ok({ ...pgDrillR2Env, ...deadman, GITHUB_REF: 'refs/heads/feature' });
  assert.notEqual(fromBranch.status, 0, 'the guard refuses any ref but main');
  for (const key of [
    'pg/other-prod-2026-10-03T180000Z.dump',
    'pg/.incoming/gogocash-prod-2026-10-03T180000Z.dump',
    `${PG_DUMP_KEY}.sha256`,
    `${PG_DUMP_KEY}.manifest.json`,
    'pg/gogocash-prod-2026-10-03T18000Z.dump',
    'pg/gogocash-prod-2026-10-03 180000Z.dump',
    `${PG_DUMP_KEY}\nmongo/x.archive.gz`,
    `mongo/x\n${PG_DUMP_KEY}`,
    ` ${PG_DUMP_KEY}`,
    `pg/../${PG_DUMP_KEY}`,
    `s3://bucket/${PG_DUMP_KEY}`,
    'pg/gogocash-prod-2026-10-03T180000Zxdump',
  ]) {
    const result = ok({ ...pgDrillR2Env, ...deadman, REQUESTED_ARCHIVE_KEY: key });
    assert.notEqual(result.status, 0, `the guard must reject ${JSON.stringify(key)}`);
    assert.ok(!result.stdout.includes(key) && !result.stderr.includes(key), 'the guard never echoes the input');
  }
});

// The fake aws answers list/head/cp from FAKE_* env and logs every call; the
// fake date handles only the two GNU forms the fetch uses.
const PG_FAKE_AWS = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_AWS_LOG, JSON.stringify(args) + '\\n');
const flag = (name) => args[args.indexOf(name) + 1];
if (args[0] === 's3api' && args[1] === 'list-objects-v2') {
  // JSON output: the full result, then the query (a key string, or null).
  const key = process.env.FAKE_NEWEST_KEY;
  process.stdout.write(JSON.stringify(key && key !== 'None' ? key : null) + '\\n');
} else if (args[0] === 's3api' && args[1] === 'head-object') {
  process.stdout.write(process.env.FAKE_SIZE + '\\t' + process.env.FAKE_MODIFIED + '\\n');
} else if (args[0] === 's3' && args[1] === 'cp') {
  const body = args[2].endsWith('.dump') ? Buffer.alloc(Number(process.env.FAKE_DOWNLOAD_SIZE || process.env.FAKE_SIZE), 7) : 'sidecar\\n';
  fs.writeFileSync(args[3], body);
} else {
  process.exit(9);
}
`;
const PG_FAKE_DATE = `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.join(' ') === '-u +%s') process.stdout.write(Math.floor(Number(process.env.FAKE_NOW_MS) / 1000) + '\\n');
else if (args[0] === '-u' && args[1] === '-d' && args[3] === '+%s') process.stdout.write(Math.floor(Date.parse(args[2]) / 1000) + '\\n');
else process.exit(9);
`;

test('the pg restore drill fetch picks a fresh newest dump or an exact key, bounds its size and stays private', () => {
  const step = 'Select and download the dump, checksum and manifest';
  const now = Date.parse('2026-10-04T06:00:00Z');
  const fetch = (env) => {
    const run = runPgDrillStep(
      step,
      { ...pgDrillR2Env, FAKE_NOW_MS: String(now), FAKE_SIZE: '4096', FAKE_MODIFIED: '2026-10-03T18:05:00+00:00', ...env },
      { aws: PG_FAKE_AWS, date: PG_FAKE_DATE },
    );
    return run;
  };
  const withLog = (env) => {
    const root = mkdtempSync(join(tmpdir(), 'pg-drill-aws-log-'));
    const log = join(root, 'aws.log');
    writeFileSync(log, '');
    const run = fetch({ FAKE_AWS_LOG: log, ...env });
    const calls = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    rmSync(root, { recursive: true, force: true });
    return { ...run, calls };
  };

  // Newest path: listed, 12 h old, downloaded privately, path=newest.
  const newest = withLog({ FAKE_NEWEST_KEY: PG_DUMP_KEY });
  try {
    assert.equal(newest.result.status, 0, newest.result.stdout + newest.result.stderr);
    assert.match(newest.output, /^path=newest$/m);
    assert.match(newest.output, new RegExp(`^dump_key=${escapeRegExp(PG_DUMP_KEY)}$`, 'm'));
    assert.match(newest.output, /^dump_size=4096$/m);
    assert.match(newest.output, /^dump_sha256=[0-9a-f]{64}$/m);
    const list = newest.calls.find((args) => args[1] === 'list-objects-v2');
    assert.equal(list[list.indexOf('--prefix') + 1], 'pg/gogocash-prod-');
    assert.deepEqual(
      newest.calls.filter((args) => args[0] === 's3').map((args) => args[2]),
      [`s3://test-bucket/${PG_DUMP_KEY}`, `s3://test-bucket/${PG_DUMP_KEY}.sha256`, `s3://test-bucket/${PG_DUMP_KEY}.manifest.json`],
    );
    for (const file of ['backup.dump', 'backup.dump.sha256', 'backup.dump.manifest.json']) {
      const mode = spawnSync('stat', process.platform === 'darwin' ? ['-f', '%Lp', file] : ['-c', '%a', file], {
        cwd: join(newest.runnerTemp, 'pgdrill'),
        encoding: 'utf8',
      }).stdout.trim();
      assert.equal(mode, '600', `${file} must be private to the runner user`);
    }
    for (const args of newest.calls) {
      assert.ok(args.includes('--endpoint-url') && args[args.indexOf('--endpoint-url') + 1] === 'https://test-account.r2.cloudflarestorage.com');
    }
  } finally {
    rmSync(newest.root, { recursive: true, force: true });
  }

  // Exact path: no listing, and an old dump is allowed (the first S7 proof).
  const exact = withLog({ REQUESTED_ARCHIVE_KEY: PG_DUMP_KEY, FAKE_MODIFIED: '2026-09-20T18:05:00+00:00' });
  try {
    assert.equal(exact.result.status, 0, exact.result.stdout + exact.result.stderr);
    assert.match(exact.output, /^path=exact$/m);
    assert.ok(!exact.calls.some((args) => args[1] === 'list-objects-v2'), 'an exact key is never listed');
  } finally {
    rmSync(exact.root, { recursive: true, force: true });
  }

  for (const [label, env, message] of [
    ['a stale newest dump', { FAKE_NEWEST_KEY: PG_DUMP_KEY, FAKE_MODIFIED: '2026-10-02T17:59:00+00:00' }, /older than 36 hours/],
    ['an empty bucket', { FAKE_NEWEST_KEY: 'None' }, /No pg\/gogocash-prod-\*\.dump/],
    ['a stray newest key', { FAKE_NEWEST_KEY: 'pg/gogocash-prod-manual.dump' }, /not an exact/],
    ['a tiny dump', { FAKE_NEWEST_KEY: PG_DUMP_KEY, FAKE_SIZE: '1023' }, /under 1024 bytes/],
    ['a size that is not a number', { FAKE_NEWEST_KEY: PG_DUMP_KEY, FAKE_SIZE: 'None' }, /no valid size/],
    ['a dump from the future', { FAKE_NEWEST_KEY: PG_DUMP_KEY, FAKE_MODIFIED: '2026-10-04T07:00:00+00:00' }, /in the future/],
    ['a short download', { FAKE_NEWEST_KEY: PG_DUMP_KEY, FAKE_DOWNLOAD_SIZE: '2048' }, /does not match/],
    ['an unsafe exact key', { REQUESTED_ARCHIVE_KEY: `${PG_DUMP_KEY}.sha256` }, /not an exact/],
  ]) {
    const run = withLog(env);
    try {
      assert.notEqual(run.result.status, 0, `${label} must fail the fetch`);
      assert.match(run.result.stdout, message, label);
      assert.doesNotMatch(run.output, /^path=/m, `${label} must not set the path output`);
    } finally {
      rmSync(run.root, { recursive: true, force: true });
    }
  }
});

test('the pg restore drill verify step keeps the verifier exit code and only value-free summary fields', () => {
  const step = 'Restore and verify inside the networkless container';
  const fakeDocker = [
    '#!/bin/sh',
    'case "$*" in',
    '  *pg-restore-verify.sh*) exit "${FAKE_VERIFY_EXIT:-0}" ;;',
    '  *"cat /tmp/s"*) printf "%b" "$FAKE_SUMMARY" ;;',
    '  *) exit 9 ;;',
    'esac',
    '',
  ].join('\n');
  const run = (env) => {
    const result = runPgDrillStep(step, { PGDRILL_CONTAINER: 'pgdrill-1-1', ...env }, { docker: fakeDocker });
    rmSync(result.root, { recursive: true, force: true });
    return result;
  };

  const pass = run({ FAKE_VERIFY_EXIT: '0', FAKE_SUMMARY: 'tables=3\\nrows=1200\\nresult=PASS\\n' });
  assert.equal(pass.result.status, 0);
  assert.deepEqual(pass.output.trim().split('\n'), ['verify_exit=0', 'tables=3', 'rows=1200', 'result=PASS']);

  // A failed compare fails the step with the verifier's own exit code.
  const mismatch = run({ FAKE_VERIFY_EXIT: '6', FAKE_SUMMARY: 'tables=3\\nrows=1200\\nresult=MANIFEST_MISMATCH\\n' });
  assert.equal(mismatch.result.status, 6);
  assert.match(mismatch.output, /^verify_exit=6$/m);
  assert.match(mismatch.output, /^result=MANIFEST_MISMATCH$/m);
  assert.match(mismatch.result.stdout, /pg-restore-verify\.sh exited 6/);

  // Anything outside the three fields and their shapes is dropped.
  const hostile = run({
    FAKE_VERIFY_EXIT: '0',
    FAKE_SUMMARY: 'tables=3 4\\nrows=$(id)\\nresult=pass\\nemail=a@b.example\\nresult=PASS; x\\ntables=12\\n',
  });
  assert.equal(hostile.result.status, 0);
  assert.deepEqual(hostile.output.trim().split('\n'), ['verify_exit=0', 'tables=12']);

  // A missing summary file still records the exit code.
  const none = run({ FAKE_VERIFY_EXIT: '3', FAKE_SUMMARY: '' });
  assert.equal(none.result.status, 3);
  assert.deepEqual(none.output.trim().split('\n'), ['verify_exit=3']);
});

test('the pg restore drill dead-man ping fails closed and calls curl once', () => {
  const step = 'Ping the restore-drill dead-man monitor';
  const fakeCurl = '#!/bin/sh\nprintf "%s\\n" "$@" > "$FAKE_CURL_LOG"\n';
  const root = mkdtempSync(join(tmpdir(), 'pg-drill-curl-'));
  try {
    const log = join(root, 'curl.log');
    const empty = runPgDrillStep(step, { DEADMAN_URL: '', FAKE_CURL_LOG: log }, { curl: fakeCurl });
    rmSync(empty.root, { recursive: true, force: true });
    assert.notEqual(empty.result.status, 0);
    assert.match(empty.result.stdout, /PG_RESTORE_DRILL_DEADMAN_URL is required/);
    assert.equal(existsSync(log), false, 'no ping without a URL');

    const pinged = runPgDrillStep(step, { DEADMAN_URL: 'https://deadman.invalid/ping', FAKE_CURL_LOG: log }, { curl: fakeCurl });
    rmSync(pinged.root, { recursive: true, force: true });
    assert.equal(pinged.result.status, 0);
    assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), ['-fsS', '--max-time', '20', 'https://deadman.invalid/ping']);
    assert.ok(!pinged.result.stdout.includes('deadman.invalid'), 'the ping never prints its URL');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Depot never holds a production database credential or the offsite keys (§2.3, #3023)', () => {
  // Zero-loss plan §2.3: Depot never holds a gogocash-prod credential, so no
  // Depot workflow may name the producer's database or offsite credentials.
  // This pins the credential boundary, not a file name or the producer's
  // placement, which is the founder's S6 decision.
  const workflows = readdirSync(resolve(repoRoot, '.depot/workflows')).filter((f) => /\.ya?ml$/.test(f));
  assert.ok(
    workflows.includes('pg-restore-drill.yml') &&
      workflows.includes('pg-restore-drill-preview.yml') &&
      workflows.includes('pg-backup-roundtrip.yml'),
  );
  for (const file of workflows) {
    const body = read(`.depot/workflows/${file}`);
    for (const name of ['PG_BACKUP_DATABASE_URL', 'PG_BACKUP_DATABASE_PASSWORD', 'PG_BACKUP_OFFSITE_R2_']) {
      assert.ok(!body.includes(name), `${file} must not reference ${name}`);
    }
  }
  for (const drillPath of [PG_RESTORE_DRILL, PG_RESTORE_DRILL_PREVIEW]) {
    const drill = read(drillPath);
    assert.doesNotMatch(drill, /secrets\.R2_/, `${drillPath} must not reuse the app's public-media R2 secrets`);
    assert.doesNotMatch(drill, /postgres(?:ql)?:\/\/[^\s"']*@/, `${drillPath} must not inline a credentialed URI`);
  }
});

test('the pg-backup fake-tool suites run in the delivery suite; the Docker round trip does not (#3023)', () => {
  const manifest = JSON.parse(read('package.json'));
  const files = [
    'scripts/pg-backup/pg-r2-backup.test.mjs',
    'scripts/pg-backup/pg-restore-verify.test.mjs',
    'scripts/pg-backup/roundtrip-harness.test.mjs',
    'scripts/pg-backup/producer-image.test.mjs',
  ];
  assert.equal(manifest.scripts['test:pg-backup'], `node --test ${files.join(' ')}`);
  const suite = manifest.scripts['test:delivery-scripts'];
  for (const file of files) {
    assert.match(suite, new RegExp(`(?:^|\\s)${escapeRegExp(file)}(?:\\s|$)`), `test:delivery-scripts must run ${file}`);
  }
  assert.doesNotMatch(suite, /synthetic-roundtrip/, 'the Docker round trip runs only in pg-backup-roundtrip.yml');
});

test('the workflows README lists both pg-backup workflows and the Depot secret boundary (#3023)', () => {
  const readme = read(DEPOT_WORKFLOWS_README);
  assert.match(
    readme,
    /^\| `pg-backup-roundtrip\.yml` \| PR touching `scripts\/pg-backup\/\*\*` or the workflow \+ manual \| [^|\n]+\| none \|$/m,
    'the workflows README must list the round trip, its trigger and no secrets',
  );
  assert.match(
    readme,
    /^\| `pg-restore-drill\.yml` \| manual \(main only\)[^|\n]*\| [^|\n]+\| read-only `PG_BACKUP_R2_\*` \+ `PG_RESTORE_DRILL_DEADMAN_URL` \(not wired\) \|$/m,
    'the workflows README must list the drill, dispatch-only trigger and unwired secrets',
  );
  assert.match(
    readme,
    /^\| `pg-restore-drill-preview\.yml` \| manual \(main only\); never schedule, push or PR[^|\n]*\| [^|\n]+\| read-only `PG_BACKUP_PREVIEW_R2_\*` \+ `PG_RESTORE_DRILL_PREVIEW_DEADMAN_URL` \(not wired\) \|$/m,
    'the workflows README must list the preview drill as dispatch-only with preview secrets',
  );
  assert.match(readme, /Depot never receives `PG_BACKUP_DATABASE_\*`/);
});

test('the preview pg restore drill is dispatch-only forever, labelled gogocash-preview, and secret-isolated (#3014)', () => {
  const raw = read(PG_RESTORE_DRILL_PREVIEW);
  const w = stripComments(raw);
  assert.match(w, /^name: PG Restore Drill \(preview\)$/m);
  const on = /^on:\n((?: {2,}.*\n|\n)+)/m.exec(w);
  assert.ok(on, 'the preview drill must declare its triggers');
  assert.deepEqual(
    [...on[1].matchAll(/^ {2}([a-z_]+):/gm)].map((match) => match[1]),
    ['workflow_dispatch'],
    'workflow_dispatch must be the only trigger',
  );
  assert.doesNotMatch(w, /^\s*schedule:/m, 'preview drill must never gain a schedule');
  assert.doesNotMatch(w, /push:|pull_request:/, 'preview drill is never a push or PR job');
  assert.match(w, /^concurrency:\n {2}group: pg-restore-drill-preview\n {2}cancel-in-progress: false\n/m);
  assert.match(w, /^ {2}PG_BACKUP_LABEL: gogocash-preview$/m);
  assert.doesNotMatch(w, /PG_BACKUP_LABEL: gogocash-prod/);
  for (const secret of [
    'PG_BACKUP_PREVIEW_R2_ACCOUNT_ID',
    'PG_BACKUP_PREVIEW_R2_ACCESS_KEY_ID',
    'PG_BACKUP_PREVIEW_R2_SECRET_ACCESS_KEY',
    'PG_BACKUP_PREVIEW_R2_BUCKET',
    'PG_RESTORE_DRILL_PREVIEW_DEADMAN_URL',
  ]) {
    assert.match(w, new RegExp(`secrets\\.${secret}`), `preview drill must use ${secret}`);
  }
  assert.doesNotMatch(w, /secrets\.PG_BACKUP_R2_/, 'preview drill must not use production PG_BACKUP_R2_* secrets');
  assert.doesNotMatch(w, /secrets\.PG_RESTORE_DRILL_DEADMAN_URL\b/, 'preview drill must not use the production dead-man');
  const job = jobBlock(w, 'restore-drill');
  assert.match(job, /^ {4}if: github\.ref == 'refs\/heads\/main'$/m);
  assert.match(job, new RegExp(`^ {6}PG_IMAGE: "${escapeRegExp(PG18_IMAGE)}"$`, 'm'));
  assert.match(raw, /Dispatch-only forever/);
  assert.match(raw, /Agents never dispatch/);
});

test('backup dead-man ownership and restore proof stay explicit', () => {
  const drill = stripComments(read(DRILL));
  assert.equal(exists(BACKUP), false, 'backup production must remain Railway-owned');
  assert.match(drill, /MAX_ARCHIVE_AGE_HOURS/);
  assert.match(drill, /mongo:8\.3\.7/);
  assert.match(drill, /RESTORE_DRILL_DEADMAN_URL/);
  for (const collection of ['users', 'conversions', 'usermycashbacks', 'points', 'offers', 'withdraws']) {
    assert.match(drill, new RegExp(`${collection}:`));
  }
});

test('legacy MyCashback data stays backed up but is never refreshed into beta', () => {
  const sync = stripComments(read(SELECTIVE_BETA_SYNC));
  const syncCollections = /SYNC_COLLECTIONS=\(\s*([\s\S]*?)\s*\)/.exec(
    sync,
  )?.[1];

  assert.ok(
    syncCollections,
    'selective beta sync must keep an explicit collection allowlist',
  );
  assert.doesNotMatch(
    syncCollections,
    /(^|\s)usermycashbacks(\s|$)/,
    'legacy MyCashback rows must not receive new Atlas refreshes',
  );

  const drill = stripComments(read(DRILL));
  assert.match(
    drill,
    /usermycashbacks:/,
    'historical MyCashback rows must remain covered by backup restore proof',
  );
});

test('legacy MyCashback maintenance writers abort before connecting in apply mode', () => {
  for (const file of MYCASHBACK_LINK_WRITERS) {
    const source = read(file);
    const guardIndex = source.indexOf(
      'assertMyCashbackAccountLinkingEnabled();',
    );
    // The connect call carries the script's appName option (#3015 step 2).
    const connectIndex = source.search(/await mongoose\.connect\(\s*mongoUri\b/);

    assert.ok(guardIndex >= 0, `${file} must retain the source-owned write gate`);
    assert.ok(
      connectIndex > guardIndex,
      `${file} must reject apply mode before opening a database connection`,
    );
  }
});

test('docker-bake.hcl exposes cache-warm and deploy groups', () => {
  const bake = stripComments(read(DOCKER_BAKE));
  assert.match(bake, /group\s+"cache-warm"/, 'bake must define cache-warm group');
  assert.match(bake, /group\s+"preview"/, 'bake must define preview deploy group');
  assert.match(bake, /group\s+"production"/, 'bake must define production deploy group');
  assert.match(bake, /ghcr\.io\/mygogocash/, 'deploy targets must tag ghcr.io/mygogocash/*');
});

test('docker-bake.hcl app-web uses backend account data source for hosted export', () => {
  // webExportEnvGuard refuses EXPO_PUBLIC_WEB_BUILD_HOSTED builds unless
  // ACCOUNT_DATA_SOURCE is exactly "backend" (fixtures/api silent-ship bugs).
  const bake = stripComments(read(DOCKER_BAKE));
  assert.match(
    bake,
    /EXPO_PUBLIC_ACCOUNT_DATA_SOURCE\s*=\s*"backend"/,
    'bake must set EXPO_PUBLIC_ACCOUNT_DATA_SOURCE=backend',
  );
  assert.doesNotMatch(
    bake,
    /EXPO_PUBLIC_ACCOUNT_DATA_SOURCE\s*=\s*"api"/,
    'bake must not use the illegal "api" data-source value',
  );
});

test('docker-bake.hcl admin links target the customer app in each lane', () => {
  const bake = stripComments(read(DOCKER_BAKE));
  assert.match(
    bake,
    /target\s+"admin-preview"[\s\S]*?NEXT_PUBLIC_APP_URL\s*=\s*"https:\/\/preview\.gogocash\.co"/,
    'preview admin links must open the preview customer app',
  );
  assert.match(
    bake,
    /target\s+"admin-production"[\s\S]*?NEXT_PUBLIC_APP_URL\s*=\s*"https:\/\/app\.gogocash\.co"/,
    'production admin links must open the canonical production customer app',
  );
  assert.doesNotMatch(
    bake,
    /NEXT_PUBLIC_APP_URL\s*=\s*"https:\/\/(?:admin|admin-preview)\.gogocash\.co"/,
    'admin must never generate customer links back to itself',
  );
});

for (const [name, file] of [['restore-drill', DRILL]]) {
  test(`${name} workflow never inlines a real Mongo credential`, () => {
    const w = read(file);
    assert.match(w, /\$\{\{\s*secrets\./, `${name} must reference repository secrets by name`);
    assert.doesNotMatch(w, /mongodb\+srv:\/\//, `${name} must not inline an Atlas srv URI`);
    assert.doesNotMatch(
      w,
      /mongodb:\/\/[A-Za-z0-9_.-]+:[^$\s"'/]+@/,
      `${name} must not inline a credentialed Mongo URI`,
    );
    assert.match(
      w,
      /mongo_password="\$\(openssl rand -hex 32\)"/,
      `${name} must generate its throwaway Mongo credential per run`,
    );
    assert.match(w, /secrets\.MONGO_BACKUP_R2_/, `${name} must use dedicated MONGO_BACKUP_R2_* secrets`);
    for (const publicName of ['R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_ACCOUNT_ID']) {
      assert.doesNotMatch(
        w,
        new RegExp(`secrets\\.${publicName}\\b`),
        `${name} must not reuse the app's public-media secret secrets.${publicName}`,
      );
    }
  });
}

test('.easignore excludes the generated native projects', () => {
  // eas-cli: "if .easignore exists, .gitignore files are not used"
  // (eas-cli/build/vcs/local.js). It never consults nested .gitignore files, so
  // apps/app/.gitignore's anchored `/ios/` does NOT apply to the build archive.
  // Without these entries a local `eas build -p ios` uploads apps/app/ios
  // (~668 MB, mostly Pods/); EAS then sees a native project, treats the app as
  // bare, and SKIPS prebuild — so config-plugin output silently never reaches
  // the binary. That is a silent wrong-artifact ship, not a loud failure.
  const easignore = read('.easignore');
  const lines = easignore
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));

  for (const entry of ['apps/app/ios/', 'apps/app/android/']) {
    assert.ok(
      lines.includes(entry),
      `.easignore must exclude ${entry} or EAS skips prebuild on local builds`,
    );
  }

  // Anchored, never bare. A bare `ios/` matches at ANY depth and would swallow
  // apps/app/modules/*/ios/*.swift — tracked native sources the build needs.
  // This is the same trap apps/app/.gitignore documents at length.
  for (const bare of ['ios/', 'android/', 'ios', 'android']) {
    assert.ok(
      !lines.includes(bare),
      `.easignore must not carry a bare "${bare}" rule: it would also exclude apps/app/modules/*/${bare.replace(/\/$/, '')}`,
    );
  }
});

test('production config never enables the native admin session', () => {
  // The native admin session is fail-closed in code: `isAdminNativeSessionEnabled`
  // requires ADMIN_NATIVE_SESSION_ENABLED to be exactly 'true' AND a valid
  // ADMIN_NATIVE_SESSION_GENERATION. There is no environment check behind it,
  // because apps/api has no notion of "am I production" at all — so the only thing
  // standing between a native admin build and the production API is those two
  // variables never being set there.
  //
  // That makes their absence a contract worth asserting rather than a habit worth
  // trusting. The failure it catches: somebody adds the pair to the production
  // template while chasing a preview problem, and leaves it in.
  //
  // KEY NAMES ONLY. No value is read, printed, or asserted on.
  const nativeKeys = [
    ...read('.env.railway.production.example').matchAll(
      /^(ADMIN_NATIVE_[A-Z0-9_]*)=/gm,
    ),
  ].map((match) => match[1]);
  assert.deepEqual(
    nativeKeys,
    [],
    'the production env template must declare no ADMIN_NATIVE_* key: setting ' +
      'ADMIN_NATIVE_SESSION_ENABLED=true with a valid generation would let a ' +
      'native admin build sign in against production. Enabling that is a ' +
      'deliberate decision with a security review, not a template edit.',
  );

  const mcpKeys = [
    ...read('.env.railway.production.example').matchAll(
      /^(ADMIN_MCP_[A-Z0-9_]*)=/gm,
    ),
  ].map((match) => match[1]);
  assert.deepEqual(
    mcpKeys,
    [],
    'the production env template must declare no ADMIN_MCP_* key. Preview-only ' +
      'until a security review names production Access + DNS.',
  );

  // The same pair in the DEV template is expected and correct — that is how the
  // preview lane runs. Asserting it survives keeps this test honest: if the dev
  // template lost them, the test above would still pass while the guard had
  // quietly stopped describing anything real.
  assert.match(
    read('apps/api/.env.example'),
    /ADMIN_NATIVE_SESSION_ENABLED=/,
    'apps/api/.env.example should still document the native session switch',
  );
});

test('workers-deploy uploads a Worker version only from a verified main SHA, never moving traffic (migration P1)', () => {
  const body = read(WORKERS_DEPLOY);
  const flow = stripComments(body);

  // Founder dispatch only: no push, PR, schedule or other trigger.
  assert.match(flow, /^on:\n  workflow_dispatch:\n/m);
  for (const trigger of ['push:', 'pull_request', 'schedule:', 'workflow_run', 'repository_dispatch']) {
    assert.ok(!flow.includes(trigger), `workers-deploy must not trigger on ${trigger}`);
  }
  assert.match(flow, /^permissions:\n  contents: read\n/m);
  assert.match(flow, /cancel-in-progress: false/);

  // The four preview targets, each mapped to its config, and nothing else.
  for (const [target, config] of [
    ['gateway-preview', 'infra/cloudflare/gateway/wrangler.preview.jsonc'],
    ['admin-preview', 'apps/admin/wrangler.preview.jsonc'],
    ['admin-synthetic-api-preview', 'apps/admin/synthetic-api/wrangler.preview.jsonc'],
    ['app-web-preview', 'apps/app/edge/wrangler.preview.jsonc'],
  ]) {
    assert.match(flow, new RegExp(`^          - ${target}$`, 'm'), `${target} must be a dispatch option`);
    assert.ok(flow.includes(`${target}) config=${config} ;;`), `${target} must upload ${config}`);
  }
  assert.equal([...flow.matchAll(/^          - [a-z-]+-preview$/gm)].length, 4);

  // verify runs before anything privileged and holds no secret.
  const verifyStart = flow.indexOf('\n  verify:');
  const uploadStart = flow.indexOf('\n  upload:');
  assert.ok(verifyStart > 0 && uploadStart > verifyStart);
  const verify = flow.slice(verifyStart, uploadStart);
  const upload = flow.slice(uploadStart);
  assert.ok(!verify.includes('secrets.'), 'the verify job must hold no secret');
  assert.match(verify, /GITHUB_REF" != "refs\/heads\/main"/);
  assert.match(verify, /\^\[0-9a-f\]\{40\}\$/);
  assert.match(verify, /git rev-list --first-parent refs\/remotes\/origin\/main/);
  assert.match(verify, /node scripts\/check-hidden-code\.mjs --ref "\$DEPLOY_SHA"/);
  assert.match(verify, /node scripts\/check-commit-provenance\.mjs/);
  assert.match(verify, /!commit\.verified/);
  assert.match(upload, /^    needs: verify$/m);
  assert.match(upload, /^    if: github\.ref == 'refs\/heads\/main'$/m);

  // The Cloudflare credential reaches exactly two steps: the guard and the upload.
  assert.equal([...flow.matchAll(/secrets\.CLOUDFLARE_WORKERS_PREVIEW_TOKEN/g)].length, 2);
  assert.equal([...flow.matchAll(/secrets\.CLOUDFLARE_ACCOUNT_ID/g)].length, 2);
  assert.match(upload, /P0 hard gate allows none until H0 step 3 \(G2\) passes/);
  assert.ok(
    upload.indexOf('Require the Cloudflare deploy credential') < upload.indexOf('Check out the SHA'),
    'the credential guard must run before anything is checked out',
  );

  // Upload a version only: never deploy one, never touch routes or Railway.
  assert.match(upload, /node_modules\/\.bin\/wrangler versions upload/);
  assert.match(upload, /--tag "\$DEPLOY_SHA"/);
  assert.doesNotMatch(flow, /wrangler\s+deploy\b/);
  assert.doesNotMatch(flow, /versions\s+deploy\b/);
  assert.doesNotMatch(flow, /--route\b|--routes\b|custom_domain/);
  assert.doesNotMatch(flow, /railway\s/i);

  // A config that would expose the Worker is refused before any build.
  assert.match(upload, /workers_dev must be false/);
  assert.match(upload, /preview_urls must be false/);
  assert.match(upload, /no route may be declared/);
  assert.ok(upload.indexOf('refuse any exposure') < upload.indexOf('Install the locked workspace'));

  // The upload uses the wrangler pinned in apps/admin.
  assert.match(upload, /apps\/admin\/package\.json", "utf8"\)\)\.devDependencies\?\.wrangler/);

  // app-web ships the scanned preview image's bytes: candidate digest == :preview lane digest.
  assert.match(upload, /gogocash-app-web:candidate-preview-\$\{DEPLOY_SHA\}/);
  assert.match(upload, /gogocash-app-web:preview"/);
  assert.match(upload, /"\$candidate_digest" != "\$lane_digest"/);
  assert.match(upload, /docker cp "\$\{container\}:\/usr\/share\/nginx\/html" apps\/app\/dist/);
  assert.equal([...flow.matchAll(/secrets\.GHCR_TOKEN/g)].length, 1);

  // admin builds with the admin-preview bake values only, shape-checked.
  assert.match(upload, /docker buildx bake --print admin-preview/);
  assert.match(upload, /NEXT_PUBLIC_\[A-Z0-9_\]\+\|RAILWAY_GIT_COMMIT_SHA/);
  assert.match(upload, /npm run cloudflare:build -w gogocash-admin/);

  assert.match(read(DEPOT_WORKFLOWS_README), /\| `workers-deploy\.yml` \| manual \(main only\)/);
});

test('the admin Cloudflare preview safety tests run in the admin job and pre-push (P1 delivery)', () => {
  // Twelve safety tests guard the preview Worker that fronts the real preview
  // API: exposure off, no dev-secret fallback, client-IP pinning, BFF
  // isolation, the 32 MiB upload cap. vitest includes only src/**, and the
  // admin job and pre-push ran typecheck, lint and coverage alone, so until
  // this pin the file ran in no job.
  const scripts = JSON.parse(read('apps/admin/package.json')).scripts;
  assert.equal(scripts['test:cloudflare-preview'], 'node --test scripts/cloudflare-preview.test.mjs');

  const coverage = 'npm run test:coverage -w gogocash-admin';
  const preview = 'npm run test:cloudflare-preview -w gogocash-admin';
  const admin = jobBlock(read(CI), 'admin');
  assert.ok(admin.includes(preview), 'the ci.yml admin job must run test:cloudflare-preview');
  assert.ok(admin.indexOf(preview) > admin.indexOf(coverage), 'the preview tests run after the admin coverage step');

  const prePush = stripComments(read(PRE_PUSH));
  const adminStart = prePush.indexOf('if [ "$ADMIN" = 1 ]; then');
  assert.notEqual(adminStart, -1, 'pre-push must have an ADMIN block');
  const adminBlock = prePush.slice(adminStart, prePush.indexOf('\nfi\n', adminStart));
  const testsAt = adminBlock.indexOf("run 'admin · tests'");
  const previewAt = adminBlock.indexOf("run 'admin · cloudflare preview' npm run test:cloudflare-preview -w gogocash-admin");
  assert.notEqual(previewAt, -1, 'the pre-push ADMIN block must run the Cloudflare preview tests');
  assert.ok(previewAt > testsAt, 'the pre-push preview tests run after the admin tests');

  // Every admin file, the test file included, reaches the admin job and the
  // ADMIN block: both are scoped to apps/admin/ and nothing narrower.
  assert.ok(
    pathsFilterEntries('admin').some((glob) => pathFilterMatches(glob, 'apps/admin/scripts/cloudflare-preview.test.mjs')),
    "ci.yml's admin filter must match the preview test file",
  );
  assert.ok(
    prePush.includes("touched '^apps/admin/' && ADMIN=1"),
    'pre-push must set ADMIN=1 when apps/admin changes',
  );
});

// The W1-direct Nest sources, derived from the committed golden fixtures. Each
// fixture's op maps (route manifest) to one controller class, declared in
// exactly one controller file. The files are those controllers, their
// directories (apps/api/src/admin is skipped: its 349 files are not all W1,
// and admin.controller.ts is listed on its own), the packages filter's apps/api
// entries except the generic controller glob, and the booted entry points.
const goldenW1Inputs = () => {
  const git = (spec) => {
    const listed = spawnSync('git', ['ls-files', '-z', '--', spec], { cwd: repoRoot, encoding: 'utf8' });
    assert.equal(listed.status, 0, `git ls-files ${spec}: ${listed.stderr}`);
    return listed.stdout.split('\0').filter(Boolean);
  };
  const manifest = JSON.parse(read('packages/api-contract/route-manifest.json'));
  const sources = new Map(git('apps/api/src/*.controller.ts').map((file) => [file, read(file)]));
  const classes = new Set();
  for (const fixture of git('apps/*/test/golden/*.golden.json')) {
    const { op } = JSON.parse(read(fixture));
    const routes = manifest.routes.filter((route) => route.op === op);
    assert.ok(routes.length > 0, `${fixture}: op ${op} is not in the route manifest`);
    for (const route of routes) classes.add(route.controller);
  }
  const controllerFiles = new Set();
  for (const name of classes) {
    const declaring = [...sources]
      .filter(([, text]) => new RegExp(`\\bclass ${name}\\b`).test(text))
      .map(([file]) => file);
    assert.equal(declaring.length, 1, `class ${name} must be declared in exactly one controller file, found ${declaring.length}`);
    controllerFiles.add(declaring[0]);
  }
  const files = new Set(controllerFiles);
  for (const controller of controllerFiles) {
    const directory = controller.slice(0, controller.lastIndexOf('/') + 1);
    if (directory === 'apps/api/src/admin/') continue;
    for (const file of git(`${directory}*`)) files.add(file);
  }
  const packagesApi = pathsFilterEntries('packages').filter((glob) => glob.startsWith('apps/api/'));
  for (const file of git('apps/api/*')) {
    if (pathFilterMatches('apps/api/src/**/*.controller.ts', file)) continue;
    if (packagesApi.some((glob) => pathFilterMatches(glob, file))) files.add(file);
  }
  for (const file of ['apps/api/src/main.ts', 'apps/api/src/app.module.ts', 'apps/api/scripts/register-swc-runtime.cjs']) {
    files.add(file);
  }
  return { controllerFiles: [...controllerFiles].sort(), files: [...files].sort() };
};

test('api-golden re-records every committed golden suite against Nest on W1-direct changes, from a loopback mongod 8.0.28 in the pinned image (approved program §5)', () => {
  const raw = read(API_GOLDEN);
  const w = stripComments(raw);

  // Triggers: a pull request and a manual run only, never push or a schedule.
  const lines = w.split('\n');
  const onAt = lines.indexOf('on:');
  assert.notEqual(onAt, -1, 'api-golden.yml must declare on:');
  const onKeys = [];
  for (const line of lines.slice(onAt + 1)) {
    if (/^\S/.test(line)) break;
    const key = /^ {2}([a-z_]+):\s*$/.exec(line);
    if (key) onKeys.push(key[1]);
  }
  assert.deepEqual(onKeys, ['pull_request', 'workflow_dispatch'], 'api-golden.yml runs on pull_request and manual dispatch only');
  const prPaths = workflowTriggerPaths(raw, 'pull_request');
  for (const base of ['.depot/workflows/api-golden.yml', 'packages/api-contract-golden/**', 'apps/*/test/golden/**', 'docker-compose.e2e.yml']) {
    assert.ok(prPaths.includes(base), `pull_request paths must include ${base}`);
  }
  const goldenFiles = spawnSync('git', ['ls-files', '-z', '--', '*.suite.ts', '*.golden.json'], { cwd: repoRoot, encoding: 'utf8' })
    .stdout.split('\0')
    .filter(Boolean);
  assert.ok(goldenFiles.length > 0, 'the repository has committed golden suites');
  assert.deepEqual(
    goldenFiles.filter((file) => !prPaths.some((glob) => pathFilterMatches(glob, file))),
    [],
    'every committed suite and fixture must trigger api-golden.yml',
  );

  // Derived W1-direct coverage: every file a W1 op's Nest code reads must trigger the workflow.
  const { controllerFiles, files } = goldenW1Inputs();
  const gaps = (paths) => files.filter((file) => !paths.some((glob) => pathFilterMatches(glob, file)));
  assert.deepEqual(gaps(prPaths), [], 'every W1-direct Nest source must trigger api-golden.yml');
  assert.ok(
    gaps(prPaths.filter((glob) => glob !== 'apps/api/src/countries/**')).includes('apps/api/src/countries/countries.controller.ts'),
    'dropping a trigger must show a gap, or the derived check is vacuous',
  );
  assert.deepEqual(
    gaps(prPaths.filter((glob) => glob !== 'apps/api/src/admin/admin.controller.ts')),
    ['apps/api/src/admin/admin.controller.ts'],
    'dropping the admin controller trigger must show exactly that gap',
  );
  assert.ok(controllerFiles.length >= 10, `the golden fixtures cover 10 W1 controllers, found ${controllerFiles.length}`);
  // Pending F1 (the recurring-minutes decision): none of the broad surfaces yet.
  for (const broad of ['apps/api/src/**', 'apps/api/src/admin/**', 'apps/api/src/**/*.controller.ts', 'apps/api/package.json', 'package-lock.json']) {
    assert.ok(!prPaths.includes(broad), `${broad} waits on founder decision F1`);
  }
  // The pin's own inputs re-run the workflow, as the walk tests at :7384-7400 require.
  const workflowsFilter = pathsFilterEntries('workflows');
  const workflowsTriggers = prePushFlagTriggers('CI_WORKFLOWS');
  for (const path of ['packages/api-contract/route-manifest.json', ...controllerFiles]) {
    assert.ok(workflowsFilter.some((glob) => pathFilterMatches(glob, path)), `ci.yml's workflows filter must match ${path}`);
    assert.ok(workflowsTriggers.some((trigger) => trigger.test(path)), `pre-push must set CI_WORKFLOWS=1 when ${path} changes`);
  }

  // The step helpers take the raw workflow: they end a script at the next comment line, which stripComments would blank to whitespace.
  // Read-only: one permissions block, exactly contents: read, and no secret.
  const blocks = permissionBlocksOf(w);
  assert.equal(blocks.length, 1, 'one permissions block');
  assert.equal(blocks[0].inline, '', 'permissions are a block, not inline');
  assert.deepEqual(blocks[0].body, ['contents: read'], 'permissions are exactly contents: read');
  assert.doesNotMatch(w, /secrets\./, 'the workflow names no secret');
  assert.equal(w.split('github.token').length - 1, 1, 'github.token appears once, in the provenance step');
  assert.match(workflowStepBlock(raw, 'Verify lane commit provenance'), /GH_TOKEN: \$\{\{ github\.token \}\}/);

  // One job, on the 2-vCPU-per-minute-doubled Docker runner, with a timeout.
  const jobNames = [...w.slice(w.indexOf('\njobs:')).matchAll(/^ {2}([a-zA-Z0-9_-]+):\s*$/gm)].map((match) => match[1]);
  assert.deepEqual(jobNames, ['drift'], 'one job');
  const job = jobBlock(w, 'drift');
  assert.match(job, /^ {4}runs-on: depot-ubuntu-24\.04-4$/m);
  assert.match(job, /^ {4}timeout-minutes: 40$/m);

  // Actions: checkout and setup-node only, each pinned to a full commit SHA.
  const uses = [...w.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map((match) => match[1]);
  assert.deepEqual(uses.map((use) => use.split('@')[0]).sort(), ['actions/checkout', 'actions/setup-node']);
  for (const use of uses) assert.match(use, /@[0-9a-f]{40}$/, `${use} must be pinned to a full commit SHA`);
  assert.equal(w.match(/persist-credentials:\s*false/g)?.length, 1, 'checkout keeps no credentials');
  assert.match(w, /node-version: "26\.5\.1"/);
  assert.match(w, /package-manager-cache: false/, 'setup-node does not cache');
  assert.doesNotMatch(w, /^\s*(?:-\s+)?cache:/m);
  assert.doesNotMatch(w, /upload-artifact|actions\/cache|continue-on-error|uses:\s*["']|^\s*-\s*\{/m);
  assert.doesNotMatch(w, /^\s*(?:services|container):/m, 'no service container');

  // The image is the docker-compose.e2e.yml pin, by digest, and nothing is published or run.
  const MONGO_IMAGE = 'mongo:8.0.28@sha256:5351bff2b5d1563e3fa603a74b9be85ef9323e10aeb0b45cea933a93876e77fd';
  assert.equal(/image:\s*(mongo:\S+)/.exec(read(E2E_COMPOSE))[1], MONGO_IMAGE, 'the mongod is the docker-compose.e2e.yml pin');
  for (const [image] of w.matchAll(/\bmongo:[^\s"']+/g)) assert.equal(image, MONGO_IMAGE);
  assert.doesNotMatch(w, /docker run\b/, 'the mongod is never started in a container');
  for (const line of w.split('\n')) {
    if (/\bdocker\b/.test(line)) assert.doesNotMatch(line, / -p |--publish/, `no published port: ${line.trim()}`);
  }

  // Order: hidden code, provenance, npm 12, the install with no lifecycle scripts, the image, the extract, then the check.
  const order = [
    'node scripts/check-hidden-code.mjs',
    'node scripts/check-commit-provenance.mjs',
    'npm install --global npm@12.0.1',
    'npm ci --ignore-scripts --include=dev',
    'docker pull --quiet mongo:',
    'docker create --name golden-mongod-source',
    'bin/record.ts --all --check',
  ];
  const positions = order.map((needle) => {
    const at = w.indexOf(needle);
    assert.notEqual(at, -1, `missing: ${needle}`);
    return at;
  });
  assert.deepEqual([...positions].sort((a, b) => a - b), positions, 'the steps run in the stated order');
  assert.doesNotMatch(w, /npm ci(?! --ignore-scripts)/, 'every npm ci ignores lifecycle scripts');

  // The extracted binary is the pinned mongod 8.0.28, with the SERVER-121912 tunable.
  const extract = workflowStepScript(raw, 'Extract mongod 8.0.28 from the pinned image');
  for (const needle of [
    'docker cp golden-mongod-source:/usr/bin/mongod "$dir/mongod"',
    'ldd',
    'GLIBC_TUNABLES=glibc.pthread.rseq=1',
    'db version v8.0.28',
    '::error::',
    'exit 1',
    '>> "$GITHUB_STEP_SUMMARY"',
  ]) {
    assert.ok(extract.includes(needle), `the extract step must include ${needle}`);
  }
  assert.ok(!w.includes('rseq=0'), 'never the rseq=0 tunable');

  // The check: no condition, the recorder's own mode, and the summary; the recorder runs exactly once.
  const checkStep = 'Re-record every committed golden suite against Nest';
  assert.doesNotMatch(workflowStepBlock(raw, checkStep), /^ {8}if:/m, 'the check runs on every matching pull request');
  const checkScript = workflowStepScript(raw, checkStep);
  assert.ok(checkScript.includes('export GOLDEN_MONGOD_BINARY="$RUNNER_TEMP/golden-mongod/mongod"'));
  assert.equal(
    checkScript.split('\n').filter((line) => line.trim() !== '').at(-1),
    'node packages/api-contract-golden/bin/record.ts --all --check --summary "$GITHUB_STEP_SUMMARY"',
  );
  assert.equal(w.match(/bin\/record\.ts/g)?.length, 1, 'the recorder runs exactly once');

  // Cleanup runs last, always, and removes the extracted binary.
  const cleanup = 'Remove the extracted mongod';
  assert.equal([...w.matchAll(/^ {6}- name: (.*)$/gm)].map((match) => match[1]).at(-1), cleanup, 'cleanup is the last step');
  assert.match(workflowStepBlock(raw, cleanup), /^ {8}if: always\(\)$/m);
  const cleanupScript = workflowStepScript(raw, cleanup);
  assert.ok(cleanupScript.includes('--filter "name=^golden-mongod-"'));
  assert.ok(cleanupScript.includes('rm -rf "$RUNNER_TEMP/golden-mongod"'));

  // Expressions only in env, name and group lines.
  for (const line of w.split('\n')) {
    if (line.includes('${{')) {
      assert.match(line, /^\s*(?:-\s+)?(?:[A-Z][A-Z0-9_]*|name|group):\s/, `an expression belongs in an env, name or group line: ${line.trim()}`);
    }
  }

  // ci.yml stays lean, and pre-push never records.
  assert.ok(!stripComments(read(CI)).includes('bin/record.ts'), 'ci.yml never records: it has no mongod');
  assert.ok(!stripComments(read(PRE_PUSH)).includes('bin/record.ts'), 'pre-push never records');

  // The workflow is listed in the Depot workflows table, with no secret.
  assert.match(read(DEPOT_WORKFLOWS_README), /^\| `api-golden\.yml` \| [^|\n]+\| [^|\n]+\| none \|$/m);
});
