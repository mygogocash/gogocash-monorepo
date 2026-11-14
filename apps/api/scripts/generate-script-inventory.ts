import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  SCRIPT_INVENTORY_JSON_PATH,
  SCRIPT_INVENTORY_MARKDOWN_PATH,
  estimateParts,
  renderScriptInventoryMarkdown,
  scanScripts,
  serializeScriptInventory,
} from '../src/audit/script-inventory';

/**
 * Rewrites `docs/migration/script-inventory.json` and
 * `docs/migration/script-inventory.md` from the repo (#6361).
 * Run: `npm run audit:script-inventory -w gogocash-api`.
 * It reads files only: no database, no network, no git history.
 */
function main(): void {
  const inventory = scanScripts();
  mkdirSync(path.dirname(SCRIPT_INVENTORY_JSON_PATH), { recursive: true });
  writeFileSync(
    SCRIPT_INVENTORY_JSON_PATH,
    serializeScriptInventory(inventory),
  );
  writeFileSync(
    SCRIPT_INVENTORY_MARKDOWN_PATH,
    renderScriptInventoryMarkdown(inventory),
  );
  const { counts } = inventory;
  const estimate = estimateParts(counts);
  process.stdout.write(
    `script inventory: ${counts.rows} name MongoDB; keep ${counts.keepAndPort}, retire ${counts.retire}, ask ${counts.ask}; ${estimate.low} to ${estimate.high} Parts\n`,
  );
}

main();
