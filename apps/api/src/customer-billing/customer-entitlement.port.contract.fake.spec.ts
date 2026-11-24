import { MongoCustomerEntitlementAdapter } from './customer-entitlement.mongo.adapter';
import {
  describeCustomerEntitlementPortContract,
  type CustomerEntitlementContractHarness,
  type EntitlementCollection,
} from './customer-entitlement.port.contract';
import { describeCustomerEntitlementRaces } from './customer-entitlement.races';
import {
  clone,
  fakeEntitlementStore,
  type FakeEntitlementStore,
} from './testing/fake-customer-entitlement-store';

// The service races draw chosen RevenueCat app user ids
// (`customer-entitlement.races.ts`); every other draw is the real one.
jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () =>
      (
        globalThis as unknown as { __entitlementRaceUuids?: string[] }
      ).__entitlementRaceUuids?.shift() ?? actual.randomUUID(),
  };
});

/**
 * #6404 Part 6: the `CustomerEntitlementPort` contract, run in CI on the REAL
 * MongoDB adapter over the in-memory store (filters evaluated and values
 * compared as MongoDB compares them, the GoGoPass unique fences held, any
 * chain the adapter does not build missing). The same contract runs on a
 * real replica set in `customer-entitlement.port.contract.mongo.spec.ts`,
 * and so do the service races (`customer-entitlement.races.ts`).
 */
const adapterOver = (store: FakeEntitlementStore) =>
  new MongoCustomerEntitlementAdapter(
    store.users as never,
    store.tiers as never,
    store.memberships as never,
    store.permits as never,
    store.quests as never,
  );

function brokenStore(): FakeEntitlementStore {
  const store = fakeEntitlementStore();
  const down = new Error('store down');
  for (const model of [
    store.users,
    store.tiers,
    store.memberships,
    store.permits,
    store.quests,
  ]) {
    model.failWith = down;
  }
  return store;
}

const modelOf = (
  store: FakeEntitlementStore,
  collection: EntitlementCollection,
) =>
  ({
    users: store.users,
    membershiptiers: store.tiers,
    memberships: store.memberships,
    gogopass_enrollment_permits: store.permits,
    quests: store.quests,
  })[collection];

function harness(): CustomerEntitlementContractHarness {
  let store = fakeEntitlementStore();
  return {
    port: () => adapterOver(store),
    brokenPort: () => adapterOver(brokenStore()),
    reset: async () => {
      store = fakeEntitlementStore();
    },
    store: async (collection, ...rows) => {
      modelOf(store, collection).docs.push(...rows.map((row) => clone(row)));
    },
    rows: async (collection) =>
      modelOf(store, collection).docs.map(
        ({
          __v: _version,
          createdAt: _createdAt,
          updatedAt: _updatedAt,
          ...row
        }) => clone(row),
      ),
  };
}

describeCustomerEntitlementPortContract('in-memory collections', harness);
describeCustomerEntitlementRaces('in-memory collections', harness);
