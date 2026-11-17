import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type {
  BrandNameLookupPort,
  BrandNameRow,
} from './brand-name-lookup.port';

/**
 * The contract every `BrandNameLookupPort` adapter keeps (#6463 Part 5).
 * The MongoDB adapter runs it now; a later store runs the same suite.
 *
 * The find has no limit, so every enabled brand in the id list comes back,
 * including a missing, false, or null `disabled` flag and a blank name.
 * A disabled brand, a brand whose id was not asked for, and a field the
 * select does not name stay absent. A store failure throws, and does not
 * answer an empty list.
 *
 * Each id in the list is its own branch of `_id: { $in }`, and each enabled
 * brand is matched through its own id alone. The id with no brand sits in
 * the middle of the list, so the first and the last id asked for are both
 * stored brands: a list cut at either end drops a brand the test names.
 */
export interface BrandNameLookupContractHarness {
  port(): BrandNameLookupPort;
  reset(): Promise<void>;
  insertBrand(doc: Record<string, unknown>): Promise<void>;
  storedBrands(): Promise<Array<Record<string, unknown>>>;
  brokenPort(): BrandNameLookupPort;
}

const SHOPEE = '64b0a0000000000000000001';
const LAZADA = '64b0a0000000000000000002';
const HIDDEN = '64b0a0000000000000000003';
const BLANK = '64b0a0000000000000000004';
const WATSONS = '64b0a0000000000000000005';
const UNLINKED = '64b0a0000000000000000006';
const GUARDIAN = '64b0a0000000000000000007';
const UNKNOWN = '64b0a0000000000000000099';

function byId(rows: readonly BrandNameRow[]): Map<string, unknown> {
  return new Map(rows.map((row) => [row.id, row.brand_name]));
}

export function describeBrandNameLookupPortContract(
  name: string,
  harness: () => BrandNameLookupContractHarness,
): void {
  describe(`BrandNameLookupPort contract: ${name}`, () => {
    let h: BrandNameLookupContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
      const rows: Array<Record<string, unknown>> = [
        { _id: SHOPEE, brand_name: '  Shopee Official  ', leak: 'hidden' },
        { _id: LAZADA, brand_name: 'Lazada', disabled: false },
        { _id: HIDDEN, brand_name: 'Hidden Shop', disabled: true },
        { _id: BLANK, brand_name: '   ', disabled: false },
        { _id: WATSONS, brand_name: 'Watsons', disabled: null },
        { _id: UNLINKED, brand_name: 'Not Linked', disabled: false },
        { _id: GUARDIAN, brand_name: 'Guardian' },
      ];
      for (const row of rows) await h.insertBrand(row);
    });

    it('returns every enabled brand in the id list, and no disabled or unasked brand', async () => {
      const stored = await h.storedBrands();
      expect(stored.map((row) => String(row._id)).sort()).toEqual(
        [SHOPEE, LAZADA, HIDDEN, BLANK, WATSONS, UNLINKED, GUARDIAN].sort(),
      );

      const rows = await h
        .port()
        .findEnabledBrandNames([
          SHOPEE,
          LAZADA,
          HIDDEN,
          UNKNOWN,
          BLANK,
          WATSONS,
          GUARDIAN,
        ]);
      expect(rows).toHaveLength(5);
      for (const row of rows) {
        expectExactPortRow(row, ['id', 'brand_name']);
      }
      expect(byId(rows)).toEqual(
        new Map<string, unknown>([
          [SHOPEE, '  Shopee Official  '],
          [LAZADA, 'Lazada'],
          [BLANK, '   '],
          [WATSONS, 'Watsons'],
          [GUARDIAN, 'Guardian'],
        ]),
      );
      expect(byId(rows).has(HIDDEN)).toBe(false);
      expect(byId(rows).has(UNLINKED)).toBe(false);
      expect(byId(rows).has(UNKNOWN)).toBe(false);
    });

    it('answers an empty list when no id is asked for', async () => {
      await expect(h.port().findEnabledBrandNames([])).resolves.toEqual([]);
    });

    it('throws when the store cannot be read, and does not answer an empty list', async () => {
      await expect(
        h.brokenPort().findEnabledBrandNames([SHOPEE, LAZADA, GUARDIAN]),
      ).rejects.toThrow();
    });
  });
}
