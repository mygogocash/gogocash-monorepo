import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  MongoTransactionAdapter,
  isMongoDuplicateKey,
} from 'src/data-access/transaction.mongo.adapter';

import { MongoOfferCreateAdapter } from './offer-create.mongo.adapter';
import { describeOfferCreatePortContract } from './offer-create.port.contract';
import {
  BROKEN_OFFER_CREATE_STORE_MESSAGE,
  brokenOfferCreateStores,
  fakeOfferCreateStores,
} from './testing/fake-offer-create-store';

/**
 * The admin offer create port's contract on in-memory stand-ins (#6463 Part
 * 16). CI runs this file; `offer-create.port.contract.mongo.spec.ts` runs the
 * same suite on a real replica set and skips in CI.
 *
 * The real adapter runs over an offer model that has only the calls it
 * sends, and the real `MongoTransactionAdapter` over a connection whose
 * sessions keep a transaction's writes apart until it commits (see
 * `testing/fake-offer-create-store.ts`).
 */
describe('MongoOfferCreateAdapter on the fake store (CI)', () => {
  const stores = fakeOfferCreateStores();

  describeOfferCreatePortContract('fake store', () => ({
    port: () => new MongoOfferCreateAdapter(stores.offerModel as never),
    transactions: () => new MongoTransactionAdapter(stores.connection as never),
    reset: async () => stores.clear(),
    insert: async (rows) => stores.insert(rows),
    stored: async () => stores.stored(),
    idOf: (hex) => new Types.ObjectId(hex),
    brokenPort: () =>
      new MongoOfferCreateAdapter(
        brokenOfferCreateStores().offerModel as never,
      ),
    isStoreDownError: (error) =>
      error instanceof Error &&
      error.message === BROKEN_OFFER_CREATE_STORE_MESSAGE,
    isStoreDuplicate: (error) =>
      error instanceof Error &&
      !(error instanceof DuplicateKeyError) &&
      isMongoDuplicateKey(error),
  }));
});
