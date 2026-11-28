import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { OfferSearchCatalogueReadPort } from './offer-search-catalogue-read.port';

/**
 * The contract every `OfferSearchCatalogueReadPort` adapter keeps (#6463).
 * The MongoDB adapter runs it now; a later store runs the same suite.
 *
 * Each condition of a read is named by a row that matches every other
 * condition and differs in that one alone: a switched-off rule, a rule that
 * never named `is_active`, a disabled brand, a brand nobody asked for. A read
 * that is a list returns every row, never a page. A store failure is a thrown
 * error, never an empty list.
 */

export interface OfferSearchCatalogueReadContractHarness {
  port(): OfferSearchCatalogueReadPort;
  reset(): Promise<void>;
  insertBlacklist(docs: Record<string, unknown>[]): Promise<void>;
  insertBoostRules(docs: Record<string, unknown>[]): Promise<void>;
  insertFeaturedTerms(docs: Record<string, unknown>[]): Promise<void>;
  insertBrands(docs: Record<string, unknown>[]): Promise<void>;
  /** 24-hex id, zero-padded, so numeric order and byte order agree. */
  idAt(n: number): string;
  brokenPort(): OfferSearchCatalogueReadPort;
}

/** More rows than any page size a careless adapter might add. */
const MANY = 150;

export function describeOfferSearchCatalogueReadPortContract(
  name: string,
  harness: () => OfferSearchCatalogueReadContractHarness,
): void {
  describe(`OfferSearchCatalogueReadPort contract: ${name}`, () => {
    let h: OfferSearchCatalogueReadContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const blacklistOf = async (port: OfferSearchCatalogueReadPort) =>
      (await port.findSearchRankingRules()).blacklist;
    const boostsOf = async (port: OfferSearchCatalogueReadPort) =>
      (await port.findSearchRankingRules()).boosts;
    const termsOf = (rows: readonly Record<string, unknown>[]) =>
      rows.map((row) => row.term);

    describe('findBlacklist', () => {
      it('is an empty list, not an error, when no term is blacklisted', async () => {
        await expect(blacklistOf(h.port())).resolves.toEqual([]);
      });

      it('returns every stored field of every term, with string ids and real dates', async () => {
        const stored = [
          {
            _id: h.idAt(1),
            term: 'banned',
            reason: 'counterfeit',
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
            updatedAt: new Date('2026-02-01T00:00:00.000Z'),
          },
          { _id: h.idAt(2), term: 'also banned' },
        ];
        await h.insertBlacklist(stored);

        const rows = await blacklistOf(h.port());

        assertPlainPortRows(rows);
        expect([...rows].sort(byId)).toEqual(stored);
      });

      it('returns every row, not a page', async () => {
        await h.insertBlacklist(
          Array.from({ length: MANY }, (_, index) => ({
            _id: h.idAt(index + 1),
            term: `term ${index}`,
          })),
        );

        expect(await blacklistOf(h.port())).toHaveLength(MANY);
      });

      it('throws when the store fails', async () => {
        await expect(h.brokenPort().findSearchRankingRules()).rejects.toThrow();
      });
    });

    describe('findActiveBoostRules', () => {
      const rule = (n: number, extra: Record<string, unknown> = {}) => ({
        _id: h.idAt(n),
        offer_id: `offer-${n}`,
        treatment: 'boost',
        keywords: ['shoes'],
        boost_weight: 1,
        is_active: true,
        ...extra,
      });

      it('is an empty list, not an error, when no rule is stored', async () => {
        await expect(boostsOf(h.port())).resolves.toEqual([]);
      });

      it('keeps the rules that are on, and the legacy ones that never named is_active, and drops a switched-off rule', async () => {
        const legacy: Record<string, unknown> = {
          _id: h.idAt(2),
          offer_id: 'offer-2',
        };
        await h.insertBoostRules([
          rule(1),
          legacy,
          rule(3, { is_active: false }),
        ]);

        const rows = await boostsOf(h.port());

        assertPlainPortRows(rows);
        expect(rows.map((row) => row.offer_id).sort()).toEqual([
          'offer-1',
          'offer-2',
        ]);
      });

      it('returns every stored field of a rule, with string ids and real dates', async () => {
        const stored = rule(1, {
          treatment: 'pin',
          keywords: ['shoes', 'boots'],
          weight: 4,
          reason: 'launch',
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          updatedAt: new Date('2026-02-01T00:00:00.000Z'),
        });
        await h.insertBoostRules([stored]);

        const rows = await boostsOf(h.port());

        assertPlainPortRows(rows);
        expect(rows).toEqual([stored]);
      });

      it('returns every active rule, not a page', async () => {
        await h.insertBoostRules(
          Array.from({ length: MANY }, (_, index) => rule(index + 1)),
        );

        expect(await boostsOf(h.port())).toHaveLength(MANY);
      });

      it('throws when the store fails', async () => {
        await expect(h.brokenPort().findSearchRankingRules()).rejects.toThrow();
      });
    });

    describe('findActiveFeaturedTerms', () => {
      const featured = (
        n: number,
        sortOrder: number | undefined,
        extra: Record<string, unknown> = {},
      ) => ({
        _id: h.idAt(n),
        term: `term ${n}`,
        ...(sortOrder === undefined ? {} : { sort_order: sortOrder }),
        is_active: true,
        ...extra,
      });

      it('is an empty list, not an error, when no term is stored', async () => {
        await expect(h.port().findActiveFeaturedTerms()).resolves.toEqual([]);
      });

      it('lists the terms by sort_order ascending, whatever order they were stored in', async () => {
        await h.insertFeaturedTerms([
          featured(1, 30),
          featured(2, 10),
          featured(3, 20),
        ]);

        const rows = await h.port().findActiveFeaturedTerms();

        assertPlainPortRows(rows);
        expect(termsOf(rows)).toEqual(['term 2', 'term 3', 'term 1']);
      });

      it('keeps the terms that are on, and the legacy ones that never named is_active, and drops a switched-off term', async () => {
        const legacy: Record<string, unknown> = {
          _id: h.idAt(2),
          term: 'legacy',
          sort_order: 2,
        };
        await h.insertFeaturedTerms([
          featured(1, 1),
          legacy,
          featured(3, 3, { is_active: false }),
        ]);

        expect(termsOf(await h.port().findActiveFeaturedTerms())).toEqual([
          'term 1',
          'legacy',
        ]);
      });

      it('returns every stored field of a term, with string ids and real dates', async () => {
        const stored = featured(1, 5, {
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          updatedAt: new Date('2026-02-01T00:00:00.000Z'),
        });
        await h.insertFeaturedTerms([stored]);

        const rows = await h.port().findActiveFeaturedTerms();

        assertPlainPortRows(rows);
        expect(rows).toEqual([stored]);
      });

      it('returns every active term, not a page', async () => {
        await h.insertFeaturedTerms(
          Array.from({ length: MANY }, (_, index) =>
            featured(index + 1, index),
          ),
        );

        const rows = await h.port().findActiveFeaturedTerms();

        expect(rows).toHaveLength(MANY);
        expect(rows.map((row) => row.sort_order)).toEqual(
          Array.from({ length: MANY }, (_, index) => index),
        );
      });

      it('throws when the store fails', async () => {
        await expect(
          h.brokenPort().findActiveFeaturedTerms(),
        ).rejects.toThrow();
      });
    });

    describe('findSearchRankingRules featured terms', () => {
      it('lists the same terms, in the same order, as findActiveFeaturedTerms', async () => {
        await h.insertFeaturedTerms([
          { _id: h.idAt(1), term: 'third', sort_order: 3, is_active: true },
          { _id: h.idAt(2), term: 'first', sort_order: 1 },
          { _id: h.idAt(3), term: 'off', sort_order: 2, is_active: false },
          { _id: h.idAt(4), term: 'second', sort_order: 2, is_active: true },
        ]);

        const { featured } = await h.port().findSearchRankingRules();

        assertPlainPortRows(featured);
        expect(featured).toEqual(await h.port().findActiveFeaturedTerms());
        expect(termsOf(featured)).toHaveLength(3);
        expect(termsOf(featured)[0]).toBe('first');
        expect(termsOf(featured)[2]).toBe('third');
      });
    });

    describe('findMarketDedupeBrands', () => {
      const brand = (n: number, extra: Record<string, unknown> = {}) => ({
        _id: h.idAt(n),
        brand_name: `Brand ${n}`,
        brand_slug: `brand-${n}`,
        main_links: [{ url: `https://brand-${n}.example`, region: 'TH' }],
        program_orders: [{ country: 'TH', order: 1 }],
        logo: `https://cdn.example/${n}.png`,
        ...extra,
      });

      it('is an empty list for no ids', async () => {
        await h.insertBrands([brand(1)]);

        await expect(h.port().findMarketDedupeBrands([])).resolves.toEqual([]);
      });

      it('returns the asked brands with the three dedupe fields and the id, and nothing else', async () => {
        await h.insertBrands([brand(1), brand(2)]);

        const rows = await h
          .port()
          .findMarketDedupeBrands([h.idAt(1), h.idAt(2)]);

        assertPlainPortRows(rows);
        expect([...rows].sort(byId)).toEqual([
          {
            _id: h.idAt(1),
            brand_name: 'Brand 1',
            main_links: [{ url: 'https://brand-1.example', region: 'TH' }],
            program_orders: [{ country: 'TH', order: 1 }],
          },
          {
            _id: h.idAt(2),
            brand_name: 'Brand 2',
            main_links: [{ url: 'https://brand-2.example', region: 'TH' }],
            program_orders: [{ country: 'TH', order: 1 }],
          },
        ]);
      });

      it('leaves out a brand nobody asked for', async () => {
        await h.insertBrands([brand(1), brand(2), brand(3)]);

        const rows = await h
          .port()
          .findMarketDedupeBrands([h.idAt(1), h.idAt(3)]);

        expect(rows.map((row) => row._id).sort()).toEqual([
          h.idAt(1),
          h.idAt(3),
        ]);
      });

      it('leaves out a disabled brand, and keeps a brand that is explicitly enabled or never named disabled', async () => {
        await h.insertBrands([
          brand(1, { disabled: true }),
          brand(2, { disabled: false }),
          brand(3),
        ]);

        const rows = await h
          .port()
          .findMarketDedupeBrands([h.idAt(1), h.idAt(2), h.idAt(3)]);

        expect(rows.map((row) => row._id).sort()).toEqual([
          h.idAt(2),
          h.idAt(3),
        ]);
      });

      it('answers nothing for an id that names no brand', async () => {
        await h.insertBrands([brand(1)]);

        await expect(
          h.port().findMarketDedupeBrands([h.idAt(9)]),
        ).resolves.toEqual([]);
      });

      it('returns every asked brand, not a page', async () => {
        const docs = Array.from({ length: MANY }, (_, index) =>
          brand(index + 1),
        );
        await h.insertBrands(docs);

        const rows = await h
          .port()
          .findMarketDedupeBrands(docs.map((doc) => doc._id));

        expect(rows).toHaveLength(MANY);
      });

      it('throws when the store fails', async () => {
        await expect(
          h.brokenPort().findMarketDedupeBrands([h.idAt(1)]),
        ).rejects.toThrow();
      });
    });
  });
}

function byId(
  left: Record<string, unknown>,
  right: Record<string, unknown>,
): number {
  return String(left._id).localeCompare(String(right._id));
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
