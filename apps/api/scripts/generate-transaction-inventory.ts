import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { listShardSourceFiles } from '../src/audit/inventory-rows';
import {
  TRANSACTION_INVENTORY_JSON_PATH,
  TRANSACTION_INVENTORY_MARKDOWN_PATH,
  TRANSACTION_INVENTORY_SHARDS_DIR,
  renderTransactionInventoryMarkdown,
  scanTransactionSites,
  serializeTransactionInventory,
  serializeTransactionInventoryShard,
  transactionInventoryShardPath,
  transactionInventoryShards,
} from '../src/audit/transaction-inventory';

/**
 * Rewrites one shard file per source file that has a wrapper or a site
 * (#6347, item 5 stage 1). Run:
 * `npm run audit:transaction-inventory -w gogocash-api`.
 * The plain command writes `docs/migration/tx-sites/<path under apps/api/src>.json`
 * only, and deletes a shard whose source file no longer has an entry. A spec
 * compares the shards with a fresh scan. A second run changes nothing.
 * With `--totals` it also rewrites `docs/migration/tx-sites.json` and
 * `docs/migration/tx-sites.md`. Those hold whole-API numbers that every Part
 * would change, so whoever ends a merge batch runs `--totals`, in the last
 * pull request of the batch only. No spec compares them.
 * It reads source files only: no database, no network.
 */
function main(): void {
  const inventory = scanTransactionSites();
  const shards = transactionInventoryShards(inventory);
  const keep = new Set(shards.map((shard) => shard.file));
  for (const shard of shards) {
    const full = transactionInventoryShardPath(shard.file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, serializeTransactionInventoryShard(shard));
  }
  for (const file of listShardSourceFiles(TRANSACTION_INVENTORY_SHARDS_DIR)) {
    if (!keep.has(file)) unlinkSync(transactionInventoryShardPath(file));
  }
  if (process.argv.includes('--totals')) {
    mkdirSync(path.dirname(TRANSACTION_INVENTORY_JSON_PATH), {
      recursive: true,
    });
    writeFileSync(
      TRANSACTION_INVENTORY_JSON_PATH,
      serializeTransactionInventory(inventory),
    );
    writeFileSync(
      TRANSACTION_INVENTORY_MARKDOWN_PATH,
      renderTransactionInventoryMarkdown(inventory),
    );
  }
  const { counts } = inventory;
  process.stdout.write(
    `transaction inventory: ${counts.opening} opening, ${counts.wrapper} wrapper sites in ${inventory.wrappers.length} wrappers, ${counts['wrapper-caller']} wrapper callers, ${counts.unresolved} unresolved, ${shards.length} shard files\n`,
  );
}

main();
