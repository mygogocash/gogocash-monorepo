import { Types } from 'mongoose';

import { MongoAdminDeepLinkListAdapter } from './admin-deep-link-list.mongo.adapter';
import { describeAdminDeepLinkListPortContract } from './admin-deep-link-list.port.contract';
import {
  fakeDeepLinkListStores,
  isFakeDeepLinksDown,
} from './testing/fake-deep-link-list-store';

/**
 * #6402 Part 31: the deep-link list port's contract on the real MongoDB
 * adapter over an in-memory stand-in for its model, which answers the
 * adapter's pipeline (`testing/fake-deep-link-list-store.ts`), so the
 * contract runs in CI, where the real-MongoDB spec skips.
 */
describeAdminDeepLinkListPortContract('in-memory stand-ins (CI)', () => {
  const stores = fakeDeepLinkListStores();
  return {
    port: () => new MongoAdminDeepLinkListAdapter(stores.linkModel as never),
    reset: async () => stores.clear(),
    insert: async (rows) => stores.insert(rows),
    idOf: (hex) => new Types.ObjectId(hex),
    brokenPort: () =>
      new MongoAdminDeepLinkListAdapter(stores.brokenModel as never),
    isStoreDownError: isFakeDeepLinksDown,
  };
});
