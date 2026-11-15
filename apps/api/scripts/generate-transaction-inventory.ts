import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  TRANSACTION_INVENTORY_JSON_PATH,
  TRANSACTION_INVENTORY_MARKDOWN_PATH,
  renderTransactionInventoryMarkdown,
  scanTransactionSites,
  serializeTransactionInventory,
} from '../src/audit/transaction-inventory';

/**
 * Rewrites `docs/migration/tx-sites.json` and `docs/migration/tx-sites.md`
 * from the code (#6347). Run: `npm run audit:transaction-inventory -w gogocash-api`.
 * It reads source files only: no database, no network.
 */
function main(): void {
  const inventory = scanTransactionSites();
  mkdirSync(path.dirname(TRANSACTION_INVENTORY_JSON_PATH), { recursive: true });
  writeFileSync(
    TRANSACTION_INVENTORY_JSON_PATH,
    serializeTransactionInventory(inventory),
  );
  writeFileSync(
    TRANSACTION_INVENTORY_MARKDOWN_PATH,
    renderTransactionInventoryMarkdown(inventory),
  );
  const { counts } = inventory;
  process.stdout.write(
    `transaction inventory: ${counts.opening} opening, ${counts.wrapper} wrapper sites in ${inventory.wrappers.length} wrappers, ${counts['wrapper-caller']} wrapper callers, ${counts.unresolved} unresolved\n`,
  );
}

main();
