import { isDeepStrictEqual } from 'node:util';

import { createConnection, mongo, Types, type Collection } from 'mongoose';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { MongoQuestMediaCleanupAdapter } from './quest-media-cleanup.mongo.adapter';
import { describeQuestMediaCleanupPortContract } from './quest-media-cleanup.port.contract';
import { Quest, QuestSchema } from './schemas/quest.schema';
import {
  QuestMediaCleanup,
  QuestMediaCleanupSchema,
} from './schemas/quest-media-cleanup.schema';
import {
  QuestMediaWriteCommand,
  QuestMediaWriteCommandSchema,
} from './schemas/quest-media-write-command.schema';

/**
 * The quest media clean-up port contract in CI (#6403 Part 12a). The real
 * `MongoQuestMediaCleanupAdapter` runs over real Mongoose models, so the
 * queries, casts, timestamps and hydration are Mongoose's own; only each
 * model's driver collection is an in-memory stand-in. The stand-in sees the
 * BSON-shaped filters and updates Mongoose sends and compares values as
 * MongoDB does (`mongoFilterMatches`, plus `$elemMatch` and an ObjectId
 * `$gt`), never casting a stored value to make a match.
 * `quest-media-cleanup.port.contract.mongo.spec.ts` runs the same suite on a
 * real MongoDB and skips in CI.
 */
type Row = Record<string, unknown>;

function bsonCopy<T extends Row>(row: T): T {
  return mongo.BSON.deserialize(mongo.BSON.serialize(row)) as T;
}

function isOperand(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === 'object' &&
    !(value instanceof Types.ObjectId) &&
    !(value instanceof Date) &&
    !Array.isArray(value)
  );
}

function valueAt(row: Row, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (value, key) =>
        value !== null && typeof value === 'object'
          ? (value as Row)[key]
          : undefined,
      row,
    );
}

function setAt(row: Row, path: string, value: unknown) {
  const keys = path.split('.');
  let target = row;
  for (const key of keys.slice(0, -1)) {
    if (!isOperand(target[key])) target[key] = {};
    target = target[key] as Row;
  }
  target[keys[keys.length - 1]] = value;
}

function unsetAt(row: Row, path: string) {
  const keys = path.split('.');
  const parent = keys
    .slice(0, -1)
    .reduce<unknown>(
      (value, key) => (isOperand(value) ? value[key] : undefined),
      row,
    );
  if (isOperand(parent)) delete parent[keys[keys.length - 1]];
}

/** A filter over one row, as MongoDB reads it. */
function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Row[]).some((branch) => matches(row, branch));
    }
    if (key === '$and') {
      return (condition as Row[]).every((branch) => matches(row, branch));
    }
    if (isOperand(condition) && '$elemMatch' in condition) {
      const list = valueAt(row, key);
      return (
        Array.isArray(list) &&
        list.some((each) => matches(each as Row, condition.$elemMatch as Row))
      );
    }
    if (
      isOperand(condition) &&
      Object.keys(condition).join() === '$gt' &&
      condition.$gt instanceof Types.ObjectId
    ) {
      const value = valueAt(row, key);
      return (
        value instanceof Types.ObjectId &&
        value.toHexString() > condition.$gt.toHexString()
      );
    }
    return mongoFilterMatches(row, { [key]: condition });
  });
}

/** Applies one update document; throws on any operator MongoDB would read otherwise. */
function applyUpdate(row: Row, update: Row, inserting: boolean): Row {
  const next = bsonCopy(row);
  for (const [operator, fields] of Object.entries(update)) {
    for (const [path, value] of Object.entries(fields as Row)) {
      switch (operator) {
        case '$set':
          setAt(next, path, value);
          break;
        case '$setOnInsert':
          if (inserting) setAt(next, path, value);
          break;
        case '$unset':
          unsetAt(next, path);
          break;
        case '$inc': {
          const previous = valueAt(next, path) ?? 0;
          if (typeof previous !== 'number' || typeof value !== 'number') {
            throw new Error('cannot increment a non-numeric field');
          }
          setAt(next, path, previous + value);
          break;
        }
        default:
          throw new Error(`stand-in does not apply ${operator}`);
      }
    }
  }
  return next;
}

/** The equality fields of an upsert's filter, as the inserted row's seed. */
function upsertSeed(filter: Row): Row {
  const seed: Row = {};
  for (const [path, value] of Object.entries(filter)) {
    if (!path.startsWith('$') && !isOperand(value)) setAt(seed, path, value);
  }
  return seed;
}

function sortById(rows: Row[], sort?: unknown) {
  if (sort === undefined) return rows;
  if (!isDeepStrictEqual(sort, { _id: 1 })) {
    throw new Error('stand-in sorts by { _id: 1 } only');
  }
  return [...rows].sort((a, b) =>
    (a._id as Types.ObjectId)
      .toHexString()
      .localeCompare((b._id as Types.ObjectId).toHexString()),
  );
}

function standIn(collection: Collection, down: boolean) {
  let rows: Row[] = [];
  const refuse = () => {
    if (down) throw new Error('stand-in store is down');
  };
  const read = (filter: Row) =>
    rows.filter((row) => matches(row, filter)).map(bsonCopy);

  jest.spyOn(collection, 'createIndex').mockImplementation(async () => {
    refuse();
    return 'index' as never;
  });
  jest
    .spyOn(collection, 'countDocuments')
    .mockImplementation(async (filter) => {
      refuse();
      return read(filter as Row).length;
    });
  jest.spyOn(collection, 'find').mockImplementation(
    (filter, options) =>
      ({
        toArray: async () => {
          refuse();
          const found = sortById(read(filter as Row), options?.sort);
          return options?.limit ? found.slice(0, options.limit) : found;
        },
      }) as never,
  );
  jest.spyOn(collection, 'findOne').mockImplementation(async (filter) => {
    refuse();
    return (read(filter as Row)[0] ?? null) as never;
  });
  jest
    .spyOn(collection, 'updateOne')
    .mockImplementation(async (filter, update, options) => {
      refuse();
      const index = rows.findIndex((row) => matches(row, filter as Row));
      const result = { acknowledged: true, upsertedCount: 0, upsertedId: null };
      if (index < 0) {
        if (!options?.upsert) {
          return { ...result, matchedCount: 0, modifiedCount: 0 };
        }
        const inserted = applyUpdate(
          upsertSeed(filter as Row),
          update as Row,
          true,
        );
        inserted._id ??= new Types.ObjectId();
        rows.push(inserted);
        return {
          ...result,
          matchedCount: 0,
          modifiedCount: 0,
          upsertedCount: 1,
          upsertedId: inserted._id as never,
        };
      }
      const next = applyUpdate(rows[index], update as Row, false);
      const modified = !isDeepStrictEqual(rows[index], next);
      rows[index] = next;
      return { ...result, matchedCount: 1, modifiedCount: Number(modified) };
    });
  jest
    .spyOn(collection, 'findOneAndUpdate')
    // The driver's overloads hide the options argument Mongoose passes.
    .mockImplementation((async (
      filter: Row,
      update: Row,
      options?: { upsert?: boolean; returnDocument?: string },
    ) => {
      refuse();
      if (options?.upsert || options?.returnDocument !== 'after') {
        throw new Error(
          'stand-in answers only non-upserting returnDocument after',
        );
      }
      const index = rows.findIndex((row) => matches(row, filter));
      if (index < 0) return null;
      rows[index] = applyUpdate(rows[index], update, false);
      return bsonCopy(rows[index]);
    }) as never);

  return {
    reset: () => {
      rows = [];
    },
    rows: () => sortById(rows.map(bsonCopy), { _id: 1 }),
    insert(list: Row[] = []) {
      rows.push(...list.map((row) => bsonCopy(row)));
    },
  };
}

function storesOn(down: boolean) {
  const connection = createConnection();
  const tombstoneModel = connection.model(
    QuestMediaCleanup.name,
    QuestMediaCleanupSchema,
  );
  const commandModel = connection.model(
    QuestMediaWriteCommand.name,
    QuestMediaWriteCommandSchema,
  );
  const questModel = connection.model(Quest.name, QuestSchema);
  return {
    connection,
    tombstones: standIn(tombstoneModel.collection, down),
    commands: standIn(commandModel.collection, down),
    quests: standIn(questModel.collection, down),
    port: new MongoQuestMediaCleanupAdapter(
      tombstoneModel as never,
      commandModel as never,
      questModel as never,
    ),
  };
}

const live = storesOn(false);
const broken = storesOn(true);

afterAll(async () => {
  await live.connection.close();
  await broken.connection.close();
});

describeQuestMediaCleanupPortContract(
  'MongoQuestMediaCleanupAdapter over collection stand-ins (CI)',
  () => ({
    port: () => live.port,
    brokenPort: () => broken.port,
    async reset() {
      for (const store of [live.tombstones, live.commands, live.quests]) {
        store.reset();
      }
    },
    async seed(rows) {
      live.tombstones.insert(rows.tombstones);
      live.commands.insert(rows.commands);
      live.quests.insert(rows.quests);
    },
    async storedTombstones() {
      return live.tombstones.rows();
    },
  }),
);
