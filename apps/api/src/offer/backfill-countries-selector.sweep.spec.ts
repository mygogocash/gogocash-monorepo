import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Source sweep over the country backfill script (#1949, #1950).
 *
 * Read as TEXT rather than imported: the script calls `main()` at module scope,
 * so importing it would open a Mongo connection from the test run. Same idiom
 * as `contracts-import-path.sweep.spec.ts`.
 *
 * What this pins, and why each matters:
 *
 *  - The phase-2 selector must match ALL THREE un-backfilled shapes. `$exists:
 *    false` alone skips an empty array, and `[]` is the shape production
 *    actually had on 2026-08-16 while every country-filtered query returned
 *    `total: 0`. Phase 2 would have selected none of them and printed
 *    `stamped=0` — indistinguishable from "already complete".
 *
 *  - The dry run must report phase 2. It previously returned before reaching
 *    it, so the only way to learn what phase 2 would do was to run it for real
 *    against production. That is what kept the selector bug invisible.
 */
const SCRIPT_PATH = join(
  __dirname,
  '..',
  '..',
  'scripts',
  'backfill-offer-countries-thailand.ts',
);

describe('backfill-offer-countries-thailand selector', () => {
  const source = readFileSync(SCRIPT_PATH, 'utf8');

  it('selects every un-backfilled countries_iso shape, not just an absent field', () => {
    const selector = source.slice(
      source.indexOf('export const ISO_MISSING_FILTER'),
      source.indexOf('export const ISO_MISSING_FILTER') + 500,
    );

    expect(selector).toContain('countries_iso: { $exists: false }');
    expect(selector).toContain('countries_iso: { $size: 0 }');
    expect(selector).toContain('countries_iso: null');
  });

  it('keeps phase 2 selecting through an $or, not a single condition', () => {
    // The regression in one line: collapsing the selector back to one
    // `countries_iso` condition. An earlier version of this test used a regex
    // anchored on a trailing `)` that the buggy form never had, so it passed
    // while the bug was present — a vacuous assertion is worse than none.
    const selectorStart = source.indexOf('export const ISO_MISSING_FILTER');
    const selectorEnd = source.indexOf('};', selectorStart);
    const selector = source.slice(selectorStart, selectorEnd);

    expect(selector).toContain('$or:');
    // Three arms, so a partial narrowing is caught too.
    expect(selector.match(/countries_iso:/g) ?? []).toHaveLength(3);
  });

  it('reports phase 2 inside the dry run, before it returns', () => {
    const dryRunBlock = source.slice(
      source.indexOf('if (dryRun) {'),
      source.indexOf('await mongoose.disconnect();\n    return;'),
    );

    expect(dryRunBlock).toContain('would-stamp countries_iso');
  });

  it('counts the phase 2 candidates before the dry-run return', () => {
    // Ordering is the property: computing the count after the early return
    // would leave the dry run silent about phase 2 again.
    expect(source.indexOf('ISO_MISSING_FILTER as never')).toBeLessThan(
      source.indexOf('if (dryRun) {'),
    );
  });

  it('distinguishes "nothing needed stamping" from "nothing matched"', () => {
    // `stamped=0` alone reads identically in both cases, which is what made
    // the original bug look like a successful run.
    expect(source).toContain('no tagged row was missing tokens');
  });

  it('warns when a candidate row yields no tokens and stays untagged', () => {
    expect(source).toContain('remain untagged');
  });
});
