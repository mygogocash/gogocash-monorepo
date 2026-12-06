import mongoose, { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  MongoTransactionAdapter,
  isMongoDuplicateKey,
} from 'src/data-access/transaction.mongo.adapter';

import { MongoBrandWriteAdapter } from './brand-write.mongo.adapter';
import { describeBrandWritePortContract } from './brand-write.port.contract';
import {
  BROKEN_BRAND_WRITE_STORE_MESSAGE,
  brokenBrandWriteStores,
  fakeBrandWriteStores,
} from './testing/fake-brand-write-store';

/**
 * The brand write port's contract on in-memory stand-ins (#6464 Part 5). CI
 * runs this file; `brand-write.port.contract.mongo.spec.ts` runs the same
 * suite on a real replica set and skips in CI.
 *
 * The real adapter runs over a brand model that has only the calls it sends,
 * and the real `MongoTransactionAdapter` over a connection whose sessions
 * keep a transaction's writes apart until it commits (see
 * `testing/fake-brand-write-store.ts`).
 */
describe('MongoBrandWriteAdapter on the fake store (CI)', () => {
  const stores = fakeBrandWriteStores();

  describeBrandWritePortContract('fake store', () => ({
    port: () => new MongoBrandWriteAdapter(stores.brandModel as never),
    transactions: () => new MongoTransactionAdapter(stores.connection as never),
    reset: async () => stores.clear(),
    insert: async (rows) => stores.insert(rows),
    stored: async () => stores.stored(),
    idOf: (hex) => new Types.ObjectId(hex),
    brokenPort: () =>
      new MongoBrandWriteAdapter(brokenBrandWriteStores().brandModel as never),
    isStoreDownError: (error) =>
      error instanceof Error &&
      error.message === BROKEN_BRAND_WRITE_STORE_MESSAGE,
    isStoreDuplicate: (error) =>
      error instanceof Error &&
      !(error instanceof DuplicateKeyError) &&
      isMongoDuplicateKey(error),
    isRefusedValue: (error) =>
      error instanceof mongoose.Error.ValidationError ||
      (error instanceof Error && error.name === 'ValidationError'),
  }));
});
