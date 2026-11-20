import { MongoDashboardMembersAdapter } from './dashboard-members.mongo.adapter';
import {
  describeDashboardMembersPortContract,
  type DashboardMembersStoreKind,
} from './dashboard-members.port.contract';
import {
  fakeDashboardMembersStore,
  type FakeDashboardMembersStore,
} from './testing/fake-dashboard-members-store';

/**
 * #6402 Part 10: the dashboard member port's shared contract, run in CI on
 * the REAL MongoDB adapter over the in-memory collections (filters and the
 * member mix pipeline evaluated, values compared as MongoDB compares them,
 * an operator or stage the reads do not build refused). The same contract
 * runs on a real replica set in `dashboard-members.port.contract.mongo.spec.ts`.
 */
const COLLECTION: Record<
  DashboardMembersStoreKind,
  keyof FakeDashboardMembersStore
> = {
  users: 'users',
  myCashback: 'myCashback',
  deeplinks: 'deeplinks',
  conversions: 'conversions',
  points: 'points',
  withdraws: 'withdraws',
};

const adapterOn = (store: FakeDashboardMembersStore) =>
  new MongoDashboardMembersAdapter(
    store.users as never,
    store.myCashback as never,
    store.deeplinks as never,
    store.conversions as never,
    store.points as never,
    store.withdraws as never,
  );

function brokenStore(): FakeDashboardMembersStore {
  const store = fakeDashboardMembersStore();
  for (const model of Object.values(store)) {
    model.failWith = new Error('store down');
  }
  return store;
}

describeDashboardMembersPortContract('in-memory collections', () => {
  let store = fakeDashboardMembersStore();
  return {
    port: () => adapterOn(store),
    reset: async () => {
      store = fakeDashboardMembersStore();
    },
    store: async (kind, ...rows) => {
      store[COLLECTION[kind]].docs.push(...rows.map((row) => ({ ...row })));
    },
    brokenPort: () => adapterOn(brokenStore()),
  };
});
