import { Types } from 'mongoose';

import { MongoSearchRulesAdapter } from './search-rules.mongo.adapter';
import { describeSearchRulesPortContract } from './search-rules.port.contract';
import { FakeRulesStore } from './testing/fake-search-rules-store';

/**
 * #6402 Part 25b: the search rules port's contract in CI. The REAL MongoDB
 * adapter runs over in-memory stand-ins for its two models, so the adapter's
 * own calls are part of the CI gate; `search-rules.port.contract.mongo.spec.ts`
 * runs the same contract on a real replica set.
 */
const store = new FakeRulesStore();
const broken = FakeRulesStore.broken();

const adapterOn = (on: FakeRulesStore) =>
  new MongoSearchRulesAdapter(on.ruleModel as never, on.offerModel as never);

describeSearchRulesPortContract('fake models', () => ({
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
