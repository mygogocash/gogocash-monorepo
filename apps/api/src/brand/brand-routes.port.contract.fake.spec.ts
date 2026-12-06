import { Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoBrandRoutesAdapter } from './brand-routes.mongo.adapter';
import { describeBrandRoutesPortContract } from './brand-routes.port.contract';
import {
  BROKEN_BRAND_ROUTES_STORE_MESSAGE,
  brokenBrandRoutesStores,
  fakeBrandRoutesStores,
} from './testing/fake-brand-routes-store';

/**
 * The brand routes port's contract on in-memory stand-ins (#6464 Part 8).
 * CI runs this file; `brand-routes.port.contract.mongo.spec.ts` runs the
 * same suite on a real replica set and skips in CI.
 *
 * The real adapter runs over models that have only the calls it sends, and
 * the real `MongoTransactionAdapter` over a connection whose sessions keep a
 * transaction's writes apart until it commits (see
 * `testing/fake-brand-routes-store.ts`).
 */
describe('MongoBrandRoutesAdapter on the fake store (CI)', () => {
  const stores = fakeBrandRoutesStores();

  describeBrandRoutesPortContract('fake store', () => ({
    port: () =>
      new MongoBrandRoutesAdapter(
        stores.brandRouteModel as never,
        stores.brandModel as never,
        stores.offerModel as never,
      ),
    transactions: () => new MongoTransactionAdapter(stores.connection as never),
    reset: async () => stores.clear(),
    insert: async (rows) => stores.insert(rows),
    stored: async (collection) => stores.stored(collection),
    idOf: (hex) => new Types.ObjectId(hex),
    brokenPort: () => {
      const broken = brokenBrandRoutesStores();
      return new MongoBrandRoutesAdapter(
        broken.brandRouteModel as never,
        broken.brandModel as never,
        broken.offerModel as never,
      );
    },
    isStoreDownError: (error) =>
      error instanceof Error &&
      error.message === BROKEN_BRAND_ROUTES_STORE_MESSAGE,
  }));
});
