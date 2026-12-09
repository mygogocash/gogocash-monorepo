import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  BrandCategoryListPort,
  BrandCategoryListRow,
} from './brand-category-list.port';

/**
 * The contract every `BrandCategoryListPort` adapter keeps (#6464 Part 2).
 * The MongoDB adapter runs it on a real replica set and over the in-memory
 * fake; a later store runs the same suite.
 *
 * Each branch of the lifecycle rule has a row that matches only through it,
 * and each excluded lifecycle has a decoy stored before the rows that match.
 * A store failure, and a read past its time bound, are thrown errors, never
 * an empty list.
 */

export interface BrandCategoryListContractHarness {
  port(): BrandCategoryListPort;
  reset(): Promise<void>;
  /** Stores categories outside the port, as given (a 24-hex `_id` as an id). */
  insertCategories(docs: Record<string, unknown>[]): Promise<void>;
  /** 24-hex id, zero-padded, so numeric order and byte order agree. */
  idAt(n: number): string;
  /** A port over a store whose every read fails. */
  brokenPort(): BrandCategoryListPort;
  /**
   * A port over a store of listed categories whose read takes about seven
   * seconds, past the five second bound.
   */
  pastBoundPort(): BrandCategoryListPort;
  /**
   * A port over a store of three listed categories, named "Within 0" to
   * "Within 2", whose read takes about three seconds, inside the bound.
   */
  withinBoundPort(): BrandCategoryListPort;
  /** True for the store's own "the read ran past its time bound" error. */
  isTimeLimitError(error: unknown): boolean;
  /** False when the typed column rejects non-string names at write time (e.g. Postgres `text`). */
  readonly supportsNonStringName?: boolean;
}

export function describeBrandCategoryListPortContract(
  name: string,
  harness: () => BrandCategoryListContractHarness,
): void {
  describe(`BrandCategoryListPort contract: ${name}`, () => {
    let h: BrandCategoryListContractHarness;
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

    const namesOf = (rows: readonly BrandCategoryListRow[]) =>
      rows.map((row) => String(row.name)).sort();

    /** A row as text: its id's 24-hex and every other field as read. */
    const asText = (row: BrandCategoryListRow) => ({
      ...row,
      _id: String(row._id),
    });

    it('lists the active categories and the legacy ones that name no lifecycle, and no retired, purging or null-lifecycle one', async () => {
      await h.insertCategories([
        // The decoys come first, so a read that takes the first rows fails.
        category(1, 'Retired', { lifecycle_status: 'retired' }),
        category(2, 'Purging', { lifecycle_status: 'purging' }),
        // A lifecycle stored as null is a field that exists: not legacy.
        category(3, 'Null lifecycle', { lifecycle_status: null }),
        category(4, 'Active'),
        // A legacy row: it predates the lifecycle field, so it reads as
        // listed.
        { _id: h.idAt(5), name: 'Legacy' },
      ]);

      const rows = await h.port().findListedCategories();

      expectPlainRow(rows);
      expect(namesOf(rows)).toEqual(['Active', 'Legacy']);
    });

    it('answers the id and the name only, as stored: no other field, and the name untrimmed', async () => {
      await h.insertCategories([
        category(1, '  Padded Food  ', {
          name_normalized: 'padded food',
          icon_key: 'food',
          revision: 3,
          sort_order: 2,
          image: 'https://cdn.example/food.png',
          banner: 'https://cdn.example/food-banner.png',
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          updatedAt: new Date('2026-02-01T00:00:00.000Z'),
        }),
      ]);

      const rows = await h.port().findListedCategories();

      expectPlainRow(rows);
      expect(rows.map(asText)).toEqual([
        { _id: '000000000000000000000001', name: '  Padded Food  ' },
      ]);
    });

    it('keeps a listed category with no name or a non-text name, as stored', async () => {
      const includeNonString = h.supportsNonStringName !== false;
      await h.insertCategories(
        includeNonString
          ? [
              { _id: h.idAt(1), lifecycle_status: 'active' },
              category(2, 42 as unknown as string),
            ]
          : [{ _id: h.idAt(1), lifecycle_status: 'active' }],
      );

      const rows = await h.port().findListedCategories();

      expectPlainRow(rows);
      expect(
        rows.map(asText).sort((a, b) => a._id.localeCompare(b._id)),
      ).toEqual(
        includeNonString
          ? [
              { _id: '000000000000000000000001' },
              { _id: '000000000000000000000002', name: 42 },
            ]
          : [{ _id: '000000000000000000000001' }],
      );
    });

    it('answers every listed category, with no limit', async () => {
      await h.insertCategories(
        Array.from({ length: 25 }, (_, index) =>
          category(index + 1, `Category ${index + 1}`),
        ),
      );

      const rows = await h.port().findListedCategories();

      expect(rows).toHaveLength(25);
      expect(new Set(rows.map((row) => String(row._id))).size).toBe(25);
    });

    it('answers an empty list when no category is listed', async () => {
      await h.insertCategories([
        category(1, 'Retired', { lifecycle_status: 'retired' }),
      ]);

      await expect(h.port().findListedCategories()).resolves.toEqual([]);
    });

    it('throws when the category store cannot be read', async () => {
      await expect(h.brokenPort().findListedCategories()).rejects.toThrow();
    });

    it('throws when the read runs past its five second bound', async () => {
      const [read] = await Promise.allSettled([
        h.pastBoundPort().findListedCategories(),
      ]);

      expect(read.status).toBe('rejected');
      if (read.status === 'rejected') {
        expect(h.isTimeLimitError(read.reason)).toBe(true);
      }
    });

    it('answers in full when the read ends inside its five second bound', async () => {
      const rows = await h.withinBoundPort().findListedCategories();

      expect(namesOf(rows)).toEqual(['Within 0', 'Within 1', 'Within 2']);
    });
  });
}
