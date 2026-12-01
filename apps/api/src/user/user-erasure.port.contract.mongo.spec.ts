import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  QuestTaskActivity,
  QuestTaskActivitySchema,
} from 'src/point/schemas/quest-task-activity.schema';
import {
  WithdrawMethod,
  WithdrawMethodSchema,
} from 'src/withdraw/schemas/withdrawMethod.schema';
import {
  DataExportClaim,
  DataExportClaimSchema,
} from 'src/pdpa/schemas/data-export-claim.schema';
import {
  NotificationDelivery,
  NotificationDeliverySchema,
} from 'src/notification/schemas/notification-delivery.schema';
import {
  PushDevice,
  PushDeviceSchema,
} from 'src/notification/schemas/push-device.schema';
import {
  NotificationPreference,
  NotificationPreferenceSchema,
} from 'src/notification/schemas/notification-preference.schema';
import {
  PushOutbox,
  PushOutboxSchema,
} from 'src/notification/schemas/push-outbox.schema';

import { MongoUserErasureAdapter } from './user-erasure.mongo.adapter';
import {
  describeUserErasurePortContract,
  ERASURE_METHODS,
  type ErasureMethod,
} from './user-erasure.port.contract';

const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = uri ? describe : describe.skip;
const schemas = [
  [QuestTaskActivity.name, QuestTaskActivitySchema],
  [WithdrawMethod.name, WithdrawMethodSchema],
  [DataExportClaim.name, DataExportClaimSchema],
  [NotificationDelivery.name, NotificationDeliverySchema],
  [PushDevice.name, PushDeviceSchema],
  [NotificationPreference.name, NotificationPreferenceSchema],
  [PushOutbox.name, PushOutboxSchema],
] as const;

describeMongo('MongoUserErasureAdapter on a real replica set', () => {
  let connection: Connection;
  let models: Model<Record<string, unknown>>[];
  let views: Model<Record<string, unknown>>[];
  const collection = (method: ErasureMethod) =>
    models[ERASURE_METHODS.indexOf(method)].collection;
  const adapter = (stores: (Model<Record<string, unknown>> | undefined)[]) =>
    new MongoUserErasureAdapter(
      ...(stores as unknown as ConstructorParameters<
        typeof MongoUserErasureAdapter
      >),
    );

  beforeAll(async () => {
    jest.setTimeout(60_000);
    connection = await mongoose
      .createConnection(
        localMongoDatabaseUri(
          uri!,
          `user_erasure_${process.pid}_${Date.now()}`,
        ),
        {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        },
      )
      .asPromise();
    models = schemas.map(([entity, schema]) =>
      connection.model<Record<string, unknown>>(entity, schema),
    );
    views = [];
    for (const model of models) {
      await model.createCollection();
      const view = `${model.collection.name}_refused`;
      await createFailingView(connection, model.collection.name, view);
      views.push(
        connection.model<Record<string, unknown>>(view, model.schema, view),
      );
    }
    await models[5].createIndexes();
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  describeUserErasurePortContract('mongo', {
    port: () => adapter(models),
    brokenPort: () => adapter(views),
    reset: async (method) => {
      await collection(method).deleteMany({});
    },
    seed: async (method, rows) => {
      await collection(method).insertMany(rows);
    },
    stored: (method) =>
      collection(method).find().toArray() as Promise<
        (Record<string, unknown> & { _id: Types.ObjectId })[]
      >,
    withoutCollection: async (method, run) => {
      const seen: string[] = [];
      const listen = (event: { commandName: string }) =>
        seen.push(event.commandName);
      connection.on('commandStarted', listen);
      try {
        await run(
          adapter(
            models.map((model, i) =>
              ERASURE_METHODS[i] === method ? undefined : model,
            ),
          ),
        );
      } finally {
        connection.off('commandStarted', listen);
      }
      expect(seen).toStrictEqual([]);
    },
  });

  it('deletes claims with limit zero even though the id is unique', async () => {
    const commands: unknown[] = [];
    const listen = (event: {
      commandName: string;
      command: { deletes?: unknown };
    }) => {
      if (event.commandName === 'delete') commands.push(event.command.deletes);
    };
    const id = new Types.ObjectId();
    connection.on('commandStarted', listen);
    try {
      await adapter(models).deleteDataExportClaim(id);
    } finally {
      connection.off('commandStarted', listen);
    }
    expect(commands).toEqual([
      [expect.objectContaining({ q: { _id: id }, limit: 0 })],
    ]);
  });

  it('deletes every preference in a legacy collection without its unique index', async () => {
    const preferences = connection.model<Record<string, unknown>>(
      'LegacyNotificationPreference',
      schemas[5][1],
      'legacy_preferences',
    );
    await preferences.createCollection();
    const user_id = new Types.ObjectId();
    await preferences.collection.insertMany([
      { user_id },
      { user_id },
      { user_id: String(user_id) },
    ]);
    const stores = models.map((model, index) =>
      index === 5 ? preferences : model,
    );
    expect(
      await adapter(stores).deleteNotificationPreferences(user_id),
    ).toStrictEqual({ deletedCount: 2 });
    expect(await preferences.collection.countDocuments()).toBe(1);
  });
});
