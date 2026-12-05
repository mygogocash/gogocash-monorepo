import { isDeepStrictEqual } from 'node:util';

import {
  createConnection,
  mongo,
  Types,
  type ClientSession,
  type Collection,
} from 'mongoose';
import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { MongoQuestMediaWriteAdapter } from './quest-media-write.mongo.adapter';
import { describeQuestMediaWritePortContract } from './quest-media-write.port.contract';
import { Quest, QuestSchema } from './schemas/quest.schema';
import {
  QuestMediaWriteCommand,
  QuestMediaWriteCommandSchema,
} from './schemas/quest-media-write-command.schema';

type Row = Record<string, unknown>;

function copy(row: Row): Row {
  return mongo.BSON.deserialize(mongo.BSON.serialize(row));
}

function assetPlans(row: Row): Row[] {
  return (row.planned_assets as Row[] | undefined) ?? [];
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([field, condition]) => {
    if (field === 'planned_assets') {
      const { $elemMatch } = condition as { $elemMatch: Row };
      return assetPlans(row).some((plan) =>
        mongoFilterMatches(plan, $elemMatch),
      );
    }
    if (field === 'planned_assets.upload_state') {
      const { $not } = condition as { $not: { $eq: string } };
      return !assetPlans(row).some((plan) => plan.upload_state === $not.$eq);
    }
    return mongoFilterMatches(row, { [field]: condition });
  });
}

function readsPrimary(options?: { readPreference?: unknown }): boolean {
  const preference = options?.readPreference as
    string | { mode?: string } | undefined;
  const mode = typeof preference === 'string' ? preference : preference?.mode;
  return mode === 'primary';
}

function sortById(rows: Row[], sort?: unknown): Row[] {
  if (sort === undefined) return rows;
  if (!isDeepStrictEqual(sort, { _id: 1 })) {
    throw new Error('stand-in sorts by { _id: 1 } only');
  }
  return [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));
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

function setAt(row: Row, path: string, value: unknown) {
  const keys = path.split('.');
  let target = row;
  for (const key of keys.slice(0, -1)) {
    if (!isOperand(target[key])) target[key] = {};
    target = target[key] as Row;
  }
  target[keys[keys.length - 1]] = value;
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

/** One quest update as MongoDB applies it: `$set`, `$inc` and, on insert, `$setOnInsert`. */
function applyQuestUpdate(row: Row, update: Row, inserting: boolean): Row {
  const next = copy(row);
  for (const [operator, fields] of Object.entries(update)) {
    for (const [path, value] of Object.entries(fields as Row)) {
      if (operator === '$set') setAt(next, path, value);
      else if (operator === '$setOnInsert') {
        if (inserting) setAt(next, path, value);
      } else if (operator === '$inc') {
        const previous = valueAt(next, path) ?? 0;
        if (typeof previous !== 'number' || typeof value !== 'number') {
          throw new Error('cannot increment a non-numeric field');
        }
        setAt(next, path, previous + value);
      } else {
        throw new Error(`stand-in does not apply ${operator}`);
      }
    }
  }
  return next;
}

/** The equality fields of an upsert's filter, which MongoDB copies into the new row. */
function upsertSeed(filter: Row): Row {
  const seed: Row = {};
  for (const [path, value] of Object.entries(filter)) {
    if (!path.startsWith('$') && !isOperand(value)) setAt(seed, path, value);
  }
  return seed;
}

/**
 * #6403 Part 12b-2: the quests collection. `_id` is unique, so an upsert
 * whose filter no longer matches meets MongoDB's own duplicate-key error.
 */
/**
 * The session the stand-in transaction hands over: open, as the fence's is,
 * and naming its undo log, so a quest write that leaves the session out
 * survives the caller's failure as it does on MongoDB. Mongoose clones the
 * session option on its way to the driver, so the log is found by its id.
 */
type StandInSession = {
  transaction: { isActive: true };
  standInTransaction: string;
};
const undoLogs = new Map<string, Array<() => void>>();
let standInTransactions = 0;

function questStandIn(collection: Collection, refused?: Error) {
  let rows: Row[] = [];
  const checkAvailable = () => {
    if (refused) throw refused;
  };
  jest
    .spyOn(collection, 'findOne')
    .mockImplementation(async (filter, options) => {
      checkAvailable();
      if (!readsPrimary(options)) {
        throw new Error('the secondary has no quests');
      }
      const row = rows.find((candidate) =>
        mongoFilterMatches(candidate, filter as Row),
      );
      return (row ? copy(row) : null) as never;
    });
  jest
    .spyOn(collection, 'findOneAndUpdate')
    // The driver's overloads hide the options argument Mongoose passes.
    .mockImplementation((async (
      filter: Row,
      update: Row,
      options?: {
        upsert?: boolean;
        returnDocument?: string;
        session?: Partial<StandInSession>;
      },
    ) => {
      checkAvailable();
      if (options?.returnDocument !== 'after') {
        throw new Error('stand-in answers returnDocument after only');
      }
      const undo = undoLogs.get(options?.session?.standInTransaction ?? '');
      const index = rows.findIndex((row) => mongoFilterMatches(row, filter));
      if (index >= 0) {
        const before = copy(rows[index]);
        undo?.push(() => {
          rows = rows.map((row) =>
            String(row._id) === String(before._id) ? before : row,
          );
        });
        rows[index] = applyQuestUpdate(rows[index], update, false);
        return copy(rows[index]);
      }
      if (!options?.upsert) return null;
      const inserted = applyQuestUpdate(upsertSeed(filter), update, true);
      inserted._id ??= new mongo.ObjectId();
      if (rows.some((row) => String(row._id) === String(inserted._id))) {
        throw Object.assign(new Error('E11000 duplicate key error: _id_'), {
          code: 11000,
        });
      }
      rows.push(inserted);
      undo?.push(() => {
        rows = rows.filter((row) => String(row._id) !== String(inserted._id));
      });
      return copy(inserted);
    }) as never);
  return {
    reset: () => {
      rows = [];
    },
    seed: (...seeded: Row[]) => {
      for (const row of seeded) rows.push(copy(row));
    },
    stored: () => rows.map(copy),
  };
}

function standIn(collection: Collection, refused?: Error) {
  let rows: Row[] = [];
  let uniqueRequestKey = false;

  function checkAvailable() {
    if (refused) throw refused;
  }

  jest
    .spyOn(collection, 'createIndex')
    .mockImplementation(async (keys, options) => {
      checkAvailable();
      if (options?.unique && typeof keys === 'object' && 'request_key' in keys)
        uniqueRequestKey = true;
      return options?.name ?? 'synthetic-index';
    });
  jest.spyOn(collection, 'insertOne').mockImplementation(async (document) => {
    checkAvailable();
    if (
      uniqueRequestKey &&
      rows.some((row) => row.request_key === document.request_key)
    ) {
      throw Object.assign(new Error('duplicate request key'), { code: 11000 });
    }
    rows.push(copy(document));
    return { acknowledged: true, insertedId: document._id };
  });
  jest
    .spyOn(collection, 'findOne')
    .mockImplementation(async (filter, options) => {
      checkAvailable();
      const preference = options?.readPreference;
      const mode =
        typeof preference === 'string' ? preference : preference?.mode;
      if (mode !== 'primary') {
        throw new Error('the secondary has no command journal');
      }
      const row = rows.find((candidate) => matches(candidate, filter));
      return row ? copy(row) : null;
    });
  jest
    .spyOn(collection, 'findOneAndUpdate')
    .mockImplementation(
      async (filter, update, options?: { returnDocument?: string }) => {
        checkAvailable();
        const row = rows.find((candidate) => matches(candidate, filter));
        if (!row) return null;
        const before = copy(row);
        const { $set = {}, $unset = {} } = update as {
          $set?: Row;
          $unset?: Row;
        };
        for (const [key, value] of Object.entries($set)) {
          if (key === 'planned_assets.$.upload_state') {
            const { $elemMatch } = filter.planned_assets as { $elemMatch: Row };
            const plan = assetPlans(row).find((candidate) =>
              mongoFilterMatches(candidate, $elemMatch),
            );
            if (!plan)
              throw new Error('positional update has no matching upload');
            plan.upload_state = value;
          } else {
            row[key] = value;
          }
        }
        for (const key of Object.keys($unset)) delete row[key];
        return (
          options?.returnDocument === 'after' ? copy(row) : before
        ) as never;
      },
    );

  jest.spyOn(collection, 'find').mockImplementation(
    (filter, options) =>
      ({
        toArray: async () => {
          checkAvailable();
          if (!readsPrimary(options)) {
            throw new Error('the secondary has no command journal');
          }
          const found = sortById(
            rows.filter((row) => matches(row, filter as Row)),
            options?.sort,
          ).map(copy);
          return options?.limit ? found.slice(0, options.limit) : found;
        },
      }) as never,
  );
  jest
    .spyOn(collection, 'updateOne')
    .mockImplementation(async (filter, update, options) => {
      checkAvailable();
      if (options?.upsert) throw new Error('stand-in does not upsert commands');
      const row = rows.find((candidate) => matches(candidate, filter as Row));
      const result = { acknowledged: true, upsertedCount: 0, upsertedId: null };
      if (!row) return { ...result, matchedCount: 0, modifiedCount: 0 };
      const { $set = {}, ...rest } = update as { $set?: Row };
      if (Object.keys(rest).length > 0) {
        throw new Error('stand-in applies $set only to commands');
      }
      Object.assign(row, $set);
      return { ...result, matchedCount: 1, modifiedCount: 1 };
    });

  return {
    reset: () => {
      rows = [];
      uniqueRequestKey = false;
    },
    seed: (...seeded: Row[]) => {
      for (const row of seeded)
        rows.push(copy({ _id: new mongo.ObjectId(), ...row }));
    },
    stored: () => rows.map(copy),
  };
}

describe('Quest media write journal over in-memory collections', () => {
  const connection = createConnection();
  const schema = QuestMediaWriteCommandSchema.clone();
  schema.set('bufferCommands', false);
  schema.set('autoCreate', false);
  const commands = connection.model(QuestMediaWriteCommand.name, schema);
  const broken = connection.model(
    'RefusedQuestMediaWriteCommand',
    schema,
    'refused_commands',
  );
  const questSchema = QuestSchema.clone();
  questSchema.set('bufferCommands', false);
  questSchema.set('autoCreate', false);
  const quests = connection.model(Quest.name, questSchema);
  const brokenQuests = connection.model(
    'RefusedQuest',
    questSchema,
    'refused_quests',
  );
  const refused = new Error('the command journal refused the operation');
  const store = standIn(commands.collection);
  standIn(broken.collection, refused);
  const questStore = questStandIn(quests.collection);
  questStandIn(brokenQuests.collection, refused);

  afterAll(async () => {
    jest.restoreAllMocks();
    await connection.close();
  });

  describeQuestMediaWritePortContract('in-memory stand-in', () => ({
    port: () =>
      new MongoQuestMediaWriteAdapter(commands as never, quests as never),
    brokenPort: () =>
      new MongoQuestMediaWriteAdapter(broken as never, brokenQuests as never),
    refusal: () => ({ name: refused.name, message: refused.message }),
    reset: async () => {
      store.reset();
      questStore.reset();
    },
    seed: async (...rows) => store.seed(...rows),
    stored: async () => store.stored(),
    seedQuests: async (...rows) => questStore.seed(...rows),
    storedQuests: async () => questStore.stored(),
    // A session whose transaction is open, as the fence hands one over. A
    // failed callback undoes the quest writes sent with this session only; the
    // real-MongoDB suite proves the same with a real transaction.
    transact: async (fn) => {
      standInTransactions += 1;
      const session: StandInSession = {
        transaction: { isActive: true },
        standInTransaction: `stand-in-${standInTransactions}`,
      };
      const undo: Array<() => void> = [];
      undoLogs.set(session.standInTransaction, undo);
      try {
        return await fn(mongoTokenFor(session as unknown as ClientSession));
      } catch (error) {
        for (const step of undo.reverse()) step();
        throw error;
      } finally {
        undoLogs.delete(session.standInTransaction);
      }
    },
  }));
});
