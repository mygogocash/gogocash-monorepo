import { Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoMissingOrdersAdapter } from './missing-orders.mongo.adapter';
import { describeMissingOrdersPortContract } from './missing-orders.port.contract';
import {
  BROKEN_MISSING_ORDERS_STORE_MESSAGE,
  brokenMissingOrdersModel,
  fakeMissingOrdersStores,
} from './testing/fake-missing-orders-store';

/**
 * #6402 Part 33: the missing-orders port's contract on the real MongoDB
 * adapter over in-memory stand-ins for its five models and its connection
 * (`testing/fake-missing-orders-store.ts`), so the contract runs in CI, where
 * the real-MongoDB spec skips.
 */
describeMissingOrdersPortContract('in-memory stand-ins (CI)', () => {
  const stores = fakeMissingOrdersStores();
  return {
    port: () =>
      new MongoMissingOrdersAdapter(
        stores.claimModel as never,
        stores.offerModel as never,
        stores.userModel as never,
        stores.conversionModel as never,
        stores.feeRateModel as never,
      ),
    transactions: () => new MongoTransactionAdapter(stores.connection as never),
    reset: async () => stores.clear(),
    insert: async (rows) => stores.insert(rows),
    storedClaims: async () => stores.storedClaims(),
    idOf: (hex) => new Types.ObjectId(hex),
    hexOf: (id) => (id as Types.ObjectId).toHexString(),
    brokenPort: () =>
      new MongoMissingOrdersAdapter(
        brokenMissingOrdersModel() as never,
        brokenMissingOrdersModel() as never,
        brokenMissingOrdersModel() as never,
        brokenMissingOrdersModel() as never,
        brokenMissingOrdersModel() as never,
      ),
    isStoreDownError: (error) =>
      error instanceof Error &&
      error.message === BROKEN_MISSING_ORDERS_STORE_MESSAGE,
  };
});
