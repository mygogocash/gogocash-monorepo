import { Types } from 'mongoose';

import { MongoAdminGuardAccountsAdapter } from './admin-guard-accounts.mongo.adapter';
import { describeAdminGuardAccountsPortContract } from './admin-guard-accounts.port.contract';
import { USER_ADMIN_COLLECTION } from './schemas/user-admin.schema';
import {
  BROKEN_ADMIN_GUARD_ACCOUNTS_STORE_MESSAGE,
  brokenAdminGuardAccountsConnection,
  fakeAdminGuardAccountsStore,
} from './testing/fake-admin-guard-accounts-store';

/**
 * #6402 Part 15: the admin auth guard's port contract on the real MongoDB
 * adapter over an in-memory stand-in for its connection
 * (`testing/fake-admin-guard-accounts-store.ts`), so the contract runs in CI,
 * where the real-MongoDB spec skips. Rows are stored with ObjectId ids, as
 * MongoDB holds them.
 */
describeAdminGuardAccountsPortContract('in-memory stand-in (CI)', () => {
  const store = fakeAdminGuardAccountsStore();
  return {
    port: () => new MongoAdminGuardAccountsAdapter(store.connection as never),
    reset: async () => store.clear(),
    store: async (rows) =>
      store.insert(
        USER_ADMIN_COLLECTION,
        rows.map((row) => ({ ...row, _id: new Types.ObjectId(row._id) })),
      ),
    idOf: (hex) => new Types.ObjectId(hex),
    countReads: async (run) => {
      const before = store.readCount;
      await run();
      return store.readCount - before;
    },
    observeStoreFailure: async (run) => {
      const storeError = Object.assign(
        new Error(BROKEN_ADMIN_GUARD_ACCOUNTS_STORE_MESSAGE),
        { code: 2 },
      );
      const port = new MongoAdminGuardAccountsAdapter(
        brokenAdminGuardAccountsConnection(storeError) as never,
      );
      return { result: await run(port), storeError };
    },
  };
});
