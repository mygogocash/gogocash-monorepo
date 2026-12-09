import mongoose, { type Connection, type Model } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoAdDoubleLedgerAdapter } from './ad-double-ledger.mongo.adapter';
import { describeAdDoubleLedgerPortContract } from './ad-double-ledger.port.contract';

/**
 * #6403 Part 14a: the rewarded-ad double's ledger port on a REAL MongoDB
 * replica set, with the Point schema's indexes built, so the unique key the
 * reversal relies on is the server's own. Skipped unless QA_LOCAL_MONGO_URI
 * is a loopback URI (`npm run test:mongo`). The same contract runs in CI on
 * the fake ledger (`ad-double-ledger.port.contract.fake.spec.ts`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const FAILING_VIEW = 'points_failing';

describeLocalMongo(
  'MongoAdDoubleLedgerAdapter on a real MongoDB (#6403 Part 14a)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_ad_double_ledger_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let points: Model<Point>;
    let broken: Model<Point>;
    let duplicateError: unknown;

    const raw = () => connection.collection(points.collection.name);

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      points = connection.model(Point.name, PointSchema);
      await points.createCollection();
      // The partial unique key on idempotency_key the API builds at boot.
      await points.createIndexes();
      await createFailingView(connection, points.collection.name, FAILING_VIEW);
      broken = connection.model(
        `${Point.name}OnAFailingView`,
        PointSchema,
        FAILING_VIEW,
      );

      // The server's own duplicate key error, for the lost race.
      await raw().insertOne({ idempotency_key: 'duplicate-probe' });
      try {
        await raw().insertOne({ idempotency_key: 'duplicate-probe' });
      } catch (error) {
        duplicateError = error;
      }
      await raw().deleteMany({});
      if (!duplicateError) throw new Error('No duplicate key error to replay.');
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    /** The Point model whose next updateOne loses to `rival`, committed first. */
    function racedModel(rival: Record<string, unknown>): Model<Point> {
      let raced = false;
      return new Proxy(points, {
        get(target, property) {
          if (property === 'updateOne' && !raced) {
            return async () => {
              raced = true;
              await raw().insertOne({ ...rival });
              throw duplicateError;
            };
          }
          const value = Reflect.get(target, property, target) as unknown;
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    }

    describeAdDoubleLedgerPortContract('MongoDB', () => ({
      port: () => new MongoAdDoubleLedgerAdapter(points),
      transactions: () => new MongoTransactionAdapter(connection),
      reset: async () => {
        await raw().deleteMany({});
      },
      store: async (...rows) => {
        await raw().insertMany(rows.map((row) => ({ ...row })));
      },
      stored: () =>
        raw()
          .find({}, { projection: { _id: 0, __v: 0 } })
          .sort({ idempotency_key: 1 })
          .toArray(),
      brokenPort: () => new MongoAdDoubleLedgerAdapter(broken),
      racedPort: (rival) => new MongoAdDoubleLedgerAdapter(racedModel(rival)),
      isStoreDuplicate: (error) => error === duplicateError,
      isStoreDownError: (error) =>
        error instanceof mongoose.mongo.MongoServerError &&
        error.code !== 11000,
    }));

    it('keeps the points collection and its partial unique key on idempotency_key', async () => {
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
  },
);
