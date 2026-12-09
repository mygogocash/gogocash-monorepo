// Contract + unit tests for the shared CI/pre-push area manifest.
// Zero npm deps. Wired into pre-push via the delivery + workflows areas.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  areaMatches,
  ciAreas,
  loadAreasManifest,
  localCommandsFor,
  parseCiYmlFilters,
  pathMatches,
  resolveTouchedAreas,
  toDornyFiltersYaml,
  toShellFlags,
} from './touched-areas.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => readFileSync(resolve(repoRoot, rel), 'utf8');

test('areas.json loads with required shape', () => {
  const manifest = loadAreasManifest();
  assert.equal(manifest.version, 1);
  assert.ok(manifest.areas.length >= 10, 'expected the known CI + security areas');
  for (const area of manifest.areas) {
    assert.ok(area.id, 'every area needs an id');
    assert.ok(Array.isArray(area.paths) && area.paths.length > 0, `${area.id} needs paths`);
    assert.ok(Array.isArray(area.localCommands), `${area.id} needs localCommands[]`);
    assert.ok(Array.isArray(area.ciJobs), `${area.id} needs ciJobs[]`);
    assert.equal(typeof area.ci, 'boolean', `${area.id} needs ci boolean`);
  }
  assert.ok(
    manifest.areas.some((area) => area.id === 'security' && area.ci === false),
    'security stays local-only',
  );
});

test('ci.yml paths-filter blocks equal the manifest for every ci:true area', () => {
  const manifest = loadAreasManifest();
  const ciFilters = parseCiYmlFilters(read('.depot/workflows/ci.yml'));
  const expected = Object.fromEntries(ciAreas(manifest).map((area) => [area.id, area.paths]));

  assert.deepEqual(
    Object.keys(ciFilters).sort(),
    Object.keys(expected).sort(),
    'ci.yml filter area ids must match the manifest ci:true set',
  );

  for (const id of Object.keys(expected)) {
    assert.deepEqual(
      ciFilters[id],
      expected[id],
      `ci.yml filter for "${id}" must equal scripts/ci/areas.json paths`,
    );
  }
});

test('toDornyFiltersYaml round-trips the same path lists as ci.yml', () => {
  const manifest = loadAreasManifest();
  const fromManifest = parseCiYmlFilters(`filters: |\n${toDornyFiltersYaml(manifest)
    .split('\n')
    .map((line) => (line ? `            ${line}` : line))
    .join('\n')}`);
  const fromCi = parseCiYmlFilters(read('.depot/workflows/ci.yml'));
  assert.deepEqual(fromManifest, fromCi);
});

test('glob matching covers the load-bearing dorny patterns', () => {
  assert.equal(pathMatches('apps/api/src/x.ts', 'apps/api/**'), true);
  assert.equal(pathMatches('apps/admin-native/x.ts', 'apps/admin/**'), false);
  assert.equal(pathMatches('tsconfig.base.json', 'tsconfig*.json'), true);
  assert.equal(pathMatches('scripts/promote.sh', 'scripts/promote*'), true);
  assert.equal(
    pathMatches('apps/app/src/features/gototrack/x.tsx', 'apps/app/src/**/gototrack*/**'),
    true,
  );
  assert.equal(pathMatches('.gitleaks.toml', '.gitleaks*'), true);
  assert.equal(pathMatches('scripts/ci/areas.json', 'scripts/ci/**'), true);
  assert.equal(pathMatches('scripts/ci/areas.json', 'scripts/**'), true);
});

test('root config fans out to api/app/admin/knowledge locally, not mcp', () => {
  const { direct, resolved } = resolveTouchedAreas(['package.json']);
  assert.ok(direct.includes('root'));
  assert.ok(direct.includes('delivery'));
  assert.ok(direct.includes('workflows'));
  for (const id of ['api', 'app', 'admin', 'knowledge']) {
    assert.ok(resolved.includes(id), `root must fan out to ${id}`);
  }
  assert.ok(!resolved.includes('mcp'), 'root must not invent an mcp local gate');
  assert.ok(!resolved.includes('packages'), 'pre-push does not run packages suites on root alone');
});

test('packages/ fans out to api/app/admin and lights PACKAGES', () => {
  const { direct, resolved } = resolveTouchedAreas(['packages/contracts/src/index.ts']);
  assert.deepEqual(direct, ['packages']);
  for (const id of ['api', 'app', 'admin', 'packages']) {
    assert.ok(resolved.includes(id), `packages must enable ${id}`);
  }
  const shell = toShellFlags(resolved);
  assert.match(shell, /^PACKAGES=1$/m);
  assert.match(shell, /^API=1$/m);
  assert.match(shell, /^APP=1$/m);
  assert.match(shell, /^ADMIN=1$/m);
  assert.match(shell, /^MCP=0$/m);
});

test('admin-mcp lights MCP without requiring a packages-only file', () => {
  const { direct, resolved } = resolveTouchedAreas(['packages/admin-mcp/src/index.ts']);
  assert.ok(direct.includes('mcp'));
  assert.ok(direct.includes('packages'));
  assert.ok(resolved.includes('mcp'));
  assert.match(toShellFlags(resolved), /^MCP=1$/m);
});

test('delivery prefix covers every test:delivery-scripts target', () => {
  const manifest = loadAreasManifest();
  const delivery = manifest.areas.find((area) => area.id === 'delivery');
  assert.ok(delivery.paths.includes('scripts/**'));

  const targets = JSON.parse(read('package.json'))
    .scripts['test:delivery-scripts'].split(/\s+/)
    .filter((token) => token.startsWith('scripts/') && token.endsWith('.test.mjs'));
  assert.ok(targets.length >= 20);
  for (const target of targets) {
    assert.ok(areaMatches(target, delivery), `${target} must match the delivery area`);
  }
});

test('security paths cover the rotation + provenance contracts', () => {
  const manifest = loadAreasManifest();
  const security = manifest.areas.find((area) => area.id === 'security');
  for (const file of [
    '.gitleaks.toml',
    'scripts/gitleaks-baseline.test.mjs',
    'scripts/security-issue-1058.test.mjs',
    'scripts/image-size-reachability.test.mjs',
    'scripts/dependabot-dos-sep2026.test.mjs',
    'scripts/railway-apply-secrets.sh',
    'docs/secret-rotation-539.md',
    'scripts/check-commit-provenance.mjs',
  ]) {
    assert.ok(areaMatches(file, security), `${file} must trigger security`);
  }
  assert.match(toShellFlags(resolveTouchedAreas(['.gitleaks.toml']).resolved), /^SECURITY=1$/m);
});

test('workflows area covers the shared manifest itself', () => {
  const { resolved } = resolveTouchedAreas(['scripts/ci/areas.json']);
  assert.ok(resolved.includes('workflows'));
  assert.ok(resolved.includes('delivery'));
  assert.match(toShellFlags(resolved), /^CI_WORKFLOWS=1$/m);
  assert.match(toShellFlags(resolved), /^DELIVERY_SCRIPTS=1$/m);
});

test('trivyignore alone lights the workflows local gate', () => {
  const { resolved } = resolveTouchedAreas(['.trivyignore.yaml']);
  assert.deepEqual(resolved, ['workflows']);
  assert.match(toShellFlags(resolved), /^CI_WORKFLOWS=1$/m);
});

test('localCommandsFor returns area commands then always-on gates', () => {
  const commands = localCommandsFor(['api']);
  assert.ok(commands.some((entry) => entry.command.includes('tsc -p apps/api')));
  assert.ok(commands.some((entry) => entry.command === 'npm run test:dependency-hygiene'));
  assert.ok(commands.some((entry) => entry.command.includes('knip')));
  assert.equal(
    commands.filter((entry) => entry.command === 'npm run test:security').length,
    0,
    'api-only changes must not run the security suite',
  );
});

test('mutation is CI-only: in-scope API folders light it, the push gate runs nothing for it (#6454)', () => {
  for (const file of [
    'apps/api/src/audit/script-inventory.ts',
    'apps/api/src/withdraw/withdraw.service.spec.ts',
    'apps/api/src/point/point.service.ts',
  ]) {
    const { direct, resolved } = resolveTouchedAreas([file]);
    assert.ok(direct.includes('mutation'), `${file} must light mutation`);
    assert.ok(direct.includes('api'), `${file} is still an api change`);
    assert.doesNotMatch(toShellFlags(resolved), /MUTATION/);
    assert.deepEqual(stepsFor([file]), ['api  · typecheck', 'api  · lint'], `${file}: no local mutation step`);
  }
  for (const file of [
    'apps/api/src/user/user.service.ts',
    'apps/api/src/auditlog/x.ts',
    'packages/contracts/src/money.ts',
    'scripts/mutation-changed.mjs',
  ]) {
    assert.ok(!resolveTouchedAreas([file]).direct.includes('mutation'), `${file} must not light mutation`);
  }
});

test('admin-reads is CI-only: the files admin tests read outside apps/admin light it, and the push gate adds no admin step (#7345)', () => {
  for (const file of [
    // #7330: the account erasure's withdraw-method delete, pinned by adminV2MembersQuest.
    'apps/api/src/user/user.service.ts',
    // #6862: the dashboard service, read by adminV2MoneyHome.insights.
    'apps/api/src/admin/dashboard/dashboard.service.ts',
    // adminV2SettingsInboxStore walks every non-spec file under apps/api/src.
    'apps/api/src/brand/brand.controller.ts',
    'apps/api/Dockerfile',
    'apps/api/tsconfig.json',
    'apps/app/src/theme/motion.ts',
    'apps/app/src/theme/categoryIcons.ts',
    // CouponPreview.parity reads the app's coupon card, copy, end date and palette.
    'apps/app/src/components/shop/ShopCouponDeals.tsx',
    'apps/app/src/messages/mobile-overlay.en.json',
    'apps/app/src/api/upsizeEndDate.ts',
    'apps/app/src/theme/colorPalettes.ts',
    'docs/design/admin-redesign/guide/tokens.json',
    // iconSweep.guard reads the icon list.
    'docs/design/icon-names.md',
    'docs/railway-env-matrix.md',
    // MissingConversionsLabels.source pins the cross-system spec's cleanup.
    'e2e/cross-system/e2e-08-missing-conversions.spec.ts',
    'knowledge/admin/webmcp.md',
    // adminDesignSetBaseline imports it.
    'scripts/lib/scrub-git-env.mjs',
    // adminDocs.doc reads the preview-check skill.
    '.claude/skills/gogocash-preview-check/SKILL.md',
  ]) {
    const { direct, resolved } = resolveTouchedAreas([file]);
    assert.ok(direct.includes('admin-reads'), `${file} must light admin-reads`);
    assert.ok(!direct.includes('admin'), `${file} is not an admin change`);
    assert.match(toShellFlags(resolved), /^ADMIN=0$/m, `${file}: the push gate runs no admin step`);
    assert.doesNotMatch(toShellFlags(resolved), /ADMIN_READS|ADMIN-READS/);
  }
  assert.deepEqual(
    stepsFor(['apps/api/src/user/user.service.ts']),
    ['api  · typecheck', 'api  · lint'],
    'an api change keeps its local steps; the admin tests it can break run in CI',
  );
  for (const file of [
    'apps/api/test/app.e2e-spec.ts',
    // No admin test walks app source: the Google API key walk is a repo-wide check (#7359),
    // so app source, the app files .gitleaks.toml skips and __tests__ directories do not
    // run the admin suite (#7360).
    'apps/app/src/theme/appFonts.ts',
    'apps/app/lib/keys.ts',
    'apps/app/src/api/backendIntegrationScope.ts',
    'apps/app/src/auth/pendingReferral.ts',
    'apps/app/src/design/webDesignParity.ts',
    'apps/app/src/pdpa/cookieConsentStorage.ts',
    'apps/app/src/components/__tests__/fixtures.ts',
    'apps/api/lib/__tests__/keys.ts',
    'apps/app/lib/__tests__/keys.ts',
    'apps/app/app.config.js',
    'docs/migration/money-rule.md',
    'e2e/cross-system/e2e-01-brands.spec.ts',
    '.claude/skills/gogocash-admin/SKILL.md',
  ]) {
    assert.ok(!resolveTouchedAreas([file]).direct.includes('admin-reads'), `${file} must not light admin-reads`);
  }
});

test('gototrack is CI-only in the shell flags', () => {
  const { direct, resolved } = resolveTouchedAreas(['apps/api/src/gototrack/x.ts']);
  assert.ok(direct.includes('gototrack'));
  assert.ok(direct.includes('api'));
  assert.ok(resolved.includes('api'));
  assert.doesNotMatch(toShellFlags(resolved), /GOTOTRACK/);
});

// --- #6456: the push gate runs what the change affects; CI runs the rest ---

/** The local step labels pre-push runs for a changed-path set (area steps only). */
function stepsFor(files, options = {}) {
  const selection = resolveTouchedAreas(files, undefined, options);
  const always = new Set(loadAreasManifest().alwaysLocalCommands.map((entry) => entry.label));
  return localCommandsFor(selection.resolved, undefined, selection)
    .map((entry) => entry.label)
    .filter((label) => !always.has(label));
}

function shellFor(files, options = {}) {
  const selection = resolveTouchedAreas(files, undefined, options);
  return Object.fromEntries(
    toShellFlags(selection.resolved, undefined, selection)
      .trim()
      .split('\n')
      .map((line) => line.split('=')),
  );
}

const SELECTION_TABLE = [
  {
    row: 'a docs-only change',
    files: ['docs/migration/stage-0-evidence.md'],
    steps: [],
  },
  {
    row: 'an API change',
    files: ['apps/api/src/app.module.ts'],
    steps: ['api  · typecheck', 'api  · lint'],
  },
  {
    row: 'an app change',
    files: ['apps/app/src/x.tsx'],
    steps: ['app  · typecheck', 'app  · lint', 'app  · tests'],
  },
  {
    row: 'an admin change',
    files: ['apps/admin/src/x.tsx'],
    steps: ['admin · typecheck', 'admin · lint', 'admin · tests'],
  },
  {
    row: 'a root config change',
    files: ['turbo.json'],
    steps: [
      'api  · typecheck',
      'api  · lint',
      'app  · typecheck',
      'app  · lint',
      'admin · typecheck',
      'admin · lint',
      'know · tests',
      'know · validate',
      'know · drift',
    ],
  },
  {
    row: 'a root package.json change',
    files: ['package.json'],
    steps: [
      'api  · typecheck',
      'api  · lint',
      'app  · typecheck',
      'app  · lint',
      'admin · typecheck',
      'admin · lint',
      'know · tests',
      'know · validate',
      'know · drift',
      'repo · delivery guards',
      'repo · api test shards',
      'repo · hidden-code tests',
      'ci   · workflow contract',
    ],
  },
  {
    row: 'a script change',
    files: ['scripts/agent-doctor.mjs'],
    steps: ['repo · delivery guards', 'repo · api test shards', 'repo · hidden-code tests'],
  },
  {
    row: 'a packages change',
    files: ['packages/brand-shell/src/x.ts'],
    steps: [
      'api  · typecheck',
      'api  · lint',
      'app  · typecheck',
      'app  · lint',
      'app  · tests',
      'admin · typecheck',
      'admin · lint',
      'admin · tests',
      'pkg  · analytics-schema typecheck',
      'pkg  · analytics-schema tests',
      'pkg  · brand-shell typecheck',
      'pkg  · brand-shell tests',
      'pkg  · lint',
    ],
  },
  {
    row: 'a Postgres migration change',
    files: ['apps/api/src/data-access/postgres/migrations/0043_x.sql'],
    steps: ['api  · typecheck', 'api  · lint', 'mig  · Squawk', 'mig  · linter tests'],
  },
  {
    row: 'a Squawk tool folder change',
    files: ['tools/squawk/squawk.toml'],
    steps: ['mig  · Squawk', 'mig  · linter tests'],
  },
  {
    row: 'a migration lint script change',
    files: ['scripts/lint-postgres-migrations.mjs'],
    steps: [
      'mig  · Squawk',
      'mig  · linter tests',
      'repo · delivery guards',
      'repo · api test shards',
      'repo · hidden-code tests',
    ],
  },
  {
    row: 'a root change with an app change keeps the app tests',
    files: ['turbo.json', 'apps/app/src/x.tsx'],
    steps: [
      'api  · typecheck',
      'api  · lint',
      'app  · typecheck',
      'app  · lint',
      'app  · tests',
      'admin · typecheck',
      'admin · lint',
      'know · tests',
      'know · validate',
      'know · drift',
    ],
  },
  {
    row: 'a root change with PRE_PUSH_FULL=1 runs every test',
    files: ['turbo.json'],
    options: { full: true },
    steps: [
      'api  · typecheck',
      'api  · lint',
      'app  · typecheck',
      'app  · lint',
      'app  · tests',
      'admin · typecheck',
      'admin · lint',
      'admin · tests',
      'know · tests',
      'know · validate',
      'know · drift',
    ],
  },
];

for (const { row, files, options, steps } of SELECTION_TABLE) {
  test(`selection: ${row}`, () => {
    assert.deepEqual(stepsFor(files, options), steps);
  });
}

test('shell flags: a root change gates the workspaces with checks only', () => {
  const flags = shellFor(['turbo.json']);
  assert.equal(flags.ROOT, '1');
  for (const key of ['API', 'APP', 'ADMIN', 'KNOWLEDGE']) assert.equal(flags[key], '1', key);
  assert.equal(flags.APP_TESTS, '0');
  assert.equal(flags.ADMIN_TESTS, '0');
  assert.equal(flags.KNOWLEDGE_TESTS, '1');
});

test('shell flags: a direct change, or PRE_PUSH_FULL=1, keeps the tests', () => {
  assert.equal(shellFor(['apps/app/src/x.tsx']).APP_TESTS, '1');
  assert.equal(shellFor(['apps/admin/src/x.tsx']).ADMIN_TESTS, '1');
  assert.equal(shellFor(['packages/brand-shell/src/x.ts']).APP_TESTS, '1');
  assert.equal(shellFor(['turbo.json'], { full: true }).APP_TESTS, '1');
  assert.equal(shellFor(['turbo.json'], { full: true }).ADMIN_TESTS, '1');
  // An area that is not gated at all reports no tests either.
  assert.equal(shellFor(['docs/x.md']).APP_TESTS, '0');
});

test('shell flags: MIGRATIONS lights for the migrations, the Squawk folder, and the lint script with its fixtures (#7420 Part 3)', () => {
  for (const file of [
    'apps/api/src/data-access/postgres/migrations/0043_x.sql',
    'tools/squawk/baseline.json',
    'scripts/lint-postgres-migrations.mjs',
    'scripts/lint-postgres-migrations.test.mjs',
    'scripts/fixtures/postgres-migrations/safe.sql',
  ]) {
    assert.equal(shellFor([file]).MIGRATIONS, '1', file);
  }
  // Other api source, root config and docs leave it off.
  for (const file of ['apps/api/src/app.module.ts', 'apps/api/src/data-access/postgres/pool.ts', 'turbo.json', 'docs/x.md']) {
    assert.equal(shellFor([file]).MIGRATIONS, '0', file);
  }
});

test('the shell output is KEY=0/1 lines only, safe for eval', () => {
  for (const files of [['turbo.json'], ['apps/app/x.ts'], ['docs/x.md'], ['package.json']]) {
    const selection = resolveTouchedAreas(files);
    for (const line of toShellFlags(selection.resolved, undefined, selection).trim().split('\n')) {
      assert.match(line, /^[A-Z_]+=[01]$/);
    }
  }
});

test('parity: every step a root change drops locally runs in CI for root changes', () => {
  const manifest = loadAreasManifest();
  const root = manifest.areas.find((area) => area.id === 'root');
  const ci = read('.depot/workflows/ci.yml');
  const jobBlock = (job) => {
    const at = ci.indexOf(`\n  ${job}:\n`);
    assert.ok(at >= 0, `ci.yml has no job ${job}`);
    const next = ci.slice(at + 1).search(/\n  [a-z][a-z0-9-]*:\n/);
    return next < 0 ? ci.slice(at) : ci.slice(at, at + 1 + next);
  };
  const jobIf = (job) => {
    const at = ci.indexOf(`\n  ${job}:\n`);
    assert.ok(at >= 0, `ci.yml has no job ${job}`);
    const block = ci.slice(at, ci.indexOf('\n    steps:', at));
    const match = /^ {4}if: (.+)$/m.exec(block);
    assert.ok(match, `ci.yml job ${job} has no if`);
    return match[1];
  };
  let dropped = 0;
  for (const id of root.fanOutLocalChecksOnly ?? []) {
    const area = manifest.areas.find((a) => a.id === id);
    const tests = area.localCommands.filter((entry) => entry.kind === 'test');
    if (tests.length === 0) continue;
    dropped += tests.length;
    const testJobs = area.ciTestJobs ?? [];
    assert.ok(testJobs.length > 0, `${id} drops tests locally on a root change but names no ciTestJobs`);
    for (const entry of tests) {
      assert.ok(
        testJobs.some((job) => jobBlock(job).includes(entry.command)),
        `no ciTestJobs job of ${id} runs \`${entry.command}\``,
      );
    }
    for (const job of testJobs) {
      assert.ok(area.ciJobs.includes(job), `${job} must be one of ${id}'s ciJobs`);
      assert.match(jobIf(job), /needs\.changes\.outputs\.root == 'true'/, `${job} must run on a root change`);
      assert.match(
        ci.slice(ci.indexOf('\n  ci-gate:')),
        new RegExp(`\\b${job}\\b`),
        `${job} must be a need of the CI gate`,
      );
    }
  }
  assert.ok(dropped >= 2, 'expected the app and admin tests to move to CI on a root change');
});

test('a test step is marked as one, and only test steps are dropped', () => {
  const manifest = loadAreasManifest();
  for (const area of manifest.areas) {
    for (const entry of area.localCommands) {
      if (entry.kind !== undefined) assert.equal(entry.kind, 'test', `${area.id}: ${entry.label}`);
      const looksLikeTest = /\btest(:coverage)?\b/.test(entry.command) && !/typecheck|lint/.test(entry.command);
      if (['app', 'admin'].includes(area.id)) {
        assert.equal(entry.kind === 'test', looksLikeTest, `${area.id}: ${entry.label} kind`);
      }
    }
  }
});

// --- A changed-file list longer than the 64 KB pipe buffer (#6402 Part 35) ---

/**
 * Run the CLI the way .githooks/pre-push does, `writer | node touched-areas.mjs`, through the shell
 * so that fd 0 is a real pipe(2). (child_process hands a spawned child a socketpair instead, which
 * has other limits.) The writer sends `first`, stops for a second, then sends `rest`: a writer that
 * falls behind, such as git on a busy machine or a pipe that has filled to its 64 KB buffer, is
 * what turns a non-blocking fd 0 into EAGAIN. The pause makes that certain instead of a race.
 */
function runCliThroughPipe(first, rest, cliArg) {
  const dir = mkdtempSync(join(tmpdir(), 'touched-areas-pipe-'));
  try {
    const firstFile = join(dir, 'first.txt');
    const restFile = join(dir, 'rest.txt');
    const runnerFile = join(dir, 'pipe-runner.sh');
    writeFileSync(firstFile, first);
    writeFileSync(restFile, rest);
    writeFileSync(
      runnerFile,
      '#!/bin/sh\n{ cat "$1"; sleep 1; cat "$2"; } | "$3" "$4" "$5"\n',
    );
    return spawnSync(
      '/bin/sh',
      [
        runnerFile,
        firstFile,
        restFile,
        process.execPath,
        resolve(repoRoot, 'scripts/ci/touched-areas.mjs'),
        cliArg,
      ],
      { encoding: 'utf8', timeout: 60_000 },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a changed-file list over the 64 KB pipe buffer is read from a real pipe without EAGAIN', () => {
  // The pre-push gate reads its changed-file list this way (.githooks/pre-push). On #6402 Part 35
  // that list had 717 paths (82,644 bytes): reading process.stdin.isTTY first made fd 0
  // non-blocking and `readFileSync(0)` died with EAGAIN. 500 paths (58,419 bytes) passed and 600
  // (69,246 bytes) failed.
  const paths = Array.from(
    { length: 1199 },
    (_, i) => `apps/api/src/admin/brands/testing/recordings/step-${String(i).padStart(4, '0')}-a-long-recorded-step-name.json`,
  );
  // The last path is the only one that lights another area, and the writer sends it after the
  // pause: a read cut short would lose it.
  paths.push('apps/admin/src/last-path.tsx');
  assert.ok(paths.length >= 1000, 'the list must hold at least 1,000 paths');
  assert.ok(
    Buffer.byteLength(`${paths.slice(0, -1).join('\n')}\n`) > 64 * 1024,
    'what the writer sends before the pause must be longer than a 64 KB pipe buffer',
  );

  const result = runCliThroughPipe(
    `${paths.slice(0, -1).join('\n')}\n`,
    `${paths.at(-1)}\n`,
    '--json',
  );

  assert.equal(result.status, 0, result.stderr);
  const out = JSON.parse(result.stdout);
  assert.equal(out.files.length, paths.length);
  assert.ok(
    out.files.every((file, i) => file === paths[i]),
    'every path arrives, in order',
  );
  // The recordings sit under apps/api/src, so they light api and admin-reads (#7345); admin comes
  // only from the last path.
  assert.deepEqual(out.direct, ['admin', 'admin-reads', 'api']);
});
