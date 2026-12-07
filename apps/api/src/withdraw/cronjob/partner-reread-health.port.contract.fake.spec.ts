import { MongoPartnerRereadHealthAdapter } from './partner-reread-health.mongo.adapter';
import { describePartnerRereadHealthPortContract } from './partner-reread-health.port.contract';
import {
  BROKEN_HEALTH_STORE_CODE,
  fakePartnerRereadHealthStore,
} from './testing/fake-partner-reread-health-store';

/**
 * #6405 Part 18: the partner re-read health port's contract on the real
 * MongoDB adapter over an in-memory collection stand-in under the real
 * Mongoose model (`testing/fake-partner-reread-health-store.ts`), so the
 * contract runs in CI, where the real-MongoDB spec skips.
 */
describe('partner re-read health rows on an in-memory collection', () => {
  const clean = fakePartnerRereadHealthStore();
  const broken = fakePartnerRereadHealthStore(true);

  afterAll(async () => {
    await clean.close();
    await broken.close();
  });

  describePartnerRereadHealthPortContract('fake', () => ({
    port: () => new MongoPartnerRereadHealthAdapter(clean.model),
    brokenPort: () => new MongoPartnerRereadHealthAdapter(broken.model),
    reset: () => clean.reset(),
    store: (rows) => clean.store(rows),
    stored: () => clean.stored(),
    isStoreDownError: (error) =>
      (error as { code?: unknown } | null)?.code === BROKEN_HEALTH_STORE_CODE,
  }));
});
