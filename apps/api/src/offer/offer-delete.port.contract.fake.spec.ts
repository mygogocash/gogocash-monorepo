import { Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoOfferDeleteAdapter } from './offer-delete.mongo.adapter';
import { describeOfferDeletePortContract } from './offer-delete.port.contract';
import {
  BROKEN_OFFER_DELETE_STORE_MESSAGE,
  type FakeOfferDeleteModels,
  brokenOfferDeleteStores,
  fakeOfferDeleteStores,
} from './testing/fake-offer-delete-store';

/**
 * The programme delete port's contract on in-memory stand-ins (#6463 Part
 * 17). CI runs this file; `offer-delete.port.contract.mongo.spec.ts` runs the
 * same suite on a real replica set and skips in CI.
 *
 * The real adapter runs over eight models that have only the calls it sends,
 * and the real `MongoTransactionAdapter` over a connection whose sessions read
 * a snapshot and keep a transaction's writes apart until it commits (see
 * `testing/fake-offer-delete-store.ts`).
 */

const adapterOver = (models: FakeOfferDeleteModels) =>
  new MongoOfferDeleteAdapter(
    models.offerModel as never,
    models.favoriteOfferModel as never,
    models.topBrandConfigModel as never,
    models.searchBoostModel as never,
    models.conversionModel as never,
    models.trackingTapModel as never,
    models.deeplinkModel as never,
    models.missionOrderModel as never,
  );

describe('MongoOfferDeleteAdapter on the fake stores (CI)', () => {
  const stores = fakeOfferDeleteStores();

  describeOfferDeletePortContract('fake stores', () => ({
    port: () => adapterOver(stores),
    transactions: () => new MongoTransactionAdapter(stores.connection as never),
    reset: async () => stores.clear(),
    insert: async (collection, rows) => stores.insert(collection, rows),
    stored: async (collection) => stores.stored(collection),
    idOf: (hex) => new Types.ObjectId(hex),
    brokenPort: () => adapterOver(brokenOfferDeleteStores()),
    isStoreDownError: (error) =>
      error instanceof Error &&
      error.message === BROKEN_OFFER_DELETE_STORE_MESSAGE,
  }));
});
