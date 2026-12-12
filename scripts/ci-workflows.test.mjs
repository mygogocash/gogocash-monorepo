// Contract tests for native Depot CI workflows.
//
// WHY THIS EXISTS: GitHub Actions was retired for cost on 2026-07-25, then
// reintroduced lean on Depot runners, then cut over to *native* Depot CI so the
// private repo does not burn GitHub Actions minutes. This test is the drift
// guard that keeps .depot/workflows lean, Depot-sized, secret-safe, and the
// sole active scheduler. Wired into .githooks/pre-push. Zero npm deps.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { scrubGitEnv } from './lib/scrub-git-env.mjs';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import {
  areaMatches,
  loadAreasManifest,
  parseCiYmlFilters,
  resolveTouchedAreas,
  toShellFlags,
} from './ci/touched-areas.mjs';
import {
  apiGraph,
  buildPlan,
  changedFiles,
  fullListTriggers,
  fullSpecs,
  importSpecifiers,
  jestLoadedFiles,
  JOB_RUNNERS,
  joinShards,
  main as mongoSpecsMain,
  maskNonCode,
  moduleFileLookup,
  moduleFolderOf,
  parsePlanInputs,
  PLAN_MINUTE_MULTIPLIERS,
  recordingNames,
  resolveImport,
  selectAffected,
  shardReport,
  shardSpecs,
  suitesFromJestReport,
} from './ci/mongo-specs.mjs';
import { findMongoSpecs } from './mongo-test-replset.mjs';
import ApiTestShardReporter, { SHARD_REPORT } from './ci/api-test-shard-reporter.mjs';
import {
  apiSpecFiles,
  jestShard,
  main as apiTestShardsMain,
  mergeCoverage,
  partitionErrors,
  reportErrors,
  SHARD_ARTIFACT,
} from './ci/api-test-shards.mjs';
import {
  CHECK_RUN_APPS_FILE,
  CheckRunAppsError,
  isAcceptedApp,
  JOB_TOKEN_APP_ID,
  loadCheckRunApps,
  otherApps,
  parseCheckRunApps,
} from './ci/check-run-apps.mjs';
import { evaluateFounderLock, loadConfig as loadRiskTierConfig } from './risk-tier.mjs';
import {
  githubGetJson as reuseGetJson,
  LookupError as ReuseLookupError,
  lookup as reuseLookup,
  main as reuseMain,
  parseTestedCommit,
  testedCommitLine,
} from './ci/main-push-reuse.mjs';
import {
  classifyAccounts as classifyReviewerAccounts,
  loadTable as loadReviewerTable,
  selectAccount as selectReviewerAccount,
  summaryLine as reviewerSummaryLine,
  tallyLedger as tallyReviewerLedger,
} from './ci-reviewer/accounts.mjs';
import {
  MAIN_TOOLS as reviewerMainTools,
  decidePaths as decideReviewerPaths,
  isProtectedPath as isReviewerProtectedPath,
  loadMainTools as loadReviewerMainTools,
  needsReplay as reviewerNeedsReplay,
} from './ci-reviewer/eligibility.mjs';
import { guide as reviewerGuide } from './ci-reviewer/github-fixture.mjs';
import { buildSdkOptions as buildReviewerSdkOptions, modelCaps as reviewerModelCaps } from './ci-reviewer/sdk-options.mjs';
import { formatComment as formatReviewerComment, renderVerdict as renderReviewerVerdict } from './ci-reviewer/verdict.mjs';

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
  // A step may carry one `if:` line before its script (DevSecOps lane reuse).
  const runAt = lines[start + 1].startsWith('        if: ') ? start + 2 : start + 1;
  assert.equal(lines[runAt], '        run: |', `${stepName} must be a shell run step`);
  const script = [];
  for (const line of lines.slice(runAt + 1)) {
    // The next step, its comment lines, or the next job ends the script.
    if (/^ {6}(- |#)/.test(line) || /^  [a-zA-Z0-9_-]+:$/.test(line)) break;
    assert.ok(line === '' || line.startsWith('          '), `unexpected ${stepName} indentation`);
    script.push(line.slice(10));
  }
  return script.join('\n');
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

// The api tests run as API_SHARDS shard jobs and a join, `api-test`, which
// keeps the id and name of the one job they replaced (CI/CD speed-up, 24 Nov
// 2026). Every shard keeps that job's paths condition.
const API_SHARDS = 3;
const apiShardJobs = () => Array.from({ length: API_SHARDS }, (_, i) => `${SHARD_ARTIFACT}${i + 1}`);
const API_TESTS_IF =
  "needs.changes.outputs.api == 'true' || needs.changes.outputs.packages == 'true' || needs.changes.outputs.root == 'true'";
// Every ci.yml job but changes, the cache writer and CI gate skips when an
// identical-tree push to main reuses its pull request's CI result (#7020 cut
// 2). Each one carries this as a top-level conjunct, so it can only skip a job.
const REUSE_SKIP = "needs.changes.outputs.reuse != 'true'";
/** The flags a shard adds to `npm run test:ci -w gogocash-api --`, and no others. */
const apiShardFlags = (index) => [
  `--shard=${index}/${API_SHARDS}`,
  "--coverageThreshold='{}'",
  '--coverageReporters=json',
  '--coverageDirectory="$RUNNER_TEMP/api-test-shard"',
  '--reporters=default',
  '--reporters="$PWD/scripts/ci/api-test-shard-reporter.mjs"',
];
/** The words of a shell script, with its line continuations joined. */
const shellWords = (script) => script.replace(/\\\n/g, ' ').trim().split(/\s+/);
/**
 * A shard step's script, pinned whole: it writes the plan's jest arguments
 * (scripts/ci/api-unit-affected.mjs) to a file, reads them into SCOPE, then
 * runs test:ci with the shard flags and SCOPE last.
 */
const API_PLAN = '"$RUNNER_TEMP/api-unit-plan.json"';
const API_SCOPE_LINES = [
  'set -euo pipefail',
  `node scripts/ci/api-unit-affected.mjs jest-args --plan ${API_PLAN} > "$RUNNER_TEMP/api-unit-args"`,
  'mapfile -t SCOPE < "$RUNNER_TEMP/api-unit-args"',
];
/** The words of a shard step's jest command, from `npm` on. */
const apiShardJestWords = (script) => shellWords(script.slice(script.indexOf('npm run test:ci')));
/** The plan step every shard and the join run, on the same checkout. */
const API_PLAN_RUN = `node scripts/ci/api-unit-affected.mjs plan --event "$EVENT" --out ${API_PLAN}`;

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
const NIGHTLY = '.depot/workflows/mongo-recorded-nightly.yml';
const DOCKER_CACHE = '.depot/workflows/docker-cache.yml';
const DEVSECOPS = '.depot/workflows/devsecops.yml';
const SOURCEMAP_PROBE = '.depot/workflows/public-sourcemap-probe.yml';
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
const BRANCH_SCAN = '.depot/workflows/branch-hidden-code-scan.yml';
const E2E_PREVIEW = '.depot/workflows/e2e-preview.yml';
const PERF_BUDGETS = '.depot/workflows/perf-budgets.yml';
const MONGO_SPECS = '.depot/workflows/mongo-specs.yml';
const POSTGRES_SPECS = '.depot/workflows/postgres-specs.yml';
const POSTGRES_MIGRATE = '.depot/workflows/postgres-migrate.yml';
const POSTGRES_BACKUP = '.depot/workflows/postgres-backup.yml';
const POSTGRES_RESTORE_DRILL = '.depot/workflows/postgres-restore-drill.yml';
const CLOUDFLARE_WORKERS = '.depot/workflows/cloudflare-workers.yml';
const CLOUDFLARE_API_CONTAINER = '.depot/workflows/cloudflare-api-container.yml';
const CI_REVIEWER = '.depot/workflows/ci-reviewer.yml';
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
  NIGHTLY,
  DOCKER_CACHE,
  DEVSECOPS,
  SOURCEMAP_PROBE,
  IMAGES,
  POSTHOG_CONTROL_PLANE,
  RAILWAY_DRIFT,
  NATIVE_ANDROID,
  NATIVE_IOS,
  AUTOMERGE,
  PROMOTE,
  PRODUCTION_SMOKE,
  STAGING_SMOKE,
  BRANCH_SCAN,
  E2E_PREVIEW,
  PERF_BUDGETS,
  MONGO_SPECS,
  POSTGRES_SPECS,
  POSTGRES_MIGRATE,
  POSTGRES_BACKUP,
  POSTGRES_RESTORE_DRILL,
  CLOUDFLARE_WORKERS,
  CLOUDFLARE_API_CONTAINER,
  CI_REVIEWER,
];

// Every workflow and composite action under .depot, read from the folder.
const depotYamlFiles = (dir = '.depot') =>
  readdirSync(resolve(repoRoot, dir), { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return depotYamlFiles(`${dir}/${entry.name}`);
    return /\.ya?ml$/.test(entry.name) ? [`${dir}/${entry.name}`] : [];
  });

test('all native Depot workflow files exist, and ACTIVE_DEPOT names every one of them', () => {
  for (const f of [...ACTIVE_DEPOT, DEPOT_JSON, DOCKER_BAKE]) {
    assert.ok(exists(f), `missing workflow file: ${f}`);
  }
  // The pin check below reads ACTIVE_DEPOT, so a file missing from the list
  // went unread (#7017 first pass F4, case B9).
  assert.deepEqual([...ACTIVE_DEPOT].sort(), depotYamlFiles().sort(), 'add the new .depot file to ACTIVE_DEPOT');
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

test('api runtime image pins zlib=1.4-r0 on the same apk layer (CVE-2026-85091)', () => {
  /*
   * Trivy flagged zlib CVE-2026-85091 HIGH on the gogocash-api candidate
   * (installed 1.3.2-r0, fixed in 1.3.2-r1), which kept the Images lane red on
   * every main commit since 9458a87d1. The pin sits on the same apk line as the
   * libcrypto3/libssl3 upgrade so the layer that moves zlib is the one that
   * already runs as root before `USER node`.
   *
   * Alpine v3.24 main replaced 1.3.2-r1 with 1.4-r0 on 2026-11-06, and a
   * branch's APKINDEX keeps only the newest revision, so `zlib=1.3.2-r1` stopped
   * resolving and every cold build failed with apk exit 3 (#5783 review round
   * 1, H1). An exact pin has to follow the index: bump it here and in
   * apps/api/Dockerfile together whenever Alpine supersedes it.
   */
  const source = read('apps/api/Dockerfile');
  const runtimeStart = source.lastIndexOf('\nFROM node:26.5.1-alpine');
  assert.notEqual(runtimeStart, -1, 'apps/api/Dockerfile must declare a node:alpine runtime stage');
  const runtime = source.slice(runtimeStart);

  const apkLine = runtime.match(/^RUN apk add --no-cache --upgrade [^\n]*libcrypto3 libssl3[^\n]*$/m);
  assert.ok(apkLine, 'apps/api/Dockerfile runtime must keep the libcrypto3/libssl3 upgrade on one apk line');
  assert.match(
    apkLine[0],
    /\szlib=1\.4-r0(\s|$)/,
    'apps/api/Dockerfile runtime must pin zlib=1.4-r0 on the libcrypto3/libssl3 apk line (CVE-2026-85091; 1.3.2-r1 left the v3.24 index)',
  );
});

test('api runtime image pins musl and musl-utils to 1.2.6-r3 on the same apk layer (CVE-2026-107891)', () => {
  /*
   * Trivy flagged musl-utils CVE-2026-107891 HIGH on the gogocash-api candidate
   * (installed 1.2.6-r2, fixed in 1.2.6-r3), which turned the Images lane red.
   * musl and musl-utils ship from one source package, so both are pinned
   * together on the same apk line as the zlib pin.
   */
  const source = read('apps/api/Dockerfile');
  const runtimeStart = source.lastIndexOf('\nFROM node:26.5.1-alpine');
  assert.notEqual(runtimeStart, -1, 'apps/api/Dockerfile must declare a node:alpine runtime stage');
  const runtime = source.slice(runtimeStart);

  const apkLine = runtime.match(/^RUN apk add --no-cache --upgrade [^\n]*libcrypto3 libssl3[^\n]*$/m);
  assert.ok(apkLine, 'apps/api/Dockerfile runtime must keep the libcrypto3/libssl3 upgrade on one apk line');
  for (const pkg of ['musl', 'musl-utils']) {
    assert.match(
      apkLine[0],
      new RegExp(`\\s${pkg}=1\\.2\\.6-r3(\\s|$)`),
      `apps/api/Dockerfile runtime must pin ${pkg}=1.2.6-r3 on the libcrypto3/libssl3 apk line (CVE-2026-107891)`,
    );
  }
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

test('api runtime image ships no happy-dom (a test-only DOM with a HIGH)', () => {
  /*
   * 2026-10-25: the gogocash-api candidate scan failed on HIGH CVE-2026-115895
   * in app/node_modules/happy-dom (20.14.6), which blocked every preview app
   * repin. happy-dom is the vitest DOM for render tests: a devDependency of the
   * root, apps/admin and apps/app that the wholesale node_modules copy carries
   * in. Nothing under apps/api imports it and no runtime package depends on it,
   * so the runtime deletes it, the same surgical way it deletes TypeScript.
   */
  const source = read('apps/api/Dockerfile');
  const runtime = source.slice(source.lastIndexOf('\nFROM node:26.5.1-alpine'));
  assert.match(
    runtime,
    /rm -rf[^\n]*\.\/node_modules\/happy-dom/,
    'apps/api runtime must delete node_modules/happy-dom (test-only DOM, HIGH CVE-2026-115895)',
  );
  assert.match(
    runtime,
    /rm -rf[^\n]*\.\/apps\/api\/node_modules\/happy-dom/,
    'the nested apps/api copy must go too, not just the hoisted one',
  );
});

test('api runtime image pins busybox, busybox-binsh and ssl_client floors past CVE-2026-140044', () => {
  /*
   * Since main 760cec5cb8 (2026-12-06) the gogocash-api candidate scan failed
   * closed on HIGH CVE-2026-140044 in busybox, busybox-binsh and ssl_client
   * 1.37.0-r31, shipped by the node:alpine base (Alpine 3.24.1) itself. All
   * three build from Alpine's one busybox source package and the fix is
   * 1.37.0-r32, so floor all three: one left at r31 keeps the scan red. Same
   * quoted floor as the app-web runtime (#7634); the unquoted check is a
   * lookbehind, so a bare `busybox>=` that the shell would read as a redirect
   * fails.
   */
  const source = read('apps/api/Dockerfile');
  const runtimeStart = source.lastIndexOf('\nFROM node:26.5.1-alpine');
  assert.notEqual(runtimeStart, -1, 'apps/api/Dockerfile must declare a node:alpine runtime stage');
  const runtime = source.slice(runtimeStart);

  const apkLine = runtime.match(/^RUN apk add --no-cache --upgrade [^\n]*libcrypto3 libssl3[^\n]*$/m);
  assert.ok(apkLine, 'apps/api/Dockerfile runtime must keep the libcrypto3/libssl3 upgrade on one apk line');
  for (const pkg of ['busybox', 'busybox-binsh', 'ssl_client']) {
    const escaped = pkg.replace('-', '\\-');
    assert.match(
      apkLine[0],
      new RegExp(`\\s"${escaped}>=1\\.37\\.0-r32"(\\s|$)`),
      `apps/api/Dockerfile runtime must upgrade ${pkg} to >=1.37.0-r32, quoted, on the libcrypto3/libssl3 apk line (CVE-2026-140044)`,
    );
    assert.doesNotMatch(
      runtime,
      new RegExp(`apk add[^\\n]*(?<!")\\b${escaped}>=`),
      `apps/api/Dockerfile must quote the ${pkg} floor so the shell does not redirect`,
    );
  }
  const userNode = runtime.indexOf('\nUSER node');
  if (userNode !== -1) {
    assert.ok(apkLine.index < userNode, 'apps/api/Dockerfile must upgrade busybox before dropping to USER node');
  }
});

test('api runtime image ships no node-tar (dev only, 19 HIGH)', () => {
  /*
   * Since main 760cec5cb8 (2026-12-06) the gogocash-api candidate scan failed
   * on 19 HIGH (CVE-2026-140230 to CVE-2026-140252, fixed in 8.0.2) against
   * tar 7.5.22 in app/node_modules/tar. The root package-lock.json marks tar
   * dev only. Nothing under apps/api/src, apps/api/scripts or packages needs
   * it. Prune it before copying node_modules into the runtime stage because
   * Railway loses runtime-stage delete whiteouts (#3872).
   * The `(\s|$)` end keeps the match to tar itself, not tar-fs or tar-stream.
   */
  const source = read('apps/api/Dockerfile')
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .join('\n')
    .replace(/\\\n/g, ' ');
  const stages = source.split(/(?=^FROM )/m).filter((stage) => stage.startsWith('FROM '));
  const build = stages.find((stage) => /^FROM .+ AS build$/m.test(stage));
  const runtime = stages.at(-1);
  assert.ok(build && runtime !== build, 'the Dockerfile must have separate build and runtime stages');
  assert.match(
    runtime,
    /^COPY --from=build \/app\/node_modules \.\/node_modules$/m,
    'apps/api runtime must still copy the build stage node_modules',
  );
  const buildAt = build.search(/^RUN npm run build -w gogocash-api(\s|$)/m);
  assert.ok(buildAt >= 0, 'the build stage must run the api build');
  const removal = build.match(/^RUN rm -rf[^\n]*[ \t]\/app\/node_modules\/tar(?=(\s|$))[^\n]*$/m);
  assert.ok(
    removal && removal.index > buildAt,
    'the build stage must delete /app/node_modules/tar after the api build (dev only, 19 HIGH, CVE-2026-140230 to CVE-2026-140252)',
  );
  assert.match(
    removal[0],
    /[ \t]\/app\/apps\/api\/node_modules\/tar(\s|$)/,
    'the nested apps/api copy must go too, not just the hoisted one',
  );
  assert.doesNotMatch(
    runtime,
    /\brm -rf[^\n]*\bnode_modules\/tar['"]?(\s|$)/,
    'a runtime-stage tar delete is lost on Railway; delete in the build stage only',
  );
});

test('api image is built without braces (#3872)', () => {
  /*
   * braces 3.0.3 carries CVE-2026-93687 and has no fixed release. It reaches
   * node_modules only through the app workspace's bundler (metro-file-map ->
   * micromatch) and dev tooling (chokidar); nothing under apps/api imports
   * braces, micromatch, metro or chokidar. The delete must happen in the BUILD
   * stage, after the build: Railway loses a runtime-stage delete's whiteouts,
   * so the files come back in the deployed container (see the note above
   * `COPY --from=build /app/apps/api/src`). The runtime copies node_modules
   * from the build stage, which is purely additive.
   */
  // Comments do not run, and a RUN can continue over `\` lines.
  const instructions = (text) =>
    text
      .split('\n')
      .filter((line) => !/^\s*#/.test(line))
      .join('\n')
      .replace(/\\\n/g, ' ');
  const source = read('apps/api/Dockerfile');
  // The last FROM opens the runtime stage, whatever the Node tag.
  const runtimeStart = source.lastIndexOf('\nFROM ');
  assert.ok(runtimeStart > 0, 'the Dockerfile must have a runtime stage');
  const build = instructions(source.slice(0, runtimeStart));
  const runtime = instructions(source.slice(runtimeStart));
  const buildAt = build.indexOf('npm run build -w gogocash-api');
  const deleteAt = build.search(/RUN rm -rf[^\n]*\/app\/node_modules\/braces/);
  assert.ok(buildAt >= 0, 'the build stage must run the api build');
  assert.ok(
    deleteAt > buildAt,
    'the build stage must delete /app/node_modules/braces, after the build',
  );
  assert.match(
    build,
    /RUN rm -rf[^\n]*\/app\/apps\/api\/node_modules\/braces/,
    'the nested apps/api copy must go too, not just the hoisted one',
  );
  assert.doesNotMatch(
    runtime,
    /rm -rf[^\n]*node_modules\/braces/,
    'a runtime-stage delete is lost on Railway; delete in the build stage only',
  );
});

test('api image builds without Prisma runtime, CLI, or prisma:compile step (3A complete)', () => {
  /*
   * Stage 3A replaced every Prisma adapter and TransactionPort with direct pg.
   * Neither apps/api/package.json nor apps/api/Dockerfile may carry
   * prisma:compile, prisma generate, or @prisma/* / prisma dependencies, while
   * the runtime stage still copies apps/api/node_modules from the build stage.
   */
  const instructions = (text) =>
    text
      .split('\n')
      .filter((line) => !/^\s*#/.test(line))
      .join('\n')
      .replace(/\\\n/g, ' ');
  const apiPkg = JSON.parse(read('apps/api/package.json'));
  const scripts = apiPkg.scripts ?? {};
  assert.equal(
    Object.hasOwn(scripts, 'prisma:compile'),
    false,
    'apps/api/package.json must not define prisma:compile',
  );
  assert.equal(
    Object.hasOwn(scripts, 'prisma:generate'),
    false,
    'apps/api/package.json must not define prisma:generate',
  );
  for (const field of ['dependencies', 'devDependencies']) {
    for (const name of Object.keys(apiPkg[field] ?? {})) {
      assert.doesNotMatch(
        name,
        /^(prisma|@prisma\/.+)$/,
        `apps/api/package.json ${field} must not include ${name}`,
      );
    }
  }
  const source = read('apps/api/Dockerfile');
  const runtimeStart = source.lastIndexOf('\nFROM ');
  assert.ok(runtimeStart > 0, 'the Dockerfile must have a runtime stage');
  const build = instructions(source.slice(0, runtimeStart));
  const runtime = instructions(source.slice(runtimeStart));
  assert.doesNotMatch(
    build,
    /prisma:compile|prisma generate/,
    'build stage must not run prisma:compile or prisma generate',
  );
  assert.match(
    runtime,
    /^COPY --from=build \/app\/apps\/api\/node_modules \.\/apps\/api\/node_modules$/m,
    'the runtime must copy the build stage apps/api/node_modules',
  );
  assert.doesNotMatch(
    runtime,
    /prisma:compile|prisma generate/,
    'runtime stage must not reference prisma:compile or prisma generate',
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
  //
  // 2026-10-20: the floor moved to 2.9.0-r0 for HIGH CVE-2026-77214 (nginx:alpine
  // on Alpine 3.24.2 ships 2.8.5-r0; v3.24 main carries 2.9.0-r0).
  for (const file of [
    'apps/app/Dockerfile.web',
    'apps/app/Dockerfile.web.depot',
    'apps/app/Dockerfile.web.railway',
  ]) {
    const source = read(file);
    const runtime = source.slice(source.lastIndexOf('\nFROM nginx:alpine\n'));
    assert.match(
      runtime,
      /apk add --no-cache --upgrade [^\n]*"libexpat>=2\.9\.0-r0"/,
      `${file} runtime must upgrade libexpat to >=2.9.0-r0, quoted (CVE-2026-93990, CVE-2026-77214)`,
    );
    assert.doesNotMatch(
      runtime,
      /apk add[^\n]*[^"]libexpat>=/,
      `${file} must quote the libexpat floor so the shell does not redirect`,
    );
  }
});

test('app-web nginx runtime pins a libx11 floor past CVE-2026-88806', () => {
  // The app-web candidate scan on fcefc6d7 (2026-10-20) failed closed on HIGH
  // CVE-2026-88806 in libx11 1.8.13-r0, a package nginx:alpine ships itself.
  // Alpine v3.24 main carries the fix (1.8.14-r0) on x86_64 and aarch64. Same
  // quoted floor as libexpat, for the same cache and redirect reasons.
  for (const file of [
    'apps/app/Dockerfile.web',
    'apps/app/Dockerfile.web.depot',
    'apps/app/Dockerfile.web.railway',
  ]) {
    const source = read(file);
    const runtime = source.slice(source.lastIndexOf('\nFROM nginx:alpine\n'));
    assert.match(
      runtime,
      /apk add --no-cache --upgrade [^\n]*"libx11>=1\.8\.14-r0"/,
      `${file} runtime must upgrade libx11 to >=1.8.14-r0, quoted (CVE-2026-88806)`,
    );
    assert.doesNotMatch(
      runtime,
      /apk add[^\n]*[^"]libx11>=/,
      `${file} must quote the libx11 floor so the shell does not redirect`,
    );
  }
});

test('app-web nginx runtime pins a brotli-libs floor past CVE-2026-111497', () => {
  // The app-web candidate scan on a6c69c5c (2026-10-25) failed closed on HIGH
  // CVE-2026-111497 in brotli-libs 1.2.0-r1, a package nginx:alpine ships
  // itself, so the preview app had not moved since 8001945e6. Alpine v3.24 main
  // carries the fix (1.2.1-r0) on x86_64 and aarch64. Same quoted floor as
  // libexpat and libx11, for the same cache and redirect reasons.
  for (const file of [
    'apps/app/Dockerfile.web',
    'apps/app/Dockerfile.web.depot',
    'apps/app/Dockerfile.web.railway',
  ]) {
    const source = read(file);
    const runtime = source.slice(source.lastIndexOf('\nFROM nginx:alpine\n'));
    assert.match(
      runtime,
      /apk add --no-cache --upgrade [^\n]*"brotli-libs>=1\.2\.1-r0"/,
      `${file} runtime must upgrade brotli-libs to >=1.2.1-r0, quoted (CVE-2026-111497)`,
    );
    assert.doesNotMatch(
      runtime,
      /apk add[^\n]*[^"]brotli-libs>=/,
      `${file} must quote the brotli-libs floor so the shell does not redirect`,
    );
  }
});

test('app-web nginx runtime pins curl and libcurl floors past CVE-2026-92392', () => {
  // The app-web candidate scan on f676d4eca (2026-10-26) failed closed on HIGH
  // CVE-2026-92392 (curl HTTP/2 upload use-after-free) in curl and libcurl
  // 8.22.0-r0, packages nginx:alpine ships itself, so the preview app was not
  // repinned. Alpine v3.24 carries the fix (8.23.0-r0). Same quoted floor as
  // libexpat, libx11 and brotli-libs, for the same cache and redirect reasons.
  //
  // The unquoted check is a lookbehind, not `[^"]curl>=`: that form also matches
  // inside the correctly quoted "libcurl>=..." (the `b` before `curl` is not a
  // quote), so it would reject the right file.
  for (const file of [
    'apps/app/Dockerfile.web',
    'apps/app/Dockerfile.web.depot',
    'apps/app/Dockerfile.web.railway',
  ]) {
    const source = read(file);
    const runtime = source.slice(source.lastIndexOf('\nFROM nginx:alpine\n'));
    assert.match(
      runtime,
      /apk add --no-cache --upgrade [^\n]*"curl>=8\.23\.0-r0"/,
      `${file} runtime must upgrade curl to >=8.23.0-r0, quoted (CVE-2026-92392)`,
    );
    assert.match(
      runtime,
      /apk add --no-cache --upgrade [^\n]*"libcurl>=8\.23\.0-r0"/,
      `${file} runtime must upgrade libcurl to >=8.23.0-r0, quoted (CVE-2026-92392)`,
    );
    assert.doesNotMatch(
      runtime,
      /apk add[^\n]*(?<![\w"])curl>=/,
      `${file} must quote the curl floor so the shell does not redirect`,
    );
    assert.doesNotMatch(
      runtime,
      /apk add[^\n]*(?<![\w"])libcurl>=/,
      `${file} must quote the libcurl floor so the shell does not redirect`,
    );
  }
});

test('app-web nginx runtime pins a libxslt floor past CVE-2026-87636/9947', () => {
  // The app-web candidate scan on c6aad102 (2026-11-11) failed closed on HIGH
  // CVE-2026-87636 and CVE-2026-9947 in libxslt 1.1.43-r3, a package
  // nginx:alpine ships itself. Alpine v3.24 main carries the fix (1.1.43-r4,
  // built 2026-11-10) on x86_64 and aarch64. Same quoted floor as libexpat,
  // for the same cache and redirect reasons.
  for (const file of [
    'apps/app/Dockerfile.web',
    'apps/app/Dockerfile.web.depot',
    'apps/app/Dockerfile.web.railway',
  ]) {
    const source = read(file);
    const runtime = source.slice(source.lastIndexOf('\nFROM nginx:alpine\n'));
    assert.match(
      runtime,
      /apk add --no-cache --upgrade [^\n]*"libxslt>=1\.1\.43-r4"/,
      `${file} runtime must upgrade libxslt to >=1.1.43-r4, quoted (CVE-2026-87636, CVE-2026-9947)`,
    );
    assert.doesNotMatch(
      runtime,
      /apk add[^\n]*[^"]libxslt>=/,
      `${file} must quote the libxslt floor so the shell does not redirect`,
    );
  }
});

test('app-web nginx runtime pins a libxml2 floor past CVE-2026-86144', () => {
  // The app-web candidate scan on preview 87d266477e (2026-11-21) failed closed
  // on HIGH CVE-2026-86144 in libxml2 2.13.9-r2, a package nginx:alpine ships
  // itself. Alpine v3.24 main carries the fix (2.13.9-r3) on x86_64 and
  // aarch64. Same quoted floor as libxslt, for the same cache and redirect
  // reasons.
  for (const file of [
    'apps/app/Dockerfile.web',
    'apps/app/Dockerfile.web.depot',
    'apps/app/Dockerfile.web.railway',
  ]) {
    const source = read(file);
    const runtime = source.slice(source.lastIndexOf('\nFROM nginx:alpine\n'));
    assert.match(
      runtime,
      /apk add --no-cache --upgrade [^\n]*"libxml2>=2\.13\.9-r3"/,
      `${file} runtime must upgrade libxml2 to >=2.13.9-r3, quoted (CVE-2026-86144)`,
    );
    assert.doesNotMatch(
      runtime,
      /apk add[^\n]*[^"]libxml2>=/,
      `${file} must quote the libxml2 floor so the shell does not redirect`,
    );
  }
});

test('app-web nginx runtime pins busybox, busybox-binsh and ssl_client floors past CVE-2026-140044', () => {
  // The app-web candidate scan on 76a560aebc (2026-12-04) failed closed on HIGH
  // CVE-2026-140044 in busybox, busybox-binsh and ssl_client 1.37.0-r31, all
  // built from Alpine's one busybox source package and shipped by nginx:alpine
  // itself, so the preview app was not repinned. Alpine v3.24 main carries the
  // fix (1.37.0-r32). Floor all three: one left at r31 keeps the scan red. Same
  // quoted floor as libexpat and the rest, for the same cache and redirect
  // reasons; the unquoted check is a lookbehind, as for curl.
  for (const file of [
    'apps/app/Dockerfile.web',
    'apps/app/Dockerfile.web.depot',
    'apps/app/Dockerfile.web.railway',
  ]) {
    const source = read(file);
    const runtime = source.slice(source.lastIndexOf('\nFROM nginx:alpine\n'));
    for (const pkg of ['busybox', 'busybox-binsh', 'ssl_client']) {
      const escaped = pkg.replace('-', '\\-');
      assert.match(
        runtime,
        new RegExp(`apk add --no-cache --upgrade [^\\n]*"${escaped}>=1\\.37\\.0-r32"`),
        `${file} runtime must upgrade ${pkg} to >=1.37.0-r32, quoted (CVE-2026-140044)`,
      );
      assert.doesNotMatch(
        runtime,
        new RegExp(`apk add[^\\n]*(?<!")\\b${escaped}>=`),
        `${file} must quote the ${pkg} floor so the shell does not redirect`,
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

test('every delivery-suite script triggers the delivery job in CI and pre-push', () => {
  // The enumerated filters drifted: 17 of the 27 targets in
  // `test:delivery-scripts` had no matching path, so editing the Android
  // signing fingerprint check, the Play production gate, or the OTA audience
  // guard skipped its own tests while the gate still reported green. Assert the
  // invariant instead of re-listing paths that will drift again.
  // Path areas now live in scripts/ci/areas.json (shared with pre-push).
  const packageManifest = JSON.parse(read('package.json'));
  const targets = packageManifest.scripts['test:delivery-scripts']
    .split(/\s+/)
    .filter((token) => token.startsWith('scripts/') && token.endsWith('.test.mjs'));
  assert.ok(targets.length >= 20, 'expected the delivery suite to cover many scripts');

  const areas = loadAreasManifest();
  const delivery = areas.areas.find((area) => area.id === 'delivery');
  assert.ok(delivery, 'areas.json must declare delivery');
  assert.ok(
    delivery.paths.includes('scripts/**'),
    'the shared delivery filter must cover every script the suite runs',
  );

  const ci = stripComments(read(CI));
  const deliveryFilterStart = ci.indexOf('\n            delivery:');
  const deliveryFilterEnd = ci.indexOf('\n            workflows:', deliveryFilterStart);
  const deliveryFilter = ci.slice(deliveryFilterStart, deliveryFilterEnd);
  assert.match(
    deliveryFilter,
    /^\s+- 'scripts\/\*\*'\s*$/m,
    'the Depot delivery filter must cover every script the suite runs',
  );

  const prePush = stripComments(read(PRE_PUSH));
  assert.match(
    prePush,
    /node scripts\/ci\/touched-areas\.mjs --shell/,
    'pre-push must resolve delivery via the shared area detector',
  );
  assert.match(prePush, /\$DELIVERY_SCRIPTS" = 1/, 'pre-push must still gate on DELIVERY_SCRIPTS');

  for (const target of targets) {
    assert.ok(areaMatches(target, delivery), `${target} must trigger the shared delivery area`);
    assert.match(
      toShellFlags(resolveTouchedAreas([target], areas).resolved, areas),
      /^DELIVERY_SCRIPTS=1$/m,
      `${target} must trigger the pre-push delivery gate`,
    );
  }
});

test('delivery source-map contract stays registered in the delivery suite', () => {
  const packageManifest = JSON.parse(read('package.json'));
  const areas = loadAreasManifest();
  const delivery = areas.areas.find((area) => area.id === 'delivery');
  const workflows = areas.areas.find((area) => area.id === 'workflows');
  const ci = stripComments(read(CI));
  const deliveryFilterStart = ci.indexOf('\n            delivery:');
  const deliveryFilterEnd = ci.indexOf('\n            workflows:', deliveryFilterStart);
  const deliveryFilter = ci.slice(deliveryFilterStart, deliveryFilterEnd);
  const workflowFilterStart = ci.indexOf('\n            workflows:');
  const workflowFilterEnd = ci.indexOf('\n\n  api:', workflowFilterStart);
  const workflowFilter = ci.slice(workflowFilterStart, workflowFilterEnd);
  const prePush = stripComments(read(PRE_PUSH));

  assert.match(packageManifest.scripts['test:delivery-scripts'], /scripts\/posthog-web-sourcemaps\.test\.mjs/);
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
    assert.ok(areaMatches(path, delivery), `${path} must match the shared delivery area`);
    assert.match(
      toShellFlags(resolveTouchedAreas([path], areas).resolved, areas),
      /^DELIVERY_SCRIPTS=1$/m,
      `${path} must trigger the local delivery contract`,
    );
  }
  for (const path of ['package.json', '.githooks/pre-push']) {
    assert.match(
      workflowFilter,
      new RegExp(`^\\s+- '${path.replaceAll('.', '\\.')}'\\s*$`, 'm'),
      `${path} must trigger the independent workflow contract`,
    );
    assert.ok(areaMatches(path, workflows), `${path} must match the shared workflows area`);
  }
  assert.match(
    toShellFlags(resolveTouchedAreas(['package.json'], areas).resolved, areas),
    /^CI_WORKFLOWS=1$/m,
    'package.json must trigger the independent local workflow contract',
  );
  assert.match(prePush, /node scripts\/ci\/touched-areas\.mjs --shell/);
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
    'scripts/dependabot-dos-sep2026.test.mjs',
  ]) {
    assert.match(securityScript, new RegExp(file.replaceAll('.', '\\.')), `test:security must run ${file}`);
  }

  const prePush = stripComments(read(PRE_PUSH));
  assert.match(prePush, /npm run test:security/, 'pre-push must run the security contract locally');
  assert.match(
    prePush,
    /node scripts\/ci\/touched-areas\.mjs --shell/,
    'pre-push must resolve SECURITY via the shared area detector',
  );
  assert.match(prePush, /\$SECURITY" = 1/, 'pre-push must scope the security contract to touched paths');
  const areas = loadAreasManifest();
  const security = areas.areas.find((area) => area.id === 'security');
  assert.ok(security && security.ci === false, 'security stays local-only in the shared manifest');
  for (const file of [
    '.gitleaks.toml',
    'scripts/security-issue-1058.test.mjs',
    'scripts/gitleaks-baseline.test.mjs',
    'scripts/image-size-reachability.test.mjs',
    'scripts/dependabot-dos-sep2026.test.mjs',
    'scripts/railway-apply-secrets.sh',
    'docs/secret-rotation-539.md',
  ]) {
    assert.ok(areaMatches(file, security), `${file} must trigger the local security contract`);
    assert.match(
      toShellFlags(resolveTouchedAreas([file], areas).resolved, areas),
      /^SECURITY=1$/m,
      `${file} must set SECURITY=1`,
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

test('the only GitHub Actions workflows are the Depot macOS iOS lane and the main-only CodeQL scan', () => {
  assert.ok(exists(`${GH_WORKFLOWS_DIR}/README.md`), 'GH workflows README must explain the cutover');
  const yml = readdirSync(resolve(repoRoot, GH_WORKFLOWS_DIR)).filter((f) => /\.ya?ml$/.test(f));
  assert.deepEqual(
    yml,
    ['codeql.yml', 'native-ios-macos.yml'],
    `only the Depot macOS iOS lane and the main-only CodeQL scan may live here (found: ${yml.join(', ') || 'none'}); everything else uses .depot/workflows`,
  );
  const body = stripComments(read(GH_MACOS_IOS));
  assert.match(body, /runs-on:\s*depot-macos-26\b/, 'iOS lane must run on Depot macOS, not a GitHub-hosted mac');
  assert.doesNotMatch(body, /runs-on:\s*macos/i, 'a GitHub-hosted macOS runner bills at a 10x multiplier');
  assert.match(body, /workflow_dispatch:/, 'release-only lane: manual dispatch');
  assert.doesNotMatch(body, /^\s*(pull_request|schedule):/m, 'this lane must never gate PRs or run on a timer');
  assert.match(body, /eas build --local/, 'compute must be ours; EAS supplies credentials only');
  assert.doesNotMatch(body, /EXPO_PUBLIC_/, 'never expose a token through the client-inlined prefix');
});

test('the CodeQL workflow scans main and a weekly schedule only, never pull requests', () => {
  const body = stripComments(read(`${GH_WORKFLOWS_DIR}/codeql.yml`));
  assert.doesNotMatch(body, /^\s*pull_request(_target)?:/m, 'CodeQL must not run on pull requests: it would add a 12 to 20 minute check to every PR');
  assert.match(body, /^\s*push:\s*\n\s*branches:\s*\[main\]/m, 'CodeQL scans pushes to main only');
  const onBlock = body.match(/^on:\s*\n([\s\S]*?)(?=\n\S)/m)?.[1] ?? '';
  assert.match(
    onBlock,
    /^\s+schedule:\s*\n\s+-\s*cron:\s*["']30 3 \* \* 1["']/m,
    'CodeQL keeps its weekly scan on Monday 03:30 UTC, under on.schedule',
  );
  assert.match(body, /runs-on:\s*ubuntu-latest\b/, 'CodeQL runs on the free GitHub-hosted runner for this public repo');
  assert.match(body, /^permissions:\s*\{\}/m, 'workflow-level permissions start empty');
  assert.match(body, /security-events:\s*write/, 'the analyze job uploads results');
  assert.doesNotMatch(body, /\bsecrets\./, 'CodeQL needs no repository secret');
  assert.match(body, /persist-credentials:\s*false/, 'checkout must not keep the token');
  for (const [, ref] of body.matchAll(/uses:\s*([^\s#]+)/g)) {
    assert.match(ref, /@[0-9a-f]{40}$/, `${ref} must be pinned to a full commit SHA`);
  }
  assert.doesNotMatch(body, /java-kotlin|swift/, 'Kotlin and Swift need an Expo prebuild; they are not scanned here');
  const configFile = body.match(/config-file:\s*(?:\.\/)?([^\s#]+)/)?.[1];
  assert.equal(configFile, '.github/codeql/codeql-config.yml', 'the workflow names the repo CodeQL config');
  assert.ok(exists(configFile), 'the config the workflow names must exist');
  assert.ok(
    exists('.github/codeql/gogocash-mongo-sanitizers/qlpack.yml'),
    'the Mongo sanitizer pack that codeql-workspace.yml and the workflow name must exist',
  );
});

test('ci.yml gates pull requests into main', () => {
  const ci = read(CI);
  assert.match(ci, /pull_request:/, 'ci.yml must trigger on pull_request');
  assert.match(ci, /push:/, 'ci.yml must re-run on the exact main merge SHA');
  assert.match(ci, /branches:\s*\[\s*main\s*\]|branches:[\s\S]*?-\s*main/, 'ci.yml must target the main branch');
});

test('ci.yml and devsecops.yml keep pull_request bases on main only (stacked CI is founder Depot-cost)', () => {
  // Founder override on throughput plan §6: document stacked CI; do not widen
  // pull_request branch filters. Agents must not enable CI on every base.
  for (const [label, body] of [
    ['ci.yml', read(CI)],
    ['devsecops.yml', read(DEVSECOPS)],
  ]) {
    const onBlock = body.match(/^on:\s*\n([\s\S]*?)(?=\n(?:concurrency|permissions|env|jobs):)/m)?.[1] ?? '';
    const pullRequest = onBlock.match(/pull_request:\s*\n([\s\S]*?)(?=\n\s*(?:push|schedule|workflow_dispatch|workflow_call|release):|\n\S|$)/);
    assert.ok(pullRequest, `${label} must declare pull_request`);
    assert.match(
      pullRequest[1],
      /branches:\s*\[\s*main\s*\]/,
      `${label} pull_request must stay main-only until the founder accepts Depot cost for stacked bases`,
    );
    assert.doesNotMatch(
      pullRequest[1],
      /branches:\s*\[\s*['"]?\*['"]?\s*\]|branches:\s*\*\s*$/m,
      `${label} must not open pull_request to all bases without an explicit founder decision`,
    );
  }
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

test('ci.yml risk-tier job is advisory: warns, suggests labels, never feeds ci-gate', () => {
  const ci = read(CI);
  assert.match(ci, /^\s{2}risk-tier:/m, 'ci.yml must define the advisory risk-tier job');
  const risk = jobBlock(ci, 'risk-tier');
  assert.match(risk, /node scripts\/risk-tier\.mjs/, 'risk-tier job must run the classifier');
  assert.match(risk, /--warn/, 'risk-tier job must pass --warn so protected hits emit ::warning::');
  assert.match(risk, /do not apply|never apply|suggestions only/i, 'risk-tier job must state labels are not applied');
  assert.doesNotMatch(risk, /gh label|issues\/\d+\/labels|auto-apply/, 'risk-tier must not apply labels');

  const gate = jobBlock(ci, 'ci-gate');
  assert.ok(!gateDependencies(gate).includes('risk-tier'), 'ci-gate must not need risk-tier');
  assert.ok(!gateResultReferences(gate).includes('risk-tier'), 'ci-gate must not inspect risk-tier');
});

/** The steps of a job block, one string each (the block from jobBlock). */
const jobSteps = (block) => block.split(/^(?= {6}- )/m).slice(1);

// #6454 Part 2: StrykerJS on the money-path and scanner files a pull request
// changed. It reports to the job summary and an artifact and never blocks:
// Fronk sets a threshold after two weeks of reports, in a later change.
test('ci.yml mutation job is advisory: in-scope pull requests only, reports, never feeds ci-gate (#6454)', () => {
  const ci = read(CI);
  const job = jobBlock(ci, 'mutation');

  // Started only by a pull request that changes a file in the mutation scope.
  // A push to main diffs origin/main against itself, so it would only pay for
  // an install.
  assert.match(job, /^\s{4}needs:\s*changes\s*$/m, 'mutation must need changes for the path filter');
  const condition = /^\s{4}if:\s*(.+)$/m.exec(job)?.[1];
  assert.ok(condition, 'mutation must have an if');
  assert.equal(
    condition.trim(),
    `${REUSE_SKIP} && github.event_name == 'pull_request' && needs.changes.outputs.mutation == 'true' && vars.MUTATION_REPORT != 'off'`,
    'mutation runs on pull requests that light the mutation filter, unless the MUTATION_REPORT variable turns it off',
  );
  assert.match(
    jobBlock(ci, 'changes'),
    /^\s{6}mutation:\s*\$\{\{\s*steps\.filter\.outputs\.mutation\s*\}\}\s*$/m,
    'changes must expose the mutation filter output',
  );

  // CPU-bound like api-test, on the same runner class. No secrets: it runs PR
  // code and reads nothing private.
  assert.match(job, /^\s{4}runs-on:\s*depot-ubuntu-24\.04-8\s*$/m, 'mutation must run on depot-ubuntu-24.04-8');
  assert.doesNotMatch(job, /secrets\./, 'mutation needs no secret');

  // The wrapper diffs origin/main...HEAD, which needs the merge base: a full
  // fetch (knowledge/testing/mutation.md, "In CI").
  const steps = jobSteps(job);
  assert.match(steps[0], /uses:\s*actions\/checkout@[0-9a-f]{40}\b/, 'the first step checks out');
  assert.match(steps[0], /fetch-depth:\s*0\s*$/m, 'checkout must fetch full history for origin/main...HEAD');
  assert.match(steps[1], /uses:\s*\.\/\.depot\/actions\/setup-node-monorepo\s*$/m, 'install with the monorepo composite');

  // The wrapper runs with every core of the runner, a budget inside the job
  // timeout, and writes its score table to the job summary.
  const runs = steps.filter((step) => /npm run mutation:changed\b/.test(step));
  assert.equal(runs.length, 1, 'exactly one step runs the wrapper');
  const run = runs[0];
  const args = /npm run mutation:changed -- (.+)$/m.exec(run)?.[1] ?? '';
  assert.match(args, /--concurrency 100%(\s|$)/, 'a dedicated runner gives Stryker every core');
  assert.match(args, /--summary "\$GITHUB_STEP_SUMMARY"/, 'the score table goes to the job summary');
  const budget = Number(/--budget-minutes (\d+)/.exec(args)?.[1]);
  const timeout = Number(/^\s{4}timeout-minutes:\s*(\d+)\s*$/m.exec(job)?.[1]);
  assert.ok(budget > 0, 'the wrapper must get an explicit --budget-minutes');
  assert.ok(
    timeout - budget >= 8,
    `the job timeout (${timeout}) must leave room past the budget (${budget}) for the install, Stryker's stop and the upload`,
  );

  // Advisory: a low score, a Stryker failure or a run over budget is reported,
  // and the job stays green.
  assert.match(run, /^\s{8}continue-on-error:\s*true\s*$/m, 'the wrapper step must be continue-on-error');
  assert.match(run, /^\s{8}id:\s*mutation\s*$/m, 'the wrapper step needs an id for the warning step');
  assert.ok(
    steps.some(
      (step) =>
        /steps\.mutation\.outcome\s*==\s*'failure'/.test(step) && /::warning::/.test(step),
    ),
    'a run that did not finish is raised as a warning, since the job stays green',
  );

  // The HTML and JSON reports as an artifact, whatever happened; a run that
  // had nothing to mutate wrote none, and that is not an error.
  const upload = steps.find((step) => /actions\/upload-artifact@/.test(step));
  assert.ok(upload, 'mutation must upload the report');
  assert.match(upload, /uses:\s*actions\/upload-artifact@[0-9a-f]{40}\b/, 'upload-artifact must be SHA-pinned');
  assert.match(upload, /if:\s*\$\{\{\s*always\(\)\s*\}\}/, 'the report is uploaded whatever the outcome');
  assert.match(upload, /\.stryker-reports\/mutation\.html/);
  assert.match(upload, /\.stryker-reports\/mutation\.json/);
  assert.match(upload, /if-no-files-found:\s*ignore/);
  assert.match(upload, /retention-days:\s*\d+/);

  // Never part of the merge gate (#6454: Fronk decides the threshold).
  const gate = jobBlock(ci, 'ci-gate');
  assert.ok(!gateDependencies(gate).includes('mutation'), 'ci-gate must not need mutation');
  assert.ok(!gateResultReferences(gate).includes('mutation'), 'ci-gate must not inspect mutation');

  // The filter comes from the shared manifest, as a CI-only area.
  const area = loadAreasManifest().areas.find((entry) => entry.id === 'mutation');
  assert.ok(area, 'scripts/ci/areas.json must declare the mutation area');
  assert.equal(area.ci, true);
  assert.deepEqual(area.ciJobs, ['mutation']);
  assert.deepEqual(area.localCommands, [], 'the push gate does not run mutants');
});

// #6454 Part 2 review (F1): the job runs on every push to an in-scope pull
// request, so its ceiling is a recurring cost Fronk signs off.
test('ci.yml mutation job: a 30-minute ceiling, and each pull request keeps its incremental results (#6454)', () => {
  const job = jobBlock(read(CI), 'mutation');
  const steps = jobSteps(job);
  const runAt = steps.findIndex((step) => /npm run mutation:changed\b/.test(step));
  const budget = Number(/--budget-minutes (\d+)/.exec(steps[runAt])?.[1]);
  const timeout = Number(/^\s{4}timeout-minutes:\s*(\d+)\s*$/m.exec(job)?.[1]);
  assert.ok(budget <= 30, `the budget (${budget} min) is the per-run cost ceiling; raising it is Fronk's call`);
  assert.ok(timeout <= 40, `the job timeout (${timeout} min) bounds the worst run at 8 vCPU`);

  // A rebase or a push that leaves the changed lines alone reuses every
  // result: Stryker's incremental files, cached per pull request branch only.
  // The restore half runs before the run and the save half after it (#6768:
  // no combined actions/cache under .depot, whose post step saves).
  const cacheAt = steps.findIndex((step) => /uses:\s*actions\/cache\/restore@/.test(step));
  const saveAt = steps.findIndex((step) => /uses:\s*actions\/cache\/save@/.test(step));
  assert.ok(cacheAt !== -1 && cacheAt < runAt, 'the incremental files are restored before the run');
  assert.ok(saveAt > runAt, 'and saved after it, in a separate step');
  const cache = steps[cacheAt];
  const save = steps[saveAt];
  const pinned = /uses:\s*actions\/cache\/restore@([0-9a-f]{40})\b/.exec(cache)?.[1];
  assert.ok(pinned, 'actions/cache/restore must be SHA-pinned');
  assert.match(read(SETUP), new RegExp(`actions/cache/restore@${pinned}\\b`), 'the same actions/cache pin as the install');
  assert.match(save, new RegExp(`uses:\\s*actions/cache/save@${pinned}\\b`), 'the save half of the same pin');
  assert.match(cache, /path:\s*\.stryker-reports\/incremental-\*\.json\s*$/m);
  assert.match(save, /path:\s*\.stryker-reports\/incremental-\*\.json\s*$/m);
  // Keyed on the pull request number, not the branch: a branch name can be
  // another's prefix (fix/agent-guard-lows-6503 and fix/agent-guard-lows-6503-r2).
  const key = /^\s*key:\s*(.+?)\s*$/m.exec(cache)?.[1];
  assert.equal(key, 'mutation-incremental-pr${{ github.event.pull_request.number }}-${{ github.sha }}');
  assert.equal(/^\s*key:\s*(.+?)\s*$/m.exec(save)?.[1], key, 'saved under the same pull request key');
  // As the combined step's post step did: an exact hit (a re-run) is not saved again.
  assert.match(cache, /^\s{8}id:\s*mutation-cache\s*$/m);
  assert.equal(/^\s*if:\s*(.+?)\s*$/m.exec(save)?.[1], "steps.mutation-cache.outputs.cache-hit != 'true'");
  const restore = /restore-keys:\s*\|\n((?:\s{12}.+\n?)+)/.exec(cache)?.[1] ?? '';
  const restoreKeys = restore.split('\n').map((line) => line.trim()).filter(Boolean);
  assert.deepEqual(restoreKeys, ['mutation-incremental-pr${{ github.event.pull_request.number }}-']);
  // actions/cache matches a restore key as a prefix of a saved key. Saved
  // keys of PR 12, 1234 and 12345 never answer PR 123's restore key.
  const forPr = (template, pr) =>
    template.replace('${{ github.event.pull_request.number }}', String(pr)).replace('${{ github.sha }}', 'f00d');
  assert.ok(forPr(key, 123).startsWith(forPr(restoreKeys[0], 123)), 'a PR restores its own results');
  for (const other of [12, 1234, 12345]) {
    assert.ok(!forPr(key, other).startsWith(forPr(restoreKeys[0], 123)), `PR 123 must not restore PR ${other}'s results`);
  }
  assert.doesNotMatch(cache, /head_ref/, 'no branch name in the cache key');
});

// #6454 Part 2 review (F3): automerge waits for every check and treats any
// non-success as blocking, for less time than the mutation budget. The
// advisory mutation report must neither hold nor block a merge.
test('automerge neither waits on nor blocks on the advisory mutation report, and only that check (#6454)', () => {
  const ci = read(CI);
  const workflowName = /^name:\s*(.+)$/m.exec(ci)?.[1].trim();
  const jobName = /^\s{4}name:\s*(.+)$/m.exec(jobBlock(ci, 'mutation'))?.[1].trim();
  const checkName = `${workflowName} / ${jobName}`;
  assert.equal(checkName, 'CI / mutation · advisory report');

  const automerge = read(AUTOMERGE);
  const filter = /--jq '\.check_runs\[\] \| select\((.+)\) \| \{name, status, conclusion, app: \.app\.id\} \| tojson'/.exec(automerge)?.[1];
  assert.ok(filter, 'automerge must filter the check runs in one select');
  assert.match(filter, /\.name \| contains\("Automerge"\) \| not/, "automerge still skips its own checks");
  assert.ok(filter.includes(`.name != "${checkName}"`), `automerge must skip exactly "${checkName}"`);
  assert.doesNotMatch(filter, /advisory"\)/, 'no substring match: risk-tier and any later advisory check still count');
});

test('ci-gate waits on both app jobs and all three admin jobs, with no serial admin job', () => {
  const gate = jobBlock(read(CI), 'ci-gate');
  const needs = gateDependencies(gate);
  const results = gateResultReferences(gate);
  for (const job of ['app', 'app-checks', 'admin-typecheck', 'admin-lint', 'admin-test']) {
    assert.ok(needs.includes(job), `ci-gate must need ${job}`);
    assert.ok(results.includes(job), `ci-gate must inspect the ${job} result`);
  }
  assert.ok(!needs.includes('admin'), 'the serial admin job is gone, so ci-gate must not need it');
  assert.ok(!needs.includes('app-typecheck'), 'the app type check runs in app-checks, beside the tests (GGC-2237)');
});

// #7345: admin tests read API source and a few shared files as text. #7330
// changed a pinned line of user.service.ts with the admin suite skipped, so
// main stayed green and the next admin pull request failed on a line it never
// touched (#6862 hit the same gap on 21 Nov).
test('admin-test also runs when a file admin tests read outside apps/admin changes (#7345)', () => {
  const ci = read(CI);
  const area = loadAreasManifest().areas.find((entry) => entry.id === 'admin-reads');
  assert.ok(area, 'scripts/ci/areas.json must declare the admin-reads area');
  assert.equal(area.ci, true);
  assert.deepEqual(area.ciJobs, ['admin-test']);
  assert.deepEqual(area.localCommands, [], 'the push gate leaves these runs to CI');
  for (const path of ['apps/api/src/**', 'apps/api/Dockerfile', 'docs/design/icon-names.md', 'e2e/cross-system/e2e-08-missing-conversions.spec.ts']) {
    assert.ok(area.paths.includes(path), `admin-reads must list ${path}`);
  }

  assert.match(
    jobBlock(ci, 'changes'),
    /^ {6}admin-reads: \$\{\{ steps\.filter\.outputs\.admin-reads \}\}\s*$/m,
    'the changes job must expose the admin-reads filter',
  );
  const ifOf = (job) => /^ {4}if:\s*(.+?)\s*$/m.exec(jobBlock(ci, job))?.[1] ?? '';
  assert.match(ifOf('admin-test'), /needs\.changes\.outputs\.admin-reads == 'true'/, 'admin-test must run on admin-reads');
  assert.ok(ifOf('admin-test').startsWith(`${REUSE_SKIP} && (`), 'an identical-tree main push still reuses its result');
  for (const job of ['admin-typecheck', 'admin-lint']) {
    assert.doesNotMatch(ifOf(job), /admin-reads/, `${job} reads none of these files, so it keeps the narrower rule`);
  }

  // Evaluate the conditions, not only their text: an admin-reads-only change
  // runs admin-test and nothing else of the admin jobs, and the reuse still
  // skips it (#7346 review: an AND in place of the OR passed the text checks).
  const only = (filter, reuse = 'false') => {
    const values = { 'needs.changes.outputs.reuse': reuse };
    for (const name of CI_FILTERS) values[`needs.changes.outputs.${name}`] = name === filter ? 'true' : 'false';
    return values;
  };
  assert.equal(ciJobRuns(ifOf('admin-test'), only('admin-reads')), true, 'an admin-reads-only change runs admin-test');
  assert.equal(ciJobRuns(ifOf('admin-test'), only('admin-reads', 'true')), false, 'a reused main push skips admin-test');
  assert.equal(ciJobRuns(ifOf('admin-test'), only('mutation')), false, 'an unrelated area does not run admin-test');
  for (const job of ['admin-typecheck', 'admin-lint']) {
    assert.equal(ciJobRuns(ifOf(job), only('admin-reads')), false, `an admin-reads-only change does not run ${job}`);
  }
});

test('main pushes are never cancelled: concurrency keys on head_ref, falling back to the SHA', () => {
  // head_ref is empty on push, so a push run's group is its own commit SHA and no
  // main commit cancels another. PR runs still key on the branch, so a newer push
  // to a PR cancels its older run. Depot cancels PR runs only through a concurrency
  // group with cancel-in-progress (Depot changelog, 2026-08-19).
  // Perf budgets follows the same rule on the preview lane (#3359 review M1):
  // each push measures only its own diff, so a newer push that cancelled an
  // older one would let the older push's size change reach production unmeasured.
  for (const [workflow, prefix] of [
    [CI, 'ci'],
    [PERF_BUDGETS, 'perf-budgets'],
  ]) {
    assert.match(
      stripComments(read(workflow)),
      new RegExp(
        `^concurrency:\\n  group: ${prefix}-\\$\\{\\{ github\\.head_ref \\|\\| github\\.sha \\}\\}\\n  cancel-in-progress: true$`,
        'm',
      ),
      `${workflow} must key concurrency on head_ref || sha and keep cancel-in-progress: true`,
    );
  }
});

test('devsecops runs one run per lane and commit, and PR runs still cancel their older runs', () => {
  // github.ref separates main, preview, production and the weekly schedule, so a
  // preview or production push can never cancel the main provenance check.
  const devsecops = stripComments(read(DEVSECOPS));
  assert.match(
    devsecops,
    /^concurrency:\n  group: devsecops-\$\{\{ github\.ref \}\}-\$\{\{ github\.head_ref \|\| github\.sha \}\}\n  cancel-in-progress: true$/m,
    'devsecops must key on github.ref and head_ref || sha, with cancel-in-progress: true',
  );
  const group = /^concurrency:\n  group: (.+)\n/m.exec(devsecops)?.[1] ?? '';
  assert.match(group, /github\.ref/, 'the devsecops group must contain github.ref');
});

test('pre-deploy-verify keys each run on its lane and commit, and keeps cancel-in-progress (#5677)', () => {
  // Each push waits only for the services its own diff redeploys, so a newer
  // push that cancelled an older run left the older push's redeploy unverified.
  // Only a second run for the same lane and commit shares the group; it replaces the first.
  assert.match(
    stripComments(read(VERIFY)),
    /^concurrency:\n  group: pre-deploy-verify-\$\{\{ github\.ref \}\}-\$\{\{ github\.sha \}\}\n  cancel-in-progress: true$/m,
    'pre-deploy-verify must key concurrency on github.ref and github.sha, with cancel-in-progress: true',
  );
});

test('pre-deploy-verify gives each lane and commit its own group, and one lane and commit one group (#5677)', () => {
  const group = /^concurrency:\n  group: (.+)$/m.exec(stripComments(read(VERIFY)))?.[1];
  assert.ok(group, 'pre-deploy-verify must declare a workflow concurrency group');
  // Substitute the group's expressions for one run. An expression this test
  // does not model fails here, instead of comparing unsubstituted text.
  const groupOf = (context) =>
    group.replace(/\$\{\{\s*(.*?)\s*\}\}/g, (_, expression) => {
      assert.ok(Object.hasOwn(context, expression), `the group reads ${expression}, which this test does not model`);
      return context[expression];
    });
  const run = (event, ref, sha, id) => ({ 'github.event_name': event, 'github.ref': ref, 'github.sha': sha, 'github.run_id': id });
  const preview = (sha, id) => run('push', 'refs/heads/preview', sha, id);
  const [a, b] = ['a'.repeat(40), 'b'.repeat(40)];
  assert.notEqual(groupOf(preview(a, '1')), groupOf(preview(b, '2')), 'a newer preview push must not cancel an older push run');
  assert.notEqual(
    groupOf(preview(a, '1')),
    groupOf(run('push', 'refs/heads/production', a, '2')),
    "production fast-forwards to a preview commit, so its run must not cancel that commit's preview run",
  );
  // A manual run executes from main: its github.sha is main's commit, not expected_sha.
  assert.notEqual(
    groupOf(preview(a, '1')),
    groupOf(run('workflow_dispatch', 'refs/heads/main', a, '2')),
    'a manual run must not cancel a preview push run of the same commit',
  );
  assert.equal(groupOf(preview(a, '1')), groupOf(preview(a, '2')), 'two runs for one lane and commit share a group, so they never run at once');
});

test('preview promote is batched hourly and promotes the newest release-ready main commit', () => {
  // Depot cost cut (2026-11-11): one preview push an hour at most, not one per
  // merge. The old per-push loop waited on the tip and had to bail when main
  // moved (the 18-minute stall on a superseded commit). The batched job never
  // waits: it walks main newest-first and promotes the first commit that
  // already passes strict readiness, never older than preview.
  const promote = stripComments(read(PROMOTE));
  const on = promote.slice(promote.indexOf('\non:'), promote.indexOf('\nconcurrency:'));
  assert.match(on, /schedule:\s*\n\s*-\s*cron:\s*"17 \* \* \* \*"/, 'preview promote must run hourly');
  assert.doesNotMatch(on, /\bpush:/, 'preview promote must not run on every main push');
  const preview = jobBlock(promote, 'preview');
  assert.match(preview, /if: \$\{\{ github\.event_name == 'schedule' \}\}/, 'only the schedule promotes preview');
  assert.match(preview, /git rev-list --first-parent --max-count=30 origin\/main/, 'walk main newest-first');
  assert.match(preview, /merge-base --is-ancestor origin\/preview "\$COMMIT_SHA"/, 'never move preview backwards');
  assert.match(preview, /node scripts\/release-readiness\.mjs --strict --commit "\$COMMIT_SHA"/, 'strict readiness per candidate');
  assert.doesNotMatch(preview, /\bsleep\b/, 'the batched job never waits on CI');
  assert.match(preview, /git push origin "\$\{target\}:refs\/heads\/preview"/, 'push only the commit that passed');
});

test('app tests are three shards plus a merge that enforces coverage without the shard env', () => {
  const ci = read(CI);
  const app = jobBlock(ci, 'app');
  // tsc and oxlint run in app-checks, beside the shards, on the same paths;
  // CI gate needs both jobs, so a failing tsc still fails the gate (GGC-2237).
  const checks = jobBlock(ci, 'app-checks');
  assert.ok(runLines(checks).includes('npm run typecheck -w @gogocash/mobile'), 'app-checks must run tsc');
  assert.equal(ciJobIf(ci, 'app-checks'), ciJobIf(ci, 'app'), 'app-checks runs exactly when the app tests run');
  assert.doesNotMatch(checks, /continue-on-error/, 'no app-checks step may continue on error');
  const steps = app.split(/\n(?=      - )/);
  const shard = steps.find((step) => step.includes('--shard='));
  const merge = steps.find((step) => step.includes('--merge-reports='));
  assert.ok(shard, 'app must run the shard processes');
  assert.ok(merge, 'app must merge the shard reports');
  assert.match(shard, /VITEST_COVERAGE_SHARD: "1"/, 'the shard step must set VITEST_COVERAGE_SHARD=1');
  assert.doesNotMatch(merge, /VITEST_COVERAGE_SHARD/, 'the merge step must not carry the shard env');
  assert.match(
    merge,
    /npm run test:coverage -w @gogocash\/mobile/,
    'the merge must run the coverage script, which loads the thresholds config',
  );
  assert.match(
    JSON.parse(read('apps/app/package.json')).scripts['test:coverage'],
    /--coverage\b/,
    'test:coverage must carry --coverage, so the merge step runs with coverage',
  );
});

test('the app merge fails closed: exactly three reports, no continue-on-error, no threshold override', () => {
  const app = jobBlock(read(CI), 'app');
  assert.doesNotMatch(app, /continue-on-error/, 'no app step may continue on error');
  const merge = app.split(/\n(?=      - )/).find((step) => step.includes('--merge-reports='));
  assert.ok(merge, 'app must merge the shard reports');
  assert.doesNotMatch(merge, /--coverage\.thresholds/, 'the merge command must not override the thresholds');
  assert.doesNotMatch(merge, /--coverage\.enabled=false/, 'the merge command must not disable coverage');
  assert.match(merge, /-eq 3 \]/, 'the merge must refuse unless exactly three reports exist');
  assert.match(merge, /expected 3 shard reports, found/, 'the refusal must report the count it found');
  assert.ok(merge.indexOf('-eq 3') < merge.indexOf('--merge-reports='), 'the count check must run before the merge');
});

test('the shard step clears old reports, waits on every shard, and fails if any shard fails', () => {
  const app = jobBlock(read(CI), 'app');
  const shard = app.split(/\n(?=      - )/).find((step) => step.includes('--shard='));
  assert.ok(shard, 'app must run the shard processes');
  const clear = shard.indexOf('rm -rf apps/app/.vitest-reports');
  assert.ok(
    clear > 0 && clear < shard.indexOf('npm run test:coverage'),
    'old reports must be removed before any shard starts',
  );
  assert.match(shard, /for pid in "\$\{pids\[@\]\}"; do\s+wait "\$pid" \|\| failed=1/, 'every shard pid must be waited on');
  assert.match(shard, /if \[ "\$failed" -ne 0 \]; then[\s\S]*?exit 1/, 'any failed shard must exit 1');
});

test('VITEST_COVERAGE_SHARD appears once, in the shard step env only', () => {
  const body = stripComments(read(CI));
  assert.equal((body.match(/VITEST_COVERAGE_SHARD/g) ?? []).length, 1, 'the env flag must appear exactly once in ci.yml');
  const shard = jobBlock(read(CI), 'app').split(/\n(?=      - )/).find((step) => step.includes('--shard='));
  assert.match(shard, /^        env:\n          VITEST_COVERAGE_SHARD: "1"$/m, 'the flag must be set in the shard step env');
});

test('the coverage config skips thresholds only when both the env flag and --shard are present', () => {
  assert.match(
    read('apps/app/vitest.coverage.config.ts'),
    /process\.env\.VITEST_COVERAGE_SHARD === "1" &&\s*process\.argv\.some\(\(a\) => a === "--shard" \|\| a\.startsWith\("--shard="\)\)/,
    'the skip must need the env flag and a --shard argument',
  );
});

test('shard reports stay out of git', () => {
  assert.match(read('.gitignore'), /^apps\/app\/\.vitest-reports\/$/m, 'the shard report folder must be gitignored');
});

test('coverage thresholds keep their floors and apply unless a shard runs', () => {
  const config = read('apps/app/vitest.coverage.config.ts');
  assert.match(config, /process\.env\.VITEST_COVERAGE_SHARD === "1"/, 'only the shard env may skip thresholds');
  for (const [metric, floor] of [
    ['statements', 70],
    ['branches', 62],
    ['functions', 66],
    ['lines', 71],
  ]) {
    assert.match(config, new RegExp(`${metric}: ${floor},`), `the ${metric} floor must stay at ${floor}`);
  }
});

test('the api test shards run test:ci with 4 workers, and the local test script keeps 2', () => {
  for (let index = 1; index <= API_SHARDS; index += 1) {
    const words = apiShardJestWords(workflowStepScript(read(CI), `Run shard ${index} of ${API_SHARDS}`));
    assert.deepEqual(words.slice(0, 6), ['npm', 'run', 'test:ci', '-w', 'gogocash-api', '--'], `shard ${index} must run the CI script`);
  }
  const scripts = JSON.parse(read('apps/api/package.json')).scripts;
  assert.match(scripts['test:ci'], /--maxWorkers=4\b/, 'test:ci must use 4 workers');
  assert.match(scripts['test:ci'], /--coverage\b/, 'test:ci must keep the coverage flag');
  assert.match(scripts['test:ci'], /--workerIdleMemoryLimit=1GB/, 'test:ci must keep the memory guard');
  assert.match(scripts.test, /--maxWorkers=2\b/, 'the local test script must keep 2 workers');
});

test('the api test shards ride the 4-vCPU runner (#7020 cut 1)', () => {
  // In their last 12 pull request runs on depot-ubuntu-24.04-8 (24-25 Nov
  // 2026), the shards used 57% to 60% of the CPU on average and peaked at 26%
  // of its 32 GB, which is 52% of the 4-vCPU box's 16 GB. test:ci pins
  // --maxWorkers=4 (the test above), so the 4-vCPU box runs the same four jest
  // workers; jest's own default, availableParallelism() - 1, would run three.
  // The join, api-test, already rides -4 (short installed jobs, below).
  const ci = read(CI);
  for (const job of apiShardJobs()) {
    assert.match(
      jobBlock(ci, job),
      /^\s{4}runs-on:\s*depot-ubuntu-24\.04-4\s*$/m,
      `${job} must run on depot-ubuntu-24.04-4`,
    );
  }
});

test('api · tests shard count: three shard jobs run jest --shard=1/3, 2/3 and 3/3, and the join expects three', () => {
  const ci = read(CI);
  const jobs = [...stripComments(ci).matchAll(/^ {2}(api-test-shard[^:\s]*):\s*$/gm)].map((match) => match[1]);
  assert.deepEqual(jobs, apiShardJobs(), `ci.yml must define exactly ${API_SHARDS} api test shard jobs, numbered from 1`);
  for (const [i, job] of jobs.entries()) {
    const index = i + 1;
    const block = jobBlock(ci, job);
    assert.match(block, new RegExp(`^ {4}name: api · tests \\(shard ${index}/${API_SHARDS}\\)$`, 'm'));
    const words = shellWords(workflowStepScript(ci, `Run shard ${index} of ${API_SHARDS}`));
    assert.deepEqual(
      words.filter((word) => word.startsWith('--shard')),
      [`--shard=${index}/${API_SHARDS}`],
      `${job} must run its own slice and no other`,
    );
  }
  const join = stepBlock(jobBlock(ci, 'api-test'), 'Join the shards and enforce the coverage thresholds');
  assert.match(join, new RegExp(`join --shards ${API_SHARDS} `), `the join must expect ${API_SHARDS} shards`);
});

test('api · tests: every api spec file is assigned to exactly one shard (jest\'s split of the real list, and the join\'s exactly-once check)', () => {
  // The spec files jest finds; scripts/ci/api-test-shards.test.mjs pins this
  // list, and jestShard, to jest's own --listTests with and without --shard.
  const files = apiSpecFiles();
  assert.ok(files.includes('auth/auth.service.spec.ts'), 'the list must hold the api spec files');
  assert.ok(files.every((file) => file.endsWith('.spec.ts')), 'only spec files');
  assert.equal(new Set(files).size, files.length, 'no file twice');
  const shards = Array.from({ length: API_SHARDS }, (_, i) => ({ index: i + 1, testFiles: jestShard(files, i + 1, API_SHARDS) }));
  assert.deepEqual(partitionErrors(files, shards), [], 'every spec file must land in exactly one shard');
  assert.deepEqual(shards.flatMap((shard) => shard.testFiles).sort(), files);
  const sizes = shards.map((shard) => shard.testFiles.length);
  assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1, `the slices must differ by at most one file: ${sizes}`);

  // The join's check, on the same list: a dropped file, a file run twice and a
  // file jest does not list are each an error that names the file.
  const [first] = shards[1].testFiles;
  const dropped = shards.map((shard) => (shard.index === 2 ? { ...shard, testFiles: shard.testFiles.slice(1) } : shard));
  assert.deepEqual(partitionErrors(files, dropped), [`${first} ran in no shard`]);
  const twice = shards.map((shard) => (shard.index === 3 ? { ...shard, testFiles: [...shard.testFiles, first] } : shard));
  assert.deepEqual(partitionErrors(files, twice), [`${first} ran 2 times, in shards 2, 3`]);
  const unknown = shards.map((shard) => (shard.index === 1 ? { ...shard, testFiles: [...shard.testFiles, 'gone.spec.ts'] } : shard));
  assert.deepEqual(partitionErrors(files, unknown), ['gone.spec.ts ran in shard 1, but jest does not list it']);
});

test('api · tests: the join needs every shard and fails unless each one succeeded', () => {
  const ci = read(CI);
  const join = jobBlock(ci, 'api-test');
  assert.match(join, /^ {4}name: api · tests$/m, 'the join keeps the name of the job it replaced');
  assert.deepEqual(gateDependencies(join), ['changes', ...apiShardJobs()], 'the join must need every shard');
  // always(): a failed shard fails the join instead of skipping it. The rest
  // is the shards' condition, so the join is skipped exactly when they are.
  assert.equal(/^ {4}if:\s*(.+?)\s*$/m.exec(join)?.[1], `always() && ${REUSE_SKIP} && (${API_TESTS_IF})`);
  assert.doesNotMatch(join, /continue-on-error/);
  assert.doesNotMatch(join, /^ {8}if:/m, 'no step of the join may be skipped');

  const steps = jobSteps(join);
  assert.match(steps[0], /^ {6}- name: Require every shard to have passed$/m, 'the shard results come first');
  assert.deepEqual(gateResultReferences(steps[0]), apiShardJobs(), 'it must read every shard result, once each');
  assert.match(steps[0], /set -euo pipefail/);
  assert.match(
    steps[0],
    /for r in "\$\{results\[@\]\}"; do\s+if \[ "\$r" != success \]; then\s+echo "::error::[^"\n]+"\s+exit 1/,
    'anything but success (failure, cancelled, skipped) must fail the join',
  );
  const download = stepBlock(join, "Download every shard's coverage and file lists");
  assert.match(download, /^ {8}uses: actions\/download-artifact@[0-9a-f]{40}\s*$/m);
  assert.match(download, new RegExp(`^ {10}pattern: ${SHARD_ARTIFACT}\\*$`, 'm'));
  assert.match(download, /^ {10}path: \$\{\{ runner\.temp \}\}\/api-test-shards$/m);
  assert.doesNotMatch(download, /merge-multiple/, 'each shard keeps its own folder, the one the join reads');
  const plan = stepBlock(join, 'Pick the api spec files');
  assert.equal(runLines(plan)[0], API_PLAN_RUN, 'the join plans as the shards do');
  assert.match(plan, /^ {8}id: plan$/m);
  assert.match(plan, /^ {10}EVENT: \$\{\{ github\.event_name \}\}$/m);
  assert.match(join, /^ {4}outputs:\n {6}scope: \$\{\{ steps\.plan\.outputs\.scope \}\}$/m, 'CI gate reads the scope the join planned');
  assert.equal(
    workflowStepScript(ci, 'List every api spec file'),
    [
      ...API_SCOPE_LINES,
      'npm run test:ci -w gogocash-api -- --listTests --json --outputFile="$RUNNER_TEMP/api-spec-files.json" "${SCOPE[@]}"',
    ].join('\n'),
    "the join takes jest's own list, from the shards' command without --shard",
  );
  assert.equal(
    runLines(stepBlock(join, 'Join the shards and enforce the coverage thresholds'))[0],
    `node scripts/ci/api-test-shards.mjs join --shards ${API_SHARDS} --dir "$RUNNER_TEMP/api-test-shards" --list "$RUNNER_TEMP/api-spec-files.json" --plan ${API_PLAN}`,
  );
  const order = [
    'Require every shard to have passed',
    "Download every shard's coverage and file lists",
    'Pick the api spec files',
    'List every api spec file',
    'Join the shards and enforce the coverage thresholds',
  ].map((name) => steps.findIndex((step) => step.includes(`- name: ${name}`)));
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'results, download, plan, list, then join');
  assert.equal(order.at(-1), steps.length - 1, 'the join is the last step');
});

test('api · tests: only the join installs one workspace, the api, from the same clean tree (GGC-2237)', () => {
  // The join runs after every shard, so its install is on the api path. It
  // lists jest's spec files and merges coverage with jest's own reporter, so
  // the api workspace and the root are all it needs: about 30 s against about
  // 90 s for the whole monorepo.
  const setup = read(SETUP);
  assert.match(setup, /^ {2}workspace:\n(?: {4}.+\n)*? {4}default:\s*""\s*$/m, 'workspace must default to empty: the whole monorepo');
  // Both pins read the install step itself: the input moved to any other step
  // would leave the join on the full install, about a minute slower.
  const install = compositeSteps(setup).find((step) => stepTitle(step) === 'Install (root, workspace-aware)');
  assert.ok(install, 'the composite must have its install step');
  assert.match(
    install,
    /^ {6}run: npm ci --include=dev \$\{INSTALL_WORKSPACE:\+--workspace="\$INSTALL_WORKSPACE" --ignore-scripts\}$/m,
    'an empty workspace must run the plain npm ci --include=dev',
  );
  assert.match(install, /^ {8}INSTALL_WORKSPACE: \$\{\{ inputs\.workspace \}\}$/m, 'the install step must read the input');
  const users = activeSteps()
    .filter(({ step }) => usesSetup(step) && setupStepInputs(step).workspace !== undefined)
    .map((place) => `${placeOf(place)} -> ${setupStepInputs(place.step).workspace}`);
  assert.deepEqual(users, [`${CI} api-test: ${SETUP_USES} -> gogocash-api`], 'only the api join installs one workspace');
});

test('api · tests: CI gate needs the join and every shard', () => {
  const gate = jobBlock(read(CI), 'ci-gate');
  for (const job of ['api-test', ...apiShardJobs()]) {
    assert.ok(gateDependencies(gate).includes(job), `ci-gate must need ${job}`);
    assert.ok(gateResultReferences(gate).includes(job), `ci-gate must inspect the ${job} result`);
  }
});

test('api · tests: the coverage threshold is still enforced: a shard skips it only with --shard, and the join enforces apps/api\'s thresholds on the merged coverage', () => {
  // Only the shard steps turn the thresholds off, each with its --shard flag
  // (the flag list is pinned below), and nothing else passes thresholds.
  const ci = stripComments(read(CI));
  assert.equal((ci.match(/--coverageThreshold/g) ?? []).length, API_SHARDS, 'only the shard steps may pass --coverageThreshold');
  for (let index = 1; index <= API_SHARDS; index += 1) {
    const words = shellWords(workflowStepScript(read(CI), `Run shard ${index} of ${API_SHARDS}`));
    assert.ok(words.includes("--coverageThreshold='{}'") && words.includes(`--shard=${index}/${API_SHARDS}`));
  }
  const { jest, scripts } = JSON.parse(read('apps/api/package.json'));
  assert.match(scripts['test:ci'], /--coverage\b/, 'test:ci must keep collecting coverage');
  for (const [metric, floor] of [
    ['statements', 70],
    ['branches', 53],
    ['functions', 74],
    ['lines', 71],
  ]) {
    assert.ok(jest.coverageThreshold.global[metric] >= floor, `the api ${metric} threshold must stay at ${floor} or more`);
  }
  // The join reads the thresholds from apps/api's jest block and enforces them
  // with jest's own CoverageReporter; scripts/ci/api-test-shards.test.mjs runs
  // that check for real, at and below the thresholds.
  const join = read('scripts/ci/api-test-shards.mjs');
  assert.match(join, /new CoverageReporter\(\{ coverageThreshold: config\.coverageThreshold \}, \{\}\)/);
  assert.match(join, /reporter\._checkThreshold\(map\);/);
  assert.match(join, /return reporter\.getLastError\(\);/);
  assert.match(
    join,
    /const thresholdError = enforceThresholds\(merged\.coverage, repoRoot\);\n\s+if \(thresholdError\) errors\.push\(/,
    'a threshold miss must fail the join',
  );
});

test('api · tests: each shard job is the old api-test job plus the shard flags, with nothing that could skip or soften it', () => {
  const ci = read(CI);
  const normalized = apiShardJobs().map((job, i) => {
    const index = i + 1;
    return jobBlock(ci, job)
      .replaceAll(`${SHARD_ARTIFACT}${index}`, `${SHARD_ARTIFACT}<i>`)
      .replaceAll(`shard ${index}/${API_SHARDS}`, `shard <i>/${API_SHARDS}`)
      .replaceAll(`--shard=${index}/${API_SHARDS}`, `--shard=<i>/${API_SHARDS}`)
      .replaceAll(`Run shard ${index} of`, 'Run shard <i> of')
      .trimEnd();
  });
  for (const block of normalized.slice(1)) assert.equal(block, normalized[0], 'the shard jobs must differ only in their index');

  for (const [i, job] of apiShardJobs().entries()) {
    const index = i + 1;
    const block = jobBlock(ci, job);
    assert.match(block, /^ {4}needs: changes$/m);
    assert.equal(/^ {4}if:\s*(.+?)\s*$/m.exec(block)?.[1], `${REUSE_SKIP} && (${API_TESTS_IF})`, `${job} keeps the old api-test paths condition`);
    assert.match(block, /^ {4}timeout-minutes: 20$/m);
    assert.doesNotMatch(block, /continue-on-error|\|\| true|set \+e/, `${job} must fail when its tests fail`);
    assert.doesNotMatch(block, /^ {8}if:/m, `no step of ${job} may be skipped`);
    const steps = jobSteps(block);
    assert.equal(steps.length, 5, `${job}: checkout, setup, the plan, the tests, the upload`);
    assert.match(steps[0], /^ {6}- uses: actions\/checkout@[0-9a-f]{40} /);
    assert.match(steps[0], /^ {10}fetch-depth: 2$/m, `${job}: the plan reads the merge commit's first parent`);
    assert.match(steps[1], /^ {6}- uses: \.\/\.depot\/actions\/setup-node-monorepo\s*$/);
    assert.match(steps[2], /^ {6}- name: Pick the api spec files$/m);
    assert.equal(runLines(steps[2])[0], API_PLAN_RUN, `${job} plans from the event and the change`);
    assert.match(steps[2], /^ {10}EVENT: \$\{\{ github\.event_name \}\}$/m);
    const script = workflowStepScript(ci, `Run shard ${index} of ${API_SHARDS}`);
    assert.deepEqual(script.split('\n').slice(0, API_SCOPE_LINES.length), API_SCOPE_LINES, `${job} reads the plan's jest arguments, failing if it cannot`);
    assert.deepEqual(
      apiShardJestWords(script),
      ['npm', 'run', 'test:ci', '-w', 'gogocash-api', '--', ...apiShardFlags(index), '"${SCOPE[@]}"'],
      `${job} must run test:ci with the shard flags and the plan's scope, and nothing else`,
    );
    const upload = steps[4];
    assert.match(upload, /^ {8}uses: actions\/upload-artifact@[0-9a-f]{40} /m);
    assert.match(upload, new RegExp(`^ {10}name: ${SHARD_ARTIFACT}${index}$`, 'm'), 'the name the join downloads and reads');
    for (const file of ['coverage-final.json', SHARD_REPORT]) {
      assert.match(upload, new RegExp(`^ {12}\\$\\{\\{ runner\\.temp \\}\\}/api-test-shard/${escapeRegExp(file)}$`, 'm'));
    }
    assert.match(upload, /^ {10}if-no-files-found: error$/m);
  }
});

test('api · tests: the shard reporter lists the spec files run and the source files loaded, and refuses to run outside a shard', () => {
  const dir = mkdtempSync(join(tmpdir(), 'api-shard-reporter-'));
  try {
    const rootDir = '/runner/apps/api/src';
    const config = {
      shard: { shardIndex: 2, shardCount: 3 },
      collectCoverage: true,
      coverageProvider: 'babel',
      coverageDirectory: dir,
      rootDir,
    };
    assert.throws(() => new ApiTestShardReporter({ ...config, shard: undefined }), /--shard/);
    assert.throws(() => new ApiTestShardReporter({ ...config, collectCoverage: false }), /--coverage/);
    assert.throws(() => new ApiTestShardReporter({ ...config, coverageProvider: 'v8' }), /babel/);

    const reporter = new ApiTestShardReporter(config);
    reporter.onTestResult({}, { testFilePath: `${rootDir}/b/b.spec.ts`, coverage: { [`${rootDir}/b/b.ts`]: {}, [`${rootDir}/shared.ts`]: {} } });
    reporter.onTestResult({}, { testFilePath: `${rootDir}/a/a.spec.ts`, coverage: { [`${rootDir}/shared.ts`]: {} } });
    reporter.onTestResult({}, { testFilePath: `${rootDir}/c.spec.ts` });
    const results = {
      numTotalTestSuites: 3,
      numPassedTestSuites: 2,
      numFailedTestSuites: 0,
      numPendingTestSuites: 1,
      numRuntimeErrorTestSuites: 0,
      numTotalTests: 9,
      numPassedTests: 7,
      numFailedTests: 0,
      numPendingTests: 2,
      numTodoTests: 0,
      snapshot: { failure: false },
      wasInterrupted: false,
    };
    reporter.onRunComplete(new Set(), results);
    assert.equal(reporter.getLastError(), undefined);
    const report = JSON.parse(readFileSync(join(dir, SHARD_REPORT), 'utf8'));
    assert.deepEqual(report.shard, { index: 2, count: 3 });
    assert.equal(report.rootDir, rootDir);
    assert.deepEqual(report.testFiles, ['a/a.spec.ts', 'b/b.spec.ts', 'c.spec.ts']);
    assert.deepEqual(report.loadedFiles, ['b/b.ts', 'shared.ts']);
    assert.deepEqual(reportErrors(report, 2, 3), [], 'a passing shard has no report errors');

    // A report it cannot write is a reporter error, which fails the jest run.
    const unwritable = new ApiTestShardReporter({ ...config, coverageDirectory: join(dir, SHARD_REPORT) });
    unwritable.onRunComplete(new Set(), results);
    assert.ok(unwritable.getLastError(), 'a report that was not written must fail the shard');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('api · tests: a shard report passes only for its own shard, with no failure and a file per suite', () => {
  const zero = Object.fromEntries(
    ['numFailedTestSuites', 'numRuntimeErrorTestSuites', 'numFailedTests', 'numTodoTests'].map((key) => [key, 0]),
  );
  const report = {
    shard: { index: 1, count: 3 },
    results: {
      ...zero,
      numTotalTestSuites: 2,
      numPassedTestSuites: 1,
      numPendingTestSuites: 1,
      numTotalTests: 5,
      numPassedTests: 4,
      numPendingTests: 1,
      snapshotFailure: false,
      wasInterrupted: false,
      runExecError: null,
    },
    testFiles: ['a.spec.ts', 'b.spec.ts'],
    loadedFiles: ['a.ts'],
  };
  assert.deepEqual(reportErrors(report, 1, 3), []);
  const with_ = (results) => ({ ...report, results: { ...report.results, ...results } });
  assert.deepEqual(reportErrors(report, 2, 3), ['shard 2/3: its report is for shard 1/3']);
  assert.deepEqual(reportErrors(with_({ numFailedTests: 1, numFailedTestSuites: 1 }), 1, 3), [
    'shard 1/3: numFailedTests is 1',
    'shard 1/3: numFailedTestSuites is 1',
  ]);
  assert.deepEqual(reportErrors(with_({ numRuntimeErrorTestSuites: 1 }), 1, 3), ['shard 1/3: numRuntimeErrorTestSuites is 1']);
  assert.deepEqual(reportErrors(with_({ wasInterrupted: true }), 1, 3), ['shard 1/3: the run was interrupted']);
  assert.deepEqual(reportErrors(with_({ snapshotFailure: true }), 1, 3), ['shard 1/3: a snapshot failed']);
  assert.deepEqual(reportErrors(with_({ runExecError: 'boom' }), 1, 3), ['shard 1/3: the run failed: boom']);
  assert.deepEqual(reportErrors({ ...report, testFiles: ['a.spec.ts'] }, 1, 3), [
    'shard 1/3: it lists 1 spec files, but jest counted 2 suites',
  ]);
  assert.deepEqual(reportErrors(with_({ numPassedTests: undefined }), 1, 3), ['shard 1/3: the report has no numPassedTests']);
});

test('api · tests: the join merges shard coverage as one run builds it, and refuses maps that do not line up', () => {
  const at = (line) => ({ start: { line, column: 0 }, end: { line, column: 9 } });
  // A file's map: statements on `lines`, one function, one two-way branch.
  const coverage = (lines, s, f, b) => ({
    path: '/runner/apps/api/src/x.ts',
    statementMap: Object.fromEntries(lines.map((line, i) => [String(i), at(line)])),
    fnMap: { 0: { name: 'f', decl: at(1), loc: at(1), line: 1 } },
    branchMap: { 0: { type: 'if', loc: at(2), locations: [at(2), at(3)], line: 2 } },
    s: Object.fromEntries(s.map((hits, i) => [String(i), hits])),
    f: { 0: f },
    b: { 0: b },
  });
  // A loaded file's map has three statements; the zero-hit map jest builds
  // for a file no test loaded has two that do not line up with them.
  const loaded = (s, f, b) => coverage([1, 2, 3], s, f, b);
  const notLoaded = () => coverage([1, 3], [0, 0], 0, [0, 0]);
  const shard = (index, files, loadedFiles) => ({ index, coverage: files, loaded: new Set(loadedFiles) });
  const shards = [
    shard(1, { 'x.ts': loaded([1, 0, 2], 1, [1, 0]), 'y.ts': notLoaded() }, ['x.ts']),
    shard(2, { 'x.ts': notLoaded(), 'y.ts': notLoaded() }, []),
    shard(3, { 'x.ts': loaded([0, 4, 0], 2, [0, 3]), 'y.ts': notLoaded() }, ['x.ts', 'types.ts']),
  ];
  const { coverage: merged, errors } = mergeCoverage(shards);
  assert.deepEqual(errors, []);
  assert.deepEqual(Object.keys(merged), ['x.ts', 'y.ts'], 'a loaded file with no map in any shard stays out, as in one run');
  assert.deepEqual(merged['x.ts'].statementMap, loaded([0, 0, 0], 0, [0, 0]).statementMap, "the loaded map, not shard 2's zero-hit map");
  assert.deepEqual(merged['x.ts'].s, { 0: 1, 1: 4, 2: 2 }, 'hits add up index by index');
  assert.deepEqual(merged['x.ts'].f, { 0: 3 });
  assert.deepEqual(merged['x.ts'].b, { 0: [1, 3] });
  assert.deepEqual(merged['y.ts'], notLoaded(), 'a file no shard loaded keeps the zero-hit map');
  assert.deepEqual(shards[0].coverage['x.ts'].s, { 0: 1, 1: 0, 2: 2 }, 'the merge leaves the shard maps alone');

  const differs = [shards[0], shards[1], shard(3, { 'x.ts': coverage([1, 2, 4], [0, 1, 0], 0, [0, 0]) }, ['x.ts'])];
  assert.deepEqual(mergeCoverage(differs).errors, ['x.ts: the shards that loaded it built different coverage maps']);
  const missing = [shards[0], shards[1], shard(3, {}, ['x.ts'])];
  assert.deepEqual(mergeCoverage(missing).errors, ['x.ts: shards 1, 3 loaded it, but only some of them have its coverage']);
  const zeroDiffers = [shard(1, { 'y.ts': notLoaded() }, []), shard(2, { 'y.ts': coverage([1, 4], [0, 0], 0, [0, 0]) }, [])];
  assert.deepEqual(mergeCoverage(zeroDiffers).errors, ["y.ts: no shard loaded it, but the shards' zero-hit maps differ"]);
});

test('api · tests: the join fails on a missing shard, a failed shard, a stray shard, or a spec file run twice', () => {
  const dir = mkdtempSync(join(tmpdir(), 'api-shards-join-'));
  try {
    // Jest's list holds this checkout's paths; the reports hold the runner's.
    const apiRoot = resolve(repoRoot, 'apps/api', JSON.parse(read('apps/api/package.json')).jest.rootDir);
    const runnerRoot = '/runner/apps/api/src';
    const files = [['a.spec.ts'], ['b.spec.ts'], ['c.spec.ts']];
    const counts = (n) => ({
      numTotalTestSuites: n,
      numPassedTestSuites: n,
      numFailedTestSuites: 0,
      numPendingTestSuites: 0,
      numRuntimeErrorTestSuites: 0,
      numTotalTests: n,
      numPassedTests: n,
      numFailedTests: 0,
      numPendingTests: 0,
      numTodoTests: 0,
      snapshotFailure: false,
      wasInterrupted: false,
      runExecError: null,
    });
    const writeShard = (index, testFiles, results = counts(testFiles.length)) => {
      const folder = join(dir, `${SHARD_ARTIFACT}${index}`);
      mkdirSync(folder, { recursive: true });
      const report = { shard: { index, count: 3 }, rootDir: runnerRoot, results, testFiles, loadedFiles: [] };
      writeFileSync(join(folder, SHARD_REPORT), JSON.stringify(report));
      writeFileSync(join(folder, 'coverage-final.json'), '{}');
    };
    const list = join(dir, 'list.json');
    writeFileSync(list, JSON.stringify(files.flat().map((file) => join(apiRoot, file))));
    const fullPlan = join(dir, 'plan.json');
    writeFileSync(fullPlan, JSON.stringify({ scope: 'full', reason: 'a push run takes every spec', total: 3, specs: [] }));
    const run = () => {
      const lines = [];
      const code = apiTestShardsMain(['join', '--shards', '3', '--dir', dir, '--list', list, '--plan', fullPlan], {
        log: (line) => lines.push(line),
        error: (line) => lines.push(line),
      });
      return { code, out: lines.join('\n') };
    };

    files.forEach((testFiles, i) => writeShard(i + 1, testFiles));
    rmSync(join(dir, `${SHARD_ARTIFACT}2`), { recursive: true });
    let result = run();
    assert.equal(result.code, 1);
    assert.match(result.out, /::error::the report of shard 2\/3 is missing/);
    assert.match(result.out, /::error::b\.spec\.ts ran in no shard/);

    writeShard(2, ['b.spec.ts'], { ...counts(1), numFailedTests: 1, numFailedTestSuites: 1 });
    result = run();
    assert.equal(result.code, 1);
    assert.match(result.out, /::error::shard 2\/3: numFailedTests is 1/);

    writeShard(2, ['b.spec.ts', 'a.spec.ts']);
    result = run();
    assert.equal(result.code, 1);
    assert.match(result.out, /::error::a\.spec\.ts ran 2 times, in shards 1, 2/);

    writeShard(2, ['b.spec.ts']);
    writeShard(4, []);
    result = run();
    assert.equal(result.code, 1);
    assert.match(result.out, /::error::api-test-shard-4 is not one of the 3 shards/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('api · tests: the join fails when no shard loaded a source file or the merged coverage has no files', () => {
  // Jest's threshold check passes both: its global group checks nothing on a
  // map with no files, and a file with no statements counts as 100%.
  const dir = mkdtempSync(join(tmpdir(), 'api-shards-empty-'));
  try {
    const apiRoot = resolve(repoRoot, 'apps/api', JSON.parse(read('apps/api/package.json')).jest.rootDir);
    const runnerRoot = '/runner/apps/api/src';
    const specs = ['a.spec.ts', 'b.spec.ts', 'c.spec.ts'];
    const list = join(dir, 'list.json');
    writeFileSync(list, JSON.stringify(specs.map((file) => join(apiRoot, file))));
    const fullPlan = join(dir, 'plan.json');
    writeFileSync(fullPlan, JSON.stringify({ scope: 'full', reason: 'a push run takes every spec', total: 3, specs: [] }));
    const results = {
      numTotalTestSuites: 1,
      numPassedTestSuites: 1,
      numFailedTestSuites: 0,
      numPendingTestSuites: 0,
      numRuntimeErrorTestSuites: 0,
      numTotalTests: 1,
      numPassedTests: 1,
      numFailedTests: 0,
      numPendingTests: 0,
      numTodoTests: 0,
      snapshotFailure: false,
      wasInterrupted: false,
      runExecError: null,
    };
    const writeShards = (loadedFiles, coverage) =>
      specs.forEach((spec, i) => {
        const folder = join(dir, `${SHARD_ARTIFACT}${i + 1}`);
        mkdirSync(folder, { recursive: true });
        const report = { shard: { index: i + 1, count: 3 }, rootDir: runnerRoot, results, testFiles: [spec], loadedFiles };
        writeFileSync(join(folder, SHARD_REPORT), JSON.stringify(report));
        writeFileSync(join(folder, 'coverage-final.json'), JSON.stringify(coverage));
      });
    const run = () => {
      const lines = [];
      const code = apiTestShardsMain(['join', '--shards', '3', '--dir', dir, '--list', list, '--plan', fullPlan], {
        log: (line) => lines.push(line),
        error: (line) => lines.push(line),
      });
      return { code, out: lines.join('\n') };
    };

    // The first pass's reproduction: three passing shards, each spec file run
    // once, every coverage-final.json `{}` and no source file loaded.
    writeShards([], {});
    let result = run();
    assert.equal(result.code, 1, result.out);
    assert.match(result.out, /::error::no shard loaded a source file/);
    assert.match(result.out, /::error::the merged coverage has no files/);
    assert.doesNotMatch(result.out, /meets the thresholds/);

    // A loaded file no shard has a map for stays out, as in one run: empty.
    writeShards(['x.ts'], {});
    result = run();
    assert.equal(result.code, 1, result.out);
    assert.doesNotMatch(result.out, /no shard loaded a source file/);
    assert.match(result.out, /::error::the merged coverage has no files/);

    // Only a zero-hit map with nothing in it: 100% to jest, loaded by no test.
    const nothing = { path: `${runnerRoot}/y.ts`, statementMap: {}, fnMap: {}, branchMap: {}, s: {}, f: {}, b: {} };
    writeShards([], { [`${runnerRoot}/y.ts`]: nothing });
    result = run();
    assert.equal(result.code, 1, result.out);
    assert.match(result.out, /::error::no shard loaded a source file/);
    assert.doesNotMatch(result.out, /the merged coverage has no files/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('api · tests: the merge refuses hit counts that are missing or not whole numbers, so no NaN or string reaches the thresholds', () => {
  const at = (line) => ({ start: { line, column: 0 }, end: { line, column: 9 } });
  const map = (s, f = { 0: 1 }, b = { 0: [1, 0] }) => ({
    statementMap: { 0: at(1), 1: at(2), 2: at(3) },
    fnMap: { 0: { name: 'f', decl: at(1), loc: at(1), line: 1 } },
    branchMap: { 0: { type: 'if', loc: at(2), locations: [at(2), at(3)], line: 2 } },
    s,
    f,
    b,
  });
  const merge = (second, loaded = ['x.ts']) =>
    mergeCoverage([
      { index: 1, coverage: { 'x.ts': map({ 0: 1, 1: 0, 2: 2 }) }, loaded: new Set(loaded) },
      { index: 2, coverage: { 'x.ts': second }, loaded: new Set(loaded) },
    ]);
  const fine = merge(map({ 0: 0, 1: 4, 2: 0 }, { 0: 2 }, { 0: [0, 3] }));
  assert.deepEqual(fine.errors, []);
  assert.deepEqual(fine.coverage['x.ts'].s, { 0: 1, 1: 4, 2: 2 });

  const noS = map({});
  delete noS.s;
  const noF = map({ 0: 0, 1: 0, 2: 0 });
  delete noF.f;
  for (const [second, problem] of [
    // The first pass's NaN: `+=` added the count shard 2 does not have.
    [map({ 0: 0, 1: 4 }), 's does not count exactly the ids of statementMap'],
    [noS, 'has no s'],
    [noF, 'has no f'],
    [map({ 0: 0, 1: 4, 2: Number.NaN }), 's has 1 bad count: s.2 is NaN, not a whole number of at least 0'],
    [map({ 0: 0, 1: 4, 2: null }), 's has 1 bad count: s.2 is null, not a whole number of at least 0'],
    // "0" is truthy, so istanbul would count the statement as covered.
    [map({ 0: '0', 1: '0', 2: 0 }), 's has 2 bad counts: s.0 is "0", not a whole number of at least 0'],
    [map({ 0: 0, 1: Number.POSITIVE_INFINITY, 2: 0 }), 's has 1 bad count: s.1 is Infinity, not a whole number of at least 0'],
    [map({ 0: 0, 1: -1, 2: 0 }), 's has 1 bad count: s.1 is -1, not a whole number of at least 0'],
    [map({ 0: 0, 1: 0, 2: 0 }, { 0: 0.5 }), 'f has 1 bad count: f.0 is 0.5, not a whole number of at least 0'],
    [map({ 0: 0, 1: 0, 2: 0 }, { 0: 0 }, { 0: [1] }), 'b has 1 bad count: b.0 is [1], not one such count per branch location'],
    [{ ...map({ 0: 0, 1: 0, 2: 0 }), bT: { 1: [0, 0] } }, 'bT does not count only the ids of branchMap'],
  ]) {
    const { coverage, errors } = merge(second);
    assert.deepEqual(errors, [`x.ts: the coverage of shard 2 ${problem}`], problem);
    assert.equal(coverage['x.ts'], undefined, `a malformed map is never merged (${problem})`);
  }
  // A zero-hit map is checked too: no shard loaded the file, so it is taken as is.
  const zeroHit = merge(map({ 0: '0', 1: 0, 2: 0 }), []);
  assert.deepEqual(zeroHit.errors, ['x.ts: the coverage of shard 2 s has 1 bad count: s.0 is "0", not a whole number of at least 0']);
  // reportLogic counts on one shard's map only: the maps differ, never summed.
  assert.deepEqual(merge({ ...map({ 0: 0, 1: 0, 2: 0 }), bT: { 0: [0, 0] } }).errors, [
    'x.ts: the shards that loaded it built different coverage maps',
  ]);
});

test('CI gate accepts exactly success or skipped from each job it needs; failure, cancelled or anything else fails it', () => {
  const ci = read(CI);
  const gate = jobBlock(ci, 'ci-gate');
  const script = workflowStepScript(ci, 'Require every gate job to have passed (or been skipped)');
  assert.match(script, /^set -euo pipefail$/m);
  assert.equal(
    /^for r in "\$\{results\[@\]\}"; do\n([\s\S]*?)\ndone$/m.exec(script)?.[1],
    [
      '  case "$r" in',
      '    success|skipped) : ;;',
      '    *) echo "::error::A required gate job did not pass (saw: $r)"; exit 1 ;;',
      '  esac',
    ].join('\n'),
    'only success and skipped may pass; every other result must exit 1',
  );
  assert.deepEqual(gateResultReferences(gate), gateDependencies(gate), 'the gate reads the result of every job it needs, once each');
});

test("api · tests: the shard contract tests run jest, so they run alone in their own job and pre-push step, outside the delivery suite's parallel run, and still gate CI", () => {
  // In test:delivery-scripts' parallel `node --test` run their jest runs held
  // the 4-vCPU runner at 82-95% CPU, and a mongo-r2-backup signal test timed
  // out at its 15 s limit (#6994 fix round 1).
  const SHARD_TESTS = 'scripts/ci/api-test-shards.test.mjs';
  assert.ok(exists(SHARD_TESTS));
  const { scripts } = JSON.parse(read('package.json'));
  assert.equal(scripts['test:api-test-shards'], `node --test ${SHARD_TESTS}`);
  assert.ok(
    !scripts['test:delivery-scripts'].split(/\s+/).includes(SHARD_TESTS),
    "the shard contract tests must not share the delivery suite's parallel run",
  );

  const ci = read(CI);
  const job = jobBlock(ci, 'delivery-api-shards');
  const delivery = jobBlock(ci, 'delivery');
  const condition = (block) => /^ {4}if:\s*(.+?)\s*$/m.exec(block)?.[1];
  assert.match(job, /^ {4}name: delivery scripts · api test shards$/m);
  assert.match(job, /^ {4}needs: changes$/m);
  assert.equal(condition(job), `${REUSE_SKIP} && needs.changes.outputs.delivery == 'true'`);
  assert.equal(condition(job), condition(delivery), 'it runs exactly when the delivery job runs');
  assert.match(job, /^ {4}runs-on: depot-ubuntu-24\.04-4$/m);
  assert.match(job, /^ {4}timeout-minutes: 10$/m);
  assert.doesNotMatch(job, /continue-on-error|\|\| true|set \+e/, 'a failing test must fail the job');
  assert.doesNotMatch(job, /^ {8}if:/m, 'no step of it may be skipped');
  const steps = jobSteps(job);
  assert.equal(steps.length, 3, 'checkout, setup, the tests');
  assert.match(steps[0], /^ {6}- uses: actions\/checkout@[0-9a-f]{40} /);
  assert.match(steps[1], /^ {6}- uses: \.\/\.depot\/actions\/setup-node-monorepo\s*$/);
  assert.deepEqual(runLines(steps[2]), ['npm run test:api-test-shards']);
  assert.doesNotMatch(delivery, /api-test-shards/, 'the delivery job must not run them next to its timing tests');

  const gate = jobBlock(ci, 'ci-gate');
  assert.ok(gateDependencies(gate).includes('delivery-api-shards'), 'ci-gate must need delivery-api-shards');
  assert.ok(gateResultReferences(gate).includes('delivery-api-shards'), 'ci-gate must inspect the delivery-api-shards result');

  const area = loadAreasManifest().areas.find(({ id }) => id === 'delivery');
  assert.ok(areaMatches(SHARD_TESTS, area), 'a change to the tests must run them');
  assert.ok(area.ciJobs.includes('delivery-api-shards'));
  assert.equal(
    area.localCommands.find(({ command }) => command === 'npm run test:api-test-shards')?.label,
    'repo · api test shards',
  );
  const prePush = stripComments(read(PRE_PUSH));
  const block = prePush.slice(prePush.indexOf('if [ "$DELIVERY_SCRIPTS" = 1 ]; then'));
  assert.match(
    block.slice(0, block.indexOf('\nfi\n')),
    /^ {2}run 'repo · api test shards' npm run test:api-test-shards$/m,
    'pre-push must run them when the delivery area changes',
  );
});

// #5795: the preview-check skill's suite (its masking rules, production and
// write guards, theme check and CLI) ran only when an agent ran it by hand, so
// a test went red on main and nothing caught it. As for the card-delivery
// skill, the skill folder is on the delivery filter, the delivery job runs the
// suite, and CI gate needs that job, so a failing test turns the gate red. The
// browser tests need Google Chrome (channel "chrome") and skip without it; the
// step's name says so.
test('a pull request that touches the preview-check skill runs its suite in the delivery job, and CI gate needs that job (#5795)', () => {
  const SKILL = '.claude/skills/gogocash-preview-check';
  const FILTER = `${SKILL}/**`;

  // The filter. Depot reads it from ci.yml, the pre-push gate from the shared
  // manifest. A change to any one file of the skill, and nothing else, lights it.
  const filters = parseCiYmlFilters(read(CI));
  assert.ok(filters.delivery.includes(FILTER), `the Depot delivery filter must list ${FILTER}`);
  const area = loadAreasManifest().areas.find(({ id }) => id === 'delivery');
  assert.ok(area.paths.includes(FILTER), `the delivery area of scripts/ci/areas.json must list ${FILTER}`);
  assert.ok(area.ciJobs.includes('delivery'));
  const skillDir = resolve(repoRoot, SKILL);
  const files = readdirSync(skillDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => `${SKILL}${entry.parentPath.slice(skillDir.length)}/${entry.name}`);
  for (const file of ['scripts/preview-check.test.mjs', 'scripts/preview-check-browser.test.mjs']) {
    assert.ok(files.includes(`${SKILL}/${file}`), `the suite folder must hold ${file}`);
  }
  for (const file of files) {
    assert.ok(areaMatches(file, { paths: filters.delivery }), `${file} must start the delivery job`);
  }
  // This test reads the skill folder (the two files above, and every
  // *.test.mjs the step must reach below), so a change to that folder alone
  // must also start the workflows job, which runs this file. Without it a
  // skill-only PR that moves or adds a test file merges green, and this test
  // turns red on a later, unrelated PR (#7016 fix round 1, F2).
  const contract = loadAreasManifest().areas.find(({ id }) => id === 'workflows');
  assert.ok(filters.workflows.includes(FILTER), `the Depot workflows filter must list ${FILTER}`);
  assert.ok(contract.paths.includes(FILTER), `the workflows area of scripts/ci/areas.json must list ${FILTER}`);

  // The job runs on that filter and runs the whole suite in one plain step,
  // after the install: the pure tests load the repo's Playwright package.
  const ci = read(CI);
  assert.match(
    jobBlock(ci, 'changes'),
    /^ {6}delivery: \$\{\{ steps\.filter\.outputs\.delivery \}\}$/m,
    'changes must expose the delivery filter as its delivery output',
  );
  const job = jobBlock(ci, 'delivery');
  assert.equal(
    /^ {4}if:\s*(.+?)\s*$/m.exec(job)?.[1],
    `${REUSE_SKIP} && needs.changes.outputs.delivery == 'true'`,
    'the delivery job must start on the delivery filter',
  );
  assert.doesNotMatch(job, /continue-on-error|\|\| true|set \+e/, 'a failing test must fail the job');
  const steps = jobSteps(job);
  const suite = steps.filter((step) => step.includes(`${SKILL}/`));
  assert.equal(suite.length, 1, 'exactly one delivery step must run the preview-check suite');
  // The test files, not the folder: Node 26.5.1 (CI) loads a folder argument
  // as a module and runs no test (#7016's first run). failglob fails the step
  // when the glob matches no file. Without it bash hands node the pattern, and
  // node runs no test and exits 0, so a PR that moves or renames the test
  // files, or runs the step from another folder, passes (#7016 fix round 1, F1).
  const GLOB = `${SKILL}/scripts/*.test.mjs`;
  assert.deepEqual(
    runLines(suite[0]),
    [`shopt -s failglob; node --test ${GLOB}`],
    "the step must pass the suite's test files and fail when the glob matches none (shopt -s failglob)",
  );
  for (const file of files.filter((name) => name.endsWith('.test.mjs'))) {
    assert.ok(areaMatches(file, { paths: [GLOB] }), `${file} must be one of the files the suite step runs`);
  }
  assert.doesNotMatch(suite[0], /^\s+(?:- )?(?:if|continue-on-error):/m, 'nothing may skip or soften the suite step');
  assert.match(
    suite[0],
    /^\s+(?:- )?name: .*browser tests skip without Google Chrome/m,
    'the step name must say that the browser tests skip without Google Chrome',
  );
  // The whole step, not only its run line: runLines reads the first line of a
  // run value, and YAML folds an indented next line into the same command (a
  // `& wait` there hides an empty glob and a failing test alike). A shell, env,
  // working-directory or quoted "if" key would change how the line runs
  // (#7016 fix round 1, pre-push review).
  assert.deepEqual(
    suite[0].split('\n').map((line) => line.trimEnd()).filter(Boolean),
    [
      '      - name: Preview-check skill tests (browser tests skip without Google Chrome)',
      `        run: shopt -s failglob; node --test ${GLOB}`,
    ],
    'the suite step must hold only its name line and its run line',
  );
  const setup = steps.findIndex((step) => /^ {6}- uses: \.\/\.depot\/actions\/setup-node-monorepo\s*$/m.test(step));
  assert.ok(setup >= 0 && steps.indexOf(suite[0]) > setup, 'the suite must run after the install');

  // CI gate needs the job and reads its result.
  const gate = jobBlock(ci, 'ci-gate');
  assert.ok(gateDependencies(gate).includes('delivery'), 'ci-gate must need delivery');
  assert.ok(gateResultReferences(gate).includes('delivery'), 'ci-gate must inspect the delivery result');
});

test('the knowledge suite runs with plain node and no install, importing only built-ins and repo files', () => {
  const knowledge = jobBlock(read(CI), 'knowledge');
  assert.doesNotMatch(knowledge, /setup-node-monorepo/, 'knowledge must not install node_modules');
  assert.doesNotMatch(knowledge, /npm (ci|run|install)\b/, 'knowledge must not run npm');
  assert.match(knowledge, /node --test scripts\/knowledge\/\*\.test\.mjs/, 'knowledge must run its suite with node --test');
  for (const file of readdirSync(resolve(repoRoot, 'scripts/knowledge')).filter((name) => name.endsWith('.mjs'))) {
    for (const [, specifier] of read(`scripts/knowledge/${file}`).matchAll(/^import[^'"]*['"]([^'"]+)['"]/gm)) {
      assert.ok(
        specifier.startsWith('node:') || specifier.startsWith('./'),
        `scripts/knowledge/${file} imports ${specifier}, which needs node_modules`,
      );
    }
  }
});

test('the setup-node composite restores the npm store only on a node_modules miss', () => {
  const s = read(SETUP);
  assert.doesNotMatch(s, /^\s+cache:\s*npm\s*$/m, 'setup-node must not restore the npm cache on every job');
  assert.match(s, /package-manager-cache:\s*false/, 'setup-node auto-caching must stay off (package.json pins npm)');
  const store = s.indexOf('name: Restore npm download store');
  const install = s.indexOf('name: Install (root, workspace-aware)');
  assert.ok(store > 0 && store < install, 'the npm store must be restored before npm ci');
  const storeStep = s.slice(store, install);
  assert.match(
    storeStep,
    /^\s+if: .*\bsteps\.nm-cache\.outputs\.cache-hit != 'true'\s*$/m,
    'the store restore must run only on a node_modules miss',
  );
  assert.match(storeStep, /path: ~\/\.npm/, 'the store restore must target the npm download cache');
});

test('ci.yml and pre-push only target workspaces that exist', () => {
  // A gate naming a removed workspace fails with "No workspaces found", and
  // pre-push is the MANDATORY gate — it would block every push for everyone.
  const workspaces = new Set();
  for (const pattern of JSON.parse(read('package.json')).workspaces) {
    const dir = pattern.replace(/\/\*$/, '');
    for (const entry of readdirSync(resolve(repoRoot, dir))) {
      const manifest = `${dir}/${entry}/package.json`;
      if (exists(manifest)) workspaces.add(JSON.parse(read(manifest)).name);
    }
  }

  for (const file of [CI, PRE_PUSH]) {
    const targets = [
      ...stripComments(read(file)).matchAll(/(?:\s-w\s+|--filter=)([@\w./-]+)/g),
    ].map((match) => match[1]);
    assert.ok(targets.length > 0, `${file} names no workspace — update this pattern`);
    for (const target of targets) {
      assert.ok(workspaces.has(target), `${file} targets missing workspace ${target}`);
    }
  }
})

test('ci.yml runs the standalone packages suites', () => {
  // `packages/**` used to fan out ONLY to api/app/admin, which covers the
  // source-consumed packages (contracts, i18n) but never ran the suites that
  // analytics-schema and brand-shell own — 144 tests in neither CI nor
  // .githooks/pre-push. gototrack-mcp was the only package with its own job.
  // Pinned here so the job cannot be dropped and quietly restore that hole.
  const ci = read(CI);
  assert.match(ci, /^\s{2}packages:/m, 'ci.yml must define a packages job');
  for (const workspace of [
    '@gogocash/analytics-schema',
    '@gogocash/brand-shell',
    '@gogocash/contracts',
    '@gogocash/customer-web-worker',
  ]) {
    assert.match(
      ci,
      new RegExp(`npm run test -w ${escapeRegExp(workspace)}`),
      `packages job must run ${workspace} tests`,
    );
    assert.match(
      ci,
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

test('ci.yml and pre-push gate admin-mcp with gototrack-mcp', () => {
  const ci = read(CI);
  const hook = read(PRE_PUSH);
  const areas = loadAreasManifest();
  const mcp = areas.areas.find((area) => area.id === 'mcp');
  assert.match(ci, /packages\/admin-mcp\/\*\*/);
  assert.match(ci, /npm run test -w @gogocash\/admin-mcp/);
  assert.ok(mcp.paths.includes('packages/admin-mcp/**'));
  assert.match(
    toShellFlags(resolveTouchedAreas(['packages/admin-mcp/src/index.ts'], areas).resolved, areas),
    /^MCP=1$/m,
  );
  assert.match(hook, /node scripts\/ci\/touched-areas\.mjs --shell/);
  assert.match(hook, /npm run test -w @gogocash\/admin-mcp/);
});

test('pre-push runs the standalone packages suites', () => {
  // The hook is the always-on gate (CI is advisory on the Free plan), so the
  // same hole has to stay closed locally or a --no-verify-free push is the
  // only thing that ever exercises these packages.
  const hook = read(PRE_PUSH);
  for (const workspace of [
    '@gogocash/analytics-schema',
    '@gogocash/brand-shell',
    '@gogocash/contracts',
    '@gogocash/customer-web-worker',
  ]) {
    assert.match(
      hook,
      new RegExp(`npm run test -w ${escapeRegExp(workspace)}`),
      `pre-push must run ${workspace} tests`,
    );
  }
});

test('ci.yml and pre-push run oxlint for the app and every package with a lint script (#7420 Part 3)', () => {
  // CI and the hook linted the api and admin only. The app and the packages had
  // lint scripts that nothing ran, so a lint error reached main unnoticed.
  // ci.yml may run no npm lint script but lint:ci, so every package with a lint
  // script has a lint:ci that changes no file, and the packages job lints them
  // all in one call. A new package with a lint script fails here until CI lints it.
  const ci = read(CI);
  const hook = read(PRE_PUSH);
  const linted = [];
  for (const entry of readdirSync(resolve(repoRoot, 'packages'))) {
    const manifest = `packages/${entry}/package.json`;
    if (!exists(manifest)) continue;
    const { name, scripts = {} } = JSON.parse(read(manifest));
    if (!scripts.lint) continue;
    assert.match(scripts['lint:ci'] ?? '', /^oxlint\b/, `${name} must have a lint:ci script that runs oxlint`);
    assert.doesNotMatch(scripts['lint:ci'], /--fix\b/, `${name} lint:ci must not change files`);
    linted.push(name);
  }
  assert.ok(linted.length > 0, 'no package has a lint script: update this test');

  const packageLint = runLines(jobBlock(ci, 'packages')).filter((line) => line.startsWith('npm run lint:ci '));
  assert.equal(packageLint.length, 1, 'the packages job must lint the packages in one npm call');
  assert.deepEqual(
    [...packageLint[0].matchAll(/\s-w\s+(\S+)/g)].map((match) => match[1]).sort(),
    [...linted].sort(),
    'the packages job must lint every package that has a lint script, and only those',
  );
  assert.match(
    hook,
    new RegExp(`^\\s*run '[^']+'\\s+${escapeRegExp(packageLint[0])}\\s*$`, 'm'),
    'pre-push must run the same package lint as CI',
  );

  const appScripts = JSON.parse(read('apps/app/package.json')).scripts;
  assert.match(appScripts['lint:ci'] ?? '', /^oxlint\b/, 'the app must have a lint:ci script that runs oxlint');
  assert.doesNotMatch(appScripts['lint:ci'], /--fix\b/, 'the app lint:ci must not change files');
  assert.ok(runLines(jobBlock(ci, 'app-checks')).includes('npm run lint:ci -w @gogocash/mobile'), 'the app-checks job must run oxlint');
  assert.match(hook, /^\s*run '[^']+'\s+npm run lint:ci -w @gogocash\/mobile\s*$/m, 'pre-push must run the app oxlint');
});

test('migration-lint runs Squawk and its tests with plain node on the migrations area, and the gate needs it (#7420 Part 3)', () => {
  // Squawk (#6408 Part 4) ran in no CI job and no hook, so a migration it
  // refuses could reach main.
  const ci = read(CI);
  const job = jobBlock(ci, 'migration-lint');
  const scripts = JSON.parse(read('package.json')).scripts;
  // The job runs the two npm scripts' own commands with plain node: ci.yml may
  // run no npm lint script but lint:ci, and the script installs tools/squawk
  // itself. Never the squawk binary: the script checks Squawk's report.
  assert.deepEqual(
    [scripts['lint:postgres-migrations'], scripts['test:postgres-migration-lint']],
    ['node scripts/lint-postgres-migrations.mjs', 'node --test scripts/lint-postgres-migrations.test.mjs'],
  );
  assert.deepEqual(
    runLines(job),
    [scripts['lint:postgres-migrations'], scripts['test:postgres-migration-lint']],
    'migration-lint must run what lint:postgres-migrations and test:postgres-migration-lint run',
  );
  assert.doesNotMatch(job, /setup-node-monorepo|\bnpm (ci|install|run)\b/, 'migration-lint must stay install-free');

  // It runs for the migrations area alone, and a reused main push skips it.
  const condition = ciJobIf(ci, 'migration-lint');
  assert.ok(condition?.startsWith(`${REUSE_SKIP} && `), 'an identical-tree main push must reuse its result');
  const only = (filter, reuse = 'false') => {
    const values = { 'needs.changes.outputs.reuse': reuse };
    for (const name of CI_FILTERS) values[`needs.changes.outputs.${name}`] = name === filter ? 'true' : 'false';
    return values;
  };
  assert.equal(ciJobRuns(condition, only('migrations')), true, 'a migrations change runs migration-lint');
  assert.equal(ciJobRuns(condition, only('migrations', 'true')), false, 'a reused main push skips migration-lint');
  for (const filter of CI_FILTERS.filter((name) => name !== 'migrations')) {
    assert.equal(ciJobRuns(condition, only(filter)), false, `a ${filter}-only change must not run migration-lint`);
  }
  assert.match(
    jobBlock(ci, 'changes'),
    /^ {6}migrations: \$\{\{ steps\.filter\.outputs\.migrations \}\}\s*$/m,
    'the changes job must expose the migrations filter',
  );
  const area = loadAreasManifest().areas.find((entry) => entry.id === 'migrations');
  assert.deepEqual(area?.ciJobs, ['migration-lint'], 'the migrations area must name its CI job');
  for (const path of [
    'apps/api/src/data-access/postgres/migrations/**',
    'tools/squawk/**',
    'scripts/lint-postgres-migrations*',
    'scripts/fixtures/postgres-migrations/**',
  ]) {
    assert.ok(area.paths.includes(path), `the migrations area must list ${path}`);
  }

  // The gate needs the job and reads its result.
  const gate = jobBlock(ci, 'ci-gate');
  assert.ok(gateDependencies(gate).includes('migration-lint'), 'ci-gate must need migration-lint');
  assert.ok(gateResultReferences(gate).includes('migration-lint'), 'ci-gate must inspect the migration-lint result');

  // The hook runs the same two scripts for the same area.
  const block = /^if \[ "\$MIGRATIONS" = 1 \]; then\n([\s\S]*?)^fi$/m.exec(read(PRE_PUSH))?.[1] ?? '';
  assert.match(block, /^\s*run '[^']+'\s+npm run lint:postgres-migrations\s*$/m, 'pre-push must run the migration lint');
  assert.match(block, /^\s*run '[^']+'\s+npm run test:postgres-migration-lint\s*$/m, 'pre-push must run the linter tests');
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
    E2E_PREVIEW,
    PERF_BUDGETS,
    CLOUDFLARE_WORKERS,
    CLOUDFLARE_API_CONTAINER,
    POSTGRES_SPECS,
    POSTGRES_MIGRATE,
    POSTGRES_BACKUP,
    POSTGRES_RESTORE_DRILL,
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
  assert.doesNotMatch(
    body,
    /ORG_GRADLE_PROJECT_org\.gradle\.jvmargs/,
    'that env only sets a project property and must not stand in for the daemon heap (#3126)',
  );
});

test('native-android.yml runs eas build --local on 8-CPU Depot without leaking tokens', () => {
  const body = stripComments(read(NATIVE_ANDROID));
  assert.match(body, /runs-on:\s*depot-ubuntu-24\.04-8/, 'native Android needs 8-CPU Depot');
  assert.match(body, /eas build --local/, 'must use eas build --local');
  assert.match(body, /workflow_dispatch:/, 'native Android stays manual until Gate 3');
  assert.match(body, /secrets\.EXPO_TOKEN/, 'needs EXPO_TOKEN for EAS credentials');
  // No profile reads Depot Cache (#7011 item 4, preview since #7026 review
  // O4), so no Depot token and no sccache spike: the tests of item 4 below.
  assert.doesNotMatch(body, /secrets\.DEPOT_TOKEN/, 'no profile passes a Depot token to the build');
  assert.doesNotMatch(body, /EXPO_PUBLIC_.*DEPOT/, 'never inline DEPOT_TOKEN into the client bundle');
  assert.doesNotMatch(body, /sccache/i, 'no profile installs or runs sccache');
  assert.match(body, /eas-cli@21\.2\.0/, 'native builds must use the newest policy-eligible EAS CLI');
  assert.doesNotMatch(body, /eas-cli@latest/, 'native builds must never install a moving EAS CLI');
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

test('heavy CI jobs use 8-CPU Depot runners; docker-cache bakes on Depot', () => {
  const ci = stripComments(read(CI));
  // The api test shards moved to -4 in #7020 cut 1; api-typecheck rides -4.
  // api-lint, repo-wide and gototrack ride 2 vCPU since #7020 cut 3 (the
  // one-size-smaller test below).
  for (const job of ['app', 'admin-test']) {
    assert.match(
      jobBlock(ci, job),
      /^\s{4}runs-on:\s*depot-ubuntu-24\.04-8\s*$/m,
      `${job} must run on depot-ubuntu-24.04-8`,
    );
  }
  const bake = stripComments(read(DOCKER_CACHE));
  assert.match(bake, /depot\/bake-action@/, 'docker-cache must use depot/bake-action');
  assert.match(bake, /docker-bake\.hcl/, 'docker-cache must bake docker-bake.hcl');
  assert.match(
    bake,
    /id-token:\s*write/,
    "the bake keeps id-token: write as bake-action's fallback only: it uses the DEPOT_TOKEN Depot CI injects first (#7026 review L1)",
  );
  assert.match(read(DEPOT_JSON), /"id"\s*:\s*"8jr212srbj"/, 'depot.json must pin project 8jr212srbj');
});

test('install-free, poll-bound jobs ride the 2-vCPU Depot runner (cost cut 2026-11-11)', () => {
  // These jobs install no monorepo dependencies: a node-only drift guard, the
  // Squawk migration lint (it installs only tools/squawk), a clean-tree gitleaks
  // scan, and HTTP/Railway polling. Extra CPUs only cost more minutes. Moving one
  // back up is fine; do it with a reason.
  for (const [file, job] of [
    [CI, 'knowledge'],
    [CI, 'migration-lint'],
    [CI, 'secrets'],
    [VERIFY, 'verify'],
    [PRODUCTION_SMOKE, 'smoke'],
    [STAGING_SMOKE, 'smoke'],
    [RAILWAY_DRIFT, 'drift'],
    [SOURCEMAP_PROBE, 'probe'],
  ]) {
    const block = jobBlock(read(file), job);
    assert.match(block, /^\s{4}runs-on:\s*depot-ubuntu-24\.04\s*$/m, `${file} ${job} must run on depot-ubuntu-24.04`);
    assert.doesNotMatch(block, /setup-node-monorepo|\bnpm ci\b/, `${file} ${job} must stay install-free to stay on 2 vCPU`);
  }
});

test('short installed CI jobs ride the 4-vCPU runner (cost cut 2026-11-11)', () => {
  const ci = read(CI);
  // api-test is the join of the api test shards: an install, a download and a merge.
  // repo-wide and gototrack rode -4 here until #7020 cut 3 moved them to 2 vCPU.
  for (const job of ['api-test']) {
    assert.match(jobBlock(ci, job), /^\s{4}runs-on:\s*depot-ubuntu-24\.04-4\s*$/m, `${job} must run on depot-ubuntu-24.04-4`);
  }
});

// #7020 cut 3, part A (25 Nov 2026): fourteen low-CPU jobs ride one size
// smaller. Their steps are unchanged; only the sandbox is. Each fit the smaller
// box in its 18-25 Nov CPU and memory samples (#7020, item 3). Left out on
// memory or time: api-typecheck, mutation, delivery-api-shards, semgrep, app
// and admin-test, and the delivery guards (next test). Moving one back up is
// fine; do it with a reason.
const ONE_SIZE_SMALLER_7020 = [
  // 4 -> 2 vCPU: a cached install, then a lint, a scan or a short test run.
  [CI, 'api-lint', 'depot-ubuntu-24.04'],
  [CI, 'repo-wide', 'depot-ubuntu-24.04'],
  [DEVSECOPS, 'gitleaks', 'depot-ubuntu-24.04'],
  [DEVSECOPS, 'trivy-fs', 'depot-ubuntu-24.04'],
  [CI, 'admin-lint', 'depot-ubuntu-24.04'],
  [CI, 'admin-typecheck', 'depot-ubuntu-24.04'],
  [CI, 'gototrack', 'depot-ubuntu-24.04'],
  [CI, 'packages', 'depot-ubuntu-24.04'],
  [CI, 'cache-writer', 'depot-ubuntu-24.04'],
  [E2E_PREVIEW, 'e2e', 'depot-ubuntu-24.04'],
  [CI, 'mcp', 'depot-ubuntu-24.04'],
  // 8 -> 4 vCPU.
  [PERF_BUDGETS, 'web', 'depot-ubuntu-24.04-4'],
  [PERF_BUDGETS, 'admin', 'depot-ubuntu-24.04-4'],
  [NIGHTLY, 'recorded', 'depot-ubuntu-24.04-4'],
];

test('low-CPU jobs ride one size smaller (#7020 cut 3, part A)', () => {
  for (const [file, job, label] of ONE_SIZE_SMALLER_7020) {
    assert.match(
      jobBlock(read(file), job),
      new RegExp(`^\\s{4}runs-on:\\s*${escapeRegExp(label)}\\s*$`, 'm'),
      `${file} ${job} must run on ${label}`,
    );
  }
});

test('the delivery guards stay on 4 vCPU: one fewer core runs their test files one at a time (#7020 cut 3 trial)', () => {
  // `node --test` runs os.availableParallelism() - 1 files at once: three on
  // 4 vCPU, one on 2. In #7020's trial (Depot attempt cs99vc493b, 25 Nov) the
  // job took 538.6 s on 2 vCPU against a 448.8 s median on 4, and its
  // 10-minute timeout leaves no room for that on a main push, which installs
  // from a clean tree (#7017).
  assert.match(
    jobBlock(read(CI), 'delivery'),
    /^\s{4}runs-on:\s*depot-ubuntu-24\.04-4\s*$/m,
    'delivery must run on depot-ubuntu-24.04-4',
  );
});

test('the delivery suite runs as two shard jobs that together cover every file, on the same paths, size and gate as before (GGC-2237)', () => {
  // One `node --test` run of the whole suite took about 7.5 minutes and
  // finished last in every CI run it was in. Each job runs half the files
  // through scripts/ci/delivery-suite.mjs, which passes --test-shard before
  // the file names (node ignores it after them and runs every file).
  const ci = read(CI);
  const first = jobBlock(ci, 'delivery');
  const second = jobBlock(ci, 'delivery-2');
  assert.match(first, /^ {6}- run: node scripts\/ci\/delivery-suite\.mjs --shard 1\/2$/m);
  assert.match(second, /^ {6}- run: node scripts\/ci\/delivery-suite\.mjs --shard 2\/2$/m);
  assert.doesNotMatch(first, /npm run test:delivery-scripts/, 'delivery must not run the whole suite again');
  assert.doesNotMatch(second, /npm run test:delivery-scripts/, 'delivery-2 must not run the whole suite');
  assert.equal(ciJobIf(ci, 'delivery-2'), ciJobIf(ci, 'delivery'), 'delivery-2 runs exactly when delivery runs');
  assert.match(second, /^\s{4}runs-on:\s*depot-ubuntu-24\.04-4\s*$/m, 'delivery-2 must run on depot-ubuntu-24.04-4');
  assert.match(second, /^\s{4}timeout-minutes:\s*10\s*$/m);
  const gate = jobBlock(ci, 'ci-gate');
  assert.ok(gateDependencies(gate).includes('delivery-2'), 'ci-gate must need delivery-2');
  assert.ok(gateResultReferences(gate).includes('delivery-2'), 'ci-gate must inspect the delivery-2 result');
  const area = loadAreasManifest().areas.find(({ id }) => id === 'delivery');
  assert.ok(area.ciJobs.includes('delivery-2'), 'the delivery area must name delivery-2');
  const scripts = JSON.parse(read('package.json')).scripts;
  assert.match(scripts['test:delivery-scripts'], /scripts\/ci\/delivery-suite\.test\.mjs/);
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

test('pre-deploy-verify enables the A2a forwarder probe on its acceptance step, and the twice-daily smokes stay GET-only', () => {
  const v = read(VERIFY);
  const start = v.indexOf('id: acceptance');
  const end = v.indexOf('run: bash scripts/railway-acceptance.sh', start);
  assert.ok(start > 0 && end > start, 'the acceptance step must be locatable');
  assert.match(
    v.slice(start, end),
    /ADMIN_FORWARDER_PROBE: "1"/,
    'the acceptance step must set ADMIN_FORWARDER_PROBE to "1" so A2a runs on every lane',
  );
  for (const rel of [
    '.depot/workflows/production-smoke.yml',
    '.depot/workflows/staging-smoke.yml',
  ]) {
    assert.doesNotMatch(read(rel), /ADMIN_FORWARDER_PROBE/, `${rel} must stay GET-only`);
  }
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

test('pre-deploy-verify and the scheduled source-map probe pass the CF Access token to the public sourcemap probe', () => {
  const v = read(VERIFY);
  const p = read(SOURCEMAP_PROBE);
  assert.match(
    v,
    /Hard-gate public source maps \(production\)[\s\S]*?CF_ACCESS_CLIENT_ID:\s*\$\{\{\s*secrets\.CLOUDFLARE_ACCESS_CLIENT_ID\s*\}\}[\s\S]*?CF_ACCESS_CLIENT_SECRET:\s*\$\{\{\s*secrets\.CLOUDFLARE_ACCESS_CLIENT_SECRET\s*\}\}[\s\S]*?probe-public-sourcemaps\.mjs/,
    'production sourcemap hard-gate must present the Access service token, not only the acceptance smoke',
  );
  assert.match(
    p,
    /Scheduled public source-map exposure probe[\s\S]*?CF_ACCESS_CLIENT_ID:\s*\$\{\{\s*secrets\.CLOUDFLARE_ACCESS_CLIENT_ID\s*\}\}[\s\S]*?CF_ACCESS_CLIENT_SECRET:\s*\$\{\{\s*secrets\.CLOUDFLARE_ACCESS_CLIENT_SECRET\s*\}\}[\s\S]*?probe-public-sourcemaps\.mjs/,
    'weekly sourcemap probe must present the Access service token',
  );
  // Secret scoping step 1 (26 Nov 2026): the probe left devsecops.yml, which
  // a pull request starts, for a workflow only a schedule or a dispatch starts.
  assert.doesNotMatch(read(DEVSECOPS), /probe-public-sourcemaps|CF_ACCESS_CLIENT/, 'the probe and its Access pair stay out of devsecops.yml');
  assert.deepEqual(workflowTriggers(p).sort(), ['schedule', 'workflow_dispatch']);
});

test('the scheduled source-map probe fails when the Access pair does not reach it, before the probe can skip the admin host (secret scoping step 1)', () => {
  // The probe reads a missing pair as "skip the admin host" and exits 0. A
  // secret that Depot limits to the workflow files that named it does not
  // reach this new file, so the run must say so instead of passing.
  const run = workflowStepRunner(SOURCEMAP_PROBE, 'probe', 'Scheduled public source-map exposure probe', {
    node: ['printf "node %s\\n" "$*" >> "$FAKE_DIR/calls"', 'exit 0'],
  });
  const probed = (result) => result.calls.includes('node scripts/probe-public-sourcemaps.mjs --receipt release-evidence/public-sourcemaps.md');
  const both = run([], { CF_ACCESS_CLIENT_ID: 'id', CF_ACCESS_CLIENT_SECRET: 'secret' });
  assert.equal(both.status, 0, both.out);
  assert.ok(probed(both), 'with the pair, the probe runs as before');
  for (const [label, env] of [
    ['neither', { CF_ACCESS_CLIENT_ID: '', CF_ACCESS_CLIENT_SECRET: '' }],
    ['the id only', { CF_ACCESS_CLIENT_ID: 'id', CF_ACCESS_CLIENT_SECRET: '' }],
    ['the secret only', { CF_ACCESS_CLIENT_ID: '', CF_ACCESS_CLIENT_SECRET: 'secret' }],
  ]) {
    const result = run([], env);
    assert.equal(result.status, 1, `${label}: ${result.out}`);
    assert.equal(probed(result), false, `${label}: the probe never runs`);
    assert.match(result.out, /The Cloudflare Access pair .* did not reach this workflow/, label);
  }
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

test('pre-deploy-verify checks Cloudflare Containers API health/ready and does not poll retired Railway services', () => {
  const v = stripComments(read(VERIFY));
  assert.doesNotMatch(v, /@railway\/cli/, 'must not install retired Railway CLI in pre-deploy-verify');
  assert.doesNotMatch(v, /railway status/, 'must not poll deleted Railway services');
  assert.doesNotMatch(v, /gogocash-admin-preview|gogocash-app-preview|@gogocash\/mobile/, 'must not reference deleted Railway web/admin services');
  assert.match(v, /\/health\/ready/, 'must verify Neon Postgres readiness via /health/ready');
  assert.match(v, /x-railway-request-id/, 'must reject Railway responses when verifying Cloudflare Containers API');
  assert.match(v, /\[ "\$proof_code" != "503" \]/, 'production lane must verify /offer/deployment-proof fails closed with 503');
  assert.match(v, /\/legal-documents\/readiness/, 'must verify legal availability readiness');
});

test('pre-deploy manually verifies the preview app runtime release marker', () => {
  const v = stripComments(read(VERIFY));
  assert.match(v, /workflow_dispatch:/, 'manual verification must remain dispatchable');
  assert.match(v, /expected_sha:/, 'manual verification must require the release SHA');
  assert.match(v, /env-manifest\.json/, 'manual verification must bind the served runtime back to the release SHA');
  assert.match(
    v,
    /EXPECTED_SHA:.*steps\.env\.outputs\.expected_sha/,
    'manual release identity must not silently fall back to workflow-code SHA',
  );
});

test('pre-deploy-verify fails closed when the path filter gives a push no answer (#3359 review r2 L2)', () => {
  const script = stepRunScript(jobBlock(read(VERIFY), 'verify'), 'Verify changed Cloudflare surfaces');
  const run = (env) => {
    const dir = mkdtempSync(join(tmpdir(), 'pre-deploy-wait-'));
    try {
      writeFileSync(join(dir, 'output'), '');
      const result = spawnSync('bash', ['-c', script], {
        cwd: dir,
        encoding: 'utf8',
        env: { PATH: process.env.PATH, GITHUB_OUTPUT: join(dir, 'output'), ENVIRONMENT: 'preview', EXPECTED_SHA: 'a'.repeat(40), ...env },
      });
      return { status: result.status, log: `${result.stdout}${result.stderr}`, output: readFileSync(join(dir, 'output'), 'utf8') };
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  };
  const answers = (api, admin, app, backup) => ({ API_CHANGED: api, ADMIN_CHANGED: admin, APP_CHANGED: app, BACKUP_CHANGED: backup });
  for (const env of [answers('', '', '', ''), answers('false', '', 'false', 'false'), answers('false', 'false', 'yes', 'false')]) {
    const result = run({ EVENT_NAME: 'push', ...env });
    assert.equal(result.status, 1, `${JSON.stringify(env)} must fail the gate: ${result.log}`);
    assert.match(result.log, /::error::The path filter gave no answer for this push/);
    assert.doesNotMatch(result.output, /any=false/, 'never reported as a push that redeployed nothing');
  }
  for (const lane of ['preview', 'production']) {
    const result = run({ EVENT_NAME: 'push', ENVIRONMENT: lane, ...answers('false', 'false', 'false', 'false') });
    assert.equal(result.status, 0, result.log);
    assert.match(result.output, /^any=false$/m);
  }
  const changed = run({ EVENT_NAME: 'push', ENVIRONMENT: 'preview', ...answers('true', 'false', 'false', 'false') });
  assert.equal(changed.status, 0, changed.log);
  assert.match(changed.output, /^any=true$/m);
  const dispatch = run({ EVENT_NAME: 'workflow_dispatch', ...answers('', '', '', '') });
  assert.equal(dispatch.status, 0, dispatch.log);
  assert.doesNotMatch(dispatch.log, /path filter gave no answer/);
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

test('staging smoke is scheduled twice daily and guards against production API hosts', () => {
  const w = read(STAGING_SMOKE);
  assert.match(w, /schedule:/, 'staging smoke must stay scheduled');
  assert.match(w, /cron:\s*["']0 2,14 \* \* \*["']/, 'staging smoke runs at 02:00 and 14:00 UTC');
  assert.match(w, /workflow_dispatch:/, 'staging smoke must support manual runs');
  assert.match(w, /railway-acceptance\.sh/, 'must reuse scripts/railway-acceptance.sh');
  // Staging is the preview environment (Fronk, 25 Nov 2026), reached through
  // preview's own addresses; the next test pins them exactly. The preview fronts
  // are built against api-preview, and railway-acceptance.sh expects that host
  // to match API_URL. api-staging is only an alias of it.
  assert.match(w, /API_URL:\s*https:\/\/api-preview\.gogocash\.co/);
  assert.doesNotMatch(w, /API_URL:\s*https:\/\/api-staging\.gogocash\.co/);
  assert.match(w, /ADMIN_URL:\s*https:\/\/admin-preview\.gogocash\.co/);
  assert.match(w, /APP_WEB_URL:\s*https:\/\/preview\.gogocash\.co/);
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

// Fronk, 25 Nov 2026: "ok for staging i want to use preview environment". There
// is no separate staging: the Staging smoke tests the preview environment
// through preview's own addresses, and app-staging and admin-staging are retired
// from the check. ADMIN_URL is the preview admin's own custom domain, behind the
// Cloudflare Access edge like every admin custom domain; a railway.app address
// would go round that edge.
const STAGING_SMOKE_ENV = {
  API_URL: 'https://api-preview.gogocash.co',
  ADMIN_URL: 'https://admin-preview.gogocash.co',
  APP_WEB_URL: 'https://preview.gogocash.co',
};
// The smoke job's steps after its checkout, in order.
const STAGING_SMOKE_STEP_NAMES = [
  'API health',
  'GoGoTrack merchant catalog (401 tolerated — route requires auth)',
  'Admin (expect redirect or 200)',
  'Customer web',
  'Involve postback (token optional)',
  'Cross-env acceptance (railway-acceptance.sh)',
];
// sha256 of those steps with comments, trailing spaces and blank lines dropped.
// It is main's text from before the 25 Nov 2026 change, which moved the
// addresses and kept every check. Before this value moves, show that the
// changed step's pass condition is no weaker.
const STAGING_SMOKE_STEPS_SHA256 = '751cfa9407bd40065b1d256f29458986ef4d40d353951555bc268dca4c9c4246';
// The hash covers the steps' text, not what they run with, so the keys around
// them are exact too (#7038 review, L2). Another top-level env key
// (railway-acceptance.sh reads ADMIN_WEB_URL before ADMIN_URL), a job-level
// env:, container: or defaults:, a checkout of another ref, or a second smoke
// job could each change what a pinned step does while its text stays the same.
const STAGING_SMOKE_TOP_LEVEL_KEYS = ['name', 'on', 'permissions', 'concurrency', 'env', 'jobs'];
const STAGING_SMOKE_JOB_KEYS = ['name', 'runs-on', 'timeout-minutes', 'steps'];

test('staging smoke tests the preview environment through its own addresses and keeps every step (25 Nov 2026)', () => {
  const w = read(STAGING_SMOKE);
  const code = stripComments(w);
  const envBlock = code.match(/^env:\n((?:(?: {2}.*)?\n)*)/m);
  assert.ok(envBlock, 'staging smoke must keep its top-level env block');
  const env = Object.fromEntries(
    envBlock[1]
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const colon = line.indexOf(':');
        return [line.slice(0, colon), line.slice(colon + 1).trim()];
      }),
  );
  for (const [name, url] of Object.entries(STAGING_SMOKE_ENV)) {
    assert.equal(env[name], url, `${name} must be ${url}: the smoke tests preview through its own addresses`);
    assert.equal(
      code.match(new RegExp(`^[ \\t]*${name}:`, 'gm'))?.length,
      1,
      `${name} is set once, in the top-level env, so no job or step can override it`,
    );
  }
  assert.deepEqual(
    env,
    STAGING_SMOKE_ENV,
    'the top-level env holds the three addresses and nothing else: railway-acceptance.sh reads ADMIN_WEB_URL before ADMIN_URL, so a fourth key can turn a check into a false pass',
  );
  assert.doesNotMatch(code, /app-staging|admin-staging|api-staging/, 'no staging host in the smoke: preview only');
  assert.doesNotMatch(code, /railway\.app/, 'preview through its custom domains, never a railway.app address');

  const job = jobBlock(w, 'smoke');
  const [checkout, ...steps] = jobSteps(job);
  assert.match(checkout, /^ {6}- uses: actions\/checkout@/, 'the smoke checks out first: the acceptance step runs a repo script');
  assert.deepEqual(
    steps.map((step) => step.match(/^ {6}- name: (.*)$/m)?.[1]),
    STAGING_SMOKE_STEP_NAMES,
    'every smoke step stays, in order',
  );
  const text = steps
    .join('\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .join('\n');
  assert.equal(
    createHash('sha256').update(text).digest('hex'),
    STAGING_SMOKE_STEPS_SHA256,
    'a smoke step changed: show its pass condition is no weaker, then update STAGING_SMOKE_STEPS_SHA256',
  );
  assert.doesNotMatch(code, /continue-on-error|^\s*if:/m, 'no job or step of the smoke may be skipped or allowed to fail');

  // What the pinned steps run with (#7038 review, L2).
  assert.doesNotMatch(code, /^\s*(?:- )?(?:shell|defaults):/m, 'no shell: or defaults: may change how the pinned steps run');
  // In a block mapping, each line at the mapping's own indent starts one of its
  // keys, so this list also sees a quoted key or a `? ` key.
  const keysAt = (body, indent) =>
    body
      .split('\n')
      .filter((line) => new RegExp(`^ {${indent}}\\S`).test(line))
      .map((line) => line.trim().replace(/:.*$/, ''));
  assert.deepEqual(
    keysAt(code, 0),
    STAGING_SMOKE_TOP_LEVEL_KEYS,
    'the workflow keeps exactly these top-level keys, so no defaults: or second env:, quoted or not, reaches the steps',
  );
  assert.deepEqual(
    keysAt(code.slice(code.search(/^jobs:\s*$/m)), 2),
    ['smoke'],
    'the smoke is the only job, so no later copy of it can replace the job these checks read',
  );
  assert.deepEqual(
    keysAt(job, 4),
    STAGING_SMOKE_JOB_KEYS,
    'the smoke job keeps exactly these keys: a job-level env:, container: or defaults: would change what a pinned step does',
  );
  assert.deepEqual(
    stepLines(checkout),
    [
      '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
      '        with:',
      '          persist-credentials: false',
    ],
    'the checkout sets only persist-credentials: false, so no other ref or repository can supply railway-acceptance.sh and no Git credential stays in .git/config',
  );
});

// Owner-approved 2026-10-22: the customer-app Playwright suite runs against the
// SHARED preview deployment as an advisory lane. It can do harm three ways —
// run PR/fork code next to its optional test-account secret, point a browser
// at production, or run a spec that writes (withdraw, checkout, outbound
// affiliate links) against shared data — and it must never become a gate.
const PREVIEW_SAFE_SPECS = [
  'e2e/public-routes.spec.ts',
  'e2e/auth-routes.spec.ts',
  'e2e/nonfunctional.spec.ts',
  'e2e/visual-screens.spec.ts',
];

// #3358: the customer web screenshot checks. They run in the preview lane, so
// they must hold the page still themselves and never send a request onward to
// the shared preview API.
const VISUAL_SPEC = 'apps/app/e2e/visual-screens.spec.ts';
const VISUAL_BASELINE_DIR = `${VISUAL_SPEC}-snapshots`;
const VISUAL_SCRIPT = 'apps/app/scripts/visual-screens.sh';
const APP_PLAYWRIGHT_CONFIG = 'apps/app/playwright.config.ts';
// The spec has its own projects. The local harness (scripts/e2e-run-tests.sh)
// runs every spec the backend-* projects match, against a dev server that has
// no env-manifest.json and on a host whose renders are not the Linux
// baselines, so the spec must never be one of those (#3358 review, M1).
const VISUAL_PROJECTS = ['visual-desktop', 'visual-mobile'];
// The options every toHaveScreenshot call passes, exactly (#3358 review, L1
// and L2). At threshold 0.05 a muted-text step from #7F7F7F to #8C8C8C passed
// on all eight pictures; 0.03 catches it on the desktop brand page and FAQs.
const VISUAL_SCREENSHOT_OPTIONS = [
  'animations: "disabled",',
  'caret: "hide",',
  'scale: "css",',
  'threshold: 0.03,',
  'maxDiffPixelRatio: 0.001,',
  'timeout: 20_000,',
];

/** The project objects in the customer app's Playwright config, by name. */
const playwrightProjects = (config) => {
  const start = config.indexOf('\n  projects: [\n');
  assert.notEqual(start, -1, `${APP_PLAYWRIGHT_CONFIG} must list its projects`);
  const end = config.indexOf('\n  ],\n', start);
  assert.notEqual(end, -1, `${APP_PLAYWRIGHT_CONFIG} projects must close`);
  return new Map(
    config
      .slice(start, end)
      .split('\n    {\n')
      .slice(1)
      .map((block) => [/^\s+name: "([^"]+)",$/m.exec(block)?.[1], block]),
  );
};

/**
 * The Content-Security-Policy nginx sends with every customer web page
 * (nginx.conf.template, `location /`): the text, and its sources by directive.
 * Preview enforces it, so the screenshot checks render under it there, and
 * visual-screens.sh serves it locally (#3358 review round 2, H1).
 */
const appPageCsp = () => {
  const nginx = read('apps/app/nginx.conf.template');
  const policy = /\n\s*location \/ \{\n[\s\S]*?\n\s*add_header Content-Security-Policy "([^"]+)" always;/.exec(
    nginx,
  )?.[1];
  assert.ok(policy, 'nginx.conf.template `location /` must send a Content-Security-Policy');
  const directives = new Map(
    policy
      .split(';')
      .map((directive) => directive.trim().split(/\s+/))
      .filter(([name]) => name)
      .map(([name, ...sources]) => [name, sources]),
  );
  return { policy, directives };
};

/** The build's API origin the preview lane checks the served manifest for. */
const previewLaneApiOrigin = () => {
  const url = /^\s+EXPECTED_API_URL:\s*(\S+)\s*$/m.exec(stripComments(read(E2E_PREVIEW)))?.[1];
  assert.ok(url, `${E2E_PREVIEW} must name the preview API it expects`);
  return new URL(url).origin;
};

test('E2E preview targets only the preview app and never runs PR code or production', () => {
  const raw = read(E2E_PREVIEW);
  const w = stripComments(raw);

  const on = w.slice(w.indexOf('\non:'), w.indexOf('\npermissions:'));
  // Depot cost cut (2026-11-11): nightly + manual only, no run per preview push.
  assert.doesNotMatch(on, /\bpush:/, 'must not run on every preview push (nightly + manual only)');
  assert.match(on, /schedule:\s*\n\s*-\s*cron:/, 'must keep a daily schedule');
  assert.match(on, /workflow_dispatch:/, 'must allow a manual run');
  assert.doesNotMatch(on, /pull_request/, 'must never run PR or fork code');
  assert.doesNotMatch(on, /production|\bmain\b/, 'no lane push trigger at all');
  assert.match(w, /^permissions:\s*\n\s+contents:\s*read\s*$/m, 'read-only token');

  assert.match(w, /^\s+APP_WEB_URL:\s*https:\/\/preview\.gogocash\.co\s*$/m, 'target is the preview app');
  assert.match(w, /^\s+EXPECTED_API_URL:\s*https:\/\/api-preview\.gogocash\.co\s*$/m);
  assert.match(w, /^\s+EXPECTED_APP_ENV:\s*staging\s*$/m);
  for (const host of ['api.gogocash.co', 'app.gogocash.co', 'admin.gogocash.co', 'www.gogocash.co']) {
    assert.doesNotMatch(
      raw,
      new RegExp(`(?<![\\w-])${escapeRegExp(host)}`),
      `must never name the production host ${host}`,
    );
  }
  assert.doesNotMatch(raw, /\/\/gogocash\.co\b/, 'must never name the production apex');

  // Trusted lane code only: a dispatch from a feature branch must not reach the
  // job that loads the test-account secret.
  for (const job of ['wait', 'e2e']) {
    assert.match(
      jobBlock(w, job),
      /^\s{4}if:.*github\.ref == 'refs\/heads\/preview' \|\| github\.ref == 'refs\/heads\/main'/m,
      `${job} must run only from the preview or main ref`,
    );
  }

  // Refuse to start unless the SERVED build says it is the preview build.
  const wait = jobBlock(w, 'wait');
  assert.match(wait, /env-manifest\.json/, 'identity comes from the deployed env manifest (#646)');
  assert.match(wait, /gogocash\.env-manifest\/1/, 'the manifest schema must be checked');
  for (const field of ['apiUrl', 'frontendUrl', 'appEnv']) {
    assert.match(wait, new RegExp(`\\.${field}\\b`), `the manifest ${field} must be compared exactly`);
  }

  const e2e = jobBlock(w, 'e2e');
  assert.match(e2e, /MOBILE_PLAYWRIGHT_NO_SERVER:\s*"1"/, 'must not start a local Expo server');
  assert.match(
    e2e,
    /MOBILE_PLAYWRIGHT_BASE_URL:\s*\$\{\{\s*env\.APP_WEB_URL\s*\}\}/,
    'the browser must target the pinned preview URL',
  );

  const secrets = [...new Set([...w.matchAll(/secrets\.([A-Za-z0-9_]+)/g)].map((m) => m[1]))].sort();
  assert.deepEqual(
    secrets,
    ['E2E_PREVIEW_CUSTOMER_TOKEN', 'E2E_PREVIEW_CUSTOMER_USER_ID'],
    'the only secrets are the optional preview test-account pair',
  );
  // Traces record request headers. A real preview session token must never
  // reach an uploaded artifact.
  assert.match(e2e, /if \[ "\$AUTHENTICATED" = "true" \]; then trace=off; fi/, 'tracing must be off when the test account is used');
  assert.match(e2e, /umask 077/, 'the staged session file must be private');
});

test('E2E preview runs only the reviewed preview-safe specs', () => {
  const w = stripComments(read(E2E_PREVIEW));
  const listed = /^\s+PREVIEW_SAFE_SPECS:\s*(.+)$/m.exec(w)?.[1].trim().split(/\s+/);
  // Deny by default: a new spec reaches the shared preview only by being added
  // here, in review. The hermetic specs (wallet layout/pagination, shortcut
  // rail, WebKit checkout) mock the API with fake sessions and refuse
  // non-loopback origins; design-parity is quarantined.
  assert.deepEqual(listed, PREVIEW_SAFE_SPECS, 'the preview spec allowlist changed — review it for writes first');
  const e2e = jobBlock(w, 'e2e');
  assert.match(e2e, /\$PREVIEW_SAFE_SPECS/, 'the run must be scoped to the allowlist');
  assert.match(
    e2e,
    /--project=backend-desktop --project=backend-mobile/,
    'the backend projects run; design-parity and WebKit checkout stay local',
  );

  // Tripwire, not proof: an allowlisted spec that starts writing must fail here.
  for (const spec of PREVIEW_SAFE_SPECS) {
    const rel = `apps/app/${spec}`;
    assert.ok(exists(rel), `${rel} must exist`);
    const body = read(rel);
    for (const [pattern, why] of [
      [/Shop Now|Paste and Go|Activate cashback/i, 'opens a tracked affiliate link'],
      [/name:\s*["'](Withdraw|Confirm|Submit)["']/, 'clicks a money or submit action'],
      [/method:\s*["'](POST|PUT|PATCH|DELETE)["']|request\.(post|put|patch|delete)\(/, 'sends a write request'],
      [/signIn\.click\(\)/, 'submits the sign-in form (sends an OTP)'],
    ]) {
      assert.doesNotMatch(body, pattern, `${rel} ${why} — it cannot run against shared preview`);
    }
  }
});

test('E2E preview compares screenshots against committed Linux baselines and never rewrites or skips them', () => {
  const w = stripComments(read(E2E_PREVIEW));
  // Each of these turns a changed picture into a pass: a run that may write
  // snapshots writes the new picture and moves on, --ignore-snapshots skips
  // the comparison, and a grep or a changed-files filter drops the tests.
  for (const [pattern, why] of [
    [/--update-snapshots|(^|\s)-u(\s|=|$)/m, 'must never write baselines'],
    [/--ignore-snapshots/, 'must never skip the screenshot comparison'],
    [/--grep|(^|\s)-g(\s|=|$)|--last-failed|--only-changed/m, 'must not filter which tests run'],
    // #3358 review round 2, L1: a shard or a test list drops tests too, and
    // another config file skips every check this file makes on the real one.
    [/--shard|--test-list|--config/, 'must not drop tests or swap the Playwright config'],
  ]) {
    assert.doesNotMatch(w, pattern, `the preview lane ${why}`);
  }
  assert.deepEqual(
    [...jobBlock(w, 'e2e').matchAll(/--project=([\w-]+)/g)].map((m) => m[1]).sort(),
    ['backend-desktop', 'backend-mobile', ...VISUAL_PROJECTS].sort(),
    'the lane runs the backend projects and the screenshot projects, nothing else',
  );
  // The lane reaches Playwright through the app's test:e2e script, so a flag
  // there (--update-snapshots, --ignore-snapshots) or a pre/post hook npm runs
  // around it would reach the lane without touching this workflow.
  const appScripts = JSON.parse(read('apps/app/package.json')).scripts;
  assert.equal(appScripts['test:e2e'], 'playwright test', 'apps/app test:e2e must be exactly `playwright test`');
  for (const hook of ['pretest:e2e', 'posttest:e2e']) {
    assert.equal(appScripts[hook], undefined, `apps/app must not define ${hook}; npm runs it around test:e2e`);
  }
  // A config-wide setting would loosen or skip every comparison the spec makes.
  const config = read(APP_PLAYWRIGHT_CONFIG).replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(
    config,
    /\b(updateSnapshots|ignoreSnapshots|toHaveScreenshot|toMatchSnapshot)\b/,
    `${APP_PLAYWRIGHT_CONFIG} must leave the screenshot options to the spec`,
  );

  const spec = read(VISUAL_SPEC);
  const options = /^const SCREENSHOT = \{\n([\s\S]*?)\n\} as const;$/m.exec(spec)?.[1];
  assert.deepEqual(
    options?.split('\n').map((line) => line.trim()),
    VISUAL_SCREENSHOT_OPTIONS,
    'the screenshot tolerance is pinned: per-pixel threshold 0.03, 0.1% of the screen',
  );
  // Each call is a whole statement of its own: nothing chained onto it and
  // nothing wrapped around it can swallow a failed comparison.
  const names = [
    ...spec.matchAll(/^ {4}await expect\(page\)\.toHaveScreenshot\("([a-z0-9-]+)\.png", SCREENSHOT\);$/gm),
  ].map((m) => m[1]);
  assert.equal(
    [...spec.matchAll(/toHaveScreenshot\(/g)].length,
    names.length,
    'every toHaveScreenshot call is a bare `await expect(page).toHaveScreenshot("<name>.png", SCREENSHOT);` line',
  );
  assert.deepEqual(names, ['home', 'brand', 'sign-in', 'faqs'], 'home, a brand page, sign-in and FAQs (#3358)');
  // SCREENSHOT appears in its declaration and in each call, nowhere else: an
  // Object.assign, a property write or a copy would change what the calls pass.
  assert.equal(
    [...spec.matchAll(/\bSCREENSHOT\b/g)].length,
    1 + names.length,
    'SCREENSHOT is declared once and only passed to toHaveScreenshot',
  );
  for (const [pattern, why] of [
    [/\bmaxDiffPixels\b/, 'a pixel-count budget would override the ratio'],
    [/toMatchSnapshot|expect\.configure/, 'only the pinned toHaveScreenshot options apply'],
    [/\.(skip|fixme|fail|only)\b|expectedStatus/, 'a skipped, expected-to-fail or excluded test passes on any picture'],
    [/\btry\b|\bcatch\b|\.finally\(/, 'a caught failure passes on any picture'],
  ]) {
    assert.doesNotMatch(spec, pattern, `${VISUAL_SPEC}: ${why}`);
  }

  // The lane runs on Linux, so only -linux baselines are ever read there. A
  // darwin or win32 file is a local run that was committed by mistake. Read
  // from git, so an uncommitted local render does not fail this check.
  const listed = spawnSync('git', ['ls-files', '-z', '--', VISUAL_BASELINE_DIR], { cwd: repoRoot, encoding: 'utf8', env: scrubGitEnv() });
  assert.equal(listed.status, 0, `git ls-files failed: ${listed.stderr}`);
  const committed = listed.stdout
    .split('\0')
    .filter(Boolean)
    .map((file) => file.slice(VISUAL_BASELINE_DIR.length + 1))
    .sort();
  const expected = names.flatMap((name) => VISUAL_PROJECTS.map((project) => `${name}-${project}-linux.png`)).sort();
  assert.deepEqual(committed, expected, 'one Linux baseline per page and project, nothing else');
  for (const file of expected) {
    const head = readFileSync(resolve(repoRoot, VISUAL_BASELINE_DIR, file)).subarray(0, 8);
    assert.deepEqual([...head], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], `${file} must be a real PNG`);
  }

  // Held still by the spec itself: every request is routed, the build's own
  // API is answered locally (fixtures or a 503), and only the page's own
  // origin is passed through. One `route.continue()` is that pass-through.
  assert.match(spec, /page\.route\("\*\*\/\*"/, 'every request goes through the spec');
  assert.match(spec, /env-manifest\.json/, 'the API origin comes from the served build');
  assert.equal([...spec.matchAll(/route\.continue\(/g)].length, 1, 'only the page origin may pass through');
  // nginx forwards some same-origin paths to other services (the share pages go
  // to the API). The pass-through must refuse every one of them.
  const refused = JSON.parse(/const SAME_ORIGIN_PROXIES = (\[[^\]]*\]);/.exec(spec)?.[1] ?? '[]');
  const nginx = read('apps/app/nginx.conf.template').replace(/#.*$/gm, '');
  const forwarded = nginx
    .split(/\blocation\s+/)
    .slice(1)
    .filter((block) => /\bproxy_pass\b/.test(block))
    .map((block) => /^(?:\^~|=|~\*?)?\s*(\S+)/.exec(block)[1]);
  assert.ok(forwarded.length > 0, 'nginx.conf.template forwarded paths must be readable');
  for (const prefix of forwarded) {
    assert.ok(
      refused.some((path) => prefix.startsWith(path)),
      `nginx forwards ${prefix} to another service; add it to SAME_ORIGIN_PROXIES in ${VISUAL_SPEC}`,
    );
  }
  assert.match(spec, /SAME_ORIGIN_PROXIES\.some\(/, 'the pass-through must check the forwarded paths');
  assert.doesNotMatch(spec, /route\.fallback\(|route\.fetch\(/, 'no API request may be forwarded');
  // Nor fetched from the test process and handed back (#3358 review round 2,
  // L1): the only network call the spec itself makes is the manifest read.
  assert.deepEqual(
    [...spec.matchAll(/^.*\bfetch\(.*$/gm)].map((m) => m[0].trim()),
    ['const response = await fetch(new URL("/env-manifest.json", baseURL));'],
    'the spec fetches env-manifest.json and nothing else',
  );
  assert.deepEqual(
    [...spec.matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]),
    ['node:fs', 'node:path', '@playwright/test'],
    'no HTTP client may be imported',
  );
  for (const [pattern, why] of [
    [/\brequire\(|\bimport\(/, 'no module may be loaded at run time (require.resolve finds the pinned fonts)'],
    [/\brequest\.(get|head|fetch|post|put|patch|delete)\(|\b(page|context)\.request\b|newContext|new WebSocket/, 'no request may be sent from the test'],
  ]) {
    assert.doesNotMatch(spec, pattern, `${VISUAL_SPEC}: ${why}`);
  }
  assert.match(spec, /status: 503/, 'unlisted API calls get a fixed failure, not the preview answer');
  assert.match(spec, /reducedMotion: "reduce"/);
});

test('the screenshot spec waits for images in view, within a time limit, and awaits that wait before every capture', () => {
  // #3358 review round 3 (Medium): a logo that arrives after the text changes the
  // picture from run to run, and the report then reads as a design change.
  // #6331 review, round 1: the capture is the viewport only, and a loading="lazy"
  // image far below the fold is never fetched (expo-image makes web images lazy by
  // default), so a wait on every <img> never ends. The wait covers the images whose
  // box meets the viewport. It also covers document.fonts.ready, which WebKit holds
  // until the page has finished loading, so one eager request that never ends
  // blocks it: ASSET_WAIT_MS bounds both, and the failure lists the images still
  // loading. All of it sits in ONE awaited evaluate: voided, or split into a second
  // one, the capture starts first and the wait changes nothing.
  const spec = read(VISUAL_SPEC);
  const open = /^async function openStill\([^)]*\): Promise<void> \{\n([\s\S]*?)\n\}$/m.exec(spec)?.[1];
  assert.ok(open, `${VISUAL_SPEC} must define openStill`);
  assert.equal(
    [...open.matchAll(/\bpage\.evaluate\(/g)].length,
    1,
    'openStill has one page.evaluate for the font and image waits; a second one could run unawaited',
  );
  const wait = /^ {2}await page\.evaluate\(async \(limitMs\) => \{\n([\s\S]*?)\n {2}\}, ASSET_WAIT_MS\);$/m.exec(open)?.[1];
  assert.ok(
    wait,
    'the font and image waits are one `await page.evaluate(async (limitMs) => {...}, ASSET_WAIT_MS);`, so the capture cannot start before they end',
  );
  const before = [open.search(/\.waitFor\(\{ state: "visible"/), open.search(/^ {2}await page\.evaluate\(/m)];
  assert.ok(before[0] >= 0 && before[0] < before[1], 'openStill waits for the ready text, then for fonts and images');

  // Only the images the capture can show. toHaveScreenshot takes the viewport,
  // so a full-page capture would need the wait to cover the whole page.
  assert.doesNotMatch(spec, /\bfullPage\b/, `${VISUAL_SPEC}: the image wait covers the viewport only; a full-page capture needs a wider wait`);
  const inView = /^ {4}const inView = \(image: HTMLImageElement\) => \{\n([\s\S]*?)\n {4}\};$/m.exec(wait)?.[1];
  assert.ok(inView, 'the evaluate defines `inView`, the test for an image the capture can show');
  assert.deepEqual(
    inView.split('\n').map((line) => line.trim()),
    [
      'const box = image.getBoundingClientRect();',
      'return box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight;',
    ],
    'an image is waited for only when its box meets the viewport',
  );

  // A failed image stays visible in the picture, so it ends the wait rather than
  // failing it; a pending one holds the capture until it loads or fails, and a
  // loaded one is decoded first.
  assert.match(
    wait,
    /\bconst whenSettled = \(image: HTMLImageElement\) =>\s*image\.complete\s*\?\s*image\.decode\(\)\s*:\s*new Promise<void>\(\(settle\) => \{[\s\S]*?addEventListener\("load"[\s\S]*?addEventListener\("error"/,
    'a loaded image is decoded before the capture; a pending one holds it until it loads or fails',
  );
  assert.match(
    wait,
    /\bconst settled = \(async \(\) => \{\s*await document\.fonts\.ready;\s*await Promise\.allSettled\(Array\.from\(document\.images\)\.filter\(inView\)\.map\(whenSettled\)\);\s*\}\)\(\);/,
    'the evaluate waits for fonts, then for every image in view, and a failed image ends its wait',
  );

  // The time limit: the capture waits for the fonts and images or the limit,
  // whichever ends first, and the limit fails the test with the images still
  // loading, so a stuck page is reported as itself and not as "Test timeout of
  // 90000ms". The list is read from the page when the limit passes, so it is
  // right even while the wait is still stuck on the fonts.
  assert.match(wait, /^ {4}await Promise\.race\(\[settled, limit\]\);$/m, 'the capture waits for the fonts and images or the limit');
  const limit = /^ {4}const limit = new Promise<never>\(\(_, reject\) => \{\n([\s\S]*?)\n {4}\}\);$/m.exec(wait)?.[1];
  assert.ok(limit, 'the evaluate defines `limit`, the promise that fails the wait');
  assert.match(limit, /\bsetTimeout\(\(\) => \{[\s\S]*?\}, limitMs\);/, 'the limit is the one the caller passes in');
  assert.match(limit, /\breject\(\s*new Error\(/, 'a stuck page fails the test');
  assert.match(
    limit,
    /Array\.from\(document\.images\)\s*\.filter\(\(image\) => !image\.complete\)\s*\.map\(\(image\) => `\$\{\(image\.currentSrc \|\| image\.src\)/,
    'the failure lists the images still loading by src',
  );
  assert.match(limit, /\$\{inView\(image\) \? "in view" : "out of view"\}/, 'the failure says which of them are in view');
  const ms = (text) => Number(text?.replaceAll('_', ''));
  const assetWait = ms(/^const ASSET_WAIT_MS = ([\d_]+);$/m.exec(spec)?.[1]);
  const readyWait = ms(/\.waitFor\(\{ state: "visible", timeout: ([\d_]+) \}\)/.exec(open)?.[1]);
  const pictureWait = ms(/^const SCREENSHOT = \{[\s\S]*?\n {2}timeout: ([\d_]+),\n/m.exec(spec)?.[1]);
  const testTimeout = ms(/\btest\.describe\.configure\(\{ timeout: ([\d_]+) \}\);/.exec(spec)?.[1]);
  assert.ok(
    [assetWait, readyWait, pictureWait, testTimeout].every((value) => Number.isFinite(value) && value > 0),
    'ASSET_WAIT_MS, the ready-text wait, the picture timeout and the test timeout must be plain millisecond numbers',
  );
  assert.ok(
    readyWait + assetWait + pictureWait < testTimeout,
    `the ready text (${readyWait} ms), the fonts and images (${assetWait} ms) and the picture (${pictureWait} ms) must fit in the ${testTimeout} ms test timeout, or a stuck page fails as "Test timeout" again`,
  );
  assert.equal([...spec.matchAll(/\bpage\.goto\(/g)].length, 1, 'only openStill opens a page');
  assert.equal(
    [...spec.matchAll(/^ {4}await openStill\(/gm)].length,
    [...spec.matchAll(/toHaveScreenshot\(/g)].length,
    'every capture follows an openStill call',
  );
});

test('the screenshot fixtures load under the Content-Security-Policy preview enforces', () => {
  // #3358 review round 2, H1: the browser refuses an image from a host that
  // img-src does not list before any request is made, so page.route never sees
  // it and never answers it. The fixture logos sat on such a host: the local
  // render (no policy) drew the grey placeholder, preview drew the brands'
  // initials, and home and the brand page failed on every preview run.
  const { directives } = appPageCsp();
  const allows = (directive, origin) => (directives.get(directive) ?? []).includes(origin);
  const apiOrigin = previewLaneApiOrigin();
  for (const directive of ['connect-src', 'img-src']) {
    assert.ok(allows(directive, apiOrigin), `the page policy's ${directive} must allow the build's API ${apiOrigin}`);
  }

  const spec = read(VISUAL_SPEC);
  // Fixture images are served from the build's API, which the spec answers
  // with the placeholder and the policy allows in img-src.
  assert.match(spec, /^const FIXTURE_IMAGE_PATH = "\/[^"]+\.png";$/m, 'fixture images have one path on the API');
  assert.match(spec, /`\$\{apiOrigin\}\$\{FIXTURE_IMAGE_PATH\}`/, 'fixture images are built on the API origin');
  assert.doesNotMatch(spec, /\blogo:\s*["'`]/, 'no fixture logo may name a host of its own');
  assert.match(spec, /request\.resourceType\(\) === "image"/, 'the spec answers images on the API itself');
  // Every other host the spec names is the font pair, each allowed for its use.
  const hosts = [...new Set([...spec.matchAll(/["'`](https?:\/\/[^/"'`$]+)/g)].map((m) => new URL(m[1]).origin))];
  assert.deepEqual(
    hosts.sort(),
    ['https://fonts.googleapis.com', 'https://fonts.gstatic.com'],
    `${VISUAL_SPEC} names only the Google Fonts hosts; any other host must be one the page policy allows`,
  );
  assert.ok(allows('style-src', 'https://fonts.googleapis.com'), 'style-src must allow the Google Fonts stylesheet');
  assert.ok(allows('font-src', 'https://fonts.gstatic.com'), 'font-src must allow the Google Fonts files');

  // The local renders, the baselines among them, use the same policy, with the
  // local API wherever the preview build's API is allowed.
  const script = read(VISUAL_SCRIPT);
  assert.match(script, /nginx\.conf\.template/, `${VISUAL_SCRIPT} must take the policy from nginx.conf.template`);
  assert.match(script, /-e "VISUAL_CSP=\$csp"/, `${VISUAL_SCRIPT} must hand the policy to the local server`);
  assert.match(
    script,
    /if \(type\.startsWith\("text\/html"\)\) headers\["content-security-policy"\] = csp;/,
    'the local server sends the policy with every page, as nginx does',
  );
});

test('the preview lane compares screenshots only when preview serves the run\'s own commit', () => {
  // #3358 review round 2, M1: the baselines and the spec are this run's
  // commit; the pictures are the served bundle's. The daily run checks out
  // main, while preview moves only on a promote, so after a PR refreshes the
  // baselines every daily run compared new baselines with the old bundle.
  const e2e = jobBlock(stripComments(read(E2E_PREVIEW)), 'e2e');
  const decide = /- name: Decide whether the screenshot checks apply\n([\s\S]*?)\n {6}- name:/.exec(e2e)?.[1] ?? '';
  assert.match(decide, /^\s+id: visual$/m, 'the decision is a step of its own');
  assert.match(decide, /SERVED_COMMIT: \$\{\{ needs\.wait\.outputs\.served_commit \}\}/);
  assert.match(
    decide,
    /if \[ "\$SERVED_COMMIT" = "\$\{GITHUB_SHA:0:12\}" \]; then\n\s+echo "run=true" >> "\$GITHUB_OUTPUT"\n\s+else\n\s+echo "run=false" >> "\$GITHUB_OUTPUT"/,
    'the screenshot checks run only when the served commit is this run\'s commit',
  );

  const playwright = /- name: Playwright against preview \(advisory\)\n([\s\S]*?)\n {6}- name:/.exec(e2e)?.[1] ?? '';
  assert.match(playwright, /VISUAL: \$\{\{ steps\.visual\.outputs\.run \}\}/);
  // The screenshot projects are named only inside that branch.
  const gated = /if \[ "\$VISUAL" = "true" \]; then\n\s+visual_projects="([^"]*)"\n\s+fi/.exec(playwright)?.[1];
  assert.equal(gated, VISUAL_PROJECTS.map((name) => `--project=${name}`).join(' '));
  assert.equal(
    [...playwright.matchAll(/--project=visual-/g)].length,
    VISUAL_PROJECTS.length,
    'the screenshot projects are named only where the served commit was checked',
  );
  assert.match(playwright, /--project=backend-desktop --project=backend-mobile \$visual_projects \\/);

  const summary = /- name: Summarize the advisory result\n([\s\S]*?)\n {6}- name:/.exec(e2e)?.[1] ?? '';
  assert.match(summary, /VISUAL: \$\{\{ steps\.visual\.outputs\.run \}\}/);
  assert.match(summary, /Screenshot checks skipped/, 'the summary says when the screenshot checks did not run');
});

test('the screenshot checks run only in their own Playwright projects, never in the local harness', () => {
  const config = read(APP_PLAYWRIGHT_CONFIG);
  assert.match(config, /^const visualScreensSpec = \/visual-screens\\\.spec\\\.ts\/;$/m);
  const projects = playwrightProjects(config);
  for (const name of VISUAL_PROJECTS) {
    assert.ok(projects.has(name), `${APP_PLAYWRIGHT_CONFIG} must define ${name}`);
    assert.match(projects.get(name), /^\s+testMatch: \[visualScreensSpec\],$/m, `${name} runs the screenshot spec only`);
  }
  // The devices the committed baselines were rendered with.
  assert.match(
    projects.get('visual-desktop'),
    /\.\.\.devices\["Desktop Chrome"\],\s+viewport: \{ width: 2048, height: 1005 \},/,
  );
  assert.match(projects.get('visual-mobile'), /use: \{ \.\.\.devices\["iPhone 12"\] \}/);
  // Every other project either matches named specs that are not this one, or
  // matches every spec and must then ignore this one.
  for (const [name, block] of projects) {
    if (VISUAL_PROJECTS.includes(name)) continue;
    const matched = /testMatch: \[([^\]]*)\]/.exec(block)?.[1];
    if (matched !== undefined) {
      assert.doesNotMatch(matched, /visual/i, `${name} must not match the screenshot spec`);
    } else {
      assert.match(
        /testIgnore: \[([^\]]*)\]/.exec(block)?.[1] ?? '',
        /\bvisualScreensSpec\b/,
        `${name} matches every spec, so it must ignore the screenshot spec`,
      );
    }
  }

  // The harness names its customer projects (no --project would run them all).
  const harness = /npm run test:e2e -w @gogocash\/mobile -- (.+)$/m.exec(read('scripts/e2e-run-tests.sh'))?.[1] ?? '';
  const harnessProjects = [...harness.matchAll(/--project=(\S+)/g)].map((m) => m[1]);
  assert.ok(harnessProjects.length > 0, 'the local harness must name the customer projects it runs');
  for (const name of harnessProjects) {
    assert.ok(projects.has(name), `the harness runs ${name}, which ${APP_PLAYWRIGHT_CONFIG} must define`);
    assert.ok(!VISUAL_PROJECTS.includes(name), `the local harness must not run ${name}`);
  }
});

test('a change to a file these preview contracts read runs them, locally and in CI', () => {
  // The contracts above read the preview specs, the app's Playwright config,
  // nginx's forwarded paths, the screenshot script and the local harness. A PR
  // that touches only one of those must still run this file.
  for (const file of [
    VISUAL_SPEC,
    'apps/app/e2e/public-routes.spec.ts',
    `${VISUAL_BASELINE_DIR}/home-visual-desktop-linux.png`,
    APP_PLAYWRIGHT_CONFIG,
    'apps/app/nginx.conf.template',
    VISUAL_SCRIPT,
    'scripts/e2e-run-tests.sh',
    // Its test:e2e script is how the lane reaches Playwright.
    'apps/app/package.json',
  ]) {
    assert.ok(
      resolveTouchedAreas([file]).resolved.includes('workflows'),
      `${file} must light the workflows area (scripts/ci/areas.json), which runs this file`,
    );
  }
});

test('visual-screens.sh hands extra arguments to Playwright as arguments, never as script text', () => {
  // #3358 review, L4: `$*` pasted into the generated run.sh turned
  // --grep "VIS-01 home|VIS-04" into a shell pipeline. docker, npm, node and
  // playwright are stubs here; the generated run.sh runs for real, from a
  // folder whose name has a space in it.
  const root = mkdtempSync(join(tmpdir(), 'visual screens '));
  try {
    const appDir = join(root, 'apps', 'app');
    const bin = join(root, 'stub-bin');
    for (const dir of [join(appDir, 'scripts'), join(root, 'node_modules', '.bin'), bin]) {
      mkdirSync(dir, { recursive: true });
    }
    writeFileSync(join(appDir, 'scripts', 'visual-screens.sh'), read(VISUAL_SCRIPT));
    // The real build inputs: the preview target's API URL, and the policy nginx
    // sends with every page.
    for (const file of ['apps/app/Dockerfile.web.depot', 'apps/app/nginx.conf.template', 'docker-bake.hcl']) {
      writeFileSync(join(root, file), read(file));
    }
    const stub = (file, lines) => {
      writeFileSync(file, ['#!/usr/bin/env bash', ...lines, ''].join('\n'));
      chmodSync(file, 0o755);
    };
    stub(join(bin, 'node'), ['if [ "${1:-}" = "-p" ]; then echo 0.0.0-stub; fi']);
    stub(join(bin, 'npm'), ['exit 0']);
    // `docker run [flags] IMAGE CMD...`: export each -e pair, then run CMD here.
    stub(join(bin, 'docker'), [
      'shift',
      'while [ $# -gt 0 ]; do',
      '  case "$1" in',
      '    -e) export "$2"; shift 2 ;;',
      '    -v) shift 2 ;;',
      '    -*) shift ;;',
      '    *) shift; break ;;',
      '  esac',
      'done',
      'exec "$@"',
    ]);
    stub(join(root, 'node_modules', '.bin', 'playwright'), [
      'printf "%s\\0" "$@" > "$ARGV_OUT"',
      'printf "%s" "${VISUAL_CSP:-}" > "$CSP_OUT"',
    ]);
    const argvOut = join(root, 'argv');
    const cspOut = join(root, 'csp');
    const run = (...args) => {
      rmSync(argvOut, { force: true });
      rmSync(cspOut, { force: true });
      const result = spawnSync('bash', [join(appDir, 'scripts', 'visual-screens.sh'), ...args], {
        encoding: 'utf8',
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ARGV_OUT: argvOut, CSP_OUT: cspOut },
        timeout: 30000,
      });
      assert.ifError(result.error);
      assert.equal(
        result.status,
        0,
        `visual-screens.sh ${args.join(' ')} exited ${result.status}:\n${result.stdout}${result.stderr}`,
      );
      return readFileSync(argvOut, 'utf8').split('\0').slice(0, -1);
    };

    const checked = run('check', '--grep', 'VIS-01 home|VIS-04');
    assert.deepEqual(checked.slice(-2), ['--grep', 'VIS-01 home|VIS-04'], 'the grep reaches Playwright as one argument');
    assert.deepEqual(checked.slice(0, 2), ['test', 'e2e/visual-screens.spec.ts']);
    for (const flag of [...VISUAL_PROJECTS.map((name) => `--project=${name}`), '--update-snapshots=none']) {
      assert.ok(checked.includes(flag), `check passes ${flag}`);
    }
    assert.ok(!checked.some((arg) => arg.startsWith('--project=backend-')), 'check runs the screenshot projects only');

    // #3358 review round 2, H1: the local server sends nginx's page policy,
    // with the local API allowed wherever the preview build's API is, so a
    // local render (and so a baseline) loads exactly what preview loads.
    const { policy } = appPageCsp();
    const previewApi = previewLaneApiOrigin();
    const served = readFileSync(cspOut, 'utf8');
    assert.equal(
      served,
      policy.replaceAll(previewApi, `${previewApi} http://127.0.0.1:18089`),
      'the local server gets the page policy with the local API beside the preview API',
    );
    const localImg = served.split(';').find((directive) => directive.trim().startsWith('img-src '));
    assert.ok(localImg?.split(/\s+/).includes('http://127.0.0.1:18089'), 'the local API is allowed for images');

    const updated = run('update');
    assert.ok(updated.includes('--update-snapshots=changed'), 'update rewrites the pictures that changed');
    assert.equal(updated.at(-1), '--update-snapshots=changed', 'no stray argument follows when none is given');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('E2E preview is advisory and can never gate a release', () => {
  const w = stripComments(read(E2E_PREVIEW));
  assert.match(
    w,
    /- name: Playwright against preview \(advisory\)\n\s+id: playwright\n\s+continue-on-error: true\n/,
    'the Playwright step must be continue-on-error',
  );
  assert.equal([...w.matchAll(/continue-on-error:\s*true/g)].length, 1, 'only the Playwright step is advisory');
  assert.match(w, /GITHUB_STEP_SUMMARY/, 'must report a summary');
  assert.match(w, /::warning::/, 'a failure must surface as a warning');
  assert.match(
    w,
    /if: \$\{\{ always\(\) && steps\.playwright\.outcome == 'failure' \}\}\n\s+uses: actions\/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a/,
    'the report and traces must upload on failure',
  );
  assert.match(w, /apps\/app\/playwright-report\//);
  assert.match(w, /apps\/app\/test-results\//);

  // Release gates select checks by name. Keep this lane's names clear of them,
  // and keep the gates from ever naming this lane.
  const checkNames = [
    /^name:\s*(.+)$/m.exec(w)[1],
    ...[...w.matchAll(/^ {4}name:\s*(.+)$/gm)].map((m) => m[1]),
  ];
  for (const name of checkNames) {
    for (const gate of ['CI gate', 'Release readiness', 'Pre-deploy verify', 'Images']) {
      assert.ok(!name.includes(gate), `check name "${name}" collides with release gate "${gate}"`);
    }
  }
  for (const consumer of ['scripts/release-readiness.mjs', 'scripts/promote-status.mjs', PROMOTE, AUTOMERGE]) {
    assert.doesNotMatch(read(consumer), /E2E preview|e2e-preview/, `${consumer} must not gate on the advisory E2E lane`);
  }
});

test('E2E preview waits on the release marker exactly when Images rebuilds the preview app', () => {
  // The preview app was image-pinned: a push reached it only after Images
  // published and the repin-preview job (removed in #8971) redeployed. Any path
  // that triggers Images moves the marker; any other push redeploys nothing, so
  // waiting would only time out.
  const images = stripComments(read(IMAGES));
  const pathsBlock = images.slice(images.indexOf('\n    paths:'), images.indexOf('\n  workflow_dispatch:'));
  const imagePaths = [...pathsBlock.matchAll(/^\s+-\s+"([^"]+)"\s*$/gm)].map((m) => m[1]).sort();
  assert.ok(imagePaths.length > 0, 'images.yml push paths must be readable');

  const w = stripComments(read(E2E_PREVIEW));
  const wait = jobBlock(w, 'wait');
  const filterLines = wait.slice(wait.indexOf('app_image:')).split('\n').slice(1);
  const filterPaths = [];
  for (const line of filterLines) {
    const match = /^\s+-\s+'([^']+)'\s*$/.exec(line);
    if (!match) break;
    filterPaths.push(match[1]);
  }
  assert.deepEqual(filterPaths.sort(), imagePaths, 'the app_image filter must mirror images.yml on.push.paths');
  assert.match(wait, /fetch-depth:\s*0/, 'Depot has no origin remote; the pre-push commit must be in the clone');
  assert.match(wait, /token:\s*""/, 'paths-filter must diff git, not the REST files route');
  assert.match(wait, /base:\s*\$\{\{\s*github\.ref\s*\}\}/, 'compare the lane to its own pre-push commit');

  // Same release-marker contract as pre-deploy-verify, not a new one.
  assert.match(wait, /\$\{EXPECTED_SHA:0:12\}/, 'the marker is the 12-hex SHA prefix');
  assert.match(wait, /\.commit\b/, 'the marker is env-manifest.json .commit');

  // Hidden code (#2785) before anything executes repository code.
  assert.match(wait, /node scripts\/check-hidden-code\.mjs/, 'the wait job must scan for hidden code');
  assert.doesNotMatch(wait, /npm (ci|run|exec)|setup-node-monorepo/, 'the scan job must stay install-free');
  assert.match(jobBlock(w, 'e2e'), /^\s{4}needs:\s*wait\s*$/m, 'nothing installs before the scan passes');
});

test('E2E preview fails closed when the path filter gives a push no answer (#3359 review r2 L2)', () => {
  // The perf-budgets M2 class: an empty filter answer read as "no rebuild"
  // made a renamed filter step test the old preview build without a word.
  const raw = read(E2E_PREVIEW);
  const served = stepBlock(stripComments(raw), 'Resolve the served preview build');
  assert.match(served, /^ {10}APP_IMAGE_CHANGED: \$\{\{ steps\.filter\.outputs\.app_image \}\}\s*$/m);
  const script = stepRunScript(jobBlock(raw, 'wait'), 'Resolve the served preview build');
  const run = (env) => {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-preview-served-'));
    try {
      // No network and no waiting: curl records that it ran and fails, sleep returns.
      const bin = join(dir, 'bin');
      mkdirSync(bin);
      writeFileSync(join(bin, 'curl'), `#!/bin/sh\necho called >> "${join(dir, 'curl-calls')}"\nexit 7\n`, { mode: 0o755 });
      writeFileSync(join(bin, 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      for (const file of ['output', 'summary']) writeFileSync(join(dir, file), '');
      const result = spawnSync('bash', ['-c', script], {
        encoding: 'utf8',
        env: {
          PATH: `${bin}:${process.env.PATH}`,
          GITHUB_OUTPUT: join(dir, 'output'),
          GITHUB_STEP_SUMMARY: join(dir, 'summary'),
          APP_WEB_URL: 'https://preview.invalid',
          EXPECTED_API_URL: 'https://api-preview.invalid',
          EXPECTED_APP_ENV: 'staging',
          EXPECTED_SHA: '0123456789abcdef0123456789abcdef01234567',
          ...env,
        },
      });
      return { status: result.status, log: `${result.stdout}${result.stderr}`, curl: existsSync(join(dir, 'curl-calls')) };
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  };
  for (const answer of ['', 'yes', 'True']) {
    const result = run({ EVENT_NAME: 'push', APP_IMAGE_CHANGED: answer });
    assert.equal(result.status, 1, `app_image='${answer}' must fail the run: ${result.log}`);
    assert.match(result.log, /::error::The path filter gave no answer for this preview push/);
    assert.equal(result.curl, false, 'it fails before it reads the preview app');
  }
  // A real answer, and a scheduled run with no filter at all, go on to read the app.
  for (const env of [{ EVENT_NAME: 'push', APP_IMAGE_CHANGED: 'false' }, { EVENT_NAME: 'schedule', APP_IMAGE_CHANGED: '' }]) {
    const result = run(env);
    assert.doesNotMatch(result.log, /path filter gave no answer/, JSON.stringify(env));
    assert.equal(result.curl, true, `${JSON.stringify(env)} reads the preview app`);
  }
});

// Performance budgets (#3359). The founder's decision A (1 Nov 2026): measure
// after merge on the preview lane, and build on a pull request only when it
// adds or upgrades a package. ci.yml stays lean; the builds live here.
const PERF_BUDGET_PR_PATHS = [
  'package-lock.json',
  'perf-budgets.json',
  'scripts/perf-budgets.mjs',
  '.depot/workflows/perf-budgets.yml',
];

// The list under a line that is only `key:` (a paths block or a filter).
const listUnder = (block, key) => {
  const start = block.search(new RegExp(`^\\s*${escapeRegExp(key)}:\\s*$`, 'm'));
  assert.notEqual(start, -1, `missing ${key}`);
  const items = [];
  for (const line of block.slice(start).split('\n').slice(1)) {
    const match = /^\s+-\s+["']([^"']+)["']\s*$/.exec(line);
    if (!match) break;
    items.push(match[1]);
  }
  return items;
};
const jobEnv = (block) => {
  const env = {};
  const start = block.search(/^ {4}env:\s*$/m);
  assert.notEqual(start, -1, 'the job must declare its build env');
  for (const line of block.slice(start).split('\n').slice(1)) {
    // stripComments leaves a blank line where a comment was.
    if (line.trim() === '') continue;
    const match = /^ {6}([A-Z0-9_]+):\s*(?:"(.*)"|\$\{\{.*\}\})\s*$/.exec(line);
    if (!match) break;
    env[match[1]] = match[2] ?? 'expression';
  }
  return env;
};
const bakeArgs = (target) => {
  const bake = stripComments(read(DOCKER_BAKE));
  const start = bake.indexOf(`target "${target}" {`);
  assert.notEqual(start, -1, `docker-bake.hcl must define ${target}`);
  const block = bake.slice(start, bake.indexOf('\n}\n', start));
  const args = block.slice(block.indexOf('args = {'));
  return Object.fromEntries(
    [...args.matchAll(/^\s+([A-Z0-9_]+)\s*=\s*"([^"]*)"\s*$/gm)].map((m) => [m[1], m[2]]),
  );
};

test('Perf budgets builds only on preview pushes and on pull requests that change a package (#3359)', () => {
  const w = stripComments(read(PERF_BUDGETS));
  const on = w.slice(w.indexOf('\non:'), w.indexOf('\nconcurrency:'));
  const pr = on.slice(on.indexOf('pull_request:'), on.indexOf('\n  push:'));
  assert.match(pr, /branches:\s*\[main\]/, 'pull requests into main only');
  assert.deepEqual(
    listUnder(pr, 'paths'),
    PERF_BUDGET_PR_PATHS,
    'a pull request builds only for a package change or a change to the budgets or this check',
  );
  const push = on.slice(on.indexOf('\n  push:'), on.indexOf('\n  workflow_dispatch:'));
  assert.match(push, /push:\s*\n\s+branches:\s*\[preview\]\s*$/, 'after merge, on the preview lane only');
  assert.match(on, /\n {2}workflow_dispatch:/, 'a manual run measures both apps');
  assert.match(w, /^permissions:\s*\n\s+contents:\s*read\s*$/m, 'read-only token');
  assert.doesNotMatch(w, /secrets\./, 'no secret reaches a build of pull request code');
  assert.match(
    w,
    /^concurrency:\n {2}group: perf-budgets-\$\{\{ github\.head_ref \|\| github\.sha \}\}\n {2}cancel-in-progress: true$/m,
    'a preview push keys on its own commit, so a newer push never cancels the measurement of an older push; a newer pull request push still cancels its older run',
  );
});

test('Perf budgets scans for hidden code before anything installs or builds', () => {
  const w = stripComments(read(PERF_BUDGETS));
  const changes = jobBlock(w, 'changes');
  assert.match(changes, /node scripts\/check-hidden-code\.mjs/, 'the first job must scan for hidden code');
  assert.doesNotMatch(changes, /npm (ci|run|exec)|setup-node-monorepo/, 'the scan job must stay install-free');
  for (const job of ['web', 'admin']) {
    assert.match(jobBlock(w, job), /^\s{4}needs:\s*changes\s*$/m, `${job} must wait for the scan`);
  }
  // A preview push measures only the app it changed; each filter covers that
  // app, the shared packages, the lockfile and the check itself.
  const shared = ['packages/**', 'package.json', ...PERF_BUDGET_PR_PATHS];
  const web = listUnder(changes, 'web');
  const admin = listUnder(changes, 'admin');
  assert.deepEqual([...web].sort(), ['apps/app/**', ...shared].sort());
  assert.deepEqual([...admin].sort(), ['apps/admin/**', ...shared].sort());
  assert.match(changes, /base:\s*\$\{\{\s*github\.ref\s*\}\}/, 'compare the lane to its own pre-push commit');
  assert.match(changes, /fetch-depth:\s*0/, 'the pre-push commit must be in the clone');
});

// One step of a job: from its `- name:` line to the next step or job.
const stepBlock = (block, stepName) => {
  const lines = block.split('\n');
  const start = lines.indexOf(`      - name: ${stepName}`);
  assert.notEqual(start, -1, `missing workflow step: ${stepName}`);
  const end = lines.findIndex((line, index) => index > start && /^ {6}- |^ {2}[a-zA-Z0-9_-]+:\s*$/.test(line));
  return lines.slice(start, end === -1 ? undefined : end).join('\n');
};
// The `run: |` script of a step that may set id, if or env before it.
const stepRunScript = (block, stepName) => {
  const lines = stepBlock(block, stepName).split('\n');
  const run = lines.indexOf('        run: |');
  assert.notEqual(run, -1, `${stepName} must be a shell run step`);
  return lines
    .slice(run + 1)
    .map((line) => line.slice(10))
    .join('\n');
};

test('Perf budgets measures the app a preview push changed, and fails closed when the filter gives no answer (#3359 review M2)', () => {
  const raw = read(PERF_BUDGETS);
  const w = stripComments(raw);
  const changes = jobBlock(w, 'changes');

  // The filter runs on a push, and its answers reach the build jobs.
  const filter = stepBlock(changes, 'Detect which app this preview push changed');
  assert.match(filter, /^ {8}id: filter\s*$/m, 'the pick step reads the filter by this id');
  assert.match(filter, /^ {8}if: github\.event_name == 'push'\s*$/m, 'the filter runs on every preview push');
  const pick = stepBlock(changes, 'Pick the apps');
  assert.match(pick, /^ {8}id: pick\s*$/m);
  assert.match(pick, /^ {10}EVENT_NAME: \$\{\{ github\.event_name \}\}\s*$/m);
  assert.match(pick, /^ {10}WEB_CHANGED: \$\{\{ steps\.filter\.outputs\.web \}\}\s*$/m);
  assert.match(pick, /^ {10}ADMIN_CHANGED: \$\{\{ steps\.filter\.outputs\.admin \}\}\s*$/m);
  assert.match(changes, /^ {6}web: \$\{\{ steps\.pick\.outputs\.web \}\}\s*$/m);
  assert.match(changes, /^ {6}admin: \$\{\{ steps\.pick\.outputs\.admin \}\}\s*$/m);
  assert.match(jobBlock(w, 'web'), /^ {4}if: needs\.changes\.outputs\.web == 'true'\s*$/m, 'the web build runs only when picked');
  assert.match(jobBlock(w, 'admin'), /^ {4}if: needs\.changes\.outputs\.admin == 'true'\s*$/m, 'the admin build runs only when picked');

  // Run the pick script itself.
  const script = stepRunScript(jobBlock(raw, 'changes'), 'Pick the apps');
  const pickApps = (env) => {
    const dir = mkdtempSync(join(tmpdir(), 'perf-budgets-pick-'));
    const output = join(dir, 'output');
    writeFileSync(output, '');
    try {
      const result = spawnSync('bash', ['-c', script], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH, GITHUB_OUTPUT: output, WEB_CHANGED: '', ADMIN_CHANGED: '', ...env },
      });
      return { status: result.status, log: `${result.stdout}${result.stderr}`, output: readFileSync(output, 'utf8') };
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  };
  for (const [web, admin] of [
    ['true', 'false'],
    ['false', 'true'],
    ['true', 'true'],
    ['false', 'false'],
  ]) {
    const run = pickApps({ EVENT_NAME: 'push', WEB_CHANGED: web, ADMIN_CHANGED: admin });
    assert.equal(run.status, 0, run.log);
    assert.equal(run.output, `web=${web}\nadmin=${admin}\n`, `a push that changed web=${web}, admin=${admin} measures exactly that`);
  }
  for (const [web, admin] of [
    ['', ''],
    ['true', ''],
    ['', 'false'],
    ['yes', 'false'],
  ]) {
    const run = pickApps({ EVENT_NAME: 'push', WEB_CHANGED: web, ADMIN_CHANGED: admin });
    assert.notEqual(run.status, 0, `no answer from the filter (web='${web}', admin='${admin}') must turn the check red, not skip both builds`);
    assert.match(run.log, /::error::/);
    assert.equal(run.output, '', 'no app is picked when the filter gave no answer');
  }
  for (const event of ['pull_request', 'workflow_dispatch']) {
    const run = pickApps({ EVENT_NAME: event });
    assert.equal(run.status, 0, run.log);
    assert.equal(run.output, 'web=true\nadmin=true\n', `${event} measures both apps`);
  }
});

// A Dockerfile's instructions with line continuations joined. A blank line
// inside a continuation (stripComments leaves one where a comment was) is
// dropped, as Docker drops comment lines there.
const dockerInstructions = (text) => {
  const out = [];
  let current = '';
  for (const line of text.split('\n')) {
    if (current !== '' && line.trim() === '') continue;
    const body = line.replace(/\s+$/, '');
    if (body.endsWith('\\')) {
      current += `${body.slice(0, -1)} `;
      continue;
    }
    current += body;
    if (current.trim() !== '') out.push(current.trim());
    current = '';
  }
  return out;
};

// What the build stage of a production Dockerfile does with the build flags
// that start with prefix: each ARG's default (an ARG without one is empty),
// and each literal ENV value. Docker gives an ENV value precedence over a build
// arg of the same name, so a literal wins over docker-bake.hcl and the Railway
// service variables alike, and `ENV X=$X` after it keeps it. A RUN line that
// sets a flag inline, or an ENV computed from another value, has no model here
// and fails (#3359 review r2 L1).
const dockerfileFlags = (file, prefix) => {
  const dockerfile = stripComments(read(file));
  const buildStage = dockerfile.slice(0, dockerfile.lastIndexOf('\nFROM '));
  const args = {};
  const literals = {};
  for (const instruction of dockerInstructions(buildStage)) {
    const keyword = instruction.split(/\s/, 1)[0].toUpperCase();
    const rest = instruction.slice(keyword.length).trim();
    if (keyword === 'ARG') {
      const match = /^([A-Za-z0-9_]+)(?:=(\S*))?$/.exec(rest);
      if (match && match[1].startsWith(prefix)) args[match[1]] = match[2] ?? '';
    } else if (keyword === 'ENV') {
      // `ENV KEY=value KEY2=value2`, or the older `ENV KEY value`.
      const pairs = /^[A-Za-z0-9_]+=/.test(rest)
        ? [...rest.matchAll(/([A-Za-z0-9_]+)=("[^"]*"|\S*)/g)].map((m) => [m[1], m[2]])
        : [rest.split(/\s+(.*)/s).slice(0, 2)];
      for (const [key, raw = ''] of pairs) {
        if (!key.startsWith(prefix)) continue;
        const value = raw.replace(/^"(.*)"$/s, '$1');
        if (value === `$${key}` || value === `\${${key}}`) continue;
        assert.ok(!value.includes('$'), `${file}: ENV ${key}=${value} computes a flag from another value, which this check cannot model`);
        literals[key] = value;
      }
    } else if (keyword === 'RUN') {
      assert.doesNotMatch(
        rest,
        new RegExp(`\\b${prefix}[A-Z0-9_]*=`),
        `${file}: a RUN line sets a ${prefix}* flag inline, so production builds with a value the size check does not use: ${rest.slice(0, 120)}`,
      );
    }
  }
  return { args, literals };
};

// Production's value of each flag: the Dockerfile's ARG defaults, then the
// bake targets in order, then the Dockerfile's literal ENV values.
const productionFlags = (file, prefix, targets) => {
  const { args, literals } = dockerfileFlags(file, prefix);
  const merged = { ...args };
  for (const target of targets) Object.assign(merged, bakeArgs(target));
  Object.assign(merged, literals);
  return Object.fromEntries(Object.entries(merged).filter(([key]) => key.startsWith(prefix)));
};

// Every `env:` of a job below the job itself (a step's env), by step.
const stepEnvs = (block) => {
  const envs = {};
  let step = '(before the first step)';
  const lines = block.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const stepStart = /^ {6}- ([a-z-]+):\s*(.*?)\s*$/.exec(lines[i]);
    if (stepStart) step = stepStart[1] === 'name' ? stepStart[2] : `${stepStart[1]}: ${stepStart[2]}`;
    const env = /^( +)env:\s*(.*?)\s*$/.exec(lines[i]);
    if (!env || env[1].length <= 4) continue;
    const values = {};
    if (env[2] !== '') values['(inline)'] = env[2];
    for (const line of lines.slice(i + 1)) {
      if (line.trim() === '') continue;
      const entry = /^( +)([A-Za-z0-9_]+):\s*(?:"(.*)"|(.*?))\s*$/.exec(line);
      if (!entry || entry[1].length <= env[1].length) break;
      values[entry[2]] = entry[3] ?? entry[4];
    }
    envs[step] = values;
  }
  return envs;
};
// Every `run:` value of a job, in order (a `run: |` script reads as "|").
const runLines = (block) => [...block.matchAll(/^\s+(?:- )?run:\s*(.*?)\s*$/gm)].map((m) => m[1]);

test('Perf budgets builds each app with the production flags and fails over budget', () => {
  const w = stripComments(read(PERF_BUDGETS));
  // Only the job env below reaches a build (#3359 review r2 L1): no
  // workflow-level env, no step env but the admin build's NODE_ENV, and each
  // run line is exactly the command the image runs.
  assert.doesNotMatch(w, /^env:/m, 'a workflow-level env would reach both builds without this test reading it');
  const web = jobBlock(w, 'web');
  assert.deepEqual(stepEnvs(web), {}, 'no step of the web job sets its own env; the job env is the one production is compared with');
  assert.deepEqual(runLines(web), [
    'npm run export:web -w @gogocash/mobile',
    'node scripts/perf-budgets.mjs --web-dist apps/app/dist --summary "$GITHUB_STEP_SUMMARY"',
  ]);
  const webEnv = jobEnv(web);
  assert.equal(webEnv.WEB_EXPORT_SOURCE_MAPS, '1', 'per-route numbers need the source maps');
  assert.equal(webEnv.EXPO_PUBLIC_WEB_BUILD_HOSTED, '1', 'the hosted-build guard runs, as in the image');
  assert.ok(Object.keys(bakeArgs('app-web-production')).length > 20, 'docker-bake.hcl app-web-production args must be readable');
  // Production's value of each flag: the Dockerfile production bakes sets the
  // defaults (an ARG with no default is empty), app-web's args override them,
  // app-web-production's override those, and a literal ENV in the Dockerfile
  // overrides all of them (#3359 review L3 and r2 L1: 12 flags come from the
  // Dockerfile alone, so a launch that flips a default must move the check
  // too).
  const bake = stripComments(read(DOCKER_BAKE));
  const appWeb = bake.slice(bake.indexOf('target "app-web" {'), bake.indexOf('\n}\n', bake.indexOf('target "app-web" {')));
  assert.match(appWeb, /^\s+dockerfile\s*=\s*"apps\/app\/Dockerfile\.web\.depot"\s*$/m, 'production bakes Dockerfile.web.depot');
  assert.doesNotMatch(
    bake.slice(bake.indexOf('target "app-web-production" {'), bake.indexOf('\n}\n', bake.indexOf('target "app-web-production" {'))),
    /^\s+dockerfile\s*=/m,
    'app-web-production inherits the Dockerfile of app-web',
  );
  const webFlags = dockerfileFlags('apps/app/Dockerfile.web.depot', 'EXPO_PUBLIC_');
  assert.ok(Object.keys(webFlags.args).length > 30, 'Dockerfile.web.depot ARG lines must be readable');
  assert.deepEqual(webFlags.literals, { EXPO_PUBLIC_WEB_BUILD_HOSTED: '1' }, 'the one flag the Dockerfile fixes');
  // Railway builds the same image from Dockerfile.web.railway
  // (apps/app/railway.json), so the two must not disagree on a default.
  assert.deepEqual(
    dockerfileFlags('apps/app/Dockerfile.web.railway', 'EXPO_PUBLIC_'),
    webFlags,
    'both production Dockerfiles share the flag defaults and fixed values',
  );
  const production = productionFlags('apps/app/Dockerfile.web.depot', 'EXPO_PUBLIC_', ['app-web', 'app-web-production']);
  assert.deepEqual(
    Object.keys(webEnv).filter((key) => key.startsWith('EXPO_PUBLIC_')).sort(),
    Object.keys(production).sort(),
    'the web job sets exactly the EXPO_PUBLIC_* values the production image build sets',
  );
  for (const [key, value] of Object.entries(production)) {
    if (value.startsWith('${')) {
      assert.match(webEnv[key] ?? '', /perf[-_]budget/, `${key} is a secret of the image build; it gets a placeholder here`);
    } else {
      assert.equal(webEnv[key], value, `${key} must match production (docker-bake.hcl, then the Dockerfile.web.depot default)`);
    }
  }

  const admin = jobBlock(w, 'admin');
  assert.deepEqual(
    stepEnvs(admin),
    { "Build the admin with production's flags": { NODE_ENV: 'production' } },
    'the admin build step adds only NODE_ENV, as the Dockerfile does',
  );
  assert.deepEqual(runLines(admin), [
    'npm run build:standalone -w gogocash-admin',
    'node scripts/perf-budgets.mjs --admin-dir apps/admin --summary "$GITHUB_STEP_SUMMARY"',
  ]);
  const adminEnv = jobEnv(admin);
  assert.ok(Object.keys(bakeArgs('admin-production')).length >= 4, 'docker-bake.hcl admin-production args must be readable');
  assert.ok(Object.keys(dockerfileFlags('apps/admin/Dockerfile', 'NEXT_PUBLIC_').args).length >= 7, 'apps/admin/Dockerfile ARG lines must be readable');
  // The same model for the admin: its Dockerfile's NEXT_PUBLIC_* ARGs (all
  // empty by default today), then admin and admin-production.
  const adminProduction = productionFlags('apps/admin/Dockerfile', 'NEXT_PUBLIC_', ['admin', 'admin-production']);
  assert.deepEqual(
    Object.keys(adminEnv).filter((key) => key.startsWith('NEXT_PUBLIC_')).sort(),
    Object.keys(adminProduction).sort(),
    'the admin job sets exactly the NEXT_PUBLIC_* values the production image build sets',
  );
  for (const [key, value] of Object.entries(adminProduction)) {
    if (value.startsWith('${')) {
      assert.ok(adminEnv[key], `${key} must be set, as the image build sets it`);
    } else {
      assert.equal(adminEnv[key], value, `${key} must match production (docker-bake.hcl admin-production, then apps/admin/Dockerfile)`);
    }
  }
  assert.equal(adminEnv.NEXT_PUBLIC_ADMIN_DESIGN_MIX, '', 'measured with the redesign switch as production has it');

  assert.doesNotMatch(w, /continue-on-error/, 'over budget must fail the job');
  assert.match(
    JSON.parse(read('package.json')).scripts['test:delivery-scripts'],
    /scripts\/perf-budgets\.test\.mjs/,
    'the size check runs its own tests in CI',
  );
});

test('Perf budgets is not a release gate, and ci.yml keeps the builds out', () => {
  const w = stripComments(read(PERF_BUDGETS));
  const checkNames = [/^name:\s*(.+)$/m.exec(w)[1], ...[...w.matchAll(/^ {4}name:\s*(.+)$/gm)].map((m) => m[1])];
  for (const name of checkNames) {
    for (const gate of ['CI gate', 'Release readiness', 'Pre-deploy verify', 'Images']) {
      assert.ok(!name.includes(gate), `check name "${name}" collides with release gate "${gate}"`);
    }
  }
  // ci.yml may list the budget files in a path filter (below), but never runs
  // the check or a build.
  assert.doesNotMatch(
    stripComments(read(CI)),
    /scripts\/perf-budgets\.mjs|perf-budgets\.yml|Perf budgets/,
    'ci.yml stays lean; the builds live in perf-budgets.yml',
  );
});

test('the size check tests run in CI and pre-push when the files they read change (#3359 review L2)', () => {
  const areas = loadAreasManifest();
  const ciFilters = parseCiYmlFilters(read(CI));
  const expectations = [
    // scripts/perf-budgets.test.mjs (delivery suite): the budget file, the
    // #3346 table each baseline is traced to, and production's compression.
    [
      'delivery',
      'DELIVERY_SCRIPTS',
      ['perf-budgets.json', 'docs/frontend/perf-baseline.md', 'apps/app/scripts/precompress-web-assets.mjs', 'apps/app/nginx.conf.template'],
    ],
    // scripts/ci-workflows.test.mjs pins the web build flags to production's.
    ['workflows', 'CI_WORKFLOWS', ['docker-bake.hcl', 'apps/app/Dockerfile.web.depot', 'apps/app/Dockerfile.web.railway']],
  ];
  for (const [id, shellKey, paths] of expectations) {
    const area = areas.areas.find((candidate) => candidate.id === id);
    for (const path of paths) {
      assert.ok(ciFilters[id]?.includes(path), `${path} must be listed in the ${id} filter of ci.yml`);
      assert.ok(areaMatches(path, area), `${path} must match the shared ${id} area`);
      assert.match(
        toShellFlags(resolveTouchedAreas([path], areas).resolved, areas),
        new RegExp(`^${shellKey}=1$`, 'm'),
        `${path} must trigger the ${id} gate in pre-push`,
      );
    }
  }
  assert.match(JSON.parse(read('package.json')).scripts['test:delivery-scripts'], /scripts\/perf-budgets\.test\.mjs/);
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

test('real-MongoDB recorded specs run nightly and never gate a pull request (#6694)', () => {
  const w = read(NIGHTLY);
  // The whole set of `on:` keys is compared. A check for one name lets
  // pull_request_target, merge_group and workflow_run through (#6699 review, L2).
  const onBlock = /^on:[ \t]*\n((?:[ \t]+.*\n|#.*\n|\n)*)/m.exec(w)?.[1] ?? '';
  assert.deepEqual(
    [...onBlock.matchAll(/^ {2}["']?([A-Za-z_]+)["']?:/gm)].map((m) => m[1]).sort(),
    ['schedule', 'workflow_dispatch'],
    'the only triggers are schedule and workflow_dispatch: no pull_request, pull_request_target, push, merge_group or workflow_run',
  );
  assert.match(onBlock, /schedule:\s*\n\s+-\s+cron:\s*"0 19 \* \* \*"/, '02:00 Asia/Bangkok');
  assert.equal((onBlock.match(/^\s+-\s+cron:/gm) ?? []).length, 1, 'one cron schedule');
  // One permissions: line, so no job-level block can override the read-only token.
  assert.equal(
    (w.match(/^[ \t]*["']?permissions["']?:/gm) ?? []).length,
    1,
    'one permissions: line: none at job level',
  );
  const permissions = /^["']?permissions["']?:[ \t]*\n((?:[ \t]+.*\n|#.*\n|\n)*)/m.exec(w)?.[1] ?? '';
  assert.deepEqual(
    permissions
      .split('\n')
      .map((line) => line.replace(/\s*#.*$/, '').trim())
      .filter(Boolean),
    ['contents: read'],
    'read-only token: contents: read and nothing else',
  );
  assert.doesNotMatch(w, /\bsecrets\b/, 'no secrets context, in any syntax');
  assert.equal((w.match(/^\s*concurrency:/gm) ?? []).length, 1, 'one concurrency block');
  assert.match(
    w,
    /^concurrency:\n {2}group: mongo-recorded-nightly-\$\{\{ github\.ref \}\}\n {2}cancel-in-progress: true$/m,
    "one group per ref, so a hand run on another branch cannot cancel main's night; cancel-in-progress stays true",
  );
  assert.match(w, /runs-on:\s*depot-ubuntu-24\.04-4\s*$/m);
  assert.match(w, /timeout-minutes:\s*90\s*$/m);
  // A failing night must be red: the step's exit code is npm's, through the pipe to tee
  // (#6699 review, L1).
  assert.match(
    w,
    /^ {10}set -euo pipefail\n {10}npm run test:mongo /m,
    'the test step runs under set -euo pipefail, directly before test:mongo',
  );
  assert.doesNotMatch(w, /continue-on-error/, 'no continue-on-error: a failing step fails the job');
  assert.equal((w.match(/^\s*if:/gm) ?? []).length, 1, 'only the summary step has an if:');
  assert.match(
    w,
    /^ {10}npm run test:mongo -w gogocash-api 2>&1 \| tee "\$RUNNER_TEMP\/mongo-recorded\.log"$/m,
    'the exact command, with no path arguments',
  );
  assert.equal((w.match(/test:mongo/g) ?? []).length, 1, 'one invocation');
  assert.match(w, /if:\s*failure\(\)/);
  assert.match(w, /GITHUB_STEP_SUMMARY/);
  assert.ok(
    w.includes(
      String.raw`grep -E '^(FAIL (src|test)/|\[mongo-test\] FAIL: )' "$RUNNER_TEMP/mongo-recorded.log"`,
    ),
    "the per-suite headers only, not the summary block's rootDir-relative repeats of them",
  );
  assert.equal(
    (w.match(/^ {12}echo '```'$/gm) ?? []).length,
    2,
    'the suite names sit inside one code fence',
  );
  const ci = read(CI);
  assert.doesNotMatch(ci, /test:mongo/, 'ci.yml must not run the recorded-spec suite');
  assert.doesNotMatch(ci, /mongo-test-replset/, 'ci.yml must not start the recorded-spec runner');
});

// Depot runs a `run:` step with no `shell:` as `bash -e {0}`. This runs the summary step's own
// script that way over a log, and returns what it wrote to $GITHUB_STEP_SUMMARY.
const runNightlySummaryStep = (log) => {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-summary-'));
  try {
    const script = join(dir, 'step.sh');
    const summary = join(dir, 'step-summary.md');
    writeFileSync(script, `${workflowStepScript(read(NIGHTLY), 'Write the failing suite names')}\n`);
    if (log !== null) writeFileSync(join(dir, 'mongo-recorded.log'), log);
    const result = spawnSync('bash', ['-e', script], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: summary },
    });
    return {
      status: result.status,
      stderr: result.stderr,
      summary: existsSync(summary) ? readFileSync(summary, 'utf8') : '',
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('the nightly failure summary names each failing suite once, inside a code fence (#6694)', () => {
  // The shape of a real failing night: jest prints `FAIL src/<path>` when each suite ends, and,
  // for a run of more than 20 suites, repeats every failure after "Summary of all failing tests"
  // with its path from the rootDir (#6699 review, L4). The runner's own lines come on stderr.
  // Jest starts its detail lines with U+25CF and joins names with U+203A; the characters are built
  // here so that this file stays ASCII.
  const dot = String.fromCharCode(0x25cf);
  const arrow = String.fromCharCode(0x203a);
  const log = [
    '> gogocash-api@0.0.1 test:mongo',
    '> node ../../scripts/mongo-test-replset.mjs',
    '[mongo-test] not run (they read none of MONGO_TEST_URI, QA_LOCAL_MONGO_URI or MONGO_URI; name one to run it): src/admin/missing-orders/missing-orders.cli.mongo.spec.ts',
    '[mongo-test] 200 specs under src and 12 under test read MONGO_TEST_URI, QA_LOCAL_MONGO_URI or MONGO_URI',
    'PASS src/ads/rewarded-ads.recorded.mongo.spec.ts',
    'FAIL src/pdpa/pdpa.recorded.mongo.spec.ts',
    `  ${dot} PDPA routes, recorded answers (#6399 Part 3) ${arrow} 01-consent-anonymous`,
    '',
    '    expect(received).toStrictEqual(expected) // deep equality',
    '',
    'FAIL src/offer/offer-public.recorded.mongo.spec.ts (10.054 s)',
    `  ${dot} Offer public, recorded answers ${arrow} 03-list`,
    'PASS src/fx/fx-services.recorded.mongo.spec.ts (1.2 s)',
    'FAIL src/common/scheduler-lock/scheduler-lock.recorded.mongo.spec.ts',
    `  ${dot} Scheduler lock, recorded answers ${arrow} 02-second-owner`,
    '',
    'Summary of all failing tests',
    'FAIL pdpa/pdpa.recorded.mongo.spec.ts',
    `  ${dot} PDPA routes, recorded answers (#6399 Part 3) ${arrow} 01-consent-anonymous`,
    '',
    'FAIL offer/offer-public.recorded.mongo.spec.ts (10.054 s)',
    `  ${dot} Offer public, recorded answers ${arrow} 03-list`,
    '',
    'FAIL common/scheduler-lock/scheduler-lock.recorded.mongo.spec.ts',
    `  ${dot} Scheduler lock, recorded answers ${arrow} 02-second-owner`,
    '',
    'Test Suites: 3 failed, 197 passed, 200 total',
    'Tests:       4 failed, 1 skipped, 3123 passed, 3128 total',
    'npm error Lifecycle script `test` failed with error:',
    '[mongo-test] apps/api: npm run test:e2e -- --no-watchman --json --maxWorkers=2',
    'PASS test/mintability.e2e-spec.ts',
    'FAIL test/withdraw-balance.e2e-spec.ts',
    `  ${dot} Withdraw balance ${arrow} pays once`,
    '',
    'Test Suites: 1 failed, 11 passed, 12 total',
    '[mongo-test] FAIL: 1 spec file(s) it was given did not run',
    '',
  ].join('\n');
  const suites = [
    'src/pdpa/pdpa.recorded.mongo.spec.ts',
    'src/offer/offer-public.recorded.mongo.spec.ts',
    'src/common/scheduler-lock/scheduler-lock.recorded.mongo.spec.ts',
    'test/withdraw-balance.e2e-spec.ts',
  ];
  const fenced = (summary) => {
    const lines = summary.split('\n');
    const open = lines.indexOf('```');
    const close = lines.indexOf('```', open + 1);
    assert.ok(open !== -1 && close > open, `the summary holds one code fence:\n${summary}`);
    return {
      before: lines.slice(0, open),
      inside: lines.slice(open + 1, close),
      after: lines.slice(close + 1),
    };
  };

  const failing = runNightlySummaryStep(log);
  assert.equal(failing.status, 0, failing.stderr);
  const { before, inside, after } = fenced(failing.summary);
  assert.deepEqual(before, ['## Real-MongoDB recorded specs failed', '']);
  assert.deepEqual(
    inside,
    [
      'FAIL src/pdpa/pdpa.recorded.mongo.spec.ts',
      'FAIL src/offer/offer-public.recorded.mongo.spec.ts (10.054 s)',
      'FAIL src/common/scheduler-lock/scheduler-lock.recorded.mongo.spec.ts',
      'FAIL test/withdraw-balance.e2e-spec.ts',
      '[mongo-test] FAIL: 1 spec file(s) it was given did not run',
    ],
    'each failing suite once, in log order: no PASS line, and none of the summary block repeats',
  );
  assert.deepEqual(after, [''], 'nothing follows the fence');
  for (const suite of suites) {
    assert.equal(failing.summary.split(suite).length - 1, 1, `${suite} is named once`);
  }

  // A log that names no suite, and a night that wrote no log, still say so inside the fence.
  for (const [label, text] of [
    ['a log with no FAIL line', 'PASS src/pdpa/pdpa.recorded.mongo.spec.ts\nTest Suites: 1 passed, 1 total\n'],
    ['no log', null],
  ]) {
    const result = runNightlySummaryStep(text);
    assert.equal(result.status, 0, `${label}: ${result.stderr}`);
    assert.deepEqual(fenced(result.summary).inside, ['(the log named no suite)'], label);
  }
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

// The zizmor scan rides the gitleaks job rather than a job of its own: every
// job starts its own runner, and this one already installs a pinned release
// the same way (#7439).
const ZIZMOR_SCAN_STEP = 'Workflow scan (zizmor, fails on Medium+ findings)';

test('devsecops installs a pinned, checksummed zizmor, runs both scans before the one step that runs checked-out code, and skips them when a lane push reuses the main verdict (#7439)', () => {
  const raw = read(DEVSECOPS);
  const gitleaks = jobBlock(raw, 'gitleaks');
  const install = stepRunScript(gitleaks, 'Install zizmor');
  assert.match(install, /^VERSION=1\.33\.1$/m, 'zizmor must stay pinned');
  assert.match(
    install,
    /^curl -fsSL "https:\/\/github\.com\/zizmorcore\/zizmor\/releases\/download\/v\$\{VERSION\}\/zizmor-x86_64-unknown-linux-gnu\.tar\.gz" -o \/tmp\/zizmor\.tgz$/m,
  );
  assert.match(
    install,
    /^printf '%s  %s\\n' '3e6a301c7a820a2501915f5a9de8c0486da82bdec7965f068477538a98743d43' \/tmp\/zizmor\.tgz \| sha256sum -c -$/m,
    'the release archive must match its pinned SHA-256',
  );
  assert.ok(
    install.indexOf('sha256sum -c -') < install.indexOf('tar -xzf /tmp/zizmor.tgz -C /tmp zizmor'),
    'the archive must be checked before it is unpacked',
  );

  // The exact step order (#7439 review H1). Validate runs the checked-out
  // commit's own tests, as the same user in the same tree, so it could
  // rewrite a workflow file or replace a scanner before a later scan: it
  // comes last. The secret scan comes before zizmor, so a zizmor finding
  // cannot keep it from running. A new step goes into this list on purpose.
  assert.deepEqual(jobStepIds(rawJobBlock(raw, 'gitleaks')), [
    'name: Reuse the main scan of this exact commit (lane pushes only)',
    'uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
    'name: Install gitleaks',
    'name: Secret scan (commits reachable from HEAD)',
    'name: Install zizmor',
    `name: ${ZIZMOR_SCAN_STEP}`,
    'name: Validate redacted baseline + rotation contract',
  ]);
  // Nothing for that last step to read: no job/workflow env, shell, or
  // defaults overrides (#7439 review L3/N3/N4), and no Git credential kept by
  // the checkout (#7439 review L7).
  assert.doesNotMatch(raw, /^['"]?(?:env|defaults)['"]?:/m, 'devsecops must set no top-level env or defaults');
  assert.doesNotMatch(
    gitleaks,
    /^ {4}['"]?(?:env|defaults|shell|continue-on-error)['"]?:/m,
    'the gitleaks job must set no job-level env, defaults, shell, or continue-on-error',
  );
  const checkout = gitleaks.split(/^(?= {6}- )/m).find((step) => /^ {6}- uses: actions\/checkout@/.test(step));
  assert.match(checkout, /^ {10}persist-credentials: false\s*$/m, 'the gitleaks checkout must not keep its Git credential');
  for (const name of ['Install zizmor', ZIZMOR_SCAN_STEP]) {
    const step = stepBlock(gitleaks, name);
    assert.match(
      step,
      /^ {8}if: steps\.reuse\.outputs\.reused != 'true'$/m,
      `${name} must skip when a lane push reuses the main verdict, as the other scan steps do`,
    );
    // zizmor runs --offline: it makes no network call and needs no token. The
    // step still runs with the job token Depot CI puts in every job's
    // environment (docs/depot.md); it must add no other.
    assert.doesNotMatch(
      step,
      /^ {8}['"]?(?:env|shell|continue-on-error)['"]?:|secrets\.|github\.token/m,
      `${name} must add no env, shell, continue-on-error, secret or GitHub token`,
    );
  }
});

// Runs the zizmor step's script in `cwd`, with a stub zizmor on PATH that
// records its arguments and exits with `code`. `argv` is null when the stub
// never ran.
const runZizmorStep = (cwd, code = 0) => {
  const script = workflowStepScript(read(DEVSECOPS), ZIZMOR_SCAN_STEP);
  const bin = mkdtempSync(join(tmpdir(), 'zizmor-stub-'));
  try {
    const argvFile = join(bin, 'argv');
    writeFileSync(join(bin, 'zizmor'), `#!/bin/bash\nprintf '%s\\n' "$@" > ${JSON.stringify(argvFile)}\nexit ${code}\n`);
    chmodSync(join(bin, 'zizmor'), 0o755);
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
    const run = spawnSync('bash', ['-c', script], { cwd, env, encoding: 'utf8' });
    const argv = existsSync(argvFile) ? readFileSync(argvFile, 'utf8').trimEnd().split('\n') : null;
    return { status: run.status, stdout: run.stdout, stderr: run.stderr, argv };
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
};
const ZIZMOR_FLAGS = ['--offline', '--no-config', '--no-ignores', '--strict-collection', '--min-severity', 'medium'];
// The local composite actions in the repo: action.yml or action.yaml, one
// folder deep under .depot/actions and .github/actions.
const localActionFiles = () =>
  ['.depot/actions', '.github/actions'].flatMap((dir) =>
    exists(dir)
      ? readdirSync(resolve(repoRoot, dir), { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .flatMap((entry) => ['action.yml', 'action.yaml'].map((name) => `${dir}/${entry.name}/${name}`))
          .filter((file) => exists(file))
      : [],
  );

test('the zizmor step gives zizmor every active workflow and local action, fails when zizmor fails, and fails before zizmor runs when there is none (#7439)', () => {
  // zizmor 1.33.1 collects nothing from .depot/workflows given as a directory
  // (exit 3, "no inputs collected"): it looks for .github/workflows inside
  // it. So the step lists the files itself.
  const scan = runZizmorStep(repoRoot);
  assert.equal(scan.status, 0, scan.stderr);
  // --no-config: no file in the tree can turn an audit off.
  // --no-ignores: no "# zizmor: ignore[...]" comment silences a finding.
  // Without it, one comment in a low-tier .github/workflows change could
  // clear a High finding and automerge. Only an edit to this step can.
  // --strict-collection: a file zizmor cannot parse fails the step instead
  // of being skipped with a warning.
  assert.deepEqual(scan.argv.slice(0, 6), ZIZMOR_FLAGS);
  assert.deepEqual(scan.argv.slice(6).sort(), [...activeWorkflowFiles(), ...localActionFiles()].sort());
  assert.ok(scan.argv.includes(SETUP), 'the composite that the Depot workflows run is scanned (#7439 review M1)');

  // zizmor exits 14 when it reports a finding, and the step must fail with
  // it. A stub that only exits 0 passed a step ending in `|| true` (#7439
  // review M2). The step's script cannot see continue-on-error, so it is
  // pinned out of the step and the job here.
  const finding = runZizmorStep(repoRoot, 14);
  assert.equal(finding.status, 14, 'a zizmor finding must fail the step');
  const commands = workflowStepScript(read(DEVSECOPS), ZIZMOR_SCAN_STEP)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
  assert.equal(
    commands.at(-1),
    'zizmor --offline --no-config --no-ignores --strict-collection --min-severity medium "${inputs[@]}"',
    'zizmor is the last command, so its exit status is the step\'s',
  );
  const gitleaks = jobBlock(read(DEVSECOPS), 'gitleaks');
  assert.doesNotMatch(stepBlock(gitleaks, ZIZMOR_SCAN_STEP), /continue-on-error/);
  assert.doesNotMatch(gitleaks, /^ {4}continue-on-error/m);

  // The globs on a tree that holds each kind of file (#7439 review L4): both
  // extensions in both workflow folders and both action folders. Not a
  // workflow in a subfolder (GitHub runs none, so _retired stays out), and
  // nothing else.
  const root = mkdtempSync(join(tmpdir(), 'zizmor-step-'));
  try {
    const files = {
      '.depot/workflows/a.yml': true,
      '.depot/workflows/b.yaml': true,
      '.depot/workflows/README.md': false,
      '.github/workflows/c.yml': true,
      '.github/workflows/d.yaml': true,
      '.github/workflows/_retired/e.yml': false,
      '.depot/actions/f/action.yml': true,
      '.depot/actions/g/action.yaml': true,
      '.depot/actions/h/nested/action.yml': false,
      '.github/actions/i/action.yml': true,
      '.github/actions/j/action.yaml': true,
      '.github/actions/k/other.yml': false,
    };
    for (const file of Object.keys(files)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), 'name: fixture\n');
    }
    const tree = runZizmorStep(root);
    assert.equal(tree.status, 0, tree.stderr);
    assert.deepEqual(tree.argv.slice(0, 6), ZIZMOR_FLAGS);
    assert.deepEqual(tree.argv.slice(6).sort(), Object.keys(files).filter((file) => files[file]).sort());

    const empty = join(root, 'empty');
    mkdirSync(empty);
    const none = runZizmorStep(empty);
    assert.equal(none.status, 1, none.stderr);
    assert.match(none.stdout, /^::error::No workflow file to scan/m);
    assert.equal(none.argv, null, 'zizmor must not run with no input');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('every local action or workflow that a scanned file uses is scanned too (#7439)', () => {
  // A workflow runs a local composite with `uses: ./<folder>`, and a local
  // reusable workflow with `uses: ./<file>.yml`. One outside the zizmor
  // step's list would carry a High finding past the gate (#7439 review M1).
  const scanned = runZizmorStep(repoRoot).argv.slice(6);
  const seen = [];
  for (const file of scanned) {
    for (const [, target] of stripComments(read(file)).matchAll(/\buses\b["']?[ \t]*:\s*["']?\.\/([^\s"'@]*)/g)) {
      const path = target.replace(/\/$/, '');
      const candidates = /\.ya?ml$/.test(path)
        ? [path]
        : ['action.yml', 'action.yaml'].map((name) => (path ? `${path}/${name}` : name));
      const found = candidates.filter((candidate) => exists(candidate));
      assert.equal(found.length, 1, `${file}: uses ./${path}, which names ${found.length} files`);
      assert.ok(scanned.includes(found[0]), `${file}: uses ./${path}, but the zizmor step does not scan ${found[0]}`);
      seen.push(found[0]);
    }
  }
  // The check reads something: eight Depot workflows run the shared composite.
  assert.ok(seen.includes(SETUP), 'no local uses was read');
});

test('every active workflow checkout sets persist-credentials: false (#7439 Part B)', () => {
  let checked = 0;
  for (const file of activeWorkflowFiles()) {
    const raw = stripComments(read(file));
    const jobsBody = raw.slice(raw.search(/^jobs:\s*$/m));
    const names = [...jobsBody.matchAll(/^ {2}([a-zA-Z0-9_-]+):\s*$/gm)].map((match) => match[1]);
    assert.ok(names.length > 0, `${file}: expected at least one job`);
    for (const jobName of names) {
      const steps = jobSteps(jobBlock(raw, jobName));
      for (const step of steps) {
        if (!/^actions\/checkout@/.test(actionOf(step))) continue;
        checked += 1;
        assert.match(
          step,
          /^ {10}persist-credentials: false\s*$/m,
          `${file} (${jobName}): actions/checkout must set persist-credentials: false so Git credentials do not stay in .git/config`,
        );
      }
    }
  }
  assert.ok(checked >= 50, `expected at least 50 active checkouts, found ${checked}`);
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
 * 2026-10-16: three exact-version acceptances added with the Wave 1–3
 * dependency upgrade, all expiring 2026-11-15. CVE-2026-85393 (node-forge)
 * and CVE-2026-93687 (braces) have no fixed release at all; CVE-2026-101916
 * covers only the @grpc/grpc-js 1.9.16 copy pinned by @firebase/firestore,
 * whose advisories are server-side behaviours no workspace exercises (the
 * 1.14 line is pinned to 1.14.5 in the root overrides block). Each statement
 * in .trivyignore.yaml carries its own remove-or-re-review instruction.
 *
 * 2026-10-25: CVE-2026-115895 (happy-dom 20.14.6) was added by #4051 and
 * retired the same day: the api runtime now deletes node_modules/happy-dom, so
 * no scanned image carries the version the waiver covered.
 *
 * 2026-10-25: CVE-2026-111181 (body-parser 2.3.0) and CVE-2026-113872 (multer
 * 2.4.0) were retired by a one-time min-release-age exception for body-parser
 * 2.4.0 and multer 2.5.0, both published 2026-10-22 and approved by the founder
 * for these two packages only.
 *
 * 2026-10-31: Images Candidate · scan · promote digest went red on nearly every
 * preview push while DevSecOps trivy-fs stayed green — Images always downloads
 * a fresh Trivy DB; DevSecOps can hit a same-day Depot Cache. CVE-2026-116689
 * (follow-redirects 1.16.1, fixed 1.16.2) is the api-image finding; five new
 * node-forge 1.4.0 HIGHs (fixed 1.4.2) were waived the same day so a fresh
 * DevSecOps cache cannot flip the release gate before the override pins land.
 *
 * 2026-11-01: the six node-forge 1.4.0 waivers and CVE-2026-116689
 * (follow-redirects 1.16.1) were retired. #4924 moved the lockfile to
 * node-forge 1.4.1 and follow-redirects 1.16.2, so neither purl is in the
 * tree, and the follow-redirects entry would have expired on 2026-11-02.
 *
 * 2026-11-01: CVE-2023-54404 (zod 3.25.76, Dependabot #180) was retired. #5161
 * moved the app to Expo SDK 58.0.22, whose @expo/cli no longer depends on zod,
 * and the root overrides pin zod 4.6.7, so no 3.x package is left in the tree.
 * The legacy zod/v3 implementation inside 4.6.7 is still reachable through
 * admin-mcp's advertised schemas from a local stdio caller (see the note in
 * .trivyignore.yaml). The upgrade went in under a one-time min-release-age
 * exception the founder approved for exactly 50 versions published 2026-10-26
 * to 2026-10-31: Expo's packages, including noxcturnal (a single-maintainer
 * package published from GitHub Actions without a provenance attestation), and
 * Meta's React Native and Hermes compiler.
 *
 * 2026-11-14: CVE-2026-101916 (@grpc/grpc-js 1.9.16) and CVE-2026-93687 (braces
 * 3.0.3) were retired one day before their 2026-11-15 expiry, because neither
 * matched a finding. #3579 (2026-10-18) mapped every @grpc/grpc-js 1.9.x request
 * onto 1.14.5 through the root overrides, so the 1.9.16 purl is not in the tree,
 * and the "no copy below 1.13.6" floor in dependency-hygiene.test.mjs keeps it
 * out. GitHub withdrew the braces advisory on 2026-10-23 and the Trivy DB of
 * 2026-11-14 holds no record for braces 3.0.3. Empty is the goal state.
 *
 * 2026-12-10: CVE-2026-144302 and CVE-2026-144303 (websocket-driver 0.8.2)
 * retired once 0.8.3 cleared min-release-age=7; root override bumped to 0.8.3
 * and dependency-hygiene.test.mjs enforces the 0.8.3 floor. Empty is the goal
 * state.
 */
const ACCEPTED_TRIVY_EXCEPTIONS = [];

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
    const boundaryIndex = block.indexOf(boundary);
    assert.ok(workflowContract >= 0, `${label} must validate the exact Trivy exception contract`);
    assert.ok(assetGuard >= 0, `${label} must reject dangerous image magic bytes`);
    assert.ok(reachability >= 0, `${label} must re-derive image-size waiver reachability`);
    assert.ok(boundaryIndex >= 0, `${label} must expose the guarded execution boundary`);
    assert.ok(workflowContract < boundaryIndex, `${label} must validate exceptions before ${boundary}`);
    assert.ok(assetGuard < boundaryIndex, `${label} must validate image inputs before ${boundary}`);
    assert.ok(reachability < boundaryIndex, `${label} must re-derive image-size reachability before ${boundary}`);
  }

  const dockerCache = read(DOCKER_CACHE);
  const assetValidation = jobBlock(dockerCache, 'validate-assets');
  const cacheWarm = jobBlock(dockerCache, 'bake');
  assert.match(assetValidation, /scripts\/image-asset-magic-bytes\.test\.mjs/);
  assert.match(assetValidation, /permissions:\s*\n\s+contents:\s*read/);
  assert.doesNotMatch(assetValidation, /id-token:\s*write/, 'mutable PR validation must never receive OIDC authority');
  assert.match(cacheWarm, /needs:\s*\[validate-assets\]/, 'the bake must wait for asset validation');
  // The bake authenticates with the DEPOT_TOKEN Depot CI injects into every
  // job, validate-assets included; the grant is bake-action's fallback only
  // (#7026 review L1).
  assert.match(cacheWarm, /permissions:[\s\S]*?id-token:\s*write/, 'only the bake job has id-token: write');
  assert.doesNotMatch(
    cacheWarm,
    /scripts\/image-asset-magic-bytes\.test\.mjs/,
    'the bake job must not directly execute mutable PR validation code',
  );
});

test('waiver and asset-guard changes always trigger their local and CI contracts', () => {
  const ci = read(CI);
  const prePush = read(resolve(repoRoot, '.githooks/pre-push'));
  const dockerCache = read(DOCKER_CACHE);
  const areas = loadAreasManifest();
  assert.match(ci, /workflows:[\s\S]*?\.trivyignore\.yaml/, 'waiver-only PRs must run the workflow contract job');
  assert.match(prePush, /node scripts\/ci\/touched-areas\.mjs --shell/);
  assert.match(
    toShellFlags(resolveTouchedAreas(['.trivyignore.yaml'], areas).resolved, areas),
    /^CI_WORKFLOWS=1$/m,
  );
  assert.match(
    toShellFlags(resolveTouchedAreas(['scripts/image-asset-magic-bytes.test.mjs'], areas).resolved, areas),
    /^SECURITY=1$/m,
  );
  assert.match(
    toShellFlags(resolveTouchedAreas(['scripts/image-size-reachability.test.mjs'], areas).resolved, areas),
    /^SECURITY=1$/m,
  );
  assert.match(
    dockerCache,
    /paths:[\s\S]*?scripts\/image-asset-magic-bytes\.test\.mjs/,
    'asset-guard changes must exercise the cache-warm build boundary',
  );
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
  const doctor = hook.indexOf('node scripts/agent-doctor.mjs');
  assert.ok(doctor > hookScan, 'pre-push must run agent-doctor after the hidden-code scan');
  assert.ok(doctor < firstGate, 'pre-push must run agent-doctor before workspace gates load tooling');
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

  // The API image (gogocash-api, gogocash-worker and the preview API) is also
  // built by Railway straight from the pushed branch (#3663). Its scan must cover
  // the API source, so it has to come after `COPY apps/api` and before the build.
  const api = stripComments(read('apps/api/Dockerfile'));
  const apiCopy = api.indexOf('COPY scripts/check-hidden-code.mjs ./scripts/check-hidden-code.mjs');
  const apiSource = api.indexOf('COPY apps/api ./apps/api');
  const apiScan = api.search(/RUN node scripts\/check-hidden-code\.mjs --dir apps\/api --dir packages\b/);
  const apiBuild = api.indexOf('npm run build -w gogocash-api');
  assert.ok(apiCopy > 0, 'apps/api/Dockerfile must copy the hidden-code scanner into the build stage');
  assert.ok(apiSource > 0 && apiScan > apiSource, 'apps/api/Dockerfile must scan apps/api after copying it');
  assert.ok(apiCopy < apiScan, 'apps/api/Dockerfile must copy the scanner before running it');
  assert.ok(apiBuild > 0 && apiScan < apiBuild, 'apps/api/Dockerfile must scan before `npm run build`');
});

test('DevSecOps fails a lane push that no merge or promotion could produce', () => {
  const w = stripComments(read(DEVSECOPS));
  const provenance = jobBlock(w, 'provenance');
  assert.match(provenance, /node scripts\/check-commit-provenance\.mjs/);
  assert.match(provenance, /node --test scripts\/check-commit-provenance\.test\.mjs/);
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
  assert.match(w, /push:\s*\n\s*branches:\s*\[main, preview, production\]/, 'every lane push must be checked');
});

// #4079: both jobs install nothing, yet setup-node's npm cache lookup stalled
// past the 5-minute timeout and cancelled the lane. Pin the cache off and keep
// the install-free shape, so a later edit cannot quietly bring either back.
test('the two 5-minute DevSecOps lane jobs skip the npm cache and install nothing', () => {
  const w = stripComments(read(DEVSECOPS));
  const setupNodeStep = (block) => {
    const lines = block.split('\n');
    const start = lines.findIndex((line) => line.startsWith('      - uses: actions/setup-node@'));
    assert.notEqual(start, -1, 'lane job must run setup-node');
    const next = lines.findIndex((line, index) => index > start && line.startsWith('      - '));
    return lines.slice(start, next === -1 ? undefined : next).join('\n');
  };
  for (const job of ['hidden-code', 'provenance']) {
    const block = jobBlock(w, job);
    assert.match(
      setupNodeStep(block),
      /^\s+package-manager-cache:\s*false\s*$/m,
      `${job} must set package-manager-cache: false on its setup-node step (#4079)`,
    );
    assert.doesNotMatch(block, /\bnpm\s+(?:ci|install|i)\b/, `${job} must not run npm ci or npm install (#4079)`);
  }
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

test('images.yml grants id-token and packages to the publish job only (#7439)', () => {
  // zizmor excessive-permissions (High): a workflow-level grant reaches every
  // job. These two once reached the repin-preview job, which held the Railway
  // preview write token and needed neither; that job is gone (#8971), and the
  // workflow level stays at contents: read.
  const raw = read(IMAGES);
  const jobsAt = raw.search(/^jobs:\s*$/m);
  const topLevel = /^permissions:\n((?: {2}\S.*\n)+)/m.exec(raw.slice(0, jobsAt))?.[1] ?? '';
  assert.deepEqual(
    topLevel.split('\n').map((line) => line.trim()).filter(Boolean),
    ['contents: read'],
  );
  // A new job must be added here on purpose, with its grants.
  const jobs = [...raw.slice(jobsAt).matchAll(/^ {2}([a-zA-Z0-9_-]+):\s*$/gm)].map(([, job]) => job);
  assert.deepEqual(jobs, ['publish']);
  assert.deepEqual(jobPermissions(rawJobBlock(raw, 'publish')), [
    'contents: read',
    'id-token: write',
    'packages: write',
  ]);
  // Grants in block form only: an inline one, such as `permissions:
  // write-all`, reads as no block above (#7439 review L2).
  for (const job of jobs) {
    const lines = rawJobBlock(raw, job)
      .split('\n')
      .filter((line) => /^\s*["']?permissions["']?\s*:/.test(line));
    assert.deepEqual(lines, job === 'publish' ? ['    permissions:'] : [], `${job}: its permissions lines`);
  }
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

test('images.yml keeps Candidate · scan · promote digest fail-closed (not advisory)', () => {
  // 2026-10-31: Images went red on nearly every preview push while DevSecOps
  // stayed green. Root cause was a fresh Trivy DB on Images vs a day-keyed
  // Depot Cache on DevSecOps — not a reason to downgrade this gate. Throughput
  // plan item 8(a) allows advisory only with an explicit owner; the chosen
  // fix is exact .trivyignore.yaml purls + later override pins.
  const raw = read(IMAGES);
  const publish = jobBlock(stripComments(raw), 'publish');
  assert.match(
    raw,
    /do not mark this job advisory/,
    'images.yml must document that Candidate · scan · promote digest stays fail-closed',
  );
  assert.match(
    raw,
    /fresh Trivy DB/,
    'images.yml must document the fresh-DB vs DevSecOps day-cache asymmetry',
  );
  assert.doesNotMatch(
    publish,
    /continue-on-error:\s*true/,
    'publish must not become advisory via continue-on-error',
  );
  assert.match(
    read('knowledge/practice/security-baseline.md'),
    /Images can go red while DevSecOps stays green/,
    'security-baseline must carry the Images/DevSecOps Trivy DB asymmetry',
  );
});

// #7011, the interim fix for #7026's open item O1: Depot CI injects a job
// token into every job, and a pull-request job has built in project
// 8jr212srbj with one. Any build in a project can write its cache, so the
// release images reuse no build-step layer from it. At the pin,
// depot/bake-action v1.13.0 turns `no-cache: true` into
// `depot bake --no-cache`, "Do not use cache when building the image": every
// RUN, and every later step in its stage, re-runs. Each stage's base image,
// a `# syntax` frontend image and the WORKDIR before the stage's first RUN
// can still come from the cache, and that build still writes its own layers
// there. So this stops the release images reusing a planted build-step
// layer, and stops no one writing to the cache. Only keeping pull-request
// jobs from building there, a Depot-side control, closes both.
// The inputs a step passes in its `with:` block, as [key, value] pairs, read
// two spaces deeper than `with:`. A deeper line continues a value; any other
// line there fails instead of reading as no input.
const stepInputs = (step) => {
  const lines = step.split('\n');
  const at = lines.findIndex((line) => /^ {8}with:\s*$/.test(line));
  if (at === -1) return [];
  const inputs = [];
  for (const line of lines.slice(at + 1)) {
    if (line.trim() === '' || line.startsWith('           ')) continue;
    if (!line.startsWith('          ')) break;
    const input = /^ {10}([A-Za-z0-9_-]+):[ \t]*(.*?)\s*$/.exec(line);
    assert.ok(input, `unreadable line under with: ${line.trim()}`);
    inputs.push([input[1], input[2]]);
  }
  return inputs;
};

test('images.yml builds every image with no-cache, so a release image reuses no build-step layer a pull-request job could have written (#7011, #7026 O1)', () => {
  const builds = activeSteps().filter(({ file, step }) => file === IMAGES && buildsWithDepot(step));
  assert.ok(builds.length > 0, 'images.yml must hold a Depot build for this test to read');
  for (const place of builds) {
    if (/^depot\/(bake|build-push)-action@/.test(actionOf(place.step))) {
      assert.deepEqual(
        stepInputs(place.step).filter(([key]) => key === 'no-cache'),
        [['no-cache', 'true']],
        `${placeOf(place)} must pass no-cache: true, once, in its with: block`,
      );
      // Nothing else in the step may name it, such as a `set:` override:
      // Depot's docs do not say which of the two would win.
      assert.equal(place.step.match(/no-cache/gi).length, 1, `${placeOf(place)}: no-cache set twice`);
      continue;
    }
    // A run step: each depot build or bake command in it passes --no-cache.
    const commands = place.step.replace(/\\\n/g, ' ').split(/\n|&&|;|\|/);
    for (const command of commands.filter((text) => /\bdepot[ \t]+(bake|build)\b/.test(text))) {
      assert.match(command, /(^|\s)--no-cache(?=\s|$)/, `${placeOf(place)}: ${command.trim()} must pass --no-cache`);
    }
  }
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

test('release automation never forces, never skips evidence, and keeps production human-triggered', () => {
  const automerge = stripComments(read(AUTOMERGE));
  // The label gate since secret scoping step 1 (26 Nov 2026): a sweep lists
  // only the PRs labelled automerge, and re-reads the label on each one.
  assert.match(
    automerge,
    /gh pr list --repo "\$REPO" --state open --base main \\\n\s+--label automerge --json number/,
    'automerge must sweep only PRs labelled automerge',
  );
  assert.match(
    automerge,
    /labeled: \(\[\.labels\[\]\.name\] \| index\("automerge"\) != null\)/,
    'automerge must re-read the automerge label on each PR before it merges',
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
    'automerge must exclude its own check runs — a run a pull request started before 26 Nov 2026 reported against the PR head and would wait on itself, and a stale failure would poison the PR forever',
  );
  // A pull request no longer starts automerge (secret scoping step 1): the
  // sweep every 30 minutes re-arms each labelled PR, new commits included.
  assert.deepEqual(workflowTriggers(read(AUTOMERGE)).sort(), ['schedule', 'workflow_dispatch'], 'only a schedule or a dispatch starts automerge');
  assert.match(automerge, /^ {2}schedule:\n {4}- cron: "7,37 \* \* \* \*"$/m, 'the sweep re-arms each labelled PR every 30 minutes');
  assert.match(
    automerge,
    /was not merged/,
    'a refusal must fail the job visibly — run #1 refused and reported green',
  );
  const lockAt = automerge.indexOf('node scripts/risk-tier.mjs --founder-locked');
  const mergeAt = automerge.indexOf('gh pr merge');
  assert.ok(
    lockAt !== -1 && mergeAt !== -1 && lockAt < mergeAt,
    'automerge must run the founder-lock check before gh pr merge',
  );
  assert.match(
    automerge,
    /founder-locked path; founder merges/,
    'a founder-locked refusal must be visible in the log and the PR comment',
  );
  assert.match(
    automerge,
    /ref: main/,
    'automerge must run the policy script from main, not the PR head',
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

test('images.yml has no Railway write: the repin-preview job left with the deleted preview app (#8971)', () => {
  // The job pinned gogocash-app-preview to the digest a run scanned. That
  // service was deleted when preview moved to Cloudflare Workers, so the job
  // failed on every preview push and its red check hid real failures. Nothing
  // in this workflow may write Railway or take its place.
  const raw = read(IMAGES);
  assert.doesNotMatch(raw, /^ {2}repin-preview:\s*$/m, 'images.yml must not define a repin-preview job');
  const w = stripComments(raw);
  assert.doesNotMatch(w, /RAILWAY_[A-Z_]+/, 'images.yml must not name a Railway token or variable');
  assert.doesNotMatch(w, /@railway\/cli/, 'images.yml must not install the Railway CLI');
  assert.doesNotMatch(w, /\brailway (api|redeploy|variable|up|service)\b/, 'images.yml must never call the Railway CLI');
  assert.doesNotMatch(w, /railway-repin-preview-app/, 'images.yml must not run the repin script');
});

test('branch hidden-code scan sweeps every branch and tag hourly, executes nothing it scans, and alerts', () => {
  // 2026-10-16: 298 branches were force-pushed with a payload hidden in
  // apps/admin/postcss.config.js. Every existing guard scans only the tree
  // being committed, pushed or built, so nothing noticed until a push hit the
  // gate. This sweep finds it within the hour, whoever is (not) pushing.
  const w = stripComments(read(BRANCH_SCAN));
  assert.match(w, /^\s*-\s*cron:\s*"\d{1,2} \* \* \* \*"/m, 'must run hourly');
  assert.match(w, /^\s*workflow_dispatch:/m, 'must be runnable on demand');
  assert.match(w, /if:\s*github\.ref == 'refs\/heads\/main'/, 'scanner code must come from main');

  const permissions = w.match(/^permissions:\s*\n((?:\s{2}\S.*\n)+)/m)?.[1] ?? '';
  assert.match(permissions, /contents:\s*read/);
  assert.match(permissions, /issues:\s*write/, 'a hit must be able to open an alert issue');
  assert.doesNotMatch(permissions, /contents:\s*write/, 'the sweep must never write code');

  assert.match(w, /\+refs\/heads\/\*:refs\/remotes\/origin\/\*/, 'must fetch every branch');
  assert.match(w, /\+refs\/tags\/\*:refs\/tags\/\*/, 'must fetch every tag');
  assert.match(w, /check-hidden-code\.mjs --each-ref refs\/remotes\/origin\//);
  assert.match(w, /check-hidden-code\.mjs --each-ref refs\/tags\//);

  // Scanned trees are read from the object store, never installed or built:
  // the payload runs the moment a toolchain loads the poisoned config.
  assert.doesNotMatch(w, /\b(?:npm|pnpm|yarn|npx|turbo)\b/, 'must not install or run project code');

  assert.match(w, /if:\s*failure\(\)/, 'a hit must raise an alert, not just a red run');
  assert.match(w, /gh issue (?:create|comment)/, 'the alert is a GitHub issue the admins are notified of');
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
    /actions\/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1\s*\n\s*with:\s*\n\s*ref:\s*\$\{\{\s*github\.sha\s*\}\}\s*\n\s*fetch-depth:\s*0\s*\n\s*persist-credentials:\s*false/,
    'Railway drift must checkout the immutable trusted main SHA without persisting credentials',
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
    const connectIndex = source.indexOf('await mongoose.connect(mongoUri);');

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

test('production config never enables the admin MCP session', () => {
  // The admin MCP session is fail-closed in code: `isAdminMcpSessionEnabled`
  // requires ADMIN_MCP_SESSION_ENABLED to be exactly 'true' AND a valid
  // ADMIN_MCP_SESSION_GENERATION. There is no environment check behind it,
  // because apps/api has no notion of "am I production" at all, so the only
  // thing keeping it off production is those variables never being set there.
  //
  // KEY NAMES ONLY. No value is read, printed, or asserted on.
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
});

test('no env template declares the retired ADMIN_NATIVE_* flags', () => {
  // The native admin app and its API session channel were removed on
  // 2026-10-16. Nothing reads these keys any more, so a template that still
  // declares one documents a switch that does not exist, and invites someone
  // to "turn it back on". KEY NAMES ONLY.
  for (const rel of [
    '.env.railway.production.example',
    '.env.e2e.example',
    'apps/api/.env.example',
    'apps/admin/.env.example',
    'apps/app/.env.example',
  ]) {
    const nativeKeys = [
      ...read(rel).matchAll(/^(ADMIN_NATIVE_[A-Z0-9_]*)=/gm),
    ].map((match) => match[1]);
    assert.deepEqual(
      nativeKeys,
      [],
      `${rel} still declares retired native admin keys`,
    );
  }
});

// Clean git environment for temp repositories: no GIT_DIR or GIT_WORK_TREE
// inherited from an outer hook, and a fixed identity for commits.
const gitTestEnv = (extra = {}) => {
  return {
    ...scrubGitEnv(),
    GIT_AUTHOR_NAME: 'pre-push test',
    GIT_AUTHOR_EMAIL: 'pre-push-test@example.invalid',
    GIT_COMMITTER_NAME: 'pre-push test',
    GIT_COMMITTER_EMAIL: 'pre-push-test@example.invalid',
    ...extra,
  };
};

test('pre-push diffs against the main of the remote it pushes to', () => {
  // Git passes the destination remote as $1. The hook used to ignore it and
  // always diffed against origin/main, so a push to a fork was gated against the
  // wrong base. PRE_PUSH_PRINT_BASE makes the hook print the base it chose and
  // exit before any gate runs, so the choice is asserted without pushing.
  const root = mkdtempSync(join(tmpdir(), 'pre-push-base-'));
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', env: gitTestEnv() });
    assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
    return result.stdout.trim();
  };
  const printBase = (remote) => {
    const result = spawnSync('sh', [resolve(repoRoot, PRE_PUSH), remote, 'https://example.invalid'], {
      cwd: root,
      encoding: 'utf8',
      env: gitTestEnv({ PRE_PUSH_PRINT_BASE: '1' }),
      timeout: 30000,
    });
    assert.ifError(result.error);
    assert.equal(
      result.status,
      0,
      `hook exited ${result.status} when pushing to ${remote}:\n${result.stdout}${result.stderr}`,
    );
    return result.stdout.trim();
  };

  try {
    git('init', '-q');
    git('-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'A');
    const a = git('rev-parse', 'HEAD');
    writeFileSync(join(root, 'change.txt'), 'B\n');
    git('add', 'change.txt');
    git('-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'B');
    const b = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', a);
    git('update-ref', 'refs/remotes/fork/main', b);

    assert.equal(
      printBase('fork'),
      git('merge-base', 'HEAD', 'refs/remotes/fork/main'),
      'a push to fork must diff against fork/main',
    );
    assert.equal(
      printBase('origin'),
      git('merge-base', 'HEAD', 'refs/remotes/origin/main'),
      'a push to origin must diff against origin/main',
    );
    assert.equal(
      printBase('other'),
      git('merge-base', 'HEAD', 'refs/remotes/origin/main'),
      'a remote with no main of its own must fall back to origin/main',
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test('shared Claude settings enable only the official plugin marketplace', () => {
  // .claude/settings.json is checked in and applies to every contributor. A
  // third-party marketplace once slipped in inside an unrelated PR (#1859), so the
  // shared file may enable only plugins from the official marketplace and must not
  // register a marketplace of its own.
  const settings = JSON.parse(read('.claude/settings.json'));
  assert.equal(
    'extraKnownMarketplaces' in settings,
    false,
    'shared Claude settings must not register extraKnownMarketplaces (see #1859)',
  );
  for (const plugin of Object.keys(settings.enabledPlugins ?? {})) {
    assert.match(
      plugin,
      /@claude-plugins-official$/,
      `${plugin} must come from the official plugin marketplace`,
    );
  }
});

// G10 / D9: hook headers and ship-pr notes predate Depot CI. Agents that read
// "ONLY secret scan / ONLY automated check" skip mental models of gitleaks and
// DevSecOps on Depot. Wording-only guard — hooks' commands stay unchanged.
test('hook docs and ship-pr notes admit Depot CI (not the only check)', () => {
  const preCommit = read('.githooks/pre-commit');
  assert.doesNotMatch(
    preCommit,
    /ONLY secret scan left|there is no CI behind it/i,
    'pre-commit must not claim gitleaks is the only secret scan (Depot CI runs it too)',
  );
  assert.match(
    preCommit,
    /Depot CI|devsecops|gitleaks/i,
    'pre-commit wording should point agents at Depot secret scanning',
  );

  const prePush = read(PRE_PUSH);
  assert.doesNotMatch(
    prePush,
    /ONLY automated check/i,
    'pre-push must not claim to be the only automated check (Depot ci.yml exists)',
  );
  assert.match(
    prePush,
    /Depot CI|\.depot\/workflows\/ci\.yml|ci-gate/i,
    'pre-push wording should name Depot CI as the server-side gate',
  );

  const shipPr = read('.claude/skills/gogocash-ship-pr/SKILL.md');
  assert.match(
    shipPr,
    /ci-\$\{\{\s*github\.head_ref\s*\|\|\s*github\.sha\s*\}\}/,
    'ship-pr merge-on-green notes must quote ci.yml concurrency ci-${{ github.head_ref || github.sha }}',
  );
  assert.match(
    shipPr,
    /head_ref.*sha|main pushes key on|does not cancel.*main/i,
    'ship-pr must explain that main pushes key on SHA and do not cancel each other',
  );

  const bugbot = read('.cursor/BUGBOT.md');
  for (const needle of [
    /satang|minor.?units/i,
    /mixed.?currency|currency.*sum/i,
    /founder.?locked|no-touch|withdraw/i,
    /test-first|RED.?GREEN|RED → GREEN/i,
    /--no-verify/,
  ]) {
    assert.match(bugbot, needle, `.cursor/BUGBOT.md must cover ${needle}`);
  }
});

// Depot cost cut (2026-11-11): lane pushes reuse the main scan of the same SHA.
// The aggregate gate and its success-only rule are untouched; what is pinned
// here is that reuse happens ONLY on a preview/production push, ONLY on
// completed+successful runs of the same check on the same commit, and that any
// other answer (API error, empty, failure, nothing completed) scans in full.
// The step as written: the raw job block (comment stripping would cut a line
// with " #" in it), up to the next step, its comment lines or the next job.
const devsecopsReuseScript = (job) => {
  const lines = rawJobBlock(read(DEVSECOPS), job).split('\n');
  const start = lines.indexOf('      - name: Reuse the main scan of this exact commit (lane pushes only)');
  assert.notEqual(start, -1, `${job} must carry the lane reuse step`);
  const runAt = lines.indexOf('        run: |', start);
  const script = [];
  for (const line of lines.slice(runAt + 1)) {
    if (/^ {6}(- |#)/.test(line) || /^  [a-zA-Z0-9_-]+:\s*$/.test(line)) break;
    assert.ok(line === '' || line.startsWith('          '), `${job}: unexpected lane reuse indentation`);
    script.push(line.slice(10));
  }
  return { header: lines.slice(start, runAt).join('\n'), script: script.join('\n') };
};
const LANE_SCANNERS = [
  ['gitleaks', 'gitleaks · HEAD history'],
  ['semgrep', 'semgrep · JS/TS'],
  ['trivy-fs', 'trivy · filesystem'],
];
// The lane reuse step of `job`, run as written with a fake curl: the list only
// at this commit, and raw only when asked for raw; then one page of check runs.
// Each call answers the step's reused= line.
const laneReuseRunner = (job, check) => {
  const root = mkdtempSync(join(tmpdir(), 'devsecops-reuse-'));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'curl'),
    [
      '#!/usr/bin/env bash',
      'url="${@: -1}"',
      'case "$url" in',
      '  "$GITHUB_API_URL/repos/o/r/contents/.depot/check-run-apps.json?ref=$SHA")',
      '    [ -z "${FAKE_APPS_FAIL:-}" ] || exit 22',
      '    case "$*" in *"Accept: application/vnd.github.raw+json"*) printf %s "$FAKE_APPS" ;; *) printf %s \'{"type":"file","encoding":"base64"}\' ;; esac ;;',
      '  "$GITHUB_API_URL/repos/o/r/commits/$SHA/check-runs?"*) [ -z "${FAKE_CURL_FAIL:-}" ] || exit 22; printf %s "$FAKE_BODY" ;;',
      '  *) exit 22 ;;',
      'esac',
      '',
    ].join('\n'),
  );
  chmodSync(join(bin, 'curl'), 0o755);
  const LIST = read('.depot/check-run-apps.json');
  const { script } = devsecopsReuseScript(job);
  return (body, { fail = false, apps = LIST, appsFail = false } = {}) => {
    const out = join(root, `out-${Math.random().toString(16).slice(2)}`);
    const summary = `${out}-summary`;
    writeFileSync(out, '');
    const result = spawnSync('bash', ['-e', '-c', script], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        FAKE_BODY: body,
        FAKE_CURL_FAIL: fail ? '1' : '',
        FAKE_APPS: apps,
        FAKE_APPS_FAIL: appsFail ? '1' : '',
        GITHUB_API_URL: 'https://api.example.test',
        GITHUB_OUTPUT: out,
        GITHUB_STEP_SUMMARY: summary,
        GH_TOKEN: 'x',
        REPO: 'o/r',
        SHA: 'a'.repeat(40),
        CHECK_NAME: check,
      },
    });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    return readFileSync(out, 'utf8').trim();
  };
};

test('DevSecOps scanners reuse the main verdict only on lane pushes of the same commit', () => {
  const w = stripComments(read(DEVSECOPS));
  assert.match(w, /^permissions:[\s\S]*?^\s+checks:\s*read\s*$/m, 'reuse needs checks: read');
  for (const [job, check] of [
    ['gitleaks', 'gitleaks · HEAD history'],
    ['semgrep', 'semgrep · JS/TS'],
    ['trivy-fs', 'trivy · filesystem'],
  ]) {
    const block = jobBlock(w, job);
    assert.match(block, new RegExp(`^\\s+name:\\s*${escapeRegExp(check)}\\s*$`, 'm'), `${job} keeps its check name`);
    const { header } = devsecopsReuseScript(job);
    assert.match(
      header,
      /if: github\.event_name == 'push' && \(github\.ref == 'refs\/heads\/preview' \|\| github\.ref == 'refs\/heads\/production'\)/,
      `${job} may reuse only on a preview or production push`,
    );
    assert.match(header, new RegExp(`CHECK_NAME: "${escapeRegExp(check)}"`), `${job} must look up its own check name`);
    // The reuse step runs first, and every scan step is skipped only on reuse.
    const steps = block.split('\n').filter((line) => line.startsWith('      - '));
    assert.equal(steps[0], '      - name: Reuse the main scan of this exact commit (lane pushes only)');
    assert.doesNotMatch(header, /uses:/, 'the reuse step runs no action and no repository code');
  }
  // The gate is unchanged: success only, never skipped.
  const gate = jobBlock(w, 'devsecops-gate');
  assert.doesNotMatch(gate, /skipped|reuse/, 'the gate must not learn about reuse');
});

// 26 Nov 2026: each lane reuse reads .depot/check-run-apps.json at the pushed
// commit through the API (no checkout runs before it), counts only runs from
// those apps, and reuses only when every completed such run of its check passed.
test('DevSecOps lane reuse fails toward a full scan, and counts only runs from an app on .depot/check-run-apps.json', () => {
  const DEPOT_CHECKS = { id: 4964980, slug: 'depot-checks' };
  const JOB_TOKEN = { id: 219785, slug: 'depot-code-access' };
  for (const [job, check] of LANE_SCANNERS) {
    const run = laneReuseRunner(job, check);
    // Depot names check runs "<workflow> / <job name>".
    const runOf = (status, conclusion, app = DEPOT_CHECKS, over = {}) => ({ name: `DevSecOps / ${check}`, status, conclusion, app, ...over });
    const body = (...runs) => JSON.stringify({ total_count: runs.length, check_runs: runs });
    const ok = runOf('completed', 'success');
    const reuses = (label, text, options) => assert.equal(run(text, options), 'reused=true', `${job}: ${label}`);
    const scans = (label, text, options) => assert.equal(run(text, options), 'reused=false', `${job}: ${label}`);
    reuses('a passing run from Depot Checks', body(ok));
    reuses('a passing run from Depot Checks 5', body(runOf('completed', 'success', { id: 5732823 })));
    reuses("another app's failed run beside an accepted pass is ignored", body(ok, runOf('completed', 'failure', JOB_TOKEN)));
    scans('a failed run', body(runOf('completed', 'failure')));
    scans('a run in progress', body(runOf('in_progress', null)));
    scans('an earlier accepted run that failed, then a passing one', body(runOf('completed', 'failure'), ok));
    scans('a passing run from Depot Code Access (219785) only', body(runOf('completed', 'success', JOB_TOKEN)));
    scans('a passing run from another app only', body(runOf('completed', 'success', { id: 15368 })));
    scans('a passing run with no app', body(runOf('completed', 'success', null)));
    scans('a page that does not hold every run', JSON.stringify({ total_count: 101, check_runs: [ok] }));
    scans('another check never counts', body(runOf('completed', 'success', DEPOT_CHECKS, { name: 'DevSecOps / some other check' })));
    scans('another workflow never counts', body(runOf('completed', 'success', DEPOT_CHECKS, { name: `Images / ${check}` })));
    scans('no run', body());
    scans('not JSON', 'not json');
    scans('an API error must scan', '', { fail: true });
    // A list that cannot be used scans, though a 219785 run passed.
    const fromJobToken = body(runOf('completed', 'success', JOB_TOKEN));
    scans('a list GitHub will not give', fromJobToken, { appsFail: true });
    for (const list of ['not json', '{"acceptedCheckApps": []}', '{"acceptedCheckApps": [219785]}', '{"apps": [4964980]}']) {
      scans(`the list ${list}`, fromJobToken, { apps: list });
    }
  }
});

// #7064 review M1 (26 Nov 2026): Depot creates a job's check run when the job
// starts, with the name and external_id of main's run of that job on the same
// commit. So a lane push's reuse step lists its own run, in progress or queued.
// The step decides on the COMPLETED runs from an accepted app: at least one,
// and every one passed; a run not yet completed is left out. Promote pushes a
// commit only once release readiness saw every DevSecOps run on it completed,
// so on a lane push the run still going is the job's own.
test("DevSecOps lane reuse leaves out runs not yet completed, its own job's among them, and decides on the completed runs from an accepted app (#7064 review M1)", () => {
  const DEPOT_CHECKS = { id: 4964980, slug: 'depot-checks' };
  for (const [job, check] of LANE_SCANNERS) {
    const run = laneReuseRunner(job, check);
    // One job on one commit: main's run and the lane's carry the same external_id.
    const runOf = (id, status, conclusion, app = DEPOT_CHECKS) => ({
      id,
      name: `DevSecOps / ${check}`,
      external_id: `ci:sr:${job}`,
      status,
      conclusion,
      app,
    });
    const body = (...runs) => JSON.stringify({ total_count: runs.length, check_runs: runs });
    const main = runOf(101, 'completed', 'success');
    const own = runOf(205, 'in_progress', null);
    const reuses = (label, text, options) => assert.equal(run(text, options), 'reused=true', `${job}: ${label}`);
    const scans = (label, text, options) => assert.equal(run(text, options), 'reused=false', `${job}: ${label}`);
    reuses("main's completed pass, and this job's own run in progress", body(main, own));
    reuses("main's completed pass, and this job's own run listed first", body(own, main));
    reuses("main's completed pass, and this job's own run still queued", body(main, runOf(205, 'queued', null)));
    reuses("a production push: main's pass, preview's pass, and this job's own run", body(main, runOf(150, 'completed', 'success'), own));
    // A completed run from an accepted app that did not pass still scans.
    scans("a completed failure, and this job's own run", body(runOf(101, 'completed', 'failure'), own));
    scans("main's pass, a lane run that failed, and this job's own run", body(main, runOf(150, 'completed', 'failure'), own));
    scans("main's pass, a lane run that was cancelled, and this job's own run", body(main, runOf(150, 'completed', 'cancelled'), own));
    // Nothing completed scans.
    scans("only this job's own run, in progress", body(own));
    scans("only this job's own run, queued", body(runOf(205, 'queued', null)));
    // A pass only from an app that is not on the list scans.
    scans("a pass only from Depot Code Access (219785), and this job's own run", body(runOf(101, 'completed', 'success', { id: 219785, slug: 'depot-code-access' }), own));
    scans("a pass only from another app, and this job's own run", body(runOf(101, 'completed', 'success', { id: 15368 }), own));
    // The other rules hold with this job's own run listed.
    scans("a page that does not hold every run, with this job's own run", JSON.stringify({ total_count: 3, check_runs: [main, own] }));
    scans("an empty list, with main's pass and this job's own run", body(main, own), { apps: '{"acceptedCheckApps": []}' });
    scans("a list GitHub will not give, with main's pass and this job's own run", body(main, own), { appsFail: true });
  }
});

// #7020 cut 4 (25 Nov 2026): a push to main may reuse the pull request's
// `semgrep · JS/TS` result instead of rescanning, only when GitHub's own
// records prove it is the same scan of the same tree. Depot posts a pull
// request run's check runs on the head commit, not on the merge-ref commit it
// scanned, and GitHub deletes refs/pull/<n>/merge at merge (#7031: run
// 83t9xnm9vs scanned 94cc8ac4, which has no check runs), so the step proves
// that tree through the head H. Reuse needs all of:
//   1. commits/<sha>/pulls answers exactly one pull request, merged into main,
//      whose merge_commit_sha is the pushed commit. Never the commit subject:
//      a title is author-controlled and can carry a false (#N).
//   2. One non-forced commit: one parent P, and event.before is P.
//   3. P is an ancestor of H (compare P...H: behind_by 0), and H's tree is the
//      pushed commit's tree.
//   4. Every DevSecOps / semgrep · JS/TS check run on H completed success, from
//      an app on .depot/check-run-apps.json (read at the pushed commit), and
//      the latest started at most 24 hours ago.
//   5. Main had no force push and no deletion in the past week.
// Anything else, an API error or a timeout scans as before. Gitleaks, trivy
// (live vulnerability data), hidden code and provenance never reuse on main.
const LANE_REUSE_STEP = 'Reuse the main scan of this exact commit (lane pushes only)';
const LANE_REUSE_IF =
  "github.event_name == 'push' && (github.ref == 'refs/heads/preview' || github.ref == 'refs/heads/production')";
const PR_REUSE_STEP = 'Reuse the pull request scan of this exact tree (main pushes only)';
const PR_REUSE_IF = "github.event_name == 'push' && github.ref == 'refs/heads/main'";
const PR_REUSE_SCAN_IF = "steps.reuse.outputs.reused != 'true' && steps.pr-reuse.outputs.reused != 'true'";

test('a main push may reuse a pull request scan for semgrep only, with github.token (#7020 cut 4)', () => {
  const w = stripComments(read(DEVSECOPS));
  const semgrep = jobBlock(w, 'semgrep');
  const steps = jobSteps(semgrep);
  assert.deepEqual(
    steps.map(stepTitle),
    [
      LANE_REUSE_STEP,
      PR_REUSE_STEP,
      'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
      'Run Semgrep (owasp + typescript)',
    ],
    'semgrep runs the lane reuse, then the pull request reuse, then checkout and the scan',
  );
  const step = steps[1];
  assert.equal(stepCondition(step), PR_REUSE_IF, 'the pull request reuse runs on a push to main only');
  assert.match(step, /^ {8}id: pr-reuse\s*$/m);
  const lines = step.split('\n');
  const envAt = lines.indexOf('        env:');
  const runAt = lines.indexOf('        run: |');
  assert.ok(envAt > 0 && runAt > envAt, 'every input arrives through env, before the script');
  assert.deepEqual(
    lines.slice(envAt + 1, runAt).map((line) => line.trim()),
    [
      'GH_TOKEN: ${{ github.token }}',
      'REPO: ${{ github.repository }}',
      'SHA: ${{ github.sha }}',
      'BEFORE: ${{ github.event.before }}',
      'FORCED: ${{ github.event.forced }}',
      'EVENT: ${{ github.event_name }}',
      'REF: ${{ github.ref }}',
      'CHECK_NAME: "semgrep · JS/TS"',
      'MAX_AGE_SECONDS: "86400"',
    ],
    'github.token is the only credential, and every input arrives through env',
  );
  assert.doesNotMatch(step, /uses:|secrets\./, 'the lookup runs no action and reads no secret');
  const script = stepRunScript(semgrep, PR_REUSE_STEP);
  assert.doesNotMatch(script, /\$\{\{/, 'no workflow expression is interpolated into the shell');
  assert.match(script, /curl -fsS --max-time 20 /, 'every lookup is bounded');
  assert.match(
    script,
    /"commits\/\$\{SHA\}\/pulls\?per_page=100"/,
    "the pull request comes from GitHub's commit association",
  );
  assert.doesNotMatch(script, /message|subject|head_commit|\(#|search\//, 'never from the commit subject or a search');
  assert.equal(script.split('reused=true').length, 2, 'one path writes reused=true');
  for (const scanStep of steps.slice(2)) {
    assert.equal(
      stepCondition(scanStep),
      PR_REUSE_SCAN_IF,
      `${stepTitle(scanStep)} skips only on one of the two reuse answers`,
    );
  }
  // Only semgrep: every other DevSecOps job scans on every main push.
  for (const job of ['gitleaks', 'semgrep', 'trivy-fs']) {
    const lane = jobSteps(jobBlock(w, job))[0];
    assert.equal(stepTitle(lane), LANE_REUSE_STEP, `${job} keeps the lane reuse first`);
    assert.equal(stepCondition(lane), LANE_REUSE_IF, `${job}: the lane reuse stays preview and production only`);
  }
  for (const job of ['gitleaks', 'trivy-fs', 'hidden-code', 'provenance', 'devsecops-gate']) {
    assert.doesNotMatch(
      jobBlock(w, job),
      /pr-reuse|\/pulls\b|activity\?|compare\//,
      `${job} must not reuse a pull request scan on main`,
    );
  }
  for (const job of ['hidden-code', 'provenance']) {
    for (const each of jobSteps(jobBlock(w, job))) {
      assert.equal(stepCondition(each), undefined, `${job} runs every step on every event`);
    }
  }
});

const PR_REUSE = {
  api: 'https://api.example.test',
  sha: 'a'.repeat(40),
  parent: 'b'.repeat(40),
  head: 'c'.repeat(40),
  tree: 'd'.repeat(40),
  check: 'DevSecOps / semgrep · JS/TS',
};
const isoSecondsAgo = (seconds) =>
  new Date(Date.now() - seconds * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
const semgrepRun = (fields = {}) => ({
  id: 41,
  name: PR_REUSE.check,
  status: 'completed',
  conclusion: 'success',
  started_at: isoSecondsAgo(3600),
  app: { id: 4964980, slug: 'depot-checks' },
  details_url: 'https://depot.dev/orgs/o/workflows/w?job=j',
  ...fields,
});
// The eight reads of a reuse, in order: the path each one asks for. The
// activity log's period is the shortest that covers the pull request's age.
const prReusePaths = (period = 'week') => {
  const { sha, parent, head, check } = PR_REUSE;
  return {
    pulls: `commits/${sha}/pulls?per_page=100`,
    commit: `git/commits/${sha}`,
    compare: `compare/${parent}...${head}?per_page=1`,
    head: `git/commits/${head}`,
    apps: `contents/.depot/check-run-apps.json?ref=${sha}`,
    checks: `commits/${head}/check-runs?check_name=${encodeURIComponent(check)}&filter=all&per_page=100`,
    forcePushes: `activity?ref=refs/heads/main&time_period=${period}&activity_type=force_push&per_page=100`,
    deletions: `activity?ref=refs/heads/main&time_period=${period}&activity_type=branch_deletion&per_page=100`,
  };
};
// GitHub's answers for a pull request that may be reused, opened two days
// ago. The pushed commit's title names another pull request (#999): the
// reuse must never read it.
const prReuseAnswers = () => {
  const { sha, parent, head, tree } = PR_REUSE;
  return {
    pulls: [
      {
        number: 7,
        created_at: isoSecondsAgo(2 * 86400),
        merged_at: isoSecondsAgo(60),
        merge_commit_sha: sha,
        base: { ref: 'main' },
        head: { sha: head },
      },
    ],
    commit: {
      sha,
      tree: { sha: tree },
      parents: [{ sha: parent }],
      message: 'ci: a title that names another pull request (#999)',
    },
    compare: { status: 'ahead', ahead_by: 2, behind_by: 0 },
    head: { sha: head, tree: { sha: tree }, parents: [{ sha: parent }], committer: { date: isoSecondsAgo(3 * 86400) } },
    apps: JSON.parse(read('.depot/check-run-apps.json')),
    checks: { total_count: 1, check_runs: [semgrepRun()] },
    forcePushes: [],
    deletions: [],
  };
};
const curlExit = (code) => ({ curlExit: code });
// A fake curl: the last argument is the URL. It answers only the exact URLs it
// was given, and any other URL gets exit 22 (an HTTP error), so a changed
// query string cannot pass unseen.
const ROUTED_CURL = [
  '#!/usr/bin/env bash',
  'url="${@: -1}"',
  'printf "%s\\n" "$url" >> "$FAKE_DIR/calls"',
  'for want in "$FAKE_DIR"/routes/*.url; do',
  '  [ "$(cat "$want")" = "$url" ] || continue',
  // GitHub sends the list file raw only for the raw media type.
  '  case "$url:$*" in *"/contents/"*) case "$*" in *"Accept: application/vnd.github.raw+json"*) ;; *) printf "%s" "{\\"type\\":\\"file\\"}"; exit 0 ;; esac ;; esac',
  '  code="$(cat "${want%.url}.code")"',
  '  [ "$code" = 0 ] || exit "$code"',
  '  cat "${want%.url}.body"',
  '  exit 0',
  'done',
  'exit 22',
  '',
].join('\n');
// A fake clock: FAKE_NOW pins `date -u +%s`, FAKE_DATE_FAIL makes it fail.
const FAKE_DATE = [
  '#!/usr/bin/env bash',
  'if [ -n "${FAKE_DATE_FAIL:-}" ]; then exit 1; fi',
  'if [ -n "${FAKE_NOW:-}" ]; then echo "$FAKE_NOW"; exit 0; fi',
  'exec /bin/date "$@"',
  '',
].join('\n');
const isoAt = (seconds) => new Date(seconds * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
const prReuseRunner = () => {
  const script = stepRunScript(jobBlock(read(DEVSECOPS), 'semgrep'), PR_REUSE_STEP);
  const root = mkdtempSync(join(tmpdir(), 'devsecops-pr-reuse-'));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'curl'), ROUTED_CURL);
  writeFileSync(join(bin, 'date'), FAKE_DATE);
  chmodSync(join(bin, 'curl'), 0o755);
  chmodSync(join(bin, 'date'), 0o755);
  let cases = 0;
  return (answers = {}, env = {}, { period = 'week' } = {}) => {
    const dir = join(root, `case-${cases++}`);
    mkdirSync(join(dir, 'routes'), { recursive: true });
    const merged = { ...prReuseAnswers(), ...answers };
    for (const [route, path] of Object.entries(prReusePaths(period))) {
      const answer = merged[route];
      const base = join(dir, 'routes', route);
      const failed = answer !== null && typeof answer === 'object' && 'curlExit' in answer;
      writeFileSync(`${base}.url`, `${PR_REUSE.api}/repos/o/r/${path}`);
      writeFileSync(`${base}.code`, failed ? String(answer.curlExit) : '0');
      writeFileSync(`${base}.body`, failed ? '' : typeof answer === 'string' ? answer : JSON.stringify(answer));
    }
    const output = join(dir, 'output');
    const summary = join(dir, 'summary');
    writeFileSync(output, '');
    // bash -e, as the runner starts a run step with no shell: set.
    const result = spawnSync('bash', ['-e', '-c', script], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        FAKE_DIR: dir,
        GITHUB_API_URL: PR_REUSE.api,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
        GH_TOKEN: 'x',
        REPO: 'o/r',
        SHA: PR_REUSE.sha,
        BEFORE: PR_REUSE.parent,
        FORCED: 'false',
        EVENT: 'push',
        REF: 'refs/heads/main',
        CHECK_NAME: 'semgrep · JS/TS',
        MAX_AGE_SECONDS: '86400',
        FAKE_NOW: '',
        FAKE_DATE_FAIL: '',
        ...env,
      },
    });
    assert.equal(result.status, 0, `the lookup must never fail the job\n${result.stdout}\n${result.stderr}`);
    const text = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim() : '');
    return {
      output: text(output),
      summary: text(summary),
      calls: text(join(dir, 'calls')).split('\n').filter(Boolean),
    };
  };
};

test('main-push reuse: one merged pull request with this tree and a recent passing scan is reused (#7020 cut 4)', () => {
  const run = prReuseRunner();
  const { api, sha, parent, head, tree } = PR_REUSE;
  const reused = run();
  assert.equal(reused.output, 'reused=true');
  assert.deepEqual(
    reused.calls,
    Object.values(prReusePaths()).map((path) => `${api}/repos/o/r/${path}`),
    'the eight reads, in order, and nothing else',
  );
  assert.match(reused.summary, /reused the scan of pull request 7\b/);
  for (const named of [sha, parent, head, tree, 'check run 41', 'https://depot.dev/orgs/o/workflows/w?job=j']) {
    assert.ok(reused.summary.includes(named), `the summary names ${named}`);
  }
  assert.doesNotMatch(
    `${reused.summary}\n${reused.calls.join('\n')}`,
    /999/,
    'the commit subject never names the pull request',
  );
  // An older passing run does not block reuse while the latest is recent.
  const older = semgrepRun({ id: 40, started_at: isoSecondsAgo(30 * 3600) });
  assert.equal(run({ checks: { total_count: 2, check_runs: [older, semgrepRun()] } }).output, 'reused=true');
});

// Each refusal must scan, and must come from the rule the case is about: the
// summary names the reason, so a case cannot pass by failing somewhere else.
const prReuseRefuses = (run, label, answers, env, reason, options) => {
  const { output, summary } = run(answers, env, options);
  assert.equal(output, 'reused=false', `${label} must scan`);
  assert.match(summary, /^Scanning in full: /, `${label} must say why it scans`);
  assert.match(summary, reason, `${label} must be refused for its own reason, not: ${summary}`);
};

test('main-push reuse rule 1: exactly one pull request, merged into main, whose merge commit is this push', () => {
  const run = prReuseRunner();
  const [pull] = prReuseAnswers().pulls;
  const scans = (label, pulls, reason = /exactly one pull request merged into main as this commit/) =>
    prReuseRefuses(run, label, { pulls }, {}, reason);
  scans('no pull request', []);
  scans('two pull requests', [pull, { ...pull, number: 8 }]);
  scans('an unmerged pull request', [{ ...pull, merged_at: null }]);
  scans('a pull request into another branch', [{ ...pull, base: { ref: 'preview' } }]);
  scans('another merge commit', [{ ...pull, merge_commit_sha: 'e'.repeat(40) }]);
  scans('a merged_at that is not a time', [{ ...pull, merged_at: false }]);
  scans('an empty merged_at', [{ ...pull, merged_at: '' }]);
  scans('an unreadable number', [{ ...pull, number: '7x' }], /names no head commit/);
  scans('a number with a leading zero', [{ ...pull, number: '07' }], /names no head commit/);
  scans('an opening time before 1970', [{ ...pull, created_at: '1969-12-31T00:00:00Z' }], /no readable opening time/);
  scans('an error object', { message: 'Not Found' });
  scans('an unreadable head', [{ ...pull, head: { sha: 'not-a-sha' } }], /names no head commit/);
  scans('no opening time', [{ ...pull, created_at: null }], /no readable opening time/);
});

test('main-push reuse rule 2: one non-forced commit, and the push moved main from its parent', () => {
  const run = prReuseRunner();
  const { commit } = prReuseAnswers();
  const scans = (label, answers, env, reason) => prReuseRefuses(run, label, answers, env, reason);
  scans('a forced push', {}, { FORCED: 'true' }, /the push was forced/);
  scans('a push that does not say whether it was forced', {}, { FORCED: '' }, /the push was forced, or did not say/);
  scans('a push of more than one commit', {}, { BEFORE: 'e'.repeat(40) }, /did not move main from the parent/);
  scans('a push that names no earlier tip', {}, { BEFORE: '' }, /names no earlier tip/);
  scans('a push that names no commit', {}, { SHA: '' }, /names no commit/);
  const twoParents = { ...commit, parents: [{ sha: PR_REUSE.parent }, { sha: 'f'.repeat(40) }] };
  scans('a merge commit', { commit: twoParents }, {}, /exactly one parent/);
  scans('a root commit', { commit: { ...commit, parents: [] } }, {}, /exactly one parent/);
});

test('main-push reuse rule 3: the pull request head contains main and has this commit tree', () => {
  const run = prReuseRunner();
  const { commit } = prReuseAnswers();
  const scans = (label, answers, reason) => prReuseRefuses(run, label, answers, {}, reason);
  scans(
    'a behind_by that is a string',
    { compare: { status: 'ahead', ahead_by: 2, behind_by: '0' } },
    /main moved after the pull request head was made/,
  );
  scans(
    'two equal trees that are not tree ids',
    { commit: { ...commit, tree: { sha: 'not-a-tree' } }, head: { sha: PR_REUSE.head, tree: { sha: 'not-a-tree' } } },
    /no readable tree/,
  );
  scans(
    'main moved after the head was made',
    { compare: { status: 'diverged', ahead_by: 2, behind_by: 3 } },
    /main moved after the pull request head was made/,
  );
  scans('a compare with no behind_by', { compare: { status: 'ahead', ahead_by: 2 } }, /gave no behind_by/);
  scans(
    'a head with another tree',
    { head: { sha: PR_REUSE.head, tree: { sha: 'f'.repeat(40) } } },
    /head has a different tree/,
  );
  scans('a pushed commit with no tree', { commit: { ...prReuseAnswers().commit, tree: {} } }, /no readable tree/);
  const { head } = prReuseAnswers();
  scans('a head with no date', { head: { ...head, committer: {} } }, /head commit has no readable date/);
  scans(
    'a head dated before 1970',
    { head: { ...head, committer: { date: '1969-12-31T00:00:00Z' } } },
    /head commit has no readable date/,
  );
});

test('main-push reuse rule 4: every semgrep run on the head passed, from an accepted app, the latest within 24 hours', () => {
  const run = prReuseRunner();
  const runs = (...checkRuns) => ({ total_count: checkRuns.length, check_runs: checkRuns });
  const scans = (label, checks) =>
    prReuseRefuses(run, label, { checks }, {}, /not every semgrep · JS\/TS run on the pull request head passed/);
  scans('a failed run', runs(semgrepRun({ conclusion: 'failure' })));
  // A passing run cannot hide a failed one, whoever posted it: every run counts.
  scans(
    'a passing run beside a failed one',
    runs(semgrepRun({ id: 40, conclusion: 'failure', started_at: isoSecondsAgo(7200) }), semgrepRun()),
  );
  scans('a cancelled run', runs(semgrepRun({ conclusion: 'cancelled' })));
  scans('a run still in progress', runs(semgrepRun({ status: 'in_progress', conclusion: null })));
  scans('a success that is not completed', runs(semgrepRun({ status: 'in_progress' })));
  scans('a run from another app', runs(semgrepRun({ app: { slug: 'github-actions' } })));
  // 26 Nov 2026: only the apps on .depot/check-run-apps.json count, never Depot Code Access (219785).
  scans('a passing run from Depot Code Access (219785)', runs(semgrepRun({ app: { id: 219785, slug: 'depot-code-access' } })));
  scans('a passing run from another app with an id', runs(semgrepRun({ app: { id: 15368, slug: 'github-actions' } })));
  scans('an accepted pass beside a pass from 219785', runs(semgrepRun({ id: 40, app: { id: 219785, slug: 'depot-code-access' } }), semgrepRun()));
  assert.equal(run({ checks: runs(semgrepRun({ app: { id: 5732823, slug: 'depot-checks-5' } })) }).output, 'reused=true', 'Depot Checks 5 counts');
  scans('another check', runs(semgrepRun({ name: 'DevSecOps / trivy · filesystem' })));
  scans('no run', runs());
  scans('a page that does not hold every run', { total_count: 101, check_runs: [semgrepRun()] });
  scans('a latest run older than 24 hours', runs(semgrepRun({ started_at: isoSecondsAgo(25 * 3600) })));
  scans('an unreadable start time', runs(semgrepRun({ started_at: 'yesterday' })));
});

test('main-push reuse rule 4 reads the accepted apps at the pushed commit; a list it cannot use scans, beside a passing run from 219785', () => {
  const run = prReuseRunner();
  const fromJobToken = { total_count: 1, check_runs: [semgrepRun({ app: { id: 219785, slug: 'depot-code-access' } })] };
  for (const [label, apps] of [
    ['a list GitHub will not give', curlExit(22)],
    ['a list that is not JSON', 'not json'],
    ['an empty list', { acceptedCheckApps: [] }],
    ['a list naming 219785', { acceptedCheckApps: [4964980, 219785] }],
    ['a list without its key', { apps: [4964980] }],
  ]) {
    prReuseRefuses(run, label, { apps, checks: fromJobToken }, {}, /no usable accepted check-run app list at this commit/);
  }
});

test('main-push reuse rule 5: main had no force push and no deletion in the past week', () => {
  const run = prReuseRunner();
  const logged = (activity_type) => [
    { id: 1, ref: 'refs/heads/main', activity_type, before: PR_REUSE.parent, after: 'e'.repeat(40) },
  ];
  prReuseRefuses(run, 'a force push of main', { forcePushes: logged('force_push') }, {}, /a force_push of main/);
  prReuseRefuses(run, 'a deletion of main', { deletions: logged('branch_deletion') }, {}, /a branch_deletion of main/);
  prReuseRefuses(
    run,
    'an error object',
    { deletions: { message: 'Resource not accessible by integration' } },
    {},
    /a branch_deletion of main in the past week, or is unreadable/,
  );
});

// A re-run keeps the merge its first run built, and H may be the head of more
// than one pull request. Every build of H came after H was made, so the window
// for rule 5 starts when H was made or the pull request was opened, whichever
// is earlier, and is never shorter than a week.
test('main-push reuse rule 5: the activity log covers the time since the head was made or the pull request opened (#7020 cut 4)', () => {
  const run = prReuseRunner();
  const now = 1_800_000_000;
  const day = 86400;
  const clock = { FAKE_NOW: String(now) };
  const { pulls: [pull], head } = prReuseAnswers();
  // The pull request opened `opened` seconds ago; its head was made `made` seconds ago.
  const aged = (opened, made = opened - 3600) => ({
    pulls: [{ ...pull, created_at: isoAt(now - opened) }],
    head: { ...head, committer: { date: isoAt(now - made) } },
    checks: { total_count: 1, check_runs: [semgrepRun({ started_at: isoAt(now - 3600) })] },
  });
  for (const [age, period] of [
    [6 * day, 'week'],
    [6 * day + 1, 'month'],
    [27 * day, 'month'],
    [27 * day + 1, 'quarter'],
    [88 * day, 'quarter'],
    [88 * day + 1, 'year'],
    [360 * day, 'year'],
  ]) {
    const reused = run(aged(age), clock, { period });
    assert.equal(reused.output, 'reused=true', `a pull request opened ${age} s ago is checked over the past ${period}`);
    assert.match(reused.summary, new RegExp(`in the past ${period}, which covers the time since the head was made`));
  }
  // A head made before its pull request was opened, as when it heads an older pull request too.
  assert.equal(run(aged(2 * day, 20 * day), clock, { period: 'month' }).output, 'reused=true');
  // With only a week of the log on offer, that head must still ask for the month.
  prReuseRefuses(run, 'a 20-day-old head checked over a week only', aged(2 * day, 20 * day), clock, /lookup failed/);
  prReuseRefuses(run, 'a pull request opened more than 360 days ago', aged(360 * day + 1), clock, /older than the activity log covers/);
  prReuseRefuses(run, 'a head made more than 360 days ago', aged(2 * day, 360 * day + 1), clock, /older than the activity log covers/);
  const forcePushes = [
    { id: 1, ref: 'refs/heads/main', activity_type: 'force_push', before: PR_REUSE.parent, after: 'e'.repeat(40) },
  ];
  prReuseRefuses(
    run,
    'a force push of main within the month a 20-day-old pull request needs',
    { ...aged(20 * day), forcePushes },
    clock,
    /a force_push of main in the past month/,
    { period: 'month' },
  );
  prReuseRefuses(
    run,
    'a force push of main within the month a 20-day-old head needs',
    { ...aged(2 * day, 20 * day), forcePushes },
    clock,
    /a force_push of main in the past month/,
    { period: 'month' },
  );
});

test('main-push reuse: the 24-hour limit is inclusive, and a clock that cannot be read scans (#7020 cut 4)', () => {
  const run = prReuseRunner();
  const now = 1_800_000_000;
  const clock = { FAKE_NOW: String(now) };
  const { pulls: [pull], head } = prReuseAnswers();
  const startedAt = (seconds) => ({
    pulls: [{ ...pull, created_at: isoAt(now - 2 * 86400) }],
    head: { ...head, committer: { date: isoAt(now - 3 * 86400) } },
    checks: { total_count: 1, check_runs: [semgrepRun({ started_at: isoAt(seconds) })] },
  });
  assert.equal(run(startedAt(now - 86400), clock).output, 'reused=true', 'a run exactly 24 hours old is reused');
  prReuseRefuses(run, 'a run 24 hours and 1 second old', startedAt(now - 86401), clock, /not every semgrep/);
  prReuseRefuses(run, 'a clock that fails', {}, { FAKE_DATE_FAIL: '1' }, /the clock could not be read/);
  prReuseRefuses(run, 'a clock that prints no number', {}, { FAKE_NOW: 'soon' }, /the clock could not be read/);
  // Bash reads a leading zero as octal; such a number must scan, never abort the step.
  prReuseRefuses(run, 'a clock with a leading zero', {}, { FAKE_NOW: '0850' }, /the clock could not be read/);
});

test('main-push reuse fails closed: only a push to main, and any error, timeout or unreadable answer scans', () => {
  const run = prReuseRunner();
  for (const EVENT of ['pull_request', 'schedule', 'workflow_dispatch']) {
    prReuseRefuses(run, `a ${EVENT} run`, {}, { EVENT }, /not a push to main/);
  }
  prReuseRefuses(run, 'a lane push', {}, { REF: 'refs/heads/preview' }, /not a push to main/);
  // Per read: the reason for an HTTP error or a timeout, then for an unreadable answer.
  const reasons = {
    pulls: [/pull request lookup failed/, /exactly one pull request/],
    commit: [/the commit lookup failed/, /exactly one parent/],
    compare: [/compare lookup failed/, /compare lookup failed/],
    head: [/head commit lookup failed/, /head commit lookup failed/],
    apps: [/no usable accepted check-run app list at this commit/, /no usable accepted check-run app list at this commit/],
    checks: [/check-run lookup failed/, /not every semgrep/],
    forcePushes: [/activity log lookup failed/, /force_push of main in the past week, or is unreadable/],
    deletions: [/activity log lookup failed/, /branch_deletion of main in the past week, or is unreadable/],
  };
  assert.deepEqual(Object.keys(reasons), Object.keys(prReusePaths()), 'every read is covered');
  for (const [route, [failed, unreadable]] of Object.entries(reasons)) {
    prReuseRefuses(run, `an HTTP error from ${route}`, { [route]: curlExit(22) }, {}, failed);
    prReuseRefuses(run, `a timeout from ${route}`, { [route]: curlExit(28) }, {}, failed);
    prReuseRefuses(run, `an unreadable ${route} answer`, { [route]: 'not json' }, {}, unreadable);
  }
});

// #6768 item 2: pull request runs only read caches, and one main-only job
// writes them. Depot Cache scopes entries by repository, not by branch. Main
// push run 8l78fvb12r restored turbo-Linux-45a69b050b..., which pull request
// run rm5q1tc10z had saved. Main's node_modules entry (nm-Linux-...-a5b94297...)
// was saved by #6685's pull request run lnjfc5k6xf. Depot also injects a
// write-capable cache token into every step. A job or workflow `env:` does not
// override it (probe 1km87x0mhb); a step `env:` or a GITHUB_ENV line does.
const CACHE_WRITER = 'cache-writer';
const CACHE_WRITER_IF = "github.event_name == 'push' && github.ref == 'refs/heads/main'";
const HIDDEN_CODE_AT_SHA = 'node scripts/check-hidden-code.mjs --ref "$GITHUB_SHA"';
// #7026 review L3: a job that scans $GITHUB_SHA and then builds or saves must
// work on that commit's tree. Its one checkout takes no input: a ref: or a
// repository: would put another tree in the workspace than the scan read.
const assertChecksOutTheScannedCommit = (steps) => {
  const checkouts = steps.filter((step) => /^actions\/checkout@/.test(actionOf(step)));
  assert.equal(checkouts.length, 1, 'one checkout, of the commit the scan reads');
  assert.deepEqual(
    stepLines(checkouts[0]),
    [
      '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
      '        with:',
      '          persist-credentials: false',
    ],
    "the checkout sets only persist-credentials: false (no ref or repository), so it checks out the run's own commit without keeping credentials",
  );
};
// The non-blank lines of a step that jobSteps read (its comments are already
// stripped), with trailing spaces trimmed.
const stepLines = (step) => step.split('\n').map((line) => line.trimEnd()).filter(Boolean);
// #7034 review L2: the scan step runs the scan alone. Besides its name and
// any if:, it is one run line, with no continuation line, env, shell or other
// key: a run line ending `&& git checkout FETCH_HEAD`, which would check out
// another tree after a clean scan, passed every test.
const assertRunsOnlyTheScan = (step) =>
  assert.deepEqual(
    stepLines(step).filter((line) => !/^ {6}- name: /.test(line) && !/^ {8}if: /.test(line)),
    [`        run: ${HIDDEN_CODE_AT_SHA}`],
    `${stepTitle(step)}: the scan step runs the scan and nothing else`,
  );
const CACHE_PIN = '55cc8345863c7cc4c66a329aec7e433d2d1c52a9';
// Keys saved before #6768, when every pull request run could save.
const PRE_6768_KEYS = [
  'nm-Linux-node26-npm12.0.1-a5b942977d684f86681789e48a1fc02fbf9d1e1751ad7f588adffd4ee476c5f6',
  'npm-store-Linux-24343e337c0a7d11e5ae8eba9c8d6d4aacc1edc38d5ead726455bf7201bf8e5d',
  'turbo-Linux-45a69b050b1285dd0b7fe3f7d82d303e7c94b095',
  'trivy-db-0.72.0-2026-11-17',
];
// .yml and .yaml: GitHub runs both (#7011 pre-push review).
const activeWorkflowFiles = () => [
  ...readdirSync(resolve(repoRoot, '.depot/workflows'))
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => `.depot/workflows/${name}`),
  ...readdirSync(resolve(repoRoot, GH_WORKFLOWS_DIR))
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => `${GH_WORKFLOWS_DIR}/${name}`),
];
// The steps of a composite action: list items four spaces deep under runs.steps.
const compositeSteps = (body) => stripComments(body).split(/^(?= {4}- )/m).slice(1);
const namedStep = (steps, name) => {
  const found = steps.filter((step) => new RegExp(`^\\s*-?\\s*name: ${escapeRegExp(name)}\\s*$`, 'm').test(step));
  assert.equal(found.length, 1, `exactly one step named "${name}"`);
  return found[0];
};
const cacheKey = (step) => /^\s*key:\s*(.+?)\s*$/m.exec(step)?.[1];
const restoreKeys = (step) => {
  const lines = step.split('\n');
  const at = lines.findIndex((line) => /^\s*restore-keys:\s*\|\s*$/.test(line));
  if (at === -1) return [];
  const indent = lines[at].search(/\S/);
  const keys = [];
  for (const line of lines.slice(at + 1)) {
    if (line.trim() === '') continue;
    if (line.search(/\S/) <= indent) break;
    keys.push(line.trim());
  }
  return keys;
};
const stepCondition = (step) => /^\s*if:\s*(.+?)\s*$/m.exec(step)?.[1];
// The `run: |` body of a composite step, unindented.
const compositeRunScript = (step) => {
  const lines = step.split('\n');
  const at = lines.findIndex((line) => /^ {6}run: \|\s*$/.test(line));
  assert.notEqual(at, -1, 'the step must have a run: | script');
  const script = [];
  for (const line of lines.slice(at + 1)) {
    if (line.trim() !== '' && !line.startsWith('        ')) break;
    script.push(line.slice(8));
  }
  return script.join('\n');
};

test('the setup composite restores only, and saves only with cache-write: "true" (#6768)', () => {
  const raw = read(SETUP);
  const steps = compositeSteps(raw);
  // actions/cache saves in a post step for every caller, pull requests
  // included, so the composite uses its restore and save halves instead.
  assert.doesNotMatch(stripComments(raw), /uses:\s*actions\/cache@/, 'no combined actions/cache step in the composite');
  const input = /^ {2}cache-write:\n((?: {4}.+\n)+)/m.exec(raw)?.[1] ?? '';
  assert.match(input, /^ {4}default:\s*"false"\s*$/m, 'cache-write must default to "false"');

  const restoreNm = namedStep(steps, 'Restore node_modules');
  const restoreStore = namedStep(steps, 'Restore npm download store');
  const restoreTurbo = namedStep(steps, 'Restore turbo cache');
  for (const step of [restoreNm, restoreStore, restoreTurbo]) {
    assert.match(step, new RegExp(`uses:\\s*actions/cache/restore@${CACHE_PIN}\\b`), 'restore with the pinned restore half');
  }
  const saves = steps.filter((step) => /uses:\s*actions\/cache\/save@/.test(step));
  assert.equal(saves.length, 2, 'the composite saves node_modules and the npm store, nothing else');
  const saveNm = namedStep(steps, 'Save node_modules');
  const saveStore = namedStep(steps, 'Save npm download store');
  for (const step of [saveNm, saveStore]) {
    assert.match(step, new RegExp(`uses:\\s*actions/cache/save@${CACHE_PIN}\\b`), 'save with the pinned save half');
  }
  // The writer saves only when main has no entry under that key yet: its
  // lookups (which download nothing) decide, not a restore.
  assert.equal(stepCondition(saveNm), "inputs.cache-write == 'true' && steps.nm-lookup.outputs.cache-hit != 'true'");
  assert.equal(stepCondition(saveStore), "inputs.cache-write == 'true' && steps.npm-store-lookup.outputs.cache-hit != 'true'");
  assert.match(restoreNm, /^ {6}id: nm-cache\s*$/m);
  assert.match(restoreStore, /^ {6}id: npm-store\s*$/m);
  const body = stripComments(raw);
  const install = body.indexOf('run: npm ci');
  assert.ok(install > 0);
  for (const step of [saveNm, saveStore]) {
    assert.ok(body.indexOf(step) > install, 'a save runs after npm ci, never before the install it stores');
  }
});

test('composite callers run turbo remote read-only, with the turbo token blanked through GITHUB_ENV (#6768)', () => {
  const raw = read(SETUP);
  const steps = compositeSteps(raw);
  const readOnly = namedStep(steps, 'Run turbo read-only, without the turbo token');
  assert.equal(stepCondition(readOnly), "inputs.cache-write != 'true'", 'every caller but the cache writer');
  const body = stripComments(raw);
  assert.ok(body.indexOf(readOnly) >= 0);
  assert.ok(
    body.indexOf(readOnly) < body.indexOf('run: npm ci'),
    'blank the token before npm ci runs any lifecycle script',
  );
  // Run the step's script and read what it leaves for the later steps.
  const dir = mkdtempSync(join(tmpdir(), 'turbo-read-only-'));
  try {
    const githubEnv = join(dir, 'github-env');
    writeFileSync(githubEnv, '');
    const result = spawnSync('bash', ['-c', compositeRunScript(readOnly)], {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_ENV: githubEnv },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(readFileSync(githubEnv, 'utf8').split('\n').filter(Boolean), [
      'TURBO_CACHE=local:rw,remote:r',
      'TURBO_TOKEN=',
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // npm ci never needs the token, in any job: a step env wins over Depot's.
  const install = namedStep(steps, 'Install (root, workspace-aware)');
  assert.match(install, /^ {8}TURBO_TOKEN:\s*""\s*$/m, 'npm ci runs without the turbo token');
});

test('no workflow blanks TURBO_TOKEN in a job or workflow env, which Depot ignores (#6768)', () => {
  // Probe 1km87x0mhb: a job-level TURBO_TOKEN: "" (or any value) left the
  // injected token in the step; a step env and a GITHUB_ENV line replaced it.
  for (const file of [...activeWorkflowFiles().filter((f) => f.startsWith('.depot/')), SETUP]) {
    const stepEnvIndent = file === SETUP ? 8 : 10;
    for (const line of stripComments(read(file)).split('\n')) {
      const key = /^( *)TURBO_TOKEN:/.exec(line);
      if (!key) continue;
      assert.ok(
        key[1].length >= stepEnvIndent,
        `${file}: a TURBO_TOKEN outside a step env does not replace the token Depot injects; blank it in a step env or GITHUB_ENV`,
      );
    }
  }
});

test('exactly one job writes caches: ci.yml cache-writer, on a push to main, after the hidden-code scan (#6768)', () => {
  const writers = [];
  for (const file of activeWorkflowFiles()) {
    for (const line of stripComments(read(file)).split('\n')) {
      if (/^\s*cache-write:/.test(line) && !/^\s*cache-write:\s*"false"\s*$/.test(line)) writers.push(`${file}: ${line.trim()}`);
    }
  }
  assert.deepEqual(writers, [`${CI}: cache-write: "true"`], 'only ci.yml cache-writer passes cache-write: "true"');

  const ci = read(CI);
  const job = jobBlock(ci, CACHE_WRITER);
  assert.equal(/^ {4}if:\s*(.+?)\s*$/m.exec(job)?.[1], CACHE_WRITER_IF, 'a push to main only; a depot ci run has ref main but is not a push');
  assert.match(job, /cache-write:\s*"true"/);
  const steps = jobSteps(job);
  assertChecksOutTheScannedCommit(steps);
  const scanAt = steps.findIndex((step) => step.includes(HIDDEN_CODE_AT_SHA));
  assert.ok(scanAt > 0, 'the writer scans the exact commit it saves');
  assertRunsOnlyTheScan(steps[scanAt]);
  for (const step of steps.slice(0, scanAt)) {
    assert.match(step, /^ {6}- uses:\s*actions\/(checkout|setup-node)@/, 'only checkout and setup-node run before the scan');
  }
  const installAt = steps.findIndex((step) => /uses:\s*\.\/\.depot\/actions\/setup-node-monorepo/.test(step));
  const saveAt = steps.findIndex((step) => /uses:\s*actions\/cache\/save@/.test(step));
  assert.ok(scanAt < installAt && installAt < saveAt, 'scan, then install (which saves node_modules), then the .turbo save');

  const gate = jobBlock(ci, 'ci-gate');
  assert.ok(!gateDependencies(gate).includes(CACHE_WRITER), 'the writer is not part of CI gate');
  assert.ok(!gateResultReferences(gate).includes(CACHE_WRITER), 'CI gate does not read the writer');
});

test('the cache writer runs the turbo task CI runs, writes the remote cache without reading it, and saves .turbo where readers look (#6768)', () => {
  const ci = read(CI);
  const command = 'npx turbo run typecheck --filter=gogocash-admin';
  assert.ok(jobBlock(ci, 'admin-typecheck').includes(command), 'the writer warms the task admin-typecheck runs');
  const steps = jobSteps(jobBlock(ci, CACHE_WRITER));
  const turbo = steps.find((step) => step.includes(command));
  assert.ok(turbo, 'the writer runs the admin typecheck through turbo');
  // Every pull request job uploaded with remote:rw before #6768, so reading
  // the remote cache here could carry such an artifact into the saved .turbo.
  assert.match(turbo, /^ {10}TURBO_CACHE:\s*"local:rw,remote:w"\s*$/m);
  const save = steps.find((step) => /uses:\s*actions\/cache\/save@/.test(step));
  assert.match(save, new RegExp(`uses:\\s*actions/cache/save@${CACHE_PIN}\\b`));
  assert.match(save, /^ {10}path:\s*\.turbo\s*$/m);
  const restore = namedStep(compositeSteps(read(SETUP)), 'Restore turbo cache');
  assert.equal(cacheKey(save), cacheKey(restore), 'saved under the key the composite restores first');
  assert.deepEqual(restoreKeys(restore), ['turbo-main-${{ runner.os }}-']);
  assert.ok(cacheKey(save).startsWith(restoreKeys(restore)[0]), 'readers find the newest writer entry by prefix');

  assert.match(ci, /^env:\n {2}TURBO_CACHE:\s*"local:rw,remote:r"\s*$/m, 'ci.yml defaults every job to remote read-only');
  for (const line of stripComments(ci).split('\n')) {
    if (/TURBO_CACHE:/.test(line) && !/"local:rw,remote:r"/.test(line)) {
      assert.ok(jobBlock(ci, CACHE_WRITER).includes(line), `only the cache writer may widen TURBO_CACHE: ${line.trim()}`);
    }
  }
});

test('cache keys start a main namespace that no pre-#6768 entry can match (#6768)', () => {
  const setupSteps = compositeSteps(read(SETUP));
  const trivySteps = jobSteps(jobBlock(read(DEVSECOPS), 'trivy-fs'));
  const writerSteps = jobSteps(jobBlock(read(CI), CACHE_WRITER));
  const cacheSteps = [...setupSteps, ...trivySteps, ...writerSteps].filter((step) =>
    /uses:\s*actions\/cache\/(restore|save)@/.test(step),
  );
  assert.equal(
    cacheSteps.length,
    11,
    "composite 3 restores + main's node_modules switch + 2 writer lookups + 2 saves, trivy restore + save, writer .turbo save",
  );
  const asLinux = (template) =>
    template.replaceAll('${{ runner.os }}', 'Linux').replace(/\$\{\{[^}]*\}\}/g, 'x');
  const restoreIds = new Set(
    cacheSteps.map((step) => /^\s*id:\s*(\S+)\s*$/m.exec(step)?.[1]).filter(Boolean),
  );
  for (const step of cacheSteps) {
    const key = cacheKey(step);
    const sameAsRestore = /^\$\{\{ steps\.([\w-]+)\.outputs\.cache-primary-key \}\}$/.exec(key);
    if (sameAsRestore) {
      assert.ok(restoreIds.has(sameAsRestore[1]), `${key} must name a restore step checked here`);
      continue;
    }
    assert.match(key, /^(nm|npm-store|turbo|trivy-db)-main-/, `${key} must be in the main namespace`);
    for (const candidate of [key, ...restoreKeys(step)]) {
      for (const old of PRE_6768_KEYS) {
        assert.ok(!old.startsWith(asLinux(candidate)), `${candidate} would restore the pre-#6768 entry ${old}`);
        assert.notEqual(asLinux(candidate), old);
      }
    }
  }
});

test('pull request runs only read the Trivy DB; a push to main saves it after a hidden-code scan (#6768)', () => {
  const job = jobBlock(read(DEVSECOPS), 'trivy-fs');
  assert.doesNotMatch(job, /uses:\s*actions\/cache@/, 'no post-step save from a pull request run');
  const steps = jobSteps(job);
  const restoreAt = steps.findIndex((step) => /uses:\s*actions\/cache\/restore@/.test(step));
  const scanAt = steps.findIndex((step) => step.includes(HIDDEN_CODE_AT_SHA));
  const saveAt = steps.findIndex((step) => /uses:\s*actions\/cache\/save@/.test(step));
  assert.ok(restoreAt >= 0 && restoreAt < steps.findIndex((step) => step.includes('--download-db-only')));
  // Last, as the post step was (post-if: success()): only a green scan saves.
  assert.equal(saveAt, steps.length - 1, 'the save is the last step');
  assert.equal(scanAt, saveAt - 1, 'the hidden-code scan runs right before the save');
  assertRunsOnlyTheScan(steps[scanAt]);
  const condition = `steps.reuse.outputs.reused != 'true' && ${CACHE_WRITER_IF}`;
  assert.equal(stepCondition(steps[scanAt]), condition);
  assert.equal(stepCondition(steps[saveAt]), condition);
  assert.match(steps[restoreAt], /^ {8}id: trivy-db\s*$/m);
  // Only a pull request run restores (#7011 item 5), so the DB a push saves
  // is the one it just downloaded, under the key pull request runs restore.
  // The restore step is skipped there, so the save cannot take its output.
  assert.equal(stepCondition(steps[restoreAt]), "steps.reuse.outputs.reused != 'true' && github.event_name == 'pull_request'");
  assert.equal(cacheKey(steps[restoreAt]), 'trivy-db-main-0.72.0-${{ steps.cache-day.outputs.utc }}');
  assert.equal(cacheKey(steps[saveAt]), cacheKey(steps[restoreAt]), 'saved under the key pull request runs restore');
  assert.match(steps[saveAt], new RegExp(`uses:\\s*actions/cache/save@${CACHE_PIN}\\b`));
  assert.match(steps[restoreAt], new RegExp(`uses:\\s*actions/cache/restore@${CACHE_PIN}\\b`));
});

// #6969: trivy-fs ran its node --test contracts on the runner image's own
// Node. A test that passed on Node 26.5.1 in every other job failed only
// there. Pin the step the lane jobs use, under the node --test step's own
// condition, so the contracts never run without Node 26.5.1 set up first.
test('trivy-fs pins Node 26.5.1 before its node --test step', () => {
  const w = read(DEVSECOPS);
  const isSetupNode = (step) => /^ {6}- uses: actions\/setup-node@/.test(step);
  // A step's lines, without comments, trailing blanks or empty lines.
  const lines = (step) => step.split('\n').map((line) => line.trimEnd()).filter(Boolean);
  const steps = jobSteps(jobBlock(w, 'trivy-fs'));
  const setupAt = steps.findIndex(isSetupNode);
  const testAt = steps.findIndex((step) => /^ {8}run: node --test /m.test(step));
  assert.equal(steps.filter(isSetupNode).length, 1, 'trivy-fs must run setup-node exactly once');
  assert.notEqual(testAt, -1, 'trivy-fs must run its contracts with node --test');
  assert.ok(setupAt < testAt, 'setup-node must run before the node --test step');
  const condition = stepCondition(steps[testAt]);
  assert.ok(condition, 'the node --test step keeps its reuse condition');
  const [uses, ...rest] = lines(steps[setupAt]);
  assert.deepEqual(
    rest,
    [
      `        if: ${condition}`,
      '        with:',
      '          node-version: "26.5.1"',
      '          package-manager-cache: false',
    ],
    'trivy-fs must pin Node 26.5.1 without the npm cache, under the node --test condition',
  );
  for (const job of ['hidden-code', 'provenance']) {
    const lane = jobSteps(jobBlock(w, job)).find(isSetupNode);
    assert.ok(lane, `${job} must run setup-node`);
    assert.deepEqual([uses, ...rest.slice(1)], lines(lane), `trivy-fs must use the setup-node step ${job} uses`);
  }
});

// #6768 follow-up (25 Nov 2026): main restores no cache entry a pull request
// could have written. Probe pull request #7012: its own pull_request job
// (Depot run jc4pxdzsr0) saved probe-cache-scope-20261125, and a main-ref run
// (6llv8gh4mz, ref refs/heads/main) restored the same bytes. Pull request runs
// also run the workflow files they edit (#6994's run rxxgq1kcqn ran the shard
// jobs it added), so a pull request can plant any key a main run restores, and
// actions/cache unpacks with tar -P, which writes outside the step's path. So
// only a run that a pull request started restores (#7011 item 5): pushes,
// schedules, manual runs and depot ci run trials install from a clean tree,
// and the cache writer saves only what it built.

// Evaluates the `if:` expressions these simulations use: string comparisons
// joined by && and ||, with parentheses. Any other form (a function call, a
// bare value) or a name with no given value throws, so a new kind of
// condition fails loudly instead of being guessed.
const evalCondition = (raw, values) => {
  const source = raw.trim().replace(/^\$\{\{\s*([\s\S]*?)\s*\}\}$/, '$1');
  const tokens = source.match(/'[^']*'|&&|\|\||==|!=|[()]|[\w.-]+|\S/g) ?? [];
  let at = 0;
  const value = (token) => {
    if (token?.startsWith("'")) return token.slice(1, -1);
    assert.ok(Object.hasOwn(values, token ?? ''), `no value for ${token} in: ${raw}`);
    return values[token];
  };
  const comparison = () => {
    if (tokens[at] === '(') {
      at += 1;
      const inner = either();
      assert.equal(tokens[at++], ')', `unbalanced parentheses in: ${raw}`);
      return inner;
    }
    const left = value(tokens[at++]);
    const operator = tokens[at++];
    assert.ok(operator === '==' || operator === '!=', `unsupported condition: ${raw}`);
    const right = value(tokens[at++]);
    return operator === '==' ? left === right : left !== right;
  };
  const both = () => {
    let result = comparison();
    while (tokens[at] === '&&') {
      at += 1;
      result = comparison() && result;
    }
    return result;
  };
  const either = () => {
    let result = both();
    while (tokens[at] === '||') {
      at += 1;
      result = both() || result;
    }
    return result;
  };
  const result = either();
  assert.equal(at, tokens.length, `unsupported condition: ${raw}`);
  return result;
};
const stepTitle = (step) => /^\s*-?\s*name:\s*(.+?)\s*$/m.exec(step)?.[1] ?? /uses:\s*(\S+)/.exec(step)?.[1];
const stepId = (step) => /^\s*id:\s*(\S+)\s*$/m.exec(step)?.[1];
// The action a step runs, with its quotes stripped; actionOf also lower-cases
// it, since GitHub matches owner and repository names in any case (#7017
// review L1: `uses: Actions/Cache@<pin>` passed every test).
const usesOf = (step) => /^\s*(?:-\s+)?uses:[ \t]*(\S+)/m.exec(step)?.[1].replace(/^(['"])(.*)\1$/, '$2') ?? '';
const actionOf = (step) => usesOf(step).toLowerCase();
// A step that unpacks an entry: the restore half, unless it is lookup-only
// (which downloads nothing), or the combined step, which also saves.
const unpacksCache = (step) =>
  /^actions\/cache(\/restore)?@/.test(actionOf(step)) && !/^\s*lookup-only:\s*true\s*$/m.test(step);
const savesCache = (step) => /^actions\/cache(\/save)?@/.test(actionOf(step));
const stepPaths = (step) =>
  step
    .slice(step.indexOf('path:'), step.indexOf('key:'))
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
// A workflow's job ids: the keys two spaces deep under its `jobs:` block. A
// jobs list in any other shape fails here instead of reading as no jobs
// (#7017 review L1: a workflow with job keys four spaces deep passed).
const workflowJobIds = (body) => {
  const source = stripComments(body);
  if (!/^jobs:/m.test(source)) return [];
  const block = /^jobs:[ \t]*\n((?:[ \t]*\n|[ \t]+.*\n?)*)/m.exec(source)?.[1] ?? '';
  const lines = block.split('\n').filter((line) => line.trim());
  assert.ok(/^ {2}\S/.test(lines[0] ?? ''), 'jobs: must be a block with its job keys two spaces deep');
  for (const line of lines) assert.match(line, /^( {3}| {2}[a-zA-Z0-9_-]+:\s*$)/, `unreadable line under jobs: ${line.trim()}`);
  return lines.filter((line) => !line.startsWith('   ')).map((line) => line.trim().slice(0, -1));
};
// The top-level conjuncts of a condition; none when it has an || anywhere.
const conjuncts = (condition) => {
  const source = (condition ?? '').trim().replace(/^\$\{\{\s*([\s\S]*?)\s*\}\}$/, '$1');
  return source === '' || source.includes('||') ? [] : source.split('&&').map((part) => part.trim());
};
// Every file a run can reach: the workflows and composites under .depot, and
// the GitHub Actions workflows (the macOS lane).
const activeFiles = () => [...depotYamlFiles(), ...activeWorkflowFiles().filter((file) => !file.startsWith('.depot/'))];
// Every step of those files: each composite's, and each workflow job's. It
// fails on a shape it cannot read (#7017 review L1, first pass F4): a file
// with no job read, or a uses key outside the steps read or in another form
// YAML allows ("uses":, uses :, a flow mapping, its value on the next line).
const activeSteps = () =>
  activeFiles().flatMap((file) => {
    const body = read(file);
    const composite = /^runs:/m.test(body);
    const jobs = workflowJobIds(body);
    assert.ok(composite || jobs.length > 0, `${file}: no job read, so the cache sweeps would skip it`);
    const steps = [
      ...(composite ? compositeSteps(body).map((step) => ({ file, job: '', step })) : []),
      ...jobs.flatMap((job) => jobSteps(jobBlock(body, job)).map((step) => ({ file, job, step }))),
    ];
    const keys = stripComments(body).match(/\buses\b["']?[ \t]*:/g)?.length ?? 0;
    assert.equal(steps.filter(({ step }) => usesOf(step)).length, keys, `${file}: a uses key not read as uses: <value> in a step`);
    // The same for run keys (#7034 first pass F4): a step list at another
    // indent hid its run-only steps from every sweep.
    const runKeys = (text) => text.match(/^[ \t]*(?:-[ \t]+)?["']?run["']?[ \t]*:/gm)?.length ?? 0;
    assert.equal(
      steps.reduce((count, { step }) => count + runKeys(step), 0),
      runKeys(stripComments(body)),
      `${file}: a run key outside the steps read`,
    );
    return steps;
  });
const placeOf = ({ file, job, step }) => `${file}${job ? ` ${job}` : ''}: ${stepTitle(step)}`;
// The composite's steps that run for one caller. `hits` names the cache
// steps (by id) that find an entry under their exact key. `cacheRestore` is
// the caller's cache-restore input: "false", the default, unless it passes
// one (#7020 cut 2).
const simulateSetup = ({ event, cacheWrite, cacheRestore = 'false', hits = [], mainCache = '' }) => {
  const steps = compositeSteps(read(SETUP));
  const values = {
    'github.event_name': event,
    'inputs.cache-write': cacheWrite,
    'inputs.cache-restore': cacheRestore,
    // ci.yml's CI_PR_MAIN_NM_CACHE switch (GGC-2237): empty unless the Depot
    // CI variable is "on", and no other workflow sets it.
    'env.CI_PR_MAIN_NM_CACHE': mainCache,
  };
  for (const step of steps) if (stepId(step)) values[`steps.${stepId(step)}.outputs.cache-hit`] = '';
  const ran = [];
  for (const step of steps) {
    const condition = stepCondition(step);
    if (condition !== undefined && !evalCondition(condition, values)) continue;
    ran.push(step);
    if (stepId(step) && /uses:\s*actions\/cache\/restore@/.test(step)) {
      values[`steps.${stepId(step)}.outputs.cache-hit`] = hits.includes(stepId(step)) ? 'true' : 'false';
    }
  }
  return ran;
};
const INSTALL = 'Install (root, workspace-aware)';

test('only a pull request run restores a cache: every restore under .depot and in the macOS lane is allowed on pull_request alone (#7011 item 5)', () => {
  // The composite for every other event, even when every key has an entry.
  // The old guard, != 'push', let a schedule, a manual run and a depot ci run
  // (event api) restore, and would let any trigger added later.
  const everyKey = ['nm-cache', 'npm-store', 'nm-lookup', 'npm-store-lookup'];
  for (const event of ['push', 'schedule', 'workflow_dispatch', 'api', 'merge_group', 'pull_request_target']) {
    for (const cacheWrite of ['false', 'true']) {
      for (const cacheRestore of ['false', 'true']) {
        const ran = simulateSetup({ event, cacheWrite, cacheRestore, hits: everyKey });
        const label = `${event}, cache-write ${cacheWrite}, cache-restore ${cacheRestore}`;
        assert.deepEqual(ran.filter(unpacksCache).map(stepTitle), [], `${label}: no entry unpacked`);
        assert.ok(ran.map(stepTitle).includes(INSTALL), `${label}: npm ci from a clean tree`);
      }
    }
  }
  // A pull request run restores all three only for a caller that opts in
  // (perf-budgets.yml); every other caller, every ci.yml job included,
  // restores nothing there either (#7020 cut 2).
  assert.deepEqual(
    simulateSetup({ event: 'pull_request', cacheWrite: 'false', cacheRestore: 'true' }).filter(unpacksCache).map(stepTitle),
    ['Restore node_modules', 'Restore npm download store', 'Restore turbo cache'],
  );
  assert.deepEqual(simulateSetup({ event: 'pull_request', cacheWrite: 'false' }).filter(unpacksCache).map(stepTitle), []);

  // Every restore names the one event that may restore, in its own if or in
  // its job's. Its workflow's triggers do not count: a trigger added later
  // must not open a restore.
  const allow = "github.event_name == 'pull_request'";
  const restores = activeSteps().filter(({ step }) => unpacksCache(step));
  for (const place of restores) {
    const jobIf = place.job ? /^ {4}if:\s*(.+?)\s*$/m.exec(jobBlock(read(place.file), place.job))?.[1] : undefined;
    assert.ok(
      conjuncts(jobIf).includes(allow) || conjuncts(stepCondition(place.step)).includes(allow),
      `${placeOf(place)} can unpack a cache entry in a run that no pull request started`,
    );
  }
  assert.deepEqual(
    restores.map(placeOf).sort(),
    [
      `${SETUP}: ${MAIN_NM_SWITCH}`,
      `${SETUP}: Restore node_modules`,
      `${SETUP}: Restore npm download store`,
      `${SETUP}: Restore turbo cache`,
      `${CI} mutation: Restore this pull request's incremental mutation results`,
      `${DEVSECOPS} trivy-fs: Restore Trivy DB cache`,
    ].sort(),
    'the sweep must reach every restore',
  );
});

// The sweeps read .depot and the macOS lane only, so a composite from
// anywhere else would run unread (#7017 first pass F3: a job pointed at the
// retired .github composite, whose combined actions/cache steps restore and
// save on every event, passed every test).
test('every composite a step runs from this repository sits under .depot/actions, where the cache sweeps read it (#7011)', () => {
  for (const place of activeSteps()) {
    const uses = usesOf(place.step);
    assert.doesNotMatch(uses, /^mygogocash\/gogocash-monorepo[/@]/i, `${placeOf(place)}: this repository's code, unread`);
    if (!uses.startsWith('./')) continue;
    const dir = posix.normalize(uses);
    assert.match(dir, /^\.depot\/actions\/[^/]+$/, `${placeOf(place)}: ${uses} is outside .depot/actions`);
    assert.ok(exists(`${dir}/action.yml`), `${placeOf(place)}: ${dir} has no action.yml`);
  }
});

test('the cache writer installs from a clean tree and saves only what it built, never a restored entry (#6768)', () => {
  // Main has no entry yet: nothing unpacked, npm ci, and both saved.
  const fresh = simulateSetup({ event: 'push', cacheWrite: 'true' });
  assert.deepEqual(fresh.filter(unpacksCache).map(stepTitle), [], 'the writer unpacks no cache entry');
  assert.ok(fresh.map(stepTitle).includes(INSTALL), 'the writer always runs npm ci');
  assert.deepEqual(fresh.filter(savesCache).map(stepTitle), ['Save node_modules', 'Save npm download store']);
  // Main already has both: still npm ci, and nothing saved again.
  const existing = simulateSetup({ event: 'push', cacheWrite: 'true', hits: ['nm-lookup', 'npm-store-lookup'] });
  assert.ok(existing.map(stepTitle).includes(INSTALL));
  assert.deepEqual(existing.filter(savesCache).map(stepTitle), [], 'an existing entry is not saved again');
  // cache-write alone keeps every restore off, whatever the event.
  assert.deepEqual(simulateSetup({ event: 'pull_request', cacheWrite: 'true' }).filter(unpacksCache).map(stepTitle), []);
  // Readers never save.
  for (const event of ['push', 'pull_request']) {
    assert.deepEqual(simulateSetup({ event, cacheWrite: 'false' }).filter(savesCache).map(stepTitle), [], `${event} reader`);
  }

  // The writer's lookups download nothing and look up what readers restore.
  const steps = compositeSteps(read(SETUP));
  for (const [restoreName, lookupId, saveName] of [
    ['Restore node_modules', 'nm-lookup', 'Save node_modules'],
    ['Restore npm download store', 'npm-store-lookup', 'Save npm download store'],
  ]) {
    const restore = namedStep(steps, restoreName);
    const lookup = steps.find((step) => stepId(step) === lookupId);
    const save = namedStep(steps, saveName);
    assert.ok(lookup, `missing lookup step ${lookupId}`);
    assert.match(lookup, /^ {8}lookup-only:\s*true\s*$/m, `${lookupId} must download nothing`);
    assert.match(lookup, new RegExp(`uses:\\s*actions/cache/restore@${CACHE_PIN}\\b`));
    assert.equal(stepCondition(lookup), "inputs.cache-write == 'true'", 'only the writer looks up');
    assert.equal(cacheKey(lookup), cacheKey(restore), 'the writer looks up the key readers restore');
    assert.deepEqual(stepPaths(lookup), stepPaths(restore));
    assert.deepEqual(stepPaths(save), stepPaths(restore), 'saved from the paths readers restore to');
    assert.equal(cacheKey(save), `\${{ steps.${lookupId}.outputs.cache-primary-key }}`);
  }

  // The ci.yml job restores nothing itself, and saves the .turbo its own
  // turbo run wrote.
  const writer = jobSteps(jobBlock(read(CI), CACHE_WRITER));
  assert.deepEqual(writer.filter((step) => /uses:\s*actions\/cache(\/restore)?@/.test(step)), []);
  const turboAt = writer.findIndex((step) => step.includes('npx turbo run typecheck --filter=gogocash-admin'));
  const saveAt = writer.findIndex(savesCache);
  assert.ok(turboAt > 0 && turboAt < saveAt, 'the .turbo save comes after the turbo run of the writer itself');
});

test('no workflow or composite uses a combined cache (actions/cache or a setup action cache), in any case or quotes, and every cache save is one of five named steps (#6768, #7011)', () => {
  // The combined step saves in a post step, in every run that reaches it.
  const steps = activeSteps();
  assert.deepEqual(steps.filter(({ step }) => /^actions\/cache@/.test(actionOf(step))).map(placeOf), []);
  // The same over each whole file, so a step in a shape the sweep cannot read
  // cannot hide one (#7017 first pass F4).
  for (const file of activeFiles()) {
    assert.doesNotMatch(stripComments(read(file)), /\buses\b["']?\s*:\s*["']?actions\/cache@/i, `${file}: a combined actions/cache step`);
  }
  // setup-node's own npm cache is the same kind of step: it restores ~/.npm
  // when it runs, saves it in a post step, and turns itself on because
  // package.json names npm. Pre-push review: pre-deploy-verify, the images
  // repin job (removed in #8971) and railway-config-drift restored it before
  // installing the Railway CLI, with Railway tokens in later steps. No setup
  // action caches: any cache: input but false counts, and so does setup-go with
  // none, since its cache input defaults to true (#7011 pre-push review).
  const caching = steps.filter(({ step }) => {
    const action = actionOf(step);
    if (!/^actions\/setup-[a-z]+@/.test(action)) return false;
    const cache = /^\s*cache:[ \t]*["']?([^"'\s]*)/m.exec(step)?.[1];
    if (cache !== undefined) return cache !== 'false';
    if (/^actions\/setup-node@/.test(action)) return !/^\s*package-manager-cache:\s*false\s*$/m.test(step);
    return /^actions\/setup-go@/.test(action);
  });
  assert.deepEqual(caching.map(placeOf), [], 'a setup action that caches restores and saves like the combined actions/cache');
  assert.deepEqual(
    steps.filter(({ step }) => savesCache(step)).map(placeOf).sort(),
    [
      `${SETUP}: Save node_modules`,
      `${SETUP}: Save npm download store`,
      `${CI} cache-writer: Save the turbo cache`,
      `${CI} mutation: Save this pull request's incremental mutation results`,
      `${DEVSECOPS} trivy-fs: Save Trivy DB cache (push to main only)`,
    ].sort(),
    'a new cache save needs its own scan-and-scope test first',
  );
});

// #7020 cut 2, commit A: every ci.yml job installs on a pull request the way a
// push has since #7017, with npm ci from a clean tree and an empty .turbo,
// restoring nothing that any job could have written. An identical-tree push to
// main reuses a pull request's CI result (commit B), and that result is only
// as strong as the main run it replaces when the pull request run installed
// the same way.
const SETUP_USES = './.depot/actions/setup-node-monorepo';
const MAIN_NM_SWITCH = "Restore main's node_modules (ci.yml switch)";
const usesSetup = (step) => usesOf(step) === SETUP_USES;
// A setup step's `with:` inputs, as one object of unquoted values. Only
// one-line values: a block value fails.
const setupStepInputs = (step) => {
  const lines = step.split('\n');
  const at = lines.findIndex((line) => /^\s*with:\s*$/.test(line));
  if (at === -1) return {};
  const indent = lines[at].search(/\S/);
  const inputs = {};
  for (const line of lines.slice(at + 1)) {
    if (line.trim() === '') continue;
    if (line.search(/\S/) <= indent) break;
    const match = /^\s*([\w-]+):[ \t]*(\S.*?)\s*$/.exec(line);
    assert.ok(match, `unreadable with: line: ${line.trim()}`);
    inputs[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return inputs;
};

test("the switch that lets ci.yml pull request jobs restore main's node_modules is off unless the Depot CI variable is on, restores main's key only, and keeps its runs out of the main push reuse (GGC-2237)", () => {
  const raw = read(SETUP);
  const step = compositeSteps(raw).find((candidate) => stepTitle(candidate) === MAIN_NM_SWITCH);
  assert.ok(step, 'the composite must have the switch step');
  assert.equal(
    stepCondition(step),
    "github.event_name == 'pull_request' && inputs.cache-restore != 'true' && inputs.cache-write != 'true' && env.CI_PR_MAIN_NM_CACHE == 'on'",
  );
  assert.match(step, /uses:\s*actions\/cache\/restore@[0-9a-f]{40}/, 'it restores only, never saves');
  const writerKey = cacheKey(compositeSteps(raw).find((candidate) => stepId(candidate) === 'nm-lookup'));
  assert.equal(cacheKey(step), writerKey, "it restores exactly the key ci.yml cache-writer saves");
  assert.deepEqual(restoreKeys(step), [], 'no prefix fallback: main\'s exact entry or a clean install');

  // ci.yml maps the variable, and nothing else sets the env name.
  const ci = read(CI);
  assert.match(ci, /^env:\n(?: {2}.+\n)*? {2}CI_PR_MAIN_NM_CACHE: \$\{\{ vars\.CI_PR_MAIN_NM_CACHE \}\}$/m);
  for (const file of activeFiles()) {
    const hits = stripComments(read(file)).split('\n').filter((line) => /^\s*CI_PR_MAIN_NM_CACHE:/.test(line));
    if (file === CI) assert.equal(hits.length, 1, 'ci.yml sets it once, at workflow level');
    else assert.deepEqual(hits, [], `${file} must not set CI_PR_MAIN_NM_CACHE`);
  }

  // Off (the default): every ci.yml pull request job installs from a clean
  // tree, as the #7020 cut 2 test below requires.
  const everyKey = ['nm-cache', 'nm-main-cache', 'npm-store', 'nm-lookup', 'npm-store-lookup'];
  const off = simulateSetup({ event: 'pull_request', cacheWrite: 'false', hits: everyKey });
  assert.deepEqual(off.filter(unpacksCache).map(stepTitle), []);
  // On: a pull request run restores main's node_modules and skips npm ci on a
  // hit; it runs npm ci on a miss; no other event restores; the cache writer
  // and perf-budgets' own opt-in never take this path.
  const onHit = simulateSetup({ event: 'pull_request', cacheWrite: 'false', hits: everyKey, mainCache: 'on' });
  assert.deepEqual(onHit.filter(unpacksCache).map(stepTitle), [MAIN_NM_SWITCH]);
  assert.ok(!onHit.map(stepTitle).includes(INSTALL), 'a hit skips npm ci');
  // ...but not npm ci's lockfile check: the key hashes the lockfile only, so a
  // hit must still fail where a package.json no longer matches it.
  const LOCK_CHECK = 'Check package.json files match the lockfile (main-cache hit)';
  assert.ok(onHit.map(stepTitle).includes(LOCK_CHECK), 'a hit still checks package.json against the lockfile');
  const lockCheck = compositeSteps(raw).find((candidate) => stepTitle(candidate) === LOCK_CHECK);
  assert.equal(stepCondition(lockCheck), "steps.nm-main-cache.outputs.cache-hit == 'true'");
  assert.match(lockCheck, /^\s*run: npm ci --include=dev --dry-run --ignore-scripts --no-audit --no-fund\s*$/m);
  const names = compositeSteps(raw).map(stepTitle);
  assert.ok(names.indexOf('Verify repository npm version') < names.indexOf(LOCK_CHECK), 'it runs with the pinned npm');
  const onMiss = simulateSetup({ event: 'pull_request', cacheWrite: 'false', hits: [], mainCache: 'on' });
  assert.ok(onMiss.map(stepTitle).includes(INSTALL), 'a miss runs npm ci');
  assert.ok(!onMiss.map(stepTitle).includes(LOCK_CHECK), 'a miss leaves the check to npm ci itself');
  for (const event of ['push', 'schedule', 'workflow_dispatch', 'api', 'merge_group', 'pull_request_target']) {
    const ran = simulateSetup({ event, cacheWrite: 'false', hits: everyKey, mainCache: 'on' });
    assert.deepEqual(ran.filter(unpacksCache).map(stepTitle), [], `${event}: no entry unpacked`);
  }
  assert.deepEqual(
    simulateSetup({ event: 'pull_request', cacheWrite: 'true', hits: everyKey, mainCache: 'on' }).filter(unpacksCache).map(stepTitle),
    [],
    'the cache writer never restores',
  );
  assert.ok(
    !simulateSetup({ event: 'pull_request', cacheWrite: 'false', cacheRestore: 'true', hits: everyKey, mainCache: 'on' })
      .map(stepTitle)
      .includes(MAIN_NM_SWITCH),
    'perf-budgets keeps its own restore',
  );

  // A run with the switch on writes a different summary line, which the main
  // push reuse does not match, so no main push reuses it.
  const record = stepBlock(jobBlock(ci, 'ci-gate'), 'Record the tested merge commit (pull request runs)');
  assert.match(record, /main_cache="\$\{CI_PR_MAIN_NM_CACHE:-\}"/);
  assert.match(record, /"\$\{main_cache,,\}" == "on"/, 'compared lower-cased, as the composite\'s == compares');
  assert.match(record, /with main's node_modules cache allowed\./);
  assert.ok(
    record.indexOf("with main's node_modules cache allowed.") < record.indexOf('installed from a clean tree.'),
    'the switch is checked before the clean-tree line',
  );
});

test('every ci.yml job installs from a clean tree on a pull request, exactly as a push does, and restores nothing a job could have written (#7020 cut 2)', () => {
  const raw = read(SETUP);
  const input = /^ {2}cache-restore:\n((?: {4}.+\n)+)/m.exec(raw)?.[1] ?? '';
  assert.match(input, /^ {4}default:\s*"false"\s*$/m, 'cache-restore must default to "false": a caller restores only when it opts in');
  // Each composite restore needs both a pull request run and the opt-in.
  const restores = compositeSteps(raw).filter(unpacksCache).filter((step) => stepTitle(step) !== MAIN_NM_SWITCH);
  assert.deepEqual(restores.map(stepTitle), ['Restore node_modules', 'Restore npm download store', 'Restore turbo cache']);
  for (const step of restores) {
    const parts = conjuncts(stepCondition(step));
    assert.ok(parts.includes("github.event_name == 'pull_request'"), `${stepTitle(step)}: pull request runs only`);
    assert.ok(parts.includes("inputs.cache-restore == 'true'"), `${stepTitle(step)}: only a caller that opts in`);
  }

  // The one caller that opts in is perf-budgets.yml, which no release gate
  // reads. The line sweep catches a shape the step sweep cannot read.
  const optIns = activeSteps().filter(({ step }) => usesSetup(step) && setupStepInputs(step)['cache-restore'] !== undefined);
  assert.deepEqual(
    optIns.map((place) => `${placeOf(place)} -> ${setupStepInputs(place.step)['cache-restore']}`).sort(),
    [`${PERF_BUDGETS} admin: ${SETUP_USES} -> true`, `${PERF_BUDGETS} web: ${SETUP_USES} -> true`],
  );
  for (const file of activeFiles().filter((name) => name !== SETUP)) {
    for (const line of stripComments(read(file)).split('\n')) {
      if (!/cache-restore/.test(line)) continue;
      assert.equal(file, PERF_BUDGETS, `${file}: only perf-budgets.yml passes cache-restore (${line.trim()})`);
      assert.match(line, /^ {10}cache-restore: "true"$/);
    }
  }

  // Every ci.yml job that installs, with the inputs it passes: in a pull
  // request run no step unpacks an entry, even when every key has one, npm ci
  // runs, and the composite runs exactly the steps it runs on a push.
  const everyKey = ['nm-cache', 'npm-store', 'nm-lookup', 'npm-store-lookup'];
  const ci = read(CI);
  const installers = [];
  for (const job of workflowJobIds(ci)) {
    for (const step of jobSteps(jobBlock(ci, job)).filter(usesSetup)) {
      const inputs = setupStepInputs(step);
      const given = { cacheWrite: inputs['cache-write'] ?? 'false', cacheRestore: inputs['cache-restore'] ?? 'false' };
      const onPullRequest = simulateSetup({ event: 'pull_request', ...given, hits: everyKey });
      const onPush = simulateSetup({ event: 'push', ...given, hits: everyKey });
      assert.deepEqual(onPullRequest.filter(unpacksCache).map(stepTitle), [], `${job}: a pull request run unpacks no cache entry`);
      assert.ok(onPullRequest.map(stepTitle).includes(INSTALL), `${job}: npm ci from a clean tree`);
      assert.deepEqual(onPullRequest.map(stepTitle), onPush.map(stepTitle), `${job}: a pull request run installs exactly as a push does`);
      installers.push(job);
    }
  }
  assert.ok(installers.length >= 15, `the sweep read only ${installers.length} installing ci.yml jobs`);
  for (const job of gateDependencies(jobBlock(ci, 'ci-gate'))) {
    if (jobSteps(jobBlock(ci, job)).some((step) => /setup-node-monorepo/.test(step))) {
      assert.ok(installers.includes(job), `${job} feeds CI gate and installs, so the sweep must read it`);
    }
  }

  // The one ci.yml step left that unpacks an entry in a pull request run is
  // the advisory mutation job's restore of its own incremental results, after
  // its clean install. CI gate does not need that job, so no gate verdict and
  // no reused result rests on it.
  assert.deepEqual(
    activeSteps().filter(({ file, step }) => file === CI && unpacksCache(step)).map(placeOf),
    [`${CI} mutation: Restore this pull request's incremental mutation results`],
  );
  assert.ok(!gateDependencies(jobBlock(ci, 'ci-gate')).includes('mutation'));
});

// #7020 cut 2, commit B: an identical-tree push to main reuses its pull
// request's CI result. The lookup (scripts/ci/main-push-reuse.mjs) runs last in
// `Detect changed areas`, on a push to main only, and reuses only when all of
// these hold. GitHub's commit-to-pull-request association names exactly one
// pull request, merged into main as this commit. The newest CI check run that
// Depot's app posted on that pull request's head is a passing CI gate, from one
// Depot workflow, whose summary names the merge commit it tested after a clean
// install. That merge commit merges the pull request's head into this commit's
// first parent (main had not moved) and has this commit's tree. This push
// added exactly that one commit. Any other answer runs every job.
const RS = '5'.repeat(40); // the pushed commit
const RP = '4'.repeat(40); // its first parent: main before the push
const RH = '6'.repeat(40); // the pull request's head
const RM = '7'.repeat(40); // the merge commit the pull request's CI run tested
const RT = '8'.repeat(40); // the tree both commits have
const ROTHER = '3'.repeat(40);
const R_REPO = 'mygogocash/gogocash-monorepo';
const R_WORKFLOW_URL = 'https://depot.dev/orgs/rf185j2sr5/workflows/ss3gmhclrx?job=4gbkmhvhbb&repo=mygogocash%2Fgogocash-monorepo';
const R_TRIAL_URL = 'https://depot.dev/orgs/rf185j2sr5/workflows/jhq06dg812?job=gp2rvq3rtk&repo=mygogocash%2Fgogocash-monorepo';
const R_GITHUB_ACTIONS = { id: 15368, slug: 'github-actions' };
// Depot Checks (on .depot/check-run-apps.json), and Depot Code Access, whose
// token every job holds (26 Nov 2026).
const R_DEPOT_CHECKS = { id: 4964980, slug: 'depot-checks' };
const R_DEPOT_CODE_ACCESS = { id: 219785, slug: 'depot-code-access' };
// When the pull request's CI run started (Depot sets started_at on each of its
// check runs), and when the main push's lookup runs: shortly after the merge.
const R_STARTED_AT = '2026-11-25T13:10:00Z';
const R_NOW = Date.parse('2026-11-25T13:35:00Z');
const reuseEnv = (over = {}) => ({ EVENT: 'push', REF: 'refs/heads/main', REPO: R_REPO, SHA: RS, BEFORE: RP, ...over });
const reuseLocal = (over = {}) => ({ head: RS, parents: [RP], tree: RT, ...over });
const reusePr = (over = {}) => ({
  number: 7001,
  state: 'closed',
  merged_at: '2026-11-25T13:33:40Z',
  merge_commit_sha: RS,
  base: { ref: 'main', repo: { full_name: R_REPO } },
  head: { sha: RH },
  ...over,
});
let reuseRunId = 139_210_000_000;
// A check run as Depot posts it on the pull request's head, through a Depot
// Checks app. GitHub numbers check runs in the order they are made.
const ciRun = (job, over = {}) => {
  reuseRunId += 1;
  return {
    id: reuseRunId,
    name: `CI / ${job}`,
    head_sha: RH,
    status: 'completed',
    conclusion: 'success',
    started_at: R_STARTED_AT,
    app: { ...R_DEPOT_CHECKS },
    details_url: R_WORKFLOW_URL,
    html_url: `https://github.com/${R_REPO}/runs/${reuseRunId}`,
    output: { summary: `[View job on Depot](${R_WORKFLOW_URL})` },
    ...over,
  };
};
// Depot's CI gate summary: the job's own summary, then the link it adds.
const gateSummary = (sha = RM) => `${testedCommitLine(sha)}\n\n[View job on Depot](${R_WORKFLOW_URL})`;
const gateRun = (over = {}) => ciRun('CI gate', { output: { summary: gateSummary() }, ...over });
// A pull request's CI run: the skipped and early jobs first, CI gate last.
const passingRun = () => [
  ciRun('cache writer (main only)', { conclusion: 'skipped' }),
  ciRun('Detect changed areas'),
  ciRun('api · typecheck', { conclusion: 'skipped' }),
  ciRun('repo-wide · knip + hygiene + links'),
  ciRun('secret scan · gitleaks (clean tree)'),
  gateRun(),
];
const mergeCommitOf = (over = {}) => ({ sha: RM, tree: { sha: RT }, parents: [{ sha: RP }, { sha: RH }], ...over });
// GitHub as the lookup reads it. `fail` maps a path prefix to the error that
// request throws, `replies` to the reply it gets instead; `totals` is the
// total_count each check run page claims.
const fakeGitHub = ({ pulls = [reusePr()], runs = passingRun(), merge = mergeCommitOf(), fail = {}, replies = {}, totals } = {}) => {
  const calls = [];
  const getJson = async (path) => {
    calls.push(path);
    for (const [prefix, error] of Object.entries(fail)) if (path.startsWith(prefix)) throw error;
    for (const [prefix, reply] of Object.entries(replies)) if (path.startsWith(prefix)) return reply;
    if (path === `repos/${R_REPO}/commits/${RS}/pulls?per_page=100`) return pulls;
    const page = new RegExp(`^repos/${escapeRegExp(R_REPO)}/commits/${RH}/check-runs\\?filter=all&per_page=100&page=(\\d+)$`).exec(path);
    if (page) {
      const n = Number(page[1]);
      return { total_count: totals?.[n - 1] ?? runs.length, check_runs: runs.slice((n - 1) * 100, n * 100) };
    }
    if (path === `repos/${R_REPO}/git/commits/${RM}`) return merge;
    throw new ReuseLookupError(`GitHub answered 404 for ${path}`);
  };
  return { getJson, calls };
};
// git in the checkout. `log` answers with a subject naming another pull
// request: the lookup must never read it.
const fakeGit = (local = reuseLocal()) => (args) => {
  if (!local) throw new Error('not a git repository');
  if (args.join(' ') === 'rev-list --parents -n 1 HEAD') return [local.head, ...local.parents].join(' ');
  if (args.join(' ') === 'rev-parse HEAD^{tree}') return local.tree;
  if (args[0] === 'log') return 'ci: another change (#9999)';
  throw new Error(`unexpected git ${args.join(' ')}`);
};
const runReuse = async ({ env = reuseEnv(), local = reuseLocal(), now = R_NOW, apps = loadCheckRunApps(), ...github } = {}) => {
  const { getJson, calls } = fakeGitHub(github);
  const result = await reuseLookup({ env, git: fakeGit(local), getJson, now, apps });
  return { result, calls };
};

test('an identical-tree push to main reuses its pull request\'s last passing CI run, which it finds through GitHub\'s association and binds to the merge commit CI gate names (#7020 cut 2)', async () => {
  const runs = passingRun();
  const { result, calls } = await runReuse({ runs });
  assert.deepEqual(result, {
    reuse: true,
    pr: 7001,
    checkRun: runs.at(-1).html_url,
    mergeCommit: RM,
    tree: RT,
    parent: RP,
  });
  // The pull request comes from GitHub's association, never from the commit
  // subject (fakeGit's subject names #9999, which GitHub would answer 404 for).
  assert.deepEqual(calls, [
    `repos/${R_REPO}/commits/${RS}/pulls?per_page=100`,
    `repos/${R_REPO}/commits/${RH}/check-runs?filter=all&per_page=100&page=1`,
    `repos/${R_REPO}/git/commits/${RM}`,
  ]);
  assert.equal(parseTestedCommit(gateSummary()), RM, 'the CI gate line names the merge commit');

  // A head with more check runs than a page: every page is read.
  const many = [...Array.from({ length: 150 }, (_, i) => ciRun(`job ${i}`)), gateRun()];
  const paged = await runReuse({ runs: many });
  assert.equal(paged.result.reuse, true);
  assert.deepEqual(paged.calls.filter((path) => path.includes('/check-runs?')).map((path) => path.slice(-6)), ['page=1', 'page=2']);
  // Check runs of the other workflows on the head (DevSecOps, Perf budgets)
  // and other apps' check runs that are not CI are not part of the CI run.
  const mixed = [
    ...passingRun().slice(0, -1),
    ciRun('x', { name: 'DevSecOps / semgrep · JS/TS', details_url: R_TRIAL_URL }),
    gateRun(),
    ciRun('y', { name: 'Perf budgets / Perf budgets · admin', details_url: R_TRIAL_URL }),
    ciRun('z', { name: 'Automerge / Merge labeled PRs when checks pass', app: R_GITHUB_ACTIONS }),
  ];
  assert.equal((await runReuse({ runs: mixed })).result.reuse, true);
});

test('the main push reuse fails closed: every other answer, an API error or a timeout runs every job (#7020 cut 2)', async () => {
  const failedRun = () => [...passingRun().slice(0, -1), gateRun({ conclusion: 'failure' })];
  const apiError = (path) => ({ [path]: new ReuseLookupError(`GitHub answered 500 for ${path}`) });
  const cases = [
    // The event, the ref and the checkout.
    ['a pull request run', { env: reuseEnv({ EVENT: 'pull_request', REF: 'refs/pull/7001/merge' }) }, /not a push/],
    ['a push to preview', { env: reuseEnv({ REF: 'refs/heads/preview' }) }, /not main/],
    ['a push to production', { env: reuseEnv({ REF: 'refs/heads/production' }) }, /not main/],
    ['a schedule on main', { env: reuseEnv({ EVENT: 'schedule' }) }, /not a push/],
    ['a manual run on main', { env: reuseEnv({ EVENT: 'workflow_dispatch' }) }, /not a push/],
    ['a depot ci run trial (event api)', { env: reuseEnv({ EVENT: 'api' }) }, /not a push/],
    ['a checkout that is not the pushed commit', { local: reuseLocal({ head: ROTHER }) }, /checkout is not the pushed commit/],
    ['a push of more than one commit', { env: reuseEnv({ BEFORE: ROTHER }) }, /exactly one commit/],
    ['a push that created main (before is zeros)', { env: reuseEnv({ BEFORE: '0'.repeat(40) }) }, /exactly one commit/],
    ['a push with no before', { env: reuseEnv({ BEFORE: '' }) }, /exactly one commit/],
    ['a checkout git cannot read', { local: null }, /git could not read the checkout/],
    // The pull request.
    ['no pull request', { pulls: [] }, /no pull request introduced this commit/],
    ['two pull requests', { pulls: [reusePr(), reusePr({ number: 7002 })] }, /2 pull requests/],
    ['an open pull request', { pulls: [reusePr({ state: 'open', merged_at: null })] }, /not merged/],
    ['a closed, unmerged pull request', { pulls: [reusePr({ merged_at: null })] }, /not merged/],
    ['a pull request that merged as another commit', { pulls: [reusePr({ merge_commit_sha: ROTHER })] }, /did not merge as this commit/],
    ['a pull request into another branch', { pulls: [reusePr({ base: { ref: 'preview', repo: { full_name: R_REPO } } })] }, /main/],
    ['a pull request into another repository', { pulls: [reusePr({ base: { ref: 'main', repo: { full_name: 'someone/fork' } } })] }, /main/],
    ['a reply that is not a list', { pulls: { message: 'Not Found' } }, /no pull request list/],
    // Its last CI run.
    ['no CI run on the head', { runs: [] }, /no CI check run/],
    ['a CI gate from another app only', { runs: [gateRun({ app: R_GITHUB_ACTIONS })] }, /no CI check run/],
    // Depot Code Access (219785): every job token can write check runs as it (26 Nov 2026).
    [
      'a passing CI run from Depot Code Access only (a fallback or a forgery)',
      { runs: passingRun().map((run) => ({ ...run, app: R_DEPOT_CODE_ACCESS })) },
      /no CI check run from an accepted app on the pull request head \(only from app 219785, not on the accepted list \(219785 is Depot Code Access: a fallback or a forgery\)\)/,
    ],
    ['an earlier CI gate that failed, then a passing one', { runs: [...passingRun().slice(0, -1), gateRun({ conclusion: 'failure' }), gateRun()] }, /an earlier CI gate on the pull request head is "failure"/],
    ['an earlier CI gate still running, then a passing one', { runs: [...passingRun().slice(0, -1), gateRun({ status: 'in_progress', conclusion: null }), gateRun()] }, /an earlier CI gate on the pull request head is "in_progress"/],
    ['no accepted app list', { apps: null }, /no accepted check-run app list/],
    ['an empty accepted app list', { apps: [] }, /no accepted check-run app list/],
    ['a failed CI gate, then a passing one from another app', { runs: [...failedRun(), gateRun({ app: R_GITHUB_ACTIONS })] }, /concluded "failure"/],
    ['a failed CI gate', { runs: failedRun() }, /concluded "failure"/],
    ['a cancelled CI gate', { runs: [...passingRun().slice(0, -1), gateRun({ conclusion: 'cancelled' })] }, /concluded "cancelled"/],
    ['a CI gate still running', { runs: [...passingRun().slice(0, -1), gateRun({ status: 'in_progress', conclusion: null })] }, /not completed/],
    ['a newer CI run that has not reached CI gate', { runs: [...passingRun(), ciRun('Detect changed areas', { status: 'in_progress', conclusion: null })] }, /newest CI check run is "CI \/ Detect changed areas"/],
    ['a passing CI gate from a second Depot workflow named CI (a depot ci run trial)', { runs: [...failedRun(), gateRun({ details_url: R_TRIAL_URL })] }, /2 Depot workflows/],
    ['a CI check run with no Depot workflow link', { runs: [ciRun('Detect changed areas', { details_url: 'https://example.com/x' }), gateRun()] }, /names no Depot workflow/],
    ['a CI gate that names no tested commit (a run from before this change)', { runs: [...passingRun().slice(0, -1), gateRun({ output: { summary: `[View job on Depot](${R_WORKFLOW_URL})` } })] }, /names no merge commit tested after a clean install/],
    ['a CI gate line that does not say clean install (a restored install)', { runs: [...passingRun().slice(0, -1), gateRun({ output: { summary: `Tested commit ${RM}, installed from a restored cache.` } })] }, /names no merge commit tested after a clean install/],
    ['a CI gate that names two commits', { runs: [...passingRun().slice(0, -1), gateRun({ output: { summary: `${testedCommitLine(RM)}\n${testedCommitLine(ROTHER)}` } })] }, /names no merge commit/],
    ['a CI check run for another commit', { runs: [...passingRun().slice(0, -1), gateRun({ head_sha: ROTHER })] }, /for another commit/],
    ['a CI gate with no check run link', { runs: [...passingRun().slice(0, -1), gateRun({ html_url: 'https://example.com/runs/1' })] }, /no readable check run link/],
    ['more check runs than the lookup reads', { runs: [...Array.from({ length: 1000 }, (_, i) => ciRun(`job ${i}`)), gateRun()] }, /more check runs than the lookup reads/],
    ['check runs that changed while they were read', { runs: Array.from({ length: 150 }, (_, i) => ciRun(`job ${i}`)), totals: [150, 151] }, /changed while they were read/],
    ['fewer check runs than GitHub counted', { totals: [10, 10] }, /fewer check runs than it counted/],
    ['an unreadable check run page', { replies: { [`repos/${R_REPO}/commits/${RH}/check-runs`]: { message: 'x' } } }, /unreadable check run page/],
    // The merge commit it tested.
    ['another tree', { merge: mergeCommitOf({ tree: { sha: ROTHER } }) }, /another tree/],
    ['main moved (another first parent)', { merge: mergeCommitOf({ parents: [{ sha: ROTHER }, { sha: RH }] }) }, /main moved/],
    ['a merge of another head', { merge: mergeCommitOf({ parents: [{ sha: RP }, { sha: ROTHER }] }) }, /does not merge the pull request's head/],
    ['a commit that is not a merge', { merge: mergeCommitOf({ parents: [{ sha: RP }] }) }, /not a merge of two commits/],
    ['another commit than the one named', { merge: mergeCommitOf({ sha: ROTHER }) }, /another commit for the merge commit/],
    // GitHub failing.
    ['an API error on the association', { fail: apiError(`repos/${R_REPO}/commits/${RS}/pulls`) }, /lookup failed: GitHub answered 500/],
    ['an API error on the check runs', { fail: apiError(`repos/${R_REPO}/commits/${RH}/check-runs`) }, /lookup failed: GitHub answered 500/],
    ['an API error on the merge commit', { fail: apiError(`repos/${R_REPO}/git/commits/`) }, /lookup failed: GitHub answered 500/],
    ['a timeout', { fail: { [`repos/${R_REPO}/commits/${RS}/pulls`]: new ReuseLookupError('no answer from GitHub for x (network error or timeout)') } }, /lookup failed: no answer/],
    ['an unexpected error', { fail: { [`repos/${R_REPO}/git/commits/`]: new TypeError('boom') } }, /lookup failed: an unexpected error/],
  ];
  for (const [label, given, reason] of cases) {
    const { result, calls } = await runReuse(given);
    assert.equal(result.reuse, false, `${label}: must run every job`);
    assert.match(result.reason, reason, `${label}: ${result.reason}`);
    assert.deepEqual(Object.keys(result).sort(), ['reason', 'reuse'], `${label}: no detail leaves a refused lookup`);
    if (/not a push|not main|exactly one commit|checkout/.test(result.reason)) {
      assert.deepEqual(calls, [], `${label}: refused before any API call`);
    }
  }
});

// Fix round 1 (#7040 binding review, L2): the reused run must be recent, as
// in #7020 cut 4's rule 4. The run started when its first CI check run did
// (the earliest started_at Depot set on them), and that must be at most 24
// hours before the lookup. An older run, or a start that cannot be read, runs
// every job.
test('the main push reuses only a pull request CI run that started at most 24 hours before the lookup; an older run, or an unreadable start, runs every job (#7020 cut 2, fix round 1)', async () => {
  const HOUR = 3_600_000;
  const DAY = 24 * HOUR;
  const before = (ms) => new Date(R_NOW - ms).toISOString();
  // A passing run whose CI check runs started `first` ms before the lookup, and its CI gate `gate` ms before.
  const runStarted = (first, gate = first) =>
    passingRun().map((run) => ({ ...run, started_at: before(run.name === 'CI / CI gate' ? gate : first) }));
  const refused = async (label, given, reason) => {
    const { result } = await runReuse(given);
    assert.equal(result.reuse, false, `${label}: must run every job`);
    assert.match(result.reason, reason, `${label}: ${result.reason}`);
    assert.deepEqual(Object.keys(result).sort(), ['reason', 'reuse'], `${label}: no detail leaves a refused lookup`);
  };

  assert.equal((await runReuse({ runs: runStarted(DAY) })).result.reuse, true, 'a run that started exactly 24 hours before the lookup is recent');
  await refused(
    'a run that started 24 hours and 1 second before the lookup',
    { runs: runStarted(DAY + 1000) },
    /^pull request #7001: the CI run started at 2026-11-24T13:34:59\.000Z, more than 24 hours before the lookup$/,
  );
  // The run's start is its first CI check run's, not CI gate's.
  await refused('a run whose jobs started 25 hours before the lookup and whose CI gate started 1 hour before', { runs: runStarted(DAY + HOUR, HOUR) }, /more than 24 hours before the lookup/);
  for (const startedAt of [null, undefined, '', 'yesterday']) {
    await refused(
      `a CI check run whose start is ${JSON.stringify(startedAt) ?? 'missing'}`,
      { runs: [ciRun('Detect changed areas', { started_at: startedAt }), gateRun()] },
      /a CI check run has no readable start time/,
    );
  }
  // Only this run's own CI check runs count: an old check run of another
  // workflow or another app on the same head is not when this run started.
  const others = [
    ...passingRun().slice(0, -1),
    ciRun('x', { name: 'DevSecOps / semgrep · JS/TS', details_url: R_TRIAL_URL, started_at: before(2 * DAY) }),
    ciRun('z', { name: 'Automerge / Merge labeled PRs when checks pass', app: R_GITHUB_ACTIONS, started_at: before(2 * DAY) }),
    gateRun(),
  ];
  assert.equal((await runReuse({ runs: others })).result.reuse, true, "other workflows' check runs are not this run's start");
});

test('the reuse lookup\'s GitHub client fails closed on a timeout, an HTTP error, unreadable JSON, a redirect and a non-https address, and never names the token (#7020 cut 2)', async () => {
  const token = 'ghs_reuseLookupTestToken0123456789';
  const hang = (_url, { signal }) =>
    new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  const rejectsWith = async (promise, pattern) => {
    await assert.rejects(promise, (error) => {
      assert.ok(error instanceof ReuseLookupError, String(error));
      assert.match(error.message, pattern);
      assert.ok(!error.message.includes(token), 'an error never names the token');
      return true;
    });
  };
  await rejectsWith(reuseGetJson({ token, fetchImpl: hang, deadline: AbortSignal.timeout(20) })('repos/o/r/commits/x/pulls?per_page=100'), /^no answer from GitHub for repos\/o\/r\/commits\/x\/pulls \(network error or timeout\)$/);
  await rejectsWith(reuseGetJson({ token, fetchImpl: async () => new Response('', { status: 502 }) })('repos/o/r/git/commits/y'), /^GitHub answered 502 for repos\/o\/r\/git\/commits\/y$/);
  await rejectsWith(reuseGetJson({ token, fetchImpl: async () => new Response('not json', { status: 200 }) })('p'), /^GitHub sent unreadable JSON for p$/);
  await rejectsWith(reuseGetJson({ token, fetchImpl: async () => { throw new TypeError(`fetch failed for ${token}`); } })('p'), /^no answer from GitHub for p/);
  // The request: the token as a bearer header, GitHub's JSON, no redirect followed.
  let seen;
  await reuseGetJson({ token, fetchImpl: async (url, init) => { seen = { url, init }; return new Response('[]', { status: 200 }); } })('repos/o/r/commits/x/pulls?per_page=100');
  assert.equal(seen.url, 'https://api.github.com/repos/o/r/commits/x/pulls?per_page=100');
  assert.equal(seen.init.headers.Authorization, `Bearer ${token}`);
  assert.equal(seen.init.headers.Accept, 'application/vnd.github+json');
  assert.equal(seen.init.redirect, 'error');
  assert.throws(() => reuseGetJson({ token, apiUrl: 'http://api.github.com' }), /not https/);
  assert.throws(() => reuseGetJson({ token: '' }), /no GitHub token/);
});

test('the reuse step writes reuse=true last, after the details CI gate names, or reuse=false, and never the token (#7020 cut 2)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'main-push-reuse-'));
  try {
    const token = 'ghs_reuseStepTestToken0123456789';
    const file = (name) => {
      const path = join(dir, name);
      writeFileSync(path, '');
      return path;
    };
    const logs = [];
    const runs = passingRun();
    const { getJson } = fakeGitHub({ runs });
    const fetchImpl = async (url, init) => {
      assert.equal(init.headers.Authorization, `Bearer ${token}`);
      try {
        return new Response(JSON.stringify(await getJson(url.replace('https://api.github.com/', ''))), { status: 200 });
      } catch {
        return new Response('{"message":"Not Found"}', { status: 404 });
      }
    };
    const env = { ...reuseEnv(), GH_TOKEN: token, GITHUB_OUTPUT: file('out'), GITHUB_STEP_SUMMARY: file('summary') };
    assert.equal((await reuseMain(env, { fetchImpl, git: fakeGit(), log: (line) => logs.push(line), now: R_NOW })).reuse, true);
    assert.deepEqual(readFileSync(env.GITHUB_OUTPUT, 'utf8').split('\n'), [
      'pr=7001',
      `check-run=${runs.at(-1).html_url}`,
      `merge-commit=${RM}`,
      `tree=${RT}`,
      `parent=${RP}`,
      'reuse=true',
      '',
    ]);
    const summary = readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8');
    assert.match(summary, /^### Reused pull request #7001's CI result$/m);
    assert.ok(summary.includes(RM) && summary.includes(RT) && summary.includes(RP) && summary.includes(runs.at(-1).html_url));

    const refused = { ...reuseEnv(), GH_TOKEN: token, GITHUB_OUTPUT: file('out2'), GITHUB_STEP_SUMMARY: file('summary2') };
    const failing = async () => new Response('', { status: 500 });
    assert.equal((await reuseMain(refused, { fetchImpl: failing, git: fakeGit(), log: (line) => logs.push(line) })).reuse, false);
    assert.equal(readFileSync(refused.GITHUB_OUTPUT, 'utf8'), 'reuse=false\n');
    assert.match(readFileSync(refused.GITHUB_STEP_SUMMARY, 'utf8'), /^No reuse: the lookup failed: GitHub answered 500 for repos\/mygogocash\/gogocash-monorepo\/commits\/5{40}\/pulls\.$/m);
    for (const text of [...logs, ...['out', 'summary', 'out2', 'summary2'].map((name) => readFileSync(join(dir, name), 'utf8'))]) {
      assert.ok(!text.includes(token), 'the token is never printed or written');
    }

    // Run as ci.yml runs it: a plain node command, which exits 0 and writes
    // reuse=false when it cannot look anything up (here: no token).
    const out = file('out3');
    const { NODE_TEST_CONTEXT: _context, ...parentEnv } = scrubGitEnv(process.env);
    const direct = spawnSync(process.execPath, [resolve(repoRoot, 'scripts/ci/main-push-reuse.mjs')], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...parentEnv, ...reuseEnv(), GH_TOKEN: '', GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: file('summary3') },
    });
    assert.equal(direct.status, 0, direct.stderr);
    assert.equal(readFileSync(out, 'utf8'), 'reuse=false\n');
    assert.match(direct.stdout, /^no reuse: the lookup failed: no GitHub token$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The top-level conjuncts of a condition, splitting only outside parentheses;
// null when it has a top-level ||.
const topConjuncts = (condition) => {
  const source = (condition ?? '').trim();
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < source.length; i += 1) {
    if (source[i] === '(') depth += 1;
    if (source[i] === ')') depth -= 1;
    if (depth === 0 && source.startsWith('||', i)) return null;
    if (depth === 0 && source.startsWith('&&', i)) {
      parts.push(source.slice(start, i).trim());
      start = i + 2;
    }
  }
  parts.push(source.slice(start).trim());
  return parts.filter(Boolean);
};
// Whether a job runs, for the expressions ci.yml job conditions use. always()
// stands for itself; the simulated run has every needed job succeed.
const ciJobRuns = (condition, values) => {
  if (condition === undefined) return true;
  const rest = topConjuncts(condition);
  const parts = rest ? rest.filter((part) => part !== 'always()') : [condition];
  return parts.length === 0 || evalCondition(parts.join(' && '), values);
};
const ciJobIf = (body, job) => /^ {4}if:\s*(.+?)\s*$/m.exec(jobBlock(body, job))?.[1];
// A job step's env block, unquoted values as written.
const ciStepEnv = (step) => {
  const lines = step.split('\n');
  const at = lines.findIndex((line) => /^ {8}env:\s*$/.test(line));
  if (at === -1) return {};
  const env = {};
  for (const line of lines.slice(at + 1)) {
    if (!/^ {10}\S/.test(line)) break;
    const match = /^ {10}([A-Z_]+):\s*(.*?)\s*$/.exec(line);
    assert.ok(match, `unreadable env line: ${line.trim()}`);
    env[match[1]] = match[2];
  }
  return env;
};
// The `run: |` script of a named step in a job, from the raw file: comment
// stripping would cut a script at " #".
const ciStepScript = (body, job, stepName) => {
  const lines = body.split('\n');
  const jobAt = lines.indexOf(`  ${job}:`);
  assert.notEqual(jobAt, -1, `missing job ${job}`);
  const at = lines.indexOf(`      - name: ${stepName}`, jobAt);
  assert.notEqual(at, -1, `missing step ${stepName}`);
  const runAt = lines.indexOf('        run: |', at);
  assert.ok(runAt > at && !lines.slice(at + 1, runAt).some((line) => line.startsWith('      - ')), `${stepName} must be a run: | step`);
  const script = [];
  for (const line of lines.slice(runAt + 1)) {
    if (line !== '' && !line.startsWith('          ')) break;
    script.push(line.slice(10));
  }
  return script.join('\n');
};
const CI_FILTERS = ['api', 'app', 'admin', 'admin-reads', 'packages', 'mcp', 'gototrack', 'mutation', 'knowledge', 'migrations', 'delivery', 'workflows', 'root'];
const REUSE_STEP = "Reuse the pull request's CI result (identical-tree push to main only)";

// 26 Nov 2026: the step reads the accepted app list from its checkout of the
// pushed commit. A list it cannot use reuses nothing, even when GitHub answers
// a passing CI run that Depot Code Access (219785) posted.
test('the main push reuses nothing when its accepted app list is missing, unreadable, empty or names 219785, beside a passing 219785 run', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'main-push-reuse-list-'));
  try {
    const { getJson } = fakeGitHub({ runs: passingRun().map((run) => ({ ...run, app: R_DEPOT_CODE_ACCESS })) });
    const fetchImpl = async (url) => {
      try {
        return new Response(JSON.stringify(await getJson(url.replace('https://api.github.com/', ''))), { status: 200 });
      } catch {
        return new Response('{"message":"Not Found"}', { status: 404 });
      }
    };
    for (const [label, list] of [
      ['missing', null],
      ['not-json', '{"acceptedCheckApps": [4964980,'],
      ['empty', '{"acceptedCheckApps": []}'],
      ['no-key', '{"apps": [4964980]}'],
      ['names-219785', '{"acceptedCheckApps": [4964980, 219785]}'],
    ]) {
      const appsFile = join(dir, `${label}.json`);
      if (list !== null) writeFileSync(appsFile, list);
      const out = join(dir, `${label}.out`);
      writeFileSync(out, '');
      const env = { ...reuseEnv(), GH_TOKEN: 'x', GITHUB_OUTPUT: out };
      const result = await reuseMain(env, { fetchImpl, git: fakeGit(), log: () => {}, now: R_NOW, appsFile });
      assert.equal(result.reuse, false, label);
      assert.match(result.reason, /^the lookup failed: the accepted check-run app list/, `${label}: ${result.reason}`);
      assert.equal(readFileSync(out, 'utf8'), 'reuse=false\n', label);
    }
    // The same run, as a Depot Checks app posted it, is reused with the repository's list.
    const accepted = fakeGitHub({ runs: passingRun() });
    const acceptedFetch = async (url) => new Response(JSON.stringify(await accepted.getJson(url.replace('https://api.github.com/', ''))), { status: 200 });
    const reused = await reuseMain({ ...reuseEnv(), GH_TOKEN: 'x' }, { fetchImpl: acceptedFetch, git: fakeGit(), log: () => {}, now: R_NOW });
    assert.equal(reused.reuse, true, reused.reason);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the main push reuse lookup runs last in Detect changed areas, on a push to main only, with read-only grants, and never fails the job (#7020 cut 2)', () => {
  const ci = read(CI);
  const permissions = /^permissions:\n((?:[ \t].*\n|\n)*)/m.exec(stripComments(ci))?.[1] ?? '';
  assert.deepEqual(
    permissions.split('\n').map((line) => line.trim()).filter(Boolean).sort(),
    ['checks: read', 'contents: read', 'pull-requests: read'],
    'the lookup reads the pull request and its check runs; nothing in ci.yml may write',
  );
  const changes = jobBlock(ci, 'changes');
  assert.equal(ciJobIf(ci, 'changes'), undefined, 'changes runs on every ci.yml run');
  const steps = jobSteps(changes);
  const lookup = steps.at(-1);
  assert.equal(stepTitle(lookup), REUSE_STEP, 'the lookup is the last step');
  assert.equal(stepId(lookup), 'reuse');
  assert.equal(stepCondition(lookup), "github.event_name == 'push' && github.ref == 'refs/heads/main'");
  for (const [event, ref, runs] of [
    ['push', 'refs/heads/main', true],
    ['push', 'refs/heads/preview', false],
    ['push', 'refs/heads/production', false],
    ['pull_request', 'refs/pull/7001/merge', false],
    ['schedule', 'refs/heads/main', false],
    ['workflow_dispatch', 'refs/heads/main', false],
    ['api', 'refs/heads/main', false],
  ]) {
    assert.equal(evalCondition(stepCondition(lookup), { 'github.event_name': event, 'github.ref': ref }), runs, `${event} ${ref}`);
  }
  assert.match(lookup, /^ {8}continue-on-error: true$/m, 'a failed lookup must run every job, never fail Detect changed areas');
  assert.deepEqual(ciStepEnv(lookup), {
    GH_TOKEN: '${{ github.token }}',
    REPO: '${{ github.repository }}',
    EVENT: '${{ github.event_name }}',
    REF: '${{ github.ref }}',
    SHA: '${{ github.sha }}',
    BEFORE: '${{ github.event.before }}',
  });
  assert.deepEqual(runLines(lookup), ['node scripts/ci/main-push-reuse.mjs']);
  assert.doesNotMatch(changes, /secrets\./, 'the lookup uses the job token only');
  // Repository code runs only after the hidden-code scan, as in every job.
  const scanAt = steps.findIndex((step) => runLines(step).includes('node scripts/check-hidden-code.mjs'));
  assert.ok(scanAt >= 0 && scanAt < steps.length - 1, 'the hidden-code scan runs before the lookup');
  // The checkout the lookup reads the pushed commit's tree and parent from.
  assert.match(steps[0], /^ {10}fetch-depth: 2$/m);
  for (const [output, from] of [
    ['reuse', 'reuse'],
    ['reuse-pr', 'pr'],
    ['reuse-check-run', 'check-run'],
    ['reuse-merge-commit', 'merge-commit'],
    ['reuse-tree', 'tree'],
    ['reuse-parent', 'parent'],
  ]) {
    assert.match(changes, new RegExp(`^ {6}${escapeRegExp(output)}: \\$\\{\\{ steps\\.reuse\\.outputs\\.${escapeRegExp(from)} \\}\\}$`, 'm'));
  }
});

test('on an identical-tree push to main every ci.yml job but Detect changed areas, the cache writer and CI gate skips; on every other run each job runs exactly as before (#7020 cut 2)', () => {
  const ci = read(CI);
  const jobs = workflowJobIds(ci);
  const kept = ['changes', 'cache-writer', 'ci-gate'];
  for (const job of jobs) {
    const condition = ciJobIf(ci, job);
    if (kept.includes(job)) {
      assert.doesNotMatch(condition ?? '', /reuse/, `${job} must not depend on the reuse`);
      continue;
    }
    assert.ok(topConjuncts(condition)?.includes(REUSE_SKIP), `${job} must carry ${REUSE_SKIP} as a top-level conjunct, so the reuse can only skip it`);
  }
  assert.equal(ciJobIf(ci, 'cache-writer'), CACHE_WRITER_IF, 'the cache writer runs on every push to main');
  assert.equal(ciJobIf(ci, 'ci-gate'), 'always()');

  for (const [event, ref] of [
    ['push', 'refs/heads/main'],
    ['pull_request', 'refs/pull/7001/merge'],
  ]) {
    for (const lit of ['true', 'false']) {
      for (const reuse of ['true', 'false', '']) {
        const values = { 'github.event_name': event, 'github.ref': ref, 'vars.MUTATION_REPORT': '', 'needs.changes.outputs.reuse': reuse };
        for (const filter of CI_FILTERS) values[`needs.changes.outputs.${filter}`] = lit;
        const ran = jobs.filter((job) => ciJobRuns(ciJobIf(ci, job), values));
        const label = `${event}, every filter ${lit}, reuse '${reuse}'`;
        if (reuse === 'true') {
          assert.deepEqual(ran, event === 'push' ? kept : ['changes', 'ci-gate'], `${label}: only these run`);
          continue;
        }
        // No reuse: each job runs exactly when its condition without the
        // reuse conjunct says so.
        for (const job of jobs) {
          const condition = ciJobIf(ci, job);
          const before = condition === REUSE_SKIP ? undefined : condition?.replace(`${REUSE_SKIP} && `, '');
          assert.equal(ran.includes(job), ciJobRuns(before, values), `${label}: ${job}`);
        }
      }
    }
  }
});

test('CI gate names the merge commit a pull request run tested, and the pull request run an identical-tree push reused (#7020 cut 2)', () => {
  const ci = read(CI);
  const gate = jobBlock(ci, 'ci-gate');
  const steps = jobSteps(gate);
  assert.deepEqual(steps.map(stepTitle), [
    'Require every gate job to have passed (or been skipped)',
    'Record the tested merge commit (pull request runs)',
    'Say that the push to main reruns every api spec (affected api tests)',
    'Name the reused pull request run (identical-tree push to main)',
  ]);
  // Only the first step reads a job result; the later steps run only after it passed.
  assert.deepEqual(gateResultReferences(steps.slice(1).join('\n')), []);
  // A run whose api tests took only the affected specs writes no tested line,
  // so the push to main that merges it runs every job, the full api suite and
  // its coverage thresholds included (scripts/ci/api-unit-affected.mjs).
  assert.equal(stepCondition(steps[1]), "github.event_name == 'pull_request' && needs.api-test.outputs.scope != 'affected'");
  assert.deepEqual(ciStepEnv(steps[1]), { TESTED: '${{ github.sha }}' });
  assert.equal(stepCondition(steps[2]), "github.event_name == 'pull_request' && needs.api-test.outputs.scope == 'affected'");
  assert.doesNotMatch(steps[2], /Tested commit/, 'the affected note never writes the line a main push reuses');
  assert.equal(stepCondition(steps[3]), "needs.changes.outputs.reuse == 'true'");
  assert.deepEqual(ciStepEnv(steps[3]), {
    PR: '${{ needs.changes.outputs.reuse-pr }}',
    CHECK_RUN: '${{ needs.changes.outputs.reuse-check-run }}',
    MERGE_COMMIT: '${{ needs.changes.outputs.reuse-merge-commit }}',
    TREE: '${{ needs.changes.outputs.reuse-tree }}',
    PARENT: '${{ needs.changes.outputs.reuse-parent }}',
  });

  const dir = mkdtempSync(join(tmpdir(), 'ci-gate-reuse-'));
  try {
    const run = (stepName, env) => {
      const summary = join(dir, `summary-${Math.random().toString(16).slice(2)}`);
      writeFileSync(summary, '');
      const result = spawnSync('bash', ['-c', ciStepScript(ci, 'ci-gate', stepName)], {
        encoding: 'utf8',
        // The main-cache switch is set here, never inherited: a Depot variable
        // set to on must not change what this contract test expects.
        env: { ...scrubGitEnv(), CI_PR_MAIN_NM_CACHE: '', GITHUB_STEP_SUMMARY: summary, ...env },
      });
      return { status: result.status, summary: readFileSync(summary, 'utf8'), out: `${result.stdout}${result.stderr}` };
    };
    // A pull request run writes the line the lookup reads, and nothing else.
    const recorded = run('Record the tested merge commit (pull request runs)', { TESTED: RM });
    assert.equal(recorded.status, 0, recorded.out);
    assert.equal(recorded.summary, `${testedCommitLine(RM)}\n`);
    assert.equal(parseTestedCommit(recorded.summary), RM);
    // With the switch on, the run names its commit but no main push may reuse it.
    const cached = run('Record the tested merge commit (pull request runs)', { TESTED: RM, CI_PR_MAIN_NM_CACHE: 'on' });
    assert.equal(cached.status, 0, cached.out);
    assert.equal(cached.summary, `Tested commit ${RM}, with main's node_modules cache allowed.\n`);
    assert.equal(parseTestedCommit(cached.summary), null, 'a run that allowed the main cache is never reused');
    for (const value of ['ON', 'On']) {
      const upper = run('Record the tested merge commit (pull request runs)', { TESTED: RM, CI_PR_MAIN_NM_CACHE: value });
      assert.equal(parseTestedCommit(upper.summary), null, `${value} restores main's cache too, so it is never reused`);
    }
    const offValue = run('Record the tested merge commit (pull request runs)', { TESTED: RM, CI_PR_MAIN_NM_CACHE: 'off' });
    assert.equal(offValue.summary, `${testedCommitLine(RM)}\n`, 'only the value on turns the switch on');
    const odd = run('Record the tested merge commit (pull request runs)', { TESTED: 'refs/pull/7001/merge' });
    assert.equal(odd.status, 0, 'an unreadable sha never fails a pull request gate');
    assert.equal(odd.summary, '', 'and is never recorded, so that run is never reused');

    // An identical-tree push names the reused run, or fails if it cannot.
    const named = {
      PR: '7001',
      CHECK_RUN: `https://github.com/${R_REPO}/runs/139214701528`,
      MERGE_COMMIT: RM,
      TREE: RT,
      PARENT: RP,
    };
    const reused = run('Name the reused pull request run (identical-tree push to main)', named);
    assert.equal(reused.status, 0, reused.out);
    assert.match(reused.summary, /^### CI gate reused pull request #7001's CI result$/m);
    for (const value of [named.CHECK_RUN, RM, RT, RP]) assert.ok(reused.summary.includes(value), value);
    for (const key of Object.keys(named)) {
      const missing = run('Name the reused pull request run (identical-tree push to main)', { ...named, [key]: '' });
      assert.equal(missing.status, 1, `CI gate must fail when the lookup hands over no ${key}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// #7011 item 3: images.yml builds the preview and production images in Depot
// project 8jr212srbj, where docker-cache.yml bakes. Any build in a project can
// write that project's cache: "Anyone with access to build a project can
// access that project's build cache files and potentially add, edit, or
// remove cache entries" (depot.dev/docs/security). depot/bake-action v1.13.0
// has no input that keeps a build from writing it: `no-cache` is documented
// only as "Do not use cache when building the image". So no run a pull
// request starts may build in Depot at all.
//
// The sweep matches written forms only (#7026 review L2, first pass F3). After
// `depot configure-docker`, `docker build`, `docker buildx build` and `docker
// compose build` run on Depot builders (depot.dev/docs/container-builds/
// how-to-guides/docker-build), and so do Docker's build actions; a root npm
// script that runs `depot bake` or `depot build` builds there too. Lines
// continued with `\` are joined first. Code a step runs (a test file, an
// install script) can still build with the DEPOT_TOKEN Depot CI injects into
// every job, pull requests included (#7026 review O1), and no sweep sees that.
//
// #7034 first pass F1 and F3, review L3: global flags may come before a
// subcommand (`depot --config <dir> bake`, `docker --debug build`, `docker
// buildx --builder <name> bake`); Depot's npm package @depot/cli runs the same
// CLI (its bin is depot); `depot exec` runs a command with a BuildKit
// connection to the project; every action under depot/ counts, since
// depot/use-action runs `depot configure-docker`; and a root script counts by
// its name wherever a step writes it (`npm run -s <name>`, `node --run <name>`,
// a quoted name), as does a root script that runs one.
const CLI_FLAGS = String.raw`(?:\s+-{1,2}\w[\w-]*(?:=\S*|\s+[^-\s]\S*)?)*`;
const DEPOT_CLI = String.raw`(?:\bdepot|@depot\/cli(?:@\S+)?)${CLI_FLAGS}\s+`;
const DEPOT_BUILD_ACTION = /^(depot|docker)\/(bake|build-push)-action@/;
const DEPOT_BUILD_RUN = new RegExp(
  [
    `${DEPOT_CLI}(bake|build|exec)\\b`,
    String.raw`\bdocker${CLI_FLAGS}\s+((buildx|image|builder|depot)${CLI_FLAGS}\s+)?(build|bake)\b`,
    String.raw`\bdocker(\s+|-)compose\b.*\bbuild\b`,
  ].join('|'),
);
const scriptNamed = (names) =>
  new RegExp(`(?<![\\w:.@/-])(${names.map(escapeRegExp).join('|') || '(?!)'})(?![\\w:.@/-])`);
const depotScriptNames = (scripts) => {
  const names = scripts.filter(([, command]) => DEPOT_BUILD_RUN.test(command)).map(([name]) => name);
  for (let added = names.length; added > 0; ) {
    const runsOne = scriptNamed(names);
    const more = scripts.filter(([name, command]) => !names.includes(name) && runsOne.test(command));
    names.push(...more.map(([name]) => name));
    added = more.length;
  }
  return names;
};
const DEPOT_SCRIPT_RUN = scriptNamed(depotScriptNames(Object.entries(JSON.parse(read('package.json')).scripts)));
const joinedLines = (step) => step.replace(/\\\r?\n/g, ' ');
const buildsWithDepot = (step) =>
  DEPOT_BUILD_ACTION.test(actionOf(step)) || DEPOT_BUILD_RUN.test(joinedLines(step)) || DEPOT_SCRIPT_RUN.test(joinedLines(step));
// A step after which any later step of its job can build in Depot: any Depot
// action (the CLI's setup among them), or Docker's builds routed there.
const opensDepotBuilds = (step) =>
  /^depot\//.test(actionOf(step)) || new RegExp(`${DEPOT_CLI}configure-docker\\b`).test(joinedLines(step));
// A workflow's triggers: the keys two spaces deep under its `on:` block. Any
// other shape fails here instead of reading as no trigger.
const workflowTriggers = (body) => {
  const block = /^on:[ \t]*\n((?:[ \t]+.*\n|\n)*)/m.exec(stripComments(body))?.[1] ?? '';
  const triggers = [...block.matchAll(/^ {2}([a-z_]+):/gm)].map((match) => match[1]);
  assert.ok(triggers.length > 0, 'on: must be a block with its triggers two spaces deep');
  return triggers;
};
const jobCondition = (body, job) => /^ {4}if:\s*(.+?)\s*$/m.exec(jobBlock(body, job))?.[1];

test('no workflow step a pull-request run reaches builds in Depot (written forms; #7011 item 3)', () => {
  const builds = activeSteps().filter(({ step }) => buildsWithDepot(step) || opensDepotBuilds(step));
  assert.deepEqual(
    builds.map((place) => placeOf(place).replace(/@[0-9a-f]{40}$/, '')).sort(),
    [
      `${DOCKER_CACHE} bake: depot/setup-action`,
      `${DOCKER_CACHE} bake: Bake cache-warm group`,
      `${IMAGES} publish: depot/setup-action`,
      `${IMAGES} publish: Bake immutable candidates`,
      `${CLOUDFLARE_API_CONTAINER} deploy: depot/setup-action`,
      `${CLOUDFLARE_API_CONTAINER} deploy: Build and push API container image via Depot`,
    ].sort(),
    'a new Depot build, Depot action or `depot configure-docker` needs its own pull-request scope test first',
  );
  for (const place of builds) {
    const body = read(place.file);
    for (const event of workflowTriggers(body).filter((trigger) => trigger.startsWith('pull_request'))) {
      const values = { 'github.event_name': event, 'github.ref': 'refs/pull/1/merge' };
      const conditions = [jobCondition(body, place.job), stepCondition(place.step)].filter(Boolean);
      assert.ok(
        conditions.some((condition) => !evalCondition(condition, values)),
        `${placeOf(place)} builds in Depot in a ${event} run`,
      );
    }
  }
});

test('the docker-cache bake runs on a push to main only, so a pull request, a manual run and a depot ci run bake nothing (#7011 item 3)', () => {
  const body = read(DOCKER_CACHE);
  const condition = jobCondition(body, 'bake');
  assert.ok(condition, 'without an if:, every trigger of docker-cache.yml bakes');
  // `api` is a depot ci run: ref main, with an unpushed patch applied after
  // checkout, which the scan of $GITHUB_SHA never reads.
  for (const event of ['push', 'pull_request', 'pull_request_target', 'workflow_dispatch', 'schedule', 'api', 'merge_group']) {
    for (const ref of ['refs/heads/main', 'refs/pull/1/merge', 'refs/heads/preview', 'refs/heads/topic']) {
      assert.equal(
        evalCondition(condition, { 'github.event_name': event, 'github.ref': ref }),
        event === 'push' && ref === 'refs/heads/main',
        `${event} on ${ref}`,
      );
    }
  }
  // Pull requests keep the image-input validation. It has no id-token grant,
  // but it holds the DEPOT_TOKEN Depot CI injects into every job (#7026
  // review L1), so its scope here is the YAML, not the credential.
  assert.ok(workflowTriggers(body).includes('pull_request'));
  assert.equal(jobCondition(body, 'validate-assets'), undefined, 'every pull request still validates the image inputs');
});

test('the docker-cache bake scans the exact commit for hidden code before it bakes, as the cache writer does (#7011 item 3)', () => {
  const steps = jobSteps(jobBlock(read(DOCKER_CACHE), 'bake'));
  const scanAt = steps.findIndex((step) => step.includes(HIDDEN_CODE_AT_SHA));
  assert.ok(scanAt > 0, 'the bake job scans the exact commit it bakes');
  assertRunsOnlyTheScan(steps[scanAt]);
  for (const step of steps.slice(0, scanAt)) {
    assert.match(step, /^ {6}- uses:\s*actions\/(checkout|setup-node)@/, 'only checkout and setup-node run before the scan');
  }
  const bakeAt = steps.findIndex(buildsWithDepot);
  assert.ok(scanAt < bakeAt, 'the scan passes before the bake starts');
  // #7034 review L2, first pass F6: the bake's own inputs are pinned whole.
  // bake-action passes `set` straight to `depot bake --set`, so a `set:
  // "*.context=<git url>#preview"` would point every target at another ref's
  // tree after the scan, and it passed every test.
  assert.deepEqual(
    stepLines(steps[bakeAt]).map((line) => line.replace(/^( {8}uses: depot\/bake-action@)[0-9a-f]{40}$/, '$1<pin>')),
    [
      '      - name: Bake cache-warm group',
      '        uses: depot/bake-action@<pin>',
      '        with:',
      '          project: 8jr212srbj',
      '          files: docker-bake.hcl',
      '          targets: cache-warm',
      '          save: true',
    ],
    'the bake takes these inputs only: no set, source, workdir or env',
  );
  // #7026 review L3: the bake builds the commit the scan read. Nothing but the
  // Depot CLI's setup runs between the two to change the tree.
  assertChecksOutTheScannedCommit(steps);
  assert.deepEqual(
    steps.slice(scanAt + 1, bakeAt).map((step) => actionOf(step).replace(/@.*$/, '')),
    ['depot/setup-action'],
    'only the Depot CLI setup runs between the scan and the bake',
  );
  // A condition such as always() would run the bake after a failed scan.
  for (const step of steps.slice(scanAt, bakeAt + 1)) {
    assert.equal(stepCondition(step), undefined, `${stepTitle(step)} must run only when every step before it passed`);
    assert.doesNotMatch(step, /continue-on-error/, `${stepTitle(step)}: a failed scan must stop the bake`);
  }
});

// #7011 item 4: native-android builds the store binaries, with EXPO_TOKEN in
// its build step. Depot sets SCCACHE_WEBDAV_ENDPOINT and SCCACHE_WEBDAV_TOKEN in
// every job, and its ~/.gradle/init.gradle points Gradle at Depot Cache
// whenever org.gradle.caching is true, which withDepotBuildCache always sets
// (depot.dev/docs/cache/integrations/gradle). Any job can write Depot Cache,
// pull requests included, so no profile uses either. That includes preview:
// its build step holds EXPO_TOKEN too, and a planted Gradle entry for build
// logic would run in its Gradle daemon (#7026 review O4).

// Evaluates a GitHub expression with the runner's operand semantics: `a && b`
// is a when a is falsy and b otherwise, `a || b` is a when a is truthy, so
// `cond && 'x' || ''` picks a value. Strings compare without case. Literals,
// names from `values`, ==, !=, &&, ||, parentheses and always() only; any
// other form, or a name with no given value, throws.
const expressionTruthy = (value) => value !== false && value !== '' && value !== 0 && value !== null;
const evalExpression = (raw, values) => {
  const source = raw.trim().replace(/^\$\{\{\s*([\s\S]*?)\s*\}\}$/, '$1');
  const tokens = source.match(/'[^']*'|&&|\|\||==|!=|always\(\)|[()]|[\w.-]+|\S/g) ?? [];
  let at = 0;
  const operand = () => {
    const token = tokens[at++];
    if (token === '(') {
      const inner = either();
      assert.equal(tokens[at++], ')', `unbalanced parentheses in: ${raw}`);
      return inner;
    }
    if (token === 'always()') return true;
    if (token?.startsWith("'")) return token.slice(1, -1);
    assert.ok(Object.hasOwn(values, token ?? ''), `no value for ${token} in: ${raw}`);
    return values[token];
  };
  const comparison = () => {
    const left = operand();
    if (tokens[at] !== '==' && tokens[at] !== '!=') return left;
    const equal = tokens[at++] === '==';
    const right = operand();
    assert.ok(typeof left === 'string' && typeof right === 'string', `compares strings only: ${raw}`);
    return (left.toLowerCase() === right.toLowerCase()) === equal;
  };
  const both = () => {
    let result = comparison();
    while (tokens[at] === '&&') {
      at += 1;
      const next = comparison();
      result = expressionTruthy(result) ? next : result;
    }
    return result;
  };
  const either = () => {
    let result = both();
    while (tokens[at] === '||') {
      at += 1;
      const next = both();
      result = expressionTruthy(result) ? result : next;
    }
    return result;
  };
  const result = either();
  assert.equal(at, tokens.length, `unsupported expression: ${raw}`);
  return result;
};
// The `env:` lines of one workflow step, values as written.
const workflowStepEnv = (step) => {
  const lines = step.split('\n');
  const at = lines.findIndex((line) => /^ {8}env:\s*$/.test(line));
  const env = {};
  if (at === -1) return env;
  for (const line of lines.slice(at + 1)) {
    if (line.trim() === '') continue;
    const entry = /^ {10}([A-Za-z_][\w.-]*):[ \t]*(.*?)\s*$/.exec(line);
    if (!entry) break;
    env[entry[1]] = entry[2];
  }
  return env;
};
const nativeAndroidProfiles = () => {
  const options = /^ {6}profile:\n(?: {8}.*\n)*? {8}options:\n((?: {10}- .*\n)+)/m.exec(read(NATIVE_ANDROID))?.[1] ?? '';
  const profiles = options.split('\n').filter(Boolean).map((line) => line.replace(/^ {10}- /, '').trim());
  assert.ok(profiles.includes('preview') && profiles.includes('production'), 'native-android must offer preview and production');
  return profiles;
};
// One dispatch of the android job: the steps that run, the build step's env
// as the runner resolves it, and the org.gradle.caching value in
// GRADLE_USER_HOME after every step before the build has run (a later key in
// a properties file wins).
const GRADLE_CACHING_LINE = /^[ \t\f]*org\.gradle\.caching(?:[ \t\f]*[=:][ \t\f]*|[ \t\f]+)(.*)$/gm;
const simulateNativeAndroid = (profile) => {
  const values = {
    'inputs.profile': profile,
    // The sccache spike's old input, at its old default, so a step that
    // brings the spike back runs here.
    'inputs.enable_sccache': true,
    'secrets.DEPOT_TOKEN': 'the-depot-secret',
  };
  const steps = jobSteps(jobBlock(read(NATIVE_ANDROID), 'android'));
  const ran = steps.filter((step) => {
    const condition = stepCondition(step);
    return condition === undefined || expressionTruthy(evalExpression(condition, values));
  });
  const build = ran.find((step) => step.includes('eas build --local'));
  assert.ok(build, `${profile}: the eas build step must run`);
  const env = {};
  for (const [name, raw] of Object.entries(workflowStepEnv(build))) {
    if (['DEPOT_TOKEN', 'EAS_RESTORE_CACHE', 'EAS_SAVE_CACHE'].includes(name)) {
      env[name] = /^\$\{\{[\s\S]*\}\}$/.test(raw) ? evalExpression(raw, values) : raw.replace(/^(['"])(.*)\1$/, '$2');
    }
  }
  const home = mkdtempSync(join(tmpdir(), 'native-android-home-'));
  try {
    for (const step of ran.slice(0, ran.indexOf(build))) {
      if (!step.includes('.gradle/gradle.properties')) continue;
      const lines = step.split('\n');
      const at = lines.findIndex((line) => /^ {8}run: \|\s*$/.test(line));
      assert.notEqual(at, -1, `${stepTitle(step)} must be a run: | step`);
      const script = lines.slice(at + 1).map((line) => line.slice(10)).join('\n');
      const result = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home } });
      assert.equal(result.status, 0, `${stepTitle(step)}: ${result.stderr}`);
    }
    // gradle.properties is a Java properties file: a key ends at `=`, `:` or
    // whitespace, with spaces allowed around the separator (#7034 review N2).
    const properties = join(home, '.gradle', 'gradle.properties');
    const caching = existsSync(properties)
      ? [...readFileSync(properties, 'utf8').matchAll(GRADLE_CACHING_LINE)].at(-1)?.[1]
      : undefined;
    return { ran, env, caching };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
};

test('no native-android build runs sccache, so none compiles from Depot Cache (#7011 item 4, preview since #7026 review O4)', () => {
  for (const profile of nativeAndroidProfiles()) {
    const { ran } = simulateNativeAndroid(profile);
    assert.deepEqual(ran.filter((step) => /sccache/i.test(step)).map(stepTitle), [], `${profile}: no step runs sccache`);
  }
  // Depot's SCCACHE_WEBDAV_* do nothing without a compiler launcher, and no
  // step, job or workflow env sets one.
  assert.doesNotMatch(
    stripComments(read(NATIVE_ANDROID)),
    /sccache|COMPILER_LAUNCHER|RUSTC_WRAPPER/i,
    'nothing may route a build through sccache',
  );
});

test('every native-android build has the Gradle build cache off in GRADLE_USER_HOME and no Depot token (#7011 item 4, preview since #7026 review O4)', () => {
  for (const profile of nativeAndroidProfiles()) {
    const { env, caching } = simulateNativeAndroid(profile);
    // GRADLE_USER_HOME's gradle.properties outranks the project's file, where
    // withDepotBuildCache writes org.gradle.caching=true; only a -D or
    // --build-cache on the command line outranks it.
    assert.equal(caching, 'false', `${profile}: the build cache must be off before eas build runs`);
    // withDepotBuildCache turns its own remote cache on only when DEPOT_TOKEN
    // is not empty, and a step env replaces a token Depot injects (measured
    // for TURBO_TOKEN, #6768).
    assert.equal(env.DEPOT_TOKEN, '', `${profile}: no Depot token in the build step`);
  }
  assert.doesNotMatch(
    stripComments(read(NATIVE_ANDROID)),
    /secrets\.DEPOT_TOKEN|--build-cache|-Dorg\.gradle\.caching|org\.gradle\.caching[ \t]*[=: \t][ \t]*true/,
    'nothing in the workflow may pass a Depot token or turn the build cache back on',
  );
});

test('no native-android build restores or saves an EAS ccache (#7011 item 4, preview since #7026 review O4)', () => {
  for (const profile of nativeAndroidProfiles()) {
    const { env } = simulateNativeAndroid(profile);
    // Both override EAS_USE_CACHE, for the ccache restore and save only
    // (build-tools 21.1.0, which eas-cli 21.2.0 runs).
    assert.equal(env.EAS_RESTORE_CACHE, '0', `${profile}: no EAS ccache restore`);
    assert.equal(env.EAS_SAVE_CACHE, '0', `${profile}: no EAS ccache save`);
  }
  // eas.json's profile env outranks the step env (eas-cli 21.2.0,
  // build-tools context.ts), so it must not set either one for any profile
  // to anything but "0".
  const build = JSON.parse(read('apps/app/eas.json')).build;
  const profileEnv = (name) => ({ ...(build[name].extends ? profileEnv(build[name].extends) : {}), ...build[name].env });
  for (const profile of nativeAndroidProfiles()) {
    for (const name of ['EAS_RESTORE_CACHE', 'EAS_SAVE_CACHE']) {
      const value = profileEnv(profile)[name];
      assert.ok(value === undefined || value === '0', `eas.json ${profile} sets ${name}=${value}, which outranks the workflow`);
    }
  }
});

// #6768 item 1, step (a): the real-MongoDB specs in shard jobs, on demand only.
// The planner (scripts/ci/mongo-specs.mjs) has no dependency, so its tests live
// here, in the one file the install-free workflows job runs. MONGO_SPECS is
// declared with the other workflow files, so ACTIVE_DEPOT's pin check covers it.
const UPLOAD_ARTIFACT_PIN = '043fb46d1a93c77aae656e7c1c64a875d1fc6a0a';

// The block of one workflow_dispatch input: its lines eight spaces deep.
const dispatchInput = (body, name) => {
  const lines = body.split('\n');
  const at = lines.indexOf(`      ${name}:`);
  assert.notEqual(at, -1, `missing workflow_dispatch input: ${name}`);
  const block = [];
  for (const line of lines.slice(at + 1)) {
    if (!line.startsWith('        ')) break;
    block.push(line.trim());
  }
  return block;
};

// The run script of a named step, wherever its `if:` and `env:` lines sit.
const namedStepScript = (body, stepName) => {
  const lines = body.split('\n');
  const start = lines.indexOf(`      - name: ${stepName}`);
  assert.notEqual(start, -1, `missing workflow step: ${stepName}`);
  let at = start + 1;
  while (at < lines.length && lines[at] !== '        run: |') {
    assert.ok(!lines[at].startsWith('      - '), `${stepName} must be a shell run step`);
    at += 1;
  }
  const script = [];
  for (const line of lines.slice(at + 1)) {
    if (line.startsWith('      - ') || /^  [a-zA-Z0-9_-]+:$/.test(line)) break;
    script.push(line.startsWith('          ') ? line.slice(10) : line.trim());
  }
  return script.join('\n').trimEnd();
};

test('the sharded real-MongoDB specs run on dispatch only, with a read-only token, no secret and no variable (#6768)', () => {
  const w = read(MONGO_SPECS);
  const onBlock = /^on:[ \t]*\n((?:[ \t]+.*\n|\n)*)/m.exec(w)?.[1] ?? '';
  assert.deepEqual(
    [...onBlock.matchAll(/^ {2}([A-Za-z_]+):/gm)].map((m) => m[1]),
    ['workflow_dispatch'],
    'the only trigger is workflow_dispatch: step (b), the pull request job, is a separate change',
  );
  assert.deepEqual(dispatchInput(w, 'mode').filter((line) => !line.startsWith('description:')), [
    'type: choice',
    'options:',
    '- affected',
    '- full',
    'default: affected',
  ]);
  assert.deepEqual(dispatchInput(w, 'shards').filter((line) => !line.startsWith('description:')), [
    'type: number',
    'default: 4',
  ]);
  assert.equal((w.match(/^[ \t]*permissions:/gm) ?? []).length, 1, 'one permissions: line: none at job level');
  const permissions = /^permissions:[ \t]*\n((?:[ \t]+.*\n)*)/m.exec(w)?.[1] ?? '';
  assert.deepEqual(
    permissions.split('\n').map((line) => line.replace(/\s*#.*$/, '').trim()).filter(Boolean),
    ['contents: read'],
  );
  assert.doesNotMatch(w, /\bsecrets\b/, 'no secrets context, in any syntax');
  assert.doesNotMatch(w, /\bvars\b/, 'no vars context, in any syntax');
  assert.match(
    w,
    /^concurrency:\n {2}group: mongo-specs-\$\{\{ github\.ref \}\}\n {2}cancel-in-progress: true$/m,
    'one group per ref; a new dispatch on the ref replaces the run in progress',
  );
  for (const job of ['plan', 'shard', 'summary']) {
    assert.match(jobBlock(w, job), /^ {4}timeout-minutes: \d+$/m, `${job} has a timeout`);
  }
  const ci = read(CI);
  assert.doesNotMatch(ci, /mongo-specs/, 'ci.yml does not call this workflow or its planner (step b is separate)');
});

test('each shard runs test:mongo on its files with the runner heavy1 uses, on depot-ubuntu-24.04-8, and saves no cache (#6768)', () => {
  const w = read(MONGO_SPECS);
  const shard = jobBlock(w, 'shard');
  assert.match(shard, /^ {4}runs-on: depot-ubuntu-24\.04-8$/m);
  assert.match(shard, /^ {4}needs: plan$/m);
  assert.match(shard, /^ {4}if: needs\.plan\.outputs\.count != '0'$/m, 'no shard runs when nothing is selected');
  assert.match(shard, /^ {6}fail-fast: false$/m, 'one red shard does not cancel the others');
  assert.match(shard, /^ {6}matrix: \$\{\{ fromJSON\(needs\.plan\.outputs\.matrix\) \}\}$/m);
  assert.equal(
    namedStepScript(w, "Run the shard's real-MongoDB specs"),
    [
      'set -euo pipefail',
      'mkdir -p "$MONGO_TEST_REPORT_DIR"',
      'read -r -a files <<< "$SPEC_FILES"',
      'npm run test:mongo -w gogocash-api -- "${files[@]}" 2>&1 | tee "$RUNNER_TEMP/mongo-specs.log"',
    ].join('\n'),
    'the exact command, under pipefail so a red run is a red step through tee',
  );
  assert.equal((w.match(/test:mongo/g) ?? []).length, 3, 'one invocation, and the two header lines that name it');
  assert.match(shard, /^ {10}MONGO_TEST_REPORT_DIR: \$\{\{ runner\.temp \}\}\/mongo-specs-reports$/m);
  assert.match(shard, /^ {10}SPEC_FILES: \$\{\{ matrix\.files \}\}$/m);
  // No expression inside a run script: the spec list reaches the shell through env only.
  for (const script of w.split(/^ {8}run: \|$/m).slice(1)) {
    const body = script.split(/^ {6}- |^ {2}[a-z]/m)[0];
    assert.doesNotMatch(body, /\$\{\{/, 'a run script reads expressions through env, never inline');
  }
  // Restore only: the composite's cache-write keeps its "false" default, and
  // nothing in this workflow saves a cache.
  assert.match(shard, /^ {6}- uses: \.\/\.depot\/actions\/setup-node-monorepo$/m);
  assert.doesNotMatch(w, /setup-node-monorepo\n {8}with:/, 'the composite is called with no inputs');
  assert.doesNotMatch(stripComments(w), /cache-write/);
  assert.doesNotMatch(stripComments(w), /actions\/cache/);
  for (const step of ['Write the shard report', 'Upload the shard report']) {
    assert.ok(w.includes(`      - name: ${step}\n        if: always()\n`), `${step} runs after a red test step too`);
  }
  assert.ok(w.includes(`uses: actions/upload-artifact@${UPLOAD_ARTIFACT_PIN} # v7.0.1`));
  assert.match(w, /uses: actions\/download-artifact@[0-9a-f]{40} # v\d+\.\d+\.\d+$/m, 'download-artifact is pinned to a commit');
});

test('the plan falls back to affected and 4 shards under depot ci run, and the summary joins every shard (#6768)', () => {
  const w = read(MONGO_SPECS);
  const plan = jobBlock(w, 'plan');
  assert.match(plan, /^ {10}MODE: \$\{\{ inputs\.mode \|\| 'affected' \}\}$/m);
  assert.match(plan, /^ {10}SHARDS: \$\{\{ inputs\.shards \|\| 4 \}\}$/m);
  assert.match(plan, /^ {10}fetch-depth: 0$/m, 'affected needs the merge base with origin/main');
  assert.match(plan, /^ {4}runs-on: depot-ubuntu-24\.04$/m);
  assert.equal(
    namedStepScript(w, 'Plan the spec files'),
    [
      'set -euo pipefail',
      'git fetch --no-tags --quiet origin +refs/heads/main:refs/remotes/origin/main',
      'node scripts/ci/mongo-specs.mjs plan --mode "$MODE" --shards "$SHARDS" --base origin/main',
    ].join('\n'),
  );
  assert.match(plan, /^ {6}finished_at: \$\{\{ steps\.plan\.outputs\.finished_at \}\}$/m, 'the planner writes when the plan job ends');
  const summary = jobBlock(w, 'summary');
  assert.match(summary, /^ {4}needs: \[plan, shard\]$/m);
  assert.match(summary, /^ {4}if: always\(\)$/m, 'the summary reports a red or skipped shard too');
  assert.match(summary, /^ {4}runs-on: depot-ubuntu-24\.04$/m);
  assert.match(summary, /^ {10}PLAN_RESULT: \$\{\{ needs\.plan\.result \}\}$/m);
  assert.match(summary, /^ {10}PLAN_FINISHED_AT: \$\{\{ needs\.plan\.outputs\.finished_at \}\}$/m);
  assert.match(
    summary,
    /^ {4}steps:\n {6}- name: Note the start time\n {8}run: echo "SUMMARY_STARTED_AT=\$\(date \+%s\)" >> "\$GITHUB_ENV"$/m,
    'the summary job notes its start first, so its time counts from its first step',
  );
  assert.equal(
    namedStepScript(w, 'Join the shard reports'),
    [
      'set -euo pipefail',
      'node scripts/ci/mongo-specs.mjs summary --dir "$RUNNER_TEMP/mongo-specs-shards" \\',
      '  --shards "$SHARDS" --started-at "$STARTED_AT" --plan-result "$PLAN_RESULT" \\',
      '  --plan-finished-at "$PLAN_FINISHED_AT" --summary-started-at "$SUMMARY_STARTED_AT" \\',
      '  --out "$RUNNER_TEMP/mongo-specs-summary.json"',
    ].join('\n'),
  );
});

test('mongo-specs plan minutes: one multiplier table, a runner for each job as the workflow runs it, and Depot as the source (#6768)', () => {
  const w = read(MONGO_SPECS);
  for (const [job, runner] of Object.entries(JOB_RUNNERS)) {
    assert.match(jobBlock(w, job), new RegExp(`^ {4}runs-on: ${escapeRegExp(runner)}$`, 'm'), `${job} runs on ${runner}`);
    assert.ok(runner in PLAN_MINUTE_MULTIPLIERS, `${runner} has a plan-minute multiplier`);
  }
  assert.deepEqual(
    [...stripComments(w).matchAll(/^ {4}runs-on: (\S+)$/gm)].map((match) => match[1]).sort(),
    ['depot-ubuntu-24.04', 'depot-ubuntu-24.04', 'depot-ubuntu-24.04-8'],
    'every job of the workflow is in JOB_RUNNERS',
  );
  assert.deepEqual(PLAN_MINUTE_MULTIPLIERS, { 'depot-ubuntu-24.04': 1, 'depot-ubuntu-24.04-8': 4 });
  const planner = read('scripts/ci/mongo-specs.mjs');
  assert.match(planner, /https:\/\/depot\.dev\/docs\/ci\/overview[^/]*\*\/\nexport const PLAN_MINUTE_MULTIPLIERS = /, 'the table names its source');
  assert.equal((planner.match(/"depot-ubuntu-24\.04-8": 4/g) ?? []).length, 1, 'the multipliers live in one table');
});

test('mongo-specs plan minutes on the four Depot trials: within 10% of Depot, always below it (#6768)', () => {
  // Built from the trials' saved reports (~/.cache/gogocash-6768-db/run-*/ shard
  // reports, `seconds` measured in each shard job) and job logs (`depot ci logs
  // <run> --job plan|summary --timestamps`: the plan from its first step to its
  // last output line, the summary from its first step to its join step), next to
  // Depot's own plan minutes (`depot ci metrics --run <id>`, each job attempt's
  // start to finish at 1x or 4x).
  const trials = [
    { run: 'rrb1vlb8hq', plan: 10, summary: 9, shards: [107, 122, 121, 161], depot: 35.41, minutes: 34.38 },
    { run: 's29l9971c7', plan: 11, summary: 9, shards: [60, 57, 58, 44], depot: 15.89, minutes: 14.93 },
    { run: '91lf4rkgxc', plan: 11, summary: 9, shards: [112, 82, 54, 58], depot: 21.68, minutes: 20.73 },
    { run: '9t8vflztmz', plan: 11, summary: 9, shards: [111, 54, 54, 57], depot: 19.77, minutes: 18.73 },
  ];
  for (const trial of trials) {
    const startedAt = 1_000_000;
    const finishedAt = 1_000_600;
    const joined = joinShards({
      reports: trial.shards.map((seconds, index) => ({ shard: index + 1, seconds, suites: [], missing: [], problems: [], outcome: 'success' })),
      expectedShards: trial.shards.length,
      planResult: 'success',
      startedAt,
      finishedAt,
      planFinishedAt: startedAt + trial.plan,
      summaryStartedAt: finishedAt - trial.summary,
    });
    assert.equal(joined.planMinutes, trial.minutes, trial.run);
    assert.equal(joined.weightedSeconds, trial.plan + trial.summary + 4 * trial.shards.reduce((a, b) => a + b, 0), trial.run);
    const gap = (trial.depot - joined.planMinutes) / trial.depot;
    assert.ok(gap > 0 && gap < 0.1, `${trial.run}: ${joined.planMinutes} against Depot's ${trial.depot} (${(gap * 100).toFixed(1)}% below)`);
  }
});

// Runs a workflow step's own script under bash -e, as Depot does, from the repo root.
const runMongoSpecsStep = (stepName, env) =>
  spawnSync('bash', ['-e', '-c', namedStepScript(read(MONGO_SPECS), stepName)], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, ...env },
  });

test('the shard report and summary steps turn jest reports into the joined result (#6768)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mongo-specs-steps-'));
  try {
    const reports = join(dir, 'reports');
    mkdirSync(reports);
    const api = resolve(repoRoot, 'apps/api');
    writeFileSync(
      join(reports, 'jest-report.json'),
      JSON.stringify({
        testResults: [
          {
            name: join(api, 'src/one/one.mongo.spec.ts'),
            // jest 30's --json shape: startTime and endTime, no perfStats.
            status: 'focused',
            startTime: 1000,
            endTime: 3500,
            assertionResults: [{ status: 'passed' }, { status: 'passed' }, { status: 'pending' }],
          },
          {
            name: join(api, 'src/two/two.mongo.spec.ts'),
            status: 'failed',
            startTime: 1000,
            endTime: 2000,
            assertionResults: [{ status: 'passed' }, { status: 'failed' }],
          },
        ],
      }),
    );
    const summaryFile = join(dir, 'summary.md');
    const shardRun = runMongoSpecsStep('Write the shard report', {
      SPEC_FILES: 'src/one/one.mongo.spec.ts src/two/two.mongo.spec.ts test/three.e2e-spec.ts',
      SHARD: '2',
      TOTAL: '3',
      OUTCOME: 'failure',
      MONGO_TEST_REPORT_DIR: reports,
      SHARD_STARTED_AT: String(Math.floor(Date.now() / 1000) - 90),
      RUNNER_TEMP: dir,
      GITHUB_STEP_SUMMARY: summaryFile,
    });
    assert.equal(shardRun.status, 0, shardRun.stderr);
    const report = JSON.parse(readFileSync(join(dir, 'mongo-specs-shard-2.json'), 'utf8'));
    assert.deepEqual(report.suites, [
      { suite: 'src/one/one.mongo.spec.ts', passed: 2, failed: 0, skipped: 1, durationMs: 2500, status: 'passed' },
      { suite: 'src/two/two.mongo.spec.ts', passed: 1, failed: 1, skipped: 0, durationMs: 1000, status: 'failed' },
    ]);
    assert.deepEqual(report.missing, ['test/three.e2e-spec.ts'], 'a spec no report lists is named');
    assert.equal(report.outcome, 'failure');
    assert.ok(report.seconds >= 89 && report.seconds <= 120, String(report.seconds));
    assert.match(readFileSync(summaryFile, 'utf8'), /FAILED src\/two\/two\.mongo\.spec\.ts/);

    const shards = join(dir, 'mongo-specs-shards');
    mkdirSync(shards);
    writeFileSync(join(shards, 'mongo-specs-shard-2.json'), JSON.stringify(report));
    const now = Math.floor(Date.now() / 1000);
    const joinRun = runMongoSpecsStep('Join the shard reports', {
      PLAN_RESULT: 'success',
      SHARDS: '2',
      STARTED_AT: String(now - 300),
      PLAN_FINISHED_AT: String(now - 288),
      SUMMARY_STARTED_AT: String(now - 6),
      RUNNER_TEMP: dir,
      GITHUB_STEP_SUMMARY: summaryFile,
    });
    assert.equal(joinRun.status, 1, 'a failed suite, a missing spec and a missing shard fail the summary');
    const joined = JSON.parse(readFileSync(join(dir, 'mongo-specs-summary.json'), 'utf8'));
    assert.deepEqual(joined.failedSuites, ['src/two/two.mongo.spec.ts']);
    assert.deepEqual(joined.missing, ['test/three.e2e-spec.ts']);
    assert.ok(joined.problems.includes('shard 1 wrote no report'), joined.problems.join('\n'));
    assert.match(joinRun.stdout, /Total wall time: /);
    assert.match(joinRun.stdout, /Shard minutes \(runner minutes, measured inside each shard job\): /);
    assert.match(joinRun.stdout, /Slowest shard: 2, /);
    // The plan job took 12 s and the summary job about 6 s so far, both at 1x;
    // the one shard's 90 s or so is at 4x.
    assert.deepEqual(joined.jobs.map(({ job, runner, multiplier }) => [job, runner, multiplier]), [
      ['plan', 'depot-ubuntu-24.04', 1],
      ['shard 2', 'depot-ubuntu-24.04-8', 4],
      ['summary', 'depot-ubuntu-24.04', 1],
    ]);
    assert.equal(joined.jobs[0].seconds, 12);
    assert.ok(joined.jobs[2].seconds >= 6 && joined.jobs[2].seconds <= 30, String(joined.jobs[2].seconds));
    assert.equal(joined.weightedSeconds, 12 + 4 * report.seconds + joined.jobs[2].seconds);
    assert.match(
      joinRun.stdout,
      new RegExp(
        `Plan minutes, estimated: ${escapeRegExp(joined.planMinutes.toFixed(2))} \\(${12 + joined.jobs[2].seconds} s x 1 on depot-ubuntu-24\\.04 \\+ ${report.seconds} s x 4 on depot-ubuntu-24\\.04-8, over 60, to two decimals; .*\\)\\. Each job is timed from its first step to its report, .*\`depot ci metrics --run <id>\` is the billing source\\.`,
      ),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('mongo-specs plan inputs: mode is affected or full, shards a whole number from 1 to 8 (#6768)', () => {
  assert.deepEqual(parsePlanInputs({ mode: 'affected', shards: '4' }), { mode: 'affected', shards: 4 });
  assert.deepEqual(parsePlanInputs({ mode: ' full ', shards: '8' }), { mode: 'full', shards: 8 });
  for (const [mode, shards] of [['', '4'], ['Full', '4'], ['all', '4'], ['full', '0'], ['full', '9'], ['full', '1.5'], ['full', ''], ['full', '-1']]) {
    assert.throws(() => parsePlanInputs({ mode, shards }), /^Error: refused: /);
  }
});

test('mongo-specs moduleFolderOf: the nearest folder with a module file, below src (#6768)', () => {
  const modules = new Set(['src/admin', 'src/admin/roles', 'src/offer']);
  const has = (folder) => modules.has(folder);
  assert.equal(moduleFolderOf('src/admin/admin.service.ts', has), 'src/admin');
  assert.equal(moduleFolderOf('src/admin/banners/x.port.ts', has), 'src/admin', 'a folder with no module file belongs to the module above it');
  assert.equal(moduleFolderOf('src/admin/roles/role.ts', has), 'src/admin/roles', 'a nested module is its own');
  assert.equal(moduleFolderOf('src/test-support/recorded/x/01.json', has), 'src/test-support', 'no module below src: the first folder');
  assert.equal(moduleFolderOf('src/main.ts', has), 'src');
  assert.equal(moduleFolderOf('test/helpers/boot.ts', has), 'test');
  assert.equal(moduleFolderOf('package.json', has), null);
  assert.equal(moduleFolderOf('scripts/x.ts', has), null);
});

test('mongo-specs importSpecifiers: runtime imports only; import type and export type are erased (#6768)', () => {
  const source = [
    "import { A } from './a';",
    "import type { B } from './b';",
    'import {',
    '  C,',
    '  D,',
    "} from 'src/c';",
    "import { type E, F } from './ef';",
    "export * from './g';",
    "export type { H } from './h';",
    "export { I } from './i';",
    "import './side-effect';",
    "const j = require('./j');",
    "jest.mock('./k');",
    "const l = await import('./l');",
    "import mongoose from 'mongoose';",
  ].join('\n');
  assert.deepEqual(importSpecifiers(source), ['./a', 'src/c', './ef', './g', './i', 'mongoose', './side-effect', './j', './k', './l']);
  assert.deepEqual(recordingNames("dir(`${__dirname}/../test-support/recorded/offer-x`); x('test-support/recorded/offer-x/01.json');"), ['offer-x']);
  assert.deepEqual(
    recordingNames("path.join(__dirname, '..', 'test-support', 'recorded', 'daily-points', `${name}.json`); path.join(\"recorded\", \"b\");"),
    ['daily-points', 'b'],
    'the path.join segments name a folder too',
  );
});

test('mongo-specs maskNonCode: comments, strings, template text and regular expressions are blanked, and every index stays (#6768)', () => {
  const source = [
    "// useRecordedApp('in-a-comment')",
    "const a = 'it\\'s (not code)'; /* { block } */",
    'const b = `text ${call("x", `inner ${y}`)} more { text }`;',
    "const c = /[\"'`{]+\\//g.test(z) ? 1 : 2 / 3;",
    'run(a); // {',
  ].join('\n');
  const masked = maskNonCode(source);
  assert.equal(masked.length, source.length, 'every character keeps its index');
  assert.deepEqual(masked.split('\n').map((line) => line.length), source.split('\n').map((line) => line.length), 'line breaks stay');
  assert.equal(masked.split('\n')[0].trim(), '', 'a line comment is blank');
  assert.equal(masked.split('\n')[1], `const a = '${' '.repeat(16)}';${' '.repeat(16)}`, 'the string and the block comment are blank, the quotes stay');
  assert.equal(masked.split('\n')[2], `const b = \`${' '.repeat(5)}\${call(" ", \`${' '.repeat(6)}\${y}\`)}${' '.repeat(14)}\`;`, 'a ${...} inside a template stays code');
  assert.equal(masked.split('\n')[3], `const c = /${' '.repeat(9)}/g.test(z) ? 1 : 2 / 3;`, 'a regular expression is blank; a division is code');
  assert.equal(masked.split('\n')[4], 'run(a);     ');
  const braces = (text) => [...text].filter((ch) => ch === '{' || ch === '}').join('');
  assert.equal(braces(masked), '{{}}', 'only the braces of code are left: the two nested ${...}');
});

test('mongo-specs resolveImport: relative and src/ paths with the jest extensions; packages are not files (#6768)', () => {
  const files = new Set(['src/a/b.ts', 'src/a/index.ts', 'src/c/data.json', 'test/util.js']);
  const exists = (relative) => files.has(relative);
  assert.equal(resolveImport('./b', 'src/a/x.ts', exists), 'src/a/b.ts');
  assert.equal(resolveImport('../a', 'src/c/y.ts', exists), 'src/a/index.ts');
  assert.equal(resolveImport('src/c/data.json', 'test/z.e2e-spec.ts', exists), 'src/c/data.json');
  assert.equal(resolveImport('./util', 'test/z.e2e-spec.ts', exists), 'test/util.js');
  assert.equal(resolveImport('mongoose', 'src/a/x.ts', exists), null);
  assert.equal(resolveImport('./missing', 'src/a/x.ts', exists), null);
  assert.equal(resolveImport('../../../scripts/x', 'src/a/x.ts', exists), null, 'never outside apps/api');
});

// A small apps/api: two modules (a, b) with a nested module in a, a recorded
// spec that replays a recordings folder through a helper, and an e2e spec.
const writeFixtureApi = (root) => {
  const files = {
    'apps/api/src/a/a.module.ts': 'export class AModule {}\n',
    'apps/api/src/a/a.service.ts': 'export const a = 1;\n',
    'apps/api/src/a/a.mongo.spec.ts': "const uri = process.env.QA_LOCAL_MONGO_URI; it('a', () => {});\n",
    'apps/api/src/a/nested/nested.module.ts': 'export class NestedModule {}\n',
    'apps/api/src/a/nested/nested.mongo.spec.ts': "const uri = process.env.QA_LOCAL_MONGO_URI; it('n', () => {});\n",
    'apps/api/src/b/b.module.ts': 'export class BModule {}\n',
    'apps/api/src/b/b.ts': "import { a } from '../a/a.service';\nexport const b = a;\n",
    'apps/api/src/b/b.mongo.integration.spec.ts': "import { b } from './b';\nconst uri = process.env.MONGO_TEST_URI;\n",
    'apps/api/src/b/types-only.mongo.spec.ts': "import type { a } from '../a/a.service';\nconst uri = process.env.QA_LOCAL_MONGO_URI;\n",
    'apps/api/src/c/c.module.ts': 'export class CModule {}\n',
    'apps/api/src/c/c-recording.ts': 'export const dir = `${__dirname}/../test-support/recorded/c-steps`;\n',
    'apps/api/src/c/c.recorded.mongo.spec.ts': "import { dir } from './c-recording';\nconst uri = process.env.QA_LOCAL_MONGO_URI;\n",
    'apps/api/src/test-support/recorded/c-steps/01-first.json': '{}\n',
    'apps/api/src/d/d.module.ts': 'export class DModule {}\n',
    'apps/api/src/d/d.mongo.spec.ts': "it('reads no URI variable', () => {});\n",
    'apps/api/test/x.e2e-spec.ts': "import { b } from '../src/b/b';\nconst uri = process.env.MONGO_URI;\n",
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return join(root, 'apps/api');
};

test('mongo-specs full is exactly what test:mongo runs with no paths (#6768)', () => {
  const root = mkdtempSync(join(tmpdir(), 'mongo-specs-full-'));
  try {
    const api = writeFixtureApi(root);
    const { unit, e2e } = findMongoSpecs(api);
    assert.deepEqual(fullSpecs(api), [...unit, ...e2e]);
    assert.ok(!fullSpecs(api).includes('src/d/d.mongo.spec.ts'), 'a spec that reads no URI variable is not run');
    const plan = buildPlan({ apiDir: api, mode: 'full', shards: 4, changed: { files: [] } });
    assert.equal(plan.selected.length, 6);
    assert.equal(plan.shards.length, 4);
    assert.deepEqual(plan.shards.flatMap((shard) => shard.files).sort(), [...unit, ...e2e].sort(), 'every spec in exactly one shard');
    assert.deepEqual(plan.matrix.include.map((leg) => leg.total), [4, 4, 4, 4]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('mongo-specs affected: the module folder, the files that depend on a change, and the recordings it replays (#6768)', () => {
  const root = mkdtempSync(join(tmpdir(), 'mongo-specs-affected-'));
  try {
    const api = writeFixtureApi(root);
    const specs = fullSpecs(api);
    const graph = apiGraph(api);
    const hasModuleFile = moduleFileLookup(api);
    const pick = (changed) => selectAffected({ specs, changed, graph, hasModuleFile }).selected.map(({ spec }) => spec);
    assert.deepEqual(pick(['src/a/a.service.ts']), [
      'src/a/a.mongo.spec.ts',
      'src/b/b.mongo.integration.spec.ts',
      'test/x.e2e-spec.ts',
    ], 'the module folder, then every spec that reaches the file through imports; not the nested module, not an import type');
    assert.deepEqual(pick(['src/a/nested/nested.module.ts']), ['src/a/nested/nested.mongo.spec.ts']);
    assert.deepEqual(
      pick(['src/test-support/recorded/c-steps/01-first.json']),
      ['src/c/c.recorded.mongo.spec.ts'],
      'a changed recording selects the spec that replays it through a helper',
    );
    assert.deepEqual(pick(['src/b/b.mongo.integration.spec.ts']), [
      'src/b/b.mongo.integration.spec.ts',
      'src/b/types-only.mongo.spec.ts',
    ]);
    assert.deepEqual(pick([]), []);
    // Another app and docs select nothing, and the matrix keeps one skipped leg.
    const plan = buildPlan({ apiDir: api, mode: 'affected', shards: 4, changed: { files: ['apps/app/package.json', 'apps/app/src/x.ts', 'docs/notes.md'] } });
    assert.equal(plan.selected.length, 0);
    assert.deepEqual(plan.fullList, []);
    assert.deepEqual(plan.matrix, { include: [{ shard: 0, total: 0, count: 0, files: '' }] });
    // The runner and the lockfile take the full list, with the reason.
    const full = buildPlan({ apiDir: api, mode: 'affected', shards: 4, changed: { files: ['package-lock.json', 'scripts/mongo-test-replset.mjs'] } });
    assert.deepEqual(full.selected.map(({ spec }) => spec), specs);
    assert.deepEqual(full.fullList, [
      { file: 'package-lock.json', reason: 'the root package-lock.json, which decides what npm ci installs' },
      { file: 'scripts/mongo-test-replset.mjs', reason: 'the runner, the planner or the workflow' },
    ]);
    assert.deepEqual(full.selected[0].reasons, ['full list: package-lock.json changed (and 1 more)']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A small apps/api whose recordings are reached the ways the real ones are:
// useRecordedApp joins a bare name to RECORDINGS_ROOT (recorded-response.ts),
// useAdminSlice passes its first parameter on to it (admin-slice.ts), a spec
// declares a wrapper of its own (customer-billing's recordedBillingApp), a
// spec passes a constant, a spec builds the path from path.join segments, and
// a service names a folder in a comment only. `orphan` is a folder no file
// names. Each recording's size is distinct, for the shard weights.
const writeRecordingsFixtureApi = (root) => {
  // `{"pad":""}` and its line break are 11 bytes: each file is exactly `size`.
  const pad = (letter, size) => `${JSON.stringify({ pad: letter.repeat(size - 11) })}\n`;
  const uriLine = 'const uri = process.env.QA_LOCAL_MONGO_URI;\n';
  const files = {
    'apps/api/src/test-support/recorded-response.ts': [
      "import path from 'node:path';",
      '',
      "const RECORDINGS_ROOT = path.join(__dirname, 'recorded');",
      '',
      '/** Replays into `src/test-support/recorded/<name>/`. */',
      'export function useRecordedApp(name: string, mongoUri: string, options: object) {',
      '  const dir = path.join(RECORDINGS_ROOT, name);',
      '  return { dir, mongoUri, options };',
      '}',
      '',
      'export function recordedResponses(server: unknown, dir: string) {',
      '  return { server, dir };',
      '}',
      '',
    ].join('\n'),
    'apps/api/src/test-support/admin-slice.ts': [
      "import { useRecordedApp } from './recorded-response';",
      '',
      'export function useAdminSlice(',
      '  name: string,',
      '  mongoUri: string,',
      '  options: { module: unknown },',
      ') {',
      '  // useRecordedApp(notTheName, ...) in a comment is not a call.',
      '  const label = `slice ${name}`;',
      '  return useRecordedApp(name, mongoUri, { modules: [options.module], label });',
      '}',
      '',
    ].join('\n'),
    'apps/api/src/e/e.module.ts': 'export class EModule {}\n',
    'apps/api/src/e/e.recorded.mongo.spec.ts': [
      "import { useRecordedApp } from '../test-support/recorded-response';",
      uriLine,
      'const { dir } = useRecordedApp(',
      "  'e-steps',",
      '  uri!,',
      '  {},',
      ');',
      '',
    ].join('\n'),
    'apps/api/src/f/f.module.ts': 'export class FModule {}\n',
    'apps/api/src/f/f.recorded.mongo.spec.ts': [
      "import { useAdminSlice } from 'src/test-support/admin-slice';",
      uriLine,
      "useAdminSlice('f-steps', uri!, { module: class FSlice {} });",
      '',
    ].join('\n'),
    'apps/api/src/g/g.module.ts': 'export class GModule {}\n',
    'apps/api/src/g/g.recorded.mongo.spec.ts': [
      "import { useRecordedApp } from '../test-support/recorded-response';",
      uriLine,
      'function recordedGApp(name: string, env: Record<string, string>) {',
      '  const app = useRecordedApp(name, uri!, { env });',
      '  return app;',
      '}',
      '',
      "describe('g', () => {",
      "  recordedGApp('g-on', {});",
      "  recordedGApp('g-off', {});",
      '});',
      '',
    ].join('\n'),
    'apps/api/src/h/h.module.ts': 'export class HModule {}\n',
    'apps/api/src/h/h.recorded.mongo.spec.ts': [
      "import { useRecordedApp } from '../test-support/recorded-response';",
      uriLine,
      "const NAME = 'h-steps';",
      'useRecordedApp(NAME, uri!, {});',
      '',
    ].join('\n'),
    'apps/api/src/k/k.module.ts': 'export class KModule {}\n',
    'apps/api/src/k/k.recorded.mongo.spec.ts': [
      "import path from 'node:path';",
      "import { recordedResponses } from '../test-support/recorded-response';",
      uriLine,
      "recordedResponses(null, path.join(__dirname, '..', 'test-support', 'recorded', 'k-steps'));",
      '',
    ].join('\n'),
    'apps/api/src/m/m.module.ts': 'export class MModule {}\n',
    'apps/api/src/m/m.service.ts': '/** The recordings in `test-support/recorded/e-steps` pin this service. */\nexport const m = 1;\n',
    'apps/api/src/m/m.mongo.spec.ts': `import { m } from './m.service';\n${uriLine}`,
    // n names its folder two imports away: spec -> n-recording -> n-steps-dir.
    'apps/api/src/n/n.module.ts': 'export class NModule {}\n',
    'apps/api/src/n/n-steps-dir.ts': "import path from 'node:path';\nexport const DIR = path.join(__dirname, '../test-support/recorded/n-steps');\n",
    'apps/api/src/n/n-recording.ts': "export { DIR } from './n-steps-dir';\n",
    'apps/api/src/n/n.recorded.mongo.spec.ts': `import { DIR } from './n-recording';\n${uriLine}`,
    'apps/api/src/test-support/recorded/e-steps/01-first.json': pad('e', 1000),
    'apps/api/src/test-support/recorded/f-steps/01-first.json': pad('f', 2000),
    'apps/api/src/test-support/recorded/g-on/01-first.json': pad('o', 3000),
    'apps/api/src/test-support/recorded/g-off/01-first.json': pad('x', 4000),
    'apps/api/src/test-support/recorded/h-steps/01-first.json': pad('h', 5000),
    'apps/api/src/test-support/recorded/k-steps/nested/01-first.json': pad('k', 6000),
    'apps/api/src/test-support/recorded/n-steps/01-first.json': pad('n', 8000),
    'apps/api/src/test-support/recorded/orphan/01-first.json': pad('z', 7000),
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return join(root, 'apps/api');
};

test('mongo-specs recordings: a folder named by a bare name to useRecordedApp, or to a helper that passes it on, selects its spec (#6768)', () => {
  const root = mkdtempSync(join(tmpdir(), 'mongo-specs-recordings-'));
  try {
    const api = writeRecordingsFixtureApi(root);
    const specs = fullSpecs(api);
    const graph = apiGraph(api);
    const hasModuleFile = moduleFileLookup(api);
    const select = (file) => selectAffected({ specs, changed: [file], graph, hasModuleFile });
    const reasonsOf = (file) => Object.fromEntries(select(file).selected.map(({ spec, reasons }) => [spec, reasons]));
    assert.deepEqual([...graph.helpers.keys()].sort(), ['recordedGApp', 'useAdminSlice', 'useRecordedApp'], 'each function that passes its first parameter on is a helper');
    assert.deepEqual([...(graph.dependents.get('src/test-support/recorded/') ?? [])], ['src/h/h.recorded.mongo.spec.ts'], 'only the constant names every folder: a forwarding does not');
    const every = (file) => [`names every recordings folder (${file})`];
    const e = 'src/test-support/recorded/e-steps/01-first.json';
    assert.deepEqual(reasonsOf(e), {
      'src/e/e.recorded.mongo.spec.ts': [`recordings folder e-steps (${e})`],
      'src/h/h.recorded.mongo.spec.ts': every(e),
    }, "useRecordedApp('e-steps') over three lines; a comment that names the folder (m.service.ts) does not count");
    const f = 'src/test-support/recorded/f-steps/01-first.json';
    assert.deepEqual(reasonsOf(f), { 'src/f/f.recorded.mongo.spec.ts': [`recordings folder f-steps (${f})`], 'src/h/h.recorded.mongo.spec.ts': every(f) });
    for (const name of ['g-on', 'g-off']) {
      const g = `src/test-support/recorded/${name}/01-first.json`;
      assert.deepEqual(reasonsOf(g), { 'src/g/g.recorded.mongo.spec.ts': [`recordings folder ${name} (${g})`], 'src/h/h.recorded.mongo.spec.ts': every(g) }, name);
    }
    const k = 'src/test-support/recorded/k-steps/nested/01-first.json';
    assert.deepEqual(reasonsOf(k), { 'src/k/k.recorded.mongo.spec.ts': [`recordings folder k-steps (${k})`], 'src/h/h.recorded.mongo.spec.ts': every(k) }, "the path.join segments 'recorded', 'k-steps'");
    const n = 'src/test-support/recorded/n-steps/01-first.json';
    assert.deepEqual(reasonsOf(n), { 'src/h/h.recorded.mongo.spec.ts': every(n), 'src/n/n.recorded.mongo.spec.ts': [`recordings folder n-steps (${n})`] }, 'a folder named two imports away');
    // A file directly in the recordings root is in no folder: its own dependents only.
    assert.deepEqual(select('src/test-support/recorded/loose.ts').selected, []);
    assert.deepEqual(select(e).notes, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('mongo-specs recordings: a folder no spec names selects every spec that calls a recording helper, and the plan says so (#6768)', () => {
  const root = mkdtempSync(join(tmpdir(), 'mongo-specs-orphan-'));
  try {
    const api = writeRecordingsFixtureApi(root);
    const orphan = 'apps/api/src/test-support/recorded/orphan/01-first.json';
    const plan = buildPlan({ apiDir: api, mode: 'affected', shards: 2, changed: { files: [orphan, 'apps/api/src/test-support/recorded/orphan/02-gone.json'] } });
    assert.deepEqual(plan.selected.map(({ spec }) => spec), [
      'src/e/e.recorded.mongo.spec.ts',
      'src/f/f.recorded.mongo.spec.ts',
      'src/g/g.recorded.mongo.spec.ts',
      'src/h/h.recorded.mongo.spec.ts',
      'src/k/k.recorded.mongo.spec.ts',
      'src/n/n.recorded.mongo.spec.ts',
    ], 'every spec that reaches a recording reader or names a folder; not m, which calls no helper');
    assert.ok(plan.selected[0].reasons.includes(`calls a recording helper; no spec names recordings folder orphan (${orphan.slice('apps/api/'.length)})`), plan.selected[0].reasons.join('; '));
    assert.deepEqual(plan.notes, ['No spec names recordings folder orphan, so every spec that calls a recording helper is selected (6).'], 'one note for the folder, however many of its files changed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The forms the fix round 1 review built against the first fix: a typed arrow
// helper, an alias, a path that ends in recorded, a helper whose name is
// bound again inside it, a helper that changes its name, and a folder named
// only through a constant and a root from another file. Each binds `shared`
// (or `th`), which another spec also names, so no fallback can hide a miss.
const writeTrickyRecordingsFixtureApi = (root) => {
  const uriLine = 'const uri = process.env.QA_LOCAL_MONGO_URI!;\n';
  const files = {
    'apps/api/src/test-support/recorded-response.ts': [
      "import path from 'node:path';",
      "const RECORDINGS_ROOT = path.join(__dirname, 'recorded');",
      'export function useRecordedApp(name: string, mongoUri: string, options: object) {',
      '  return { dir: path.join(RECORDINGS_ROOT, name), mongoUri, options };',
      '}',
      'export function recordedResponses(server: unknown, dir: string) {',
      '  return { server, dir };',
      '}',
      '',
    ].join('\n'),
    'apps/api/src/a/a.module.ts': 'export class AModule {}\n',
    'apps/api/src/a/a.recorded.mongo.spec.ts': `import { useRecordedApp } from '../test-support/recorded-response';\n${uriLine}useRecordedApp('shared', uri, {});\nuseRecordedApp('th', uri, {});\nuseRecordedApp('shared-v2', uri, {});\nuseRecordedApp('market-th', uri, {});\n`,
    // The root joined with a name that is not a string: a loop's template, and
    // a constant from a file that uses no recordings.
    'apps/api/src/loop/loop.module.ts': 'export class LoopModule {}\n',
    'apps/api/src/loop/loop.recorded.mongo.spec.ts': [
      "import path from 'node:path';",
      "import { recordedResponses } from '../test-support/recorded-response';",
      uriLine,
      "for (const m of ['th']) recordedResponses(null, path.join(__dirname, '../test-support/recorded', `market-${m}`));",
      '',
    ].join('\n'),
    'apps/api/src/imported/imported.module.ts': 'export class ImportedModule {}\n',
    'apps/api/src/imported/names.ts': "export const FOLDER = 'market-th';\n",
    'apps/api/src/imported/imported.recorded.mongo.spec.ts': [
      "import path from 'node:path';",
      "import { recordedResponses } from '../test-support/recorded-response';",
      "import { FOLDER } from './names';",
      uriLine,
      "recordedResponses(null, path.join(__dirname, '../test-support/recorded', FOLDER));",
      '',
    ].join('\n'),
    // The root concatenated with a name from a file that uses no recordings.
    'apps/api/src/concat/concat.module.ts': 'export class ConcatModule {}\n',
    'apps/api/src/concat/names2.ts': "export const LATER = 'market-th';\n",
    'apps/api/src/concat/concat.recorded.mongo.spec.ts': [
      "import path from 'node:path';",
      "import { recordedResponses } from '../test-support/recorded-response';",
      "import { LATER } from './names2';",
      uriLine,
      "recordedResponses(null, path.join(__dirname, '../test-support/recorded/' + LATER));",
      '',
    ].join('\n'),
    // A parameter list whose type holds `=>` before the parameter that binds
    // `name` again: the forwarding passes the inner `name`.
    'apps/api/src/callback/callback.module.ts': 'export class CallbackModule {}\n',
    'apps/api/src/callback/callback.ts': [
      "import { useRecordedApp } from '../test-support/recorded-response';",
      "const withCallback = <T,>(fn: (cb: (x: number) => void, name: string) => T) => fn(() => undefined, 'inner');",
      'export function useCallbackApp(name: string, uri: string) {',
      '  return withCallback((cb: (x: number) => void, name: string) => useRecordedApp(name, uri, {}));',
      '}',
      '',
    ].join('\n'),
    'apps/api/src/callback/callback.recorded.mongo.spec.ts': `import { useCallbackApp } from './callback';\n${uriLine}useCallbackApp('shared', uri);\n`,
    'apps/api/src/kit/kit.module.ts': 'export class KitModule {}\n',
    'apps/api/src/kit/kit.ts': [
      "import { useRecordedApp } from '../test-support/recorded-response';",
      'export const useKitApp: (name: string, uri: string) => object = (name, uri) => useRecordedApp(name, uri, {});',
      '',
    ].join('\n'),
    'apps/api/src/kit/kit.recorded.mongo.spec.ts': `import { useKitApp } from './kit';\n${uriLine}useKitApp('shared', uri);\n`,
    'apps/api/src/alias/alias.module.ts': 'export class AliasModule {}\n',
    'apps/api/src/alias/alias.recorded.mongo.spec.ts': `import { useRecordedApp as boot } from '../test-support/recorded-response';\n${uriLine}boot('shared', uri, {});\n`,
    'apps/api/src/joined/joined.module.ts': 'export class JoinedModule {}\n',
    'apps/api/src/joined/joined.recorded.mongo.spec.ts': [
      "import path from 'node:path';",
      "import { recordedResponses } from '../test-support/recorded-response';",
      uriLine,
      "recordedResponses(null, path.join(__dirname, '../test-support/recorded', 'shared'));",
      '',
    ].join('\n'),
    'apps/api/src/markets/markets.module.ts': 'export class MarketsModule {}\n',
    'apps/api/src/markets/market-list.ts': "export const MARKETS = ['th', 'vn'];\n",
    'apps/api/src/markets/markets.ts': [
      "import { useRecordedApp } from '../test-support/recorded-response';",
      "import { MARKETS } from './market-list';",
      'export function useMarketApps(name: string, uri: string) {',
      '  return MARKETS.map((name) => useRecordedApp(name, uri, {}));',
      '}',
      '',
    ].join('\n'),
    'apps/api/src/markets/markets.recorded.mongo.spec.ts': `import { useMarketApps } from './markets';\n${uriLine}useMarketApps('ignored', uri);\n`,
    'apps/api/src/renamed/renamed.module.ts': 'export class RenamedModule {}\n',
    'apps/api/src/renamed/renamed.ts': [
      "import { useRecordedApp } from '../test-support/recorded-response';",
      'export function useRenamedApp(name: string, uri: string) {',
      '  name = `${name}-v2`;',
      '  return useRecordedApp(name, uri, {});',
      '}',
      '',
    ].join('\n'),
    'apps/api/src/renamed/renamed.recorded.mongo.spec.ts': `import { useRenamedApp } from './renamed';\n${uriLine}useRenamedApp('shared', uri);\n`,
    // The forwarding sits in an arrow whose parameter's type holds `name`:
    // a type binds nothing, so this is still a helper.
    'apps/api/src/typed/typed.module.ts': 'export class TypedModule {}\n',
    'apps/api/src/typed/typed.ts': [
      "import { useRecordedApp } from '../test-support/recorded-response';",
      'const run = <T,>(fn: (opts: { name: string }) => T) => fn({ name: "unused" });',
      'export function useTypedApp(name: string, uri: string) {',
      '  return run((opts: { name: string }) => useRecordedApp(name, uri, opts));',
      '}',
      '',
    ].join('\n'),
    'apps/api/src/typed/typed.recorded.mongo.spec.ts': `import { useTypedApp } from './typed';\n${uriLine}useTypedApp('shared', uri);\n`,
    'apps/api/src/computed/computed.module.ts': 'export class ComputedModule {}\n',
    'apps/api/src/computed/root.ts': "import path from 'node:path';\nexport const ROOT = path.join(__dirname, '../test-support/recorded');\n",
    'apps/api/src/computed/computed.recorded.mongo.spec.ts': [
      "import path from 'node:path';",
      "import { recordedResponses } from '../test-support/recorded-response';",
      "import { ROOT } from './root';",
      uriLine,
      "const FOLDER = 'shared';",
      'recordedResponses(null, path.join(ROOT, FOLDER));',
      '',
    ].join('\n'),
    'apps/api/src/test-support/recorded/shared/01-first.json': '{}\n',
    'apps/api/src/test-support/recorded/shared-v2/01-first.json': '{}\n',
    'apps/api/src/test-support/recorded/th/01-first.json': '{}\n',
    'apps/api/src/test-support/recorded/market-th/01-first.json': '{}\n',
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return join(root, 'apps/api');
};

test('mongo-specs recordings: the review forms are named precisely, or name every folder, or are mentioned; none is dropped (#6768)', () => {
  const root = mkdtempSync(join(tmpdir(), 'mongo-specs-tricky-'));
  try {
    const api = writeTrickyRecordingsFixtureApi(root);
    const specs = fullSpecs(api);
    const graph = apiGraph(api);
    const hasModuleFile = moduleFileLookup(api);
    const reasonsOf = (file) => {
      const plan = selectAffected({ specs, changed: [file], graph, hasModuleFile });
      assert.deepEqual(plan.notes, [], file);
      return Object.fromEntries(plan.selected.map(({ spec, reasons }) => [spec, reasons]));
    };
    assert.deepEqual(
      [...graph.helpers.keys()].sort(),
      ['useKitApp', 'useRecordedApp', 'useTypedApp'],
      'the typed arrow is useKitApp, not its return type; a type that holds `name` binds nothing; a name bound again or changed makes no helper',
    );
    assert.deepEqual(
      [...(graph.dependents.get('src/test-support/recorded/') ?? [])].sort(),
      [
        'src/callback/callback.ts',
        'src/computed/root.ts',
        'src/concat/concat.recorded.mongo.spec.ts',
        'src/imported/imported.recorded.mongo.spec.ts',
        'src/loop/loop.recorded.mongo.spec.ts',
        'src/markets/markets.ts',
        'src/renamed/renamed.ts',
      ],
      'a name bound again inside the helper (after a parameter whose type holds =>), or changed, or the root without a literal folder after it (kept in a constant, joined with a variable or a template, concatenated), names every folder',
    );
    const shared = 'src/test-support/recorded/shared/01-first.json';
    const precise = [`recordings folder shared (${shared})`];
    const every = [`names every recordings folder (${shared})`];
    const mentioned = [`mentions recordings folder shared (${shared})`];
    assert.deepEqual(reasonsOf(shared), {
      'src/a/a.recorded.mongo.spec.ts': precise,
      'src/alias/alias.recorded.mongo.spec.ts': precise,
      'src/callback/callback.recorded.mongo.spec.ts': [...every, ...mentioned],
      'src/computed/computed.recorded.mongo.spec.ts': [...every, ...mentioned],
      'src/concat/concat.recorded.mongo.spec.ts': every,
      'src/imported/imported.recorded.mongo.spec.ts': every,
      'src/joined/joined.recorded.mongo.spec.ts': precise,
      'src/kit/kit.recorded.mongo.spec.ts': precise,
      'src/loop/loop.recorded.mongo.spec.ts': every,
      'src/markets/markets.recorded.mongo.spec.ts': every,
      'src/renamed/renamed.recorded.mongo.spec.ts': [...every, ...mentioned],
      'src/typed/typed.recorded.mongo.spec.ts': precise,
    });
    const th = 'src/test-support/recorded/th/01-first.json';
    assert.deepEqual(Object.keys(reasonsOf(th)), [
      'src/a/a.recorded.mongo.spec.ts',
      'src/callback/callback.recorded.mongo.spec.ts',
      'src/computed/computed.recorded.mongo.spec.ts',
      'src/concat/concat.recorded.mongo.spec.ts',
      'src/imported/imported.recorded.mongo.spec.ts',
      'src/loop/loop.recorded.mongo.spec.ts',
      'src/markets/markets.recorded.mongo.spec.ts',
      'src/renamed/renamed.recorded.mongo.spec.ts',
    ], "the markets helper's own `name` is bound again by its arrow, so it names every folder, `th` included");
    const marketTh = 'src/test-support/recorded/market-th/01-first.json';
    const forMarketTh = reasonsOf(marketTh);
    assert.deepEqual(forMarketTh['src/a/a.recorded.mongo.spec.ts'], [`recordings folder market-th (${marketTh})`]);
    for (const spec of ['src/loop/loop.recorded.mongo.spec.ts', 'src/imported/imported.recorded.mongo.spec.ts']) {
      assert.deepEqual(forMarketTh[spec], [`names every recordings folder (${marketTh})`], `${spec}: the root joined with a computed name`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A small apps/api whose recordings are reached through a helper that boots
// its own app and joins its first parameter onto the recordings root itself,
// as useIdentityApp does (src/admin/testing/admin-identity-recording.ts),
// instead of calling useRecordedApp. useWrappedIdentity passes its name on to
// it. The others look like it and are not: a parameter assigned before the
// join, the join of a second parameter, of a name after another segment, onto
// a root whose last segment is not `recorded`, onto a constant, and a join
// that a comment only describes. Each spec calls its helper with the literal
// name of a folder that holds one recording, so the folder's own binding is
// the only way a changed recording can select the spec by that folder.
const writeRootJoinFixtureApi = (root) => {
  // `{"pad":""}` and its line break are 11 bytes: each file is exactly `size`.
  const pad = (letter, size) => `${JSON.stringify({ pad: letter.repeat(size - 11) })}\n`;
  const uriLine = 'const uri = process.env.QA_LOCAL_MONGO_URI!;\n';
  const joinRoot = (...tail) => `path.join(__dirname, '../../test-support/recorded'${tail.map((part) => `, ${part}`).join('')})`;
  const helper = (file, name, params, body) => [
    `apps/api/src/admin/testing/${file}.ts`,
    ["import path from 'node:path';", '', `export function ${name}(${params}) {`, ...body.map((line) => `  ${line}`), '}', ''].join('\n'),
  ];
  const spec = (folder, file, call, imports) => [
    `apps/api/src/admin/${folder}/${folder}.recorded.mongo.spec.ts`,
    `import { ${imports} } from '../testing/${file}';\n${uriLine}${call}\n`,
  ];
  const recording = (folder, size) => [`apps/api/src/test-support/recorded/${folder}/01-first.json`, pad(folder[0], size)];
  const files = Object.fromEntries([
    [
      'apps/api/src/admin/testing/identity-app.ts',
      [
        "import path from 'node:path';",
        '',
        'const ANSWERS_ONLY_ROOT = process.env.RECORDED_ANSWERS_ONLY_ROOT;',
        '',
        'export function useIdentityApp(name: string, mongoUri: string, options: object) {',
        '  const dir = ANSWERS_ONLY_ROOT',
        '    ? path.join(ANSWERS_ONLY_ROOT, name)',
        `    : ${joinRoot('name')};`,
        '  return { dir, mongoUri, options };',
        '}',
        '',
      ].join('\n'),
    ],
    [
      'apps/api/src/admin/testing/identity-kit.ts',
      [
        "import { useIdentityApp } from './identity-app';",
        '',
        'export function useWrappedIdentity(name: string, uri: string) {',
        '  return useIdentityApp(name, uri, { wrapped: true });',
        '}',
        '',
      ].join('\n'),
    ],
    helper('rebound-app', 'useReboundApp', 'name: string', ['name = `${name}-v2`;', `return ${joinRoot('name')};`]),
    helper('second-app', 'useSecondApp', 'label: string, name: string', [`return { label, dir: ${joinRoot('name')} };`]),
    helper('nested-app', 'useNestedApp', 'name: string', [`return ${joinRoot("'nested'", 'name')};`]),
    helper('lookalike-app', 'useLookalikeApp', 'name: string', ["return path.join(__dirname, '../../test-support/not-recorded', name);"]),
    [
      'apps/api/src/admin/testing/constant-app.ts',
      ["import path from 'node:path';", '', `const ROOT = ${joinRoot()};`, '', 'export function useConstantApp(name: string) {', '  return path.join(ROOT, name);', '}', ''].join('\n'),
    ],
    helper('commented-app', 'useCommentedApp', 'name: string', [`// The folder is ${joinRoot('name')} elsewhere.`, 'return { name };']),
    // The root and the name are arguments of a nested call, not of the join.
    helper('call-app', 'useCallApp', 'name: string', ["return path.join(wrap(base, '../../test-support/recorded', name, 'tail'));"]),
    // Double quotes with a slash after the root, and a template with `resolve`.
    helper('quoted-app', 'useQuotedApp', 'name: string', ['return path.join(__dirname, "../../test-support/recorded/", name);']),
    helper('ticked-app', 'useTickedApp', 'name: string', ['return path.resolve(__dirname, `../../test-support/recorded`, name);']),
    spec('session', 'identity-app', "useIdentityApp('id-session', uri, {});", 'useIdentityApp'),
    spec('lockout', 'identity-app', "const app = useIdentityApp(\n  'id-lockout',\n  uri,\n  {},\n);", 'useIdentityApp'),
    spec('alias', 'identity-app', "boot('id-alias', uri, {});", 'useIdentityApp as boot'),
    spec('wrapped', 'identity-kit', "useWrappedIdentity('id-wrapped', uri);", 'useWrappedIdentity'),
    spec('quoted', 'quoted-app', "useQuotedApp('id-quoted');", 'useQuotedApp'),
    spec('ticked', 'ticked-app', "useTickedApp('id-ticked');", 'useTickedApp'),
    spec('rebound', 'rebound-app', "useReboundApp('id-rebound');", 'useReboundApp'),
    spec('second', 'second-app', "useSecondApp('id-second', 'elsewhere');", 'useSecondApp'),
    spec('nested', 'nested-app', "useNestedApp('id-nested');", 'useNestedApp'),
    spec('lookalike', 'lookalike-app', "useLookalikeApp('id-lookalike');", 'useLookalikeApp'),
    spec('constant', 'constant-app', "useConstantApp('id-constant');", 'useConstantApp'),
    spec('commented', 'commented-app', "useCommentedApp('id-commented');", 'useCommentedApp'),
    spec('call', 'call-app', "useCallApp('id-call');", 'useCallApp'),
    recording('id-session', 1000),
    recording('id-lockout', 2000),
    recording('id-alias', 3000),
    recording('id-wrapped', 4000),
    recording('id-quoted', 5000),
    recording('id-ticked', 6000),
    ...['id-rebound', 'id-second', 'id-nested', 'id-lookalike', 'id-constant', 'id-commented', 'id-call'].map((folder) => recording(folder, 500)),
  ]);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return join(root, 'apps/api');
};

test('mongo-specs recordings: a helper that joins its own first parameter onto the recordings root binds the folders its call sites name, as a wrapper and an alias do (#6768)', () => {
  const root = mkdtempSync(join(tmpdir(), 'mongo-specs-rootjoin-'));
  try {
    const api = writeRootJoinFixtureApi(root);
    const specs = fullSpecs(api);
    const graph = apiGraph(api);
    const hasModuleFile = moduleFileLookup(api);
    const recorded = (folder) => `src/test-support/recorded/${folder}/01-first.json`;
    const select = (folder) => selectAffected({ specs, changed: [recorded(folder)], graph, hasModuleFile });
    // The specs the folder's own binding selects: selectAffected gives a named folder this reason.
    const boundTo = (folder) => select(folder).selected.filter(({ reasons }) => reasons.includes(`recordings folder ${folder} (${recorded(folder)})`)).map(({ spec }) => spec);
    assert.deepEqual(
      [...graph.helpers.keys()].sort(),
      ['useIdentityApp', 'useQuotedApp', 'useRecordedApp', 'useTickedApp', 'useWrappedIdentity'],
      'the join of its own first parameter is a helper (with either quote, a template, a slash after the root, join or resolve), and so is a wrapper that passes its name on to it; a parameter assigned first, a second parameter, a name after another segment, a root that does not end in recorded, a constant, a comment and a nested call make none',
    );
    const bound = {
      'id-session': 'src/admin/session/session.recorded.mongo.spec.ts',
      'id-lockout': 'src/admin/lockout/lockout.recorded.mongo.spec.ts',
      'id-alias': 'src/admin/alias/alias.recorded.mongo.spec.ts',
      'id-wrapped': 'src/admin/wrapped/wrapped.recorded.mongo.spec.ts',
      'id-quoted': 'src/admin/quoted/quoted.recorded.mongo.spec.ts',
      'id-ticked': 'src/admin/ticked/ticked.recorded.mongo.spec.ts',
    };
    for (const [folder, spec] of Object.entries(bound)) {
      assert.deepEqual(boundTo(folder), [spec], `${folder}: the one spec that calls the helper with its name`);
      assert.equal(select(folder).selected.find((item) => item.spec === spec).reasons[0], `recordings folder ${folder} (${recorded(folder)})`, `${folder}: the folder's own binding is the first reason`);
      assert.deepEqual(select(folder).notes, [], `${folder}: bound, so no fallback to every spec that calls a recording helper`);
    }
    for (const folder of ['id-rebound', 'id-second', 'id-nested', 'id-lookalike', 'id-constant', 'id-commented', 'id-call']) {
      assert.deepEqual(boundTo(folder), [], `${folder}: no helper joins it onto the root, so no spec is bound to it`);
      const { notes } = select(folder);
      assert.equal(notes.length, 1, folder);
      assert.match(notes[0], new RegExp(`^No spec names recordings folder ${folder}, so every spec that calls a recording helper is selected \\(\\d+\\)\\.$`), `${folder}: it falls back, as a folder no spec names does`);
    }
    // A spec weighs its own bytes plus the folders it names by literal, so a
    // bound spec carries its recordings and a look-alike's spec does not.
    const plan = buildPlan({ apiDir: api, mode: 'full', shards: specs.length, changed: { files: [] } });
    const weightOf = Object.fromEntries(plan.shards.map((shard) => [shard.files[0], shard.weight]));
    const size = (file) => readFileSync(join(api, file)).length;
    for (const [folder, bytes] of [['id-session', 1000], ['id-lockout', 2000], ['id-alias', 3000], ['id-wrapped', 4000], ['id-quoted', 5000], ['id-ticked', 6000]]) {
      assert.equal(weightOf[bound[folder]], size(bound[folder]) + bytes, `${folder}: a bound spec weighs its folder`);
    }
    assert.equal(weightOf['src/admin/rebound/rebound.recorded.mongo.spec.ts'], size('src/admin/rebound/rebound.recorded.mongo.spec.ts'), 'a look-alike adds no weight');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// apps/api specs that load files outside it, each loaded script in a folder
// of its own: a climbing string, path segments from __dirname, a path from
// the working folder, a template's folder and a type-only import. The
// loaded script requires another and reads data beside it and elsewhere. A
// spec also reads a data file of another module by path.
const writeOutsideFixture = (root) => {
  const uriLine = 'const uri = process.env.QA_LOCAL_MONGO_URI;\n';
  const files = {
    'scripts/qa/fixture-loader.cjs': [
      "const path = require('node:path');",
      "const { readFileSync } = require('node:fs');",
      "const helper = require('./fixture-helper.cjs');",
      "const common = require('../shared/common.cjs');",
      "const plans = readFileSync(path.join(__dirname, 'qa-fixtures', 'plans.json'));",
      "const rows = readFileSync(path.join(__dirname, '..', '..', 'docs', 'seed', 'rows.json'));",
      'module.exports = { helper, common, plans, rows };',
      '',
    ].join('\n'),
    'scripts/qa/fixture-helper.cjs': 'module.exports = {};\n',
    'scripts/shared/common.cjs': 'module.exports = {};\n',
    'scripts/qa/qa-fixtures/plans.json': '{}\n',
    'scripts/qa/notes.txt': 'read by a path no rule reads\n',
    'scripts/seg/seg-helper.cjs': 'module.exports = {};\n',
    'scripts/cwd/cwd-helper.cjs': 'module.exports = {};\n',
    'scripts/fixture-types.ts': 'export type X = string;\n',
    'scripts/unrelated.mjs': 'export {};\n',
    'docs/data/plans.json': '{}\n',
    'docs/seed/rows.json': '[]\n',
    'docs/other.md': '# other\n',
    'apps/api/src/o/o.module.ts': 'export class OModule {}\n',
    'apps/api/src/o/loader.mongo.spec.ts': `import { resolve } from 'node:path';\nconst loader = require(resolve(__dirname, '../../../../scripts/qa/fixture-loader.cjs'));\n${uriLine}`,
    'apps/api/src/p/p.module.ts': 'export class PModule {}\n',
    'apps/api/src/p/data.mongo.spec.ts': `import { readFileSync } from 'node:fs';\nconst read = (name: string) => readFileSync(\`\${__dirname}/../../../../docs/data/\${name}.json\`);\n${uriLine}`,
    'apps/api/src/q/q.module.ts': 'export class QModule {}\n',
    'apps/api/src/q/types.mongo.spec.ts': `import type { X } from '../../../../scripts/fixture-types';\n${uriLine}`,
    'apps/api/src/seg/seg.module.ts': 'export class SegModule {}\n',
    'apps/api/src/seg/seg.mongo.spec.ts': `import path from 'node:path';\nconst helper = require(path.resolve(__dirname, '..', '..', '..', '..', 'scripts', 'seg', 'seg-helper.cjs'));\n${uriLine}`,
    'apps/api/src/cwd/cwd.module.ts': 'export class CwdModule {}\n',
    'apps/api/src/cwd/cwd.mongo.spec.ts': `import { resolve } from 'node:path';\nconst helper = require(resolve('../../scripts/cwd/cwd-helper.cjs'));\n${uriLine}`,
    'apps/api/src/r/r.module.ts': 'export class RModule {}\n',
    'apps/api/src/r/fixtures/rows.json': '[]\n',
    'apps/api/src/s/s.module.ts': 'export class SModule {}\n',
    'apps/api/src/s/reader.mongo.spec.ts': `import { readFileSync } from 'node:fs';\nimport path from 'node:path';\nconst rows = readFileSync(path.join(__dirname, '..', 'r', 'fixtures', 'rows.json'));\n${uriLine}`,
    // Another module's fixtures by a computed name, a template, or as a folder.
    'apps/api/src/s/reader-computed.mongo.spec.ts': `import { readFileSync } from 'node:fs';\nimport path from 'node:path';\nconst row = (name: string) => readFileSync(path.join(__dirname, '..', 'r', 'fixtures', \`\${name}.json\`));\n${uriLine}`,
    'apps/api/src/s/reader-template.mongo.spec.ts': `import { readFileSync } from 'node:fs';\nconst row = (name: string) => readFileSync(\`\${__dirname}/../r/fixtures/\${name}.json\`);\n${uriLine}`,
    'apps/api/src/s/reader-folder.mongo.spec.ts': `import { readdirSync } from 'node:fs';\nimport path from 'node:path';\nconst rows = readdirSync(path.join(__dirname, '..', 'r', 'fixtures'));\n${uriLine}`,
    'apps/api/src/r/fixtures/other.json': '{}\n',
    // Anchors, not reads: apps/api and the repository root as a whole, a
    // runtime folder under the working folder, and a string a path call
    // holds (`'../../docs'` is apps/api/docs from __dirname, not docs/).
    'apps/api/src/anchor/anchor.module.ts': 'export class AnchorModule {}\n',
    'apps/api/src/anchor/anchor.mongo.spec.ts': `import path from 'node:path';\nconst API_DIR = path.resolve(__dirname, '../..');\nconst REPO_ROOT = path.resolve(__dirname, '../../../..');\nconst docs = path.join(__dirname, '../../docs');\nconst uploads = (configured: string) => path.join(process.cwd(), configured);\n${uriLine}`,
    // Path constants: a name bound to an anchor (or to __dirname), read from
    // later by a path call, a template or a concatenation; a constant built
    // from others; a use before the declaration; a name bound in two scopes.
    'docs/consts/join.json': '[]\n',
    'scripts/consts/helper.cjs': 'module.exports = {};\n',
    'docs/consts/tmpl/row-a.json': '{}\n',
    'docs/parts/part-a.json': '{}\n',
    'apps/api/test/fixtures/cwd-const.json': '[]\n',
    'docs/consts/concat.json': '[]\n',
    'docs/consts/chain.json': '[]\n',
    'docs/consts/outer.json': '[]\n',
    'docs/consts/later.json': '[]\n',
    'apps/api/src/consts/consts.module.ts': 'export class ConstsModule {}\n',
    'apps/api/src/consts/join.mongo.spec.ts': `import { readFileSync } from 'node:fs';\nimport { join } from 'node:path';\nconst REPO_ROOT = join(__dirname, '..', '..', '..', '..');\nconst rows = readFileSync(join(REPO_ROOT, 'docs', 'consts', 'join.json'));\n${uriLine}`,
    'apps/api/src/consts/resolve.mongo.spec.ts': `import { resolve } from 'node:path';\nconst REPO_ROOT = resolve(__dirname, '../../../..');\nconst helper = require(resolve(REPO_ROOT, 'scripts/consts/helper.cjs'));\n${uriLine}`,
    'apps/api/src/consts/api-dir.mongo.spec.ts': `import { readFileSync } from 'node:fs';\nimport { join, resolve } from 'node:path';\nconst API_DIR = resolve(__dirname, '../..');\nconst rows = readFileSync(join(API_DIR, 'src', 'r', 'fixtures', 'rows.json'));\n${uriLine}`,
    'apps/api/src/consts/template.mongo.spec.ts': `import { readFileSync } from 'node:fs';\nimport { resolve } from 'node:path';\nconst REPO_ROOT = resolve(__dirname, '../../../..');\nconst read = (name: string) => readFileSync(\`\${REPO_ROOT}/docs/consts/tmpl/row-\${name}.json\`);\n${uriLine}`,
    'apps/api/src/consts/concat.mongo.spec.ts': `import { readFileSync } from 'node:fs';\nimport { resolve } from 'node:path';\nconst REPO_ROOT = resolve(__dirname, '../../../..');\nconst rows = readFileSync(REPO_ROOT + '/docs/consts/concat.json');\nconst part = (n: string) => readFileSync(REPO_ROOT + '/docs/parts/part-' + n + '.json');\n${uriLine}`,
    'apps/api/src/consts/cwd.mongo.spec.ts': `import { readFileSync } from 'node:fs';\nimport { join } from 'node:path';\nconst CWD = process.cwd();\nconst rows = readFileSync(join(CWD, 'test', 'fixtures', 'cwd-const.json'));\n${uriLine}`,
    'apps/api/src/consts/chain.mongo.spec.ts': [
      "import { readFileSync } from 'node:fs';",
      "import path from 'node:path';",
      'const HERE = __dirname;',
      "const API = path.join(HERE, '..', '..');",
      'const ROOT = path.join(',
      '  API,',
      "  '..',",
      "  '..',",
      ');',
      "const rows = readFileSync(path.join(ROOT, 'docs', 'consts', 'chain.json'));",
      uriLine,
    ].join('\n'),
    'apps/api/src/consts/scopes.mongo.spec.ts': [
      "import { readFileSync } from 'node:fs';",
      "import { join, resolve } from 'node:path';",
      "const later = () => readFileSync(join(ROOT, 'docs', 'consts', 'later.json'));",
      "const ROOT = resolve(__dirname, '../../../..');",
      'function apiRows() {',
      "  const ROOT = resolve(__dirname, '../..');",
      "  return readFileSync(join(ROOT, 'src', 'r', 'fixtures', 'other.json'));",
      '}',
      "const outer = readFileSync(join(ROOT, 'docs', 'consts', 'outer.json'));",
      uriLine,
    ].join('\n'),
    // From the working folder with join and no __dirname, and a bare string fs
    // reads from the working folder.
    'scripts/cwdjoin/helper.cjs': 'module.exports = {};\n',
    'apps/api/src/cwdjoin/cwdjoin.module.ts': 'export class CwdJoinModule {}\n',
    'apps/api/src/cwdjoin/cwdjoin.mongo.spec.ts': `import { join } from 'node:path';\nconst helper = require(join('..', '..', 'scripts', 'cwdjoin', 'helper.cjs'));\n${uriLine}`,
    'docs/qa/rows.json': '[]\n',
    'apps/api/src/bare/bare.module.ts': 'export class BareModule {}\n',
    'apps/api/src/bare/bare.mongo.spec.ts': `import { readFileSync } from 'node:fs';\nconst rows = readFileSync('../../docs/qa/rows.json');\n${uriLine}`,
    // Aliased path functions.
    'scripts/alias/x.cjs': 'module.exports = {};\n',
    'apps/api/src/alias/alias.module.ts': 'export class AliasModule {}\n',
    'apps/api/src/alias/posix.mongo.spec.ts': `import { posix } from 'node:path';\nconst x = require(posix.join(__dirname, '..', '..', '..', '..', 'scripts', 'alias', 'x.cjs'));\n${uriLine}`,
    'scripts/alias2/y.cjs': 'module.exports = {};\n',
    'apps/api/src/alias/renamed.mongo.spec.ts': `import { join as joinPath } from 'node:path';\nconst y = require(joinPath(__dirname, '..', '..', '..', '..', 'scripts', 'alias2', 'y.cjs'));\n${uriLine}`,
    // A computed last segment: the path so far is a folder.
    'docs/more/x.json': '{}\n',
    'apps/api/src/more/more.module.ts': 'export class MoreModule {}\n',
    // docs/gone holds nothing in the tree (a change deletes it): still a folder.
    'apps/api/src/more/more.mongo.spec.ts': `import { readFileSync } from 'node:fs';\nimport path from 'node:path';\nconst read = (name: string) => readFileSync(path.join(__dirname, '..', '..', '..', '..', 'docs', 'more', name));\nconst gone = (name: string) => readFileSync(path.join(__dirname, '..', '..', '..', '..', 'docs', 'gone', name));\n${uriLine}`,
    // From the working folder (apps/api), with no climb.
    'apps/api/test/fixtures/cwd-rows.json': '[]\n',
    'apps/api/src/cwdrows/cwdrows.module.ts': 'export class CwdRowsModule {}\n',
    'apps/api/src/cwdrows/cwdrows.mongo.spec.ts': `import { readFileSync } from 'node:fs';\nimport path from 'node:path';\nconst rows = readFileSync(path.join(process.cwd(), 'test', 'fixtures', 'cwd-rows.json'));\n${uriLine}`,
    // A shell script the spec runs: it may read any file beside it.
    'scripts/sh/run.sh': '#!/bin/sh\ncat "$(dirname "$0")/data.txt"\n',
    'scripts/sh/data.txt': 'rows\n',
    'apps/api/src/sh/sh.module.ts': 'export class ShModule {}\n',
    'apps/api/src/sh/sh.mongo.spec.ts': `import { execFileSync } from 'node:child_process';\nimport { resolve } from 'node:path';\nconst out = execFileSync(resolve(__dirname, '../../../../scripts/sh/run.sh'));\n${uriLine}`,
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return join(root, 'apps/api');
};

test('mongo-specs affected: a changed file outside apps/api selects every spec that loads it by path, directly or through another file (#6768)', () => {
  const root = mkdtempSync(join(tmpdir(), 'mongo-specs-outside-'));
  try {
    const api = writeOutsideFixture(root);
    const specs = fullSpecs(api);
    const graph = apiGraph(api);
    const hasModuleFile = moduleFileLookup(api);
    const pick = (file) => selectAffected({ specs, changed: [], outside: [file], graph, hasModuleFile }).selected.map(({ spec }) => spec);
    const loader = ['src/o/loader.mongo.spec.ts'];
    assert.deepEqual(pick('scripts/qa/fixture-loader.cjs'), loader);
    assert.deepEqual(
      selectAffected({ specs, changed: [], outside: ['scripts/qa/fixture-loader.cjs'], graph, hasModuleFile }).selected[0].reasons,
      ['depends on scripts/qa/fixture-loader.cjs'],
    );
    assert.deepEqual(pick('scripts/qa/fixture-helper.cjs'), loader, 'the script it requires');
    assert.deepEqual(pick('scripts/shared/common.cjs'), loader, 'a script it requires from another folder');
    assert.deepEqual(pick('scripts/qa/qa-fixtures/plans.json'), loader, 'data the script reads beside it');
    assert.deepEqual(pick('scripts/qa/notes.txt'), loader, 'any file beside a script that runs');
    assert.deepEqual(pick('docs/seed/rows.json'), loader, "data the script reads by path segments from its folder");
    assert.deepEqual(pick('docs/data/plans.json'), ['src/p/data.mongo.spec.ts'], 'a template names the folder before its first ${...}');
    assert.deepEqual(pick('scripts/seg/seg-helper.cjs'), ['src/seg/seg.mongo.spec.ts'], 'path segments from __dirname');
    assert.deepEqual(pick('scripts/cwd/cwd-helper.cjs'), ['src/cwd/cwd.mongo.spec.ts'], 'a path from the working folder, apps/api');
    assert.deepEqual(pick('docs/more/x.json'), ['src/more/more.mongo.spec.ts'], 'a computed segment: the path before it is a folder');
    assert.deepEqual(pick('docs/gone/x.json'), ['src/more/more.mongo.spec.ts'], 'a folder the tree no longer holds');
    assert.deepEqual(pick('scripts/sh/data.txt'), ['src/sh/sh.mongo.spec.ts'], 'a file beside a shell script the spec runs');
    for (const file of ['docs/other.md', 'scripts/unrelated.mjs', 'scripts/fixture-types.ts']) {
      assert.deepEqual(pick(file), [], `${file}: not loaded (an import type is erased)`);
    }
    // Inside apps/api: a data file of another module, read by path from the
    // spec's folder or from the working folder.
    const changedApi = (file) => selectAffected({ specs, changed: [file], graph, hasModuleFile }).selected.map(({ spec }) => spec);
    assert.deepEqual(changedApi('src/r/fixtures/rows.json'), [
      'src/consts/api-dir.mongo.spec.ts',
      'src/s/reader-computed.mongo.spec.ts',
      'src/s/reader-folder.mongo.spec.ts',
      'src/s/reader-template.mongo.spec.ts',
      'src/s/reader.mongo.spec.ts',
    ], 'by its literal path (from __dirname or from a constant), a computed name, the folder, or a template');
    assert.deepEqual(changedApi('src/r/fixtures/other.json'), [
      'src/consts/scopes.mongo.spec.ts',
      'src/s/reader-computed.mongo.spec.ts',
      'src/s/reader-folder.mongo.spec.ts',
      'src/s/reader-template.mongo.spec.ts',
    ], 'a literal path names only its own file; a constant of an inner scope counts');
    // Path constants: read from the paths the name may hold.
    assert.deepEqual(pick('docs/consts/join.json'), ['src/consts/join.mongo.spec.ts'], 'join from a constant set by join(__dirname, ...)');
    assert.deepEqual(pick('scripts/consts/helper.cjs'), ['src/consts/resolve.mongo.spec.ts'], 'resolve from a constant set by resolve(__dirname, ...)');
    assert.deepEqual(pick('docs/consts/tmpl/row-a.json'), ['src/consts/template.mongo.spec.ts'], 'a template that starts with the constant; at the next ${...} the path is a folder');
    assert.deepEqual(pick('docs/consts/concat.json'), ['src/consts/concat.mongo.spec.ts'], 'the constant and a string, by +');
    assert.deepEqual(pick('docs/parts/part-a.json'), ['src/consts/concat.mongo.spec.ts'], 'at a further + the path so far is a folder');
    assert.deepEqual(
      selectAffected({ specs, changed: ['test/fixtures/cwd-const.json'], graph, hasModuleFile }).selected,
      [{ spec: 'src/consts/cwd.mongo.spec.ts', reasons: ['depends on test/fixtures/cwd-const.json'] }],
      'a constant bound to process.cwd()',
    );
    assert.deepEqual(pick('docs/consts/chain.json'), ['src/consts/chain.mongo.spec.ts'], 'a constant built from __dirname through two others');
    assert.deepEqual(pick('docs/consts/outer.json'), ['src/consts/scopes.mongo.spec.ts'], 'a name bound in two scopes keeps both paths');
    assert.deepEqual(pick('docs/consts/later.json'), ['src/consts/scopes.mongo.spec.ts'], 'a use written before the declaration');
    assert.deepEqual(
      selectAffected({ specs, changed: ['src/r/fixtures/rows.json'], graph, hasModuleFile }).selected.at(-1),
      { spec: 'src/s/reader.mongo.spec.ts', reasons: ['depends on src/r/fixtures/rows.json'] },
    );
    assert.deepEqual(pick('scripts/cwdjoin/helper.cjs'), ['src/cwdjoin/cwdjoin.mongo.spec.ts'], 'join from the working folder, no __dirname in the file');
    assert.deepEqual(pick('docs/qa/rows.json'), ['src/bare/bare.mongo.spec.ts'], 'a bare string fs reads from the working folder');
    assert.deepEqual(pick('scripts/alias/x.cjs'), ['src/alias/posix.mongo.spec.ts'], 'posix.join');
    assert.deepEqual(pick('scripts/alias2/y.cjs'), ['src/alias/renamed.mongo.spec.ts'], 'join imported as joinPath');
    assert.deepEqual(
      selectAffected({ specs, changed: ['test/fixtures/cwd-rows.json'], graph, hasModuleFile }).selected,
      [{ spec: 'src/cwdrows/cwdrows.mongo.spec.ts', reasons: ['depends on test/fixtures/cwd-rows.json'] }],
    );
    const plan = buildPlan({ apiDir: api, mode: 'affected', shards: 2, changed: { files: ['scripts/qa/fixture-helper.cjs'] } });
    assert.deepEqual(plan.selected.map(({ spec }) => spec), loader);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('mongo-specs shard weights: a spec weighs its own bytes plus every recordings folder it names by literal (#6768)', () => {
  const root = mkdtempSync(join(tmpdir(), 'mongo-specs-weights-'));
  try {
    const api = writeRecordingsFixtureApi(root);
    const specs = fullSpecs(api);
    // One shard a spec: each shard's weight is its spec's weight.
    const plan = buildPlan({ apiDir: api, mode: 'full', shards: specs.length, changed: { files: [] } });
    const weightOf = Object.fromEntries(plan.shards.map((shard) => [shard.files[0], shard.weight]));
    const size = (file) => readFileSync(join(api, file)).length;
    const folder = (name) => readdirSync(join(api, 'src/test-support/recorded', name), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .reduce((total, entry) => total + readFileSync(join(entry.parentPath, entry.name)).length, 0);
    assert.deepEqual(weightOf, {
      'src/e/e.recorded.mongo.spec.ts': size('src/e/e.recorded.mongo.spec.ts') + folder('e-steps'),
      'src/f/f.recorded.mongo.spec.ts': size('src/f/f.recorded.mongo.spec.ts') + folder('f-steps'),
      'src/g/g.recorded.mongo.spec.ts': size('src/g/g.recorded.mongo.spec.ts') + folder('g-on') + folder('g-off'),
      'src/h/h.recorded.mongo.spec.ts': size('src/h/h.recorded.mongo.spec.ts'),
      'src/k/k.recorded.mongo.spec.ts': size('src/k/k.recorded.mongo.spec.ts') + folder('k-steps'),
      'src/m/m.mongo.spec.ts': size('src/m/m.mongo.spec.ts'),
      'src/n/n.recorded.mongo.spec.ts': size('src/n/n.recorded.mongo.spec.ts') + folder('n-steps'),
    }, 'a constant name and a comment add nothing; a folder named two imports away counts');
    assert.equal(folder('k-steps'), 6000, 'a nested recording counts for its folder');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The full-list fixture: a root with workspaces, apps/api with both jest
// configs naming files each way a config can, a workspace package apps/api
// depends on (and one it depends on through it), one it does not, another
// app, and the workflow with its local action.
const writeFullListFixture = (root) => {
  const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
  const files = {
    'package.json': json({ name: 'root', workspaces: ['apps/*', 'packages/*'] }),
    'package-lock.json': json({ lockfileVersion: 3 }),
    '.npmrc': 'legacy-peer-deps=true\n',
    'docs/notes.md': '# notes\n',
    'scripts/mongo-test-replset.mjs': '// the runner\n',
    'scripts/ci/mongo-specs.mjs': '// the planner\n',
    'scripts/other.mjs': '// another script\n',
    '.depot/workflows/mongo-specs.yml': 'jobs:\n  shard:\n    steps:\n      - uses: actions/checkout@0000000000000000000000000000000000000000 # v7\n      - uses: ./.depot/actions/setup-node-monorepo\n      - uses: "./.depot/actions/quoted/"\n',
    '.depot/actions/setup-node-monorepo/action.yml': 'name: setup\n',
    '.depot/actions/quoted/action.yml': 'name: quoted\n',
    '.depot/actions/other/action.yml': 'name: other\n',
    '.depot/workflows/ci.yml': 'name: ci\n',
    'apps/api/package.json': json({
      name: 'gogocash-api',
      dependencies: { '@x/contracts': '0.1.0', mongoose: '9.0.0' },
      jest: {
        moduleFileExtensions: ['js', 'json', 'ts', 'tsx'],
        rootDir: 'src',
        setupFiles: ['<rootDir>/test-support/setup-env.ts'],
        // No extension: jest resolves it through moduleFileExtensions.
        setupFilesAfterEnv: ['<rootDir>/test-support/after-env'],
        globalSetup: '<rootDir>/test-support/global-setup.ts',
        globalTeardown: './test-support/global-teardown.ts',
        testEnvironment: '<rootDir>/test-support/environment.ts',
        testRegex: '.*\\.spec\\.ts$',
        moduleNameMapper: { '^src/(.*)$': '<rootDir>/$1', '^uuid$': '<rootDir>/test-support/uuid-stub.ts' },
        transform: { '^.+\\.ts$': ['<rootDir>/../jest-transform.cjs', {}], '^.+\\.js$': '@swc/jest' },
        coverageDirectory: '../coverage',
      },
    }),
    'apps/api/test/jest-e2e.json': json({ rootDir: '.', testEnvironment: 'node', setupFiles: ['<rootDir>/e2e-setup.ts'], moduleNameMapper: { '^src/(.*)$': '<rootDir>/../src/$1' } }),
    'apps/api/test/e2e-setup.ts': 'process.env.E2E = "1";\n',
    'apps/api/jest-transform.cjs': 'module.exports = {};\n',
    'apps/api/.swcrc': '{}\n',
    'apps/api/tsconfig.json': '{}\n',
    'apps/api/tsconfig.build.json': '{}\n',
    'apps/api/nest-cli.json': '{}\n',
    'apps/api/src/test-support/setup-env.ts': "import { defaults } from './env-defaults';\nprocess.env.X = defaults;\n",
    'apps/api/src/test-support/env-defaults.ts': "export const defaults = 'x';\n",
    'apps/api/src/test-support/after-env.ts': 'export {};\n',
    'apps/api/src/test-support/global-setup.ts': 'export default () => {};\n',
    'apps/api/src/test-support/global-teardown.ts': 'export default () => {};\n',
    'apps/api/src/test-support/environment.ts': 'export default class Environment {}\n',
    'apps/api/src/test-support/uuid-stub.ts': "export const v4 = () => 'id';\n",
    'apps/api/src/a/a.module.ts': 'export class AModule {}\n',
    'apps/api/src/a/a.mongo.spec.ts': "const uri = process.env.QA_LOCAL_MONGO_URI; it('a', () => {});\n",
    'apps/api/test/x.e2e-spec.ts': 'const uri = process.env.MONGO_URI;\n',
    'apps/app/package.json': json({ name: 'app', dependencies: { '@x/contracts': '0.1.0' } }),
    'apps/app/src/x.ts': 'export const x = 1;\n',
    'packages/contracts/package.json': json({ name: '@x/contracts', dependencies: { '@x/i18n': '0.1.0' } }),
    'packages/contracts/src/index.ts': 'export const c = 1;\n',
    'packages/i18n/package.json': json({ name: '@x/i18n' }),
    'packages/i18n/src/index.ts': 'export const t = 1;\n',
    'packages/other/package.json': json({ name: '@x/other' }),
    'packages/other/src/index.ts': 'export const o = 1;\n',
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return join(root, 'apps/api');
};

test('mongo-specs jestLoadedFiles: every existing file either jest config names, read from the configs (#6768)', () => {
  const root = mkdtempSync(join(tmpdir(), 'mongo-specs-jest-'));
  try {
    writeFullListFixture(root);
    assert.deepEqual(Object.fromEntries(jestLoadedFiles(root)), {
      'apps/api/src/test-support/setup-env.ts': 'apps/api/package.json jest.setupFiles[0]',
      'apps/api/src/test-support/after-env.ts': 'apps/api/package.json jest.setupFilesAfterEnv[0]',
      'apps/api/src/test-support/global-setup.ts': 'apps/api/package.json jest.globalSetup',
      'apps/api/src/test-support/global-teardown.ts': 'apps/api/package.json jest.globalTeardown',
      'apps/api/src/test-support/environment.ts': 'apps/api/package.json jest.testEnvironment',
      'apps/api/src/test-support/uuid-stub.ts': 'apps/api/package.json jest.moduleNameMapper.^uuid$',
      'apps/api/jest-transform.cjs': 'apps/api/package.json jest.transform.^.+\\.ts$[0]',
      'apps/api/test/e2e-setup.ts': 'apps/api/test/jest-e2e.json setupFiles[0]',
    }, 'packages (@swc/jest, node), patterns ($1, testRegex) and folders (coverageDirectory) are not files');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  // The real configs: the unit set-up's setupFiles entry.
  assert.equal(jestLoadedFiles(repoRoot).get('apps/api/src/test-support/neutralize-dotenv.ts'), 'apps/api/package.json jest.setupFiles[0]');
  const api = JSON.parse(read('apps/api/package.json'));
  assert.doesNotMatch(api.scripts.test, /--config/, '`npm test` reads the jest key of apps/api/package.json');
  assert.match(api.scripts['test:e2e'], /--config \.\/test\/jest-e2e\.json(\s|$)/, '`npm run test:e2e` reads apps/api/test/jest-e2e.json');
});

test('mongo-specs fullListTriggers: each input that specs reach without an import takes the full list, with its reason (#6768)', () => {
  const root = mkdtempSync(join(tmpdir(), 'mongo-specs-triggers-'));
  try {
    const api = writeFullListFixture(root);
    const graph = apiGraph(api);
    const inputs = {
      'apps/api/package.json': 'under apps/api outside src and test (its build, test or dependency set-up)',
      'apps/api/.swcrc': 'under apps/api outside src and test (its build, test or dependency set-up)',
      'apps/api/tsconfig.json': 'under apps/api outside src and test (its build, test or dependency set-up)',
      'apps/api/tsconfig.build.json': 'under apps/api outside src and test (its build, test or dependency set-up)',
      'apps/api/nest-cli.json': 'under apps/api outside src and test (its build, test or dependency set-up)',
      'apps/api/src/test-support/setup-env.ts': 'loaded by apps/api/package.json jest.setupFiles[0] without an import',
      'apps/api/src/test-support/env-defaults.ts': 'imported by apps/api/src/test-support/setup-env.ts, which a jest config loads',
      'apps/api/src/test-support/after-env.ts': 'loaded by apps/api/package.json jest.setupFilesAfterEnv[0] without an import',
      'apps/api/src/test-support/global-setup.ts': 'loaded by apps/api/package.json jest.globalSetup without an import',
      'apps/api/src/test-support/global-teardown.ts': 'loaded by apps/api/package.json jest.globalTeardown without an import',
      'apps/api/src/test-support/environment.ts': 'loaded by apps/api/package.json jest.testEnvironment without an import',
      'apps/api/src/test-support/uuid-stub.ts': 'loaded by apps/api/package.json jest.moduleNameMapper.^uuid$ without an import',
      'apps/api/jest-transform.cjs': 'loaded by apps/api/package.json jest.transform.^.+\\.ts$[0] without an import',
      'apps/api/test/e2e-setup.ts': 'loaded by apps/api/test/jest-e2e.json setupFiles[0] without an import',
      'scripts/mongo-test-replset.mjs': 'the runner, the planner or the workflow',
      'scripts/ci/mongo-specs.mjs': 'the runner, the planner or the workflow',
      '.depot/workflows/mongo-specs.yml': 'the runner, the planner or the workflow',
      '.depot/actions/setup-node-monorepo/action.yml': '.depot/actions/setup-node-monorepo, a local action the workflow uses',
      '.depot/actions/quoted/action.yml': '.depot/actions/quoted, a local action the workflow uses',
      'package.json': 'the root package.json, which decides what npm ci installs',
      'package-lock.json': 'the root package-lock.json, which decides what npm ci installs',
      '.npmrc': 'the root .npmrc, which decides what npm ci installs',
      'packages/contracts/src/index.ts': 'packages/contracts, the workspace package @x/contracts that apps/api depends on',
      'packages/i18n/src/index.ts': 'packages/i18n, the workspace package @x/i18n that apps/api depends on',
    };
    const others = [
      'apps/api/src/a/a.mongo.spec.ts',
      'apps/api/test/x.e2e-spec.ts',
      'apps/api/test/jest-e2e.json',
      'apps/app/package.json',
      'apps/app/src/x.ts',
      'packages/other/src/index.ts',
      'docs/notes.md',
      'scripts/other.mjs',
      '.depot/actions/other/action.yml',
      '.depot/workflows/ci.yml',
    ];
    const changed = [...others, ...Object.keys(inputs)].sort();
    assert.deepEqual(
      Object.fromEntries(fullListTriggers({ repoRoot: root, changed, graph }).map(({ file, reason }) => [file, reason])),
      Object.fromEntries(Object.entries(inputs).sort(([a], [b]) => a.localeCompare(b))),
    );
    for (const file of others) {
      assert.deepEqual(fullListTriggers({ repoRoot: root, changed: [file], graph }), [], `${file} takes no full list`);
    }
    // A plan with one such file selects every spec.
    const plan = buildPlan({ apiDir: api, mode: 'affected', shards: 2, changed: { files: ['apps/api/src/test-support/setup-env.ts'] } });
    assert.deepEqual(plan.selected.map(({ spec }) => spec), ['src/a/a.mongo.spec.ts', 'test/x.e2e-spec.ts']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('mongo-specs plan: the log and the job summary give each full-list file and why, and the plan job writes when it ended (#6768)', () => {
  const root = mkdtempSync(join(tmpdir(), 'mongo-specs-plan-out-'));
  // The step's output files live outside the repository, so they are not changed files.
  const outDir = mkdtempSync(join(tmpdir(), 'mongo-specs-plan-files-'));
  const saved = { output: process.env.GITHUB_OUTPUT, summary: process.env.GITHUB_STEP_SUMMARY };
  const realLog = console.log;
  try {
    writeFullListFixture(root);
    const git = (...args) => {
      const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8', env: scrubGitEnv() });
      assert.equal(result.status, 0, result.stderr);
    };
    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const run = (changes) => {
      for (const [file, text] of Object.entries(changes)) writeFileSync(join(root, file), text);
      const out = join(outDir, `out-${Object.keys(changes).length}`);
      process.env.GITHUB_OUTPUT = `${out}.output`;
      process.env.GITHUB_STEP_SUMMARY = `${out}.md`;
      writeFileSync(process.env.GITHUB_OUTPUT, '');
      writeFileSync(process.env.GITHUB_STEP_SUMMARY, '');
      const logged = [];
      console.log = (line) => logged.push(String(line));
      try {
        assert.equal(mongoSpecsMain(['plan', '--mode', 'affected', '--shards', '2', '--base', 'origin/main'], { repoRoot: root, now: () => 1234.9 }), 0);
      } finally {
        console.log = realLog;
      }
      return { log: logged.join('\n'), output: readFileSync(process.env.GITHUB_OUTPUT, 'utf8'), summary: readFileSync(process.env.GITHUB_STEP_SUMMARY, 'utf8') };
    };
    const quiet = run({ 'apps/app/src/x.ts': 'export const x = 2;\n' });
    assert.match(quiet.output, /^count=0$/m);
    assert.match(quiet.output, /^finished_at=1234$/m);
    assert.match(quiet.summary, /No real-MongoDB spec depends on a changed file, and no changed file is one every spec can depend on/);
    const loud = run({ 'apps/app/src/x.ts': 'export const x = 3;\n', 'apps/api/src/test-support/setup-env.ts': "process.env.X = 'y';\n" });
    const why = 'apps/api/src/test-support/setup-env.ts: loaded by apps/api/package.json jest.setupFiles[0] without an import';
    assert.match(loud.log, new RegExp(`^\\[mongo-specs\\] Full list: 1 changed file\\(s\\) can affect every spec without an import edge:\\n\\[mongo-specs\\]   ${escapeRegExp(why)}$`, 'm'));
    assert.match(loud.summary, new RegExp(`^Full list: 1 changed file\\(s\\) can affect every spec without an import edge:\\n  ${escapeRegExp(why)}$`, 'm'));
    assert.match(loud.summary, /^- Selected: 2 of 2 real-MongoDB spec files$/m);
    assert.match(loud.output, /^count=2$/m);
  } finally {
    console.log = realLog;
    for (const [key, name] of [['output', 'GITHUB_OUTPUT'], ['summary', 'GITHUB_STEP_SUMMARY']]) {
      if (saved[key] === undefined) delete process.env[name];
      else process.env[name] = saved[key];
    }
    rmSync(root, { recursive: true, force: true });
    rmSync(outDir, { recursive: true, force: true });
  }
});

// The recordings folders each real-MongoDB spec is bound to at its call sites,
// read with plain text rules that share no code with the planner: a call of a
// `use...` function with a string first argument (useRecordedApp,
// useAdminSlice and the route-app helpers built on them), a call of a function
// the spec declares whose body calls useRecordedApp or useAdminSlice (the
// customer-billing spec's recordedBillingApp), the path
// `test-support/recorded/<name>`, and the segments 'recorded', '<name>'.
const withoutJsComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const recordingBindings = (api, specs) => {
  const bound = new Map();
  const bind = (name, spec) => {
    if (!bound.has(name)) bound.set(name, new Set());
    bound.get(name).add(spec);
  };
  for (const spec of specs) {
    const text = withoutJsComments(readFileSync(join(api, spec), 'utf8'));
    for (const [, name] of text.matchAll(/\buse[A-Z]\w*\(\s*['"`]([\w.-]+)['"`]/g)) bind(name, spec);
    for (const [, name] of text.matchAll(/test-support\/recorded\/([\w.-]+)/g)) bind(name, spec);
    for (const [, name] of text.matchAll(/['"`]recorded['"`],\s*['"`]([\w.-]+)['"`]/g)) bind(name, spec);
    for (const [, fn, body] of text.matchAll(/^(?:export )?function (\w+)\(([\s\S]*?)^\}/gm)) {
      if (!/\b(?:useRecordedApp|useAdminSlice)\(/.test(body)) continue;
      for (const [, name] of text.matchAll(new RegExp(`\\b${fn}\\(\\s*['"\`]([\\w.-]+)['"\`]`, 'g'))) bind(name, spec);
    }
  }
  return bound;
};
const firstRecordingIn = (root, folder) => {
  const entries = readdirSync(join(root, folder), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  const file = entries.find((entry) => entry.isFile());
  if (file) return `${folder}/${file.name}`;
  const dir = entries.find((entry) => entry.isDirectory());
  return dir ? firstRecordingIn(root, `${folder}/${dir.name}`) : null;
};

test('mongo-specs affected on the real apps/api: a file in each recordings folder selects every spec bound to that folder at its call sites (#6768)', () => {
  const api = resolve(repoRoot, 'apps/api');
  const specs = fullSpecs(api);
  const bound = recordingBindings(api, specs);
  const root = join(api, 'src/test-support/recorded');
  const folders = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  assert.ok(folders.length >= 100, `${folders.length} recordings folders`);
  const graph = apiGraph(api);
  const hasModuleFile = moduleFileLookup(api);
  const unbound = [];
  const misses = [];
  const notes = [];
  for (const folder of folders) {
    const specsBound = [...(bound.get(folder) ?? [])].sort();
    if (specsBound.length === 0) {
      unbound.push(folder);
      continue;
    }
    const file = `src/test-support/recorded/${firstRecordingIn(root, folder)}`;
    const plan = selectAffected({ specs, changed: [file], graph, hasModuleFile });
    const reasonsOf = new Map(plan.selected.map(({ spec, reasons }) => [spec, reasons]));
    // Selected, and by the folder's own binding: not only through a fallback
    // (every folder, a mention, or every spec that calls a recording helper).
    for (const spec of specsBound) {
      if (!(reasonsOf.get(spec) ?? []).some((reason) => reason.startsWith(`recordings folder ${folder} (`))) misses.push(`${folder}: ${spec}`);
    }
    notes.push(...plan.notes);
  }
  assert.deepEqual(unbound, [], 'every recordings folder is bound to a real-MongoDB spec at a call site');
  assert.deepEqual(misses, [], 'a changed recording selects each spec that replays its folder, through that binding');
  assert.deepEqual(notes, [], 'no folder falls back to every spec that calls a recording helper');
  // The one load from outside apps/api in what the real-MongoDB specs reach.
  const outside = selectAffected({ specs, changed: [], outside: ['scripts/staging-coupon-qa-mongo.cjs'], graph, hasModuleFile });
  assert.deepEqual(outside.selected, [{ spec: 'src/offer/staging-coupon-qa.mongo.spec.ts', reasons: ['depends on scripts/staging-coupon-qa-mongo.cjs'] }]);
  // Another app's change selects nothing on the real tree.
  assert.deepEqual(fullListTriggers({ repoRoot, changed: ['apps/app/package.json'], graph }), []);
  assert.deepEqual(selectAffected({ specs, changed: [], outside: ['apps/app/package.json', 'docs/notes.md'], graph, hasModuleFile }).selected, []);
});

// The four admin identity specs that came with #6874 call useIdentityApp, which
// joins its own first parameter onto the recordings root and does not call
// useRecordedApp. The planner did not read those calls, so a changed recording
// of any of the four folders selected no spec by its folder and fell back to
// every spec that calls a recording helper (201 of 440 specs for an
// admin-session recording, at 7152b691cd).
test('mongo-specs affected on the real apps/api: a changed admin identity recording selects its spec by its own folder, with no fallback (#6768)', () => {
  const api = resolve(repoRoot, 'apps/api');
  const root = join(api, 'src/test-support/recorded');
  const graph = apiGraph(api);
  assert.ok(graph.helpers.has('useIdentityApp'), 'useIdentityApp joins its own first parameter onto the recordings root');
  const identity = {
    'admin-auth-guard': 'src/admin/jwt-auth-admin.guard.recorded.mongo.spec.ts',
    'admin-login-lockout': 'src/admin/user-admin/admin-login-lockout.recorded.mongo.spec.ts',
    'admin-rejection-reasons': 'src/admin/rejection-reasons/rejection-reasons-admin.recorded.mongo.spec.ts',
    'admin-session': 'src/admin/session/admin-session.recorded.mongo.spec.ts',
  };
  for (const [folder, spec] of Object.entries(identity)) {
    const file = `apps/api/src/test-support/recorded/${firstRecordingIn(root, folder)}`;
    const plan = buildPlan({ apiDir: api, mode: 'affected', shards: 2, changed: { files: [file] }, graph });
    const selected = plan.selected.find((item) => item.spec === spec);
    assert.ok(selected, `${folder}: ${spec} is selected`);
    assert.ok(selected.reasons[0].startsWith(`recordings folder ${folder} (`), `${folder}: selected by its folder's own binding, not only a fallback: ${selected.reasons.join('; ')}`);
    assert.deepEqual(plan.notes, [], `${folder}: no fallback to every spec that calls a recording helper`);
    assert.ok(
      plan.selected.every(({ reasons }) => !reasons.some((reason) => reason.startsWith('calls a recording helper'))),
      `${folder}: no spec is selected only because it calls a recording helper`,
    );
  }
});

test('mongo-specs refuses a spec path the shard step could not split safely (#6768)', () => {
  const root = mkdtempSync(join(tmpdir(), 'mongo-specs-unsafe-'));
  try {
    const api = writeFixtureApi(root);
    writeFileSync(join(api, 'src/a/two words.mongo.spec.ts'), 'const uri = process.env.QA_LOCAL_MONGO_URI;\n');
    assert.throws(() => buildPlan({ apiDir: api, mode: 'full', shards: 2, changed: { files: [] } }), /two words/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('mongo-specs changedFiles: the working tree against the merge base, renames as both names, untracked files, and nothing ignored (#6768)', () => {
  const root = mkdtempSync(join(tmpdir(), 'mongo-specs-git-'));
  try {
    const git = (...args) => {
      const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
        cwd: root,
        encoding: 'utf8',
        env: scrubGitEnv(),
      });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    git('init', '-q', '-b', 'main');
    writeFileSync(join(root, '.gitignore'), 'ignored/\n');
    writeFileSync(join(root, 'kept.txt'), 'one\n');
    writeFileSync(join(root, 'moved.txt'), 'a file long enough to be seen as a rename\n'.repeat(4));
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('switch', '-q', '-c', 'feature');
    git('mv', 'moved.txt', 'renamed.txt');
    writeFileSync(join(root, 'committed.txt'), 'new\n');
    git('add', '.');
    git('commit', '-q', '-m', 'feature');
    writeFileSync(join(root, 'kept.txt'), 'two\n');
    writeFileSync(join(root, 'untracked.txt'), 'u\n');
    mkdirSync(join(root, 'ignored'));
    writeFileSync(join(root, 'ignored/x.txt'), 'i\n');
    const { mergeBase, files } = changedFiles(root, 'origin/main');
    assert.equal(mergeBase, git('rev-parse', 'origin/main'));
    assert.deepEqual(files, ['committed.txt', 'kept.txt', 'moved.txt', 'renamed.txt', 'untracked.txt']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('mongo-specs shardSpecs: every spec once, heaviest first onto the lightest shard, never more shards than specs (#6768)', () => {
  const weights = { a: 9, b: 7, c: 5, d: 3, e: 3, f: 1 };
  const shards = shardSpecs(Object.keys(weights), 3, (spec) => weights[spec]);
  // a, b, c open the three shards; d goes to c's (5), e to b's (7), f to c's (8).
  assert.deepEqual(shards.map(({ files, weight }) => ({ files, weight })), [
    { files: ['a'], weight: 9 },
    { files: ['b', 'e'], weight: 10 },
    { files: ['c', 'd', 'f'], weight: 9 },
  ]);
  assert.deepEqual(shardSpecs(Object.keys(weights), 3, (spec) => weights[spec]), shards, 'the same input gives the same shards');
  assert.equal(shardSpecs(['x', 'y'], 4, () => 1).length, 2);
  assert.deepEqual(shardSpecs(['y', 'x'], 1, () => 1)[0].files, ['x', 'y']);
});

test('mongo-specs reports: a suite with no passed or failed test is skipped, a thrown suite failed, an unreadable report is a problem (#6768)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mongo-specs-report-'));
  try {
    const api = join(dir, 'apps/api');
    mkdirSync(api, { recursive: true });
    const suites = suitesFromJestReport(
      {
        testResults: [
          { name: join(api, 'src/s.mongo.spec.ts'), status: 'passed', perfStats: { start: 5, end: 9 }, assertionResults: [{ status: 'pending' }, { status: 'todo' }] },
          { name: join(api, 'src/t.mongo.spec.ts'), status: 'failed', assertionResults: [] },
        ],
      },
      api,
    );
    assert.deepEqual(suites, [
      { suite: 'src/s.mongo.spec.ts', passed: 0, failed: 0, skipped: 2, durationMs: 4, status: 'skipped' },
      { suite: 'src/t.mongo.spec.ts', passed: 0, failed: 0, skipped: 0, durationMs: 0, status: 'failed' },
    ]);
    writeFileSync(join(dir, 'jest-e2e-report.json'), '{not json');
    const report = shardReport({ reportsDir: dir, apiDir: api, shard: 1, total: 1, files: ['test/x.e2e-spec.ts'], outcome: 'success', startedAt: 100, finishedAt: 160 });
    assert.equal(report.seconds, 60);
    assert.deepEqual(report.missing, ['test/x.e2e-spec.ts']);
    assert.equal(report.problems.length, 1);
    assert.match(report.problems[0], /^jest-e2e-report\.json could not be read: /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('mongo-specs joinShards: totals, the slowest shard, and every reason to fail (#6768)', () => {
  const suite = (name, status = 'passed') => ({ suite: name, passed: status === 'passed' ? 2 : 0, failed: status === 'failed' ? 1 : 0, skipped: 0, durationMs: 10, status });
  const shard = (index, seconds, suites, outcome = 'success') => ({ shard: index, seconds, suites, missing: [], problems: [], outcome });
  const green = joinShards({
    reports: [shard(2, 80, [suite('b')]), shard(1, 50, [suite('a'), suite('c')])],
    expectedShards: 2,
    planResult: 'success',
    startedAt: 1000,
    finishedAt: 1200,
  });
  assert.equal(green.ok, true);
  assert.equal(green.wallSeconds, 200);
  assert.equal(green.shardSeconds, 130);
  assert.deepEqual(green.slowest, { shard: 2, seconds: 80, suites: 1 });
  assert.deepEqual(green.tests, { passed: 6, failed: 0, skipped: 0 });
  assert.deepEqual(green.shards.map(({ shard: index }) => index), [1, 2]);
  const cases = [
    [{ reports: [shard(1, 5, [suite('a', 'failed')])], expectedShards: 1 }, (j) => assert.deepEqual(j.failedSuites, ['a'])],
    [{ reports: [shard(1, 5, [suite('a', 'skipped')])], expectedShards: 1 }, (j) => assert.deepEqual(j.failedSuites, ['a'])],
    [{ reports: [shard(1, 5, [suite('a')])], expectedShards: 2 }, (j) => assert.deepEqual(j.problems, ['shard 2 wrote no report'])],
    [{ reports: [shard(1, 5, [suite('a')], 'failure')], expectedShards: 1 }, (j) => assert.deepEqual(j.problems, ['shard 1: the test step ended failure'])],
    [{ reports: [], expectedShards: 0, planResult: 'failure', startedAt: 0 }, (j) => {
      assert.deepEqual(j.problems, ['the plan job ended failure']);
      assert.equal(j.wallSeconds, 0);
    }],
  ];
  for (const [input, check] of cases) {
    const joined = joinShards({ planResult: 'success', startedAt: 1, finishedAt: 2, ...input });
    assert.equal(joined.ok, false);
    check(joined);
  }
});

test('mongo-specs summary: nothing selected passes; a failed plan fails (#6768)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mongo-specs-summary-'));
  const saved = process.env.GITHUB_STEP_SUMMARY;
  delete process.env.GITHUB_STEP_SUMMARY;
  const writes = [];
  const realWrite = process.stdout.write;
  process.stdout.write = (chunk) => writes.push(String(chunk)) > 0;
  try {
    assert.equal(mongoSpecsMain(['summary', '--dir', join(dir, 'none'), '--shards', '0', '--started-at', '100', '--plan-result', 'success']), 0);
    assert.equal(mongoSpecsMain(['summary', '--dir', join(dir, 'none'), '--shards', '', '--started-at', '', '--plan-result', 'failure']), 1);
  } finally {
    process.stdout.write = realWrite;
    if (saved === undefined) delete process.env.GITHUB_STEP_SUMMARY;
    else process.env.GITHUB_STEP_SUMMARY = saved;
    rmSync(dir, { recursive: true, force: true });
  }
  assert.match(writes.join(''), /No spec was selected, so no shard ran\./);
  assert.match(writes.join(''), /PROBLEM the plan job ended failure/);
});

// CI reviewer, version 2. The workflow file is the security boundary, so this
// contract locks it here.
//
// One run, three jobs, and every job runs main's code only. The pull request
// is data: main's runner reads it through the API. So the tests below pin
// three things. No job checks out or starts anything of a pull request. The
// one job with `id-token: write` has no write to GitHub, and the one job that
// can write to the pull request has no id-token and posts only what main's
// own re-check wrote. And the model gets no tool.
//
// Keyless. The workflow names no secret. Depot hands the token request
// credential to every step of the review job, so that job is pinned whole:
// which steps it has and what each one is given.
const CI_REVIEWER_RETIRED_KEY_NAMES = [
  'ANTHROPIC_API_KEY_CI_REVIEW_BH1',
  'ANTHROPIC_API_KEY_CI_REVIEW_BH2',
  'ANTHROPIC_API_KEY_CI_REVIEW_GOGOCASH',
  'ANTHROPIC_API_KEY_CI_REVIEW_EXTRA1',
  'ANTHROPIC_API_KEY_CI_REVIEW_EXTRA2',
];
const CI_REVIEWER_JOBS = ['gate', 'review', 'post'];
const CI_REVIEWER_SETUP_NODE = 'uses: actions/setup-node@820762786026740c76f36085b0efc47a31fe5020 # v7.0.0';
const CI_REVIEWER_CHECKOUT = 'uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1';
const CI_REVIEWER_GATE_STEPS = [
  'name: Check the dispatch inputs',
  'name: Refuse a bad dispatch input',
  'name: Read the paid switch',
];
const CI_REVIEWER_REVIEW_STEPS = [
  CI_REVIEWER_SETUP_NODE,
  CI_REVIEWER_CHECKOUT,
  'name: Read the verdict ledger',
  'name: Review',
  'name: Upload the verdict',
  'name: Remove the token folder',
];
const CI_REVIEWER_POST_STEPS = [
  CI_REVIEWER_SETUP_NODE,
  CI_REVIEWER_CHECKOUT,
  'name: Download the verdict',
  'name: Check the verdict again and post it',
  'name: Post the bare line of a review with no ledger line',
];
const CI_REVIEWER_POST_STEP = 'Check the verdict again and post it';
// Round 3, item B4 of the orchestrator's addendum, and R3-1 of the scripts
// review at bbbbd77: a review that may have been paid for gets one line in
// the spend ledger whatever happened. The post step leaves a mark after each
// comment it posts. This last step posts the bare line when the mark is
// missing, for any word but skip: the review job left no word (a cancelled
// run, a job at its time limit, a lost machine), or the run was cancelled,
// or a step failed, before the post step had posted.
const CI_REVIEWER_BARE_STEP = 'Post the bare line of a review with no ledger line';
const CI_REVIEWER_POSTED_MARK = 'ci-reviewer-posted';
// The run and its attempt, as the runner hands them to every step, and the
// mark the post step leaves for them.
const CI_REVIEWER_RUN = { GITHUB_RUN_ID: '4242', GITHUB_RUN_ATTEMPT: '1' };
const CI_REVIEWER_MARK_TEXT = 'posted 4242-1\n';
const CI_REVIEWER_POST_STEP_IF = "if: needs.review.outputs.comment == 'post' || needs.review.outputs.comment == 'redacted'";
const CI_REVIEWER_BARE_STEP_IF =
  "if: always() && needs.gate.outputs.inputs_ok == 'yes' && needs.gate.outputs.paid == 'on' && needs.review.outputs.comment != 'skip'";
const CI_REVIEWER_DOWNLOAD_STEP_IF =
  "if: needs.review.result == 'success' && needs.review.outputs.comment != 'skip' && needs.review.outputs.verdict_artifact_id != ''";
const CI_REVIEWER_GATE_IF = "if: github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'";
const CI_REVIEWER_REVIEW_IF =
  "if: always() && !cancelled() && github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' && needs.gate.result == 'success' && needs.gate.outputs.inputs_ok == 'yes' && needs.gate.outputs.paid == 'on'";
const CI_REVIEWER_POST_IF =
  "if: always() && needs.gate.outputs.inputs_ok == 'yes' && needs.gate.outputs.paid == 'on' && needs.review.outputs.comment != 'skip'";
// Four digests, widest first. The named tests below say what must hold and
// why. They read the file line by line, and a line check cannot cover every
// way to break a rule: one added `env` line prints the token request
// credential, and a second `paid=on` line overrides the off switch. So the
// file is also pinned as text. Any edit must change these values, in the same
// pull request, after the edit has been read against the named tests.
//
// sha256 of the whole workflow file: `shasum -a 256 .depot/workflows/ci-reviewer.yml`.
const CI_REVIEWER_WORKFLOW_SHA256 = '4e41b5fc2df2aab60098c8c18d4c1330a4595030aae849345eaa5f4a33cb2fb9';
// sha256 of the review job, from its `review:` line to the line before
// `post:`. Every line of that job runs with the token request credential in
// its environment.
const CI_REVIEWER_REVIEW_JOB_SHA256 = '45485c652e4070aecf536ffca8e4ee8e16b4f0a3d01a72b95413f8145a5dd7ab';
// sha256 of the `Read the verdict ledger` step, name to last line. It is the
// only step of the review job besides Review that reads text people wrote
// (the comment list). Change this value only together with a review of the
// step against the test 'CI reviewer v2: the ledger step runs fixed commands
// on fixed paths'.
const CI_REVIEWER_LEDGER_STEP_SHA256 = '6a40cdbc811d05a038db166ec99c5f800c59aa93d7deb32372b1f706816e7892';
// sha256 of the post job, from its `post:` line to the end of the file. It is
// the one job whose token can write to the pull request.
const CI_REVIEWER_POST_JOB_SHA256 = 'fb0a2fb694e1a75555a078e1bdbebaa08e875e53e2768f81be3624a144500b2a';

// The lines of a job's own `permissions:` block, or null when it has none.
const jobPermissions = (rawJob) => {
  const block = /^ {4}permissions:\n((?: {6}\S.*\n)+)/m.exec(rawJob)?.[1];
  if (block === undefined) return null;
  return block.split('\n').map((line) => line.trim()).filter(Boolean);
};
// A job's steps in order: each `uses:` line, or the step's name.
const jobStepIds = (rawJob) => rawJob
  .split('\n')
  .filter((line) => /^ {6}- /.test(line))
  .map((line) => line.slice(8));
// The `env:` entries of one step, as written.
const stepEnvLines = (step) => {
  const lines = step.split('\n');
  const at = lines.indexOf('        env:');
  if (at === -1) return [];
  const out = [];
  for (const line of lines.slice(at + 1)) {
    if (!line.startsWith('          ')) break;
    out.push(line.trim());
  }
  return out;
};
// A job as written, comments included: from its name to the next job.
const rawJobBlock = (body, job) => {
  const startPattern = new RegExp(`^  ${escapeRegExp(job)}:\\s*$`, 'm');
  const start = body.search(startPattern);
  assert.notEqual(start, -1, `missing raw job block: ${job}`);
  const rest = body.slice(start + 1);
  const next = rest.search(/^  [a-zA-Z0-9_-]+:\s*$/m);
  return body.slice(start, next === -1 ? undefined : start + 1 + next);
};
// One `uses:` step of a job with no name: its `uses:` line and what follows, up to the next step.
const ciReviewerUsesStep = (rawJob, marker) => {
  const lines = rawJob.split('\n');
  const starts = lines.flatMap((line, index) => (line.includes(marker) ? [index] : []));
  assert.equal(starts.length, 1, `one step with ${marker}`);
  const end = lines.findIndex((line, index) => index > starts[0] && /^ {6}(?:- |#)/.test(line));
  return lines.slice(starts[0], end === -1 ? undefined : end).filter((line) => line.trim() !== '');
};
// The `if:` of a job, as its ` && ` clauses. No `||` and no bracket may be in
// one, so no clause is one side of a choice.
const ciReviewerClauses = (rawJob, expected) => {
  const ifLines = rawJob.split('\n').filter((line) => /^ {4}if: /.test(line));
  assert.deepEqual(ifLines.map((line) => line.trim()), [expected]);
  return ifLines[0].slice('    if: '.length).split(' && ');
};
// Whether a job whose `if:` is these clauses starts. An expression compares
// text without regard to case, so this reader does too.
const ciReviewerStarts = (clauses, context) => clauses.every((clause) => {
  if (clause === 'always()' || clause === '!cancelled()') return true;
  const match = /^([a-z_.]+) == '([^']*)'$/.exec(clause);
  assert.ok(match, `a clause this test cannot read: ${clause}`);
  return String(context[match[1]] ?? '').toLowerCase() === match[2].toLowerCase();
});
// Whether a job or a step with this `if:` runs. `context` holds the values,
// and two facts of the run: `cancelled` (the run was cancelled) and `failed`
// (an earlier step of the job failed). `&&` binds before `||`, and no other
// bracket is read. An expression with no status function runs only after
// success: GitHub puts `success() &&` in front of it.
const ciReviewerIfHolds = (expression, context) => {
  assert.equal(expression.replace(/always\(\)|cancelled\(\)/g, '').includes('('), false, `a bracket this test cannot read: ${expression}`);
  const holds = expression.split(' || ').some((side) => side.split(' && ').every((clause) => {
    if (clause === 'always()') return true;
    if (clause === '!cancelled()') return !context.cancelled;
    const match = /^([a-z_.]+) (==|!=) '([^']*)'$/.exec(clause);
    assert.ok(match, `a clause this test cannot read: ${clause}`);
    const same = String(context[match[1]] ?? '').toLowerCase() === match[3].toLowerCase();
    return match[2] === '==' ? same : !same;
  }));
  if (/\b(?:always|success|failure|cancelled)\(\)/.test(expression)) return holds;
  return holds && !context.cancelled && !context.failed;
};
// A scratch folder for one run of a step's own script. `files` are written
// under `work`, the folder the step runs in, where the checkout of main is.
const withCiReviewerScratch = (files, run) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ci-reviewer-step-')));
  try {
    const work = join(dir, 'work');
    const runnerTemp = join(dir, 'runner');
    const bin = join(dir, 'bin');
    const fileCommands = join(dir, 'file-commands');
    for (const folder of [work, runnerTemp, bin, fileCommands]) mkdirSync(folder);
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(work, name)), { recursive: true });
      writeFileSync(join(work, name), text);
    }
    const commands = {};
    for (const name of ['GITHUB_OUTPUT', 'GITHUB_ENV', 'GITHUB_PATH', 'GITHUB_STEP_SUMMARY']) {
      commands[name] = join(fileCommands, name);
      writeFileSync(commands[name], '');
    }
    const text = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null);
    return run({ dir, work, runnerTemp, bin, commands, text });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
// A stand-in `gh`. It records its arguments and, for `--body-file`, the text
// of that file as it is at the moment of the call.
const writeCiReviewerGhStub = (bin) => {
  writeFileSync(
    join(bin, 'gh'),
    [
      '#!/bin/sh',
      'printf \'%s\\n\' "$@" >> "$GH_STUB_LOG"',
      'if [ "${GH_STUB_EXIT:-0}" != 0 ]; then',
      '  echo "stub gh failed" >&2',
      '  exit "$GH_STUB_EXIT"',
      'fi',
      // With GH_STUB_FAIL_FIRST=n, the first n calls fail and the later ones work.
      'if [ -n "${GH_STUB_FAIL_FIRST:-}" ]; then',
      '  calls=$(($(cat "$GH_STUB_CALLS" 2>/dev/null || echo 0) + 1))',
      '  echo "$calls" > "$GH_STUB_CALLS"',
      '  if [ "$calls" -le "$GH_STUB_FAIL_FIRST" ]; then',
      '    echo "stub gh failed" >&2',
      '    exit 1',
      '  fi',
      'fi',
      'if [ -n "${GH_STUB_PAYLOAD:-}" ]; then',
      '  cat "$GH_STUB_PAYLOAD"',
      'fi',
      'previous=',
      'for argument in "$@"; do',
      '  if [ "$previous" = --body-file ]; then',
      '    cat "$argument" > "$GH_STUB_BODY"',
      // One line for each comment that was posted: its first line.
      '    if [ -n "${GH_STUB_POSTED:-}" ]; then',
      '      head -n 1 "$argument" >> "$GH_STUB_POSTED"',
      '    fi',
      '  fi',
      '  previous="$argument"',
      'done',
      '',
    ].join('\n'),
  );
  chmodSync(join(bin, 'gh'), 0o755);
};
// A stand-in `sleep` that records each pause and does not wait.
const writeCiReviewerSleepStub = (bin) => {
  writeFileSync(join(bin, 'sleep'), ['#!/bin/sh', 'printf \'%s\\n\' "$1" >> "$SLEEP_STUB_LOG"', ''].join('\n'));
  chmodSync(join(bin, 'sleep'), 0o755);
};
// A step's script, run as Depot runs it: `bash -e`. No GIT_* variable and
// none of the test runner's own variables reach it.
const runCiReviewerScript = (script, { cwd, env }) => spawnSync('bash', ['-e', '-c', script], { cwd, encoding: 'utf8', env });
const CI_REVIEWER_CANARY = `canary-${'k'.repeat(24)}`;

test('CI reviewer v2: the only trigger is a dispatch, the gate and the review job start from main only, and no job is named prepare', () => {
  // The federation rule matches `ci-reviewer.yml@refs/heads/main`: the base
  // name only. A second file with that name, in any workflow folder, would
  // match the rule too.
  assert.equal(CI_REVIEWER, '.depot/workflows/ci-reviewer.yml');
  const sameName = [];
  const walk = (rel) => {
    for (const entry of readdirSync(resolve(repoRoot, rel), { withFileTypes: true })) {
      const child = `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else if (/^ci-reviewer\.ya?ml$/i.test(entry.name)) sameName.push(child);
    }
  };
  for (const root of ['.depot', '.github']) {
    if (exists(root)) walk(root);
  }
  assert.deepEqual(sameName, [CI_REVIEWER]);

  const w = read(CI_REVIEWER);
  const code = stripComments(w);
  assert.match(w, /^name: CI reviewer\s*$/m);
  const onBlock = /^on:[ \t]*\n((?:[ \t]+.*\n|\n)*)/m.exec(w)?.[1] ?? '';
  assert.deepEqual(
    [...onBlock.matchAll(/^ {2}([A-Za-z_]+):/gm)].map((m) => m[1]),
    ['workflow_dispatch'],
    'no run starts in the context of a pull request',
  );
  // The parsed key list reads keys two spaces deep only. These pins read the
  // whole text, comments included, so a trigger written another way is seen.
  assert.equal(w.includes('pull_request'), false, 'the workflow must not name a pull request event, in any spelling');
  assert.doesNotMatch(
    code,
    /^\s*(?:- )?(?:workflow_run|workflow_call|repository_dispatch|schedule|cron|push|merge_group|issue_comment)\s*:/m,
    'another trigger, written as a key at any depth',
  );
  // The block itself, whole: `on:` with nothing after it, one trigger, two inputs.
  assert.deepEqual(/^on:(.*)\n((?:[ \t]+.*\n|\n)*)/m.exec(w)?.slice(1, 3).join('\n').split('\n').filter(Boolean), [
    '  workflow_dispatch:',
    '    inputs:',
    '      pr:',
    '        description: Pull request number',
    '        required: true',
    '        type: string',
    '      head:',
    '        description: Exact 40-hex head the review must match',
    '        required: true',
    '        type: string',
  ]);
  assert.equal((code.match(/\bworkflow_dispatch\b/g) ?? []).length, 3, 'the trigger, and the event check of the gate and of the review job');
  for (const input of ['pr', 'head']) {
    assert.deepEqual(dispatchInput(w, input).filter((line) => !line.startsWith('description:')), [
      'required: true',
      'type: string',
    ]);
  }
  assert.deepEqual(
    [...onBlock.matchAll(/^ {6}([A-Za-z_]+):/gm)].map((m) => m[1]),
    ['pr', 'head'],
    'the two inputs, and no other',
  );

  // Three jobs. Version 1's prepare job ran in the context of a pull request.
  const jobsAt = w.search(/^jobs:\s*$/m);
  assert.notEqual(jobsAt, -1, 'workflow must declare jobs');
  assert.deepEqual(
    [...w.slice(jobsAt).matchAll(/^ {2}([a-zA-Z0-9_-]+):\s*$/gm)].map((m) => m[1]),
    CI_REVIEWER_JOBS,
  );
  assert.equal(code.includes('prepare'), false);
  assert.deepEqual([...w.matchAll(/^ {4}needs: \[([^\]]*)\]$/gm)].map((m) => m[1]), ['gate', 'gate, review']);

  // The gate starts on a dispatch from main, and the review job on the same
  // two clauses again, after the gate.
  const rawGate = rawJobBlock(w, 'gate');
  assert.deepEqual(
    rawGate.split('\n').filter((line) => /^ {4}if: /.test(line)).map((line) => line.trim()),
    [CI_REVIEWER_GATE_IF],
  );
  assert.doesNotMatch(rawGate, /always\(\)/);
  const clauses = ciReviewerClauses(rawJobBlock(w, 'review'), CI_REVIEWER_REVIEW_IF);
  const paidDispatch = {
    'github.event_name': 'workflow_dispatch',
    'github.ref': 'refs/heads/main',
    'needs.gate.result': 'success',
    'needs.gate.outputs.inputs_ok': 'yes',
    'needs.gate.outputs.paid': 'on',
  };
  assert.equal(ciReviewerStarts(clauses, paidDispatch), true);
  for (const [key, other] of [
    ['github.event_name', 'pull_request'],
    ['github.event_name', 'push'],
    ['github.event_name', 'api'],
    ['github.ref', 'refs/heads/ci/ci-reviewer-v2'],
    ['github.ref', 'refs/pull/7/merge'],
    ['github.ref', 'refs/tags/main'],
    ['needs.gate.result', 'failure'],
    ['needs.gate.result', 'skipped'],
    ['needs.gate.outputs.inputs_ok', 'no'],
  ]) {
    assert.equal(ciReviewerStarts(clauses, { ...paidDispatch, [key]: other }), false, `${key} = ${other}`);
  }

  // Not part of CI gate, and CI starts nothing of it.
  assert.doesNotMatch(read(CI), /ci-reviewer\.yml/);
  assert.doesNotMatch(jobBlock(read(CI), 'ci-gate'), /ci-reviewer/);
  assert.doesNotMatch(jobBlock(read(CI), 'workflows'), /ci-reviewer/);
});

test('CI reviewer v2: each job has its own grants, and no job holds both id-token: write and a write to the pull request', () => {
  const w = read(CI_REVIEWER);
  const code = stripComments(w);
  const beforeJobs = w.slice(0, w.search(/^jobs:\s*$/m));
  const topLevel = /^permissions:\n((?: {2}\S.*\n)+)/m.exec(beforeJobs)?.[1] ?? '';
  assert.deepEqual(topLevel.split('\n').map((line) => line.trim()).filter(Boolean), ['contents: read']);
  const grants = {
    // The gate takes the workflow level: it reads no file and no pull request.
    gate: jobPermissions(rawJobBlock(w, 'gate')),
    review: jobPermissions(rawJobBlock(w, 'review')),
    post: jobPermissions(rawJobBlock(w, 'post')),
  };
  assert.deepEqual(grants, {
    gate: null,
    review: ['contents: read', 'id-token: write', 'issues: read', 'pull-requests: read'],
    post: ['contents: read', 'pull-requests: write'],
  });

  // The rule itself, read from the grants and not from the lists above: the
  // job that can mint a token writes nothing, and no job that writes can mint.
  for (const [job, lines] of Object.entries(grants)) {
    const own = lines ?? ['contents: read'];
    const mints = own.includes('id-token: write');
    const writes = own.filter((line) => /:\s*write$/.test(line) && !line.startsWith('id-token:'));
    assert.equal(mints && writes.length > 0, false, `${job} holds id-token: write and ${writes.join(', ')}`);
    if (mints) assert.deepEqual(writes, [], `${job} mints a token, so it must hold no write`);
  }
  // Two writes in the whole file, each in its own job.
  assert.deepEqual(
    code.split('\n').filter((line) => /:\s*write\s*$/.test(line)).map((line) => line.trim()),
    ['id-token: write', 'pull-requests: write'],
  );

  // No other spelling of a grant: one block for the workflow, one for each of
  // two jobs, and each grant word written once.
  assert.equal((code.match(/^\s*permissions:\s*$/gm) ?? []).length, 3);
  assert.equal(code.split('permissions').length - 1, 3);
  assert.equal(code.split('id-token').length - 1, 1);
  assert.equal(code.split('pull-requests').length - 1, 2);
  assert.doesNotMatch(code, /write-all|read-all/);
  assert.doesNotMatch(w, /setup-node-monorepo/);
  assert.doesNotMatch(w, /uses:\s+\.\//);
});

test('CI reviewer v2: no job checks out a pull request: both checkouts take the commit of main, and no step fetches or names another ref', () => {
  const w = read(CI_REVIEWER);
  const code = stripComments(w);
  // The checkout action takes the commit the run started on when it is given
  // no ref, and the review job starts on refs/heads/main only. So each
  // checkout has exactly one input, and it is not a ref.
  for (const job of ['review', 'post']) {
    assert.deepEqual(
      ciReviewerUsesStep(rawJobBlock(w, job), 'actions/checkout@'),
      [`      - ${CI_REVIEWER_CHECKOUT}`, '        with:', '          persist-credentials: false'],
      `${job}: the checkout is the pinned action with no ref, no repository, no depth and no kept token`,
    );
  }
  assert.equal((w.match(/actions\/checkout@/g) ?? []).length, 2);
  assert.doesNotMatch(rawJobBlock(w, 'gate'), /checkout/);
  assert.doesNotMatch(
    code,
    /^\s*(?:- )?(?:ref|repository|fetch-depth|fetch-tags|sparse-checkout|sparse-checkout-cone-mode|lfs|submodules|token|ssh-key|ssh-known-hosts|filter|clean|github-server-url):/m,
    'an input of the checkout action that names what to fetch, or how',
  );
  assert.deepEqual(
    code.split('\n').filter((line) => /^\s*path:/.test(line)).map((line) => line.trim()),
    ['path: ${{ runner.temp }}/ci-reviewer-out', 'path: ${{ runner.temp }}/ci-reviewer-verdict'],
    'the two paths are the artifact folders, never a checkout folder',
  );

  // No git command at all, and no other way to bring a ref to the disk.
  assert.deepEqual(code.split('\n').filter((line) => /(?:^|[^A-Za-z0-9_.-])git(?:\s|$)/.test(line)), []);
  assert.doesNotMatch(code, /refs\/pull|refs\/remotes|FETCH_HEAD|ORIG_HEAD|MERGE_HEAD|head_ref|base_ref|\.patch\b|\.diff\b/);
  assert.deepEqual(
    code.split('\n').filter((line) => /\bgh\b/.test(line)).map((line) => line.trim()),
    [
      'body="$(gh api --paginate --slurp "/repos/${GITHUB_REPOSITORY}/issues/comments?since=${since}&per_page=100" 2>/dev/null | head -c 33554432)"',
      'if gh pr comment "$CI_REVIEWER_PR" --body-file "$CI_REVIEWER_POST_OUT/comment.txt"; then',
      'gh pr comment "$CI_REVIEWER_PR" --body-file "$CI_REVIEWER_POST_OUT/bare.txt"',
      'gh pr comment "$CI_REVIEWER_PR" --body-file "$body"',
    ],
    'gh reads the comment list for the ledger and posts comments; it never checks a pull request out',
  );
  assert.doesNotMatch(code, /\b(?:curl|wget|tar|unzip|svn|hg|rsync|scp)\b/);

  // The pull request is named by the two dispatch inputs only, and they reach
  // main's code as environment values: the gate's check, the runner, the
  // post check and the bare line. Neither is an input of an action.
  assert.deepEqual(
    w.split('\n').filter((line) => /(?<![\w.])inputs\./.test(line)).map((line) => line.trim()),
    [
      'CI_REVIEWER_HEAD: ${{ inputs.head }}',
      'CI_REVIEWER_PR: ${{ inputs.pr }}',
      'CI_REVIEWER_PR: ${{ inputs.pr }}',
      'CI_REVIEWER_HEAD: ${{ inputs.head }}',
      'CI_REVIEWER_PR: ${{ inputs.pr }}',
      'CI_REVIEWER_HEAD: ${{ inputs.head }}',
      'CI_REVIEWER_PR: ${{ inputs.pr }}',
      'CI_REVIEWER_HEAD: ${{ inputs.head }}',
    ],
  );
  // Every value a job reads from the run, in an expression or in an `if:`.
  // Nothing here is text of a pull request: no event payload, no branch name
  // of a head, no actor.
  assert.deepEqual(
    [...new Set([...code.matchAll(/(?<![\w/.-])(?:github|inputs|needs|steps|runner|vars|env|secrets|matrix|job|strategy|event)\.[A-Za-z0-9_.-]+/g)].map((m) => m[0]))].sort(),
    [
      'github.event_name',
      'github.ref',
      'github.repository',
      'github.token',
      'inputs.head',
      'inputs.pr',
      'needs.gate.outputs.inputs_ok',
      'needs.gate.outputs.paid',
      'needs.gate.result',
      'needs.review.outputs.comment',
      'needs.review.outputs.verdict_artifact_id',
      'needs.review.result',
      'runner.temp',
      'steps.inputs.outputs.inputs_ok',
      'steps.paid.outputs.paid',
      'steps.review.outputs.comment',
      'steps.upload.outputs.artifact-id',
      'vars.CI_REVIEWER_PAID',
    ],
  );
  // No expression is pasted into a script: a script reads its values from the
  // environment, so no value can become script text.
  assert.deepEqual(
    code.split('\n').filter((line) => /^\s+(?:- )?run:/.test(line)).map((line) => line.trim()),
    Array(8).fill('run: |'),
    'three gate steps, the ledger, Review, the token folder, the post step and the bare line',
  );
  for (const step of [...CI_REVIEWER_GATE_STEPS, ...CI_REVIEWER_REVIEW_STEPS, ...CI_REVIEWER_POST_STEPS]) {
    if (!step.startsWith('name: ') || step === 'name: Upload the verdict' || step === 'name: Download the verdict') continue;
    assert.equal(namedStepScript(w, step.slice('name: '.length)).includes('${{'), false, `${step}: an expression in the script`);
  }
});

test('CI reviewer v2: the gate checks the two inputs whole, reads the paid switch, and has no access to the pull request', () => {
  const w = read(CI_REVIEWER);
  const rawGate = rawJobBlock(w, 'gate');
  // The gate reads the dispatch inputs and the paid switch, and nothing else:
  // no token, no checkout and no account table. Main's runner reads the table.
  assert.deepEqual(jobStepIds(rawGate), CI_REVIEWER_GATE_STEPS);
  assert.doesNotMatch(rawGate, /uses:/);
  assert.doesNotMatch(rawGate, /github\.token|GH_TOKEN|GITHUB_TOKEN|\bgh\b|\bnode\b/);
  assert.doesNotMatch(rawGate, /concurrency:/);
  assert.match(rawGate, /^ {4}runs-on: depot-ubuntu-24\.04\n {4}timeout-minutes: 5\n/m);
  assert.deepEqual(
    [...rawGate.matchAll(/^ {6}([a-z_]+): \$\{\{ steps\.([a-z]+)\.outputs\.([a-z_]+) \}\}$/gm)].map((m) => m.slice(1, 4).join(' ')),
    ['paid paid paid', 'inputs_ok inputs inputs_ok'],
  );
  assert.deepEqual(stepEnvLines(stepBlock(rawGate, 'Check the dispatch inputs')), [
    'CI_REVIEWER_HEAD: ${{ inputs.head }}',
    'CI_REVIEWER_PR: ${{ inputs.pr }}',
  ]);
  assert.match(stepBlock(rawGate, 'Refuse a bad dispatch input'), /^ {8}if: steps\.inputs\.outputs\.inputs_ok != 'yes'$/m);
  assert.match(namedStepScript(w, 'Refuse a bad dispatch input'), /NO VERDICT \(bad input\)/);

  const checkInputs = namedStepScript(w, 'Check the dispatch inputs');
  assert.match(checkInputs, /\[\[ \$CI_REVIEWER_HEAD =~ \^\[0-9a-f\]\{40\}\$ \]\]/);
  assert.match(checkInputs, /\[\[ \$CI_REVIEWER_PR =~ \^\[0-9\]\+\$ \]\]/);
  assert.doesNotMatch(checkInputs, /grep -Eq/);
  const answer = (head, pr) => {
    const dir = mkdtempSync(join(tmpdir(), 'ci-reviewer-inputs-'));
    try {
      const output = join(dir, 'output');
      writeFileSync(output, '');
      const result = runCiReviewerScript(checkInputs, {
        cwd: dir,
        env: { PATH: process.env.PATH, GITHUB_OUTPUT: output, CI_REVIEWER_HEAD: head, CI_REVIEWER_PR: pr },
      });
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
      return readFileSync(output, 'utf8');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const goodHead = 'a'.repeat(40);
  assert.equal(answer(goodHead, '6969'), 'inputs_ok=yes\n');
  for (const [head, pr] of [
    [`${goodHead}\nmain`, '6969'],
    [goodHead, '6969\nx'],
    ['A'.repeat(40), '6969'],
    ['a'.repeat(39), '6969'],
    ['a'.repeat(41), '6969'],
    [goodHead, '69a'],
    [goodHead, ''],
    [goodHead, '-1'],
    ['main', '6969'],
    ['refs/pull/6969/head', '6969'],
    ['', '6969'],
  ]) {
    assert.equal(answer(head, pr), 'inputs_ok=no\n', `head ${JSON.stringify(head)}, pr ${JSON.stringify(pr)}`);
  }
  // Both later jobs wait for the gate's answer about the inputs.
  assert.match(rawJobBlock(w, 'review'), /needs\.gate\.outputs\.inputs_ok == 'yes'/);
  assert.match(rawJobBlock(w, 'post'), /needs\.gate\.outputs\.inputs_ok == 'yes'/);
});

// The gate's own paid step, run on one value of the variable. It returns the
// whole output file.
const ciReviewerPaidAnswer = (value) => {
  const script = namedStepScript(read(CI_REVIEWER), 'Read the paid switch');
  const dir = mkdtempSync(join(tmpdir(), 'ci-reviewer-paid-'));
  try {
    const output = join(dir, 'output');
    writeFileSync(output, '');
    const env = { PATH: process.env.PATH, HOME: dir, GITHUB_OUTPUT: output };
    if (value !== undefined) env.CI_REVIEWER_PAID = value;
    const run = runCiReviewerScript(script, { cwd: dir, env });
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    assert.equal(`${run.stdout}${run.stderr}`, '');
    return readFileSync(output, 'utf8');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('CI reviewer v2: the paid switch is on only for the exact word on, and the one job with the grant starts only when it is', () => {
  const w = read(CI_REVIEWER);
  const rawGate = rawJobBlock(w, 'gate');
  const rawReview = rawJobBlock(w, 'review');
  // One variable, read in one gate step, handed on as one output.
  assert.match(rawGate, /^ {6}paid: \$\{\{ steps\.paid\.outputs\.paid \}\}$/m);
  const step = stepBlock(rawGate, 'Read the paid switch');
  assert.match(step, /^ {8}id: paid$/m);
  assert.deepEqual(stepEnvLines(step), ['CI_REVIEWER_PAID: ${{ vars.CI_REVIEWER_PAID }}']);
  // The paid switch is the workflow's only variable: the header names it, and
  // the gate reads it.
  assert.deepEqual([...w.matchAll(/\bvars\.([A-Za-z0-9_]+)/g)].map((m) => m[1]), [
    'CI_REVIEWER_PAID',
    'CI_REVIEWER_PAID',
  ]);
  // The gate's answer is read in four places: it is one clause of the review
  // job's `if:`, of the post job's, and of the post job's last step's (R3-1 of
  // the scripts review at bbbbd77: that step runs under always() and the
  // gate's two conditions), and main's runner gets it again and checks it itself.
  assert.deepEqual(
    w.split('\n').filter((line) => line.includes('needs.gate.outputs.paid')).map((line) => line.trim()),
    [CI_REVIEWER_REVIEW_IF, 'CI_REVIEWER_PAID: ${{ needs.gate.outputs.paid }}', CI_REVIEWER_POST_IF, CI_REVIEWER_BARE_STEP_IF],
  );

  // The whole output file is compared, so a second line cannot override it.
  assert.equal(ciReviewerPaidAnswer('on'), 'paid=on\n');
  const offValues = [undefined, '', 'off', 'ON', 'On', 'on ', ' on', 'true', '1', 'yes', 'on\noff', 'off\non'];
  for (const value of offValues) {
    assert.equal(ciReviewerPaidAnswer(value), 'paid=off\n', `CI_REVIEWER_PAID=${JSON.stringify(value)}`);
  }

  // From the variable to the job. The clause list has no `||` and no bracket,
  // so the paid check is not one side of a choice.
  const clauses = ciReviewerClauses(rawReview, CI_REVIEWER_REVIEW_IF);
  assert.deepEqual(clauses, [
    'always()',
    '!cancelled()',
    "github.event_name == 'workflow_dispatch'",
    "github.ref == 'refs/heads/main'",
    "needs.gate.result == 'success'",
    "needs.gate.outputs.inputs_ok == 'yes'",
    "needs.gate.outputs.paid == 'on'",
  ]);
  assert.match(rawReview, /^ {4}needs: \[gate\]$/m);
  const dispatch = {
    'github.event_name': 'workflow_dispatch',
    'github.ref': 'refs/heads/main',
    'needs.gate.result': 'success',
    'needs.gate.outputs.inputs_ok': 'yes',
  };
  const paidWord = (value) => /^paid=([a-z]+)\n$/.exec(ciReviewerPaidAnswer(value))?.[1];
  assert.equal(ciReviewerStarts(clauses, { ...dispatch, 'needs.gate.outputs.paid': paidWord('on') }), true);
  for (const value of offValues) {
    assert.equal(
      ciReviewerStarts(clauses, { ...dispatch, 'needs.gate.outputs.paid': paidWord(value) }),
      false,
      `the review job starts with CI_REVIEWER_PAID=${JSON.stringify(value)}`,
    );
  }
  // A gate that gave no answer starts nothing either.
  assert.equal(ciReviewerStarts(clauses, dispatch), false);
  assert.equal(ciReviewerStarts(clauses, { ...dispatch, 'needs.gate.outputs.paid': '' }), false);
  // No other job holds the grant, so with the switch off no job of the run does.
  assert.equal(stripComments(w).split('id-token').length - 1, 1);
  assert.match(rawReview, /^ {6}id-token: write$/m);
  // The post job starts only when the gate read the switch as on. With the
  // switch off the review job writes no word, and the post job does not
  // start either: no line is posted for a review that never ran.
  const rawPost = rawJobBlock(w, 'post');
  assert.deepEqual(
    rawPost.split('\n').filter((line) => /^ {4}if: /.test(line)).map((line) => line.trim()),
    [CI_REVIEWER_POST_IF],
  );
  assert.match(rawPost, /^ {4}needs: \[gate, review\]$/m);
  const postIf = CI_REVIEWER_POST_IF.slice('if: '.length);
  const noWord = { 'needs.gate.outputs.inputs_ok': 'yes', 'needs.review.outputs.comment': '' };
  assert.equal(ciReviewerIfHolds(postIf, { ...noWord, 'needs.gate.outputs.paid': paidWord('on') }), true);
  for (const value of offValues) {
    assert.equal(
      ciReviewerIfHolds(postIf, { ...noWord, 'needs.gate.outputs.paid': paidWord(value) }),
      false,
      `the post job starts with CI_REVIEWER_PAID=${JSON.stringify(value)}`,
    );
  }
  assert.equal(ciReviewerIfHolds(postIf, { ...noWord, 'needs.gate.outputs.paid': '' }), false);
});

test('CI reviewer v2: the workflow names no key, no secret and no token variable', () => {
  const w = read(CI_REVIEWER);
  // Not even as an empty string: a leftover key or auth token wins over
  // federation, and so does an explicit profile.
  for (const name of [
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_API_KEY_CI_REVIEW_',
    'ANTHROPIC_PROFILE',
    'ANTHROPIC_SCOPE',
    'ANTHROPIC_',
    'CLAUDE_',
    'ACTIONS_ID_TOKEN_REQUEST',
    'ACTIONS_RUNTIME_TOKEN',
    'DEPOT_',
    'NODE_OPTIONS',
    'secrets.',
    ...CI_REVIEWER_RETIRED_KEY_NAMES,
  ]) {
    assert.equal(w.includes(name), false, `the workflow names ${name}`);
  }
  assert.doesNotMatch(stripComments(w), /\bsecrets\b/i);
  assert.doesNotMatch(w, /mcp/i);
  // The token must not reach a log: no shell trace and no mask command.
  assert.doesNotMatch(w, /set -[a-zA-Z]*x|xtrace|::add-mask::|ACTIONS_STEP_DEBUG|ACTIONS_RUNNER_DEBUG/);
  // The job token is named in five places, each a step that calls GitHub: the
  // ledger read, the runner's read of the pull request, the post step, and
  // the bare line of a review with no ledger line.
  assert.deepEqual(
    w.split('\n').filter((line) => line.includes('github.token')).map((line) => line.trim()),
    [
      'GH_TOKEN: ${{ github.token }}',
      'CI_REVIEWER_GITHUB_TOKEN: ${{ github.token }}',
      'GH_TOKEN: ${{ github.token }}',
      'CI_REVIEWER_GITHUB_TOKEN: ${{ github.token }}',
      'GH_TOKEN: ${{ github.token }}',
    ],
  );
  // The account table names no key either.
  const table = JSON.parse(read('scripts/ci-reviewer/accounts.json'));
  for (const account of table.accounts) {
    assert.equal('secret_name' in account, false, `${account.label} names a key`);
    assert.equal(w.includes(account.label), false, `the workflow names the account ${account.label}`);
  }

  const readmeRows = read(DEPOT_WORKFLOWS_README).split('\n').filter((line) => line.startsWith('| `ci-reviewer.yml` |'));
  assert.equal(readmeRows.length, 1, 'README must keep one ci-reviewer.yml row');
  const [readmeRow] = readmeRows;
  for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', ...CI_REVIEWER_RETIRED_KEY_NAMES]) {
    assert.equal(readmeRow.includes(name), false, `the README row names ${name}`);
  }
  assert.equal(readmeRow.split(' | ')[1], 'manual from `main` only (`pr`, exact `head`)', 'the trigger cell: no pull request event');
  assert.equal(/PR →|pull_request|dry run/.test(readmeRow), false);
  assert.match(readmeRow, /only the `review` job has `id-token: write`/);
  assert.match(readmeRow, /the `post` job writes the comment after `main`'s own re-check, and has no `id-token`/);
  assert.match(readmeRow, /CI_REVIEWER_PAID/);
  assert.match(readmeRow, /scripts\/ci-reviewer\/accounts\.json/);
  assert.match(readmeRow, /\| none \(OIDC → Claude API, workload identity federation\) \|$/);
});

// GOGOCASH's four federation ids, from Fronk's Console setup of 25 November
// 2026. They are identifiers, not secrets.
const CI_REVIEWER_GOGOCASH_IDS = {
  federation_rule_id: 'fdrl_01CSoFkv4z4fR2oGxCkmsRs8',
  organization_id: 'b903e459-eac2-456b-937c-c2aff784aac0',
  service_account_id: 'svac_01XwgEV5VoXFreeX6bsc78po',
  workspace_id: 'wrkspc_01J46kCFxFQ2KVhWwdTo1NW4',
};

test('CI reviewer v2: the shipped table enables GOGOCASH alone, with its four federation ids, and every other account ships disabled, with empty ids', () => {
  const tableText = read('scripts/ci-reviewer/accounts.json');
  const raw = JSON.parse(tableText);
  assert.ok(Array.isArray(raw.accounts) && raw.accounts.length > 0);
  const isoDate = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/;
  assert.match(raw.ledger_since, isoDate);
  const labels = raw.accounts.map((account) => account.label);
  const priorities = raw.accounts.map((account) => account.priority);
  assert.equal(new Set(labels).size, labels.length);
  assert.equal(new Set(priorities).size, priorities.length);
  assert.ok(labels.includes('GOGOCASH'), 'the table must hold GOGOCASH');
  for (const account of raw.accounts) {
    assert.match(account.label, /^[A-Z0-9_]{2,20}$/);
    // GOGOCASH is the one account on, with the four ids of Fronk's Console
    // setup. Every other account ships disabled, with empty ids. Turning an
    // account on or off, or changing an id, is a change of its own that
    // edits this test.
    const on = account.label === 'GOGOCASH';
    assert.strictEqual(account.enabled, on, `${account.label} must ship ${on ? 'enabled' : 'disabled'}`);
    for (const id of ['federation_rule_id', 'organization_id', 'service_account_id', 'workspace_id']) {
      const want = on ? CI_REVIEWER_GOGOCASH_IDS[id] : '';
      assert.strictEqual(account[id], want, `${account.label}.${id} must ship ${on ? 'as the Console set it' : 'empty'}`);
    }
    assert.ok(Array.isArray(account.credits));
    for (const credit of account.credits) assert.match(credit.use_until, isoDate);
  }
  const walkNumbers = (value) => {
    if (typeof value === 'number') assert.ok(value >= 0);
    else if (value && typeof value === 'object') {
      for (const child of Object.values(value)) walkNumbers(child);
    }
  };
  walkNumbers(raw);
  assert.doesNotMatch(tableText, /2027-04-15/);
  assert.doesNotMatch(tableText, /Promotional/);
  assert.doesNotMatch(tableText, /CREDIT_EXPIRES/);

  // The same, as main's own code reads it: GOGOCASH is the one row it would
  // use, and a selection picks GOGOCASH even when every credential check says yes.
  const table = loadReviewerTable();
  assert.equal(table.ok, true);
  const rows = classifyReviewerAccounts(table.accounts);
  assert.equal(rows.length, raw.accounts.length);
  assert.deepEqual(rows.filter((row) => row.skip === null).map((row) => row.account.label), ['GOGOCASH']);
  for (const capCents of [150, 500]) {
    const picked = selectReviewerAccount({
      table,
      tally: null,
      now: new Date('2026-11-24T12:00:00Z'),
      capCents,
      hasCredential: () => true,
      ledgerFlag: 'ok',
    });
    assert.equal(picked.ok, true, `cap ${capCents}`);
    assert.equal(picked.account, 'GOGOCASH', `cap ${capCents}`);
  }
});

test('CI reviewer v2: the model gets no tool: tools [], allowedTools [], mcpServers {}, settingSources [] and one turn, whatever the caller passes', () => {
  const controller = new AbortController();
  const options = buildReviewerSdkOptions({
    cwd: '/nowhere',
    env: { PATH: '/usr/bin' },
    model: 'claude-opus-5-5',
    abortController: controller,
    maxBudgetUsd: 5,
    systemPrompt: 'brief',
    // What a caller might add. None of it may come through.
    tools: ['Read', 'Bash'],
    allowedTools: ['Read'],
    mcpServers: { files: { command: 'x' } },
    settingSources: ['project'],
    maxTurns: 50,
    permissionMode: 'bypassPermissions',
    skills: ['a'],
    plugins: ['b'],
    agents: { c: {} },
    verbatimPrompts: false,
  });
  // The user message holds text of the pull request. The CLI is told to send it
  // as written: it does not read it for @ mentions or slash commands, and so
  // copies no word of it into a message of its own, outside the marked blocks.
  assert.strictEqual(options.verbatimPrompts, true);
  assert.deepEqual(options.tools, []);
  assert.deepEqual(options.allowedTools, []);
  assert.deepEqual(options.mcpServers, {});
  assert.deepEqual(options.settingSources, []);
  assert.strictEqual(options.maxTurns, 1);
  assert.strictEqual(options.strictMcpConfig, true);
  assert.deepEqual(options.skills, []);
  assert.deepEqual(options.plugins, []);
  assert.deepEqual(options.agents, {});
  assert.strictEqual(options.permissionMode, 'default');
  for (const name of ['Read', 'Grep', 'Glob', 'Bash', 'Write', 'Edit', 'WebFetch', 'WebSearch', 'Agent', 'Skill', 'ToolSearch']) {
    assert.ok(options.disallowedTools.includes(name), `${name} must be on the deny list`);
  }

  // The runner builds its one request from those options and adds none of its own.
  const runner = read('scripts/ci-reviewer/runner.mjs');
  assert.equal(runner.split('buildSdkOptions(').length - 1, 1);
  assert.match(runner, /^ {6}options: buildSdkOptions\(\{$/m);
  assert.doesNotMatch(runner, /\b(?:tools|allowedTools|disallowedTools|mcpServers|settingSources|maxTurns|permissionMode|canUseTool)\s*:/);
  assert.doesNotMatch(runner, /\b(?:allowedTools|disallowedTools|mcpServers|settingSources|maxTurns|permissionMode|canUseTool|strictMcpConfig|verbatimPrompts)\b/);
  assert.doesNotMatch(runner, /\brequest\s*\.\s*options\b/, 'the options are not changed after they are built');
  // Version 1 gave the model Read, Grep and Glob behind a path guard. Both are gone.
  assert.equal(exists('scripts/ci-reviewer/path-guard.mjs'), false);
  assert.equal(exists('scripts/ci-reviewer/path-guard.test.mjs'), false);
  // The workflow itself can add no tool: it names none, and it hands the
  // runner no setting but the seven values of the Review step.
  assert.doesNotMatch(read(CI_REVIEWER), /mcp|allowedTools|settingSources|maxTurns/i);
});

test('CI reviewer v2: the review job is the fixed step list, and its one runner step is given seven values', () => {
  const w = read(CI_REVIEWER);
  const rawReview = rawJobBlock(w, 'review');
  const reviewJob = jobBlock(w, 'review');
  // Every step here holds the token request credential, so no step can be
  // added, dropped or moved without changing this list.
  assert.deepEqual(jobStepIds(rawReview), CI_REVIEWER_REVIEW_STEPS);
  assert.match(rawReview, /^ {4}runs-on: depot-ubuntu-24\.04$/m);
  // The runner's own limits add up to 20 minutes, and it has one deadline for
  // the whole run. The job has more than that deadline: a job that reaches its
  // own limit writes nothing, so a paid review would leave no cost.
  const timeout = Number(/^ {4}timeout-minutes: ([0-9]+)$/m.exec(rawReview)?.[1]);
  assert.ok(timeout >= 25, `the review job needs 25 minutes or more, it has ${timeout}`);
  assert.equal(timeout, 30);
  const runnerSource = read('scripts/ci-reviewer/runner.mjs');
  const deadline = Number(/^const OVERALL_TIMEOUT_MS = ([0-9]+) \* 60 \* 1000;$/m.exec(runnerSource)?.[1]);
  assert.equal(deadline, 24);
  assert.ok(deadline + 5 <= timeout, `the deadline of the runner (${deadline} minutes) must leave the job 5 minutes`);
  // The mark the step looks for is the one the runner writes.
  assert.match(runnerSource, /^const STARTED_MARK = 'call-started';$/m);
  assert.equal(namedStepScript(w, 'Review').split('"$OUT/call-started"').length - 1, 2);

  // What each step is given. Nothing here can add a tool, a model setting or
  // a credential: main's runner and main's account table decide those.
  assert.doesNotMatch(w, /^env:/m);
  assert.doesNotMatch(rawReview, /^ {4}(?:env|container|services|defaults|strategy|environment):/m);
  const given = Object.fromEntries(
    CI_REVIEWER_REVIEW_STEPS
      .filter((id) => id.startsWith('name: '))
      .map((id) => id.slice('name: '.length))
      .map((name) => [name, stepEnvLines(stepBlock(rawReview, name))]),
  );
  assert.deepEqual(given, {
    'Read the verdict ledger': ['GH_TOKEN: ${{ github.token }}'],
    Review: [
      'GITHUB_TOKEN: ""',
      'GH_TOKEN: ""',
      'CI_REVIEWER_EVENT: ${{ github.event_name }}',
      'CI_REVIEWER_REF: ${{ github.ref }}',
      'CI_REVIEWER_PAID: ${{ needs.gate.outputs.paid }}',
      'CI_REVIEWER_PR: ${{ inputs.pr }}',
      'CI_REVIEWER_HEAD: ${{ inputs.head }}',
      'CI_REVIEWER_GITHUB_TOKEN: ${{ github.token }}',
      'CI_REVIEWER_OUT: ${{ runner.temp }}/ci-reviewer-out',
    ],
    'Upload the verdict': [],
    'Remove the token folder': [],
  });
  // The two actions before the scripts get one input each, and no env.
  assert.deepEqual(ciReviewerUsesStep(rawReview, 'actions/setup-node@'), [
    `      - ${CI_REVIEWER_SETUP_NODE}`,
    '        with:',
    '          node-version: "26.5.1"',
    '          # Installs nothing, so skip the npm cache lookup (#4079).',
    '          package-manager-cache: false',
  ]);
  assert.equal((rawReview.match(/^ {8}env:$/gm) ?? []).length, 2, 'the ledger step and Review, and no other step, have an env block');

  const expressions = [...rawReview.matchAll(/\$\{\{ ([^}]+) \}\}/g)].map((m) => m[1]);
  assert.equal(rawReview.split('${{').length - 1, expressions.length);
  assert.deepEqual([...new Set(expressions)].sort(), [
    'github.event_name',
    'github.ref',
    'github.token',
    'inputs.head',
    'inputs.pr',
    'needs.gate.outputs.paid',
    'runner.temp',
    'steps.review.outputs.comment',
    'steps.upload.outputs.artifact-id',
  ]);
  assert.deepEqual(
    rawReview.split('\n').filter((line) => /^\s*if: /.test(line)).map((line) => line.trim()),
    [CI_REVIEWER_REVIEW_IF, 'if: success()', 'if: always()'],
  );

  // Main's runner starts once, in the Review step, from the checkout of main,
  // with no argument. The two other node calls are the ledger step's inline
  // readers, which load no file.
  assert.deepEqual(
    rawReview.split('\n').filter((line) => /(?:^|\s)node(?:\s|$)/.test(line) && !/^\s*#/.test(line)).map((line) => line.trim()),
    [
      "node --input-type=module -e '",
      'printf \'%s\' "$body" | node --input-type=module -e \'',
      'node scripts/ci-reviewer/runner.mjs',
    ],
  );
  assert.equal(namedStepScript(w, 'Review').split('runner.mjs').length - 1, 1);
  assert.doesNotMatch(reviewJob, /\b(?:npx|npm|yarn|pnpm|bun|deno|corepack|python3?|curl|wget|eval|source|sudo|make)\b/);
  assert.doesNotMatch(reviewJob, /\b(?:bash|sh) -c\b/);

  // The only words this job writes for a later job are post, skip and
  // redacted. It sets no environment and no PATH for a later step.
  assert.doesNotMatch(rawReview, /GITHUB_ENV|GITHUB_PATH/);
  assert.deepEqual(
    [...new Set(rawReview.split('\n').filter((line) => line.includes('GITHUB_OUTPUT')).map((line) => line.trim()))].sort(),
    [
      'echo "comment=post" >> "$GITHUB_OUTPUT"',
      'echo "comment=redacted" >> "$GITHUB_OUTPUT"',
      'echo "comment=skip" >> "$GITHUB_OUTPUT"',
    ],
  );
  assert.deepEqual(
    [...rawReview.matchAll(/^ {6}([a-z_]+): \$\{\{ steps\.([a-z]+)\.outputs\.([a-z-]+) \}\}$/gm)].map((m) => m.slice(1, 4).join(' ')),
    ['comment review comment', 'verdict_artifact_id upload artifact-id'],
  );

  // Depot Cache is repo-scoped and any pull request job can write to it, so
  // the job that holds id-token reads none of it. The one line that says
  // cache turns setup-node's lookup off. It downloads nothing either: it
  // reads no file another job wrote.
  assert.deepEqual(
    reviewJob.split('\n').filter((line) => /cache/i.test(line)).map((line) => line.trim()),
    ['package-manager-cache: false'],
  );
  assert.deepEqual([...reviewJob.matchAll(/uses: (\S+)/g)].map((m) => m[1]), [
    'actions/setup-node@820762786026740c76f36085b0efc47a31fe5020',
    'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
    'actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a',
  ]);
  // One upload, of the verdict folder alone. The token folder is its sibling
  // under RUNNER_TEMP, so the temp root or a wildcard must never be uploaded.
  const upload = stepBlock(rawReview, 'Upload the verdict');
  assert.match(upload, /^ {8}id: upload$/m);
  assert.deepEqual(
    upload.split('\n').filter((line) => /^ {10}\S/.test(line)).map((line) => line.trim()),
    ['name: ci-reviewer-verdict', 'path: ${{ runner.temp }}/ci-reviewer-out', 'if-no-files-found: ignore'],
  );
  // One paid review at a time, and a review that has started is never cancelled by a newer one.
  assert.match(rawReview, /^ {4}concurrency:\n {6}group: ci-reviewer-paid\n {6}cancel-in-progress: false\n/m);
  assert.doesNotMatch(w, /cancel-in-progress: true/);
});

// A stand-in runner. It records how it was started, then does what `STUB_MODE` says.
const CI_REVIEWER_STUB_RUNNER = [
  "import fs from 'node:fs';",
  "import path from 'node:path';",
  "fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }) + '\\n');",
  'const out = process.env.CI_REVIEWER_OUT;',
  "const write = (name, text) => fs.writeFileSync(path.join(out, name), text);",
  'const mode = process.env.STUB_MODE;',
  "if (mode === 'post') {",
  "  write('verdict.txt', 'VERDICT: PASS\\n');",
  "  write('summary.txt', 'account BH1, credit c, model m, cost_usd 1.25, VERDICT: PASS\\n');",
  "  write('comment.txt', 'the comment\\n');",
  "  write('post.txt', 'post\\n');",
  "} else if (mode === 'skip') {",
  "  write('verdict.txt', 'NO VERDICT (tier)\\n');",
  "  write('summary.txt', 'account none, credit none, model none, cost_usd 0, NO VERDICT (tier)\\n');",
  "  write('post.txt', 'skip\\n');",
  "} else if (mode === 'redacted') {",
  "  write('summary.txt', 'must never reach the summary\\n');",
  "  write('post.txt', 'redacted\\n');",
  '  process.exit(1);',
  "} else if (mode === 'crash') {",
  // Half-written files and a red exit, with no decision: post.txt is still the step's own.
  "  write('summary.txt', 'half written\\n');",
  "  write('comment.txt', 'left behind\\n');",
  '  process.exit(3);',
  "} else if (mode === 'post-then-crash') {",
  // The whole decision was written, and then the process failed.
  "  write('verdict.txt', 'VERDICT: PASS\\n');",
  "  write('summary.txt', 'account BH1, credit c, model m, cost_usd 1.25, VERDICT: PASS\\n');",
  "  write('comment.txt', 'the comment\\n');",
  "  write('post.txt', 'post\\n');",
  '  process.exit(3);',
  "} else if (mode === 'killed-after-the-call') {",
  // The model call had started, and the process is gone before it wrote a decision.
  "  write('call-started', 'started\\n');",
  "  write('summary.txt', 'half written\\n');",
  "  write('comment.txt', 'left behind\\n');",
  "  process.kill(process.pid, 'SIGKILL');",
  "} else if (mode === 'post-with-the-mark') {",
  "  write('call-started', 'started\\n');",
  "  write('verdict.txt', 'VERDICT: PASS\\n');",
  "  write('summary.txt', 'account BH1, credit c, model m, cost_usd 1.25, VERDICT: PASS\\n');",
  "  write('comment.txt', 'the comment\\n');",
  "  write('post.txt', 'post\\n');",
  "} else if (mode === 'redacted-with-the-mark') {",
  "  write('call-started', 'started\\n');",
  "  write('post.txt', 'redacted\\n');",
  "  process.exit(1);",
  "} else if (mode === 'ended-after-the-call') {",
  // The same, with a clean exit: the runner's own last line of defence wrote only its line.
  "  write('call-started', 'started\\n');",
  "  write('verdict.txt', 'NO VERDICT (error: runner)\\n');",
  '}',
  '',
].join('\n');

// Run the Review step's own script against a stand-in runner in the checkout.
const runCiReviewerReviewStep = (mode, { withRunner = true, leftOver = null } = {}) => {
  const script = namedStepScript(read(CI_REVIEWER), 'Review');
  const files = withRunner ? { 'scripts/ci-reviewer/runner.mjs': CI_REVIEWER_STUB_RUNNER } : { 'scripts/keep.txt': 'x\n' };
  return withCiReviewerScratch(files, ({ dir, work, runnerTemp, commands, text }) => {
    const log = join(dir, 'runner.log');
    const out = join(runnerTemp, 'ci-reviewer-out');
    if (leftOver !== null) {
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, leftOver), 'left by an earlier run\n');
    }
    const run = runCiReviewerScript(script, {
      cwd: work,
      env: {
        PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
        HOME: dir,
        TMPDIR: dir,
        RUNNER_TEMP: runnerTemp,
        ...commands,
        CI_REVIEWER_OUT: out,
        STUB_LOG: log,
        STUB_MODE: mode,
      },
    });
    return {
      status: run.status,
      work,
      log: text(log),
      output: text(commands.GITHUB_OUTPUT),
      summary: text(commands.GITHUB_STEP_SUMMARY),
      otherCommands: `${text(commands.GITHUB_ENV)}${text(commands.GITHUB_PATH)}`,
      files: existsSync(out) ? readdirSync(out).sort() : [],
      verdict: text(join(out, 'verdict.txt')),
      post: text(join(out, 'post.txt')),
    };
  });
};

test('CI reviewer v2: the Review step starts main\'s runner once, with no argument, and hands on only post, skip or redacted', () => {
  const posted = runCiReviewerReviewStep('post');
  assert.equal(posted.status, 0);
  assert.equal(posted.output, 'comment=post\n');
  // Started once, from the checkout, with no argument: the pull request is
  // named in the environment only.
  assert.equal(posted.log, `${JSON.stringify({ argv: [], cwd: posted.work })}\n`);
  assert.equal(posted.summary, '### CI reviewer\naccount BH1, credit c, model m, cost_usd 1.25, VERDICT: PASS\n');
  assert.deepEqual(posted.files, ['comment.txt', 'post.txt', 'summary.txt', 'verdict.txt']);
  assert.equal(posted.otherCommands, '');

  const skipped = runCiReviewerReviewStep('skip');
  assert.equal(skipped.status, 0);
  assert.equal(skipped.output, 'comment=skip\n');
  assert.equal(skipped.post, 'skip\n');

  // Redacted: the post job gets the one word, and nothing of the run reaches
  // the job summary. The step is green: the post job needs this job's output,
  // and it is the post job that ends red.
  const redacted = runCiReviewerReviewStep('redacted');
  assert.equal(redacted.status, 0);
  assert.equal(redacted.output, 'comment=redacted\n');
  assert.equal(redacted.summary, '');

  // A runner that fails with no decision and before the model call posts
  // nothing: its half-written files are replaced, and the comment it left is removed.
  const crashed = runCiReviewerReviewStep('crash');
  assert.equal(crashed.status, 0);
  assert.equal(crashed.output, 'comment=skip\n');
  assert.equal(crashed.verdict, 'NO VERDICT (error: review)\n');
  assert.equal(crashed.post, 'skip\n');
  assert.deepEqual(crashed.files, ['post.txt', 'summary.txt', 'verdict.txt']);
  assert.equal(crashed.summary, '### CI reviewer\nNO VERDICT (error: review)\n');

  // A decision the runner wrote is handed on whatever its exit code. The review
  // was paid for, so its cost must reach the post job, which checks every file again.
  const late = runCiReviewerReviewStep('post-then-crash');
  assert.equal(late.status, 0);
  assert.equal(late.output, 'comment=post\n');
  assert.equal(late.post, 'post\n');
  assert.equal(late.verdict, 'VERDICT: PASS\n');
  assert.deepEqual(late.files, ['comment.txt', 'post.txt', 'summary.txt', 'verdict.txt']);

  // The model call had started and the runner is gone, with no decision. The
  // cost is not known, so the post job is told to post the bare line, which
  // the ledger counts at the most one review can cost. No half-written file is handed on.
  for (const mode of ['killed-after-the-call', 'ended-after-the-call']) {
    const lost = runCiReviewerReviewStep(mode);
    assert.equal(lost.status, 0, mode);
    assert.equal(lost.output, 'comment=redacted\n', mode);
    assert.equal(lost.post, 'redacted\n', mode);
    assert.deepEqual(lost.files, ['call-started', 'post.txt'], mode);
    assert.equal(lost.summary, '', mode);
  }
  // The mark counts only for this run. One left in the folder by an earlier run
  // is removed before the runner starts: a run that spent nothing is not billed.
  const stale = runCiReviewerReviewStep('skip', { leftOver: 'call-started' });
  assert.equal(stale.output, 'comment=skip\n');
  assert.equal(stale.post, 'skip\n');
  assert.equal(stale.files.includes('call-started'), false);
  const staleSilent = runCiReviewerReviewStep('silent', { leftOver: 'call-started' });
  assert.equal(staleSilent.output, 'comment=skip\n');
  // With a decision to post, a mark that is still there changes nothing: the
  // decision carries the cost. The runner removes its mark last, so a run that
  // stops between the two leaves both.
  const both = runCiReviewerReviewStep('post-with-the-mark');
  assert.equal(both.output, 'comment=post\n');
  assert.equal(both.post, 'post\n');
  assert.equal(both.verdict, 'VERDICT: PASS\n');
  assert.deepEqual(both.files, ['call-started', 'comment.txt', 'post.txt', 'summary.txt', 'verdict.txt']);
  // The runner found a secret shape after the call had started: redacted stays redacted.
  const redactedLate = runCiReviewerReviewStep('redacted-with-the-mark');
  assert.equal(redactedLate.output, 'comment=redacted\n');
  assert.equal(redactedLate.status, 0);

  // A runner that wrote nothing, and a checkout with no runner at all.
  const silent = runCiReviewerReviewStep('silent');
  assert.equal(silent.status, 0);
  assert.equal(silent.output, 'comment=skip\n');
  assert.equal(silent.post, 'skip\n');
  const missing = runCiReviewerReviewStep('post', { withRunner: false });
  assert.equal(missing.status, 0);
  assert.equal(missing.output, 'comment=skip\n');
  assert.equal(missing.verdict, 'NO VERDICT (error: review)\n');
  assert.equal(missing.log, null);
});

// The values a step's `env:` block gives a script, for one run. Every entry
// is read from the workflow itself, so a name the workflow writes and main's
// code does not read shows up in the test that uses this.
const ciReviewerStepEnv = (rawJob, stepName, context) => Object.fromEntries(
  stepEnvLines(stepBlock(rawJob, stepName)).map((line) => {
    const at = line.indexOf(': ');
    assert.notEqual(at, -1, `an env line this test cannot read: ${line}`);
    const written = line.slice(at + 2);
    const value = written === '""' ? '' : written.replace(/\$\{\{ ([^}]+) \}\}/g, (_whole, name) => {
      assert.ok(Object.hasOwn(context, name), `${stepName}: the test has no value for ${name}`);
      return context[name];
    });
    return [line.slice(0, at), value];
  }),
);
// Loaded into the runner's own process before anything else: every request it
// would make is written down and then refused, so no test reaches the network.
const CI_REVIEWER_NO_NETWORK = [
  "import fs from 'node:fs';",
  'globalThis.fetch = async (url, options = {}) => {',
  "  const sent = typeof options.headers?.Authorization === 'string' ? options.headers.Authorization : '';",
  '  fs.appendFileSync(process.env.STUB_FETCH_LOG, `${JSON.stringify({',
  '    url: String(url),',
  '    method: options.method,',
  '    withJobToken: sent === `Bearer ${process.env.CI_REVIEWER_GITHUB_TOKEN}`,',
  '  })}\\n`);',
  "  throw new Error('no network in this test');",
  '};',
  '',
].join('\n');

// The Review step's own script, starting main's real runner from this
// checkout, with the values the workflow's own env block gives it.
const runCiReviewerRealRunner = ({ context = {}, tokenRequest = true, ledger = 'ok' }) => {
  const w = read(CI_REVIEWER);
  const script = namedStepScript(w, 'Review');
  return withCiReviewerScratch({ 'no-network.mjs': CI_REVIEWER_NO_NETWORK }, ({ dir, work, runnerTemp, commands, text }) => {
    const fetchLog = join(dir, 'fetch.log');
    if (ledger !== null) {
      writeFileSync(join(runnerTemp, 'ci-reviewer-ledger.ok'), `${ledger}\n`);
      writeFileSync(join(runnerTemp, 'ci-reviewer-comments.json'), '[]\n');
    }
    const stepEnv = ciReviewerStepEnv(rawJobBlock(w, 'review'), 'Review', {
      'github.event_name': 'workflow_dispatch',
      'github.ref': 'refs/heads/main',
      'github.token': CI_REVIEWER_CANARY,
      'needs.gate.outputs.paid': 'on',
      'inputs.pr': '7',
      'inputs.head': 'a'.repeat(40),
      'runner.temp': runnerTemp,
      ...context,
    });
    const run = runCiReviewerScript(script, {
      cwd: repoRoot,
      env: {
        PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
        HOME: dir,
        TMPDIR: dir,
        RUNNER_TEMP: runnerTemp,
        GITHUB_REPOSITORY: 'o/r',
        NODE_OPTIONS: `--import=${pathToFileURL(join(work, 'no-network.mjs')).href}`,
        STUB_FETCH_LOG: fetchLog,
        ...(tokenRequest
          ? { ACTIONS_ID_TOKEN_REQUEST_URL: 'https://example.invalid/token', ACTIONS_ID_TOKEN_REQUEST_TOKEN: `request-${CI_REVIEWER_CANARY}` }
          : {}),
        ...commands,
        ...stepEnv,
      },
    });
    const out = join(runnerTemp, 'ci-reviewer-out');
    return {
      status: run.status,
      log: `${run.stdout ?? ''}${run.stderr ?? ''}`,
      line: (text(join(out, 'verdict.txt')) ?? '').split('\n')[0],
      post: text(join(out, 'post.txt')),
      output: text(commands.GITHUB_OUTPUT),
      requests: (text(fetchLog) ?? '').split('\n').filter(Boolean).map((entry) => JSON.parse(entry)),
      outFiles: existsSync(out) ? readdirSync(out).sort() : [],
      tokenFolders: readdirSync(runnerTemp).filter((name) => name.startsWith('ci-reviewer-oidc')),
    };
  });
};

test('CI reviewer v2: main\'s runner reads the workflow\'s own switches: a run that is not a paid dispatch from main makes no request', () => {
  // Each stop below comes before anything is read from GitHub and before any
  // token is asked for. The values come from the Review step's env block.
  const stops = [
    ['the paid switch is off', { context: { 'needs.gate.outputs.paid': 'off' } }, 'NO VERDICT (paused)'],
    ['the gate gave no answer', { context: { 'needs.gate.outputs.paid': '' } }, 'NO VERDICT (paused)'],
    ['the switch is another spelling of on', { context: { 'needs.gate.outputs.paid': 'ON' } }, 'NO VERDICT (paused)'],
    ['the event is a push', { context: { 'github.event_name': 'push' } }, 'NO VERDICT (not a dispatch from main)'],
    ['the event is a pull request', { context: { 'github.event_name': 'pull_request' } }, 'NO VERDICT (not a dispatch from main)'],
    ['the ref is another branch', { context: { 'github.ref': 'refs/heads/ci/ci-reviewer-v2' } }, 'NO VERDICT (not a dispatch from main)'],
    ['the ref is a pull request', { context: { 'github.ref': 'refs/pull/7/merge' } }, 'NO VERDICT (not a dispatch from main)'],
    ['the job has no token request', { tokenRequest: false }, 'NO VERDICT (no credentials)'],
    ['the ledger step wrote nothing', { ledger: null }, 'NO VERDICT (error: ledger)'],
    ['the ledger is unreadable', { ledger: 'unreadable' }, 'NO VERDICT (error: ledger)'],
    ['the checkout has no account table', { ledger: 'missing' }, 'NO VERDICT (no account)'],
  ];
  for (const [label, input, line] of stops) {
    const result = runCiReviewerRealRunner(input);
    assert.equal(result.status, 0, `${label}: ${result.log}`);
    assert.equal(result.line, line, label);
    assert.equal(result.log, `${line}\n`, label);
    assert.equal(result.output, 'comment=skip\n', label);
    assert.equal(result.post, 'skip\n', label);
    assert.deepEqual(result.requests, [], `${label}: a request was made`);
    assert.deepEqual(result.outFiles, ['post.txt', 'summary.txt', 'verdict.txt'], label);
    assert.deepEqual(result.tokenFolders, [], `${label}: a token folder was made`);
  }

  // The control: with every switch on, the first thing the runner does is one
  // GET of the pull request, with the job's read-only token. Here it is
  // refused, so the run ends before any token is asked for.
  const paid = runCiReviewerRealRunner({});
  assert.equal(paid.status, 0, paid.log);
  assert.deepEqual(paid.requests, [
    { url: 'https://api.github.com/repos/o/r/pulls/7', method: 'GET', withJobToken: true },
  ]);
  assert.equal(paid.line, 'NO VERDICT (error: github)');
  assert.equal(paid.output, 'comment=skip\n');
  assert.deepEqual(paid.tokenFolders, []);
  assert.equal(paid.log.includes(CI_REVIEWER_CANARY), false);
});

// Run the ledger step's own script against a stand-in `gh`. The step holds
// the token request credential in CI, so the canary stands in for it here.
const runCiReviewerLedgerStep = ({ tableText, payload, ghExit = 0 }) => {
  const script = namedStepScript(read(CI_REVIEWER), 'Read the verdict ledger');
  const files = tableText === null ? { 'scripts/keep.txt': 'x\n' } : { 'scripts/ci-reviewer/accounts.json': tableText };
  return withCiReviewerScratch(files, ({ dir, work, runnerTemp, bin, commands, text }) => {
    const ghLog = join(dir, 'gh-args.log');
    const payloadPath = join(dir, 'payload.json');
    writeFileSync(payloadPath, payload);
    writeCiReviewerGhStub(bin);
    const run = runCiReviewerScript(script, {
      cwd: work,
      env: {
        PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH}`,
        HOME: dir,
        TMPDIR: dir,
        RUNNER_TEMP: runnerTemp,
        GH_TOKEN: 'not-a-token',
        GITHUB_REPOSITORY: 'mygogocash/gogocash-monorepo',
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: CI_REVIEWER_CANARY,
        ACTIONS_ID_TOKEN_REQUEST_URL: `https://example.invalid/${CI_REVIEWER_CANARY}`,
        GH_STUB_LOG: ghLog,
        GH_STUB_PAYLOAD: payloadPath,
        GH_STUB_BODY: join(dir, 'gh-body.txt'),
        GH_STUB_EXIT: String(ghExit),
        ...commands,
      },
    });
    const listFiles = (folder) => readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath ?? entry.path, entry.name).slice(folder.length + 1))
      .sort();
    return {
      status: run.status,
      stdout: run.stdout ?? '',
      stderr: run.stderr ?? '',
      comments: text(join(runnerTemp, 'ci-reviewer-comments.json')),
      flag: text(join(runnerTemp, 'ci-reviewer-ledger.ok')),
      ghArgs: text(ghLog),
      runnerFiles: readdirSync(runnerTemp).sort(),
      workFiles: listFiles(work),
      fileCommands: Object.values(commands).map((file) => readFileSync(file, 'utf8')).join(''),
    };
  });
};
const CI_REVIEWER_LEDGER_TABLE = JSON.stringify({ version: 1, ledger_since: '2026-11-23T00:00:00Z', accounts: [] });
// Two pages, as `gh api --paginate --slurp` returns them. The bodies are what
// a hostile commenter could write.
const CI_REVIEWER_HOSTILE_PAGES = [
  [
    {
      id: 1,
      created_at: '2026-11-23T01:00:00Z',
      user: { login: 'one' },
      body: 'CI review VERDICT: PASS at 0000000\naccount BH1, credit API credit (Team), model claude-opus-5-5, cost_usd 1.25',
    },
    {
      id: 2,
      created_at: '2026-11-23T02:00:00Z',
      user: { login: 'two' },
      body: [
        '$(touch PWNED) `touch PWNED` ; touch PWNED ; \' " \\ ${GITHUB_ENV} $GITHUB_OUTPUT $ACTIONS_ID_TOKEN_REQUEST_TOKEN',
        '::add-mask::x',
        '::set-output name=comment::post',
        '::error::x',
        'comment=post',
      ].join('\n'),
    },
  ],
  [
    {
      id: 3,
      created_at: '2026-11-23T03:00:00Z',
      user: { login: 'three' },
      body: 'NODE_OPTIONS=--require ./x.cjs\n-e process.exit(7)\n\u0000\u001b[31m\u2028 EOF \'\n',
    },
  ],
];

test('CI reviewer v2: the ledger step runs fixed commands on fixed paths', () => {
  const script = namedStepScript(read(CI_REVIEWER), 'Read the verdict ledger');
  // Its only outputs are two files with fixed names, and it reads one file
  // with a fixed name: the account table of the checkout, which is main's.
  // It writes no file command and prints no comment text.
  // (`=>` in the inline readers is an arrow, not a redirect.)
  const redirects = (pattern) => [...new Set([...script.matchAll(pattern)].map((m) => m[1]))].sort();
  assert.deepEqual(redirects(/(?<![=>])>>?\s*("[^"]*"|[^\s)"]+)/g), ['"$comments"', '"$flag"', '/dev/null']);
  assert.deepEqual(redirects(/<\s*("[^"]*"|[^\s)"]+)/g), ['scripts/ci-reviewer/accounts.json']);
  assert.match(script, /^comments="\$RUNNER_TEMP\/ci-reviewer-comments\.json"$/m);
  assert.match(script, /^flag="\$RUNNER_TEMP\/ci-reviewer-ledger\.ok"$/m);
  assert.doesNotMatch(script, /GITHUB_(?:OUTPUT|ENV|PATH|STEP_SUMMARY)/);
  assert.doesNotMatch(script, /(?:^|[\s;|&(])(?:eval|echo|cat|tee|source|xargs)\s/m);
  // One read of the comment list, cut at the bound before it reaches a variable.
  assert.deepEqual(
    script.split('\n').filter((line) => /\bgh\b/.test(line)).map((line) => line.trim()),
    ['body="$(gh api --paginate --slurp "/repos/${GITHUB_REPOSITORY}/issues/comments?since=${since}&per_page=100" 2>/dev/null | head -c 33554432)"'],
  );

  const hostile = runCiReviewerLedgerStep({
    tableText: CI_REVIEWER_LEDGER_TABLE,
    payload: JSON.stringify(CI_REVIEWER_HOSTILE_PAGES),
  });
  assert.equal(hostile.status, 0, hostile.stderr);
  assert.equal(hostile.stdout, '');
  assert.equal(hostile.stderr, '');
  assert.equal(hostile.flag, 'ok\n');
  // The pages become one list, byte for byte. A list of pages left as it is
  // would hold no comment the runner can read, and so would count no spend.
  assert.equal(hostile.comments, JSON.stringify(CI_REVIEWER_HOSTILE_PAGES.flat()));
  assert.equal(
    hostile.ghArgs,
    'api\n--paginate\n--slurp\n/repos/mygogocash/gogocash-monorepo/issues/comments?since=2026-11-23T00:00:00Z&per_page=100\n',
  );
  assert.deepEqual(hostile.runnerFiles, ['ci-reviewer-comments.json', 'ci-reviewer-ledger.ok']);
  // Nothing is written into the checkout.
  assert.deepEqual(hostile.workFiles, ['scripts/ci-reviewer/accounts.json']);
  assert.equal(hostile.fileCommands, '');
  for (const field of ['stdout', 'stderr', 'comments', 'flag', 'ghArgs', 'fileCommands']) {
    assert.equal(hostile[field].includes(CI_REVIEWER_CANARY), false, `${field} holds the request credential`);
  }

  // Every failure says unreadable or missing and leaves an empty list. Spend
  // that cannot be read is never read as zero spend.
  const failures = [
    ['gh fails', { tableText: CI_REVIEWER_LEDGER_TABLE, payload: '[]', ghExit: 1 }, 'unreadable\n', true],
    ['the reply is not a list', { tableText: CI_REVIEWER_LEDGER_TABLE, payload: '{"message":"Not Found"}' }, 'unreadable\n', true],
    ['the reply is not JSON', { tableText: CI_REVIEWER_LEDGER_TABLE, payload: '[[' }, 'unreadable\n', true],
    ['the table has no ledger_since', { tableText: '{"version":1}', payload: '[]' }, 'unreadable\n', false],
    ['the ledger_since is not a date', { tableText: '{"version":1,"ledger_since":"2026-11-23T00:00:00Z&per_page=1"}', payload: '[]' }, 'unreadable\n', false],
    ['the table is not JSON', { tableText: '{', payload: '[]' }, 'unreadable\n', false],
    ['the checkout has no table', { tableText: null, payload: '[]' }, 'missing\n', false],
  ];
  for (const [label, input, flag, ghCalled] of failures) {
    const result = runCiReviewerLedgerStep(input);
    assert.equal(result.status, 0, `${label}: ${result.stderr}`);
    assert.equal(result.flag, flag, label);
    assert.equal(result.comments, '[]\n', label);
    assert.equal(result.ghArgs !== null, ghCalled, label);
    assert.equal(result.stdout, '', label);
    assert.equal(result.fileCommands, '', label);
    assert.equal(`${result.stderr}${result.comments}`.includes(CI_REVIEWER_CANARY), false, label);
  }
});

test('CI reviewer v2: the ledger step reads at most 32 MiB of comments, and a longer list is unreadable', () => {
  // JSON may hold any amount of blank space, so a list of a chosen size is cheap to build.
  const padded = (bytes) => `[[${' '.repeat(bytes - 4)}]]`;
  const mib = 1024 * 1024;
  const under = runCiReviewerLedgerStep({ tableText: CI_REVIEWER_LEDGER_TABLE, payload: padded(32 * mib) });
  assert.equal(under.status, 0, under.stderr);
  assert.equal(under.flag, 'ok\n');
  assert.equal(under.comments, '[]');
  // One byte more is cut, does not parse, and is never read as an empty ledger.
  for (const bytes of [32 * mib + 1, 40 * mib]) {
    const over = runCiReviewerLedgerStep({ tableText: CI_REVIEWER_LEDGER_TABLE, payload: padded(bytes) });
    assert.equal(over.status, 0, over.stderr);
    assert.equal(over.flag, 'unreadable\n', `${bytes} bytes`);
    assert.equal(over.comments, '[]\n', `${bytes} bytes`);
    assert.equal(over.stdout, '');
  }
});

test('CI reviewer v2: the last review step removes the token folder and prints nothing', () => {
  const w = read(CI_REVIEWER);
  const rawReview = rawJobBlock(w, 'review');
  assert.equal(jobStepIds(rawReview).at(-1), 'name: Remove the token folder');
  const step = stepBlock(rawReview, 'Remove the token folder');
  assert.match(step, /^ {8}if: always\(\)$/m);
  assert.doesNotMatch(step, /continue-on-error|working-directory|shell:|uses:/);
  const script = namedStepScript(w, 'Remove the token folder');
  assert.doesNotMatch(script, /\b(?:echo|printf|cat|ls|find|tee)\b/);
  assert.match(script, /^if \[ -n "\$\{RUNNER_TEMP:-\}" \]; then$/m);

  const dir = mkdtempSync(join(tmpdir(), 'ci-reviewer-token-'));
  try {
    const runnerTemp = join(dir, 'runner');
    const elsewhere = join(dir, 'elsewhere');
    // The runner's folder has a random suffix. Version 1's had none.
    const folders = ['ci-reviewer-oidc', 'ci-reviewer-oidc-0123456789abcdef'];
    for (const base of [runnerTemp, elsewhere]) {
      for (const folder of folders) {
        mkdirSync(join(base, folder, 'cache'), { recursive: true });
        mkdirSync(join(base, folder, 'home', '.config'), { recursive: true });
        writeFileSync(join(base, folder, 'token'), CI_REVIEWER_CANARY);
        writeFileSync(join(base, folder, 'cache', 'minted.json'), CI_REVIEWER_CANARY);
      }
      mkdirSync(join(base, 'ci-reviewer-out'));
      writeFileSync(join(base, 'ci-reviewer-out', 'verdict.txt'), 'NO VERDICT (tier)\n');
      writeFileSync(join(base, 'ci-reviewer-comments.json'), '[]\n');
    }
    const run = (env) => runCiReviewerScript(script, {
      cwd: elsewhere,
      env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, ...env },
    });
    const kept = ['ci-reviewer-comments.json', 'ci-reviewer-out'];

    const removed = run({ RUNNER_TEMP: runnerTemp });
    assert.equal(removed.status, 0, removed.stderr);
    assert.equal(`${removed.stdout}${removed.stderr}`, '');
    assert.deepEqual(readdirSync(runnerTemp).sort(), kept);
    assert.equal(readFileSync(join(runnerTemp, 'ci-reviewer-out', 'verdict.txt'), 'utf8'), 'NO VERDICT (tier)\n');
    // Only RUNNER_TEMP is touched: the working directory keeps its folders.
    assert.deepEqual(readdirSync(elsewhere).sort(), [...kept, ...folders].sort());

    const again = run({ RUNNER_TEMP: runnerTemp });
    assert.equal(again.status, 0, again.stderr);
    assert.equal(`${again.stdout}${again.stderr}`, '');

    const noTemp = run({});
    assert.equal(noTemp.status, 0, noTemp.stderr);
    assert.equal(`${noTemp.stdout}${noTemp.stderr}`, '');
    assert.deepEqual(readdirSync(elsewhere).sort(), [...kept, ...folders].sort());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CI reviewer v2: the post job runs main\'s re-check from a checkout of main and posts only the file that re-check wrote', () => {
  const w = read(CI_REVIEWER);
  const rawPost = rawJobBlock(w, 'post');
  const postJob = jobBlock(w, 'post');
  assert.deepEqual(jobStepIds(rawPost), CI_REVIEWER_POST_STEPS);
  assert.match(rawPost, /^ {4}runs-on: depot-ubuntu-24\.04\n {4}timeout-minutes: 10\n/m);
  assert.doesNotMatch(rawPost, /^ {4}(?:env|container|services|defaults|strategy|environment|outputs):/m);
  assert.doesNotMatch(rawPost, /ANTHROPIC|id-token/);
  assert.deepEqual([...postJob.matchAll(/uses: (\S+)/g)].map((m) => m[1]), [
    'actions/setup-node@820762786026740c76f36085b0efc47a31fe5020',
    'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
    'actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333',
  ]);
  // Node and main's files are on disk before any byte of the artifact is.
  assert.ok(rawPost.indexOf('actions/setup-node@') < rawPost.indexOf('actions/checkout@'));
  assert.ok(rawPost.indexOf('actions/checkout@') < rawPost.indexOf('actions/download-artifact@'));
  assert.deepEqual(ciReviewerUsesStep(rawPost, 'actions/setup-node@'), [
    `      - ${CI_REVIEWER_SETUP_NODE}`,
    '        with:',
    '          node-version: "26.5.1"',
    '          # Installs nothing, so skip the npm cache lookup (#4079).',
    '          package-manager-cache: false',
  ]);

  // The artifact is the review job's own upload, taken by its id, into a
  // folder of its own outside the checkout.
  assert.equal((w.match(/actions\/upload-artifact@/g) ?? []).length, 1);
  assert.equal((w.match(/actions\/download-artifact@/g) ?? []).length, 1);
  // A redacted review's artifact is taken too (R3-2 of the scripts review at
  // bbbbd77): the re-check reads its cost record, and nothing else of it.
  assert.deepEqual(stepBlock(rawPost, 'Download the verdict').split('\n').map((line) => line.trim()), [
    '- name: Download the verdict',
    '# The artifact of a redacted review is taken too: the re-check reads',
    '# its cost record, and nothing else of it.',
    CI_REVIEWER_DOWNLOAD_STEP_IF,
    'uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2',
    'with:',
    'artifact-ids: ${{ needs.review.outputs.verdict_artifact_id }}',
    'path: ${{ runner.temp }}/ci-reviewer-verdict',
    "# Main's post-check.mjs decides what is posted. It writes comment.txt",
    "# into this job's own folder only when there is a text to post, and",
    '# this step posts that file and no other. A comment that cannot be',
    '# posted is tried three times. Then the bare line is posted instead,',
    '# which the ledger counts at the most one review can cost, and the',
    '# job is red. After each comment it posted, the step leaves the mark',
    '# RUNNER_TEMP/ci-reviewer-posted, which names this run and its attempt.',
    '# The last step reads it.',
  ]);

  const step = stepBlock(rawPost, CI_REVIEWER_POST_STEP);
  assert.doesNotMatch(step, /^ {8}(?:id|continue-on-error|working-directory|shell):/m);
  // It runs for the two words of the review job that stand for a decision to post.
  assert.deepEqual(step.split('\n').filter((line) => /^ {8}if: /.test(line)).map((line) => line.trim()), [CI_REVIEWER_POST_STEP_IF]);
  assert.deepEqual(stepEnvLines(step), [
    'GH_TOKEN: ${{ github.token }}',
    'GH_REPO: ${{ github.repository }}',
    'CI_REVIEWER_GITHUB_TOKEN: ${{ github.token }}',
    'CI_REVIEWER_COMMENT: ${{ needs.review.outputs.comment }}',
    'CI_REVIEWER_PR: ${{ inputs.pr }}',
    'CI_REVIEWER_HEAD: ${{ inputs.head }}',
    'CI_REVIEWER_OUT: ${{ runner.temp }}/ci-reviewer-verdict',
    'CI_REVIEWER_POST_OUT: ${{ runner.temp }}/ci-reviewer-post',
  ]);
  // The whole script. The folder that is posted from is never the artifact's.
  assert.deepEqual(namedStepScript(w, CI_REVIEWER_POST_STEP).split('\n'), CI_REVIEWER_SCRIPTS[CI_REVIEWER_POST_STEP]);

  // The bare line of a review with no ledger line. It is the last step and
  // runs whenever the job runs, after a cancel and after a failed step too.
  // It needs no checkout and no node, reads nothing of the review, and is
  // handed the pull request, the head and the token to post with.
  const bare = stepBlock(rawPost, CI_REVIEWER_BARE_STEP);
  assert.doesNotMatch(bare, /^ {8}(?:id|uses|with|continue-on-error|working-directory|shell):/m);
  assert.deepEqual(bare.split('\n').filter((line) => /^ {8}if: /.test(line)).map((line) => line.trim()), [CI_REVIEWER_BARE_STEP_IF]);
  assert.equal(CI_REVIEWER_BARE_STEP_IF, CI_REVIEWER_POST_IF);
  assert.deepEqual(stepEnvLines(bare), [
    'GH_TOKEN: ${{ github.token }}',
    'GH_REPO: ${{ github.repository }}',
    'CI_REVIEWER_PR: ${{ inputs.pr }}',
    'CI_REVIEWER_HEAD: ${{ inputs.head }}',
  ]);
  const bareScript = namedStepScript(w, CI_REVIEWER_BARE_STEP);
  assert.deepEqual(bareScript.split('\n'), CI_REVIEWER_SCRIPTS[CI_REVIEWER_BARE_STEP]);
  assert.doesNotMatch(bareScript, /\bnode\b|scripts\/|CI_REVIEWER_(?:OUT|POST_OUT|COMMENT)|ci-reviewer-verdict/);
  assert.equal(jobStepIds(rawPost).at(-1), `name: ${CI_REVIEWER_BARE_STEP}`);
  // The mark: the post step writes it after each comment that was posted,
  // and only the last step reads it. No other step names it.
  const postScript = namedStepScript(w, CI_REVIEWER_POST_STEP);
  assert.equal(postScript.split('\n').filter((line) => line.includes(CI_REVIEWER_POSTED_MARK)).length, 2);
  assert.equal(bareScript.split('\n').filter((line) => line.includes(CI_REVIEWER_POSTED_MARK)).length, 1);
  assert.equal((stripComments(w).match(new RegExp(CI_REVIEWER_POSTED_MARK, 'g')) ?? []).length, 3);
  assert.ok(rawPost.indexOf(`- name: ${CI_REVIEWER_POST_STEP}`) < rawPost.indexOf(`- name: ${CI_REVIEWER_BARE_STEP}`));
  assert.doesNotMatch(postJob, /\b(?:npx|npm|yarn|pnpm|bun|deno|corepack|python3?|curl|wget|eval|source|sudo|make)\b/);
  assert.doesNotMatch(postJob, /GITHUB_(?:OUTPUT|ENV|PATH|STEP_SUMMARY)/);

  // In the paid group, a newly queued review cancels a waiting post. The
  // verdict comment is the spend ledger's only record, so it would be lost.
  assert.doesNotMatch(rawPost, /concurrency/);
  assert.doesNotMatch(rawPost, /ci-reviewer-paid/);
  assert.equal((w.match(/ci-reviewer-paid/g) ?? []).length, 1);
  assert.equal((stripComments(w).match(/^\s*concurrency:/gm) ?? []).length, 1);
});

// Run the post step's own script. `module` is the text of
// scripts/ci-reviewer/post-check.mjs in the scratch checkout, or null for a
// checkout that has none.
const runCiReviewerPostStep = ({ module, env = {}, arrange }) => {
  const script = namedStepScript(read(CI_REVIEWER), CI_REVIEWER_POST_STEP);
  const files = module === null ? { 'scripts/keep.txt': 'x\n' } : { 'scripts/ci-reviewer/post-check.mjs': module };
  return withCiReviewerScratch(files, ({ dir, work, runnerTemp, bin, text }) => {
    const ghLog = join(dir, 'gh-args.log');
    const ghBody = join(dir, 'gh-body.txt');
    const ghPosted = join(dir, 'gh-posted.log');
    const sleepLog = join(dir, 'sleep.log');
    const out = join(runnerTemp, 'ci-reviewer-verdict');
    const postOut = join(runnerTemp, 'ci-reviewer-post');
    writeCiReviewerGhStub(bin);
    writeCiReviewerSleepStub(bin);
    arrange?.({ out, postOut });
    const run = runCiReviewerScript(script, {
      cwd: work,
      env: {
        PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH}`,
        HOME: dir,
        TMPDIR: dir,
        RUNNER_TEMP: runnerTemp,
        GH_TOKEN: CI_REVIEWER_CANARY,
        GH_REPO: 'o/r',
        GITHUB_REPOSITORY: 'o/r',
        CI_REVIEWER_GITHUB_TOKEN: CI_REVIEWER_CANARY,
        CI_REVIEWER_COMMENT: 'post',
        CI_REVIEWER_PR: '7',
        CI_REVIEWER_HEAD: 'a'.repeat(40),
        CI_REVIEWER_OUT: out,
        CI_REVIEWER_POST_OUT: postOut,
        ...CI_REVIEWER_RUN,
        GH_STUB_LOG: ghLog,
        GH_STUB_BODY: ghBody,
        GH_STUB_POSTED: ghPosted,
        GH_STUB_CALLS: join(dir, 'gh-calls.txt'),
        SLEEP_STUB_LOG: sleepLog,
        ...env,
      },
    });
    return {
      status: run.status,
      stdout: run.stdout ?? '',
      stderr: run.stderr ?? '',
      ghArgs: text(ghLog),
      posted: text(ghBody),
      // The first line of each comment that was posted, and each pause.
      postedLines: (text(ghPosted) ?? '').split('\n').filter(Boolean),
      sleeps: (text(sleepLog) ?? '').split('\n').filter(Boolean),
      // The mark the step leaves for the last step, or null.
      mark: text(join(runnerTemp, CI_REVIEWER_POSTED_MARK)),
      postOut,
    };
  });
};
// Run the bare-line step's own script, with a stand-in `gh` and `sleep`.
// `marked` leaves a mark in RUNNER_TEMP first: true for the post step's mark
// of this run, or the text of a mark another job left.
const runCiReviewerBareStep = ({ env = {}, marked = false } = {}) => {
  const script = namedStepScript(read(CI_REVIEWER), CI_REVIEWER_BARE_STEP);
  return withCiReviewerScratch({ 'scripts/keep.txt': 'x\n' }, ({ dir, work, runnerTemp, bin, text }) => {
    const ghLog = join(dir, 'gh-args.log');
    const ghBody = join(dir, 'gh-body.txt');
    const ghPosted = join(dir, 'gh-posted.log');
    const sleepLog = join(dir, 'sleep.log');
    writeCiReviewerGhStub(bin);
    writeCiReviewerSleepStub(bin);
    if (marked !== false) writeFileSync(join(runnerTemp, CI_REVIEWER_POSTED_MARK), marked === true ? CI_REVIEWER_MARK_TEXT : marked);
    const run = runCiReviewerScript(script, {
      cwd: work,
      env: {
        PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH}`,
        HOME: dir,
        TMPDIR: dir,
        RUNNER_TEMP: runnerTemp,
        GH_TOKEN: CI_REVIEWER_CANARY,
        GH_REPO: 'o/r',
        CI_REVIEWER_PR: '7',
        CI_REVIEWER_HEAD: 'a'.repeat(40),
        ...CI_REVIEWER_RUN,
        GH_STUB_LOG: ghLog,
        GH_STUB_BODY: ghBody,
        GH_STUB_POSTED: ghPosted,
        GH_STUB_CALLS: join(dir, 'gh-calls.txt'),
        SLEEP_STUB_LOG: sleepLog,
        ...env,
      },
    });
    return {
      status: run.status,
      stdout: run.stdout ?? '',
      stderr: run.stderr ?? '',
      ghArgs: text(ghLog),
      posted: text(ghBody),
      postedLines: (text(ghPosted) ?? '').split('\n').filter(Boolean),
      sleeps: (text(sleepLog) ?? '').split('\n').filter(Boolean),
    };
  });
};
// What the spend ledger counts for one comment of the bot, in cents, today.
const ciReviewerLedgerOf = (body) => {
  const table = loadReviewerTable();
  return tallyReviewerLedger({
    comments: [{
      body,
      created_at: '2026-11-25T01:00:00Z',
      user: { type: 'Bot', login: 'depot-code-access[bot]' },
      performed_via_github_app: { slug: 'depot-code-access' },
    }],
    rows: classifyReviewerAccounts(table.accounts),
    ledgerSince: table.ledger_since,
    now: new Date('2026-11-25T12:00:00Z'),
  }).globalDaily;
};
// A stand-in for main's post-check.mjs: it writes what `STUB_COMMENT` says
// into the job's own folder, or nothing, and exits with `STUB_CODE`.
const CI_REVIEWER_STUB_POST_CHECK = [
  "import fs from 'node:fs';",
  "import path from 'node:path';",
  "if (process.argv.length !== 2) process.exit(9);",
  'const folder = process.env.CI_REVIEWER_POST_OUT;',
  "if (process.env.STUB_COMMENT !== undefined) {",
  '  fs.mkdirSync(folder, { recursive: true });',
  "  fs.writeFileSync(path.join(folder, 'comment.txt'), process.env.STUB_COMMENT);",
  '}',
  "process.exit(Number(process.env.STUB_CODE ?? '0'));",
  '',
].join('\n');
// The post job for one way the review job ended. The `if:` of the job and of
// each step is read from the file, with ciReviewerIfHolds's reading of
// GitHub's rules. `context` also says whether the run was cancelled, and
// whether a step before the post step failed (setup-node, the checkout or the
// download itself). When the download step's `if:` holds, `download` puts the
// review job's artifact in place, as actions/download-artifact would. The
// post step and the last step then run their own scripts, in order, in one
// RUNNER_TEMP, with `module` as main's re-check and stand-ins for `gh` and
// `sleep`. It returns each step that ran (with its exit code), the first
// line of each comment that was posted, and the last comment whole.
const runCiReviewerPostJob = ({ context, module = CI_REVIEWER_STUB_POST_CHECK, download = () => {}, env = {} }) => {
  const w = read(CI_REVIEWER);
  const rawPost = rawJobBlock(w, 'post');
  const ifOf = (step) => stepBlock(rawPost, step).split('\n').find((line) => /^ {8}if: /.test(line)).trim().slice('if: '.length);
  const jobIf = rawPost.split('\n').find((line) => /^ {4}if: /.test(line)).trim().slice('if: '.length);
  if (!ciReviewerIfHolds(jobIf, context)) return { steps: [], postedLines: [], posted: null, calls: 0 };
  return withCiReviewerScratch({ 'scripts/ci-reviewer/post-check.mjs': module }, ({ dir, work, runnerTemp, bin, text }) => {
    const ghLog = join(dir, 'gh-args.log');
    const ghBody = join(dir, 'gh-body.txt');
    const ghPosted = join(dir, 'gh-posted.log');
    const out = join(runnerTemp, 'ci-reviewer-verdict');
    writeCiReviewerGhStub(bin);
    writeCiReviewerSleepStub(bin);
    const steps = [];
    let failed = Boolean(context.failed);
    if (ciReviewerIfHolds(ifOf('Download the verdict'), { ...context, failed })) {
      download(out);
      steps.push('Download the verdict');
    }
    for (const step of [CI_REVIEWER_POST_STEP, CI_REVIEWER_BARE_STEP]) {
      if (!ciReviewerIfHolds(ifOf(step), { ...context, failed })) continue;
      const run = runCiReviewerScript(namedStepScript(w, step), {
        cwd: work,
        env: {
          PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH}`,
          HOME: dir,
          TMPDIR: dir,
          RUNNER_TEMP: runnerTemp,
          GH_TOKEN: CI_REVIEWER_CANARY,
          GH_REPO: 'o/r',
          GITHUB_REPOSITORY: 'o/r',
          CI_REVIEWER_GITHUB_TOKEN: CI_REVIEWER_CANARY,
          CI_REVIEWER_COMMENT: String(context['needs.review.outputs.comment'] ?? ''),
          CI_REVIEWER_PR: '7',
          CI_REVIEWER_HEAD: 'a'.repeat(40),
          CI_REVIEWER_OUT: out,
          CI_REVIEWER_POST_OUT: join(runnerTemp, 'ci-reviewer-post'),
          ...CI_REVIEWER_RUN,
          GH_STUB_LOG: ghLog,
          GH_STUB_BODY: ghBody,
          GH_STUB_POSTED: ghPosted,
          GH_STUB_CALLS: join(dir, 'gh-calls.txt'),
          SLEEP_STUB_LOG: join(dir, 'sleep.log'),
          ...env,
        },
      });
      steps.push(`${step}: ${run.status}`);
      if (run.status !== 0) failed = true;
    }
    return {
      steps,
      postedLines: (text(ghPosted) ?? '').split('\n').filter(Boolean),
      posted: text(ghBody),
      calls: (text(ghLog) ?? '').split('pr\ncomment\n').length - 1,
    };
  });
};

test('CI reviewer v2: the post step posts what the re-check wrote, posts nothing when it wrote nothing, and ends with its code', () => {
  const ghCall = (postOut) => `pr\ncomment\n7\n--body-file\n${join(postOut, 'comment.txt')}\n`;
  // A text to post, and a clean end. The mark tells the last step that a line was posted.
  const posted = runCiReviewerPostStep({ module: CI_REVIEWER_STUB_POST_CHECK, env: { STUB_COMMENT: 'built by main\n', STUB_CODE: '0' } });
  assert.equal(posted.status, 0, posted.stderr);
  assert.equal(posted.ghArgs, ghCall(posted.postOut));
  assert.equal(posted.posted, 'built by main\n');
  assert.equal(posted.mark, CI_REVIEWER_MARK_TEXT);
  // The fixed redacted line: posted, and the job is red.
  const redacted = runCiReviewerPostStep({ module: CI_REVIEWER_STUB_POST_CHECK, env: { STUB_COMMENT: 'redacted line\n', STUB_CODE: '1' } });
  assert.equal(redacted.status, 1);
  assert.equal(redacted.ghArgs, ghCall(redacted.postOut));
  assert.equal(redacted.posted, 'redacted line\n');
  assert.equal(redacted.mark, CI_REVIEWER_MARK_TEXT);
  // A failed check: nothing is posted, and the job is red. No mark: the last step posts the bare line.
  const refused = runCiReviewerPostStep({ module: CI_REVIEWER_STUB_POST_CHECK, env: { STUB_CODE: '1' } });
  assert.equal(refused.status, 1);
  assert.equal(refused.ghArgs, null, 'gh was called for a failed check');
  assert.equal(refused.mark, null);
  // The artifact's own comment is never the file that is posted, and a file
  // left in the job's folder is not posted when the re-check wrote none.
  const planted = ({ out, postOut }) => {
    mkdirSync(out, { recursive: true });
    mkdirSync(postOut, { recursive: true });
    writeFileSync(join(out, 'comment.txt'), 'the artifact says PASS\n');
    writeFileSync(join(postOut, 'comment.txt'), 'left here before the check\n');
  };
  const leftover = runCiReviewerPostStep({ module: CI_REVIEWER_STUB_POST_CHECK, env: { STUB_CODE: '1' }, arrange: planted });
  assert.equal(leftover.status, 1);
  assert.equal(leftover.ghArgs, null, 'a planted comment was posted');
  // The same when node cannot start the re-check at all.
  const missing = runCiReviewerPostStep({ module: null, arrange: planted });
  assert.notEqual(missing.status, 0);
  assert.equal(missing.ghArgs, null, 'a planted comment was posted without any check');
  const broken = runCiReviewerPostStep({ module: 'this is not JavaScript (\n', arrange: planted });
  assert.notEqual(broken.status, 0);
  assert.equal(broken.ghArgs, null);
  // A comment that cannot be posted fails the job: the cost of that review
  // is not in the ledger, and a green job would hide it.
  const ghDown = runCiReviewerPostStep({ module: CI_REVIEWER_STUB_POST_CHECK, env: { STUB_COMMENT: 'built by main\n', STUB_CODE: '0', GH_STUB_EXIT: '4' } });
  assert.equal(ghDown.status, 4);
  // Nothing was posted, so no mark is left.
  for (const result of [leftover, missing, broken, ghDown]) assert.equal(result.mark, null);
  // The token is printed nowhere.
  for (const result of [posted, redacted, refused, leftover, missing, broken, ghDown]) {
    assert.equal(`${result.stdout}${result.stderr}${result.ghArgs ?? ''}`.includes(CI_REVIEWER_CANARY), false);
  }
});

// Round 3, item B4 of the orchestrator's addendum, and R3-1 of the scripts
// review at bbbbd77. B4's test held a cancel only while the review job had
// handed on no word, and a review that handed on post or redacted got no
// line after a cancel or a failed step of the post job. Every word is now
// held against both.
test('CI reviewer v2: a paid review leaves exactly one ledger line for every word the review job hands on, after a cancel, a failed step of the post job, a job at its time limit, a lost runner, or a failed comment', () => {
  const w = read(CI_REVIEWER);
  const rawPost = rawJobBlock(w, 'post');
  const ifOf = (step) => stepBlock(rawPost, step).split('\n').find((line) => /^ {8}if: /.test(line)).trim().slice('if: '.length);
  // The last step's `if:` is the job's own: it runs whenever the job runs.
  const postIf = rawPost.split('\n').find((line) => /^ {4}if: /.test(line)).trim().slice('if: '.length);
  assert.equal(ifOf(CI_REVIEWER_BARE_STEP), postIf);
  const paid = { 'needs.gate.outputs.inputs_ok': 'yes', 'needs.gate.outputs.paid': 'on' };
  const ended = (result, comment, extra = {}) => ({ ...paid, 'needs.review.result': result, 'needs.review.outputs.comment': comment, ...extra });
  const bareLine = 'CI review NO VERDICT (review lost) at aaaaaaa';
  // Each word the review job can hand on, against each trouble, for each way
  // the review job itself can have ended with that word. main's own re-check
  // runs, on the artifact the review job uploaded when the download step
  // runs, and on none when it does not. The ledger then counts what was posted.
  const head = reviewerGuide().head;
  const head7 = head.slice(0, 7);
  const table = loadReviewerTable();
  const redactedRecord = reviewerSummaryLine({
    label: table.accounts[0].label,
    credit: table.accounts[0].credits[0].name,
    model: 'claude-opus-5-5',
    costCents: 984,
    verdict: 'NO VERDICT (redacted)',
  });
  const uploaded = {
    post: (out) => writeCiReviewerArtifact(out, head),
    redacted: (out) => {
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, 'post.txt'), 'redacted\n');
      writeFileSync(join(out, 'summary.txt'), `${redactedRecord}\n`);
    },
  };
  // What main's re-check posts, and what the ledger counts for it, with the artifact and without it.
  const ownLine = {
    post: { downloaded: [`CI review VERDICT: PASS at ${head7}`, 125], missing: [`CI review NO VERDICT (post check) at ${head7}`, 500] },
    redacted: { downloaded: [`CI review NO VERDICT (redacted) at ${head7}`, 984], missing: [`CI review NO VERDICT (redacted) at ${head7}`, 500] },
  };
  const troubles = [
    ['nothing went wrong', {}],
    ['the run was cancelled before the post step posted', { cancelled: true }],
    ['setup-node, the checkout or the download failed', { failed: true }],
  ];
  for (const word of ['post', 'redacted', '', 'skip']) {
    for (const [trouble, facts] of troubles) {
      for (const result of word === '' ? ['cancelled', 'failure'] : ['success', 'cancelled']) {
        const name = `${word || 'no word'}, the review job ${result}, ${trouble}`;
        const job = runCiReviewerPostJob({
          context: ended(result, word, { 'needs.review.outputs.verdict_artifact_id': word === '' ? '' : '42', ...facts }),
          module: ciReviewerRealPostCheck(),
          download: uploaded[word],
          env: { CI_REVIEWER_HEAD: head },
        });
        if (word === 'skip') {
          // A review that stopped before its call spent nothing: the job does not start.
          assert.deepEqual(job.steps, [], name);
          assert.deepEqual(job.postedLines, [], name);
          continue;
        }
        // One line: the post step's own, or else the bare line of the last step,
        // which runs every time.
        const byPostStep = word in ownLine && !facts.cancelled && !facts.failed;
        const downloaded = job.steps.includes('Download the verdict');
        assert.equal(downloaded, byPostStep && result === 'success', name);
        const [line, cents] = byPostStep ? ownLine[word][downloaded ? 'downloaded' : 'missing'] : [`CI review NO VERDICT (review lost) at ${head7}`, 500];
        assert.deepEqual(job.postedLines, [line], name);
        assert.equal(ciReviewerLedgerOf(job.posted), cents, name);
        assert.equal(job.steps.at(-1).startsWith(`${CI_REVIEWER_BARE_STEP}: `), true, name);
      }
    }
  }
  // What the stand-in re-check writes, for the ways the post step itself fails below.
  const rechecked = {
    post: { STUB_COMMENT: 'CI review VERDICT: PASS at aaaaaaa\nbuilt by main\n', STUB_CODE: '0' },
  };
  // No step and no line for a switch that is off or a bad input.
  assert.deepEqual(runCiReviewerPostJob({ context: ended('skipped', '', { 'needs.gate.outputs.paid': 'off' }) }).steps, []);
  assert.deepEqual(runCiReviewerPostJob({ context: ended('skipped', '', { 'needs.gate.outputs.inputs_ok': 'no' }) }).steps, []);

  // The post step runs and posts nothing. Its re-check wrote no file (it could
  // not start, or could not write its file): the last step posts the bare line.
  const unwritten = runCiReviewerPostJob({ context: ended('success', 'post'), env: { STUB_CODE: '1' } });
  assert.deepEqual(unwritten.steps, [`${CI_REVIEWER_POST_STEP}: 1`, `${CI_REVIEWER_BARE_STEP}: 1`]);
  assert.deepEqual(unwritten.postedLines, [bareLine]);
  // GitHub took none of the post step's four tries: the last step tries its own bare line, and it is posted.
  const refusedFirst = runCiReviewerPostJob({ context: ended('success', 'post'), env: { ...rechecked.post, GH_STUB_FAIL_FIRST: '4' } });
  assert.deepEqual(refusedFirst.postedLines, [bareLine]);
  assert.equal(refusedFirst.calls, 5);
  // The post step's own bare line was posted: its mark stops the last step.
  const ownBare = runCiReviewerPostJob({ context: ended('success', 'post'), env: { ...rechecked.post, GH_STUB_FAIL_FIRST: '3' } });
  assert.deepEqual(ownBare.postedLines, ['CI review NO VERDICT (comment failed) at aaaaaaa']);
  assert.deepEqual(ownBare.steps, [`${CI_REVIEWER_POST_STEP}: 1`, `${CI_REVIEWER_BARE_STEP}: 0`]);
  assert.equal(ownBare.calls, 4);
  // GitHub refuses every comment: nothing can be recorded, and both steps end with the code of gh.
  const refusedAll = runCiReviewerPostJob({ context: ended('success', 'post'), env: { ...rechecked.post, GH_STUB_EXIT: '4' } });
  assert.deepEqual(refusedAll.postedLines, []);
  assert.deepEqual(refusedAll.steps, [`${CI_REVIEWER_POST_STEP}: 4`, `${CI_REVIEWER_BARE_STEP}: 4`]);
  assert.equal(refusedAll.calls, 7, 'three tries of the comment, the post step\'s bare line, and three of the last step');

  // The bare line: one comment, which the ledger counts at the most one review can cost.
  const lost = runCiReviewerBareStep();
  assert.equal(lost.status, 1, lost.stderr);
  assert.equal(lost.stdout.endsWith('NO VERDICT (review lost)\n'), true, lost.stdout);
  assert.deepEqual(lost.postedLines, [bareLine]);
  assert.equal(lost.posted, `${bareLine}\n`);
  assert.equal(ciReviewerLedgerOf(lost.posted), 500);
  assert.deepEqual(lost.sleeps, []);
  // With the post step's mark the last step posts nothing, and ends green.
  const marked = runCiReviewerBareStep({ marked: true });
  assert.equal(marked.status, 0, marked.stderr);
  assert.equal(marked.ghArgs, null);
  assert.equal(marked.stdout, '');
  // A mark another job left on the machine is not this job's: one of another
  // run, of an earlier attempt of this run, or one that names no run. The
  // bare line is posted.
  for (const [left, env] of [
    ['posted 4241-1\n', {}],
    ['posted 4242-1\n', { GITHUB_RUN_ATTEMPT: '2' }],
    ['posted -\n', {}],
    ['posted\n', {}],
  ]) {
    const stale = runCiReviewerBareStep({ marked: left, env });
    assert.equal(stale.status, 1, JSON.stringify(left));
    assert.deepEqual(stale.postedLines, [bareLine], JSON.stringify(left));
  }
  // A failed try is tried again, after 10 and 20 seconds: still one comment.
  const flaky = runCiReviewerBareStep({ env: { GH_STUB_FAIL_FIRST: '2' } });
  assert.equal(flaky.status, 1);
  assert.deepEqual(flaky.postedLines, [bareLine]);
  assert.deepEqual(flaky.sleeps, ['10', '20']);
  // Three failed tries: nothing could be recorded, and the job is red with the code of gh.
  const down = runCiReviewerBareStep({ env: { GH_STUB_EXIT: '4' } });
  assert.equal(down.status, 4);
  assert.deepEqual(down.postedLines, []);
  // An input that is not a pull request number and a head posts nothing at all.
  for (const env of [{ CI_REVIEWER_PR: '7; echo x' }, { CI_REVIEWER_PR: '0' }, { CI_REVIEWER_HEAD: 'main' }, { CI_REVIEWER_HEAD: '' }]) {
    const bad = runCiReviewerBareStep({ env });
    assert.equal(bad.status, 1, JSON.stringify(env));
    assert.equal(bad.ghArgs, null, JSON.stringify(env));
  }

  // A comment of the post step that cannot be posted is tried three times.
  const built = { STUB_COMMENT: 'CI review VERDICT: PASS at aaaaaaa\nbuilt by main\n', STUB_CODE: '0' };
  const retried = runCiReviewerPostStep({ module: CI_REVIEWER_STUB_POST_CHECK, env: { ...built, GH_STUB_FAIL_FIRST: '2' } });
  assert.equal(retried.status, 0, retried.stderr);
  assert.deepEqual(retried.postedLines, ['CI review VERDICT: PASS at aaaaaaa']);
  assert.equal(retried.posted, built.STUB_COMMENT);
  assert.deepEqual(retried.sleeps, ['10', '20']);
  assert.equal(retried.mark, CI_REVIEWER_MARK_TEXT);
  // After three failed tries the bare line is posted instead, and the job is red. It leaves the mark too.
  const fallback = runCiReviewerPostStep({ module: CI_REVIEWER_STUB_POST_CHECK, env: { ...built, GH_STUB_FAIL_FIRST: '3' } });
  assert.equal(fallback.status, 1);
  assert.deepEqual(fallback.postedLines, ['CI review NO VERDICT (comment failed) at aaaaaaa']);
  assert.equal(ciReviewerLedgerOf(fallback.posted), 500);
  assert.equal(fallback.mark, CI_REVIEWER_MARK_TEXT);
  // GitHub refuses every comment: the step is red with the code of gh, and leaves no mark.
  const refused = runCiReviewerPostStep({ module: CI_REVIEWER_STUB_POST_CHECK, env: { ...built, GH_STUB_EXIT: '4' } });
  assert.equal(refused.status, 4);
  assert.deepEqual(refused.postedLines, []);
  assert.equal(refused.ghArgs.split('pr\ncomment\n').length - 1, 4, 'three tries of the comment and one of the bare line');
  assert.equal(refused.mark, null);
  // A redacted line keeps the red of its check when it is posted on a later try.
  const redacted = runCiReviewerPostStep({ module: CI_REVIEWER_STUB_POST_CHECK, env: { STUB_COMMENT: 'CI review NO VERDICT (redacted) at aaaaaaa\n', STUB_CODE: '1', GH_STUB_FAIL_FIRST: '1' } });
  assert.equal(redacted.status, 1);
  assert.deepEqual(redacted.postedLines, ['CI review NO VERDICT (redacted) at aaaaaaa']);
  assert.equal(redacted.mark, CI_REVIEWER_MARK_TEXT);
  // The token is printed nowhere.
  for (const result of [lost, marked, flaky, down, retried, fallback, refused, redacted]) {
    assert.equal(`${result.stdout}${result.stderr}${result.ghArgs ?? ''}${result.posted ?? ''}`.includes(CI_REVIEWER_CANARY), false);
  }
});

// R2 of Mythos's round 3 verdict at bbbbd77: a review job that never ran its
// Review step spent nothing, and the post job still posts the bare line,
// which the ledger counts at the most one review can cost. The guide said such
// a review "spent nothing". The guide must say what the ledger counts.
test('CI reviewer v2: a review that never started gets the bare line, and the guide says what the ledger counts for it', () => {
  const paid = { 'needs.gate.outputs.inputs_ok': 'yes', 'needs.gate.outputs.paid': 'on' };
  const bareLine = 'CI review NO VERDICT (review lost) at aaaaaaa';
  // Cancelled while it waited for the paid group (with the whole run, or the
  // job alone), or failed in its setup before the Review step: no word, no artifact.
  for (const [name, facts] of [
    ['cancelled while it waited, with the run', { 'needs.review.result': 'cancelled', cancelled: true }],
    ['cancelled while it waited, the job alone', { 'needs.review.result': 'cancelled' }],
    ['failed in setup-node or the checkout', { 'needs.review.result': 'failure' }],
  ]) {
    const job = runCiReviewerPostJob({ context: { ...paid, 'needs.review.outputs.comment': '', 'needs.review.outputs.verdict_artifact_id': '', ...facts } });
    assert.deepEqual(job.postedLines, [bareLine], name);
  }
  // What the ledger counts for that line.
  const lost = runCiReviewerBareStep();
  assert.deepEqual(lost.postedLines, [bareLine]);
  const counted = `${(ciReviewerLedgerOf(lost.posted) / 100).toFixed(2)} USD`;
  assert.equal(counted, '5.00 USD');
  // Each line of the guide on a review cancelled while it waited names that
  // line and that charge, and none says that it cost nothing.
  const waited = read('docs/ci/ci-reviewer.md').split('\n').filter((line) => /cancelled while it wait/.test(line));
  assert.ok(waited.length >= 2, 'the guide speaks of a review cancelled while it waited');
  for (const line of waited) {
    assert.equal(line.includes('`CI review NO VERDICT (review lost) at <head>`'), true, line);
    assert.equal(line.includes(counted), true, line);
    assert.doesNotMatch(line, /spent nothing, and must be started again/);
  }
});

// L-1 of the binding review of #7030 at 86f160a. The post step writes its mark
// just after a comment GitHub took. A cancel in that moment can leave two
// lines, and so can a mark that cannot be written: the step ends red with no
// mark, and the last step posts the bare line too, when it can still write its
// own file. The guide named only the cancel.
test('CI reviewer v2: a mark that cannot be written after a posted comment can leave two lines, the second at 5.00 USD, and the guide names it beside the cancel', () => {
  const paid = { 'needs.gate.outputs.inputs_ok': 'yes', 'needs.gate.outputs.paid': 'on' };
  const head = reviewerGuide().head;
  const head7 = head.slice(0, 7);
  const table = loadReviewerTable();
  const record = reviewerSummaryLine({
    label: table.accounts[0].label,
    credit: table.accounts[0].credits[0].name,
    model: 'claude-opus-5-5',
    costCents: 984,
    verdict: 'NO VERDICT (redacted)',
  });
  const uploaded = {
    post: (out) => writeCiReviewerArtifact(out, head),
    redacted: (out) => {
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, 'post.txt'), 'redacted\n');
      writeFileSync(join(out, 'summary.txt'), `${record}\n`);
    },
  };
  const bareLine = `CI review NO VERDICT (review lost) at ${head7}`;
  // Each place the post step writes its mark: after the comment main's
  // re-check built, for post and for redacted, and after the post step's own
  // bare line. Each with what the ledger counts for that one line.
  for (const [name, word, env, first, cents] of [
    ['the verdict', 'post', {}, `CI review VERDICT: PASS at ${head7}`, 125],
    ['the redacted line', 'redacted', {}, `CI review NO VERDICT (redacted) at ${head7}`, 984],
    ["the post step's own bare line", 'post', { GH_STUB_FAIL_FIRST: '3' }, `CI review NO VERDICT (comment failed) at ${head7}`, 500],
  ]) {
    const job = (download) =>
      runCiReviewerPostJob({
        context: { ...paid, 'needs.review.result': 'success', 'needs.review.outputs.comment': word, 'needs.review.outputs.verdict_artifact_id': '42' },
        module: ciReviewerRealPostCheck(),
        download,
        env: { CI_REVIEWER_HEAD: head, ...env },
      });
    // The control: the mark is written, and the last step posts nothing. One line.
    const marked = job(uploaded[word]);
    assert.deepEqual(marked.postedLines, [first], name);
    assert.equal(marked.steps.at(-1), `${CI_REVIEWER_BARE_STEP}: 0`, name);
    assert.equal(ciReviewerLedgerOf(marked.posted), cents, name);
    // A folder where the mark goes: GitHub takes the comment and the mark
    // cannot be written, while the last step can still write its own file.
    const unmarked = job((out) => {
      uploaded[word](out);
      mkdirSync(join(dirname(out), CI_REVIEWER_POSTED_MARK));
    });
    assert.deepEqual(unmarked.steps, ['Download the verdict', `${CI_REVIEWER_POST_STEP}: 1`, `${CI_REVIEWER_BARE_STEP}: 1`], name);
    assert.deepEqual(unmarked.postedLines, [first, bareLine], name);
    // The second line adds 5.00 USD to what the one line counted.
    assert.equal(ciReviewerLedgerOf(unmarked.posted), 500, name);
  }
  // Each line of the guide on that moment names both ways it can end with two
  // lines, and what the second line adds.
  const moment = read('docs/ci/ci-reviewer.md').split('\n').filter((line) => /between a posted comment and its mark/.test(line));
  assert.ok(moment.length >= 1, 'the guide speaks of the moment between a posted comment and its mark');
  for (const line of moment) {
    assert.equal(line.includes('cancel, or a mark that cannot be written, in the moment between a posted comment and its mark can leave two lines, and the second line adds 5.00 USD'), true, line);
  }
});

// L-2 of the binding review of #7030 at 86f160a. A bare line counts the most
// one review can cost, whatever the runner knew. The runner bills each request
// that broke off on top of the cost the CLI reports, so a review can cost more
// than its bare line counts. The guide said such a line "never hides spend".
// L2 of the binding review of #7041 at e8242c5: after a request was lost, the
// runner bills one more when the call failed or the runner ended the review
// before it had read the call's result (runner.mjs, lostRequestCents and
// lost()), and a bare line leaves that one out too. The guide named only the requests the runner knew
// were lost, and three lines that bill the requests that broke off left the
// one more out. N1 of that review: "Two gaps are left" read as the whole list.
test('CI reviewer v2: a bare line counts 5.00 USD whatever the runner knew, and the guide says the requests the runner bills as lost are not counted, the one more after them included', () => {
  const paid = { 'needs.gate.outputs.inputs_ok': 'yes', 'needs.gate.outputs.paid': 'on' };
  const head = reviewerGuide().head;
  const head7 = head.slice(0, 7);
  const table = loadReviewerTable();
  // The worst case of one later request on each model: the most a request
  // that broke off can cost. That the runner bills each lost request at it is
  // pinned in scripts/ci-reviewer/runner.test.mjs, by "a request that broke
  // off with no answer is billed at the worst case of one request" and "a run
  // that ends before its cost is known bills the requests lost so far".
  const later = reviewerModelCaps('claude-opus-5-5').laterRequestCents;
  const laterSonnet = reviewerModelCaps('claude-sonnet-5-5').laterRequestCents;
  // The record of a review on Opus: 4.40 USD the CLI reported, and two
  // requests that broke off. The runner's own record of such a run is pinned
  // in runner.test.mjs by "a redaction keeps the cost the runner knew".
  const knew = 440 + 2 * later;
  const record = reviewerSummaryLine({
    label: table.accounts[0].label,
    credit: table.accounts[0].credits[0].name,
    model: 'claude-opus-5-5',
    costCents: knew,
    verdict: 'NO VERDICT (redacted)',
  });
  const upload = (out) => {
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'post.txt'), 'redacted\n');
    writeFileSync(join(out, 'summary.txt'), `${record}\n`);
  };
  const run = (facts) =>
    runCiReviewerPostJob({
      context: { ...paid, 'needs.review.result': 'success', 'needs.review.outputs.comment': 'redacted', 'needs.review.outputs.verdict_artifact_id': '42', ...facts },
      module: ciReviewerRealPostCheck(),
      download: upload,
      env: { CI_REVIEWER_HEAD: head },
    });
  // Posted by the post step, the record carries what the runner knew.
  const kept = run({});
  assert.deepEqual(kept.postedLines, [`CI review NO VERDICT (redacted) at ${head7}`]);
  assert.equal(ciReviewerLedgerOf(kept.posted), knew);
  // Cancelled before the post step posted, the same review gets the bare line
  // at 5.00 USD: what is left out is part of the requests that broke off.
  const bare = run({ cancelled: true });
  assert.deepEqual(bare.postedLines, [`CI review NO VERDICT (review lost) at ${head7}`]);
  assert.equal(ciReviewerLedgerOf(bare.posted), 500);
  assert.ok(knew > 500 && knew - 500 <= 2 * later, `${knew - 500} cents left out`);
  // The guide says what a bare line leaves out, at the most a lost request can
  // cost on each model, and nowhere that a line never hides or misses spend.
  const usd = (cents) => `${(cents / 100).toFixed(2)} USD`;
  const leftOut = `bare line counts 5.00 USD whatever the runner knew, so the requests the runner bills as lost, up to ${usd(later)} each on Opus and ${usd(laterSonnet)} on Sonnet, are not counted: each request it knew was lost, and one more after them when the call failed or the runner ended the review before it had read the call's result`;
  const guide = read('docs/ci/ci-reviewer.md');
  assert.doesNotMatch(guide, /never (?:hides|misses) (?:any )?spend/);
  // Each line that says a line over-counts, under-counts, understates, hides
  // or misses spend, or counts less names what a bare line leaves out.
  const lines = guide.split('\n');
  const spoken = lines.filter((line) => /over[- ]?counts?|under[- ]?counts?|understates?|(?:hides?|misses?) (?:no |any )?spend|counts? less/.test(line));
  assert.ok(spoken.length >= 2, 'the guide says where a bare line over-counts');
  for (const line of spoken) assert.equal(line.includes(leftOut), true, line);
  // Both items that count a bare line at 5.00 USD are among them.
  const reviewLost = '  - when no comment was posted for a review that may have been paid for';
  const costUnread = '- **A cost that cannot be read is the maximum.**';
  for (const start of [reviewLost, costUnread]) {
    const item = lines.filter((line) => line.startsWith(start));
    assert.equal(item.length, 1, start);
    assert.equal(item[0].includes(leftOut), true, start);
  }
  // The guide's example, in the item on a cost that cannot be read and on no
  // other line: a review on Opus whose call lost one request and then ended
  // with no result. The runner bills the per-review cap and two requests, the
  // one it saw break off and the one more after it. runner.test.mjs pins that
  // bill, 10.44 USD, in "a request that broke off with no answer is billed at
  // the worst case of one request". A bare line in its place leaves out both
  // requests: one more than the runner knew were lost.
  const { capCents } = reviewerModelCaps('claude-opus-5-5');
  const failedRun = capCents + 2 * later;
  const bareCents = ciReviewerLedgerOf(bare.posted);
  const example = `A review on Opus whose call lost one request and then ended with no result is billed ${usd(failedRun)}: ${usd(capCents)}, the per-review cap, and ${usd(later)} each for the lost request and the one more. A bare line in its place counts ${usd(bareCents)} on every account, so ${usd(failedRun - bareCents)} of that bill is counted on none.`;
  const examples = lines.filter((line) => line.includes('ended with no result is billed'));
  assert.equal(examples.length, 1, 'one example of a review that ended with no result');
  assert.equal(examples[0].startsWith(costUnread), true, examples[0]);
  assert.equal(examples[0].includes(example), true, example);
  // Each line that bills a review with each request that broke off names the
  // one more too, with its condition. The deadline and an error nothing else
  // caught, before the cost is known, always add it, twice. A cost that is not
  // readable adds it when the call failed, and the call is what threw or
  // ended. runner.test.mjs pins those bills in "a run that ends before its
  // cost is known bills the requests lost so far" and in "a request that broke
  // off with no answer is billed at the worst case of one request".
  const afterLost = 'with each request that had broken off by then and, after one had, one more';
  const afterFailed = 'with each request that broke off and, when the call failed after one did, one more';
  const billing = lines.filter((line) => /with each request that (?:had )?(?:broke|broken) off/.test(line));
  for (const line of billing) assert.equal(line.includes(afterLost) || line.includes(afterFailed), true, line);
  for (const [start, clause] of [
    ['  - an error nothing else caught, and the deadline of the whole run, write a paid line', afterLost],
    ['- An error nothing else caught prints `NO VERDICT (error: runner)`', afterLost],
    ['When no cost is readable, the review is billed what is held for it', `${afterFailed}. That is the case when the call threw or ended before any result, or the result held no number.`],
  ]) {
    const found = billing.filter((line) => line.startsWith(start));
    assert.equal(found.length, 1, start);
    assert.equal(found[0].includes(clause), true, start);
  }
  // The list of gaps says what it holds: the partial gap of a bare line, named
  // in the items above, and then two gaps that leave a review with no line at
  // all. That line is the only one that speaks of two gaps.
  const gapsLine = "A bare line can leave part of the runner's bill out, as the items above say. Two more gaps leave a review with no line at all. Each hides one review at most, and the next review still holds 5.00 USD back for the one before it.";
  assert.deepEqual(lines.filter((line) => /\btwo (?:more )?gaps\b/i.test(line)), [gapsLine]);
  // A review that never ran spent nothing: that is why its bare line only over-counts.
  const [lostItem] = lines.filter((line) => line.startsWith(reviewLost));
  assert.equal(lostItem.includes('before its Review step, get the bare line `CI review NO VERDICT (review lost) at <head>` too, counted at 5.00 USD: nothing was spent, so that over-counts.'), true, lostItem);
});

// main's real post-check.mjs, started by the post step's own script. Only the
// network is a stand-in: the small GitHub of the reviewer's tests answers for
// the pull request, and `STUB_CURRENT_HEAD` moves its head.
const ciReviewerRealPostCheck = () => [
  `import { runPostCheck } from ${JSON.stringify(pathToFileURL(resolve(repoRoot, 'scripts/ci-reviewer/post-check.mjs')).href)};`,
  `import { guide, json } from ${JSON.stringify(pathToFileURL(resolve(repoRoot, 'scripts/ci-reviewer/github-fixture.mjs')).href)};`,
  'const moved = process.env.STUB_CURRENT_HEAD;',
  "const fx = guide(moved ? { pull: { head: { sha: moved, ref: 'feature' } } } : {});",
  "const down = async () => json({ message: 'Server Error' }, 500);",
  "process.exitCode = await runPostCheck({ env: process.env, stdout: process.stdout, fetch: process.env.STUB_GITHUB_DOWN === '1' ? down : fx.fetch });",
  '',
].join('\n');
// The files the review job hands over for the guide pull request, written
// with main's own formatters. `change` replaces a part, to make an artifact
// main's runner would never write.
const writeCiReviewerArtifact = (out, head, change = {}) => {
  const table = loadReviewerTable();
  const account = table.accounts[0];
  const verdictLine = change.verdictLine ?? 'VERDICT: PASS';
  const parts = {
    verdictLine,
    head,
    accountLine: `${reviewerSummaryLine({
      label: account.label,
      credit: account.credits[0].name,
      model: 'claude-opus-5-5',
      costCents: 125,
      verdict: verdictLine,
    })}\nBASE: ${'b'.repeat(40)}`,
    findings: change.findings ?? 'Low: a typo in the guide',
  };
  const record = parts.accountLine.split('\n')[0];
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'verdict.txt'), renderReviewerVerdict(parts));
  writeFileSync(join(out, 'comment.txt'), change.comment ?? formatReviewerComment(parts));
  writeFileSync(join(out, 'post.txt'), change.post ?? 'post\n');
  // The cost record: the account line again, alone in its file.
  if (change.record !== null) writeFileSync(join(out, 'summary.txt'), change.record ?? `${record}\n`);
  return { parts, comment: formatReviewerComment(parts), record };
};

test('CI reviewer v2: the post job re-checks the artifact and the head: a head that moved gets no verdict, and a failed check posts only the cost', () => {
  const head = reviewerGuide().head;
  const moved = 'e'.repeat(40);
  const runWith = (change, env = {}) => {
    let artifact = null;
    const result = runCiReviewerPostStep({
      module: ciReviewerRealPostCheck(),
      env: { CI_REVIEWER_HEAD: head, ...env },
      arrange: ({ out }) => {
        if (change !== null) artifact = writeCiReviewerArtifact(out, head, change);
      },
    });
    return { ...result, artifact };
  };
  const ghCall = (result) => `pr\ncomment\n7\n--body-file\n${join(result.postOut, 'comment.txt')}\n`;
  const assertNothing = (result, line) => {
    assert.equal(result.stdout, `${line}\n`);
    assert.equal(result.status, 1);
    assert.equal(result.ghArgs, null, `${line}: a comment was posted`);
  };
  // The ledger entry of a failed check, for the head the run was started for.
  // With the cost of the record, or bare when no cost can be read.
  const entry = (forHead, record) => {
    const top = `CI review NO VERDICT (post check) at ${forHead.slice(0, 7)}\n`;
    if (record === null) return top;
    return `${top}\nNO VERDICT (post check)\nHEAD: ${forHead}\n${record.replace(/, (?:VERDICT: [A-Z]+|NO VERDICT \([^)]*\))$/, '')}, NO VERDICT (post check)\n`;
  };
  // A failed check: a red job. No verdict, no finding and no other text of the
  // artifact is posted. The one comment is the ledger entry.
  const assertCostOnly = (result, line, { forHead = head, costRead = true } = {}) => {
    assert.equal(result.stdout, `${line}\n`);
    assert.equal(result.status, 1);
    assert.equal(result.ghArgs, ghCall(result), `${line}: the cost of the review was not written down`);
    assert.equal(result.posted, entry(forHead, costRead ? result.artifact.record : null), line);
    for (const word of ['VERDICT: PASS', 'VERDICT: FAIL', 'a typo in the guide', 'the guard is missing', 'BASE:']) {
      assert.equal(result.posted.includes(word), false, `${line}: ${word} was posted`);
    }
  };

  // The reviewed head is still the head: the verdict is posted, as the text
  // main's formatter builds, with the head and the base it covers.
  const current = runWith({});
  assert.equal(current.stdout, 'VERDICT: PASS\n');
  assert.equal(current.status, 0, current.stderr);
  assert.equal(current.ghArgs, ghCall(current));
  assert.equal(current.posted, current.artifact.comment);
  const postedLines = current.posted.split('\n');
  assert.equal(postedLines[2], 'VERDICT: PASS');
  assert.equal(postedLines[3], `HEAD: ${head}`);
  assert.equal(postedLines[5], `BASE: ${'b'.repeat(40)}`);

  // The stale-head rule. The head moved after the review: no verdict is
  // posted, and no finding. One NO VERDICT line names the head that was
  // reviewed and keeps the cost, so the spend ledger stays whole.
  const stale = runWith({}, { STUB_CURRENT_HEAD: moved });
  assert.equal(stale.stdout, 'NO VERDICT (stale head)\n');
  assert.equal(stale.status, 0, stale.stderr);
  assert.equal(stale.ghArgs, ghCall(stale));
  assert.equal(stale.posted.includes('VERDICT: PASS'), false, 'a verdict was posted for a head that moved');
  assert.equal(stale.posted.includes('a typo in the guide'), false, 'a finding was posted for a head that moved');
  assert.equal(stale.posted.includes(moved), false);
  assert.deepEqual(stale.posted.split('\n').slice(0, 6), [
    `CI review NO VERDICT (stale head) at ${head.slice(0, 7)}`,
    '',
    'NO VERDICT (stale head)',
    `HEAD: ${head}`,
    `${stale.artifact.parts.accountLine.split('\n')[0].replace(/, VERDICT: PASS$/, '')}, NO VERDICT (stale head)`,
    `BASE: ${'b'.repeat(40)}`,
  ]);
  // A FAIL is held back the same way.
  const staleFail = runWith({ verdictLine: 'VERDICT: FAIL', findings: 'High: the guard is missing' }, { STUB_CURRENT_HEAD: moved });
  assert.equal(staleFail.stdout, 'NO VERDICT (stale head)\n');
  assert.equal(staleFail.posted.includes('VERDICT: FAIL'), false);
  // A head that cannot be read is not confirmed, and is not posted as a pass.
  const unread = runWith({}, { STUB_GITHUB_DOWN: '1' });
  assert.equal(unread.stdout, 'NO VERDICT (head not confirmed)\n');
  assert.equal(unread.status, 0);
  assert.equal(unread.posted.includes('VERDICT: PASS'), false);
  assert.equal(unread.posted.split('\n')[2], 'NO VERDICT (head not confirmed)');
  // An artifact for another head than the run was started for.
  assertCostOnly(runWith({}, { CI_REVIEWER_HEAD: moved, STUB_CURRENT_HEAD: moved }), 'NO VERDICT (artifact: head)', { forHead: moved });

  // The re-check: main's parser, the token shapes and the size cap, and the
  // comment main builds. Each failure posts no verdict and no word of the
  // artifact, and the job is red. The review was paid for, so one line still
  // records its cost: the comments are the spend ledger.
  assertCostOnly(runWith({ comment: 'CI review VERDICT: PASS at 0000000\n\nVERDICT: PASS\n' }), 'NO VERDICT (artifact: comment)');
  assertCostOnly(runWith({ findings: 'High: the guard is missing' }), 'NO VERDICT (artifact: verdict)');
  assertCostOnly(runWith({ findings: `Low: the token is ${CI_REVIEWER_CANARY}` }), 'NO VERDICT (artifact: secret shape)');
  assertCostOnly(runWith({ comment: 'x'.repeat(65537) }), 'NO VERDICT (artifact: size)');
  assertCostOnly(runWith({ post: 'skip\n' }), 'NO VERDICT (artifact: flag)');
  // A cost that is missing, or is not a line main writes, is not read as a
  // number: the entry is bare, and the ledger counts it at the most one review
  // can cost.
  assertCostOnly(runWith({ findings: 'High: the guard is missing', record: null }), 'NO VERDICT (artifact: verdict)', { costRead: false });
  assertCostOnly(
    runWith({ findings: 'High: the guard is missing', record: 'account BH1, credit API credit (Team), model claude-opus-5-5, cost_usd 0 and a note, VERDICT: PASS\n' }),
    'NO VERDICT (artifact: verdict)',
    { costRead: false },
  );
  const noArtifact = runWith(null);
  assert.equal(noArtifact.stdout, 'NO VERDICT (artifact: missing file)\n');
  assert.equal(noArtifact.status, 1);
  assert.equal(noArtifact.posted, entry(head, null));
  // A run that does not stand for a paid review, or has no pull request to
  // post to, posts nothing at all.
  assertNothing(runWith({}, { CI_REVIEWER_COMMENT: 'skip' }), 'NO VERDICT (bad input)');
  assertNothing(runWith({}, { CI_REVIEWER_PR: '7; echo x' }), 'NO VERDICT (bad input)');

  // Redacted, with no cost record: the fixed line is posted bare, and the job is red.
  const redacted = runWith(null, { CI_REVIEWER_COMMENT: 'redacted' });
  assert.equal(redacted.stdout, 'NO VERDICT (redacted)\n');
  assert.equal(redacted.status, 1);
  assert.equal(redacted.ghArgs, ghCall(redacted));
  assert.equal(redacted.posted, `CI review NO VERDICT (redacted) at ${head.slice(0, 7)}\n`);
  assert.equal(ciReviewerLedgerOf(redacted.posted), 500);
  // Redacted, with the cost record the runner keeps (R3-2 of the scripts
  // review at bbbbd77): only that record is read, and the entry carries its
  // cost with the fixed line. The ledger counts that cost.
  const table = loadReviewerTable();
  const record = reviewerSummaryLine({
    label: table.accounts[0].label,
    credit: table.accounts[0].credits[0].name,
    model: 'claude-opus-5-5',
    costCents: 984,
    verdict: 'NO VERDICT (redacted)',
  });
  const keptCost = runCiReviewerPostStep({
    module: ciReviewerRealPostCheck(),
    env: { CI_REVIEWER_HEAD: head, CI_REVIEWER_COMMENT: 'redacted' },
    arrange: ({ out }) => {
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, 'post.txt'), 'redacted\n');
      writeFileSync(join(out, 'summary.txt'), `${record}\n`);
    },
  });
  assert.equal(keptCost.stdout, 'NO VERDICT (redacted)\n');
  assert.equal(keptCost.status, 1);
  assert.equal(keptCost.ghArgs, ghCall(keptCost));
  assert.equal(keptCost.posted, `CI review NO VERDICT (redacted) at ${head.slice(0, 7)}\n\nNO VERDICT (redacted)\nHEAD: ${head}\n${record}\n`);
  assert.equal(ciReviewerLedgerOf(keptCost.posted), 984);
  // No run printed the token of the job.
  for (const result of [current, stale, staleFail, unread, redacted, keptCost]) {
    assert.equal(`${result.stdout}${result.stderr}${result.ghArgs}${result.posted}`.includes(CI_REVIEWER_CANARY), false);
  }
});

test('CI reviewer v2: every file of main that the two jobs load is a path the reviewer refuses to review', async () => {
  const w = read(CI_REVIEWER);
  // What the workflow starts from the checkout: two files, and no other.
  const started = stripComments(w)
    .split('\n')
    .map((line) => /(?:^|\s)node (scripts\/\S+)/.exec(line)?.[1])
    .filter(Boolean);
  assert.deepEqual(started, ['scripts/ci-reviewer/runner.mjs', 'scripts/ci-reviewer/post-check.mjs']);
  // What those two load: every relative import, followed to its end. main's
  // classifier, its config and its scanner are loaded by name, and the brief
  // and the account table are read by name, so they are added by hand.
  const tools = reviewerMainTools.map((name) => `scripts/${name}`);
  const loaded = new Set();
  const pending = [...started, ...tools, 'scripts/ci-reviewer/brief-template.md', 'scripts/ci-reviewer/accounts.json'];
  while (pending.length > 0) {
    const file = pending.pop();
    if (loaded.has(file)) continue;
    assert.ok(exists(file), `${file} is loaded and does not exist`);
    loaded.add(file);
    if (!file.endsWith('.mjs')) continue;
    for (const match of read(file).matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])(\.{1,2}\/[^'"]+)\1/g)) {
      pending.push(join(dirname(file), match[2]));
    }
  }
  const files = [...loaded].sort();
  assert.ok(files.length >= 15, `the walk found ${files.length} files`);
  for (const must of [...started, ...tools, 'scripts/ci-reviewer/eligibility.mjs', 'scripts/ci-reviewer/pr-data.mjs', 'scripts/ci-reviewer/verdict.mjs', 'scripts/ci-reviewer/credentials.mjs']) {
    assert.ok(files.includes(must), `the walk missed ${must}`);
  }
  // The controls: the lists are not "everything".
  assert.equal(isReviewerProtectedPath('docs/ci/ci-reviewer.md'), false);
  assert.equal(isReviewerProtectedPath('scripts/check-markdown-links.mjs'), false);
  const mainTools = await loadReviewerMainTools();
  assert.equal(mainTools.evaluateFounderLock(['docs/ci/ci-reviewer.md']).blocked, false);
  for (const file of [...files, CI_REVIEWER, 'scripts/ci-workflows.test.mjs']) {
    // main's own automerge gate refuses a change to it without the founder.
    assert.equal(mainTools.evaluateFounderLock([file]).blocked, true, `${file} runs beside a token and is not locked on main`);
    // And the reviewer itself never reviews one: a paid review of a change
    // to the reviewer would be the reviewer passing its own limits.
    assert.equal(decideReviewerPaths([file], mainTools).eligible, false, `the reviewer would review a change to ${file}`);
  }
  for (const file of [...files, CI_REVIEWER]) {
    assert.equal(isReviewerProtectedPath(file), true, `${file} is not on the reviewer's own list`);
  }
});

test('CI reviewer v2: the recorded-suites rule is main\'s own list: the planner\'s recordings folder and the name every recorded suite has', () => {
  // The folder. main's planner reads its recordings from one root, relative to
  // apps/api. The reviewer's rule must be that folder, not a copy that drifts.
  const planner = read('scripts/ci/mongo-specs.mjs');
  const root = /^const RECORDED_ROOT = "([^"]+)";$/m.exec(planner)?.[1];
  assert.equal(root, 'src/test-support/recorded/', 'the planner names its recordings root');
  const folder = `apps/api/${root}`;
  assert.equal(exists(folder), true);
  assert.equal(reviewerNeedsReplay(`${folder}any-suite/01-step.json`), true);
  // Every file main keeps there is on the list, whatever its kind.
  const names = (rel) => readdirSync(resolve(repoRoot, rel), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => `${rel}/${relative(resolve(repoRoot, rel), join(entry.parentPath ?? entry.path, entry.name))}`);
  const recordings = names(folder.slice(0, -1));
  assert.ok(recordings.length > 1000, `only ${recordings.length} recordings were found`);
  for (const file of recordings) assert.equal(reviewerNeedsReplay(file), true, `${file} is a recording and is not on the list`);

  // The name. Every spec of apps/api that calls itself recorded is on the
  // list, on MongoDB and on Postgres. A recorded suite added under a name the
  // rule does not read would be reviewed without a replay, so it fails here.
  const specs = [...names('apps/api/src'), ...names('apps/api/test')]
    .filter((file) => /\.(?:spec|e2e-spec)\.ts$/.test(file) && !file.startsWith(folder));
  const recorded = specs.filter((file) => /\.recorded\./i.test(file.slice(file.lastIndexOf('/') + 1)));
  assert.ok(recorded.length > 100, `only ${recorded.length} recorded suites were found`);
  for (const file of recorded) assert.equal(reviewerNeedsReplay(file), true, `${file} is a recorded suite and is not on the list`);
  assert.ok(recorded.some((file) => file.endsWith('.recorded.mongo.spec.ts')));
  assert.ok(recorded.some((file) => file.endsWith('.recorded.postgres.spec.ts')));
  // The control: the list is not "every spec". Most specs of apps/api are not on it.
  const others = specs.filter((file) => !reviewerNeedsReplay(file));
  assert.ok(others.length > recorded.length, 'the rule would send every spec to a seat');
  assert.equal(reviewerNeedsReplay('apps/api/src/test-support/recorded-response.ts'), false);
  // The rule is read from the reviewer's own module, a file of main that no
  // pull request can change without the founder.
  assert.match(read('scripts/ci-reviewer/eligibility.mjs'), /^const RECORDINGS_ROOT = 'apps\/api\/src\/test-support\/recorded\/';$/m);
});

test('CI reviewer v2: the workflow is plain YAML, so a line check reads it as the parser does', () => {
  const w = read(CI_REVIEWER);
  // The tests above read this file line by line. A quoted key can spell
  // `permissions` or `id-token` with escapes, and a merge key or a second
  // document can add a grant or a trigger far from where a line check looks.
  // None of those forms is needed here, so none is allowed.
  assert.deepEqual(
    [...w.matchAll(/^([A-Za-z_-]+):/gm)].map((m) => m[1]),
    ['name', 'on', 'permissions', 'jobs'],
  );
  assert.doesNotMatch(w, /^\s*(?:- )?["'][^\n]*["']\s*:/m, 'a quoted key');
  assert.doesNotMatch(w, /^\s*[?:](?:\s|$)/m, 'a key or value on a line of its own (`? key`, `: value`)');
  assert.doesNotMatch(w, /:\s*(?:\[\s*)?\{(?!\{)/, 'a flow mapping');
  assert.doesNotMatch(w, /^\s*<<\s*:/m, 'a merge key');
  assert.doesNotMatch(w, /^(?:---|\.\.\.)\s*$/m, 'a second document');
  assert.doesNotMatch(w, /[&*][A-Za-z_][A-Za-z0-9_-]*\s*$/m, 'an anchor or an alias');
  assert.doesNotMatch(w, /\t/, 'a tab');
  assert.doesNotMatch(w, /\r/, 'a carriage return');
  assert.doesNotMatch(w, /\\\n/, 'a command split over two lines');
  // Under `jobs:`, the only lines two spaces deep are the three job names. A
  // job written on one line would not be in the job list the tests read.
  assert.deepEqual(
    w.slice(w.search(/^jobs:\s*$/m)).split('\n').filter((line) => /^ {2}\S/.test(line)),
    CI_REVIEWER_JOBS.map((job) => `  ${job}:`),
  );
  // `shell:` and `defaults:` can turn on a shell trace for every script.
  assert.doesNotMatch(stripComments(w), /^\s*(?:- )?(?:shell|defaults):/m);
  // Each job block starts once, so a later copy cannot replace the one the
  // tests read. The same for each named step.
  for (const job of CI_REVIEWER_JOBS) {
    assert.equal((w.match(new RegExp(`^ {2}${escapeRegExp(job)}:`, 'gm')) ?? []).length, 1, job);
  }
  const stepNames = [...w.matchAll(/^ {6}- name: (.+)$/gm)].map((m) => m[1]);
  assert.equal(new Set(stepNames).size, stepNames.length, 'a step name is used twice');
  assert.deepEqual(
    [...w.matchAll(/^ {6}- (.+)$/gm)].map((m) => m[1]),
    [...CI_REVIEWER_GATE_STEPS, ...CI_REVIEWER_REVIEW_STEPS, ...CI_REVIEWER_POST_STEPS],
  );
  // Node is pinned in both jobs that start main's code.
  assert.equal((w.match(/actions\/setup-node@820762786026740c76f36085b0efc47a31fe5020/g) ?? []).length, 2);
  assert.equal((w.match(/node-version: "26\.5\.1"/g) ?? []).length, 2);
  assert.equal((w.match(/node-version/g) ?? []).length, 2);
  assert.equal((w.match(/package-manager-cache: false/g) ?? []).length, 2);
  assert.doesNotMatch(w, /depot-ubuntu-24\.04-/);
  assert.equal((w.match(/^ {4}runs-on: depot-ubuntu-24\.04$/gm) ?? []).length, 3);
  assert.equal((w.match(/persist-credentials: false/g) ?? []).length, 2);
});

test('CI reviewer v2: a change to a file of the reviewer runs these contracts, locally and in CI', () => {
  const areas = loadAreasManifest();
  const filters = parseCiYmlFilters(read(CI));
  const workflowsArea = areas.areas.find((area) => area.id === 'workflows');
  assert.ok(workflowsArea, 'workflows area must exist');
  assert.deepEqual(filters.workflows, workflowsArea.paths);
  assert.ok(filters.workflows.includes('scripts/ci-reviewer/**'));
  // These contracts read the workflow, the README row, the account table and
  // the reviewer's modules, and they start the reviewer's own tests. A pull
  // request that touches only one of those files must still run this file.
  for (const file of [
    CI_REVIEWER,
    DEPOT_WORKFLOWS_README,
    'scripts/ci-reviewer/accounts.json',
    'scripts/ci-reviewer/runner.mjs',
    'scripts/ci-reviewer/post-check.mjs',
    'scripts/ci-reviewer/sdk-options.mjs',
    'scripts/ci-reviewer/brief-template.md',
    'scripts/ci-reviewer/runner.test.mjs',
    'scripts/ci-reviewer/github-fixture.mjs',
  ]) {
    assert.ok(
      resolveTouchedAreas([file], areas).resolved.includes('workflows'),
      `${file} must light the workflows area (scripts/ci/areas.json), which runs this file`,
    );
    assert.match(
      toShellFlags(resolveTouchedAreas([file], areas).resolved, areas),
      /^CI_WORKFLOWS=1$/m,
      `${file} must run the workflow contract in pre-push`,
    );
  }
  // The workflows job and the pre-push step both run this file.
  assert.match(jobBlock(read(CI), 'workflows'), /^ {6}- run: node --test scripts\/ci-workflows\.test\.mjs$/m);
  assert.ok(workflowsArea.ciJobs.includes('workflows'));
  assert.equal(workflowsArea.localCommands.find(({ label }) => label === 'ci   · workflow contract')?.command, 'npm run test:ci-workflows');
  assert.ok(
    JSON.parse(read('package.json')).scripts['test:ci-workflows'].split(/\s+/).includes('scripts/ci-workflows.test.mjs'),
    'pre-push must run this file',
  );
});

// The reviewer's unit tests, as they stand today. A file may be added; none
// of these may go.
const CI_REVIEWER_UNIT_TESTS = [
  'accounts.test.mjs',
  'credentials.test.mjs',
  'eligibility.test.mjs',
  'post-check.test.mjs',
  'pr-data.test.mjs',
  'prompt.test.mjs',
  'reused-exports.test.mjs',
  'runner.test.mjs',
  'sdk-options.test.mjs',
  'secret-scan.test.mjs',
  'verdict.test.mjs',
];
// One `node --test` run of its own. The run of this file sets
// NODE_TEST_CONTEXT, and a nested run that inherits it reports to its parent
// and ends with code 0 whatever its tests did. So that variable is left out,
// and so is every GIT_* variable.
const spawnCiReviewerTests = (files) => {
  const { NODE_TEST_CONTEXT: _parentContext, ...env } = scrubGitEnv(process.env);
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files], {
    cwd: repoRoot,
    encoding: 'utf8',
    env,
    timeout: 5 * 60 * 1000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const count = (word) => Number(new RegExp(`^# ${word} ([0-9]+)$`, 'm').exec(run.stdout ?? '')?.[1] ?? NaN);
  return {
    status: run.status,
    tests: count('tests'),
    pass: count('pass'),
    fail: count('fail'),
    cancelled: count('cancelled'),
    skipped: count('skipped'),
    log: `${run.stdout ?? ''}\n${run.stderr ?? ''}`.slice(-20000),
  };
};

test('CI reviewer v2: the reviewer\'s own tests run with this file, and one failing test fails it', () => {
  // The control first: a test that fails, started the same way, must end the
  // run with code 1. Without it a nested run that can never fail looks green.
  const planted = mkdtempSync(join(tmpdir(), 'ci-reviewer-nested-'));
  try {
    const plantedFile = join(planted, 'fail.test.mjs');
    writeFileSync(
      plantedFile,
      "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('passes', () => {});\ntest('fails', () => { assert.equal(1, 2); });\n",
    );
    const control = spawnCiReviewerTests([plantedFile]);
    assert.equal(control.status, 1, control.log);
    assert.deepEqual([control.tests, control.pass, control.fail], [2, 1, 1], control.log);
  } finally {
    rmSync(planted, { recursive: true, force: true });
  }

  const unitTests = readdirSync(resolve(repoRoot, 'scripts/ci-reviewer'))
    .filter((name) => name.endsWith('.test.mjs'))
    .sort();
  for (const name of CI_REVIEWER_UNIT_TESTS) {
    assert.ok(unitTests.includes(name), `scripts/ci-reviewer/${name} is gone`);
  }
  const result = spawnCiReviewerTests(unitTests.map((name) => join('scripts/ci-reviewer', name)));
  assert.equal(result.status, 0, result.log);
  // Every test ran and passed: none failed, was cancelled or was skipped, and
  // there is at least one test for each file.
  assert.equal(result.fail, 0, result.log);
  assert.equal(result.cancelled, 0, result.log);
  assert.equal(result.skipped, 0, result.log);
  assert.ok(result.tests >= unitTests.length, `only ${result.tests} tests ran`);
  assert.equal(result.pass, result.tests, result.log);
});

// Every script of the workflow, line for line. The tests above say what each
// script must and must not do, and they run most of them. They cannot list
// every line that could be added: a second command after the runner, a line
// that prints a value, a file of the checkout started with `|| true`. So the
// text of each script is also held here, where a change shows as a line
// diff with the step's name. Change a script and this list together, after
// the change has been read against the test of that step.
const CI_REVIEWER_SCRIPTS = {
  'Check the dispatch inputs': [
    'set -euo pipefail',
    'ok=yes',
    'if ! [[ $CI_REVIEWER_HEAD =~ ^[0-9a-f]{40}$ ]]; then',
    '  ok=no',
    'fi',
    'if ! [[ $CI_REVIEWER_PR =~ ^[0-9]+$ ]]; then',
    '  ok=no',
    'fi',
    'echo "inputs_ok=$ok" >> "$GITHUB_OUTPUT"',
  ],
  'Refuse a bad dispatch input': [
    'set -euo pipefail',
    'if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then',
    '  {',
    '    echo \'### CI reviewer\'',
    '    echo \'NO VERDICT (bad input)\'',
    '  } >> "$GITHUB_STEP_SUMMARY"',
    'fi',
    'exit 0',
  ],
  'Read the paid switch': [
    'set -euo pipefail',
    'if [ "${CI_REVIEWER_PAID:-}" = on ]; then',
    '  echo "paid=on" >> "$GITHUB_OUTPUT"',
    'else',
    '  echo "paid=off" >> "$GITHUB_OUTPUT"',
    'fi',
  ],
  'Read the verdict ledger': [
    'set -euo pipefail',
    'comments="$RUNNER_TEMP/ci-reviewer-comments.json"',
    'flag="$RUNNER_TEMP/ci-reviewer-ledger.ok"',
    'printf \'%s\\n\' \'[]\' > "$comments"',
    'if [ ! -f scripts/ci-reviewer/accounts.json ]; then',
    '  printf \'%s\\n\' missing > "$flag"',
    '  exit 0',
    'fi',
    'set +e',
    'since="$(',
    '  node --input-type=module -e \'',
    '    const chunks = [];',
    '    for await (const chunk of process.stdin) chunks.push(chunk);',
    '    const raw = Buffer.concat(chunks).toString("utf8");',
    '    let table;',
    '    try { table = JSON.parse(raw); } catch { process.exit(2); }',
    '    const since = table && table.ledger_since;',
    '    if (typeof since !== "string" || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/.test(since)) process.exit(2);',
    '    process.stdout.write(since);',
    '  \' < scripts/ci-reviewer/accounts.json',
    ')"',
    'node_code=$?',
    'set -e',
    'if [ "$node_code" -ne 0 ] || [ -z "${since:-}" ]; then',
    '  printf \'%s\\n\' unreadable > "$flag"',
    '  exit 0',
    'fi',
    'if ! printf \'%s\' "$GITHUB_REPOSITORY" | grep -Eq \'^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$\'; then',
    '  printf \'%s\\n\' unreadable > "$flag"',
    '  exit 0',
    'fi',
    '# At most 32 MiB of comments is read. A longer list is cut short, so',
    '# it does not parse below and the ledger is unreadable, never zero.',
    'set +e',
    'body="$(gh api --paginate --slurp "/repos/${GITHUB_REPOSITORY}/issues/comments?since=${since}&per_page=100" 2>/dev/null | head -c 33554432)"',
    'api_code=$?',
    'set -e',
    'if [ "$api_code" -ne 0 ]; then',
    '  printf \'%s\\n\' \'[]\' > "$comments"',
    '  printf \'%s\\n\' unreadable > "$flag"',
    '  exit 0',
    'fi',
    'set +e',
    'printf \'%s\' "$body" | node --input-type=module -e \'',
    '  const chunks = [];',
    '  for await (const chunk of process.stdin) chunks.push(chunk);',
    '  const raw = Buffer.concat(chunks).toString("utf8");',
    '  let value;',
    '  try { value = JSON.parse(raw); } catch { process.exit(2); }',
    '  if (!Array.isArray(value)) process.exit(2);',
    '  const flat = value.every((page) => Array.isArray(page)) ? value.flat() : value;',
    '  if (!Array.isArray(flat)) process.exit(2);',
    '  process.stdout.write(JSON.stringify(flat));',
    '\' > "$comments"',
    'parse_code=$?',
    'set -e',
    'if [ "$parse_code" -ne 0 ]; then',
    '  printf \'%s\\n\' \'[]\' > "$comments"',
    '  printf \'%s\\n\' unreadable > "$flag"',
    '  exit 0',
    'fi',
    'printf \'%s\\n\' ok > "$flag"',
    'exit 0',
  ],
  'Review': [
    'set -euo pipefail',
    'OUT="$CI_REVIEWER_OUT"',
    'mkdir -p "$OUT"',
    'rm -f "$OUT/call-started"',
    'printf \'%s\\n\' skip > "$OUT/post.txt"',
    'note() {',
    '  flag=skip',
    '  if [ -f "$OUT/post.txt" ]; then',
    '    flag="$(tr -d \'[:space:]\' < "$OUT/post.txt")"',
    '  fi',
    '  if [ "$flag" != redacted ] && [ -n "${GITHUB_STEP_SUMMARY:-}" ] && [ -f "$OUT/summary.txt" ]; then',
    '    {',
    '      echo \'### CI reviewer\'',
    '      cat "$OUT/summary.txt"',
    '    } >> "$GITHUB_STEP_SUMMARY"',
    '  fi',
    '}',
    'set +e',
    'node scripts/ci-reviewer/runner.mjs',
    'code=$?',
    'set -e',
    'flag=skip',
    'if [ -f "$OUT/post.txt" ]; then',
    '  flag="$(tr -d \'[:space:]\' < "$OUT/post.txt")"',
    'fi',
    '# The runner writes call-started before it asks the model. With that',
    '# mark and no decision to post, the runner was stopped or failed',
    '# after the call began, and the cost is not known. The post job',
    '# then posts the bare line, which the ledger counts at the most',
    '# one review can cost.',
    'if [ "$flag" != post ] && [ "$flag" != redacted ] && [ -f "$OUT/call-started" ]; then',
    '  rm -f "$OUT/verdict.txt" "$OUT/summary.txt" "$OUT/comment.txt"',
    '  printf \'%s\\n\' redacted > "$OUT/post.txt"',
    '  flag=redacted',
    'fi',
    '# Green on redacted: the post job needs this job\'s output, and it',
    '# is the post job that ends red.',
    'if [ "$flag" = redacted ]; then',
    '  echo "comment=redacted" >> "$GITHUB_OUTPUT"',
    '  exit 0',
    'fi',
    '# A decision the runner wrote is handed on whatever its exit code:',
    '# the review was paid for, and the post job checks every file again.',
    'if [ "$flag" = post ]; then',
    '  echo "comment=post" >> "$GITHUB_OUTPUT"',
    '  note',
    '  exit 0',
    'fi',
    'if [ "$code" -ne 0 ]; then',
    '  printf \'%s\\n\' \'NO VERDICT (error: review)\' > "$OUT/verdict.txt"',
    '  printf \'%s\\n\' \'NO VERDICT (error: review)\' > "$OUT/summary.txt"',
    '  printf \'%s\\n\' skip > "$OUT/post.txt"',
    '  rm -f "$OUT/comment.txt"',
    '  echo "comment=skip" >> "$GITHUB_OUTPUT"',
    '  note',
    '  exit 0',
    'fi',
    'echo "comment=skip" >> "$GITHUB_OUTPUT"',
    'note',
    'exit 0',
  ],
  'Remove the token folder': [
    'if [ -n "${RUNNER_TEMP:-}" ]; then',
    '  rm -rf -- "$RUNNER_TEMP"/ci-reviewer-oidc "$RUNNER_TEMP"/ci-reviewer-oidc-* >/dev/null 2>&1 || true',
    'fi',
    'exit 0',
  ],
  'Check the verdict again and post it': [
    'set -euo pipefail',
    'rm -f "$CI_REVIEWER_POST_OUT/comment.txt"',
    'set +e',
    'node scripts/ci-reviewer/post-check.mjs',
    'code=$?',
    'set -e',
    'if [ ! -f "$CI_REVIEWER_POST_OUT/comment.txt" ]; then',
    '  exit "$code"',
    'fi',
    'for attempt in 1 2 3; do',
    '  if gh pr comment "$CI_REVIEWER_PR" --body-file "$CI_REVIEWER_POST_OUT/comment.txt"; then',
    '    printf \'posted %s\\n\' "${GITHUB_RUN_ID:-}-${GITHUB_RUN_ATTEMPT:-}" > "$RUNNER_TEMP/ci-reviewer-posted"',
    '    exit "$code"',
    '  fi',
    '  if [ "$attempt" -lt 3 ]; then',
    '    sleep $((attempt * 10))',
    '  fi',
    'done',
    'head7=unknown',
    'if [[ $CI_REVIEWER_HEAD =~ ^[0-9a-f]{40}$ ]]; then',
    '  head7="${CI_REVIEWER_HEAD:0:7}"',
    'fi',
    "printf 'CI review NO VERDICT (comment failed) at %s\\n' \"$head7\" > \"$CI_REVIEWER_POST_OUT/bare.txt\"",
    'set +e',
    'gh pr comment "$CI_REVIEWER_PR" --body-file "$CI_REVIEWER_POST_OUT/bare.txt"',
    'bare=$?',
    'set -e',
    'if [ "$bare" -ne 0 ]; then',
    '  exit "$bare"',
    'fi',
    'printf \'posted %s\\n\' "${GITHUB_RUN_ID:-}-${GITHUB_RUN_ATTEMPT:-}" > "$RUNNER_TEMP/ci-reviewer-posted"',
    'exit 1',
  ],
  'Post the bare line of a review with no ledger line': [
    'set -euo pipefail',
    'mark="$RUNNER_TEMP/ci-reviewer-posted"',
    'if [ -f "$mark" ] && [ "$(cat "$mark")" = "posted ${GITHUB_RUN_ID:-}-${GITHUB_RUN_ATTEMPT:-}" ]; then',
    '  exit 0',
    'fi',
    'if ! [[ $CI_REVIEWER_PR =~ ^[1-9][0-9]{0,9}$ ]] || ! [[ $CI_REVIEWER_HEAD =~ ^[0-9a-f]{40}$ ]]; then',
    "  echo 'NO VERDICT (bad input)'",
    '  exit 1',
    'fi',
    'body="$RUNNER_TEMP/ci-reviewer-bare.txt"',
    "printf 'CI review NO VERDICT (review lost) at %s\\n' \"${CI_REVIEWER_HEAD:0:7}\" > \"$body\"",
    'code=1',
    'for attempt in 1 2 3; do',
    '  set +e',
    '  gh pr comment "$CI_REVIEWER_PR" --body-file "$body"',
    '  code=$?',
    '  set -e',
    '  if [ "$code" -eq 0 ]; then',
    "    echo 'NO VERDICT (review lost)'",
    '    exit 1',
    '  fi',
    '  if [ "$attempt" -lt 3 ]; then',
    '    sleep $((attempt * 10))',
    '  fi',
    'done',
    'exit "$code"',
  ],
};

test('CI reviewer v2: every script of the workflow is the reviewed script, line for line, and each job and step has only its known keys', () => {
  const w = read(CI_REVIEWER);
  for (const [stepName, script] of Object.entries(CI_REVIEWER_SCRIPTS)) {
    assert.deepEqual(namedStepScript(w, stepName).split('\n'), script, `the script of "${stepName}" changed`);
  }
  // No step with a script is missing from the list above.
  assert.equal((stripComments(w).match(/^\s+(?:- )?run:/gm) ?? []).length, Object.keys(CI_REVIEWER_SCRIPTS).length);

  // The keys of each job and of each step. A key that is not here is a way to
  // change how a step runs without changing its script: a container, a
  // matrix, another shell, a working directory, continue-on-error.
  const jobKeys = {};
  const stepKeys = {};
  let job = null;
  let step = null;
  let inRun = false;
  const lines = w.split('\n');
  for (const line of lines.slice(lines.indexOf('jobs:') + 1)) {
    if (/^\s*#/.test(line) || line.trim() === '') continue;
    const jobMatch = /^ {2}([a-z]+):$/.exec(line);
    if (jobMatch) {
      job = jobMatch[1];
      jobKeys[job] = [];
      step = null;
      inRun = false;
      continue;
    }
    const jobKey = /^ {4}([A-Za-z_-]+):/.exec(line);
    if (jobKey) {
      jobKeys[job].push(jobKey[1]);
      step = null;
      inRun = false;
      continue;
    }
    const first = /^ {6}- ([A-Za-z_-]+):\s*(.*)$/.exec(line);
    if (first) {
      step = `${job}: ${first[1] === 'name' ? first[2] : first[2].split('@')[0]}`;
      stepKeys[step] = [first[1]];
      inRun = false;
      continue;
    }
    const key = /^ {8}([A-Za-z_-]+):/.exec(line);
    if (key && step && !inRun) {
      stepKeys[step].push(key[1]);
      if (key[1] === 'run') inRun = true;
    }
  }
  assert.deepEqual(jobKeys, {
    gate: ['if', 'runs-on', 'timeout-minutes', 'outputs', 'steps'],
    review: ['needs', 'if', 'runs-on', 'timeout-minutes', 'concurrency', 'permissions', 'outputs', 'steps'],
    post: ['needs', 'if', 'runs-on', 'timeout-minutes', 'permissions', 'steps'],
  });
  assert.deepEqual(stepKeys, {
    'gate: Check the dispatch inputs': ['name', 'id', 'env', 'run'],
    'gate: Refuse a bad dispatch input': ['name', 'if', 'run'],
    'gate: Read the paid switch': ['name', 'id', 'env', 'run'],
    'review: actions/setup-node': ['uses', 'with'],
    'review: actions/checkout': ['uses', 'with'],
    'review: Read the verdict ledger': ['name', 'env', 'run'],
    'review: Review': ['name', 'id', 'env', 'run'],
    'review: Upload the verdict': ['name', 'id', 'if', 'uses', 'with'],
    'review: Remove the token folder': ['name', 'if', 'run'],
    'post: actions/setup-node': ['uses', 'with'],
    'post: actions/checkout': ['uses', 'with'],
    'post: Download the verdict': ['name', 'if', 'uses', 'with'],
    'post: Check the verdict again and post it': ['name', 'if', 'env', 'run'],
    'post: Post the bare line of a review with no ledger line': ['name', 'if', 'env', 'run'],
  });
  assert.doesNotMatch(stripComments(w), /continue-on-error|working-directory/);
});

test('CI reviewer v2: the workflow, its review job, its ledger step and its post job are the reviewed text', () => {
  const w = read(CI_REVIEWER);
  const rawReview = rawJobBlock(w, 'review');
  const sha256 = (text) => createHash('sha256').update(text).digest('hex');
  // Narrowest first, so the message names the smallest part that changed.
  assert.equal(
    sha256(stepBlock(rawReview, 'Read the verdict ledger')),
    CI_REVIEWER_LEDGER_STEP_SHA256,
    'the ledger step changed: it reads the comment list beside the token request credential',
  );
  assert.equal(
    sha256(rawReview),
    CI_REVIEWER_REVIEW_JOB_SHA256,
    'the review job changed: every line of it runs with the token request credential. Read the change against the named tests, then update CI_REVIEWER_REVIEW_JOB_SHA256',
  );
  assert.equal(
    sha256(rawJobBlock(w, 'post')),
    CI_REVIEWER_POST_JOB_SHA256,
    'the post job changed: its token can write to the pull request. Read the change against the named tests, then update CI_REVIEWER_POST_JOB_SHA256',
  );
  assert.equal(
    sha256(w),
    CI_REVIEWER_WORKFLOW_SHA256,
    'the workflow changed outside the review and post jobs. Read the change against the named tests (triggers, grants, the paid switch), then update CI_REVIEWER_WORKFLOW_SHA256',
  );
});

// The Railway drift check compares gogocash-app-preview with the digest of
// the app image's preview lane tag on GHCR (orchestrator, 25 Nov, option a).
// Only the drift job holds packages: read, no pull request run starts the
// workflow, and a failed read leaves the digest empty, so the check fails
// closed on the app (scripts/railway-config-drift.test.mjs proves that half).
test('Railway drift: only the drift job adds packages: read, and no pull request run starts it', () => {
  const w = read(RAILWAY_DRIFT);
  const code = stripComments(w);
  assert.deepEqual(workflowTriggers(w).sort(), ['schedule', 'workflow_dispatch']);
  const beforeJobs = w.slice(0, w.search(/^jobs:\s*$/m));
  const topLevel = /^permissions:\n((?: {2}\S.*\n)+)/m.exec(beforeJobs)?.[1] ?? '';
  assert.deepEqual(topLevel.split('\n').map((line) => line.trim()).filter(Boolean), ['contents: read']);
  assert.deepEqual(jobPermissions(rawJobBlock(w, 'drift')), ['contents: read', 'packages: read']);
  assert.equal((code.match(/^\s*permissions:\s*$/gm) ?? []).length, 2, 'one block for the workflow, one for the drift job');
  assert.equal(code.split('packages:').length - 1, 1, 'packages: read is written once, on the drift job');
  assert.doesNotMatch(code, /write-all|read-all|:\s*write\s*$/m);
  assert.match(jobBlock(w, 'drift'), /^\s{4}if:\s*github\.ref == 'refs\/heads\/main'\s*$/m);

  // The job token goes to the GHCR read alone, which only the preview leg runs.
  assert.deepEqual(
    code.split('\n').filter((line) => line.includes('github.token')).map((line) => line.trim()),
    ['GHCR_READ_TOKEN: ${{ github.token }}'],
  );
  const ghcrStep = stepBlock(code, 'Read the preview app image digest from GHCR');
  assert.equal(stepCondition(ghcrStep), "matrix.environment == 'preview'");
  assert.match(ghcrStep, /^\s{8}id:\s*ghcr\s*$/m);
  assert.deepEqual(stepEnvLines(ghcrStep), [
    'GHCR_READ_TOKEN: ${{ github.token }}',
    'GHCR_READ_USER: ${{ github.actor }}',
  ]);
  assert.ok(
    stepEnvLines(stepBlock(code, 'Compare deployed config with the promoted branch')).includes(
      'RAILWAY_EXPECTED_PREVIEW_APP_IMAGE: ${{ steps.ghcr.outputs.app_image }}',
    ),
    'the check must receive the digest the read step found, and nothing else',
  );
});

test('Railway drift: the GHCR read writes the lane tag digest, or an empty value and an error, and keeps the token off the command line', () => {
  const script = stepRunScript(read(RAILWAY_DRIFT), 'Read the preview app image digest from GHCR');
  const root = mkdtempSync(join(tmpdir(), 'drift-ghcr-'));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'docker'),
    `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$FAKE_DOCKER_LOG"
case "$1" in
  login) cat > "$FAKE_DOCKER_STDIN"; exit "$FAKE_LOGIN_EXIT" ;;
  logout) exit 0 ;;
  buildx) [ "$FAKE_INSPECT_EXIT" = 0 ] || exit "$FAKE_INSPECT_EXIT"; printf '%s' "$FAKE_MANIFEST" ;;
  *) exit 64 ;;
esac
`,
  );
  chmodSync(join(bin, 'docker'), 0o755);
  const token = 'ghs_drift-canary-token-never-on-argv';
  const digest = `sha256:${'7d'.repeat(32)}`;
  const run = (name, { login = 0, inspect = 0, manifest = '' }) => {
    const dir = join(root, name);
    mkdirSync(dir);
    const files = { log: join(dir, 'argv'), stdin: join(dir, 'stdin'), output: join(dir, 'output') };
    writeFileSync(files.log, '');
    writeFileSync(files.output, '');
    const result = spawnSync('bash', ['-c', script], {
      encoding: 'utf8',
      env: {
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        GITHUB_OUTPUT: files.output,
        GHCR_READ_TOKEN: token,
        GHCR_READ_USER: 'drift-reader',
        FAKE_DOCKER_LOG: files.log,
        FAKE_DOCKER_STDIN: files.stdin,
        FAKE_LOGIN_EXIT: String(login),
        FAKE_INSPECT_EXIT: String(inspect),
        FAKE_MANIFEST: manifest,
      },
    });
    const argv = readFileSync(files.log, 'utf8').trim().split('\n');
    assert.equal(result.status, 0, `${name}: the step itself never fails; the check does\n${result.stderr}`);
    assert.equal(argv.join('\n').includes(token), false, `${name}: the token reached a command line`);
    assert.equal(argv.at(-1), 'logout ghcr.io', `${name}: the step must log out`);
    assert.equal(readFileSync(files.stdin, 'utf8'), token, `${name}: the token goes in on stdin`);
    return { argv, output: readFileSync(files.output, 'utf8'), stdout: result.stdout };
  };

  try {
    const found = run('read', { manifest: JSON.stringify({ mediaType: 'application/vnd.oci.image.index.v1+json', digest }) });
    assert.equal(found.output, `app_image=ghcr.io/mygogocash/gogocash-app-web@${digest}\n`);
    assert.deepEqual(found.argv, [
      'login ghcr.io --username drift-reader --password-stdin',
      'buildx imagetools inspect ghcr.io/mygogocash/gogocash-app-web:preview --format {{json .Manifest}}',
      'logout ghcr.io',
    ]);
    assert.doesNotMatch(found.stdout, /::error::/);

    for (const [name, outcome] of Object.entries({
      denied: { login: 1 },
      unreadable: { inspect: 1 },
      'no-digest': { manifest: JSON.stringify({ mediaType: 'application/vnd.oci.image.index.v1+json' }) },
      'short-digest': { manifest: JSON.stringify({ digest: 'sha256:7d2b' }) },
      'not-json': { manifest: 'denied: requested access to the resource is denied' },
    })) {
      const failed = run(name, outcome);
      assert.equal(failed.output, 'app_image=\n', `${name}: no digest it did not read`);
      assert.match(failed.stdout, /^::error::Could not read the digest of ghcr\.io\/mygogocash\/gogocash-app-web:preview\./m, name);
    }
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

// 26 Nov 2026: a pull request job's token creates and edits check runs as
// Depot Code Access (app 219785), the app of every Depot check run before the
// Depot Checks apps were connected (probes #7054 and #7057). So a gate counts
// a check run only when its app id is on the one list in
// .depot/check-run-apps.json: Depot's five Depot Checks apps.
const DEPOT_CHECKS_APP_IDS = [4964980, 4968192, 5531737, 5732563, 5732823];

test('the accepted check-run app list holds exactly the five Depot Checks apps, under .depot, where automerge never merges a change', () => {
  assert.equal(relative(repoRoot, CHECK_RUN_APPS_FILE), '.depot/check-run-apps.json');
  assert.deepEqual(JSON.parse(read('.depot/check-run-apps.json')), { acceptedCheckApps: DEPOT_CHECKS_APP_IDS });
  assert.deepEqual([...loadCheckRunApps()], DEPOT_CHECKS_APP_IDS);
  assert.equal(JOB_TOKEN_APP_ID, 219785);
  assert.deepEqual(evaluateFounderLock(['.depot/check-run-apps.json'], loadRiskTierConfig()), {
    blocked: true,
    locked: ['.depot/check-run-apps.json'],
    reason: 'locked',
  });
});

test('the accepted check-run app list refuses a list that is missing, unreadable, empty, not ids, or names 219785', () => {
  const dir = mkdtempSync(join(tmpdir(), 'check-run-apps-'));
  try {
    const refused = (why) => (error) => error instanceof CheckRunAppsError && why.test(error.message);
    assert.throws(() => loadCheckRunApps(join(dir, 'missing.json')), refused(/\(\.depot\/check-run-apps\.json\) cannot be read/));
    for (const [label, text, why] of [
      ['not JSON', '{"acceptedCheckApps": [4964980,', /is not JSON/],
      ['no text', '', /is not JSON/],
      ['no key', '{"apps": [4964980]}', /missing or empty/],
      ['an empty list', '{"acceptedCheckApps": []}', /missing or empty/],
      ['null', 'null', /missing or empty/],
      ['an object for a list', '{"acceptedCheckApps": {"0": 4964980}}', /missing or empty/],
      ['one id, not a list', '{"acceptedCheckApps": 4964980}', /missing or empty/],
      ['a slug', '{"acceptedCheckApps": ["depot-checks"]}', /something other than an app id/],
      ['an id as text', '{"acceptedCheckApps": ["4964980"]}', /something other than an app id/],
      ['a fraction', '{"acceptedCheckApps": [4964980.5]}', /something other than an app id/],
      ['zero', '{"acceptedCheckApps": [0]}', /something other than an app id/],
      ['a negative id', '{"acceptedCheckApps": [-4964980]}', /something other than an app id/],
      ['219785 alone', '{"acceptedCheckApps": [219785]}', /holds 219785, Depot Code Access, which every job token can write as/],
      ['219785 among the five', `{"acceptedCheckApps": [${[...DEPOT_CHECKS_APP_IDS, 219785]}]}`, /holds 219785/],
    ]) {
      assert.throws(() => parseCheckRunApps(text), refused(why), label);
      const file = join(dir, 'list.json');
      writeFileSync(file, text);
      assert.throws(() => loadCheckRunApps(file), refused(why), `${label} (read from a file)`);
    }
    const one = parseCheckRunApps('{"acceptedCheckApps": [5732823]}');
    assert.deepEqual([...one], [5732823]);
    assert.ok(Object.isFrozen(one), 'no caller can add an app to the list it was given');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a check run counts only when its app id is on the accepted list', () => {
  const apps = loadCheckRunApps();
  for (const id of DEPOT_CHECKS_APP_IDS) assert.equal(isAcceptedApp({ app: { id } }, apps), true, String(id));
  for (const run of [
    { app: { id: 219785, slug: 'depot-code-access' } },
    { app: { id: 15368, slug: 'github-actions' } },
    { app: { id: '4964980' } },
    { app: { slug: 'depot-checks' } },
    { app: null },
    {},
    null,
  ]) {
    assert.equal(isAcceptedApp(run, apps), false, JSON.stringify(run));
  }
  assert.equal(
    otherApps([{ app: { id: 219785 } }, { app: { id: 15368 } }, { app: { id: 219785 } }, {}]),
    'only from app 219785, 15368, none, not on the accepted list (219785 is Depot Code Access: a fallback or a forgery)',
  );
  assert.equal(otherApps([{ app: { id: 15368 } }]), 'only from app 15368, not on the accepted list');
});

// Every reader of check runs takes its apps from .depot/check-run-apps.json.
// This finds each file in the workflows, the scripts and the card-delivery
// scripts that names a check-run read, and fails on a reader that does not
// use the list: a script imports loadCheckRunApps and isAcceptedApp from
// scripts/ci/check-run-apps.mjs; a shell script, or each workflow step that
// reads check runs, reads the file and checks it, and each run's app, with
// the jq below. Each exception names its reason.
const CHECK_RUN_READ = /check-runs|check_runs|checkRuns|statusCheckRollup|\/statuses\b/;
const ACCEPTED_APPS_JQ =
  '.acceptedCheckApps | select(type == "array" and length > 0 and all(.[]; type == "number" and . == floor and . > 0 and . != 219785))';
const ACCEPTED_APP_JQ = 'any($apps[]; . == $id)';
const CHECK_RUN_READER_DIRS = ['.depot/workflows', 'scripts', '.claude/skills/gogocash-card-delivery/scripts'];
const CARD_SCRIPTS = '.claude/skills/gogocash-card-delivery/scripts';
const REVIEWER_PROMPT =
  'a reviewer prompt: it shows an agent a gh command to spot a red gate and decides no merge; closeout.sh reads the gate with the list before any merge';
const CHECK_RUN_READ_EXCEPTIONS = {
  'scripts/ci-workflows.test.mjs': 'tests: fixtures and the checks in this file',
  'scripts/release-readiness.test.mjs': 'tests: a fake gh and its fixtures',
  'scripts/promote.test.mjs': 'tests: a fake gh and its fixtures',
  'scripts/promote-status.test.mjs': 'tests: check run fixtures and the messages they expect',
  [`${CARD_SCRIPTS}/tests/test-gate.sh`]: 'tests: stub gh fixtures',
  [`${CARD_SCRIPTS}/tests/test-closeout.sh`]: 'tests: stub gh fixtures',
  [`${CARD_SCRIPTS}/tests/bots-verdict.test.mjs`]: 'tests: check run fixtures for the review bots',
  [`${CARD_SCRIPTS}/bots-verdict.mjs`]: 'reads only the review bots\' own check runs (CodeRabbit, Greptile) by app slug as proof they reviewed a head; it never reads CI results, and those apps are not CI gates',
  [`${CARD_SCRIPTS}/workflows/card-build.js`]: REVIEWER_PROMPT,
  [`${CARD_SCRIPTS}/workflows/card-finish.js`]: REVIEWER_PROMPT,
  [`${CARD_SCRIPTS}/workflows/card-fix.js`]: REVIEWER_PROMPT,
};
const LANE_REUSE = 'Reuse the main scan of this exact commit (lane pushes only)';
const CHECK_RUN_READERS = [
  '.depot/workflows/automerge.yml > merge > Merge every green automerge PR',
  `.depot/workflows/devsecops.yml > gitleaks > ${LANE_REUSE}`,
  `.depot/workflows/devsecops.yml > semgrep > ${LANE_REUSE}`,
  '.depot/workflows/devsecops.yml > semgrep > Reuse the pull request scan of this exact tree (main pushes only)',
  `.depot/workflows/devsecops.yml > trivy-fs > ${LANE_REUSE}`,
  '.depot/workflows/promote.yml > production > Verify the exact SHA and fast-forward production',
  `${CARD_SCRIPTS}/closeout.sh`,
  `${CARD_SCRIPTS}/gate.sh`,
  'scripts/ci/main-push-reuse.mjs',
  'scripts/promote-status.mjs',
  'scripts/release-readiness.mjs',
];
const filesUnder = (dir) =>
  readdirSync(resolve(repoRoot, dir), { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : filesUnder(posix.join(dir, entry.name));
    return [posix.join(dir, entry.name)];
  });
// One entry per reading unit: a script, or a workflow step named by its job.
const checkRunReadUnits = (file, text) => {
  if (!/\.ya?ml$/.test(file)) return [{ where: file, text }];
  const code = stripComments(text);
  const jobs = [...code.slice(code.search(/^jobs:\s*$/m)).matchAll(/^ {2}([a-zA-Z0-9_-]+):\s*$/gm)].map((m) => m[1]);
  return jobs.flatMap((job) =>
    jobSteps(jobBlock(text, job))
      .filter((step) => CHECK_RUN_READ.test(step))
      .map((step) => ({ where: `${file} > ${job} > ${stepTitle(step)}`, text: step })),
  );
};
const usesAcceptedApps = (where, text) => {
  if (/\.(c|m)?js$/.test(where)) {
    const imports = (name) =>
      new RegExp(`import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*['"][^'"]*/check-run-apps\\.mjs['"]`).test(text);
    return imports('loadCheckRunApps') && imports('isAcceptedApp');
  }
  return text.includes('.depot/check-run-apps.json') && text.includes(ACCEPTED_APPS_JQ) && text.includes(ACCEPTED_APP_JQ);
};

test('every reader of check runs takes its apps from .depot/check-run-apps.json; each exception names its reason', () => {
  const files = CHECK_RUN_READER_DIRS.flatMap(filesUnder).filter((file) => CHECK_RUN_READ.test(read(file)));
  for (const [file, reason] of Object.entries(CHECK_RUN_READ_EXCEPTIONS)) {
    assert.ok(files.includes(file), `${file} no longer names a check-run read: drop its exception`);
    assert.ok(reason.length > 20, `${file}: give the exception a reason`);
  }
  const units = files.filter((file) => !Object.hasOwn(CHECK_RUN_READ_EXCEPTIONS, file)).flatMap((file) => checkRunReadUnits(file, read(file)));
  assert.deepEqual(units.map((unit) => unit.where).sort(), [...CHECK_RUN_READERS].sort(), 'a new reader of check runs: make it take the list, then name it here');
  for (const { where, text } of units) {
    assert.ok(usesAcceptedApps(where, text), `${where} reads check runs without the accepted app list in .depot/check-run-apps.json`);
  }
  // The check can fail: main's readers before the list did not use it.
  assert.equal(usesAcceptedApps('x.mjs', "const DEPOT_APP = { id: 219785 };\nget(`commits/${sha}/check-runs?filter=all`);"), false);
  assert.equal(usesAcceptedApps('x.sh', `gh api "repos/$R/commits/$H/check-runs?filter=latest" --jq '.check_runs[]'`), false);
  assert.equal(usesAcceptedApps('x.sh', `jq -ce '${ACCEPTED_APPS_JQ}' .depot/check-run-apps.json # and no app filter`), false);
});

// The automerge and production-promote steps, run as written with a fake gh,
// git, node and sleep in a checkout whose .depot/check-run-apps.json each case
// sets. `runs` are the check runs GitHub lists for the commit (one page).
const fakeTool = (bin, name, lines) => {
  writeFileSync(join(bin, name), ['#!/usr/bin/env bash', ...lines, ''].join('\n'));
  chmodSync(join(bin, name), 0o755);
};
const GH_FAKE = [
  'printf "gh %s\\n" "$*" >> "$FAKE_DIR/calls"',
  'jqexpr=""; prev=""; for a in "$@"; do [ "$prev" = "--jq" ] && jqexpr=$a; prev=$a; done',
  'case "$1 $2" in',
  '  "pr list") jq -r "$jqexpr" "$FAKE_DIR/prs.json" ;;',
  // A PR's own file when the case gives one ($3 is the PR number).
  '  "pr view") f="$FAKE_DIR/pr-$3.json"; [ -e "$f" ] || f="$FAKE_DIR/pr.json"; jq -r "$jqexpr" "$f" ;;',
  '  "api --paginate") jq -r "$jqexpr" "$FAKE_DIR/checks.json" ;;',
  '  "pr merge") if [ -e "$FAKE_DIR/refuse-merge-$3" ]; then echo "fake gh: merge refused" >&2; exit 1; fi; echo merged ;;',
  '  "pr comment") ;;',
  '  *) echo "fake gh: $*" >&2; exit 9 ;;',
  'esac',
];
const workflowStepRunner = (file, job, step, tools) => {
  // The raw job: comment stripping would cut a line such as `echo "PR #$pr"`.
  const script = stepRunScript(rawJobBlock(read(file), job), step);
  const root = mkdtempSync(join(tmpdir(), `${job}-step-`));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  for (const [name, lines] of Object.entries(tools)) fakeTool(bin, name, lines);
  let n = 0;
  // `prs`: the open labelled PRs a sweep lists. `pr`: fields over the PR every
  // read returns; `perPr`: fields over one PR's. `refuseMerge`: PR numbers
  // whose merge GitHub refuses.
  return (runs, env, { list = read('.depot/check-run-apps.json'), prs = [{ number: 42 }], pr = {}, perPr = {}, refuseMerge = [] } = {}) => {
    const dir = join(root, `case-${n++}`);
    mkdirSync(join(dir, '.depot'), { recursive: true });
    if (list !== null) writeFileSync(join(dir, '.depot/check-run-apps.json'), list);
    const head = 'f'.repeat(40);
    const base = { isDraft: false, baseRefName: 'main', state: 'OPEN', labels: [{ name: 'automerge' }], headRefOid: head, mergeable: 'MERGEABLE', ...pr };
    writeFileSync(join(dir, 'pr.json'), JSON.stringify(base));
    for (const [number, fields] of Object.entries(perPr)) writeFileSync(join(dir, `pr-${number}.json`), JSON.stringify({ ...base, ...fields }));
    for (const number of refuseMerge) writeFileSync(join(dir, `refuse-merge-${number}`), '');
    writeFileSync(join(dir, 'prs.json'), JSON.stringify(prs));
    writeFileSync(join(dir, 'checks.json'), JSON.stringify({ total_count: runs.length, check_runs: runs }));
    writeFileSync(join(dir, 'calls'), '');
    const result = spawnSync('bash', ['-e', '-c', script], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, FAKE_DIR: dir, GH_TOKEN: 'x', AUTOMATION_PAT: 'pat', ...env },
    });
    const calls = readFileSync(join(dir, 'calls'), 'utf8').split('\n').filter(Boolean);
    return { status: result.status, out: `${result.stdout}${result.stderr}`, calls };
  };
};
const checkRunOf = (name, conclusion, app = { id: 4964980, slug: 'depot-checks' }) => ({
  name,
  status: conclusion ? 'completed' : 'in_progress',
  conclusion,
  app,
});
const UNUSABLE_LISTS = [
  ['missing', null],
  ['not JSON', '{'],
  ['empty', '{"acceptedCheckApps": []}'],
  ['naming 219785', '{"acceptedCheckApps": [4964980, 219785]}'],
];

test('automerge merges only on a CI gate from an app on main\'s .depot/check-run-apps.json; a failing or pending run of any app still blocks (26 Nov 2026)', () => {
  const run = workflowStepRunner(AUTOMERGE, 'merge', 'Merge every green automerge PR', {
    gh: GH_FAKE,
    node: ['exit 0'], // scripts/risk-tier.mjs --founder-locked: nothing locked
    sleep: ['exit 0'],
  });
  // A sweep lists PR 42 as the one open labelled PR (the runner's default).
  const env = { REPO: 'o/r' };
  const merged = (result) => result.calls.some((call) => call.startsWith('gh pr merge 42 '));
  const lint = checkRunOf('CI / repo-wide · knip + hygiene + links', 'success');
  const green = run([lint, checkRunOf('CI / CI gate', 'success')], env);
  assert.equal(green.status, 0, green.out);
  assert.ok(merged(green), 'a CI gate from Depot Checks merges');
  assert.ok(
    green.calls.some((call) => call.startsWith(`gh api --paginate repos/o/r/commits/${'f'.repeat(40)}/check-runs?filter=all&per_page=100 --jq `)),
    'every run on every page is read',
  );
  for (const [label, app] of [
    ['Depot Code Access (219785)', { id: 219785, slug: 'depot-code-access' }],
    ['another app', { id: 15368, slug: 'github-actions' }],
    ['no app', null],
  ]) {
    const result = run([lint, checkRunOf('CI / CI gate', 'success', app)], env);
    assert.equal(result.status, 1, `${label}: ${result.out}`);
    assert.equal(merged(result), false, `a CI gate only from ${label} never merges`);
    assert.match(result.out, /no passing 'CI gate' from an app in \.depot\/check-run-apps\.json appeared/, label);
  }
  for (const [label, runs] of [
    ['an earlier CI gate that failed', [lint, checkRunOf('CI / CI gate', 'failure'), checkRunOf('CI / CI gate', 'success')]],
    ['a failing check from another app', [lint, checkRunOf('CI / CI gate', 'success'), checkRunOf('Railway / deploy', 'failure', { id: 15368 })]],
  ]) {
    const result = run(runs, env);
    assert.equal(result.status, 1, `${label}: ${result.out}`);
    assert.equal(merged(result), false, label);
    assert.match(result.out, /failing check\(s\) — leaving it for a human/, label);
  }
  const pending = run([lint, checkRunOf('CI / CI gate', null), checkRunOf('CI / CI gate', 'success')], env);
  assert.equal(merged(pending), false, 'an earlier CI gate still running holds the merge');
  assert.match(pending.out, /attempt 80\/80: pending=1 gate_pass=1/);
  for (const [label, list] of UNUSABLE_LISTS) {
    const result = run([lint, checkRunOf('CI / CI gate', 'success', { id: 219785 }), checkRunOf('CI / CI gate', 'success')], env, { list });
    assert.equal(result.status, 1, `${label}: ${result.out}`);
    assert.match(result.out, /holds no usable accepted check-run app list; merging nothing/, label);
    assert.deepEqual(result.calls, [], `${label}: refused before any read or merge`);
  }
});

// Secret scoping step 1 (26 Nov 2026): a pull request no longer starts
// automerge. Main's copy sweeps every open labelled PR on a schedule, and a
// dispatch on main does the same.
test('automerge runs only from main\'s copy: a schedule, or a dispatch on main, never an event a pull request starts (secret scoping step 1)', () => {
  const body = read(AUTOMERGE);
  assert.deepEqual(workflowTriggers(body).sort(), ['schedule', 'workflow_dispatch']);
  const condition = jobCondition(body, 'merge');
  assert.ok(condition, 'without an if:, a dispatch on any branch would merge with that branch\'s copy');
  for (const event of ['schedule', 'workflow_dispatch', 'pull_request', 'pull_request_target', 'push', 'api', 'merge_group']) {
    for (const ref of ['refs/heads/main', 'refs/pull/1/merge', 'refs/heads/topic']) {
      assert.equal(
        evalCondition(condition, { 'github.event_name': event, 'github.ref': ref }),
        ref === 'refs/heads/main' && (event === 'schedule' || event === 'workflow_dispatch'),
        `${event} on ${ref}`,
      );
    }
  }
  // No PR number comes from an event, and one sweep runs at a time: a sweep
  // still polling leaves the next one waiting, never cancelled mid-merge.
  assert.doesNotMatch(body, /github\.event\.(pull_request|label)|EVENT_PR/, 'no PR number or label comes from an event');
  assert.match(stripComments(body), /^concurrency:\n {2}group: automerge-sweep\n {2}cancel-in-progress: false$/m);
});

test('automerge judges each labelled PR on its own: a skipped, conflicting or refused PR never stops the sweep (secret scoping step 1)', () => {
  const run = workflowStepRunner(AUTOMERGE, 'merge', 'Merge every green automerge PR', {
    gh: GH_FAKE,
    node: ['printf "node %s\\n" "$*" >> "$FAKE_DIR/calls"', 'exit 0'], // nothing locked
    sleep: ['exit 0'],
  });
  const env = { REPO: 'o/r' };
  const head = 'f'.repeat(40);
  const gate = [checkRunOf('CI / CI gate', 'success')];
  const two = [{ number: 42 }, { number: 43 }];
  const mergeCalls = (result) => result.calls.filter((call) => call.startsWith('gh pr merge ')).map((call) => call.split(' ')[3]);

  const none = run(gate, env, { prs: [] });
  assert.equal(none.status, 0, none.out);
  assert.match(none.out, /No open automerge PRs\./);
  assert.deepEqual(none.calls, ['gh pr list --repo o/r --state open --base main --label automerge --json number --jq .[].number']);

  const both = run(gate, env, { prs: two });
  assert.equal(both.status, 0, both.out);
  assert.deepEqual(mergeCalls(both), ['42', '43'], 'the sweep merges every green labelled PR');

  // The head is read before the founder-lock check, and the merge is bound to
  // it: no read of the PR between the lock check and the merge, so a head
  // pushed after the lock check can only make the merge refuse.
  const order = ['gh pr view 42 --repo o/r --json isDraft,baseRefName,labels,state,mergeable,headRefOid ', 'node scripts/risk-tier.mjs --founder-locked --repo o/r --pr 42', 'gh pr merge 42 '];
  const at = order.map((start) => both.calls.findIndex((call) => call.startsWith(start)));
  assert.ok(at.every((index, i) => index !== -1 && (i === 0 || at[i - 1] < index)), `head, then lock check, then merge: ${both.calls.join(' | ')}`);
  assert.deepEqual(both.calls.slice(at[1] + 1, at[2]).filter((call) => call.startsWith('gh pr view')), [], 'no PR read between the lock check and the merge');
  assert.ok(both.calls.includes(`gh pr merge 42 --repo o/r --squash --delete-branch --match-head-commit ${head}`));

  for (const [label, fields] of [
    ['a draft', { isDraft: true }],
    ['another base', { baseRefName: 'preview' }],
    ['no automerge label', { labels: [{ name: 'high-risk' }] }],
    ['a closed PR', { state: 'CLOSED' }],
  ]) {
    const result = run(gate, env, { prs: two, perPr: { 42: fields } });
    assert.equal(result.status, 0, `${label}: ${result.out}`);
    assert.match(result.out, /== PR #42 ==\nskip: not an open, non-draft, automerge-labeled PR into main/, label);
    assert.deepEqual(mergeCalls(result), ['43'], `${label}: skipped, and the next PR still merges`);
  }

  const conflict = run(gate, env, { prs: two, perPr: { 42: { mergeable: 'CONFLICTING', headRefOid: 'a'.repeat(40) } } });
  assert.equal(conflict.status, 1, conflict.out);
  assert.match(conflict.out, /::error::PR #42 conflicts with main; not merged\./);
  assert.deepEqual(mergeCalls(conflict), ['43'], 'a conflicting PR is refused, and the next PR still merges');
  assert.equal(conflict.calls.some((call) => call.includes('a'.repeat(40)) || call.endsWith('--pr 42')), false, 'a conflicting PR is neither lock-checked nor polled');

  const unknown = run(gate, env, { perPr: { 42: { mergeable: 'UNKNOWN' } } });
  assert.equal(unknown.status, 0, unknown.out);
  assert.deepEqual(mergeCalls(unknown), ['42'], 'UNKNOWN goes on: the merge itself refuses a conflict');

  const refused = run(gate, env, { prs: two, refuseMerge: [42] });
  assert.equal(refused.status, 1, refused.out);
  assert.match(refused.out, new RegExp(`::error::PR #42 was not merged: GitHub refused the merge at ${head}`));
  assert.doesNotMatch(refused.out, /PR #42 merged at|PR 42 was not merged — checks failing/, 'a refused merge reads as refused, nothing else');
  assert.match(refused.out, new RegExp(`PR #43 merged at ${head}\\.`), 'the sweep goes on to the next PR');
});

test('automerge posts the founder-lock refusal comment once per PR, not on every sweep, and still fails visibly (secret scoping step 1)', () => {
  const run = workflowStepRunner(AUTOMERGE, 'merge', 'Merge every green automerge PR', {
    gh: GH_FAKE,
    node: ['echo "founder-lock: locked" >&2', 'exit 1'], // scripts/risk-tier.mjs --founder-locked: locked
    sleep: ['exit 0'],
  });
  const env = { REPO: 'o/r' };
  const refusal = 'founder-locked path; founder merges';
  const commented = (result) => result.calls.filter((call) => call === `gh pr comment 42 --repo o/r --body ${refusal}`).length;
  for (const [label, pr, posts] of [
    ['no comment yet', { comments: [] }, 1],
    ['other comments only', { comments: [{ body: 'LGTM' }, { body: `${refusal} later` }] }, 1],
    ['a comment list that cannot be read posts, as before', {}, 1],
    ['the refusal already posted', { comments: [{ body: 'LGTM' }, { body: refusal }] }, 0],
  ]) {
    const result = run([checkRunOf('CI / CI gate', 'success')], env, { pr });
    assert.equal(result.status, 1, `${label}: ${result.out}`);
    assert.equal(commented(result), posts, label);
    assert.match(result.out, /::error::PR #42 founder-locked path; founder merges/, `${label}: the refusal still fails the sweep`);
    assert.equal(result.calls.some((call) => call.startsWith('gh pr merge ') || call.startsWith('gh api ')), false, `${label}: no poll, no merge`);
    if (posts === 0) assert.match(result.out, /PR #42 already carries the refusal comment; not posting it again\./, label);
  }
});

test('promoting production needs Pre-deploy verify from an app on .depot/check-run-apps.json, and every such run must have passed (26 Nov 2026)', () => {
  const SHA = 'e'.repeat(40);
  const run = workflowStepRunner(PROMOTE, 'production', 'Verify the exact SHA and fast-forward production', {
    gh: GH_FAKE,
    node: ['printf "node %s\\n" "$*" >> "$FAKE_DIR/calls"', 'exit 0'], // release-readiness.mjs passes
    git: [
      'printf "git %s\\n" "$*" >> "$FAKE_DIR/calls"',
      'case "$1 $2" in',
      '  "rev-parse origin/preview") echo "$EXPECTED_SHA" ;;',
      `  "rev-parse origin/production") echo ${'d'.repeat(40)} ;;`,
      '  config*|fetch*|merge-base*|push*) ;;',
      '  *) exit 9 ;;',
      'esac',
    ],
  });
  const env = { EXPECTED_SHA: SHA, GITHUB_REPOSITORY: 'o/r' };
  const pushed = (result) => result.calls.includes('git push origin refs/remotes/origin/preview:refs/heads/production');
  const verify = (conclusion, app) => checkRunOf('Pre-deploy verify / verify (preview)', conclusion, app);
  const green = run([verify('success')], env);
  assert.equal(green.status, 0, green.out);
  assert.ok(pushed(green), 'a Pre-deploy verify from Depot Checks promotes');
  assert.ok(green.calls.includes(`node scripts/release-readiness.mjs --strict --commit ${SHA}`));
  assert.ok(green.calls.some((call) => call.startsWith(`gh api --paginate repos/o/r/commits/${SHA}/check-runs?filter=all&per_page=100 --jq `)));
  assert.ok(pushed(run([verify('success'), verify('failure', { id: 219785 })], env)), "another app's failed run is ignored");
  for (const [label, runs] of [
    ['a pass only from Depot Code Access (219785)', [verify('success', { id: 219785, slug: 'depot-code-access' })]],
    ['a pass only from another app', [verify('success', { id: 15368 })]],
    ['an earlier accepted run that failed', [verify('failure'), verify('success')]],
    ['an earlier accepted run still running', [verify(null), verify('success')]],
    ['no run', []],
  ]) {
    const result = run(runs, env);
    assert.equal(result.status, 1, `${label}: ${result.out}`);
    assert.equal(pushed(result), false, label);
    assert.match(result.out, /No 'Pre-deploy verify' check on e{40} from an accepted app, or one that did not pass/, label);
  }
  for (const [label, list] of UNUSABLE_LISTS) {
    const result = run([verify('success', { id: 219785 }), verify('success')], env, { list });
    assert.equal(result.status, 1, `${label}: ${result.out}`);
    assert.equal(pushed(result), false, label);
    assert.match(result.out, /\.depot\/check-run-apps\.json holds no usable accepted check-run app list/, label);
    assert.equal(result.calls.filter((call) => call.startsWith('gh ')).length, 0, `${label}: no check run is read`);
  }
});

// Secret scoping, step 1 (26 Nov 2026): no workflow a pull request can start
// names a secret. A pull request run from a branch of this repository runs
// the pull request's own copy of each workflow it triggers, and Depot hands
// it every secret no attribute keeps from it: probe 5 (Draft #7072) found 13
// of the 29 secret names main's workflows name present in such a run. When
// no workflow a pull request can start needs a secret, each secret can be
// limited in Depot to the branches its jobs run on (Fronk's step 2) without
// breaking a job. The check reads each file whole, comments included: a
// `${{ }}` on a shell comment line inside a run script is still evaluated,
// and a line-based comment stripper cuts inside quoted values (lesson of
// 26 Nov 2026, 2026-11-26-strip-yaml-comments-only-outside-quoted-scalars.md).
//
// The events a pull request starts: the pull_request family
// (pull_request_target runs main's copy, but beside the pull request's code)
// and a merge queue's merge_group run of the queued pull request. The
// composites under .depot/actions count too: any job a pull request starts
// can use one.
const startedByPullRequest = (event) => event.startsWith('pull_request') || event === 'merge_group';
// Exceptions: none. The test below fails on any entry, so an exception means
// changing that assertion too, with its reason, in review.
// Entry shape: { file, text (the trimmed line), reason }.
const PULL_REQUEST_SECRET_EXCEPTIONS = Object.freeze([]);
// secrets.NAME, secrets.* or secrets['NAME'], anywhere in the file.
const SECRETS_NAMED = /(?<![\w.-])secrets(?:\.[\w*]|\s*\[)/i;
// The context itself inside an expression: toJSON(secrets) hands over every one.
const SECRETS_CONTEXT = /(?<![\w.-])secrets(?![\w-])/i;
// A secrets: key below a job: `secrets: inherit` gives a called workflow
// every secret. A job named secrets (ci.yml) sits two spaces deep.
const SECRETS_KEY = /^ {4,}["']?secrets["']?[ \t]*:/i;
// An expression's string literals, blanked to keep each offset: the word
// 'secrets' in a string reads no secret.
const blankStrings = (text) => text.replace(/'(?:[^'\n]|'')*'/g, (literal) => ' '.repeat(literal.length));
// Each line of a file that reads the secrets context: { line (1-based), text }.
const secretsReferences = (body) => {
  const lines = body.split('\n');
  const found = new Set();
  lines.forEach((line, at) => {
    if (SECRETS_NAMED.test(line) || SECRETS_KEY.test(line)) found.add(at);
  });
  // Every ${{ }}, which may span lines.
  for (const expression of body.matchAll(/\$\{\{([\s\S]*?)\}\}/g)) {
    const start = expression.index + 3;
    for (const name of blankStrings(expression[1]).matchAll(new RegExp(SECRETS_CONTEXT.source, 'gi'))) {
      found.add(body.slice(0, start + name.index).split('\n').length - 1);
    }
  }
  // Every if: value, an expression without ${{ }}, with its continuation lines.
  lines.forEach((line, at) => {
    const key = /^(\s*(?:-\s+)?)if[ \t]*:(.*)$/.exec(line);
    if (!key) return;
    const value = [[at, key[2]]];
    for (let next = at + 1; next < lines.length && (lines[next].trim() === '' || lines[next].search(/\S/) > key[1].length); next += 1) {
      value.push([next, lines[next]]);
    }
    for (const [where, text] of value) if (SECRETS_CONTEXT.test(blankStrings(text))) found.add(where);
  });
  return [...found].sort((a, b) => a - b).map((at) => ({ line: at + 1, text: lines[at].trim() }));
};
// The files a pull request can start, or run as part of a job it starts.
const pullRequestFiles = () =>
  activeFiles().filter((file) => {
    const body = read(file);
    return /^runs:/m.test(body) || workflowTriggers(body).some(startedByPullRequest);
  });
// Each secret read in those files, as `file:line: text`.
const pullRequestSecretReads = () =>
  pullRequestFiles().flatMap((file) =>
    secretsReferences(read(file))
      .filter(({ text }) => !PULL_REQUEST_SECRET_EXCEPTIONS.some((entry) => entry.file === file && entry.text === text))
      .map(({ line, text }) => `${file}:${line}: ${text}`),
  );

test('no workflow a pull request can start names a secret, in any job, step, env, with, run or if (secret scoping step 1, 26 Nov 2026)', () => {
  assert.deepEqual(
    pullRequestSecretReads(),
    [],
    'a file a pull request can start reads a secret: move that step to a workflow only a schedule, a dispatch or a lane push starts',
  );
});

test('the pull-request secret scan reads every file a pull request can start, and those are the ones named here (secret scoping step 1)', () => {
  // The control: a trigger read wrongly would leave a file out and pass.
  assert.deepEqual(
    pullRequestFiles().sort(),
    [CI, DEVSECOPS, DOCKER_CACHE, PERF_BUDGETS, SETUP].sort(),
    'a new file a pull request can start: the scan reads it too; name it here',
  );
  for (const event of ['pull_request', 'pull_request_target', 'pull_request_review', 'pull_request_review_comment', 'merge_group']) {
    assert.equal(startedByPullRequest(event), true, event);
  }
  for (const event of ['push', 'schedule', 'workflow_dispatch']) assert.equal(startedByPullRequest(event), false, event);
});

test('the exception list for pull-request secret reads is empty (secret scoping step 1)', () => {
  assert.deepEqual(
    PULL_REQUEST_SECRET_EXCEPTIONS,
    [],
    'no workflow a pull request can start may read a secret; an exception changes this assertion, with its reason, in review',
  );
});

test('the secrets matcher finds each form that reads a secret, and nothing else (secret scoping step 1)', () => {
  const at = (body) => secretsReferences(body).map(({ line }) => line);
  const job = (lines) => ['on:', '  pull_request:', 'jobs:', '  a:', '    runs-on: depot-ubuntu-24.04', ...lines].join('\n');
  for (const [label, lines, expected] of [
    ['a step env', ['    steps:', '      - run: x', '        env:', '          T: ${{ secrets.GH_AUTOMATION_PAT }}'], [9]],
    ['a with input', ['    steps:', '      - uses: x/y@0', '        with:', '          token: ${{ secrets.GH_AUTOMATION_PAT }}'], [9]],
    ['a run line', ['    steps:', '      - run: echo "${{ secrets.GH_AUTOMATION_PAT }}"'], [7]],
    ['a shell comment inside a run script', ['    steps:', '      - run: |', '          # ${{ secrets.GH_AUTOMATION_PAT }}', '          true'], [8]],
    ['a step if', ['    steps:', "      - if: secrets.GH_AUTOMATION_PAT != ''", '        run: x'], [7]],
    ['a folded job if', ['    if: >-', "      github.event_name == 'push' &&", "      toJSON(secrets) != '{}'", '    steps:', '      - run: x'], [8]],
    ['an index', ["    env:", "      T: ${{ secrets['GH_AUTOMATION_PAT'] }}"], [7]],
    ['the object filter', ['    env:', '      T: ${{ toJSON(secrets.*) }}'], [7]],
    ['the whole context', ['    env:', '      T: ${{ toJSON(secrets) }}'], [7]],
    ['an expression over two lines', ['    env:', '      T: "${{', '        secrets.GH_AUTOMATION_PAT }}"'], [8]],
    ['upper case', ['    env:', '      T: ${{ SECRETS.GH_AUTOMATION_PAT }}'], [7]],
    ['secrets: inherit', ['    uses: ./.depot/workflows/x.yml', '    secrets: inherit'], [7]],
  ]) {
    assert.deepEqual(at(job(lines)), expected, label);
  }
  assert.deepEqual(at('env:\n  T: ${{ secrets.GH_AUTOMATION_PAT }}\n'), [2], 'a workflow env');
  for (const [label, lines] of [
    ['needs.secrets.result', ['    steps:', '      - run: echo "${{ needs.secrets.result }}"']],
    ['a job named secrets', ['  secrets:', '    runs-on: depot-ubuntu-24.04']],
    ['a needs list', ['    needs: [knowledge, secrets]', '    steps:', '      - run: x']],
    ['a needs list over lines', ['    needs:', '      [', '        secrets,', '      ]']],
    ['a word with secrets in it', ["              - 'scripts/railway-apply-secrets*'"]],
    ['prose', ['    # Secrets (Depot CI): EXPO_TOKEN.', '    steps:', '      - run: echo "set it with: depot ci secrets set GH_AUTOMATION_PAT"']],
    ['a string in an expression', ['    steps:', "      - run: echo \"${{ contains(github.event.pull_request.title, 'secrets') }}\""]],
    ['a string in an if', ['    steps:', "      - if: github.event.label.name == 'secrets'", '        run: x']],
    ['another context named secrets', ['    steps:', '      - run: echo "${{ inputs.secrets }} ${{ steps.secrets.outputs.ok }}"']],
  ]) {
    assert.deepEqual(at(job(lines)), [], label);
  }
});

test('ci.yml packages job runs the customer-web Worker pre-deploy parity gate (#6450 Part 2)', () => {
  const packagesJob = jobBlock(read(CI), 'packages');
  assert.match(
    packagesJob,
    /^\s*- run: node scripts\/worker-deploy-gate\.mjs --pre-deploy\s*$/m,
    'packages job must run node scripts/worker-deploy-gate.mjs --pre-deploy',
  );
});

test('pre-deploy-verify verifies live customer-web Worker commit when WORKER_ORIGIN_URL is set without npm ci (#6450 Part 2)', () => {
  const verifyYaml = read(VERIFY);
  assert.doesNotMatch(verifyYaml, /setup-node-monorepo|npm ci/, 'pre-deploy-verify must stay dependency-free');

  const verifyJob = jobBlock(verifyYaml, 'verify');
  const step = stepBlock(verifyJob, 'Verify customer web Worker live commit');
  assert.match(step, /^ {8}if: steps\.env\.outputs\.lane != ''\s*$/m);
  assert.match(
    step,
    /WORKER_ORIGIN_URL: \$\{\{ steps\.env\.outputs\.lane == 'production' && vars\.WORKER_PRODUCTION_URL \|\| vars\.WORKER_PREVIEW_URL \}\}/,
  );
  assert.match(step, /EXPECTED_COMMIT: \$\{\{ steps\.env\.outputs\.expected_sha \}\}/);

  const workerIdx = verifyJob.indexOf('Verify customer web Worker live commit');
  const emitIdx = verifyJob.indexOf('Emit acceptance evidence');
  assert.notEqual(emitIdx, -1);
  assert.ok(workerIdx !== -1 && workerIdx < emitIdx, 'Verify customer web Worker live commit must run before Emit acceptance evidence');

  const run = workflowStepRunner(VERIFY, 'verify', 'Verify customer web Worker live commit', {
    node: [
      'printf "node %s\\n" "$*" >> "$FAKE_DIR/calls"',
      'if [ -n "${FAKE_NODE_EXIT:-}" ]; then exit "$FAKE_NODE_EXIT"; fi',
    ],
  });

  const sha = 'a'.repeat(40);
  const skipped = run([], { WORKER_ORIGIN_URL: '', EXPECTED_COMMIT: sha });
  assert.equal(skipped.status, 0, skipped.out);
  assert.match(skipped.out, /::notice::WORKER_ORIGIN_URL not set; skipping live Worker version verification\./);
  assert.deepEqual(skipped.calls, []);

  const passed = run([], { WORKER_ORIGIN_URL: 'https://preview.gogocash.co', EXPECTED_COMMIT: sha });
  assert.equal(passed.status, 0, passed.out);
  assert.deepEqual(passed.calls, [
    `node scripts/worker-deploy-gate.mjs --verify-live --origin https://preview.gogocash.co --expected-commit ${sha}`,
  ]);

  const failed = run([], {
    WORKER_ORIGIN_URL: 'https://app.gogocash.co',
    EXPECTED_COMMIT: sha,
    FAKE_NODE_EXIT: '1',
  });
  assert.equal(failed.status, 1, failed.out);
  assert.deepEqual(failed.calls, [
    `node scripts/worker-deploy-gate.mjs --verify-live --origin https://app.gogocash.co --expected-commit ${sha}`,
  ]);
});

function assertNoInlineRunExpressions(workflowBody, label) {
  const lines = workflowBody.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const single = /^(\s*)(?:-\s+)?run:\s*(.*)$/.exec(line);
    if (!single) continue;
    const rhs = single[2].trim();
    if (rhs === '|' || rhs === '|-' || rhs === '>' || rhs === '>-') {
      const baseIndent = single[1].length + (line.includes('- run:') ? 2 : 0);
      for (let j = i + 1; j < lines.length; j += 1) {
        const next = lines[j];
        if (next.trim() === '') continue;
        const indent = next.search(/\S/);
        if (indent <= baseIndent) break;
        assert.doesNotMatch(
          next,
          /\$\{\{/,
          `${label}:${j + 1}: multiline run script must read expressions via env, never inline`,
        );
      }
    } else {
      assert.doesNotMatch(
        rhs,
        /\$\{\{/,
        `${label}:${i + 1}: scalar run step must read expressions via env, never inline`,
      );
    }
  }
}

test('cloudflare-workers.yml deploys admin and customer-web Workers on lane pushes and manual dispatch without PR exposure', () => {
  const w = read(CLOUDFLARE_WORKERS);
  const triggers = workflowTriggers(w);
  assert.deepEqual(triggers.sort(), ['push', 'workflow_dispatch']);
  assert.equal(stripComments(w).includes('pull_request'), false, 'must never trigger on pull_request');
  assert.match(w, /^permissions:\n {2}contents: read$/m, 'must stay contents: read');
  assert.match(
    w,
    /^concurrency:\n {2}group: cloudflare-workers-\$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.lane \|\| github\.ref_name \}\}\n {2}cancel-in-progress: false$/m,
    'must serialize deployments by destination lane, never source ref',
  );
  assert.doesNotMatch(
    w,
    /vars\.CLOUDFLARE_ACCESS_AUD_PRODUCTION\s*\|\|\s*vars\.CLOUDFLARE_ACCESS_AUD_PREVIEW/,
    'must never fall back from production AUD to preview AUD via ||',
  );
  assert.doesNotMatch(
    w,
    /secrets\.PRODUCTION_PUBLIC_BUILD_CONFIG_JSON\s*\|\|\s*secrets\.PREVIEW_PUBLIC_BUILD_CONFIG_JSON/,
    'must never fall back from production public build config to preview via ||',
  );
  assert.match(w, /node scripts\/check-hidden-code\.mjs/, 'plan must run hidden-code guard before any build');
  assert.match(w, /node scripts\/worker-deploy-gate\.mjs --pre-deploy/, 'customer-web deploy must run Worker parity gate');
  assert.match(w, /node scripts\/deployment\/public-build-config\.mjs/, 'customer-web deploy must validate public build config');
  assert.match(w, /node scripts\/worker-deploy-gate\.mjs --verify-live/, 'customer-web deploy must verify live Worker commit');
  assert.match(w, /npm run build:cloudflare -w gogocash-admin/, 'admin deploy must build OpenNext bundle');
  assert.match(w, /RUNNER_TEMP\}\/wrangler-admin-/, 'admin deploy must write ephemeral wrangler config in RUNNER_TEMP');
  assert.match(w, /RUNNER_TEMP\}\/wrangler-customer-web-/, 'customer-web deploy must write ephemeral wrangler config in RUNNER_TEMP');

  const runAdminGuard = workflowStepRunner(
    CLOUDFLARE_WORKERS,
    'deploy-admin',
    'Guard required Cloudflare credentials',
    {},
  );
  const validAud = 'a'.repeat(64);
  const missingSecret = runAdminGuard([], {
    LANE: 'production',
    CLOUDFLARE_API_TOKEN: 'tok',
    CLOUDFLARE_ACCOUNT_ID: 'acc',
    CF_ACCESS_CLIENT_ID: 'cid',
    CF_ACCESS_CLIENT_SECRET: '',
    CF_ACCESS_AUD_PREVIEW: validAud,
    CF_ACCESS_AUD_PRODUCTION: validAud,
  });
  assert.equal(missingSecret.status, 1, 'admin guard must fail when Access secret is missing');
  assert.match(missingSecret.out, /CF_ACCESS_CLIENT_SECRET/);

  const missingProdAud = runAdminGuard([], {
    LANE: 'production',
    CLOUDFLARE_API_TOKEN: 'tok',
    CLOUDFLARE_ACCOUNT_ID: 'acc',
    CF_ACCESS_CLIENT_ID: 'cid',
    CF_ACCESS_CLIENT_SECRET: 'csec',
    CF_ACCESS_AUD_PREVIEW: validAud,
    CF_ACCESS_AUD_PRODUCTION: '',
  });
  assert.equal(missingProdAud.status, 1, 'admin guard must reject missing production AUD even when preview AUD is set');
  assert.match(missingProdAud.out, /CLOUDFLARE_ACCESS_AUD_PRODUCTION/);

  const validAdminGuard = runAdminGuard([], {
    LANE: 'production',
    CLOUDFLARE_API_TOKEN: 'tok',
    CLOUDFLARE_ACCOUNT_ID: 'acc',
    CF_ACCESS_CLIENT_ID: 'cid',
    CF_ACCESS_CLIENT_SECRET: 'csec',
    CF_ACCESS_AUD_PREVIEW: '',
    CF_ACCESS_AUD_PRODUCTION: validAud,
  });
  assert.equal(validAdminGuard.status, 0, validAdminGuard.out);

  const webJob = jobBlock(w, 'deploy-customer-web');
  const webGuardStep = stepBlock(webJob, 'Guard required Cloudflare credentials');
  assert.doesNotMatch(
    webGuardStep,
    /CF_ACCESS_CLIENT_ID|CF_ACCESS_AUD/,
    'customer-web guard must not require admin Cloudflare Access credentials or AUD',
  );
  const liveStep = stepBlock(webJob, 'Verify live customer-web Worker commit');
  assert.match(liveStep, /\[ "\$root_code" = "200" \]/, 'customer-web live verification must reject root 404');
  assert.match(liveStep, /\[ "\$manifest_code" = "200" \]/, 'customer-web live verification must require env-manifest.json HTTP 200');

  // Fail-open customer flags must remain explicitly pinned on deploy.
  for (const flag of [
    'EXPO_PUBLIC_WEB_BUILD_HOSTED: "1"',
    'EXPO_PUBLIC_ENABLE_GOGOPASS: "0"',
    'EXPO_PUBLIC_ENABLE_REWARDED_ADS: "0"',
    'EXPO_PUBLIC_ENABLE_CREDIT_SCORE: "0"',
    'EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS: "0"',
    'EXPO_PUBLIC_ENABLE_REFERRAL_REWARD: "0"',
    'EXPO_PUBLIC_ENABLE_SPONSOR_MVP_E: "0"',
  ]) {
    assert.ok(w.includes(flag), `cloudflare-workers.yml must pin ${flag}`);
  }
  assertNoInlineRunExpressions(w, CLOUDFLARE_WORKERS);
});

test('postgres-specs.yml runs nightly full PG 19 suite and rejects unexpected PGDG signing keys before install', () => {
  const w = read(POSTGRES_SPECS);
  const triggers = workflowTriggers(w);
  assert.deepEqual(triggers.sort(), ['schedule', 'workflow_dispatch']);
  assert.doesNotMatch(w, /\bsecrets\b/, 'postgres-specs must not reference secrets');
  assert.match(w, /cron: "0 18 \* \* \*"/, 'must schedule nightly PG 19 specs at 01:00 Asia/Bangkok');
  assert.match(w, /github\.event_name == 'schedule' && 'full'/, 'nightly schedule must default to full mode');
  assertNoInlineRunExpressions(w, POSTGRES_SPECS);

  const runInstall = workflowStepRunner(POSTGRES_SPECS, 'shard', 'Install PostgreSQL 19 (PGDG) when absent', {
    sudo: ['printf "sudo %s\\n" "$*" >> "$FAKE_DIR/calls"'],
    curl: ['touch /tmp/pgdg.asc'],
    gpg: ['printf "fpr:::::::::%s:\\n" "$FAKE_PGDG_FPR"'],
  });
  const pgTmp = mkdtempSync(join(tmpdir(), 'pg19-present-'));
  try {
    const fakePg = join(pgTmp, 'postgres');
    writeFileSync(fakePg, '#!/bin/sh\nexit 0\n');
    chmodSync(fakePg, 0o755);

    const alreadyInstalled = runInstall([], {
      HOME: '/nonexistent-home-pg19-test',
      PG19_SYSTEM_BIN: pgTmp,
      FAKE_PGDG_FPR: '0000000000000000000000000000000000000000',
    });
    assert.equal(alreadyInstalled.status, 0, alreadyInstalled.out);
    assert.deepEqual(alreadyInstalled.calls, [], 'must skip install when PG 19 is already present');

    const badKey = runInstall([], {
      HOME: '/nonexistent-home-pg19-test',
      PG19_SYSTEM_BIN: '/nonexistent-sys-pg19-test',
      FAKE_PGDG_FPR: '0000000000000000000000000000000000000000',
    });
    assert.notEqual(badKey.status, 0, 'unexpected PGDG signing key must abort installation');
    assert.match(badKey.out, /Unexpected PGDG signing key fingerprint/);
    assert.equal(
      badKey.calls.some((call) => call.includes('apt-get install') || call.includes('apt.postgresql.org.asc')),
      false,
      'must not install key or packages when fingerprint mismatches',
    );
  } finally {
    rmSync(pgTmp, { recursive: true, force: true });
  }
});

test('postgres-migrate.yml fails production push on pending migrations, never falls back across lanes, and never auto-applies prod', () => {
  const w = read(POSTGRES_MIGRATE);
  const triggers = workflowTriggers(w);
  assert.deepEqual(triggers.sort(), ['push', 'workflow_dispatch']);
  assert.equal(stripComments(w).includes('pull_request'), false, 'must never trigger on pull_request');
  assert.match(w, /^permissions:\n {2}contents: read$/m, 'must stay contents: read');
  assert.match(
    w,
    /^concurrency:\n {2}group: postgres-migrate-\$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.lane \|\| github\.ref_name \}\}\n {2}cancel-in-progress: false$/m,
    'must serialize migrations by destination lane',
  );
  assert.doesNotMatch(
    w,
    /secrets\.POSTGRES_PRODUCTION_MIGRATE_URL\s*\|\|\s*secrets\.POSTGRES_PREVIEW_MIGRATE_URL/,
    'must never fall back from production migrate URI to preview via ||',
  );
  assert.match(w, /node scripts\/check-hidden-code\.mjs/, 'must run hidden-code guard before npm ci');
  assert.match(w, /DOTENV_CONFIG_QUIET: "true"/, 'must silence dotenv stdout banner before JSON parsing');
  assert.match(w, /depot ci dispatch --repo mygogocash\/gogocash-monorepo/, 'must print valid depot ci dispatch command');
  assert.match(w, /if \[ "\$REF_NAME" != "main" \]/, 'manual migrations must run from main only');
  assertNoInlineRunExpressions(w, POSTGRES_MIGRATE);

  const runMigrate = workflowStepRunner(POSTGRES_MIGRATE, 'migrate', 'Run Neon Postgres migrations', {
    npm: [
      'printf "npm %s\\n" "$*" >> "$FAKE_DIR/calls"',
      'printf "%s\\n" "$FAKE_MIGRATE_JSON"',
    ],
  });

  const tmpDir = mkdtempSync(join(tmpdir(), 'pg-migrate-step-'));
  const summaryPath = join(tmpDir, 'summary.md');
  try {
    // Missing production secret must fail even when preview secret is populated.
    const missingProd = runMigrate([], {
      RUNNER_TEMP: tmpDir,
      GITHUB_STEP_SUMMARY: summaryPath,
      EVENT_NAME: 'push',
      LANE: 'production',
      MODE: 'dry-run',
      CONFIRM_TARGET: '',
      POSTGRES_PREVIEW_MIGRATE_URL: 'postgresql://owner:pw@ep-preview.neon.tech/neondb?sslmode=require',
      POSTGRES_PRODUCTION_MIGRATE_URL: '',
    });
    assert.equal(missingProd.status, 1, 'missing production secret must fail closed');
    assert.match(missingProd.out, /Missing Depot secret POSTGRES_PRODUCTION_MIGRATE_URL/);
    assert.deepEqual(missingProd.calls, []);

    // Production push with pending=1 must fail and never invoke --apply.
    const prodPending = runMigrate([], {
      RUNNER_TEMP: tmpDir,
      GITHUB_STEP_SUMMARY: summaryPath,
      EVENT_NAME: 'push',
      LANE: 'production',
      MODE: 'dry-run',
      CONFIRM_TARGET: '',
      POSTGRES_PREVIEW_MIGRATE_URL: '',
      POSTGRES_PRODUCTION_MIGRATE_URL: 'postgresql://owner:pw@ep-prod.neon.tech/neondb?sslmode=require',
      FAKE_MIGRATE_JSON: JSON.stringify({
        target: 'ep-prod.neon.tech/neondb',
        counts: { applied: 65, pending: 1, changed: 0, missing: 0 },
      }),
    });
    assert.equal(prodPending.status, 1, 'production push with pending migrations must fail');
    assert.match(prodPending.out, /has 1 pending migration/);
    assert.equal(prodPending.calls.some((call) => call.includes('--apply')), false, 'production push must never run --apply');

    // Production push with pending=0 must succeed and never invoke --apply.
    const prodClean = runMigrate([], {
      RUNNER_TEMP: tmpDir,
      GITHUB_STEP_SUMMARY: summaryPath,
      EVENT_NAME: 'push',
      LANE: 'production',
      MODE: 'dry-run',
      CONFIRM_TARGET: '',
      POSTGRES_PREVIEW_MIGRATE_URL: '',
      POSTGRES_PRODUCTION_MIGRATE_URL: 'postgresql://owner:pw@ep-prod.neon.tech/neondb?sslmode=require',
      FAKE_MIGRATE_JSON: JSON.stringify({
        target: 'ep-prod.neon.tech/neondb',
        counts: { applied: 65, pending: 0, changed: 0, missing: 0 },
      }),
    });
    assert.equal(prodClean.status, 0, prodClean.out);
    assert.equal(prodClean.calls.some((call) => call.includes('--apply')), false, 'production push must never run --apply');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('postgres-restore-drill.yml verifies encrypted R2 backups offline in throwaway PG 19 and always shreds PII', () => {
  const w = read(POSTGRES_RESTORE_DRILL);
  const triggers = workflowTriggers(w);
  assert.deepEqual(triggers.sort(), ['schedule', 'workflow_dispatch']);
  assert.equal(stripComments(w).includes('pull_request'), false, 'must never trigger on pull_request');
  assert.match(w, /^permissions:\n {2}contents: read$/m, 'must stay contents: read');
  assert.doesNotMatch(w, /POSTGRES_BACKUP_URI|POSTGRES_MIGRATE_URL|POSTGRES_URL/, 'restore drill must never receive live Neon DB credentials');
  assert.match(w, /--drill-offline/, 'must run offline table-floor drill against throwaway PG 19');
  assert.match(w, /--output json/, 'archive selection must aggregate across paginated S3 results in JSON');
  assert.match(w, /BACKUP_LABEL: depot-neon/, 'scheduled restore drill must verify Depot-owned Neon archives (disjoint from legacy neon- prefix)');
  assertNoInlineRunExpressions(w, POSTGRES_RESTORE_DRILL);

  const drillJob = jobBlock(w, 'restore-drill');
  const activeDrillJob = stripComments(drillJob);
  const mainOnlyConditionRe = /^ {4}if: github\.event_name == 'schedule' \|\| github\.ref == 'refs\/heads\/main'$/m;
  assert.match(activeDrillJob, mainOnlyConditionRe, 'restore drill job must enforce schedule-or-main condition');
  assert.doesNotMatch(
    stripComments(drillJob.replace(/^( {4}if: .*)$/m, '    # $1')),
    mainOnlyConditionRe,
    'commenting out the restore-drill job condition must fail this guard',
  );
  const checkoutStep = activeDrillJob.match(/^ {6}- uses: actions\/checkout@[^\n]+(?:\n {8}[^\n]*|\n)*/m)?.[0] ?? '';
  const exactMainRefRe = /^ {10}ref: main$/m;
  assert.match(checkoutStep, exactMainRefRe, 'restore drill checkout must pin exact ref: main');
  assert.doesNotMatch(
    checkoutStep.replace(/^ {10}ref: main$/m, '          ref: main-untrusted'),
    exactMainRefRe,
    'checkout ref guard must reject untrusted main-* branch prefixes',
  );

  const cleanupStep = stepBlock(drillJob, 'Remove downloaded PII archive');
  assert.match(cleanupStep, /^ {8}if: \$\{\{ always\(\) \}\}\s*$/m, 'PII cleanup step must run under if: always()');
  assert.match(cleanupStep, /shred -u/, 'PII cleanup step must shred downloaded archive');
});

test('postgres-backup.yml runs daily encrypted Neon pg_dump 19 -> R2 on Depot without PR exposure or unpinned aws-cli', () => {
  const w = read(POSTGRES_BACKUP);
  const triggers = workflowTriggers(w);
  assert.deepEqual(triggers.sort(), ['schedule', 'workflow_dispatch']);
  assert.equal(stripComments(w).includes('pull_request'), false, 'must never trigger on pull_request');
  assert.match(w, /^permissions:\n {2}contents: read$/m, 'must stay contents: read');
  assert.match(w, /cron: "0 17 \* \* \*"/, 'must run daily at 17:00 UTC (00:00 Asia/Bangkok)');
  assert.match(w, /cancel-in-progress: false/, 'must not cancel an active backup upload mid-flight');
  assert.match(w, /BACKUP_LABEL: depot-neon/, 'must namespace Depot archives distinctly from legacy Railway neon- prefix');
  assert.match(w, /AWSCLI_VERSION: "2\.22\.35"/, 'must pin aws-cli to R2-safe 2.22.35');
  assert.match(w, /sha256sum -c -/, 'must verify aws-cli archive SHA-256 before extraction');
  assert.match(w, /POSTGRES_BACKUP_R2_WRITE_ACCESS_KEY_ID/, 'backup producer must use dedicated write-scoped R2 credential name');
  assert.match(w, /bash scripts\/backup\/postgres-r2-backup\.sh --dump/, 'must invoke the tested backup producer script');
  assertNoInlineRunExpressions(w, POSTGRES_BACKUP);

  const backupJob = jobBlock(w, 'backup');
  const activeBackupJob = stripComments(backupJob);
  const mainOnlyConditionRe = /^ {4}if: github\.event_name == 'schedule' \|\| github\.ref == 'refs\/heads\/main'$/m;
  assert.match(activeBackupJob, mainOnlyConditionRe, 'backup job must enforce schedule-or-main condition');
  assert.doesNotMatch(
    stripComments(backupJob.replace(/^( {4}if: .*)$/m, '    # $1')),
    mainOnlyConditionRe,
    'commenting out the backup job condition must fail this guard',
  );
  const backupCheckoutStep = activeBackupJob.match(/^ {6}- uses: actions\/checkout@[^\n]+(?:\n {8}[^\n]*|\n)*/m)?.[0] ?? '';
  const exactMainRefRe = /^ {10}ref: main$/m;
  assert.match(backupCheckoutStep, exactMainRefRe, 'backup checkout must pin exact ref: main');
  assert.doesNotMatch(
    backupCheckoutStep.replace(/^ {10}ref: main$/m, '          ref: main-untrusted'),
    exactMainRefRe,
    'backup checkout ref guard must reject untrusted main-* branch prefixes',
  );

  const runGuard = workflowStepRunner(POSTGRES_BACKUP, 'backup', 'Guard required Postgres backup secrets', {});
  const missingKey = runGuard([], {
    POSTGRES_BACKUP_URI: 'stub-postgres-backup-uri',
    POSTGRES_BACKUP_KEY: '',
    POSTGRES_BACKUP_R2_ACCOUNT_ID: 'acc',
    POSTGRES_BACKUP_R2_WRITE_ACCESS_KEY_ID: 'ak',
    POSTGRES_BACKUP_R2_WRITE_SECRET_ACCESS_KEY: 'sk',
    POSTGRES_BACKUP_R2_BUCKET: 'bucket',
  });
  assert.equal(missingKey.status, 1, 'backup guard must fail when encryption key is missing');
  assert.match(missingKey.out, /POSTGRES_BACKUP_KEY/);
  const missingWriteKey = runGuard([], {
    POSTGRES_BACKUP_URI: 'stub-postgres-backup-uri',
    POSTGRES_BACKUP_KEY: 'k',
    POSTGRES_BACKUP_R2_ACCOUNT_ID: 'acc',
    POSTGRES_BACKUP_R2_WRITE_ACCESS_KEY_ID: '',
    POSTGRES_BACKUP_R2_WRITE_SECRET_ACCESS_KEY: 'sk',
    POSTGRES_BACKUP_R2_BUCKET: 'bucket',
  });
  assert.equal(missingWriteKey.status, 1, 'backup guard must fail when R2 write key is missing');
  assert.match(missingWriteKey.out, /POSTGRES_BACKUP_R2_WRITE_ACCESS_KEY_ID/);

  const runPgInstall = workflowStepRunner(POSTGRES_BACKUP, 'backup', 'Install PostgreSQL 19 client (PGDG) when absent', {
    sudo: ['printf "sudo %s\\n" "$*" >> "$FAKE_DIR/calls"'],
    curl: ['touch /tmp/pgdg.asc'],
    gpg: ['printf "fpr:::::::::%s:\\n" "$FAKE_PGDG_FPR"'],
  });
  const badKey = runPgInstall([], {
    PG19_SYSTEM_BIN: '/nonexistent-sys-pg19-backup-test',
    FAKE_PGDG_FPR: '0000000000000000000000000000000000000000',
  });
  assert.notEqual(badKey.status, 0, 'unexpected PGDG key must abort client install');
  assert.equal(
    badKey.calls.some((call) => call.includes('apt-get install') || call.includes('apt.postgresql.org.asc')),
    false,
    'must not install PGDG key or packages on fingerprint mismatch',
  );
});

test('cloudflare-api-container.yml deploys preview and production API Containers via Depot with --no-cache, trusted refs only, scheduler brakes, rollback, and live verification', () => {
  const w = read(CLOUDFLARE_API_CONTAINER);
  const triggers = workflowTriggers(w);
  assert.deepEqual(triggers, ['workflow_dispatch'], 'must be manual workflow_dispatch only');
  assert.equal(stripComments(w).includes('pull_request'), false, 'must never trigger on pull_request');
  assert.match(w, /^permissions:\n {2}contents: read$/m, 'must stay contents: read');
  assert.match(
    w,
    /^concurrency:\n {2}group: cloudflare-api-container-\$\{\{ inputs\.lane \}\}\n {2}cancel-in-progress: false$/m,
    'must serialize container deployments per destination lane',
  );

  const deployJob = jobBlock(w, 'deploy');
  const activeDeployJob = stripComments(deployJob);
  assert.match(
    activeDeployJob,
    /^ {4}if: github\.event_name == 'workflow_dispatch' && \(github\.ref == 'refs\/heads\/main' \|\| github\.ref == 'refs\/heads\/preview' \|\| github\.ref == 'refs\/heads\/production'\)$/m,
    'deploy job must allow workflow_dispatch only on main, preview, or production',
  );

  // Hidden-code scan must execute before setup-node-monorepo or any Depot build.
  const steps = jobSteps(deployJob);
  const scanAt = steps.findIndex((step) => step.includes('node scripts/check-hidden-code.mjs'));
  const installAt = steps.findIndex((step) => step.includes('./.depot/actions/setup-node-monorepo'));
  const depotAt = steps.findIndex((step) => buildsWithDepot(step) || opensDepotBuilds(step));
  assert.ok(scanAt > 0, 'deploy job must run hidden-code check');
  assert.ok(scanAt < installAt, 'hidden-code scan must precede npm ci / setup-node-monorepo');
  assert.ok(scanAt < depotAt, 'hidden-code scan must precede any Depot action or build');

  // Depot build must pass --no-cache so shared project 8jr212srbj layers are never reused (#7011).
  const buildStep = stepBlock(deployJob, 'Build and push API container image via Depot');
  assert.match(buildStep, /--no-cache/, 'depot build must pass --no-cache');
  assert.match(buildStep, /--platform linux\/amd64/, 'Cloudflare Containers requires linux/amd64 images');
  assert.match(buildStep, /--metadata-file/, 'depot build must emit metadata-file to pin sha256 image digest');
  assert.match(buildStep, /wrangler containers registries credentials registry\.cloudflare\.com/, 'must mint short-lived managed registry credentials via Wrangler');
  assert.match(buildStep, /trap 'rm -rf "\$docker_cfg" "\$meta_file"' EXIT/, 'must clean up ephemeral Docker config and build metadata on exit');

  // Ephemeral wrangler config stays under $RUNNER_TEMP, pins active (uncommented)
  // single-owner scheduler kill switches, never hardcodes POSTGRES_PRODUCTION_ENABLED,
  // uses durable_object scheduling with digest-pinned image for Singapore placement,
  // and preserves exports SQLite DO storage.
  const deployStep = stepBlock(deployJob, 'Deploy Cloudflare API Container Worker');
  const activeDeployStep = deployStep
    .split('\n')
    .filter((line) => !/^\s*(#|\/\/)/.test(line))
    .join('\n');
  assert.match(activeDeployStep, /RUNNER_TEMP\}\/wrangler-api-/, 'must write ephemeral wrangler config under RUNNER_TEMP');
  assert.match(activeDeployStep, /scheduling_policy:\s*"durable_object"/, 'must use durable_object scheduling policy for Singapore placement');
  assert.match(activeDeployStep, /API_CONTAINER_INSTANCE_TYPE:\s*"standard-1"/, 'must pass standard-1 instance type to durable_object start()');
  assert.match(activeDeployStep, /API_CONTAINER_IMAGE_DIGEST:\s*imageDigest/, 'must pass validated sha256 image digest for container recycle fingerprinting');
  assert.match(activeDeployStep, /container:\s*containerAppName/, 'must bind durable_object container app on exports.ApiContainer');
  assert.doesNotMatch(activeDeployStep, /constraints:/, 'durable_object scheduling policy must not carry deprecated constraints');
  assert.match(activeDeployStep, /CLOUDFLARE_DEPLOYMENT_ENVIRONMENT:\s*isWorker \? "production" : lane/, 'must pass CLOUDFLARE_DEPLOYMENT_ENVIRONMENT');
  assert.match(activeDeployStep, /CLOUDFLARE_GIT_COMMIT_SHA:\s*commitSha/, 'must pass CLOUDFLARE_GIT_COMMIT_SHA');
  assert.match(activeDeployStep, /API_CONTAINER_ROLE:\s*isWorker \? "worker" : "api"/, 'must select worker role only for worker lane');
  assert.match(activeDeployStep, /const enableCrons = isWorker && process\.env\.ENABLE_CRONS === "true";/, 'must restrict CRON_ENABLED=true strictly to worker lane with explicit enable_crons=true');
  assert.match(activeDeployStep, /^\s+CRON_ENABLED:\s*"false",$/m, 'API container must actively pin CRON_ENABLED=false');
  assert.match(activeDeployStep, /^\s+TELEGRAM_POLLER_ENABLED:\s*"false",$/m, 'API container must actively pin TELEGRAM_POLLER_ENABLED=false');
  assert.match(activeDeployStep, /^\s+SCHEDULER_LOCK_ENABLED:\s*"1",$/m, 'API container must actively pin SCHEDULER_LOCK_ENABLED=1');
  assert.doesNotMatch(activeDeployStep, /POSTGRES_PRODUCTION_ENABLED/, 'must never hardcode POSTGRES_PRODUCTION_ENABLED in plain vars');
  assert.match(activeDeployStep, /storage:\s*"sqlite"/, 'must keep ApiContainer Durable Object sqlite exports config');

  // Prior version capture fails closed on unexpected API errors and rollback handles deploy or verify failures.
  const priorStep = stepBlock(deployJob, 'Record prior active Worker version for rollback');
  assert.match(priorStep, /wrangler deployments list/, 'must capture prior active Worker version before deploy');
  assert.match(priorStep, /refusing to deploy without rollback target/, 'must fail closed if prior version lookup errors on an existing Worker');
  const rollbackStep = stepBlock(deployJob, 'Rollback Cloudflare API Container on verification failure');
  assert.match(
    rollbackStep,
    /if: failure\(\) && \(steps\.deploy_worker\.outcome == 'success' \|\| steps\.deploy_worker\.outcome == 'failure'\)/,
    'rollback must cover failures during container rollout after Worker activation as well as verification failures',
  );
  assert.match(rollbackStep, /wrangler rollback "\$PRIOR_VERSION_ID"/, 'rollback must restore prior active Worker version');
  assert.match(rollbackStep, /live_commit" != "\$COMMIT_SHA"/, 'rollback must verify failed revision is no longer serving');

  // Live verification must check Worker status, preview deployment-proof (200) vs production fail-closed (503), health, ready, and legal-documents.
  const verifyStep = stepBlock(deployJob, 'Verify live Cloudflare API Container');
  assert.match(verifyStep, /\/__container\/status/, 'must verify Worker commit on /__container/status');
  assert.match(verifyStep, /\/offer\/deployment-proof/, 'must verify /offer/deployment-proof');
  assert.match(verifyStep, /\[ "\$proof_code" != "503" \]/, 'production verification must assert /offer/deployment-proof fails closed with 503');
  assert.match(verifyStep, /x-railway-request-id/, 'must reject Railway responses when verifying Cloudflare Container');
  assert.match(verifyStep, /WORKER_HTTP_DISABLED/, 'worker verification must confirm public HTTP fails closed with 404 WORKER_HTTP_DISABLED');
  assert.match(verifyStep, /worker-cf-prod\.gogocash\.co/, 'worker lane must verify against worker-cf-prod.gogocash.co');
  assert.match(verifyStep, /\/health\/ready/, 'must verify Neon Postgres readiness on /health/ready');
  assert.match(verifyStep, /\/legal-documents\/readiness/, 'must verify /legal-documents/readiness');

  const runGuard = workflowStepRunner(
    CLOUDFLARE_API_CONTAINER,
    'deploy',
    'Guard required Cloudflare Containers credentials',
    {},
  );
  const validAccount = 'a'.repeat(32);
  const missingToken = runGuard([], {
    LANE: 'preview',
    REF_NAME: 'main',
    CLOUDFLARE_API_TOKEN: '',
    CLOUDFLARE_ACCOUNT_ID: validAccount,
  });
  assert.equal(missingToken.status, 1, 'guard must fail when CLOUDFLARE_CONTAINERS_API_TOKEN is missing');
  assert.match(missingToken.out, /CLOUDFLARE_API_TOKEN/);

  const badLane = runGuard([], {
    LANE: 'staging',
    REF_NAME: 'main',
    CLOUDFLARE_API_TOKEN: 'tok',
    CLOUDFLARE_ACCOUNT_ID: validAccount,
  });
  assert.equal(badLane.status, 1, 'guard must reject unsupported lane names');

  const crossLaneRef = runGuard([], {
    LANE: 'production',
    REF_NAME: 'preview',
    CLOUDFLARE_API_TOKEN: 'tok',
    CLOUDFLARE_ACCOUNT_ID: validAccount,
  });
  assert.equal(crossLaneRef.status, 1, 'production lane must reject dispatch from preview branch');

  const workerPreviewRef = runGuard([], {
    LANE: 'worker',
    REF_NAME: 'preview',
    CLOUDFLARE_API_TOKEN: 'tok',
    CLOUDFLARE_ACCOUNT_ID: validAccount,
  });
  assert.equal(workerPreviewRef.status, 1, 'worker lane must reject dispatch from preview branch');

  const workerProdRef = runGuard([], {
    LANE: 'worker',
    REF_NAME: 'production',
    CLOUDFLARE_API_TOKEN: 'tok',
    CLOUDFLARE_ACCOUNT_ID: validAccount,
  });
  assert.equal(workerProdRef.status, 0, 'worker lane must allow dispatch from production branch');

  const badRef = runGuard([], {
    LANE: 'preview',
    REF_NAME: 'feat/untrusted',
    CLOUDFLARE_API_TOKEN: 'tok',
    CLOUDFLARE_ACCOUNT_ID: validAccount,
  });
  assert.equal(badRef.status, 1, 'guard must reject feature branches');

  const badAccount = runGuard([], {
    LANE: 'preview',
    REF_NAME: 'main',
    CLOUDFLARE_API_TOKEN: 'tok',
    CLOUDFLARE_ACCOUNT_ID: 'not-hex',
  });
  assert.equal(badAccount.status, 1, 'guard must reject malformed Cloudflare account ID');

  for (const [lane, ref] of [
    ['preview', 'main'],
    ['preview', 'preview'],
    ['production', 'main'],
    ['production', 'production'],
  ]) {
    const ok = runGuard([], {
      LANE: lane,
      REF_NAME: ref,
      CLOUDFLARE_API_TOKEN: 'tok',
      CLOUDFLARE_ACCOUNT_ID: validAccount,
    });
    assert.equal(ok.status, 0, `${lane}@${ref}: ${ok.out}`);
  }

  assertNoInlineRunExpressions(w, CLOUDFLARE_API_CONTAINER);
});
