import { Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoAdminAccountsAdapter } from './admin-accounts.mongo.adapter';
import { describeAdminAccountsPortContract } from './admin-accounts.port.contract';
import {
  BROKEN_ADMIN_ACCOUNTS_STORE_MESSAGE,
  brokenAdminAccountsModel,
  fakeAdminAccountsStore,
} from './testing/fake-admin-accounts-store';

/**
 * #6402 Part 14: the admin accounts port's contract on the real MongoDB
 * adapter and the real transaction runner, over an in-memory stand-in for the
 * model and the connection (`testing/fake-admin-accounts-store.ts`), so the
 * contract runs in CI, where the real-MongoDB spec skips. Rows are stored with
 * ObjectId ids, as MongoDB holds them.
 */
describeAdminAccountsPortContract('in-memory stand-in (CI)', () => {
  const store = fakeAdminAccountsStore();
  return {
    port: () => new MongoAdminAccountsAdapter(store.model as never),
    transactions: () => new MongoTransactionAdapter(store.connection as never),
    reset: async () => store.clear(),
    store: async (rows) =>
      store.insert(
        rows.map((row) => ({ ...row, _id: new Types.ObjectId(row._id) })),
      ),
    stored: async () => store.stored(),
    idOf: (hex) => new Types.ObjectId(hex),
    brokenPort: () =>
      new MongoAdminAccountsAdapter(brokenAdminAccountsModel() as never),
    isStoreDownError: (error) =>
      error instanceof Error &&
      error.message === BROKEN_ADMIN_ACCOUNTS_STORE_MESSAGE,
  };
});
