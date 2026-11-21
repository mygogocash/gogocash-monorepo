import { plainRows } from 'src/offer/offer-plain-rows';

import { MongoAdminCuratedListsAdapter } from './admin-curated-lists.mongo.adapter';
import { describeAdminCuratedListsPortContract } from './admin-curated-lists.port.contract';
import {
  FakeCuratedStore,
  hydratedOffer,
} from './testing/fake-admin-curated-models';

/**
 * #6402 Part 27b: the admin curated-lists port's contract in CI. The REAL
 * MongoDB adapter runs over in-memory stand-ins for its two models, so the
 * adapter's own calls are part of the CI gate;
 * `admin-curated-lists.port.contract.mongo.spec.ts` runs the same contract on
 * a real replica set.
 */
const store = FakeCuratedStore.working();
const broken = FakeCuratedStore.broken();

const adapterOn = (on: FakeCuratedStore) =>
  new MongoAdminCuratedListsAdapter(
    on.railModel as never,
    on.offerModel as never,
  );

const textRow = (row: unknown) =>
  plainRows([row])[0] as Record<string, unknown>;

describeAdminCuratedListsPortContract('fake models', () => ({
  port: () => adapterOn(store),
  reset: async () => store.reset(),
  store: async (kind, ...rows) => store.insert(kind, rows),
  stored: async (kind) => store[kind].map(textRow),
  offerAsRead: (row) => textRow(hydratedOffer(row)),
  refuseDuplicateTitle: async (title) => {
    store.uniqueTitles.add(title);
    return async () => {
      store.uniqueTitles.delete(title);
    };
  },
  brokenPort: () => adapterOn(broken),
}));
