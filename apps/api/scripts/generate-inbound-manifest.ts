import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { createApiRouteInventory } from '../src/audit/api-route-inventory';
import { buildInboundManifest } from '../src/audit/inbound-manifest';

/**
 * Regenerates docs/migration/inbound-manifest.json from the booted route
 * inventory (#3039). The manifest carries no source revision, so it changes
 * only when a provider route, its facts or its strategy do. The
 * api-route-inventory spec fails when the committed file is out of date.
 */
async function main(): Promise<void> {
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' });
  if (head.status !== 0) throw new Error('LOCAL_GIT_STATE_UNAVAILABLE');
  const inventory = await createApiRouteInventory(head.stdout.trim());
  const path = resolve(
    __dirname,
    '../../../docs/migration/inbound-manifest.json',
  );
  writeFileSync(
    path,
    `${JSON.stringify(buildInboundManifest(inventory), null, 2)}\n`,
  );
  process.stdout.write('inbound-manifest: written\n');
}

main().catch((error: unknown) => {
  const code =
    error instanceof Error && /^[A-Z][A-Z0-9_]+$/.test(error.message)
      ? error.message
      : 'UNEXPECTED_FAILURE';
  process.stderr.write(`inbound-manifest failed: ${code}\n`);
  process.exitCode = 1;
});
