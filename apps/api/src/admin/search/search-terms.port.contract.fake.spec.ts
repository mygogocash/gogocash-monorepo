import { Types } from 'mongoose';

import { MongoSearchTermsAdapter } from './search-terms.mongo.adapter';
import { describeSearchTermsPortContract } from './search-terms.port.contract';
import { FakeTermsStore } from './testing/fake-search-terms-store';

/**
 * #6402 Part 25a: the search terms port's contract in CI. The REAL MongoDB
 * adapter runs over in-memory stand-ins for its two models, so the adapter's
 * own calls are part of the CI gate; `search-terms.port.contract.mongo.spec.ts`
 * runs the same contract on a real replica set.
 */
const store = new FakeTermsStore();
const broken = FakeTermsStore.broken();

const adapterOn = (on: FakeTermsStore) =>
  new MongoSearchTermsAdapter(
    on.featuredModel as never,
    on.blacklistModel as never,
  );

describeSearchTermsPortContract('fake models', () => ({
  port: () => adapterOn(store),
  reset: async () => store.reset(),
  store: async (kind, ...rows) => store.insert(kind, rows),
  stored: async (kind) =>
    store
      .rowsOf(kind)
      .map((row) => ({
        ...row,
        _id: (row._id as Types.ObjectId).toHexString(),
      }))
      .sort((a, b) => a._id.localeCompare(b._id)),
  brokenPort: () => adapterOn(broken),
}));
