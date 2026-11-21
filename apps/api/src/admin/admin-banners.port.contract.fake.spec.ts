import { Types } from 'mongoose';

import { MongoAdminBannersAdapter } from './admin-banners.mongo.adapter';
import { describeAdminBannersPortContract } from './admin-banners.port.contract';
import { FakeBannerStore } from './testing/fake-admin-banner-models';

/**
 * #6402 Part 27: the admin banners port's contract in CI. The REAL MongoDB
 * adapter runs over in-memory stand-ins for its three models, so the
 * adapter's own calls are part of the CI gate;
 * `admin-banners.port.contract.mongo.spec.ts` runs the same contract on a
 * real replica set.
 */
const store = FakeBannerStore.working();
const broken = FakeBannerStore.broken();

const adapterOn = (on: FakeBannerStore) =>
  new MongoAdminBannersAdapter(
    on.homeModel as never,
    on.pageModel as never,
    on.legacyModel as never,
  );

describeAdminBannersPortContract('fake models', () => ({
  port: () => adapterOn(store),
  reset: async () => store.reset(),
  store: async (kind, ...rows) => store.insert(kind, rows),
  stored: async (kind) =>
    store.rowsOf(kind).map((row) => ({
      ...row,
      _id: row._id instanceof Types.ObjectId ? row._id.toHexString() : row._id,
    })),
  brokenPort: () => adapterOn(broken),
}));
