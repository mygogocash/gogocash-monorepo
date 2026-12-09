import mongoose, { Types } from 'mongoose';
import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';

import { MongoQuestProvisionalScoreOperatorAdapter } from './quest-provisional-score.operator.mongo.adapter';
import {
  describeOperatorEvidenceContract,
  type EvidenceCollection,
  type SeedCollection,
} from './quest-provisional-score.operator.port.contract';
import {
  FAKE_STORE_DOWN,
  FakeQuestScoreStore,
  type FakeCollection,
} from './testing/fake-quest-score-store';

type Row = Record<string, unknown>;
const store = new FakeQuestScoreStore();

/** A Mongoose query chain over one stand-in collection, as the adapter builds it. */
function chain(
  source: FakeQuestScoreStore,
  name: FakeCollection,
  filter: Row,
  single: boolean,
) {
  let fields: string | undefined;
  let order: unknown;
  let session: unknown;
  const query = {
    select(value: string) {
      fields = value;
      return query;
    },
    sort(value: unknown) {
      order = value;
      return query;
    },
    session(value: unknown) {
      session = value;
      return query;
    },
    lean() {
      const model = source.model(name);
      const read = single
        ? model.findOne(filter, fields, { session })
        : model.find(filter, fields, { session });
      if (order !== undefined) read.sort(order);
      return read.lean();
    },
  };
  return query;
}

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
  const quests = {
    findById(value: unknown) {
      // Mongoose casts the text of an ObjectId and refuses any other text.
      const cast =
        typeof value === 'string' ? new Types.ObjectId(value) : value;
      return chain(source, 'quests', { _id: cast }, true);
    },
    findOne(filter: Row) {
      return chain(source, 'quests', filter, true);
    },
  };
  const conversions = {
    find(filter: Row) {
      return chain(source, 'conversions', filter, false);
    },
  };
  const events = {
    create: (rows: Row[], options: { session?: unknown }) =>
      source.model('events').create(rows, options),
  };
  const states = {
    find(filter: Row) {
      return chain(source, 'states', filter, false);
    },
    create: (rows: Row[], options: { session?: unknown }) =>
      source.model('states').create(rows, options),
  };
  return new MongoQuestProvisionalScoreOperatorAdapter(
    connection as never,
    projections as never,
    quests as never,
    conversions as never,
    events as never,
    states as never,
  );
}

/** The fields of each seed collection's unique index, as a refusal names them. */
const UNIQUE_KEYS: Record<SeedCollection, string> = {
  events: 'event_key',
  states: 'conversion_id,projection_version,quest_id',
};

function isDuplicateOn(error: unknown, collection: SeedCollection): boolean {
  const refusal = error as { code?: unknown; keyValue?: object } | undefined;
  return (
    refusal?.code === 11000 &&
    Object.keys(refusal.keyValue ?? {})
      .sort()
      .join(',') === UNIQUE_KEYS[collection]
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
    offline.fail('quests');
    offline.fail('conversions');
    offline.fail('states');
    offline.fail('events');
    return adapter(offline);
  },
  isStoreFailure: (error) =>
    error instanceof Error && error.message === FAKE_STORE_DOWN,
  transaction: async (write, end) => {
    const session = store.startSession();
    try {
      await write(mongoTokenFor(session as never));
      if (end === 'commit') store.commit(session);
    } finally {
      session.transaction = undefined;
    }
  },
  stored: async (collection) => store.rows(collection),
  isDuplicate: isDuplicateOn,
  isRefusedRow: (error) => error instanceof mongoose.Error.ValidationError,
}));
