import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoAdminCategoryAdapter } from './admin-category.mongo.adapter';
import { describeAdminCategoryPortContract } from './admin-category.port.contract';
import {
  FakeCategoryStore,
  categoryAsRead,
  isFakeStoreDown,
} from './testing/fake-admin-category-models';

/**
 * #6402 Part 28: the admin category port's contract in CI. The REAL MongoDB
 * adapter runs over an in-memory stand-in for its model, and the real
 * `MongoTransactionAdapter` over its connection, so the adapter's own calls
 * and its use of the transaction token are part of the CI gate;
 * `admin-category.port.contract.mongo.spec.ts` runs the same contract on a
 * real replica set.
 */
const store = FakeCategoryStore.working();
const broken = FakeCategoryStore.broken();

const adapterOn = (on: FakeCategoryStore) =>
  new MongoAdminCategoryAdapter(on.categoryModel as never);

describeAdminCategoryPortContract('fake model', () => ({
  port: () => adapterOn(store),
  transactions: () => new MongoTransactionAdapter(store.connection as never),
  reset: async () => store.reset(),
  store: async (...rows) => store.insert(rows),
  stored: async () => store.rows(),
  asRead: (row) => categoryAsRead(row),
  brokenPort: () => adapterOn(broken),
  isStoreFailure: (error) => isFakeStoreDown(error),
  // The model's cast of `_id` (a read) and the adapter's own ObjectId (a
  // write) refuse the id, as Mongoose and bson do.
  isRefusedId: (error) =>
    error instanceof Error &&
    (error.name === 'CastError' || error.name === 'BSONError'),
}));
