import { MongoRewardedAdPermitAdapter } from './rewarded-ad-permit.mongo.adapter';
import { describeRewardedAdPermitPortContract } from './rewarded-ad-permit.port.contract';
import {
  createFakeAdsStore,
  type FakeAdsStore,
} from './testing/fake-ads-store';

/**
 * The permit port's shared contract, run in CI (#6395 Part 5 review, L3).
 *
 * `rewarded-ad-permit.port.contract.mongo.spec.ts` runs the same suite on a
 * real MongoDB replica set and stays the authority, but it skips in CI. Here
 * the real `MongoRewardedAdPermitAdapter` runs over the in-memory fake store,
 * which keeps the schema's unique fences and compares values as MongoDB does
 * (no cast). So an adapter change that breaks the expiry boundary, the
 * `day_key` count, the member id it sends or the duplicate results fails the
 * CI gate, not only `npm run test:mongo`. A test that passes here and fails on
 * the real server means the fake drifted from MongoDB: fix the fake.
 */

const NOW = new Date('2026-11-15T05:00:00.000Z');
const STORE_ONLY = new Set(['_id', '__v', 'createdAt', 'updatedAt']);

/** A model whose every call fails, as a database that is down. */
function brokenModel(): unknown {
  const failure = () => Promise.reject(new Error('database unavailable'));
  const query: Record<string, unknown> = {
    sort: () => query,
    lean: () => query,
    exec: failure,
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => failure().then(onFulfilled, onRejected),
  };
  return new Proxy({}, { get: () => () => query });
}

describe('MongoRewardedAdPermitAdapter on the fake store (CI)', () => {
  let store: FakeAdsStore;

  describeRewardedAdPermitPortContract('fake store', () => ({
    port: () => new MongoRewardedAdPermitAdapter(store.permitModel as never),
    reset: async () => {
      store = createFakeAdsStore(() => NOW);
    },
    stored: async () =>
      store.permits.docs.map((doc) =>
        Object.fromEntries(
          Object.entries(doc).filter(
            ([key, value]) => !STORE_ONLY.has(key) && value !== undefined,
          ),
        ),
      ),
    store: async (...rows) => {
      // As the driver's insertOne: no timestamps (the MongoDB run adds none).
      for (const row of rows) store.permits.insertRaw(row);
    },
    brokenPort: () => new MongoRewardedAdPermitAdapter(brokenModel() as never),
  }));
});
