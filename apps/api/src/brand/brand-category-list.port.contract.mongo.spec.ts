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

import { Category, CategorySchema } from '../offer/schemas/category.schema';
import { MongoBrandCategoryListAdapter } from './brand-category-list.mongo.adapter';
import { describeBrandCategoryListPortContract } from './brand-category-list.port.contract';

/**
 * #6464 Part 2: the brand category list port on a real throwaway replica set,
 * with the category schema's own indexes built. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The two timed stores are views that sleep one second for each row they
 * read, over rows of their own (so the contract's reset leaves them alone):
 * seven rows run past the five second bound, three rows end inside it.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const HEX_ID = /^[a-f0-9]{24}$/i;
const MS_PER_ROW = 1_000;
const PAST_BOUND_ROWS = 7;
const WITHIN_BOUND_ROWS = 3;

describeLocalMongo(
  'MongoBrandCategoryListAdapter on a real MongoDB (#6464 Part 2)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_brand_category_list_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let categories: Model<Category>;
    let brokenCategories: Model<Category>;
    let pastBoundCategories: Model<Category>;
    let withinBoundCategories: Model<Category>;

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
      // could not hold (two categories of one name).
      await categories.createIndexes();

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

      await connection.collection('categories_past_rows').insertMany(
        Array.from({ length: PAST_BOUND_ROWS }, (_, index) => ({
          name: `Past ${index}`,
          lifecycle_status: 'active',
        })),
      );
      await createSlowView(
        connection,
        'categories_past_rows',
        'categories_past',
        MS_PER_ROW,
      );
      pastBoundCategories = connection.model(
        `${Category.name}PastBound`,
        CategorySchema,
        'categories_past',
      );

      await connection.collection('categories_within_rows').insertMany(
        Array.from({ length: WITHIN_BOUND_ROWS }, (_, index) => ({
          name: `Within ${index}`,
          lifecycle_status: 'active',
        })),
      );
      await createSlowView(
        connection,
        'categories_within_rows',
        'categories_within',
        MS_PER_ROW,
      );
      withinBoundCategories = connection.model(
        `${Category.name}WithinBound`,
        CategorySchema,
        'categories_within',
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeBrandCategoryListPortContract('MongoDB', () => ({
      port: () => new MongoBrandCategoryListAdapter(categories),
      reset: async () => {
        await categories.deleteMany({});
      },
      insertCategories: async (docs) => {
        await categories.collection.insertMany(docs.map(stored));
      },
      idAt: (n: number) => n.toString(16).padStart(24, '0'),
      brokenPort: () => new MongoBrandCategoryListAdapter(brokenCategories),
      pastBoundPort: () =>
        new MongoBrandCategoryListAdapter(pastBoundCategories),
      withinBoundPort: () =>
        new MongoBrandCategoryListAdapter(withinBoundCategories),
      isTimeLimitError: isMaxTimeMSExpired,
    }));

    it('reads the categories collection, whose name index is unique', async () => {
      expect(categories.collection.collectionName).toBe('categories');
      const indexes = await categories.collection.indexes();
      expect(
        indexes
          .filter((index) => index.unique === true)
          .map((index) => index.name)
          .sort(),
      ).toEqual(['name_1', 'policy_category_name_normalized_v2']);
    });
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
