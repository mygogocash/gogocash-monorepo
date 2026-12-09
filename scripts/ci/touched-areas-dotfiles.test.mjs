import assert from 'node:assert/strict';
import test from 'node:test';

import {
  loadAreasManifest,
  pathMatches,
  resolveTouchedAreas,
} from './touched-areas.mjs';

test('pathMatches matches dotfile segments like dorny/paths-filter dot:true (#7490)', () => {
  assert.equal(pathMatches('apps/api/.oxlintrc.json', 'apps/api/**'), true);
  assert.equal(pathMatches('apps/app/.maestro/flow.yaml', 'apps/app/**'), true);
  assert.equal(pathMatches('apps/admin/.npmrc', 'apps/admin/**'), true);
  assert.equal(pathMatches('packages/.gitkeep', 'packages/**'), true);
  assert.equal(
    pathMatches('scripts/figma-brand-logos/.entries.json', 'scripts/figma-brand-logos/**'),
    true,
  );
  assert.equal(pathMatches('apps/api/.swcrc', 'apps/admin/**'), false);
});

test('resolveTouchedAreas classifies dotfiles into their CI areas (#7490)', () => {
  const manifest = loadAreasManifest();
  const res = resolveTouchedAreas(
    [
      'apps/api/.oxlintrc.json',
      'apps/app/.oxlintrc.json',
      'apps/admin/.npmrc',
      'packages/.gitkeep',
      'knowledge/quality/samples/.gitkeep',
      'scripts/figma-brand-logos/.entries.json',
    ],
    manifest,
  );
  for (const expected of ['api', 'app', 'admin', 'packages', 'knowledge', 'delivery']) {
    assert.equal(
      res.direct.includes(expected) || res.resolved.includes(expected),
      true,
      `expected ${expected} to be matched`,
    );
  }
});
