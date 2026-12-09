import { Types } from 'mongoose';

import { MongoAdminScopeAdapter } from './admin-scope.mongo.adapter';
import { AdminScopeService } from './admin-scope.service';
import { describeAdminScopeServiceOverStore } from './testing/admin-scope-service-cases';
import {
  brokenAdminScopeModels,
  fakeAdminScopeStore,
} from './testing/fake-admin-scope-store';

/**
 * #6402 Part 18b: `AdminScopeService` through the real adapter over the
 * in-memory stand-in for its two models (CI). The real-MongoDB leg is
 * `admin-scope.service.mongo.spec.ts`.
 */
describeAdminScopeServiceOverStore('in-memory stand-in (CI)', () => {
  const store = fakeAdminScopeStore();
  const withId = <T extends { _id: string }>(rows: T[]) =>
    rows.map((row) => ({ ...row, _id: new Types.ObjectId(row._id) }));
  return {
    service: () =>
      new AdminScopeService(
        new MongoAdminScopeAdapter(
          store.regionModel as never,
          store.userAdminModel as never,
        ),
      ),
    brokenService: () => {
      const broken = brokenAdminScopeModels();
      return new AdminScopeService(
        new MongoAdminScopeAdapter(
          broken.regionModel as never,
          broken.userAdminModel as never,
        ),
      );
    },
    accountsDownService: () =>
      new AdminScopeService(
        new MongoAdminScopeAdapter(
          store.regionModel as never,
          brokenAdminScopeModels().userAdminModel as never,
        ),
      ),
    reset: async () => store.clear(),
    storeRegions: async (rows) => store.insertRegions(withId(rows)),
    storeAccounts: async (rows) => store.insertAccounts(withId(rows)),
    storedRegions: async () => store.storedRegions(),
  };
});
