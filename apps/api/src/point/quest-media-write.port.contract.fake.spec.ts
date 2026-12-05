import { createConnection, mongo, type Collection } from 'mongoose';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { MongoQuestMediaWriteAdapter } from './quest-media-write.mongo.adapter';
import { describeQuestMediaWritePortContract } from './quest-media-write.port.contract';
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
  const refused = new Error('the command journal refused the operation');
  const store = standIn(commands.collection);
  standIn(broken.collection, refused);

  afterAll(async () => {
    jest.restoreAllMocks();
    await connection.close();
  });

  describeQuestMediaWritePortContract('in-memory stand-in', () => ({
    port: () => new MongoQuestMediaWriteAdapter(commands as never),
    brokenPort: () => new MongoQuestMediaWriteAdapter(broken as never),
    refusal: () => ({ name: refused.name, message: refused.message }),
    reset: async () => store.reset(),
    seed: async (...rows) => store.seed(...rows),
    stored: async () => store.stored(),
  }));
});
