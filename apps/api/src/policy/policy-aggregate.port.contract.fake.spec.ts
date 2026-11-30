import { Types } from 'mongoose';

import { describePolicyAggregatePortContract } from './policy-aggregate.port.contract';
import { FakePolicyAggregateStore } from './testing/fake-policy-aggregate-store';

/**
 * The port contract on the in-memory store (#6462 Part 12), so CI, which
 * skips the replica-set spec, runs it too.
 */
describe('FakePolicyAggregateStore (#6462 Part 12)', () => {
  const store = new FakePolicyAggregateStore();
  const byIdText = (rows: Array<Record<string, unknown>>) =>
    rows
      .map((row) => ({ ...row }))
      .sort((left, right) => String(left._id).localeCompare(String(right._id)));

  describePolicyAggregatePortContract('fake', () => ({
    port: () => store,
    transactions: () => store.transactions(),
    brokenPort: () => store.brokenPort(),
    reset: async () => store.reset(),
    newId: () => new Types.ObjectId(),
    idText: (id) => String(id),
    store: async (collection, rows, tx) => store.store(collection, rows, tx),
    rows: async (collection) => byIdText(store[collection]),
  }));
});
