import mongoose, { Types } from 'mongoose';

import { MongoAdminScopeAdapter } from './admin-scope.mongo.adapter';
import { describeAdminScopePortContract } from './admin-scope.port.contract';
import {
  BROKEN_ADMIN_SCOPE_STORE_MESSAGE,
  brokenAdminScopeModels,
  fakeAdminScopeStore,
} from './testing/fake-admin-scope-store';

/**
 * #6402 Part 18b: the admin scope port's contract on the real MongoDB
 * adapter, over an in-memory stand-in for its two models
 * (`testing/fake-admin-scope-store.ts`), so the contract runs in CI, where
 * the real-MongoDB spec skips. Rows are stored with ObjectId ids, as MongoDB
 * holds them.
 */
describeAdminScopePortContract('in-memory stand-in (CI)', () => {
  const store = fakeAdminScopeStore();
  const withId = <T extends { _id: string }>(rows: T[]) =>
    rows.map((row) => ({ ...row, _id: new Types.ObjectId(row._id) }));
  return {
    port: () =>
      new MongoAdminScopeAdapter(
        store.regionModel as never,
        store.userAdminModel as never,
      ),
    reset: async () => store.clear(),
    storeRegions: async (rows) => store.insertRegions(withId(rows)),
    storeAccounts: async (rows) => store.insertAccounts(withId(rows)),
    storedRegions: async () => store.storedRegions(),
    idOf: (hex) => new Types.ObjectId(hex),
    brokenPort: () => {
      const broken = brokenAdminScopeModels();
      return new MongoAdminScopeAdapter(
        broken.regionModel as never,
        broken.userAdminModel as never,
      );
    },
    isStoreDownError: (error) =>
      error instanceof Error &&
      error.message === BROKEN_ADMIN_SCOPE_STORE_MESSAGE,
    isMalformedIdError: (error) =>
      error instanceof mongoose.Error.CastError && error.path === '_id',
  };
});
