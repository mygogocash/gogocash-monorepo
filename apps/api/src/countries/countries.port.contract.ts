import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import type { CountriesPort, CountryRow } from './countries.port';

/**
 * The contract every `CountriesPort` adapter keeps (#6395 Part 3). The
 * MongoDB adapter runs it now; the Postgres adapter runs the same suite, so
 * the two cannot drift.
 */
export interface CountriesContractHarness {
  /** A port over the registry the suite empties before each test. */
  port(): CountriesPort;
  /** Empties the registry. */
  reset(): Promise<void>;
  /**
   * Every stored row, read outside the port, without store-only fields (for
   * MongoDB, `_id` and `__v`).
   */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): CountriesPort;
  /** Empties the admin regions and stores these, outside the port. */
  resetRegions(
    regions: ReadonlyArray<{
      slug: string;
      label: string;
      countryCodes: string[];
    }>,
  ): Promise<void>;
  /**
   * Every stored admin region, read outside the port: its slug, label and
   * country codes only (no store-only fields, no timestamps).
   */
  storedRegions(): Promise<
    Array<{ slug: string; label: string; countryCodes: string[] }>
  >;
}

const T0 = new Date('2026-11-01T01:02:03.004Z');
const T1 = new Date('2026-11-02T05:06:07.008Z');

function country(
  iso2: string,
  overrides: Partial<CountryRow> = {},
): CountryRow {
  return {
    iso2,
    name: `Country ${iso2}`,
    timezone: 'Asia/Bangkok',
    locale_ids: ['en', 'th'],
    payout_rails: ['bank', 'crypto'],
    fee_lane: 'THB',
    updated_at: T0,
    updated_by: 'admin-1',
    ...overrides,
  };
}

export function describeCountriesPortContract(
  name: string,
  harness: () => CountriesContractHarness,
): void {
  describe(`CountriesPort contract: ${name}`, () => {
    let h: CountriesContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('lists nothing from an empty registry', async () => {
      const rows = await h.port().listByIso2();
      expectPlainRow(rows);
      expect(rows).toEqual([]);
    });

    it('lists every row sorted by iso2 from A to Z, whatever order they were added in', async () => {
      const port = h.port();
      for (const iso2 of ['VN', 'AD', 'TH', 'LA']) {
        expect(await port.insert(country(iso2))).toBe('inserted');
      }
      const rows = await port.listByIso2();
      expectPlainRow(rows);
      expect(rows.map((row) => row.iso2)).toEqual(['AD', 'LA', 'TH', 'VN']);
      expect(rows[2]).toEqual(expect.objectContaining(country('TH')));
      expect(rows[2].updated_at).toBeInstanceOf(Date);
    });

    it('finds a row by its exact code, and null for a code it does not hold', async () => {
      const port = h.port();
      await port.insert(country('TH', { name: 'Thailand' }));
      const found = await port.findByIso2('TH');
      expectPlainRow(found);
      expect(found).toEqual(
        expect.objectContaining(country('TH', { name: 'Thailand' })),
      );
      await expect(port.findByIso2('VN')).resolves.toBeNull();
      // The service upper-cases a code before it asks; the store does not.
      await expect(port.findByIso2('th')).resolves.toBeNull();
    });

    it('adds the whole row, and a second row with the same code is a duplicate that changes nothing', async () => {
      const port = h.port();
      await expect(port.insert(country('TH'))).resolves.toBe('inserted');
      await expect(
        port.insert(
          country('TH', {
            name: 'Thailand again',
            updated_at: T1,
            updated_by: 'admin-2',
          }),
        ),
      ).resolves.toBe('duplicate');
      expect(await h.stored()).toEqual([country('TH')]);
    });

    it('seeds the absent rows and leaves a stored row as it is, its time and author included', async () => {
      const port = h.port();
      const renamed = country('TH', { name: 'Thailand (renamed)' });
      await port.insert(renamed);
      const seed = [
        country('TH', { updated_at: T1, updated_by: 'seed:countries' }),
        country('VN', { updated_at: T1, updated_by: 'seed:countries' }),
        country('AD', { updated_at: T1, updated_by: 'seed:countries' }),
      ];
      await port.insertMissing(seed);
      const stored = await h.stored();
      expect(
        [...stored].sort((a, b) =>
          String(a.iso2).localeCompare(String(b.iso2)),
        ),
      ).toEqual([seed[2], renamed, seed[1]]);
    });

    it('seeds nothing new the second time', async () => {
      const port = h.port();
      const seed = [country('TH'), country('VN')];
      await port.insertMissing(seed);
      await port.insertMissing(
        seed.map((row) => ({ ...row, updated_at: T1, name: 'changed' })),
      );
      const stored = await h.stored();
      expect(stored).toHaveLength(2);
      expect(stored).toEqual(expect.arrayContaining(seed));
    });

    it('adds a code to the named region after the codes already there, and only once', async () => {
      await h.resetRegions([
        { slug: 'sea', label: 'Southeast Asia', countryCodes: ['TH', 'VN'] },
        { slug: 'other', label: 'Other', countryCodes: ['US'] },
      ]);
      const port = h.port();
      await port.addCountryToRegion('sea', 'BN');
      await port.addCountryToRegion('sea', 'BN');
      await port.addCountryToRegion('sea', 'TH');
      expect(await h.storedRegions()).toEqual(
        expect.arrayContaining([
          {
            slug: 'sea',
            label: 'Southeast Asia',
            countryCodes: ['TH', 'VN', 'BN'],
          },
        ]),
      );
    });

    it('changes only the region with that slug', async () => {
      await h.resetRegions([
        { slug: 'sea', label: 'Southeast Asia', countryCodes: ['TH'] },
        { slug: 'other', label: 'Other', countryCodes: ['US'] },
      ]);
      await h.port().addCountryToRegion('sea', 'BN');
      const regions = await h.storedRegions();
      expect(regions).toHaveLength(2);
      expect(regions).toEqual(
        expect.arrayContaining([
          { slug: 'other', label: 'Other', countryCodes: ['US'] },
        ]),
      );
    });

    it('answers quietly and creates nothing for a region it does not hold', async () => {
      await h.resetRegions([
        { slug: 'sea', label: 'Southeast Asia', countryCodes: ['TH'] },
      ]);
      await expect(
        h.port().addCountryToRegion('nowhere', 'BN'),
      ).resolves.toBeUndefined();
      expect(await h.storedRegions()).toEqual([
        { slug: 'sea', label: 'Southeast Asia', countryCodes: ['TH'] },
      ]);
    });

    it('throws from every method when the database fails, never an empty answer or a duplicate', async () => {
      const port = h.brokenPort();
      await expect(port.listByIso2()).rejects.toThrow();
      await expect(port.findByIso2('TH')).rejects.toThrow();
      await expect(port.insert(country('TH'))).rejects.toThrow();
      await expect(port.insertMissing([country('TH')])).rejects.toThrow();
      await expect(port.addCountryToRegion('sea', 'BN')).rejects.toThrow();
    });
  });
}
