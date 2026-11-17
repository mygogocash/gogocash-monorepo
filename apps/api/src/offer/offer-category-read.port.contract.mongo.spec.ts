import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  createSlowView,
  isMaxTimeMSExpired,
} from 'src/test-support/mongo-port-contract';

import { MongoOfferCategoryReadAdapter } from './offer-category-read.mongo.adapter';
import { describeOfferCategoryReadPortContract } from './offer-category-read.port.contract';
import { Category, CategorySchema } from './schemas/category.schema';

/**
 * #6463 Part 9: the category read port on a real MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The slow store is a view that sleeps one second for each row it reads, over
 * more rows than the summary read's five seconds allow, so `maxTimeMS` has to
 * stop the summary read and the unbounded list read runs to the end. Three of
 * its rows share a name, so the by-name read's two seconds stop that read too.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const HEX_ID = /^[a-f0-9]{24}$/i;
const SLOW_ROWS = 7;
const SAME_NAME_ROWS = 3;
const SLOW_MS_PER_ROW = 1_000;

describeLocalMongo(
  'MongoOfferCategoryReadAdapter on a real MongoDB (#6463)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_offer_category_read_6463_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let categories: Model<Category>;
    let brokenCategories: Model<Category>;
    let slowCategories: Model<Category>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      categories = connection.model(Category.name, CategorySchema);
      await categories.createCollection();
      // The server's own unique indexes refuse a row the real collection
      // could not hold (the category name).
      await categories.createIndexes();
      expect(categories.collection.name).toBe('categories');

      await createFailingView(
        connection,
        categories.collection.name,
        'categories_failing',
      );
      brokenCategories = connection.model(
        `${Category.name}Failing`,
        CategorySchema,
        'categories_failing',
      );
      // The slow store reads its own rows, so the contract's reset of the
      // real store does not empty it.
      await connection.collection('categories_slow_rows').insertMany([
        ...Array.from({ length: SLOW_ROWS }, (_, index) => ({
          name: `Slow ${index}`,
          lifecycle_status: 'active',
        })),
        // The by-name read keeps these three, and its two seconds are shorter
        // than their three seconds of reading (#6463 Part 10). The raw
        // collection has no unique name index, as the real one does.
        ...Array.from({ length: SAME_NAME_ROWS }, () => ({
          name: 'Slow Same',
          lifecycle_status: 'active',
        })),
      ]);
      await createSlowView(
        connection,
        'categories_slow_rows',
        'categories_slow',
        SLOW_MS_PER_ROW,
      );
      slowCategories = connection.model(
        `${Category.name}Slow`,
        CategorySchema,
        'categories_slow',
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeOfferCategoryReadPortContract('MongoDB', () => ({
      port: () => new MongoOfferCategoryReadAdapter(categories),
      reset: async () => {
        await categories.deleteMany({});
      },
      insertCategories: async (docs) => {
        await categories.collection.insertMany(docs.map(stored));
      },
      idAt: (n: number) => n.toString(16).padStart(24, '0'),
      brokenPort: () => new MongoOfferCategoryReadAdapter(brokenCategories),
      slowPort: () => new MongoOfferCategoryReadAdapter(slowCategories),
      isTimeLimitError: isMaxTimeMSExpired,
    }));
  },
);

function stored(doc: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...doc };
  const id = out._id;
  if (typeof id === 'string' && HEX_ID.test(id)) {
    out._id = new mongoose.Types.ObjectId(id);
  }
  return out;
}
