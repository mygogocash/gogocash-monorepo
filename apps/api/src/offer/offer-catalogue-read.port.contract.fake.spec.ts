import { Types } from 'mongoose';

import { activeQuestFilter } from 'src/point/quest-active-filter';
import { captureEveryLog } from 'src/test-support/capture-every-log';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import { ACTIVE_OFFER_FILTER } from './active-offer-filter';
import { customerLiveOfferClauses } from './customer-live-offer-filter';
import {
  liveBrandsInCategoryFilter,
  termsBrandsOfCategoryFilter,
} from './offer-category-filters';
import { MongoOfferCatalogueReadAdapter } from './offer-catalogue-read.mongo.adapter';
import { describeOfferCatalogueReadPortContract } from './offer-catalogue-read.port.contract';
import {
  PUBLIC_OFFER_EXTRA_POINT_SELECT,
  PUBLIC_OFFER_LIST_SELECT,
} from './public-offer-fields';
import {
  brokenOfferStore,
  fakeOfferStore,
  storedWithObjectIds,
} from './testing/fake-offer-store';

/**
 * The catalogue read port contract on an in-memory fake (#6463 Part 9). CI runs
 * this file. `offer-catalogue-read.port.contract.mongo.spec.ts` runs the same
 * suite on a real MongoDB and skips in CI.
 *
 * The real adapter runs over a model that has `find` and `countDocuments`
 * with `select`, `sort`, `maxTimeMS`, `lean` and `exec` only: an option added
 * to a call is a missing method and fails. The fake keeps the unique
 * `{ source, offer_id }` pair the real collection has, reads filters as
 * MongoDB does, and throws on a filter operator it does not know.
 *
 * The quests and the member's links (#6463 Part 18) are two more fakes in
 * `browse` mode, which add `findOne`, `skip`, `limit`, a sort by a date or by
 * `_id`, and documents for a read that never called `lean()`.
 */
const idAt = (n: number) => n.toString(16).padStart(24, '0');
const HEX_ID = /^[a-f0-9]{24}$/i;

/** A quest as the store keeps it: `_id` and each task's `offer` as ObjectIds. */
function storedQuest(doc: Record<string, unknown>): Record<string, unknown> {
  const row = storedWithObjectIds(doc, []);
  if (Array.isArray(row.tasks)) {
    row.tasks = row.tasks.map((task: Record<string, unknown>) =>
      typeof task.offer === 'string' && HEX_ID.test(task.offer)
        ? { ...task, offer: new Types.ObjectId(task.offer) }
        : task,
    );
  }
  return row;
}

describe('MongoOfferCatalogueReadAdapter on the fake store (CI)', () => {
  const store = fakeOfferStore({ uniqueKeys: [['source', 'offer_id']] });
  const quests = fakeOfferStore({ browse: true });
  const links = fakeOfferStore({ browse: true });
  /** The adapter over the offers it is given and the quest and link fakes. */
  const adapterOver = (offers: unknown = store.model) =>
    new MongoOfferCatalogueReadAdapter(
      offers as never,
      quests.model as never,
      links.model as never,
    );
  const brokenAdapter = () =>
    new MongoOfferCatalogueReadAdapter(
      brokenOfferStore() as never,
      brokenOfferStore() as never,
      brokenOfferStore() as never,
    );

  describeOfferCatalogueReadPortContract('fake store', () => ({
    port: () => adapterOver(),
    reset: async () => {
      store.clear();
      quests.clear();
      links.clear();
    },
    insertOffers: async (docs) =>
      store.insert(docs.map((doc) => storedWithObjectIds(doc, ['brand_id']))),
    insertQuests: async (docs) => quests.insert(docs.map(storedQuest)),
    insertLinks: async (docs) =>
      links.insert(docs.map((doc) => storedWithObjectIds(doc, ['user_id']))),
    idAt,
    brokenPort: brokenAdapter,
  }));

  describe('the queries the adapter sends', () => {
    beforeEach(() => {
      store.clear();
      quests.clear();
      links.clear();
    });
    const port = () => adapterOver();

    it('sends the extra-store read with the customer rule, the public fields and the extra_store_sort order', async () => {
      await port().findExtraStoreOffers();

      expect(store.calls).toEqual([
        {
          method: 'find',
          filter: { ...customerLiveOfferClauses(), extra_store: true },
          select: PUBLIC_OFFER_LIST_SELECT,
          sort: { extra_store_sort: 1 },
        },
      ]);
    });

    it('sends the claim-brand read with the name fields and the name order, and a country clause only for a country', async () => {
      await port().findClaimBrandOffers(undefined);
      await port().findClaimBrandOffers('th');

      const select = 'offer_name_display offer_name disabled status brand_id';
      const sort = { offer_name_display: 1, offer_name: 1 };
      expect(store.calls).toEqual([
        { method: 'find', filter: {}, select, sort },
        {
          method: 'find',
          filter: {
            $and: [
              {
                $or: [
                  { is_global: true },
                  { countries_iso: { $in: ['TH', 'INTERNATIONAL', 'GLOBAL'] } },
                ],
              },
            ],
          },
          select,
          sort,
        },
      ]);
    });

    it('sends the live-by-ids read with ObjectIds, the live rule and the public fields', async () => {
      const first = '64c000000000000000000001';
      const second = '64c000000000000000000002';

      await port().findLiveOffersByIds([first, second]);

      expect(store.calls).toEqual([
        {
          method: 'find',
          filter: {
            _id: {
              $in: [new Types.ObjectId(first), new Types.ObjectId(second)],
            },
            ...ACTIVE_OFFER_FILTER,
          },
          select: PUBLIC_OFFER_LIST_SELECT,
        },
      ]);
    });

    it('sends the legacy extra-point read with the points bound, the live rule and the points order', async () => {
      await port().findLegacyExtraPointOffers();

      expect(store.calls).toEqual([
        {
          method: 'find',
          filter: { extra_point: { $gt: 1 }, ...ACTIVE_OFFER_FILTER },
          select: PUBLIC_OFFER_EXTRA_POINT_SELECT,
          sort: { extra_point: -1, offer_name: 1 },
        },
      ]);
    });

    it('sends each count with its filter and a five second bound', async () => {
      const category = { id: '64c000000000000000000009', name: 'Food' };

      await port().countLiveBrandsInCategory('Food');
      await port().countTermsBrandsOfCategory(category);

      expect(store.calls).toEqual([
        {
          method: 'countDocuments',
          filter: liveBrandsInCategoryFilter('Food'),
          maxTimeMS: 5_000,
        },
        {
          method: 'countDocuments',
          filter: termsBrandsOfCategoryFilter(category),
          maxTimeMS: 5_000,
        },
      ]);
    });

    it('sends the member-links name read with the provider ids, the three name fields and no live rule', async () => {
      await port().findNamesByProviderOfferIds([7, 9]);

      expect(store.calls).toEqual([
        {
          method: 'find',
          filter: { offer_id: { $in: [7, 9] } },
          select: 'offer_id offer_name source',
        },
      ]);
    });

    it('sends the quest read as one lean findOne: the live GoGoQuest rule at the time given, the latest start first, then the greater _id', async () => {
      const now = new Date('2026-11-15T05:00:00.000Z');

      await port().findCurrentGgqQuest(now);

      expect(quests.calls).toEqual([
        {
          method: 'findOne',
          filter: activeQuestFilter(now, { questType: 'ggq' }),
          sort: { start_date: -1, _id: -1 },
          lean: true,
        },
      ]);
      expect(store.calls).toEqual([]);
      expect(links.calls).toEqual([]);
    });

    it("sends the links read as one lean find: the member's id as an ObjectId, newest first, then the skip and the limit", async () => {
      await port().findMemberLinks('64c000000000000000000001', {
        skip: 20,
        limit: 10,
      });

      expect(links.calls).toEqual([
        {
          method: 'find',
          filter: { user_id: new Types.ObjectId('64c000000000000000000001') },
          sort: { _id: -1 },
          skip: 20,
          limit: 10,
          lean: true,
        },
      ]);
      expect(store.calls).toEqual([]);
      expect(quests.calls).toEqual([]);
    });

    it('reads the names lean: one lean find, and plain rows with hex ids', async () => {
      // A store that answers a document to a read that never called lean().
      const browse = fakeOfferStore({
        uniqueKeys: [['source', 'offer_id']],
        browse: true,
      });
      browse.insert([
        storedWithObjectIds(
          {
            _id: '64c000000000000000000007',
            offer_id: 7,
            source: 'involve',
            offer_name: 'Seven',
          },
          [],
        ),
      ]);

      const rows = await adapterOver(browse.model).findNamesByProviderOfferIds([
        7,
      ]);

      expect(browse.calls).toEqual([
        {
          method: 'find',
          filter: { offer_id: { $in: [7] } },
          select: 'offer_id offer_name source',
          lean: true,
        },
      ]);
      expectPlainRow(rows);
      expect(rows).toEqual([
        {
          _id: '64c000000000000000000007',
          offer_id: 7,
          source: 'involve',
          offer_name: 'Seven',
        },
      ]);
    });

    it('logs nothing for the names read, on success or on a store failure', async () => {
      const broken = brokenAdapter();
      const capture = captureEveryLog();
      try {
        await port().findNamesByProviderOfferIds([7]);
        await expect(broken.findNamesByProviderOfferIds([7])).rejects.toThrow(
          'database unavailable',
        );

        expect(capture.calls).toEqual([]);
        expect(capture.writes).toEqual([]);
      } finally {
        capture.restore();
      }
    });

    // The shared contract expects "some error" from the broken store, because
    // MongoDB's own failure has another message. On the fake that also admits
    // a TypeError from a chain method the broken store lacks, so the store's
    // own error is pinned here, for every read of the port (#6463 Part 12).
    it('fails every read with the store error, never a TypeError from a method the broken store lacks', async () => {
      const broken = brokenAdapter();
      const reads: Record<string, () => Promise<unknown>> = {
        findExtraStoreOffers: () => broken.findExtraStoreOffers(),
        findClaimBrandOffers: () => broken.findClaimBrandOffers(undefined),
        findClaimBrandOffersForCountry: () => broken.findClaimBrandOffers('TH'),
        findLiveOffersByIds: () =>
          broken.findLiveOffersByIds(['64c000000000000000000001']),
        findLegacyExtraPointOffers: () => broken.findLegacyExtraPointOffers(),
        countLiveBrandsInCategory: () =>
          broken.countLiveBrandsInCategory('Food'),
        countTermsBrandsOfCategory: () =>
          broken.countTermsBrandsOfCategory({
            id: '64c000000000000000000009',
            name: 'Food',
          }),
        findNamesByProviderOfferIds: () =>
          broken.findNamesByProviderOfferIds([7]),
        findCurrentGgqQuest: () =>
          broken.findCurrentGgqQuest(new Date('2026-11-15T05:00:00.000Z')),
        findMemberLinks: () =>
          broken.findMemberLinks('64c000000000000000000001', {
            skip: 0,
            limit: 10,
          }),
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
          Object.keys(reads).map((name) => [
            name,
            'Error: database unavailable',
          ]),
        ),
      );
    });

    it('keeps an ObjectId out of the rows it hands out', async () => {
      store.insert([
        storedWithObjectIds(
          {
            _id: '64c000000000000000000001',
            offer_id: 1,
            source: 'involve',
            brand_id: '64c000000000000000000900',
            offer_name: 'Shop',
          },
          ['brand_id'],
        ),
      ]);

      const [row] = await port().findClaimBrandOffers(undefined);
      expect(row._id).toBe('64c000000000000000000001');
      expect(row.brand_id).toBe('64c000000000000000000900');
    });
  });
});
