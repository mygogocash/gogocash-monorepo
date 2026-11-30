import { Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { BrandCountriesPort } from './brand-countries.port';

/**
 * The contract every `BrandCountriesPort` adapter keeps (#6464 Part 3). The
 * MongoDB adapter runs it on a real replica set and over the fake store; a
 * Postgres adapter runs the same suite, so they cannot drift. It pins what
 * the country save and the backfill rely on and a recording cannot see on
 * its own: which brand and program each read returns and with which fields,
 * the guard that compares stored countries with the value read, the ascending
 * page, the transaction a write joins, two writers at once, and store errors.
 *
 * Every read test stores a decoy before its target, so a read that drops its
 * filter returns the decoy. Every failure test first makes the same call on a
 * healthy port, so it fails against a stub whose methods all throw.
 */
export interface BrandCountriesContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): BrandCountriesPort;
  /** A port whose store fails every read and refuses every write. */
  brokenPort(): BrandCountriesPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /** Stores these brands as given, outside the port. */
  storeBrands(...rows: Array<Record<string, unknown>>): Promise<void>;
  /** Stores these programs (offers) as given, outside the port. */
  storePrograms(...rows: Array<Record<string, unknown>>): Promise<void>;
  /** Every stored brand, read outside the port, in ascending id order. */
  storedBrands(): Promise<Array<Record<string, unknown>>>;
  /** One transaction: a throw from `fn` rolls back what it wrote. */
  run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T>;
}

const id = (n: number) =>
  new Types.ObjectId(`64640300000000000000${String(n).padStart(4, '0')}`);

/** A test's stored list that is no list at all: the key is left out. */
const NO_LIST = Symbol('no list');

function brandRow(
  n: number,
  fields: Record<string, unknown> = {},
  countries: unknown = NO_LIST,
): Record<string, unknown> {
  return countries === NO_LIST
    ? { _id: id(n), ...fields }
    : { _id: id(n), ...fields, countries };
}

/** MongoDB's schema timestamps stamp `updatedAt` on a write; no promise. */
function withoutUpdatedAt(
  row: Record<string, unknown>,
): Record<string, unknown> {
  const { updatedAt: _updatedAt, ...rest } = row;
  return rest;
}

function byId<T extends { _id: unknown }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));
}

/** A list read or stored, for a test title: `no list` when there is none. */
const shape = (value: unknown) =>
  value === NO_LIST || value === undefined ? 'no list' : JSON.stringify(value);

export function describeBrandCountriesPortContract(
  name: string,
  makeHarness: () => BrandCountriesContractHarness,
): void {
  describe(`BrandCountriesPort contract (${name})`, () => {
    const h = makeHarness();
    const port = () => h.port();
    const stored = async () => (await h.storedBrands()).map(withoutUpdatedAt);

    beforeEach(async () => {
      await h.reset();
    });

    describe('findBrandForCountries', () => {
      it('reads the name, is_global, default country and list of that brand only, and no other field', async () => {
        await h.storeBrands(
          brandRow(1, { brand_name: 'Decoy', brand_slug: 'decoy' }, ['VN']),
          brandRow(
            2,
            {
              brand_name: 'Shopee',
              brand_slug: 'shopee',
              shop_slug: 'shopee-mall',
              is_global: false,
              default_country: 'Thailand',
              disabled: false,
              logo: 'https://cdn.example.invalid/shopee.png',
            },
            ['TH', 'VN'],
          ),
        );

        const row = await port().findBrandForCountries(id(2));

        expectPlainRow(row);
        expect(row).toStrictEqual({
          _id: id(2),
          brand_name: 'Shopee',
          is_global: false,
          default_country: 'Thailand',
          countries: ['TH', 'VN'],
        });
      });

      it('leaves out every field the brand lacks, and keeps a stored null list as null', async () => {
        await h.storeBrands(
          brandRow(1, { brand_name: 'Decoy', is_global: true }, ['VN']),
          brandRow(2),
          brandRow(3, { brand_name: 'Null list' }, null),
        );

        expect(await port().findBrandForCountries(id(2))).toStrictEqual({
          _id: id(2),
        });
        expect(await port().findBrandForCountries(id(3))).toStrictEqual({
          _id: id(3),
          brand_name: 'Null list',
          countries: null,
        });
      });

      it('answers null for an id no brand has', async () => {
        await h.storeBrands(brandRow(1, { brand_name: 'Decoy' }, ['VN']));

        await expect(port().findBrandForCountries(id(9))).resolves.toBeNull();
      });

      it('throws when the store fails', async () => {
        await h.storeBrands(brandRow(2, { brand_name: 'Shopee' }));

        await expect(port().findBrandForCountries(id(2))).resolves.toEqual({
          _id: id(2),
          brand_name: 'Shopee',
        });
        await expect(
          h.brokenPort().findBrandForCountries(id(2)),
        ).rejects.toThrow();
      });
    });

    describe('listProgramMarkets', () => {
      it("reads the market fields of that brand's programs only, and no other field", async () => {
        await h.storePrograms(
          { _id: id(11), offer_id: 11, brand_id: id(1), countries_iso: ['VN'] },
          { _id: id(12), offer_id: 12, countries_iso: ['TH'] },
          {
            _id: id(13),
            offer_id: 13,
            offer_name: 'Shopee TH',
            brand_id: id(2),
            countries_iso: ['TH', 'VN'],
            countries: 'Thailand, Vietnam',
            is_global: false,
          },
          { _id: id(14), offer_id: 14, brand_id: id(2) },
          { _id: id(15), offer_id: 15, brand_id: id(2), is_global: true },
        );

        const rows = await port().listProgramMarkets(id(2));

        expectPlainRow(rows);
        expect(byId(rows)).toStrictEqual([
          {
            _id: id(13),
            countries_iso: ['TH', 'VN'],
            countries: 'Thailand, Vietnam',
            is_global: false,
          },
          { _id: id(14) },
          { _id: id(15), is_global: true },
        ]);
      });

      it('answers an empty list for a brand with no program', async () => {
        await h.storePrograms({
          _id: id(11),
          offer_id: 11,
          brand_id: id(1),
          countries_iso: ['VN'],
        });

        await expect(port().listProgramMarkets(id(2))).resolves.toEqual([]);
      });

      it('throws when the store fails', async () => {
        await h.storePrograms({ _id: id(13), offer_id: 13, brand_id: id(2) });

        await expect(port().listProgramMarkets(id(2))).resolves.toEqual([
          { _id: id(13) },
        ]);
        await expect(
          h.brokenPort().listProgramMarkets(id(2)),
        ).rejects.toThrow();
      });
    });

    describe('replaceCountriesIfUnchanged', () => {
      it('replaces a list read as missing while the brand still has none, and touches no other brand', async () => {
        await h.storeBrands(
          brandRow(1, { brand_name: 'Decoy' }),
          brandRow(2, { brand_name: 'Target', default_country: 'TH' }),
        );

        await expect(
          port().replaceCountriesIfUnchanged(
            id(2),
            undefined,
            ['TH', 'VN'],
            null,
          ),
        ).resolves.toBe('replaced');

        expect(await stored()).toStrictEqual([
          brandRow(1, { brand_name: 'Decoy' }),
          brandRow(2, { brand_name: 'Target', default_country: 'TH' }, [
            'TH',
            'VN',
          ]),
        ]);
      });

      it('replaces a list read as a list while the stored list is still that list, and touches no other brand', async () => {
        await h.storeBrands(
          brandRow(1, { brand_name: 'Decoy' }, ['TH']),
          brandRow(2, { brand_name: 'Target', is_global: false }, ['TH']),
        );

        await expect(
          port().replaceCountriesIfUnchanged(id(2), ['TH'], ['TH', 'VN'], null),
        ).resolves.toBe('replaced');

        expect(await stored()).toStrictEqual([
          brandRow(1, { brand_name: 'Decoy' }, ['TH']),
          brandRow(2, { brand_name: 'Target', is_global: false }, ['TH', 'VN']),
        ]);
      });

      it.each(
        (
          [
            [undefined, []],
            [undefined, null],
            [undefined, ['VN']],
            [[], NO_LIST],
            [['TH'], NO_LIST],
            [['TH'], ['TH', 'VN']],
            [
              ['TH', 'VN'],
              ['VN', 'TH'],
            ],
            [['TH'], null],
            [null, ['TH']],
            [[], ['TH']],
          ] as Array<[unknown, unknown]>
        ).map(([read, now]) => [shape(read), shape(now), read, now]),
      )(
        'answers changed and writes nothing when the list read was %s and the stored list is %s',
        async (_readName, _nowName, read, now) => {
          await h.storeBrands(brandRow(2, { brand_name: 'Target' }, now));

          await expect(
            port().replaceCountriesIfUnchanged(id(2), read, ['LA'], null),
          ).resolves.toBe('changed');

          expect(await stored()).toStrictEqual([
            brandRow(2, { brand_name: 'Target' }, now),
          ]);
        },
      );

      it('matches a list read as null against a stored null and against no list, as the store compares null', async () => {
        await h.storeBrands(
          brandRow(1, { brand_name: 'Null list' }, null),
          brandRow(2, { brand_name: 'No list' }),
        );

        await expect(
          port().replaceCountriesIfUnchanged(id(1), null, ['TH'], null),
        ).resolves.toBe('replaced');
        await expect(
          port().replaceCountriesIfUnchanged(id(2), null, ['VN'], null),
        ).resolves.toBe('replaced');

        expect(await stored()).toStrictEqual([
          brandRow(1, { brand_name: 'Null list' }, ['TH']),
          brandRow(2, { brand_name: 'No list' }, ['VN']),
        ]);
      });

      it.each([
        { legacy: 'TH', current: 'TH' },
        { legacy: 'TH', current: ['TH', 'VN'] },
        { legacy: null, current: ['TH', null] },
      ])(
        'matches a legacy value $legacy against stored countries $current',
        async ({ legacy, current }) => {
          const target = { brand_name: 'Target' };
          await h.storeBrands(brandRow(2, target, legacy));
          const read = await port().findBrandForCountries(id(2));
          expect(read).toStrictEqual(brandRow(2, target, legacy));

          // Put the same brand back with the raw value a rival wrote after the read.
          await h.reset();
          await h.storeBrands(brandRow(2, target, current));

          await expect(
            port().replaceCountriesIfUnchanged(
              id(2),
              read?.countries,
              ['LA'],
              null,
            ),
          ).resolves.toBe('replaced');
          expect(await stored()).toStrictEqual([brandRow(2, target, ['LA'])]);
        },
      );

      it('replaces an empty list read as empty, and writes an empty list (worldwide)', async () => {
        await h.storeBrands(
          brandRow(1, { brand_name: 'Decoy' }, []),
          brandRow(2, { brand_name: 'Worldwide' }, []),
          brandRow(3, { brand_name: 'Scoped' }, ['TH']),
        );

        await expect(
          port().replaceCountriesIfUnchanged(id(2), [], ['TH'], null),
        ).resolves.toBe('replaced');
        await expect(
          port().replaceCountriesIfUnchanged(id(3), ['TH'], [], null),
        ).resolves.toBe('replaced');

        expect(await stored()).toStrictEqual([
          brandRow(1, { brand_name: 'Decoy' }, []),
          brandRow(2, { brand_name: 'Worldwide' }, ['TH']),
          brandRow(3, { brand_name: 'Scoped' }, []),
        ]);
      });

      it('answers changed for an id no brand has, and creates no brand', async () => {
        await h.storeBrands(brandRow(1, { brand_name: 'Decoy' }));

        await expect(
          port().replaceCountriesIfUnchanged(id(9), undefined, ['TH'], null),
        ).resolves.toBe('changed');
        await expect(
          port().replaceCountriesIfUnchanged(id(9), ['TH'], ['VN'], null),
        ).resolves.toBe('changed');

        expect(await stored()).toStrictEqual([
          brandRow(1, { brand_name: 'Decoy' }),
        ]);
      });

      it('writes inside the transaction it is given: gone when it aborts, kept when it commits', async () => {
        await h.storeBrands(brandRow(2, { brand_name: 'Target' }));
        const abort = new Error('abort after the list write');

        await expect(
          h.run(async (tx) => {
            await expect(
              port().replaceCountriesIfUnchanged(id(2), undefined, ['TH'], tx),
            ).resolves.toBe('replaced');
            throw abort;
          }),
        ).rejects.toBe(abort);
        expect(await stored()).toStrictEqual([
          brandRow(2, { brand_name: 'Target' }),
        ]);

        await expect(
          h.run((tx) =>
            port().replaceCountriesIfUnchanged(id(2), undefined, ['VN'], tx),
          ),
        ).resolves.toBe('replaced');
        expect(await stored()).toStrictEqual([
          brandRow(2, { brand_name: 'Target' }, ['VN']),
        ]);
      });

      it('with no transaction, lands at once even when a transaction around the call aborts', async () => {
        await h.storeBrands(brandRow(2, { brand_name: 'Target' }));
        const abort = new Error('abort after an outside write');

        await expect(
          h.run(async () => {
            await port().replaceCountriesIfUnchanged(
              id(2),
              undefined,
              ['TH'],
              null,
            );
            throw abort;
          }),
        ).rejects.toBe(abort);

        expect(await stored()).toStrictEqual([
          brandRow(2, { brand_name: 'Target' }, ['TH']),
        ]);
      });

      it.each([
        { initial: 'a missing list', countries: NO_LIST },
        { initial: 'an existing list', countries: ['TH'] },
      ])(
        'lets exactly one of two saves that read $initial replace it',
        async ({ countries }) => {
          const target = { brand_name: 'Target' };
          await h.storeBrands(brandRow(2, target, countries));
          const read = await port().findBrandForCountries(id(2));
          expect(read).toStrictEqual(brandRow(2, target, countries));
          const requested = [['TH', 'VN'], ['MY']];

          const outcomes = await Promise.all(
            requested.map((next) =>
              port().replaceCountriesIfUnchanged(
                id(2),
                read?.countries,
                next,
                null,
              ),
            ),
          );

          expect([...outcomes].sort()).toEqual(['changed', 'replaced']);
          expect(await stored()).toStrictEqual([
            brandRow(2, target, requested[outcomes.indexOf('replaced')]),
          ]);
        },
      );

      it('throws when the store fails, in a transaction and out of one', async () => {
        await h.storeBrands(brandRow(2, { brand_name: 'Target' }));

        await expect(
          port().replaceCountriesIfUnchanged(id(2), undefined, ['TH'], null),
        ).resolves.toBe('replaced');
        await expect(
          h
            .brokenPort()
            .replaceCountriesIfUnchanged(id(2), ['TH'], ['VN'], null),
        ).rejects.toThrow();
        await expect(
          h.run((tx) =>
            h
              .brokenPort()
              .replaceCountriesIfUnchanged(id(2), ['TH'], ['VN'], tx),
          ),
        ).rejects.toThrow();
        expect(await stored()).toStrictEqual([
          brandRow(2, { brand_name: 'Target' }, ['TH']),
        ]);
      });
    });

    describe('findStoredCountries', () => {
      it('reads the stored list of that brand only, and no other field', async () => {
        await h.storeBrands(
          brandRow(1, { brand_name: 'Decoy' }, ['VN']),
          brandRow(
            2,
            { brand_name: 'Target', is_global: true, default_country: 'TH' },
            ['TH'],
          ),
        );

        const row = await port().findStoredCountries(id(2));

        expectPlainRow(row);
        expect(row).toStrictEqual({ _id: id(2), countries: ['TH'] });
      });

      it('leaves the list out when the brand has none, keeps a stored null, and answers null for a brand that is gone', async () => {
        await h.storeBrands(
          brandRow(1, { brand_name: 'Decoy' }, ['VN']),
          brandRow(2, { brand_name: 'No list' }),
          brandRow(3, { brand_name: 'Null list' }, null),
        );

        expect(await port().findStoredCountries(id(2))).toStrictEqual({
          _id: id(2),
        });
        expect(await port().findStoredCountries(id(3))).toStrictEqual({
          _id: id(3),
          countries: null,
        });
        await expect(port().findStoredCountries(id(9))).resolves.toBeNull();
      });

      it('throws when the store fails', async () => {
        await h.storeBrands(brandRow(2, {}, ['TH']));

        await expect(port().findStoredCountries(id(2))).resolves.toEqual({
          _id: id(2),
          countries: ['TH'],
        });
        await expect(
          h.brokenPort().findStoredCountries(id(2)),
        ).rejects.toThrow();
      });
    });

    describe('isShopSlugTaken', () => {
      beforeEach(async () => {
        await h.storeBrands(
          brandRow(1, { brand_name: 'Decoy', brand_slug: 'brand-only' }),
          brandRow(2, {
            brand_name: 'Shopee',
            brand_slug: 'shopee-th',
            shop_slug: 'shopee',
          }),
          // Stored outside a save, which would have lower-cased it.
          brandRow(3, {
            brand_name: 'Lazada',
            brand_slug: 'lazada-th',
            shop_slug: 'Lazada',
          }),
        );
      });

      it("answers true for a brand's shop slug, never for its brand slug", async () => {
        await expect(port().isShopSlugTaken('shopee')).resolves.toBe(true);
        await expect(port().isShopSlugTaken('brand-only')).resolves.toBe(false);
        await expect(port().isShopSlugTaken('free-slug')).resolves.toBe(false);
      });

      it('trims and lower-cases the slug asked about, and compares the stored slug as it is', async () => {
        await expect(port().isShopSlugTaken('  SHOPEE ')).resolves.toBe(true);
        await expect(port().isShopSlugTaken('Lazada')).resolves.toBe(false);
        await expect(port().isShopSlugTaken('lazada')).resolves.toBe(false);
      });

      it('leaves the brand being edited out, and only that brand', async () => {
        await expect(port().isShopSlugTaken('shopee', id(2))).resolves.toBe(
          false,
        );
        await expect(port().isShopSlugTaken('shopee', id(1))).resolves.toBe(
          true,
        );
        await expect(port().isShopSlugTaken('shopee', id(9))).resolves.toBe(
          true,
        );
      });

      it('throws when the store fails', async () => {
        await expect(port().isShopSlugTaken('shopee')).resolves.toBe(true);
        await expect(
          h.brokenPort().isShopSlugTaken('shopee'),
        ).rejects.toThrow();
        await expect(
          h.brokenPort().isShopSlugTaken('shopee', id(1)),
        ).rejects.toThrow();
      });
    });

    describe('pageBrandsWithoutCountries', () => {
      beforeEach(async () => {
        // Stored out of id order. A stored null or empty list is a list.
        await h.storeBrands(
          brandRow(5, { brand_name: 'Worldwide', brand_slug: 'five' }, []),
          brandRow(3, {
            brand_name: 'Three',
            brand_slug: 'three',
            shop_slug: 'three-shop',
            is_global: false,
            default_country: 'TH',
            logo: 'https://cdn.example.invalid/three.png',
          }),
          brandRow(2, { brand_name: 'Null list', brand_slug: 'two' }, null),
          brandRow(1, { brand_name: 'One' }),
          brandRow(6, { brand_name: 'Set', brand_slug: 'six' }, ['VN']),
          brandRow(4, { brand_name: 'Four', is_global: true }),
        );
      });

      it('reads brands with no list in ascending id order, a page at a time, with only the backfill fields', async () => {
        const first = await port().pageBrandsWithoutCountries(undefined, 2);
        const second = await port().pageBrandsWithoutCountries(id(3), 2);
        const last = await port().pageBrandsWithoutCountries(id(4), 2);

        expectPlainRow(first);
        expectPlainRow(second);
        expect(first).toStrictEqual([
          { _id: id(1), brand_name: 'One' },
          {
            _id: id(3),
            brand_name: 'Three',
            is_global: false,
            default_country: 'TH',
          },
        ]);
        expect(second).toStrictEqual([
          { _id: id(4), brand_name: 'Four', is_global: true },
        ]);
        expect(last).toEqual([]);
      });

      it('starts strictly after the id it is given', async () => {
        const rows = await port().pageBrandsWithoutCountries(id(1), 10);

        expect(rows.map((row) => String(row._id))).toEqual([
          String(id(3)),
          String(id(4)),
        ]);
      });

      it('throws when the store fails', async () => {
        await expect(
          port().pageBrandsWithoutCountries(undefined, 1),
        ).resolves.toEqual([{ _id: id(1), brand_name: 'One' }]);
        await expect(
          h.brokenPort().pageBrandsWithoutCountries(undefined, 1),
        ).rejects.toThrow();
        await expect(
          h.brokenPort().pageBrandsWithoutCountries(id(1), 1),
        ).rejects.toThrow();
      });
    });

    describe('listProgramMarketsOfBrands', () => {
      beforeEach(async () => {
        await h.storePrograms(
          { _id: id(11), offer_id: 11, brand_id: id(3), countries_iso: ['VN'] },
          { _id: id(12), offer_id: 12, countries: 'GLOBAL' },
          {
            _id: id(13),
            offer_id: 13,
            offer_name: 'One TH',
            brand_id: id(1),
            countries_iso: ['TH'],
            countries: 'Thailand',
            is_global: false,
          },
          { _id: id(14), offer_id: 14, brand_id: id(2), is_global: true },
          { _id: id(15), offer_id: 15, brand_id: id(1) },
        );
      });

      it('reads the brand and market fields of every program of these brands only, and no other field', async () => {
        const rows = await port().listProgramMarketsOfBrands([id(1), id(2)]);

        expectPlainRow(rows);
        expect(byId(rows)).toStrictEqual([
          {
            _id: id(13),
            brand_id: id(1),
            countries_iso: ['TH'],
            countries: 'Thailand',
            is_global: false,
          },
          { _id: id(14), brand_id: id(2), is_global: true },
          { _id: id(15), brand_id: id(1) },
        ]);
      });

      it('answers an empty list for no brands, and for brands with no program', async () => {
        await expect(port().listProgramMarketsOfBrands([])).resolves.toEqual(
          [],
        );
        await expect(
          port().listProgramMarketsOfBrands([id(9)]),
        ).resolves.toEqual([]);
      });

      it('throws when the store fails', async () => {
        await expect(
          port().listProgramMarketsOfBrands([id(2)]),
        ).resolves.toEqual([{ _id: id(14), brand_id: id(2), is_global: true }]);
        await expect(
          h.brokenPort().listProgramMarketsOfBrands([id(2)]),
        ).rejects.toThrow();
      });
    });

    describe('fillCountriesIfAbsent', () => {
      it('gives a brand with no list its list, and touches no other brand', async () => {
        await h.storeBrands(
          brandRow(1, { brand_name: 'Decoy' }),
          brandRow(2, { brand_name: 'Target', is_global: true }),
        );

        await expect(
          h.run((tx) => port().fillCountriesIfAbsent(id(2), ['TH', 'VN'], tx)),
        ).resolves.toBe('filled');

        expect(await stored()).toStrictEqual([
          brandRow(1, { brand_name: 'Decoy' }),
          brandRow(2, { brand_name: 'Target', is_global: true }, ['TH', 'VN']),
        ]);
      });

      it('gives a brand the empty list (worldwide)', async () => {
        await h.storeBrands(brandRow(2, { brand_name: 'Worldwide' }));

        await expect(
          h.run((tx) => port().fillCountriesIfAbsent(id(2), [], tx)),
        ).resolves.toBe('filled');

        expect(await stored()).toStrictEqual([
          brandRow(2, { brand_name: 'Worldwide' }, []),
        ]);
      });

      it.each([[[]], [null], [['VN']]])(
        'leaves a brand whose stored list is %j alone',
        async (now) => {
          await h.storeBrands(brandRow(2, { brand_name: 'Set' }, now));

          await expect(
            h.run((tx) => port().fillCountriesIfAbsent(id(2), ['TH'], tx)),
          ).resolves.toBe('already-set');

          expect(await stored()).toStrictEqual([
            brandRow(2, { brand_name: 'Set' }, now),
          ]);
        },
      );

      it('answers already-set for an id no brand has, and creates no brand', async () => {
        await h.storeBrands(brandRow(1, { brand_name: 'Decoy' }));

        await expect(
          h.run((tx) => port().fillCountriesIfAbsent(id(9), ['TH'], tx)),
        ).resolves.toBe('already-set');

        expect(await stored()).toStrictEqual([
          brandRow(1, { brand_name: 'Decoy' }),
        ]);
      });

      it('rolls the list back with the transaction it is given', async () => {
        await h.storeBrands(brandRow(2, { brand_name: 'Target' }));
        const abort = new Error('abort after the fill');

        await expect(
          h.run(async (tx) => {
            await expect(
              port().fillCountriesIfAbsent(id(2), ['TH'], tx),
            ).resolves.toBe('filled');
            throw abort;
          }),
        ).rejects.toBe(abort);

        expect(await stored()).toStrictEqual([
          brandRow(2, { brand_name: 'Target' }),
        ]);
      });

      it('lets exactly one of two backfills racing on a brand fill it', async () => {
        await h.storeBrands(brandRow(2, { brand_name: 'Target' }));

        const outcomes = await Promise.all([
          h.run((tx) => port().fillCountriesIfAbsent(id(2), ['TH'], tx)),
          h.run((tx) => port().fillCountriesIfAbsent(id(2), ['VN'], tx)),
        ]);

        expect([...outcomes].sort()).toEqual(['already-set', 'filled']);
        const winner = outcomes[0] === 'filled' ? ['TH'] : ['VN'];
        expect(await stored()).toStrictEqual([
          brandRow(2, { brand_name: 'Target' }, winner),
        ]);
      });

      it('throws when the store fails', async () => {
        await h.storeBrands(brandRow(2, { brand_name: 'Target' }));

        await expect(
          h.run((tx) => port().fillCountriesIfAbsent(id(2), ['TH'], tx)),
        ).resolves.toBe('filled');
        await expect(
          h.run((tx) =>
            h.brokenPort().fillCountriesIfAbsent(id(2), ['VN'], tx),
          ),
        ).rejects.toThrow();
        expect(await stored()).toStrictEqual([
          brandRow(2, { brand_name: 'Target' }, ['TH']),
        ]);
      });
    });
  });
}
