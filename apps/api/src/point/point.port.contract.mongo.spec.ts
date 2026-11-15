import mongoose, { type Connection, type Model } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoPointAdapter } from './point.mongo.adapter';
import { describePointPortContract } from './point.port.contract';
import { PointKeyTakenError } from './point.port';
import { Point, PointSchema } from './schemas/point.schema';

/**
 * #6558 Draft 1: the Point port on a REAL MongoDB replica set. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoPointAdapter on a real MongoDB (#6558)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_point_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let points: Model<Point>;
  let broken: Model<Point>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    points = connection.model(Point.name, PointSchema) as never;
    // A transaction cannot create a collection on every server version: the
    // collection and its unique key index exist before the first insert.
    await points.createCollection();
    await points.createIndexes();
    await createFailingView(
      connection,
      points.collection.name,
      'points_failing',
    );
    broken = connection.model(
      `${Point.name}Failing`,
      PointSchema,
      'points_failing',
    ) as never;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const storedPoints = () =>
    connection
      .collection(points.collection.name)
      .find({}, { projection: { _id: 0, __v: 0, createdAt: 0, updatedAt: 0 } })
      .toArray();

  describePointPortContract('MongoDB', () => ({
    port: () => new MongoPointAdapter(points as never),
    transactions: () => new MongoTransactionAdapter(connection),
    reset: async () => {
      await points.deleteMany({});
    },
    stored: storedPoints,
    storeRaw: async (row) => {
      await connection.collection(points.collection.name).insertOne({ ...row });
    },
    brokenPort: () => new MongoPointAdapter(broken as never),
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

  it('keeps the points collection and its partial unique key index', async () => {
    expect(points.collection.name).toBe('points');
    const indexes = await points.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'uniq_point_idempotency_key',
          key: { idempotency_key: 1 },
          unique: true,
          partialFilterExpression: {
            idempotency_key: { $type: 'string', $gt: '' },
          },
        }),
      ]),
    );
  });

  describe('which duplicate is the key being taken', () => {
    beforeEach(async () => {
      await points.deleteMany({});
    });

    it('a duplicate on another unique index is not PointKeyTakenError', async () => {
      // `_id` is a unique index too. A row given an `_id` that is taken is a
      // duplicate, but not on the key index: the adapter rethrows it
      // unchanged, `run` wraps it as a plain `DuplicateKeyError` whose cause
      // names the `_id` index, and it is never "the key is taken".
      const port = new MongoPointAdapter(points as never);
      const transactions = new MongoTransactionAdapter(connection);
      const _id = new mongoose.Types.ObjectId();
      const row = (key: string) =>
        ({
          _id,
          user_id: new mongoose.Types.ObjectId(),
          point: 1,
          type: 'add',
          action: 'daily_checkin',
          idempotency_key: key,
        }) as never;
      await transactions.run((tx) => port.insert(row('key-1'), tx));
      const second = transactions.run((tx) => port.insert(row('key-2'), tx));
      await expect(second).rejects.not.toBeInstanceOf(PointKeyTakenError);
      await expect(second).rejects.toBeInstanceOf(DuplicateKeyError);
      await expect(second).rejects.toEqual(
        expect.objectContaining({
          cause: expect.objectContaining({ keyPattern: { _id: 1 } }),
        }),
      );
      expect(await storedPoints()).toHaveLength(1);
    });

    it('a duplicate on the key index carries the key index as its cause', async () => {
      const port = new MongoPointAdapter(points as never);
      const transactions = new MongoTransactionAdapter(connection);
      const row = () =>
        ({
          user_id: new mongoose.Types.ObjectId(),
          point: 1,
          type: 'add',
          action: 'daily_checkin',
          idempotency_key: 'same-key',
        }) as never;
      await transactions.run((tx) => port.insert(row(), tx));
      const second = transactions.run((tx) => port.insert(row(), tx));
      await expect(second).rejects.toBeInstanceOf(PointKeyTakenError);
      await expect(second).rejects.toEqual(
        expect.objectContaining({
          cause: expect.objectContaining({
            keyPattern: { idempotency_key: 1 },
          }),
        }),
      );
    });

    it('the server’s duplicate on the key index names that index and only its field', async () => {
      const user = new mongoose.Types.ObjectId();
      const doc = {
        user_id: user,
        point: 1,
        type: 'add',
        action: 'daily_checkin',
        idempotency_key: 'raw-key',
      };
      const collection = connection.collection(points.collection.name);
      await collection.insertOne({ ...doc });
      const error = await collection.insertOne({ ...doc }).catch((e) => e);
      expect(error).toEqual(
        expect.objectContaining({
          code: 11000,
          keyPattern: { idempotency_key: 1 },
        }),
      );
      expect(String(error.message)).toContain('uniq_point_idempotency_key');
    });
  });
});
