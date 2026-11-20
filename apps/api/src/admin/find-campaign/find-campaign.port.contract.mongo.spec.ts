import mongoose, { type Connection, type Model } from 'mongoose';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoFindCampaignAdapter } from './find-campaign.mongo.adapter';
import { describeFindCampaignPortContract } from './find-campaign.port.contract';

/**
 * #6402 Part 41: the Find a campaign port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The collections are made with the schemas' own indexes, so every seed
 * obeys the unique ones. The broken port runs on a second database in which
 * each collection is a view under its real name that fails every read. The
 * collection names are pinned here too.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoFindCampaignAdapter on a real MongoDB (#6402 Part 41)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_find_campaign_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let offers: Model<Offer>;
    let brands: Model<Brand>;
    let brokenOffers: Model<Offer>;
    let brokenBrands: Model<Brand>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      offers = connection.model(Offer.name, OfferSchema);
      brands = connection.model(Brand.name, BrandSchema);
      for (const model of [offers, brands] as Model<unknown>[]) {
        await model.createCollection();
        await model.createIndexes();
      }

      brokenConnection = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, `${database}_broken`),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
      brokenOffers = brokenConnection.model(Offer.name, OfferSchema);
      brokenBrands = brokenConnection.model(Brand.name, BrandSchema);
      await brokenConnection.db!.createCollection('failing_source');
      for (const model of [offers, brands] as Model<unknown>[]) {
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

    const insert = async (model: Model<unknown>, rows: object[]) => {
      if (rows.length === 0) return;
      await connection
        .collection(model.collection.collectionName)
        .insertMany(rows.map((row) => ({ ...row })) as never);
    };

    describeFindCampaignPortContract('MongoDB', () => ({
      port: () => new MongoFindCampaignAdapter(offers, brands),
      reset: async () => {
        for (const model of [offers, brands] as Model<unknown>[]) {
          await connection
            .collection(model.collection.collectionName)
            .deleteMany({});
        }
      },
      storeProgrammes: (...rows) => insert(offers as Model<unknown>, rows),
      storeBrands: (...rows) => insert(brands as Model<unknown>, rows),
      brokenPort: () =>
        new MongoFindCampaignAdapter(brokenOffers, brokenBrands),
    }));

    it('reads the collections Find a campaign always read', () => {
      expect(offers.collection.collectionName).toBe('offers');
      expect(brands.collection.collectionName).toBe('brands');
    });
  },
);
