import { MongoBrandReadAdapter } from './brand-read.mongo.adapter';
import { describeBrandReadPortContract } from './brand-read.port.contract';
import { FakeBrandReadStore } from './testing/fake-brand-read-store';

/**
 * #6464 Parts 4 and 7: the brand read contract on the real MongoDB adapter over the
 * in-memory collections, as a plain spec, so CI runs the adapter's queries
 * (the real-MongoDB leg skips in CI).
 */
const store = new FakeBrandReadStore();

describeBrandReadPortContract('fake store', () => ({
  port: () =>
    new MongoBrandReadAdapter(
      store.brands as never,
      store.offers as never,
      store.feeRates as never,
      store.routes as never,
    ),
  brokenPort: () =>
    new MongoBrandReadAdapter(
      store.brokenBrands as never,
      store.brokenOffers as never,
      store.brokenFeeRates as never,
      store.brokenRoutes as never,
    ),
  reset: async () => store.reset(),
  storeBrands: async (...rows) => store.brands.insert(rows),
  storePrograms: async (...rows) => store.offers.insert(rows),
  storeFeeRates: async (...rows) => store.feeRates.insert(rows),
  storeRoutes: async (...rows) => store.routes.insert(rows),
  inAbortedTransaction: (brand, fn, programs) =>
    store.inAbortedTransaction(brand, fn, programs),
}));
