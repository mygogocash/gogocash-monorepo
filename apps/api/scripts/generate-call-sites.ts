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
 * Run: `npm run audit:call-sites -w gogocash-api`. The list holds counts only.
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
