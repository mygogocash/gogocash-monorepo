import { Types } from 'mongoose';

import { MongoTrackingLinksAdapter } from './tracking-links.mongo.adapter';
import { describeTrackingLinksPortContract } from './tracking-links.port.contract';
import {
  fakeTrackingLinksStores,
  isFakeTrackingLinksDown,
} from './testing/fake-tracking-links-store';

/**
 * #6402 Part 31: the tracking-links port's contract on the real MongoDB
 * adapter over in-memory stand-ins for its two models
 * (`testing/fake-tracking-links-store.ts`), so the contract runs in CI,
 * where the real-MongoDB spec skips.
 */
describeTrackingLinksPortContract('in-memory stand-ins (CI)', () => {
  const stores = fakeTrackingLinksStores();
  return {
    port: () =>
      new MongoTrackingLinksAdapter(
        stores.linkModel as never,
        stores.offerModel as never,
      ),
    reset: async () => stores.clear(),
    insert: async (rows) => stores.insert(rows),
    idOf: (hex) => new Types.ObjectId(hex),
    brokenPort: () =>
      new MongoTrackingLinksAdapter(
        stores.brokenModel() as never,
        stores.brokenModel() as never,
      ),
    isStoreDownError: isFakeTrackingLinksDown,
  };
});
