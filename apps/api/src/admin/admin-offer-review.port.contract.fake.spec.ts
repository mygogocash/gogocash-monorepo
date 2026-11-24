import { plainRows } from 'src/offer/offer-plain-rows';

import { MongoAdminOfferReviewAdapter } from './admin-offer-review.mongo.adapter';
import { describeAdminOfferReviewPortContract } from './admin-offer-review.port.contract';
import {
  FakeOfferReviewStore,
  hydratedRow,
} from './testing/fake-offer-review-models';

/**
 * #6402 Part 42: the admin offer review port's contract in CI. The REAL
 * MongoDB adapter runs over in-memory stand-ins for its four models, so the
 * adapter's own calls are part of the CI gate;
 * `admin-offer-review.port.contract.mongo.spec.ts` runs the same contract on
 * a real replica set.
 */
const store = FakeOfferReviewStore.working();
const broken = FakeOfferReviewStore.broken();

const adapterOn = (on: FakeOfferReviewStore) =>
  new MongoAdminOfferReviewAdapter(
    on.offerModel as never,
    on.feeRateModel as never,
    on.involveShopModel as never,
    on.termsModel as never,
  );

const textRow = (row: unknown) =>
  plainRows([row])[0] as Record<string, unknown>;

describeAdminOfferReviewPortContract('fake models', () => ({
  port: () => adapterOn(store),
  reset: async () => store.reset(),
  store: async (kind, ...rows) => store.insert(kind, rows),
  stored: async (kind) => store[kind].map(textRow),
  asRead: (kind, row) => textRow(hydratedRow(kind, row)),
  brokenPort: () => adapterOn(broken),
}));
