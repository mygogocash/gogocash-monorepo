import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  CALL_SITE_INVENTORY_JSON_PATH,
  CALL_SITE_INVENTORY_MARKDOWN_PATH,
  renderCallSiteInventoryMarkdown,
  scanCallSites,
  serializeCallSiteInventory,
} from '../src/audit/call-site-inventory';

/**
 * Rewrites `docs/migration/call-sites.json` and `.md` from the code (#6344).
 * Run: `npm run audit:call-sites -w gogocash-api`. With `--lines` it also
 * prints each sample site with its line, for the evidence table. It reads
 * source files only: no database, no network.
 */
function main(): void {
  const inventory = scanCallSites();
  mkdirSync(path.dirname(CALL_SITE_INVENTORY_JSON_PATH), { recursive: true });
  writeFileSync(
    CALL_SITE_INVENTORY_JSON_PATH,
    serializeCallSiteInventory(inventory),
  );
  writeFileSync(
    CALL_SITE_INVENTORY_MARKDOWN_PATH,
    renderCallSiteInventoryMarkdown(inventory),
  );
  process.stdout.write(
    `call sites: ${Object.entries(inventory.counts)
      .map(([kind, value]) => `${value} ${kind}`)
      .join(', ')}\n`,
  );
  if (process.argv.includes('--lines')) {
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
  }
}

main();
