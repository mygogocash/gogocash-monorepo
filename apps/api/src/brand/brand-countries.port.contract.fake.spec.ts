import { MongoBrandCountriesAdapter } from './brand-countries.mongo.adapter';
import { describeBrandCountriesPortContract } from './brand-countries.port.contract';
import { FakeBrandCountriesStore } from './testing/fake-brand-countries-store';

/**
 * #6464 Part 3: the brand countries contract on the real MongoDB adapter over
 * the in-memory collections, as a plain spec, so CI runs the adapter's
 * queries (the real-MongoDB leg skips in CI).
 */
const store = new FakeBrandCountriesStore();

describeBrandCountriesPortContract('fake store', () => ({
  port: () =>
    new MongoBrandCountriesAdapter(
      store.brands as never,
      store.offers as never,
    ),
  brokenPort: () =>
    new MongoBrandCountriesAdapter(
      store.brokenBrands as never,
      store.brokenOffers as never,
    ),
  reset: async () => store.reset(),
  storeBrands: async (...rows) => store.brands.insert(rows),
  storePrograms: async (...rows) => store.offers.insert(rows),
  storedBrands: async () => store.brands.snapshot(),
  run: (fn) => store.run(fn),
}));
