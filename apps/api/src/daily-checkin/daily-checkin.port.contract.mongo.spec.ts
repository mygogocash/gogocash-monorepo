import mongoose, { type Connection, type Model } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoDailyCheckinAdapter } from './daily-checkin.mongo.adapter';
import { describeDailyCheckinPortContract } from './daily-checkin.port.contract';
import {
  DailyCheckinFence,
  DailyCheckinFenceSchema,
} from './schemas/daily-checkin-fence.schema';
import {
  DailyCheckin,
  DailyCheckinSchema,
} from './schemas/daily-checkin.schema';

/**
 * #6602 Part 1: the daily check-in port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoDailyCheckinAdapter on a real MongoDB (#6602)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_checkin_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let checkins: Model<DailyCheckin>;
  let fences: Model<DailyCheckinFence>;
  let broken: Model<DailyCheckin>;
  let brokenFences: Model<DailyCheckinFence>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    checkins = connection.model(DailyCheckin.name, DailyCheckinSchema) as never;
    fences = connection.model(
      DailyCheckinFence.name,
      DailyCheckinFenceSchema,
    ) as never;
    // A transaction cannot create a collection on every server version: the
    // collection and its unique index exist before the first insert.
    await checkins.createCollection();
    await checkins.createIndexes();
    await fences.createCollection();
    await fences.createIndexes();
    await createFailingView(
      connection,
      checkins.collection.name,
      'daily_checkins_failing',
    );
    broken = connection.model(
      `${DailyCheckin.name}Failing`,
      DailyCheckinSchema,
      'daily_checkins_failing',
    ) as never;
    await createFailingView(
      connection,
      fences.collection.name,
      'daily_checkin_fences_failing',
    );
    brokenFences = connection.model(
      `${DailyCheckinFence.name}Failing`,
      DailyCheckinFenceSchema,
      'daily_checkin_fences_failing',
    ) as never;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const storedRows = () =>
    connection
      .collection(checkins.collection.name)
      .find({}, { projection: { _id: 0, __v: 0, createdAt: 0 } })
      .toArray();

  describeDailyCheckinPortContract('MongoDB', () => ({
    port: () =>
      new MongoDailyCheckinAdapter(checkins as never, fences as never),
    transactions: () => new MongoTransactionAdapter(connection),
    reset: async () => {
      await checkins.deleteMany({});
      await fences.deleteMany({});
    },
    dropStorage: async () => {
      await checkins.collection.drop();
      await fences.collection.drop();
    },
    storedFences: () =>
      connection
        .collection(fences.collection.name)
        .find({}, { projection: { _id: 0, __v: 0 } })
        .toArray(),
    stored: storedRows,
    storeRaw: async (row) => {
      await connection
        .collection(checkins.collection.name)
        .insertOne({ ...row });
    },
    brokenPort: () =>
      new MongoDailyCheckinAdapter(broken as never, brokenFences as never),
    // The driver copy Mongoose uses: withTransaction checks the class.
    transientError: () => {
      const error = new mongoose.mongo.MongoServerError({
        message: 'planned transient failure',
        code: 112,
      });
      error.addErrorLabel('TransientTransactionError');
      return error;
    },
  }));

  it('builds the first-claim fence collection with its unique member index', async () => {
    await checkins.collection.drop();
    await fences.collection.drop();
    await new MongoDailyCheckinAdapter(
      checkins as never,
      fences as never,
    ).ensureStorage();
    const indexes = await fences.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'uniq_daily_checkin_fence_user',
          key: { user_id: 1 },
          unique: true,
        }),
      ]),
    );
  });

  it('keeps the daily_checkins collection and its unique member-and-day index', async () => {
    expect(checkins.collection.name).toBe('daily_checkins');
    const indexes = await checkins.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'uniq_daily_checkin_user_day',
          key: { user_id: 1, day_key: 1 },
          unique: true,
        }),
      ]),
    );
  });
});
