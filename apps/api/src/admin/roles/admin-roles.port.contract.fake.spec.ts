import { Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoAdminRolesAdapter } from './admin-roles.mongo.adapter';
import { describeAdminRolesPortContract } from './admin-roles.port.contract';
import {
  BROKEN_ADMIN_ROLES_STORE_MESSAGE,
  brokenAdminRolesModels,
  fakeAdminRolesStore,
} from './testing/fake-admin-roles-store';

/**
 * #6402 Part 18: the admin roles port's contract on the real MongoDB adapter
 * and the real transaction runner, over an in-memory stand-in for the two
 * models and the connection (`testing/fake-admin-roles-store.ts`), so the
 * contract runs in CI, where the real-MongoDB spec skips. Rows are stored
 * with ObjectId ids, as MongoDB holds them.
 */
describeAdminRolesPortContract('in-memory stand-in (CI)', () => {
  const store = fakeAdminRolesStore();
  const withId = <T extends { _id: string }>(rows: T[]) =>
    rows.map((row) => ({ ...row, _id: new Types.ObjectId(row._id) }));
  return {
    port: () =>
      new MongoAdminRolesAdapter(
        store.roleModel as never,
        store.userAdminModel as never,
      ),
    transactions: () => new MongoTransactionAdapter(store.connection as never),
    reset: async () => store.clear(),
    storeRoles: async (rows) => store.insertRoles(withId(rows)),
    storeAccounts: async (rows) => store.insertAccounts(withId(rows)),
    storedRoles: async () => store.storedRoles(),
    idOf: (hex) => new Types.ObjectId(hex),
    brokenPort: () => {
      const broken = brokenAdminRolesModels();
      return new MongoAdminRolesAdapter(
        broken.roleModel as never,
        broken.userAdminModel as never,
      );
    },
    isStoreDownError: (error) =>
      error instanceof Error &&
      error.message === BROKEN_ADMIN_ROLES_STORE_MESSAGE,
  };
});
