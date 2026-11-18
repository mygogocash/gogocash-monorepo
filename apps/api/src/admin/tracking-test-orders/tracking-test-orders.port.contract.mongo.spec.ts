import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  createSlowView,
  isMaxTimeMSExpired,
} from 'src/test-support/mongo-port-contract';

import {
  TrackingTestOrder,
  TrackingTestOrderSchema,
} from './schemas/tracking-test-order.schema';
import { MongoTrackingTestOrdersAdapter } from './tracking-test-orders.mongo.adapter';
import { describeTrackingTestOrdersPortContract } from './tracking-test-orders.port.contract';

/**
 * #6767: the admin/tracking-test-orders port on a REAL MongoDB replica set (written by
 * the stage-1 codemod after #6400 Part 1; the last three tests by hand). Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`). The broken port reads a
 * view that fails every read and refuses every write; the slow port reads a view that
 * takes 1.1 s of server time for each row.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoTrackingTestOrdersAdapter on a real MongoDB (#6767)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_tracking_test_orders_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let trackingTestOrders: Model<TrackingTestOrder>;
    let brokenTrackingTestOrder: Model<TrackingTestOrder>;
    let slowTrackingTestOrder: Model<TrackingTestOrder>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      trackingTestOrders = connection.model(
        TrackingTestOrder.name,
        TrackingTestOrderSchema,
      ) as never;
      await trackingTestOrders.createCollection();
      await createFailingView(
        connection,
        trackingTestOrders.collection.name,
        `${trackingTestOrders.collection.name}_failing`,
      );
      brokenTrackingTestOrder = connection.model(
        `${TrackingTestOrder.name}Failing`,
        TrackingTestOrderSchema,
        `${trackingTestOrders.collection.name}_failing`,
      ) as never;
      await createSlowView(
        connection,
        trackingTestOrders.collection.name,
        `${trackingTestOrders.collection.name}_slow`,
        1_100,
      );
      slowTrackingTestOrder = connection.model(
        `${TrackingTestOrder.name}Slow`,
        TrackingTestOrderSchema,
        `${trackingTestOrders.collection.name}_slow`,
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeTrackingTestOrdersPortContract('MongoDB', () => ({
      port: () => new MongoTrackingTestOrdersAdapter(trackingTestOrders),
      reset: async () => {
        await trackingTestOrders.deleteMany({});
      },
      stored: async () =>
        connection
          .collection(trackingTestOrders.collection.name)
          .find({}, { projection: { __v: 0 } })
          .toArray() as never,
      store: async (...rows) => {
        if (rows.length > 0) {
          await connection
            .collection(trackingTestOrders.collection.name)
            .insertMany(rows.map((row) => ({ ...row })) as never);
        }
      },
      brokenPort: () =>
        new MongoTrackingTestOrdersAdapter(brokenTrackingTestOrder),
    }));

    it('keeps the collection names the service always used', () => {
      expect(trackingTestOrders.collection.name).toBe('tracking_test_orders');
    });

    describe('what only the real store checks', () => {
      const row = (n: number) => ({
        _id: new Types.ObjectId(
          `65a1000000000000000000${String(n).padStart(2, '0')}`,
        ),
        tested_at: new Date(`2026-11-1${n}T03:00:00.000Z`),
        platform: 'android',
        app_version: '1.0.13',
        shop_name: `Synthetic Shop ${n}`,
        result: 'waiting',
        recorded_by_id: 'admin-1',
        recorded_by_label: 'Ops One',
      });
      beforeEach(async () => {
        await trackingTestOrders.deleteMany({});
      });

      it('fails a list read that runs past its 3-second limit, and never answers an empty list', async () => {
        // Four rows at 1.1 s each is past the 3 s maxTimeMS the read sends.
        await connection
          .collection(trackingTestOrders.collection.name)
          .insertMany([1, 2, 3, 4].map(row));
        const error = await new MongoTrackingTestOrdersAdapter(
          slowTrackingTestOrder,
        )
          .list(10)
          .then(
            (rows) => ({ answered: rows.length }),
            (caught: unknown) => caught,
          );
        expect(isMaxTimeMSExpired(error)).toBe(true);
      });

      it('refuses a note longer than the schema allows, and keeps the row', async () => {
        await connection
          .collection(trackingTestOrders.collection.name)
          .insertOne(row(1));
        const adapter = new MongoTrackingTestOrdersAdapter(trackingTestOrders);
        await expect(
          adapter.updateResult(row(1)._id.toHexString(), {
            result: 'tracked',
            updatedAt: new Date('2026-11-15T05:00:00.000Z'),
            updatedById: 'admin-2',
            updatedByLabel: 'Ops Two',
            note: 'x'.repeat(501),
          }),
        ).rejects.toThrow(/note/);
        const stored = await connection
          .collection(trackingTestOrders.collection.name)
          .findOne({ _id: row(1)._id });
        expect(stored).toMatchObject({ result: 'waiting' });
        expect(stored).not.toHaveProperty('note');
      });

      it('refuses a row with no shop name, and stores nothing', async () => {
        const { _id: _omit, shop_name: _shop, ...doc } = row(1);
        const adapter = new MongoTrackingTestOrdersAdapter(trackingTestOrders);
        await expect(adapter.record(doc)).rejects.toThrow(/shop_name/);
        await expect(trackingTestOrders.countDocuments({})).resolves.toBe(0);
      });
    });
  },
);
