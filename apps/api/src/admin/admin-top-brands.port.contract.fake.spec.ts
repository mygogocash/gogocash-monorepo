import { plainRows } from 'src/offer/offer-plain-rows';

import { MongoAdminTopBrandsAdapter } from './admin-top-brands.mongo.adapter';
import { describeAdminTopBrandsPortContract } from './admin-top-brands.port.contract';
import { FakeTopBrandStore } from './testing/fake-admin-top-brands-models';

/**
 * #6402 Part 27c: the admin Top brands port's contract in CI. The REAL MongoDB
 * adapter runs over in-memory stand-ins for its three models, so the adapter's
 * own calls are part of the CI gate; `admin-top-brands.port.contract.mongo.spec.ts`
 * runs the same contract on a real replica set.
 */
const store = FakeTopBrandStore.working();
const broken = FakeTopBrandStore.broken();

const adapterOn = (on: FakeTopBrandStore) =>
  new MongoAdminTopBrandsAdapter(
    on.configModel as never,
    on.offerModel as never,
    on.brandModel as never,
  );

const textRow = (row: unknown) =>
  plainRows([row])[0] as Record<string, unknown>;

describeAdminTopBrandsPortContract('fake models', () => ({
  port: () => adapterOn(store),
  reset: async () => store.reset(),
  store: async (kind, ...rows) => store.insert(kind, rows),
  stored: async (kind) => store[kind].map(textRow),
  brokenPort: () => adapterOn(broken),
}));
