import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  isMaxTimeMSExpired,
} from 'src/test-support/mongo-port-contract';

import { MongoShopOrdersWatchRunsAdapter } from './shop-orders-watch-runs.mongo.adapter';
import { describeShopOrdersWatchRunsPortContract } from './shop-orders-watch-runs.port.contract';
import {
  SHOP_ORDERS_WATCH_RUN_COLLECTION,
  ShopOrdersWatchRun,
  ShopOrdersWatchRunSchema,
} from './schemas/shop-orders-watch-run.schema';

/**
 * #6401 Part 5: the watch-runs port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * Twenty rows at 200 ms each: a read with no time limit takes 4000 ms, past
 * the 3550 ms bound around the 3000 ms limit.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const FAILING_ROWS = 'shop_orders_watch_runs_failing_rows';
const FAILING = 'shop_orders_watch_runs_failing';
const SLOW_ROWS_COLLECTION = 'shop_orders_watch_runs_slow_rows';
const SLOW = 'shop_orders_watch_runs_slow';

/**
 * `createSlowView` sleeps inside a `$match` the server can place after an
 * `_id` lookup, so `findOne` of a missing day returns before any row sleeps.
 * The sleep stays in that `$match`, which `maxTimeMS` interrupts between
 * rows. A following `$set` rebuilds `_id`, so the lookup cannot skip the
 * sleep.
 */
async function createScanningSlowView(
  connection: Connection,
  viewOn: string,
  name: string,
  msPerRow: number,
): Promise<void> {
  await connection.db!.createCollection(name, {
    viewOn,
    pipeline: [
      {
        $match: {
          $expr: {
            $function: {
              body: `function () { sleep(${msPerRow}); return true; }`,
              args: [],
              lang: 'js',
            },
          },
        },
      },
      { $set: { _id: { $concat: ['$_id', ''] } } },
    ],
  });
}
const SLOW_ROWS = 20;
const SLOW_MS_PER_ROW = 200;

describeLocalMongo(
  'MongoShopOrdersWatchRunsAdapter on a real MongoDB (#6401)',
  () => {
    jest.setTimeout(90_000);
    const database = `data_access_watch_runs_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let runs: Model<ShopOrdersWatchRun>;
    let broken: Model<ShopOrdersWatchRun>;
    let slow: Model<ShopOrdersWatchRun>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      runs = connection.model(
        ShopOrdersWatchRun.name,
        ShopOrdersWatchRunSchema,
      ) as never;
      await runs.createCollection();
      await runs.createIndexes();
      await connection
        .collection(FAILING_ROWS)
        .insertOne({ _id: 'seed' } as never);
      await createFailingView(connection, FAILING_ROWS, FAILING);
      broken = connection.model(
        `${ShopOrdersWatchRun.name}Failing`,
        ShopOrdersWatchRunSchema,
        FAILING,
      ) as never;
      await connection.collection(SLOW_ROWS_COLLECTION).insertMany(
        Array.from({ length: SLOW_ROWS }, (_, index) => ({
          _id: `2098-01-${String(index + 1).padStart(2, '0')}`,
          n: index,
        })) as never,
      );
      await createScanningSlowView(
        connection,
        SLOW_ROWS_COLLECTION,
        SLOW,
        SLOW_MS_PER_ROW,
      );
      slow = connection.model(
        `${ShopOrdersWatchRun.name}Slow`,
        ShopOrdersWatchRunSchema,
        SLOW,
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeShopOrdersWatchRunsPortContract('MongoDB', () => ({
      port: () => new MongoShopOrdersWatchRunsAdapter(runs),
      reset: async () => {
        await runs.deleteMany({});
      },
      stored: () =>
        connection
          .collection(SHOP_ORDERS_WATCH_RUN_COLLECTION)
          .find({}, { projection: { __v: 0 } })
          .toArray(),
      store: async (row) => {
        await connection
          .collection(SHOP_ORDERS_WATCH_RUN_COLLECTION)
          .insertOne(structuredClone(row));
      },
      brokenPort: () => new MongoShopOrdersWatchRunsAdapter(broken),
      slowPort: () => new MongoShopOrdersWatchRunsAdapter(slow),
      msPerRow: SLOW_MS_PER_ROW,
      slowReadMs: SLOW_ROWS * SLOW_MS_PER_ROW,
      isTimeLimitError: isMaxTimeMSExpired,
    }));

    it('keeps the watch-runs collection name and its _id index', async () => {
      expect(runs.collection.name).toBe(SHOP_ORDERS_WATCH_RUN_COLLECTION);
      expect(await runs.collection.indexes()).toEqual([
        expect.objectContaining({ key: { _id: 1 } }),
      ]);
    });
  },
);
