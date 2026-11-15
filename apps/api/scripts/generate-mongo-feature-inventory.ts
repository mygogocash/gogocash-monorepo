import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  MONGO_FEATURE_INVENTORY_JSON_PATH,
  MONGO_FEATURE_INVENTORY_MARKDOWN_PATH,
  renderMongoFeatureInventoryMarkdown,
  scanMongoFeatures,
  serializeMongoFeatureInventory,
} from '../src/audit/mongo-feature-inventory';

/**
 * Rewrites `docs/migration/mongo-feature-inventory.json` and `.md` from the
 * code (#6362). Run: `npm run audit:mongo-feature-inventory -w gogocash-api`.
 * It reads source files only: no database, no network.
 */
function main(): void {
  const inventory = scanMongoFeatures();
  mkdirSync(path.dirname(MONGO_FEATURE_INVENTORY_JSON_PATH), {
    recursive: true,
  });
  writeFileSync(
    MONGO_FEATURE_INVENTORY_JSON_PATH,
    serializeMongoFeatureInventory(inventory),
  );
  writeFileSync(
    MONGO_FEATURE_INVENTORY_MARKDOWN_PATH,
    renderMongoFeatureInventoryMarkdown(inventory),
  );
  process.stdout.write(
    `mongo feature inventory: ${Object.entries(inventory.counts)
      .map(([kind, value]) => `${value} ${kind}`)
      .join(', ')}\n`,
  );
}

main();
