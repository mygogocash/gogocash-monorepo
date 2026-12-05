import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { BrandReadContractHarness } from './brand-read.port.contract';
import type { BrandListPageQuery } from './brand-read.port';

/**
 * The admin brand list's reads of `BrandReadPort` (#6464 Part 6), part of
 * `describeBrandReadPortContract`, so every adapter that runs the brand read
 * contract runs these. They pin what `BrandService.list` relies on: which
 * programs give a brand id, the country and country-set rules, the page's
 * filters, order, skip, limit and total, rows as stored, the embedded
 * program fields, and store errors.
 *
 * Every read test stores a decoy beside its targets, so a read that drops its
 * filter returns the decoy. Every failure test first makes the same call on a
 * healthy port, so it fails against a stub whose methods all throw.
 */
const id = (n: number) =>
  new Types.ObjectId(`64640600000000000000${String(n).padStart(4, '0')}`);

const A = id(1);
const B = id(2);
const C = id(3);
const D = id(4);
const E = id(5);
const F = id(6);
const G = id(7);

/** Ids as sorted text, for answers in no set order. */
function idSet(ids: readonly unknown[]): string[] {
  return ids.map(String).sort();
}

function byId<T extends { _id: unknown }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));
}

let nextOfferId = 1;

/** A program row with a unique `offer_id`. */
function program(fields: Record<string, unknown>): Record<string, unknown> {
  nextOfferId += 1;
  return { offer_id: 6_464_000 + nextOfferId, ...fields };
}

const page = (query: Partial<BrandListPageQuery>): BrandListPageQuery => ({
  skip: 0,
  limit: 50,
  ...query,
});

export function describeBrandListReads(h: BrandReadContractHarness): void {
  const port = () => h.port();

  describe('admin brand list (#6464 Part 6)', () => {
    describe('listBrandIdsWithPrograms', () => {
      it('reads each brand id once, from programs disabled or not, and leaves out a program without a brand_id or with a null one', async () => {
        await h.storePrograms(
          program({ _id: id(10), brand_id: A }),
          program({ _id: id(11), brand_id: A }),
          program({ _id: id(12), brand_id: B, disabled: true }),
          program({ _id: id(13) }),
          program({ _id: id(14), brand_id: null }),
        );

        const ids = await port().listBrandIdsWithPrograms();

        expect(idSet(ids)).toEqual(idSet([A, B]));
        for (const brandId of ids) {
          expect(brandId).toBeInstanceOf(Types.ObjectId);
        }
      });

      it('answers an empty list when no program has a brand', async () => {
        await h.storePrograms(program({ _id: id(10) }));

        await expect(port().listBrandIdsWithPrograms()).resolves.toEqual([]);
      });

      it('throws when the store fails', async () => {
        await h.storePrograms(program({ _id: id(10), brand_id: A }));

        await expect(port().listBrandIdsWithPrograms()).resolves.toHaveLength(
          1,
        );
        await expect(
          h.brokenPort().listBrandIdsWithPrograms(),
        ).rejects.toThrow();
      });
    });

    describe('listBrandIdsWithProgramsInCountry', () => {
      const storeMarkets = () =>
        h.storePrograms(
          program({ _id: id(10), brand_id: A, countries_iso: ['TH'] }),
          program({ _id: id(11), brand_id: B, countries_iso: ['VN'] }),
          program({
            _id: id(12),
            brand_id: C,
            is_global: true,
            countries_iso: ['VN'],
          }),
          program({
            _id: id(13),
            brand_id: D,
            countries_iso: ['INTERNATIONAL'],
          }),
          program({ _id: id(14), brand_id: E, countries_iso: ['GLOBAL'] }),
          program({
            _id: id(15),
            brand_id: F,
            disabled: true,
            countries_iso: ['VN', 'TH'],
          }),
          program({ _id: id(16), brand_id: G, countries: 'Thailand' }),
          program({ _id: id(17), countries_iso: ['TH'] }),
        );

      it('reads the brands of programs open in the country (global, its ISO-2 code, INTERNATIONAL or GLOBAL), disabled or not, and no other market', async () => {
        await storeMarkets();

        const ids = await port().listBrandIdsWithProgramsInCountry('TH');

        expect(idSet(ids)).toEqual(idSet([A, C, D, E, F]));
      });

      it('reads a country name, or a code in any case with spaces, as the ISO-2 code', async () => {
        await storeMarkets();

        for (const country of ['Thailand', ' th ']) {
          const ids = await port().listBrandIdsWithProgramsInCountry(country);
          expect(idSet(ids)).toEqual(idSet([A, C, D, E, F]));
        }
      });

      it('throws for a blank country', async () => {
        await storeMarkets();

        await expect(
          port().listBrandIdsWithProgramsInCountry('TH'),
        ).resolves.toHaveLength(5);
        await expect(
          port().listBrandIdsWithProgramsInCountry('  '),
        ).rejects.toThrow();
      });

      it('throws when the store fails', async () => {
        await storeMarkets();

        await expect(
          port().listBrandIdsWithProgramsInCountry('TH'),
        ).resolves.toHaveLength(5);
        await expect(
          h.brokenPort().listBrandIdsWithProgramsInCountry('TH'),
        ).rejects.toThrow();
      });
    });

    describe('listBrandIdsWithProgramsInCountrySet', () => {
      const storeMarkets = () =>
        h.storePrograms(
          program({ _id: id(10), brand_id: A, countries_iso: ['TH'] }),
          program({ _id: id(11), brand_id: B, countries_iso: ['LA'] }),
          program({ _id: id(12), brand_id: C, countries_iso: ['VN'] }),
          program({ _id: id(13), brand_id: D, is_global: true }),
          program({
            _id: id(14),
            brand_id: E,
            countries_iso: ['INTERNATIONAL'],
          }),
          program({
            _id: id(15),
            brand_id: F,
            disabled: true,
            countries_iso: ['GLOBAL'],
          }),
        );

      it("reads the brands of programs open in any of the set's countries, disabled or not, and no other market", async () => {
        await storeMarkets();

        const ids = await port().listBrandIdsWithProgramsInCountrySet([
          'TH',
          'LA',
        ]);

        expect(idSet(ids)).toEqual(idSet([A, B, D, E, F]));
      });

      it('answers an empty list for an empty set', async () => {
        await storeMarkets();

        await expect(
          port().listBrandIdsWithProgramsInCountrySet([]),
        ).resolves.toEqual([]);
      });

      it('throws when the store fails', async () => {
        await storeMarkets();

        await expect(
          port().listBrandIdsWithProgramsInCountrySet(['VN']),
        ).resolves.toHaveLength(4);
        await expect(
          h.brokenPort().listBrandIdsWithProgramsInCountrySet(['VN']),
        ).rejects.toThrow();
      });
    });

    describe('listBrandPage', () => {
      const names = (rows: ReadonlyArray<Record<string, unknown>>) =>
        rows.map((row) => row.brand_name ?? null);

      it('lists brands stored with disabled: false only; a disabled brand and one stored without disabled are left out', async () => {
        await h.storeBrands(
          { _id: A, brand_name: 'Off', disabled: true },
          { _id: B, brand_name: 'Bare' },
          { _id: C, brand_name: 'On', disabled: false },
        );

        const result = await port().listBrandPage(page({}));

        expect(names(result.rows)).toEqual(['On']);
        expect(result.total).toBe(1);
      });

      it('orders by brand_name in binary order (a brand without a name first), then skips and limits, and counts every match', async () => {
        await h.storeBrands(
          { _id: A, brand_name: 'beta', disabled: false },
          { _id: B, brand_name: 'Zeta', disabled: false },
          { _id: C, disabled: false },
          { _id: D, brand_name: 'alpha', disabled: false },
          { _id: E, brand_name: 'Alpha', disabled: false },
        );

        const all = await port().listBrandPage(page({}));
        const second = await port().listBrandPage(page({ skip: 1, limit: 2 }));
        const last = await port().listBrandPage(page({ skip: 4, limit: 2 }));

        expect(names(all.rows)).toEqual([
          null,
          'Alpha',
          'Zeta',
          'alpha',
          'beta',
        ]);
        expect(names(second.rows)).toEqual(['Alpha', 'Zeta']);
        expect(second.total).toBe(5);
        expect(names(last.rows)).toEqual(['beta']);
        expect(last.total).toBe(5);
      });

      it('reads each row whole and as stored, with no defaults filled in', async () => {
        const full = {
          _id: A,
          brand_name: 'Full',
          brand_slug: 'full',
          disabled: false,
          is_global: true,
          default_country: 'Thailand',
          logo: 'logo',
          former_slugs: ['old-full'],
        };
        await h.storeBrands(full, {
          _id: B,
          brand_name: 'Lean',
          disabled: false,
        });

        const result = await port().listBrandPage(page({}));

        expect(result.rows).toEqual([
          full,
          { _id: B, brand_name: 'Lean', disabled: false },
        ]);
        expect(result.rows[1]).not.toHaveProperty('is_global');
        expect(result.rows[0]._id).toBeInstanceOf(Types.ObjectId);
        expectPlainRow(result.rows);
      });

      it('search: matches the text anywhere in the name, without case, trimmed, and as literal text', async () => {
        await h.storeBrands(
          { _id: A, brand_name: 'Klook Travel', disabled: false },
          { _id: B, brand_name: 'KLOOK', disabled: false },
          { _id: C, brand_name: 'Agoda', disabled: false },
          { _id: D, brand_name: 'a.b shop', disabled: false },
          { _id: E, brand_name: 'axb shop', disabled: false },
        );

        const klook = await port().listBrandPage(page({ search: ' klook ' }));
        const dotted = await port().listBrandPage(page({ search: 'a.b' }));

        expect(names(klook.rows)).toEqual(['KLOOK', 'Klook Travel']);
        expect(klook.total).toBe(2);
        expect(names(dotted.rows)).toEqual(['a.b shop']);
        expect(dotted.total).toBe(1);
      });

      it('isGlobal: true and false each match only brands stored with that value; a brand without is_global matches neither', async () => {
        await h.storeBrands(
          { _id: A, brand_name: 'Global', is_global: true, disabled: false },
          { _id: B, brand_name: 'Local', is_global: false, disabled: false },
          { _id: C, brand_name: 'Unset', disabled: false },
        );

        const global = await port().listBrandPage(page({ isGlobal: true }));
        const local = await port().listBrandPage(page({ isGlobal: false }));

        expect(names(global.rows)).toEqual(['Global']);
        expect(global.total).toBe(1);
        expect(names(local.rows)).toEqual(['Local']);
        expect(local.total).toBe(1);
      });

      it('ids: only lists just those brands, except lists every other brand, and an empty only list matches none', async () => {
        await h.storeBrands(
          { _id: A, brand_name: 'A', disabled: false },
          { _id: B, brand_name: 'B', disabled: false },
          { _id: C, brand_name: 'C', disabled: false },
        );

        const only = await port().listBrandPage(
          page({ ids: { only: [A, C, G] } }),
        );
        const except = await port().listBrandPage(
          page({ ids: { except: [A, G] } }),
        );
        const none = await port().listBrandPage(page({ ids: { only: [] } }));
        const all = await port().listBrandPage(page({ ids: { except: [] } }));

        expect(names(only.rows)).toEqual(['A', 'C']);
        expect(only.total).toBe(2);
        expect(names(except.rows)).toEqual(['B', 'C']);
        expect(except.total).toBe(2);
        expect(none).toEqual({ rows: [], total: 0 });
        expect(names(all.rows)).toEqual(['A', 'B', 'C']);
      });

      it('defaultCountry: only brands whose stored default_country equals it, compared after trimming', async () => {
        await h.storeBrands(
          {
            _id: A,
            brand_name: 'TH',
            default_country: 'Thailand',
            disabled: false,
          },
          {
            _id: B,
            brand_name: 'VN',
            default_country: 'Vietnam',
            disabled: false,
          },
          { _id: C, brand_name: 'None', disabled: false },
          {
            _id: D,
            brand_name: 'Lower',
            default_country: 'thailand',
            disabled: false,
          },
        );

        const exact = await port().listBrandPage(
          page({ defaultCountry: 'Thailand' }),
        );
        const padded = await port().listBrandPage(
          page({ defaultCountry: ' Thailand ' }),
        );

        expect(names(exact.rows)).toEqual(['TH']);
        expect(exact.total).toBe(1);
        expect(names(padded.rows)).toEqual(['TH']);
      });

      it('globalOrIds: global brands or brands with those ids; an empty list keeps the global brands only', async () => {
        await h.storeBrands(
          { _id: A, brand_name: 'Global', is_global: true, disabled: false },
          { _id: B, brand_name: 'Listed', is_global: false, disabled: false },
          { _id: C, brand_name: 'Other', is_global: false, disabled: false },
        );

        const listed = await port().listBrandPage(page({ globalOrIds: [B] }));
        const empty = await port().listBrandPage(page({ globalOrIds: [] }));

        expect(names(listed.rows)).toEqual(['Global', 'Listed']);
        expect(listed.total).toBe(2);
        expect(names(empty.rows)).toEqual(['Global']);
        expect(empty.total).toBe(1);
      });

      it('applies every narrowing given together', async () => {
        await h.storeBrands(
          { _id: A, brand_name: 'Shop One', is_global: true, disabled: false },
          { _id: B, brand_name: 'Shop Two', is_global: false, disabled: false },
          {
            _id: C,
            brand_name: 'Shop Three',
            is_global: false,
            disabled: false,
          },
          { _id: D, brand_name: 'Mall', is_global: false, disabled: false },
        );

        const result = await port().listBrandPage(
          page({
            search: 'shop',
            isGlobal: false,
            ids: { except: [C] },
            globalOrIds: [B, D],
          }),
        );

        expect(names(result.rows)).toEqual(['Shop Two']);
        expect(result.total).toBe(1);
      });

      it('throws when the store fails', async () => {
        await h.storeBrands({ _id: A, brand_name: 'On', disabled: false });

        await expect(port().listBrandPage(page({}))).resolves.toMatchObject({
          total: 1,
        });
        await expect(h.brokenPort().listBrandPage(page({}))).rejects.toThrow();
      });
    });

    describe('listBrandListVariants', () => {
      const thProgram = {
        _id: id(10),
        brand_id: A,
        offer_name: 'A TH',
        offer_name_display: 'A Thailand',
        countries: 'Thailand',
        currency: 'THB',
        commission_store: '5%',
        disabled: false,
        tracking_link: 'https://example.test/a-th',
        logo: 'logo',
        logo_circle: 'circle',
        banner: 'banner',
        extra_store: 'extra',
      };
      const storePrograms = () =>
        h.storePrograms(
          program({ ...thProgram, countries_iso: ['TH'], commissions: [] }),
          program({
            _id: id(11),
            brand_id: A,
            offer_name: 'A VN',
            disabled: true,
            countries_iso: ['VN'],
          }),
          program({
            _id: id(12),
            brand_id: B,
            offer_name: 'B global',
            is_global: true,
          }),
          program({
            _id: id(13),
            brand_id: C,
            offer_name: 'C TH',
            countries_iso: ['TH'],
          }),
        );

      it("reads those brands' programs, disabled or not, with the embedded fields only, as stored", async () => {
        await storePrograms();

        const rows = await port().listBrandListVariants([A, B, G]);

        expect(byId(rows)).toEqual([
          thProgram,
          { _id: id(11), brand_id: A, offer_name: 'A VN', disabled: true },
          { _id: id(12), brand_id: B, offer_name: 'B global' },
        ]);
        expectPlainRow(rows);
      });

      it('with a country, only the programs open in it; a blank country narrows nothing', async () => {
        await storePrograms();

        const th = await port().listBrandListVariants([A, B], 'TH');
        const blank = await port().listBrandListVariants([A, B], ' ');

        expect(idSet(th.map((row) => row._id))).toEqual(
          idSet([id(10), id(12)]),
        );
        expect(idSet(blank.map((row) => row._id))).toEqual(
          idSet([id(10), id(11), id(12)]),
        );
      });

      it('reads no program for an empty id list', async () => {
        await storePrograms();

        await expect(port().listBrandListVariants([])).resolves.toEqual([]);
      });

      it('throws when the store fails', async () => {
        await storePrograms();

        await expect(port().listBrandListVariants([C])).resolves.toHaveLength(
          1,
        );
        await expect(
          h.brokenPort().listBrandListVariants([C]),
        ).rejects.toThrow();
      });
    });
  });
}
