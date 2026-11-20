import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import {
  SearchBlacklist,
  SearchBlacklistSchema,
} from './schemas/blacklist.schema';
import {
  FeaturedSearchTerm,
  FeaturedSearchTermSchema,
} from './schemas/featured-term.schema';
import { MongoSearchTermsAdapter } from './search-terms.mongo.adapter';
import {
  describeSearchTermsPortContract,
  type TermsStore,
} from './search-terms.port.contract';

/**
 * #6402 Part 25a: the search terms port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The collections are created and indexed by the schemas themselves
 * (`createCollection`, `createIndexes`), so the blacklist's unique term index
 * is the server's own. The broken port runs on a second database in which
 * both collections, under their real names, are views that fail every read
 * and refuse every write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Models = {
  featured: Model<FeaturedSearchTerm>;
  blacklist: Model<SearchBlacklist>;
};

const modelsOn = (connection: Connection): Models => ({
  featured: connection.model(FeaturedSearchTerm.name, FeaturedSearchTermSchema),
  blacklist: connection.model(SearchBlacklist.name, SearchBlacklistSchema),
});

const adapterOn = (models: Models) =>
  new MongoSearchTermsAdapter(models.featured, models.blacklist);

describeLocalMongo(
  'MongoSearchTermsAdapter on a real MongoDB (#6402 Part 25a)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_admin_search_terms_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let models: Models;
    let brokenModels: Models;

    const collectionOf = (kind: TermsStore) =>
      connection.collection(models[kind].collection.collectionName);

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      models = modelsOn(connection);
      for (const model of [models.featured, models.blacklist]) {
        await model.createCollection();
        await model.createIndexes();
      }

      brokenConnection = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, `${database}_broken`),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
      brokenModels = modelsOn(brokenConnection);
      await brokenConnection.db!.createCollection('failing_source');
      for (const model of [models.featured, models.blacklist]) {
        await createFailingView(
          brokenConnection,
          'failing_source',
          model.collection.collectionName,
        );
      }
    });

    afterAll(async () => {
      await brokenConnection?.dropDatabase().catch(() => undefined);
      await brokenConnection?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeSearchTermsPortContract('MongoDB', () => ({
      port: () => adapterOn(models),
      reset: async () => {
        await collectionOf('featured').deleteMany({});
        await collectionOf('blacklist').deleteMany({});
      },
      store: async (kind, ...rows) => {
        if (rows.length === 0) return;
        await collectionOf(kind).insertMany(rows.map((row) => ({ ...row })));
      },
      stored: async (kind) =>
        (await collectionOf(kind).find({}).sort({ _id: 1 }).toArray()).map(
          (row) => ({ ...row, _id: (row._id as Types.ObjectId).toHexString() }),
        ),
      brokenPort: () => adapterOn(brokenModels),
    }));

    it('keeps the collection names the service always used', () => {
      expect([
        models.featured.collection.collectionName,
        models.blacklist.collection.collectionName,
      ]).toEqual(['featuredsearchterms', 'searchblacklists']);
    });

    it('keeps the indexes the schemas declare: a unique term on the blacklist, none of its own on the featured terms', async () => {
      const shape = async (kind: TermsStore) =>
        (await collectionOf(kind).indexes()).map((index) => ({
          name: index.name,
          key: index.key,
          unique: index.unique === true,
        }));

      expect(await shape('featured')).toEqual([
        { name: '_id_', key: { _id: 1 }, unique: false },
      ]);
      expect(await shape('blacklist')).toEqual([
        { name: '_id_', key: { _id: 1 }, unique: false },
        { name: 'term_1', key: { term: 1 }, unique: true },
      ]);
    });
  },
);
