import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoPartnerListsAdapter } from './partner-lists.mongo.adapter';
import { describePartnerListsPortContract } from './partner-lists.port.contract';
import {
  fakePartnerListsStore,
  isFakeBaselinesDown,
} from './testing/fake-partner-lists-store';

/**
 * #6402 Part 31: the partner-lists port's contract on the real MongoDB
 * adapter and the real transaction adapter, over in-memory stand-ins for the
 * baseline model and the connection (`testing/fake-partner-lists-store.ts`),
 * so the contract runs in CI, where the real-MongoDB spec skips.
 */
describePartnerListsPortContract('in-memory stand-ins (CI)', () => {
  const store = fakePartnerListsStore();
  return {
    port: () => new MongoPartnerListsAdapter(store.model as never),
    transactions: () => new MongoTransactionAdapter(store.connection as never),
    reset: async () => store.clear(),
    insert: async (rows) => store.insert(rows),
    stored: async () => store.stored(),
    brokenPort: () => new MongoPartnerListsAdapter(store.brokenModel as never),
    isStoreDownError: isFakeBaselinesDown,
  };
});
