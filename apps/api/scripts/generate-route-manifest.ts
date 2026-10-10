import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { createApiRouteInventory } from '../src/audit/api-route-inventory';
import {
  buildRouteManifest,
  formatRouteManifest,
} from '../src/audit/route-manifest';

/**
 * Regenerates packages/api-contract/route-manifest.json from the booted
 * route inventory (migration P2/W0). The manifest carries no source
 * revision, so it changes only when a route or its facts do. The
 * api-route-inventory spec fails when the committed file is out of date.
 */
async function main(): Promise<void> {
  const git = (args: string[]) => {
    const result = spawnSync('git', args, { encoding: 'utf8' });
    if (result.status !== 0) throw new Error('LOCAL_GIT_STATE_UNAVAILABLE');
    return result.stdout.trim();
  };
  const inventory = await createApiRouteInventory(git(['rev-parse', 'HEAD']));
  // Written, not imported: the API image never depends on the package.
  const path = resolve(
    git(['rev-parse', '--show-toplevel']),
    'packages',
    'api-contract',
    'route-manifest.json',
  );
  writeFileSync(path, formatRouteManifest(buildRouteManifest(inventory)));
  process.stdout.write('route-manifest: written\n');
}

main().catch((error: unknown) => {
  const code =
    error instanceof Error && /^[A-Z][A-Z0-9_]+$/.test(error.message)
      ? error.message
      : 'UNEXPECTED_FAILURE';
  process.stderr.write(`route-manifest failed: ${code}\n`);
  process.exitCode = 1;
});
