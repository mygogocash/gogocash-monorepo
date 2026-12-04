import { MongoCatalogBannersAdapter } from './catalog-banners.mongo.adapter';
import { describeCatalogBannersPortContract } from './catalog-banners.port.contract';
import { FakeCatalogBannerStore } from './testing/fake-catalog-banner-store';

/**
 * #6464 Part K1: the catalog banners contract on the real MongoDB adapter
 * over the in-memory collection, as a plain spec, so CI runs the adapter's
 * queries (the real-MongoDB leg skips in CI).
 */
const store = FakeCatalogBannerStore.working();
const broken = FakeCatalogBannerStore.broken();

describeCatalogBannersPortContract('fake store', () => ({
  port: () => new MongoCatalogBannersAdapter(store.model as never),
  brokenPort: () => new MongoCatalogBannersAdapter(broken.model as never),
  reset: async () => store.reset(),
  storeBanners: async (...rows) => store.insert(rows),
  storedBanners: async () => store.snapshot(),
}));
