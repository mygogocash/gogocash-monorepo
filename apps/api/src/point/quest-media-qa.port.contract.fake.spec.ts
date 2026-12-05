import { createConnection, mongo, Types, type Collection } from 'mongoose';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { MongoQuestMediaQaAdapter } from './quest-media-qa.mongo.adapter';
import { describeQuestMediaQaPortContract } from './quest-media-qa.port.contract';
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
 * The quest media QA port contract in CI (#6403 Part 12c). The real
 * `MongoQuestMediaQaAdapter` runs over real Mongoose models, so the queries,
 * casts, timestamps and hydration are Mongoose's own; only each model's
 * driver collection is an in-memory stand-in. The stand-in sees the
 * BSON-shaped filters and updates Mongoose sends and compares values as
 * MongoDB does (`mongoFilterMatches`). Its single reads and lists answer only
 * a read sent to the primary, as the real-MongoDB suite proves with a model
 * that reads from a secondary. `quest-media-qa.port.contract.mongo.spec.ts`
 * runs the same suite on a real MongoDB and skips in CI.
 */
type Row = Record<string, unknown>;

function copy(row: Row): Row {
  return mongo.BSON.deserialize(mongo.BSON.serialize(row));
}

function readsPrimary(options?: { readPreference?: unknown }): boolean {
  const preference = options?.readPreference as
    string | { mode?: string } | undefined;
  const mode = typeof preference === 'string' ? preference : preference?.mode;
  return mode === 'primary';
}

function isEqOperand(value: unknown): value is { $eq: unknown } {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).join() === '$eq'
  );
}

/**
 * A filter as MongoDB reads it. A field's `{ $eq: value }` (the service's
 * `mongoEq`) of a scalar, a date or an ObjectId matches as the bare value
 * does, so it is read that way; `mongoFilterMatches` reads the rest.
 */
function matches(row: Row, filter: Row): boolean {
  const read = (each: Row): Row =>
    Object.fromEntries(
      Object.entries(each).map(([key, condition]) => {
        if (key === '$or' || key === '$and') {
          return [key, (condition as Row[]).map(read)];
        }
        if (isEqOperand(condition)) {
          if (Array.isArray(condition.$eq)) {
            throw new Error('stand-in reads $eq of a scalar only');
          }
          return [key, condition.$eq];
        }
        return [key, condition];
      }),
    );
  return mongoFilterMatches(row, read(filter));
}

function sortById(rows: Row[]): Row[] {
  return [...rows].sort((a, b) =>
    (a._id as Types.ObjectId)
      .toHexString()
      .localeCompare((b._id as Types.ObjectId).toHexString()),
  );
}

/**
 * One update of a matched row, as MongoDB applies it: `$set`, and
 * `$setOnInsert` (the model's `createdAt`) ignored because nothing is
 * inserted. Any other operator throws.
 */
function applyUpdate(row: Row, update: Row): Row {
  const next = copy(row);
  for (const [operator, fields] of Object.entries(update)) {
    if (operator === '$set') Object.assign(next, fields as Row);
    else if (operator !== '$setOnInsert') {
      throw new Error(`stand-in does not apply ${operator}`);
    }
  }
  return next;
}

function standIn(collection: Collection, refused?: Error) {
  let rows: Row[] = [];
  const checkAvailable = () => {
    if (refused) throw refused;
  };
  const matching = (filter: unknown) =>
    rows.filter((row) => matches(row, filter as Row));

  jest
    .spyOn(collection, 'findOne')
    .mockImplementation(async (filter, options) => {
      checkAvailable();
      if (!readsPrimary(options)) {
        throw new Error(`the secondary has no ${collection.collectionName}`);
      }
      const row = matching(filter)[0];
      return (row ? copy(row) : null) as never;
    });
  jest.spyOn(collection, 'find').mockImplementation(
    (filter, options) =>
      ({
        toArray: async () => {
          checkAvailable();
          if (!readsPrimary(options)) {
            throw new Error(
              `the secondary has no ${collection.collectionName}`,
            );
          }
          if (options?.sort !== undefined || options?.limit !== undefined) {
            throw new Error('stand-in lists without a sort or a limit only');
          }
          return matching(filter).map(copy);
        },
      }) as never,
  );
  jest
    .spyOn(collection, 'countDocuments')
    .mockImplementation(async (filter) => {
      checkAvailable();
      return matching(filter).length;
    });
  jest
    .spyOn(collection, 'findOneAndUpdate')
    // The driver's overloads hide the options argument Mongoose passes.
    .mockImplementation((async (
      filter: Row,
      update: Row,
      options?: { upsert?: boolean; returnDocument?: string },
    ) => {
      checkAvailable();
      if (options?.upsert || options?.returnDocument !== 'after') {
        throw new Error(
          'stand-in answers only non-upserting returnDocument after',
        );
      }
      const index = rows.findIndex((row) => matches(row, filter));
      if (index < 0) return null;
      rows[index] = applyUpdate(rows[index], update);
      return copy(rows[index]);
    }) as never);
  jest.spyOn(collection, 'findOneAndDelete').mockImplementation((async (
    filter: Row,
  ) => {
    checkAvailable();
    const index = rows.findIndex((row) => matches(row, filter));
    if (index < 0) return null;
    const [deleted] = rows.splice(index, 1);
    return copy(deleted);
  }) as never);
  jest.spyOn(collection, 'deleteMany').mockImplementation(async (filter) => {
    checkAvailable();
    const before = rows.length;
    rows = rows.filter((row) => !matches(row, filter as Row));
    return { acknowledged: true, deletedCount: before - rows.length };
  });

  return {
    reset: () => {
      rows = [];
    },
    insert: (list: Row[] = []) => {
      for (const row of list) rows.push(copy(row));
    },
    stored: () => sortById(rows.map(copy)),
  };
}

/** A schema that sends no command of its own: no buffering, no collection build. */
function quiet<T extends { clone(): T; set(key: string, value: unknown): T }>(
  schema: T,
): T {
  const clone = schema.clone();
  clone.set('bufferCommands', false);
  clone.set('autoCreate', false);
  return clone;
}

describe('Quest media QA port over in-memory collections', () => {
  const connection = createConnection();
  const commandSchema = quiet(QuestMediaWriteCommandSchema);
  const questSchema = quiet(QuestSchema);
  const cleanupSchema = quiet(QuestMediaCleanupSchema);
  const commands = connection.model(QuestMediaWriteCommand.name, commandSchema);
  const quests = connection.model(Quest.name, questSchema);
  const tombstones = connection.model(QuestMediaCleanup.name, cleanupSchema);
  const brokenCommands = connection.model(
    'RefusedQuestMediaWriteCommand',
    commandSchema,
    'refused_commands',
  );
  const brokenQuests = connection.model(
    'RefusedQuest',
    questSchema,
    'refused_quests',
  );
  const brokenTombstones = connection.model(
    'RefusedQuestMediaCleanup',
    cleanupSchema,
    'refused_tombstones',
  );
  const refused = new Error('the QA store refused the operation');
  const stores = {
    commands: standIn(commands.collection),
    quests: standIn(quests.collection),
    tombstones: standIn(tombstones.collection),
  };
  for (const model of [brokenCommands, brokenQuests, brokenTombstones]) {
    standIn(model.collection, refused);
  }

  afterAll(async () => {
    jest.restoreAllMocks();
    await connection.close();
  });

  describeQuestMediaQaPortContract('in-memory stand-in', () => ({
    port: () =>
      new MongoQuestMediaQaAdapter(
        commands as never,
        quests as never,
        tombstones as never,
      ),
    brokenPort: () =>
      new MongoQuestMediaQaAdapter(
        brokenCommands as never,
        brokenQuests as never,
        brokenTombstones as never,
      ),
    refusal: () => ({ name: refused.name, message: refused.message }),
    reset: async () => {
      for (const store of Object.values(stores)) store.reset();
    },
    seed: async (rows) => {
      stores.commands.insert(rows.commands);
      stores.quests.insert(rows.quests);
      stores.tombstones.insert(rows.tombstones);
    },
    stored: async () => ({
      commands: stores.commands.stored(),
      quests: stores.quests.stored(),
      tombstones: stores.tombstones.stored(),
    }),
  }));
});
