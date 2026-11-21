import { Types } from 'mongoose';

import { MongoCategoryOrderAdapter } from './category-order.mongo.adapter';
import { describeCategoryOrderPortContract } from './category-order.port.contract';
import { FakeCategoryStore } from './testing/fake-category-store';

/**
 * #6402 Part 26: the category order port's contract in CI. The REAL MongoDB
 * adapter runs over an in-memory stand-in for its Category model, so the
 * adapter's own calls are part of the CI gate;
 * `category-order.port.contract.mongo.spec.ts` runs the same contract on a
 * real replica set.
 */
const store = new FakeCategoryStore();
const broken = FakeCategoryStore.broken();

const adapterOn = (on: FakeCategoryStore) =>
  new MongoCategoryOrderAdapter(on.categoryModel as never);

describeCategoryOrderPortContract('fake model', () => ({
  port: () => adapterOn(store),
  reset: async () => store.reset(),
  store: async (...rows) => store.insert(rows),
  stored: async () =>
    store
      .rowsOf()
      .map((row) => ({
        ...row,
        _id: (row._id as Types.ObjectId).toHexString(),
      }))
      .sort((a, b) => a._id.localeCompare(b._id)),
  brokenPort: () => adapterOn(broken),
  refusePosition: async (position) => store.refusePosition(position),
}));
