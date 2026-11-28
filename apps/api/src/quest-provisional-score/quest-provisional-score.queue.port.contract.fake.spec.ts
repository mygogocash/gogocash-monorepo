import { MongoQuestProvisionalScoreQueueAdapter } from './quest-provisional-score.queue.mongo.adapter';
import { describeQueuePortContract } from './quest-provisional-score.queue.port.contract';
import {
  FAKE_STORE_DOWN,
  FakeQuestScoreStore,
  FakeScoreTransactions,
} from './testing/fake-quest-score-store';

/**
 * #6403 Part 5: the queue port's contract on the in-memory stand-in, which
 * PR CI runs (the MongoDB leg needs a replica set). The real adapter runs
 * over the stand-in's models, and its transaction token is a real MongoDB
 * token over the stand-in's session, so the adapter's `mongoSessionOf` is
 * what the transaction cases check.
 */
const store = new FakeQuestScoreStore();
const models = () => ({
  conversion: store.model('conversions'),
  quest: store.model('quests'),
  job: store.model('jobs'),
  lease: store.model('leases'),
  state: store.model('states'),
});

describeQueuePortContract('stand-in', () => ({
  port: () => MongoQuestProvisionalScoreQueueAdapter.fromModels(models()),
  transactions: () => new FakeScoreTransactions(store),
  reset: async () => store.reset(),
  seed: async (collection, rows) => store.seed(collection, rows),
  rows: async (collection) => store.rows(collection),
  brokenPort: () => {
    for (const collection of [
      'quests',
      'conversions',
      'jobs',
      'leases',
      'states',
    ] as const) {
      store.fail(collection);
    }
    return MongoQuestProvisionalScoreQueueAdapter.fromModels(models());
  },
  isStoreFailure: (error) =>
    error instanceof Error && error.message === FAKE_STORE_DOWN,
}));
