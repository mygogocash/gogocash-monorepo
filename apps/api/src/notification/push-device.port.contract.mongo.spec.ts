import mongoose, { type Connection, type Model, type Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { MongoPushDeviceAdapter } from './push-device.mongo.adapter';
import { describePushDevicePortContract } from './push-device.port.contract';
import type { PushDeviceRow } from './push-device.port';
import {
  PUSH_DEVICE_TOKEN_INDEX,
  PushDevice,
  PushDeviceSchema,
} from './schemas/push-device.schema';

/**
 * The push device port on a REAL MongoDB replica set (#6557 measurement).
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoPushDeviceAdapter on a real MongoDB', () => {
  jest.setTimeout(60_000);
  const database = `data_access_push_device_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let rows: Model<PushDevice>;
  let broken: Model<PushDevice>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    rows = connection.model(PushDevice.name, PushDeviceSchema) as never;
    await rows.createCollection();
    // The unique token key an operator applies in production: it makes a duplicate.
    await rows.createIndexes();
    await createFailingView(
      connection,
      rows.collection.name,
      'devices_failing',
    );
    broken = connection.model(
      `${PushDevice.name}Failing`,
      PushDeviceSchema,
      'devices_failing',
    ) as never;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  describePushDevicePortContract('MongoDB', () => ({
    port: () => new MongoPushDeviceAdapter(rows),
    reset: async () => {
      await rows.deleteMany({});
    },
    store: async (fields: Partial<PushDeviceRow> = {}) => {
      const created = await rows.collection.insertOne({
        user_id: new mongoose.Types.ObjectId(),
        transport: 'expo',
        token: `store-${new mongoose.Types.ObjectId()}`,
        platform: 'ios',
        locale: 'th',
        last_seen_at: new Date('2026-11-01T09:00:00.000Z'),
        ...fields,
      });
      return created.insertedId as Types.ObjectId;
    },
    read: async (id: Types.ObjectId) =>
      (await rows.collection.findOne({ _id: id })) as PushDeviceRow | null,
    count: () => rows.collection.countDocuments({}),
    brokenPort: () => new MongoPushDeviceAdapter(broken),
  }));

  it('keeps the device collection and its unique token key', async () => {
    expect(rows.collection.name).toBe(PUSH_DEVICE_TOKEN_INDEX.collection);
    const indexes = await rows.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: PUSH_DEVICE_TOKEN_INDEX.name,
          key: PUSH_DEVICE_TOKEN_INDEX.key,
          unique: true,
        }),
      ]),
    );
  });
});
