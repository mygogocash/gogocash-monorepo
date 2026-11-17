import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { scanCallSites } from '../src/audit/call-site-inventory';
import { listsToWrite } from '../src/audit/call-site-lists';
import {
  buildStage1Modules,
  loadStage1Inputs,
} from '../src/audit/stage-1-modules';

/**
 * Rewrites the generated call-site lists from the code (#6344, #6667).
 * Run: `npm run audit:call-sites -w gogocash-api`. The plain command writes
 * the two rows files only (`call-sites.rows.jsonl` and
 * `stage-1-modules.rows.jsonl`): one row per module folder, the part a Part
 * really changes. A spec compares them with a fresh scan.
 * With `--totals` it writes the rows files and the totals files too:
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
  for (const file of listsToWrite(
    inventory,
    table,
    inputs,
    process.argv.includes('--totals'),
  )) {
    mkdirSync(path.dirname(file.path), { recursive: true });
    writeFileSync(file.path, file.text);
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
