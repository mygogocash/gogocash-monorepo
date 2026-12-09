import { MongoCatalogProductsAdapter } from './catalog-products.mongo.adapter';
import { describeCatalogProductWritesPortContract } from './catalog-product-writes.port.contract';
import { FakeCatalogProductStore } from './testing/fake-catalog-product-store';

/**
 * #6464 Part K3: the catalog product writes contract on the real MongoDB
 * adapter over the in-memory collection, as a plain spec, so CI runs the
 * adapter's writes (the real-MongoDB leg skips in CI).
 */
const store = FakeCatalogProductStore.working();
const broken = FakeCatalogProductStore.broken();

describeCatalogProductWritesPortContract('fake store', () => ({
  port: () => new MongoCatalogProductsAdapter(store.model as never),
  brokenPort: () => new MongoCatalogProductsAdapter(broken.model as never),
  reset: async () => store.reset(),
  storeProducts: async (...rows) => store.insert(rows),
  storedProducts: async () => store.stored(),
  inTransaction: (outcome, work) =>
    store.inSession(outcome, (session) => work(session as never)),
}));
