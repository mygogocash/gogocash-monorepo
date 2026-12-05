import { Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoAdminAccountsAdapter } from './admin-accounts.mongo.adapter';
import {
  describeAdminAccountsPortContract,
  type AdminAccountsContractHarness,
} from './admin-accounts.port.contract';
import { describeAdminRosterContract } from './admin-accounts.roster.contract';
import {
  BROKEN_ADMIN_ACCOUNTS_STORE_MESSAGE,
  brokenAdminAccountsConnection,
  brokenAdminAccountsModel,
  fakeAdminAccountsStore,
} from './testing/fake-admin-accounts-store';

/**
 * #6402 Part 14: the admin accounts port's contract on the real MongoDB
 * adapter and the real transaction runner, over an in-memory stand-in for the
 * model and the connection (`testing/fake-admin-accounts-store.ts`), so the
 * contract runs in CI, where the real-MongoDB spec skips. Rows are stored with
 * ObjectId ids, as MongoDB holds them. #6402 Part 19 runs the roster contract
 * on the same stand-in, whose connection also holds the roster lock.
 */
function fakeHarness(store: ReturnType<typeof fakeAdminAccountsStore>) {
  return {
    port: () =>
      new MongoAdminAccountsAdapter(
        store.model as never,
        store.connection as never,
      ),
    transactions: () => new MongoTransactionAdapter(store.connection as never),
    reset: async () => store.clear(),
    store: async (rows) =>
      store.insert(
        rows.map((row) => ({ ...row, _id: new Types.ObjectId(row._id) })),
      ),
    stored: async () => store.stored(),
    idOf: (hex) => new Types.ObjectId(hex),
    brokenPort: () =>
      new MongoAdminAccountsAdapter(
        brokenAdminAccountsModel() as never,
        brokenAdminAccountsConnection() as never,
      ),
    isStoreDownError: (error) =>
      error instanceof Error &&
      error.message === BROKEN_ADMIN_ACCOUNTS_STORE_MESSAGE,
  } satisfies AdminAccountsContractHarness;
}

describeAdminAccountsPortContract('in-memory stand-in (CI)', () =>
  fakeHarness(fakeAdminAccountsStore()),
);

describeAdminRosterContract('in-memory stand-in (CI)', () => {
  const store = fakeAdminAccountsStore();
  return {
    ...fakeHarness(store),
    storedLocks: async () => store.storedLocks(),
  };
});
