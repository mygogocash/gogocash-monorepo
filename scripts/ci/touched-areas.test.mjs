// Contract + unit tests for the shared CI/pre-push area manifest.
// Zero npm deps. Wired into pre-push via the delivery + workflows areas.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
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

test('gototrack is CI-only in the shell flags', () => {
  const { direct, resolved } = resolveTouchedAreas(['apps/api/src/gototrack/x.ts']);
  assert.ok(direct.includes('gototrack'));
  assert.ok(direct.includes('api'));
  assert.ok(resolved.includes('api'));
  assert.doesNotMatch(toShellFlags(resolved), /GOTOTRACK/);
});
