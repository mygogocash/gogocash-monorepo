import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import {
  SearchBoostRule,
  SearchBoostRuleSchema,
} from './schemas/boost-rule.schema';
import { MongoSearchRulesAdapter } from './search-rules.mongo.adapter';
import {
  describeSearchRulesPortContract,
  type RulesStore,
} from './search-rules.port.contract';

/**
 * #6402 Part 25b: the search rules port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The rule collection is created and indexed by its schema; the shop
 * collection is created by its schema, and its indexes are not needed by
 * the reads. The broken port runs on a second database in which both
 * collections, under their real names, are views that fail every read and
 * refuse every write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Models = {
  rules: Model<SearchBoostRule>;
  offers: Model<Offer>;
};

const modelsOn = (connection: Connection): Models => ({
  rules: connection.model(SearchBoostRule.name, SearchBoostRuleSchema),
  offers: connection.model(Offer.name, OfferSchema),
});

const adapterOn = (models: Models) =>
  new MongoSearchRulesAdapter(models.rules, models.offers);

describeLocalMongo(
  'MongoSearchRulesAdapter on a real MongoDB (#6402 Part 25b)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_admin_search_rules_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let models: Models;
    let brokenModels: Models;

    const collectionOf = (kind: RulesStore) =>
      connection.collection(models[kind].collection.collectionName);

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      models = modelsOn(connection);
      await models.rules.createCollection();
      await models.rules.createIndexes();
      await models.offers.createCollection();

      brokenConnection = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, `${database}_broken`),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
      brokenModels = modelsOn(brokenConnection);
      await brokenConnection.db!.createCollection('failing_source');
      for (const model of [models.rules, models.offers]) {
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

    describeSearchRulesPortContract('MongoDB', () => ({
      port: () => adapterOn(models),
      reset: async () => {
        await collectionOf('rules').deleteMany({});
        await collectionOf('offers').deleteMany({});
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
        models.rules.collection.collectionName,
        models.offers.collection.collectionName,
      ]).toEqual(['searchboostrules', 'offers']);
    });

    it('keeps the rule collection with no index of its own', async () => {
      const indexes = (await collectionOf('rules').indexes()).map((index) => ({
        name: index.name,
        key: index.key,
      }));

      expect(indexes).toEqual([{ name: '_id_', key: { _id: 1 } }]);
    });
  },
);
