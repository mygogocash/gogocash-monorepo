import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { createApiRouteInventory } from '../src/audit/api-route-inventory';
import {
  buildFreezeManifest,
  type FreezeSource,
} from '../src/audit/freeze-manifest';

/**
 * Regenerates docs/migration/freeze-manifest.json (#3011, plan §9.3) from the
 * API source and the booted route inventory. The manifest carries no source
 * revision, so it changes only when a scheduler site, timer, gate call, boot
 * hook, GET writer or classification does. freeze-manifest.sweep.spec.ts and
 * api-route-inventory.spec.ts fail when the committed file is out of date.
 */
const SRC = resolve(__dirname, '../src');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

async function main(): Promise<void> {
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' });
  if (head.status !== 0) throw new Error('LOCAL_GIT_STATE_UNAVAILABLE');
  const sources: FreezeSource[] = walk(SRC)
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
    .map((file) => ({
      rel: relative(SRC, file).replaceAll('\\', '/'),
      src: readFileSync(file, 'utf8'),
    }));
  const inventory = await createApiRouteInventory(head.stdout.trim());
  const path = resolve(
    __dirname,
    '../../../docs/migration/freeze-manifest.json',
  );
  writeFileSync(
    path,
    `${JSON.stringify(buildFreezeManifest({ sources, inventory }), null, 2)}\n`,
  );
  process.stdout.write('freeze-manifest: written\n');
}

main().catch((error: unknown) => {
  const code =
    error instanceof Error && /^[A-Z][A-Z0-9_]+$/.test(error.message)
      ? error.message
      : 'UNEXPECTED_FAILURE';
  process.stderr.write(`freeze-manifest failed: ${code}\n`);
  process.exitCode = 1;
});
