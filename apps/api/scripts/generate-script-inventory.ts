import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  SCRIPT_INVENTORY_JSON_PATH,
  SCRIPT_INVENTORY_MARKDOWN_PATH,
  estimateParts,
  inventoryDrift,
  renderScriptInventoryMarkdown,
  scanScripts,
  serializeScriptInventory,
} from '../src/audit/script-inventory';

/**
 * Rewrites `docs/migration/script-inventory.json` and
 * `docs/migration/script-inventory.md` from the repo (#6361).
 * Run: `npm run audit:script-inventory -w gogocash-api`.
 * It reads files only: no database, no network, no git history.
 *
 * `--check` writes nothing: it exits 1 when a script that reaches MongoDB is
 * not in the list, when a "writes" mark changed, or when a script proposed
 * for retirement has gained a caller. `scripts/migration/
 * script-inventory-drift.test.mjs` runs it from the repo's delivery tests, so
 * a change to a root script is checked even when no API test runs.
 */
function main(): void {
  const inventory = scanScripts();
  if (process.argv.includes('--check')) {
    const committed = JSON.parse(
      readFileSync(SCRIPT_INVENTORY_JSON_PATH, 'utf8'),
    ) as typeof inventory;
    const problems = inventoryDrift(committed, inventory);
    for (const problem of problems) process.stderr.write(`${problem}\n`);
    if (problems.length > 0) {
      process.stderr.write(
        'script inventory is stale. Run: npm run audit:script-inventory -w gogocash-api\n',
      );
      process.exit(1);
    }
    process.stdout.write('script inventory: up to date\n');
    return;
  }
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
