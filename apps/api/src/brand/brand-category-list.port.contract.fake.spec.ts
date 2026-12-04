import { isMaxTimeMSExpired } from 'src/test-support/mongo-port-contract';
import {
  brokenOfferStore,
  fakeOfferStore,
  storedWithObjectIds,
} from 'src/offer/testing/fake-offer-store';

import { MongoBrandCategoryListAdapter } from './brand-category-list.mongo.adapter';
import { describeBrandCategoryListPortContract } from './brand-category-list.port.contract';
import { timedFakeCategoryModel } from './testing/timed-fake-category-store';

/**
 * #6464 Part 2: the brand category list contract on the real MongoDB adapter
 * over the in-memory fake, as a plain spec, so CI runs the adapter's query
 * (the real-MongoDB leg skips in CI).
 *
 * The fake runs in `browse` mode, so a read that never called `lean()`
 * answers documents and fails `expectPlainRow`. It keeps the unique category
 * name the real collection has, reads filters as MongoDB does, and throws on
 * an operator it does not know. The timed stores answer after simulated store
 * time, so the bound is checked without sleeping.
 */
const PAST_BOUND_MS = 7_000;
const WITHIN_BOUND_MS = 3_000;

function timedStore(prefix: string, rows: number) {
  const store = fakeOfferStore({ uniqueKeys: [['name']], browse: true });
  store.insert(
    Array.from({ length: rows }, (_, index) => ({
      name: `${prefix} ${index}`,
      lifecycle_status: 'active',
    })),
  );
  return store;
}

describe('MongoBrandCategoryListAdapter on the fake store (CI)', () => {
  const store = fakeOfferStore({ uniqueKeys: [['name']], browse: true });
  const pastBound = timedStore('Past', 7);
  const withinBound = timedStore('Within', 3);

  describeBrandCategoryListPortContract('fake store', () => ({
    port: () => new MongoBrandCategoryListAdapter(store.model as never),
    reset: async () => store.clear(),
    insertCategories: async (docs) =>
      store.insert(docs.map((doc) => storedWithObjectIds(doc, []))),
    idAt: (n: number) => n.toString(16).padStart(24, '0'),
    brokenPort: () =>
      new MongoBrandCategoryListAdapter(brokenOfferStore() as never),
    pastBoundPort: () =>
      new MongoBrandCategoryListAdapter(
        timedFakeCategoryModel(pastBound, PAST_BOUND_MS) as never,
      ),
    withinBoundPort: () =>
      new MongoBrandCategoryListAdapter(
        timedFakeCategoryModel(withinBound, WITHIN_BOUND_MS) as never,
      ),
    isTimeLimitError: isMaxTimeMSExpired,
  }));

  // The shared contract expects "some error" from the broken store, because
  // MongoDB's own failure has another message. On the fake that also admits a
  // TypeError from a chain method the broken store lacks, so the store's own
  // error is pinned here.
  it('fails the read with the store error, never a TypeError from a method the broken store lacks', async () => {
    const broken = new MongoBrandCategoryListAdapter(
      brokenOfferStore() as never,
    );

    await expect(broken.findListedCategories()).rejects.toThrow(
      new Error('database unavailable'),
    );
  });

  it('sends the read the resolver sent before the move: the lifecycle rule, two fields, a five second bound, lean', async () => {
    store.clear();
    const port = new MongoBrandCategoryListAdapter(store.model as never);

    await port.findListedCategories();

    expect(store.calls).toEqual([
      {
        method: 'find',
        filter: {
          $or: [
            { lifecycle_status: 'active' },
            { lifecycle_status: { $exists: false } },
          ],
        },
        select: '_id name',
        maxTimeMS: 5_000,
        lean: true,
      },
    ]);
  });
});
