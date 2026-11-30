import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';

import { MongoQuestProvisionalScoreOperatorAdapter } from './quest-provisional-score.operator.mongo.adapter';
import {
  describeOperatorEvidenceContract,
  type EvidenceCollection,
} from './quest-provisional-score.operator.port.contract';
import {
  FAKE_STORE_DOWN,
  FakeQuestScoreStore,
} from './testing/fake-quest-score-store';

type Row = Record<string, unknown>;
const store = new FakeQuestScoreStore();

function adapter(source: FakeQuestScoreStore) {
  const connection = {
    db: {
      collection(name: EvidenceCollection) {
        return {
          find(filter: Row, options: { projection?: Row; session?: unknown }) {
            const query = source
              .model(name)
              .find(filter, options.projection, options)
              .lean();
            const cursor = {
              sort(spec: Row) {
                query.sort(spec);
                return cursor;
              },
              toArray: () => query.exec(),
            };
            return cursor;
          },
        };
      },
    },
  };
  const projections = {
    aggregate(pipeline: Row[]) {
      let session: unknown;
      return {
        session(value: unknown) {
          session = value;
        },
        then(
          resolve: (rows: Row[]) => unknown,
          reject: (error: unknown) => unknown,
        ) {
          return source
            .model('projections')
            .aggregate(pipeline, session)
            .then(resolve, reject);
        },
      };
    },
  };
  return new MongoQuestProvisionalScoreOperatorAdapter(
    connection as never,
    projections as never,
  );
}

describeOperatorEvidenceContract('stand-in', () => ({
  port: () => adapter(store),
  reset: async () => store.reset(),
  seed: async (fixtures) => {
    for (const [key, rows] of Object.entries(fixtures)) {
      store.seed(key as EvidenceCollection, rows);
    }
  },
  withAbortedSeed: async (fixtures, read) => {
    const session = store.startSession();
    try {
      for (const [key, rows] of Object.entries(fixtures)) {
        store.bucket(key as EvidenceCollection, session).push(...rows);
      }
      await read(mongoTokenFor(session as never));
    } finally {
      session.transaction = undefined;
    }
  },
  withFailedMoneyRead: async (collection, read) => {
    store.fail(collection);
    await read(FAKE_STORE_DOWN);
  },
  brokenPort: () => {
    const offline = new FakeQuestScoreStore();
    offline.fail('users');
    offline.fail('offers');
    offline.fail('projections');
    return adapter(offline);
  },
  isStoreFailure: (error) =>
    error instanceof Error && error.message === FAKE_STORE_DOWN,
}));
