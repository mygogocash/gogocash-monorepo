import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoPushDeviceAdapter } from './push-device.mongo.adapter';
import { describePushDevicePortContract } from './push-device.port.contract';
import { PushDevice, PushDeviceSchema } from './schemas/push-device.schema';

/**
 * #6400 Part 2: the push device port on a REAL MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoPushDeviceAdapter on a real MongoDB (#6400)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_push_device_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let devices: Model<PushDevice>;
  let broken: Model<PushDevice>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    devices = connection.model(PushDevice.name, PushDeviceSchema) as never;
    await devices.createCollection();
    await createFailingView(
      connection,
      devices.collection.name,
      'pushdevices_failing',
    );
    broken = connection.model(
      `${PushDevice.name}Failing`,
      PushDeviceSchema,
      'pushdevices_failing',
    ) as never;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  describePushDevicePortContract('MongoDB', () => ({
    port: () => new MongoPushDeviceAdapter(devices as never),
    reset: async () => {
      await devices.deleteMany({});
    },
    storeDevice: async (userId, token) => {
      await connection.collection(devices.collection.name).insertOne({
        user_id: userId,
        transport: 'expo',
        token,
        platform: 'ios',
        locale: 'en',
        last_seen_at: new Date(),
      });
    },
    brokenPort: () => new MongoPushDeviceAdapter(broken as never),
  }));

  it('keeps the pushdevices collection name', () => {
    expect(devices.collection.name).toBe('pushdevices');
  });
});
