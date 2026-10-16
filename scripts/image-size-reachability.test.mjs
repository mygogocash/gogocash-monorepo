// #2067 — mechanical re-derivation of the image-size Trivy waiver (retired).
//
// WHY THIS EXISTS
//
// metro@0.84.5 (Expo SDK 57.0.19) dropped `image-size`; SDK 58 hoists
// metro@0.87.1 and still has no copy. The 1.2.1 waiver for
// CVE-2025-71329 / CVE-2025-71330 was deleted because a stale purl silently
// re-opens the CVE if any parent reintroduces that version. This suite is
// the derivation, rerun on every security/Trivy job: if Metro or the lockfile
// grows an image-size copy again, CI fails before a new exception can hide it.
//
// Zero-dependency `node:test` so Depot can run it before `npm ci`.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function read(rel) {
  return readFileSync(resolve(repoRoot, rel), 'utf8');
}

function workspaceManifest(workspace) {
  return JSON.parse(read(`${workspace}/package.json`));
}

function imageSizeCopies(packages) {
  return Object.entries(packages)
    .filter(
      ([path, pkg]) =>
        path === 'node_modules/image-size' ||
        path.endsWith('/node_modules/image-size') ||
        pkg?.name === 'image-size',
    )
    .map(([path, pkg]) => ({ path, version: pkg.version }));
}

test('lockfile has no image-size copy after metro dropped it', () => {
  const lock = JSON.parse(read('package-lock.json'));
  assert.deepEqual(
    imageSizeCopies(lock.packages ?? {}),
    [],
    'a lockfile image-size copy would re-open CVE-2025-71329/71330; do not restore the 1.2.1 waiver without re-deriving reachability',
  );
});

test('hoisted metro 0.87.1 does not depend on image-size', () => {
  const lock = JSON.parse(read('package-lock.json'));
  const metro = lock.packages?.['node_modules/metro'];
  assert.ok(metro, 'metro must remain a hoisted lockfile package');
  assert.equal(metro.version, '0.87.1');
  assert.equal(metro.dependencies?.['image-size'], undefined);
});

test('API and admin manifests do not declare image-size', () => {
  for (const workspace of ['apps/api', 'apps/admin']) {
    const pkg = workspaceManifest(workspace);
    for (const field of [
      'dependencies',
      'devDependencies',
      'optionalDependencies',
    ]) {
      assert.equal(
        pkg[field]?.['image-size'],
        undefined,
        `${workspace} ${field} must not depend on image-size`,
      );
    }
  }
});

test('legacy-peer-deps remains the policy that keeps metro out of API images', () => {
  const npmrc = read('.npmrc');
  assert.match(npmrc, /legacy-peer-deps\s*=\s*true/);
  const apiDocker = read('apps/api/Dockerfile');
  const adminDocker = read('apps/admin/Dockerfile');
  assert.match(apiDocker, /npm ci --legacy-peer-deps/);
  assert.match(adminDocker, /npm ci --legacy-peer-deps/);
});

test('asset magic-byte guard remains and Trivy no longer waives image-size', () => {
  assert.equal(
    existsSync(resolve(repoRoot, 'scripts/image-asset-magic-bytes.test.mjs')),
    true,
  );
  const waiver = read('.trivyignore.yaml');
  assert.doesNotMatch(
    waiver,
    /pkg:npm\/image-size@/,
    'a stale image-size purl silently re-opens the CVE the day any parent reintroduces 1.2.1',
  );
  // This guard is about image-size only. Other exact-version, expiring
  // Trivy acceptances are governed by ACCEPTED_TRIVY_EXCEPTIONS in
  // scripts/ci-workflows.test.mjs (added 2026-10-16 for node-forge, braces,
  // and the client-Firestore @grpc/grpc-js copy).
  assert.match(waiver, /^vulnerabilities:/m);
});
