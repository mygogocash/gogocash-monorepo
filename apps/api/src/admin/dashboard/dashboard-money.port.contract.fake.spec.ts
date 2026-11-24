import { MongoDashboardMoneyAdapter } from './dashboard-money.mongo.adapter';
import {
  describeDashboardMoneyPortContract,
  type DashboardMoneyStoreKind,
} from './dashboard-money.port.contract';
import {
  fakeDashboardMoneyStore,
  type FakeDashboardMoneyStore,
} from './testing/fake-dashboard-money-store';

/**
 * #6402 Part 11: the dashboard money port's shared contract, run in CI on the
 * REAL MongoDB adapter over the in-memory collections (filters, joins and
 * pipelines evaluated, values compared as MongoDB compares them, a stage or
 * operator the reads do not build refused). The same contract runs on a real
 * replica set in `dashboard-money.port.contract.mongo.spec.ts`.
 */
const COLLECTION: Record<
  DashboardMoneyStoreKind,
  keyof FakeDashboardMoneyStore
> = {
  conversions: 'conversions',
  withdraws: 'withdraws',
  offers: 'offers',
  feeRates: 'feeRates',
};

const adapterOn = (store: FakeDashboardMoneyStore) =>
  new MongoDashboardMoneyAdapter(
    store.conversions as never,
    store.withdraws as never,
    store.feeRates as never,
  );

function brokenStore(): FakeDashboardMoneyStore {
  const store = fakeDashboardMoneyStore();
  for (const model of Object.values(store)) {
    model.failWith = new Error('store down');
  }
  return store;
}

describeDashboardMoneyPortContract('in-memory collections', () => {
  let store = fakeDashboardMoneyStore();
  return {
    port: () => adapterOn(store),
    reset: async () => {
      store = fakeDashboardMoneyStore();
    },
    store: async (kind, ...rows) => {
      store[COLLECTION[kind]].docs.push(...rows.map((row) => ({ ...row })));
    },
    brokenPort: () => adapterOn(brokenStore()),
  };
});
