import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  TRANSACTION_INVENTORY_SHARDS_DIR,
  scanTransactionSites,
  transactionInventoryFilesToWrite,
  writeTransactionInventoryShards,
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
 * pull request of the batch only. No spec compares the committed copies with
 * the scan.
 * It reads source files only: no database, no network. It lists the shard
 * folder and refuses a symbolic link before its first write.
 */
function main(): void {
  const inventory = scanTransactionSites();
  const shardFiles = writeTransactionInventoryShards(inventory);
  if (process.argv.includes('--totals')) {
    for (const file of transactionInventoryFilesToWrite(inventory, true)) {
      if (
        file.path.startsWith(`${TRANSACTION_INVENTORY_SHARDS_DIR}${path.sep}`)
      ) {
        continue;
      }
      mkdirSync(path.dirname(file.path), { recursive: true });
      writeFileSync(file.path, file.text);
    }
  }
  const { counts } = inventory;
  process.stdout.write(
    `transaction inventory: ${counts.opening} opening, ${counts.wrapper} wrapper sites in ${inventory.wrappers.length} wrappers, ${counts['wrapper-caller']} wrapper callers, ${counts.unresolved} unresolved, ${shardFiles} shard files\n`,
  );
}

main();
