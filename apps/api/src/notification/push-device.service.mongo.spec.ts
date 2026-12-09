import mongoose, { type Connection, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoPushDeviceAdapter } from './push-device.mongo.adapter';
import { PushDeviceService } from './push-device.service';
import { PushDevice, PushDeviceSchema } from './schemas/push-device.schema';
import { MongoNotificationMemberReadAdapter } from './notification-member-read.mongo.adapter';

/**
 * #6400 Part 5: `PushDeviceService` over the real adapter on a REAL MongoDB
 * replica set, with the unique token index, for the races. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`). The outcome was
 * measured on the code before the move (150 pairs each) and is pinned as it
 * was: one row, both calls answer it, neither throws.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('PushDeviceService on a real MongoDB (#6400)', () => {
  jest.setTimeout(60_000);
  const database = `push_device_service_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let service: PushDeviceService;
  let devices: mongoose.Model<PushDevice>;
  const a = new Types.ObjectId();
  const b = new Types.ObjectId();

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    devices = connection.model(PushDevice.name, PushDeviceSchema) as never;
    const users = connection.model(User.name, UserSchema);
    await devices.createCollection();
    await devices.createIndexes();
    await users.collection.insertMany([{ _id: a }, { _id: b }] as never);
    service = new PushDeviceService(
      new MongoNotificationMemberReadAdapter(users as never),
      new MongoPushDeviceAdapter(devices as never),
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const register = (member: Types.ObjectId, token: string, locale: string) =>
    service.registerDevice(member.toHexString(), {
      transport: 'expo',
      platform: 'ios',
      token,
      locale,
    });

  it('two members registering one token at once: one row, both answer it, neither throws', async () => {
    for (let round = 0; round < 10; round += 1) {
      const token = `ExponentPushToken[service-race-members-${round}]`;
      const [first, second] = await Promise.all([
        register(a, token, 'en'),
        register(b, token, 'th'),
      ]);
      const rows = await devices.collection.find({ token }).toArray();
      expect(rows).toHaveLength(1);
      expect(first).toEqual({
        registered: true,
        device_id: String(rows[0]._id),
      });
      expect(second).toEqual(first);
      expect([a, b].map(String)).toContain(String(rows[0].user_id));
    }
  });

  it('one member registering one token twice at once: one row, both answer it, neither throws', async () => {
    for (let round = 0; round < 10; round += 1) {
      const token = `ExponentPushToken[service-race-member-${round}]`;
      const [first, second] = await Promise.all([
        register(a, token, 'en'),
        register(a, token, 'th'),
      ]);
      const rows = await devices.collection.find({ token }).toArray();
      expect(rows).toHaveLength(1);
      expect(first).toEqual({
        registered: true,
        device_id: String(rows[0]._id),
      });
      expect(second).toEqual(first);
      expect(rows[0].user_id).toEqual(a);
    }
  });
});
