import mongoose, { type Connection, type Model } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { Category, CategorySchema } from 'src/offer/schemas/category.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoAdminCategoryAdapter } from './admin-category.mongo.adapter';
import { describeAdminCategoryPortContract } from './admin-category.port.contract';
import { categoryAsRead } from './testing/fake-admin-category-models';

/**
 * #6402 Part 28: the admin category port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The collection is made with the schema's own indexes, so `_id`, `name` and
 * the partial `name_normalized` index are held unique by the server, and the
 * runs are the real `MongoTransactionAdapter`'s. The broken port runs on a
 * second database of the same client, in which the collection is a view that
 * fails every read (code 2) and refuses every write (code 166), and each down
 * case asserts that failure, not merely a rejection. A stored category as the
 * schema reads it back is the category model's own hydration
 * (`categoryAsRead`, the real schema on a connection that never opens).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const modelOn = (connection: Connection): Model<Category> =>
  connection.model<Category>(Category.name, CategorySchema);

describeLocalMongo(
  'MongoAdminCategoryAdapter on a real MongoDB (#6402 Part 28)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_admin_category_${process.pid}_${Date.now()}`;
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
        })
        .asPromise();
      model = modelOn(connection);
      await model.createCollection();
      await model.createIndexes();

      // The broken database shares the working connection's client, so a run
      // token of the working connection is usable on it: the in-run cases of
      // "a store that is down" then fail on the failing view, not on a
      // session of another client.
      brokenConnection = connection.useDb(`${database}_broken`, {
        useCache: false,
      });
      brokenModel = modelOn(brokenConnection);
      await brokenConnection.db!.createCollection('failing_source');
      await createFailingView(
        brokenConnection,
        'failing_source',
        brokenModel.collection.collectionName,
      );
    });

    afterAll(async () => {
      // One client serves both databases: closing the working connection
      // closes it for the broken one too.
      await brokenConnection?.dropDatabase().catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeAdminCategoryPortContract('MongoDB', () => ({
      port: () => new MongoAdminCategoryAdapter(model),
      transactions: () => new MongoTransactionAdapter(connection),
      reset: async () => {
        await collection().deleteMany({});
      },
      store: async (...rows) => {
        if (rows.length === 0) return;
        await collection().insertMany(rows.map((row) => ({ ...row })) as never);
      },
      stored: async () =>
        (await collection().find({}).toArray()) as Record<string, unknown>[],
      asRead: (row) => categoryAsRead(row),
      brokenPort: () => new MongoAdminCategoryAdapter(brokenModel),
      // The failing view: a read fails with code 2 (BadValue, its $divide by
      // zero) and a write is refused with 166 (CommandNotSupportedOnView),
      // inside a run too (probed on MongoDB 8.3.7); each with its own text,
      // so another server error with one of the codes does not pass.
      isStoreFailure: (error) =>
        error instanceof mongoose.mongo.MongoServerError &&
        ((error.code === 2 && /can't \$divide by zero/.test(error.message)) ||
          (error.code === 166 &&
            error.message.includes(
              `${brokenModel.collection.collectionName} is a view, not a collection`,
            ))),
      // Mongoose's cast of `_id` (a read) and the adapter's own ObjectId (a
      // write) refuse the id.
      isRefusedId: (error) =>
        error instanceof Error &&
        (error.name === 'CastError' || error.name === 'BSONError'),
    }));

    it('reads and writes the one collection the admin category saves always used, with its unique indexes', async () => {
      expect(model.collection.collectionName).toBe('categories');
      const unique = (await collection().indexes())
        .filter((index) => index.unique)
        .map((index) => ({
          key: index.key,
          partial: index.partialFilterExpression ?? null,
        }));
      expect(unique).toEqual(
        expect.arrayContaining([
          { key: { name: 1 }, partial: null },
          {
            key: { name_normalized: 1 },
            partial: { name_normalized: { $type: 'string' } },
          },
        ]),
      );
    });
  },
);
