import { Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import { describeBrandDetailReads } from './brand-detail-read.port.contract';
import { describeBrandListReads } from './brand-list-read.port.contract';
import type { BrandReadPort } from './brand-read.port';

/**
 * The contract every `BrandReadPort` adapter keeps (#6464 Part 4). The
 * MongoDB adapter runs it on a real replica set and over the fake store; a
 * Postgres adapter runs the same suite, so they cannot drift. It pins what
 * the brand service's guards rely on: which row each read returns and with
 * which fields, rows as stored (no defaults filled in), the slug checks'
 * exclusion and case rules, the transaction a slug check joins, and store
 * errors.
 *
 * Every read test stores a decoy before its target, so a read that drops its
 * filter returns the decoy. Every failure test first makes the same call on a
 * healthy port, so it fails against a stub whose methods all throw.
 */
export interface BrandReadContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): BrandReadPort;
  /** A port whose store fails every read. */
  brokenPort(): BrandReadPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /** Stores these brands as given, outside the port. */
  storeBrands(...rows: Array<Record<string, unknown>>): Promise<void>;
  /** Stores these programs (offers) as given, outside the port. */
  storePrograms(...rows: Array<Record<string, unknown>>): Promise<void>;
  /** Stores these Fee Structure rows as given, in this order. */
  storeFeeRates(...rows: Array<Record<string, unknown>>): Promise<void>;
  /** Stores these brand routes as given, in this order (#6464 Part 7). */
  storeRoutes(...rows: Array<Record<string, unknown>>): Promise<void>;
  /**
   * Opens a transaction, stores `brand` inside it outside the port (when
   * given), runs `fn` with its token while that write is uncommitted, then
   * aborts it: nothing is kept.
   */
  inAbortedTransaction<T>(
    brand: Record<string, unknown> | undefined,
    fn: (tx: TransactionToken) => Promise<T>,
  ): Promise<T>;
}

const id = (n: number) =>
  new Types.ObjectId(`64640400000000000000${String(n).padStart(4, '0')}`);

function byId<T extends { _id: unknown }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));
}

export function describeBrandReadPortContract(
  name: string,
  makeHarness: () => BrandReadContractHarness,
): void {
  describe(`BrandReadPort contract (${name})`, () => {
    const h = makeHarness();
    const port = () => h.port();

    beforeEach(async () => {
      await h.reset();
    });

    describe('Offer public Brand reads', () => {
      const presentation = {
        brand_name: 'Enabled',
        logo: 'logo',
        logo_asset: 'logo-asset',
        logo_circle: 'circle',
        logo_circle_asset: 'circle-asset',
        banner: 'banner',
        banner_asset: 'banner-asset',
      };
      const marketDedupe = {
        brand_name: 'Enabled',
        main_links: [{ country: 'TH' }],
        program_orders: [{ country: 'TH' }],
      };
      const cases = [
        {
          method: 'findEnabledBrandNames',
          expected: { id: String(id(1)), brand_name: 'Enabled' },
          legacy: { id: String(id(2)), brand_name: 'Legacy' },
        },
        {
          method: 'findMarketDedupeBrands',
          expected: { _id: String(id(1)), ...marketDedupe },
          legacy: { _id: String(id(2)), brand_name: 'Legacy' },
        },
        {
          method: 'findHomeFeedBrands',
          expected: { _id: String(id(1)), ...presentation },
          legacy: { _id: String(id(2)), brand_name: 'Legacy' },
        },
        {
          method: 'findCardBrands',
          expected: { _id: String(id(1)), ...presentation },
          legacy: { _id: String(id(2)), brand_name: 'Legacy' },
        },
      ] as const;

      describe.each(cases)('$method', ({ method, expected, legacy }) => {
        it('keeps the exact projection and selects enabled requested ids, including legacy rows', async () => {
          await h.storeBrands(
            { _id: id(4), brand_name: 'Unrequested', disabled: false },
            { _id: id(3), brand_name: 'Disabled', disabled: true },
            { _id: id(2), brand_name: 'Legacy', description: 'exclude' },
            {
              _id: id(1),
              ...presentation,
              ...marketDedupe,
              disabled: false,
              description: 'exclude',
            },
          );
          const ids = [id(1), id(2), id(3), id(5), id(1)].map(String);
          const rows = await port()[method](ids);
          expect(rows).toHaveLength(2);
          expect(rows).toEqual(expect.arrayContaining([expected, legacy]));
          for (const row of rows) expectPlainRow(row);
          await expect(port()[method]([])).resolves.toEqual([]);
        });

        it('propagates a Brand store read failure', async () => {
          await h.storeBrands({ _id: id(1), brand_name: 'Enabled' });
          const ids = [String(id(1))];
          await expect(port()[method](ids)).resolves.toHaveLength(1);
          await expect(h.brokenPort()[method](ids)).rejects.toThrow();
        });
      });

      it('findHomeFeedBrands skips the Brand store for an empty list', async () => {
        await expect(h.brokenPort().findHomeFeedBrands([])).resolves.toEqual(
          [],
        );
      });
    });

    describe('findFeeStructureSystem', () => {
      it('answers null when no Fee Structure row is stored', async () => {
        await expect(port().findFeeStructureSystem()).resolves.toBeNull();
      });

      it("reads the stored row's system percent, and no other field", async () => {
        await h.storeFeeRates({
          _id: id(1),
          system: 25,
          store: 70,
          minimum_withdraw: 100,
        });

        const row = await port().findFeeStructureSystem();

        expect(row).toEqual({ _id: id(1), system: 25 });
        expectPlainRow(row);
      });

      it('reads a row with no system percent as a row without one', async () => {
        await h.storeFeeRates({ _id: id(1), store: 70 });

        const row = await port().findFeeStructureSystem();

        expect(row).toEqual({ _id: id(1) });
        expect(row).not.toHaveProperty('system');
      });

      it('reads the system percent as stored, a null included', async () => {
        await h.storeFeeRates({ _id: id(1), system: null, store: 70 });

        await expect(port().findFeeStructureSystem()).resolves.toEqual({
          _id: id(1),
          system: null,
        });
      });

      it('reads the first row in store order when two are stored, not the lowest id', async () => {
        await h.storeFeeRates(
          { _id: id(9), system: 12 },
          { _id: id(1), system: 40 },
        );

        await expect(port().findFeeStructureSystem()).resolves.toEqual({
          _id: id(9),
          system: 12,
        });
      });

      it('throws when the store fails', async () => {
        await h.storeFeeRates({ _id: id(1), system: 25 });

        await expect(port().findFeeStructureSystem()).resolves.toEqual({
          _id: id(1),
          system: 25,
        });
        await expect(h.brokenPort().findFeeStructureSystem()).rejects.toThrow();
      });
    });

    describe('findBrandForScopeCheck', () => {
      it("reads that brand's is_global and default_country, and no other brand", async () => {
        await h.storeBrands(
          {
            _id: id(1),
            brand_name: 'Decoy',
            brand_slug: 'decoy',
            is_global: false,
            default_country: 'Vietnam',
          },
          {
            _id: id(2),
            brand_name: 'Target',
            brand_slug: 'target',
            is_global: true,
            default_country: 'Thailand',
          },
        );

        const row = await port().findBrandForScopeCheck(id(2));

        expect(row).toMatchObject({
          _id: id(2),
          is_global: true,
          default_country: 'Thailand',
        });
        expect(row?._id).toEqual(id(2));
        expectPlainRow(row);
      });

      it('reads a disabled brand too', async () => {
        await h.storeBrands(
          { _id: id(1), brand_slug: 'decoy', is_global: false },
          {
            _id: id(2),
            brand_slug: 'off',
            disabled: true,
            is_global: false,
            default_country: 'Laos',
          },
        );

        await expect(
          port().findBrandForScopeCheck(id(2)),
        ).resolves.toMatchObject({
          _id: id(2),
          is_global: false,
          default_country: 'Laos',
        });
      });

      it('reads the row as stored: a brand with neither field has neither, no default filled in', async () => {
        await h.storeBrands(
          { _id: id(1), brand_slug: 'decoy', is_global: true },
          { _id: id(2), brand_slug: 'bare' },
        );

        const row = await port().findBrandForScopeCheck(id(2));

        expect(row?._id).toEqual(id(2));
        expect(row).not.toHaveProperty('is_global');
        expect(row).not.toHaveProperty('default_country');
        expectPlainRow(row);
      });

      it('answers null when no brand has that id', async () => {
        await h.storeBrands({ _id: id(1), brand_slug: 'decoy' });

        await expect(port().findBrandForScopeCheck(id(2))).resolves.toBeNull();
      });

      it('throws when the store fails', async () => {
        await h.storeBrands({ _id: id(2), brand_slug: 'target' });

        await expect(
          port().findBrandForScopeCheck(id(2)),
        ).resolves.toMatchObject({ _id: id(2) });
        await expect(
          h.brokenPort().findBrandForScopeCheck(id(2)),
        ).rejects.toThrow();
      });
    });

    describe('listProgramCountries', () => {
      it("reads the country fields of that brand's programs only, and no other field", async () => {
        await h.storePrograms(
          {
            _id: id(10),
            offer_id: 10,
            brand_id: id(1),
            countries_iso: ['VN'],
            countries: 'Vietnam',
          },
          {
            _id: id(11),
            offer_id: 11,
            offer_name: 'Target TH',
            brand_id: id(2),
            is_global: false,
            countries_iso: ['TH'],
            countries: 'Thailand',
          },
          {
            _id: id(12),
            offer_id: 12,
            brand_id: id(2),
            disabled: true,
            countries: 'Laos, Cambodia',
          },
          {
            _id: id(13),
            offer_id: 13,
            brand_id: id(2),
            countries_iso: [],
            countries: null,
          },
        );

        const rows = await port().listProgramCountries(id(2));

        expect(byId(rows)).toEqual([
          { _id: id(11), countries_iso: ['TH'], countries: 'Thailand' },
          { _id: id(12), countries: 'Laos, Cambodia' },
          { _id: id(13), countries_iso: [], countries: null },
        ]);
        expectPlainRow(rows);
      });

      it('reads a program with neither country field as its id alone', async () => {
        await h.storePrograms(
          { _id: id(10), offer_id: 10, brand_id: id(1), countries: 'Vietnam' },
          { _id: id(11), offer_id: 11, brand_id: id(2), is_global: true },
        );

        await expect(port().listProgramCountries(id(2))).resolves.toEqual([
          { _id: id(11) },
        ]);
      });

      it('answers an empty list when the brand has no program', async () => {
        await h.storePrograms({
          _id: id(10),
          offer_id: 10,
          brand_id: id(1),
          countries: 'Vietnam',
        });

        await expect(port().listProgramCountries(id(2))).resolves.toEqual([]);
      });

      it('throws when the store fails', async () => {
        await h.storePrograms({ _id: id(11), offer_id: 11, brand_id: id(2) });

        await expect(port().listProgramCountries(id(2))).resolves.toEqual([
          { _id: id(11) },
        ]);
        await expect(
          h.brokenPort().listProgramCountries(id(2)),
        ).rejects.toThrow();
      });
    });

    describe('isBrandSlugTaken', () => {
      it("answers true for a brand's brand slug, never for its shop slug", async () => {
        await h.storeBrands(
          { _id: id(1), brand_slug: 'decoy' },
          { _id: id(2), brand_slug: 'lazada', shop_slug: 'lazada-shop' },
        );

        await expect(port().isBrandSlugTaken('lazada')).resolves.toBe(true);
        await expect(port().isBrandSlugTaken('lazada-shop')).resolves.toBe(
          false,
        );
        await expect(port().isBrandSlugTaken('shopee')).resolves.toBe(false);
      });

      it('answers true for a former slug of a brand', async () => {
        await h.storeBrands(
          { _id: id(1), brand_slug: 'decoy' },
          { _id: id(2), brand_slug: 'lazada', former_slugs: ['lazada-th'] },
        );

        await expect(port().isBrandSlugTaken('lazada-th')).resolves.toBe(true);
      });

      it('counts a disabled brand', async () => {
        await h.storeBrands(
          { _id: id(1), brand_slug: 'decoy' },
          { _id: id(2), brand_slug: 'gone', disabled: true },
        );

        await expect(port().isBrandSlugTaken('gone')).resolves.toBe(true);
      });

      it('leaves the brand being edited out, and only that brand', async () => {
        await h.storeBrands(
          { _id: id(1), brand_slug: 'decoy' },
          { _id: id(2), brand_slug: 'lazada' },
          { _id: id(3), brand_slug: 'shopee', former_slugs: ['shopee-th'] },
          { _id: id(4), brand_slug: 'shopee-new', former_slugs: ['shopee-th'] },
        );

        await expect(port().isBrandSlugTaken('lazada', id(2))).resolves.toBe(
          false,
        );
        await expect(port().isBrandSlugTaken('lazada', id(1))).resolves.toBe(
          true,
        );
        await expect(port().isBrandSlugTaken('shopee-th', id(3))).resolves.toBe(
          true,
        );
      });

      it('trims and lower-cases the slug asked about for the brand slug, and compares a former slug as given', async () => {
        await h.storeBrands(
          { _id: id(1), brand_slug: 'decoy' },
          { _id: id(2), brand_slug: 'lazada', former_slugs: ['old-lazada'] },
        );

        await expect(port().isBrandSlugTaken(' Lazada ')).resolves.toBe(true);
        await expect(port().isBrandSlugTaken('Old-Lazada')).resolves.toBe(
          false,
        );
      });

      it('joins the transaction it is given and sees its uncommitted brand; without it the brand is not there', async () => {
        await h.storeBrands({ _id: id(1), brand_slug: 'decoy' });

        const answers = await h.inAbortedTransaction(
          { _id: id(2), brand_slug: 'pending', former_slugs: ['pending-old'] },
          async (tx) => ({
            inside: await port().isBrandSlugTaken('pending', undefined, tx),
            insideFormer: await port().isBrandSlugTaken(
              'pending-old',
              undefined,
              tx,
            ),
            insideExcluded: await port().isBrandSlugTaken('pending', id(2), tx),
            outside: await port().isBrandSlugTaken('pending'),
          }),
        );

        expect(answers).toEqual({
          inside: true,
          insideFormer: true,
          insideExcluded: false,
          outside: false,
        });
        await expect(port().isBrandSlugTaken('pending')).resolves.toBe(false);
      });

      it('throws when the store fails, in a transaction and out of one', async () => {
        await h.storeBrands({ _id: id(2), brand_slug: 'lazada' });

        await expect(port().isBrandSlugTaken('lazada')).resolves.toBe(true);
        await expect(
          h.brokenPort().isBrandSlugTaken('lazada'),
        ).rejects.toThrow();
        await expect(
          h.inAbortedTransaction(undefined, (tx) =>
            h.brokenPort().isBrandSlugTaken('lazada', undefined, tx),
          ),
        ).rejects.toThrow();
      });
    });

    describe('isShopSlugTaken', () => {
      it("answers true for a brand's shop slug, never for its brand slug", async () => {
        await h.storeBrands(
          { _id: id(1), brand_slug: 'decoy', shop_slug: 'decoy-shop' },
          { _id: id(2), brand_slug: 'lazada', shop_slug: 'lazada-shop' },
        );

        await expect(port().isShopSlugTaken('lazada-shop')).resolves.toBe(true);
        await expect(port().isShopSlugTaken('lazada')).resolves.toBe(false);
        await expect(port().isShopSlugTaken('shopee-shop')).resolves.toBe(
          false,
        );
      });

      it('counts a disabled brand', async () => {
        await h.storeBrands(
          { _id: id(1), brand_slug: 'decoy', shop_slug: 'decoy-shop' },
          {
            _id: id(2),
            brand_slug: 'gone',
            shop_slug: 'gone-shop',
            disabled: true,
          },
        );

        await expect(port().isShopSlugTaken('gone-shop')).resolves.toBe(true);
      });

      it('leaves the brand being edited out, and only that brand', async () => {
        await h.storeBrands(
          { _id: id(1), brand_slug: 'decoy', shop_slug: 'decoy-shop' },
          { _id: id(2), brand_slug: 'lazada', shop_slug: 'lazada-shop' },
        );

        await expect(
          port().isShopSlugTaken('lazada-shop', id(2)),
        ).resolves.toBe(false);
        await expect(
          port().isShopSlugTaken('lazada-shop', id(1)),
        ).resolves.toBe(true);
      });

      it('trims and lower-cases the slug asked about', async () => {
        await h.storeBrands(
          { _id: id(1), brand_slug: 'decoy', shop_slug: 'decoy-shop' },
          { _id: id(2), brand_slug: 'lazada', shop_slug: 'lazada-shop' },
        );

        await expect(port().isShopSlugTaken(' Lazada-Shop ')).resolves.toBe(
          true,
        );
      });

      it('joins the transaction it is given and sees its uncommitted brand; without it the brand is not there', async () => {
        await h.storeBrands({
          _id: id(1),
          brand_slug: 'decoy',
          shop_slug: 'decoy-shop',
        });

        const answers = await h.inAbortedTransaction(
          { _id: id(2), brand_slug: 'pending', shop_slug: 'pending-shop' },
          async (tx) => ({
            inside: await port().isShopSlugTaken('pending-shop', undefined, tx),
            insideExcluded: await port().isShopSlugTaken(
              'pending-shop',
              id(2),
              tx,
            ),
            outside: await port().isShopSlugTaken('pending-shop'),
          }),
        );

        expect(answers).toEqual({
          inside: true,
          insideExcluded: false,
          outside: false,
        });
        await expect(port().isShopSlugTaken('pending-shop')).resolves.toBe(
          false,
        );
      });

      it('throws when the store fails, in a transaction and out of one', async () => {
        await h.storeBrands({
          _id: id(2),
          brand_slug: 'lazada',
          shop_slug: 'lazada-shop',
        });

        await expect(port().isShopSlugTaken('lazada-shop')).resolves.toBe(true);
        await expect(
          h.brokenPort().isShopSlugTaken('lazada-shop'),
        ).rejects.toThrow();
        await expect(
          h.inAbortedTransaction(undefined, (tx) =>
            h.brokenPort().isShopSlugTaken('lazada-shop', undefined, tx),
          ),
        ).rejects.toThrow();
      });
    });

    describeBrandListReads(h);
    describeBrandDetailReads(h);
  });
}
