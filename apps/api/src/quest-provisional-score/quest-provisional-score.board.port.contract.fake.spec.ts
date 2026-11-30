import { MongoQuestProvisionalScoreBoardAdapter } from './quest-provisional-score.board.mongo.adapter';
import { describeBoardPortContract } from './quest-provisional-score.board.port.contract';
import {
  FAKE_STORE_DOWN,
  FakeQuestScoreStore,
} from './testing/fake-quest-score-store';

/**
 * #6403 Part 5: the board port's contract on the in-memory stand-in, which
 * PR CI runs (the MongoDB leg needs a replica set). The real adapter runs
 * over the stand-in's models, so its queries are what the contract checks.
 */
const store = new FakeQuestScoreStore();
const models = () => ({
  quest: store.model('quests'),
  projection: store.model('projections'),
  job: store.model('jobs'),
  lease: store.model('leases'),
});

describeBoardPortContract('stand-in', () => ({
  port: () => MongoQuestProvisionalScoreBoardAdapter.fromModels(models()),
  reset: async () => store.reset(),
  seed: async (collection, rows) => store.seed(collection, rows),
  brokenPort: () => {
    for (const collection of [
      'quests',
      'users',
      'projections',
      'jobs',
      'leases',
    ] as const) {
      store.fail(collection);
    }
    return MongoQuestProvisionalScoreBoardAdapter.fromModels(models());
  },
  isStoreFailure: (error) =>
    error instanceof Error && error.message === FAKE_STORE_DOWN,
}));
