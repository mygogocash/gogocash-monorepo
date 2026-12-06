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
   * given), and `programs` too (#6464 Part K5), runs `fn` with its token
   * while those writes are uncommitted, then aborts it: nothing is kept.
   */
  inAbortedTransaction<T>(
    brand: Record<string, unknown> | undefined,
    fn: (tx: TransactionToken) => Promise<T>,
    programs?: Array<Record<string, unknown>>,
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

    describe('Catalog reads (#6464 Part K4)', () => {
      const at = (minute: number) =>
        new Date(`2099-04-05T04:${String(minute).padStart(2, '0')}:00.000Z`);
      const names = (rows: ReadonlyArray<{ brand_name?: unknown }>) =>
        rows.map((row) => row.brand_name);
      const shop = (
        n: number,
        brandName: string,
        fields: Record<string, unknown> = {},
      ) => ({
        _id: id(n),
        brand_name: brandName,
        brand_slug: `brand-${n}`,
        disabled: false,
        shop_visible: true,
        shop_status: 'published',
        ...fields,
      });

      describe('listPublishedShops', () => {
        it('lists only brands stored enabled, visible and published, each exactly, as whole rows', async () => {
          const target = shop(1, 'Target', {
            shop_slug: 'target-shop',
            description: 'kept',
            main_links: [{ country: 'TH', set_by: 'ops' }],
          });
          await h.storeBrands(
            shop(2, 'Disabled', { disabled: true }),
            shop(3, 'Hidden', { shop_visible: false }),
            shop(4, 'Draft', { shop_status: 'draft' }),
            { _id: id(5), brand_name: 'No flags', shop_status: 'published' },
            {
              _id: id(6),
              brand_name: 'No disabled field',
              shop_visible: true,
              shop_status: 'published',
            },
            target,
          );

          const rows = await port().listPublishedShops({ limit: 20 });

          expect(rows).toEqual([target]);
          expectPlainRow(rows);
        });

        it('orders by brand_name, A to Z, and keeps at most limit rows', async () => {
          await h.storeBrands(
            shop(1, 'Charlie'),
            shop(2, 'Alpha'),
            shop(3, 'Bravo'),
          );

          await expect(
            port().listPublishedShops({ limit: 2 }).then(names),
          ).resolves.toEqual(['Alpha', 'Bravo']);
          await expect(
            port().listPublishedShops({ limit: 20 }).then(names),
          ).resolves.toEqual(['Alpha', 'Bravo', 'Charlie']);
        });

        it('searches brand_name for the trimmed text, without case, as literal text', async () => {
          await h.storeBrands(
            shop(1, 'Shopxee'),
            shop(2, 'MY SHOP.EE TH'),
            shop(3, 'Lazada'),
          );

          await expect(
            port()
              .listPublishedShops({ search: ' shop.ee ', limit: 20 })
              .then(names),
          ).resolves.toEqual(['MY SHOP.EE TH']);
        });

        it('throws when the store fails', async () => {
          await h.storeBrands(shop(1, 'Target'));

          await expect(
            port().listPublishedShops({ limit: 20 }),
          ).resolves.toHaveLength(1);
          await expect(
            h.brokenPort().listPublishedShops({ limit: 20 }),
          ).rejects.toThrow();
        });
      });

      describe('listCatalogBrands', () => {
        it('lists only brands stored with disabled false, the most recently updated first, then A to Z, as whole rows', async () => {
          const older = shop(1, 'Older', {
            shop_visible: false,
            shop_status: 'draft',
            updatedAt: at(1),
          });
          const tieB = shop(2, 'Tie B', { updatedAt: at(5) });
          const tieA = shop(3, 'Tie A', { updatedAt: at(5) });
          await h.storeBrands(
            older,
            shop(4, 'Disabled', { disabled: true, updatedAt: at(9) }),
            {
              _id: id(5),
              brand_name: 'No disabled field',
              updatedAt: at(9),
            },
            tieB,
            tieA,
          );

          const rows = await port().listCatalogBrands({
            shopsOnly: false,
            limit: 50,
          });

          expect(rows).toEqual([tieA, tieB, older]);
          expectPlainRow(rows);
          await expect(
            port()
              .listCatalogBrands({ shopsOnly: false, limit: 2 })
              .then(names),
          ).resolves.toEqual(['Tie A', 'Tie B']);
        });

        it('with shopsOnly, lists only brands whose shop_slug is a non-empty string', async () => {
          await h.storeBrands(
            shop(1, 'Has shop', { shop_slug: 'has-shop', updatedAt: at(4) }),
            shop(2, 'Empty slug', { shop_slug: '', updatedAt: at(3) }),
            shop(3, 'Null slug', { shop_slug: null, updatedAt: at(2) }),
            shop(4, 'No slug', { updatedAt: at(1) }),
          );

          await expect(
            port()
              .listCatalogBrands({ shopsOnly: true, limit: 50 })
              .then(names),
          ).resolves.toEqual(['Has shop']);
          await expect(
            port()
              .listCatalogBrands({ shopsOnly: false, limit: 50 })
              .then(names),
          ).resolves.toEqual([
            'Has shop',
            'Empty slug',
            'Null slug',
            'No slug',
          ]);
        });

        it('with scopeBrandIds, lists the worldwide brands and those ids only; an empty list leaves the worldwide ones', async () => {
          await h.storeBrands(
            shop(1, 'Worldwide', { is_global: true, updatedAt: at(4) }),
            shop(2, 'In scope', { is_global: false, updatedAt: at(3) }),
            shop(3, 'Out of scope', { is_global: false, updatedAt: at(2) }),
            shop(4, 'No global field', { updatedAt: at(1) }),
          );

          await expect(
            port()
              .listCatalogBrands({
                shopsOnly: false,
                scopeBrandIds: [id(2), id(9)],
                limit: 50,
              })
              .then(names),
          ).resolves.toEqual(['Worldwide', 'In scope']);
          await expect(
            port()
              .listCatalogBrands({
                shopsOnly: false,
                scopeBrandIds: [],
                limit: 50,
              })
              .then(names),
          ).resolves.toEqual(['Worldwide']);
        });

        it('searches brand_name for the trimmed text, without case, as literal text, inside the scope', async () => {
          await h.storeBrands(
            shop(1, 'Shopxee', { is_global: true, updatedAt: at(4) }),
            shop(2, 'SHOP.EE TH', { is_global: true, updatedAt: at(3) }),
            shop(3, 'Shop.ee VN', { is_global: false, updatedAt: at(2) }),
          );

          await expect(
            port()
              .listCatalogBrands({
                search: ' shop.ee ',
                shopsOnly: false,
                scopeBrandIds: [],
                limit: 50,
              })
              .then(names),
          ).resolves.toEqual(['SHOP.EE TH']);
        });

        it('throws when the store fails', async () => {
          await h.storeBrands(shop(1, 'Target', { updatedAt: at(1) }));

          await expect(
            port().listCatalogBrands({ shopsOnly: false, limit: 50 }),
          ).resolves.toHaveLength(1);
          await expect(
            h.brokenPort().listCatalogBrands({ shopsOnly: false, limit: 50 }),
          ).rejects.toThrow();
        });
      });

      describe('hasShopSlugHolder', () => {
        it("answers true for a brand's shop slug, never for its brand slug", async () => {
          await h.storeBrands(
            { _id: id(1), brand_slug: 'decoy', shop_slug: 'decoy-shop' },
            { _id: id(2), brand_slug: 'lazada', shop_slug: 'lazada-shop' },
          );

          await expect(port().hasShopSlugHolder('lazada-shop')).resolves.toBe(
            true,
          );
          await expect(port().hasShopSlugHolder('lazada')).resolves.toBe(false);
          await expect(port().hasShopSlugHolder('shopee-shop')).resolves.toBe(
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

          await expect(port().hasShopSlugHolder('gone-shop')).resolves.toBe(
            true,
          );
        });

        it('leaves the brand being edited out, and only that brand', async () => {
          await h.storeBrands(
            { _id: id(1), brand_slug: 'decoy', shop_slug: 'decoy-shop' },
            { _id: id(2), brand_slug: 'lazada', shop_slug: 'lazada-shop' },
          );

          await expect(
            port().hasShopSlugHolder('lazada-shop', id(2)),
          ).resolves.toBe(false);
          await expect(
            port().hasShopSlugHolder('lazada-shop', id(1)),
          ).resolves.toBe(true);
        });

        it('throws when the store fails', async () => {
          await h.storeBrands({
            _id: id(2),
            brand_slug: 'lazada',
            shop_slug: 'lazada-shop',
          });

          await expect(port().hasShopSlugHolder('lazada-shop')).resolves.toBe(
            true,
          );
          await expect(
            h.brokenPort().hasShopSlugHolder('lazada-shop'),
          ).rejects.toThrow();
        });
      });

      describe('isEnabledBrand', () => {
        it('answers true only for that brand stored with disabled false', async () => {
          await h.storeBrands(
            { _id: id(1), brand_slug: 'decoy', disabled: false },
            { _id: id(2), brand_slug: 'target', disabled: false },
            { _id: id(3), brand_slug: 'off', disabled: true },
            { _id: id(4), brand_slug: 'legacy' },
          );

          await expect(port().isEnabledBrand(id(2))).resolves.toBe(true);
          await expect(port().isEnabledBrand(id(3))).resolves.toBe(false);
          await expect(port().isEnabledBrand(id(4))).resolves.toBe(false);
          await expect(port().isEnabledBrand(id(5))).resolves.toBe(false);
        });

        it('joins the transaction it is given and sees its uncommitted brand; without it the brand is not there', async () => {
          await h.storeBrands({
            _id: id(1),
            brand_slug: 'decoy',
            disabled: false,
          });

          const answers = await h.inAbortedTransaction(
            { _id: id(2), brand_slug: 'pending', disabled: false },
            async (tx) => ({
              inside: await port().isEnabledBrand(id(2), tx),
              outside: await port().isEnabledBrand(id(2)),
            }),
          );

          expect(answers).toEqual({ inside: true, outside: false });
          await expect(port().isEnabledBrand(id(2))).resolves.toBe(false);
        });

        it('throws when the store fails, in a transaction and out of one', async () => {
          await h.storeBrands({
            _id: id(2),
            brand_slug: 'target',
            disabled: false,
          });

          await expect(port().isEnabledBrand(id(2))).resolves.toBe(true);
          await expect(h.brokenPort().isEnabledBrand(id(2))).rejects.toThrow();
          await expect(
            h.inAbortedTransaction(undefined, (tx) =>
              h.brokenPort().isEnabledBrand(id(2), tx),
            ),
          ).rejects.toThrow();
        });
      });

      describe('listBrandIdsWithProgramsIn', () => {
        const program = (n: number, fields: Record<string, unknown> = {}) => ({
          _id: id(100 + n),
          offer_id: 100 + n,
          ...fields,
        });
        const sorted = (ids: readonly Types.ObjectId[]) =>
          [...ids].map(String).sort();

        it('answers each brand once whose program is worldwide or lists one of the countries, INTERNATIONAL or GLOBAL', async () => {
          await h.storePrograms(
            program(1, { brand_id: id(1), is_global: true, countries_iso: [] }),
            program(2, { brand_id: id(2), countries_iso: ['VN', 'TH'] }),
            program(3, { brand_id: id(2), countries_iso: ['TH'] }),
            program(4, { brand_id: id(3), countries_iso: ['VN'] }),
            program(5, { brand_id: id(4), countries_iso: ['INTERNATIONAL'] }),
            program(6, { brand_id: id(5), countries_iso: ['GLOBAL'] }),
            program(7, {
              brand_id: id(6),
              disabled: true,
              countries_iso: ['TH'],
            }),
            program(8, { countries_iso: ['TH'] }),
            program(9, { brand_id: id(7), countries: 'Thailand' }),
            program(10, { brand_id: id(8), is_global: false }),
          );

          const ids = await port().listBrandIdsWithProgramsIn(['TH']);

          expect(sorted(ids)).toEqual(
            sorted([id(1), id(2), id(4), id(5), id(6)]),
          );
          expect(ids).toHaveLength(5);
          for (const brandId of ids) {
            expect(brandId).toBeInstanceOf(Types.ObjectId);
          }
        });

        it('matches no program for an empty list of countries', async () => {
          await h.storePrograms(
            program(1, { brand_id: id(1), is_global: true }),
            program(2, { brand_id: id(2), countries_iso: ['TH'] }),
          );

          await expect(port().listBrandIdsWithProgramsIn([])).resolves.toEqual(
            [],
          );
        });

        it('throws when the store fails', async () => {
          await h.storePrograms(
            program(1, { brand_id: id(1), countries_iso: ['TH'] }),
          );

          await expect(
            port().listBrandIdsWithProgramsIn(['TH']),
          ).resolves.toEqual([id(1)]);
          await expect(
            h.brokenPort().listBrandIdsWithProgramsIn(['TH']),
          ).rejects.toThrow();
        });
      });
    });

    describe('Catalog shop writes (#6464 Part K5)', () => {
      describe('findCatalogBrand', () => {
        it('reads the whole row of that brand only, as stored, a disabled brand too', async () => {
          const target = {
            _id: id(2),
            brand_name: 'Target',
            brand_slug: 'target',
            shop_slug: 'target-shop',
            disabled: true,
            is_global: false,
            default_country: 'Thailand',
            description: 'kept',
          };
          await h.storeBrands(
            {
              _id: id(1),
              brand_name: 'Decoy',
              brand_slug: 'decoy',
              is_global: true,
            },
            target,
            {
              _id: id(3),
              brand_name: 'Decoy above',
              brand_slug: 'decoy-above',
              is_global: true,
            },
          );

          const row = await port().findCatalogBrand(id(2));

          expect(row).toEqual(target);
          expectPlainRow(row);
        });

        it('reads the row as stored: a brand with neither scope field has neither, no default filled in', async () => {
          await h.storeBrands(
            { _id: id(1), brand_slug: 'decoy', is_global: true },
            { _id: id(2), brand_slug: 'bare' },
          );

          await expect(port().findCatalogBrand(id(2))).resolves.toEqual({
            _id: id(2),
            brand_slug: 'bare',
          });
        });

        it('answers null when no brand has that id', async () => {
          await h.storeBrands(
            { _id: id(1), brand_slug: 'below' },
            { _id: id(3), brand_slug: 'above' },
          );

          await expect(port().findCatalogBrand(id(2))).resolves.toBeNull();
        });

        it('joins the transaction it is given and sees its uncommitted brand; without it the brand is not there', async () => {
          await h.storeBrands({ _id: id(1), brand_slug: 'decoy' });

          const answers = await h.inAbortedTransaction(
            { _id: id(2), brand_slug: 'pending', default_country: 'Laos' },
            async (tx) => ({
              inside: await port().findCatalogBrand(id(2), tx),
              outside: await port().findCatalogBrand(id(2)),
            }),
          );

          expect(answers).toEqual({
            inside: {
              _id: id(2),
              brand_slug: 'pending',
              default_country: 'Laos',
            },
            outside: null,
          });
          await expect(port().findCatalogBrand(id(2))).resolves.toBeNull();
        });

        it('throws when the store fails, in a transaction and out of one', async () => {
          await h.storeBrands({ _id: id(2), brand_slug: 'target' });

          await expect(port().findCatalogBrand(id(2))).resolves.toEqual({
            _id: id(2),
            brand_slug: 'target',
          });
          await expect(
            h.brokenPort().findCatalogBrand(id(2)),
          ).rejects.toThrow();
          await expect(
            h.inAbortedTransaction(undefined, (tx) =>
              h.brokenPort().findCatalogBrand(id(2), tx),
            ),
          ).rejects.toThrow();
        });
      });

      describe('listCatalogProgramCountries', () => {
        it("reads the id and country fields of that brand's programs only, disabled ones too, and no other field", async () => {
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
            { _id: id(13), offer_id: 13, brand_id: id(2), is_global: true },
            {
              _id: id(14),
              offer_id: 14,
              brand_id: id(3),
              countries_iso: ['MY'],
            },
          );

          const rows = await port().listCatalogProgramCountries(id(2));

          expect(byId(rows)).toEqual([
            { _id: id(11), countries_iso: ['TH'], countries: 'Thailand' },
            { _id: id(12), countries: 'Laos, Cambodia' },
            { _id: id(13) },
          ]);
          expectPlainRow(rows);
        });

        it('answers an empty list when the brand has no program', async () => {
          await h.storePrograms({
            _id: id(10),
            offer_id: 10,
            brand_id: id(1),
            countries_iso: ['VN'],
          });

          await expect(
            port().listCatalogProgramCountries(id(2)),
          ).resolves.toEqual([]);
        });

        it('joins the transaction it is given and sees its uncommitted program; without it the program is not there', async () => {
          await h.storePrograms({
            _id: id(10),
            offer_id: 10,
            brand_id: id(1),
            countries_iso: ['VN'],
          });

          const answers = await h.inAbortedTransaction(
            undefined,
            async (tx) => ({
              inside: await port().listCatalogProgramCountries(id(2), tx),
              outside: await port().listCatalogProgramCountries(id(2)),
            }),
            [
              {
                _id: id(11),
                offer_id: 11,
                brand_id: id(2),
                countries_iso: ['TH'],
              },
            ],
          );

          expect(answers).toEqual({
            inside: [{ _id: id(11), countries_iso: ['TH'] }],
            outside: [],
          });
          await expect(
            port().listCatalogProgramCountries(id(2)),
          ).resolves.toEqual([]);
        });

        it('throws when the store fails, in a transaction and out of one', async () => {
          await h.storePrograms({ _id: id(11), offer_id: 11, brand_id: id(2) });

          await expect(
            port().listCatalogProgramCountries(id(2)),
          ).resolves.toEqual([{ _id: id(11) }]);
          await expect(
            h.brokenPort().listCatalogProgramCountries(id(2)),
          ).rejects.toThrow();
          await expect(
            h.inAbortedTransaction(undefined, (tx) =>
              h.brokenPort().listCatalogProgramCountries(id(2), tx),
            ),
          ).rejects.toThrow();
        });
      });

      describe('isShopSlugHeldByOtherBrand', () => {
        it("answers true for another brand's shop slug, never for its brand slug, a disabled brand included", async () => {
          await h.storeBrands(
            { _id: id(1), brand_slug: 'decoy', shop_slug: 'decoy-shop' },
            { _id: id(2), brand_slug: 'saving', shop_slug: 'saving-shop' },
            {
              _id: id(3),
              brand_slug: 'lazada',
              shop_slug: 'lazada-shop',
              disabled: true,
            },
          );

          await expect(
            port().isShopSlugHeldByOtherBrand('lazada-shop', id(2)),
          ).resolves.toBe(true);
          await expect(
            port().isShopSlugHeldByOtherBrand('lazada', id(2)),
          ).resolves.toBe(false);
          await expect(
            port().isShopSlugHeldByOtherBrand('shopee-shop', id(2)),
          ).resolves.toBe(false);
        });

        it('leaves the brand being saved out, and only that brand', async () => {
          await h.storeBrands(
            { _id: id(1), brand_slug: 'decoy', shop_slug: 'decoy-shop' },
            { _id: id(2), brand_slug: 'lazada', shop_slug: 'lazada-shop' },
          );

          await expect(
            port().isShopSlugHeldByOtherBrand('lazada-shop', id(2)),
          ).resolves.toBe(false);
          await expect(
            port().isShopSlugHeldByOtherBrand('lazada-shop', id(1)),
          ).resolves.toBe(true);
        });

        it('throws when the store fails', async () => {
          await h.storeBrands(
            { _id: id(1), brand_slug: 'saving' },
            { _id: id(2), brand_slug: 'lazada', shop_slug: 'lazada-shop' },
          );

          await expect(
            port().isShopSlugHeldByOtherBrand('lazada-shop', id(1)),
          ).resolves.toBe(true);
          await expect(
            h.brokenPort().isShopSlugHeldByOtherBrand('lazada-shop', id(1)),
          ).rejects.toThrow();
        });
      });
    });

    describeBrandDetailReads(h);
  });
}
