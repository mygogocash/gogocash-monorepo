import { Types } from 'mongoose';
import { MongoBrandReadAdapter } from 'src/brand/brand-read.mongo.adapter';

import { MongoOfferSearchCatalogueReadAdapter } from './offer-search-catalogue-read.mongo.adapter';
import { describeOfferSearchCatalogueReadPortContract } from './offer-search-catalogue-read.port.contract';
import {
  brokenOfferStore,
  fakeOfferStore,
  storedWithObjectIds,
} from './testing/fake-offer-store';

/**
 * The search-catalogue read port contract on in-memory fakes (#6463). CI runs
 * this file. `offer-search-catalogue-read.port.contract.mongo.spec.ts` runs
 * the same suite on a real MongoDB and skips in CI.
 *
 * The real adapter runs over four models that have `find` with `select`,
 * `sort` and `lean` only. The fakes read filters as MongoDB does, throw on a
 * filter operator they do not know, and throw on a `limit`, `skip` or `hint`
 * the adapter was never meant to send. The blacklist keeps the unique term the
 * real collection has. The brand fake reads an `_id` given as text as the
 * ObjectId Mongoose casts it to (`browse` mode).
 */
describe('MongoOfferSearchCatalogueReadAdapter on the fake stores (CI)', () => {
  const blacklist = fakeOfferStore({ uniqueKeys: [['term']] });
  const boosts = fakeOfferStore();
  const featured = fakeOfferStore();
  const brands = fakeOfferStore({ browse: true });

  const adapter = (
    over: {
      blacklist?: unknown;
      boosts?: unknown;
      featured?: unknown;
      brands?: unknown;
    } = {},
  ) =>
    new MongoOfferSearchCatalogueReadAdapter(
      (over.blacklist ?? blacklist.model) as never,
      (over.boosts ?? boosts.model) as never,
      (over.featured ?? featured.model) as never,
      MongoBrandReadAdapter.forPublicReads(
        (over.brands ?? brands.model) as never,
      ),
    );

  const clear = () => {
    for (const store of [blacklist, boosts, featured, brands]) store.clear();
  };

  describeOfferSearchCatalogueReadPortContract('fake stores', () => ({
    port: () => adapter(),
    reset: async () => clear(),
    insertBlacklist: async (docs) =>
      blacklist.insert(docs.map((doc) => storedWithObjectIds(doc, []))),
    insertBoostRules: async (docs) =>
      boosts.insert(docs.map((doc) => storedWithObjectIds(doc, []))),
    insertFeaturedTerms: async (docs) =>
      featured.insert(docs.map((doc) => storedWithObjectIds(doc, []))),
    insertBrands: async (docs) =>
      brands.insert(docs.map((doc) => storedWithObjectIds(doc, []))),
    idAt: (n: number) => n.toString(16).padStart(24, '0'),
    brokenPort: () => {
      const broken = brokenOfferStore();
      return adapter({
        blacklist: broken,
        boosts: broken,
        featured: broken,
        brands: broken,
      });
    },
  }));

  describe('the queries the adapter sends', () => {
    beforeEach(clear);

    it('reads the blacklist with no filter, no select and no sort', async () => {
      await adapter().findSearchRankingRules();

      expect(blacklist.calls).toEqual([{ method: 'find', filter: undefined }]);
    });

    it('reads the boost rules that are not switched off, with no select and no sort', async () => {
      await adapter().findSearchRankingRules();

      expect(boosts.calls).toEqual([
        { method: 'find', filter: { is_active: { $ne: false } } },
      ]);
    });

    it('reads the ranking featured terms as findActiveFeaturedTerms does', async () => {
      await adapter().findSearchRankingRules();
      const inRanking = [...featured.calls];
      clear();
      await adapter().findActiveFeaturedTerms();

      expect(inRanking).toEqual(featured.calls);
    });

    it('starts no later read when the first read throws in the call itself', async () => {
      const port = adapter({
        blacklist: {
          find: () => {
            throw new Error('first read down');
          },
        },
      });

      await expect(port.findSearchRankingRules()).rejects.toThrow(
        'first read down',
      );
      expect([boosts, featured].map((store) => store.calls.length)).toEqual([
        0, 0,
      ]);
    });

    it('reads the featured terms that are not switched off, by sort_order ascending, with no select', async () => {
      await adapter().findActiveFeaturedTerms();

      expect(featured.calls).toEqual([
        {
          method: 'find',
          filter: { is_active: { $ne: false } },
          sort: { sort_order: 1 },
        },
      ]);
    });

    it('reads the enabled brands of the ids with the three dedupe fields, as a lean read with no sort', async () => {
      const ids = ['64c000000000000000000001', '64c000000000000000000002'];

      await adapter().findMarketDedupeBrands(ids);

      expect(brands.calls).toEqual([
        {
          method: 'find',
          filter: { _id: { $in: ids }, disabled: { $ne: true } },
          select: 'brand_name main_links program_orders',
          lean: true,
        },
      ]);
    });

    it('sends each read to its own collection and no other', async () => {
      const port = adapter();

      await port.findSearchRankingRules();
      await port.findActiveFeaturedTerms();
      await port.findMarketDedupeBrands(['64c000000000000000000001']);

      expect(
        [blacklist, boosts, featured, brands].map(
          (store) => store.calls.length,
        ),
      ).toEqual([1, 1, 2, 1]);
    });
  });

  // The shared contract expects "some error" from the broken store, because
  // MongoDB's own failure has another message. On the fake that also admits a
  // TypeError from a chain method the broken store lacks, so the store's own
  // error is pinned here, for every read of the port.
  it('fails every read with the store error, never a TypeError from a method the broken store lacks', async () => {
    const broken = brokenOfferStore();
    const port = adapter({
      blacklist: broken,
      boosts: broken,
      featured: broken,
      brands: broken,
    });
    const reads: Record<string, () => Promise<unknown>> = {
      findSearchRankingRules: () => port.findSearchRankingRules(),
      findActiveFeaturedTerms: () => port.findActiveFeaturedTerms(),
      findMarketDedupeBrands: () =>
        port.findMarketDedupeBrands(['64c000000000000000000001']),
    };

    const ends: Record<string, string> = {};
    for (const [name, read] of Object.entries(reads)) {
      ends[name] = await read().then(
        () => 'answered',
        (error: unknown) =>
          error instanceof Error
            ? `${error.name}: ${error.message}`
            : String(error),
      );
    }

    expect(ends).toEqual(
      Object.fromEntries(
        Object.keys(reads).map((name) => [name, 'Error: database unavailable']),
      ),
    );
  });

  it('keeps an ObjectId out of the rows it hands out', async () => {
    clear();
    brands.insert([
      storedWithObjectIds(
        {
          _id: '64c000000000000000000001',
          brand_name: 'Brand',
          main_links: [],
          program_orders: [],
        },
        [],
      ),
    ]);

    const [row] = await adapter().findMarketDedupeBrands([
      '64c000000000000000000001',
    ]);

    expect(row._id).toBe('64c000000000000000000001');
    expect(row._id).not.toBeInstanceOf(Types.ObjectId);
  });
});
