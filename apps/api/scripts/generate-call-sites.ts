import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  CALL_SITE_SHARDS_DIR,
  callSiteShardPath,
  callSiteShards,
  scanCallSites,
} from '../src/audit/call-site-inventory';
import { listsToWrite } from '../src/audit/call-site-lists';
import { listShardSourceFiles } from '../src/audit/inventory-rows';
import {
  buildStage1Modules,
  loadStage1Inputs,
} from '../src/audit/stage-1-modules';

/**
 * Rewrites one shard file per source file that has a model call
 * (#6344, item 5 stage 2). Run: `npm run audit:call-sites -w gogocash-api`.
 * The plain command writes `docs/migration/call-sites/<path under apps/api/src>.json`
 * only, and deletes a shard whose source file no longer has a call. A spec
 * compares the shards with a fresh scan. A second run changes nothing.
 * With `--totals` it also rewrites the rows files and the totals files:
 * `call-sites.rows.jsonl`, `stage-1-modules.rows.jsonl`,
 * `call-sites.totals.json`, `call-sites.md`, `stage-1-modules.totals.json`
 * and `stage-1-modules.md`. Those hold whole-API numbers that every Part
 * would change, so whoever ends a merge batch runs `--totals`, in the last
 * pull request of the batch only. No spec compares them.
 * With `--sample` it writes nothing and prints, to stdout, the sample of 20
 * sites with their lines and the six extra sites, as they were drawn for the
 * evidence table of S0.5. It reads source files only: no database, no network.
 */
function main(): void {
  const inventory = scanCallSites();
  if (process.argv.includes('--sample')) {
    printSample(inventory);
    return;
  }
  const inputs = loadStage1Inputs();
  const table = buildStage1Modules(inventory.sites, inputs.isLocked);
  const shards = callSiteShards(inventory.sites, inputs.isLocked);
  const keep = new Set(shards.map((shard) => shard.file));
  for (const file of listsToWrite(
    inventory,
    table,
    inputs,
    process.argv.includes('--totals'),
  )) {
    mkdirSync(path.dirname(file.path), { recursive: true });
    writeFileSync(file.path, file.text);
  }
  for (const file of listShardSourceFiles(CALL_SITE_SHARDS_DIR)) {
    if (!keep.has(file)) unlinkSync(callSiteShardPath(file));
  }
  process.stdout.write(
    `call sites: ${Object.entries(inventory.counts)
      .map(([kind, value]) => `${value} ${kind}`)
      .join(', ')}\n`,
  );
}

function printSample(inventory: ReturnType<typeof scanCallSites>): void {
  for (const s of inventory.sample) {
    const line = inventory.sites.find(
      (x) =>
        x.file === s.file &&
        x.enclosing === s.enclosing &&
        x.method === s.method &&
        x.ordinal === s.ordinal,
    )?.line;
    process.stdout.write(
      `${s.file}:${line} ${s.enclosing} ${s.method} ${s.inTransaction ? 'tx' : 'no-tx'}\n`,
    );
  }
  for (const e of inventory.extras) {
    process.stdout.write(`${e.group}: ${e.file} ${e.enclosing} ${e.detail}\n`);
  }
}

main();
