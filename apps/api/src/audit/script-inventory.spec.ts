import { readFileSync } from 'node:fs';

import {
  SCRIPT_INVENTORY_JSON_PATH,
  SCRIPT_INVENTORY_MARKDOWN_PATH,
  estimateParts,
  renderScriptInventoryMarkdown,
  scanScripts,
  serializeScriptInventory,
} from './script-inventory';

/**
 * Drift guard (#6361): the committed list of scripts that talk to MongoDB is
 * what the repo holds today.
 *
 * Every one of these scripts stops working when the database moves to
 * Postgres (plan on #2137). A script added without a row would be forgotten on
 * that day, so this spec re-runs the scan and compares.
 *
 * When it fails: run `npm run audit:script-inventory -w gogocash-api` and
 * commit both files.
 */
describe('script inventory', () => {
  const inventory = scanScripts();

  it('the committed JSON is what the scan finds today', () => {
    expect(readFileSync(SCRIPT_INVENTORY_JSON_PATH, 'utf8')).toBe(
      serializeScriptInventory(inventory),
    );
  });

  it('the committed table is built from that JSON', () => {
    expect(readFileSync(SCRIPT_INVENTORY_MARKDOWN_PATH, 'utf8')).toBe(
      renderScriptInventoryMarkdown(inventory),
    );
  });

  it('every row has a verdict and a reason', () => {
    for (const row of inventory.rows) {
      expect(['keep-and-port', 'retire', 'ask']).toContain(row.verdict);
      expect(row.reason).toMatch(/\S/);
    }
  });

  // The rule the founder was promised: a script that something in the repo
  // still names is never proposed for retirement.
  it('no script with a caller is marked retire', () => {
    expect(
      inventory.rows
        .filter((row) => row.verdict === 'retire' && row.callers.length > 0)
        .map((row) => row.file),
    ).toEqual([]);
  });

  // A scan that silently found nothing would agree with an empty file.
  it('finds known scripts, with the verdict their callers give them', () => {
    const row = (file: string) => inventory.rows.find((r) => r.file === file);
    expect(row('scripts/mongo-test-replset.mjs')).toMatchObject({
      verdict: 'keep-and-port',
    });
    expect(
      row('apps/api/scripts/backfill-purchase-terms-snapshot.ts'),
    ).toMatchObject({ verdict: 'keep-and-port', writes: true });
  });

  it('the counts add up', () => {
    const { counts, rows } = inventory;
    expect(counts.rows).toBe(rows.length);
    expect(counts.apiScripts + counts.rootScripts).toBe(rows.length);
    expect(counts.keepAndPort + counts.retire + counts.ask).toBe(rows.length);
    expect(counts.keepAndPortReadOnly + counts.keepAndPortWriting).toBe(
      counts.keepAndPort,
    );
  });

  it('the estimate is a range built from the kept scripts only', () => {
    const { low, high } = estimateParts(inventory.counts);
    expect(low).toBeGreaterThan(0);
    expect(high).toBeGreaterThanOrEqual(low);
    expect(
      estimateParts({ ...inventory.counts, ask: 999, retire: 999 }),
    ).toEqual({ low, high });
  });
});
