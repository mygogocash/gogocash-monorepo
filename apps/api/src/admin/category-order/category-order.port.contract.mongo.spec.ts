import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { Category, CategorySchema } from 'src/offer/schemas/category.schema';
import { transactionCommandLog } from 'src/offer/testing/transaction-command-log';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoCategoryOrderAdapter } from './category-order.mongo.adapter';
import { describeCategoryOrderPortContract } from './category-order.port.contract';

/**
 * #6402 Part 26: the category order port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The collection is created and indexed by the schema itself
 * (`createCollection`, `createIndexes`), so its unique indexes are the
 * server's own. The broken port runs on a second database in which the
 * collection, under its real name, is a view that fails every read and
 * refuses every write.
 *
 * The last block runs main's two calls (copied from
 * `category-order.service.ts` at `origin/main`, before the move) and the
 * adapter's methods from the same stored rows, and compares the commands as
 * the driver put them on the wire, as text in the order their keys were
 * sent, with the clock frozen so the schema's `updatedAt` stamps match.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const modelOn = (connection: Connection): Model<Category> =>
  connection.model(Category.name, CategorySchema);

/** Main's read filter, as `category-order.service.ts` held it before the move. */
const MAIN_ACTIVE_CATEGORY_FILTER: Record<string, unknown> = {
  $or: [
    { lifecycle_status: 'active' },
    { lifecycle_status: { $exists: false } },
  ],
};

describeLocalMongo(
  'MongoCategoryOrderAdapter on a real MongoDB (#6402 Part 26)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_admin_category_order_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let model: Model<Category>;
    let brokenModel: Model<Category>;

    const collection = () =>
      connection.collection(model.collection.collectionName);

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          // The wire comparison below reads the driver's command events.
          monitorCommands: true,
        })
        .asPromise();
      model = modelOn(connection);
      await model.createCollection();
      await model.createIndexes();

      brokenConnection = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, `${database}_broken`),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
      brokenModel = modelOn(brokenConnection);
      await brokenConnection.db!.createCollection('failing_source');
      await createFailingView(
        brokenConnection,
        'failing_source',
        model.collection.collectionName,
      );
    });

    afterAll(async () => {
      await brokenConnection?.dropDatabase().catch(() => undefined);
      await brokenConnection?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeCategoryOrderPortContract('MongoDB', () => ({
      port: () => new MongoCategoryOrderAdapter(model),
      reset: async () => {
        await connection.db!.command({
          collMod: model.collection.collectionName,
          validator: {},
        });
        await collection().deleteMany({});
      },
      store: async (...rows) => {
        if (rows.length === 0) return;
        await collection().insertMany(rows.map((row) => ({ ...row })));
      },
      stored: async () =>
        (await collection().find({}).sort({ _id: 1 }).toArray()).map((row) => ({
          ...row,
          _id: (row._id as Types.ObjectId).toHexString(),
        })),
      brokenPort: () => new MongoCategoryOrderAdapter(brokenModel),
      // The server's own refusal: a validator on the collection.
      refusePosition: async (position) => {
        await connection.db!.command({
          collMod: model.collection.collectionName,
          validator: { sort_order: { $ne: position } },
          validationLevel: 'strict',
          validationAction: 'error',
        });
      },
    }));

    it('keeps the collection name the service always used', () => {
      expect(model.collection.collectionName).toBe('categories');
    });

    it('keeps the indexes the schema declares', async () => {
      const indexes = (await collection().indexes()).map((index) => ({
        name: index.name,
        key: index.key,
        unique: index.unique === true,
      }));

      expect(indexes).toEqual([
        { name: '_id_', key: { _id: 1 }, unique: false },
        { name: 'name_1', key: { name: 1 }, unique: true },
        {
          name: 'lifecycle_status_1',
          key: { lifecycle_status: 1 },
          unique: false,
        },
        {
          name: 'policy_category_name_normalized_v2',
          key: { name_normalized: 1 },
          unique: true,
        },
      ]);
    });

    describe("sends main's commands, byte for byte", () => {
      const FROZEN = new Date('2026-11-21T05:00:00.000Z');
      beforeEach(() => {
        jest.useFakeTimers({
          now: FROZEN,
          doNotFake: [
            'hrtime',
            'nextTick',
            'performance',
            'queueMicrotask',
            'setImmediate',
            'clearImmediate',
            'setInterval',
            'clearInterval',
            'setTimeout',
            'clearTimeout',
          ],
        });
      });
      afterEach(() => {
        jest.useRealTimers();
      });

      const hex = (n: number) => `6426d1${String(n).padStart(18, '0')}`;
      const seeds = () => [
        {
          _id: new Types.ObjectId(hex(1)),
          name: 'Synthetic Wire 1',
          lifecycle_status: 'active',
          sort_order: 2,
        },
        {
          _id: new Types.ObjectId(hex(2)),
          name: 'Synthetic Wire 2',
          sort_order: null,
        },
        {
          _id: new Types.ObjectId(hex(3)),
          name: 'Synthetic Wire 3',
          lifecycle_status: 'retired',
          sort_order: 0,
        },
        { _id: new Types.ObjectId(hex(4)), name: 'Synthetic Wire 4' },
      ];

      /** The commands `run` sends from the same stored rows, and what it answers. */
      async function commandsOf(run: () => Promise<unknown>) {
        await collection().deleteMany({});
        await collection().insertMany(seeds());
        const log = transactionCommandLog(() => connection);
        log.begin();
        const answer = await run();
        return { commands: log.end(), answer };
      }

      it('the read of the active categories, and its rows', async () => {
        const main = await commandsOf(() =>
          model
            .find(MAIN_ACTIVE_CATEGORY_FILTER)
            .select('_id sort_order')
            .lean()
            .exec(),
        );
        const moved = await commandsOf(() =>
          new MongoCategoryOrderAdapter(model).activeCategories(),
        );

        expect(moved.commands).toStrictEqual(main.commands);
        expect(moved.commands).toHaveLength(1);
        // The rows are main's lean rows, the id as text in its place.
        expect(JSON.stringify(moved.answer)).toBe(
          JSON.stringify(
            (main.answer as Array<Record<string, unknown>>).map((row) => ({
              ...row,
              _id: String(row._id),
            })),
          ),
        );
      });

      it('the write of the positions, one id after another', async () => {
        const ids = [hex(4), hex(1), hex(2)];
        const main = await commandsOf(() =>
          model.bulkWrite(
            ids.map((id, i) => ({
              updateOne: {
                filter: { _id: id },
                update: { $set: { sort_order: i } },
              },
            })),
          ),
        );
        const moved = await commandsOf(() =>
          new MongoCategoryOrderAdapter(model).setPositions(ids),
        );

        expect(moved.commands).toStrictEqual(main.commands);
        expect(moved.commands).toHaveLength(1);
        expect(moved.answer).toBeUndefined();
      });

      it('an empty list: neither sends a command', async () => {
        const main = await commandsOf(() => model.bulkWrite([]));
        const moved = await commandsOf(() =>
          new MongoCategoryOrderAdapter(model).setPositions([]),
        );

        expect(moved.commands).toStrictEqual([]);
        expect(main.commands).toStrictEqual([]);
      });
    });
  },
);
