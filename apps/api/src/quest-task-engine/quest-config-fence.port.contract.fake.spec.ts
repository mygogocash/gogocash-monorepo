import { isDeepStrictEqual } from 'node:util';

import { createConnection, mongo, Types, type Collection } from 'mongoose';
import {
  mongoSessionOf,
  mongoTokenFor,
} from 'src/data-access/transaction.mongo.adapter';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { projectFields } from 'src/test-support/project-fields';

import { MongoQuestConfigFenceAdapter } from './quest-config-fence.mongo.adapter';
import {
  describeQuestConfigFencePortContract,
  fenceFixtures,
  storedFreeze,
  type FenceFixtures,
} from './quest-config-fence.port.contract';
import {
  QuestAccountTransition,
  QuestAccountTransitionSchema,
} from './schemas/quest-account-transition.schema';
import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from './schemas/quest-conversion-transition.schema';
import {
  QuestSourceConfigFence,
  QuestSourceConfigFenceSchema,
} from './schemas/quest-source-config-fence.schema';
import {
  QuestTaskProgress,
  QuestTaskProgressSchema,
} from './schemas/quest-task-progress.schema';

type Row = Record<string, unknown>;

class StandInSession {
  readonly transaction = { isActive: true };
  readonly writes = new Set<() => void>();
}

function bsonCopy<T extends Row>(row: T): T {
  return mongo.BSON.deserialize(mongo.BSON.serialize(row)) as T;
}

// Keep Mongoose's query and hydration behavior. The collection stand-in
// sees the BSON-shaped filters and never casts stored values to make a match.
function standIn<T extends Row>(collection: Collection) {
  let committed: T[] = [];
  const overlays = new WeakMap<
    StandInSession,
    { rows: T[]; commit: () => void }
  >();

  function rowsFor(session: unknown, write = false) {
    if (session == null) return committed;
    if (!(session instanceof StandInSession) || !session.transaction.isActive) {
      throw new Error('expected an active stand-in session');
    }
    let working = overlays.get(session);
    if (!working) {
      const rows = committed.map(bsonCopy);
      working = {
        rows,
        commit: () => {
          committed = rows;
        },
      };
      overlays.set(session, working);
    }
    if (write) session.writes.add(working.commit);
    return working.rows;
  }

  function read(
    filter: Row,
    options?: { session?: unknown; projection?: Row },
  ) {
    return rowsFor(options?.session).filter((row) =>
      mongoFilterMatches(row, filter),
    );
  }

  function project(row: T, projection?: Row) {
    return bsonCopy(projection ? projectFields(row, projection)! : row);
  }

  jest.spyOn(collection, 'find').mockImplementation(
    (filter, options) =>
      ({
        toArray: async () =>
          read(filter, options).map((row) => project(row, options?.projection)),
      }) as never,
  );
  jest
    .spyOn(collection, 'findOne')
    .mockImplementation(async (filter, options) => {
      const [row] = read(filter, options);
      return row ? (project(row, options?.projection) as never) : null;
    });
  jest
    .spyOn(collection, 'updateOne')
    .mockImplementation(async (filter, update, options) => {
      if (
        options?.upsert ||
        Array.isArray(update) ||
        Object.keys(update).some(
          (op) => op !== '$inc' && op !== '$set' && op !== '$setOnInsert',
        )
      ) {
        throw new Error(
          'stand-in supports only non-upserting increments and sets',
        );
      }
      const rows = rowsFor(options?.session);
      const index = rows.findIndex((row) => mongoFilterMatches(row, filter));
      const row = rows[index];
      const result = { acknowledged: true, upsertedCount: 0, upsertedId: null };
      if (!row) {
        return { ...result, matchedCount: 0, modifiedCount: 0 };
      }
      const next = { ...row, ...update.$set };
      for (const [key, delta] of Object.entries(update.$inc ?? {})) {
        const previous = row[key] === undefined ? 0 : row[key];
        if (typeof previous !== 'number' || typeof delta !== 'number') {
          throw new Error('cannot increment a non-numeric field');
        }
        Object.assign(next, { [key]: previous + delta });
      }
      rowsFor(options?.session, true)[index] = next;
      return {
        ...result,
        matchedCount: 1,
        modifiedCount: Number(!isDeepStrictEqual(row, next)),
      };
    });

  return {
    reset: () => {
      committed = [];
    },
    rows: () => committed.map(bsonCopy),
    insert(rows: T[], session?: unknown) {
      if (!rows.length) return;
      rowsFor(session, true).push(
        ...rows.map((row) => bsonCopy({ _id: new Types.ObjectId(), ...row })),
      );
    },
  };
}

function withObjectId<T extends { _id: string }>(row: T) {
  return { ...row, _id: new Types.ObjectId(row._id) };
}

const connection = createConnection();
const questModel = connection.model(Quest.name, QuestSchema);
const fenceModel = connection.model(
  QuestSourceConfigFence.name,
  QuestSourceConfigFenceSchema,
);
const progressModel = connection.model(
  QuestTaskProgress.name,
  QuestTaskProgressSchema,
);
const pointModel = connection.model(Point.name, PointSchema);
const accountModel = connection.model(
  QuestAccountTransition.name,
  QuestAccountTransitionSchema,
);
const conversionModel = connection.model(
  QuestConversionTransition.name,
  QuestConversionTransitionSchema,
);
const quests = standIn<
  Omit<FenceFixtures['quests'][number], '_id'> & { _id: Types.ObjectId }
>(questModel.collection);
const fences = standIn<FenceFixtures['fences'][number]>(fenceModel.collection);
const progress = standIn<{ quest_id: Types.ObjectId }>(
  progressModel.collection,
);
const points = standIn<FenceFixtures['points'][number]>(pointModel.collection);
const accounts = standIn<FenceFixtures['accounts'][number]>(
  accountModel.collection,
);
const conversions = standIn<FenceFixtures['conversions'][number]>(
  conversionModel.collection,
);
const port = new MongoQuestConfigFenceAdapter(
  questModel,
  fenceModel,
  progressModel,
  pointModel,
  accountModel,
  conversionModel,
);

function insert(rows: Partial<FenceFixtures>, session?: unknown) {
  quests.insert((rows.quests ?? []).map(withObjectId), session);
  fences.insert(rows.fences ?? [], session);
  progress.insert(
    (rows.progress ?? []).map(({ quest_id }) => ({
      quest_id: new Types.ObjectId(quest_id),
    })),
    session,
  );
  points.insert(rows.points ?? [], session);
  accounts.insert(rows.accounts ?? [], session);
  conversions.insert(rows.conversions ?? [], session);
}

afterAll(async () => {
  await connection.close();
});

describeQuestConfigFencePortContract(
  'MongoQuestConfigFenceAdapter over collection stand-ins (CI)',
  () => ({
    port: () => port,
    async reset(overrides) {
      for (const store of [
        quests,
        fences,
        progress,
        points,
        accounts,
        conversions,
      ]) {
        store.reset();
      }
      insert({ ...fenceFixtures(), ...overrides });
    },
    async run(work) {
      const session = new StandInSession();
      try {
        const result = await work(mongoTokenFor(session as never));
        for (const commit of session.writes) commit();
        return result;
      } finally {
        session.transaction.isActive = false;
      }
    },
    async insert(rows, tx) {
      insert(rows, mongoSessionOf(tx));
    },
    async storedFences() {
      return fences.rows().sort((a, b) => a._id.localeCompare(b._id));
    },
    async storedFreeze(id) {
      return storedFreeze(
        quests.rows().find((row) => row._id.equals(id)) ?? null,
      );
    },
  }),
);
