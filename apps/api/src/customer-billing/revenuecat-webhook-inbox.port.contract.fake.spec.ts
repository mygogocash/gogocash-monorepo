import { Types } from 'mongoose';

import { MongoRevenueCatWebhookInboxAdapter } from './revenuecat-webhook-inbox.mongo.adapter';
import { describeRevenueCatWebhookInboxPortContract } from './revenuecat-webhook-inbox.port.contract';
import { fakeRevenueCatStore } from './testing/fake-revenuecat-store';

/**
 * #6404 Part 5: the webhook inbox port contract, run in CI on the REAL
 * MongoDB adapter over the in-memory store (filters evaluated and values
 * compared as MongoDB compares them, the schema's setters, validators and
 * unique event id index applied, any chain the adapter does not build
 * missing). The same contract runs on a real replica set in
 * `revenuecat-webhook-inbox.port.contract.mongo.spec.ts`.
 */
describeRevenueCatWebhookInboxPortContract('in-memory collections', () => {
  let store = fakeRevenueCatStore();
  const brokenStore = () => {
    const broken = fakeRevenueCatStore();
    broken.inbox.failWith = new Error('store down');
    return broken;
  };
  return {
    port: () => new MongoRevenueCatWebhookInboxAdapter(store.inbox as never),
    brokenPort: () =>
      new MongoRevenueCatWebhookInboxAdapter(brokenStore().inbox as never),
    reset: async () => {
      store = fakeRevenueCatStore();
    },
    store: async (...rows) => {
      store.inbox.docs.push(
        ...rows.map((row) => ({ _id: new Types.ObjectId(), ...row })),
      );
    },
    rows: async () =>
      store.inbox.docs.map(
        ({
          _id: _unusedId,
          __v: _unusedVersion,
          createdAt: _unusedCreatedAt,
          updatedAt: _unusedUpdatedAt,
          ...row
        }) => row,
      ),
  };
});
