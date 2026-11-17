import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { OfferCategoryReadPort } from './offer-category-read.port';

/**
 * The contract every `OfferCategoryReadPort` adapter keeps (#6463 Part 9).
 * The MongoDB adapter runs it now; a later store runs the same suite.
 *
 * Each condition of a read is named by a row that matches every other
 * condition and differs in that one alone, and both branches of the
 * lifecycle rule have a row that matches only through them. A store failure,
 * and a summary read past its time bound, are thrown errors, never an empty
 * list.
 */

export interface OfferCategoryReadContractHarness {
  port(): OfferCategoryReadPort;
  reset(): Promise<void>;
  insertCategories(docs: Record<string, unknown>[]): Promise<void>;
  /** 24-hex id, zero-padded, so numeric order and byte order agree. */
  idAt(n: number): string;
  brokenPort(): OfferCategoryReadPort;
  /**
   * A port over a store whose reads each take longer than the summary read's
   * time bound, and holds at least three active rows named "Slow Same" (each
   * longer than the by-name read's two seconds together). Optional: a store
   * that cannot be slowed (an in-memory fake) leaves it out, and the
   * time-bound tests do not run.
   */
  slowPort?(): OfferCategoryReadPort;
  isTimeLimitError?(error: unknown): boolean;
}

export function describeOfferCategoryReadPortContract(
  name: string,
  harness: () => OfferCategoryReadContractHarness,
): void {
  describe(`OfferCategoryReadPort contract: ${name}`, () => {
    let h: OfferCategoryReadContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const category = (
      n: number,
      categoryName: string,
      extra: Record<string, unknown> = {},
    ) => ({
      _id: h.idAt(n),
      name: categoryName,
      lifecycle_status: 'active',
      ...extra,
    });

    const namesOf = (rows: readonly Record<string, unknown>[]) =>
      rows.map((row) => row.name).sort();

    it('lists the active categories and the legacy ones that name no lifecycle, and no retired or purging one', async () => {
      const active = category(1, 'Active', { lifecycle_status: 'active' });
      // A legacy row: it predates the lifecycle field, so it reads as active.
      const legacy: Record<string, unknown> = {
        _id: h.idAt(2),
        name: 'Legacy',
      };
      await h.insertCategories([
        active,
        legacy,
        category(3, 'Retired', { lifecycle_status: 'retired' }),
        category(4, 'Purging', { lifecycle_status: 'purging' }),
      ]);

      const rows = await h.port().findActive('');
      assertPlainPortRows(rows);
      expect(namesOf(rows)).toEqual(['Active', 'Legacy']);
    });

    it('returns every stored field of a category, with string ids and real dates', async () => {
      const stored = {
        _id: h.idAt(1),
        name: 'Food',
        name_normalized: 'food',
        icon_key: 'food',
        lifecycle_status: 'active',
        revision: 3,
        sort_order: 2,
        image: 'https://cdn.example/food.png',
        image_asset: {
          provider: 'r2',
          ownership: 'command-owned',
          url: 'https://cdn.example/food.png',
          bucket: 'private-bucket',
          object_key: 'private/object/key',
          sha256: 'abc123',
        },
        banner: 'https://cdn.example/food-banner.png',
        banner_asset: {
          provider: 'legacy-unverified',
          ownership: 'legacy-unverified',
          url: 'https://cdn.example/food-banner.png',
        },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-02-01T00:00:00.000Z'),
      };
      await h.insertCategories([stored]);

      const rows = await h.port().findActive('');
      assertPlainPortRows(rows);
      expect(rows).toEqual([stored]);
    });

    it('keeps the categories whose name contains the search, ignoring case, and drops the rest and a retired namesake', async () => {
      await h.insertCategories([
        category(1, 'Food'),
        category(2, 'Fast food'),
        category(3, 'Fashion'),
        // Matches the name and misses the lifecycle: the retired decoy.
        category(4, 'Seafood', { lifecycle_status: 'retired' }),
      ]);

      expect(namesOf(await h.port().findActive('FOOD'))).toEqual([
        'Fast food',
        'Food',
      ]);
      expect(namesOf(await h.port().findActive('fash'))).toEqual(['Fashion']);
    });

    it('reads the search as plain text and never as a pattern', async () => {
      await h.insertCategories([
        category(1, 'Health+Beauty'),
        // `health+` read as a pattern matches this one too.
        category(2, 'Healthhh'),
        category(3, 'a.c'),
        // `a.c` read as a pattern matches this one too.
        category(4, 'abc'),
      ]);

      expect(namesOf(await h.port().findActive('health+'))).toEqual([
        'Health+Beauty',
      ]);
      expect(namesOf(await h.port().findActive('a.c'))).toEqual(['a.c']);
    });

    it('never trims the search', async () => {
      await h.insertCategories([category(1, 'Food'), category(2, 'Fast food')]);

      // A leading space is part of the search: only "Fast food" holds it.
      expect(namesOf(await h.port().findActive(' food'))).toEqual([
        'Fast food',
      ]);
      // A trailing space too: no name holds "food ".
      expect(await h.port().findActive('food ')).toEqual([]);
    });

    it('answers every active category for an empty search, with no limit', async () => {
      const many = Array.from({ length: 30 }, (_, index) =>
        category(index + 1, `Category ${String(index).padStart(2, '0')}`),
      );
      await h.insertCategories([
        ...many,
        category(99, 'Category retired', { lifecycle_status: 'retired' }),
      ]);

      const rows = await h.port().findActive('');
      expect(rows).toHaveLength(30);
      expect(namesOf(rows)).toEqual(many.map((row) => row.name).sort());
    });

    it('answers an empty list when no category matches', async () => {
      await h.insertCategories([category(1, 'Food')]);

      expect(await h.port().findActive('zzz')).toEqual([]);
      expect(await h.port().findActiveForSummary('zzz')).toEqual([]);
    });

    it('reads the summary rows for the same categories as the list, for the same search', async () => {
      await h.insertCategories([
        category(1, 'Food'),
        { _id: h.idAt(2), name: 'Fast food' },
        category(3, 'Fashion'),
        category(4, 'Seafood', { lifecycle_status: 'retired' }),
        category(5, 'Old food', { lifecycle_status: 'purging' }),
      ]);

      for (const search of ['', 'food', 'FOOD', ' food', 'fash+', 'zzz']) {
        const list = await h.port().findActive(search);
        const summary = await h.port().findActiveForSummary(search);
        expect(summary.map((row) => row._id).sort()).toEqual(
          list.map((row) => row._id).sort(),
        );
      }
      expect(namesOf(await h.port().findActiveForSummary('food'))).toEqual([
        'Fast food',
        'Food',
      ]);
    });

    it('reads only the id, the name, the sort order and the creation date for the summary', async () => {
      await h.insertCategories([
        category(1, 'Food', {
          name_normalized: 'food',
          icon_key: 'food',
          revision: 3,
          sort_order: 2,
          image: 'https://cdn.example/food.png',
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          updatedAt: new Date('2026-02-01T00:00:00.000Z'),
        }),
      ]);

      const rows = await h.port().findActiveForSummary('');
      assertPlainPortRows(rows);
      expect(rows).toEqual([
        {
          _id: h.idAt(1),
          name: 'Food',
          sort_order: 2,
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
        },
      ]);
    });

    describe('findActiveByName (the terms category the shop page follows, #6463 Part 10)', () => {
      const idsOf = (rows: readonly Record<string, unknown>[]) =>
        rows.map((row) => row._id as string).sort();

      it('finds the shown categories whose whole trimmed name is the name, ignoring case, and no other', async () => {
        await h.insertCategories([
          category(1, 'Fashion'),
          category(2, ' FASHION '),
          category(3, 'fashion'),
          // A legacy row: it predates the lifecycle field, so it reads as active.
          { _id: h.idAt(4), name: 'FashIon' },
          // Each decoy has the name and differs in one condition: the
          // lifecycle, or the whole name.
          category(5, 'FASHION', { lifecycle_status: 'retired' }),
          category(6, 'fashion  ', { lifecycle_status: 'purging' }),
          category(7, 'Fashion Week'),
          category(8, 'Sea fashion'),
          category(9, 'Fashionista'),
          category(10, 'Footwear'),
        ]);

        for (const name of ['fashion', 'Fashion', '  FASHION ']) {
          const rows = await h.port().findActiveByName(name);
          assertPlainPortRows(rows);
          expect(idsOf(rows)).toEqual([1, 2, 3, 4].map((n) => h.idAt(n)));
        }
      });

      it('reads the name as plain text and never as a pattern', async () => {
        await h.insertCategories([
          category(1, 'Health+Beauty'),
          // `Health+Beauty` read as a pattern matches these two, not row 1.
          category(2, 'HealthhBeauty'),
          category(3, 'HealthBeauty'),
          category(4, 'a.c'),
          // `a.c` read as a pattern matches these two as well as row 4.
          category(5, 'abc'),
          category(6, 'axc'),
        ]);

        expect(
          idsOf(await h.port().findActiveByName(' Health+Beauty ')),
        ).toEqual([h.idAt(1)]);
        expect(idsOf(await h.port().findActiveByName('a.c'))).toEqual([
          h.idAt(4),
        ]);
      });

      it('returns the id, the name, the sort order and the creation date, and no other field', async () => {
        await h.insertCategories([
          category(1, 'Food', {
            name_normalized: 'food',
            icon_key: 'food',
            revision: 3,
            sort_order: 2,
            image: 'https://cdn.example/food.png',
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
            updatedAt: new Date('2026-02-01T00:00:00.000Z'),
          }),
        ]);

        const rows = await h.port().findActiveByName('food');
        assertPlainPortRows(rows);
        expect(rows).toEqual([
          {
            _id: h.idAt(1),
            name: 'Food',
            sort_order: 2,
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
          },
        ]);
      });

      it('answers an empty list when no shown category has the name', async () => {
        await h.insertCategories([
          category(1, 'Food'),
          category(2, 'Seafood', { lifecycle_status: 'retired' }),
        ]);

        expect(await h.port().findActiveByName('Travel')).toEqual([]);
        expect(await h.port().findActiveByName('seafood')).toEqual([]);
      });
    });

    it('throws when the category store cannot be read', async () => {
      await expect(h.brokenPort().findActive('')).rejects.toThrow();
      await expect(h.brokenPort().findActive('food')).rejects.toThrow();
      await expect(h.brokenPort().findActiveForSummary('')).rejects.toThrow();
      await expect(h.brokenPort().findActiveByName('food')).rejects.toThrow();
    });

    it('throws when a read by name passes its two second bound', async () => {
      if (!h.slowPort || !h.isTimeLimitError) return;
      // The slow store holds at least three rows named "Slow Same".
      const [byName] = await Promise.allSettled([
        h.slowPort().findActiveByName('slow same'),
      ]);
      expect(byName.status).toBe('rejected');
      if (byName.status === 'rejected') {
        expect(h.isTimeLimitError(byName.reason)).toBe(true);
      }
    });

    it('throws when a summary read passes its time bound, and bounds no list read', async () => {
      if (!h.slowPort || !h.isTimeLimitError) return;
      const slow = h.slowPort();
      const [summary, list] = await Promise.allSettled([
        slow.findActiveForSummary(''),
        slow.findActive(''),
      ]);
      expect(summary.status).toBe('rejected');
      if (summary.status === 'rejected') {
        expect(h.isTimeLimitError(summary.reason)).toBe(true);
      }
      // The list read has no time bound: the slow store answers it in full.
      expect(list.status).toBe('fulfilled');
    });
  });
}

function assertPlainPortRows(rows: readonly Record<string, unknown>[]): void {
  expect(Array.isArray(rows)).toBe(true);
  for (const row of rows) {
    expectPlainRow(row);
    expect(bsonPaths(row)).toEqual([]);
    expect(typeof row._id).toBe('string');
  }
}

function bsonPaths(value: unknown, path = '$'): string[] {
  if (value === null || typeof value !== 'object') return [];
  if (value instanceof Date) return [];
  if ('_bsontype' in value) return [path];
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => bsonPaths(item, `${path}[${index}]`));
  }
  return Object.entries(value).flatMap(([key, item]) =>
    bsonPaths(item, `${path}.${key}`),
  );
}
