import { MongoCatalogProductsAdapter } from './catalog-products.mongo.adapter';
import { describeCatalogProductsPortContract } from './catalog-products.port.contract';
import { FakeCatalogProductStore } from './testing/fake-catalog-product-store';

/**
 * #6464 Part K2: the catalog products contract on the real MongoDB adapter
 * over the in-memory collection, as a plain spec, so CI runs the adapter's
 * queries (the real-MongoDB leg skips in CI).
 */
const store = FakeCatalogProductStore.working();
const broken = FakeCatalogProductStore.broken();

describeCatalogProductsPortContract('fake store', () => ({
  port: () => new MongoCatalogProductsAdapter(store.model as never),
  brokenPort: () => new MongoCatalogProductsAdapter(broken.model as never),
  reset: async () => store.reset(),
  storeProducts: async (...rows) => store.insert(rows),
}));
