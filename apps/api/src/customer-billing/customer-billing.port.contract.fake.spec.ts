import { MongoCustomerBillingAccountAdapter } from './customer-billing-account.mongo.adapter';
import {
  CONTRACT_LEDGER,
  describeCustomerBillingPortContracts,
} from './customer-billing.port.contract';
import { MongoGoGoPassBillingLedgerAdapter } from './gogopass-billing-ledger.mongo.adapter';
import { MongoGoGoPassBillingMemberDataAdapter } from './gogopass-billing-member-data.mongo.adapter';
import { MongoGoGoPassIndexReadinessAdapter } from './gogopass-index-readiness.mongo.adapter';
import {
  FAKE_ID_INDEX,
  FakeIndexConnection,
  FakeLedgerModel,
  FakeUserModel,
  listedIndex,
} from './testing/fake-customer-billing-store';

/**
 * #6404 Part 1b: the four `customer-billing` port contracts, run in CI on the
 * REAL MongoDB adapters over the in-memory store (filters evaluated and
 * values compared as MongoDB compares them, any chain the adapters do not
 * build missing). The same contracts run on a real replica set in
 * `customer-billing.port.contract.mongo.spec.ts`.
 */
type Store = {
  users: FakeUserModel;
  ledger: FakeLedgerModel;
  connection: FakeIndexConnection;
};

const freshStore = (): Store => ({
  users: new FakeUserModel(),
  ledger: new FakeLedgerModel(),
  connection: new FakeIndexConnection(),
});

function brokenStore(): Store {
  const store = freshStore();
  const down = new Error('store down');
  store.users.failWith = down;
  store.ledger.failWith = down;
  store.connection.failWith = down;
  return store;
}

const adapters = (store: Store) => ({
  account: new MongoCustomerBillingAccountAdapter(store.users as never),
  readiness: new MongoGoGoPassIndexReadinessAdapter(store.connection as never),
  ledger: new MongoGoGoPassBillingLedgerAdapter(
    store.ledger as never,
    store.users as never,
  ),
  memberData: new MongoGoGoPassBillingMemberDataAdapter(
    store.ledger as never,
    store.users as never,
  ),
});

describeCustomerBillingPortContracts('in-memory collections', () => {
  let store = freshStore();
  return {
    accountPort: () => adapters(store).account,
    readinessPort: () => adapters(store).readiness,
    ledgerPort: () => adapters(store).ledger,
    memberDataPort: () => adapters(store).memberData,
    brokenAccountPort: () => adapters(brokenStore()).account,
    brokenReadinessPort: () => adapters(brokenStore()).readiness,
    brokenLedgerPort: () => adapters(brokenStore()).ledger,
    brokenMemberDataPort: () => adapters(brokenStore()).memberData,
    reset: async () => {
      store = freshStore();
    },
    storeMembers: async (...rows) => {
      store.users.docs.push(...rows.map((row) => ({ ...row })));
    },
    prepareLedger: async (indexes) => {
      const listed = [FAKE_ID_INDEX, ...indexes.map(listedIndex)];
      store.ledger.indexList = listed;
      store.connection.collections.set(CONTRACT_LEDGER, listed);
    },
    storeLedgerRows: async (...rows) => {
      store.ledger.docs.push(...rows.map((row) => ({ ...row })));
    },
    ledgerRows: async () =>
      store.ledger.docs.map(
        ({
          _id: _unusedId,
          __v: _unusedVersion,
          createdAt: _unusedAt,
          ...row
        }) => row,
      ),
    prepareCollection: async (name, indexes) => {
      store.connection.collections.set(name, [
        FAKE_ID_INDEX,
        ...indexes.map(listedIndex),
      ]);
    },
  };
});
