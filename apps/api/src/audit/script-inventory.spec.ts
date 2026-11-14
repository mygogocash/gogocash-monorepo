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

  // Review round 1: a spec imports a script without its extension
  // (`../../scripts/migrate-brands`), and the first scan did not see that.
  it('counts an import from API source or a test as a caller', () => {
    const row = inventory.rows.find(
      (r) => r.file === 'apps/api/scripts/migrate-brands.ts',
    );
    expect(row?.verdict).toBe('keep-and-port');
    expect(row?.callers).toContain('API source or test');
  });

  it('lists a script that reaches MongoDB through code it imports', () => {
    const files = inventory.rows.map((r) => r.file);
    expect(files).toContain(
      'apps/api/scripts/backfill-membership-tier-assignment.ts',
    );
    expect(files).toContain('apps/api/scripts/reconcile-quest-task-events.ts');
  });

  // The production count tools hold no connection themselves: they import a
  // shared helper script that does. They are what this list exists for.
  it('lists a count tool that connects through a helper script', () => {
    const files = inventory.rows.map((r) => r.file);
    expect(files).toContain('apps/api/scripts/audit-negative-max-cap.ts');
    expect(files).toContain('apps/api/scripts/read-only-audit-cli.ts');
    expect(files).toContain('scripts/staging-coupon-qa.sh');
  });

  it('does not list its own generator', () => {
    expect(inventory.rows.map((r) => r.file)).not.toContain(
      'apps/api/scripts/generate-script-inventory.ts',
    );
  });

  // `MONGO_URI` as the name of a secret to set, or as text to redact, is not
  // a use of the database.
  it('does not list a file that only names the connection variable', () => {
    const files = inventory.rows.map((r) => r.file);
    expect(files).not.toContain('scripts/railway-apply-secrets.sh');
    expect(files).not.toContain('scripts/ci-workflows.test.mjs');
  });

  it('a counter that only refuses --apply is read only', () => {
    expect(
      inventory.rows.find(
        (r) => r.file === 'apps/api/scripts/count-mixed-object-id-strings.ts',
      ),
    ).toMatchObject({ writes: false });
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
