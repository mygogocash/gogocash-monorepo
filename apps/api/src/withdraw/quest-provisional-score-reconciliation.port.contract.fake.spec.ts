import { MongoQuestProvisionalScoreReconciliationAdapter } from './quest-provisional-score-reconciliation.mongo.adapter';
import { describeQuestProvisionalScoreReconciliationPortContract } from './quest-provisional-score-reconciliation.port.contract';
import {
  BROKEN_LEASE_STORE_CODE,
  fakeQuestProvisionalScoreLeaseStore,
} from './testing/fake-quest-provisional-score-lease-store';

/**
 * #6405 Part 19a: the quest provisional-score re-pull's lease port contract
 * on the real MongoDB adapter over an in-memory collection stand-in under the
 * real Mongoose model (`testing/fake-quest-provisional-score-lease-store.ts`),
 * so the contract runs in CI, where the real-MongoDB spec skips.
 */
describe('quest provisional-score re-pull lease on an in-memory collection', () => {
  const clean = fakeQuestProvisionalScoreLeaseStore();
  const broken = fakeQuestProvisionalScoreLeaseStore(true);

  afterAll(async () => {
    await clean.close();
    await broken.close();
  });

  describeQuestProvisionalScoreReconciliationPortContract('fake', () => ({
    port: () =>
      new MongoQuestProvisionalScoreReconciliationAdapter(clean.model),
    brokenPort: () =>
      new MongoQuestProvisionalScoreReconciliationAdapter(broken.model),
    reset: () => clean.reset(),
    store: (rows) => clean.store(rows),
    stored: () => clean.stored(),
    isStoreDownError: (error) =>
      (error as { code?: unknown } | null)?.code === BROKEN_LEASE_STORE_CODE,
  }));
});
