import { MongoMemberActivityAdapter } from './member-activity.mongo.adapter';
import {
  describeMemberActivityPortContract,
  type StoreKind,
} from './member-activity.port.contract';
import { MongoMemberMessagesAdapter } from './member-messages.mongo.adapter';
import {
  fakeMemberActivityStore,
  type FakeMemberActivityStore,
} from './testing/fake-member-activity-store';

/**
 * #6402 Part 7: the member page ports' shared contract, run in CI on the REAL
 * MongoDB adapters over the in-memory collections (filters and pipelines
 * evaluated, values compared as MongoDB compares them, an operator or stage
 * the reads do not build refused). The same contract runs on a real replica
 * set in `member-activity.port.contract.mongo.spec.ts`.
 */
const COLLECTION: Record<StoreKind, keyof FakeMemberActivityStore> = {
  users: 'users',
  myCashback: 'myCashback',
  withdraws: 'withdraws',
  conversions: 'conversions',
  adjustments: 'adjustments',
  points: 'points',
  feeRates: 'feeRates',
  offers: 'offers',
  deliveries: 'deliveries',
};

const activityOn = (store: FakeMemberActivityStore) =>
  new MongoMemberActivityAdapter(
    store.users as never,
    store.myCashback as never,
    store.withdraws as never,
    store.conversions as never,
    store.adjustments as never,
    store.points as never,
    store.feeRates as never,
  );

const messagesOn = (store: FakeMemberActivityStore) =>
  new MongoMemberMessagesAdapter(store.deliveries as never);

function brokenStore(): FakeMemberActivityStore {
  const store = fakeMemberActivityStore();
  for (const model of Object.values(store)) {
    model.failWith = new Error('store down');
  }
  return store;
}

describeMemberActivityPortContract('in-memory collections', () => {
  let store = fakeMemberActivityStore();
  return {
    activity: () => activityOn(store),
    messages: () => messagesOn(store),
    reset: async () => {
      store = fakeMemberActivityStore();
    },
    store: async (kind, ...rows) => {
      store[COLLECTION[kind]].docs.push(...rows.map((row) => ({ ...row })));
    },
    brokenActivity: () => activityOn(brokenStore()),
    brokenMessages: () => messagesOn(brokenStore()),
  };
});
