import { MongoCommerceCartAdapter } from './commerce-cart.mongo.adapter';
import { describeCommerceCartPortContract } from './commerce-cart.port.contract';
import { FakeCommerceCartStore } from './testing/fake-commerce-cart-store';

/**
 * #6464 Part K6: the member carts contract on the real MongoDB adapter over
 * the in-memory collection, as a plain spec, so CI runs the adapter's queries
 * (the real-MongoDB leg skips in CI).
 */
const store = FakeCommerceCartStore.working();
const broken = FakeCommerceCartStore.broken();

describeCommerceCartPortContract('fake store', () => ({
  port: () => new MongoCommerceCartAdapter(store.model as never),
  otherPort: () => new MongoCommerceCartAdapter(store.model as never),
  brokenPort: () => new MongoCommerceCartAdapter(broken.model as never),
  reset: async () => store.reset(),
  storeCarts: async (...rows) => store.insert(rows),
  storedCarts: async () => store.snapshot(),
}));
