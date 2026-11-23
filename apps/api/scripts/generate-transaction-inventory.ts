import { lstatSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { listShardSourceFiles } from '../src/audit/inventory-rows';
import {
  TRANSACTION_INVENTORY_SHARDS_DIR,
  scanTransactionSites,
  transactionInventoryFilesToWrite,
  transactionInventoryShardPath,
  transactionInventoryShardsToDelete,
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
  const totals = process.argv.includes('--totals');
  const files = transactionInventoryFilesToWrite(inventory, totals);
  const shardWrites = files.filter((file) =>
    file.path.startsWith(`${TRANSACTION_INVENTORY_SHARDS_DIR}${path.sep}`),
  );
  for (const file of shardWrites) {
    mkdirSync(path.dirname(file.path), { recursive: true });
    writeFileSync(file.path, file.text);
  }
  for (const file of transactionInventoryShardsToDelete(
    listShardSourceFiles(TRANSACTION_INVENTORY_SHARDS_DIR),
    inventory,
  )) {
    const full = transactionInventoryShardPath(file);
    if (lstatSync(full).isSymbolicLink()) {
      throw new Error(`refusing a symbolic link: ${full}`);
    }
    unlinkSync(full);
  }
  for (const file of files) {
    if (shardWrites.includes(file)) continue;
    mkdirSync(path.dirname(file.path), { recursive: true });
    writeFileSync(file.path, file.text);
  }
  const { counts } = inventory;
  process.stdout.write(
    `transaction inventory: ${counts.opening} opening, ${counts.wrapper} wrapper sites in ${inventory.wrappers.length} wrappers, ${counts['wrapper-caller']} wrapper callers, ${counts.unresolved} unresolved, ${shardWrites.length} shard files\n`,
  );
}

main();
