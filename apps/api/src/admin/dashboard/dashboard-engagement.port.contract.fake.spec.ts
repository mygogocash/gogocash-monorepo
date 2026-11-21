import { MongoDashboardEngagementAdapter } from './dashboard-engagement.mongo.adapter';
import {
  describeDashboardEngagementPortContract,
  type DashboardEngagementStoreKind,
} from './dashboard-engagement.port.contract';
import {
  fakeDashboardEngagementStore,
  type FakeDashboardEngagementStore,
} from './testing/fake-dashboard-engagement-store';

/**
 * #6402 Part 11b: the dashboard engagement port's shared contract, run in CI
 * on the REAL MongoDB adapter over the in-memory collections (filters, joins
 * and pipelines evaluated, values compared as MongoDB compares them, a stage,
 * operator or value the reads do not build refused). The same contract runs
 * on a real replica set in `dashboard-engagement.port.contract.mongo.spec.ts`.
 */
const COLLECTION: Record<
  DashboardEngagementStoreKind,
  keyof FakeDashboardEngagementStore
> = {
  quests: 'quests',
  deeplinks: 'deeplinks',
  offers: 'offers',
  favoriteOffers: 'favoriteOffers',
  points: 'points',
};

const adapterOn = (store: FakeDashboardEngagementStore) =>
  new MongoDashboardEngagementAdapter(
    store.quests as never,
    store.deeplinks as never,
    store.offers as never,
    store.favoriteOffers as never,
    store.points as never,
  );

function brokenStore(): FakeDashboardEngagementStore {
  const store = fakeDashboardEngagementStore();
  for (const model of Object.values(store)) {
    model.failWith = new Error('store down');
  }
  return store;
}

describeDashboardEngagementPortContract('in-memory collections', () => {
  let store = fakeDashboardEngagementStore();
  return {
    port: () => adapterOn(store),
    reset: async () => {
      store = fakeDashboardEngagementStore();
    },
    store: async (kind, ...rows) => {
      store[COLLECTION[kind]].docs.push(...rows.map((row) => ({ ...row })));
    },
    brokenPort: () => adapterOn(brokenStore()),
  };
});
