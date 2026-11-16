import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { scanMongoFeatures } from '../src/audit/mongo-feature-inventory';
import { mongoFeatureListsToWrite } from '../src/audit/mongo-feature-rows';

/**
 * Rewrites the generated Mongo feature lists from the code (#6362, #6667).
 * Run: `npm run audit:mongo-feature-inventory -w gogocash-api`. The plain
 * command writes `docs/migration/mongo-feature-inventory.rows.jsonl` only: one
 * row per source file, the part a Part really changes. A spec compares it with
 * a fresh scan.
 * With `--totals` it writes the rows file and the whole-API files too:
 * `mongo-feature-inventory.totals.json` and `mongo-feature-inventory.md`.
 * Whoever ends a merge batch runs `--totals`, in the last pull request of the
 * batch only. No spec compares those two files.
 * It reads source files only: no database, no network.
 */
function main(): void {
  const inventory = scanMongoFeatures();
  for (const file of mongoFeatureListsToWrite(
    inventory,
    process.argv.includes('--totals'),
  )) {
    mkdirSync(path.dirname(file.path), { recursive: true });
    writeFileSync(file.path, file.text);
  }
  process.stdout.write(
    `mongo feature inventory: ${Object.entries(inventory.counts)
      .map(([kind, value]) => `${value} ${kind}`)
      .join(', ')}\n`,
  );
}

main();
